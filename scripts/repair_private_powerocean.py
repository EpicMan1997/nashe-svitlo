"""One-time, hash-guarded content-only repair of the existing private Worker.
Never export source, telemetry, settings or credentials. Preserve all bindings.
"""
import os, re, json, hashlib, urllib.request, urllib.error, email, email.policy, uuid, subprocess, tempfile, time
from pathlib import Path

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None

opener=urllib.request.build_opener(NoRedirect)
root='https://api.cloudflare.com/client/v4/accounts/'+os.environ['CF_ACCOUNT']+'/workers/scripts/nashe-svitlo-private'
headers={'Authorization':'Bearer '+os.environ['CF_TOKEN']}
expected='a030c313037d221df45b79d8c93688f69140fd6937ff205f0cf7bc7fcc437194'
marker='POWER_OCEAN_INDEPENDENT_POWER_V1'
def download():
    with opener.open(urllib.request.Request(root+'/content/v2',headers=headers),timeout=25) as r:
        typ=r.headers['Content-Type']; raw=r.read(3000000)
        main=r.headers.get('CF-WORKER-MAIN-MODULE-PART')
    msg=email.message_from_bytes(('Content-Type: '+typ+'\r\nMIME-Version: 1.0\r\n\r\n').encode()+raw,policy=email.policy.default)
    parts=list(msg.iter_parts()) if msg.is_multipart() else [msg]
    if len(parts)!=1 or 'javascript' not in parts[0].get_content_type(): raise RuntimeError('unexpected module structure')
    part=parts[0]
    name=main or part.get_filename() or part.get_param('name',header='content-disposition') or 'worker.mjs'
    if not re.fullmatch(r'[a-zA-Z0-9_.\-/]{1,160}',name):raise RuntimeError('unexpected module name')
    return name,part.get_payload(decode=True)
def put(name,data):
    boundary='ns-'+uuid.uuid4().hex
    prefix=('--'+boundary+'\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n'+json.dumps({'main_module':name})+'\r\n--'+boundary+'\r\nContent-Disposition: form-data; name="'+name+'"; filename="'+name+'"\r\nContent-Type: application/javascript+module\r\n\r\n').encode()
    body=prefix+data+('\r\n--'+boundary+'--\r\n').encode()
    req=urllib.request.Request(root+'/content',data=body,method='PUT',headers={**headers,'Content-Type':'multipart/form-data; boundary='+boundary})
    try:
        with opener.open(req,timeout=45) as r: result=json.loads(r.read(1000000))
        if result.get('success') is not True:raise RuntimeError('content upload rejected')
    except urllib.error.HTTPError as exc:
        print('UPLOAD http='+str(exc.code));raise RuntimeError('content upload rejected') from None

def digest(data):return hashlib.sha256(data).hexdigest()
def replace_once(source,old,new):
    if source.count(old)!=1:raise RuntimeError('unexpected patch anchor')
    return source.replace(old,new,1)

def patch(source):
    # Limit this to PowerOcean. Independent time evidence is retained per field.
    old="for(const [k,f] of Object.entries(row?.fields??{}))keep(k,f.value,f.at);"
    source=replace_once(source,old,"for(const [k,f] of Object.entries(row?.fields??{})){if(key==='home:po'&&k==='socPercent'&&row?.socChoice?.conflict)continue;keep(k,f.value,f.at);}")
    branch="""// POWER_OCEAN_INDEPENDENT_POWER_V1
  if(key==='home:po'){
   // SOC is optional: a conflicted pack reading must never suppress fresh power.
   const keys=['gridW','homeW','batteryW','solarW'];
   const newest=Math.max(...keys.filter(k=>fields[k]).map(k=>Date.parse(fields[k].at)));
   const power=Object.fromEntries(keys.filter(k=>fields[k]&&newest-Date.parse(fields[k].at)<=30000).map(k=>[k,fields[k].value]));
   const hasPower=valid(power.batteryW,-30000,30000)||(valid(power.gridW,-30000,30000)&&valid(power.homeW,0,30000)&&(valid(power.solarW,0,30000)||power.gridW-power.homeW>=50));
   if(hasPower){
    const stamp=Math.min(...Object.keys(power).map(k=>Date.parse(fields[k].at)));
    const reading={...power,updatedAt:new Date(stamp).toISOString(),source:'private-mqtt'};
    if(fields.socPercent&&Math.abs(Date.parse(fields.socPercent.at)-stamp)<=30000){
     reading.socPercent=fields.socPercent.value;
     reading.socUpdatedAt=fields.socPercent.at;
     reading.socVerifiedVersion=REV;
    }
    if(valid(power.gridW,-30000,30000))reading.inputW=Math.max(0,power.gridW);
    if(valid(power.homeW,0,30000))reading.outputW=power.homeW;
    const measured=valid(power.batteryW,-30000,30000)?power.batteryW:null;
    const net=valid(power.gridW,-30000,30000)&&valid(power.homeW,0,30000)?
     valid(power.solarW,0,30000)?power.gridW+power.solarW-power.homeW:power.gridW-power.homeW>=50?power.gridW-power.homeW:null:null;
    const mode=w=>w>2?'charging':w< -2?'discharging':'holding';
    const watts=net!==null&&(measured===null||Math.abs(net)>=50&&mode(net)!==mode(measured))?net:measured;
    reading.operation=watts===null?'unknown':mode(watts);
    frame.devices[key]=reading;frame.availability[key]='readable';continue;
   }
   // No trustworthy power: never re-label an older SOC as current flow.
   delete frame.devices[key];frame.availability[key]='unavailable';continue;
  }
"""
    source=replace_once(source,'cache[key]=fields;', 'cache[key]=fields;\n  '+branch)
    # The existing fresh/trusted gate may demand a complete SOC reading.
    source=replace_once(source,'if(fresh(r,now)&&trusted(r,key)){result.devices[key]=r;',"""if((key==='home:po'?r&&Number.isFinite(Date.parse(r.updatedAt))&&Date.parse(r.updatedAt)<=now&&now-Date.parse(r.updatedAt)<=TTL_MS&&['charging','discharging','holding'].includes(r.operation):fresh(r,now)&&trusted(r,key))){result.devices[key]=r;""")
    source=replace_once(source,"if(old&&trusted(old,key))keep(key,old.socPercent,old.updatedAt,old.operation===","if(old&&trusted(old,key))keep(key,old.socPercent,key==='home:po'?(old.socUpdatedAt??old.updatedAt):old.updatedAt,old.operation===")
    return source

# Run the deployed implementation in a local VM. No network, credentials or
# service calls are exposed to test code; tests use only synthetic measurements.
test_js=r"""
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync(process.argv[2],'utf8').replace(/^import[^\n]*\n/gm,'').replace(/export default\s*\{/,'const workerExport = {').replace(/\bexport (?=(?:const|function|class)\b)/g,'');
const ctx=vm.createContext({Date,Math,Number,Object,Array,JSON,Map,Set,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,DataView,URL,Response,console:{log(){},warn(){},error(){}}});
vm.runInContext(source+'\n;globalThis.test={stabilizeFrame,safeFrame,lastKnownHistory};',ctx,{timeout:3000});
const {stabilizeFrame,safeFrame}=ctx.test;
const now=Date.parse('2026-12-08T11:00:00Z'),stamp=new Date(now-24000).toISOString();
const mk=(g,h,b,soc,conflict=false)=>({devices:{'home:po':{telemetry:{gridW:g,homeW:h,batteryW:b,solarW:0,...(soc===undefined?{}:{socPercent:soc})},receivedAt:stamp,socChoice:{conflict},fields:Object.fromEntries(Object.entries({gridW:g,homeW:h,batteryW:b,solarW:0,...(soc===undefined?{}:{socPercent:soc})}).map(([k,value])=>[k,{value,at:stamp}]))}}});
const empty=()=>({devices:{},availability:{}});
for(const [g,h,b,mode] of [[0,331,331,'discharging'],[686,209,-477,'charging'],[172,172,0,'holding']]){
 const result=mk(g,h,b,82,true);
 const frame=stabilizeFrame(empty(),result,null,now);
 const po=frame.devices['home:po'];assert.equal(po.operation,mode);assert.equal(po.socPercent,undefined);assert.equal(po.updatedAt,stamp);
 const exposed=safeFrame(frame,now).devices['home:po'];assert.equal(exposed.operation,mode);assert.equal(exposed.updatedAt,stamp);
}
const healthy=stabilizeFrame(empty(),mk(686,209,477,82,false),null,now);
assert.equal(healthy.devices['home:po'].socPercent,82);
const later=now+180000,partial=stabilizeFrame(empty(),{devices:{'home:po':{fields:{batteryW:{value:-300,at:new Date(later-1000).toISOString()}},socChoice:{conflict:true}}}},healthy,later);
assert.equal(partial.devices['home:po'].operation,'discharging');assert.equal(partial.devices['home:po'].socPercent,undefined);
assert.equal(safeFrame(partial,later).devices['home:po'].operation,'discharging');
const noPower=stabilizeFrame(empty(),{devices:{'home:po':{fields:{socPercent:{value:82,at:stamp}}}}},null,now);
assert.equal(noPower.devices['home:po'],undefined);
assert.equal(safeFrame(healthy,now+86400000).devices['home:po'],undefined);
"""
def test(data):
    with tempfile.TemporaryDirectory() as tmp:
        p=Path(tmp)/'worker.mjs';p.write_bytes(data)
        q=Path(tmp)/'test.cjs';q.write_text(test_js)
        # Never relay Node error lines: they could quote source.
        for args in (['node','--check',str(p)],['node',str(q),str(p)]):
            r=subprocess.run(args,capture_output=True,timeout=15)
            if r.returncode:
                # Only fixed failure classes, no message or source snippets.
                out=r.stderr.decode(errors='replace')
                kind=next((x for x in ('SyntaxError','ReferenceError','AssertionError','TypeError') if x in out),'unknown')
                match=re.search(r'test\.cjs:(\d+):\d+',out)
                print('TEST_FAILED kind='+kind+' test_line='+(match.group(1) if match else 'none'))
                raise RuntimeError('test failed before deployment')
    print('TESTS passed: independent power, charge/discharge/hold, SOC conflict, stale data, safeFrame')

def health():
    url='https://nashe-svitlo-private.ssolovko.workers.dev/health'
    with opener.open(urllib.request.Request(url,headers={'Cache-Control':'no-cache','Origin':'https://epicman1997.github.io','User-Agent':'NasheSvitloDiagnostics/1.0'}),timeout=15) as r:obj=json.loads(r.read(1000000))
    # Only counts and age, no telemetry values.
    station=(obj.get('stationStatus') or {}).get('home:po') or {}
    fields=(obj.get('fieldCacheStatus') or {}).get('home:po') or {}
    return {'status':obj.get('status') in ('ok','degraded'),'devices':obj.get('devices') if isinstance(obj.get('devices'),int) else None,
            'power_fields':sum(type(fields.get(k)) in (int,float) and 0<=fields[k]<=240 for k in ('gridW','homeW','solarW','batteryW')),'complete_soc':station.get('cachedComplete') is True}

def main():
    name,original=download()
    source=original.decode('utf-8')
    if marker in source:
        test(original);print('ALREADY_DEPLOYED hash='+digest(original));return
    if digest(original)!=expected:raise RuntimeError('source changed since audit; no deployment')
    updated=patch(source).encode()
    test(updated)
    # Recheck immediately before changing source, and update content only.
    if digest(download()[1])!=expected:raise RuntimeError('concurrent deployment; no changes made')
    before=health();print('BEFORE '+json.dumps(before))
    put(name,updated)
    print('UPLOAD accepted')
    try:
        for _ in range(5):
            time.sleep(3)
            if digest(download()[1])==digest(updated):break
        else:raise RuntimeError('content verification failed')
        after=health();print('AFTER '+json.dumps(after))
        if before['status'] and not after['status']:raise RuntimeError('health regression')
        print('DEPLOYED hash='+digest(updated))
    except Exception:
        # Only roll back our own exact change, never a concurrent owner update.
        if digest(download()[1])==digest(updated):
            put(name,original);print('ROLLBACK completed')
        raise

if __name__=='__main__':
    try: main()
    except Exception as exc:
        # No exception detail, response or source printed.
        print('REPAIR_FAILED '+type(exc).__name__+(' http='+str(exc.code) if isinstance(exc,urllib.error.HTTPError) else ''))
        raise SystemExit(1)
