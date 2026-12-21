"""Pin private executable content without publishing modules or bindings."""
import hashlib
import json
from pathlib import Path


def revision(main, modules):
    executable = {k: v for k, v in modules.items() if v[0] != "application/source-map"}
    if main not in executable or "javascript" not in executable[main][0]:
        raise ValueError("Missing collector entry point")
    # Include names and MIME types in the digest, never in the public report.
    items = sorted((k, mime, hashlib.sha256(data).hexdigest())
                   for k, (mime, data) in executable.items())
    raw = json.dumps([main, items], separators=(",", ":")).encode()
    return {"format": 1, "modules": len(items), "sha256": hashlib.sha256(raw).hexdigest()}


def verify(actual, lock):
    if not lock.is_file():
        raise RuntimeError("missing_collector_lock")
    if json.loads(lock.read_text()) != actual:
        raise RuntimeError("unreviewed_collector_revision")
    return "verified"


def inspect_active(cf, dep):
    active = dep.active_version()
    if active != dep.latest_version():
        raise RuntimeError("private_latest_not_active")
    name, modules = cf.download()
    if dep.active_version() != active or dep.latest_version() != active:
        raise RuntimeError("private_version_changed_during_read")
    actual = revision(name, modules)
    print("PRIVATE_REVISION " + json.dumps(actual), flush=True)
    lock = Path(__file__).resolve().parents[1] / "cloudflare" / "collector.lock.json"
    print("PRIVATE_REVISION_STATUS " + verify(actual, lock), flush=True)
    return name, modules


def restore_drill(cf, main, modules):
    """Round-trip the real upload body in memory only, before synthetic probes."""
    try:
        content_type, body = cf.encode_content(main, modules)
        entry, unpacked = cf.decode_content(content_type, body, restore=True)
        expected = {name: value for name, value in modules.items()
                    if value[0] != "application/source-map"}
        if entry != main or unpacked.keys() != expected.keys():
            raise ValueError
        for name, (mime, data) in expected.items():
            # The uploader explicitly sets JS parts to module MIME.
            target = "application/javascript+module" if name == main or name.endswith((".js", ".mjs")) else mime
            if unpacked[name] != (target, data):
                raise ValueError
    except Exception:
        # Never propagate parser details containing private payloads.
        raise RuntimeError("collector_restore_mismatch") from None
    print("PRIVATE_RESTORE verified", flush=True)
    return entry, unpacked
