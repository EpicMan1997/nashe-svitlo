"""Verify a private daily export and restore only into a new directory."""
import argparse
import hashlib
import json
import re
import tempfile
import zipfile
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
    obj = json.loads(raw, object_pairs_hook=unique_object)
    if type(obj.get("version")) is not int or obj["version"] != 1 or not re.fullmatch("[a-f0-9]{40}", obj["source"]):
        raise ValueError("Unsupported snapshot")
    data = obj["data"]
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
    return obj


def restore(path, destination, reference=None):
    obj = read_snapshot(path)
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
                original = json.loads((Path(reference)/out.name).read_text(encoding="utf-8"))
                if original != content:
                    raise ValueError("Source differs for " + name)
        destination.mkdir(mode=0o700)
        folder.rename(destination/"state")
    return obj["source"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--reference", type=Path, help="state directory at the original commit")
    args = parser.parse_args()
    print("Restored three data sets from", restore(args.archive,args.destination,args.reference))
