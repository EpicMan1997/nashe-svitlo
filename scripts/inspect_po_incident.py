"""One-time aggregate-only evaluation of the Dec 23–24 Home incident.

Temporarily serve a fixed, read-only report under a random ephemeral token.
Use the existing deployment lock and restore the previous active version.
Never return measured power, SOC, private bindings or identifiers.
"""
import json, re, secrets, subprocess, tempfile, time, urllib.request
from pathlib import Path
from deploy_po_evidence import (download, executable, fingerprint, put, opener,
    host, health, active_version, latest_version, activate, await_uploaded_content)

INTERNAL = """
if(path==='/po-incident-internal'){
 const rows=(await Promise.all(['22','23','24'].map(d=>this.state.storage.get('po-raw-v1:2026-12-'+d)))).flat().filter(Boolean).sort((a,b)=>a[0]-b[0]);
 const base=Date.parse('2026-12-23T22:00Z'),m=60000;
 const trend=powerOceanSocTrend(rows,Date.now());
 const pts=[...new Map(rows.filter(r=>Number.isFinite(r[5])).map(r=>[r[6]??r[0],r[5]]))].sort((a,b)=>a[0]-b[0]);
 const edges=[-610,-50,57,250,365,481,571],out=[];
 for(let i=1;i<edges.length;i++){
  const counts={};let rise=0,fall=0,level=0,full=0,n=0;
  for(let k=edges[i-1];k<edges[i];k++){
   const t=base+k*m,mode=trend.get(t)??'gap';counts[mode]=(counts[mode]??0)+1;
   if(!['0','gap'].includes(mode))continue;
   const p=pts.filter(([at])=>at>=t-10*m&&at<t+10*m);
   if(p.length<2)continue;
   n++;if(p.every(x=>x[1]>=98.5))full++;
   const delta=p.at(-1)[1]-p[0][1];
   if(delta>=0.5)rise++;else if(delta<=-0.5)fall++;else level++;
  }
  out.push({counts,n,rise,fall,level,full});
 }
 return json({intervals:out});
}
"""

def main():
    name, original=download()
    original=executable(original)
    before=health()
    previous=active_version()
    old_latest=latest_version()
    source=original[name][1].decode()
    if before['version']!=45 or previous!=old_latest:
        raise RuntimeError('unexpected_live_revision')
    token=secrets.token_hex(32)
    outer="""if(new URL(request.url).pathname==='/po-incident'){
      if(request.method!=='GET'||request.headers.get('Authorization')!=='Bearer '+TOKEN)return new Response(null,{status:401});
      return env.TELEMETRY.get(env.TELEMETRY.idFromName('global-v1')).fetch('https://internal/po-incident-internal');
    }""".replace('TOKEN',json.dumps(token))
    a=list(re.finditer(r'async\s+fetch\s*\(\s*request\s*\)\s*\{',source))
    b=list(re.finditer(r'async\s+fetch\s*\(\s*request\s*,\s*env\s*\)\s*\{',source))
    if len(a)!=1 or len(b)!=1:raise RuntimeError('route_anchor')
    patched=source
    for pos,extra in sorted([(a[0].end(),"const incidentPath=new URL(request.url).pathname;"+INTERNAL.replace("if(path===","if(incidentPath===")),(b[0].end(),outer)],reverse=True):
        patched=patched[:pos]+extra+patched[pos:]
    with tempfile.TemporaryDirectory() as tmp:
        p=Path(tmp)/'worker.mjs'
        p.write_text(patched)
        if subprocess.run(['node','--check',str(p)],capture_output=True).returncode:raise RuntimeError('syntax')
    candidate=None
    update={name:('application/javascript+module',patched.encode())}
    if active_version()!=previous or latest_version()!=old_latest:raise RuntimeError('concurrent_change')
    try:
        put(name,update)
        candidate=await_uploaded_content(old_latest,update)
        activate(candidate)
        for _ in range(10):
            time.sleep(3)
            try:
                with opener.open(urllib.request.Request(host+'/po-incident',headers={'Authorization':'Bearer '+token,'Cache-Control':'no-store','User-Agent':'NasheSvitloDiagnostics/1.0'}),timeout=15) as response:
                    result=json.loads(response.read(100000))
                if set(result)=={'intervals'}:break
            except Exception:pass
        else:raise RuntimeError('audit_unavailable')
        print('PO_INCIDENT '+json.dumps(result,separators=(',',':')),flush=True)
    finally:
        if candidate is None and fingerprint(executable(download()[1]))==fingerprint(update):candidate=latest_version()
        if candidate is None or active_version() not in (previous,candidate) or latest_version()!=candidate:raise RuntimeError('concurrent_or_unverified')
        activate(previous)
        if active_version()!=previous or health()['version']!=before['version']:raise RuntimeError('restore_unverified')
        # Restore both the active and latest executable, for future deploys.
        put(name,original)
        restored=await_uploaded_content(candidate,original)
        activate(restored)
        if active_version()!=restored or health()['version']!=before['version']:raise RuntimeError('restore_unverified')
        print('PO_INCIDENT_RESTORED',flush=True)

if __name__=='__main__':
    try:main()
    except Exception as error:
        print('PO_INCIDENT_FAILED '+type(error).__name__+((' '+str(error)) if isinstance(error,RuntimeError) else ''))
        raise SystemExit(1)
