"""Verify a private daily export and restore only into a new directory."""
import argparse
import hashlib
import json
import re
import tempfile
import zipfile
from snapshot_checks import validate_history, validate_minutes, KYIV
from datetime import datetime, timedelta, timezone
from itertools import groupby
from pathlib import Path


FILES = {"state": {"days", "locations", "logs"},
         "season": {"daily_plans", "seasons"},
         "actual_history": {"version", "locations"}}
LIMIT = 64 * 1024 * 1024


def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate JSON field")
    return obj


def reject_constant(_):
    raise ValueError("Non-finite JSON value")


def read_snapshot(path):
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if len(names) != len(set(names)) or not {"snapshot.json","SHA256SUMS"} <= set(names):
            raise ValueError("Missing or duplicate archive member")
        if set(names) - {"snapshot.json", "SHA256SUMS", "README.txt"}:
            raise ValueError("Unexpected archive member")
        if sum(s.file_size for s in z.infolist()) > LIMIT:
            raise ValueError("Snapshot exceeds restore limit")
        raw = z.read("snapshot.json")
        expected = hashlib.sha256(raw).hexdigest() + "  snapshot.json"
        if z.read("SHA256SUMS").decode("ascii").strip() != expected:
            raise ValueError("Snapshot checksum mismatch")
        if z.testzip() is not None:
            raise ValueError("Damaged archive")
    obj = json.loads(raw, object_pairs_hook=unique_object, parse_constant=reject_constant)
    if not isinstance(obj,dict) or type(obj.get("version")) is not int or obj["version"] not in (1,2) or not isinstance(obj.get("source"),str) or not re.fullmatch("[a-f0-9]{40}", obj["source"]):
        raise ValueError("Unsupported snapshot")
    data = obj.get("data")
    if not isinstance(data, dict) or set(data) != set(FILES):
        raise ValueError("Incomplete data sets")
    for name, keys in FILES.items():
        if not isinstance(data[name],dict) or not keys <= data[name].keys():
            raise ValueError("Invalid " + name)
        for key in keys - {"version"}:
            if not isinstance(data[name][key], list if key == "logs" else dict):
                raise ValueError("Invalid data structure")
    if type(data["actual_history"]["version"]) is not int or data["actual_history"]["version"] != 1:
        raise ValueError("Unexpected history version")
    validate_history(data["actual_history"], legacy=obj["version"]==1)
    if obj["version"] == 2:
        validate_minutes(obj.get("public_actual"))
    return obj


def check_daily_name(path, snapshot):
    """The daily slot belongs to the Kyiv capture date, even before UTC midnight."""
    name = Path(path).name
    if not re.fullmatch(r"Nashe-Svitlo-\d{4}-\d{2}-\d{2}-v2\.zip", name):
        return
    if snapshot["version"] != 2:
        raise ValueError("Daily v2 slot requires a v2 snapshot")
    stamp = datetime.fromisoformat(snapshot["public_actual"]["captured_at"])
    if stamp.tzinfo is None or name != f"Nashe-Svitlo-{stamp.astimezone(KYIV).date()}-v2.zip":
        raise ValueError("Daily snapshot date differs from Kyiv capture date")


def restore(path, destination, reference=None):
    obj = read_snapshot(path)
    if reference is not None:
        check_daily_name(path, obj)
    destination = Path(destination)
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("Choose a new directory")
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        folder = Path(tmp)/"state"
        folder.mkdir(mode=0o700)
        for name, content in obj["data"].items():
            out = folder/(name+".json")
            out.write_text(json.dumps(content, ensure_ascii=False, allow_nan=False)+"\n", encoding="utf-8")
            if json.loads(out.read_text(encoding="utf-8")) != content:
                raise ValueError("Failed readback")
            if reference is not None:
                original = json.loads((Path(reference)/out.name).read_text(encoding="utf-8"),
                                      object_pairs_hook=unique_object, parse_constant=reject_constant)
                if json.dumps(original, sort_keys=True) != json.dumps(content, sort_keys=True):
                    raise ValueError("Source differs for " + name)
        if obj["version"] == 2:
            # Never mix an unfinished UTC day into committed local-day totals.
            extra = Path(tmp)/"public_actual.json"
            extra.write_text(json.dumps(obj["public_actual"],allow_nan=False)+"\n",encoding="utf-8")
            if json.loads(extra.read_text()) != obj["public_actual"]:
                raise ValueError("Failed minute history readback")
        destination.mkdir(mode=0o700)
        try:
            folder.rename(destination/"state")
            if obj["version"] == 2:
                extra.rename(destination/extra.name)
        except OSError:
            if not folder.exists():
                (destination/"state").rename(folder)
            destination.rmdir()
            raise
    return obj["source"]


def gap_summary(days, captured):
    """Classify incomplete intervals within the elapsed Kyiv day, without imputing supply."""
    end = captured.astimezone(timezone.utc).replace(second=0, microsecond=0)
    start = end.astimezone(KYIV).replace(hour=0, minute=0).astimezone(timezone.utc)
    series = []
    while start < end:
        offset = start.hour * 60 + start.minute
        length = min(1440 - offset, int((end - start).total_seconds() // 60))
        block = days.get(start.date().isoformat(), "0" * 1440)
        series.append(block[offset:offset + length])
        start += timedelta(minutes=length)
    raw = "".join(series).translate(str.maketrans("45", "12"))
    runs = [(mode, len(list(group))) for mode, group in groupby(raw)]
    result = dict(between_changes=0, same_state=0, unresolved=0)
    for i, (mode, size) in enumerate(runs):
        if mode != "0":
            continue
        left = runs[i - 1][0] if i else None
        right = runs[i + 1][0] if i + 1 < len(runs) else None
        if left in ("1", "2") and right in ("1", "2"):
            result["same_state" if left == right else "between_changes"] += size
        else:
            result["unresolved"] += size
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--reference", type=Path, help="state directory at the original commit")
    parser.add_argument("--gaps", action="store_true", help="Show aggregate unknown minutes in the captured Kyiv day")
    args = parser.parse_args(argv)
    source = restore(args.archive, args.destination, args.reference)
    minute_file = args.destination / "public_actual.json"
    print("Restored three Git data sets from", source)
    if minute_file.is_file():
        print("Restored public minute history separately (v2)")
        if args.gaps:
            data = json.loads(minute_file.read_text(encoding="utf-8"))
            captured = datetime.fromisoformat(data["captured_at"])
            for key, location in sorted(data["locations"].items()):
                print(key, json.dumps(gap_summary(location["days"], captured), sort_keys=True))
    elif args.gaps:
        print("No public minute history in this v1 archive")


if __name__ == "__main__":
    main()
