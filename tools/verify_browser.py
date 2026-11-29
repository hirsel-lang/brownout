"""Run the Brownout probe in a headless browser through native WebDriver."""

import argparse
import functools
import http.server
import json
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener


RUN_PROBE = """
const [source, origin, only, done] = arguments;
(async () => {
  if (location.origin !== origin) throw new Error(`Unexpected origin: ${location.origin}`);
  // Load the test module in this document without exposing it on a game route.
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try {
    const { runProbe } = await import(url);
    return await runProbe(only);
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

    def run_probe(self, capabilities, origin, source, landing, only):
        session = self.request("POST", "/session", {"capabilities": {"alwaysMatch": capabilities}})
        path = f"/session/{session['sessionId']}"
        browser = session["capabilities"]
        print(f"Browser: {browser['browserName']} {browser['browserVersion']}", flush=True)
        try:
            # This plain-text asset gives the probe the game origin without
            # running the renderer or opening a third game connection.
            self.request("POST", path + "/url", {"url": origin + landing})
            self.request("POST", path + "/timeouts", {"script": None})
            return self.request("POST", path + "/execute/async", {
                "script": RUN_PROBE,
                "args": [source, origin, only],
            })
        finally:
            self.request("DELETE", path)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", nargs="?", type=int, default=8097,
                        help="port of the fresh local Brownout server with custom bots enabled")
    parser.add_argument("--driver", choices=("chromedriver", "geckodriver"),
                        help="WebDriver binary on PATH (default: first available)")
    parser.add_argument("--browser-binary", help="browser executable if outside its default location")
    parser.add_argument("--static", action="store_true",
                        help="serve web/ from this script and run only the music check, without a game server")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("port must be between 1 and 65535")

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
    site = None
    if args.static:
        web = Path(__file__).resolve().parent.parent / "web"
        handler = functools.partial(Quiet, directory=str(web))
        site = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=site.serve_forever, daemon=True).start()
        args.port = site.server_address[1]
    landing, only = ("/wire.js", "music") if args.static else ("/abi.hirsel", None)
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
            result = driver.run_probe({"browserName": browser, option: options}, origin, source, landing, only)
        except (OSError, RuntimeError):
            log.seek(0)
            print(log.read().decode(errors="replace"), file=sys.stderr, end="")
            raise
        finally:
            if process.poll() is None:
                process.terminate()
            if site:
                site.shutdown()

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
