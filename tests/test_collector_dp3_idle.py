import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from collector_dp3_idle import CALLBACK, VERSION, CASES, patch


class IdleTransport(unittest.TestCase):
    def test_scoped_transport_with_private_frame_stubs(self):
        base = """function stabilizeFrame(initial){return initial;}
const safeFrame=(frame)=>frame;
function onPacket(d,raw,results){return """+CALLBACK+""";}
const health={"""+VERSION+"""'sqlite-do'};
"""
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
for(const key of ['dacha:d2','dacha:dp3','home:po']){
 const results={};
 onPacket({key},idle,results);
 assert.equal(dp3IdlePackets.has(results),key==='dacha:dp3');
}
"""
        subprocess.run(["node","-e",changed+harness+CASES+flow],check=True,capture_output=True,timeout=10)
