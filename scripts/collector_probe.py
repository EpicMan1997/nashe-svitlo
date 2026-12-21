"""Read-only tests of the pinned collector against synthetic packets. No user readings."""
import json
import os
import subprocess
import tempfile
from pathlib import Path

SCENARIOS = ("complete","zero","only_charge","only_power","skew_20","skew_90",
             "pair_skew_90","charge_after_full","expired_after_full","repeat_partial")
PROBE = r"""
const station='solovky:r2';
function packet(delta,chargeAge,inAge,outAge,watts=25){
 const current=now+delta*1000, fields={},telemetry={};
 for(const [key,value,seconds] of [['socPercent',67,chargeAge],['inputW',0,inAge],['outputW',watts,outAge]]){
  if(seconds==null)continue;
  fields[key]={value,at:new Date(current-seconds*1000).toISOString()};
  telemetry[key]=value;
 }
 return {devices:{[station]:{telemetry,fields,receivedAt:new Date(current).toISOString()}}};
}
function make(previous,delta,...args){
 const raw=packet(delta,...args),initial=empty(),row=raw.devices[station];
 // Non-RIVER stations also pass through the normalizer before stabilization.
 // Give the stabilizer coherent normalized input, without making up missing fields.
 if(station!=='solovky:r2'){
  const timestamps=Object.values(row.fields).map(field=>Date.parse(field.at));
  const at=new Date(Math.min(...timestamps)).toISOString();
  initial.devices={[station]:{...row.telemetry,updatedAt:at,source:'private-mqtt'}};
  initial.availability={[station]:'readable'};
 }
 return stabilizeFrame(initial,raw,previous,now+delta*1000);
}
function summarize(frame,delta){
 const r=safeFrame(frame,now+delta*1000).devices[station];
 if(!r)return 'absent';
 const full=Number.isFinite(r.inputW)&&Number.isFinite(r.outputW);
 if(!full)return Number.isFinite(r.socPercent)?'charge_only':'incomplete';
 const at=Date.parse(r.updatedAt);
 if(!Number.isFinite(at)||at>now+delta*1000||now+delta*1000-at>240000)return 'invalid_clock';
 return at===now+delta*1000?'pair_current':at<=now?'pair_previous':'pair_earlier';
}
const flags={};
for(const [name,args] of Object.entries({
 complete:[0,0,0],zero:[0,0,0,0],only_charge:[0,null,null],only_power:[null,0,0],
 skew_20:[0,20,20],skew_90:[0,90,90],pair_skew_90:[0,90,0]})){
 flags[name]=summarize(make(null,0,...args),0);
}
const baseline=()=>make(null,0,0,0,0);
flags.charge_after_full=summarize(make(baseline(),120,0,null,null),120);
flags.expired_after_full=summarize(make(baseline(),241,0,null,null),241);
flags.repeat_partial=summarize(make(make(baseline(),120,0,null,null),241,0,null,null),241);
process.stdout.write(JSON.stringify(flags));
"""


def validated(result):
    allowed={"absent","charge_only","incomplete","invalid_clock","pair_current","pair_previous","pair_earlier"}
    if not isinstance(result,dict) or set(result)!=set(SCENARIOS) or any(
            not isinstance(v,str) or v not in allowed for v in result.values()):
        raise ValueError("Unexpected collector probe output")
    return result


def run(data,harness,station="solovky:r2",*,require_control=True):
    if station not in ("solovky:r2","dacha:d2","dacha:dp3","solovky:d2"):
        raise ValueError("Unexpected probe station")
    with tempfile.TemporaryDirectory() as tmp:
        module=Path(tmp)/"worker.mjs"
        module.write_bytes(data)
        test=Path(tmp)/"probe.cjs"
        test.write_text(harness+PROBE.replace("const station='solovky:r2';", "const station="+json.dumps(station)+";"))
        result=subprocess.run(["node",str(test),str(module)],cwd=tmp,env={"PATH":os.environ["PATH"]},
                              capture_output=True,timeout=15)
        if result.returncode or len(result.stdout)>1024:
            raise ValueError("Collector probe did not complete")
        summary=validated(json.loads(result.stdout))
    if require_control and (summary["complete"]!="pair_current" or summary["zero"]!="pair_current"):
        raise ValueError("Synthetic fixture did not reach station")
    return summary


def report(data):
    from repair_private_powerocean import test_js
    for station,label in (("solovky:r2","RIVER2"),("dacha:d2","DACHA_ROUTER"),
                          ("dacha:dp3","DACHA_DP3"),("solovky:d2","SOLOVKY_DELTA2")):
        try:
            summary=run(data,test_js,station)
        except (OSError,ValueError,subprocess.TimeoutExpired):
            print("::warning::Synthetic "+label+" scenarios unavailable",flush=True)
            continue
        print(label+"_SYNTHETIC "+json.dumps(summary,sort_keys=True),flush=True)
        if any(summary[k].startswith("pair_") for k in ("expired_after_full","repeat_partial")) or (
                summary["charge_after_full"]=="pair_current" or "invalid_clock" in summary.values()):
            print("::warning::Inspect retained "+label+" power timestamps",flush=True)
