"""Read-only cycle diagnostics. Return only bounded categories and counts."""
from collections import Counter
from datetime import datetime
import math


def valid(value):
    return type(value) in (int, float) and math.isfinite(value)


def age(stamp, now):
    try:
        return (now - datetime.fromisoformat(stamp.replace("Z", "+00:00"))).total_seconds()
    except (AttributeError, ValueError, TypeError, OverflowError):
        return None


def powerocean_mode(row, now):
    """Use the gateway's supply decision, not battery direction or SOC availability."""
    if (not isinstance(row, dict) or row.get("source") != "private-mqtt"
            or row.get("estimated") or row.get("retained")):
        return "unavailable"
    elapsed = age(row.get("updatedAt"), now)
    if elapsed is None or not 0 <= elapsed <= 240:
        return "unavailable"
    if row.get("socOnly") or not any(valid(row.get(field)) for field in
                                     ("batteryW", "inputW", "outputW", "gridW", "homeW", "solarW")):
        return "no-power-fields"
    if row.get("supplyMode") in ("1", "2"):
        return "known"
    if row.get("supplyMode") != "0":
        return "unclassified"
    # The worker also sets this reason when raw history cannot be read.
    if row.get("poEvidenceReason") == "power-stuck":
        return "power-stuck"
    return "other-unknown"


def river_packet(frame, private):
    """Whether the collector reports both fields in the matching cycle."""
    stamp = frame.get("mqttCollectionAt")
    if not stamp or stamp != private.get("lastAttemptAt"):
        return "unverified"
    report = private.get("river2")
    missing = report.get("missing") if isinstance(report, dict) else None
    if not isinstance(missing, list) or not all(isinstance(k, str) for k in missing):
        return "unreported"
    count = sum(key in missing for key in ("inputW", "outputW"))
    return ("both", "partial", "neither")[count]


def river_delivery(frame, private, now, path):
    """Separate fields in this packet from the collector's cache at probe time."""
    packet = river_packet(frame, private)
    if packet == "unverified":
        return packet
    report = private.get("river2")
    if not isinstance(report, dict):
        report = {}

    # The reported field ages are frozen at collection. A later gateway
    # response must not make the earlier observations younger.
    pair = river_field_ages(private)
    elapsed = age(private.get("lastAttemptAt"), now)
    projected = "unreported"
    if pair and elapsed is not None and elapsed >= 0:
        projected = "within-ttl" if max(pair) + elapsed <= 240 else "over-ttl"

    cached = age(report.get("cachedUpdatedAt"), now)
    row = (frame.get("devices") or {}).get("solovky:r2") or {}
    gateway = age(row.get("updatedAt"), now)
    clock = "unverified"
    if (report.get("cachedComplete") is True and cached is not None and cached >= 0
            and row.get("source") == "private-mqtt" and gateway is not None and gateway >= 0):
        clock = "same-clock" if cached == gateway else (
            "older-gateway" if gateway > cached else "newer-gateway")
    return "/".join((*path, packet, projected, clock))


def river_field_ages(private):
    fields = (private.get("fieldCacheStatus") or {}).get("solovky:r2") or {}
    pair = [fields.get(key) for key in ("inputW", "outputW")]
    return pair if all(valid(v) and v >= 0 for v in pair) else None


def river_age_path(frame, private, now, path):
    """Bucket the oldest collector field and the gateway clock at the same probe."""
    if path[0] == "unverified":
        return "unverified"
    pair = river_field_ages(private)
    if not pair:
        oldest = "unreported"
    elif max(pair) > 240:
        oldest = "expired"
    else:
        oldest = "0-120s" if max(pair) <= 120 else "over120-240s"
    row = (frame.get("devices") or {}).get("solovky:r2") or {}
    elapsed = age(row.get("updatedAt"), now)
    if not row:
        gateway = "absent"
    elif row.get("source") != "private-mqtt":
        gateway = "other-source"
    elif elapsed is None or elapsed < 0:
        gateway = "invalid-clock"
    elif elapsed > 240:
        gateway = "expired"
    elif row.get("estimated") or row.get("socOnly") or path[1] == "missing":
        gateway = "partial"
    else:
        gateway = "fresh"
    return "/".join((*path, oldest, gateway))


def cycle_diagnostics(paths):
    """Count one decision per cycle. No observations means no percentage."""
    modes, unknown_soc, river = Counter(), Counter(), Counter()
    delivery = Counter()
    for cycle in paths.values():
        mode = cycle["po_mode"]
        modes[mode] += 1
        if mode in ("power-stuck", "other-unknown"):
            unknown_soc[mode + "/" + cycle["po_soc"][1]] += 1
        river[cycle["river_age_path"]] += 1
        delivery[cycle["river_delivery"]] += 1
    unknown = modes["power-stuck"] + modes["other-unknown"]
    return {"cycles": len(paths), "po_modes": dict(modes), "po_unknown": unknown,
            "po_stuck_pct_of_unknown": round(100 * modes["power-stuck"] / unknown, 2) if unknown else None,
            "po_unknown_by_soc": dict(unknown_soc), "river_pair_age": dict(river),
            "river_delivery": dict(delivery)}
