/* EcoFlow static data model until cloud telemetry is connected; no remote commands. */
(function () {
  'use strict';

  // Initial numeric UI values are static until EcoFlow telemetry is connected; never claim they are live.
  // capacityWh contains nominal manufacturer capacity, never inverter output.
  const demoInventory = Object.freeze({
    dacha: {
      name: 'Дача', space: 'Дача',
      devices: [
        // DELTA Pro 3 + one compatible 4096 Wh Smart Extra Battery; solar input rating is separate from capacity.
        { name: 'DELTA Pro 3', capacityWh: 4096, pct: 84, inputW: 0, outputW: 620, type: 'station', id: 'dp3', operation: 'discharging',
          solar: { maxW: 2600, highMaxW: 1600, lowMaxW: 1000, currentW: 1240, highW: 820, lowW: 420, todayWh: 4800, connected: false } },
        // Same stationary backup system, but a distinct physical battery for location-level totals.
        // Percentage mirrors the main station as a placeholder until real EcoFlow telemetry exists.
        { name: 'Smart Extra Battery DELTA Pro 3', capacityWh: 4096, pct: 84, type: 'battery',
          parent: 'DELTA Pro 3', parentId: 'dp3', id: 'dp3eb', operation: 'discharging' },
        { name: 'DELTA 3 Plus', capacityWh: 1024, pct: 92, inputW: 120, outputW: 38, type: 'station', id: 'd3p', operation: 'charging' },
        { name: 'DELTA 2', capacityWh: 1024, pct: 64, inputW: 0, outputW: 75, type: 'station', id: 'd2', operation: 'discharging' },
        { name: 'RIVER 3 Wireless', capacityWh: 286, pct: 29, inputW: 0, outputW: 12, type: 'station', id: 'r3pw', operation: 'discharging' }
      ]
    },
    home: {
      name: 'Дім', space: 'Квартира',
      devices: [
        { name: 'PowerOcean', capacityWh: 5000, inverterKw: 6, systemPowerKw: 6, batteryCount: 1, pct: 67, inputW: 300, outputW: 760, type: 'system', id: 'po', operation: 'discharging' }
      ]
    },
    solovky: {
      name: 'Соловко', space: 'Соловко',
      devices: [
        { name: 'DELTA 2', capacityWh: 1024, pct: 54, inputW: 0, outputW: 125, type: 'station', id: 'd2', operation: 'discharging' },
        { name: 'Додаткова батарея DELTA 2', capacityWh: 1024, pct: 49, type: 'battery', parent: 'DELTA 2', parentId: 'd2', id: 'd2eb', operation: 'discharging' },
        { name: 'RIVER 2', capacityWh: 256, pct: 18, inputW: 0, outputW: 26, type: 'station', id: 'r2', operation: 'discharging' }
      ]
    },
    naumenky: {
      name: 'Науменко', space: 'Науменко',
      devices: [
        { name: 'DELTA 2', capacityWh: 1024, pct: 71, inputW: 93, outputW: 93, type: 'station', id: 'd2', operation: 'holding' }
      ]
    }
  });

  // Specifications are local. Dynamic values are supplied only by a read-only
  // gateway with validated, freshness-checked, location-scoped telemetry.
  const live = window.NasheSvitloEcoFlowLive || null;
  const HOME_RESERVE=10;
  let inventory = demoInventory;
  let liveMode = true;
  // Supported by our authenticated official API publisher. Keep expected cards
  // on temporary failures, never include permanently unsupported inventory in totals.
  const monitoredKeys = new Set(['dacha:dp3','dacha:d2','solovky:d2','naumenky:d2']);
  function monitoredDevices(key, devices) {
    const active = new Set(devices.filter(d => d.type !== 'battery' &&
      (monitoredKeys.has(key+':'+d.id) || live?.summary?.()?.mqttEnabled===true || Number.isFinite(live?.reading(key+':'+d.id)?.socPercent)||Boolean(live?.graceReading?.(key+':'+d.id))||(key==='home'&&d.id==='po'&&live?.cachedPowerOcean?.())))
      .map(d => d.id));
    return devices.filter(d => active.has(d.id) || (d.type === 'battery' && active.has(d.parentId)));
  }
  // Static load labels are location-scoped, not inferred from telemetry.
  const devicePurpose = Object.freeze({
    'dacha:dp3':'Живлення будинку',
    'dacha:d2':'Головний роутер',
    'dacha:d3p':'PlayStation 5 & MacBook',
    'dacha:r3pw':'Додатковий роутер',
    'home:po':'Квартира',
    'solovky:d2':'Квартира',
    'solovky:r2':'Роутер',
    'naumenky:d2':'Роутер і телевізор'
  });
  function purposeLabel(d) {
    const label=devicePurpose[activeEcoLocation+':'+d.id];
    if(!label)return '';
    const purpose='<span class="eco-device-purpose">'+textEscape(label)+'</span>';
    if(activeEcoLocation==='dacha'&&d.id==='dp3')return '<span class="eco-purpose-help">'+purpose+helpButton('АВР · CEE 16 А (IEC 60309), 230 В. AC заряджання до 2 900 W. Вихід станції до 4 000 W; через 16 А лінію номінально до 3 680 W (фактичний тривалий ліміт залежить від захисту й кабелю).','Схема резервного живлення Дачі')+'</span>';
    return purpose;
  }
  const fmtSoc = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });
  const pctLabel = value => Number.isFinite(value) ? fmtSoc.format(value) + '%' : '—';
  const wattsLabel = value => Number.isFinite(value) ? value + ' W' : '—';
  // Local-only SOC trend survives page refreshes; it never invents an output wattage.
  const socBaseline = new Map();
  const socMemoryKey = key => 'nashe-svitlo-ecoflow-soc-v1:' + key;
  function readSocBaseline(key) {
    if (socBaseline.has(key)) return socBaseline.get(key);
    try {
      const saved = JSON.parse(window.localStorage?.getItem(socMemoryKey(key)) || 'null');
      if (saved && Number.isFinite(saved.soc) && Number.isFinite(saved.at) &&
          Date.now()>=saved.at && Date.now()-saved.at<=3*3600000) {
        socBaseline.set(key,saved);
        return saved;
      }
    } catch (_) {}
    return null;
  }
  function rememberSoc(key,reading) {
    socBaseline.set(key,reading);
    try { window.localStorage?.setItem(socMemoryKey(key),JSON.stringify(reading)); } catch (_) {}
  }
  // User-configured charge maintenance profile, not a setting read from EcoFlow.
  // External input is evidence of power at the station; a timetable is not.
  const maintenanceProfiles=Object.freeze({
    'dacha:d3p':Object.freeze({target:80,cycleDrop:3,socTolerance:0.5,maxDeficitW:30})
  });
  function chargeMaintenance(key,value){
    const p=maintenanceProfiles[key];
    if(!p||!Number.isFinite(value?.socPercent)||!Number.isFinite(value.inputW)||!Number.isFinite(value.outputW))return false;
    if(value.socPercent<p.target-p.cycleDrop-p.socTolerance||value.socPercent>p.target)return false;
    // While supplied, small cycling deficits and charging within the configured
    // maintenance band are normal. Above the target use ordinary power flow.
    // Never hide discharge with zero external input and a nonzero load.
    if(value.inputW<=2)return false;
    return value.outputW-value.inputW<=p.maxDeficitW;
  }
  const HOUSE_TRICKLE_W=50; // Dacha DP3: small net battery draw is not a reliable outage signal.
function powerOceanFlow(r){
 const valid=v=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=30000;
 const mode=w=>w>2?'charging':w< -2?'discharging':'holding';
 if(!r||r.estimated===true)return {state:'unknown',watts:null,inferred:false};
 if(r.poEvidenceVersion===1&&r.poPowerStuck){
  const uncertain=r.operation!=='holding'&&(r.supplyMode==='0'||['soc-window-unknown','soc-unconfirmed'].includes(r.poEvidenceReason));
  const state=uncertain?'unknown':r.operation==='charging'&&r.socPercent===100?'holding':r.operation;
  return {state:['charging','discharging','holding'].includes(state)?state:'unknown',watts:null,inferred:true,powerStuck:true};
 }
 const grid=valid(r.gridW)?r.gridW:valid(r.inputW)&&r.inputW>=0?r.inputW:null;
 const home=valid(r.homeW)&&r.homeW>=0?r.homeW:valid(r.outputW)&&r.outputW>=0?r.outputW:null;
 const solar=valid(r.solarW)&&r.solarW>=0?r.solarW:null;
 const battery=valid(r.batteryW)?r.batteryW:null;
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
function dp3AtDischargeLimit(r){
 return r?.estimated!==true&&Number.isFinite(r?.socPercent)&&r.socPercent>=0&&r.socPercent<=6&&r.inputW===0&&r.outputW===0;
}
  function solovkyOperation(value){
    const i=value?.inputW,o=value?.outputW;
    if(value?.estimated===true||!Number.isFinite(i)||!Number.isFinite(o)||i<0||o<0)return 'unknown';
    if(o===0&&i===0)return 'holding';
    if(o===0&&i>=200)return 'charging';
    if(o>0&&i<=o*0.75)return 'discharging';
    return 'unknown';
  }
  function operationFromReading(key,value) {
    if (!value) return {state:'unknown',inferred:false};
    const state=value.operation||'unknown',at=value.updatedMs||Date.parse(value.updatedAt||'')||Date.now();
    const soc=value.socPercent;
    // Router card only. Missing fields are never equivalent to measured zero.
    if(key==='dacha:d2'){
      const {inputW:i,outputW:o}=value;
      if(!Number.isFinite(i)||!Number.isFinite(o)){
        const trend=value.routerDirection;
        const inferred=['charging','discharging','holding'].includes(trend);
        return {state:inferred?trend:'unknown',inferred,routerPartial:true};
      }
      if(i===0&&o===0)return {state:'holding',inferred:false,zeroFlow:true};
      return {state:i-o>2?'charging':o-i>2?'discharging':'holding',inferred:false};
    }
    if(key==='home:po')return powerOceanFlow(value);
    if(key==='solovky:d2')return {state:solovkyOperation(value),inferred:false};
    if(key==='solovky:r2'&&(!Number.isFinite(value.inputW)||!Number.isFinite(value.outputW)))
      return {state:'unknown',inferred:false,partialRiver:true};
    if (!Number.isFinite(soc)||!Number.isFinite(at)) return {state,inferred:false};
    if(key==='dacha:dp3'&&value.estimated!==true){
      // Live DP3 mode is computed by the same gateway used by Telegram.
      // The published fallback uses entry thresholds without hysteresis history.
      if(!Number.isFinite(value.inputW)||!Number.isFinite(value.outputW))return {state:'unknown',inferred:false};
      const net=value.inputW-value.outputW;
      const mode=value.flowVersion===1?state:net>=25?'charging':net< -HOUSE_TRICKLE_W?'discharging':'holding';
      return {state:mode,inferred:false,houseTrickle:mode==='holding'&&net< -2,
        zeroFlow:mode==='holding'&&value.inputW===0&&value.outputW===0};
    }
    if(chargeMaintenance(key,value))return {state:'holding',inferred:false,maintenance:true};
    const prev=readSocBaseline(key),idleWatts=value.inputW===0&&value.outputW===0;
    // A drop during a preceding active load must not be mistaken for a new
    // zero-watt discharge. Establish a separate zero-watt observation window.
    const falling=idleWatts&&prev?.idle===true&&at>prev.at+5*60000&&at-prev.at<=3*3600000&&prev.soc-soc>=0.5;
    if (!prev||at>prev.at&&(prev.idle!==idleWatts||soc>prev.soc+0.1||!idleWatts||at-prev.at>3*3600000))
      rememberSoc(key,{soc,at,idle:idleWatts});
    if (idleWatts) {
      // Downstream UPS devices normally rest near their charge limit. This is
      // a provisional UI classification, not evidence that mains is present.
      // Keep the baseline across repeated polls so a substantial SOC drop wins.
      const secondary=['dacha:d3p','dacha:r3pw'].includes(key);
      const nearLimit=(soc>=77.5&&soc<=80.5)||(soc>=99&&soc<=100);
      const meaningfulDrop=prev?.idle===true&&at>=prev.at&&at-prev.at<=3*3600000&&prev.soc-soc>=2;
      if(secondary&&nearLimit&&!meaningfulDrop&&value.estimated!==true)
        return {state:'holding',inferred:true,maintenance:true,restingAtLimit:true};
      const lowLoad=falling||Boolean(secondary&&meaningfulDrop);
      return {state:lowLoad?'holding':'unknown',inferred:false,lowLoad,zeroFlow:!lowLoad};
    }
    if(Number.isFinite(value.inputW)&&Number.isFinite(value.outputW)){
      const net=value.inputW-value.outputW;
      return {state:net>2?'charging':net< -2?'discharging':'holding',inferred:false};
    }
    return {state,inferred:false};
  }
  // One shared UI state for both the EcoFlow card and the live Fact graph.
  // The transport owns freshness; published fallback is only current within
  // the normal official API window, not its longer historical display window.
  window.NasheSvitloActualFlow = key => {
    const value=live?.reading?.(key),status=live?.statusFor?.(key);
    if(!value||value.source==='official-api'||value.estimated===true||!Number.isFinite(value.updatedMs)||(key!=='home:po'&&!Number.isFinite(value.socPercent))||
       (!(key==='home:po'&&Number.isFinite(value.batteryW))&&(!Number.isFinite(value.inputW)||!Number.isFinite(value.outputW))))return null;
    const age=Date.now()-value.updatedMs;
    if(age< -60000||age>(value.source==='private-mqtt'&&status==='live'?240000:150000)||!['live','published'].includes(status))return null;
    // Graph state denotes supply inference, not literal battery watts. A
    // reserve-limited DP3 with no flow is an outage, while its card stays truthful.
    if(key==='dacha:dp3'&&dp3AtDischargeLimit(value))return {state:'discharging',updatedMs:value.updatedMs,atDischargeLimit:true};
    const flow=operationFromReading(key,value);
    if(value.supplyMode==='0')return null;
    if(value.supplyMode==='2')return {state:'discharging',updatedMs:value.updatedMs};
    if(value.supplyMode==='1')return {state:flow.state==='charging'?'charging':'holding',updatedMs:value.updatedMs};
    return {state:flow.state,updatedMs:value.updatedMs};
  };
  // Bounded presentation estimate only; never counted as a fresh observation.
  window.NasheSvitloHomeGraphFlow=()=>{
    const current=window.NasheSvitloActualFlow('home:po');
    if(current)return current;
    // Never derive a fresh Home state from the historical SOC/power cache.
    return null;
  };
  // Keep only timestamped actual readings, never a synthetic zero. Local storage
  // survives reloads; inferred depletion is not an API reading or an online device.
  const depletionHistory=new Map(), depletionKey=k=>'nashe-svitlo-last-reading-v1:'+k;
  function lastActual(k){
    if(depletionHistory.has(k))return depletionHistory.get(k);
    try{const r=JSON.parse(window.localStorage?.getItem(depletionKey(k))||'null');
      if(r&&Number.isFinite(r.at)&&Number.isFinite(r.soc)&&r.soc>=0&&r.soc<=100){depletionHistory.set(k,r);return r;}
    }catch(_){}
    return null;
  }
  function depletionEvidence(k,value,flow,now=Date.now()){
    const server=live?.lastKnownFor?.(k);
    const prev=server===undefined?lastActual(k):server;
    if(value&&Number.isFinite(value.socPercent)&&value.estimated!==true&&Number.isFinite(value.updatedMs)&&value.updatedMs<=now+60000&&(!prev||value.updatedMs>prev.at)){
      const r={at:value.updatedMs,soc:value.socPercent,draining:flow.state==='discharging'||flow.houseTrickle===true};
      if(server===undefined){depletionHistory.set(k,r);
      try{window.localStorage?.setItem(depletionKey(k),JSON.stringify(r));}catch(_){}}
      return null;
    }
    if(value)return null;
    // Don't infer depletion during a general telemetry outage.
    if(!prev||prev.soc>5||(!prev.draining&&prev.soc!==0)||now-prev.at<0||now-prev.at>24*3600000)return null;
    const peers=Object.entries(demoInventory).flatMap(([loc,place])=>place.devices.filter(d=>d.type!=='battery').map(d=>loc+':'+d.id));
    if(!peers.some(other=>other!==k&&live?.statusFor(other)==='live'))return null;
    return prev;
  }
  function applyReadings() {
    // Never render inventory sample values, including while transport initializes.
    liveMode = true;
    inventory = Object.fromEntries(Object.entries(demoInventory).map(([key, place]) => [
      key, { ...place, devices: monitoredDevices(key,place.devices).map(device => {
        const value = live?.reading(key + ':' + device.id);
        const flow = operationFromReading(key + ':' + device.id, value);
        const station=key+':'+device.id;
        const tracked=station==='solovky:d2'||station==='home:po';
        const actual=live?.actual?.();
        const latched=tracked&&Number.isFinite(actual?.locations?.[key]?.emptySince);
        const reserve=station==='home:po'&&latched&&actual.locations.home.atReserve===true;
        const atReserve=reserve&&flow.state!=='discharging'&&flow.state!=='charging'&&value?.supplyMode!=='1'&&
          (!Number.isFinite(value?.socPercent)||value.socPercent===HOME_RESERVE);
        const flat=tracked&&flow.state!=='charging'&&(atReserve||latched&&!reserve||value?.socPercent===0);
        const grace=!flat&&!value&&device.type!=='battery'?live?.graceReading?.(key+':'+device.id)??null:null;
        const empty=flat?{soc:value?.socPercent??live?.lastKnownFor?.(station)?.soc??(key==='home'?1:0)}:device.type==='battery'||grace?null:depletionEvidence(key+':'+device.id,value,flow);
        return {
          ...device,
          graceReading:station==='dacha:d2'?null:grace,
          routerHistory:station==='dacha:d2'&&!value&&!empty?
            (live?.routerHistory?.()??live?.lastKnownFor?.(station)??lastActual(station)):null,
          routerPartial:flow.routerPartial===true,
          partialRiver:flow.partialRiver===true,
          priorPowerAt:device.id==='r2'&&value?.retained===true&&!flow.partialRiver?value.updatedMs:null,
          partialPowerOcean:key==='home'&&device.id==='po'&&Boolean(value)&&!Number.isFinite(value.socPercent)&&(flow.state!=='unknown'||flow.powerStuck===true),
          powerStuck:key==='home'&&device.id==='po'&&flow.powerStuck===true,
          lastPowerOceanSoc:key==='home'&&device.id==='po'&&value&&!Number.isFinite(value.socPercent)?live?.cachedPowerOcean?.()??null:null,
          cachedPowerOcean: key==='home'&&device.id==='po'&&!value&&!empty&&!grace?live?.cachedPowerOcean?.()??null:null,
          depleted: Boolean(empty),
          atReserve,
          measuredEmpty:flat&&value?.socPercent===0,
          averageRate:actual?.dischargeRates?.[station],
          lastDepletedSoc: empty?.soc ?? null,
          pct: atReserve ? HOME_RESERVE : empty ? 0 : value?.socPercent ?? (device.type === 'system' &&
            Array.isArray(value?.moduleSocPercent) && value.moduleSocPercent.length === device.batteryCount ?
            value.moduleSocPercent.reduce((sum, p) => sum + p, 0) / device.batteryCount : null),
          inputW: flow.powerStuck?null:value?.inputW ?? null,
          outputW: flow.powerStuck?null:value?.outputW ?? null,
          runtimeMinutes: value?.runtimeMinutes ?? null,
          chargeMinutes: value?.chargeMinutes ?? null,
          batteryW: key==='home'&&device.id==='po'?flow.watts??null:value?.batteryW??null,
          solarW: value?.solarW ?? null,
          operation: empty?'discharging':flow.state,
          inferredOperation: flow.inferred,
          maintenance: flow.maintenance===true,
          restingAtLimit: flow.restingAtLimit===true,
          lowLoad: !empty&&flow.lowLoad===true,
          houseTrickle: flow.houseTrickle===true,
          zeroFlow: !empty&&flow.zeroFlow===true,
          estimated: Boolean(empty)||value?.estimated === true,
          availability: live?.availabilityFor?.(key + ':' + device.id) || 'unavailable',
          // Unknown module SOC is never invented from a primary BMS value.
          modulePercentages: device.type === 'system' ? (value?.moduleSocPercent ?? []) : undefined
        };
      }) }
    ]));
  }
  const NUMBER_MOTION_MS=360;
  let localPollResult=null;
  function pollPresentation(info,now,local) {
    if(info?.mode!=='worker'&&info?.mode!=='published')return {text:'',state:'idle'};
    if(info.mqttEnabled){
      const clock=ms=>{const seconds=Math.max(0,Math.ceil(ms/1000));return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');};
      const due=info.nextCollectionMs;
      const late=Number.isFinite(due)&&now>due+45000;
      const failed=info.checkResult==='failed';
      const updated=Number.isFinite(info.collectionChangedMs)&&now-info.collectionChangedMs<2200&&!late&&!failed;
      // Preserve the collection countdown through routine cache checks and
      // the success flash. When waiting for a result, explicitly mark the
      // countdown to the next real cache check; never fabricate a new ETA.
      if(Number.isFinite(due)&&now<due){
        return {text:clock(due-now),state:failed?'failed':updated?'updated':'idle'};
      }
      const retry=info.nextCheckMs;
      const waiting=Number.isFinite(due)||info.checking;
      const remaining=!info.checking&&Number.isFinite(retry)?Math.max(0,retry-now):0;
      if(late||failed)return {text:'! '+clock(remaining),state:'failed'};
      if(waiting||Number.isFinite(retry))return {text:'↻ '+clock(remaining),state:'checking'};
      return {text:'…',state:'idle'};
    }
    if(info.checking)return {text:'Перевірка…',state:'checking'};
    if(Number.isFinite(info.resultUntilMs)&&now<info.resultUntilMs){
      if(info.checkResult==='failed')return {text:'Немає відповіді',state:'failed'};
      const result=local?.checkId===info.checkId?local.outcome:'same';
      if(result==='changed')return {text:'Оновлено',state:'updated'};
      if(result==='received')return {text:'Дані отримано',state:'checked'};
      if(result==='lost')return {text:'Дані недоступні',state:'failed'};
      return {text:'Без змін',state:'checked'};
    }
    const due=Number.isFinite(info.nextCheckMs)?Math.max(0,Math.ceil((info.nextCheckMs-now)/1000)):null;
    return {text:due===null?'':due===0?'Перевірка скоро':'Через '+due+' с',state:'idle'};
  }
  function renderPollIndicator() {
    if(document.visibilityState==='hidden')return;
    const indicator=root.querySelector('.eco-status');
    const timer=indicator?.querySelector('.eco-poll-timer');
    if(!timer)return;
    const summary=live?.summary();
    const state=pollPresentation(summary,Date.now(),localPollResult);
    const text=state.text||'…';
    if(timer.textContent!==text)timer.textContent=text;
    const retryLabel=state.text.startsWith('↻')||state.text.startsWith('!');
    const label=summary?.mqttEnabled?(retryLabel?(summary.checking?'Триває перевірка даних':'До наступної перевірки кешу: '+state.text.slice(2)):(summary.nextCollectionEstimated?'Орієнтовно до збору MQTT: ':'До збору MQTT: ')+state.text):state.text;
    if(indicator.getAttribute('aria-label')!==label)indicator.setAttribute('aria-label',label);
    for(const name of ['checking','updated','checked','failed'])indicator.classList.toggle('is-'+name,state.state===name);
  }
  function renderConnection() {
    const element = root.querySelector('.eco-status');
    if (!element) return;
    const summary = live?.summary();
    let mode = summary?.status || 'preview';
    const labels = {
      preview: 'API · очікуємо дані',
      connecting: 'Підключення…',
      live: 'Live · EcoFlow',
      published: 'EcoFlow API · за розкладом',
      stale: 'Дані застаріли',
      error: 'Налаштування відсутнє'
    };
    const devicesHere = batterySystems(inventory[activeEcoLocation]?.devices || []);
    const liveHere = devicesHere.filter(device =>
      ['live','published'].includes(live?.statusFor(activeEcoLocation + ':' + device.id))).length;
    const workerMode=summary?.mode==='worker';
    const primaryHere=devicesHere.filter(device=>live?.statusFor(activeEcoLocation+':'+device.id)==='live').length;
    const backupHere=liveHere-primaryHere;
    if(workerMode&&liveHere)mode=primaryHere?'live':'published';
    const stateHere = ['live','published'].includes(mode) && liveHere === 0 ? 'stale' : mode;
    element.classList.toggle('is-live', stateHere === 'live');
    element.classList.toggle('is-published', stateHere === 'published');
    element.classList.toggle('is-stale', stateHere === 'stale');
    element.title = mode === 'preview' ?
      'Очікуємо реальні показники EcoFlow API' :
      mode === 'live' ? 'Дані зі шлюзу EcoFlow; стан перевіряється окремо для кожної станції' :
      mode === 'published' ? 'Реальні показники з EcoFlow API, публікація залежить від графіка GitHub Actions. Не миттєві.' :
      'Немає свіжих даних. Показники приховано.';
    const counts='Станції: '+liveHere+'/'+devicesHere.length;
    const sources=devicesHere.map(device=>({value:live?.reading(activeEcoLocation+':'+device.id),status:live?.statusFor(activeEcoLocation+':'+device.id)}));
    const rows=sources.map((x,i)=>{
      const d=devicesHere[i],age=Number.isFinite(x.value?.updatedMs)?Math.max(0,Math.floor((Date.now()-x.value.updatedMs)/1000)):null;
      const src=x.status==='published'?'GitHub':x.value?.source==='private-mqtt'?'MQTT':x.value?.source==='official-api'?'API':'Шлюз';
      const full=Number.isFinite(x.value?.inputW)&&Number.isFinite(x.value?.outputW)&&(d.id!=='po'||Number.isFinite(x.value?.batteryW));
      const name=d.hasAddon?(d.id==='dp3'?'DELTA Pro 3 + EB':'DELTA 2 + EB'):d.name;
      const value=d.depleted?'Ймовірна повна розрядка':d.cachedPowerOcean?'Кеш · '+cachedPowerOceanTime(d.cachedPowerOcean.updatedMs):age===null?'Немає даних':src+' · '+(age>=60?Math.floor(age/60)+' хв '+age%60+' с':age+' с')+(full?'':' · неповні');
      return [name,value];
    });
    const sections=[['Моніторинг',counts],...rows];
    if(summary?.mqttEnabled){
      const next=Number.isFinite(summary.nextCollectionMs)&&summary.nextCollectionMs>Date.now()?(summary.nextCollectionEstimated?'Орієнтовно ':'')+new Date(summary.nextCollectionMs).toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'Очікуємо дані';
      sections.push(['Наступний збір MQTT',next],['Інтервал збору','2 хв'],['↻ / !','До перевірки кешу']);
    }
    const detail=$('eco-status-detail');if(detail){
      detail.dataset.helpRows=JSON.stringify(sections);
      const description=sections.map(([name,value])=>name+': '+value).join('\n').replace(/Ймовірна повна розрядка/g,'ймовірна повна розрядка');
      if(detail.textContent!==description)detail.textContent=description;
    }
    element.removeAttribute('title');
    const markup='<i aria-hidden="true"></i><span class="eco-poll-timer" aria-hidden="true">…</span><span class="eco-status-sr">'+textEscape(labels[stateHere]||'Немає зв’язку')+'</span>';
    if(element.dataset.ecoStatusMarkup!==markup){element.innerHTML=markup;element.dataset.ecoStatusMarkup=markup;}
    renderPollIndicator();
    root.dataset.telemetryState = stateHere;
  }

  // Physical battery inventory for overview metrics (PowerOcean has one 5000 Wh module).
  function physicalDevices(devices) {
    return devices.flatMap(device => {
      if (device.type !== 'system' || device.batteryCount <= 1) return [device];
      const perModule = device.capacityWh / device.batteryCount;
      return Array.from({ length: device.batteryCount }, (_, i) => ({
        ...device,
        id: device.id + '-module-' + (i + 1),
        name: device.name + ' · акумулятор ' + (i + 1),
        type: 'battery',
        capacityWh: perModule,
        pct: Array.isArray(device.modulePercentages) && Number.isFinite(device.modulePercentages[i])
          ? device.modulePercentages[i] : (liveMode ? null : device.pct)
      }));
    });
  }

  // A station with an extra battery is ONE energy system with ONE provider SOC.
  // Sum physical capacities, but never manufacture per-module percentages.
  function batterySystems(devices) {
    const addons = new Map(devices.filter(d => d.type === 'battery' && d.parentId)
      .map(d => [d.parentId, d]));
    const ids = new Set(devices.map(d => d.id));
    return devices.filter(d => !(d.type === 'battery' && ids.has(d.parentId))).map(d => {
      const addon = addons.get(d.id);
      return addon ? {
        ...d, name: d.name + ' + ' + (d.id === 'dp3' ? 'Smart Extra Battery' : 'додаткова батарея'),
        capacityWh: d.capacityWh + addon.capacityWh,
        batteryCount: 2, hasAddon: true, addonName: addon.name
      } : d;
    });
  }

  const root = document.getElementById('ecoflow');
  if (!root) return;

  const $ = id => document.getElementById(id);
  // Power uses W; battery capacity and energy use Wh. Internal capacityWh values stay in watt-hours.
  // Never scale values to kilowatts; capacityWh always stores physical watt-hours.
  const uk = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });
  function niceWh(wh) {
    return Number.isFinite(wh) ? uk.format(wh) + ' Wh' : '—';
  }
  function capClass(wh) {
    if (wh === null) return 'size-unknown';
    if (wh >= 3500) return 'size-large';
    if (wh >= 800) return 'size-medium';
    return 'size-small';
  }
  function level(pct) {
    if (!Number.isFinite(pct)) return 'unknown';
    if (pct >= 80) return 'high';
    if (pct >= 55) return 'good';
    if (pct >= 35) return 'medium';
    if (pct >= 20) return 'low';
    return 'critical';
  }

  const operationMeta = {
    charging: { label: 'Заряджається', sign: '↑' },
    discharging: { label: 'Розряджається', sign: '↓' },
    holding: { label: 'Підтримує заряд', sign: '•' },
    unknown: { label: 'Статус невідомий', sign: '?' }
  };
  function flowClass(device) {
    return device.zeroFlow||device.lowLoad||device.operation==='holding'?' flow-idle flow-holding':device.operation==='charging'?' flow-charging':device.operation==='discharging'?' flow-discharging':' flow-idle';
  }
  function helpButton(message,label='Пояснення') {
    return '<button type="button" class="site-help-button" data-site-help="'+textEscape(message)+'" aria-label="'+textEscape(label)+'" aria-expanded="false" aria-controls="siteHelpPopover">i</button>';
  }
  function operationBadge(device) {
    if(device.graceDisplay)return '<span class="eco-operation eco-operation-updating"><span class="eco-operation-icon" aria-hidden="true">•</span>Оновлюється'+helpButton('Очікуємо нові дані. Показано останнє вимірювання: '+cachedPowerOceanTime(device.graceReading.updatedMs)+' (Київ). Під час короткої затримки опитування; прогноз тимчасово не розраховується.','Свіжість показників '+device.name)+'</span>';
    if(device.routerPartial&&!device.inferredOperation){
      return '<span class="eco-operation eco-operation-updating">'+
        (Number.isFinite(device.inputW)||Number.isFinite(device.outputW)?'Неповні дані':'Тільки заряд')+
        helpButton('Очікуємо наступний вимір заряду або потужності.')+'</span>';
    }
    if(device.partialRiver){
      const label=Number.isFinite(device.inputW)||Number.isFinite(device.outputW)?'Неповні дані':'Тільки заряд';
      return '<span class="eco-operation eco-operation-updating">'+label+
        helpButton('Очікуємо вхідну та вихідну потужність за один вимір. Без цієї пари прогноз призупинено.','Дані RIVER 2')+'</span>';
    }
    const status = (device.lowLoad||device.zeroFlow) ? 'holding' : Object.prototype.hasOwnProperty.call(operationMeta, device.operation)
      ? device.operation : 'unknown';
    const { label, sign } = device.depleted ? {label:'Повна розрядка',sign:'↓'} : (device.lowLoad||device.houseTrickle)
      ? {label:'Низьке навантаження',sign:'~'} : operationMeta[status];
    const explanation=device.routerPartial?'Оцінка за зміною заряду. Повних даних потужності немає.':device.atReserve?'Досягнуто резерву 10%. Очікуємо відновлення живлення.':device.measuredEmpty?'Заряд вичерпано. Очікуємо заряджання.':device.depleted?'Ймовірна повна розрядка (0% є оцінкою, не показником API) · останній заряд '+pctLabel(device.lastDepletedSoc)+' · очікуємо зв’язок':device.zeroFlow?'EcoFlow повідомляє 0 W на вході та виході. Статус «Підтримує заряд» тут означає відсутність виміряного потоку, а не підтвердження наявності мережі чи фактичного підтримання SOC.':device.houseTrickle?'Невелике фактичне розряджання до '+HOUSE_TRICKLE_W+' W за балансом входу й виходу. Це може бути заряджання телефона або інше мале навантаження; саме по собі не підтверджує відключення мережі. Вати й заряд показано без змін. Прогноз автономності будинку не розраховується за таким навантаженням.':device.lowLoad?'EcoFlow повідомляє 0 W зовнішньої потужності. Можливе мале навантаження або власне споживання станції; показані вати не змінюються.':device.restingAtLimit?'Ймовірна підтримка заряду: 0 W на вході й виході, заряд поблизу 80% або 100%, без істотного падіння за доступними вимірами. Це не підтверджує наявність зовнішньої мережі чи фактичний ліміт станції.':device.maintenance?'Підтримка ліміту 80% (профіль сайту): штатний цикл 77–80%; фактичні показники не змінено':device.inferredOperation&&status==='discharging'?'Розряджання визначено за доступними показниками, не прямим вимірюванням батареї':'';
    const moving=!device.depleted&&!device.lowLoad&&(status==='charging'||status==='discharging');
    return '<span class="eco-operation eco-operation-' + status + (moving?' eco-flow-motion':'') + '">' +
      '<span class="eco-operation-icon" aria-hidden="true">' + sign + '</span>' +
      (device.routerPartial?'≈ ':'') + label + (explanation?helpButton(explanation,'Пояснення стану '+device.name):'') + '</span>';
  }

  function formatAutonomy(capacityWh, chargePct, outputW) {
    if (!Number.isFinite(outputW)||outputW<=0||!Number.isFinite(chargePct)) return '—';
    // Fallback only; EcoFlow's own time-to-empty is preferred when available.
    const estimatedMinutes=Math.round(capacityWh*chargePct/100*0.85/outputW*60/5)*5;
    return timeText(estimatedMinutes);
  }
  function timeText(minutes) {
    if (!Number.isFinite(minutes)||minutes<0) return '—';
    const value=Math.round(minutes),hours=Math.floor(value/60),mins=value%60;
    return (hours?hours+' год':'')+(mins?(hours?' ':'')+mins+' хв':'')||'0 хв';
  }
  function remainingEnergy(capacityWh,pct,d) {
    return Number.isFinite(pct)&&Number.isFinite(capacityWh)
      ? numberLabel(d,'energy',Math.round(capacityWh*pct/100),'wh')+' із '+niceWh(capacityWh)
      : 'Заряд невідомий';
  }
  // A zero-watt low-load ETA must not imply hundreds of watts of hidden draw.
  // This is a conservative plausibility ceiling, not a measured wattage.
  const ZERO_WATT_ETA_MAX_DRAW_W=50;
  function runtimeReading(d,capWh,pct) {
    if(d.partialRiver||d.powerStuck||d.partialPowerOcean||d.graceDisplay||d.houseTrickle||d.maintenance||d.depleted||d.zeroFlow)return {minutes:null,source:'Немає прогнозу'};
    if(d.id==='po'){
      if(d.operation!=='discharging')return {minutes:null,source:'Немає прогнозу'};
      const draw=Number.isFinite(d.batteryW)?-d.batteryW:d.inferredOperation&&d.operation==='discharging'?d.outputW:null;
      const usable=Number.isFinite(pct)?Math.max(0,pct-HOME_RESERVE):0;
      const minutes=draw!==null&&draw>2&&usable>0?Math.round(capWh*usable/100*0.85/draw*60/5)*5:null;
      return {minutes,source:minutes===null?'Немає прогнозу':Number.isFinite(d.batteryW)?'Оцінка за потужністю батареї':'Оцінка за споживанням'};
    }
    // Time-to-empty uses net battery demand, not total output while input is present.
    const net=Number.isFinite(d.outputW)&&Number.isFinite(d.inputW)?d.outputW-d.inputW:null;
    if(d.operation==='charging'||(net!==null&&net<=2&&!d.lowLoad)||
       (net===null&&d.operation!=='discharging'))
      return {minutes:null,source:'Немає прогнозу'};
    const physicalMax=net>2&&Number.isFinite(pct)?capWh*pct/100/net*60:null;
    if(d.lowLoad&&net===0){
      const impliedDraw=Number.isFinite(pct)&&pct>0&&Number.isFinite(capWh)&&capWh>0&&Number.isFinite(d.runtimeMinutes)&&d.runtimeMinutes>0
        ? capWh*pct/100*60/d.runtimeMinutes : null;
      if(impliedDraw===null||impliedDraw>ZERO_WATT_ETA_MAX_DRAW_W)
        return {minutes:null,source:'Немає достовірного прогнозу при 0 W'};
    }
    // A capped provider prediction is not valid, but a measured deficit still allows an estimate.
    if(Number.isFinite(d.runtimeMinutes)&&d.runtimeMinutes>0&&d.runtimeMinutes<5939&&
       (physicalMax===null||d.runtimeMinutes<=physicalMax*1.25+5))
      return {minutes:d.runtimeMinutes,source:d.lowLoad?'Прогноз EcoFlow при низькому навантаженні. Зовнішня потужність відображається як 0 W; фактичне споживання не виміряне.':'Прогноз EcoFlow',lowLoad:d.lowLoad===true};
    const estimate=physicalMax!==null?Math.round(physicalMax*0.85/5)*5:null;
    return {minutes:estimate,source:estimate===null?'Немає прогнозу':net===d.outputW?'Оцінка за потужністю':'Оцінка за балансом потужності'};
  }
  function autonomyComparison(runtime) {
    const outage=window.NasheSvitloOutageContext?.(activeEcoLocation);
    if (!outage||!Number.isFinite(outage.minutes)||outage.minutes<=0)
      return {color:'unknown',value:'—',hint:'Немає підтвердженого графіка'};
    const label=(outage.current?'До відновлення: ':'Наступне відключення: ')+timeText(outage.minutes);
    if (!Number.isFinite(runtime.minutes))
      return {color:'unknown',value:'—',hint:label+' · прогноз недоступний'};
    const diff=runtime.minutes-outage.minutes;
    return {color:diff<0?'danger':diff<outage.minutes*0.25?'warning':'safe',
      value:diff<0?'Не вистачить':'Вистачить',emergency:outage.emergency===true,preliminary:outage.preliminary===true,future:!outage.current,
      hint:label+' · '+(diff<0?'бракує ':'запас ')+timeText(Math.abs(diff)),
      durationLabel:outage.current?(outage.emergency||outage.preliminary?'До світла за планом':'До світла'):'Наступне відключення',duration:timeText(outage.minutes),
      marginLabel:diff<0?'Бракує':'Запас',margin:timeText(Math.abs(diff))};
  }
  function chargeForecast(d,capWh,pct) {
    if(d.partialRiver||d.powerStuck||d.partialPowerOcean||d.graceDisplay||d.operation!=='charging'||d.maintenance||d.depleted||!Number.isFinite(pct)||pct<0||pct>=100||!Number.isFinite(capWh)||capWh<=0)return null;
    // PowerOcean exposes signed battery power; the grid reading also supplies
    // the home. Portable devices use measured input minus measured output.
    const watts=d.id==='po'?d.batteryW:Number.isFinite(d.inputW)&&Number.isFinite(d.outputW)?d.inputW-d.outputW:null;
    if(!Number.isFinite(watts)||watts<=2)return null;
    // Explicit local maintenance target applies below the configured limit;
    // charging above it is an exceptional full-charge cycle, as before.
    const configured=maintenanceProfiles[activeEcoLocation+':'+d.id]?.target;
    const target=Number.isFinite(configured)&&pct<configured?configured:100;
    if(Number.isFinite(d.chargeMinutes)&&d.chargeMinutes>=1&&d.chargeMinutes<5939)
      return {minutes:Math.ceil(d.chargeMinutes),target,native:true,source:'Прогноз EcoFlow до завершення заряджання з урахуванням налаштувань станції. Фактичний час може змінюватися.'};
    const minutes=Math.max(1,Math.ceil(capWh*(target-pct)/100/watts*60));
    return {minutes,target,source:(d.id==='po'?'За поточною потужністю батареї. ':'За поточною різницею входу та виходу. ')+'Орієнтовний час до '+target+'% за незмінної потужності, без урахування втрат, сповільнення наприкінці та інших можливих лімітів заряду.'};
  }
  function chargeOutageComparison(forecast,outage) {
    if(outage?.current&&(!outage.emergency||!Number.isFinite(outage.nextStartMinutes)))return {color:'unknown',value:outage.emergency?'За графіком вже відключення':'Триває відключення',detail:'Прогноз залежить від джерела живлення'};
    if(!Number.isFinite(outage?.nextStartMinutes)||outage.nextStartMinutes<=0)
      return {color:'unknown',value:'Час відключення невідомий',detail:''};
    const diff=outage.nextStartMinutes-forecast.minutes;
    const fits=diff>=0;
    // Round the margin conservatively: never overstate the available time.
    const margin=timeText(fits?Math.floor(diff):Math.ceil(-diff));
    return {color:fits?'safe':'danger',value:(fits?'Встигне до ':'Не встигне до ')+(outage.nextStartLabel||'відключення'),
      detail:(fits?'Запас: ':'Бракує: ')+margin};
  }
  function chargeOutageMarkup(forecast) {
    const outage=window.NasheSvitloOutageContext?.(activeEcoLocation,undefined,true);
    const comp=chargeOutageComparison(forecast,outage);
    return '<div class="eco-device-stat eco-autonomy eco-autonomy-'+comp.color+' eco-charge-outage"><span>'+(outage?.emergency?'Орієнтовно за графіком':outage?.queuePlan?'За графіком черги':'За графіком')+'</span><strong>'+textEscape(comp.value)+'</strong>'+
      (comp.detail?'<small class="eco-outage-detail">'+textEscape(comp.detail)+'</small>':'')+'</div>';
  }
  function autonomyCards(d,capWh,pct) {
    if(d.operation==='charging'){
      const forecast=chargeForecast(d,capWh,pct);
      return forecast?'<div class="eco-device-stat eco-charge-forecast"><span class="site-help-label">'+(forecast.native?'До завершення':'До '+forecast.target+'%')+helpButton(forecast.source+' Ціль прогнозу: '+forecast.target+'%.','Пояснення прогнозу заряджання')+'</span><strong>'+numberLabel(d,'charge-time',forecast.minutes,'minutes','span','eco-charge-time',forecast.native?'provider':'estimate')+'</strong></div>'+chargeOutageMarkup(forecast):'';
    }
    const runtime=runtimeReading(d,capWh,pct),comp=autonomyComparison(runtime);
    if (!Number.isFinite(runtime.minutes)) return '';
    return '<div class="eco-device-stat eco-autonomy-runtime"><span class="site-help-label">'+(runtime.lowLoad?'Автономність · EcoFlow':'Автономність')+helpButton(runtime.source,'Джерело прогнозу автономності')+'</span>' +
      numberLabel(d,'runtime',runtime.minutes,'minutes','strong','',runtime.source)+'</div>' +
      (comp.color==='unknown'?'':'<div class="eco-device-stat eco-autonomy eco-autonomy-'+comp.color+'"><span>'+(comp.preliminary?'За попереднім графіком':comp.emergency?'Орієнтовно за графіком':'За графіком')+'</span>' +
      '<strong>'+comp.value+'</strong><small class="eco-outage-detail">'+(comp.future?'<span>Якщо заряд не зміниться</span>':'')+'<span>'+comp.durationLabel+': '+comp.duration+'</span><span class="eco-outage-sep"> · </span><span>'+comp.marginLabel+': '+comp.margin+'</span></small></div>');
  }
  function numberText(kind,value) {
    if(kind==='watts')return wattsLabel(value);
    if(kind==='wh')return niceWh(Math.round(value));
    if(kind==='minutes')return timeText(value);
    return pctLabel(value);
  }
  function numberLabel(d,field,value,kind,tag='span',cls='',basis='') {
    const key=activeEcoLocation+':'+d.id+':'+field+':'+basis;
    const attrs=Number.isFinite(value)?' data-eco-number-key="'+textEscape(key)+'" data-eco-number="'+value+'" data-eco-number-kind="'+kind+'"':'';
    return '<'+tag+(cls?' class="'+cls+'"':'')+attrs+'>'+numberText(kind,value)+'</'+tag+'>';
  }
  function powerReading(d,kind) {
    return numberLabel(d,kind,kind==='in'?d.inputW:d.outputW,'watts','strong','eco-power-reading');
  }
  // Animate only between received numeric endpoints. All calculations use the
  // actual provider values, and unknown readings never become animated zeros.
  let chargeAnimationFrame = null;
  function chargeMotionAllowed() {
    return typeof window.requestAnimationFrame==='function' &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches &&
      document.visibilityState!=='hidden';
  }
  function numericNodes(grid) {
    const nodes=Array.from(grid.querySelectorAll('[data-eco-soc-key], [data-eco-number-key]'));
    if(grid.id==='eco-devices')for(const id of ['eco-demo-total','eco-location-charge-value']){
      const n=$(id);if(n?.dataset.ecoNumberKey)nodes.push(n);
    }
    return nodes;
  }
  function numericMeta(node) {
    const soc=Boolean(node.dataset.ecoSocKey);
    const key=soc?node.dataset.ecoSocKey:node.dataset.ecoNumberKey;
    const target=Number(soc?node.dataset.ecoSoc:node.dataset.ecoNumber);
    const shown=Number(node.dataset.ecoSocShown??target);
    return {key,target,shown,kind:soc?'soc':node.dataset.ecoNumberKind,soc};
  }
  function captureChargeLabels(grid) {
    const old=new Map();
    for(const node of numericNodes(grid)){
      const item=numericMeta(node);
      if(item.key&&Number.isFinite(item.target)&&Number.isFinite(item.shown))old.set(item.key,item);
    }
    return old;
  }
  function numericOutcome(before,after) {
    let changed=false,received=false,lost=false;
    for(const [key,item] of after){
      const prior=before.get(key);
      if(!prior||prior.kind!==item.kind)received=true;
      else if(numberText(item.kind,prior.target)!==numberText(item.kind,item.target))changed=true;
    }
    for(const key of before.keys())if(!after.has(key))lost=true;
    return changed?'changed':received?'received':lost?'lost':'same';
  }
  function setAggregateNumber(node,value,kind,key,force) {
    if(!force&&node.dataset.ecoNumberKey===key&&node.dataset.ecoNumber===String(value)&&node.dataset.ecoNumberKind===kind)return;
    delete node.dataset.ecoSocShown;
    node.classList.remove('eco-soc-transition');
    if(Number.isFinite(value)){
      node.dataset.ecoNumberKey=key;node.dataset.ecoNumber=String(value);node.dataset.ecoNumberKind=kind;
      node.textContent=numberText(kind,value);
    }else{
      delete node.dataset.ecoNumberKey;delete node.dataset.ecoNumber;delete node.dataset.ecoNumberKind;
      node.textContent='—';
    }
  }
  function animateChargeChanges(grid,old) {
    if(chargeAnimationFrame!==null){
      window.cancelAnimationFrame?.(chargeAnimationFrame);
      chargeAnimationFrame=null;
    }
    root.classList.remove('is-telemetry-animating');
    if(!chargeMotionAllowed()){
      // Aggregate labels persist across card replacements. Finish a cancelled
      // animation at its exact target when visibility/motion preference changes.
      for(const node of numericNodes(grid)){
        const item=numericMeta(node);
        if(!Number.isFinite(item.target))continue;
        const label=numberText(item.kind,item.target);
        if(node.textContent!==label)node.textContent=label;
        delete node.dataset.ecoSocShown;
        node.classList.remove('eco-soc-transition');
        
      }
      renderPollIndicator();return;
    }
    const fillFor=(node,item)=>node.id==='eco-location-charge-value'?$('eco-location-charge-fill'):item.soc?node.closest('article')?.querySelector('.eco-charge-track i'):null;
    const changes=[];
    for(const node of numericNodes(grid)){
      const item=numericMeta(node),prior=old.get(item.key);
      if(!prior||!Number.isFinite(item.target)||prior.kind!==item.kind||numberText(item.kind,prior.shown)===numberText(item.kind,item.target)){
        if(Number.isFinite(item.target)){
          const label=numberText(item.kind,item.target);
          if(node.textContent!==label)node.textContent=label;
          delete node.dataset.ecoSocShown;node.classList.remove('eco-soc-transition');
          const fill=fillFor(node,item);
          if(fill)fill.style.width=item.target+'%';
        }
        continue;
      }
      const fill=fillFor(node,item);
      changes.push({node,fill,kind:item.kind,from:prior.shown,to:item.target});
      node.classList.add('eco-soc-transition');
    }
    if(!changes.length){renderPollIndicator();return;}
    root.classList.add('is-telemetry-animating');
    renderPollIndicator();
    let started=null;
    const paint=(change,value,final=false)=>{
      change.node.dataset.ecoSocShown=String(value);
      const shown=change.kind==='watts'&&!final?Math.round(value):value;
      const label=numberText(change.kind,shown);
      if(change.node.textContent!==label)change.node.textContent=label;
      if(change.fill)change.fill.style.width=value+'%';
    };
    for(const change of changes)paint(change,change.from);
    const tick=now=>{
      if(started===null)started=now;
      const progress=chargeMotionAllowed()?Math.min(1,Math.max(0,(now-started)/NUMBER_MOTION_MS)):1;
      const ease=1-Math.pow(1-progress,3);
      for(const change of changes){
        paint(change,progress===1?change.to:change.from+(change.to-change.from)*ease,progress===1);
        if(progress===1){delete change.node.dataset.ecoSocShown;change.node.classList.remove('eco-soc-transition');}
      }
      chargeAnimationFrame=progress<1?window.requestAnimationFrame(tick):null;
      if(progress===1){root.classList.remove('is-telemetry-animating');renderPollIndicator();}
    };
    chargeAnimationFrame=window.requestAnimationFrame(tick);
  }
  function chargeLabel(d,cls,tag='span') {
    const key=activeEcoLocation+':'+d.id;
    const attributes=Number.isFinite(d.pct)?' data-eco-soc-key="'+key+'" data-eco-soc="'+d.pct+'" aria-label="Заряд '+pctLabel(d.pct)+'"':'';
    return '<'+tag+' class="'+cls+'"'+attributes+'>'+pctLabel(d.pct)+'</'+tag+'>';
  }
  function energyDirection(d) {
    if(!Number.isFinite(d.pct)||d.estimated||d.depleted||d.lowLoad||d.maintenance)return 'idle';
    return d.operation==='charging'?'up':d.operation==='discharging'?'down':'idle';
  }
  function aggregateDirection(systems) {
    if(!systems.length||systems.some(d=>!Number.isFinite(d.pct)||d.estimated||d.depleted||(d.operation==='unknown'&&!d.zeroFlow)))return 'idle';
    let net=0;
    for(const d of systems){
      const dir=energyDirection(d);
      if(dir==='idle')continue;
      const watts=d.id==='po'?d.batteryW:Number.isFinite(d.inputW)&&Number.isFinite(d.outputW)?d.inputW-d.outputW:null;
      if(!Number.isFinite(watts)||(dir==='up'?watts<=2:watts>=-2))return 'idle';
      net+=watts;
    }
    return net>2?'up':net< -2?'down':'idle';
  }
  // Observe each bar independently, including the total at the bottom.
  // Off-screen renders and redraws never consume the one-shot entrance.
  const entranceSeen=new Set(), entrancePending=new Map();
  let aggregateEntrance=null, entranceObserver=null;
  function entranceFrames(pct,dir){
    if(!Number.isFinite(pct)||pct<0||pct>100||!['up','down'].includes(dir))return null;
    const from=dir==='up'?0:100;
    return from===pct?null:[{width:from+'%'},{width:pct+'%'}];
  }
  function forgetEntrance(track){
    entranceObserver?.unobserve(track);
    entrancePending.delete(track);
    delete track.dataset.energyEntrance;
  }
  function clearEntranceObservers(){
    for(const track of entrancePending.keys())forgetEntrance(track);
  }
  function onEnergyIntersection(entries){
    for(const entry of entries){
      const track=entry.target,pending=entrancePending.get(track);
      if(!pending||!entry.isIntersecting||entry.intersectionRatio<.5)continue;
      if(track.isConnected===false||pending.id!==activeEcoLocation){forgetEntrance(track);continue;}
      if(!chargeMotionAllowed()||backupTab!=='ecoflow')continue;
      const raw=track.getAttribute('aria-valuenow');
      const pct=raw===null||raw===''?NaN:Number(raw);
      const frames=entranceFrames(pct,track.dataset.energyDirection);
      const fill=track.querySelector('i, span');
      forgetEntrance(track);
      if(!Number.isFinite(pct)||pct<0||pct>100||entranceSeen.has(pending.key))continue;
      if(!frames||!fill||typeof fill.animate!=='function')continue;
      entranceSeen.add(pending.key);
      // The animation overrides only the painted width, not the live reading.
      // Subsequent telemetry can update the underlying width independently.
      const animation=fill.animate(frames,{duration:1100,easing:'cubic-bezier(.28,.08,.24,1)',fill:'none'});
      if(track.id==='eco-location-charge-track')aggregateEntrance=animation;
    }
  }
  function playEnergyEntrance(id,ready){
    if(window.svitloOpening?.pending||!ready||!chargeMotionAllowed()||backupTab!=='ecoflow'||typeof window.IntersectionObserver!=='function'){
      clearEntranceObservers();return;
    }
    const tracks=[...$('eco-devices').querySelectorAll('.eco-charge-track[data-energy-direction]')];
    if(!$('eco-location-summary').hidden)tracks.push($('eco-location-charge-track'));
    const current=new Set(tracks);
    for(const [track,pending] of entrancePending)if(!current.has(track)||pending.id!==id)forgetEntrance(track);
    if(!entranceObserver)entranceObserver=new window.IntersectionObserver(onEnergyIntersection,{threshold:.5});
    for(const track of tracks){
      const raw=track.getAttribute('aria-valuenow'),pct=raw===null||raw===''?NaN:Number(raw);
      const aggregate=track.id==='eco-location-charge-track';
      const key=id+':'+(aggregate?'aggregate':track.getAttribute('aria-label'));
      if(!Number.isFinite(pct)||pct<0||pct>100||entranceSeen.has(key)){
        if(entrancePending.has(track))forgetEntrance(track);
        continue;
      }
      const dir=track.dataset.energyDirection,fill=track.querySelector('i, span');
      if(entranceFrames(pct,dir)&&fill&&typeof fill.animate==='function')track.dataset.energyEntrance=dir;
      else delete track.dataset.energyEntrance;
      if(!entrancePending.has(track)){
        entrancePending.set(track,{id,key});
        entranceObserver.observe(track);
      }
    }
  }
  function chargeTrack(pct, name, device) {
    return '<div class="eco-charge-track" data-energy-direction="'+energyDirection(device)+'" role="progressbar" aria-label="Заряд ' + name +
      '" aria-valuemin="0" aria-valuemax="100"' +
      (Number.isFinite(pct) ? ' aria-valuenow="' + pct + '"' : ' aria-valuetext="Заряд невідомий"') + '>' +
      '<i style="width:' + (Number.isFinite(pct) ? pct : 0) + '%"></i></div>';
  }

  function isDachaSecondary(d) {
    return activeEcoLocation==='dacha'&&['r3pw','d3p','d2'].includes(d.id);
  }
  // Keep the ETA visible, but put the complete conditional outage forecast in
  // the shared accessible info popover. Layout never depends on forecast state.
  function compactForecast(d) {
    if(d.routerPartial)return '';
    const capWh=d.capacityWh,pct=d.pct;
    if(d.operation==='charging'){
      const forecast=chargeForecast(d,capWh,pct);
      if(!forecast)return '';
      const label=forecast.native?'До завершення':'До '+forecast.target+'%';
      const detail=forecast.native?'Час за даними EcoFlow.':'Ціль: '+forecast.target+'%. Розрахунок за поточною потужністю.';
      return '<div class="eco-compact-forecast eco-compact-charge-forecast"><span>'+label+'</span><strong>'+numberLabel(d,'charge-time',forecast.minutes,'minutes','span','eco-charge-time',forecast.native?'provider':'estimate')+'</strong>'+helpButton(detail,'Прогноз заряджання '+d.name)+'</div>';
    }
    const runtime=runtimeReading(d,capWh,pct);
    if(!Number.isFinite(runtime.minutes))return '';
    const detail=runtime.lowLoad?'Дані EcoFlow при малому навантаженні.':runtime.source==='Прогноз EcoFlow'?'Час за даними EcoFlow.':'Розрахунок за поточною потужністю.';
    return '<div class="eco-compact-forecast eco-compact-runtime"><span>'+(runtime.lowLoad?'Автономність · EcoFlow':'Автономність')+'</span>'+numberLabel(d,'runtime',runtime.minutes,'minutes','strong','',runtime.source)+helpButton(detail,'Прогноз автономності '+d.name)+'</div>';
  }
  function energyStats(d, capWh, pct) {
    const output = d.outputW;
    const stats=(d.routerPartial||Number.isFinite(d.inputW)?'<div class="eco-device-stat eco-input-stat"><span class="site-help-label">Вхід'+(activeEcoLocation==='solovky'&&d.id==='d2'?helpButton('EcoFlow може включати обмін із додатковою батареєю; це не обов’язково живлення від мережі','Пояснення вхідної потужності'):'')+'</span>' + powerReading(d,'in') + '</div>':'') +
      (d.routerPartial||Number.isFinite(output)?'<div class="eco-device-stat eco-output-stat"><span>Вихід</span>' + powerReading(d,'out') + '</div>':'') +
      (isDachaSecondary(d)?'':autonomyCards(d,capWh,pct));
    return stats?'<div class="eco-device-stats eco-common-stats">'+stats+'</div>':'';
  }

  // The solar component is retained for later, but hidden until panels actually exist.
  const solarUiEnabled = false;
  const solarPowerLabel = watt => Number.isFinite(watt)
    ? uk.format(watt) + ' W' : '—';

  function solarDisclosure(device) {
    if (!solarUiEnabled || !device.solar) return '';
    const source = $('eco-solar-template');
    if (!source) return '';
    return '<details class="eco-solar-disclosure">' +
      '<summary><span class="eco-solar-summary-label"><span class="eco-solar-summary-sun" aria-hidden="true">☀</span>' +
      'Сонячна генерація</span><span class="eco-solar-summary-end">' + solarPowerLabel(device.solar.currentW) +
      ' / ' + solarPowerLabel(device.solar.maxW) +
      '<span class="eco-solar-chevron" aria-hidden="true"></span></span></summary>' +
      source.innerHTML + '</details>';
  }

  function availabilityNote(d) {
    if(d.depleted)return ''; // Explanation is attached to the status badge.
    if (!liveMode || Number.isFinite(d.pct)) return '';
    const explanation = d.availability === 'unsupported'
      ? 'EcoFlow API повертає 1006'
      : d.availability === 'unassigned'
        ? 'Дані є, але станцію ще не прив’язано до локації'
        : d.type === 'battery'
          ? 'Окремих даних батареї поки немає'
          : 'Немає актуальних даних';
    return '<div class="eco-api-note"><span class="eco-api-dot" aria-hidden="true"></span>' +
      explanation + '</div>';
  }
  function unassignedSection() {
    if (!liveMode) return '';
    const keys = live?.summary()?.unassigned || [];
    if (!keys.length) return '';
    const rows = keys.map((key, i) => {
      const reading = live.reading(key);
      const soc = reading?.socPercent;
      return '<div class="eco-unassigned-row' + (reading ? '' : ' is-unavailable') + '">' +
        '<strong>DELTA 2 №' + (i + 1) + '</strong>' +
        '<span>Заряд <b>' + pctLabel(soc) + '</b></span>' +
        '<span>Вхід <b>' + wattsLabel(reading?.inputW) + '</b></span>' +
        '<span>Вихід <b>' + wattsLabel(reading?.outputW) + '</b></span></div>';
    }).join('');
    return '<section class="eco-unassigned" aria-label="DELTA 2 без прив’язки">' +
      '<div class="eco-unassigned-header"><strong>DELTA 2 · без прив’язки</strong>' +
      '<span>Локації не підтверджено</span></div>' +
      '<div class="eco-unassigned-list">' + rows + '</div></section>';
  }

  // Use one SOC layout for single-pack and paired portable stations.
  function portableCharge(d,capacityWh,paired=false) {
    const label=d.atReserve?'Останній заряд':paired?'Заряд усієї системи':'Заряд';
    return '<div class="eco-system-combined-charge eco-portable-charge"><div class="eco-system-combined-heading">'+
      '<span class="'+(paired?'eco-system-charge-label':'eco-mobile-charge-label')+'">'+label+'</span>'+
      chargeLabel(d,paired?'eco-system-combined-percent':'eco-battery-percent','strong')+
      '</div>'+chargeTrack(d.pct,d.name+(paired?' разом із батареєю':''),d)+
      '<small class="eco-remaining-energy" title="Розрахунковий залишок за номінальною ємністю та SOC">Залишок: '+remainingEnergy(capacityWh,d.pct,d)+'</small></div>';
  }

  function deviceView(d) {
    const size = capClass(d.capacityWh);
    const charge = level(d.pct);
    const capacity = niceWh(d.capacityWh);
    return '<article class="eco-device eco-standalone ' + size + ' charge-' + charge + flowClass(d) +
      (isDachaSecondary(d)?' eco-secondary-card':'') + (d.graceDisplay?' eco-grace-card':'') +
      (liveMode && !Number.isFinite(d.pct) ? ' eco-api-unavailable' : '') +
      '" aria-label="' + d.name + ', заряд ' + pctLabel(d.pct) + '">' +
      '<div class="eco-device-head"><div class="eco-device-ident">' +
      '<strong class="eco-device-name">' + d.name + '</strong>' +
      purposeLabel(d) + '</div><div class="eco-system-total"><strong>'+capacity+'</strong>'+operationBadge(d)+'</div></div>' +
      portableCharge(d,d.capacityWh) +
      (Number.isFinite(d.priorPowerAt)?'<small class="eco-previous-power">Попередній вимір · '+textEscape(cachedPowerOceanTime(d.priorPowerAt))+'</small>':'') +
      energyStats(d, d.capacityWh, d.pct) +
      (isDachaSecondary(d)?compactForecast(d):'') +
      solarDisclosure(d) +
      availabilityNote(d) +
      '</article>';
  }

  function cachedPowerOceanTime(at){
    return new Date(at).toLocaleString('uk-UA',{timeZone:'Europe/Kyiv',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  }
  function cachedPowerOceanView(d){
    const c=d.cachedPowerOcean, verified=c.freshCharge===true;
    const tag=verified?'Тільки заряд':'Застарілі дані';
    const note=verified?'Потужність недоступна. Прогноз з’явиться після нового виміру.':
      'Немає свіжих даних. Прогнози призупинено до відновлення зв’язку.';
    const stats=[['Мережа / заряд',c.inputW],['Будинок',c.outputW],['Батарея',c.batteryW]]
      .filter(([,v])=>Number.isFinite(v)).map(([label,v])=>'<div class="eco-device-stat"><span>'+label+'</span><strong>'+wattsLabel(v)+'</strong></div>').join('');
    return '<article class="eco-powerocean eco-cached-powerocean flow-idle charge-'+level(c.socPercent)+'" aria-label="PowerOcean, останні збережені дані">'+
      '<div class="eco-ocean-top"><div><h3>PowerOcean</h3>'+purposeLabel(d)+'</div><span class="eco-cached-tag'+(verified?' eco-soc-verified':'')+'">'+tag+'</span></div>'+
      '<div class="eco-cached-time">Останнє вимірювання: '+textEscape(cachedPowerOceanTime(c.updatedMs))+' (Київ)</div>'+
      '<div class="eco-system-combined-charge eco-portable-charge"><div class="eco-system-combined-heading"><span>'+(verified?'Заряд':'Останній заряд')+'</span><strong class="eco-system-combined-percent">'+pctLabel(c.socPercent)+'</strong></div>'+
      chargeTrack(c.socPercent,d.name+' (останній вимір)',{operation:'unknown'})+
      '<small class="eco-remaining-energy">Залишок: '+niceWh(Math.round(d.capacityWh*c.socPercent/100))+' із '+niceWh(d.capacityWh)+'</small></div>'+
      (stats?'<div class="eco-cached-time">Потужність на момент вимірювання</div><div class="eco-common-stats">'+stats+'</div>':'')+
      '<div class="eco-cached-time">'+note+'</div></article>';
  }
  function powerOceanView(d) {
    const cap=niceWh(d.capacityWh),last=d.lastPowerOceanSoc;
    const separate=!d.atReserve&&d.partialPowerOcean&&Number.isFinite(last?.socPercent);
    const verified=separate&&last.freshCharge===true;
    const label=verified?'Заряд · окремий вимір':'Останній заряд';
    const shown=separate?last.socPercent:d.pct;
    // Reuse the portable system layout. A cached SOC is display-only: it
    // never enters forecasts, aggregate live charge or numeric animations.
    const charge=separate?
      '<div class="eco-system-combined-charge eco-portable-charge '+(verified?'eco-soc-verified':'eco-ocean-stale-soc')+'"><div class="eco-system-combined-heading"><span>'+label+'</span><strong class="eco-system-combined-percent">'+pctLabel(shown)+'</strong></div>'+
      chargeTrack(shown,d.name+' (останній вимір)',{operation:'unknown'})+
      '<small class="eco-remaining-energy">Залишок: '+niceWh(Math.round(d.capacityWh*shown/100))+' із '+cap+'</small>'+
      '<small class="eco-ocean-soc-age">Вимір: '+textEscape(cachedPowerOceanTime(last.updatedMs))+'</small></div>':
      portableCharge(d,d.capacityWh,true);
    return '<article class="eco-powerocean charge-'+level(d.pct)+flowClass(d)+(liveMode&&!Number.isFinite(d.pct)&&!d.partialPowerOcean?' eco-api-unavailable':'')+
      ' eco-system eco-system-combined eco-ocean-unified" aria-label="PowerOcean, '+(separate?label+' ': 'заряд ')+pctLabel(shown)+'">'+
      '<div class="eco-system-head"><div class="eco-system-title"><strong>PowerOcean</strong>'+purposeLabel(d)+
      '<span class="eco-ocean-cap">'+d.batteryCount+(d.batteryCount === 1?' акумулятор':' акумулятори')+' · інвертор '+uk.format(d.inverterKw * 1000) + ' W'+'</span></div>'+
      '<div class="eco-system-total"><strong>'+cap+'</strong>'+operationBadge(d)+'</div></div>'+
      charge+(d.powerStuck?'<div class="eco-device-stats eco-common-stats"><div class="eco-device-stat"><span>Вхід</span><strong>—</strong></div><div class="eco-device-stat"><span>Вихід</span><strong>—</strong></div><div class="eco-device-stat"><span>Потужність не оновлюється '+helpButton('Стан визначається за зміною заряду; показники потужності зависли, прогноз призупинено.','Дані PowerOcean')+'</span></div></div>':energyStats(d,d.capacityWh,d.pct))+
      (d.partialPowerOcean?'':availabilityNote(d))+
      '</article>';
  }

  // Disclosure state survives telemetry updates that replace a station card.
  const expandedCards = new Set();
  function systemView(main, addon) {
    const capacityWh = main.capacityWh + addon.capacityWh;
    const soc = main.pct; // Single provider-reported SOC for the complete battery system.
    const label = main.id === 'dp3' ? 'Smart Extra Battery' : 'Додаткова батарея';
    const charge = level(soc);
    const detailKey = activeEcoLocation + ':' + main.id;
    const openDetails = expandedCards.has(detailKey) ? ' open' : '';
    return '<article class="eco-system eco-system-paired eco-system-combined charge-' + charge + flowClass(main) +
      (main.graceDisplay?' eco-grace-card':'') +
      (liveMode && !Number.isFinite(soc) ? ' eco-api-unavailable' : '') +
      '" aria-label="' + main.name + ' із додатковою батареєю, ємність ' + niceWh(capacityWh) +
      ', загальний заряд ' + pctLabel(soc) + '">' +
      '<div class="eco-system-head"><div class="eco-system-title"><strong>' + main.name +
      '</strong><span class="eco-system-tag" title="'+label+'"><span class="eco-addon-full">+ ' + label + '</span><span class="eco-addon-short">+ батарея</span></span>' + purposeLabel(main) + '</div>' +
      '<div class="eco-system-total"><strong>' + niceWh(capacityWh) + '</strong>' + operationBadge(main) + '</div></div>' +
      portableCharge(main,capacityWh,true) +
      (liveMode && (!Number.isFinite(soc)||main.depleted) ? availabilityNote(main) : '') +
      energyStats(main, capacityWh, soc) +
      '<details class="eco-card-details" data-eco-card="' + detailKey + '"' + openDetails +
      '><summary>Склад системи <span class="eco-card-chevron" aria-hidden="true"></span></summary>' +
      '<div class="eco-system-modules" aria-label="Склад системи">' +
      '<div class="eco-system-module"><span>' + textEscape(main.name) + '</span><strong>' +
      niceWh(main.capacityWh) + '</strong></div>' +
      '<div class="eco-system-module"><span>' + label + '</span><strong>' +
      niceWh(addon.capacityWh) + '</strong></div></div>' +
      solarDisclosure(main) +
      '</details>' +
      '</article>';
  }

  // Keep total capacity accurate while putting unsupported stations in one disclosure.
  const pendingExpanded = new Set();
  let lastRenderedDeviceMarkup = null;
  let lastRenderedDeviceLocation = null;
  function renderDeviceGrid(devices) {
    const addons = new Map(devices.filter(d => d.type === 'battery' && d.parentId).map(d => [d.parentId, d]));
    const ids = new Set(devices.map(d => d.id));
    const active=[], pending=[];
    const grouped=activeEcoLocation==='dacha';
    // House backup first, then the user's preferred downstream UPS order.
    const dachaOrder=['dp3','dp3eb','d3p','d2','r3pw'];
    const ordered=activeEcoLocation==='dacha'?[...devices].sort((a,b)=>dachaOrder.indexOf(a.id)-dachaOrder.indexOf(b.id)):devices;
    for (const d of ordered) {
      if (d.type==='battery' && d.parentId && ids.has(d.parentId)) continue;
      const addon=addons.get(d.id);
      if(d.cachedPowerOcean){active.push({markup:cachedPowerOceanView(d),wide:true});continue;}
      if (liveMode && !Number.isFinite(d.pct) && !d.graceReading && !d.partialPowerOcean) {
        if(activeEcoLocation==='dacha'&&d.id==='d2'&&live?.summary?.()?.mode==='worker'){
          // History is presentation only. Keep the router's slot even on a cold start.
          const h=d.routerHistory,age=Date.now()-h?.at;
          const valid=age>=0&&age<=86400000&&Number.isFinite(h?.soc)&&h.soc>=0&&h.soc<=100;
          const markup='<article class="eco-device eco-standalone eco-api-unavailable flow-idle">'+
            '<div class="eco-device-head"><div class="eco-device-ident"><strong class="eco-device-name">'+
            textEscape(d.name)+'</strong>'+purposeLabel(d)+'</div><span class="eco-operation">'+
            (valid?'Застарілі дані':'Немає свіжих даних')+'</span></div>'+
            (valid?'<div class="eco-system-combined-heading"><span>Останній заряд</span><strong class="eco-battery-percent">'+
              pctLabel(h.soc)+'</strong></div><small class="eco-previous-power">Попередній вимір · '+
              textEscape(cachedPowerOceanTime(h.at))+'</small>':'<small>'+niceWh(d.capacityWh)+'</small>')+'</article>';
          active.push({id:d.id,markup,secondary:true});
          continue;
        }
        pending.push('<div class="eco-pending-device eco-api-unavailable"><strong>' + textEscape(d.name) +
          '</strong>' + purposeLabel(d) + '<span>' + niceWh(d.capacityWh+(addon?.capacityWh||0)) + '</span><small class="site-help-label">Немає свіжих даних' + helpButton(
          (d.availability==='unsupported'?'EcoFlow API повертає 1006 · очікуємо сумісну інтеграцію':
          d.availability==='rate_limited'?'API тимчасово обмежує запити':
          d.availability==='not_listed'?'EcoFlow не повернув станцію у списку':
          d.availability==='api_error'?'Помилка запиту до EcoFlow':
          d.availability==='invalid_data'?'EcoFlow не повернув коректного заряду':
          'Немає свіжих даних · повторюємо перевірку'),'Причина недоступності '+d.name) +
          '</small></div>');
      } else {
        // Historical samples are used only for card presentation, not inventory,
        // totals, depletion evidence, current flow, or forecast calculations.
        const old=d.graceReading;
        const display=old?{...d,graceDisplay:true,pct:old.socPercent,inputW:old.inputW,outputW:old.outputW,
          operation:d.id==='po'?powerOceanFlow(old).state:'unknown',runtimeMinutes:null,chargeMinutes:null,batteryW:null,solarW:null}:d;
        let markup=addon?systemView(display,addon):d.type==='system'?powerOceanView(display):deviceView(display);
        if(Number.isFinite(d.averageRate)){
          const mean=Math.round(d.averageRate*(d.capacityWh+(addon?.capacityWh||0))/100);
          markup=markup.replace('</article>','<div class="eco-average">Середня розрядка <strong>≈ '+mean+' W</strong></div></article>');
        }
        const wasWide=old&&Number.isFinite(old.outputW)&&Number.isFinite(old.inputW)&&old.outputW-old.inputW>2;
        active.push({id:d.id,markup,secondary:isDachaSecondary(d),wide:Boolean(addon)||d.type==='system'||markup.includes('eco-autonomy-runtime')||Boolean(wasWide)});
      }
    }
    const partialFailure = devices.some(d => d.type !== 'battery' &&
      liveMode && !Number.isFinite(d.pct) && d.availability !== 'unsupported');
    const rows=[];
    const withLayout=(card,layout)=>card.markup.replace(/^<article class="([^"]+)"/,(_,classes)=>'<article class="'+classes+' '+layout+'"');
    let compact=[];
    function flushCompact(){
      while(compact.length){
        const count=compact.length===3?3:Math.min(2,compact.length);
        const group=compact.splice(0,count);
        rows.push(...group.map((card,i)=>withLayout(card,count===1?'eco-layout-wide':count===2?'eco-layout-half':'eco-layout-third'+(i===2?' eco-layout-third-last':''))));
      }
    }
    let mainRendered=false, separated=false;
    const separator='<div class="eco-power-separator" role="separator" aria-label="Відділення основної станції від локальних ДБЖ"></div>';
    for(const card of active){
      if(grouped&&card.id!=='dp3'&&mainRendered&&!separated){
        flushCompact();rows.push(separator);separated=true;
      }
      if(card.id==='dp3')mainRendered=true;
      if(card.secondary){flushCompact();rows.push(withLayout(card,'eco-layout-third'));}
      else if(card.wide){flushCompact();rows.push(withLayout(card,'eco-layout-wide'));}
      else compact.push(card);
    }
    flushCompact();
    if(grouped&&mainRendered&&!separated&&pending.length)rows.push(separator);
    return rows.join('') + (pending.length ?
      '<details class="eco-pending"' + (pendingExpanded.has(activeEcoLocation)?' open':'') +
      ' data-eco-pending="' + activeEcoLocation + '"><summary><span><strong>' +
      (partialFailure ? 'Частина моніторингу недоступна' : 'Немає свіжих даних') + '</strong>' +
      '<small>' + pending.length + ' станцій без свіжих показників</small></span>' +
      '<span class="eco-pending-chevron" aria-hidden="true">⌄</span></summary>' +
      '<div class="eco-pending-list">' + pending.join('') + '</div></details>' : '');
  }

  let activeEcoLocation = 'dacha';

  // Location metrics use all physical battery packs, including expansion batteries.
  const detailArea = $('eco-metrics-area');
  const detailPanel = $('eco-metric-detail');
  const preciseWh = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 3 });
  const percentValue = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });
  const textEscape = value => String(value).replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const exactCapacity = wh => Number.isFinite(wh)
    ? preciseWh.format(wh) + ' Wh' : '—';
  let metricOpen = null;

  function metricBreakdown(kind) {
    const devices = batterySystems(inventory[activeEcoLocation].devices);
    const total = devices.reduce((sum, item) => sum + item.capacityWh, 0);
    const known = devices.filter(d => Number.isFinite(d.pct));
    const knownWh = known.reduce((sum,d) => sum+d.capacityWh, 0);
    const stored = knownWh ? known.reduce((sum,d) => sum+d.capacityWh*d.pct/100, 0) : null;
    const weighted = stored !== null && knownWh ? stored/knownWh*100 : null;
    const fmtPercent = value => percentValue.format(value) + '%';
    const deviceShare = device => total ? device.capacityWh / total * 100 : 0;
    // Percent contribution to the location-wide weighted charge, not device SOC.
    const chargeContribution = device => knownWh && Number.isFinite(device.pct) ? device.capacityWh * device.pct / knownWh : null;
    const storedEnergyWh = device => Number.isFinite(device.pct) ? device.capacityWh * device.pct / 100 : null;
    const title = kind === 'capacity' ? 'Розподіл ємності локації'
      : kind === 'charge' ? (knownWh < total ? 'Внесок підключених станцій у середній заряд' : 'Внесок станцій у середній заряд')
      : 'Станції та акумулятори локації';

    const rows = devices.map((device, i) => {
      const name = textEscape(device.name);
      const capacity = exactCapacity(device.capacityWh);
      const share = deviceShare(device);
      const contribution = chargeContribution(device);
      const savedEnergy = storedEnergyWh(device);
      if (kind === 'count') {
        const type = device.type === 'battery' ? (device.parent
          ? 'Додаткова батарея до ' + textEscape(device.parent) : 'Акумуляторний модуль')
          : device.type === 'system' ? 'Домашня система' : 'Портативна зарядна станція';
        const operation = operationMeta[device.operation] || operationMeta.unknown;
        const powerLine = device.type === 'station' && Number.isFinite(device.inputW) && Number.isFinite(device.outputW)
          ? '<span>Вхід ' + device.inputW + ' W · вихід ' + device.outputW + ' W</span>'
          : '';
        return '<div class="eco-detail-device eco-detail-inventory">' +
          '<div class="eco-detail-item-heading"><span class="eco-detail-index">' + (i + 1) +
          '</span><span class="eco-detail-device-name">' + name + '<small>' + type + '</small></span></div>' +
          '<div class="eco-detail-inventory-stats"><span><b>' + capacity + '</b> ємність</span>' +
          '<span><b class="eco-detail-percent" data-level="' + level(device.pct) + '">' +
          pctLabel(device.pct) + '</b> заряд'+(device.estimated?' (оцінка)':'')+'</span>' +
          '<span>' + textEscape(operation.label) + '</span>' + powerLine + '</div></div>';
      }
      if (kind === 'capacity') {
        return '<div class="eco-detail-device eco-detail-capacity">' +
          '<span class="eco-detail-device-name">' + name + '</span>' +
          '<strong>' + fmtPercent(share) + ' від локації</strong>' +
          '<div class="eco-detail-track"><i style="width:' + share + '%"></i></div>' +
          '<small>' + capacity + ' із ' + exactCapacity(total) + '</small></div>';
      }
      return '<div class="eco-detail-device eco-detail-charge">' +
        '<span class="eco-detail-device-name">' + name + '</span>' +
        '<strong class="eco-detail-contribution">' + (contribution === null ? '—' : '+' + fmtPercent(contribution)) + '</strong>' +
        '<div class="eco-detail-track"><i style="width:' + (contribution ?? 0) +
        '%" data-level="' + level(device.pct) + '"></i></div>' +
        '<small>Заряд ' + pctLabel(device.pct) + ' · частка ємності ' + fmtPercent(share) +
        '</small><small><strong class="eco-detail-stored">' + (savedEnergy === null ? 'Дані недоступні' : niceWh(Math.round(savedEnergy)) + ' запасено') + '</strong></small>' +
        '<small>' + (contribution === null ? 'Внесок невідомий' :
        fmtPercent(share) + ' × ' + pctLabel(device.pct) + ' = +' +
        fmtPercent(contribution) + ' загального заряду') + '</small></div>';
    }).join('');

    const capacityDistribution = kind === 'capacity' && total
      ? '<div class="eco-detail-distribution" role="img" aria-label="Частки загальної ємності">' +
        devices.map(device => '<i style="width:' + deviceShare(device) +
          '%" title="' + textEscape(device.name) + ': ' + fmtPercent(deviceShare(device)) + '"></i>').join('') +
        '</div>' : '';
    const chargeDistribution = kind === 'charge' && total
      ? '<div class="eco-detail-contribution-bar" role="img" aria-label="Внески станцій у середній заряд ' +
        (weighted === null ? 'невідомий' : fmtPercent(weighted)) + '">' + devices.map(device =>
          '<i data-level="' + level(device.pct) + '" style="width:' +
          (chargeContribution(device) ?? 0) + '%" title="' + textEscape(device.name) + ': +' +
          (chargeContribution(device) === null ? 'невідомо' : fmtPercent(chargeContribution(device))) + ' середнього заряду"></i>').join('') + '</div>' : '';
    const formula = kind === 'capacity'
      ? '<div class="eco-detail-total"><span>Загальна ємність</span><strong>' +
        exactCapacity(total) + ' = 100%</strong></div>'
      : kind === 'charge'
        ? '<div class="eco-detail-formula"><span>Внески в середній заряд</span>' +
          '<strong>' + (weighted === null ? 'Поки немає даних про заряд' :
          known.map(device => fmtPercent(chargeContribution(device))).join(' + ') +
          ' = ' + fmtPercent(weighted) +
          (knownWh < total ? ' · тільки ' + known.length + ' із ' + devices.length + ' систем' : '')) + '</strong></div>'
        : '<div class="eco-detail-total"><span>Усього акумуляторів і станцій</span><strong>' +
          physicalDevices(inventory[activeEcoLocation].devices).length + '</strong></div>';

    const note = kind === 'capacity'
      ? 'Частка від загальної номінальної ємності, незалежно від поточного заряду'
      : kind === 'charge'
        ? (weighted === null ? 'Заряд ще недоступний' : knownWh < total
          ? 'Розрахунок лише для систем із доступним зарядом. Інші не вважаємо розрядженими.'
          : 'Внесок у загальні ' + Math.round(weighted) + '%: враховано і ємність, і заряд')
        : 'Перелік пристроїв, їхній заряд, ємність та стан';
    return '<div class="eco-detail-heading"><strong>' + title +
      '</strong><span>' + textEscape(note) + '</span></div>' +
      capacityDistribution + chargeDistribution +
      '<div class="eco-detail-grid">' + rows + '</div>' + formula;
  }

  function displayMetric(kind) {
    if (!detailArea || !detailPanel || !['capacity', 'charge', 'count'].includes(kind)) return;
    if (metricOpen !== kind) {
      detailPanel.innerHTML = metricBreakdown(kind);
      detailPanel.scrollTop = 0;
      metricOpen = kind;
    }
    detailPanel.hidden = false;
    detailArea.querySelectorAll('[data-eco-metric]').forEach(button => {
      const selected = button.dataset.ecoMetric === kind;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-expanded', String(selected));
    });
  }
  function clearMetric() {
    if (!detailArea || !detailPanel) return;
    metricOpen = null;
    detailPanel.hidden = true;
    detailArea.querySelectorAll('[data-eco-metric]').forEach(button => {
      button.classList.remove('is-selected');
      button.setAttribute('aria-expanded', 'false');
    });
  }
  // Keep the battery overview visible. Switch breakdowns only on explicit tap/click.
  // Automatic hover or outside-click dismissal caused the section to jump on iPhone/desktop.
  if (detailArea && detailPanel) {
    detailArea.addEventListener('click', event => {
      const trigger = event.target.closest('button[data-eco-metric]');
      if (!trigger) return;
      const kind = trigger.dataset.ecoMetric;
      if (metricOpen === kind && !detailPanel.hidden) clearMetric();
      else displayMetric(kind);
    });
  }

  let backupTab = 'ecoflow';
  function selectBackupTab(name) {
    const generatorAvailable = activeEcoLocation === 'dacha';
    backupTab = name === 'ecoflow' ? 'ecoflow' : generatorAvailable && name === 'generator' ? 'generator' : null;
    root.classList.toggle('is-generator-tab', backupTab === 'generator');
    const tools=$('eco-monitor-tools');if(tools)tools.hidden=backupTab!=='ecoflow';
    $('eco-section-title').textContent = backupTab === 'generator' ? 'Генератор' : 'EcoFlow';
    $('eco-tab-ecoflow').hidden = backupTab !== 'ecoflow';
    $('eco-tab-generator').hidden = backupTab !== 'generator';
    ['ecoflow', 'generator'].forEach(tab => {
      const button = $('eco-select-' + tab);
      button.setAttribute('aria-expanded', String(backupTab === tab));
      button.classList.toggle('is-active', backupTab === tab);
    });
  }
  ['ecoflow', 'generator'].forEach(tab => {
    $('eco-select-' + tab).addEventListener('click', () => {
      selectBackupTab(backupTab === tab ? null : tab);
      playEnergyEntrance(activeEcoLocation,true);
    });
  });

  function renderSolar(place) {
    const section = $('eco-solar');
    const station = place.devices.find(d => d.id === 'dp3' && d.solar);
    if (!section || !station) return;
    const pv = station.solar;
    const solarPower = Number.isFinite(pv.currentW) ? pv.currentW
      : Number.isFinite(pv.highW) && Number.isFinite(pv.lowW) ? pv.highW + pv.lowW : null;
    const formatPower = solarPowerLabel;
    const percentOf = (current, max) =>
      Number.isFinite(current) ? Math.max(0, Math.min(100, current / max * 100)) + '%' : '0%';
    const updateChannel = (kind, power, maximum) => {
      $('eco-solar-' + kind).textContent = formatPower(power) + ' / ' + formatPower(maximum);
      $('eco-solar-' + kind + '-fill').style.width = percentOf(power, maximum);
    };
    $('eco-solar-max').textContent = formatPower(pv.maxW);
    $('eco-solar-current').textContent = formatPower(solarPower);
    $('eco-solar-today').textContent = niceWh(pv.todayWh);
    $('eco-solar-fill').style.width = percentOf(solarPower, pv.maxW);
    const progress = $('eco-solar-track');
    progress.setAttribute('aria-valuemax', String(pv.maxW));
    if (solarPower === null) {
      progress.removeAttribute('aria-valuenow');
      progress.setAttribute('aria-valuetext', 'Дані недоступні');
    } else {
      progress.setAttribute('aria-valuenow', String(solarPower));
      progress.setAttribute('aria-valuetext', formatPower(solarPower));
    }
    $('eco-solar-availability').textContent = pv.connected === true
      ? 'Сонячний вхід DELTA Pro 3' : 'Очікується підключення EcoFlow';
    updateChannel('high', pv.highW, pv.highMaxW);
    updateChannel('low', pv.lowW, pv.lowMaxW);
  }

  function updateLocation(id, refreshOnly = false, completedCheckId = null) {
    if (!Object.prototype.hasOwnProperty.call(demoInventory, id)) return;
    // Rebuild from the current per-device transport cache, even if no poll event
    // has fired since a location change. Never reuse an expired UI snapshot.
    applyReadings();
    const place = inventory[id];
    const packs = physicalDevices(place.devices);
    const systems = batterySystems(place.devices);
    const totalWh = systems.reduce((v, d) => v + (d.capacityWh || 0), 0);
    const allKnown = systems.every(d => Number.isFinite(d.capacityWh));
    const knownSystems = systems.filter(d=>Number.isFinite(d.pct));
    const knownCapacityWh = knownSystems.reduce((sum,d)=>sum+d.capacityWh,0);
    const allChargesKnown = knownSystems.length === systems.length;
    const weighted = knownCapacityWh
      ? Math.round(knownSystems.reduce((sum,d)=>sum+d.capacityWh*d.pct,0)/knownCapacityWh*10)/10
      : null;
    if(id!==activeEcoLocation||!refreshOnly)localPollResult=null;
    activeEcoLocation = id;
    if (!refreshOnly) clearMetric();
    root.dataset.location = id;
    const empty = place.devices.length === 0;
    $('eco-select-generator').hidden = id !== 'dacha';
    $('eco-location-summary').hidden = empty || systems.length < 2;
    $('eco-overview-details').hidden = true;
    // Dacha has EcoFlow stations again; keep Generator as a separate selectable tab.
    if (!refreshOnly) selectBackupTab('ecoflow');
    $('eco-selected-location').textContent = place.name;
    $('eco-space-name').textContent = place.space;
    $('eco-count').textContent = String(packs.length);
    $('eco-capacity').textContent = !packs.length ? '—' : allKnown ? niceWh(totalWh) : 'Уточнюється';
    const available=systems.filter(d=>Number.isFinite(d.pct));
    const coverage=$('eco-data-coverage');
    if (coverage) {
      const remainingWh=available.reduce((sum,d)=>sum+d.capacityWh*d.pct/100,0);
      const availableWh=available.reduce((sum,d)=>sum+d.capacityWh,0);
      const count=available.length<systems.length?available.length+'/'+systems.length+' станцій':systems.length+' '+(systems.length===1?'станція':systems.length<5?'станції':'станцій');
      coverage.textContent=(available.length?uk.format(Math.round(remainingWh))+' / '+niceWh(availableWh):'Немає даних')+' · '+count;
      coverage.title='Розрахунковий залишок енергії та номінальна ємність станцій із доступними показниками'+(available.length<systems.length?'. Повна ємність локації: '+niceWh(totalWh):'');
    }
    const partial = liveMode && !allChargesKnown;
    const hasEstimates = knownSystems.some(d => d.estimated === true);
    const averageLabel = (partial ? 'Заряд доступних станцій' : 'Загальний заряд')+(hasEstimates?' (оцінка)':'');
    if ($('eco-location-charge-label')) $('eco-location-charge-label').textContent = averageLabel;
    if ($('eco-metric-charge-label')) $('eco-metric-charge-label').textContent = averageLabel;
    const grid=$('eco-devices');
    const old=refreshOnly&&id===lastRenderedDeviceLocation?captureChargeLabels(grid):new Map();
    const aggregateKey=id+':average:'+knownSystems.map(d=>d.id).join(',')+':'+hasEstimates;
    const aggregateKind=hasEstimates?'estimated-soc':'soc';
    const aggregateChanged=$('eco-location-charge-value').dataset.ecoNumberKey!==aggregateKey||$('eco-location-charge-value').dataset.ecoNumber!==String(weighted);
    if(aggregateChanged&&aggregateEntrance){aggregateEntrance.cancel();aggregateEntrance=null;}
    setAggregateNumber($('eco-demo-total'),weighted,aggregateKind,aggregateKey+':metric',!refreshOnly);
    $('eco-demo-total').dataset.level = weighted === null ? 'unknown' : level(weighted);
    // One bar represents the capacity-weighted average charge across physical batteries.
    const overallTrack = $('eco-location-charge-track');
    setAggregateNumber($('eco-location-charge-value'),weighted,aggregateKind,aggregateKey,!refreshOnly);
    overallTrack.dataset.level = weighted === null ? 'unknown' : level(weighted);
    overallTrack.dataset.energyDirection = aggregateDirection(systems);
    overallTrack.setAttribute('aria-label', averageLabel);
    $('eco-location-charge-fill').style.width = weighted === null ? '0%' : weighted + '%';
    if (weighted === null) {
      overallTrack.removeAttribute('aria-valuenow');
      overallTrack.setAttribute('aria-valuetext', 'Заряд невідомий');
    } else {
      overallTrack.setAttribute('aria-valuenow', String(weighted));
      overallTrack.setAttribute('aria-valuetext', weighted + ' відсотків');
    }
    const deviceMarkup = (place.devices.length ? renderDeviceGrid(place.devices) : '<div class="eco-empty-state"><strong>Немає станцій, доступних через API</strong></div>') +
      (id === 'dacha' ? unassignedSection() : '');
    // Keep DOM and open details intact when nothing visible has changed.
    const redraw=!refreshOnly||id!==lastRenderedDeviceLocation||deviceMarkup!==lastRenderedDeviceMarkup;
    if(redraw){
      grid.innerHTML=deviceMarkup;
      lastRenderedDeviceMarkup=deviceMarkup;
      lastRenderedDeviceLocation=id;
    }
    // Only formatted numeric targets on this location classify the poll.
    if(completedCheckId!==null)localPollResult={checkId:completedCheckId,outcome:numericOutcome(old,captureChargeLabels(grid))};
    renderConnection();
    if(redraw||aggregateChanged)animateChargeChanges(grid,old);
    if(knownSystems.some(d=>id!=='dacha'||d.id==='dp3'))window.svitloOpening?.update('station');
    playEnergyEntrance(id,knownSystems.length>0);
    renderSolar(place);
    if (refreshOnly && metricOpen && detailPanel && !detailPanel.hidden) {
      detailPanel.innerHTML = metricBreakdown(metricOpen);
    }
  }

  root.addEventListener('toggle', event => {
    const item=event.target;
    if (item?.matches?.('details.eco-card-details')) {
      const key=item.dataset.ecoCard;
      if (key) { if(item.open) expandedCards.add(key); else expandedCards.delete(key); }
      return;
    }
    if (!item?.matches?.('details.eco-pending')) return;
    const key=item.dataset.ecoPending;
    if (item.open) pendingExpanded.add(key); else pendingExpanded.delete(key);
  },true);
  const selectedButton = document.querySelector('[data-location].selected');
  const restored = selectedButton?.dataset.location || 'dacha';
  window.addEventListener('svitlo:revealed',()=>playEnergyEntrance(activeEcoLocation,true),{once:true});
  updateLocation(restored);
  live?.subscribe(event => {
    updateLocation(activeEcoLocation,true,event?.kind==='poll'?event.checkId:null);
    window.dispatchEvent?.(new CustomEvent('svitlo:actual-flow-update'));
  });
  live?.subscribePoll?.(renderPollIndicator);
  live?.start();
  document.addEventListener('visibilitychange',()=>{
    clearEntranceObservers();
    if(document.visibilityState!=='hidden')playEnergyEntrance(activeEcoLocation,true);
  });
  window.matchMedia?.('(prefers-reduced-motion: reduce)')?.addEventListener?.('change',()=>{
    clearEntranceObservers();
    playEnergyEntrance(activeEcoLocation,true);
  });
  // Local clock only; transport owns the polling schedule.
  window.setInterval?.(renderPollIndicator,500);
  window.addEventListener('svitlo:location-change', e => {
    const id=e.detail?.id;
    if(!Object.prototype.hasOwnProperty.call(demoInventory,id))return;
    updateLocation(id);
    // Transport coalesces rapid navigation and shares one global snapshot.
    const keys=batterySystems(inventory[id].devices).map(d=>id+':'+d.id);
    live?.refreshForLocation?.(keys);
  });
  // One tick per minute is enough; skip forecasts whose displayed values did not change.
  let lastOutageRenderKey = null;
  window.addEventListener('svitlo:outage-update', () => {
    const context = window.NasheSvitloOutageContext?.(activeEcoLocation,undefined,activeEcoLocation==='home'&&window.NasheSvitloActualFlow?.('home:po')?.state==='charging');
    const key = activeEcoLocation + ':' +
      (context && Number.isFinite(context.minutes)
        ? (context.emergency?'emergency:':'normal:') + (context.preliminary?'preliminary:':'confirmed:') + (context.current ? 'current:' : 'next:') + Math.ceil(context.minutes) + ':' + (Number.isFinite(context.nextStartMinutes)?Math.floor(context.nextStartMinutes):'unknown') + ':' + (context.nextStartLabel||'')
        : 'unknown');
    if (key === lastOutageRenderKey) return;
    lastOutageRenderKey = key;
    updateLocation(activeEcoLocation,true);
  });
})();
