"""Diagnostic-only hook for DP3, guarded by synthetic envelope tests."""
import json
import re
import subprocess
import tempfile
from pathlib import Path
from dp3_ac_decoder import DECODER

MARKER = "routerWindowVersion:1,cacheBackend:"
VERSION = "routerWindowVersion:1,dp3AcDiagnosticVersion:1,cacheBackend:"
DEADLINE = "const normalDeadline=Date.now()+25000,deadline=normalDeadline+45000,next=readerFor(reader,deadline);"
# This is the display-packet branch identified by structure audit 50897176631.
DISPLAY = re.compile(r"for\s*\(\s*const\s*\[[A-Za-z_$][\w$]*\s*,\s*[A-Za-z_$][\w$]*\s*,\s*[A-Za-z_$][\w$]*\]\s*of\s*fields\(p\)\s*\)\s*\{\s*const\s+spec\s*=\s*\{\s*3\s*:")
CALL = re.compile(r"(d\.[A-Za-z_$][\w$]*\s*===\s*(['\"])[A-Za-z0-9_-]+\2\s*\?\s*)decode\(raw\)")
HOOK = """if(typeof dp3Diagnostic==='function'){
       try{const evidence=dp3AcEvidence(p,254,21);if(evidence)dp3Diagnostic(evidence);}catch{}
      }
      """
CALLBACK = """decode(raw,d.key==='dacha:dp3'?evidence=>{
          if(dp3AcCount++<12)console.log('dp3 ac diagnostics',JSON.stringify({cycle:normalDeadline,evidence}));
        }:null)"""


def patch(source):
    from repair_private_powerocean import replace_once
    if VERSION in source:
        raise RuntimeError("already_active")
    display = list(DISPLAY.finditer(source))
    calls = list(CALL.finditer(source))
    if len(display)!=1 or len(calls)!=1:
        raise RuntimeError("unexpected_dp3_anchor")
    start=source.find("function decode(raw){")
    if start<0 or not start<display[0].start()<source.find("function readerFor",start):
        raise RuntimeError("unexpected_dp3_scope")
    # The synthetic tests below additionally prove that other command types,
    # no callback, and input zeros do not emit false observations.
    source=source[:display[0].start()]+HOOK+source[display[0].start():]
    source=CALL.sub(lambda m:m.group(1)+CALLBACK,source,count=1)
    source=replace_once(source,"function decode(raw){",DECODER+"\nfunction decode(raw,dp3Diagnostic){")
    source=replace_once(source,DEADLINE,"let dp3AcCount=0;\n      "+DEADLINE)
    return replace_once(source,MARKER,VERSION)


# Generate the public EcoFlow HeaderMessage (header tag 1, pdata tag 1,
# command function tag 8 and command id tag 9). No real readings used.
CASE = r"""
;globalThis.dp3Test=decode;
"""
SYNTHETIC = r"""
const v=n=>{let a=[];while(n>=128){a.push((n&127)|128);n>>>=7;}a.push(n);return a;};
const vf=(i,n)=>[...v(i*8),...v(n)];
const bf=(i,a)=>[...v(i*8+2),...v(a.length),...a];
const ff=(i,n)=>{let b=Buffer.alloc(4);b.writeFloatLE(n);return [...v(i*8+5),...b];};
const envelope=(fn,id,flag)=>Uint8Array.from(bf(1,[...bf(1,[...ff(3,0),...ff(4,0),...vf(61,flag),...vf(47,2)]),...vf(8,fn),...vf(9,id)]));
const original=ctx.dp3Test;
const samples=[];
const a=original(envelope(254,21,1),x=>samples.push(x));
assert.equal(samples.length,1);
assert.equal(samples[0].flag,'connected');
assert.equal(samples[0].pair,'idle');
const b=original(envelope(254,21,0),x=>samples.push(x));
assert.equal(samples.length,2);
assert.equal(samples[1].flag,'disconnected');
original(envelope(254,22,1),x=>samples.push(x));
original(envelope(32,21,1),x=>samples.push(x));
assert.equal(samples.length,2);
assert.deepEqual(JSON.parse(JSON.stringify(original(envelope(254,21,1)))),JSON.parse(JSON.stringify(a)));
"""


def test_hook(data):
    from repair_private_powerocean import test_js
    harness=test_js.split("const {stabilizeFrame,safeFrame}=ctx.test;")[0]
    harness=harness.replace("globalThis.test={stabilizeFrame,safeFrame,lastKnownHistory};","globalThis.dp3Test=decode;")
    # atob may be used for string candidates by the existing collector.
    harness=harness.replace("URL,Response,console:", "URL,Response,atob,btoa,console:")
    with tempfile.TemporaryDirectory() as tmp:
        js=Path(tmp)/"worker.mjs";js.write_bytes(data)
        check=Path(tmp)/"probe.cjs";check.write_text(harness+SYNTHETIC)
        p=subprocess.run(["node",str(check),str(js)],capture_output=True,timeout=15)
        if p.returncode:
            # Only line numbers from the synthetic test, no private source.
            line=re.search(r"probe\.cjs:(\d+):\d+",p.stderr.decode(errors="replace"))
            print("DP3_HOOK_TEST_FAILED line="+(line.group(1) if line else "unknown"),flush=True)
            raise RuntimeError("dp3_hook_test_failed")


def candidate(name,modules):
    from collector_probe import run
    from repair_private_powerocean import test,test_js
    kind,data=modules[name]
    changed=patch(data.decode()).encode()
    test(changed)
    test_hook(changed)
    for station in ("solovky:r2","dacha:d2","dacha:dp3","solovky:d2"):
        control=station!="solovky:d2"
        if run(data,test_js,station,require_control=control)!=run(changed,test_js,station,require_control=control):
            raise RuntimeError("station_stabilization_changed")
    return {**modules,name:(kind,changed)}


def report(name,modules):
    from collector_revision import revision
    if any(marker in modules[name][1].decode() for marker in (VERSION, VERSION.replace("routerWindowVersion:1,", "routerWindowVersion:2,"))):
        print("DP3_AC_DIAGNOSTIC_ACTIVE",flush=True)
        return
    try:
        new=candidate(name,modules)
    except (RuntimeError,ValueError,OSError,subprocess.TimeoutExpired) as exc:
        print("DP3_AC_CANDIDATE_UNAVAILABLE "+str(exc) if type(exc) is RuntimeError and str(exc) in
              ("unexpected_dp3_anchor","unexpected_dp3_scope","dp3_hook_test_failed","unexpected patch anchor","station_stabilization_changed")
              else "DP3_AC_CANDIDATE_UNAVAILABLE "+type(exc).__name__,flush=True)
        return
    print("DP3_AC_CANDIDATE "+json.dumps(revision(name,new)),flush=True)
