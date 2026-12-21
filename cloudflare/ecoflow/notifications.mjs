import {safeReading,COMPLETE,PRIVATE_AGE} from './readings.mjs';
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
  if(r?.retained)return {frame,baseline:previous??null};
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
  const r=raw?.estimated===true||raw?.retained===true?null:safeReading(raw,source,now,TELEGRAM_STATION,maxAge);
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

export {TELEGRAM_KEY,TELEGRAM_STATION,telegramEnabled};
