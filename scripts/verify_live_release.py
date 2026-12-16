"""Verify the deployed Pages files against the actual validated build.

Uses only public URLs and logs filenames / status, never JSON data or secrets.
"""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ASSETS = (
    "case-study/index.html", "case-study/story.css", "case-study/story.js",
    "version.json", "index.html", "ecoflow.css", "ecoflow.js", "ecoflow-live.js",
    "sw.js", "manifest.webmanifest", "data.json", "ecoflow-live-config.json",
    "favicon.svg", "touch-bulb-v2.png", "pwa-icon-192.svg", "pwa-icon-512.svg",
)
OPTIONAL = ("ecoflow-snapshot.json", "actual-history.json", "season.json")

def validate_base(url):
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("Invalid production HTTPS URL")
    return url.rstrip("/") + "/"

def verify_once(base, root, nonce, fetch=None):
    if fetch is None:
        def fetch(url):
            request = urllib.request.Request(url, headers={"Cache-Control": "no-cache", "User-Agent": "NasheSvitloRelease/1.0"})
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.read(8 * 1024 * 1024 + 1)
    names = ASSETS + tuple(name for name in OPTIONAL if (root / name).is_file())

    def matches(name):
        path = root / name
        try:
            if not path.is_file():
                return False
            url = urllib.parse.urljoin(base, name) + "?" + urllib.parse.urlencode({"verify": nonce})
            return fetch(url) == path.read_bytes()
        except (HTTPException, OSError, ValueError):
            return False

    # Each attempt checks a complete build. Keep diagnostics in manifest order.
    with ThreadPoolExecutor(max_workers=4) as pool:
        return [name for name, ok in zip(names, pool.map(matches, names)) if not ok]

def measure_schedule(base):
    """Diagnose conditional GET support without making a CDN optimization a release gate."""
    def request(headers):
        url = urllib.parse.urljoin(base, 'data.json') + '?t=' + str(time.time_ns())
        return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=6)
    try:
        with request({}) as response:
            tag = response.headers.get('ETag')
            size = len(response.read(8 * 1024 * 1024))
        if not tag:
            print("Schedule server returned no validator")
            return
        try:
            with request({'If-None-Match': tag}) as response:
                print("Schedule repeat GET status", response.status)
        except urllib.error.HTTPError as error:
            with error:
                if error.code != 304:
                    raise
                print("Schedule repeat GET status 304, saved bytes", size)
    except (HTTPException, OSError, ValueError):
        print("Schedule repeat GET unavailable")


def main():
    base = validate_base(os.environ.get("PAGE_URL", ""))
    root = Path("site")
    run = os.environ.get("GITHUB_RUN_ID", "local")
    for attempt in range(1, 9):
        mismatches = verify_once(base, root, f"{run}-{attempt}")
        if not mismatches:
            print("Live application, service worker, assets and schedule data match the validated build.")
            if os.environ.get("GITHUB_EVENT_NAME") == "push":
                measure_schedule(base)
            return 0
        print("Unverified files:", ", ".join(mismatches), flush=True)
        if attempt < 8:
            time.sleep(5)
    print("::error::Published files do not match the validated build.")
    return 1

if __name__ == "__main__":
    raise SystemExit(main())
