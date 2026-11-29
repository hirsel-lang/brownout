"""Run the Brownout probe in a headless browser through native WebDriver."""

import argparse
import json
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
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

    def run_probe(self, capabilities, origin, source, private):
        session = self.request("POST", "/session", {"capabilities": {"alwaysMatch": capabilities}})
        path = f"/session/{session['sessionId']}"
        browser = session["capabilities"]
        print(f"Browser: {browser['browserName']} {browser['browserVersion']}", flush=True)
        try:
            # This plain-text asset gives the probe the lobby origin without
            # running the renderer or opening another game session.
            self.request("POST", path + "/url", {"url": origin + "/abi.hirsel"})
            self.request("POST", path + "/timeouts", {"script": None})
            return self.request("POST", path + "/execute/async", {
                "script": RUN_PROBE,
                "args": [source, origin, private],
            })
        finally:
            self.request("DELETE", path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", nargs="?", type=int, default=8080,
                        help="port of the local Brownout lobby; the public arena listens on 8097")
    parser.add_argument("--private", metavar="CODE:PASSCODE",
                        help="also join this private arena, created through the lobby and running")
    parser.add_argument("--driver", choices=("chromedriver", "geckodriver"),
                        help="WebDriver binary on PATH (default: first available)")
    parser.add_argument("--browser-binary", help="browser executable if outside its default location")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("port must be between 1 and 65535")
    private = None
    if args.private:
        code, sep, passcode = args.private.partition(":")
        if not sep or not code:
            parser.error("--private takes CODE:PASSCODE")
        private = {"code": code, "passcode": passcode}

    names = (args.driver,) if args.driver else ("chromedriver", "geckodriver")
    for name in names:
        executable = shutil.which(name)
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
        options["binary"] = str(Path(args.browser_binary).resolve())

    source = Path(__file__).with_name("browser_probe.js").read_text(encoding="utf-8")
    origin = "http://127.0.0.1" if args.port == 80 else f"http://127.0.0.1:{args.port}"
    with socket.socket() as reserved:
        reserved.bind(("127.0.0.1", 0))
        driver_port = reserved.getsockname()[1]
    driver = WebDriver(driver_port)
    with tempfile.TemporaryFile() as log, subprocess.Popen(
        [executable, f"--port={driver_port}"], stdout=log, stderr=subprocess.STDOUT,
    ) as process:
        try:
            driver.wait_ready(process)
            result = driver.run_probe({"browserName": browser, option: options}, origin, source, private)
        except (OSError, RuntimeError):
            log.seek(0)
            print(log.read().decode(errors="replace"), file=sys.stderr, end="")
            raise
        finally:
            if process.poll() is None:
                process.terminate()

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
    except (OSError, RuntimeError) as error:
        sys.exit(f"FAIL: {error}")
