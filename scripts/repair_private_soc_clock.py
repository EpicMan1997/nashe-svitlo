"""Preserve the separate SOC clock in the existing private collector.
No credentials, source or telemetry values are printed. Existing storage and
bindings remain unchanged; patch and test before any version activation.
"""
import json
import re
import subprocess
import tempfile
import time
import urllib.request
import urllib.error
from pathlib import Path
import inspect_po_dec11 as cf
import deploy_po_evidence as deploy
from repair_private_powerocean import replace_once, test_js

MARKER="POWER_OCEAN_SEPARATE_SOC_V1"
ANCHOR="    if(fields.socPercent&&Math.abs(Date.parse(fields.socPercent.at)-stamp)<=30000){"
BRANCH="""    // POWER_OCEAN_SEPARATE_SOC_V1
    if(fields.socPercent&&valid(fields.socPercent.value,0,100)){
     const socAt=Date.parse(fields.socPercent.at);
     if(Number.isFinite(socAt)&&socAt<=now&&now-socAt<=TTL_MS)
      reading.socObservation={socPercent:fields.socPercent.value,updatedAt:new Date(socAt).toISOString()};
    }
"""
HEALTH='diagnosticVersion:AUDIT_REV,cacheBackend:'
def configure():
    cf.root=cf.root.replace('/nashe-svitlo-ecoflow','/nashe-svitlo-private')
    deploy.root=cf.root
    cf.host=cf.host.replace('nashe-svitlo-ecoflow','nashe-svitlo-private')
    deploy.host=cf.host
def patch(source):
    if MARKER in source:return source
    if 'POWER_OCEAN_INDEPENDENT_POWER_V1' not in source or 'PRIVATE_TELEMETRY_SQLITE_V1' not in source:
        raise RuntimeError('unexpected_private_revision')
    if source.count(ANCHOR)!=1 or source.count(HEALTH)!=1:raise RuntimeError('unexpected_private_anchor')
    return source.replace(ANCHOR,BRANCH+ANCHOR,1).replace(HEALTH,'diagnosticVersion:AUDIT_REV,separateSocVersion:1,cacheBackend:',1)
def river_v1(source):
    # Waiting for a late PD total uses the same subscription and original
    # measurement timestamps. End at the usual window if totals arrived.
    marker = 'riverWindowVersion:1'
    if marker in source:
        return source
    if 'const completeRiver=' not in source or "const rec=results[d.key]" not in source:
        raise RuntimeError('unexpected_river_collector')
    source = replace_once(source, 'const deadline=Date.now()+25000,next=readerFor(reader,deadline);',
        'const normalDeadline=Date.now()+25000,deadline=normalDeadline+30000,next=readerFor(reader,deadline);')
    source = replace_once(source, "u16(30),bytes(0),str(cid)", "u16(60),bytes(0),str(cid)")
    source = replace_once(source, 'while(Date.now()<deadline){p=await next();',
        """while(Date.now()<deadline){
        const river=results['solovky:r2'];
        if(Date.now()>=normalDeadline&&(!river||completeRiver(river.telemetry)))break;
        p=await next();""")
    return replace_once(source, 'separateSocVersion:1,cacheBackend:', 'separateSocVersion:1,'+marker+',cacheBackend:')

def extend_river_window(source):
    """Allow one minute plus jitter for PD totals, without extending cache TTL."""
    if 'riverWindowVersion:2' in source:
        return source
    source = river_v1(source)
    source = replace_once(source, 'deadline=normalDeadline+30000,next=readerFor(reader,deadline)',
        'deadline=normalDeadline+45000,next=readerFor(reader,deadline)')
    source = replace_once(source, 'u16(60),bytes(0),str(cid)', 'u16(80),bytes(0),str(cid)')
    source = replace_once(source,
        'if(Date.now()>=normalDeadline&&(!river||completeRiver(river.telemetry)))break;',
        """if(Date.now()>=normalDeadline&&(!river||completeRiver(river.telemetry)||
           (Date.now()>=normalDeadline+30000&&!Number.isFinite(river.telemetry?.socPercent))))break;""")
    return replace_once(source, 'riverWindowVersion:1,cacheBackend:', 'riverWindowVersion:2,cacheBackend:')

def tests(data):
    extra=r"""
const independent=mk(686,209,477,82,false);
const socAt=new Date(now-130000).toISOString();
independent.devices['home:po'].fields.socPercent.at=socAt;
// The power packet has no simultaneous SOC; only the separate field does.
delete independent.devices['home:po'].telemetry.socPercent;
const asyncFrame=stabilizeFrame(empty(),independent,null,now);
const independentReading=asyncFrame.devices['home:po'];
assert.equal(independentReading.socPercent,undefined);
assert.equal(independentReading.updatedAt,stamp);
assert.equal(independentReading.socObservation.socPercent,82);
assert.equal(independentReading.socObservation.updatedAt,socAt);
assert.equal(safeFrame(asyncFrame,now).devices['home:po'].socObservation.updatedAt,socAt);
const conflict=stabilizeFrame(empty(),mk(686,209,477,82,true),null,now);
assert.equal(conflict.devices['home:po'].socObservation,undefined);
"""
    with tempfile.TemporaryDirectory() as tmp:
        p=Path(tmp)/'worker.mjs';p.write_bytes(data)
        q=Path(tmp)/'test.cjs';q.write_text(test_js+extra)
        for cmd in (['node','--check',str(p)],['node',str(q),str(p)]):
            r=subprocess.run(cmd,capture_output=True,timeout=20)
            if r.returncode:
                err=r.stderr.decode(errors='replace')
                kind=next((k for k in ('AssertionError','ReferenceError','SyntaxError','TypeError') if k in err),'other')
                match=re.search(r'test\.cjs:(\d+):\d+',err)
                print('PRIVATE_SOC_TEST_FAILURE kind='+kind+' line='+(match.group(1) if match else 'unknown')+' existing_test_lines='+str(len(test_js.splitlines())),flush=True)
                raise RuntimeError('private_synthetic_test_failed')
    print('PRIVATE_SOC_TESTS_PASSED',flush=True)
def health():
    req=urllib.request.Request(cf.host+'/health',headers={'Cache-Control':'no-cache','Origin':'https://epicman1997.github.io','User-Agent':'NasheSvitloDiagnostics/1.0'})
    with cf.opener.open(req,timeout=15) as r:obj=json.loads(r.read(1000000))
    return {'healthy':obj.get('status') in ('ok','degraded'),'separate_soc_version':obj.get('separateSocVersion'),'river_window_version':obj.get('riverWindowVersion'),'sqlite':obj.get('cacheBackend')=='sqlite-do'}
def main():
    configure()
    name,modules=cf.download();original=deploy.executable(modules)
    before=health()
    if not before['healthy'] or not before['sqlite']:raise RuntimeError('private_collector_unhealthy')
    source=original[name][1].decode('utf-8')
    changed=extend_river_window(patch(source)).encode()
    tests(changed)
    if changed==original[name][1] and before['separate_soc_version']==1 and before['river_window_version']==2:
        print('PRIVATE_SOC_ACTIVE',flush=True);return
    before_bindings=deploy.bindings();before_schedules=deploy.schedules()
    if not before_schedules or not any(n=='PRIVATE_SNAPSHOT_DO' for n,t in before_bindings):raise RuntimeError('private_settings_missing')
    previous=deploy.active_version();latest=deploy.latest_version()
    updated={**original,name:('application/javascript+module',changed)}
    if cf.fingerprint(deploy.executable(cf.download()[1]))!=cf.fingerprint(original) or deploy.active_version()!=previous or deploy.latest_version()!=latest:
        raise RuntimeError('concurrent_private_deployment')
    candidate=None
    try:
        if changed!=original[name][1]:
            cf.put(name,updated)
            candidate=deploy.await_uploaded_content(latest,updated)
        else: candidate=latest
        if deploy.bindings()!=before_bindings or deploy.schedules()!=before_schedules:raise RuntimeError('private_settings_changed')
        if deploy.active_version() not in (previous,candidate):raise RuntimeError('concurrent_private_activation')
        if deploy.active_version()!=candidate or health()['river_window_version']!=2:
            deploy.activate(candidate)
        for _ in range(12):
            after=health()
            if after['healthy'] and after['sqlite'] and after['separate_soc_version']==1 and after['river_window_version']==2 and deploy.active_version()==candidate:
                print('PRIVATE_SOC_ACTIVE '+json.dumps(after),flush=True);return
            time.sleep(5)
        raise RuntimeError('private_activation_not_verified')
    except Exception:
        if candidate is not None and candidate!=previous and deploy.active_version()==candidate and deploy.latest_version()==candidate:
            deploy.activate(previous)
            print('PRIVATE_SOC_ROLLBACK_REQUESTED',flush=True)
        raise
if __name__=='__main__':
    try:main()
    except Exception as e:
        print('PRIVATE_SOC_FAILED '+type(e).__name__+(' http='+str(e.code) if isinstance(e,urllib.error.HTTPError) else ' reason='+str(e) if isinstance(e,RuntimeError) else ''),flush=True)
        raise SystemExit(1)
