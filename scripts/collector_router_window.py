"""Read-only candidate for recovering late router power in the existing MQTT window."""
import json
import subprocess

ANCHOR = """if(Date.now()>=normalDeadline&&(!river||completeRiver(river.telemetry)||
           (Date.now()>=normalDeadline+30000&&!Number.isFinite(river.telemetry?.socPercent))))break;"""
PENDING = """(reading)=>Number.isFinite(reading?.socPercent)&&
         (!Number.isFinite(reading.inputW)||!Number.isFinite(reading.outputW))"""
REPLACEMENT = """const routerPartial=""" + PENDING + """;
        if(Date.now()>=normalDeadline&&!routerPartial(results['dacha:d2']?.telemetry)&&
           (!river||completeRiver(river.telemetry)||
           (Date.now()>=normalDeadline+30000&&!Number.isFinite(river.telemetry?.socPercent))))break;"""
MARKER = "riverWindowVersion:2,cacheBackend:"
VERSION = "riverWindowVersion:2,routerWindowVersion:1,cacheBackend:"


def patch(source):
    """Only modify early exit. Do not change hard deadline, TTL or reading clocks."""
    for anchor in (ANCHOR, MARKER, "deadline=normalDeadline+45000,next=readerFor(reader,deadline)"):
        if source.count(anchor) != 1:
            raise RuntimeError("unexpected_router_window_anchor")
    return source.replace(ANCHOR, REPLACEMENT, 1).replace(MARKER, VERSION, 1)


def test_policy():
    tests = """
const assert=require('node:assert/strict');
const routerPartial=""" + PENDING + """;
assert.equal(routerPartial(undefined),false);
assert.equal(routerPartial({}),false);
assert.equal(routerPartial({socPercent:50}),true);
assert.equal(routerPartial({socPercent:50,inputW:0}),true);
assert.equal(routerPartial({socPercent:50,outputW:0}),true);
assert.equal(routerPartial({socPercent:50,inputW:0,outputW:0}),false);
assert.equal(routerPartial({socPercent:50,inputW:null,outputW:0}),true);
assert.equal(routerPartial({inputW:0,outputW:10}),false);
function earlyExit(elapsed,router,riverReading,riverComplete){
 const Date={now:()=>elapsed},normalDeadline=25000;
 const results={'dacha:d2':{telemetry:router}};
 const river=riverReading?{telemetry:riverReading}:undefined;
 const completeRiver=()=>riverComplete;
 while(true){

@@EXIT@@
 return false;
 }
 return true;
}
const partial={socPercent:50,inputW:0},full={...partial,outputW:0};
assert.equal(earlyExit(24000,full,null,false),false);
assert.equal(earlyExit(25000,full,null,false),true);
assert.equal(earlyExit(25000,partial,null,false),false);
assert.equal(earlyExit(69000,partial,{socPercent:50},true),false);
assert.equal(earlyExit(25000,full,{socPercent:50},false),false);
assert.equal(earlyExit(55000,full,{},false),true);
assert.equal(earlyExit(55000,partial,{},false),false);
assert.equal(earlyExit(55000,full,{socPercent:50},false),false);
"""
    tests = tests.replace("@@EXIT@@", REPLACEMENT)
    result = subprocess.run(["node", "-e", tests], capture_output=True, timeout=10)
    if result.returncode:
        raise RuntimeError("router_window_policy_test_failed")


def candidate(name, modules, transform=patch):
    from collector_probe import run
    from repair_private_powerocean import test as base_test, test_js
    mime, data = modules[name]
    updated = transform(data.decode()).encode()
    test_policy()
    base_test(updated)
    for station in ("solovky:r2", "dacha:d2", "dacha:dp3", "solovky:d2"):
        # The Solovky DELTA 2 fixture currently does not reach its normalizer.
        # Compare before/after anyway, but require working controls for both
        # Dacha stations and RIVER 2, whose early-exit condition is shared.
        require_control = station != "solovky:d2"
        if run(data, test_js, station, require_control=require_control) != run(
                updated, test_js, station, require_control=require_control):
            raise RuntimeError("station_stabilization_changed")
    return {**modules, name: (mime, updated)}


# A silent router or power-only packet also needs the remaining window.
PENDING_V2 = """(reading)=>!Number.isFinite(reading?.socPercent)||
         !Number.isFinite(reading.inputW)||!Number.isFinite(reading.outputW)"""
V2 = "routerWindowVersion:2,dp3AcDiagnosticVersion:1,"


def patch_v2(source):
    marker = "routerWindowVersion:1,dp3AcDiagnosticVersion:1,"
    for anchor in (REPLACEMENT, marker, "deadline=normalDeadline+45000,next=readerFor(reader,deadline)"):
        if source.count(anchor) != 1:
            raise RuntimeError("unexpected_router_v2_anchor")
    return source.replace(REPLACEMENT, REPLACEMENT.replace(PENDING, PENDING_V2)).replace(marker, V2)


def candidate_v2(name, modules):
    test_v2()
    return candidate(name, modules, patch_v2)


def test_v2():
    code = """
const assert=require('node:assert/strict');
function stop(elapsed,reading,riverReady=true){
 const Date={now:()=>elapsed},normalDeadline=25000;
 const results={'dacha:d2':{telemetry:reading}};
 const river={telemetry:{socPercent:55}};
 const completeRiver=()=>riverReady;
 while(elapsed<70000){
 @@EXIT@@
 return false;
 }
 return true;
}
for(const r of [undefined,null,{}, {inputW:0,outputW:0},{socPercent:80},{socPercent:80,inputW:0}]){
 for(const ms of [25000,55000,69999])assert.equal(stop(ms,r),false);
 assert.equal(stop(70000,r),true);
}
const full={socPercent:0,inputW:0,outputW:0};
assert.equal(stop(24000,full),false);
assert.equal(stop(25000,full),true);
assert.equal(stop(25000,full,false),false);
assert.equal(stop(41000,full),true);
"""
    js = code.replace("@@EXIT@@", REPLACEMENT.replace(PENDING, PENDING_V2))
    subprocess.run(["node", "-e", js], check=True, capture_output=True, timeout=10)


def report(name, modules):
    from collector_revision import revision
    if V2 in modules[name][1].decode():
        print("ROUTER_V2_ACTIVE", flush=True)
        return
    updated = candidate_v2(name, modules)
    print("ROUTER_V2_CANDIDATE " + json.dumps(revision(name, updated)), flush=True)
