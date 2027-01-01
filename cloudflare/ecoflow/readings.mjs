import {powerOceanFlow,powerOceanSocAt,powerOceanObservationAt,powerOceanMqttSource,conflictingCharge} from './actual.mjs';
import {ApiError,validNumber,emptyFrame,OFFICIAL_AGE} from './provider.mjs';
const PRIVATE_URL='https://nashe-svitlo-private.ssolovko.workers.dev/snapshot';
const STATIONS=['dacha:dp3','dacha:d2','dacha:d3p','dacha:r3pw','home:po','solovky:d2','solovky:r2','naumenky:d2'];
const OFFICIAL_KEYS=['dacha:dp3','dacha:d2','solovky:d2','naumenky:d2'];
const PRIVATE_AGE=240000,POWER_OCEAN_HISTORY_AGE=24*3600000;
const COMPLETE=r=>r&&Number.isFinite(r.socPercent)&&Number.isFinite(r.inputW)&&Number.isFinite(r.outputW);
const trustedPowerOceanCharge=r=>powerOceanMqttSource(r)&&r.estimated!==true&&r.retained!==true&&!conflictingCharge(r);
// Resolve disputes before a power row and lastKnown collapse into one
// timestamp in history. Compare SOC clocks, never the enclosing watt clocks.
function disputedPowerOceanClocks(home,last,now,latestAt){
 const values=new Map(),disputed=new Set();
 if(!trustedPowerOceanCharge(home)||!trustedPowerOceanCharge(last))return disputed;
 for(const row of [home,last]){
  const sample=row.socObservation;
  for(const [at,value] of [[powerOceanSocAt(row),row.socPercent],[powerOceanObservationAt(sample),sample?.socPercent]]){
   if(!Number.isFinite(at)||at>latestAt||now-at>POWER_OCEAN_HISTORY_AGE||!validNumber(value,'socPercent'))continue;
   if(values.has(at)&&values.get(at)!==value)disputed.add(at);
   values.set(at,value);
  }
 }
 return disputed;
}
export function powerOceanInputs(frame,now=Date.now()){
 const home=frame?.devices?.['home:po'],last=frame?.lastKnown?.['home:po'];
 // A retry cannot validate a reading made after this snapshot. Legacy
 // frames without a collection clock still use the gateway's age checks.
 const emitted=typeof frame?.emittedAt==='string'?Date.parse(frame.emittedAt):NaN;
 const latestAt=Number.isFinite(emitted)?Math.min(now,emitted):now;
 const disputed=disputedPowerOceanClocks(home,last,now,latestAt);
 const rejectSoc=at=>at>latestAt||disputed.has(at);
 const clean=row=>{
  if(!row)return row;
  const futurePacket=Date.parse(row.updatedAt)>latestAt;
  const dropObservation=rejectSoc(powerOceanObservationAt(row.socObservation));
  // Dropping a separate observation must not retime a copied SOC to the watts.
  const dropCharge=rejectSoc(powerOceanSocAt(row))||(dropObservation&&row.socUpdatedAt===undefined);
  if(!futurePacket&&!dropObservation&&!dropCharge)return row;
  const result={...row};
  // Keep independently timed charge available even if the watts are invalid.
  if(futurePacket)result.updatedAt=null;
  if(dropObservation)result.socObservation=null;
  if(dropCharge)result.socPercent=null;
  return result;
 };
 return {home:clean(home),last:clean(last),disputedAt:Math.max(...disputed)};
}
// Replay needs both explicit SOC clocks. Keep identical observations once,
// newest first, without borrowing the timestamp of the enclosing watts.
export function powerOceanSocObservations(raw,now=Date.now(),maxAge=PRIVATE_AGE){
 if(!trustedPowerOceanCharge(raw))return [];
 const valid=new Map();
 for(const r of [raw.socObservation,raw.socUpdatedAt?{updatedAt:raw.socUpdatedAt,socPercent:raw.socPercent}:null]){
  const at=powerOceanObservationAt(r);
  if(!Number.isFinite(at)||at>now||now-at>maxAge||!validNumber(r.socPercent,'socPercent'))continue;
  if(valid.has(at)&&valid.get(at)!==r.socPercent)return [];
  valid.set(at,r.socPercent);
 }
 return [...valid].sort(([a],[b])=>b-a).map(([at,socPercent])=>({
  socPercent,updatedAt:new Date(at).toISOString(),source:'private-mqtt',socOnly:true
 }));
}
export function independentPowerOceanSoc(raw,now,maxAge){
 return powerOceanSocObservations(raw,now,maxAge)[0]??null;
}
export function powerOceanComplete(reading,cached,now=Date.now()){
 if(!reading||reading.estimated===true||!Number.isFinite(reading.inputW)||!Number.isFinite(reading.outputW))return false;
 const at=Date.parse(reading.updatedAt??'');
 if(!Number.isFinite(at)||at>now||now-at>PRIVATE_AGE)return false;
 const socAt=powerOceanSocAt(reading);
 if(Number.isFinite(reading.socPercent)&&Number.isFinite(socAt)&&socAt<=now&&now-socAt<=PRIVATE_AGE)return true;
 const stamp=powerOceanSocAt(cached);
 return Boolean(cached&&cached.estimated!==true&&validNumber(cached.socPercent,'socPercent')&&Number.isFinite(stamp)&&stamp<=now&&now-stamp<=PRIVATE_AGE);
}
function safeReading(raw,source,now,key,maxAge=null){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||raw.estimated===true)return null;
 if(key==='home:po'&&(source!=='private-mqtt'||!powerOceanMqttSource(raw)))return null;
 const retained=raw.retained===true;
 if(raw.socOnly===true)raw={socPercent:raw.socPercent,updatedAt:raw.updatedAt,socUpdatedAt:raw.socUpdatedAt,socChoice:raw.socChoice,socObservation:raw.socObservation};
 const at=Date.parse(raw.updatedAt),age=maxAge??(source==='private-mqtt'?PRIVATE_AGE:OFFICIAL_AGE);
 if(!Number.isFinite(at)||at>now||now-at>age||(key!=='home:po'&&!validNumber(raw.socPercent,'socPercent')))return null;
 const r={socPercent:validNumber(raw.socPercent,'socPercent')?raw.socPercent:null,updatedAt:new Date(at).toISOString(),source};
 if(retained)r.retained=true;
 for(const k of ['inputW','outputW','runtimeMinutes','chargeMinutes'])if(validNumber(raw[k],k))r[k]=raw[k];
 if(key==='home:po'){
  // Preserve the semantics of grid import and house consumption; no invented battery watts.
  if(typeof raw.gridW==='number'&&Number.isFinite(raw.gridW)&&Math.abs(raw.gridW)<=30000){r.gridW=raw.gridW;r.inputW=Math.max(0,raw.gridW);}
  if(typeof raw.homeW==='number'&&Number.isFinite(raw.homeW)&&raw.homeW>=0&&raw.homeW<=30000)r.outputW=raw.homeW;
 }
 const i=r.inputW,o=r.outputW;
 r.operation=Number.isFinite(i)&&Number.isFinite(o)?(i-o>2?'charging':o-i>2?'discharging':'holding'):'unknown';
 if(key==='home:po'){
   if(typeof raw.batteryW==='number'&&Number.isFinite(raw.batteryW)&&Math.abs(raw.batteryW)<=30000)r.batteryW=raw.batteryW;
   if(typeof raw.solarW==='number'&&Number.isFinite(raw.solarW)&&raw.solarW>=0&&raw.solarW<=30000)r.solarW=raw.solarW;
   if(conflictingCharge(raw))r.socPercent=null;
   const socAt=powerOceanSocAt(raw);
   if(Number.isFinite(socAt)&&socAt<=now&&now-socAt<=age&&Math.abs(socAt-at)<=30000&&r.socPercent!==null)r.socUpdatedAt=new Date(socAt).toISOString();
   else r.socPercent=null;
   r.operation=powerOceanFlow(r).state;
   if(r.socPercent===null&&r.operation==='unknown')return null;
 }
 return r;
}
// Historical cache is intentionally separate from live devices and their short TTL.
// Persist in the existing DO state write; never change the sample timestamp.
export function retainPowerOcean(prior,mqtt,now=Date.now()){
 const previous=powerOceanInputs(prior?.privateFrame,now),current=powerOceanInputs(mqtt,now);
 // A disputed latest charge cannot make an older cached value current again.
 let best=null,bestAt=Math.max(previous.disputedAt,current.disputedAt),disputed=false;
 // Only raw device samples have known power provenance. Legacy merged
 // frames and caches may have inherited lastKnown watts before v28.
 const chargeOnly=r=>r?{...r,socOnly:true}:null;
 const candidates=[chargeOnly(prior?.cachedPowerOcean),chargeOnly(previous.last),
  previous.home,chargeOnly(prior?.frame?.devices?.['home:po']),
  chargeOnly(current.last),current.home,independentPowerOceanSoc(previous.home,now),
  independentPowerOceanSoc(current.home,now),independentPowerOceanSoc(current.last,now)];
 for(const raw of candidates){
  if(raw?.estimated===true||raw?.retained===true)continue;
  let r=safeReading(raw,'private-mqtt',now,'home:po',POWER_OCEAN_HISTORY_AGE);
  if(!r||!Number.isFinite(r.socPercent))continue;
  const socAt=powerOceanSocAt(r);
  if(!Number.isFinite(socAt)||socAt>now||now-socAt>POWER_OCEAN_HISTORY_AGE)continue;
  // The cache is keyed by the SOC observation, not by a newer power sample.
  // Never attach watts measured at a different timestamp to an SOC-only record.
  if(socAt!==Date.parse(r.updatedAt)||raw.socOnly===true)
   r={socPercent:r.socPercent,updatedAt:new Date(socAt).toISOString(),source:'private-mqtt',socOnly:true};
  if(socAt>bestAt){best=r;bestAt=socAt;disputed=false;}
  else if(best&&socAt===bestAt){
   if(r.socPercent!==best.socPercent)disputed=true;
   else if(best.socOnly)best=r;
  }
 }
 return disputed?null:best;
}
// RIVER 2 can send a SOC-only update after a complete packet. Retain the
// preceding coherent sample within its ORIGINAL TTL, without mixing fields
// or copying a newer timestamp. Never conceal a genuinely new power sample.
export function river2CoherentReading(current,prior,now=Date.now()){
 const p=safeReading(prior,'private-mqtt',now,'solovky:r2');
 if(!current||current.estimated===true||current.source!=='private-mqtt'||prior?.source!=='private-mqtt'||!COMPLETE(p))return current;
 // An older frame can arrive after a newer complete one. Never regress the clock.
 if(Date.parse(current.updatedAt)<Date.parse(p.updatedAt))return {...p,retained:true};
 if(COMPLETE(current)||
    Number.isFinite(current.inputW)||Number.isFinite(current.outputW)||
    Math.abs(current.socPercent-p.socPercent)>1)return current;
 // Preserve the newer independent charge for clients still open when watts expire.
 // Only the original coherent sample is used for energy and runtime calculations.
 const result={...p,retained:true};
 const observation=safeReading(current,'private-mqtt',now,'solovky:r2');
 if(observation&&Date.parse(observation.updatedAt)>Date.parse(p.updatedAt))
  result.socObservation={socPercent:observation.socPercent,updatedAt:observation.updatedAt};
 return result;
}
// Router: a SOC-only packet may arrive between full MQTT measurements.
// Preserve only an original coherent sample, with its own clock and TTL.
export function routerCoherentReading(current,prior,now=Date.now()){
 const key='dacha:d2';
 const old=safeReading(prior,'private-mqtt',now,key);
 const fresh=safeReading(current,'private-mqtt',now,key);
 if(current?.source!=='private-mqtt'||prior?.source!=='private-mqtt'||!fresh||
    !COMPLETE(old)||current.retained===true||COMPLETE(fresh)||
    Number.isFinite(fresh.inputW)||Number.isFinite(fresh.outputW)||
    Math.abs(fresh.socPercent-old.socPercent)>1||
    Date.parse(fresh.updatedAt)<Date.parse(old.updatedAt)||
    (fresh.updatedAt===old.updatedAt&&fresh.socPercent!==old.socPercent))return current;
 const result={...old,retained:true};
 if(Date.parse(fresh.updatedAt)>Date.parse(old.updatedAt))
   result.socObservation={socPercent:fresh.socPercent,updatedAt:fresh.updatedAt};
 return result;
}
// Only the derived direction and observation clock leave the private window.
// MQTT retries cannot turn one sample into a stable charge trend.
export function routerWindow(previous=[],frame,now){
 const cycle=Date.parse(frame.mqttCollectionAt),key='dacha:d2';
 const samples=previous.filter(x=>x.at<=now&&now-x.at<=3*PRIVATE_AGE);
 if(!Number.isFinite(cycle)||cycle>now||cycle<now-PRIVATE_AGE)return samples;
 const row=frame.devices[key],last=samples.at(-1);
 const latest=[row?.source==='private-mqtt'&&!row.retained?row:null,
   row?.retained?row.socObservation:null,frame.lastKnown?.[key]]
  .filter(r=>r&&!r.estimated&&!r.retained&&validNumber(r.socPercent,'socPercent'))
  .map(r=>({cycle,at:Date.parse(r.updatedAt),soc:r.socPercent}))
  .filter(x=>x.at<=now&&now-x.at<=PRIVATE_AGE).sort((a,b)=>b.at-a.at);
 const x=latest[0];
 if(!x)return samples;
 if(latest.some(y=>y.at===x.at&&y.soc!==x.soc)||last&&x.at===last.at&&x.soc!==last.soc)return [];
 if(last&&(cycle<=last.cycle||x.at<=last.at))return samples;
 if(!last||x.at-last.at>PRIVATE_AGE)return [x];
 return [...samples,x].slice(-3);
}
export function routerDirection(samples,now){
 const [a,b,c]=samples,x=c??b;
 if(!x||x.at>now||now-x.at>PRIVATE_AGE||x.at-a.at<60000)return null;
 const delta=x.soc-(c?b:a).soc;
 if(Math.abs(delta)>=0.5)return delta>0?'charging':'discharging';
 return c&&x.at-a.at>=120000&&Math.max(a.soc,b.soc,c.soc)-Math.min(a.soc,b.soc,c.soc)<0.5?'holding':null;
}

export function mergeSources(privateFrame,officialFrame,now=Date.now()){
 const frame=emptyFrame();frame.emittedAt=new Date(now).toISOString();frame.mqttEnabled=true;
 const {home,last}=powerOceanInputs(privateFrame,now);
 const scheduled=Date.parse(privateFrame?.nextCollectionAt??''),collected=Date.parse(privateFrame?.emittedAt??'');
 if(Number.isFinite(scheduled)&&scheduled>=now-360000&&scheduled<=now+180000)frame.nextCollectionAt=new Date(scheduled).toISOString();
 if(Number.isFinite(collected)&&collected<=now&&collected>=now-360000)frame.mqttCollectionAt=new Date(collected).toISOString();
 if(privateFrame?.lastKnown&&typeof privateFrame.lastKnown==='object'&&Number.isFinite(collected)&&collected<=now&&now-collected<=360000){
  frame.lastKnown={};
  for(const key of STATIONS){
   const r=key==='home:po'?last:privateFrame.lastKnown[key],at=Date.parse(r?.updatedAt??'');
   const socAt=key==='home:po'?powerOceanSocAt(r):at;
   if(key==='home:po'&&(!powerOceanMqttSource(r)||r.retained===true||!Number.isFinite(socAt)||socAt>now||now-socAt>POWER_OCEAN_HISTORY_AGE))continue;
   if(!r?.estimated&&!conflictingCharge(r)&&validNumber(r?.socPercent,'socPercent')&&typeof r.discharging==='boolean'&&Number.isFinite(at)&&at<=now&&now-at<=86400000)
    frame.lastKnown[key]={socPercent:r.socPercent,updatedAt:new Date(socAt).toISOString(),discharging:r.discharging};
  }
 }
 for(const key of STATIONS){
  const p=safeReading(key==='home:po'?home:privateFrame?.devices?.[key],'private-mqtt',now,key);
  const o=safeReading(officialFrame?.devices?.[key],'official-api',now,key);
  // Prefer one coherent MQTT measurement; use an entire official reading only if
  // MQTT is missing or incomplete and official has the required fields.
  const history=frame.lastKnown?.[key];
  const official=history&&o&&Date.parse(o.updatedAt)<Date.parse(history.updatedAt)?null:o;
  const value=COMPLETE(p)?p:COMPLETE(official)?official:p??official;
  if(value){frame.devices[key]=value;frame.availability[key]='readable';}
  else frame.availability[key]=OFFICIAL_KEYS.includes(key)?(officialFrame?.availability?.[key]??'unavailable'):'unavailable';
 }
 frame.connection=Object.keys(frame.devices).length?'ok':'unavailable';
 return frame;
}
async function privateSnapshot(env){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
 try{
  const res=await fetch(PRIVATE_URL,{method:'GET',headers:{Authorization:'Bearer '+env.PRIVATE_MQTT_TOKEN},redirect:'manual',signal:controller.signal});
  if(!res.ok)throw new ApiError('private_http_'+res.status);
  const frame=await res.json();
  if(frame?.version!==1||frame.mode!=='private-mqtt'||!frame.devices||typeof frame.devices!=='object'||Array.isArray(frame.devices))throw new ApiError('private_invalid_data');
  return frame;
 }catch(e){throw e instanceof ApiError?e:new ApiError('private_unavailable');}
 finally{clearTimeout(timer);}
}

export {STATIONS,OFFICIAL_KEYS,PRIVATE_AGE,POWER_OCEAN_HISTORY_AGE,COMPLETE,safeReading,privateSnapshot};
