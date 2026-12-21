"""Read-only minute aggregates shared by live monitoring and the detailed audit."""
from collections import Counter
from datetime import datetime, timedelta, timezone
from itertools import groupby
from zoneinfo import ZoneInfo


def dp3_contact_gaps(actual):
    """Log only bounded counts. Rolling windows overlap and must not be summed."""
    counts = actual.get("dp3ContactGaps24h")
    keys = {"partial", "classified", "idle", "low_load", "other", "mixed", "untagged"}
    if (not isinstance(counts, dict) or counts.keys() != keys
            or any(type(v) is not int or not 0 <= v <= 1440 for v in counts.values())):
        return None
    total = sum(counts.values())
    if total > 1440 or 0 < total < 10:
        return None
    return {**counts, "minutes": total, "tagged_minutes": total - counts["untagged"]}


def dp3_short_transitions(actual):
    return _short_gaps(actual.get("dp3ShortTransitions24h"))


def dp3_short_same_state(actual):
    return _short_gaps(actual.get("dp3ShortSameState24h"), same_state=True)


def delta2_intervals(actual):
    counts = actual.get("delta2Intervals")
    if not isinstance(counts, dict) or counts.keys() != {"upTo120", "upTo240", "over240"}:
        return None
    if any(type(n) is not int or n < 0 for n in counts.values()):
        return None
    total = sum(counts.values())
    if 10 <= total <= 86400000:
        return {**counts, "intervals": total}


def _short_gaps(report, same_state=False):
    """Accept counts only. Every gap needs a known minute on either side."""
    keys = {"edge_pair", "extra_classified", "idle", "low_load", "partial", "other", "mixed", "unresolved"}
    if same_state and isinstance(report, dict) and report.keys() == keys | {"consistent", "opposite"}:
        keys |= {"consistent", "opposite"}
    if not isinstance(report, dict) or report.keys() != keys:
        return None
    required = 1
    for kind, row in report.items():
        if not isinstance(row, dict) or row.keys() != {"gaps", "minutes"}:
            return None
        count, minutes = row["gaps"], row["minutes"]
        minimum = {"unresolved": 1, "edge_pair": 2}.get(kind, 3)
        if (type(count) is not int or type(minutes) is not int
                or not 0 <= minimum * count <= minutes <= 9 * count):
            return None
        required += count + minutes
    return report if required <= 1440 else None


def weekly_quality(actual, today):
    """Seven completed Kyiv dates from the gateway, independent of the plan and Git."""
    if not isinstance(actual, dict) or not isinstance(actual.get("locations"), dict):
        raise ValueError("missing history")
    targets = {"dacha": 99, "home": 95, "solovky": 90}
    zone = ZoneInfo("Europe/Kyiv")
    start = datetime.combine(today - timedelta(days=7), datetime.min.time(), zone)
    stop = datetime.combine(today, datetime.min.time(), zone)
    report = {}
    for place, target in targets.items():
        location = actual["locations"].get(place, {})
        counts, gaps = _period_quality(location, start.astimezone(timezone.utc), stop.astimezone(timezone.utc))
        observed = counts["inferred"] + counts["confirmed"]
        eligible = counts["minutes"] - counts["excluded"]
        complete = eligible > 0 and not counts["missing_minutes"] and not counts["invalid_minutes"]
        # Round the allowed gap down: a displayed 99.00% can still miss by a minute.
        allowed_unknown = eligible * (100 - target) // 100
        needed = max(0, counts["unknown"] - allowed_unknown)
        # Bounds overlap the total. They are not proposed backfills.
        deficit = {
            "minutes": needed,
            "min_with_contact": max(0, needed - counts["unknown_without_confirmed_contact"]),
            "min_without_confirmed_contact": max(0, needed - counts["unknown_with_contact"]),
            "min_between_changes": max(0, gaps["gap_boundaries"]["between_changes"]["minutes"]
                                       - allowed_unknown),
        } if complete else None
        report[place] = {
            "deficit": deficit,
            "start": str(today - timedelta(days=7)), "end": str(today - timedelta(days=1)),
            **counts, "target_pct": target, "gaps": gaps if complete else None,
            "coverage_pct": round(100 * observed / eligible, 2) if complete else None,
            "target_met": 100 * observed >= target * eligible if complete else None,
        }
    return report


def gap_summary(series, contact):
    """Group within one contiguous period. Contact changes do not split a supply gap."""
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
        "contact_runs_10m_plus": sum(length >= 10 for length in continuous),
        "contact_minutes_in_runs_10m_plus": sum(length for length in continuous if length >= 10),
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
        report[place] = {}
        for period, start, stop in (("yesterday", yesterday, today), ("today", today, end)):
            row, gaps = _period_quality(location, start, stop)
            report[place][period] = {**row, **gaps}
    return report


def _period_quality(location, start, stop):
    """Join UTC slices before grouping so midnight never splits an interior gap."""
    days = location.get("days", {})
    coverage = location.get("coverage") or {}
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
    return {
        "contact_minutes": contact.count("1"), "unknown_with_contact": ambiguous,
        "unknown_without_confirmed_contact": counts["0"]-ambiguous,
        "minutes": len(series), "inferred": counts["1"] + counts["2"],
        "confirmed": counts["4"] + counts["5"], "excluded": counts["3"],
        "unknown": counts["0"], "missing_minutes": absent, "invalid_minutes": invalid,
    }, gap_summary(series, contact)
