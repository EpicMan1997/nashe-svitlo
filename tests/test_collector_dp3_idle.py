import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from collector_dp3_ac import CALLBACK
from collector_dp3_idle import BASE, LEGACY_HELPERS, CASES, patch


class IdleTransport(unittest.TestCase):
    def test_scoped_transport_with_private_frame_stubs(self):
        callback=CALLBACK.replace("if(dp3AcCount++","noteDp3Idle(results,evidence,Date.now()); if(dp3AcCount++")
        base = """function dp3BaseStabilize(initial){return initial;}
const dp3BaseSafe=(frame)=>frame;
function onPacket(d,raw,results){return """+callback+""";}
const health={"""+BASE+"""'sqlite-do'};
"""+LEGACY_HELPERS
        changed=patch(base)
        with self.assertRaises(RuntimeError):
            patch(changed)
        with self.assertRaises(RuntimeError):
            patch(base+base)
        harness = """
const ctx={dp3Note:noteDp3Idle},assert=require('node:assert/strict');
const now=Date.now();
const normalDeadline=now;
let dp3AcCount=0;
function decode(raw,callback){if(callback)callback(raw);}
"""
        flow = """
const oldStamp=new Date(now-50000).toISOString();
const current={devices:{[k]:{inputW:0,outputW:0,updatedAt:oldStamp,socPercent:60}}};
const raw={devices:{}};
ctx.dp3Note(raw.devices,idle,now-49000);
ctx.dp3Note(raw.devices,idle,now-2000);
assert.equal(stabilizeFrame(current,raw,null,now).devices[k].dp3IdleAcAt,now-49000);
ctx.dp3Note(raw.devices,{...idle,flow:'inactive'},now-1000);
assert.equal(stabilizeFrame(current,raw,null,now).devices[k].dp3IdleAcAt,undefined);
for(const key of ['dacha:d2','dacha:dp3','home:po']){
 const results={};
 onPacket({key},idle,results);
 assert.equal(dp3IdlePackets.has(results),key==='dacha:dp3');
}
"""
        subprocess.run(["node","-e",changed+harness+CASES+flow],check=True,capture_output=True,timeout=10)
