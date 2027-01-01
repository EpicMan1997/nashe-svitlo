import {dischargeWindows,powerOceanDischargeSoc,trackEmptyStations,trackPowerOceanContact,inferSupply,SUPPLY_INFERENCE_VERSION,TRACKED,emptyActual,updateActual,publicActual,generatorAction,authorizedActual,recoverDec5,recoverFullDec5,recoverFullDec5Gap,recoverDec5Evening,recoverHomeDec7,recoverHomeChargingDec7,recoverHomeDec7Points,powerOceanFlow,replayPowerOcean,recoverDachaDec8Limit,mergePowerOceanDays,recoverHomeDec8Bot,calibrateHomeDec8,classifyPowerOceanSamples,recoverHomeDec11Bot,recoverHomeDec23Bot,recoverHomeDec24Bot,PO_EVIDENCE_VERSION} from './actual.mjs';
import {signedHeaders,requestApi,normalize,MIN_MS,MAX_MS,hmac,ApiError,validNumber,emptyFrame,collect} from './provider.mjs';
import {routerWindow,routerDirection,powerOceanInputs,powerOceanSocObservations,independentPowerOceanSoc,powerOceanComplete,retainPowerOcean,river2CoherentReading,routerCoherentReading,mergeSources,STATIONS,OFFICIAL_KEYS,PRIVATE_AGE,POWER_OCEAN_HISTORY_AGE,COMPLETE,safeReading,privateSnapshot} from './readings.mjs';
import {telegramMode,classifyDp3Frame,telegramCard,telegramObservation,telegramDecision,telegramRequestedSync,telegramEdit,sendTelegramResult,sendTelegram,TELEGRAM_KEY,TELEGRAM_STATION,telegramEnabled} from './notifications.mjs';
export {signedHeaders,requestApi,normalize,independentPowerOceanSoc,powerOceanComplete,retainPowerOcean,river2CoherentReading,routerCoherentReading,mergeSources,telegramMode,classifyDp3Frame,telegramCard,telegramObservation,telegramDecision,telegramRequestedSync,telegramEdit,sendTelegramResult,sendTelegram};
const SITE_ORIGIN = 'https://epicman1997.github.io';
function json(value,status=200,extra={}){return new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra}});}
export class TelemetryGate {
  constructor(state,env){this.state=state;this.env=env;this.inFlight=null;this.telegramInFlight=null;this.actualQueue=Promise.resolve();}
  // One writer per Durable Object. Public projections are still rebuilt at
  // request time (day rollover and an active generator change the projection).
  history(){
    if(!this.historyRead){
      const read=Promise.resolve(this.state.storage.get('actual-v1'))
        .then(value=>value??emptyActual());
      this.historyRead=read;
      read.catch(()=>{if(this.historyRead===read)this.historyRead=null;});
    }
    return this.historyRead;
  }
  async saveHistory(next){
    try{
      await this.state.storage.put('actual-v1',next);
      this.historyRead=Promise.resolve(next);
    }catch(error){
      this.historyRead=null;
      throw error;
    }
  }
  actualTask(fn){
    const pending=this.actualQueue.then(fn);
    this.actualQueue=pending.catch(()=>{});
    return pending;
  }
  async observeActual(s){
    return this.actualTask(async()=>{
      // PowerOcean uses its own replay below, including charge-only observations.
      const otherReadings={};
      for(const key of [TRACKED.dacha,TRACKED.solovky]){
        const chosen=s.frame?.devices?.[key];
        const original=chosen?.source==='private-mqtt'?(s.privateFrame?.devices?.[key]):s.officialFrame?.devices?.[key]??chosen;
        if(chosen&&chosen.source!=='official-api'&&original&&(key!==TRACKED.dacha||original.source!=='official-api')&&Date.parse(original.updatedAt)===Date.parse(chosen.updatedAt)&&original.estimated!==true)
          otherReadings[key]={...original,source:chosen.source,
            ...(key==='dacha:dp3'&&chosen.flowVersion===1?{operation:chosen.operation,flowVersion:1}:{})};
      }
      const old=await this.history();
      const now=Date.now();
      // A fallback card is independent of a coherent private watt pair.
      // Never borrow SOC, operation or clocks across sources. The normal
      // history classifier still owns freshness, generator and run checks.
      for(const key of [TRACKED.dacha,TRACKED.solovky]){
        const raw=s.privateFrame?.devices?.[key];
        if(otherReadings[key]||!raw||raw.source==='official-api'||raw.socPercent!=null||
           raw.estimated===true||raw.retained===true||raw.socOnly===true||
           typeof raw.updatedAt!=='string'||!validNumber(raw.inputW,'inputW')||
           !validNumber(raw.outputW,'outputW')||!(raw.inputW>0||raw.outputW>0))continue;
        otherReadings[key]={updatedAt:raw.updatedAt,inputW:raw.inputW,
          outputW:raw.outputW,source:'private-mqtt'};
      }
      let next=updateActual(old,otherReadings,now);
      // A real late MQTT reading is useful for history, not live UI. Keep its
      // original timestamp and never relabel a cached repeat as a new sample.
      const {home,last,disputedAt}=powerOceanInputs(s.privateFrame,now);
      const replayAge=15*60000;
      const observations=powerOceanSocObservations(home,now,replayAge);
      // A direct SOC can outlive rejection of every watt field, even when
      // the cache is newer. Replay deduplicates it by its own timestamp.
      const directSoc=home&&home.socOnly!==true&&home.socUpdatedAt===undefined&&home.socObservation==null&&
        validNumber(home.socPercent,'socPercent')
        ?safeReading(home,'private-mqtt',now,TRACKED.home,replayAge):null;
      const candidates=[home,last?{...last,socOnly:true}:null,
        s.cachedPowerOcean?{...s.cachedPowerOcean,socOnly:true}:null,
        ...observations,...powerOceanSocObservations(last,now,replayAge),directSoc?{...directSoc,socOnly:true}:null]
        .filter(r=>r&&r.estimated!==true&&Number.isFinite(Date.parse(r.updatedAt))&&Date.parse(r.updatedAt)<=now&&now-Date.parse(r.updatedAt)<=replayAge);
      let homeSoc=null,homeImports=null,homeRows=null;
      try{
        let samples=[],replayNeeded=old.locations?.home?.rawReplayVersion!==20;
        const dayKeys=new Set([new Date(now).toISOString().slice(0,10),new Date(now-86400000).toISOString().slice(0,10),...candidates.map(r=>new Date(r.updatedAt).toISOString().slice(0,10))]);
        const batches=[];
        for(const day of dayKeys){
          const key='po-raw-v1:'+day,existing=await this.state.storage.get(key)??[];
          const incoming=candidates.filter(r=>new Date(r.updatedAt).toISOString().slice(0,10)===day);
          batches.push({day,key,existing,incoming:incoming.length?incoming:null});
        }
        for(const {day,key,existing,merged} of mergePowerOceanDays(batches,now)){
          if(merged!==existing&&JSON.stringify(existing)!==JSON.stringify(merged)){
            await this.state.storage.put(key,merged);
            if(!existing.length&&merged.length&&typeof this.state.storage.delete==='function')
              await this.state.storage.delete('po-raw-v1:'+new Date(Date.parse(day+'T00:00:00Z')-9*86400000).toISOString().slice(0,10));
            replayNeeded=true;
          }
          samples.push(...merged);
          if(merged.length&&merged.at(-1)[0]>(old.locations?.home?.rawReplayAt??0)&&Math.floor(merged.at(-1)[0]/60000)*60000+60000<=now)replayNeeded=true;
        }
        if(old.locations?.home?.rawReplayVersion!==20){
          for(let i=0;i<=8;i++){
            const day=new Date(now-i*86400000).toISOString().slice(0,10);
            if(!dayKeys.has(day))samples.push(...(await this.state.storage.get('po-raw-v1:'+day)??[]));
          }
        }
        if(replayNeeded){
          // Classify with the preceding UTC day's tail, but never rewrite that context.
          const normal=old.locations?.home?.rawReplayVersion===20;
          const start=Math.floor(now/86400000)*86400000-(normal?1:8)*86400000;
          if(normal){
            const context=await this.state.storage.get('po-raw-v1:'+new Date(start-86400000).toISOString().slice(0,10));
            for(const row of context??[])if(row[0]>=start-3600000&&row[0]<start)samples.push(row);
          }
          const priorHome=old.locations?.home;
          const imports=Number.isFinite(priorHome?.emptySince)||priorHome?.emptyPeriods?.length?[]:null;
          next=replayPowerOcean(next,samples,now,start,imports);
          homeImports=imports;
        }
        // The first pass includes both loaded UTC days. Later passes cover
        // the 15 minute late-arrival window plus a full contact gap on each side.
        const contactRows=old.locations?.home?.coverageAt==null?samples:
          samples.filter(row=>row[0]>=now-23*60000);
        next=trackPowerOceanContact(next,contactRows,now);
        // Only the latest device observation can advance the live SOC clock.
        homeSoc=powerOceanDischargeSoc(s.frame,now,observations[0],samples);
        // Keep earlier observations in replay, but a newer disputed SOC
        // prevents using them to start or end the current depletion.
        if(homeSoc&&homeSoc.at<=disputedAt)homeSoc=null;
        homeRows=samples;
        const po=s.frame?.devices?.['home:po'];
        if(po){
          const at=Date.parse(po.updatedAt),recent=classifyPowerOceanSamples(samples.filter(r=>r[0]>=now-3*3600000),now);
          const evidence=recent.findLast(r=>r.at===at);
          // Raw watts remain in the private history; clients must use the shared operation.
          if(evidence)Object.assign(po,{operation:evidence.state,poEvidenceVersion:PO_EVIDENCE_VERSION,poPowerStuck:evidence.frozen,poEvidenceReason:evidence.reason});
          else Object.assign(po,{operation:'unknown',poEvidenceVersion:PO_EVIDENCE_VERSION,poPowerStuck:true,poEvidenceReason:'no-matching-sample'});
        }
      }catch{console.warn('PowerOcean raw history unavailable');const po=s.frame?.devices?.['home:po'];if(po)Object.assign(po,{operation:'unknown',poEvidenceVersion:PO_EVIDENCE_VERSION,poPowerStuck:true,poEvidenceReason:'history-unavailable'});}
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
      next=recoverHomeDec23Bot(recoverHomeDec11Bot(recoverHomeDec8Bot(next,now),now),now);
      next=recoverHomeDec24Bot(next,now);
      next=recoverDachaDec8Limit(next,now);
      next=trackEmptyStations(next,s.frame,now,homeSoc,homeImports,homeRows,s.privateFrame);
      next=dischargeWindows(next,s.frame,now,homeSoc);
      if(next!==old)await this.saveHistory(next);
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
        try{const r=await collect(this.env,official);official=r.frame;
          officialDelay=r.problem?Math.min(MAX_MS,Math.max(MIN_MS*2,officialDelay*2)):MIN_MS;
          if(r.problem)problem=problem??r.problem;
        }catch(e){problem=problem??e.kind??'api_error';officialDelay=Math.min(MAX_MS,Math.max(MIN_MS*2,officialDelay*2));}
        officialNextAt=Date.now()+officialDelay;
      }
      const classified=classifyDp3Frame(mergeSources(mqtt,official,Date.now()),prior.dp3Flow,Date.now());
      const frame=classified.frame;
      const river=frame.devices['solovky:r2'];
      if(river)frame.devices['solovky:r2']=river2CoherentReading(river,prior.frame?.devices?.['solovky:r2'],Date.now());
      const router=frame.devices['dacha:d2'];
      if(router){
        frame.devices['dacha:d2']=routerCoherentReading(router,prior.frame?.devices?.['dacha:d2'],Date.now());
        if(!COMPLETE(router))problem=problem??'incomplete_telemetry';
      }else if(mqtt?.devices&&!Object.hasOwn(mqtt.devices,'dacha:d2')){
        // A silent cycle can precede the expiry of the previous MQTT pair.
        // Preserve its original clock, never renew it on repeated misses.
        const key='dacha:d2',priorRow=prior.frame?.devices?.[key];
        const previous=priorRow?.source==='private-mqtt'?safeReading(priorRow,'private-mqtt',Date.now(),key):null;
        const known=mqtt.lastKnown?.[key];
        if(COMPLETE(previous)&&(!known||Date.parse(known.updatedAt)<=Date.parse(previous.updatedAt)&&
           (Date.parse(known.updatedAt)<Date.parse(previous.updatedAt)||known.socPercent===previous.socPercent))){
          frame.devices[key]={...previous,retained:true};
          frame.availability[key]='readable';
          frame.connection='ok';
          problem=problem??'incomplete_telemetry';
        }
      }
      const cachedPowerOcean=retainPowerOcean(prior,mqtt,Date.now());
      if(cachedPowerOcean)frame.cachedPowerOcean=cachedPowerOcean;
      if(STATIONS.some(k=>k==='home:po'?!powerOceanComplete(frame.devices[k],cachedPowerOcean,Date.now()):!COMPLETE(frame.devices[k])))problem=problem??'incomplete_telemetry';
      const routerSamples=routerWindow(prior.routerSamples,frame,Date.now());
      const direction=routerDirection(routerSamples,Date.now());
      if(direction)frame.routerTrend={direction,updatedAt:new Date(routerSamples.at(-1).at).toISOString()};
      const next={routerSamples,frame,problem,delay:20000,nextAt:Date.now()+20000,transportVersion:2,privateFrame:mqtt,cachedPowerOcean,officialFrame:official,officialNextAt,officialDelay,dp3Flow:classified.baseline};
      try{await this.observeActual(next);}catch{console.warn('actual history unavailable');const po=next.frame?.devices?.['home:po'];if(po)Object.assign(po,{operation:'unknown',poEvidenceVersion:PO_EVIDENCE_VERSION,poPowerStuck:true,poEvidenceReason:'history-unavailable'});}
      await this.state.storage.put('state',next);return next;
    }
    // Persist a global lock before calling the provider; even object restarts cannot cause a burst.
    await this.state.storage.put('state',{...prior,transportVersion:2,nextAt:Date.now()+MIN_MS});
    let frame=prior.frame??null,problem=null;
    try{const result=await collect(this.env,frame);problem=result.problem;frame=result.frame;if(frame.connection!=='ok')problem=problem??'no_readings';}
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
    const genuine=original?.estimated===true||raw?.source==='official-api'?null:raw;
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
    // Only a successful send stores all three fields. Edits never refresh
    // lastSentAt. Do not export any identifier or the exact send time.
    const recentSend=next.destination===destination&&Number.isSafeInteger(next.messageId)&&next.messageId>0&&
      Number.isFinite(next.lastSentAt)&&next.lastSentAt<=now&&now-next.lastSentAt<86400000;
    return {status,reason:observation.reason,deliveryError,recentSend,connectionLost:next.connectionLost===true,retryPending:status==='retry_backoff'||status==='send_failed',readingPresent:!!raw,readingAt:raw?.updatedAt??null,readingAgeSeconds:raw?.updatedAt?Math.round((Date.now()-Date.parse(raw.updatedAt))/1000):null,source:raw?.source??null,stable:next.stable??null,candidate:next.candidate??null,count:next.count??0};
  }
  async fetch(request){
    const path=new URL(request.url).pathname;
    if(path==='/actual-tick'){
      if(request.method!=='POST')return json({error:'method_not_allowed'},405);
      await this.current();return json({status:'checked'});
    }
    if(path==='/actual'){
      if(request.method!=='GET')return json({error:'method_not_allowed'},405);
      return json(publicActual(await this.history(),Date.now(),9));
    }
    if(path==='/actual-generator'){
      if(request.method!=='POST')return json({error:'method_not_allowed'},405);
      if(!authorizedActual(this.env.ACTUAL_ADMIN_TOKEN,request.headers.get('Authorization')))return json({error:'unauthorized'},401);
      try{
        const body=await request.text();
        if(body.length>512)return json({error:'invalid_request'},400);
        const action=JSON.parse(body);
        return await this.actualTask(async()=>{
          const old=await this.history();
          let next;try{next=generatorAction(old,action,Date.now());}catch{return json({error:'invalid_period_or_action'},400);}
          if(next!==old)await this.saveHistory(next);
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
    let actual=null;try{actual=publicActual(await this.history(),Date.now(),3);}catch{}
    const devices={...s.frame.devices};
    for(const key of Object.values(TRACKED)){
      const reading=devices[key];
      if(!reading)continue;
      // Use the matched private sample for the decision only. No private
      // observation clocks or internal fields are copied into the public row.
      const raw=s.privateFrame?.devices?.[key];
      const aligned=key===TRACKED.dacha&&reading.source==='private-mqtt'&&actual&&
        actual.generatorSince==null&&raw&&raw.estimated!==true&&raw.retained!==true&&
        raw.socOnly!==true&&raw.source!=='official-api'&&raw.inputW===0&&raw.outputW===0&&
        Date.parse(raw.updatedAt)===Date.parse(reading.updatedAt);
      // safeReading publishes Home consumption as outputW. Restore only the
      // matched private house measurement for the same decision as replay.
      const home=key===TRACKED.home&&reading.source==='private-mqtt'&&raw&&
        raw.source!=='official-api'&&!raw.estimated&&!raw.retained&&!raw.socOnly&&
        Date.parse(raw.updatedAt)===Date.parse(reading.updatedAt)&&
        Number.isFinite(raw.homeW)&&reading.outputW===raw.homeW;
      const evidence=home?{...reading,homeW:raw.homeW}:
        aligned?{...reading,dp3IdleAcAt:raw.dp3IdleAcAt}:reading;
      devices[key]={...reading,supplyMode:inferSupply(key,evidence,null,undefined,Date.now())??'0'};
    }
    return json({...s.frame,devices,actual});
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
    // One JSON message is searchable even when the log sink drops extra arguments.
    const {status,reason,retryPending,deliveryError,recentSend}=diagnostic;
    console.log('telegram cron '+JSON.stringify({status,reason,retryPending,deliveryError,recentSend}));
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
