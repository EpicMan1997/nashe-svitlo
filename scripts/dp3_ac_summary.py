"""Aggregate categorical diagnostics by distinct private collection cycles."""
import json
import os
import time
from datetime import datetime,timezone
import urllib.request
from collections import Counter,defaultdict

FIELDS={
    "flag":{"missing","connected","disconnected","invalid"},
    "flow":{"missing","active","inactive","invalid"},
    "charger":{"missing","on","off","invalid"},
    "frequency":{"missing","zero","nominal","invalid"},
    "acPower":{"missing","zero","small","positive","invalid"},
    "pair":{"missing","idle","ambiguous","input","battery"},
}
def reference_state(cycle, minutes):
    """Compare the complete collection window with existing UTC grid history."""
    if not minutes:
        return "unavailable"
    days=minutes.get("locations",{}).get("dacha",{}).get("days",{})
    captured=datetime.fromisoformat(minutes["captured_at"]).timestamp()
    # normalDeadline = start + 25 s; hard deadline = normalDeadline + 45 s.
    # Compare the whole uncertainty window, with one minute of margin.
    first=(cycle-85000)//60000
    last=(cycle+105000)//60000
    if (last+1)*60>captured:
        return "pending"
    states=set()
    for tick in range(first,last+1):
        dt=datetime.fromtimestamp(tick*60,timezone.utc)
        series=days.get(dt.date().isoformat(),"")
        code=series[dt.hour*60+dt.minute] if len(series)==1440 else "0"
        states.add({"1":"on","4":"on","2":"off","5":"off","3":"generator"}.get(code,"unknown"))
    if "generator" in states:
        return "generator"
    if {"on","off"}<=states:
        return "transition"
    if "unknown" in states:
        return "unknown"
    return next(iter(states)) if len(states)==1 else "unknown"


def joint_evidence(rows):
    """One direction per cycle. Never combine a flag and flow from separate packets."""
    flags = {row[0] for row in rows} - {"missing"}
    flows = {row[1] for row in rows} - {"missing"}
    if "invalid" in flags or "invalid" in flows:
        return "invalid"
    if len(flags) > 1 or len(flows) > 1:
        return "conflict"
    matched = {(flag, flow) for flag, flow, *_ in rows if "missing" not in (flag, flow)}
    if not matched:
        return "incomplete"
    if matched == {("disconnected", "inactive")}:
        return "disconnected_inactive"
    if matched == {("connected", "active")}:
        return "connected_active"
    if matched == {("connected", "inactive")}:
        return "connected_inactive"
    return "disconnected_active"


def aggregate(raw, minutes=None):
    groups=defaultdict(set)
    def walk(value,depth=0):
        if depth>15:
            return
        if isinstance(value,dict):
            cycle=value.get("cycle")
            evidence=value.get("evidence")
            if type(cycle) is int and 10**12<cycle<10**13 and isinstance(evidence,dict):
                if set(evidence)==set(FIELDS) and all(isinstance(evidence[k],str) and evidence[k] in FIELDS[k] for k in FIELDS):
                    groups[cycle].add(tuple(evidence[k] for k in FIELDS))
            for child in value.values():
                walk(child,depth+1)
        elif isinstance(value,list):
            for child in value:
                walk(child,depth+1)
        elif isinstance(value,str) and len(value)<16000 and "{" in value:
            try:
                obj,_=json.JSONDecoder().raw_decode(value[value.index("{"):])
                walk(obj,depth+1)
            except (ValueError,TypeError):
                pass
    walk(raw)
    by_cycle={k:Counter() for k in FIELDS}
    pairs=Counter()
    omitted=Counter()
    malformed=Counter()
    references=Counter()
    joint=Counter()
    by_packet=Counter()
    idle_path=Counter()
    for cycle,rows in groups.items():
        for i,k in enumerate(FIELDS):
            labels={row[i] for row in rows}
            if "missing" in labels:
                omitted[k]+=1
            if "invalid" in labels:
                malformed[k]+=1
            known=labels-{"missing","invalid"}
            label=("conflict" if len(known)>1 else
                   next(iter(known)) if known else "invalid" if "invalid" in labels else "missing")
            by_cycle[k][label]+=1
        explicit={row[0] for row in rows}-{"missing","invalid"}
        flag=(next(iter(explicit)) if len(explicit)==1 else "conflict" if explicit else "missing")
        state=reference_state(cycle,minutes)
        references[flag+"/"+state]+=1
        joint[joint_evidence(rows)+"/"+state]+=1
        if any(r[1]=="active" and r[2]=="on" and r[4]=="zero" and r[5]=="idle" for r in rows):
            conflict=any(r[1] in ("inactive","invalid") or r[2] in ("off","invalid") or
                         r[4]=="invalid" or r[5]=="battery" for r in rows)
            idle_path[("conflict" if conflict else "coherent")+"/"+state]+=1
        # Each category counts distinct cycles, even if several identical
        # messages have a different charger flag or frequency.
        for category in {(row[0],row[1],row[4],row[5]) for row in rows if row[0]!="missing"}:
            by_packet["/".join(category)]+=1
        for category in {(row[0],row[5]) for row in rows}:
            pairs["/".join(category)]+=1
    return {"cycles":len(groups),"joint_history":dict(joint),"idle_path":dict(idle_path),"packet_cycles":dict(by_packet),"per_cycle":{k:dict(v) for k,v in by_cycle.items()},
            "flag_pair_cycles":dict(pairs),"omitted_cycles":dict(omitted),"invalid_cycles":dict(malformed),"flag_history_cycles":dict(references)}


def at_limit(events, limit):
    if isinstance(events, list):
        return len(events) >= limit
    if isinstance(events, dict):
        return any(at_limit(v, limit) for v in events.values())
    return False


def collect_windows(query, end, hours, limit=100):
    """Subdivide saturated log windows, deduplicating by cycle in aggregate()."""
    observations = []
    stats = {"hours": hours, "requests": 0, "saturated_leaves": 0, "failed": 0}
    splits = 0
    def visit(start, stop, depth):
        nonlocal splits
        stats["requests"] += 1
        try:
            data = query(start, stop)
            events = data["result"]["events"]
            if data.get("success") is not True or not isinstance(events, (list, dict)):
                raise ValueError("invalid_response")
        except (OSError, KeyError, TypeError, ValueError):
            stats["failed"] += 1
            return
        observations.append(events)
        if at_limit(events, limit):
            if depth >= 2 or splits >= 12:
                stats["saturated_leaves"] += 1
                return
            splits += 1
            mid = (start + stop) // 2
            visit(start, mid, depth + 1)
            visit(mid, stop, depth + 1)

    for offset in range(hours):
        visit(end-(offset+1)*3600000, end-offset*3600000, 0)
    return observations, stats


def report(cf):
    base=cf.root.split('/workers/scripts/')[0]
    end=int(time.time()*1000)
    payload={"queryId":"dp3-ac-evidence-v1","dry":True,"view":"events","limit":100,
        "timeframe":{"from":end-3600000,"to":end},
        "parameters":{"datasets":["cloudflare-workers"],"filterCombination":"and","filters":[
            {"key":"$metadata.service","operation":"eq","type":"string","value":"nashe-svitlo-private"},
            {"key":"$metadata.message","operation":"includes","type":"string","value":"dp3 ac diagnostics"}]}}
    try:
        # Longer windows are useful when comparing both sides of a switch.
        hours=int(os.environ.get("DP3_AC_HOURS","1"))
        if hours not in (1,6,24):
            raise ValueError("invalid_hours")
        def query(start, stop):
            payload["timeframe"]={"from":start,"to":stop}
            req=urllib.request.Request(base+'/workers/observability/telemetry/query',data=json.dumps(payload).encode(),
                headers={**cf.headers,"Content-Type":"application/json"})
            with cf.opener.open(req,timeout=20) as response:
                return json.loads(response.read(4000000))
        observations,stats=collect_windows(query,end,hours,payload["limit"])
        print("DP3_AC_WINDOWS "+json.dumps(stats,sort_keys=True),flush=True)
        if stats["failed"] or stats["saturated_leaves"]:
            print("::warning::DP3 AC log sample is incomplete",flush=True)
        if not observations:
            raise ValueError("no_log_response")
        from create_snapshot import fetch_minutes
        try:
            history=fetch_minutes()
        except Exception:
            history=None
        summary=aggregate(observations,history)
        print("DP3_AC_CYCLES "+json.dumps(summary,sort_keys=True),flush=True)
        payload["queryId"]="dp3-idle-delivery-v1"
        payload["parameters"]["filters"][1]["value"]="dp3 idle path"
        result=query(end-3600000,end)
        if result.get("success") is not True:
            raise ValueError("idle_log_unavailable")
        counts=attachment_counts(result["result"]["events"])
        print("DP3_IDLE_RECORDS_1H "+json.dumps(counts,sort_keys=True),flush=True)
        timing = idle_timing(observations, result["result"]["events"])
        print("DP3_IDLE_TIMING_1H "+json.dumps(timing, sort_keys=True), flush=True)
    except Exception as exc:
        print("DP3_AC_LOG_UNAVAILABLE "+type(exc).__name__,flush=True)


def attachment_counts(events):
    """Count log records, never interpret repeated projections as separate cycles."""
    if isinstance(events, dict):
        events=events.get("events",events.get("data",[]))
    if not isinstance(events,list):
        raise ValueError("unexpected_events")
    counts=Counter()
    for event in events:
        if not isinstance(event,dict):
            continue
        labels=set()
        for source in [event,event.get("$metadata"),event.get("source"),event.get("metadata")]:
            if isinstance(source,dict):
                message=source.get("message")
                if isinstance(message,str):
                    for name in ("attached","unpaired","recovered","conflict"):
                        if message.strip()=="dp3 idle path "+name:
                            labels.add(name)
        counts[next(iter(labels)) if len(labels)==1 else "unknown"]+=1
    return dict(counts)


def idle_timing(windows, deliveries):
    """Join only unique collector windows. Log time is not the normalized field clock."""
    def rows(batch):
        if isinstance(batch, dict):
            batch = batch.get("events", batch.get("data", []))
        for event in batch if isinstance(batch, list) else ():
            if not isinstance(event, dict):
                continue
            stamp = event.get("timestamp")
            if type(stamp) is not int:
                continue
            for key in ("$metadata", "source", "metadata", None):
                source = event.get(key) if key else event
                msg = source.get("message") if isinstance(source, dict) else None
                if isinstance(msg, str) and msg.startswith("dp3 "):
                    yield stamp, msg.strip()
                    break

    cycles = defaultdict(set)
    for window in windows:
        for stamp, msg in rows(window):
            if not msg.startswith("dp3 ac diagnostics ") or len(msg) > 16000:
                continue
            try:
                obj = json.loads(msg[len("dp3 ac diagnostics "):])
            except ValueError:
                continue
            if not isinstance(obj, dict) or type(obj.get("cycle")) is not int:
                continue
            start = obj["cycle"] - 25000
            e = obj.get("evidence")
            if not 0 <= stamp - start <= 70000 or not isinstance(e, dict):
                continue
            times = cycles[start]
            if (e.get("flow"), e.get("charger"), e.get("pair"), e.get("acPower")) == (
                    "active", "on", "idle", "zero"):
                times.add(stamp)
    paths = defaultdict(set)
    unmatched = 0
    for stamp, msg in rows(deliveries):
        path = msg.removeprefix("dp3 idle path ")
        if path not in ("attached", "unpaired", "recovered", "conflict"):
            continue
        matches = [start for start in cycles if 0 <= stamp - start <= 70000]
        if len(matches) != 1:
            unmatched += 1
            continue
        paths[matches[0]].add((path, stamp))
    buckets = Counter()
    for start, records in paths.items():
        if len(records) != 1:
            buckets["ambiguous"] += 1
            continue
        path, stop = next(iter(records))
        times = [t for t in cycles[start] if t <= stop]
        if not times:
            buckets[path + "/no-observed-idle"] += 1
            continue
        arrival = "early" if min(times) - start <= 30000 else "late"
        wait = "short" if stop - max(times) <= 30000 else "long"
        buckets[f"{path}/{arrival}/{wait}"] += 1
    return {"cycles": len(paths), "paths": dict(buckets), "unmatched_records": unmatched}
