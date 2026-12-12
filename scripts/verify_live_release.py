"""Verify the deployed Pages files against the actual validated build.

Uses only public URLs and logs filenames / status, never JSON data or secrets.
"""
import os
import time
import urllib.parse
import urllib.request
from pathlib import Path

ASSETS = (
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
    mismatches = []
    for name in names:
        path = root / name
        if not path.is_file():
            mismatches.append(name)
            continue
        url = urllib.parse.urljoin(base, name) + "?" + urllib.parse.urlencode({"verify": nonce})
        try:
            if fetch(url) != path.read_bytes():
                mismatches.append(name)
        except (OSError, ValueError):
            mismatches.append(name)
    return mismatches

def main():
    base = validate_base(os.environ.get("PAGE_URL", ""))
    root = Path("site")
    run = os.environ.get("GITHUB_RUN_ID", "local")
    for attempt in range(1, 9):
        mismatches = verify_once(base, root, f"{run}-{attempt}")
        if not mismatches:
            print("Live application, service worker, assets and schedule data match the validated build.")
            return 0
        print("Unverified files:", ", ".join(mismatches), flush=True)
        if attempt < 8:
            time.sleep(5)
    print("::error::Published files do not match the validated build.")
    return 1

if __name__ == "__main__":
    raise SystemExit(main())
