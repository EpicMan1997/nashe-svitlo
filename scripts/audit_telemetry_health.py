"""Read-only aggregate production telemetry audit. Never print watts, SOC or credentials."""
import json
import math
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from itertools import groupby
from zoneinfo import ZoneInfo
from check_powerocean_health import fetch, age, signal_states
from check_live_status import delta_pro_signals, measured, powerocean_observation

STATIONS=("dacha:dp3","dacha:d2","dacha:d3p","dacha:r3pw","home:po","solovky:d2","solovky:r2","naumenky:d2")
FIELDS=("socPercent","inputW","outputW")
def valid(value):
    return type(value) in (int,float) and math.isfinite(value)
def summarize(health, frame, private, now):
    devices=frame.get("devices") or {}
    cache=private.get("fieldCacheStatus") or {}
    rows={}
    for key in STATIONS:
        reading=devices.get(key) or {}
        if not isinstance(reading,dict): reading={}
        elapsed=age(reading.get("updatedAt"),now)
        source=reading.get("source")
        ttl=240 if source=="private-mqtt" else 150
        field_ages=cache.get(key) or {}
        rows[key]={
            "missing":[field for field in FIELDS if not valid(reading.get(field))],
            "fresh":elapsed is not None and 0<=elapsed<=ttl,
            "source":source if source in ("private-mqtt","official-api") else "none",
            "age_s":round(elapsed) if elapsed is not None else None,
            "estimated":reading.get("estimated") is True,
            "operation":reading.get("operation") if reading.get("operation") in ("charging","holding","discharging","unknown") else "unknown",
            "collector_fields":{k:round(v) for k,v in field_ages.items() if k in FIELDS+("gridW","homeW","batteryW","solarW") and valid(v)} if isinstance(field_ages,dict) else {},
        }
    problem=health.get("problem")
    allowed=("incomplete_telemetry","incomplete_devices","private_unavailable","private_invalid_data","network","timeout","rate_limited","api_error","invalid_data","missing_secrets","no_readings")
    if problem and problem not in allowed:
        problem="private_http_error" if str(problem).startswith("private_http_") else "other"
    cached=frame.get("cachedPowerOcean") or {}
    if not isinstance(cached,dict): cached={}
    cached_age=age(cached.get("socUpdatedAt",cached.get("updatedAt")),now)
    rows["home:po"]["separate_soc_fresh"]=measured(cached,now,("socPercent",),"socUpdatedAt")
    rows["home:po"]["separate_soc_age_s"]=round(cached_age) if cached_age is not None else None
    rows["solovky:r2"]["power_valid"]=measured(devices.get("solovky:r2"),now,("inputW","outputW"))
    return {"version":health.get("actualSupplyVersion") if type(health.get("actualSupplyVersion")) is int else None,"status":health.get("status") if health.get("status") in ("ok","degraded","unavailable") else "unknown","problem":problem,"devices":len(devices),"stations":rows}

def river_power_origin(frame, private, row):
    """Classify gateway watts against the collector report for the same cycle."""
    if row.get("power_valid") is False or not row["fresh"] or row["estimated"] or any(k in row["missing"] for k in ("inputW", "outputW")):
        return "missing"
    stamp = frame.get("mqttCollectionAt")
    if not stamp or private.get("lastAttemptAt") != stamp or row["source"] != "private-mqtt":
        return "unverified"
    missing = (private.get("river2") or {}).get("missing")
    if not isinstance(missing, list):
        return "unverified"
    if (frame.get("devices", {}).get("solovky:r2") or {}).get("retained") is True:
        return "retained"
    if any(k in missing for k in ("inputW", "outputW")):
        return "cached_or_partial"
    return "collector_and_gateway"

def cycle_evidence(frame, private, result, now):
    """Keep exact observation clocks in memory only. A cycle is not a measurement."""
    devices = frame.get("devices") or {}
    river = devices.get("solovky:r2") or {}
    stamp = frame.get("mqttCollectionAt")
    missing = (private.get("river2") or {}).get("missing")
    collector = "unverified"
    if stamp and stamp == private.get("lastAttemptAt") and isinstance(missing, list):
        collector = "partial_or_missing" if any(k in missing for k in ("inputW", "outputW")) else "both"
    origin = result["river2_power_origin"]
    river_at = None
    if origin == "collector_and_gateway":
        elapsed = age(river.get("updatedAt"), now)
        if elapsed is not None and 0 <= elapsed <= 240:
            river_at = datetime.fromisoformat(river["updatedAt"].replace("Z", "+00:00"))
    source, instant = powerocean_observation(frame, now)
    return collector, origin, river_at, source, instant


def evidence_counts(selected):
    """Report paired paths and distinct clocks without logging timestamps or readings."""
    paths, soc = Counter(), Counter()
    watts_seen, soc_seen = set(), set()
    for collector, origin, river_at, source, soc_at in selected.values():
        paths[collector + "/" + origin] += 1
        soc[source] += 1
        if river_at is not None:
            watts_seen.add(river_at)
        if soc_at is not None:
            soc_seen.add(soc_at)
    return {"cycles": len(selected), "river2_collector_gateway": dict(paths),
            "river2_distinct_paired": len(watts_seen), "powerocean_soc_sources": dict(soc),
            "powerocean_distinct_soc": len(soc_seen)}


def measurement_progress(delta_samples, selected):
    """Compare device clocks in collector order. Never advance from a cache hit."""
    fields = ("dp3_charge", "dp3_power", "powerocean_soc", "river2_power")
    counts = {field: Counter() for field in fields}
    latest = {}
    paired = set(delta_samples) & set(selected)
    for cycle in sorted(paired, key=lambda t: datetime.fromisoformat(t.replace("Z", "+00:00"))):
        delta = delta_samples[cycle]
        _, river, watts_at, soc, soc_at = selected[cycle]
        for field, (origin, instant), direct in (
            ("dp3_charge", delta["charge"], "available"),
            ("dp3_power", delta["power"], "available"),
            ("powerocean_soc", (soc, soc_at), "direct"),
            ("river2_power", (river, watts_at), "collector_and_gateway"),
        ):
            if origin != direct or instant is None:
                counts[field][origin if origin != direct else "missing"] += 1
                continue
            prior = latest.get(field)
            if prior is None:
                state = "baseline"
            elif instant > prior:
                state = "advanced"
            else:
                state = "repeated" if instant == prior else "regressed"
            if state in ("baseline", "advanced"):
                latest[field] = instant
            counts[field][state] += 1
    return {"cycles": len(paired), "unpaired": len(set(delta_samples) ^ set(selected)), **counts}


def delta_observation(frame, now):
    """Use separate observation clocks, never gateway response time."""
    row = (frame.get("devices") or {}).get("dacha:dp3") or {}
    states = delta_pro_signals(frame, now)
    observation = {}
    for field, status in states.items():
        stamp = row.get("updatedAt") if isinstance(row, dict) else None
        if field == "charge" and isinstance(row, dict):
            stamp = row.get("socUpdatedAt", stamp)
        instant = None if status == "missing" else datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        observation[field] = (status, instant)
    return observation


def delta_coverage(samples):
    """Count independent cycles and measurement clocks without publishing device data."""
    result = {"cycles": len(samples)}
    for field in ("charge", "power"):
        readings = [sample[field] for sample in samples.values()]
        result[field] = dict(Counter(status for status, _ in readings))
        result[field]["distinct"] = len({t for _, t in readings if t is not None})
    result["both"] = sum(all(sample[k][1] is not None for k in ("charge", "power"))
                         for sample in samples.values())
    return result


def record_paths(paths, frame, private, now):
    """Pair by collector ID. A subsequent unmatched poll cannot invalidate a pair."""
    stamp = frame.get("mqttCollectionAt")
    elapsed = age(stamp, now)
    if elapsed is None or not 0 <= elapsed <= 360:
        return False
    paired = private.get("lastAttemptAt") == stamp
    if paired or stamp not in paths:
        paths[stamp] = signal_states(private, frame, now)
    return True


def path_counts(paths):
    """Return aggregate evidence only, never sample times, wattage or percentages."""
    return {key: dict(Counter("/".join(cycle[key]) for cycle in paths.values()))
            for key in ("dp3_soc", "dp3_watts", "po_soc", "river_watts")}


def cycle_totals(cycles):
    """Count the last selected sample per cycle, using unrounded freshness flags."""
    powerocean_soc = river2_power = complete = 0
    for result in cycles.values():
        complete += result["status"] == "ok"
        po = result["stations"]["home:po"]
        direct_soc = po["fresh"] and not po["estimated"] and "socPercent" not in po["missing"]
        powerocean_soc += (result["soc_evidence"] in ("direct", "separate") if "soc_evidence" in result
                           else direct_soc or po["separate_soc_fresh"])
        # Includes still-valid cached watts. RIVER2_POWER_ORIGINS reports provenance.
        river2_power += result["river2_power_origin"] != "missing"
    return {"count": len(cycles), "complete": complete,
            "powerocean_soc": powerocean_soc, "river2_power": river2_power}

def gap_summary(series, contact):
    """Group within one Kyiv day. Contact changes do not split a supply gap."""
    gaps = []
    continuous = []
    boundaries = {key: {"minutes": 0, "with_contact": 0}
                  for key in ("same_state", "between_changes", "unresolved")}
    normalized = series.translate(str.maketrans("45", "12"))
    offset = 0
    for unknown, rows in groupby(zip(normalized, contact, strict=True), key=lambda row: row[0] == "0"):
        start = offset
        flags = [flag for _, flag in rows]
        offset += len(flags)
        if unknown:
            left = normalized[start-1] if start else None
            right = normalized[offset] if offset < len(normalized) else None
            bucket = "unresolved"
            if left in ("1", "2") and right in ("1", "2"):
                bucket = "same_state" if left == right else "between_changes"
            hits = flags.count("1")
            boundaries[bucket]["minutes"] += len(flags)
            boundaries[bucket]["with_contact"] += hits
            gaps.append((len(flags), hits))
            continuous.extend(sum(1 for _ in run) for flag, run in groupby(flags) if flag == "1")
    long_gaps = [(size, hits) for size, hits in gaps if size >= 30]
    return {
        "gap_boundaries": boundaries,
        "gap_count": len(gaps),
        "longest_unknown_with_contact": max(continuous, default=0),
        "contact_runs_30m_plus": sum(length >= 30 for length in continuous),
        "longest_gap": max((size for size, _ in gaps), default=0),
        "gaps_30m_plus": len(long_gaps),
        "minutes_in_gaps_30m_plus": sum(size for size, _ in long_gaps),
        "contact_minutes_in_gaps_30m_plus": sum(hits for _, hits in long_gaps),
    }


def history_quality(actual, now):
    """Aggregate the last complete Kyiv day and completed minutes today from UTC bins."""
    if not isinstance(actual, dict) or not isinstance(actual.get("locations"), dict):
        raise ValueError("missing history")
    zone = ZoneInfo("Europe/Kyiv")
    midnight = now.astimezone(zone).replace(hour=0, minute=0, second=0, microsecond=0)
    today = midnight.astimezone(timezone.utc)
    yesterday = (midnight - timedelta(days=1)).astimezone(timezone.utc)
    end = now.astimezone(timezone.utc).replace(second=0, microsecond=0)
    report = {}
    for place in ("dacha", "home", "solovky"):
        location = actual["locations"].get(place, {})
        days = location.get("days", {})
        coverage = location.get("coverage") or {}
        report[place] = {}
        for period, start, stop in (("yesterday", yesterday, today), ("today", today, end)):
            cursor, chunks, absent, invalid = start, [], 0, 0
            tracked = []
            while cursor < stop:
                utc_day = cursor.replace(hour=0, minute=0)
                until = min(stop, utc_day + timedelta(days=1))
                offset = cursor.hour * 60 + cursor.minute
                size = int((until - cursor).total_seconds() // 60)
                bins = days.get(cursor.date().isoformat())
                if bins is None:
                    absent += size
                    chunks.append("0" * size)
                elif not isinstance(bins, str) or len(bins) != 1440 or set(bins) - set("012345"):
                    invalid += size
                    chunks.append("0" * size)
                else:
                    chunks.append(bins[offset:offset + size])
                covered = coverage.get(cursor.date().isoformat())
                if isinstance(covered, str) and len(covered) == 1440 and not set(covered)-set("01"):
                    tracked.append(covered[offset:offset+size])
                else:
                    tracked.append("0"*size)
                cursor = until
            series = "".join(chunks)
            counts = Counter(series)
            # Positive contact is evidence. Empty coverage also includes pre-rollout time.
            contact = "".join(tracked)
            ambiguous = sum(v == "0" and c == "1" for v,c in zip(series, contact))
            report[place][period] = {
                "contact_minutes": contact.count("1"), "unknown_with_contact": ambiguous,
                "unknown_without_confirmed_contact": counts["0"]-ambiguous,
                "minutes": len(series), "inferred": counts["1"] + counts["2"],
                "confirmed": counts["4"] + counts["5"], "excluded": counts["3"],
                "unknown": counts["0"], "missing_minutes": absent, "invalid_minutes": invalid,
                **gap_summary(series, contact),
            }
    return report

def solovky_observation(frame, row):
    """Compare the DELTA 2 sample clock to the actual history cursor, without logging values."""
    reading = (frame.get("devices") or {}).get("solovky:d2") or {}
    # An official API poll time is not a DELTA 2 observation clock.
    if not row["fresh"] or row["estimated"] or row["source"] != "private-mqtt":
        return None, "unavailable", "unknown"
    # Retained packets can still be shown by the dashboard. They are not new evidence.
    if reading.get("retained") is True:
        return None, "retained", "unknown"
    at = datetime.fromisoformat(reading["updatedAt"].replace("Z", "+00:00"))
    if at.tzinfo is None:
        return None, "unavailable", "unknown"
    stamp = round(at.timestamp()*1000)
    actual = frame.get("actual") or {}
    cursor = ((actual.get("locations") or {}).get("solovky") or {}).get("lastAt")
    position = ("unknown" if not valid(cursor) else "current" if cursor == stamp
                else "older_sample" if cursor > stamp else "history_behind")
    # Mirror solovky:d2 thresholds in actual.mjs solely to identify ambiguous samples.
    i, o = reading.get("inputW"), reading.get("outputW")
    soc = reading.get("socPercent")
    if (reading.get("socOnly") is True or not valid(i) or not valid(o)
            or min(i, o) < 0 or max(i, o) > 20000):
        kind = "partial"
    elif i == o == 0 and valid(soc) and 0 <= soc <= 6:
        kind = "reserve"
    elif o == 0:
        kind = "decisive" if i == 0 or i >= 200 else "low_input"
    else:
        kind = "decisive" if i <= o*0.75 else "mixed_flow"
    return stamp, kind, position

def solovky_summary(observations):
    distinct = {}
    caught_up = set()
    behind = set()
    for stamp, kind, position in observations:
        if stamp is not None:
            if position == "history_behind":
                behind.add(stamp)
            elif position == "current" and stamp in behind:
                caught_up.add(stamp)
            distinct[stamp] = (kind, position)
    stamps = sorted(distinct)
    return {"probes":len(observations), "distinct":len(distinct),
            "repeats":sum(t is not None for t, _, _ in observations)-len(distinct),
            "unavailable":sum(t is None and k != "retained" for t, k, _ in observations),
            "retained_probes":sum(k == "retained" for _, k, _ in observations),
            "history_caught_up":len(caught_up),
            "current_evidence":dict(Counter(k for k, pos in distinct.values() if pos == "current")),
            "gaps_over_240s":sum(b-a>240000 for a,b in zip(stamps, stamps[1:])),
            "evidence":dict(Counter(k for k,_ in distinct.values())),
            "history":dict(Counter(p for _,p in distinct.values()))}

def cycle_paths(observations):
    """Summarize paired coverage over the whole cycle, including expiry mid-cycle."""
    classes = Counter()
    for seen in observations.values():
        if "collector_and_gateway" in seen:
            label="measured"
        elif seen & {"cached_or_partial","retained"}:
            label="cached"
        elif "missing" in seen:
            label="missing"
        else:
            label="unverified"
        classes[label]+=1
        if label in ("measured","cached") and "missing" in seen:
            classes["intermittent"]+=1
    return {"cycles":len(observations),**classes}


def probe():
    """Keep one request per endpoint, and minimize skew at a cycle boundary."""
    with ThreadPoolExecutor(max_workers=3) as pool:
        snapshot = pool.submit(fetch, "nashe-svitlo-ecoflow", "snapshot")
        collector = pool.submit(fetch, "nashe-svitlo-private", "health")
        health = pool.submit(fetch, "nashe-svitlo-ecoflow", "health")
        frame = snapshot.result()
        try:
            private = collector.result()
        except (OSError, ValueError):
            private = {}
        return health.result(), frame, private


def select_cycle(cycles, selected, frame, private, result, now):
    """The last gateway observation decides SOC regardless of RIVER 2 pairing."""
    stamp = frame["mqttCollectionAt"]
    evidence = cycle_evidence(frame, private, result, now)
    previous = selected.get(stamp)
    # Keep verified collector evidence if the next poll sees a newer collector
    # cycle. It cannot establish whether the previous gateway lost its watts.
    if previous and previous[0] != "unverified" and evidence[0] == "unverified":
        evidence = previous[:3] + evidence[3:]
    selected[stamp] = evidence
    cycles[stamp] = {**result, "river2_power_origin":evidence[1], "soc_evidence":evidence[3]}


def main():
    counts=Counter()
    cycles={}
    selected={}
    latest_history=None
    observed_origins={}
    solovky=[]
    delta_samples = {}
    paths = {}
    latest_time=None
    for n in range(12):
        try:
            health, frame, private = probe()
            now = datetime.now(timezone.utc)
            result=summarize(health,frame,private,now)
            try:
                solovky.append(solovky_observation(frame,result["stations"]["solovky:d2"]))
            except (AttributeError, KeyError, ValueError, TypeError, OverflowError):
                solovky.append((None, "unavailable", "unknown"))
            if frame.get("actual") is not None:
                latest_history=frame["actual"]
                latest_time=datetime.now(timezone.utc)
            counts[(result["status"],str(result["problem"]))]+=1
            stamp=frame.get("mqttCollectionAt")
            if record_paths(paths, frame, private, now):
                # The last DP3 observation in each cycle is independent of RIVER 2 pairing.
                delta_samples[stamp] = delta_observation(frame, now)
                result["river2_power_origin"] = river_power_origin(frame, private, result["stations"]["solovky:r2"])
                observed_origins.setdefault(stamp, set()).add(result["river2_power_origin"])
                select_cycle(cycles, selected, frame, private, result, now)
                result["soc_evidence"] = selected[stamp][3]
            print("TELEMETRY_AUDIT "+json.dumps(result,sort_keys=True),flush=True)
        except Exception as e:
            counts[("probe_error",type(e).__name__)]+=1
            print("TELEMETRY_AUDIT_ERROR "+type(e).__name__,flush=True)
        if n<11: time.sleep(23)
    print("COLLECTOR_GATEWAY_PATHS "+json.dumps(path_counts(paths)), flush=True)
    print("MEASUREMENT_PROGRESS "+json.dumps(measurement_progress(delta_samples, selected)), flush=True)
    print("DELTA_PRO_3_COVERAGE "+json.dumps(delta_coverage(delta_samples)), flush=True)
    print("SOLOVKY_HISTORY_EVIDENCE "+json.dumps(solovky_summary(solovky)),flush=True)
    print("TELEMETRY_AUDIT_COUNTS "+json.dumps([{"status":s,"problem":p,"count":c} for (s,p),c in counts.items()]),flush=True)
    print("TELEMETRY_DISTINCT_CYCLES "+json.dumps(cycle_totals(cycles)),flush=True)
    print("MEASUREMENT_EVIDENCE "+json.dumps(evidence_counts(selected)),flush=True)
    print("RIVER2_POWER_ORIGINS "+json.dumps(Counter(r["river2_power_origin"] for r in cycles.values())),flush=True)
    print("RIVER2_CYCLE_COVERAGE "+json.dumps(cycle_paths(observed_origins)),flush=True)
    print("RIVER2_CYCLE_PATHS "+json.dumps(Counter(
        "+".join(sorted(seen)) for seen in observed_origins.values())), flush=True)
    try:
        report = history_quality(latest_history, latest_time)
        print("ACTUAL_HISTORY_QUALITY "+json.dumps(report), flush=True)
        if any(period["invalid_minutes"] for loc in report.values() for period in loc.values()):
            print("::warning::Invalid UTC minute bins in actual history", flush=True)
    except (ValueError, TypeError, AttributeError, KeyError):
        print("::warning::Actual history unavailable for quality audit", flush=True)
    return 1 if not cycles else 0
if __name__=="__main__":raise SystemExit(main())
