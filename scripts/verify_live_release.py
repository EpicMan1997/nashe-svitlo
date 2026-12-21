"""Verify the deployed Pages files against the actual validated build.

Uses only public URLs and logs filenames / status, never JSON data or secrets.
"""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
from datetime import datetime, timezone
import json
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


def schedule_timing(data, verified_at, *, events=None):
    """Bound delivery from the start of this collection, never provider publication."""
    started = datetime.fromisoformat(data["updated_at"])
    delay = (verified_at - started).total_seconds()
    if delay < 0:
        raise ValueError("future schedule")
    metrics = {"collection_to_verification_s": round(delay), "new_events": 0,
               "first_match_to_decision_max_s": None, "address_conflicts": 0}
    for key, location in data["locations"].items():
        for target in (data["today_date"], data["tomorrow_date"]):
            day = location["days"].get(target, {})
            if target == data["today_date"] and day.get("address_conflict") is True:
                metrics["address_conflicts"] += 1
            if not any(event.get("date") == target and event.get("kind") in ("changed","published")
                       and event.get("after") == day.get("outages")
                       and event.get("at") == started.isoformat(timespec="minutes")
                       for event in location.get("logs", [])):
                continue
            metrics["new_events"] += 1
            waits = []
            for name, observation in day.get("source_observations", {}).items():
                if name not in day.get("sources", []):
                    continue
                if json.loads(observation["fingerprint"]) != day.get("outages"):
                    continue
                seen = datetime.fromisoformat(observation["first_seen"])
                gap = (started.replace(second=0, microsecond=0) - seen).total_seconds()
                if gap >= 0:
                    waits.append(int(gap))
            if waits:
                metrics["first_match_to_decision_max_s"] = max(
                    metrics["first_match_to_decision_max_s"] or 0, max(waits))
            if events is not None and key in {"dacha", "home", "solovky", "naumenky"}:
                events.append({"location": key, "date": target,
                               "first_match_to_decision_s": max(waits, default=None),
                               "collection_to_verification_s": round(delay),
                               "address_plan": day.get("address_plan") is True})
    return metrics


def report_schedule_timing(root):
    try:
        data = json.loads((root / "data.json").read_text(encoding="utf-8"))
        events = []
        metrics = schedule_timing(data, datetime.now(timezone.utc), events=events)
    except (KeyError, TypeError, ValueError, OSError, AttributeError, OverflowError):
        print("::warning::Schedule timing unavailable")
        return
    print("SCHEDULE_TIMING " + json.dumps(metrics))
    for event in events:
        print("SCHEDULE_EVENT_TIMING " + json.dumps(event))


def main():
    base = validate_base(os.environ.get("PAGE_URL", ""))
    root = Path("site")
    run = os.environ.get("GITHUB_RUN_ID", "local")
    for attempt in range(1, 9):
        mismatches = verify_once(base, root, f"{run}-{attempt}")
        if not mismatches:
            print("Live application, service worker, assets and schedule data match the validated build.")
            report_schedule_timing(root)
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
