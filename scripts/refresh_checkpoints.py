"""Keep successful clock-only refreshes off main between hourly snapshots."""
import json
import os
import subprocess
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

BRANCH = "refs/heads/refresh-checkpoints"
HEALTH = "state/workflow_health.json"
STATE = "state/state.json"
STEPS = {"unit_tests", "outage_refresh", "validation", "deployment", "live_verification"}
CLOCKS = {"attempted_at", "checked_at", "data_seen_at"}


def git(*args, data=None):
    return subprocess.run(["git", *args], input=data, text=True, capture_output=True,
                          check=True, timeout=25).stdout.strip()


def timestamp(value):
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError("missing time zone")
    return parsed


def clocks_only(old, new, path=()):
    if type(old) is not type(new):
        return False
    if isinstance(old, dict):
        return old.keys() == new.keys() and all(
            clocks_only(old[k], new[k], (*path, k)) for k in old)
    if isinstance(old, list):
        return len(old) == len(new) and all(
            clocks_only(a, b, (*path, i)) for i, (a, b) in enumerate(zip(old, new)))
    if old == new:
        return True
    return (len(path) >= 3 and path[-3] == "source_reports" and path[-1] in CLOCKS
            and timestamp(old) <= timestamp(new))


def eligible(before, after, old, new):
    for report in (before, after):
        if not isinstance(report, dict) or report.keys() != STEPS | {"checked_at", "run_id", "run_attempt"}:
            return False
        if any(report[key] != "success" for key in STEPS):
            return False
    start, end = (timestamp(r["checked_at"]) for r in (before, after))
    kyiv = ZoneInfo("Europe/Kyiv")
    return (timedelta() < end - start < timedelta(hours=1)
            and start.astimezone(kyiv).date() == end.astimezone(kyiv).date()
            and clocks_only(old, new))


def read(ref, path):
    return json.loads(git("show", f"{ref}:{path}"))


def latest():
    if not git("ls-remote", "--heads", "origin", BRANCH):
        return None
    git("fetch", "--no-tags", "--depth=1", "origin", BRANCH)
    return git("rev-parse", "FETCH_HEAD")


def subject(base):
    return "Successful checks for " + git("rev-parse", f"{base}:{STATE}")


def save(base, generated, paths):
    if HEALTH not in paths or not set(paths) <= {HEALTH, STATE}:
        return False
    try:
        if not eligible(read(base, HEALTH), read(generated, HEALTH),
                        read(base, STATE), read(generated, STATE)):
            return False
        parent = latest()
        if not git("ls-remote", "origin", "refs/heads/main").startswith(base + "\t"):
            return False
        entries = git("ls-tree", generated + ":state", "--", "state.json", "workflow_health.json")
        tree = git("mktree", data=entries + "\n")
        parents = ["-p", parent] if parent else []
        commit = git("commit-tree", tree, *parents, "-m", subject(base))
        git("push", "origin", f"{commit}:{BRANCH}")
        print("Successful checks recorded on refresh-checkpoints")
        return True
    except (OSError, subprocess.SubprocessError, ValueError, TypeError):
        print("Checkpoint unavailable, persisting to main")
        return False


def restore(old):
    if not os.getenv("GITHUB_WORKFLOW_REF", "").endswith("/.github/workflows/refresh.yml@refs/heads/main"):
        return old
    try:
        ref = latest()
        if ref and git("log", "-1", "--format=%s", ref) == subject("HEAD"):
            new = read(ref, "state.json")
            if eligible(read("HEAD", HEALTH), read(ref, "workflow_health.json"), old, new):
                print("Restored source check times from refresh-checkpoints")
                return new
    except (OSError, subprocess.SubprocessError, ValueError, TypeError):
        print("Checkpoint unavailable, using main")
    return old
