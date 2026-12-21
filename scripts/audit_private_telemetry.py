"""Aggregate private collector diagnostics; no source, values, credentials or topics logged."""
import json, re, time, os, urllib.request
import inspect_po_dec11 as cf
import deploy_po_evidence as dep
from check_powerocean_health import fetch

def main():
    from delivery_evidence import probe
    probe(cf)
    cf.root=cf.root.replace('/nashe-svitlo-ecoflow','/nashe-svitlo-private')
    dep.root=cf.root
    from collector_revision import inspect_active, restore_drill
    name,modules=inspect_active(cf,dep)
    name,modules=restore_drill(cf,name,modules)
    from collector_probe import report
    report(modules[name][1])
    from collector_router_window import report as router_window_report
    router_window_report(name, modules)
    from collector_dp3_ac import report as dp3_candidate
    dp3_candidate(name,modules)
    source=modules[name][1].decode()
    from dp3_ac_probe import inspect as inspect_dp3_ac, decode_shape, decoder_links, expression_shapes
    print("DP3_AC_DECODER "+json.dumps(inspect_dp3_ac(source),sort_keys=True),flush=True)
    print("DP3_DECODE_SHAPE "+json.dumps(decode_shape(source),sort_keys=True),flush=True)
    print("DP3_DECODER_LINKS "+json.dumps(decoder_links(source),sort_keys=True),flush=True)
    print("DP3_EXPRESSION_SHAPES "+json.dumps(expression_shapes(source)),flush=True)
    print("COLLECTOR_STRUCTURE "+json.dumps({
        "window_25000_count":len(re.findall(r'\b25000\b',source)),
        "window_25e3_count":len(re.findall(r'\b25e3\b',source)),
        "window_25_000_count":len(re.findall(r'\b25_000\b',source)),
        "timing_constants":{m.group(1):int(m.group(2).replace('_','')) for m in re.finditer(r'\b(?:const|let)\s+([A-Z][A-Z0-9_]*(?:MS|WINDOW|TIMEOUT|WAIT)[A-Z0-9_]*)\s*=\s*([0-9_]+)\b',source) if len(m.group(2))<=9},
        "functions":[n for n in re.findall(r'\bfunction\s+([A-Za-z_][A-Za-z_0-9]*)\s*\(',source) if re.search(r'soc|river|collect|mqtt|field|cache|quota|merge|read',n,re.I)],
        "schedules":dep.schedules(),
    }),flush=True)
    # Query the existing structured logs, retaining only counts of conflict flags.
    base=cf.root.split('/workers/scripts/')[0]
    end=int(time.time()*1000)
    payload={"queryId":"telemetry-quality-v23","dry":True,"view":"events","limit":100,
        "timeframe":{"from":end-3600000,"to":end},
        "parameters":{"datasets":["cloudflare-workers"],"filterCombination":"and","filters":[
            {"key":"$metadata.service","operation":"eq","type":"string","value":"nashe-svitlo-private"},
            {"key":"$metadata.message","operation":"includes","type":"string","value":"powerocean soc diagnostics"}]}}
    req=urllib.request.Request(base+'/workers/observability/telemetry/query',data=json.dumps(payload).encode(),headers={**cf.headers,"Content-Type":"application/json"})
    from collections import Counter
    c=Counter()
    def walk(v,depth=0):
        if depth>15:return
        if isinstance(v,dict):
            for k,x in v.items():
                if k in ("conflict","socConflict") and type(x) is bool:c[k+"_"+str(x)]+=1
                if k in ("source","socSource") and isinstance(x,str) and x in ("push","reply","live","get_reply","ems","packReal","packCloud","json","protobuf","unknown"):c["source_"+x]+=1
                walk(x,depth+1)
        elif isinstance(v,list):
            for x in v:walk(x,depth+1)
        elif isinstance(v,str) and len(v)<16000 and '{' in v:
            try:walk(json.loads(v[v.index('{'):]),depth+1)
            except (ValueError,TypeError):pass
    try:
        with cf.opener.open(req,timeout=20) as res:raw=json.loads(res.read(4000000))
        walk(raw.get("result",raw))
        print("COLLECTOR_CONFLICT_COUNTS "+json.dumps(c),flush=True)
    except Exception as e:print("COLLECTOR_LOG_DIAGNOSTIC "+type(e).__name__,flush=True)
if __name__=="__main__":main()
