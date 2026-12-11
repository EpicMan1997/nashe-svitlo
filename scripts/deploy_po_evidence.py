"""Deploy tested gateway source only. Preserve the existing Worker, bindings,
cron and Durable Object storage. Roll back on code/health regression.
No source, credentials, raw telemetry or private binding values in logs.
"""
import json, re, subprocess, tempfile, time, urllib.request, urllib.error
from pathlib import Path
from inspect_po_dec11 import download, fingerprint, put, opener, root, headers, host

def api(path):
    with opener.open(urllib.request.Request(root+path,headers=headers),timeout=20) as r:
        response=json.loads(r.read(2000000))
    if response.get('success') is not True:raise RuntimeError('metadata unavailable')
    return response['result']

def health():
    req=urllib.request.Request(host+'/health',headers={'Cache-Control':'no-cache','Origin':'https://epicman1997.github.io','User-Agent':'NasheSvitloDiagnostics/1.0'})
    with opener.open(req,timeout=15) as r:obj=json.loads(r.read(1000000))
    return {'version':obj.get('actualSupplyVersion'),'healthy':obj.get('status') in ('ok','degraded'),'devices':obj.get('devices') if type(obj.get('devices')) is int else None}

def actual():
    req=urllib.request.Request(host+'/actual',headers={'Cache-Control':'no-cache','Origin':'https://epicman1997.github.io','User-Agent':'NasheSvitloDiagnostics/1.0'})
    with opener.open(req,timeout=15) as r:obj=json.loads(r.read(200000))
    raw=obj.get('locations',{}).get('home',{}).get('days',{}).get('2026-12-11','')
    return isinstance(raw,str) and len(raw)==1440 and raw[248:416]=='5'*168 and raw[416]=='4'

def executable(modules):
    return {k:v for k,v in modules.items() if v[0]!='application/source-map'}

def bindings():
    return sorted((b['name'],b['type']) for b in api('/settings').get('bindings',[]) if isinstance(b,dict) and 'name' in b and 'type' in b)

def schedules():
    return sorted(s['cron'] for s in api('/schedules').get('schedules',[]))

def main():
    actual_source=Path('cloudflare/ecoflow/actual.mjs').read_text()
    worker_source=Path('cloudflare/ecoflow/worker.mjs').read_text()
    version=re.search(r'SUPPLY_INFERENCE_VERSION=(\d+);',actual_source)
    target=int(version.group(1)) if version else 0
    if target not in (19,20,21) or 'PO_EVIDENCE_VERSION=1;' not in actual_source:raise RuntimeError('unexpected source revision')
    # Single import, no dependencies; keep identical module exports to deployed bundle.
    worker,n=re.subn(r"^import [^\n]+ from './actual\.mjs';\n",'',worker_source,count=1)
    if n!=1 or re.search(r'^import\b',worker,re.M):raise RuntimeError('unexpected module imports')
    source=(actual_source+'\n'+worker).encode()
    with tempfile.TemporaryDirectory() as tmp:
        path=Path(tmp)/'worker.mjs';path.write_bytes(source)
        if subprocess.run(['node','--check',str(path)],capture_output=True).returncode:raise RuntimeError('bundle syntax failed')
    name,original=download();original=executable(original)
    before=health()
    print('PO_DEPLOY_BEFORE '+json.dumps(before))
    if not before['healthy'] or before['version'] not in (19,20,21) or before['version']>target:raise RuntimeError('unexpected production revision')
    before_bindings=bindings();before_schedules=schedules()
    if not any(n=='TELEMETRY' for n,t in before_bindings):raise RuntimeError('missing telemetry binding')
    if not before_schedules:raise RuntimeError('missing cron')
    updated={name:('application/javascript+module',source)}
    if fingerprint(original)==fingerprint(updated):
        print('PO_DEPLOY_ALREADY_CURRENT');return
    if fingerprint(executable(download()[1]))!=fingerprint(original):raise RuntimeError('concurrent deploy')
    put(name,updated)
    try:
        if fingerprint(executable(download()[1]))!=fingerprint(updated):raise RuntimeError('content not verified')
        if bindings()!=before_bindings:raise RuntimeError('binding_changed')
        if schedules()!=before_schedules:raise RuntimeError('cron_changed')
        print('GATEWAY_CONTENT_AND_SETTINGS_VERIFIED',flush=True)
        for attempt in range(20):
            time.sleep(5)
            after=health()
            print('GATEWAY_HEALTH_CHECK '+json.dumps({'attempt':attempt+1,**after}),flush=True)
            if after['healthy'] and after['version']==target:break
        else:raise RuntimeError('health verification failed')
        print('PO_DEPLOY_ACTIVE '+json.dumps(after)+' bindings_preserved=true cron_preserved=true')
        # The minute cron or /health refresh updates history; require real confirmation.
        # This Dec 11 reference naturally expires from the public three-day window.
        if time.time()>__import__('datetime').datetime.fromisoformat('2026-12-13T00:00:00+00:00').timestamp():
            return
        for _ in range(12):
            if actual():
                print('PO_DEPLOY_REFERENCE confirmed_off_minutes=168');return
            time.sleep(5)
        # Worker healthy, but reference may await cron. Do not claim history verified.
        print('PO_DEPLOY_REFERENCE awaiting_collection')
    except Exception:
        if fingerprint(executable(download()[1]))==fingerprint(updated):
            put(name,original);print('PO_DEPLOY_ROLLBACK restored=true')
        raise

if __name__=='__main__':
    try:main()
    except Exception as e:
        print('PO_DEPLOY_FAILED '+type(e).__name__+(' http='+str(e.code) if isinstance(e,urllib.error.HTTPError) else ' reason='+str(e) if isinstance(e,RuntimeError) else ''))
        raise SystemExit(1)
