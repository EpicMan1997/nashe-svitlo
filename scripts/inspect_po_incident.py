"""One-time aggregate-only evaluation of the Dec 22–23 Home incident.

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
 const rows=[...(await this.state.storage.get('po-raw-v1:2026-12-22')??[]),
             ...(await this.state.storage.get('po-raw-v1:2026-12-23')??[])].sort((a,b)=>a[0]-b[0]);
 const origin=Date.parse('2026-12-22T21:03:00Z'),edge=Date.parse('2026-12-23T11:50:00Z');
 const end=Math.min(Date.now(),edge+60*60000);
 const num=v=>typeof v==='number'&&Number.isFinite(v);
 const median=a=>{const s=a.slice().sort((a,b)=>a-b);return s.length?s[Math.floor(s.length/2)]:null;};
 const soc=[...new Map(rows.filter(r=>num(r[5])).map(r=>[num(r[6])?r[6]:r[0],r[5]])).entries()].sort((a,b)=>a[0]-b[0]);
 const cls=classifyPowerOceanSamples(rows,Date.now());
 const groups=[];
 const report=(a,b)=>{
  const rr=rows.filter(r=>r[0]>=a&&r[0]<b), ss=soc.filter(r=>r[0]>=a&&r[0]<b);
  const pp=rr.filter(r=>r.slice(1,5).some(num));
  const o={minutes:Math.floor((b-a)/60000),samples:rr.length,contactMinutes:new Set(rr.map(r=>Math.floor(r[0]/60000))).size,
   power:pp.length,soc:ss.length,gridOn:0,gridZero:0,gridMissing:0,batteryOn:0,batteryOff:0,solarActive:0,powerVectors:new Set(pp.map(r=>JSON.stringify(r.slice(1,5)))).size,
   socUp:0,socDown:0,socFlat:0,modeOn:0,modeOff:0,modeUnknown:0};
  for(const r of pp){o[!num(r[1])?'gridMissing':r[1]>10?'gridOn':'gridZero']++;if(r[4]>2)o.batteryOn++;if(r[4]<-2)o.batteryOff++;if(r[3]>10)o.solarActive++;}
  for(let i=1;i<ss.length;i++){const d=ss[i][1]-ss[i-1][1];o[d>=.1?'socUp':d<=-.1?'socDown':'socFlat']++;}
  for(const r of cls.filter(r=>r.at>=a&&r.at<b))o[r.mode==='1'?'modeOn':r.mode==='2'?'modeOff':'modeUnknown']++;
  const first=median(ss.filter(r=>r[0]<a+(b-a)/3).map(r=>r[1])),last=median(ss.filter(r=>r[0]>=b-(b-a)/3).map(r=>r[1]));
  const d=first===null||last===null?null:last-first;
  o.trend=d===null?'missing':d>=2?'strongUp':d>=.5?'up':d<=-2?'strongDown':d<=-.5?'down':'flat';
  return o;
 };
 // Compare longer trends without exposing the numerical levels.
 for(let a=origin;a<edge;a+=60*60000){const b=Math.min(a+60*60000,edge);groups.push(report(a,b));}
 for(let a=edge-20*60000;a<end;a+=5*60000)groups.push(report(a,Math.min(a+5*60000,end)));
 const results={};
 for(const w of [15,30,45,60]){
  for(const threshold of [.5,1,2]){
   const counts={off:{on:0,off:0,unknown:0},on:{on:0,off:0,unknown:0},firstOn:null};
   for(let t=origin;t+60000<=end;t+=60000){
    const low=soc.filter(r=>r[0]>=t-w*60000&&r[0]<t-(w-5)*60000).map(r=>r[1]);
    const high=soc.filter(r=>r[0]>=t-4*60000&&r[0]<t+60000).map(r=>r[1]);
    const a=median(low),b=median(high);let mode='unknown';
    if(a!==null&&b!==null)mode=b-a>=threshold?'on':b-a<=-threshold?'off':'unknown';
    counts[t<edge?'off':'on'][mode]++;
    if(t>=edge&&mode==='on'&&counts.firstOn===null)counts.firstOn=(t-edge)/60000;
   }
   results[w+'m/'+threshold]=counts;
  }
 }
 return json({before:report(origin,edge),after:report(edge,end),groups,results});
}
"""

def main():
    name, original=download()
    original=executable(original)
    before=health()
    previous=active_version()
    old_latest=latest_version()
    source=original[name][1].decode()
    if before['version']!=43 or previous!=old_latest:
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
                if set(result)=={'before','after','groups','results'}:break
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
