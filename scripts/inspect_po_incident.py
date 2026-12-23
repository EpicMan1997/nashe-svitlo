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
 function powerOceanSocTrendV44(samples,now,writeFrom=HOME_CONFIRM_FROM){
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
 for(let i=0;i<bins.length;i++)if(covered[i])result.set(origin+i*MIN,bins[i]);
 return result;
}

function classifyPowerOceanSamplesV44(samples,now,trend=powerOceanSocTrendV44(samples,now)){
 const rows=[...new Map((samples??[]).filter(r=>Array.isArray(r)&&r.length>=6&&r.length<=7&&finite(r[0])&&r[0]<=now).map(r=>[r[0],r])).values()].sort((a,b)=>a[0]-b[0]);
 const points=new Map();
 for(const r of rows){
  const t=finite(r[6])?r[6]:r[0],v=r[5];
  if(finite(v)&&v>=0&&v<=100&&t<=now&&(Math.abs(t-r[0])<=30000||Math.floor(t/MIN)===Math.floor(r[0]/MIN))){
   if(!points.has(t))points.set(t,v);
   else if(points.get(t)!==v)points.set(t,null);
  }
 }
 const soc=[...points].filter(([,v])=>v!==null).sort((a,b)=>a[0]-b[0]);
 const power=rows.filter(r=>r.slice(1,5).some(finite));
 const signature=r=>JSON.stringify(r.slice(1,5));
 const result=[];
 // Power runs and SOC points are ordered. Never scan expired points again.
 let socStart=0;
 for(let a=0;a<power.length;){
  let b=a+1;const sig=signature(power[a]);
  while(b<power.length&&signature(power[b])===sig&&power[b][0]-power[b-1][0]<=15*MIN)b++;
  const frozen=b-a>=3&&power[b-1][0]-power[a][0]>=PO_FREEZE;
  let direction=null,evidenceAt=null,anchor=null,previous=null,pending=null,fullSince=null,events=[];
  if(frozen){
   while(socStart<soc.length&&soc[socStart][0]<power[a][0]-PO_SOC_GAP)socStart++;
   for(let j=socStart;j<soc.length;j++){
    const [t,v]=soc[j];
    if(t>power[b-1][0]+30000)break;
    if(previous&&t-previous[0]>PO_SOC_GAP){direction=null;evidenceAt=null;anchor=null;pending=null;fullSince=null;}
    if(!anchor||t-anchor[0]>PO_SOC_GAP)anchor=[t,v];
    const delta=v-anchor[1],nearFull=v>=98.5&&anchor[1]>=98.5&&Math.abs(delta)<1.5;
    if(!nearFull&&Math.abs(delta)>=0.5){
     const next=delta>0?'charging':'discharging';
     // Ignore a lone small reversal, e.g. 0.5% BMS recalibration during charging.
     if(!direction||direction==='holding'||direction===next||Math.abs(delta)>=1||pending===next){
      direction=next;evidenceAt=t;pending=null;fullSince=null;anchor=[t,v];
      // Replaying one rise over multiple ticks is still only one observation.
      const prior=events.at(-1);
      const repeated=prior?.state==='charging'&&t-prior.at<=PO_SOC_GAP&&
       Math.floor(t/MIN)>Math.floor(prior.at/MIN);
      const uncertain=next==='charging'&&t>=HOME_CONFIRM_FROM&&!repeated;
      events.push({at:t,state:direction,reason:uncertain?'soc-unconfirmed':'soc-trend'});
     }else pending=next;
    }else if(v>=98.5){
     if(fullSince===null||previous&&previous[1]<98.5)fullSince=t;
     if(previous&&previous[1]>=98.5&&t-fullSince>=4*MIN&&
       (direction!=='discharging'||evidenceAt===null||t-evidenceAt>=15*MIN)){
      direction='holding';evidenceAt=t;pending=null;anchor=[t,v];
      events.push({at:t,state:direction,reason:'soc-full'});
     }
    }else fullSince=null;
    previous=[t,v];
   }
  }
  let eventIndex=0,event=null;
  for(let i=a;i<b;i++){
   const [at,gridW,homeW,solarW,batteryW]=power[i];
   let flow=powerOceanFlow({gridW,homeW,solarW,batteryW});
   let reason='power',stuck=frozen&&at>=PO_EVIDENCE_START;
   if(stuck){
    while(eventIndex<events.length&&events[eventIndex].at<=at+30000)event=events[eventIndex++];
    // This installation has no active PV; do not infer mains from SOC
    // while measured solar power is significant.
    if(event&&event.at>=power[a][0]-30000&&at-event.at<=PO_SOC_GAP&&(!finite(solarW)||solarW<=10)){
     flow={state:event.state,watts:null,inferred:true};reason=event.reason;
    }else{flow={state:'unknown',watts:null,inferred:true};reason='power-stuck';}
   }
   if(stuck&&at>=HOME_CONFIRM_FROM){
    const mode=finite(solarW)&&solarW>10?'0':trend.get(Math.floor(at/MIN)*MIN)??'0';
    reason=mode==='0'?'soc-window-unknown':'soc-window';
    result.push({at,state:mode==='1'?'charging':mode==='2'?'discharging':flow.state,mode,frozen:true,reason,watts:null});
    continue;
   }
   const mode=reason==='soc-unconfirmed'?'0':stuck?(flow.state==='discharging'?'2':flow.state==='charging'?'1':'0')
     :inferSupply('home:po',{gridW,homeW,solarW,batteryW})??'0';
   result.push({at,state:flow.state,mode,frozen:stuck,reason,watts:flow.watts});
  }
  a=b;
 }
 return result;
}

function replayPowerOceanV44(prior,samples,now,writeFrom=-Infinity){
 const p=prior??emptyActual(),loc=p.locations.home??{},days={...loc.days},withdrawn={...loc.withdrawn};
 let last=null,changed=false,completedAt=loc.rawReplayAt??0;
 const put=(start,end,mode)=>{
  for(let t=start;t<end;t+=MIN){
   const key=dateKey(t),idx=Math.floor((t-Math.floor(t/DAY)*DAY)/MIN),old=days[key]??zero;
   if(!/[012]/.test(old[idx]))continue;
   const mask=withdrawn[key]??zero,flag=mode==='0'?'1':'0';
   if(mask[idx]!==flag){
    withdrawn[key]=mask.slice(0,idx)+flag+mask.slice(idx+1);changed=true;
   }
   if(old[idx]===mode)continue;
   days[key]=old.slice(0,idx)+mode+old.slice(idx+1);changed=true;
  }
 };
 const trend=powerOceanSocTrendV44(samples,now),readings=classifyPowerOceanSamplesV44(samples,now,trend);
 const direct=new Set(),solar=new Set();
 for(const r of samples??[])if(finite(r[3])&&r[3]>10)
  for(let t=Math.floor(r[0]/MIN)*MIN-GAP;t<=Math.floor(r[0]/MIN)*MIN+GAP;t+=MIN)solar.add(t);
 for(const [i,sample] of readings.entries()){
  const {at}=sample;
  let mode=sample.mode;
  // Starting at the reported incident, require a second observation of
  // import. Never paint an isolated return or bridge across a contrary sample.
  if(mode==='1'&&at>=HOME_CONFIRM_FROM){
   const supports=r=>r?.mode==='1'&&Math.abs(r.at-at)<=GAP&&
    Math.floor(r.at/MIN)!==Math.floor(at/MIN);
   if(!supports(readings[i-1])&&!supports(readings[i+1]))mode='0';
  }
  if(!finite(at)||at>now||at<writeFrom||at<now-KEEP||last&&at<=last.at)continue;
  if(mode===null){last=null;continue;}
  const minute=Math.floor(at/MIN)*MIN;
  // At least one observed sample per bin. Never fill a future minute.
  if(minute+MIN<=now){
   put(minute,minute+MIN,mode);completedAt=Math.max(completedAt,at);
   if(!sample.frozen&&mode!=='0')direct.add(minute);
  }
  if(last&&last.mode===mode&&at-last.at<=GAP){
   put(Math.ceil(last.at/MIN)*MIN,minute,mode);
   if(!last.frozen&&!sample.frozen&&mode!=='0')
    for(let t=Math.ceil(last.at/MIN)*MIN;t<minute;t+=MIN)direct.add(t);
  }
  last={at,mode,frozen:sample.frozen};
 }
 for(const [t,mode] of trend)if(t>=writeFrom&&t+MIN<=now&&!direct.has(t)&&!solar.has(t))put(t,t+MIN,mode);
 if(!changed&&loc.rawReplayVersion===20&&(loc.rawReplayAt??0)===completedAt)return p;
 return {...p,locations:{...p.locations,home:{...loc,days:prune(days,now),withdrawn:prune(withdrawn,now),rawReplayVersion:20,rawReplayAt:completedAt}}};
}

 function evaluateV44(){
  const result=replayPowerOceanV44(emptyActual(),rows,Date.now(),origin).locations.home.days;
  const scores={before:[0,0,0],after:[0,0,0],runs:[]};let last=null;
  for(let t=origin;t+60000<=end;t+=60000){
   const key=new Date(t).toISOString().slice(0,10),i=Math.floor((t%86400000)/60000);
   const v=Number(result[key]?.[i]??'0');scores[t<edge?'before':'after'][v]++;
   if(v!==last)scores.runs.push([(t-edge)/60000,v]);last=v;
  }
  return scores;
 }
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
 return json({before:report(origin,edge),after:report(edge,end),groups,results,finalReplay:evaluateV44()});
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
                if set(result)=={'before','after','groups','results','finalReplay'}:break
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
