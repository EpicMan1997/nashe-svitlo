"""Only synthetic byte arrays; no network and no user data."""
import subprocess
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from dp3_ac_decoder import DECODER

CASES = r"""
const assert=require('node:assert/strict');
const v=(value)=>{let n=BigInt(value),out=[];while(n>=128n){out.push(Number(n&127n)|128);n>>=7n;}out.push(Number(n));return out;};
const field=(id,value)=>[...v(id*8),...v(value)];
const float=(id,value)=>{const b=Buffer.alloc(4);b.writeFloatLE(value);return [...v(id*8+5),...b];};
const run=(...parts)=>dp3AcEvidence(Uint8Array.from(parts.flat()),254,21);
const sample=run(field(61,1),field(47,2),field(62,50),field(202,1),float(54,0),float(3,0),float(4,0));
assert.deepEqual(sample,{flag:'connected',flow:'active',charger:'on',frequency:'nominal',acPower:'zero',pair:'idle'});
const absent=run(float(3,0),float(4,80));
assert.deepEqual(absent,{flag:'missing',flow:'missing',charger:'missing',frequency:'missing',acPower:'missing',pair:'battery'});
const zero=run(field(61,0),field(47,0),field(62,50),field(202,0));
assert.equal(zero.flag,'disconnected');assert.equal(zero.frequency,'nominal');
assert.equal(run(field(61,1),field(61,0)).flag,'invalid');
assert.equal(run(field(61,1),field(61,1)).flag,'connected');
assert.equal(run(field(61,2)).flag,'invalid');
assert.equal(run(float(61,1)).flag,'invalid');
assert.equal(run(field(61,1),float(61,1)).flag,'invalid');
assert.equal(run(field(54,0)).acPower,'invalid');
assert.equal(run(field(62,0)).frequency,'zero');
assert.equal(run(field(62,99)).frequency,'invalid');
assert.equal(run(float(54,NaN)).acPower,'invalid');
assert.equal(run(float(54,-1)).acPower,'invalid');
assert.equal(run(float(54,3)).acPower,'positive');
assert.equal(dp3AcEvidence(Uint8Array.from(field(61,1)),254,22),null);
assert.equal(dp3AcEvidence(Uint8Array.from(field(61,1)),32,21),null);
assert.equal(run([128]),null);
assert.equal(run([10,9,2]),null);
assert.equal(run([0]),null);
// Unrelated length-delimited submessage may contain identical tags.
const nested=field(61,1);assert.equal(run([10,nested.length,...nested]).flag,'missing');
assert.equal(Object.values(sample).some(x=>typeof x!=='string'),false);
"""

class DecoderTest(unittest.TestCase):
    def test_decoder_uses_explicit_fields_and_model_command_gate(self):
        r=subprocess.run(["node","-e",DECODER+CASES],capture_output=True,timeout=15)
        self.assertEqual(r.returncode,0,r.stderr.decode())
