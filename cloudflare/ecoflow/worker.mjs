import {SUPPLY_INFERENCE_VERSION,TRACKED,emptyActual,updateActual,publicActual,generatorAction,authorizedActual,recoverDec5,recoverFullDec5,recoverFullDec5Gap,recoverDec5Evening,recoverHomeDec7,recoverHomeChargingDec7,recoverHomeDec7Points,powerOceanFlow,replayPowerOcean,recoverDachaDec8Limit,mergePowerOceanSamples,recoverHomeDec8Bot,calibrateHomeDec8,classifyPowerOceanSamples,recoverHomeDec11Bot,PO_EVIDENCE_VERSION} from './actual.mjs';
// Read-only, on-demand EcoFlow REST collector. Never returns credentials, serials or raw quotas.
const SITE_ORIGIN = 'https://epicman1997.github.io';
const API = 'https://api-e.ecoflow.com';
const LIST = '/iot-open/sign/device/list', QUOTA = '/iot-open/sign/device/quota/all';
const BINDINGS = Object.freeze({
  "dacha:d2": "aa358ffa99bc686ecd078e4e811065adf0803526dd13e66dad24f9004eeddf30",
  "solovky:d2": "d24c12954582cbdf8ccb5620662ea2967a0c7be83b0d2cd0364ec4d8adebfe16",
  "naumenky:d2": "0bef920a44996b365ef81e3d6bd38c7c4e37a2e089e8abf41a6af218222d4013"
});
const MIN_MS = 60000; // Start conservatively; shorten only after checking upstream limits.
const MAX_MS = 15*60000;
const FIELDS = {
  dp3: {socPercent:['cmsBattSoc'],inputW:['powInSumW'],outputW:['powOutSumW'],runtimeMinutes:['cmsDsgRemTime'],chargeMinutes:['cmsChgRemTime']},
  d2: {socPercent:['pd.soc'],inputW:['pd.wattsInSum'],outputW:['pd.wattsOutSum'],runtimeMinutes:['pd.remainTime','bms_emsStatus.dsgRemainTime'],chargeMinutes:['bms_emsStatus.chgRemainTime']}
};
const RANGES={socPercent:[0,100],inputW:[0,20000],outputW:[0,20000],runtimeMinutes:[1,10080],chargeMinutes:[1,5938]};
const encoder=new TextEncoder();
async function hmac(secret,message) {
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const bytes=new Uint8Array(await crypto.subtle.sign('HMAC',key,encoder.encode(message)));
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}
export async function signedHeaders(access,secret,query={},nonce=String(100000+crypto.getRandomValues(new Uint32Array(1))[0]%900000),timestamp=String(Date.now())) {
  const headers={accessKey:access,nonce,timestamp};
  const canonical=o=>Object.keys(o).sort().map(k=>k+'='+o[k]).join('&');
  const sign=await hmac(secret,[canonical(query),canonical(headers)].filter(Boolean).join('&'));
  return {...headers,sign};
}
class ApiError extends Error {
  constructor(kind){super(kind);this.kind=kind;}
}
export async function requestApi(env,path,query={}) {
  if(![LIST,QUOTA].includes(path))throw new ApiError('invalid_endpoint');
  const url=new URL(API+path);
  for(const [k,v] of Object.entries(query))url.searchParams.set(k,v);
  let headers;
  try {headers=await signedHeaders(env.ECOFLOW_ACCESS_KEY.trim(),env.ECOFLOW_SECRET_KEY.trim(),query);}
  catch {throw new ApiError('signing_error');}
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),15000);
  try {
    let res;
    // Workers does not implement redirect:'error'. Manual mode avoids forwarding
    // signed credentials to any redirect destination, including a different host.
    try {res=await fetch(url,{method:'GET',headers,signal:controller.signal,redirect:'manual'});}
    catch {throw new ApiError(controller.signal.aborted?'timeout':'network');}
    if(res.status>=300&&res.status<400)throw new ApiError('unexpected_redirect');
    if(res.status===429)throw new ApiError('rate_limited');
    if(!res.ok)throw new ApiError('http_'+res.status);
    let raw;
    try {raw=await res.json();}catch{throw new ApiError(controller.signal.aborted?'timeout':'invalid_data');}
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new ApiError('invalid_data');
    const code=String(raw.code??'0');
    if(!['0','200'].includes(code))throw new ApiError(/^\d{1,7}$/.test(code)?'api_code_'+code:'api_error');
    return raw.data;
  } finally {clearTimeout(timer);}
}
function nestedGet(raw,path) {
  if(raw&&Object.hasOwn(raw,path))return raw[path];
  return path.split('.').reduce((v,k)=>v&&typeof v==='object'&&Object.hasOwn(v,k)?v[k]:undefined,raw);
}
function validNumber(value,field){
  const [lo,hi]=RANGES[field];return typeof value==='number'&&Number.isFinite(value)&&value>=lo&&value<=hi;
}
export function normalize(raw,kind,stamp) {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const blob=raw.params&&typeof raw.params==='object'?raw.params:raw.data&&typeof raw.data==='object'?(raw.data.params??raw.data):raw;
  const reading={updatedAt:stamp};
  for(const [field,paths] of Object.entries(FIELDS[kind])) {
    for(const path of paths){const val=nestedGet(blob,path);if(validNumber(val,field)){reading[field]=field==='socPercent'?Math.round(val*10)/10:val;break;}}
  }
  if(!Object.hasOwn(reading,'socPercent'))return null;
  const i=reading.inputW,o=reading.outputW;
  reading.operation=i===0&&o===0?'holding':i>0&&o===0?'charging':i===0&&o>0?'discharging':'unknown';
  return reading;
}
function model(d) {
  for(const v of [d.productName,d.productType,d.deviceName,d.name]){
    if(typeof v!=='string')continue;
    const s=v.toUpperCase().replace(/[-_]/g,' ').replace(/\s+/g,' ');
    if(s.includes('DELTA PRO 3'))return 'dp3';
    if(s.includes('DELTA 2 MAX'))return null;
    if(s.includes('DELTA 2'))return 'd2';
    if(/DELTA 3|RIVER|POWER ?OCEAN/.test(s))return null;
  }
  return null;
}
function extractDevices(data){
  if(Array.isArray(data))return data;
  for(const k of ['list','devices','deviceList','items'])if(Array.isArray(data?.[k]))return data[k];
  throw new ApiError('invalid_data');
}
function emptyFrame(){return {version:1,emittedAt:new Date().toISOString(),mode:'worker-poll',devices:{},availability:{
  'dacha:dp3':'not_listed','dacha:dp3eb':'unavailable','dacha:d3p':'unsupported','dacha:d2':'not_listed','dacha:r3pw':'unsupported',
  'home:po':'unsupported','solovky:d2':'not_listed','solovky:d2eb':'unavailable','solovky:r2':'unsupported','naumenky:d2':'not_listed'},unassigned:[],connection:'ok'};}
async function collect(env){
  if(!env.ECOFLOW_ACCESS_KEY||!env.ECOFLOW_SECRET_KEY)throw new ApiError('missing_secrets');
  const frame=emptyFrame();
  const list=extractDevices(await requestApi(env,LIST)).filter(d=>d&&typeof d==='object'&&typeof d.sn==='string'&&d.sn);
  const dp3Count=list.filter(d=>model(d)==='dp3').length;
  const mapped=new Map(),duplicates=new Set();
  for(const d of list){
    const kind=model(d);
    let key=null;
    if(kind==='dp3'&&dp3Count===1)key='dacha:dp3';
    if(kind==='d2'){
      const fp=await hmac(env.ECOFLOW_SECRET_KEY.trim(),'nashe-svitlo/ecoflow-device-key/v1:'+d.sn);
      key=Object.keys(BINDINGS).find(k=>BINDINGS[k]===fp);
    }
    if(!key)continue;
    if(mapped.has(key)){duplicates.add(key);continue;}
    mapped.set(key,{serial:d.sn,kind});
  }
  let problem=null;
  for(const [key,{serial,kind}] of mapped){
    if(duplicates.has(key)){frame.availability[key]='invalid_data';continue;}
    try{
      const quota=await requestApi(env,QUOTA,{sn:serial});
      const reading=normalize(quota,kind,new Date().toISOString());
      if(!reading){frame.availability[key]='invalid_data';problem=problem??'invalid_data';continue;}
      frame.devices[key]=reading;frame.availability[key]='readable';
    }catch(err){
      const reason=err instanceof ApiError?err.kind:'api_error';
      frame.availability[key]=reason==='rate_limited'?'rate_limited':'api_error';
      problem=reason;
      if(reason==='rate_limited')break;
    }
  }
  frame.emittedAt=new Date().toISOString();
  frame.connection=Object.keys(frame.devices).length?'ok':'unavailable';
  return {frame,problem:problem??(Object.keys(frame.devices).length<4?'incomplete_devices':null)};
}
const PRIVATE_URL='https://nashe-svitlo-private.ssolovko.workers.dev/snapshot';
const STATIONS=['dacha:dp3','dacha:d2','dacha:d3p','dacha:r3pw','home:po','solovky:d2','solovky:r2','naumenky:d2'];
const OFFICIAL_KEYS=['dacha:dp3','dacha:d2','solovky:d2','naumenky:d2'];
const PRIVATE_AGE=240000,OFFICIAL_AGE=150000,POWER_OCEAN_HISTORY_AGE=24*3600000;
const COMPLETE=r=>r&&Number.isFinite(r.socPercent)&&Number.isFinite(r.inputW)&&Number.isFinite(r.outputW);
// PowerOcean measures SOC and signed power asynchronously. Keep their clocks
// independent; a separate SOC observation is never attached to current watts.
export function independentPowerOceanSoc(raw,now=Date.now()){
 const r=raw?.socObservation,at=Date.parse(r?.updatedAt??'');
 if(!r||r.estimated===true||!validNumber(r.socPercent,'socPercent')||!Number.isFinite(at)||at>now||now-at>PRIVATE_AGE)return null;
 return {socPercent:r.socPercent,updatedAt:new Date(at).toISOString(),source:'private-mqtt',socOnly:true};
}
export function powerOceanComplete(reading,cached,now=Date.now()){
 if(!reading||reading.estimated===true||!Number.isFinite(reading.inputW)||!Number.isFinite(reading.outputW))return false;
 const at=Date.parse(reading.updatedAt??'');
 if(!Number.isFinite(at)||at>now||now-at>PRIVATE_AGE)return false;
 const socAt=Date.parse(reading.socUpdatedAt??reading.updatedAt);
 if(Number.isFinite(reading.socPercent)&&Number.isFinite(socAt)&&socAt<=now&&now-socAt<=PRIVATE_AGE)return true;
 const stamp=Date.parse(cached?.socUpdatedAt??cached?.updatedAt??'');
 return Boolean(cached&&cached.estimated!==true&&validNumber(cached.socPercent,'socPercent')&&Number.isFinite(stamp)&&stamp<=now&&now-stamp<=PRIVATE_AGE);
}
function safeReading(raw,source,now,key,maxAge=null){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||(['dacha:dp3','home:po'].includes(key)&&raw.estimated===true))return null;
 const at=Date.parse(raw.updatedAt),age=maxAge??(source==='private-mqtt'?PRIVATE_AGE:OFFICIAL_AGE);
 if(!Number.isFinite(at)||at>now||now-at>age||(key!=='home:po'&&!validNumber(raw.socPercent,'socPercent')))return null;
 const r={socPercent:validNumber(raw.socPercent,'socPercent')?raw.socPercent:null,updatedAt:new Date(at).toISOString(),source};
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
   const socAt=Date.parse(raw.socUpdatedAt??raw.updatedAt);
   if(Number.isFinite(socAt)&&socAt<=now&&Math.abs(socAt-at)<=30000&&r.socPercent!==null)r.socUpdatedAt=new Date(socAt).toISOString();
   else if(raw.socUpdatedAt)r.socPercent=null;
   r.operation=powerOceanFlow(r).state;
   if(r.socPercent===null&&r.operation==='unknown')return null;
 }
 return r;
}
// Historical cache is intentionally separate from live devices and their short TTL.
// Persist in the existing DO state write; never change the sample timestamp.
export function retainPowerOcean(prior,mqtt,now=Date.now()){
 let best=null;
 const candidates=[prior?.cachedPowerOcean,prior?.privateFrame?.lastKnown?.['home:po'],
  prior?.privateFrame?.devices?.['home:po'],prior?.frame?.devices?.['home:po'],
  mqtt?.lastKnown?.['home:po'],mqtt?.devices?.['home:po'],
  independentPowerOceanSoc(prior?.privateFrame?.devices?.['home:po'],now),
  independentPowerOceanSoc(mqtt?.devices?.['home:po'],now)];
 for(const raw of candidates){
  if(raw?.estimated===true)continue;
  let r=safeReading(raw,'private-mqtt',now,'home:po',POWER_OCEAN_HISTORY_AGE);
  if(!r||!Number.isFinite(r.socPercent))continue;
  const socAt=Date.parse(r.socUpdatedAt??r.updatedAt);
  if(!Number.isFinite(socAt)||socAt>now||now-socAt>POWER_OCEAN_HISTORY_AGE)continue;
  // The cache is keyed by the SOC observation, not by a newer power sample.
  // Never attach watts measured at a different timestamp to an SOC-only record.
  if(socAt!==Date.parse(r.updatedAt)||raw.socOnly===true)
   r={socPercent:r.socPercent,updatedAt:new Date(socAt).toISOString(),source:'private-mqtt',socOnly:true};
  if(!best||Date.parse(r.updatedAt)>Date.parse(best.updatedAt))best=r;
  else if(r.updatedAt===best.updatedAt&&r.socPercent===best.socPercent)best={...best,...r};
 }
 return best;
}
// RIVER 2 can send a SOC-only update after a complete packet. Retain the
// preceding coherent sample within its ORIGINAL TTL, without mixing fields
// or copying a newer timestamp. Never conceal a genuinely new power sample.
export function river2CoherentReading(current,prior,now=Date.now()){
 const p=safeReading(prior,'private-mqtt',now,'solovky:r2');
 if(!current||current.source!=='private-mqtt'||COMPLETE(current)||!COMPLETE(p)||
    Number.isFinite(current.inputW)||Number.isFinite(current.outputW)||
    Date.parse(current.updatedAt)<Date.parse(p.updatedAt)||
    Math.abs(current.socPercent-p.socPercent)>1)return current;
 return {...p,retained:true};
}
export function mergeSources(privateFrame,officialFrame,now=Date.now()){
 const frame=emptyFrame();frame.emittedAt=new Date(now).toISOString();frame.mqttEnabled=true;
 const scheduled=Date.parse(privateFrame?.nextCollectionAt??''),collected=Date.parse(privateFrame?.emittedAt??'');
 if(Number.isFinite(scheduled)&&scheduled>=now-360000&&scheduled<=now+180000)frame.nextCollectionAt=new Date(scheduled).toISOString();
 if(Number.isFinite(collected)&&collected<=now&&collected>=now-360000)frame.mqttCollectionAt=new Date(collected).toISOString();
 if(privateFrame?.lastKnown&&typeof privateFrame.lastKnown==='object'&&Number.isFinite(collected)&&collected<=now&&now-collected<=360000){
  frame.lastKnown={};
  for(const key of STATIONS){
   const r=privateFrame.lastKnown[key],at=Date.parse(r?.updatedAt??'');
   if(validNumber(r?.socPercent,'socPercent')&&typeof r.discharging==='boolean'&&Number.isFinite(at)&&at<=now&&now-at<=86400000)
    frame.lastKnown[key]={socPercent:r.socPercent,updatedAt:new Date(at).toISOString(),discharging:r.discharging};
  }
 }
 for(const key of STATIONS){
  const p=safeReading(privateFrame?.devices?.[key],'private-mqtt',now,key)??(key==='home:po'&&powerOceanFlow(privateFrame?.lastKnown?.[key]).state!=='unknown'?safeReading(privateFrame.lastKnown[key],'private-mqtt',now,key):null);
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
function json(value,status=200,extra={}){return new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra}});}
// Telegram is opt-in via both runtime secrets. Never expose the recipient or token.
// One-time real-state resync after correcting the collector cadence. No synthetic data.
const TELEGRAM_KEY='telegram-dacha-dp3-v2', TELEGRAM_STATION='dacha:dp3';
const telegramEnabled=env=>typeof env.TELEGRAM_BOT_TOKEN==='string'&&env.TELEGRAM_BOT_TOKEN.trim().length>0&&typeof env.TELEGRAM_CHAT_ID==='string'&&/^-?\d+$/.test(env.TELEGRAM_CHAT_ID.trim());
const TELEGRAM_CONFIRM_MS=55000, TELEGRAM_MAX_GAP_MS=180000, DP3_CAPACITY_WH=8192;
const TELEGRAM_STRONG_W=150, TELEGRAM_FAST_AGE_MS=180000, TELEGRAM_COOLDOWN_MS=120000, TELEGRAM_FLAP_WINDOW_MS=180000;
const TELEGRAM_LOSS_MS=360000, TELEGRAM_RECOVERY_AGE_MS=120000, TELEGRAM_EDIT_MS=300000;
// Schmitt trigger: retain an active mode near its boundary; enter only on a
// meaningful change. These are notification heuristics, not battery specifications.
export function telegramMode(net,stable){
  if(net>=25)return 'charging';
  if(net< -50)return 'discharging';
  if(stable==='charging'&&net>10)return 'charging';
  if(stable==='discharging'&&net< -30)return 'discharging';
  return 'holding';
}
// Shared observed DP3 state; independent of delivery success. Stored with
// the existing cache, never a second upstream request or storage transaction.
export function classifyDp3Frame(frame,previous,now=Date.now()){
  const key='dacha:dp3',raw=frame?.devices?.[key];
  const r=safeReading(raw,raw?.source==='private-mqtt'?'private-mqtt':'official-api',now,key);
  const withReading=reading=>({...frame,devices:{...frame.devices,[key]:reading}});
  const usable=previous&&Number.isFinite(previous.at)&&['charging','discharging','holding'].includes(previous.mode);
  if(!COMPLETE(r)){
    return {frame:raw?withReading({...raw,operation:'unknown',flowVersion:1}):frame,baseline:previous??null};
  }
  const at=Date.parse(r.updatedAt),net=r.inputW-r.outputW;
  // Never roll back on a source switch or reclassify an identical sample.
  if(usable&&at<=previous.at){
    const cached=safeReading(previous.reading,previous.reading?.source==='private-mqtt'?'private-mqtt':'official-api',now,key);
    if(COMPLETE(cached))return {frame:withReading({...cached,operation:previous.mode,flowVersion:1}),baseline:previous};
    return {frame:withReading({...raw,operation:'unknown',flowVersion:1}),baseline:previous};
  }
  const mode=telegramMode(net,usable&&at-previous.at<=PRIVATE_AGE?previous.mode:null);
  const reading={...r,operation:mode,flowVersion:1};
  return {frame:withReading(reading),baseline:{at,mode,reading}};
}
function dp3Mode(r,stable){
  return r.flowVersion===1?r.operation:telegramMode(r.inputW-r.outputW,stable);
}
const fmtNumber=n=>String(Math.round(n*10)/10).replace('.',',').replace(/\B(?=(\d{3})+(?!\d))/g,' ');
const fmtDuration=n=>{const m=Math.max(1,Math.round(n));return [Math.floor(m/60)?Math.floor(m/60)+' год':'',m%60?m%60+' хв':''].filter(Boolean).join(' ');};
const telegramTime=new Intl.DateTimeFormat('uk-UA',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function telegramCard(mode,r,{startup=false,updateAt=null}={}){
  if(!['charging','discharging'].includes(mode))return null;
  const pct=r.socPercent,wh=Math.round(DP3_CAPACITY_WH*pct/100);
  const filled=Math.round(pct/10);
  const colors={charging:'🟩',discharging:'🟥'};
  const bar=colors[mode].repeat(filled)+'⬛'.repeat(10-filled);
  const labels={charging:'🟢 Заряджається ⬆️',discharging:'🔴 Розряджається ⬇️'};
  const lines=[startup?'Моніторинг увімкнено':null,
    '<b><a href="https://epicman1997.github.io/nashe-svitlo/">DELTA Pro 3</a></b>','<b>'+labels[mode]+'</b>','',
    '<b>'+fmtNumber(pct)+'%</b>  '+bar,
    fmtNumber(wh)+' / 8 192 Wh','',
    'Вхід: <b>'+fmtNumber(r.inputW)+' W</b>  ·  Вихід: <b>'+fmtNumber(r.outputW)+' W</b>'];
  if(mode==='discharging'){
    const max=DP3_CAPACITY_WH*pct/100/(r.outputW-r.inputW)*60;
    const native=Number.isFinite(r.runtimeMinutes)&&r.runtimeMinutes>0&&r.runtimeMinutes<5939&&r.runtimeMinutes<=max*1.25+5;
    const minutes=native?r.runtimeMinutes:Math.round(max*0.85/5)*5;
    if(minutes>0)lines.push('Автономність: <b>'+(native?'':'≈ ')+fmtDuration(minutes)+'</b>');
  }else if(mode==='charging'&&pct<100){
    const native=Number.isFinite(r.chargeMinutes)&&r.chargeMinutes>=1&&r.chargeMinutes<5939;
    const minutes=native?r.chargeMinutes:Math.ceil(DP3_CAPACITY_WH*(100-pct)/100/(r.inputW-r.outputW)*60);
    if(minutes>0)lines.push((native?'До завершення: ':'До 100%: ')+'<b>'+(native?'':'≈ ')+fmtDuration(minutes)+'</b>');
  }
  if(Number.isFinite(updateAt))
    lines.push('','Оновлено: '+telegramTime.format(updateAt));
  return lines.filter(x=>x!==null).join('\n');
}
function telegramReading(raw,now,maxAge=null){
  const source=raw?.source==='private-mqtt'?'private-mqtt':'official-api';
  const r=raw?.estimated===true?null:safeReading(raw,source,now,TELEGRAM_STATION,maxAge);
  if(!COMPLETE(r))return null;
  if(raw.flowVersion===1){
    if(!['charging','discharging','holding'].includes(raw.operation))return null;
    r.operation=raw.operation;r.flowVersion=1;
  }
  return r;
}
export function telegramObservation(prior={},raw,now=Date.now()){
  const r=telegramReading(raw,now);
  if(!r){
    const state=prior.candidate?{...prior,candidate:null,count:0,ready:false}:prior;
    return {state,message:null,reason:'missing_or_stale'};
  }
  const at=Date.parse(r.updatedAt),source=r.source,net=r.inputW-r.outputW;
  const mode=dp3Mode(r,prior.stable);
  // Neutral flow is silent and does not replace the last delivered direction.
  if(mode==='holding'){
    if(at<(prior.lastAt??0))return {state:prior,message:null,reason:'same_or_older_sample'};
    const state=at===(prior.lastAt??0)&&!prior.candidate?prior:{...prior,lastAt:at,candidate:null,count:0,ready:false};
    return {state,message:null,reason:'holding_silent'};
  }
  const repeated=at===(prior.lastAt??0);
  if(at<(prior.lastAt??0)||(repeated&&!(prior.ready&&prior.candidate===mode&&prior.candidateSource===source)))
    return {state:prior,message:null,reason:'same_or_older_sample'};
  if(mode===prior.stable)return {state:{...prior,lastAt:at,candidate:null,count:0,ready:false},message:null,reason:'unchanged'};
  const consecutive=prior.candidate===mode&&prior.candidateSource===source&&at-(prior.lastAt??0)<=TELEGRAM_MAX_GAP_MS;
  const count=repeated?prior.count:consecutive?Math.min(2,(prior.count??0)+1):1;
  const since=consecutive?(prior.candidateSince??prior.lastAt):at;
  const elapsed=now-(prior.lastSentAt??0);
  const strong=mode!=='holding'&&Math.abs(net)>=TELEGRAM_STRONG_W;
  const fast=!repeated&&Boolean(prior.stable)&&strong&&now-at<=TELEGRAM_FAST_AGE_MS&&elapsed>=TELEGRAM_FLAP_WINDOW_MS;
  const confirmedBySamples=count>=2&&at-since>=TELEGRAM_CONFIRM_MS;
  // A confirmed candidate remains ready on the same reading if Telegram failed
  // or cooldown has not elapsed. Re-reading it never increments the count.
  const ready=Boolean(fast||confirmedBySamples||(consecutive&&prior.ready));
  const state=repeated?prior:{...prior,lastAt:at,candidate:mode,candidateSource:source,candidateSince:since,count,ready};
  if(!ready)return {state,message:null,reason:'confirming'};
  if(elapsed<TELEGRAM_COOLDOWN_MS)return {state,message:null,reason:'cooldown'};
  if(now-at>180000)return {state,message:null,reason:'confirmation_sample_too_old'};
  const confirmed={...state,stable:mode,candidate:null,count:0,ready:false,lastSentAt:now};
  return {state,message:telegramCard(mode,r,{updateAt:now}),confirmed,reason:fast?'strong_transition':repeated?'confirmed_retry':'confirmed'};
}
// Connection loss is internal diagnostics only. Never send technical warnings
// or recovery cards solely because telemetry resumed; keep the delivered mode.
export function telegramDecision(prior={},raw,now=Date.now(),destination){
  const r=telegramReading(raw,now);
  const at=r?Date.parse(r.updatedAt):0;
  const previousGood=prior.lastGoodAt??prior.lastAt??0;
  let state=prior;
  if(!r){
    if(!state.missingSince)state={...state,missingSince:previousGood||now};
    if(!state.connectionLost&&now-state.missingSince>=TELEGRAM_LOSS_MS)
      state={...state,connectionLost:true};
    const observation=telegramObservation(state,null,now);
    return {...observation,reason:state.connectionLost?'connection_lost_silent':observation.reason};
  }
  if(at<previousGood)return {state,message:null,reason:'older_sample'};
  if(state.connectionLost&&(now-at>TELEGRAM_RECOVERY_AGE_MS||at<=previousGood))
    return {state,message:null,reason:'recovery_waiting_for_fresh_sample'};
  const recovered=state.connectionLost===true;
  if(at>previousGood||state.missingSince||recovered)
    state={...state,lastGoodAt:Math.max(previousGood,at),missingSince:0,connectionLost:false};
  if(state.stable&&state.destination!==destination){
    if(now-at>TELEGRAM_RECOVERY_AGE_MS)return {state,message:null,reason:'destination_waiting_for_fresh_sample'};
    const mode=dp3Mode(r,state.stable);
    if(mode==='holding')return telegramObservation(state,r,now);
    return {state,message:telegramCard(mode,r,{updateAt:now}),confirmed:{...state,stable:mode,lastAt:at,candidate:null,count:0,ready:false,lastSentAt:now},reason:'destination_sync'};
  }
  const observation=telegramObservation(state,r,now);
  return recovered&&!observation.message?{...observation,reason:'connection_restored_silent'}:observation;
}
// Edit only the latest successfully delivered message, in its original mode,
 // with a newer genuine sample. Never rewrite historical transition cards.
export function telegramRequestedSync(prior,observation,raw,now,destination,request){
  if(typeof request!=='string'||!/^card-[0-9]{8}-[0-9]{4}$/.test(request)||prior.cardSync===request||observation.message)return observation;
  const r=telegramReading(raw,now);
  if(!r||now-Date.parse(r.updatedAt)>180000||Date.parse(r.updatedAt)<(prior.lastGoodAt??0)||
     observation.state.connectionLost)return observation;
  const mode=dp3Mode(r,prior.stable);
  if(!['charging','discharging'].includes(mode))return observation;
  // An explicitly requested fresh card can bypass same-direction suppression,
  // but not the delivery backoff enforced by telegramTick.
  return {...observation,message:telegramCard(mode,r,{updateAt:now}),reason:'requested_sync',
    confirmed:{...observation.state,stable:mode,lastAt:Date.parse(r.updatedAt),candidate:null,count:0,ready:false,lastSentAt:now}};
}
export function telegramEdit(prior,raw,now,destination){
  if(prior.destination!==destination||prior.editDisabled||!Number.isSafeInteger(prior.messageId)||prior.messageId<=0||
     !Number.isFinite(prior.lastSentAt)||now-(prior.lastEditAt??prior.lastSentAt)<TELEGRAM_EDIT_MS||
     now<(prior.editRetryAt??0)||prior.connectionLost)return null;
  const r=telegramReading(raw,now);
  if(!r||Date.parse(r.updatedAt)<=(prior.messageReadingAt??0)||Date.parse(r.updatedAt)<(prior.lastGoodAt??0)||
     now-Date.parse(r.updatedAt)>180000)return null;
  const mode=dp3Mode(r,prior.stable);
  if(!['charging','discharging'].includes(mode)||mode!==prior.stable)return null;
  return {message:telegramCard(mode,r,{updateAt:now}),readingAt:Date.parse(r.updatedAt)};
}
export async function sendTelegramResult(env,message,messageId=null){
  if(!telegramEnabled(env))return {ok:false,kind:'disabled',retryMs:900000};
  const editing=Number.isSafeInteger(messageId)&&messageId>0;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
  try{
    const res=await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN.trim()+'/'+(editing?'editMessageText':'sendMessage'),{
      method:'POST',headers:{'Content-Type':'application/json'},redirect:'manual',signal:controller.signal,
      body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID.trim(),...(editing?{message_id:messageId}:{}),text:message,parse_mode:'HTML',link_preview_options:{is_disabled:true}})
    });
    if(res.status===429){
      let seconds=Number(res.headers.get('Retry-After'))||0;
      try{const body=await res.json();seconds=Math.max(seconds,Number(body?.parameters?.retry_after)||0);}catch{}
      return {ok:false,kind:'rate_limited',retryMs:Math.max(60000,seconds*1000)};
    }
    if(!res.ok)return {ok:false,kind:res.status>=400&&res.status<500?'rejected':'http_error',retryMs:res.status>=400&&res.status<500?900000:0};
    const body=await res.json();
    if(body?.ok!==true)return {ok:false,kind:'api_error',retryMs:0};
    const id=body.result?.message_id;
    return !editing&&Number.isSafeInteger(id)&&id>0?{ok:true,messageId:id}:{ok:true};
  }catch{return {ok:false,kind:'network_or_timeout',retryMs:0};}finally{clearTimeout(timer);}
}
export async function sendTelegram(env,message){return (await sendTelegramResult(env,message)).ok;}
export class TelemetryGate {
  constructor(state,env){this.state=state;this.env=env;this.inFlight=null;this.telegramInFlight=null;this.actualQueue=Promise.resolve();}
  actualTask(fn){
    const pending=this.actualQueue.then(fn);
    this.actualQueue=pending.catch(()=>{});
    return pending;
  }
  async observeActual(s){
    return this.actualTask(async()=>{
      const readings={};
      for(const key of Object.values(TRACKED)){
        const chosen=s.frame?.devices?.[key];
        const original=chosen?.source==='private-mqtt'?(s.privateFrame?.devices?.[key]??(key==='home:po'?s.privateFrame?.lastKnown?.[key]:null)):s.officialFrame?.devices?.[key]??chosen;
        if(chosen&&original&&Date.parse(original.updatedAt)===Date.parse(chosen.updatedAt)&&original.estimated!==true)
          readings[key]={...original,source:chosen.source,
            ...(key==='dacha:dp3'&&chosen.flowVersion===1?{operation:chosen.operation,flowVersion:1}:{})};
      }
      const old=await this.state.storage.get('actual-v1')??emptyActual();
      const now=Date.now();
      // PowerOcean history is written by the shared evidence-aware replay.
      const otherReadings={...readings};delete otherReadings['home:po'];
      let next=updateActual(old,otherReadings,now);
      // A real late MQTT reading is useful for history, not live UI. Keep its
      // original timestamp and never relabel a cached repeat as a new sample.
      const candidates=[readings['home:po'],s.privateFrame?.devices?.['home:po'],
        s.privateFrame?.lastKnown?.['home:po']?{...s.privateFrame.lastKnown['home:po'],socOnly:true}:null,s.cachedPowerOcean,independentPowerOceanSoc(s.privateFrame?.devices?.['home:po'],now)]
        .filter(r=>r&&r.estimated!==true&&Number.isFinite(Date.parse(r.updatedAt))&&Date.parse(r.updatedAt)<=now&&now-Date.parse(r.updatedAt)<=900000);
      try{
        let samples=[],replayNeeded=old.locations?.home?.rawReplayVersion!==19;
        const dayKeys=new Set([new Date(now).toISOString().slice(0,10),new Date(now-86400000).toISOString().slice(0,10),...candidates.map(r=>new Date(r.updatedAt).toISOString().slice(0,10))]);
        for(const day of dayKeys){
          const key='po-raw-v1:'+day,existing=await this.state.storage.get(key)??[];
          const merged=mergePowerOceanSamples(existing,candidates.filter(r=>new Date(r.updatedAt).toISOString().slice(0,10)===day),now);
          if(JSON.stringify(existing)!==JSON.stringify(merged)){
            await this.state.storage.put(key,merged);
            if(!existing.length&&merged.length&&typeof this.state.storage.delete==='function')
              await this.state.storage.delete('po-raw-v1:'+new Date(Date.parse(day+'T00:00:00Z')-9*86400000).toISOString().slice(0,10));
            replayNeeded=true;
          }
          samples.push(...merged);
          if(merged.length&&merged.at(-1)[0]>(old.locations?.home?.rawReplayAt??0)&&Math.floor(merged.at(-1)[0]/60000)*60000+60000<=now)replayNeeded=true;
        }
        if(old.locations?.home?.rawReplayVersion!==19){
          for(let i=0;i<=8;i++){
            const day=new Date(now-i*86400000).toISOString().slice(0,10);
            if(!dayKeys.has(day))samples.push(...(await this.state.storage.get('po-raw-v1:'+day)??[]));
          }
        }
        if(replayNeeded)next=replayPowerOcean(next,samples,now);
        const po=s.frame?.devices?.['home:po'];
        if(po){
          const at=Date.parse(po.updatedAt),recent=classifyPowerOceanSamples(samples.filter(r=>r[0]>=now-3*3600000),now);
          const evidence=recent.findLast(r=>r.at===at);
          // Raw watts remain in the private history; clients must use the shared operation.
          if(evidence)Object.assign(po,{operation:evidence.state,poEvidenceVersion:PO_EVIDENCE_VERSION,poPowerStuck:evidence.frozen,poEvidenceReason:evidence.reason});
          else Object.assign(po,{operation:'unknown',poEvidenceVersion:PO_EVIDENCE_VERSION,poPowerStuck:true,poEvidenceReason:'power-stuck'});
        }
      }catch{console.warn('PowerOcean raw history unavailable');const po=s.frame?.devices?.['home:po'];if(po)Object.assign(po,{operation:'unknown',poEvidenceVersion:PO_EVIDENCE_VERSION,poPowerStuck:true,poEvidenceReason:'power-stuck'});}
      next=recoverHomeDec7Points(recoverHomeChargingDec7(recoverHomeDec7(recoverDec5Evening(recoverFullDec5Gap(recoverFullDec5(recoverDec5(next,now),now),now),now),now),now),now);
      // One calibration pass over retained genuine samples, before reference correction.
      if(!old.homeDec8CalibrationV1&&now>=Date.parse('2026-12-08T15:11:00Z')&&now<Date.parse('2026-12-16T00:00:00Z')){
        try{
          const samples=[...(await this.state.storage.get('po-raw-v1:2026-12-07')??[]),...(await this.state.storage.get('po-raw-v1:2026-12-08')??[])];
          const result=calibrateHomeDec8(samples,old);
          console.log('PO_CALIBRATION_V1',JSON.stringify(result));
          next={...next,homeDec8CalibrationV1:true};
        }catch{console.warn('PowerOcean calibration unavailable');}
      }
      next=recoverHomeDec11Bot(recoverHomeDec8Bot(next,now),now);
      next=recoverDachaDec8Limit(next,now);
      if(next!==old)await this.state.storage.put('actual-v1',next);
    });
  }
  async refresh(){
    const prior=await this.state.storage.get('state')??{};
    if(Date.now()<(prior.nextAt??0)&&!(prior.problem==='network'&&!prior.transportVersion))return prior;
    if(typeof this.env.PRIVATE_MQTT_TOKEN==='string'&&this.env.PRIVATE_MQTT_TOKEN.length>=32){
      const now=Date.now();
      await this.state.storage.put('state',{...prior,transportVersion:2,nextAt:now+20000});
      // A transient private-cache HTTP failure must not erase still-fresh MQTT readings.
      // mergeSources validates every original measurement timestamp; a successful empty snapshot is not a transport failure.
      let mqtt=prior.privateFrame??null,problem=null,official=prior.officialFrame??prior.frame??null;
      // A prior merged frame is never reclassified as official.
      if(official?.mqttEnabled)official=null;
      try{mqtt=await privateSnapshot(this.env);}catch(e){problem=e.kind??'private_unavailable';}
      let officialNextAt=prior.officialNextAt??0,officialDelay=prior.officialDelay??MIN_MS;
      const needsOfficial=OFFICIAL_KEYS.some(k=>!COMPLETE(safeReading(mqtt?.devices?.[k],'private-mqtt',Date.now(),k)));
      if(needsOfficial&&Date.now()>=officialNextAt){
        try{const r=await collect(this.env);if(r.frame.connection==='ok')official=r.frame;
          officialDelay=r.problem?Math.min(MAX_MS,Math.max(MIN_MS*2,officialDelay*2)):MIN_MS;
          if(r.problem)problem=problem??r.problem;
        }catch(e){problem=problem??e.kind??'api_error';officialDelay=Math.min(MAX_MS,Math.max(MIN_MS*2,officialDelay*2));}
        officialNextAt=Date.now()+officialDelay;
      }
      const classified=classifyDp3Frame(mergeSources(mqtt,official,Date.now()),prior.dp3Flow,Date.now());
      const frame=classified.frame;
      const river=frame.devices['solovky:r2'];
      if(river)frame.devices['solovky:r2']=river2CoherentReading(river,prior.frame?.devices?.['solovky:r2'],Date.now());
      const cachedPowerOcean=retainPowerOcean(prior,mqtt,Date.now());
      if(cachedPowerOcean)frame.cachedPowerOcean=cachedPowerOcean;
      if(STATIONS.some(k=>k==='home:po'?!powerOceanComplete(frame.devices[k],cachedPowerOcean,Date.now()):!COMPLETE(frame.devices[k])))problem=problem??'incomplete_telemetry';
      const next={frame,problem,delay:20000,nextAt:Date.now()+20000,transportVersion:2,privateFrame:mqtt,cachedPowerOcean,officialFrame:official,officialNextAt,officialDelay,dp3Flow:classified.baseline};
      try{await this.observeActual(next);}catch{console.warn('actual history unavailable');const po=next.frame?.devices?.['home:po'];if(po)Object.assign(po,{operation:'unknown',poEvidenceVersion:PO_EVIDENCE_VERSION,poPowerStuck:true,poEvidenceReason:'power-stuck'});}
      await this.state.storage.put('state',next);return next;
    }
    // Persist a global lock before calling the provider; even object restarts cannot cause a burst.
    await this.state.storage.put('state',{...prior,transportVersion:2,nextAt:Date.now()+MIN_MS});
    let frame=prior.frame??null,problem=null;
    try{const result=await collect(this.env);problem=result.problem;if(result.frame.connection==='ok'||!frame)frame=result.frame;else problem=problem??'no_readings';}
    catch(err){problem=err instanceof ApiError?err.kind:'api_error';}
    const delay=problem?Math.min(MAX_MS,Math.max(MIN_MS*2,(prior.delay??MIN_MS)*2)):MIN_MS;
    const classified=classifyDp3Frame(frame,prior.dp3Flow,Date.now());
    const next={frame:classified.frame,problem,delay,nextAt:Date.now()+delay,transportVersion:2,dp3Flow:classified.baseline};
    await this.state.storage.put('state',next);
    try{await this.observeActual(next);}catch{console.warn('actual history unavailable');}
    return next;
  }
  current(){
    if(!this.inFlight){this.inFlight=this.refresh().finally(()=>{this.inFlight=null;});}
    return this.inFlight;
  }
  async telegramTick(){
    if(!telegramEnabled(this.env))return {status:'disabled'};
    const s=await this.current();
    const prior=await this.state.storage.get(TELEGRAM_KEY)??{};
    const raw=s.frame?.devices?.[TELEGRAM_STATION];
    const original=raw?.source==='private-mqtt'?s.privateFrame?.devices?.[TELEGRAM_STATION]:s.officialFrame?.devices?.[TELEGRAM_STATION];
    const genuine=original?.estimated===true?null:raw;
    const destination=await hmac(this.env.TELEGRAM_BOT_TOKEN.trim(),'nashe-svitlo/telegram-destination/v1:'+this.env.TELEGRAM_CHAT_ID.trim());
    const now=Date.now();
    const observation=telegramRequestedSync(prior,telegramDecision(prior,genuine,now,destination),genuine,now,destination,this.env.TELEGRAM_CARD_SYNC);
    let next=observation.state,status='checked',deliveryError=null;
    if(observation.message){
      // Re-evaluate the latest genuine state every tick, never replay stale text.
      if(prior.retryDestination===destination&&now<(prior.retryAt??0))status='retry_backoff';
      else {
        const result=await sendTelegramResult(this.env,observation.message);
        if(result.ok){
          next={...observation.confirmed,destination,retryAt:0,retryFailures:0,retryDestination:null,
            messageId:result.messageId??null,messageReadingAt:Date.parse(genuine.updatedAt),lastEditAt:now,editRetryAt:0,editFailures:0,editDisabled:false,
            cardSync:this.env.TELEGRAM_CARD_SYNC||prior.cardSync||null};status='sent';
        }else{
          const failures=(prior.retryDestination===destination?(prior.retryFailures??0):0)+1;
          next={...next,retryFailures:failures,retryDestination:destination,
            retryAt:now+Math.max(result.retryMs??0,Math.min(900000,60000*2**Math.min(4,failures-1)))};
          status='send_failed';deliveryError=result.kind;
        }
      }
    }
    if(!observation.message){
      const edit=telegramEdit(next,genuine,now,destination);
      if(edit){
        const result=await sendTelegramResult(this.env,edit.message,next.messageId);
        if(result.ok){
          next={...next,lastEditAt:now,messageReadingAt:edit.readingAt,editRetryAt:0,editFailures:0};status='edited';
        }else{
          const failures=(next.editFailures??0)+1;
          // A rejected edit (deleted or inaccessible card) must not generate
          // replacement messages or delay a real direction change.
          next={...next,editDisabled:result.kind==='rejected',editFailures:failures,
            editRetryAt:now+Math.max(result.retryMs??0,Math.min(900000,60000*2**Math.min(4,failures-1)))};
          status='edit_failed';deliveryError=result.kind;
        }
      }
    }
    if(next!==prior)await this.state.storage.put(TELEGRAM_KEY,next);
    return {status,reason:observation.reason,deliveryError,connectionLost:next.connectionLost===true,retryPending:status==='retry_backoff'||status==='send_failed',readingPresent:!!raw,readingAt:raw?.updatedAt??null,readingAgeSeconds:raw?.updatedAt?Math.round((Date.now()-Date.parse(raw.updatedAt))/1000):null,source:raw?.source??null,stable:next.stable??null,candidate:next.candidate??null,count:next.count??0};
  }
  async fetch(request){
    const path=new URL(request.url).pathname;
    if(path==='/actual-tick'){
      if(request.method!=='POST')return json({error:'method_not_allowed'},405);
      await this.current();return json({status:'checked'});
    }
    if(path==='/actual'){
      if(request.method!=='GET')return json({error:'method_not_allowed'},405);
      return json(publicActual(await this.state.storage.get('actual-v1'),Date.now(),9));
    }
    if(path==='/actual-generator'){
      if(request.method!=='POST')return json({error:'method_not_allowed'},405);
      if(!authorizedActual(this.env.ACTUAL_ADMIN_TOKEN,request.headers.get('Authorization')))return json({error:'unauthorized'},401);
      try{
        const body=await request.text();
        if(body.length>512)return json({error:'invalid_request'},400);
        const action=JSON.parse(body);
        return await this.actualTask(async()=>{
          const old=await this.state.storage.get('actual-v1')??emptyActual();
          let next;try{next=generatorAction(old,action,Date.now());}catch{return json({error:'invalid_period_or_action'},400);}
          if(next!==old)await this.state.storage.put('actual-v1',next);
          return json(publicActual(next,Date.now(),3));
        });
      }catch{return json({error:'invalid_request'},400);}
    }
    if(path==='/telegram-tick'){
      if(request.method!=='POST')return json({error:'method_not_allowed'},405);
      if(!this.telegramInFlight)this.telegramInFlight=this.telegramTick().finally(()=>{this.telegramInFlight=null;});
      const result=await this.telegramInFlight;
      return json(result,result.status==='send_failed'?502:200);
    }
    const s=await this.current();
    if(new URL(request.url).pathname==='/health'){
      return json({status:s.frame?.connection==='ok'&&!s.problem?'ok':s.frame?'degraded':'unavailable',devices:Object.keys(s.frame?.devices??{}).length,emittedAt:s.frame?.emittedAt??null,problem:s.problem??null,refreshSeconds:Math.ceil((s.delay??MIN_MS)/1000),actualSupplyVersion:SUPPLY_INFERENCE_VERSION,powerOceanCacheVersion:2,powerOceanRawFields:Object.keys(s.privateFrame?.devices?.['home:po']??{}).filter(k=>['socPercent','gridW','homeW','inputW','outputW','batteryW','solarW','updatedAt'].includes(k)),powerOceanLastKnownFields:Object.keys(s.privateFrame?.lastKnown?.['home:po']??{}).filter(k=>['socPercent','gridW','homeW','inputW','outputW','batteryW','solarW','updatedAt'].includes(k)),powerOceanLive:Boolean(safeReading(s.frame?.devices?.['home:po'],'private-mqtt',Date.now(),'home:po')),powerOceanCachedAt:safeReading(s.cachedPowerOcean,'private-mqtt',Date.now(),'home:po',POWER_OCEAN_HISTORY_AGE)?.updatedAt??null});
    }
    if(!s.frame)return json({error:'telemetry_unavailable'},503);
    let actual=null;try{actual=publicActual(await this.state.storage.get('actual-v1'),Date.now(),3);}catch{}
    return json({...s.frame,actual});
  }
}
export default {
  async scheduled(controller,env){
    if(!telegramEnabled(env)){
      console.log('telegram cron: disabled (check runtime secrets)');
      if(env.TELEMETRY){const stub=env.TELEMETRY.get(env.TELEMETRY.idFromName('global-v1'));await stub.fetch('https://internal/actual-tick',{method:'POST'});}
      return;
    }
    const stub=env.TELEMETRY.get(env.TELEMETRY.idFromName('global-v1'));
    const response=await stub.fetch('https://internal/telegram-tick',{method:'POST'});
    const diagnostic=await response.json();
    console.log('telegram cron',diagnostic);
    if(!response.ok)throw new Error('telegram_tick_failed');
  },
  async fetch(request,env){
    const url=new URL(request.url);
    const origin=request.headers.get('Origin');
    const cors={'Access-Control-Allow-Origin':SITE_ORIGIN,'Vary':'Origin'};
    const protectedRead=['/snapshot','/actual'].includes(url.pathname),admin=url.pathname==='/actual-generator';
    if(request.method==='OPTIONS'&&(protectedRead||admin)&&origin===SITE_ORIGIN)return new Response(null,{status:204,headers:{...cors,'Access-Control-Allow-Methods':admin?'POST, OPTIONS':'GET, OPTIONS','Access-Control-Allow-Headers':admin?'Authorization, Content-Type':'','Access-Control-Max-Age':'600'}});
    if(admin){
      if(origin!==SITE_ORIGIN||request.method!=='POST'||!authorizedActual(env.ACTUAL_ADMIN_TOKEN,request.headers.get('Authorization')))return json({error:'unauthorized'},401,origin===SITE_ORIGIN?cors:{});
      if(Number(request.headers.get('Content-Length'))>512)return json({error:'invalid_request'},400,cors);
      try{
        const body=await request.text();
        if(body.length>512)return json({error:'invalid_request'},400,cors);
        const stub=env.TELEMETRY.get(env.TELEMETRY.idFromName('global-v1'));
        const response=await stub.fetch('https://internal/actual-generator',{method:'POST',headers:{Authorization:request.headers.get('Authorization'),'Content-Type':'application/json'},body});
        const headers=new Headers(response.headers);for(const [k,v] of Object.entries(cors))headers.set(k,v);
        return new Response(response.body,{status:response.status,headers});
      }catch{return json({error:'gateway_unavailable'},503,cors);}
    }
    if(request.method!=='GET')return json({error:'method_not_allowed'},405);
    if(!['/snapshot','/health','/actual'].includes(url.pathname))return json({service:'nashe-svitlo-ecoflow',mode:'read-only',health:'/health'});
    if(protectedRead&&origin!==SITE_ORIGIN)return json({error:'origin_not_allowed'},403);
    try{
      const stub=env.TELEMETRY.get(env.TELEMETRY.idFromName('global-v1'));
      const response=await stub.fetch('https://internal'+url.pathname);
      const headers=new Headers(response.headers);
      if(protectedRead)for(const [k,v] of Object.entries(cors))headers.set(k,v);
      return new Response(response.body,{status:response.status,headers});
    }catch{return json({error:'gateway_unavailable'},503,protectedRead?cors:{});}
  }
};
