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


def candidate(name, modules):
    from collector_probe import run
    from repair_private_powerocean import test as base_test, test_js
    mime, data = modules[name]
    updated = patch(data.decode()).encode()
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


def report(name, modules):
    from collector_revision import revision
    if VERSION in modules[name][1].decode():
        print("ROUTER_WINDOW_ACTIVE", flush=True)
        return
    try:
        updated = candidate(name, modules)
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired):
        print("::warning::Router window candidate unavailable", flush=True)
        return
    print("ROUTER_WINDOW_CANDIDATE " + json.dumps(revision(name, updated)), flush=True)
