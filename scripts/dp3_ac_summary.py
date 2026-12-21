"""Aggregate categorical diagnostics by distinct private collection cycles."""
import json
import time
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
def aggregate(raw):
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
    for rows in groups.values():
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
        for category in {(row[0],row[5]) for row in rows}:
            pairs["/".join(category)]+=1
    return {"cycles":len(groups),"per_cycle":{k:dict(v) for k,v in by_cycle.items()},
            "flag_pair_cycles":dict(pairs),"omitted_cycles":dict(omitted),"invalid_cycles":dict(malformed)}


def report(cf):
    base=cf.root.split('/workers/scripts/')[0]
    end=int(time.time()*1000)
    payload={"queryId":"dp3-ac-evidence-v1","dry":True,"view":"events","limit":100,
        "timeframe":{"from":end-3600000,"to":end},
        "parameters":{"datasets":["cloudflare-workers"],"filterCombination":"and","filters":[
            {"key":"$metadata.service","operation":"eq","type":"string","value":"nashe-svitlo-private"},
            {"key":"$metadata.message","operation":"includes","type":"string","value":"dp3 ac diagnostics"}]}}
    req=urllib.request.Request(base+'/workers/observability/telemetry/query',data=json.dumps(payload).encode(),
        headers={**cf.headers,"Content-Type":"application/json"})
    try:
        with cf.opener.open(req,timeout=20) as response:
            raw=json.loads(response.read(4000000))
        print("DP3_AC_CYCLES "+json.dumps(aggregate(raw.get("result",raw)),sort_keys=True),flush=True)
    except Exception as exc:
        print("DP3_AC_LOG_UNAVAILABLE "+type(exc).__name__,flush=True)
