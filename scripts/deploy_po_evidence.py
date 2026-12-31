"""Deploy tested gateway source only. Preserve the existing Worker, bindings,
cron and Durable Object storage. Roll back on code/health regression.
No source, credentials, raw telemetry or private binding values in logs.
"""
import argparse, json, re, subprocess, tempfile, time, urllib.request, urllib.error, uuid
from datetime import datetime, timezone
from pathlib import Path
from inspect_po_dec11 import download, fingerprint, put, opener, root, headers, host

def api(path, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    request = urllib.request.Request(
        root+path, data=data,
        headers=headers if data is None else {**headers, "Content-Type": "application/json"},
        method="GET" if data is None else "POST")
    with opener.open(request,timeout=20) as r:
        response=json.loads(r.read(2000000))
    if response.get('success') is not True:raise RuntimeError('metadata unavailable')
    return response['result']

def health():
    req=urllib.request.Request(host+'/health?verify='+str(time.time_ns()),headers={'Cache-Control':'no-cache','Origin':'https://epicman1997.github.io','User-Agent':'NasheSvitloDiagnostics/1.0'})
    with opener.open(req,timeout=15) as r:obj=json.loads(r.read(1000000))
    status=obj.get('status')
    return {'version':obj.get('actualSupplyVersion'),'status':status if status in ('ok','degraded','unavailable') else 'unknown','healthy':status in ('ok','degraded'),'devices':obj.get('devices') if type(obj.get('devices')) is int else None}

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

def version_id(value):
    try:
        return str(uuid.UUID(value))
    except (ValueError, TypeError, AttributeError):
        raise RuntimeError("invalid_version_identifier") from None

def active_deployment():
    deployments=api('/deployments').get('deployments', [])
    if not deployments:
        raise RuntimeError("missing_active_deployment")
    versions=deployments[0].get('versions', [])
    # Never silently replace a deliberately configured gradual deployment.
    if len(versions)!=1 or versions[0].get('percentage')!=100:
        raise RuntimeError("unexpected_split_deployment")
    return version_id(versions[0].get('version_id')), deployments[0].get('id')

def active_version():
    return active_deployment()[0]

def latest_version():
    versions=api('/versions').get('items', [])
    if not versions:
        raise RuntimeError("missing_uploaded_version")
    return version_id(versions[0].get('id'))

def activate(version):
    # Explicitly apply DO code now rather than waiting for an active object
    # to hibernate. This is a version deployment, not a storage migration.
    api('/deployments', {
        'strategy':'percentage',
        'versions':[{'version_id':version_id(version),'percentage':100}],
        'code_update_strategy':{'mode':'immediate'},
    })

def verify_current(target):
    result=health()
    current=active_version()
    latest=latest_version()
    if not result['healthy'] or result['version']!=target or not result.get('devices'):
        raise RuntimeError('live_gateway_version_or_health_mismatch')
    if not any(n=='TELEMETRY' for n,t in bindings()) or not schedules():
        raise RuntimeError('missing_gateway_binding_or_cron')
    print('GATEWAY_RUNTIME_VERIFIED '+json.dumps({**result,'latest_is_active':current==latest}))
    # This is intentionally a health/version check, not a source upload or
    # a claim of byte-for-byte identity with a separately bundled release.

def await_uploaded_content(original_latest, updated, attempts=12):
    candidate=None
    for attempt in range(attempts):
        uploaded=latest_version()
        if uploaded!=original_latest:
            if candidate is not None and candidate!=uploaded:
                raise RuntimeError('concurrent_uploaded_version')
            candidate=uploaded
            if fingerprint(executable(download()[1]))==fingerprint(updated):
                return candidate
        if attempt+1<attempts:
            time.sleep(3)
    raise RuntimeError('uploaded_content_not_verified')

def activate_checked(candidate, previous, target, updated, settings, cron):
    """Retry only an unchanged deployment, never a rollback or another release."""
    if active_deployment() != previous or latest_version() != candidate:
        raise RuntimeError('concurrent_deploy')
    activate(candidate)
    unchanged = True
    for attempt in range(18):
        time.sleep(5)
        after = health()
        current = active_deployment()
        print('GATEWAY_HEALTH_CHECK '+json.dumps({'attempt':attempt+1, **after,
              'candidate_active':current[0] == candidate}), flush=True)
        if current[0] == candidate:
            unchanged = False
            if after['healthy'] and after['version'] == target and after.get('devices'):
                return after
        elif current != previous or not unchanged:
            raise RuntimeError('concurrent_deploy')
        elif attempt == 11 and previous[1] and after['healthy']:
            if (fingerprint(executable(download()[1])) != fingerprint(updated)
                    or bindings() != settings or schedules() != cron
                    or latest_version() != candidate or active_deployment() != previous):
                raise RuntimeError('concurrent_deploy')
            print('GATEWAY_RETRY unchanged_deployment=true', flush=True)
            activate(candidate)
    raise RuntimeError('health_verification_failed')

def main(verify_only=False):
    actual_source=Path('cloudflare/ecoflow/actual.mjs').read_text()
    version=re.search(r'SUPPLY_INFERENCE_VERSION=(\d+);',actual_source)
    target=int(version.group(1)) if version else 0
    if target not in (19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55) or 'PO_EVIDENCE_VERSION=1;' not in actual_source:raise RuntimeError('unexpected source revision')
    if verify_only:
        verify_current(target)
        return
    from bundle_gateway import bundle
    source=bundle().encode()
    with tempfile.TemporaryDirectory() as tmp:
        path=Path(tmp)/'worker.mjs';path.write_bytes(source)
        if subprocess.run(['node','--check',str(path)],capture_output=True).returncode:raise RuntimeError('bundle syntax failed')
    name,original=download();original=executable(original)
    before=health()
    print('PO_DEPLOY_BEFORE '+json.dumps(before))
    if not before['healthy'] or before['version'] not in (19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55) or before['version']>target:raise RuntimeError('unexpected production revision')
    before_bindings=bindings();before_schedules=schedules()
    if not any(n=='TELEMETRY' for n,t in before_bindings):raise RuntimeError('missing telemetry binding')
    if not before_schedules:raise RuntimeError('missing cron')
    original_active=active_version()
    original_latest=latest_version()
    updated={name:('application/javascript+module',source)}
    same_content=fingerprint(original)==fingerprint(updated)
    if same_content and before.get('devices') and before['version']==target and original_active==original_latest:
        print('GATEWAY_ALREADY_ACTIVE version='+str(target))
        return
    if fingerprint(executable(download()[1]))!=fingerprint(original) or active_version()!=original_active or latest_version()!=original_latest:
        raise RuntimeError('concurrent_deploy')
    candidate=original_latest if same_content else None
    try:
        if not same_content:
            put(name,updated)
            candidate=await_uploaded_content(original_latest,updated)
        if fingerprint(executable(download()[1]))!=fingerprint(updated) or latest_version()!=candidate:
            raise RuntimeError('content_not_verified')
        if bindings()!=before_bindings:raise RuntimeError('binding_changed')
        if schedules()!=before_schedules:raise RuntimeError('cron_changed')
        previous = active_deployment()
        if previous[0] not in (original_active,candidate):
            raise RuntimeError('concurrent_deploy')
        print('GATEWAY_CONTENT_AND_SETTINGS_VERIFIED',flush=True)
        after = activate_checked(candidate, previous, target, updated, before_bindings, before_schedules)
        if bindings()!=before_bindings or schedules()!=before_schedules:
            raise RuntimeError('settings_changed_after_activation')
        print('GATEWAY_ACTIVE '+json.dumps(after)+' bindings_preserved=true cron_preserved=true')
        # Historical one-off reference is useful only while in the public window.
        if datetime.now(timezone.utc)>=datetime.fromisoformat('2026-12-13T00:00:00+00:00'):
            return
        if actual():
            print('GATEWAY_REFERENCE confirmed_off_minutes=168')
        else:
            print('::warning::Historical reference not verified; see actual-history diagnostics.')
    except Exception:
        # Roll back live traffic to the exact previous active version, never
        # overwrite a newer concurrent deployment or change stored data.
        if candidate is None and not same_content and fingerprint(executable(download()[1]))==fingerprint(updated):
            candidate=latest_version()
        if candidate is not None and candidate!=original_active and active_version()==candidate and latest_version()==candidate:
            activate(original_active)
            print('GATEWAY_ROLLBACK previous_version_requested=true',flush=True)
            for _ in range(8):
                if active_version()==original_active and health()['version']==before['version']:
                    print('GATEWAY_ROLLBACK verified=true',flush=True)
                    break
                time.sleep(3)
            else:
                print('::error::Rollback was requested but live health was not verified.')
        raise

if __name__=='__main__':
    parser=argparse.ArgumentParser(description='Deploy or verify the production EcoFlow gateway')
    parser.add_argument('--verify-only',action='store_true',help='Check the active runtime without uploading code')
    args=parser.parse_args()
    try:main(args.verify_only)
    except Exception as e:
        print('PO_DEPLOY_FAILED '+type(e).__name__+(' http='+str(e.code) if isinstance(e,urllib.error.HTTPError) else ' reason='+str(e) if isinstance(e,RuntimeError) else ''))
        raise SystemExit(1)
