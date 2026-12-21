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
        references[flag+"/"+reference_state(cycle,minutes)]+=1
        for category in {(row[0],row[5]) for row in rows}:
            pairs["/".join(category)]+=1
    return {"cycles":len(groups),"per_cycle":{k:dict(v) for k,v in by_cycle.items()},
            "flag_pair_cycles":dict(pairs),"omitted_cycles":dict(omitted),"invalid_cycles":dict(malformed),"flag_history_cycles":dict(references)}


def report(cf):
    base=cf.root.split('/workers/scripts/')[0]
    end=int(time.time()*1000)
    payload={"queryId":"dp3-ac-evidence-v1","dry":True,"view":"events","limit":100,
        "timeframe":{"from":end-3600000,"to":end},
        "parameters":{"datasets":["cloudflare-workers"],"filterCombination":"and","filters":[
            {"key":"$metadata.service","operation":"eq","type":"string","value":"nashe-svitlo-private"},
            {"key":"$metadata.message","operation":"includes","type":"string","value":"dp3 ac diagnostics"}]}}
    try:
        # Query ranges are bounded. A manual review can cover six hours; the
        # usual audit only makes one request and reuses public minute history.
        hours=int(os.environ.get("DP3_AC_HOURS","1"))
        if hours not in (1,6,24):
            raise ValueError("invalid_hours")
        observations=[]
        for offset in range(hours):
            payload["timeframe"]={"from":end-(offset+1)*3600000,"to":end-offset*3600000}
            req=urllib.request.Request(base+'/workers/observability/telemetry/query',data=json.dumps(payload).encode(),
                headers={**cf.headers,"Content-Type":"application/json"})
            with cf.opener.open(req,timeout=20) as response:
                raw=json.loads(response.read(4000000))
            observations.append(raw.get("result",raw))
        from create_snapshot import fetch_minutes
        try:
            history=fetch_minutes()
        except Exception:
            history=None
        summary=aggregate(observations,history)
        print("DP3_AC_CYCLES "+json.dumps(summary,sort_keys=True),flush=True)
    except Exception as exc:
        print("DP3_AC_LOG_UNAVAILABLE "+type(exc).__name__,flush=True)
