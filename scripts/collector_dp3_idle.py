"""Attach a bounded idle observation to the matching private DP3 reading only."""
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from collector_dp3_ac import VERSION

BASE = "dp3IdleVersion:1," + VERSION
MARKER = "dp3IdleVersion:2," + VERSION

# Keep the observation in memory per collection. The decoder runs before all
# fields have been normalized. Never copy evidence from a previous collection.
LEGACY_HELPERS = r"""
const dp3IdlePackets=new WeakMap();
function noteDp3Idle(devices,e,when){
 if(!devices||typeof devices!=='object')return;
 const signal=dp3IdlePackets.get(devices)??{at:null,blocked:false};
 if(e.flow==='inactive'||e.flow==='invalid'||e.charger==='off'||e.charger==='invalid'||
    e.pair==='battery'||e.acPower==='invalid')signal.blocked=true;
 if(e.flow==='active'&&e.charger==='on'&&e.pair==='idle'&&e.acPower==='zero')
  signal.at=when;
 dp3IdlePackets.set(devices,signal);
}
function dp3IdleFrame(frame,at,now){
 const r=frame?.devices?.['dacha:dp3'];
 if(!r)return frame;
 const stamp=Date.parse(r.updatedAt);
 const valid=Number.isFinite(at)&&Number.isFinite(stamp)&&Number.isFinite(now)&&
  stamp<=now&&at<=now&&now-Math.min(at,stamp)<=240000&&Math.abs(stamp-at)<=30000&&
  r.inputW===0&&r.outputW===0&&r.estimated!==true&&r.retained!==true&&
  r.socOnly!==true&&r.source!=='official-api';
 if(!valid&&!Object.hasOwn(r,'dp3IdleAcAt'))return frame;
 const row={...r};
 if(valid)row.dp3IdleAcAt=at;
 else delete row.dp3IdleAcAt;
 return {...frame,devices:{...frame.devices,'dacha:dp3':row}};
}
function stabilizeFrame(...args){
 const result=dp3BaseStabilize(...args);
 const packet=dp3IdlePackets.get(args[1]?.devices);
 const frame=dp3IdleFrame(result,packet&&!packet.blocked?packet.at:null,args[3]??Date.now());
 if(packet?.at!=null)console.log('dp3 idle path',packet.blocked?'conflict':
    frame?.devices?.['dacha:dp3']?.dp3IdleAcAt===packet.at?'attached':'unpaired');
 return frame;
}
function safeFrame(...args){
 const at=args[0]?.devices?.['dacha:dp3']?.dp3IdleAcAt;
 return dp3IdleFrame(dp3BaseSafe(...args),at,args[1]??Date.now());
}
"""


# Match a simultaneous idle observation to the original normalized clock.
# The collector may receive several idle packets in its 70-second window.
# Only the nearest one is sent downstream. A conflicting packet vetoes all.
HELPERS = LEGACY_HELPERS.replace("{at:null,blocked:false}", "{times:[],blocked:false}").replace(
    "signal.at=when;", """{
   if(signal.times.length<32)signal.times.push(when);
   else signal.blocked=true;
  }""")
_start = HELPERS.index(" const frame=dp3IdleFrame(result,")
_end = HELPERS.index(" return frame;",_start)
HELPERS = HELPERS[:_start]+r"""
 const stamp=Date.parse(result?.devices?.['dacha:dp3']?.updatedAt);
 const now=args[3]??Date.now();
 let at=null;
 if(packet&&!packet.blocked&&Number.isFinite(stamp)){
  for(const time of packet.times){
   if(!Number.isSafeInteger(time)||time>now||now-time>240000)continue;
   if(at===null||Math.abs(time-stamp)<Math.abs(at-stamp))at=time;
  }
 }
 const frame=dp3IdleFrame(result,at,now);
 if(packet?.times.length){
  const paired=at!==null&&frame?.devices?.['dacha:dp3']?.dp3IdleAcAt===at;
  const last=packet.times[packet.times.length-1];
  const path=packet.blocked?'conflict':!paired?'unpaired':
     Math.abs(last-stamp)>30000?'recovered':'attached';
  console.log('dp3 idle path '+path);
 }
"""+HELPERS[_end:]


def patch(source):
    if MARKER in source or source.count(BASE)!=1 or source.count(LEGACY_HELPERS)!=1:
        raise RuntimeError("unexpected_idle_anchor")
    return source.replace(BASE,MARKER,1).replace(LEGACY_HELPERS,HELPERS,1)


CASES = r"""
const k='dacha:dp3';
const idle={pair:'idle',flow:'active',charger:'on',acPower:'zero'};
function checkIdle(packets,delta=0,extra={},lag=0){
 const telemetry={socPercent:75,inputW:0,outputW:0,...extra};
 const at=new Date(now-lag).toISOString();
 const devices={[k]:{fields:Object.fromEntries(Object.entries(telemetry).map(([key,value])=>[key,{value,at}])),telemetry,receivedAt:at}};
 const initial={devices:{[k]:{...telemetry,updatedAt:at,source:'private-mqtt'}},availability:{[k]:'readable'}};
 for(const e of packets)ctx.dp3Note(devices,e,now+(Array.isArray(delta)?delta.shift():delta));
 const frame=stabilizeFrame(initial,{devices},null,now);
 return JSON.parse(JSON.stringify(frame));
}
const accepted=checkIdle([idle]);
assert.equal(accepted.devices[k].dp3IdleAcAt,now);
assert.equal(safeFrame(accepted,now+239000).devices[k].dp3IdleAcAt,now);
assert.equal(safeFrame(accepted,now+240001).devices[k]?.dp3IdleAcAt,undefined);
assert.equal(checkIdle([]).devices[k].dp3IdleAcAt,undefined);
assert.equal(checkIdle([idle,idle],[-2000,-41000]).devices[k].dp3IdleAcAt,now-2000);
// The first message matches the power clock. A second idle message late in
// the long router/RIVER window must not hide or refresh that observation.
const longRun=checkIdle([idle,idle],[-61000,-1000],{},62000);
assert.equal(longRun.devices[k].dp3IdleAcAt,now-61000);
assert.equal(Date.parse(longRun.devices[k].updatedAt),now-62000);
assert.equal(safeFrame(longRun,now+178001).devices[k]?.dp3IdleAcAt,undefined);
assert.equal(checkIdle([idle],-1000,{},62000).devices[k].dp3IdleAcAt,undefined);
assert.equal(checkIdle([idle,idle],[-31000,-32000]).devices[k].dp3IdleAcAt,undefined);
assert.equal(checkIdle([idle,idle],[-10000,-1000]).devices[k].dp3IdleAcAt,now-1000);
assert.equal(checkIdle(Array(33).fill(idle)).devices[k].dp3IdleAcAt,undefined);
assert.equal(checkIdle([idle],-30001).devices[k].dp3IdleAcAt,undefined);
assert.equal(checkIdle([idle],1).devices[k].dp3IdleAcAt,undefined);
assert.equal(checkIdle([idle],0,{outputW:14}).devices[k].dp3IdleAcAt,undefined);
assert.equal(checkIdle([{...idle,charger:'missing'},{...idle,flow:'missing'}]).devices[k].dp3IdleAcAt,undefined);
for(const change of [{flow:'inactive'},{flow:'invalid'},{charger:'off'},{pair:'battery'}]){
 const bad={...idle,...change};
 for(const batch of [[idle,bad],[bad,idle]])assert.equal(checkIdle(batch).devices[k].dp3IdleAcAt,undefined);
}
"""


def test_path(data):
    from repair_private_powerocean import test_js
    harness=test_js.replace("globalThis.test={","globalThis.dp3Note=noteDp3Idle;globalThis.test={")
    with tempfile.TemporaryDirectory() as tmp:
        path=Path(tmp)/"worker.mjs"
        path.write_bytes(data)
        check=Path(tmp)/"check.cjs"
        check.write_text(harness+CASES)
        result=subprocess.run(["node",str(check),str(path)],capture_output=True,timeout=12,
                              env={"PATH":os.environ["PATH"]})
        if result.returncode:
            line=re.search(r"check\.cjs:(\d+):\d+",result.stderr.decode(errors="replace"))
            print("DP3_IDLE_FAILED test_line="+(line.group(1) if line else "unknown"),flush=True)
            raise RuntimeError("idle_test_failed")


def candidate(name, modules):
    from collector_probe import run
    from collector_dp3_ac import test_hook
    from repair_private_powerocean import test, test_js
    kind, data=modules[name]
    updated=patch(data.decode()).encode()
    test(updated)
    test_hook(updated)
    test_path(updated)
    for station in ("dacha:dp3","dacha:d2","solovky:r2","solovky:d2"):
        control=station!="solovky:d2"
        if run(data,test_js,station,require_control=control)!=run(updated,test_js,station,require_control=control):
            raise RuntimeError("idle_controls_changed")
    return {**modules,name:(kind,updated)}


def report(name,modules):
    from collector_revision import revision
    if any(marker in modules[name][1].decode() for marker in (MARKER, MARKER.replace("routerWindowVersion:1,", "routerWindowVersion:2,"))):
        test_path(modules[name][1])
        print("DP3_IDLE_ACTIVE verified",flush=True)
        return
    try:
        updated=candidate(name,modules)
    except (RuntimeError,ValueError,OSError,subprocess.TimeoutExpired) as exc:
        labels={"unexpected_idle_anchor","unexpected_idle_safeFrame","unexpected_idle_stabilizeFrame",
                "idle_controls_changed","idle_test_failed"}
        print("DP3_IDLE_FAILED "+(str(exc) if str(exc) in labels else type(exc).__name__),flush=True)
        return
    print("DP3_IDLE_CANDIDATE "+json.dumps(revision(name,updated)),flush=True)
