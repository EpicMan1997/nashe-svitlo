// Inferred supply history, not a voltage sensor. UTC minute bins: 0 unknown,
// 1 supplied, 2 battery-backed outage, 3 generator exclusion, 4/5 owner-confirmed supplied/outage.
// Holding and charging both imply supply when measured input supports that inference.
// No historical inference from cached repeats, zero-flow samples or data gaps.
export const SUPPLY_INFERENCE_VERSION=2;
export const TRACKED={dacha:'dacha:dp3',home:'home:po',solovky:'solovky:d2'};
const MIN=60000,DAY=1440*MIN,CONFIRM=5*MIN,GAP=4*MIN,KEEP=8*DAY;
const finite=v=>typeof v==='number'&&Number.isFinite(v);
const zero='0'.repeat(1440);
const dateKey=t=>new Date(t).toISOString().slice(0,10);
export function inferSupply(key,r){
 if(!r||r.estimated===true)return null;
 if(key==='home:po'){
  if(!finite(r.gridW))return null;
  if(Math.abs(r.gridW)>=25)return '1';
  // A small real grid import still counts when the battery is holding or charging.
  if(r.gridW>2&&finite(r.batteryW)&&r.batteryW>=-2)return '1';
  if(Math.abs(r.gridW)<=10&&finite(r.batteryW)&&r.batteryW<=-30&&
     finite(r.homeW)&&r.homeW>=30&&finite(r.solarW)&&r.solarW<=10)return '2';
  return null;
 }
 const i=r.inputW,o=r.outputW;
 if(!finite(i)||!finite(o)||i<0||o<0)return null;
 if(i<=10&&o-i>=50)return '2';
 if(i>=30&&i-o>=-10)return '1';
 // Count small positive inputs with a non-discharging balance as supplied.
 // DP3 uses the same trusted, timestamp-matched hysteresis state as the card.
 const holdingOrCharging=key==='dacha:dp3'&&r.flowVersion===1
   ?['holding','charging'].includes(r.operation):i-o>=-2;
 if(i>2&&holdingOrCharging)return '1';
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
function reset(p,now){return {...p,lastAt:Math.max(p?.lastAt??0,now),mode:null,runStart:null,confirmed:false};}
export function observeSupply(p,raw,key,now,excluded=false){
 p=p??{};
 const at=Date.parse(raw?.updatedAt??'');
 const maxAge=raw?.source==='official-api'?150000:GAP;
 if(!finite(at)||at>now||now-at>maxAge||at<=(p.lastAt??0))return p;
 const mode=excluded?null:inferSupply(key,raw);
 const same=mode!==null&&mode===p.mode&&at-p.lastAt<=GAP&&finite(p.runStart);
 const runStart=mode===null?null:same?p.runStart:at;
 const confirmed=mode!==null&&at-runStart>=CONFIRM;
 let days=prune(p.days,now);
 if(confirmed){
  const from=same&&p.confirmed?p.lastAt:runStart;
  days=fill(days,(same&&p.confirmed?Math.floor(from/MIN):Math.ceil(from/MIN))*MIN,Math.floor(at/MIN)*MIN,mode);
 }
 return {...p,lastAt:at,mode,runStart,confirmed,days};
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
 return {...p,generatorSince:action.action==='stop'?null:since,locations:{...p.locations,dacha:{...reset(loc,now),days}}};
}
export function publicActual(prior,now,days=3){
 const p=prior??emptyActual(),first=dateKey(now-(days-1)*DAY),locations={};
 for(const location of Object.keys(TRACKED)){
  const loc=p.locations[location]??{};
  let values=loc.days??{};
  if(location==='dacha'&&finite(p.generatorSince)){
   values=fill(values,Math.max(Math.floor(p.generatorSince/MIN)*MIN,Math.floor((now-KEEP)/MIN)*MIN),Math.ceil(now/MIN)*MIN,'3',true);
  }
  locations[location]={days:Object.fromEntries(Object.entries(values).filter(([k])=>k>=first)),lastAt:loc.lastAt??null};
 }
 return {version:1,generatorSince:p.generatorSince??null,locations};
}
export function authorizedActual(token,header){
 if(typeof token!=='string'||! /^[a-f0-9]{64}$/i.test(token)||typeof header!=='string'||!/^Bearer [a-f0-9]{64}$/i.test(header))return false;
 const given=header.slice(7);let diff=0;
 for(let i=0;i<64;i++)diff|=token.charCodeAt(i)^given.charCodeAt(i);
 return diff===0;
}
