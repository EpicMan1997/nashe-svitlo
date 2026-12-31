/* Read-only EcoFlow transport. No credentials, serial numbers or commands in this file.
 * Expected gateway: a secure backend transforms EcoFlow MQTT/HTTP into the
 * minimal, public-safe canonical contract described in docs/ECOFLOW-LIVE.md.
 */
(function (host) {
  'use strict';
  const DEVICE_KEYS = Object.freeze([
    'dacha:dp3', 'dacha:dp3eb', 'dacha:d3p', 'dacha:d2', 'dacha:r3pw',
    'home:po', 'solovky:d2', 'solovky:d2eb', 'solovky:r2', 'naumenky:d2',
    'unassigned:delta2-1', 'unassigned:delta2-2', 'unassigned:delta2-3'
  ]);
  const KNOWN = new Set(DEVICE_KEYS);
  const VALID_OPERATIONS = new Set(['charging', 'discharging', 'holding', 'unknown']);
  const MAX_AGE_MS = 30000;
  const PUBLISHED_MAX_AGE_MS = 25 * 60 * 1000;
  const WORKER_MAX_AGE_MS = 150000;
  const DEVICE_GRACE_MS = 120000; // Presentation only; never extends live freshness.
  const OFFICIAL_KEYS = ['dacha:dp3','dacha:d2','solovky:d2','naumenky:d2'];
  const WORKER_KEYS = [...OFFICIAL_KEYS,'dacha:d3p','dacha:r3pw','home:po','solovky:r2'];
  const readingAge = value => value?.source==='private-mqtt'?240000:WORKER_MAX_AGE_MS;
  let mqttEnabled=false, nextCollectionMs=null, nextCollectionEstimated=false, mqttCollectionMs=null, collectionChangedMs=null;
  const WORKER_URL = 'https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
  let fallbackUrl = null;
  // Keep the validator and its exact response together, only in this page.
  let fallbackCache = null;
  let workerReadings = new Map(), fallbackReadings = new Map(), serverHistory=null, actualHistory=null,actualSignature='';
  const POWER_OCEAN_CACHE_KEY='nashe-svitlo-powerocean-history-v1';
  let powerOceanHistory=null, powerOceanHistoryLoaded=false, disputedSocMs=-1;
  // Keep provenance in memory. A restored local record is history only.
  let verifiedPowerOceanMs=null;
  let riverCharge=null;
  function rememberRiverCharge(raw,emitted){
    if(raw?.source!=='private-mqtt'||raw.estimated===true)return;
    for(const sample of [raw,raw.retained===true?raw.socObservation:null]){
      if(!sample||sample.estimated===true)continue;
      const clock=Object.prototype.hasOwnProperty.call(sample,'socUpdatedAt')?sample.socUpdatedAt:sample.updatedAt;
      const at=isoTime(clock),soc=number(sample.socPercent,0,100);
      if(at===null||soc===null||at>emitted||at>Date.now()||Date.now()-at>240000)continue;
      if(!riverCharge||at>riverCharge.updatedMs)
        riverCharge=normaliseReading({updatedAt:clock,socPercent:soc,source:'private-mqtt'},emitted);
    }
  }
  function riverChargeOnly(key){
    return key==='solovky:r2'&&workerFresh(riverCharge)&&!workerFresh(workerReadings.get(key))&&
      riverCharge.updatedMs>(workerReadings.get(key)?.updatedMs??0);
  }
  let workerAvailability = {}, fallbackAvailability = {}, workerSignature = '', fallbackSignature = '';
  let workerFrameMs = 0, fallbackFrameMs = 0;
  let mode = 'stream';
  let availability = {};
  let unassigned = [];
  const RECONNECT_CHECK_MS = 15000;
  let status = 'preview';
  let telemetry = new Map();
  let eventSource = null;
  let snapshotUrl = null;
  let streamUrl = null;
  let enabled = false;
  let newestEmittedMs = 0;
  let revision = 0;
  let publishedSignature = '';
  let acceptedPublishedFrame = null;
  let snapshotInFlight = null;
  let nextCheckMs = null;
  const MIN_CHECK_MS=700, RESULT_MS=2200;
  let checkStartedMs=null,checkFinishedMs=null,checkResult=null,resultUntilMs=null,checkId=0;
  let pollTimer=null, pollActive=false, pendingNotify=false, started=false;
  const hidden=()=>host.document?.visibilityState==='hidden';
  const pollDelay=()=>mode==='stream'?30000:20000;
  function cancelPoll(){
    if(pollTimer!==null)clearTimeout(pollTimer);
    pollTimer=null;nextCheckMs=null;
  }
  function schedulePoll(){
    cancelPoll();
    if(!enabled||hidden())return;
    nextCheckMs=(resultUntilMs??Date.now())+pollDelay();
    pollTimer=setTimeout(()=>{pollTimer=null;return getSnapshot();},Math.max(0,nextCheckMs-Date.now()));
  }
  const pollSubscribers=new Set();
  const notifyPoll=()=>pollSubscribers.forEach(fn=>{try{fn();}catch(_){}});
  let lastError = null;
  const subscribers = new Set();

  const notify = event => subscribers.forEach(fn => {
    try { fn(event); } catch (error) { console.warn('EcoFlow subscriber error', error); }
  });
  const number = (value, min, max) =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;
  const isoTime = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(value)) return null;
    const ms = Date.parse(value);
    // Don't accept a future reading or data from a past outage as "live".
    return Number.isFinite(ms) && ms <= Date.now() + 60000 && ms > Date.now() - 86400000 ? ms : null;
  };
  function normaliseReading(raw, emittedMs) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if(raw.socOnly===true){
      // A charge-only record is not evidence of power, flow or runtime.
      const {updatedAt,socPercent,source,estimated,retained}=raw;
      raw={updatedAt,socPercent,source,estimated,retained,
        ...(Object.hasOwn(raw,'socUpdatedAt')?{socUpdatedAt:raw.socUpdatedAt}:{})};
    }
    const stamp = Object.prototype.hasOwnProperty.call(raw, 'updatedAt') ?
      isoTime(raw.updatedAt) : emittedMs;
    if (stamp === null) return null;
    const result = {
      updatedMs: stamp,
      batteryW: number(raw.batteryW,-30000,30000),
      solarW: number(raw.solarW,0,30000),
      source: ['private-mqtt','official-api'].includes(raw.source)?raw.source:null,
      socPercent: number(raw.socPercent, 0, 100),
      inputW: number(raw.inputW, 0, 20000),
      outputW: number(raw.outputW, 0, 20000),
      runtimeMinutes: number(raw.runtimeMinutes, 1, 10080),
      chargeMinutes: number(raw.chargeMinutes, 1, 5938),
      operation: VALID_OPERATIONS.has(raw.operation) ? raw.operation : 'unknown',
      flowVersion: raw.flowVersion===1 ? 1 : null,
      supplyMode: ['0','1','2'].includes(raw.supplyMode)?raw.supplyMode:null,
      poEvidenceVersion: raw.poEvidenceVersion===1?1:null,
      poPowerStuck: raw.poPowerStuck===true,
      poEvidenceReason: ['power','soc-trend','soc-full','power-stuck','soc-window','soc-window-unknown','soc-recharged','soc-unconfirmed'].includes(raw.poEvidenceReason)?raw.poEvidenceReason:null,
      estimated: raw.estimated === true,
      retained: raw.source==='private-mqtt'&&raw.retained===true,
      moduleSocPercent: null
    };
    if(Object.prototype.hasOwnProperty.call(raw,'socUpdatedAt')){
      result.socUpdatedMs=isoTime(raw.socUpdatedAt);
      if(result.socUpdatedMs===null||result.socUpdatedMs>Date.now()||
        Math.abs(result.socUpdatedMs-stamp)>30000)result.socPercent=null;
    }
    if(Number.isFinite(raw.gridW)&&Math.abs(raw.gridW)<=30000)result.gridW=raw.gridW;
    if (Array.isArray(raw.moduleSocPercent) && raw.moduleSocPercent.length <= 10) {
      const modules = raw.moduleSocPercent.map(pct => number(pct, 0, 100));
      if (modules.every(pct => pct !== null)) result.moduleSocPercent = modules;
    }
    return result;
  }
  function isFresh(reading) {
    return Boolean(reading && Date.now() - reading.updatedMs <=
      (mode === 'published' ? PUBLISHED_MAX_AGE_MS : MAX_AGE_MS) &&
      Date.now() >= reading.updatedMs - 60000);
  }
  function workerFresh(value) {
    return Boolean(value && Date.now()-value.updatedMs<=readingAge(value) && Date.now()>=value.updatedMs-60000);
  }
  function fallbackFresh(value) {
    return Boolean(value && Date.now()-value.updatedMs<=PUBLISHED_MAX_AGE_MS && Date.now()>=value.updatedMs-60000);
  }
  // Persist only last measured PowerOcean data, not a live state or an estimate.
  function rememberPowerOcean(raw,emittedMs=null,persist=true){
    if(!raw||raw.estimated===true)return false;
    const separate=Object.prototype.hasOwnProperty.call(raw,'socUpdatedAt');
    // A power timestamp must never advance or roll back the SOC clock.
    const r=normaliseReading(separate&&raw.socUpdatedAt!==raw.updatedAt?
      {updatedAt:raw.socUpdatedAt,socPercent:raw.socPercent}:raw,emittedMs);
    if(!r||r.socPercent===null||!Number.isFinite(r.updatedMs)||r.updatedMs>Date.now()||Date.now()-r.updatedMs>=86400000)return false;
    const old=powerOceanHistory;
    if(r.updatedMs<=disputedSocMs||old&&old.updatedMs>r.updatedMs)return false;
    if(old&&old.updatedMs===r.updatedMs&&old.socPercent!==r.socPercent){
      disputedSocMs=r.updatedMs;
      powerOceanHistory=null;
      try{host.localStorage?.removeItem(POWER_OCEAN_CACHE_KEY);}catch(_){}
      return true;
    }
    if(old&&old.updatedMs===r.updatedMs&&old.socPercent===r.socPercent){
      for(const field of ['inputW','outputW','batteryW','solarW'])if(r[field]===null)r[field]=old[field];
    }
    const record={updatedAt:new Date(r.updatedMs).toISOString(),socPercent:r.socPercent,
      inputW:r.inputW,outputW:r.outputW,batteryW:r.batteryW,solarW:r.solarW};
    if(old&&old.updatedMs===r.updatedMs&&['socPercent','inputW','outputW','batteryW','solarW'].every(k=>old[k]===r[k]))return false;
    powerOceanHistory=r;
    if(persist)try{host.localStorage?.setItem(POWER_OCEAN_CACHE_KEY,JSON.stringify(record));}catch(_){}
    return true;
  }
  function cachedPowerOcean(){
    if(!enabled||mode!=='worker')return null;
    if(!powerOceanHistoryLoaded){
      powerOceanHistoryLoaded=true;
      try{rememberPowerOcean(JSON.parse(host.localStorage?.getItem(POWER_OCEAN_CACHE_KEY)||'null'),null,false);}catch(_){}
    }
    const r=powerOceanHistory;
    if(!r||Date.now()-r.updatedMs>=86400000||r.updatedMs>Date.now())return null;
    return {...r,freshCharge:r.updatedMs===verifiedPowerOceanMs&&Date.now()-r.updatedMs<=240000};
  }
  function lastKnownFor(key){
    if(mode!=='worker'||serverHistory===null||Date.now()-workerFrameMs>WORKER_MAX_AGE_MS)return undefined;
    const r=serverHistory.get(key);
    return r&&Date.now()-r.at<=86400000?{...r}:null;
  }
  function fallbackUsable(key,value){
    const h=lastKnownFor(key);
    return fallbackFresh(value)&&(!h||value.updatedMs>=h.at);
  }
  function expiredSoc(value){
    return value?.socUpdatedMs!=null && Date.now()-value.socUpdatedMs>readingAge(value);
  }
  const routerKey='dacha:d2';
  // A newer SOC can outlive a retained power pair. Never copy its watts.
  let routerSoc=null,routerTrend=null;
  function routerReading(row){
    const direction=routerTrend?.direction;
    if(!powerPair(row)&&row.source==='private-mqtt'&&
       ['holding','charging','discharging'].includes(direction)&&
       isoTime(routerTrend.updatedAt)===row.updatedMs&&row.updatedMs<=Date.now())
      return {...row,routerDirection:direction};
    return {...row};
  }
  function rememberRouterSoc(frame,emitted){
    routerTrend=frame.routerTrend??null;
    const r=frame.devices[routerKey],h=frame.lastKnown?.[routerKey];
    const mqtt=r?.source==='private-mqtt'&&!r.estimated;
    for(const sample of [mqtt?r:null,mqtt&&r.retained?r.socObservation:null,
       frame.mqttEnabled===true&&typeof h?.discharging==='boolean'?h:null]){
      if(!sample||sample.estimated||sample.source&&sample.source!=='private-mqtt')continue;
      const stamp=sample.socUpdatedAt===undefined?sample.updatedAt:sample.socUpdatedAt;
      const at=isoTime(stamp),soc=number(sample.socPercent,0,100);
      if(at===null||soc===null||at>emitted||at>Date.now()||Date.now()-at>86400000)continue;
      if(!routerSoc||at>routerSoc.updatedMs)
        routerSoc=normaliseReading({updatedAt:stamp,socPercent:soc,source:'private-mqtt',socOnly:true},emitted);
    }
  }
  function routerChargeOnly(key){
    if(key!==routerKey||!workerFresh(routerSoc)||routerSoc.updatedMs>Date.now())return false;
    const row=workerReadings.get(key),backup=fallbackReadings.get(key);
    return !workerFresh(row)&&routerSoc.updatedMs>(row?.updatedMs??0)&&
      !(fallbackUsable(key,backup)&&backup.updatedMs>=routerSoc.updatedMs);
  }
  function routerHistory(){
    if(mode!=='worker'||!routerSoc||routerSoc.updatedMs>Date.now()||Date.now()-routerSoc.updatedMs>86400000)return null;
    return {soc:routerSoc.socPercent,at:routerSoc.updatedMs};
  }
  const powerPair=r=>Number.isFinite(r?.inputW)&&Number.isFinite(r?.outputW);
  function routerBackup(key,primary,backup){
    // Never splice SOC and watts. Only a strictly newer, complete published
    // measurement can supersede a live partial packet.
    return key===routerKey&&workerFresh(primary)&&!powerPair(primary)&&
      powerPair(backup)&&!backup.estimated&&backup.updatedMs>primary.updatedMs&&
      backup.updatedMs<=Date.now()&&fallbackUsable(key,backup);
  }
  function reading(key) {
    if(mode==='worker') {
      const primary=workerReadings.get(key), backup=fallbackReadings.get(key);
      if(routerBackup(key,primary,backup))return {...backup};
      if(key===routerKey&&workerFresh(primary)){
        if(!powerPair(primary)&&workerFresh(routerSoc)&&routerSoc.updatedMs>primary.updatedMs)return routerReading(routerSoc);
        return routerReading(primary);
      }
      if(workerFresh(primary)){
        if(key==='dacha:dp3'&&expiredSoc(primary))
          return {...primary,socPercent:null,moduleSocPercent:null,runtimeMinutes:null,chargeMinutes:null};
        if(key==='home:po'){
          const stamp=primary.socUpdatedMs??primary.updatedMs;
          if(expiredSoc(primary)||stamp<=disputedSocMs||
            (powerOceanHistory?.updatedMs>stamp&&Number.isFinite(primary.socPercent)))
            return {...primary,socPercent:null,moduleSocPercent:null,chargeMinutes:null,runtimeMinutes:null};
        }
        return {...primary};
      }
      if(routerChargeOnly(key))return routerReading(routerSoc);
      if(riverChargeOnly(key))return {...riverCharge};
      return fallbackUsable(key,backup)?{...backup}:null;
    }
    // Expiry is checked per device, not only by the health of the SSE socket.
    const value = telemetry.get(key);
    return isFresh(value) ? { ...value } : null;
  }
  function graceReading(key) {
    if(!enabled||mode!=='worker'||!WORKER_KEYS.includes(key)||reading(key))return null;
    if(key==='home:po'){
      const r=cachedPowerOcean();
      return r&&Date.now()-r.updatedMs<=480000&&Number.isFinite(r.socPercent)&&
        (Number.isFinite(r.batteryW)||(Number.isFinite(r.inputW)&&Number.isFinite(r.outputW)))?r:null;
    }
    const now=Date.now();
    const candidates=[
      [workerReadings.get(key),readingAge(workerReadings.get(key))],
      [fallbackReadings.get(key),PUBLISHED_MAX_AGE_MS]
    ].filter(([r,ttl])=>r&&r.estimated!==true&&Number.isFinite(r.socPercent)&&
      !(key==='dacha:dp3'&&r.socUpdatedMs!=null&&r.socUpdatedMs!==r.updatedMs&&expiredSoc(r))&&
      now-r.updatedMs>ttl&&now-r.updatedMs<=ttl+DEVICE_GRACE_MS);
    const history=lastKnownFor(key);
    const latest=candidates.filter(([r])=>!history||r.updatedMs>=history.at)
      .sort((a,b)=>b[0].updatedMs-a[0].updatedMs)[0]?.[0];
    return latest?{...latest}:null;
  }
  function statusFor(key) {
    if (!enabled) return 'preview';
    if(mode==='worker') {
      if(routerBackup(key,workerReadings.get(key),fallbackReadings.get(key)))return 'published';
      if(workerFresh(workerReadings.get(key))||riverChargeOnly(key)||routerChargeOnly(key)) return 'live';
      if(fallbackUsable(key,fallbackReadings.get(key))) return 'published';
      return workerReadings.has(key)||fallbackReadings.has(key)?'stale':'waiting';
    }
    const value = telemetry.get(key);
    return !value ? 'waiting' : isFresh(value) ? (mode === 'published' ? 'published' : 'live') : 'stale';
  }
  function summary() {
    const present = DEVICE_KEYS.filter(key => ['live','published'].includes(statusFor(key))).length;
    return { status, mode, mqttEnabled, nextCollectionMs, nextCollectionEstimated, mqttCollectionMs, collectionChangedMs, lastError, present, total: DEVICE_KEYS.length, lastFrameMs: newestEmittedMs,
      unassigned: [...unassigned], checking: pollActive, nextCheckMs, checkStartedMs, checkFinishedMs, checkResult, checkId, resultUntilMs };
  }
  function refreshStatus() {
    if (!enabled) return;
    const freshCount = DEVICE_KEYS.filter(key => ['live','published'].includes(statusFor(key))).length;
    const next = freshCount ? (mode === 'worker' ? (DEVICE_KEYS.some(key=>statusFor(key)==='live')?'live':'published') : mode === 'published' ? 'published' : 'live') : newestEmittedMs ? 'stale' : 'connecting';
    status = next;
    const history=cachedPowerOcean();
    const signature = [status, revision, routerChargeOnly(routerKey), routerHistory()?.at, riverChargeOnly('solovky:r2'), expiredSoc(workerReadings.get('home:po')), expiredSoc(workerReadings.get('dacha:dp3')), history?.updatedMs??'', history?.freshCharge, ...DEVICE_KEYS.map(key => statusFor(key)+(graceReading(key)?':grace':''))].join('|');
    if (signature !== publishedSignature) {
      publishedSignature = signature;
      if(pollActive)pendingNotify=true;else notify();
    }
  }
  // A retransmission may omit watts. Keep the complete original only if
  // every reported field agrees and both packets identify the same sample.
  function incompleteDeltaRepeat(prior,value,raw) {
    if(!prior||prior.source!=='private-mqtt'||value.source!==prior.source||
      prior.updatedMs!==value.updatedMs||prior.socUpdatedMs!==value.socUpdatedMs||
      raw.socOnly===true||!Number.isFinite(prior.inputW)||!Number.isFinite(prior.outputW))return false;
    if(Number.isFinite(value.inputW)&&Number.isFinite(value.outputW))return false;
    return ['socPercent','inputW','outputW','operation','flowVersion','supplyMode','batteryW',
      'solarW','chargeMinutes','runtimeMinutes'].every(k=>raw[k]===undefined||raw[k]===prior[k]);
  }
  function incompleteRouterRepeat(prior,value,raw){
    // A partial frame can carry a derived 'unknown' operation. Compare the
    // underlying fields and the original clock, not that derived label.
    return prior?.source==='private-mqtt'&&value.source===prior.source&&
      isoTime(raw.updatedAt)===prior.updatedMs&&prior.socUpdatedMs===value.socUpdatedMs&&
      powerPair(prior)&&!powerPair(value)&&!prior.retained&&!value.retained&&
      !raw.socOnly&&value.socPercent===prior.socPercent&&value.socPercent!==null&&
      (!raw.operation||raw.operation==='unknown'||raw.operation===prior.operation)&&
      ['inputW','outputW','chargeMinutes','runtimeMinutes'].every(k=>raw[k]===undefined||raw[k]===prior[k]);
  }
  function transportReading(key,entry,emitted,primary,maxAge){
    if(!(primary?WORKER_KEYS.includes(key):KNOWN.has(key))||primary&&entry?.estimated===true)return null;
    const value=normaliseReading(entry,emitted);
    if(!value||Date.now()-value.updatedMs>(primary?readingAge(value):maxAge)||value.updatedMs>emitted+60000)return null;
    if(value.socPercent!==null)return value;
    if(!primary)return null;
    const pair=Number.isFinite(value.inputW)&&Number.isFinite(value.outputW);
    if(key==='home:po'&&(pair||Number.isFinite(value.batteryW)))return value;
    // Accept one genuine DP3 packet. Never combine a previous SOC with newer watts.
    if(key==='dacha:dp3'&&pair&&value.source==='private-mqtt'&&!value.retained&&
       isoTime(entry.updatedAt)!==null&&value.updatedMs<=Math.min(emitted,Date.now()))
      return {...value,moduleSocPercent:null,runtimeMinutes:null,chargeMinutes:null};
    return null;
  }
  function acceptWorkerFrame(raw, source) {
    if(!enabled||!raw||raw.version!==1||raw.mode!==(source==='worker'?'worker-poll':'scheduled')||!raw.devices||typeof raw.devices!=='object'||Array.isArray(raw.devices))return false;
    const emitted=isoTime(raw.emittedAt), primary=source==='worker', maxAge=primary?WORKER_MAX_AGE_MS:PUBLISHED_MAX_AGE_MS;
    if(emitted===null||Date.now()-emitted>maxAge||emitted<(primary?workerFrameMs:fallbackFrameMs))return false;
    if(primary){
      acceptActual(raw.actual);
      mqttEnabled=raw.mqttEnabled===true;
      const due=Date.parse(raw.nextCollectionAt??''), collection=isoTime(raw.mqttCollectionAt);
      if(mqttEnabled){
        const newer=collection!==null&&(mqttCollectionMs===null||collection>mqttCollectionMs);
        const hasDue=Number.isFinite(due)&&due<=Date.now()+180000&&(collection===null||due>collection);
        if(hasDue&&(newer||nextCollectionEstimated||nextCollectionMs===null||due>=nextCollectionMs)){
          nextCollectionMs=due;nextCollectionEstimated=false;
        }else if(newer&&!hasDue&&(nextCollectionMs===null||nextCollectionMs<=collection)){
          // Estimate only from a genuinely new collection, not from each cache
          // response. If the estimate expires we show the actual cache retry.
          nextCollectionMs=collection+120000;nextCollectionEstimated=true;
        }
        if(newer){
          if(mqttCollectionMs!==null&&raw.connection!=='unavailable')collectionChangedMs=Date.now();
          mqttCollectionMs=collection;
        }
      }else{nextCollectionMs=null;nextCollectionEstimated=false;mqttCollectionMs=null;collectionChangedMs=null;}
    }
    if(primary){
      rememberRiverCharge(raw.devices['solovky:r2'],emitted);
      cachedPowerOcean(); // Load the prior browser record before comparing timestamps.
      const cache=raw.cachedPowerOcean;
      let changed=rememberPowerOcean(cache?.socOnly===true?
        {socPercent:cache.socPercent,updatedAt:cache.socUpdatedAt??cache.updatedAt,estimated:cache.estimated}:cache);
      const known=raw.lastKnown?.['home:po'];
      if(known)changed=rememberPowerOcean({socPercent:known.socPercent,updatedAt:known.socUpdatedAt??known.updatedAt,estimated:known.estimated})||changed;
      const po=raw.devices['home:po'];
      // Cache genuine live samples only if their original timestamp passes live checks.
      const candidate=normaliseReading(po,emitted);
      if(candidate&&workerFresh(candidate)&&candidate.updatedMs<=emitted+60000)
        changed=rememberPowerOcean(po,emitted)||changed;
      // Only a genuine, clocked gateway observation can verify the cached
      // value. The frame timestamp and a local cache hit are insufficient.
      for(const sample of [cache, po]){
        if(sample?.source!=='private-mqtt'||sample.estimated===true||!powerOceanHistory)continue;
        const stamp=isoTime(sample.socUpdatedAt??sample.updatedAt);
        if(stamp!==null&&stamp<=emitted&&stamp===powerOceanHistory.updatedMs&&
            sample.socPercent===powerOceanHistory.socPercent&&stamp>disputedSocMs)
          verifiedPowerOceanMs=stamp;
      }
      if(changed)revision++;
    }
    if(primary&&raw.connection!=='unavailable')rememberRouterSoc(raw,emitted);
    if(raw.connection==='unavailable'){refreshStatus();return false;}
    const signature=JSON.stringify(raw);
    if(signature===(primary?workerSignature:fallbackSignature))
      return Object.entries(raw.devices).some(([key,entry])=>transportReading(key,entry,emitted,primary,maxAge));
    const next=new Map(primary?workerReadings:fallbackReadings);
    let usable=0;
    for(const [key,entry] of Object.entries(raw.devices)){
      const value=transportReading(key,entry,emitted,primary,maxAge);
      if(!value)continue;
      const prior=next.get(key);
      if(primary&&key===routerKey&&incompleteRouterRepeat(prior,value,entry)){usable++;continue;}
      if((!prior||prior.updatedMs<=value.updatedMs)&&
        !(primary&&key==='dacha:dp3'&&incompleteDeltaRepeat(prior,value,entry)))next.set(key,value);
      usable++;
    }
    const allowed=new Set(['unavailable','unsupported','unassigned','readable','not_listed','api_error','invalid_data','rate_limited']);
    const avail=Object.fromEntries(Object.entries(raw.availability||{}).filter(([key,val])=>KNOWN.has(key)&&allowed.has(val)));
    if(primary){
      workerReadings=next;workerAvailability=avail;workerFrameMs=emitted;workerSignature=signature;
      serverHistory=null;
      if(raw.lastKnown&&typeof raw.lastKnown==='object'&&!Array.isArray(raw.lastKnown)){
        serverHistory=new Map();
        for(const [key,r] of Object.entries(raw.lastKnown)){
          const at=isoTime(r?.updatedAt),soc=number(r?.socPercent,0,100);
          if(WORKER_KEYS.includes(key)&&at!==null&&soc!==null&&typeof r.discharging==='boolean')
            serverHistory.set(key,{at,soc,draining:r.discharging});
        }
      }
    }
    else{fallbackReadings=next;fallbackAvailability=avail;fallbackFrameMs=emitted;fallbackSignature=signature;unassigned=Array.isArray(raw.unassigned)?raw.unassigned.filter(key=>KNOWN.has(key)&&key.startsWith('unassigned:')):[];}
    newestEmittedMs=Math.max(workerFrameMs,fallbackFrameMs);
    revision++;refreshStatus();return usable>0;
  }
  function acceptFrame(raw) {
    if(mode==='worker')return acceptWorkerFrame(raw,raw?.mode==='worker-poll'?'worker':'fallback');
    if (!enabled || !raw || raw.version !== 1 ||
        !raw.devices || typeof raw.devices !== 'object' || Array.isArray(raw.devices)) return false;
    const emittedMs = isoTime(raw.emittedAt);
    if (emittedMs === null || Date.now() - emittedMs > (mode === 'published' ? PUBLISHED_MAX_AGE_MS : MAX_AGE_MS) ||
        emittedMs < newestEmittedMs) return false;
    // Skip duplicate published frames; keep live stream events independent.
    const frameSignature = mode === 'published' ? JSON.stringify(raw) : null;
    if (frameSignature !== null && frameSignature === acceptedPublishedFrame) return false;
    let changed = false;
    const next = mode === 'published' ? new Map() : new Map(telemetry);
    for (const [key, entry] of Object.entries(raw.devices)) {
      if (!KNOWN.has(key)) continue; // Unknown devices cannot contaminate another location.
      const value = normaliseReading(entry, emittedMs);
      if (!value || (next.has(key) && next.get(key).updatedMs > value.updatedMs)) continue;
      next.set(key, value);
      changed = true;
    }
    if (mode === 'published') {
      const allowed = new Set(['unavailable','unsupported','unassigned','readable',
          'not_listed','api_error','invalid_data','rate_limited']);
      availability = Object.fromEntries(Object.entries(raw.availability || {})
        .filter(([key,val]) => KNOWN.has(key) && allowed.has(val)));
      unassigned = Array.isArray(raw.unassigned)
        ? raw.unassigned.filter(key => KNOWN.has(key) && key.startsWith('unassigned:')) : [];
      changed = true;
    }
    if (!changed) return false;
    telemetry = next;
    newestEmittedMs = emittedMs;
    if (frameSignature !== null) acceptedPublishedFrame = frameSignature;
    revision++;
    lastError = null;
    refreshStatus();
    return true;
  }
  // Bound both fetching and parsing, including browsers without AbortSignal.timeout.
  // A slow upstream must not hold the entire polling loop open indefinitely.
  async function boundedJson(url,timeoutMs,backup=false){
    const controller=typeof AbortController==='function'?new AbortController():null;
    let timer;
    try{
      return await Promise.race([
        (async()=>{
          const options={cache:'no-store',credentials:'omit'};
          if(controller)options.signal=controller.signal;
          const cached=backup&&fallbackCache;
          if(cached)options.headers={'If-None-Match':cached.tag};
          const response=await fetch(url,options);
          if(response.status===304&&cached)return cached;
          if(!response.ok)throw new Error('HTTP '+response.status);
          const frame=await response.json();
          return backup?{tag:response.headers?.get?.('ETag'),frame}:frame;
        })(),
        new Promise((_,reject)=>{timer=setTimeout(()=>{controller?.abort();reject(new Error('snapshot-timeout'));},timeoutMs);})
      ]);
    }finally{if(timer!==undefined)clearTimeout(timer);}
  }
  let routerBackupCheckedAt=null;
  async function getWorkerSnapshot(id) {
    let primaryOk=false, fallbackOk=false;
    try{
      const frame=await boundedJson(snapshotUrl,25000);
      if(id!==checkId)return false;
      primaryOk=acceptWorkerFrame(frame,'worker');
    }catch(_){}
    if(id!==checkId)return false;
    lastError=primaryOk?null:'worker-unavailable';
    // The check indicator can finish later. Do not block the first real
    // readings on its animation or a slow backup for an unrelated station.
    if(checkId===1&&primaryOk&&pendingNotify&&!hidden()){
      pendingNotify=false;
      notify({kind:'initial'});
    }
    // Check the published backup before the router expires between polls.
    const router=workerReadings.get(routerKey);
    const routerNeedsBackup=workerFresh(router)&&
      (routerBackupCheckedAt===null||Date.now()-routerBackupCheckedAt>=pollDelay())&&
      (!powerPair(router)||
      Date.now()+pollDelay()-router.updatedMs>readingAge(router));
    if(!primaryOk||routerNeedsBackup||OFFICIAL_KEYS.some(key=>!workerFresh(workerReadings.get(key))||workerAvailability[key]!=='readable')){
      try{
        routerBackupCheckedAt=Date.now();
        const backup=await boundedJson(fallbackUrl+'?t='+Math.floor(Date.now()/20000),10000,true);
        if(id!==checkId)return false;
        fallbackOk=acceptWorkerFrame(backup.frame,'fallback');
        fallbackCache=fallbackOk&&backup.tag?backup:null;
      }catch(_){if(id!==checkId)return false;fallbackCache=null;}
    }
    refreshStatus();
    return primaryOk||fallbackOk;
  }
  function getSnapshot() {
    if(!enabled||!snapshotUrl||hidden())return;
    if(snapshotInFlight)return snapshotInFlight;
    cancelPoll();
    const id=++checkId;
    checkStartedMs=Date.now();checkFinishedMs=null;checkResult=null;resultUntilMs=null;
    pollActive=true;pendingNotify=false;
    // Later checks publish primary and fallback together after the minimum visible check.
    snapshotInFlight=(async()=>{
      let ok=false;
      try {
        if(mode==='worker')ok=await getWorkerSnapshot(id);
        else {
          const cacheBust=mode==='published'?('?t='+Math.floor(Date.now()/20000)):'';
          const frame=await boundedJson(snapshotUrl+cacheBust,15000);
          if(id!==checkId)return;
          const accepted=acceptFrame(frame);
          const duplicate=mode==='published'&&JSON.stringify(frame)===acceptedPublishedFrame;
          ok=Boolean((accepted||duplicate)&&frame.connection!=='unavailable'&&Object.keys(frame.devices||{}).some(key=>KNOWN.has(key)&&normaliseReading(frame.devices[key],Date.parse(frame.emittedAt))?.socPercent!=null));
        }
      }catch(_){if(id!==checkId)return;lastError='snapshot-unavailable';ok=false;}
      if(id!==checkId)return;
      const remaining=MIN_CHECK_MS-(Date.now()-checkStartedMs);
      if(remaining>0&&!hidden())await new Promise(resolve=>setTimeout(resolve,remaining));
      if(id!==checkId)return;
      checkFinishedMs=Date.now();checkResult=ok?'ok':'failed';resultUntilMs=checkFinishedMs+RESULT_MS;
      pollActive=false;snapshotInFlight=null;
      const changed=pendingNotify;pendingNotify=false;
      schedulePoll();
      if(changed)notify({kind:'poll',checkId:id});
      notifyPoll();
    })();
    notifyPoll();
    return snapshotInFlight;
  }
  // Navigation is a read-only cache refresh, not a new upstream MQTT collection.
  // Use the existing in-flight request and avoid repeated network requests when
  // switching quickly between locations; scheduled polling remains authoritative.
  function refreshForLocation(keys=[]){
    if(!enabled||hidden())return;
    refreshStatus();
    if(snapshotInFlight)return snapshotInFlight;
    const missing=Array.isArray(keys)&&keys.some(key=>KNOWN.has(key)&&!reading(key));
    const elapsed=checkFinishedMs===null?Infinity:Date.now()-checkFinishedMs;
    if(elapsed<(missing?2000:5000))return;
    return getSnapshot();
  }
  function connectStream() {
    if (!enabled || !streamUrl || typeof EventSource === 'undefined') return;
    if (eventSource) eventSource.close();
    // SSE auto-reconnects; only an authenticated, read-only gateway may publish data.
    eventSource = new EventSource(streamUrl, { withCredentials: false });
    const consume = event => {
      try { acceptFrame(JSON.parse(event.data)); } catch (_) { lastError = 'invalid-frame'; }
    };
    eventSource.addEventListener('telemetry', consume);
    eventSource.onmessage = consume;
    eventSource.onerror = () => { lastError = 'stream-disconnected'; refreshStatus(); };
    eventSource.onopen = () => { lastError = null; refreshStatus(); getSnapshot(); };
  }
  function validUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return false;
    try {
      const parsed = new URL(value, host.location.href);
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password &&
        parsed.searchParams.toString() === '' && !parsed.hash;
    } catch (_) { return false; }
  }
  async function start() {
    if(started)return;started=true;
    try {
      const early = host.initialEcoFlowConfig;
      delete host.initialEcoFlowConfig;
      let config = early ? await early : null;
      if (!config) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller && setTimeout(() => controller.abort(), 8000);
        try {
          const response = await fetch('./ecoflow-live-config.json', { cache: 'no-store', signal: controller?.signal });
          if (!response.ok) throw new Error('Configuration unavailable');
          config = await response.json();
        } finally {
          if (controller) clearTimeout(timer);
        }
      }
      if (config.enabled !== true) { status = 'preview'; notify(); return; }
      mode = config.mode === 'worker' ? 'worker' : config.mode === 'published' ? 'published' : 'stream';
      if (!validUrl(config.snapshotUrl) || (mode === 'stream' && !validUrl(config.streamUrl)))
        throw new Error('Invalid read-only gateway URLs');
      if (mode === 'published' && new URL(config.snapshotUrl, host.location.href).origin !== host.location.origin)
        throw new Error('Published snapshot must be same-origin');
      if(mode==='worker'){
        if(config.snapshotUrl!==WORKER_URL||config.fallbackUrl!=='./ecoflow-snapshot.json'||config.streamUrl!=='')throw new Error('Invalid Worker configuration');
        fallbackUrl=new URL(config.fallbackUrl,host.location.href).href;
      }
      enabled = true;
      snapshotUrl = new URL(config.snapshotUrl, host.location.href).href;
      streamUrl = mode === 'stream' ? new URL(config.streamUrl, host.location.href).href : null;
      status = 'connecting';
      notify();
      // Install before the first poll: iOS can suspend even during startup.
      let lastWake=-Infinity;
      function wake(){
        if(hidden()||Date.now()-lastWake<1000)return;
        lastWake=Date.now();
        refreshStatus();
        // A suspended timer cannot enforce the HTTP timeout. Supersede the
        // old check and fence late responses with the new check ID.
        if(snapshotInFlight&&Date.now()-checkStartedMs>35000)snapshotInFlight=null;
        return getSnapshot();
      }
      host.document?.addEventListener?.('visibilitychange',()=>{
        if(hidden()){cancelPoll();notifyPoll();lastWake=-Infinity;}
        else return wake();
      });
      host.addEventListener?.('pageshow',event=>{if(event.persisted)return wake();});
      host.addEventListener?.('focus',()=>{if(Date.now()-checkStartedMs>15000)return wake();});
      host.addEventListener?.('online',wake);
      await getSnapshot();
      if (mode === 'stream') connectStream();
      setInterval(()=>{
        refreshStatus();
        if(!hidden()&&!snapshotInFlight&&(pollTimer===null||(Number.isFinite(nextCheckMs)&&Date.now()>nextCheckMs+5000)))getSnapshot();
      }, RECONNECT_CHECK_MS);
      if(!snapshotInFlight&&pollTimer===null&&!hidden())schedulePoll();
    } catch (error) {
      cancelPoll();enabled = false; status = 'error'; lastError = 'configuration-error'; notify();
    }
  }
  function acceptActual(raw){
    if(!raw||raw.version!==1||!raw.locations||typeof raw.locations!=='object')return;
    const locations={};
    // A partial response cannot erase valid UTC days. A valid all-zero day is an explicit correction.
    const end=Math.floor(Date.now()/86400000)*86400000;
    function recent(previous,incoming,pattern){
      const out={};
      for(let i=2;i>=0;i--){
        const day=new Date(end-i*86400000).toISOString().slice(0,10);
        const value=incoming?.[day];
        if(typeof value==='string'&&pattern.test(value))out[day]=value;
        else if(previous?.[day])out[day]=previous[day];
      }
      return out;
    }
    for(const key of ['dacha','home','solovky']){
      const prior=actualHistory?.locations?.[key];
      const days=recent(prior?.days,raw.locations[key]?.days,/^[012345]{1440}$/);
      const coverage=recent(prior?.coverage,raw.locations[key]?.coverage,/^[01]{1440}$/);
      locations[key]={days,...(key==='home'&&raw.locations[key]?.atReserve===true&&Number.isFinite(raw.locations[key].emptySince)?{atReserve:true}:{}),...(Number.isFinite(raw.locations[key]?.emptySince)?{emptySince:raw.locations[key].emptySince}:{}),lastAt:number(raw.locations[key]?.lastAt,0,Date.now()+60000),coverageAt:number(raw.locations[key]?.coverageAt,0,Date.now()+60000),coverage};
    }
    const next={version:1,locations,generatorSince:Object.hasOwn(raw,'generatorSince')?number(raw.generatorSince,0,Date.now()+60000):actualHistory?.generatorSince??null};
    for(const [k,v] of Object.entries(raw.dischargeRates??{})){
      if(KNOWN.has(k)&&Number.isFinite(v)&&v>=0&&v<=100)(next.dischargeRates??={})[k]=v;
    }
    const sig=JSON.stringify(next);
    if(sig===actualSignature)return;
    actualSignature=sig;actualHistory=next;
    host.dispatchEvent?.(new CustomEvent('svitlo:actual-update'));
  }
  async function generatorAccounting(action,token){
    if(!/^[a-f0-9]{64}$/i.test(token??''))throw Error('admin-key');
    const response=await fetch(new URL('/actual-generator',WORKER_URL).href,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(action),cache:'no-store',redirect:'error'});
    if(!response.ok)throw Error(response.status===401?'admin-key':'generator-accounting');
    acceptActual(await response.json());
  }
  function subscribe(fn) {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }
  host.NasheSvitloEcoFlowLive = Object.freeze({
    start, subscribe, reading, graceReading, statusFor, summary, refreshForLocation, lastKnownFor, routerHistory, cachedPowerOcean, actual:()=>actualHistory,generatorAccounting,
    subscribePoll(fn){pollSubscribers.add(fn);return ()=>pollSubscribers.delete(fn);},
    availabilityFor: key => mode==='worker'?(statusFor(key)==='published'?fallbackAvailability[key]||'readable':workerAvailability[key]||fallbackAvailability[key]||'unavailable'):availability[key] || 'unavailable',
    // For deterministic tests only; never exposed as a control to the UI.
    acceptFrame, deviceKeys: DEVICE_KEYS
  });
  // Deferred transport runs after parsing, while the larger card script may still be loading.
  // start() is idempotent. Cards read the latest frame when they mount.
  if (host.initialEcoFlowConfig && !hidden()) void start();
})(window);
