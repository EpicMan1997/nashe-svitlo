// Inferred supply history, not a voltage sensor. UTC minute bins: 0 unknown,
// 1 supplied, 2 battery-backed outage, 3 generator exclusion, 4/5 owner-confirmed supplied/outage.
// Holding and charging both imply supply when measured input supports that inference.
// A fresh full battery holding its charge is also an inferred supply state.
// No historical inference from cached repeats or data gaps.
export const SUPPLY_INFERENCE_VERSION=55;
export const TRACKED={dacha:'dacha:dp3',home:'home:po',solovky:'solovky:d2'};
const MIN=60000,DAY=1440*MIN,CONFIRM=5*MIN,GAP=4*MIN,KEEP=8*DAY;
const finite=v=>typeof v==='number'&&Number.isFinite(v);
const zero='0'.repeat(1440);
const dateKey=t=>new Date(t).toISOString().slice(0,10);
const signedWatts=v=>finite(v)&&Math.abs(v)<=30000?v:null;
const unsignedWatts=(v,max=30000)=>finite(v)&&v>=0&&v<=max?v:null;
export function powerOceanFlow(r){
 const mode=w=>w>2?'charging':w< -2?'discharging':'holding';
 if(!r||r.estimated===true)return {state:'unknown',watts:null,inferred:false};
 const grid=signedWatts(r.gridW)??unsignedWatts(r.inputW);
 const home=unsignedWatts(r.homeW)??unsignedWatts(r.outputW);
 const solar=unsignedWatts(r.solarW);
 const battery=signedWatts(r.batteryW);
 // Positive net grid import proves positive balance even without PV telemetry.
 // Negative balance needs known solar power.
 const net=grid!==null&&home!==null?(solar!==null?grid+solar-home:grid-home>=50?grid-home:null):null;
 if(net!==null&&Math.abs(net)>=50&&(battery===null||mode(net)!==mode(battery)))
  return {state:mode(net),watts:net,inferred:true};
 if(battery!==null)return {state:mode(battery),watts:battery,inferred:false};
 if(net!==null)return {state:mode(net),watts:net,inferred:true};
 if(grid!==null&&home!==null&&grid>2&&grid>=home-2)
  return {state:mode(grid-home),watts:grid-home,inferred:true};
 return {state:'unknown',watts:null,inferred:false};
}
export function dp3AtDischargeLimit(r){
 return r?.estimated!==true&&Number.isFinite(r?.socPercent)&&r.socPercent>=0&&r.socPercent<=6&&r.inputW===0&&r.outputW===0;
}
// Only TRACKED keys write history. Other live cards use the generic rule.
const supplyPolicies=new Map([
 [TRACKED.dacha,{infer:inferDacha,delay:r=>dp3AtDischargeLimit(r)?MIN:CONFIRM,compatible:()=>true}],
 [TRACKED.home,{infer:inferHome,delay:()=>MIN,compatible:p=>p.flowVersion===12}],
 [TRACKED.solovky,{infer:inferSolovky,delay:()=>MIN,compatible:p=>p.solovkyFlowVersion===3}]
]);
export function inferSupply(key,r,prior,at,now){
 if(!r||r.estimated===true||r.retained===true||r.source==='official-api'||r.socOnly===true)return null;
 return (supplyPolicies.get(key)?.infer??inferOtherCard)(r,prior,at,now);
}
const HOME_CONFIRM_FROM=Date.parse('2026-12-22T21:03:00Z');
function inferHome(r){
 if(r.poPowerStuck&&r.poEvidenceVersion===1&&r.poEvidenceReason==='soc-recharged'&&r.operation==='holding'&&(!finite(r.solarW)||r.solarW<=10))return '1';
 if(['soc-unconfirmed','soc-window-unknown'].includes(r.poEvidenceReason))return null;
 // Battery direction describes the inverter, not the grid connection.
 if(!r.poPowerStuck&&finite(r.gridW)){
  if(Math.abs(r.gridW)>30000)return null;
  if(r.gridW>10)return '1';
  if(Math.abs(r.gridW)<=10&&finite(r.homeW)&&r.homeW>25&&r.homeW<=30000&&
     (r.solarW==null||finite(r.solarW)&&r.solarW>=0&&r.solarW<=10))return '2';
  return null;
 }
 const state=r.poEvidenceVersion===1?r.operation:powerOceanFlow(r).state;
 // A full or idle battery is not evidence that the grid returned.
 if(state==='discharging')return '2';
 return state==='charging'&&(!finite(r.solarW)||r.solarW<=10)?'1':null;
}
function validPowerPair({inputW:i,outputW:o}){
 return finite(i)&&finite(o)&&i>=0&&o>=0&&i<=20000&&o<=20000;
}
function inferSolovky(r){
 if(!validPowerPair(r))return null;
 const {inputW:i,outputW:o,socPercent:soc}=r;
 // Use the card's net-flow deadband. Discharge takes priority even at full SOC.
 if(o-i>2)return '2';
 if(i-o>2||soc===100)return '1';
 return null;
}
function inferOtherCard(r){
 if(!validPowerPair(r))return null;
 const {inputW:i,outputW:o,socPercent:soc}=r;
 if(i<=10&&o-i>=50)return '2';
 if(i>=30&&i-o>=-10)return '1';
 if(i-o>=-2&&(i>2||finite(soc)&&soc>=99.5&&soc<=100))return '1';
 return null;
}
// Only the private collector can attest to simultaneous AC flow, charger
// activity and idle totals. Frequency and the plug flag are not grid evidence.
function dp3IdleInput(r,now){
 const at=Date.parse(r.updatedAt),signal=r.dp3IdleAcAt;
 return r.source==='private-mqtt'&&r.flowVersion===1&&r.operation==='holding'&&
  r.inputW===0&&r.outputW===0&&finite(r.socPercent)&&r.socPercent>6&&r.socPercent<=100&&
  Number.isSafeInteger(signal)&&finite(at)&&finite(now)&&signal<=now&&at<=now&&
  now-Math.min(signal,at)<=GAP&&Math.abs(signal-at)<=30000;
}
function inferDacha(r,prior,at,now){
 if(!validPowerPair(r))return null;
 if(dp3AtDischargeLimit(r))return '2';
 if(dp3IdleInput(r,now))return '1';
 const i=r.inputW,o=r.outputW;
 // Rounding near full can sustain an existing import run, never start one.
 if(prior?.mode==='1'&&at>prior.lastAt&&at-prior.lastAt<=GAP&&r.flowVersion===1&&
    r.operation==='holding'&&finite(r.socPercent)&&r.socPercent>=98&&r.socPercent<=100&&i===0&&o===0)return '1';
 if(i<=10&&(o-i>=50||(r.flowVersion===1&&r.operation==='discharging'&&o-i>=30)))return '2';
 // Below the charge ceiling, holding does not establish mains at zero input.
 if(i<=10&&(o-i>2||i<=2&&(!finite(r.socPercent)||r.socPercent<99.5)))return null;
 if(i>=30&&i-o>=-10)return '1';
 // Count small positive inputs with a non-discharging balance as supplied.
 // DP3 uses the same trusted, timestamp-matched hysteresis state as the card.
 const holdingOrCharging=r.flowVersion===1
   ?['holding','charging'].includes(r.operation):i-o>=-2;
 if(i>2&&holdingOrCharging)return '1';
 // Match the canonical DP3 status, not the instantaneous charger wattage or
 // a hard SOC threshold. Holding continues a supplied run even at zero input.
 if(r.flowVersion===1&&holdingOrCharging&&finite(r.socPercent)&&r.socPercent>=0&&r.socPercent<=100)return '1';
 // Full batteries can stop drawing charging power entirely. Apply the owner-approved
 // holding heuristic only to fresh, genuine full-charge readings; never to a
 // clearly discharging station or a missing/partial reading.
 if(finite(r.socPercent)&&r.socPercent>=99.5&&r.socPercent<=100&&i<=2&&holdingOrCharging)return '1';
 return null;
}
function fill(days,start,end,mode,overwrite=false){
 if(end<=start)return days;
 const result={...days};
 for(let t=start;t<end;){
  const day=Math.floor(t/DAY)*DAY,key=dateKey(day),until=Math.min(end,day+DAY);
  const a=Math.floor((t-day)/MIN),b=Math.floor((until-day)/MIN);
  if(b>a){
   const old=result[key]??zero;
   const middle=overwrite?mode.repeat(b-a):old.slice(a,b).replace(/[012]/g,mode);
   result[key]=old.slice(0,a)+middle+old.slice(b);
  }
  t=until;
 }
 return result;
}
function prune(days,now){
 const first=dateKey(now-KEEP);
 return Object.fromEntries(Object.entries(days??{}).filter(([k])=>k>=first));
}
function reset(p,now){return {...p,lastAt:Math.max(p?.lastAt??0,now),mode:null,runStart:null,confirmed:false,coverageAt:null};}
// Keep only a bounded categorical trace in the existing private history write.
// Multiple different decisions in a minute must not overwrite each other.
function dp3Trace(previous,raw,mode,at,now){
 const key=dateKey(at),index=Math.floor(at/MIN)%1440;
 const trace={};
 for(const day of [dateKey(now-DAY),dateKey(now)]){
  const bins=previous?.[day];
  if(typeof bins==='string'&&bins.length===1440)trace[day]=bins;
 }
 const i=raw.inputW,o=raw.outputW;
 let code='O';
 if(raw.socOnly===true||!finite(i)||!finite(o)||i<0||o<0||i>20000||o>20000)code='P';
 else if(mode!==null)code=mode==='1'?'A':'B';
 else if(i===0&&o===0)code='I';
 else if(i<=10&&o-i>2&&o-i<50)code='L';
 const bins=trace[key]??zero;
 if(bins[index]!=='0'&&bins[index]!==code)code='M';
 trace[key]=bins.slice(0,index)+code+bins.slice(index+1);
 return trace;
}

// Re-evaluate against the projected history: a confirmed run can fill earlier
// minutes, and generator corrections must remove them from the diagnostic.
function dp3ContactGaps(trace,loc,now){
 const labels={P:'partial',C:'classified',A:'classified',B:'classified',I:'idle',L:'low_load',O:'other',M:'mixed'};
 const counts={partial:0,classified:0,idle:0,low_load:0,other:0,mixed:0,untagged:0};
 const end=Math.floor(now/MIN);
 const midnight=Math.floor(now/DAY)*1440,today=dateKey(now),yesterday=dateKey(now-DAY);
 const pending=[];
 for(let m=end-1440;m<end;m++){
  const key=m<midnight?yesterday:today;
  const index=m%1440;
  if(loc.coverage?.[key]?.[index]!=='1'||loc.days[key]?.[index]!=='0'){
   pending.length=0;
   continue;
  }
  const label=labels[trace?.[key]?.[index]]??'untagged';
  if(pending.length<10){
   pending.push(label);
   if(pending.length===10)for(const name of pending)counts[name]++;
  }else counts[label]++;
 }
 return counts;
}

// Short gaps between automatic decisions. Keep the two bounding
// minutes inside the window, and never infer a decision from a missing tag.
function dp3ShortGaps(trace,loc,now,sameState){
 const labels={I:'idle',L:'low_load',P:'partial',O:'other'};
 const counts=Object.fromEntries(['edge_pair','extra_classified',...(sameState?['consistent','opposite']:[]),...Object.values(labels),'mixed','unresolved']
  .map(key=>[key,{gaps:0,minutes:0}]));
 const today=dateKey(now),yesterday=dateKey(now-DAY),end=Math.floor(now/MIN)%1440;
 function windowOf(blocks){
  const day=k=>typeof blocks?.[k]==='string'&&blocks[k].length===1440?blocks[k]:'?'.repeat(1440);
  return day(yesterday).slice(end)+day(today).slice(0,end);
 }
 const states=windowOf(loc.days),contact=windowOf(loc.coverage),tags=windowOf(trace);
 // Look ahead so adjacent gaps sharing one known minute both count.
 for(const match of states.matchAll(/([12])(0{1,9})(?=([12]))/g)){
  const start=match.index+1,size=match[2].length;
  if((match[1]===match[3])!==sameState||contact.slice(start,start+size)!=='1'.repeat(size))continue;
  // Legacy C contains no direction. Compare tagged decisions only, never fill missing samples.
  const raw=tags.slice(start,start+size);
  const gap=raw.replace(/[AB]/g,'C');
  let kind='unresolved';
  if(size>=2&&gap[0]==='C'&&gap.at(-1)==='C'&&/^[0CILPOM]+$/.test(gap)){
   const interior=gap.slice(1,-1).replaceAll('0','');
   const distinct=new Set(interior);
   if(!interior)kind='edge_pair';
   else if(distinct.size>1)kind='mixed';
   else if(interior[0]==='C'){
    kind='extra_classified';
    if(sameState&&!raw.includes('C')){
     const opposite=match[1]==='1'?'B':'A';
     kind=raw.includes(opposite)?'opposite':'consistent';
    }
   }
   else kind=labels[interior[0]]??'mixed';
  }
  counts[kind].gaps++;
  counts[kind].minutes+=size;
 }
 return counts;
}

// Bucket by the later unique measurement. Retain only the current UTC hour
// and the preceding 23. Do not publish timestamps or individual buckets.
const HOUR=60*MIN;
function delta2Hours(prior,at,now){
 const hours={},current=Math.floor(now/HOUR);
 for(const [h,row] of Object.entries(prior.d2Hours??{})){
  if(+h>current-24&&+h<=current)hours[h]=row;
 }
 const elapsed=at-prior.coverageAt;
 if(finite(prior.coverageAt)&&elapsed>0){
  const h=Math.floor(at/HOUR);
  const row={...(hours[h]??{upTo120:0,upTo240:0,over240:0})};
  row[elapsed<=2*MIN?'upTo120':elapsed<=GAP?'upTo240':'over240']++;
  hours[h]=row;
 }
 return hours;
}
function delta2Intervals(hours,now){
 const counts={upTo120:0,upTo240:0,over240:0},current=Math.floor(now/HOUR);
 for(const [h,row] of Object.entries(hours??{})){
  if(+h>current-24&&+h<=current)for(const k of Object.keys(counts))counts[k]+=row[k];
 }
 if(Object.values(counts).reduce((a,b)=>a+b,0)>=10)return counts;
}

export function observeSupply(p,raw,key,now,excluded=false){
 p=p??{};
 const at=Date.parse(raw?.updatedAt??'');
 if(raw?.source==='official-api')return p;
 if(raw?.retained===true&&(key===TRACKED.dacha||key===TRACKED.solovky))return p;
 const maxAge=GAP;
 if(!finite(at)||at>now||now-at>maxAge||at<=(p.lastAt??0))return p;
 const policy=supplyPolicies.get(key);
 const mode=excluded?null:inferSupply(key,raw,p,at,now);
 const same=mode!==null&&mode===p.mode&&at-p.lastAt<=GAP&&finite(p.runStart)&&
   (!policy||policy.compatible(p));
 const runStart=mode===null?null:same?p.runStart:at;
 const confirmed=mode!==null&&at-runStart>=(policy?.delay(raw)??CONFIRM);
 let days=prune(p.days,now);
 if(confirmed){
  const from=same&&p.confirmed?p.lastAt:runStart;
  days=fill(days,(same&&p.confirmed?Math.floor(from/MIN):Math.ceil(from/MIN))*MIN,Math.floor(at/MIN)*MIN,mode);
 }
 // Track continuous real telemetry independently of the five-minute supply
 // confirmation. A neutral/inconclusive measurement is still a measurement.
 // Coverage is not a supply observation and never changes historical totals.
 if(key==='dacha:dp3'||key==='solovky:d2'){
  // Partial fresh telemetry proves the device is responding, even when
  // the supply classifier lacks one of the power fields.
  const valid=!excluded&&raw?.estimated!==true&&((finite(raw.inputW)&&raw.inputW>=0)||(finite(raw.outputW)&&raw.outputW>=0)||(finite(raw.socPercent)&&raw.socPercent>=0&&raw.socPercent<=100));
  let coverage=prune(p.coverage,now);
  if(valid&&finite(p.coverageAt)&&at>p.coverageAt&&at-p.coverageAt<=GAP){
   coverage=fill(coverage,Math.floor(p.coverageAt/MIN)*MIN,Math.floor(at/MIN)*MIN,'1');
  }
  const cadence=key===TRACKED.solovky&&valid?{d2Hours:delta2Hours(p,at,now)}:{};
  const trace=key==='dacha:dp3'&&valid&&raw.source==='private-mqtt'&&!raw.retained
   ?{dp3Trace:dp3Trace(p.dp3Trace,raw,mode,at,now)}:{};
  return {...p,...trace,...cadence,lastAt:at,mode,runStart,confirmed,days,coverage,coverageAt:valid?at:null,
   ...(key==='solovky:d2'?{solovkyFlowVersion:3}:{})};
 }
 return {...p,lastAt:at,mode,runStart,confirmed,days,...(key==='home:po'?{flowVersion:12}:{})};
}
export function emptyActual(){return {version:1,locations:{},generatorSince:null};}
export function updateActual(prior,readings,now){
 const p=prior??emptyActual(),locations={...p.locations};
 let changed=false;
 for(const [location,key] of Object.entries(TRACKED)){
  const previous=locations[location];
  const next=observeSupply(previous,readings[key],key,now,location==='dacha'&&finite(p.generatorSince));
  if(next!==previous&&next.lastAt){locations[location]=next;changed=true;}
 }
 return changed?{...p,locations}:p;
}
// One bounded migration of the owner's Telegram-based confirmation on 05 Dec.
// Keep agreeing automatic measurements and generator exclusions; label all
// newly recovered or corrected minutes separately. No extension into the future.
export function recoverDec5(prior,now){
 const p=prior??emptyActual(),end=Date.parse('2026-12-05T08:24:00Z');
 if(p.recoveredDec5Midnight||now<end||now-end>7*DAY)return p;
 const loc=p.locations.dacha??{},days={...loc.days};
 const periods=[['2026-12-04T22:00:00Z','2026-12-04T23:30:00Z','5']];
 if(!p.recoveredDec5)periods.push(['2026-12-04T23:30:00Z','2026-12-05T06:30:00Z','4'],['2026-12-05T06:30:00Z','2026-12-05T08:24:00Z','5']);
 for(const [start,stop,mode] of periods){
  for(let t=Date.parse(start);t<Date.parse(stop);t+=MIN){
   if(finite(p.generatorSince)&&t>=p.generatorSince)continue;
   const key=dateKey(t),i=Math.floor(t/DAY),m=Math.floor((t-i*DAY)/MIN),old=days[key]??zero;
   if(old[m]==='3'||old[m]===(mode==='4'?'1':'2'))continue;
   days[key]=old.slice(0,m)+mode+old.slice(m+1);
  }
 }
 return {...p,recoveredDec5:true,recoveredDec5Midnight:true,locations:{...p.locations,dacha:{...loc,days}}};
}
// Owner confirmed the visible missing interval on 05 Dec. Fill only unknown
// minutes; never replace contradictory measurements, generator or prior corrections.
export function recoverFullDec5(prior,now){
 const p=prior??emptyActual(),start=Date.parse('2026-12-05T11:40:00Z'),end=Date.parse('2026-12-05T14:22:00Z');
 if(p.recoveredFullDec5||now<end||now-end>7*DAY)return p;
 const loc=p.locations.dacha??{},days={...loc.days},key='2026-12-05',old=days[key]??zero;
 const a=(start-Date.parse(key+'T00:00:00Z'))/MIN,b=(Math.min(end,finite(p.generatorSince)?p.generatorSince:end)-Date.parse(key+'T00:00:00Z'))/MIN;
 if(b>a)days[key]=old.slice(0,a)+old.slice(a,Math.floor(b)).replace(/0/g,'4')+old.slice(Math.floor(b));
 return {...p,recoveredFullDec5:true,locations:{...p.locations,dacha:{...loc,days}}};
}
// Owner confirmed the remaining gap after the first Dec 5 repair.
export function recoverFullDec5Gap(prior,now){
 const p=prior??emptyActual(),start=Date.parse('2026-12-05T14:22:00Z'),end=Date.parse('2026-12-05T15:25:00Z');
 if(p.recoveredFullDec5Gap||now<end||now-end>7*DAY)return p;
 const loc=p.locations.dacha??{},days={...loc.days},key='2026-12-05',old=days[key]??zero;
 const a=(start-Date.parse(key+'T00:00:00Z'))/MIN,b=Math.floor((Math.min(end,finite(p.generatorSince)?p.generatorSince:end)-Date.parse(key+'T00:00:00Z'))/MIN);
 if(b>a)days[key]=old.slice(0,a)+old.slice(a,b).replace(/0/g,'4')+old.slice(b);
 return {...p,recoveredFullDec5Gap:true,locations:{...p.locations,dacha:{...loc,days}}};
}
// Owner-confirmed brief outage visible around 19:10 Kyiv on Dec 5.
// Restore only the bounded unknown run, not the surrounding measured green.
function repairDec5EveningBins(raw,limit=1440){
 if(typeof raw!=='string'||raw.length!==1440)return raw;
 const lo=1020,hi=1045,anchor=1030;
 if(raw[anchor]!=='0')return raw;
 let a=anchor,b=anchor+1;
 while(a>0&&raw[a-1]==='0')a--;
 while(b<1440&&raw[b]==='0')b++;
 if(a<lo||b>hi||b>limit||!/[14]/.test(raw[a-1]||'')||!/[14]/.test(raw[b]||''))return raw;
 return raw.slice(0,a)+'5'.repeat(b-a)+raw.slice(b);
}
export function recoverDec5Evening(prior,now){
 const p=prior??emptyActual(),end=Date.parse('2026-12-05T17:25:00Z');
 if(now<end||now-end>7*DAY)return p;
 const key='2026-12-05',loc=p.locations.dacha,raw=loc?.days?.[key];
 const limit=finite(p.generatorSince)?Math.floor((p.generatorSince-Date.parse(key+'T00:00:00Z'))/MIN):1440;
 const fixed=repairDec5EveningBins(raw,limit);
 if(fixed===raw)return p;
 return {...p,locations:{...p.locations,dacha:{...loc,days:{...loc.days,[key]:fixed}}}};
}
// Recover only the three observed minutes supported by the owner's screenshots
// on 07 Dec (Kyiv): 11:25 cached holding, 11:39 discharge, 12:11 discharge.
// Do not overwrite known states or invent the intervening switch time.
export function recoverHomeDec7(prior,now){
 const p=prior??emptyActual(),last=Date.parse('2026-12-07T10:12:00Z');
 if(p.recoveredHomeDec7||now<last||now-last>7*DAY)return p;
 const key='2026-12-07',loc=p.locations.home??{},days={...loc.days};
 let bins=days[key]??zero;
 for(const [m,mode] of [[565,'4'],[579,'5'],[611,'5']]){
  if(bins[m]==='0')bins=bins.slice(0,m)+mode+bins.slice(m+1);
 }
 days[key]=bins;
 return {...p,recoveredHomeDec7:true,locations:{...p.locations,home:{...loc,days}}};
}
// Owner screenshot confirms charging at 12:39 Kyiv on 07 Dec.
export function recoverHomeChargingDec7(prior,now){
 const p=prior??emptyActual(),end=Date.parse('2026-12-07T10:40:00Z');
 if(p.recoveredHomeChargingDec7||now<end||now-end>7*DAY)return p;
 const key='2026-12-07',loc=p.locations.home??{},days={...loc.days};
 const bins=days[key]??zero,m=639;
 if(!/[14]/.test(bins[m]))days[key]=bins.slice(0,m)+'4'+bins.slice(m+1);
 return {...p,recoveredHomeChargingDec7:true,locations:{...p.locations,home:{...loc,days}}};
}
function homeDec7Points(bins,now){
 const day=Date.parse('2026-12-07T00:00:00Z');
 if(typeof bins!=='string'||bins.length!==1440||!Number.isFinite(now))return bins;
 let result=bins;
 for(const [m,mode] of [[565,'4'],[579,'5'],[611,'5'],[639,'4'],[654,'4']]){
  if(now<day+(m+1)*60000)continue;
  const old=result[m],agree=mode==='4'?/[14]/.test(old):/[25]/.test(old);
  if(!agree&&old!=='3')result=result.slice(0,m)+mode+result.slice(m+1);
 }
 return result;
}
// Building bot OFF/ON transitions supplied by the owner, Kyiv time.
// The first two closed outages and the intervening on period are reference
// evidence, not inferred power readings. The last ON is only a point.
const HOME_DEC8_REFERENCE=[[378,500,'5'],[500,816,'4'],[816,1031,'5'],[1031,1032,'4']];
function homeDec8ReferenceDays(days,now){
 const start=Date.parse('2026-12-07T22:00:00Z');
 let result={...days},changed=false;
 for(const [a,b,mode] of HOME_DEC8_REFERENCE){
  for(let m=a;m<b&&start+(m+1)*60000<=now;m++){
   const t=new Date(start+m*60000),key=t.toISOString().slice(0,10),idx=t.getUTCHours()*60+t.getUTCMinutes();
   const old=result[key]??'0'.repeat(1440);
   if(old[idx]===mode||old[idx]==='3')continue;
   result[key]=old.slice(0,idx)+mode+old.slice(idx+1);changed=true;
  }
 }
 return changed?result:days;
}
export function recoverHomeDec8Bot(prior,now){
 const p=prior??emptyActual(),start=Date.parse('2026-12-07T22:00:00Z');
 if(now<start||now-start>KEEP)return p;
 const loc=p.locations.home??{},days=loc.days??{},fixed=homeDec8ReferenceDays(days,now);
 return fixed===days?p:{...p,locations:{...p.locations,home:{...loc,days:fixed}}};
}
// Only aggregate comparisons are logged, never individual readings or timestamps.
// Compare the pre-existing classifier, grid evidence, and SOC trend by reference
// state. The candidate is evaluated in shadow mode, not used for history.
export function calibrateHomeDec8(samples,prior){
 const start=Date.parse('2026-12-07T22:00:00Z'),windows=HOME_DEC8_REFERENCE.slice(0,3);
 const rows=[...samples].filter(r=>Array.isArray(r)&&r.length===6&&finite(r[0])).sort((a,b)=>a[0]-b[0]);
 const seen=new Set(),result={off1:null,on1:null,off2:null};
 for(const [index,[a,b,expected]] of windows.entries()){
  const z={minutes:b-a,samples:0,green:0,red:0,unknown:0,gridPositive:0,gridZero:0,gridNegative:0,gridMissing:0,batteryPositive:0,batteryNegative:0,batteryZero:0,batteryMissing:0,netPositive:0,netNegative:0,netZero:0,netMissing:0,charge350to650:0,zeroGridLoad:0,socRising:0,socFalling:0,socFlat:0,socSamples:0,gridCandidateGreen:0,gridCandidateRed:0,gridCandidateUnknown:0,storedGreen:0,storedRed:0,storedUnknown:0};
  let lastSoc=null;
  for(const [at,g,h,s,w,soc] of rows){
   if(at<start+a*MIN||at>=start+b*MIN||seen.has(at))continue;
   seen.add(at);z.samples++;
   z[finite(g)?g>10?'gridPositive':g< -10?'gridNegative':'gridZero':'gridMissing']++;
   z[finite(w)?w>2?'batteryPositive':w< -2?'batteryNegative':'batteryZero':'batteryMissing']++;
   const net=finite(g)&&finite(h)&&finite(s)?g+s-h:null;
   z[finite(net)?net>25?'netPositive':net< -25?'netNegative':'netZero':'netMissing']++;
   if(finite(net)&&net>=350&&net<=650)z.charge350to650++;
   if(finite(g)&&Math.abs(g)<=10&&finite(h)&&h>25)z.zeroGridLoad++;
   if(finite(soc)){
    z.socSamples++;
    if(lastSoc!==null)z[soc>lastSoc+.1?'socRising':soc<lastSoc-.1?'socFalling':'socFlat']++;
    lastSoc=soc;
   }
   const old=inferSupply('home:po',{gridW:g,homeW:h,solarW:s,batteryW:w,socPercent:soc});
   z[old==='1'?'green':old==='2'?'red':'unknown']++;
   const candidate=finite(g)&&g>10?'1':finite(g)&&Math.abs(g)<=10&&finite(h)&&h>25&&finite(s)&&s<=10?'2':null;
   z[candidate==='1'?'gridCandidateGreen':candidate==='2'?'gridCandidateRed':'gridCandidateUnknown']++;
  }
  for(let m=a;m<b;m++){
   const t=new Date(start+m*MIN),v=prior?.locations?.home?.days?.[dateKey(t.getTime())]?.[t.getUTCHours()*60+t.getUTCMinutes()];
   z[v==='1'||v==='4'?'storedGreen':v==='2'||v==='5'?'storedRed':'storedUnknown']++;
  }
  result[['off1','on1','off2'][index]]=z;
 }
 return result;
}
export function recoverHomeDec7Points(prior,now){
 const p=prior??emptyActual(),start=Date.parse('2026-12-07T09:26:00Z');
 if(now<start||now-start>8*DAY)return p;
 const key='2026-12-07',loc=p.locations.home??{},days=loc.days??{},raw=days[key]??zero;
 const fixed=homeDec7Points(raw,now);
 if(fixed===raw)return p;
 return {...p,locations:{...p.locations,home:{...loc,days:{...days,[key]:fixed}}}};
}
// The private snapshot can omit the source. An explicit different source
// must not acquire MQTT provenance during normalization or delayed replay.
export const powerOceanMqttSource=r=>r!=null&&(r.source===undefined||r.source==='private-mqtt');
const powerOceanTime=stamp=>typeof stamp==='string'?Date.parse(stamp):NaN;
export function powerOceanObservationAt(sample){
 if(!powerOceanMqttSource(sample)||sample.estimated===true||sample.retained===true||sample.socChoice?.conflict===true)return NaN;
 const at=powerOceanTime(sample.updatedAt);
 return sample.socUpdatedAt===undefined||powerOceanTime(sample.socUpdatedAt)===at?at:NaN;
}
export function powerOceanSocAt(r){
 if(r?.socUpdatedAt!==undefined)return powerOceanTime(r.socUpdatedAt);
 const at=powerOceanTime(r?.updatedAt),sample=r?.socObservation;
 // A copied percentage is not a second observation at the packet time.
 // Only legacy packets or a matching simultaneous observation can use it.
 if(sample!=null&&(sample.socPercent!==r.socPercent||powerOceanObservationAt(sample)!==at))return NaN;
 return at;
}
export function conflictingCharge(r){
 const sample=r?.socObservation;
 return r?.socChoice?.conflict===true||Boolean(sample&&sample.estimated!==true&&
   finite(sample.socPercent)&&sample.socPercent>=0&&sample.socPercent<=100&&finite(r.socPercent)&&
   Date.parse(sample.updatedAt)===Date.parse(r.socUpdatedAt??r.updatedAt)&&sample.socPercent!==r.socPercent);
}
const powerOceanRow=row=>Array.isArray(row)&&row.length>=6&&row.length<=7&&finite(row[0]);
// Apply the same field limits to incoming and previously stored watts.
// Keep the raw row and its independent SOC untouched during replay.
function powerOceanWattRow(row){
 const grid=signedWatts(row[1]),home=unsignedWatts(row[2]);
 const solar=unsignedWatts(row[3]),battery=signedWatts(row[4]);
 if(grid===null&&home===null&&solar===null&&battery===null)return null;
 if(grid===row[1]&&home===row[2]&&solar===row[3]&&battery===row[4])return row;
 return [row[0],grid,home,solar,battery,...row.slice(5)];
}
// Keep all distinct, timestamped power observations, including late partial
// samples. A newer SOC-only entry must never discard an older power entry.
// Never use a cache timestamp as a new measurement time.
export function mergePowerOceanSamples(existing,candidates,now){
 return mergePowerOceanDays([{existing,incoming:candidates??[]}],now)[0].merged;
}
// A power row can carry a copy of SOC measured at a different instant.
// Wait for both UTC days to be merged and compacted before displacing it.
export function mergePowerOceanDays(batches,now){
 const pending=new Map();
 const days=batches.map(batch=>({...batch,merged:batch.incoming
  ?mergePowerOceanDay(batch.existing,batch.incoming,now,pending):batch.existing}));
 if(!pending.size)return days;
 const originals=new Map(),copies=new Map();
 for(const {merged,existing} of days)for(const [i,row] of merged.entries()){
  if(!powerOceanRow(row))continue;
  const stamp=storedPowerOceanSocAt(row,now),at=row[0];
  if(stamp===at)originals.set(at,row[5]);
  else if(stamp!==null&&merged!==existing&&pending.get(at))copies.set(at,{merged,i,stamp});
 }
 // Restoring one original can verify another copy in this same snapshot.
 // Each pass must resolve a copy. Cycles without an original stay untouched.
 let remaining;
 do{
  remaining=copies.size;
  for(const [at,{merged,i,stamp}] of copies){
   const row=merged[i],charge=pending.get(at);
   if(originals.get(stamp)!==row[5])continue;
   merged[i]=[...row.slice(0,5),...charge.slice(5)];
   originals.set(at,charge[5]);
   copies.delete(at);
  }
 }while(copies.size&&copies.size<remaining);
 return days;
}
function mergePowerOceanDay(existing,candidates,now,pending){
 const rows=new Map();
 for(const row of existing??[])if(powerOceanRow(row))rows.set(row[0],row);
 const add=row=>{
  const at=row[0],prev=rows.get(at);
  if(!prev){rows.set(at,row);return;}
  if(prev.length===7&&prev[6]!==at&&storedPowerOceanSocAt(row,now)===at){
   // Conflicting measurements at the same instant cannot replace a copy.
   if(!pending.has(at))pending.set(at,row);
   else if(pending.get(at)?.[5]!==row[5])pending.set(at,null);
  }
  // Only a valid same-clock field can supersede an invalid stored value.
  // Preserve every other original field, including the SOC and its clock.
  const known=powerOceanWattRow(prev);
  const watts=prev.slice(1,5).map((v,i)=>known?.[i+1]??row[i+1]??v);
  const charge=prev[5]!=null?prev:row;
  rows.set(at,[at,...watts,...charge.slice(5)]);
 };
 for(const r of candidates??[]){
  const at=Date.parse(r?.updatedAt??'');
  if(!powerOceanMqttSource(r)||!Number.isFinite(at)||at>now||now-at>900000||r.estimated===true||r.retained===true)continue;
  const socAt=powerOceanSocAt(r);
  const validSoc=finite(socAt)&&socAt<=now&&now-socAt<=900000&&!conflictingCharge(r)&&
    finite(r.socPercent)&&r.socPercent>=0&&r.socPercent<=100;
  // A charge-only packet has no second observation at its envelope time.
  // The gateway routes cross-day independent samples to their own UTC day.
  const separate=r.socOnly===true||Math.abs(socAt-at)>30000;
  if(validSoc&&separate&&dateKey(socAt)===dateKey(at))
   add([socAt,null,null,null,null,r.socPercent]);
  if(r.socOnly===true)continue;
  const soc=validSoc&&!separate?r.socPercent:null;
  // Validate unsigned MQTT totals before their original field names are lost.
  const row=powerOceanWattRow([at,r.gridW??unsignedWatts(r.inputW,20000),
    r.homeW??unsignedWatts(r.outputW,20000),r.solarW,r.batteryW,soc]);
  if(!row)continue;
  if(soc!==null&&r.socUpdatedAt)row.push(socAt);
  add(row);
 }
 const sorted=[...rows.values()].sort((a,b)=>a[0]-b[0]);
 if(sorted.length<=1440)return sorted;
 // Preserve every occupied UTC minute before spending capacity on repeat samples.
 const primary=new Map(),extra=[],charges=new Map();
 for(const row of sorted){
  const minute=Math.floor(row[0]/MIN),prev=primary.get(minute);
  if(storedPowerOceanSocAt(row,now)!==null)charges.set(minute,row);
  if(prev&&powerOceanWattRow(prev)&&!powerOceanWattRow(row)){extra.push(row);continue;}
  if(prev)extra.push(prev);
  primary.set(minute,row);
 }
 // Pack one independent SOC clock alongside power per minute, within the DO value limit.
 for(const [minute,row] of primary){
  const charge=charges.get(minute);
  if(charge&&row[5]==null)primary.set(minute,[...row.slice(0,5),charge[5],charge[6]??charge[0]]);
 }
 const spare=Math.max(0,1440-primary.size);
 return [...primary.values(),...(spare?extra.slice(-spare):[])].sort((a,b)=>a[0]-b[0]).slice(-1440);
}
// PowerOcean-specific evidence. Identical power vectors for >=8 min are not
// independent proof of supply. SOC points retain their own time, including
// the separately timestamped SOC from the private collector.
export const PO_EVIDENCE_VERSION=1;
const PO_EVIDENCE_START=Date.parse('2026-12-10T22:00:00Z'),PO_FREEZE=8*MIN,PO_SOC_GAP=15*MIN;
const activeSolar=watts=>finite(watts)&&watts>10&&watts<=30000;
function storedPowerOceanSocAt(row,now){
 const at=row.length===7?row[6]:row[0];
 if(!finite(row[5])||row[5]<0||row[5]>100||!finite(at)||at>now)return null;
 // Dense days can pack independent clocks from the same minute into one row.
 return Math.abs(at-row[0])<=30000||Math.floor(at/MIN)===Math.floor(row[0]/MIN)?at:null;
}
// Split on actual measurement clocks before grouping SOC into five-minute
// medians. A gap over four minutes can fit inside one such group.
function powerOceanTimeline(samples,now){
 const points=new Map(),contactSet=new Set(),blocked=new Set();
 for(const r of samples??[]){
  if(!Array.isArray(r)||r.length<6||r.length>7||!finite(r[0])||r[0]>now)continue;
  if(activeSolar(r[3]))blocked.add(Math.floor(r[0]/MIN)*MIN);
  if(powerOceanWattRow(r))contactSet.add(r[0]);
  const t=storedPowerOceanSocAt(r,now),v=r[5];
  if(t===null)continue;
  contactSet.add(t);
  if(!points.has(t))points.set(t,v);else if(points.get(t)!==v)points.set(t,null);
 }
 const runs=[],runAt=new Map();
 for(const t of [...contactSet].sort((a,b)=>a-b)){
  let run=runs.at(-1);
  if(!run||t-run.end>GAP){
   run={start:t,end:t,soc:[]};
   runs.push(run);
  }
  run.end=t;
  if(points.has(t))run.soc.push([t,points.get(t)]);
  runAt.set(t,run);
 }
 return {runs,runAt,points,blocked};
}
export function powerOceanSocTrend(samples,now,writeFrom=HOME_CONFIRM_FROM,holding=null){
 return powerOceanTrends(powerOceanTimeline(samples,now),now,writeFrom,holding);
}
function powerOceanTrends({runs,blocked},now,writeFrom,holding){
 const result=new Map();
 for(const run of runs){
  const origin=Math.max(Math.floor(run.start/MIN)*MIN,Math.ceil(writeFrom/MIN)*MIN,Math.floor((now-KEEP)/MIN)*MIN);
  if(origin>run.end)continue;
  const bins=powerOceanRunTrend(run.soc,origin,run.end,now,blocked,holding);
  for(let i=0;i<bins.length;i++)result.set(origin+i*MIN,bins[i]);
 }
 return result;
}
// Every minute in this run has contact. Limit both the historical lookahead
// and the live slope to SOC observed on this side of any gap.
function powerOceanRunTrend(seq,origin,last,now,blocked,holding){
 const median=a=>{const b=a.slice().sort((x,y)=>x-y);return b.length?b[Math.floor(b.length/2)]:null;};
 const buckets=new Map();
 for(const [t,v] of seq)if(v!==null){
  const k=Math.floor(t/(5*MIN)),p=buckets.get(k)??[];
  p.push([t,v]);buckets.set(k,p);
 }
 const points=[...buckets.values()].map(a=>[median(a.map(r=>r[0])),median(a.map(r=>r[1]))]).sort((a,b)=>a[0]-b[0]);
 const bins=[];let start=0,end=0;
 for(let t=origin;t<=last;t+=MIN){
  const hi=Math.min(now,t+20*MIN),lo=hi-60*MIN;
  while(start<points.length&&points[start][0]<lo)start++;
  while(end<points.length&&points[end][0]<=hi)end++;
  const p=points.slice(start,end);
  let mode='0';
  if(p.length>=4&&p.at(-1)[0]-p[0][0]>=12*MIN&&p.some(r=>Math.abs(r[0]-t)<=PO_SOC_GAP)){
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
  if(i>0&&j<bins.length&&j-i<60&&bins[i-1]===bins[j])bins.fill(bins[j],i,j);
  i=j;
 }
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
   if(blocked.has(k)||bins[n]!=='0'&&bins[n]!==mode){ok=false;break;}
  }
  if(ok)for(let k=lo+MIN;k<=hi;k+=MIN)bins[(k-origin)/MIN]=mode;
 }
 // Resolve the plateau after a confirmed recharge within this run.
 // A high reading alone or an uninterrupted stream of power is insufficient.
 let armed=false,prev=null;
 for(let i=0;i<seq.length;i++){
  const [at,v]=seq[i],minute=Math.floor(at/MIN)*MIN;
  if(minute<origin||at>now)continue;
  const j=(minute-origin)/MIN;
  if(v===null||blocked.has(minute)){
   prev=null;armed=false;continue;
  }
  const start=prev?Math.floor(prev[0]/MIN)*MIN:minute;
  let continuous=prev&&at-prev[0]<=PO_SOC_GAP;
  if(continuous)for(let k=start;k<=minute;k+=MIN)
   if(blocked.has(k)){continuous=false;break;}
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
  if(blocked.has(t)||bins[i]==='2'){lastSupply=-Infinity;continue;}
  if(bins[i]==='1'){lastSupply=t;continue;}
  if(t-lastSupply>45*MIN)continue;
  while(left<points.length&&points[left][0]<t-15*MIN)left++;
  while(right<points.length&&points[right][0]<=t+25*MIN)right++;
  const window=points.slice(left,right);
  if(window.length<4||window[0][0]>t-5*MIN||window.at(-1)[0]<t+18*MIN)continue;
  if(window.some(([at,v],k)=>v<98.5||k&&at-window[k-1][0]>PO_SOC_GAP))continue;
  bins[i]='1';holding?.add(t);lastSupply=t;
 }
 return bins;
}

export function classifyPowerOceanSamples(samples,now,trend=null,holding=new Set()){
 return analyzePowerOcean(samples,now,trend,holding).readings;
}
// Check narrower sets of fields first. A matching subset can freeze on its
// own even when the surrounding, more detailed readings never repeat enough.
function powerOceanFrozenRuns(power){
 const runs=new Array(power.length).fill(null);
 const sizes=power.map(row=>row.slice(1,5).filter(finite).length);
 for(let size=1;size<=4;size++){
  for(let a=0;a<power.length;){
   if(sizes[a]!==size){a++;continue;}
   const watts=power[a].slice(1,5);
   let last=power[a][0],count=1,b=a+1;
   for(;b<power.length&&power[b][0]-last<=15*MIN;b++){
    const row=power[b];
    // A matching subset neither proves a change nor advances the repeat clock.
    if(watts.every((w,i)=>row[i+1]===w)){
     last=row[0];count++;
    }else if(watts.some((w,i)=>row[i+1]!==null&&row[i+1]!==w))break;
   }
   // Share the run marker and solar exclusion without copying missing watts.
   if(count>=3&&last-power[a][0]>=PO_FREEZE)
    runs.fill({solarActive:finite(power[a][3])&&power[a][3]>10},a,b);
   a=b;
  }
 }
 return runs;
}
function analyzePowerOcean(samples,now,trend=null,holding=new Set()){
 const timeline=powerOceanTimeline(samples,now);
 trend??=powerOceanTrends(timeline,now,HOME_CONFIRM_FROM,holding);
 const rows=[...new Map((samples??[]).filter(r=>Array.isArray(r)&&r.length>=6&&r.length<=7&&finite(r[0])&&r[0]<=now).map(r=>[r[0],r])).values()].sort((a,b)=>a[0]-b[0]);
 const {points,runAt,runs}=timeline;
 const soc=runs.flatMap(run=>run.soc).filter(([,v])=>v!==null);
 const power=rows.map(powerOceanWattRow).filter(Boolean);
 const frozenRuns=powerOceanFrozenRuns(power);
 const result=[],solarVeto=new Set(),solarOnly=new Set();
 // Use the power clock and the same solar exclusion for frozen readings
 // and for SOC inference between readings.
 for(const minute of timeline.blocked)
  for(let t=minute-GAP;t<=minute+GAP;t+=MIN)solarVeto.add(t);
 // An identical power vector can stay frozen across a contact gap.
 // Only SOC evidence resets at that boundary.
 let socStart=0;
 for(let a=0;a<power.length;){
  const run=frozenRuns[a];
  let b=a+1;
  while(b<power.length&&frozenRuns[b]===run)b++;
  let direction=null,evidenceAt=null,anchor=null,previous=null,pending=null,fullSince=null,events=[];
  if(run){
   while(socStart<soc.length&&soc[socStart][0]<power[a][0]-PO_SOC_GAP)socStart++;
   for(let j=socStart;j<soc.length;j++){
    const [t,v]=soc[j];
    if(t>power[b-1][0]+30000)break;
    if(previous&&(t-previous[0]>PO_SOC_GAP||runAt.get(t)!==runAt.get(previous[0]))){
     direction=null;evidenceAt=null;anchor=null;previous=null;pending=null;fullSince=null;
    }
    if(!anchor||t-anchor[0]>PO_SOC_GAP)anchor=[t,v];
    const delta=v-anchor[1],nearFull=v>=98.5&&anchor[1]>=98.5&&Math.abs(delta)<1.5;
    if(!nearFull&&Math.abs(delta)>=0.5){
     const next=delta>0?'charging':'discharging';
     // Ignore a lone small reversal, e.g. 0.5% BMS recalibration during charging.
     if(!direction||direction==='holding'||direction===next||Math.abs(delta)>=1||pending===next){
      direction=next;evidenceAt=t;pending=null;fullSince=null;anchor=[t,v];
      // Replaying one rise over multiple ticks is still only one observation.
      const prior=events.at(-1);
      const repeated=prior?.state==='charging'&&runAt.get(prior.at)===runAt.get(t)&&t-prior.at<=PO_SOC_GAP&&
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
   if(gridW===null&&homeW===null&&batteryW===null&&activeSolar(solarW))solarOnly.add(at);
   let flow=powerOceanFlow({gridW,homeW,solarW,batteryW});
   let reason='power',stuck=run!==null&&at>=PO_EVIDENCE_START;
   if(stuck){
    while(eventIndex<events.length&&events[eventIndex].at<=at+30000)event=events[eventIndex++];
    // This installation has no active PV; do not infer mains from SOC
    // while measured solar power is significant.
    if(event&&runAt.get(at)===runAt.get(event.at)&&event.at>=power[a][0]-30000&&
       at-event.at<=PO_SOC_GAP&&!run.solarActive){
     flow={state:event.state,watts:null,inferred:true};reason=event.reason;
    }else{flow={state:'unknown',watts:null,inferred:true};reason='power-stuck';}
   }
   if(stuck&&at>=HOME_CONFIRM_FROM){
    // Replay also consults the trend between observations. Keep its solar
    // exclusion through matching partial packets, never across a power gap.
    if(run.solarActive&&solarW===null){
     const from=i>a&&at-power[i-1][0]<=GAP?power[i-1][0]:at;
     for(let t=Math.floor(from/MIN)*MIN;t<=at;t+=MIN)solarVeto.add(t);
    }
    const minute=Math.floor(at/MIN)*MIN;
    const mode=run.solarActive||solarVeto.has(minute)?'0':trend.get(minute)??'0';
    if(mode==='1'&&holding.has(minute)){
     result.push({at,state:'holding',mode,frozen:true,reason:'soc-recharged',watts:null});
     continue;
    }
    reason=mode==='0'?'soc-window-unknown':'soc-window';
    // A historical slope does not prove active charging at full SOC.
    // An inconclusive window must not resurrect an earlier direction.
    const full=points.get(at)===100||power[i][5]===100&&finite(power[i][6])&&
      Math.abs(power[i][6]-at)<=30000&&points.get(power[i][6])===100;
    const state=mode==='1'?(full?'holding':'charging'):mode==='2'?'discharging':flow.state==='holding'?'holding':'unknown';
    result.push({at,state,mode,frozen:true,reason:full&&mode==='1'?'soc-recharged':reason,watts:null});
    continue;
   }
   const mode=reason==='soc-unconfirmed'?'0':stuck?(flow.state==='discharging'?'2':flow.state==='charging'?'1':'0')
     :inferSupply('home:po',{gridW,homeW,solarW,batteryW})??'0';
   result.push({at,state:flow.state,mode,frozen:stuck,reason,watts:flow.watts});
  }
  a=b;
 }
 // Each decision corresponds to the power row at the same index.
 return {readings:result,power,trend,solarVeto,solarOnly,points};
}
export function recoverHomeDec11Bot(prior,now){
 const p=prior??emptyActual(),start=PO_EVIDENCE_START;
 if(now<start+369*MIN||now-start>KEEP)return p;
 const loc=p.locations.home??{},days={...loc.days};let changed=false;
 for(const [a,b,mode] of [[368,536,'5'],[536,537,'4']]){
  for(let m=a;m<b&&start+(m+1)*MIN<=now;m++){
   const t=new Date(start+m*MIN),key=dateKey(t.getTime()),idx=t.getUTCHours()*60+t.getUTCMinutes(),old=days[key]??zero;
   if(old[idx]===mode||old[idx]==='3')continue;
   days[key]=old.slice(0,idx)+mode+old.slice(idx+1);changed=true;
  }
 }
 return changed?{...p,locations:{...p.locations,home:{...loc,days}}}:p;
}
// Building bot and owner confirmation on Dec 23: OFF at 23:03 Kyiv
// the previous evening, ON at 13:50. Owner confirmed the ongoing ON
// interval in the reported graph through at least 14:25. Keep these
// separate from automated inference and preserve generator exclusions.
export function recoverHomeDec23Bot(prior,now){
 const start=HOME_CONFIRM_FROM,edge=Date.parse('2026-12-23T11:50:00Z'),end=Date.parse('2026-12-23T12:25:00Z');
 if(now<edge+MIN||now-start>KEEP)return prior;
 return confirmHomeInterval(confirmHomeInterval(prior,start,edge,'5',now),edge,end,'4',now);
}
// Fixed historical evidence only. Kyiv (UTC+2), end exclusive at capture.
// Never treat the absence of later bot messages as a live reading.
export function recoverHomeDec24Bot(prior,now){
 const base=Date.parse('2026-12-23T22:00:00Z');
 if(now<base+571*MIN||now-base>KEEP)return prior;
 let result=prior;
 for(const [a,b,mode] of [[-575,-50,'4'],[-50,57,'5'],[57,250,'4'],
                           [250,365,'5'],[365,481,'4'],[481,571,'5']]){
  result=confirmHomeInterval(result,base+a*MIN,base+b*MIN,mode,now);
 }
 return result;
}
// Every withdrawal needs a stored UTC block, even if all its minutes are
// unknown. Never attach an old unpaired mask to a newly evaluated day.
function ensureHomeDay(days,withdrawn,key){
 if(days[key]===undefined){
  days[key]=zero;
  delete withdrawn[key];
 }
 return days[key];
}
function confirmHomeInterval(prior,start,end,mode,now){
 const p=prior??emptyActual(),loc=p.locations.home??{},days={...loc.days},withdrawn={...loc.withdrawn};let changed=false;
 for(let t=start;t<end&&t+MIN<=now;t+=MIN){
  const key=dateKey(t),idx=Math.floor((t%DAY)/MIN),old=ensureHomeDay(days,withdrawn,key);
  if(old[idx]==='3')continue;
  if(old[idx]!==mode){days[key]=old.slice(0,idx)+mode+old.slice(idx+1);changed=true;}
  const mask=withdrawn[key];
  if(mask?.[idx]==='1'){withdrawn[key]=mask.slice(0,idx)+'0'+mask.slice(idx+1);changed=true;}
 }
 return changed?{...p,locations:{...p.locations,home:{...loc,days,withdrawn}}}:p;
}
// Use only stored measurement clocks. Replaying a cached packet does not extend
// contact, and contact alone must never classify a supply minute.
export function trackPowerOceanContact(prior,samples,now){
 const loc=prior.locations.home??{},times=new Set();
 for(const row of samples){
  if(!Array.isArray(row)||row.length<6||row.length>7)continue;
  const at=row[0];
  if(!finite(at)||at>now||at<now-KEEP)continue;
  if(powerOceanWattRow(row))times.add(at);
  const socAt=storedPowerOceanSocAt(row,now);
  if(socAt!==null&&socAt>=now-KEEP)times.add(socAt);
 }
 if(!times.size)return prior;
 const ordered=[...times].sort((a,b)=>a-b);
 const coverageAt=Math.max(loc.coverageAt??0,ordered.at(-1));
 let coverage=prune(loc.coverage,now);
 let changed=coverageAt!==loc.coverageAt||Object.keys(coverage).length!==Object.keys(loc.coverage??{}).length;
 for(let i=0;i<ordered.length;){
  const start=ordered[i];
  while(i+1<ordered.length&&ordered[i+1]-ordered[i]<=GAP)i++;
  const end=ordered[i++];
  if(Math.floor(end/MIN)===Math.floor(start/MIN))continue;
  const next=fill(coverage,Math.floor(start/MIN)*MIN,Math.floor(end/MIN)*MIN,'1');
  if(Object.keys(next).some(day=>next[day]!==coverage[day]))changed=true;
  coverage=next;
 }
 if(!changed)return prior;
 return {...prior,locations:{...prior.locations,home:{...loc,coverageAt,coverage}}};
}

export function replayPowerOcean(prior,samples,now,writeFrom=-Infinity,imports=null){
 const p=prior??emptyActual(),loc=p.locations.home??{},days={...loc.days},withdrawn={...loc.withdrawn};
 let last=null,changed=false,completedAt=loc.rawReplayAt??0;
 const put=(start,end,mode)=>{
  for(let t=start;t<end;t+=MIN){
   const key=dateKey(t),idx=Math.floor((t-Math.floor(t/DAY)*DAY)/MIN),old=ensureHomeDay(days,withdrawn,key);
   if(!/[012]/.test(old[idx]))continue;
   const mask=withdrawn[key]??zero,flag=mode==='0'?'1':'0';
   if(mask[idx]!==flag){
    withdrawn[key]=mask.slice(0,idx)+flag+mask.slice(idx+1);changed=true;
   }
   if(old[idx]===mode)continue;
   days[key]=old.slice(0,idx)+mode+old.slice(idx+1);changed=true;
  }
 };
 const {trend,readings,power,solarVeto,solarOnly,points}=analyzePowerOcean(samples,now);
 const resumed=(loc.atReserve||loc.emptyPeriods?.length)?[]:null;
 const direct=new Set(),powerModes=new Map();
 // A late import can split a previously interpolated outage. Withdraw only
  // the intervening minutes, even when PV prevents a conclusion from SOC.
 const clearInterruptedOutage=(at,neighbor)=>{
  if(neighbor?.mode!=='2'||neighbor.frozen||Math.abs(neighbor.at-at)>GAP)return;
  const start=Math.floor(Math.min(at,neighbor.at)/MIN)*MIN+MIN;
  const end=Math.floor(Math.max(at,neighbor.at)/MIN)*MIN;
  for(let t=start;t<end;t+=MIN){
   if(t<writeFrom||t<now-KEEP||t<HOME_CONFIRM_FROM)continue;
   put(t,t+MIN,'0');
   direct.add(t);
  }
 };
 for(const [i,sample] of readings.entries()){
  const {at}=sample;
  let mode=sample.mode;
  // Starting at the reported incident, require a second observation of
  // import. Never paint an isolated return or bridge across a contrary sample.
  if(mode==='1'&&at>=HOME_CONFIRM_FROM){
   // Frozen watts report a SOC trend that can include this very packet.
   // Only another independent power reading can corroborate a direct import.
   const supports=r=>r?.mode==='1'&&(sample.frozen||!r.frozen)&&Math.abs(r.at-at)<=GAP&&
    Math.floor(r.at/MIN)!==Math.floor(at/MIN);
   const before=readings[i-1],after=readings[i+1];
   if(!supports(before)&&!supports(after)){
    mode='0';
    if(!sample.frozen){
     clearInterruptedOutage(at,before);
     clearInterruptedOutage(at,after);
    }
   }
  }
  if(!finite(at)||at>now||at<now-KEEP||last&&at<=last.at)continue;
  const minute=Math.floor(at/MIN)*MIN;
  // Keep context across the replay boundary. A withheld import stays '0'.
  // Frozen or inconclusive watts occupy a minute but cannot veto a trend.
  const independent=!sample.frozen&&sample.mode!=='0';
  // An inconclusive subset of the same watts cannot retract the direct
  // minute or remove its veto on a contrary SOC-only edge. It still breaks
  // interpolation and cannot corroborate an import across minutes.
  const sameMinute=last?.at>=minute;
  const partialRepeat=sameMinute&&last.minutePower&&!sample.frozen&&sample.mode==='0'&&
   power[i].slice(1,5).every((w,k)=>w===null||w===last.minutePower[k+1]);
  // Frozen watts use the SOC decision in the trend pass below. They cannot
  // replace a direct decision (including a withheld import) in this minute.
  const trendOnly=sample.frozen&&trend.has(minute);
  const keepDirect=partialRepeat||((trendOnly||solarOnly.has(at))&&direct.has(minute));
  if(!keepDirect)powerModes.set(minute,independent?mode:null);
  if(at<writeFrom){
   // A direct pair can straddle UTC midnight. Retain the first clock for
   // the gap check, without allowing writes into the context day.
   last=independent&&mode!=='0'?{at,mode,frozen:false}:null;
   continue;
  }
  if(mode===null){last=null;continue;}
  // Only direct imports can share corroboration within their minute.
  // Interpolation still uses each sample's own decision and exact clock.
  const importing=sample.mode==='1';
  const keepMinuteMode=partialRepeat||(importing&&sameMinute&&!last.frozen&&last.minuteMode==='1');
  const minuteMode=keepMinuteMode?last.minuteMode:mode;
  if(minute+MIN<=now){
   const next=readings[i+1];
   const moreImports=importing&&next?.mode==='1'&&!next.frozen&&next.at<minute+MIN;
   if(!trendOnly&&!moreImports&&!keepDirect)put(minute,minute+MIN,minuteMode);
   completedAt=Math.max(completedAt,at);
   // Keep the exact clock for depletion tracking, separate from minute bins.
   if(independent&&mode==='1')imports?.push(at);
   // An outage bin alone cannot establish that the battery resumed
   // delivering power. Use the actual flow within the late arrival window.
   if(independent&&mode==='2'&&sample.state==='discharging'&&now-at<=15*MIN)
    resumed?.push(at);
   // Protect the direct observation even when corroboration withheld its mode.
   if(independent)direct.add(minute);
  }
  if(last&&last.mode===mode&&at-last.at<=GAP){
   const start=Math.ceil(Math.max(last.at,writeFrom)/MIN)*MIN;
   put(start,minute,mode);
   if(!last.frozen&&!sample.frozen&&mode!=='0')
    for(let t=start;t<minute;t+=MIN)direct.add(t);
  }
  last={at,mode,minuteMode,frozen:sample.frozen,
   minutePower:partialRepeat?last.minutePower:independent?power[i]:null};
 }
 for(const [t,mode] of trend)if(t>=writeFrom&&t+MIN<=now&&!direct.has(t)){
  // The trend covers every minute in a contact run. A lone SOC minute
  // without watts establishes contact only and cannot retract supply.
  if(mode==='0'&&!powerModes.has(t)&&!trend.has(t-MIN)&&!trend.has(t+MIN))continue;
  // An explicit withdrawal also clears a previously archived SOC estimate.
  // Skipping the minute would leave the result dependent on arrival order.
  if(solarVeto.has(t)){put(t,t+MIN,'0');continue;}
  // A separate SOC clock can land one minute outside the power series.
  // At either end of a contact run it cannot establish a switch on its own.
  const adjacent=!trend.has(t-MIN)?powerModes.get(t+MIN):
    !trend.has(t+MIN)?powerModes.get(t-MIN):null;
  const isolated=!powerModes.has(t)&&adjacent!=null&&adjacent!==mode;
  put(t,t+MIN,isolated?'0':mode);
 }
 let replayed=p;
 if(changed||loc.rawReplayVersion!==20||(loc.rawReplayAt??0)!==completedAt){
  const home={...loc,days:prune(days,now),withdrawn:prune(withdrawn,now),rawReplayVersion:20,rawReplayAt:completedAt};
  replayed={...p,locations:{...p.locations,home}};
 }
 replayed=withdrawInterruptedSilence(replayed,{power,readings,points},now,writeFrom);
 return resumed?.length?trimHomeDepletion(replayed,resumed,now,{points,samples}):replayed;
}
// Owner screenshot: disconnected from mains at 02:25 Kyiv on Dec 8.
// One observed minute, not an assumed duration of the preceding outage.
export function recoverDachaDec8Limit(prior,now){
 const p=prior??emptyActual(),at=Date.parse('2026-12-08T00:25:00Z');
 if(now<at+MIN||now-at>KEEP)return p;
 const loc=p.locations.dacha??{},days=loc.days??{},key=dateKey(at),raw=days[key]??zero;
 if((finite(p.generatorSince)&&at>=p.generatorSince)||/[235]/.test(raw[25]))return p;
 return {...p,locations:{...p.locations,dacha:{...loc,days:{...days,[key]:raw.slice(0,25)+'5'+raw.slice(26)}}}};
}
export function generatorAction(prior,action,now){
 const p=prior??emptyActual(),loc=p.locations.dacha??{},since=p.generatorSince;
 if(action?.action==='start'){
  if(finite(since))return p;
  return {...p,generatorSince:now,locations:{...p.locations,dacha:reset(loc,now)}};
 }
 let start,end;
 if(action?.action==='stop'){
  if(!finite(since))return p;
  start=since;end=now;
 }else if(action?.action==='exclude'){
  start=Date.parse(action.from??'');end=Date.parse(action.to??'');
  if(!finite(start)||!finite(end)||start<now-7*DAY||end>now||end<=start)throw Error('invalid_period');
 }else throw Error('invalid_action');
 const days=fill(prune(loc.days,now),Math.max(Math.floor(start/MIN)*MIN,Math.floor((now-KEEP)/MIN)*MIN),Math.ceil(end/MIN)*MIN,'3',true);
 const past=action.action==='exclude'&&finite(loc.lastAt)&&end<=loc.lastAt;
 const tracking=past?loc:reset(loc,action.action==='stop'?now:end);
 return {...p,generatorSince:action.action==='stop'?null:since,locations:{...p.locations,dacha:{...tracking,days}}};
}
// Keep the raw minute series intact. Owner evidence and an empty battery
// are projected separately, so replaying MQTT cannot erase either interval.
const incident28=Date.parse('2026-12-28T04:30Z');
const confirmedUntil=Date.parse('2026-12-28T16:23Z');
const gen28=Date.parse('2026-12-28T13:33Z');
const confirmedOutage28=at=>at>=incident28&&at<confirmedUntil;

// Home reserve is a stop threshold, not proof of grid failure.
// Check the preceding outage across UTC midnight and reject a later return.
const HOME_RESERVE=10,HOME_SILENCE=5*MIN,HOME_PAIR_SKEW=30000;
const idleAtHomeReserve=(gridW,solarW,state)=>state==='holding'&&
 finite(gridW)&&Math.abs(gridW)<=10&&(!finite(solarW)||solarW<=10);
function homeSupplyAroundSoc(days,stamp,now){
 const minute=Math.floor(stamp/MIN)*MIN;
 let off=false;
 for(let t=minute-20*MIN;t<=now;t+=MIN){
  const mode=days?.[dateKey(t)]?.[t/MIN%1440];
  if(mode==='1'||mode==='4'){
   if(t>=minute)return 'supplied';
   off=false;
  }else if(t<minute&&(mode==='2'||mode==='5'))off=true;
 }
 return off?'outage':'unknown';
}
// Only a device observation advances the discharge clock. Keep the latest
// power clock for checking a stop without advancing the SOC timestamp.
export function powerOceanDischargeSoc(frame,now,separate,rows=[]){
 const read=(r,ttl)=>{
  const at=powerOceanSocAt(r);
  if(!finite(at)||at>now||now-at>ttl||r.estimated||r.retained||r.source==='official-api'||
     conflictingCharge(r)||!finite(r.socPercent)||r.socPercent<0||r.socPercent>100)return null;
  return {at,socPercent:r.socPercent,discharging:r.discharging};
 };
 const device=frame?.devices?.[TRACKED.home];
 const direct=read(device,GAP),independent=read(separate,GAP);
 const live=independent&&(!direct||independent.at>direct.at)?independent:direct;
 const last=read(frame?.lastKnown?.[TRACKED.home],DAY);
 const sample=live??last;
 if(!sample)return null;
 const {at,socPercent}=sample;
 const supersedes=(t,value)=>t>at||t===at&&value!==socPercent;
 for(const r of [direct,independent,last,read(frame?.cachedPowerOcean,DAY)]){
  if(r&&supersedes(r.at,r.socPercent))return null;
 }
 // The same SOC may recur on several power packets, even across UTC midnight.
 let latestPower=null;
 for(const row of rows){
  if(!Array.isArray(row)||row.length<6||row.length>7||!finite(row[0])||row[0]>now||row[0]<at-MIN)continue;
  const t=storedPowerOceanSocAt(row,now);
  if(t!==null&&supersedes(t,row[5]))return null;
  if((!latestPower||row[0]>latestPower.at)&&powerOceanWattRow(row))
   latestPower={at:row[0],socAt:t};
 }
 const paired=sample===direct&&!device.socOnly&&Math.abs(at-Date.parse(device.updatedAt))<=HOME_PAIR_SKEW;
 return {...sample,live:Boolean(live),paired,latestPower};
}
// Wait from both clocks of the last paired reading. A later independent
// observation rules out silence at the threshold, even after its live TTL.
function silentAfterHomeSoc({at,latestPower,socPercent},coverageAt,now,frame,privateFrame){
 const last=Math.max(at,coverageAt??at,latestPower?.at??at);
 const paired=latestPower?.at===last&&latestPower.socAt===at&&last-at<=HOME_PAIR_SKEW;
 if(last!==at&&!paired)return false;
 const earliest=last+HOME_SILENCE;
 const merged=privateFrame!=null||frame.mqttEnabled||frame.mqttCollectionAt!==undefined;
 const cycle=merged?powerOceanTime(frame.mqttCollectionAt):now;
 if(!finite(cycle)||cycle>now||cycle<earliest)return false;
 if(merged&&powerOceanTime(privateFrame?.emittedAt)!==cycle)return false;
 // A newer collection can repeat a peer from before the cutoff. Require
 // actual MQTT activity after it, even when REST supplies the visible card.
 const current=t=>t>=earliest&&t<=cycle&&now-t<=GAP;
 return Object.keys(frame.devices??{}).some(key=>{
  if(key===TRACKED.home)return false;
  const peer=(privateFrame??frame).devices?.[key];
  if(!powerOceanMqttSource(peer)||peer.estimated||peer.retained)return false;
  // The original single-source Dec 28 history has owner confirmation.
  if(!merged&&socPercent===1&&confirmedOutage28(at))return true;
  const packet=powerOceanTime(peer.updatedAt);
  if(!finite(packet)||packet>cycle||now-packet>GAP)return false;
  if(merged&&(!finite(peer.socPercent)||peer.socPercent<0||peer.socPercent>100))return false;
  if(!peer.socOnly&&validPowerPair(peer)&&current(packet))return true;
  return !conflictingCharge(peer)&&current(powerOceanSocAt(peer));
 });
}
// A late recovery can shorten an outage already projected at Kyiv midnight.
// Explicitly withdraw only completed minutes with no underlying observation.
function withdrawEmptyTail(loc,end,now){
 const stop=Math.floor(now/MIN)*MIN;
 if(end>=stop)return loc;
 const days={...loc.days},withdrawn={...loc.withdrawn};
 for(let t=Math.floor(end/MIN)*MIN;t<stop;t+=MIN){
  const day=dateKey(t),i=t/MIN%1440;
  if(ensureHomeDay(days,withdrawn,day)[i]!=='0')continue;
  const mask=withdrawn[day]??zero;
  withdrawn[day]=mask.slice(0,i)+'1'+mask.slice(i+1);
 }
 return {...loc,days,withdrawn};
}
// A late, inconclusive power measurement can disprove the initial silence
// without establishing either a grid return or a new discharge interval.
function withdrawInterruptedSilence(history,{power,readings,points},now,writeFrom){
 const loc=history.locations.home,periods=loc?.emptyPeriods??[];
 if(!finite(loc?.emptySince)&&!periods.length)return history;
 const cutoff=now-15*MIN;
 // Closed intervals exclude the recovery clock. An open interval includes
 // every accepted measurement, even a zero at the current millisecond.
 const interrupted=(from,to=Infinity)=>{
  if(!finite(from)||from<writeFrom||confirmedOutage28(from))return false;
  if(from+HOME_PAIR_SKEW+HOME_SILENCE<=cutoff)return false;
  const low=points.get(from);
  if(low!==1&&low!==HOME_RESERVE)return false;
  if(low===HOME_RESERVE&&to===Infinity&&!loc.atReserve)return false;
  const protectsStop=value=>!finite(value)||value<=1||value===low;
  // Work backwards to find the first independent contact after both
  // clocks. A paired idle reading can straddle even a very early recovery.
  let last=from,contact=Infinity;
  for(let i=power.length-1;i>=0;i--){
   const row=power[i];
   const [at,gridW,homeW,solarW,batteryW]=row;
   if(at<from-HOME_PAIR_SKEW)break;
   const socAt=storedPowerOceanSocAt(row,now);
   if(at<=from+HOME_PAIR_SKEW&&socAt===from){
    // A measured idle stop never depended on the five-minute wait.
    if(low===HOME_RESERVE&&idleAtHomeReserve(gridW,solarW,
       powerOceanFlow({gridW,homeW,solarW,batteryW}).state))return false;
    last=Math.max(last,at);
    continue;
   }
   if(at<=last||at>=to||at<cutoff)continue;
   // Watts can precede the recovery SOC on the same row. Check the SOC
   // here too because the interval scan excludes the closing timestamp.
   if(socAt!==null&&(socAt<=at||socAt>to||protectsStop(points.get(socAt))))continue;
   const {mode,state,frozen}=readings[i];
   if(!frozen&&mode==='0'&&(state==='unknown'||state==='holding'))contact=at;
  }
  if(contact>=last+HOME_SILENCE)return false;
  // A simultaneous or earlier SOC belongs to the recovery rules.
  // Protect disputed readings and stops that reached an empty battery.
  for(const [at,value] of points){
   if(at<=from||at>=to)continue;
   if(at<=contact||protectsStop(value))return false;
  }
  return true;
 };
 let next=loc;
 if(interrupted(loc.emptySince))
  next={...withdrawEmptyTail(loc,loc.emptySince,now),emptySince:null,atReserve:false};
 for(let i=periods.length-1;i>=0;i--){
  const [from,to]=periods[i];
  if(to<=cutoff)break;
  if(!interrupted(from,to))continue;
  const remaining=next.emptyPeriods.slice();
  remaining.splice(i,1);
  next={...withdrawEmptyTail(next,from,to),emptyPeriods:remaining};
 }
 return next===loc?history:{...history,locations:{...history.locations,home:next}};
}
function resumedAfterReserve({points,samples},from,to,at,now){
 // Require an undisputed 10% observation at the exact start of the stop.
 if(points.get(from)!==HOME_RESERVE)return false;
 // A stop can progress to a fully empty battery without a new period.
 for(const [t,value] of points)
  if(t>from&&t<to&&(value===null||value<=1))return false;
 // The last paired watts can follow the SOC by up to 30 seconds. They
 // belong to the stop itself, even when replayed after a silent interval.
 return !samples.some(row=>row?.[0]===at&&storedPowerOceanSocAt(row,now)===from);
}
// Match ordered power clocks to the original intervals, even after a later
// recovery closed the period. Withdraw only the part actually projected.
function trimHomeDepletion(history,clocks,now,reserve=null){
 const loc=history.locations.home,periods=loc.emptyPeriods??[];
 const mode=reserve?'2':'1';
 const recorded=at=>loc.days?.[dateKey(at)]?.[Math.floor(at/MIN)%1440]===mode;
 let next=loc,i=0;
 for(const at of clocks){
  while(i<periods.length&&periods[i][1]<=at)i++;
  const open=i===periods.length;
  const [from,to]=open?[loc.emptySince,now]:periods[i];
  if(!finite(from))break;
  // A later decision in this minute or a protected bin can veto the reading.
  if(at<=from||!recorded(at))continue;
  if(reserve){
   // Live recovery of an open stop compares both clocks in trackEmptyStations.
   if(open&&(!loc.atReserve||now-at<=GAP))continue;
   if(!resumedAfterReserve(reserve,from,to,at,now))continue;
  }
  if(next===loc)next={...loc,emptyPeriods:[...periods]};
  next=withdrawEmptyTail(next,at,to);
  next.emptyPeriods[i]=[from,at];
  if(open){
   next.emptySince=null;
   next.atReserve=false;
   break;
  }
  i++;
 }
 // An earlier discharge may already have shortened the reserve period.
 // A subsequent corroborated import still separates discharge averages.
 const baseline=history.dischargeWindows?.[TRACKED.home];
 const resetWindow=!reserve&&baseline&&clocks.some(at=>at>=baseline.start&&recorded(at));
 if(next===loc&&!resetWindow)return history;
 const result={...history,locations:{...history.locations,home:next}};
 if(resetWindow){
  result.dischargeWindows={...history.dischargeWindows};
  delete result.dischargeWindows[TRACKED.home];
 }
 return result;
}
// An older SOC can arrive after a newer one has already closed the stop.
// Only shorten a closed projection, never turn a historical SOC into live
// telemetry or a grid observation. Both endpoints need undisputed SOC clocks.
function trimRecoveredHomePeriods(history,rows,now){
 const loc=history.locations.home,periods=loc?.emptyPeriods;
 const cutoff=now-15*MIN;
 if(!rows?.length||!periods?.length||periods.at(-1)[1]<=cutoff)return history;
 // Only the first overlapping stop can start before the replay window.
 // A packed SOC may share a row with watts elsewhere in the same minute.
 const first=periods.find(([,to])=>to>cutoff)[0];
 const relevant=rows.filter(row=>row?.[0]>=cutoff-MIN||Math.abs(row?.[0]-first)<MIN);
 const {points,runs}=powerOceanTimeline(relevant,now);
 const recent=runs.flatMap(run=>run.soc);
 let next=loc;
 for(let i=periods.length-1;i>=0;i--){
  const [from,to]=periods[i];
  if(to<=cutoff)break;
  const low=points.get(from);
  if(low!==0&&low!==1&&low!==HOME_RESERVE)continue;
  // A reserve can end on either a rise or further discharge. Do not
  // cross a disputed charge, another low reading or a change of direction.
  const direction=value=>{
   if(!finite(value)||value<=1)return 0;
   return low===HOME_RESERVE?Math.sign(value-HOME_RESERVE):1;
  };
  // A stop closed on watts may have its SOC on either side of that clock.
  // Use only the pair stored on the closing row. An exact SOC or dispute
  // takes precedence. Same-minute compaction alone cannot establish a pair.
  let recoveryAt=to;
  if(!points.has(to)){
   const row=relevant.find(r=>powerOceanRow(r)&&r[0]===to);
   if(!row||!powerOceanWattRow(row))continue;
   recoveryAt=storedPowerOceanSocAt(row,now);
   if(recoveryAt===null||Math.abs(recoveryAt-to)>30000)continue;
  }
  const recovery=direction(points.get(recoveryAt));
  if(!recovery)continue;
  // Require a second SOC timestamp before the stop ended. It can fall
  // between an earlier paired SOC and the watts. Check the entire interval
  // up to the later clock for a low or a reversal.
  const later=Math.max(to,recoveryAt);
  let end=to,independent=false;
  for(let j=recent.length-1;j>=0;j--){
   const [at,value]=recent[j];
   if(at>=later)continue;
   if(at<=from||at<cutoff||direction(value)!==recovery)break;
   if(at>=to)continue;
   if(at!==recoveryAt)independent=true;
   end=at;
  }
  // If the scan stopped before reaching the paired SOC, it cannot confirm
  // an intervening rise. A duplicate of the pair alone is never sufficient.
  if(!independent||end>recoveryAt)continue;
  if(next===loc)next={...loc,emptyPeriods:[...periods]};
  next=withdrawEmptyTail(next,end,to);
  next.emptyPeriods[i]=[from,end];
 }
 return next===loc?history:{...history,locations:{...history.locations,home:next}};
}
export function trackEmptyStations(history,frame,now,homeSoc=powerOceanDischargeSoc(frame,now),imports=null,homeRows=null,privateFrame=null){
 const changes={};
 for(const location of ['home','solovky']){
  const key=TRACKED[location];
  let loc=history.locations[location]??{};
  const r=frame?.devices?.[key],last=frame?.lastKnown?.[key];
  const home=location==='home',at=Date.parse(r?.updatedAt);
  const fresh=r&&!r.estimated&&!r.retained&&at<=now&&
   (home?r.source!=='official-api'&&!r.socOnly&&now-at<=GAP:now-at<5*MIN);
  const live=home?homeSoc?.live:fresh&&finite(r.socPercent);
  const sample=home?homeSoc:live?r:last;
  const stamp=home?sample?.at:Date.parse(sample?.updatedAt);
  const grid=home&&fresh&&inferSupply(key,r)==='1';
  const direction=home&&fresh&&!r.poPowerStuck?powerOceanFlow(r).state:null;
  let reserve=home&&loc.atReserve===true;
  let since=loc.emptySince,periods=loc.emptyPeriods??[];
  const charging=!home&&fresh&&validPowerPair(r)&&r.inputW-r.outputW>2;
  if(finite(since)){
   const resumed=reserve&&fresh&&(direction==='discharging'||r.operation==='discharging');
   const rise=live&&sample.socPercent>(reserve?HOME_RESERVE:home?1:0);
   const below=reserve&&live&&sample.socPercent>0&&sample.socPercent<HOME_RESERVE;
   // Order observations at full precision, even within a single UTC minute.
   const end=Math.min((charging||grid||resumed)&&at>since?at:Infinity,
                      (rise||below)&&stamp>since?stamp:Infinity);
   if(finite(end)){
    if(home)loc=withdrawEmptyTail(loc,end,now);
    periods=[...periods,[since,home?end:Math.floor(end/MIN)*MIN]].filter(([,b])=>b>now-KEEP);
    since=null;
    reserve=false;
   }else if(reserve&&live&&stamp>since&&sample.socPercent===0){
    reserve=false;
   }else continue;
  }else{
   if(grid||charging||!sample||!finite(stamp)||stamp>now||now-stamp>DAY||
      stamp<=(periods.at(-1)?.[1]??0)||(!live&&!Object.keys(frame?.devices??{}).length))continue;
   const discharged=sample.socPercent===0&&(!home||now-stamp<=GAP);
   const minute=Math.floor(stamp/MIN);
   const threshold=home&&sample.socPercent===HOME_RESERVE;
   const quiet=home&&!fresh&&(threshold||sample.socPercent===1)&&
    silentAfterHomeSoc(sample,loc.coverageAt,now,frame,privateFrame);
   const lost=quiet&&sample.socPercent===1;
   if(!discharged&&!lost&&!threshold)continue;
   const supply=home&&homeSupplyAroundSoc(loc.days,stamp,now);
   if(supply==='supplied')continue;
   if(lost&&!sample.discharging&&!confirmedOutage28(stamp)){
    const before=loc.days?.[dateKey(stamp)]?.slice(Math.max(0,minute%1440-20),minute%1440);
    if(!/[25][02-5]*$/.test(before??''))continue;
   }
   if(threshold){
    if(supply!=='outage')continue;
    const stopped=fresh&&sample.paired&&(!sample.latestPower||sample.latestPower.at<=at)&&
     r.operation==='holding'&&idleAtHomeReserve(r.gridW,r.solarW,direction);
    reserve=stopped||(quiet&&now-stamp<=15*MIN);
    if(!reserve)continue;
   }
   since=home?stamp:minute*MIN;
  }
  changes[location]={...loc,emptySince:since,emptyPeriods:periods,...(home?{atReserve:reserve}:{})};
 }
 // A live SOC rise may precede the first import. Replay may only shorten
 // the resulting period, never move an earlier recovery forward.
 const updated=Object.keys(changes).length?{...history,locations:{...history.locations,...changes}}:history;
 const next=trimRecoveredHomePeriods(updated,homeRows,now);
 if(!imports?.length)return next;
 const trimmed=trimHomeDepletion(next,imports,now);
 // A late import can close a stop during this replay. Check its endpoint
 // before the earlier SOC ages out of the 15-minute window.
 return trimmed.locations.home===next.locations.home?trimmed:trimRecoveredHomePeriods(trimmed,homeRows,now);
}

function correctedMinutes(days,loc,location,now){
 const end=Math.floor(now/MIN)*MIN;
 if(location==='dacha'){
  // The bot bounds the outage outside its window. Inside, preserve DP3 runs
  // and gaps except for one archived import sample. Only project through
  // the screenshot. fill preserves generator and existing manual records.
  const start=Date.parse('2026-12-29T22:00Z'),stop=Date.parse('2026-12-30T06:37Z');
  if(end>start&&now<stop+KEEP){
   const pulse=Date.parse('2026-12-30T01:21Z'),off=Date.parse('2026-12-30T04:57Z');
   days=fill(days,start,Math.min(end,pulse),'5');
   days=fill(days,pulse,Math.min(end,pulse+MIN),'4');
   days=fill(days,off,Math.min(end,stop),'5');
  }
  // Owner withdrew the 20:58 Kyiv test. No independent grid reading for this minute.
  const day='2026-12-28',row=days[day],testMinute=18*60+58;
  if(row?.[testMinute]==='3'){
   days={...days,[day]:row.slice(0,testMinute)+'0'+row.slice(testMinute+1)};
  }
  return end>gen28&&now<gen28+KEEP?fill(days,gen28,Math.min(end,gen28+60*MIN),'3',true):days;
 }
 if(location!=='home'&&location!=='solovky')return days;
 for(const [from,to] of [...(loc.emptyPeriods??[]),[loc.emptySince,end]]){
  if(finite(from)&&to>now-KEEP)days=fill(days,Math.max(from,end-KEEP),Math.min(to,end),'2');
 }
 if(end>incident28&&now<confirmedUntil+KEEP){
  const key=dateKey(incident28),row=days[key]??zero;
  const a=incident28/MIN%1440,b=Math.min(end,confirmedUntil)/MIN%1440;
  days={...days,[key]:row.slice(0,a)+row.slice(a,b).replace(/[014]/g,'5')+row.slice(b)};
 }
 return days;
}

// One private baseline per station. Keep samples out of the public minute archive.
function exhaustedWindow(history,key,w){
 const empty=depletionMinute(history,key);
 return finite(empty)&&w.at>=empty&&Math.floor(w.at/MIN)===Math.floor(empty/MIN)&&
  (w.last<=1||key===TRACKED.home&&history.locations.home.atReserve&&w.last===HOME_RESERVE);
}
function depletionMinute(history,key){
 const location=key.split(':')[0];
 return TRACKED[location]===key?history.locations?.[location]?.emptySince:null;
}
export function dischargeWindows(history,frame,now,homeSoc=powerOceanDischargeSoc(frame,now)){
 const windows={...history.dischargeWindows};
 const modes={};
 for(const [location,key] of Object.entries(TRACKED)){
  const main=frame?.devices?.[key],stamp=Date.parse(main?.updatedAt);
  if(!finite(stamp)||stamp>now||now-stamp>(key===TRACKED.home?GAP:5*MIN))continue;
  modes[location]=inferSupply(key,main,history.locations?.[location],stamp,now);
  // A returning grid ends this outage even for stations missing from this frame.
  if(modes[location]==='1'){
   for(const id of Object.keys(windows)){
    if(id.startsWith(location+':')&&windows[id].at<=stamp)delete windows[id];
   }
  }
 }
 const readings=Object.entries(frame?.devices??{});
 if(homeSoc?.live&&!frame?.devices?.[TRACKED.home])readings.push([TRACKED.home,homeSoc]);
 for(const [key,r] of readings){
  const location=key.split(':')[0],prev=windows[key],home=key===TRACKED.home;
  if(home&&!homeSoc?.live)continue;
  const powerAt=Date.parse(r.updatedAt);
  const at=home?homeSoc.at:powerAt,soc=home?homeSoc.socPercent:r.socPercent;
  if(location==='dacha'&&finite(history.generatorSince)){delete windows[key];continue;}
  if(!finite(at)||at>now||now-at>5*MIN||r.estimated||r.retained||!finite(soc)||
     soc<0||soc>100||at<=(prev?.at??0))continue;
  // A new charge observation cannot make an old grid return current.
  const currentPower=!home||!r.socOnly&&r.source!=='official-api'&&
   powerAt<=now&&now-powerAt<=GAP&&powerAt>=(prev?.at??0);
  const supply=modes[location];
  const charging=r.operation==='charging'&&!r.poPowerStuck;
  if((currentPower&&(charging||supply==='1'))||(prev&&soc>prev.last+1)){
   delete windows[key];continue;
  }
  // Stop the elapsed-time clock at the last real sample, including repeated zeroes.
  if(prev&&exhaustedWindow(history,key,prev))continue;
  const draining=r.operation==='discharging'||(validPowerPair(r)&&r.outputW-r.inputW>2);
  if(!prev||at-prev.at>15*MIN){
   if(currentPower&&(!home||homeSoc.paired)&&(supply==='2'||draining))windows[key]={start:at,initial:soc,last:soc,at};
   else delete windows[key];
  }else windows[key]={...prev,at,last:soc};
 }
 if(finite(history.generatorSince))for(const k in windows)if(k.startsWith('dacha:'))delete windows[k];
 return {...history,dischargeWindows:windows};
}
export function meanDischarge(history,now){
 const averages={};
 for(const [key,w] of Object.entries(history.dischargeWindows??{})){
  const hours=(w.at-w.start)/3600000;
  const exhausted=exhaustedWindow(history,key,w);
  if(key.startsWith('dacha:')&&finite(history.generatorSince))continue;
  const ttl=key===TRACKED.home?GAP:5*MIN;
  if(hours>6&&w.at<=now&&(now-w.at<=ttl||exhausted)&&w.initial>=w.last)
   averages[key]=(w.initial-w.last)/hours;
 }
 return averages;
}

export function publicActual(prior,now,days=3){
 const p=prior??emptyActual(),first=dateKey(now-(days-1)*DAY),locations={};
 for(const location of Object.keys(TRACKED)){
  const loc=p.locations[location]??{};
  let values=correctedMinutes(loc.days??{},loc,location,now);
  if(location==='dacha'&&finite(p.generatorSince)){
   values=fill(values,Math.max(Math.floor(p.generatorSince/MIN)*MIN,Math.floor((now-KEEP)/MIN)*MIN),Math.ceil(now/MIN)*MIN,'3',true);
  }
  locations[location]={...(days<=3&&location==='home'&&loc.atReserve&&finite(loc.emptySince)?{atReserve:true}:{}),...(finite(loc.emptySince)?{emptySince:Math.floor(loc.emptySince/MIN)*MIN}:{}),days:Object.fromEntries(Object.entries(values).filter(([k])=>k>=first)),lastAt:loc.lastAt??null,coverageAt:loc.coverageAt??null,...(loc.coverage?{coverage:Object.fromEntries(Object.entries(loc.coverage).filter(([k])=>k>=first))}:{})};
 }
 if(days>3&&p.locations.home?.withdrawn){
  // A projected depletion interval cannot validate an old unpaired mask.
  const home=p.locations.home;
  locations.home.withdrawn=Object.fromEntries(Object.entries(home.withdrawn)
   .filter(([k,v])=>k>=first&&home.days?.[k]!==undefined&&v.includes('1')));
 }
 const result={version:1,generatorSince:p.generatorSince??null,locations};
 if(days<=3){
  const averages=meanDischarge(p,now);
  if(Object.keys(averages).length)result.dischargeRates=averages;
 }
 if(days>3){
  const trace=p.locations.dacha?.dp3Trace;
  result.dp3ContactGaps24h=dp3ContactGaps(trace,locations.dacha,now);
  result.dp3ShortTransitions24h=dp3ShortGaps(trace,locations.dacha,now,false);
  result.dp3ShortSameState24h=dp3ShortGaps(trace,locations.dacha,now,true);
  const intervals=delta2Intervals(p.locations.solovky?.d2Hours,now);
  if(intervals)result.delta2Intervals=intervals;
 }
 return result;
}
export function authorizedActual(token,header){
 if(typeof token!=='string'||! /^[a-f0-9]{64}$/i.test(token)||typeof header!=='string'||!/^Bearer [a-f0-9]{64}$/i.test(header))return false;
 const given=header.slice(7);let diff=0;
 for(let i=0;i<64;i++)diff|=token.charCodeAt(i)^given.charCodeAt(i);
 return diff===0;
}
