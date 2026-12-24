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
function candidateTrend(samples,now,writeFrom=HOME_CONFIRM_FROM,holding=null){
 const median=a=>{const b=a.slice().sort((x,y)=>x-y);return b.length?b[Math.floor(b.length/2)]:null;};
 const unique=new Map(),contactSet=new Set();
 for(const r of samples??[]){
  if(!Array.isArray(r)||r.length<6||r.length>7||!finite(r[0])||r[0]>now)continue;
  if(r.slice(1,5).some(v=>finite(v)&&Math.abs(v)<=30000))contactSet.add(r[0]);
  const t=finite(r[6])?r[6]:r[0],v=r[5];
  if(!finite(v)||v<0||v>100||t>now||
    Math.floor(t/MIN)!==Math.floor(r[0]/MIN)&&Math.abs(t-r[0])>30000)continue;
  contactSet.add(r[0]);
  if(!unique.has(t))unique.set(t,v);else if(unique.get(t)!==v)unique.set(t,null);
 }
 const buckets=new Map();
 for(const [t,v] of unique)if(v!==null){
  const k=Math.floor(t/(5*MIN)),p=buckets.get(k)??[];
  p.push([t,v]);buckets.set(k,p);
 }
 const points=[...buckets.values()].map(a=>[median(a.map(r=>r[0])),median(a.map(r=>r[1]))]).sort((a,b)=>a[0]-b[0]);
 const contacts=[...contactSet].sort((a,b)=>a-b),result=new Map();
 if(!contacts.length)return result;
 const origin=Math.max(Math.floor(contacts[0]/MIN)*MIN,Math.ceil(writeFrom/MIN)*MIN,Math.floor((now-KEEP)/MIN)*MIN);
 const bins=[],covered=[];let idx=0,start=0,end=0;
 for(let t=origin;t<=Math.floor(now/MIN)*MIN;t+=MIN){
  while(idx+1<contacts.length&&contacts[idx+1]<t+MIN)idx++;
  const left=contacts[idx],right=contacts[idx+1];
  const contact=left>=t&&left<t+MIN||left<t&&right>=t&&right-left<=GAP;
  covered.push(contact);
  const hi=Math.min(now,t+20*MIN),lo=hi-60*MIN;
  while(start<points.length&&points[start][0]<lo)start++;
  while(end<points.length&&points[end][0]<=hi)end++;
  const p=points.slice(start,end);
  let mode='0';
  if(contact&&p.length>=4&&p.at(-1)[0]-p[0][0]>=12*MIN&&p.some(r=>Math.abs(r[0]-t)<=PO_SOC_GAP)){
   const slopes=[];
   for(let i=0;i<p.length;i++)for(let j=i+1;j<p.length;j++)if(p[j][0]-p[i][0]>=10*MIN)
    slopes.push((p[j][1]-p[i][1])*60*MIN/(p[j][0]-p[i][0]));
   if(slopes.length>=3){
    const slope=median(slopes),sign=Math.sign(slope);
    const changes=p.slice(1).filter((r,i)=>(r[1]-p[i][1])*sign>=0.5).length;
    if(changes>=2&&Math.abs(slope)>=2&&slopes.filter(v=>v*sign>=1).length>=0.6*slopes.length)mode=sign>0?'1':'2';
   }
  }
  bins.push(mode);
 }
 // The two supporting windows must overlap. Interpolate only between
 // matching confirmed trends in a continuously contacted interval, never
 // extrapolate or bridge a loss of contact. Live tail remains unconfirmed.
 for(let i=0;i<bins.length;){
  if(bins[i]!=='0'){i++;continue;}
  let j=i;while(j<bins.length&&bins[j]==='0')j++;
  if(i>0&&j<bins.length&&j-i<60&&bins[i-1]===bins[j]&&covered.slice(i,j).every(Boolean))bins.fill(bins[j],i,j);
  i=j;
 }
 // Home only. Resolve the plateau after a confirmed recharge. Robust
 // confirmation can arrive several minutes after the final upward step.
 // A high reading alone or an uninterrupted stream of power is insufficient.
 const blocked=new Set();
 for(const r of samples??[])if(Array.isArray(r)&&finite(r[0])&&finite(r[3])&&r[3]>10)
  blocked.add(Math.floor(r[0]/MIN)*MIN);
 // The hourly slope lags at a change of direction. Use three consecutive
 // five-minute medians only for sustained, monotone changes, and only
 // where the longer window has no answer.
 for(let i=2;i<points.length;i++){
  const [a,b,c]=points.slice(i-2,i+1);
  if(c[0]-a[0]>15*MIN||c[0]-a[0]<7*MIN)continue;
  const d=b[1]-a[1],e=c[1]-b[1];
  if(d*e<=0||Math.min(Math.abs(d),Math.abs(e))<0.5||Math.abs(d+e)<2)continue;
  const lo=Math.floor(a[0]/MIN)*MIN,hi=Math.floor(c[0]/MIN)*MIN;
  const mode=d>0?'1':'2';
  if(lo<origin)continue;
  let ok=true;
  for(let k=lo;k<=hi;k+=MIN){
   const n=(k-origin)/MIN;
   if(!covered[n]||blocked.has(k)||bins[n]!=='0'&&bins[n]!==mode){ok=false;break;}
  }
  if(ok)for(let k=lo+MIN;k<=hi;k+=MIN)bins[(k-origin)/MIN]=mode;
 }
 const seq=[...unique].sort((a,b)=>a[0]-b[0]);
 let armed=false,prev=null;
 for(let i=0;i<seq.length;i++){
  const [at,v]=seq[i],minute=Math.floor(at/MIN)*MIN;
  if(minute<origin||at>now)continue;
  const j=(minute-origin)/MIN;
  if(v===null||!covered[j]||blocked.has(minute)){
   prev=null;armed=false;continue;
  }
  const start=prev?Math.floor(prev[0]/MIN)*MIN:minute;
  let continuous=prev&&at-prev[0]<=PO_SOC_GAP;
  if(continuous)for(let k=start;k<=minute;k+=MIN)
   if(!covered[(k-origin)/MIN]||blocked.has(k)){continuous=false;break;}
  if(!continuous)armed=false;
  if(continuous&&bins[j]==='1'&&v>=prev[1])armed=true;
  if(bins[j]==='2'||v<98.5&&prev&&v<prev[1])armed=false;
  if(continuous&&armed&&v>=98.5&&prev[1]>=98.5&&minute>start){
   // Withhold the uncertain tail ahead of a measured decline.
   let declining=false;
   for(let k=i+1;k<seq.length&&seq[k][0]<=at+12*MIN;k++)
    if(seq[k][1]===null||seq[k][1]<98.5){declining=true;break;}
   if(!declining)for(let k=start;k<=minute;k+=MIN){
    const n=(k-origin)/MIN;
    if(bins[n]==='0'){bins[n]='1';holding?.add(k);}
   }
  }
  prev=[at,v];
 }
 // Use independent five-minute medians to tolerate isolated BMS jitter.
 // Require a prior confirmed grid interval, uninterrupted contact, and a
 // stable high plateau on both sides. Do not backfill the live tail.
 let lastSupply=-Infinity,left=0,right=0;
 for(let i=0;i<bins.length;i++){
  const t=origin+i*MIN;
  if(!covered[i]||blocked.has(t)||bins[i]==='2'){lastSupply=-Infinity;continue;}
  if(bins[i]==='1'){lastSupply=t;continue;}
  if(t-lastSupply>45*MIN)continue;
  while(left<points.length&&points[left][0]<t-15*MIN)left++;
  while(right<points.length&&points[right][0]<=t+25*MIN)right++;
  const window=points.slice(left,right);
  if(window.length<4||window[0][0]>t-5*MIN||window.at(-1)[0]<t+18*MIN)continue;
  if(window.some(([at,v],k)=>v<98.5||k&&at-window[k-1][0]>PO_SOC_GAP))continue;
  if(!covered.slice(i,i+19).every(Boolean))continue;
  bins[i]='1';holding?.add(t);lastSupply=t;
 }
 for(let i=0;i<bins.length;i++)if(covered[i])result.set(origin+i*MIN,bins[i]);
 return result;
}

 const trend=candidateTrend(rows,Date.now());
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
