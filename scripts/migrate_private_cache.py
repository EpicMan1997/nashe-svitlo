"""One-time migration of the private collector's hot cache from KV to SQLite.
Inherit all existing bindings; never export source, settings or readings.
"""
import json, re, subprocess, tempfile, time, uuid, urllib.request, urllib.error
from pathlib import Path
from repair_private_powerocean import root, headers, opener, download, digest, put, test, replace_once

MARKER='PRIVATE_TELEMETRY_SQLITE_V1'
BINDING='PRIVATE_SNAPSHOT_DO'
CLASS='PrivateSnapshotCache'
DO_CLASS=r"""
// PRIVATE_TELEMETRY_SQLITE_V1
export class PrivateSnapshotCache {
 constructor(state,env){
  this.state=state;
  state.blockConcurrencyWhile(async()=>{
   if(await state.storage.get('snapshot-v1')!==undefined)return;
   try{
    const old=await env.TELEMETRY_KV.get(CACHE_KEY,{type:'json'});
    if(old&&typeof old==='object')await state.storage.put('snapshot-v1',old);
   }catch{console.warn('Private cache seed unavailable');}
  });
 }
 async fetch(request){
  if(new URL(request.url).pathname!=='/snapshot')return new Response(null,{status:404});
  if(request.method==='GET'){
   const value=await this.state.storage.get('snapshot-v1');
   return new Response(JSON.stringify(value??null),{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
  }
  if(request.method!=='PUT')return new Response(null,{status:405});
  const text=await request.text();
  if(text.length>1000000)return new Response(null,{status:413});
  let value;try{value=JSON.parse(text);}catch{return new Response(null,{status:400});}
  if(!value?.frame||typeof value.frame!=='object'||!value.status||typeof value.status!=='object')return new Response(null,{status:400});
  await this.state.storage.put('snapshot-v1',value);
  return new Response(null,{status:204});
 }
}
"""
DO_ACCESS=r"""
function snapshotStub(env){return env.PRIVATE_SNAPSHOT_DO.get(env.PRIVATE_SNAPSHOT_DO.idFromName('private-telemetry-v1'));}
async function getCached(env){
 if(env.PRIVATE_SNAPSHOT_DO){
  try{
   const response=await snapshotStub(env).fetch('https://internal/snapshot');
   if(response.ok){
    const value=await response.json();
    if(value&&typeof value==='object')return {...value,_cacheBackend:'sqlite-do'};
   }
  }catch{console.warn('Private SQLite cache read unavailable');}
 }
 // Read-only fallback; retain original timestamp. No recurring KV writes.
 const value=await env.TELEMETRY_KV.get(CACHE_KEY,{type:'json'});
 return value?{...value,_cacheBackend:'legacy-kv'}:null;
}
async function savePrivateSnapshot(env,value){
 if(!env.PRIVATE_SNAPSHOT_DO)throw Error('Private SQLite binding missing');
 const response=await snapshotStub(env).fetch('https://internal/snapshot',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
 if(!response.ok)throw Error('Private SQLite write failed');
}
"""
def api(path):
    with opener.open(urllib.request.Request(root+path,headers=headers),timeout=20) as r:
        obj=json.loads(r.read(2000000))
    if obj.get('success') is not True:raise RuntimeError('metadata unavailable')
    return obj['result']

def patch(source):
    if 'POWER_OCEAN_INDEPENDENT_POWER_V1' not in source:raise RuntimeError('unexpected collector revision')
    if len(re.findall(r'\.TELEMETRY_KV\s*\.\s*put\s*\(',source))!=1:raise RuntimeError('unexpected KV writer count')
    pattern=r'async function getCached\(env\)\{[^\n]*?return await env\.TELEMETRY_KV\.get\(CACHE_KEY,\{type:[\x27"]json[\x27"]\}\);\}'
    matches=list(re.finditer(pattern,source))
    if len(matches)!=1:raise RuntimeError('unexpected cache reader')
    source=source[:matches[0].start()]+DO_CLASS+DO_ACCESS+source[matches[0].end():]
    source=replace_once(source,'await env.TELEMETRY_KV.put(CACHE_KEY,JSON.stringify({frame,status}));','await savePrivateSnapshot(env,{frame,status});')
    source=replace_once(source,'diagnosticVersion:AUDIT_REV,status:','diagnosticVersion:AUDIT_REV,cacheBackend:cached?._cacheBackend??"empty",status:')
    if re.search(r'\.TELEMETRY_KV\s*\.\s*put\s*\(',source):raise RuntimeError('KV writer remains')
    return source

def upload(name,data,settings):
    bindings=settings.get('bindings')
    if not isinstance(bindings,list) or not all(isinstance(b,dict) and isinstance(b.get('name'),str) for b in bindings):raise RuntimeError('binding metadata missing')
    names={b['name'] for b in bindings}
    if 'TELEMETRY_KV' not in names or BINDING in names or any(b.get('type')=='durable_object_namespace' for b in bindings):raise RuntimeError('unexpected cache bindings')
    if not settings.get('compatibility_date'):raise RuntimeError('missing compatibility date')
    metadata={k:settings[k] for k in ('compatibility_date','compatibility_flags','observability','placement','limits','logpush','tail_consumers') if k in settings and settings[k] is not None}
    metadata.update({'main_module':name,'bindings':[{'type':'inherit','name':b['name']} for b in bindings]+[{'type':'durable_object_namespace','name':BINDING,'class_name':CLASS}],
        'migrations':{'new_tag':'private-cache-sqlite-v1','new_sqlite_classes':[CLASS]}})
    boundary='ns-'+uuid.uuid4().hex
    body=('--'+boundary+'\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n'+json.dumps(metadata)+'\r\n--'+boundary+'\r\nContent-Disposition: form-data; name="'+name+'"; filename="'+name+'"\r\nContent-Type: application/javascript+module\r\n\r\n').encode()+data+('\r\n--'+boundary+'--\r\n').encode()
    req=urllib.request.Request(root+'?bindings_inherit=strict',data=body,method='PUT',headers={**headers,'Content-Type':'multipart/form-data; boundary='+boundary})
    try:
        with opener.open(req,timeout=45) as r:result=json.loads(r.read(2000000))
    except urllib.error.HTTPError as e:
        try:codes=[x.get('code') for x in json.loads(e.read(1000000)).get('errors',[]) if type(x.get('code')) is int]
        except Exception:codes=[]
        print('KV_MIGRATION_UPLOAD http='+str(e.code)+' codes='+json.dumps(codes));raise
    if result.get('success') is not True:raise RuntimeError('upload rejected')
    print('KV_MIGRATION_UPLOAD accepted')
    return names

def probe():
    url='https://nashe-svitlo-private.ssolovko.workers.dev/health'
    with opener.open(urllib.request.Request(url,headers={'Cache-Control':'no-cache','Origin':'https://epicman1997.github.io','User-Agent':'NasheSvitloDiagnostics/1.0'}),timeout=15) as r:obj=json.loads(r.read(1000000))
    return {'ok':obj.get('status') in ('ok','degraded'),'devices':obj.get('devices') if type(obj.get('devices')) is int else None,
            'backend':obj.get('cacheBackend') if obj.get('cacheBackend') in ('sqlite-do','legacy-kv','empty') else 'unknown',
            'attempt':obj.get('lastAttemptAt')}

def test_cache(data):
    test(data)
    js=r"""
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync(process.argv[2],'utf8').replace(/^import[^\n]*\n/gm,'').replace(/export default\s*\{/,'const workerExport = {').replace(/\bexport (?=(?:const|function|class)\b)/g,'');
const ctx=vm.createContext({Date,Math,Number,Object,Array,JSON,Map,Set,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,DataView,URL,Response,Request,console:{log(){},warn(){},error(){}}});
vm.runInContext(source+'\n;globalThis.test={PrivateSnapshotCache,getCached,savePrivateSnapshot};',ctx,{timeout:3000});
(async()=>{
 const {PrivateSnapshotCache,getCached,savePrivateSnapshot}=ctx.test;
 const rows=new Map();let reads=0,writes=0,ready;
 const seed={frame:{emittedAt:'2026-12-09T08:00:00Z'},status:{lastAttemptAt:'2026-12-09T08:00:00Z'}};
 const env={TELEMETRY_KV:{get:async()=>{reads++;return seed},put:async()=>{writes++;throw Error('KV write forbidden')}}};
 const state={storage:{get:async k=>rows.get(k),put:async(k,v)=>rows.set(k,v)},blockConcurrencyWhile:fn=>{ready=fn();return ready}};
 const object=new PrivateSnapshotCache(state,env);await ready;
 env.PRIVATE_SNAPSHOT_DO={idFromName:n=>n,get:()=>({fetch:(url,init)=>object.fetch(new Request(url,init))})};
 assert.equal((await getCached(env))._cacheBackend,'sqlite-do');assert.equal(reads,1);
 for(let i=0;i<720;i++)await savePrivateSnapshot(env,{frame:{i},status:{}});
 assert.equal((await getCached(env)).frame.i,719);assert.equal(writes,0);assert.equal(reads,1);
 const second=new PrivateSnapshotCache(state,env);await ready;assert.equal(reads,1);
 assert.equal((await second.fetch(new Request('https://internal/snapshot',{method:'DELETE'}))).status,405);
 assert.equal((await second.fetch(new Request('https://internal/snapshot',{method:'PUT',body:'bad'}))).status,400);
 const failed={...env,PRIVATE_SNAPSHOT_DO:{idFromName:n=>n,get:()=>({fetch:async()=>{throw Error('offline')}})}};
 assert.equal((await getCached(failed))._cacheBackend,'legacy-kv');
 assert.equal((await getCached(failed)).frame.emittedAt,seed.frame.emittedAt);
 await assert.rejects(savePrivateSnapshot(failed,seed));assert.equal(writes,0);
})().catch(()=>{process.exitCode=1});
"""
    with tempfile.TemporaryDirectory() as tmp:
        p=Path(tmp)/'worker.mjs';p.write_bytes(data)
        q=Path(tmp)/'test.cjs';q.write_text(js)
        r=subprocess.run(['node',str(q),str(p)],capture_output=True,timeout=25)
        if r.returncode:raise RuntimeError('SQLite synthetic test failed')
    print('KV_MIGRATION_TESTS passed: seed, 720 writes, restart, read-only fallback, zero KV writes')

def main():
    name,original=download()
    if MARKER.encode() in original:
        test_cache(original)
        h=probe();print('KV_MIGRATION_ALREADY_ACTIVE backend='+h['backend'])
        if h['backend']!='sqlite-do':raise RuntimeError('cache not active')
        return
    updated=patch(original.decode()).encode()
    test_cache(updated)
    settings=api('/settings');schedules=api('/schedules');before=probe()
    if not before['ok']:raise RuntimeError('collector unhealthy before deployment')
    if digest(download()[1])!=digest(original):raise RuntimeError('concurrent deployment')
    names=upload(name,updated,settings)
    rollback=original+('\n'+DO_CLASS+'\n').encode()
    try:
        for _ in range(6):
            time.sleep(2)
            if digest(download()[1])==digest(updated):break
        else:raise RuntimeError('source not verified')
        actual=api('/settings');actual_names={b['name'] for b in actual.get('bindings',[])}
        if actual_names!=names|{BINDING}:raise RuntimeError('binding check failed')
        # Compare only cron definitions: IDs and update timestamps may change.
        cron=lambda o:sorted(x['cron'] for x in o.get('schedules',[]))
        if cron(api('/schedules'))!=cron(schedules):raise RuntimeError('cron changed')
        for _ in range(6):
            after=probe()
            if after['ok'] and after['backend']=='sqlite-do':break
            time.sleep(3)
        else:raise RuntimeError('SQLite not healthy')
        print('KV_MIGRATION_ACTIVE backend=sqlite-do bindings_preserved=true cron_preserved=true devices='+str(after['devices']))
        for _ in range(24):
            time.sleep(5)
            after=probe()
            if after['ok'] and after['backend']=='sqlite-do' and after['attempt'] and after['attempt']!=before['attempt']:
                print('KV_MIGRATION_LIVE new_collection=true devices='+str(after['devices']))
                return
        raise RuntimeError('scheduled collection not observed')
    except Exception:
        if digest(download()[1])==digest(updated):
            put(name,rollback);print('KV_MIGRATION_ROLLBACK code_restored=true namespace_retained=true')
        raise

if __name__=='__main__':
    try:main()
    except Exception as e:
        print('KV_MIGRATION_FAILED '+type(e).__name__+(' http='+str(e.code) if isinstance(e,urllib.error.HTTPError) else ''))
        raise SystemExit(1)
