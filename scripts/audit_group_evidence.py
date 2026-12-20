"""Compare two Kyiv city schedules only where both exist and their predictions differ.

An observed match is evidence for review, never proof of a service address.
No network, address processing, writes or automatic reassignment.
"""
import argparse
import json
from datetime import date, timedelta
from pathlib import Path

from actual_history import clock_minute


def mask(plan):
    if not isinstance(plan,dict) or not isinstance(plan.get("outages"),list):
        return None
    values = bytearray(1440)
    try:
        for start, stop in plan["outages"]:
            a,b = clock_minute(start),clock_minute(stop)
            if not 0 <= a < b <= 1440:
                return None
            values[a:b] = bytes([1])*(b-a)
    except (ValueError,TypeError):
        return None
    if plan.get("total_minutes",sum(values)) != sum(values):
        return None
    return values


def compare(records, first, second):
    totals = dict(days=0, different=0, observed=0, first=0, second=0,
                  outage=0, supplied=0, first_days=0, second_days=0,
                  first_outage=0, first_supplied=0, unknown=0, excluded=0)
    for day,row in sorted(records.items()):
        # Segments on a clock-change day are elapsed time, not wall time.
        if row.get("day_minutes") != 1440:
            continue
        a,b = mask(first.get(day)),mask(second.get(day))
        if a is None or b is None:
            continue
        obs = bytearray(1440)
        for start,stop,mode in row["segments"]:
            if not 0 <= start < stop <= 1440 or any(obs[start:stop]) or mode not in ("1","2","3"):
                raise ValueError("Invalid historical segments")
            obs[start:stop] = bytes([int(mode)])*(stop-start)
        different = matched = measured = 0
        for x,y,mode in zip(a,b,obs):
            if x == y:
                continue
            different += 1
            if mode not in (1,2):
                totals["excluded" if mode == 3 else "unknown"] += 1
                continue
            measured += 1
            matched += (mode-1 == x)
            if mode-1 == x:
                totals["first_outage" if mode==2 else "first_supplied"] += 1
            totals["outage" if mode==2 else "supplied"] += 1
        totals["different"] += different
        totals["observed"] += measured
        totals["first"] += matched
        totals["second"] += measured-matched
        totals["days"] += measured > 0
        totals["first_days"] += 2*matched > measured
        totals["second_days"] += 2*matched < measured
    # Assign all unknown minutes to either schedule to bound the observed lead.
    # Generator minutes are excluded from both extremes.
    lead = totals["first"] - totals["second"]
    totals["min_lead"] = lead - totals["unknown"]
    totals["max_lead"] = lead + totals["unknown"]
    return totals


def weekly_comparison(records, first, second, before):
    """Compare seven calendar dates before the specified Kyiv date, never the last seven rows."""
    window = [(before - timedelta(days=n)).isoformat() for n in range(7, 0, -1)]
    selected = {}
    unavailable = []
    for day in window:
        row = records.get(day)
        if (not isinstance(row, dict) or row.get("day_minutes") != 1440
                or mask(first.get(day)) is None or mask(second.get(day)) is None):
            unavailable.append(day)
            continue
        selected[day] = row
    result = compare(selected, first, second)
    if unavailable:
        # Missing comparison dates could change the lead in either direction.
        result["min_lead"] = result["max_lead"] = None
    return dict(start=window[0], end=window[-1], unavailable_dates=unavailable, **result)


def run(root, before=None):
    actual = json.loads((root/"actual_history.json").read_text())["locations"]
    seasons = json.loads((root/"season.json").read_text())["seasons"]
    plans = {name:{} for name in ("home","solovky","naumenky")}
    for season in seasons.values():
        for name,rows in plans.items():
            rows.update(season["locations"].get(name,{}))
    for name in ("home","solovky"):
        args = (actual.get(name, {}), plans[name], plans["naumenky"])
        results = weekly_comparison(*args, before) if before else compare(*args)
        print(name, "first=assigned second=naumenky", json.dumps(results,sort_keys=True))
    print("No address or group assignment verified by this comparison.")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("state",type=Path,nargs="?",default=Path("state"))
    parser.add_argument("--week-before", type=date.fromisoformat, metavar="YYYY-MM-DD",
                        help="Compare seven dates preceding this Kyiv date")
    args = parser.parse_args()
    run(args.state, args.week_before)
