"""Read-only cycle diagnostics. Return only bounded categories and counts."""
from collections import Counter
from datetime import datetime, timedelta, timezone
import math


def valid(value):
    return type(value) in (int, float) and math.isfinite(value)


def age(stamp, now):
    try:
        return (now - datetime.fromisoformat(stamp.replace("Z", "+00:00"))).total_seconds()
    except (AttributeError, ValueError, TypeError, OverflowError):
        return None


def dp3_supply_path(frame, power):
    """Relate a genuine DP3 decision to the archive cursor and preceding ten minutes.

    The gateway can confirm a run later. A gap here is provisional, never a
    reason to change history or extend a previous supply decision.
    """
    if power != "available":
        return power
    row = frame["devices"]["dacha:dp3"]
    actual = frame.get("actual")
    if not isinstance(actual, dict):
        actual = {}
    if valid(actual.get("generatorSince")):
        return "generator"
    mode = row.get("supplyMode")
    if mode in ("1", "2"):
        decision = "classified"
    elif mode != "0":
        decision = "unreported"
    elif row["inputW"] == row["outputW"] == 0:
        decision = "ambiguous-idle"
    elif row["inputW"] <= 10 and 2 < row["outputW"] - row["inputW"] < 50:
        decision = "ambiguous-low-load"
    else:
        decision = "ambiguous-other"

    locations = actual.get("locations")
    history = locations.get("dacha") if isinstance(locations, dict) else None
    cursor = history.get("lastAt") if isinstance(history, dict) else None
    if not valid(cursor):
        return decision + "/no-cursor"
    sample = datetime.fromisoformat(row["updatedAt"].replace("Z", "+00:00")).astimezone(timezone.utc)
    stamp = round(sample.timestamp() * 1000)
    if stamp != cursor:
        return decision + ("/history-behind" if stamp > cursor else "/older-sample")

    days, coverage = history.get("days"), history.get("coverage")
    if not isinstance(days, dict) or not isinstance(coverage, dict):
        return decision + "/current/unverified"
    for n in range(1, 11):
        minute = sample - timedelta(minutes=n)
        key, index = minute.date().isoformat(), minute.hour * 60 + minute.minute
        bins, contact = days.get(key), coverage.get(key)
        if (not isinstance(bins, str) or len(bins) != 1440 or bins[index] not in "012345"
                or not isinstance(contact, str) or len(contact) != 1440 or contact[index] not in "01"):
            return decision + "/current/unverified"
        if bins[index] != "0" or contact[index] != "1":
            return decision + "/current/no-continuous-gap"
    return decision + "/current/contact-gap-10m"


def dp3_idle_path(frame, decision, now):
    """Lag to cycle publication is distinct from the private AC packet skew."""
    if not decision.startswith(("classified/current/", "ambiguous-idle/current/")):
        return None
    row = frame["devices"]["dacha:dp3"]
    if row.get("source") != "private-mqtt" or row.get("inputW") != 0 or row.get("outputW") != 0:
        return None
    mode = {"1": "supplied", "2": "battery", "0": "unknown"}.get(row.get("supplyMode"))
    sample = age(row.get("updatedAt"), now)
    emitted = age(frame.get("mqttCollectionAt"), now)
    if not mode or sample is None or emitted is None or not 0 <= sample <= 240:
        return None
    lag = round((sample-emitted)*1000)
    group = "outside" if lag < 0 or lag > 70000 else "0-30s" if lag <= 30000 else "over30-70s"
    return group + "/" + mode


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
    reason = row.get("poEvidenceReason")
    if reason in ("power-stuck", "history-unavailable", "no-matching-sample"):
        return reason
    # A flat power stream can still have a usable SOC trend. Only count
    # unresolved decisions here, after the known-supply guard above.
    if (row.get("poPowerStuck") is True and
            reason in ("soc-window-unknown", "soc-unconfirmed", "soc-window", "soc-trend")):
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


def river_gateway(frame, now, path):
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
    return gateway


def river_clock_path(frame, private, now, path):
    """Keep gateway evidence even when field ages belong to a different cycle."""
    collector = age(private.get("lastAttemptAt"), now)
    gateway = age(frame.get("mqttCollectionAt"), now)
    if collector is None or collector < 0 or gateway is None:
        clocks = "unverified"
    elif path[0] != "unverified":
        clocks = "paired"
    elif collector == gateway:
        clocks = "different-id"
    else:
        clocks = "collector-ahead" if collector < gateway else "collector-behind"
    return "/".join((clocks, path[1], river_gateway(frame, now, path)))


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
    gateway = river_gateway(frame, now, path)
    return "/".join((*path, oldest, gateway))


def cycle_diagnostics(paths):
    """Count one decision per cycle. No observations means no percentage."""
    modes, unknown_soc, river = Counter(), Counter(), Counter()
    delivery, dp3, clocks = Counter(), Counter(), Counter()
    idle = Counter()
    for cycle in paths.values():
        dp3[cycle["dp3_supply"]] += 1
        if cycle.get("dp3_idle"):
            idle[cycle["dp3_idle"]] += 1
        clocks[cycle["river_clocks"]] += 1
        mode = cycle["po_mode"]
        modes[mode] += 1
        if mode in ("power-stuck", "history-unavailable", "no-matching-sample", "other-unknown"):
            unknown_soc[mode + "/" + cycle["po_soc"][1]] += 1
        river[cycle["river_age_path"]] += 1
        delivery[cycle["river_delivery"]] += 1
    unknown = sum(unknown_soc.values())
    return {"cycles": len(paths), "po_modes": dict(modes), "po_unknown": unknown,
            "po_stuck_pct_of_unknown": round(100 * modes["power-stuck"] / unknown, 2) if unknown else None,
            "po_unknown_by_soc": dict(unknown_soc), "river_pair_age": dict(river),
            "river_delivery": dict(delivery), "dp3_supply": dict(dp3), "dp3_idle": dict(idle), "river_clocks": dict(clocks)}
