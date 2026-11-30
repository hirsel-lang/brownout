"""Run the Brownout probe against a local hirsel dev session."""

import argparse
from contextlib import contextmanager
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from http.client import HTTPConnection
from pathlib import Path
from queue import Empty, Queue
from threading import Thread
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener


RUN_PROBE = """
const [source, origin, privateArena, done] = arguments;
(async () => {
  if (location.origin !== origin) throw new Error(`Unexpected origin: ${location.origin}`);
  // Load the test module in this document without exposing it on a game route.
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try {
    const { runProbe } = await import(url);
    return await runProbe(privateArena);
  } finally {
    URL.revokeObjectURL(url);
  }
})().then(done, (error) => done({ passed: false, messages: [], error: String(error) }));
"""

ROOT = Path(__file__).resolve().parents[1]
PLACES = {"arena", "lobby", "workshop"}


def terminate_child(process, executable):
    if process.poll() is None:
        inspected = subprocess.run(["ps", "-o", "comm=", "-p", str(process.pid)],
                                   capture_output=True, text=True, check=False)
        if process.poll() is None and Path(inspected.stdout.strip()).name == Path(executable).name:
            process.terminate()


@contextmanager
def dev_session(hirsel):
    subprocess.run([str(ROOT / "tools/workshop-closure")], cwd=ROOT,
                   env={**os.environ, "HIRSEL": hirsel}, check=True)
    with subprocess.Popen([hirsel, "dev", ".", "--json", "--", f"--hirsel-compiler-worker={hirsel}"], cwd=ROOT,
                          stdout=subprocess.PIPE, text=True) as process:
        events = Queue()

        def read_events():
            for line in process.stdout:
                events.put(line)
            events.put(None)

        reader = Thread(target=read_events)
        reader.start()
        try:
            deadline = time.monotonic() + 300
            places = {}
            while places.keys() != PLACES:
                try:
                    line = events.get(timeout=max(0, deadline - time.monotonic()))
                except Empty as error:
                    missing = ", ".join(sorted(PLACES - places.keys()))
                    raise RuntimeError(f"hirsel dev timed out waiting for {missing}") from error
                if line is None:
                    raise RuntimeError(f"hirsel dev exited with status {process.wait()}")
                event = json.loads(line)
                payload = event["payload"]
                state = payload.get("state")
                name = event["subject"].get("place")
                if event["kind"] == "end" or state in {"Failed", "SdkFailed", "RestartFailed"}:
                    raise RuntimeError(f"hirsel dev startup failed: {event}")
                if state == "Serving" and name in PLACES:
                    places[name] = payload["listen"]
                    print(f"hirsel dev {name} serving at {places[name]}", flush=True)
            yield places
        finally:
            terminate_child(process, hirsel)
            status = process.wait(timeout=30)
            reader.join()
        if status != 0:
            raise RuntimeError(f"hirsel dev exited with status {status}")


class WebDriver:
    def __init__(self, port):
        self.url = f"http://127.0.0.1:{port}"
        self.opener = build_opener(ProxyHandler({}))

    def request(self, method, path, payload=None):
        data = None if payload is None else json.dumps(payload).encode()
        request = Request(self.url + path, data, {"Content-Type": "application/json"}, method=method)
        try:
            with self.opener.open(request) as response:
                return json.load(response)["value"]
        except HTTPError as error:
            message = json.load(error)["value"]["message"]
            raise RuntimeError(f"WebDriver {method} {path}: {message}") from error

    def wait_ready(self, process):
        deadline = time.monotonic() + 10
        while process.poll() is None and time.monotonic() < deadline:
            try:
                if self.request("GET", "/status")["ready"]:
                    return
            except URLError:
                pass
            time.sleep(0.05)
        raise RuntimeError("WebDriver did not start")

    def run_probe(self, capabilities, origin, source, private, token):
        session = self.request("POST", "/session", {"capabilities": {"alwaysMatch": capabilities}})
        path = f"/session/{session['sessionId']}"
        browser = session["capabilities"]
        print(f"Browser: {browser['browserName']} {browser['browserVersion']}", flush=True)
        try:
            self.request("POST", path + "/url", {"url": origin + "/abi.hirsel"})
            self.request("POST", path + "/execute/sync", {
                "script": "localStorage.setItem('brownout_token', arguments[0]);",
                "args": [token],
            })
            self.request("POST", path + "/url", {"url": origin + "/?debug"})
            self.request("POST", path + "/timeouts", {"script": None})
            return self.request("POST", path + "/execute/async", {
                "script": RUN_PROBE,
                "args": [source, origin, private],
            })
        finally:
            self.request("DELETE", path)


def deploy_probe_design(hirsel, listen, token):
    blueprint = json.loads((ROOT / "bots/wedge/blueprint.json").read_text(encoding="utf-8"))
    blueprint["name"] = "Browser Probe"
    source = (ROOT / "bots/wedge/brain.hirsel").read_text(encoding="utf-8")
    command = [
        hirsel,
        "call",
        "--url", f"ws://{listen}/hirsel",
        "--credential-env", "BROWNOUT_PROBE_TOKEN",
        "--set", "cli.call_timeout_ms=60000",
        "--", "main/submit",
        "--operation", '{"tag":"Deploy"}',
        "--blueprint", json.dumps(blueprint),
        "--source", source,
    ]
    result = subprocess.run(command, env={**os.environ, "BROWNOUT_PROBE_TOKEN": token},
                            text=True, capture_output=True, check=False)
    if result.returncode:
        raise RuntimeError(f"probe deployment failed: {result.stderr.strip() or result.stdout.strip()}")
    reply = json.loads(result.stdout)
    if reply.get("tag") != "Returned" or reply.get("value", {}).get("tag") != "Deployed":
        raise RuntimeError(f"probe deployment refused: {reply}")
    print("Workshop published the probe player's custom chassis", flush=True)


def check_foreign_origin(port):
    connection = HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        connection.request("GET", "/hirsel", headers={
            "Connection": "Upgrade",
            "Upgrade": "websocket",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
            "Sec-WebSocket-Protocol": "hirsel.8",
            "Origin": "https://foreign.invalid",
        })
        response = connection.getresponse()
        if response.status != 403 or response.getheader("Sec-WebSocket-Accept") is not None:
            raise RuntimeError(f"port {port} returned {response.status} to a foreign WebSocket origin")
        print(f"Port {port} refused the foreign origin with 403 before upgrade", flush=True)
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private", metavar="CODE:PASSCODE",
                        help="also join this private arena, created through the lobby and running")
    parser.add_argument("--driver", choices=("chromedriver", "geckodriver"),
                        help="WebDriver binary on PATH (default: first available)")
    parser.add_argument("--browser-binary", help="browser executable if outside its default location")
    args = parser.parse_args()
    private = None
    if args.private:
        code, sep, passcode = args.private.partition(":")
        if not sep or not code:
            parser.error("--private takes CODE:PASSCODE")
        private = {"code": code, "passcode": passcode}

    names = (args.driver,) if args.driver else ("chromedriver", "geckodriver")
    for name in names:
        executable = shutil.which(name)
        if not executable and args.browser_binary and name == "chromedriver":
            executable = shutil.which(str(Path(args.browser_binary).expanduser().with_name(name)))
        if executable:
            break
    else:
        parser.error("install Chrome and chromedriver or Firefox and geckodriver")
    if name == "chromedriver":
        browser, option, flags = "chrome", "goog:chromeOptions", ["--headless", "--autoplay-policy=no-user-gesture-required"]
        options = {"args": flags}
    else:
        browser, option, flags = "firefox", "moz:firefoxOptions", ["-headless"]
        options = {"args": flags, "prefs": {"media.autoplay.default": 0}}
    if args.browser_binary:
        options["binary"] = str(Path(args.browser_binary).expanduser().resolve())

    hirsel = shutil.which(os.environ.get("HIRSEL", "hirsel"))
    if not hirsel:
        parser.error("install hirsel or set HIRSEL to its path")
    hirsel = str(Path(hirsel).resolve())
    source = Path(__file__).with_name("browser_probe.js").read_text(encoding="utf-8")
    with socket.socket() as reserved:
        reserved.bind(("127.0.0.1", 0))
        driver_port = reserved.getsockname()[1]
    token = secrets.token_hex(32)
    driver = WebDriver(driver_port)
    with dev_session(hirsel) as places:
        origin = f"http://{places['lobby']}"
        for name in ("lobby", "arena"):
            port = int(places[name].rsplit(":", 1)[1])
            check_foreign_origin(port)
        deploy_probe_design(hirsel, places["workshop"], token)
        with tempfile.TemporaryFile() as log, subprocess.Popen(
            [executable, f"--port={driver_port}"], stdout=log, stderr=subprocess.STDOUT,
        ) as process:
            try:
                driver.wait_ready(process)
                result = driver.run_probe({"browserName": browser, option: options}, origin, source, private, token)
            except (OSError, RuntimeError):
                log.seek(0)
                print(log.read().decode(errors="replace"), file=sys.stderr, end="")
                raise
            finally:
                terminate_child(process, executable)

    for message in result["messages"]:
        print(message)
    if not result["passed"]:
        print(f"FAIL: {result['error']}", file=sys.stderr)
        return 1
    print("PASS")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(f"FAIL: {error}")
