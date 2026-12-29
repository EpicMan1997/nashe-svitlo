import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import worker,{signedHeaders,normalize,TelemetryGate,requestApi,mergeSources,retainPowerOcean,independentPowerOceanSoc,powerOceanComplete,river2CoherentReading,routerCoherentReading,classifyDp3Frame,telegramObservation,telegramDecision,telegramRequestedSync,telegramEdit,sendTelegramResult,sendTelegram,telegramCard} from './worker.mjs';
test('HMAC matches existing Python signing order',async()=>{
 const h=await signedHeaders('access','secret',{sn:'test-device'},'123456','1234567890');
 assert.equal(h.sign,createHmac('sha256','secret').update('sn=test-device&accessKey=access&nonce=123456&timestamp=1234567890').digest('hex'));
});
test('combined SOC and zero watts remain correct; no missing values invented',()=>{
 assert.deepEqual(normalize({cmsBattSoc:39.9,powInSumW:0,powOutSumW:506},'dp3','stamp'),{updatedAt:'stamp',socPercent:39.9,inputW:0,outputW:506,operation:'discharging'});
 assert.deepEqual(normalize({'pd.soc':80,'pd.wattsInSum':0,'pd.wattsOutSum':0},'d2','stamp'),{updatedAt:'stamp',socPercent:80,inputW:0,outputW:0,operation:'holding'});
 assert.equal(normalize({'pd.soc':false},'d2','stamp'),null);
 assert.equal(normalize({'pd.soc':80},'d2','stamp').outputW,undefined);
});
test('public interface blocks writes and unexpected browser origins',async()=>{
 assert.equal((await worker.fetch(new Request('https://test/snapshot'),{})).status,403);
 assert.equal((await worker.fetch(new Request('https://test/snapshot',{method:'POST'}),{})).status,405);
});
test('missing keys back off globally without emitting invented readings',async()=>{
 const map=new Map(),storage={get:async k=>map.get(k),put:async(k,v)=>{map.set(k,v);}};
 const gate=new TelemetryGate({storage},{});
 const a=await (await gate.fetch(new Request('https://internal/health'))).json();
 const b=await (await gate.fetch(new Request('https://internal/health'))).json();
 assert.equal(a.problem,'missing_secrets');assert.equal(a.devices,0);assert.equal(a.refreshSeconds,120);
 assert.deepEqual(b,a);
});

test('root endpoint identifies the deployed gateway without contacting EcoFlow',async()=>{
 const response=await worker.fetch(new Request('https://test/'),{});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{service:'nashe-svitlo-ecoflow',mode:'read-only',health:'/health'});
 assert.equal(response.headers.get('Cache-Control'),'no-store');
});

test('Cloudflare-compatible transport never follows redirects or forwards credentials',async t=>{
 const previous=globalThis.fetch;
 t.after(()=>{globalThis.fetch=previous;});
 let calls=0;
 globalThis.fetch=async (url,opts)=>{
  calls++;
  assert.equal(opts.redirect,'manual');
  assert.equal(opts.method,'GET');
  assert.equal(url.hostname,'api-e.ecoflow.com');
  assert.ok(opts.headers.sign);
  return new Response(null,{status:302,headers:{Location:'https://untrusted.invalid/'}});
 };
 const env={ECOFLOW_ACCESS_KEY:'access',ECOFLOW_SECRET_KEY:'secret'};
 await assert.rejects(requestApi(env,'/iot-open/sign/device/list'),{message:'unexpected_redirect'});
 assert.equal(calls,1);
 globalThis.fetch=async()=>new Response(JSON.stringify({code:1000,message:'private data never returned'}),{status:200});
 await assert.rejects(requestApi(env,'/iot-open/sign/device/list'),{message:'api_code_1000'});
 globalThis.fetch=async()=>new Response(JSON.stringify({code:0,data:[]}),{status:200});
 assert.deepEqual(await requestApi(env,'/iot-open/sign/device/list'),[]);
});

test('MQTT primary per station, official fallback, partial data and stale timestamps',()=>{
 const now=Date.now(),stamp=new Date(now-2000).toISOString(),old=new Date(now-250000).toISOString();
 const full=(soc,updatedAt=stamp)=>({socPercent:soc,inputW:0,outputW:20,updatedAt,secret:'never'});
 const f=mergeSources({devices:{'dacha:dp3':full(70),'dacha:d2':{socPercent:80,updatedAt:stamp},'dacha:d3p':full(77),'dacha:r3pw':full(100,old),'solovky:r2':{socPercent:80,updatedAt:stamp},'unknown:device':full(2)}},{devices:{'dacha:dp3':full(30),'dacha:d2':full(82)}},now);
 assert.equal(f.devices['dacha:dp3'].source,'private-mqtt');
 assert.equal(f.devices['dacha:dp3'].socPercent,70);
 assert.equal(f.devices['dacha:d2'].source,'official-api');
 assert.equal(f.devices['dacha:d3p'].socPercent,77);
 assert.equal(f.devices['solovky:r2'].outputW,undefined);
 assert.equal(f.devices['solovky:r2'].updatedAt,stamp);
 assert.equal(f.devices['dacha:r3pw'],undefined);
 assert.equal(f.devices['unknown:device'],undefined);
 assert.equal(f.devices['dacha:dp3'].secret,undefined);
});
test('configured gateway reads protected MQTT cache before official API',async t=>{
 const prev=globalThis.fetch;t.after(()=>{globalThis.fetch=prev;});
 const stamp=new Date().toISOString();let calls=0;
 globalThis.fetch=async(url,opts)=>{
  calls++;assert.match(String(url),/nashe-svitlo-private/);assert.equal(opts.headers.Authorization,'Bearer '+'x'.repeat(40));assert.equal(opts.redirect,'manual');
  return Response.json({version:1,mode:'private-mqtt',devices:Object.fromEntries(['dacha:dp3','dacha:d2','solovky:d2','naumenky:d2','dacha:d3p'].map(k=>[k,{socPercent:80,inputW:0,outputW:0,updatedAt:stamp}]))});
 };
 const map=new Map(),storage={get:async k=>map.get(k),put:async(k,v)=>{map.set(k,v);}};
 const gate=new TelemetryGate({storage},{PRIVATE_MQTT_TOKEN:'x'.repeat(40)});
 const f=await (await gate.fetch(new Request('https://internal/snapshot'))).json();
 assert.equal(calls,1);assert.equal(f.devices['dacha:d3p'].source,'private-mqtt');assert.equal(f.mqttEnabled,true);
});

test('PowerOcean battery sign controls state, not grid or household load, and schedule survives gateway',()=>{
 const now=Date.now(),stamp=new Date(now-1000).toISOString(),next=new Date(now+100000).toISOString();
 const frame=mergeSources({nextCollectionAt:next,devices:{'home:po':{socPercent:61,gridW:0,homeW:365,batteryW:-365,updatedAt:stamp}}},null,now);
 assert.equal(frame.nextCollectionAt,next);assert.equal(frame.devices['home:po'].operation,'discharging');
 assert.equal(frame.devices['home:po'].batteryW,-365);assert.equal(frame.devices['home:po'].outputW,365);
});

test('simultaneous input and output use net power for portable stations',()=>{
 const now=Date.now(),updatedAt=new Date(now-1000).toISOString();
 const frame=mergeSources({devices:{'solovky:d2':{socPercent:81,inputW:24,outputW:61,updatedAt},'dacha:d3p':{socPercent:77,inputW:38,outputW:38,updatedAt},'naumenky:d2':{socPercent:99,inputW:90,outputW:20,updatedAt}}},null,now);
 assert.equal(frame.devices['solovky:d2'].operation,'discharging');
 assert.equal(frame.devices['dacha:d3p'].operation,'holding');
 assert.equal(frame.devices['naumenky:d2'].operation,'charging');
});

test('gateway exposes actual collection time separately from its own response time',()=>{
 const now=Date.now(),emittedAt=new Date(now-60000).toISOString(),nextCollectionAt=new Date(now+40000).toISOString();
 const f=mergeSources({emittedAt,nextCollectionAt,devices:{}},null,now);
 assert.equal(f.mqttCollectionAt,emittedAt);assert.equal(f.nextCollectionAt,nextCollectionAt);assert.notEqual(f.emittedAt,f.mqttCollectionAt);
});

test('gateway validates last-known history without manufacturing zero or exposing extra fields',()=>{
 const now=Date.now(),at=new Date(now-300000).toISOString(),emittedAt=new Date(now-1000).toISOString();
 const record={socPercent:4,updatedAt:at,discharging:true,serial:'not-public'};
 const f=mergeSources({emittedAt,devices:{},lastKnown:{'dacha:r3pw':record,'dacha:d2':{...record,socPercent:101},'unknown':record,'home:po':{...record,updatedAt:new Date(now-86400001).toISOString()}}},null,now);
 assert.deepEqual(f.lastKnown,{'dacha:r3pw':{socPercent:4,updatedAt:at,discharging:true}});
 assert.equal(f.devices['dacha:r3pw'],undefined);
 assert.equal(mergeSources({emittedAt:new Date(now-360001).toISOString(),devices:{},lastKnown:{}},null,now).lastKnown,undefined);
});

test('charge ETA survives gateway without altering MQTT priority or accepting capped values',()=>{
 const now=Date.now(),updatedAt=new Date(now-1000).toISOString();
 const actual={socPercent:40,inputW:1500,outputW:0,chargeMinutes:218,updatedAt};
 const f=mergeSources({devices:{'dacha:dp3':actual,'dacha:r3pw':{...actual,chargeMinutes:5939},'dacha:d3p':{...actual,chargeMinutes:0}}},{devices:{'dacha:dp3':{...actual,chargeMinutes:100}}},now);
 assert.equal(f.devices['dacha:dp3'].chargeMinutes,218);
 assert.equal(f.devices['dacha:dp3'].source,'private-mqtt');
 assert.equal(f.devices['dacha:r3pw'].chargeMinutes,undefined);
 assert.equal(f.devices['dacha:d3p'].chargeMinutes,undefined);
 assert.equal(normalize({cmsBattSoc:40,powInSumW:1500,powOutSumW:0,cmsChgRemTime:218,bmsChgRemTime:55},'dp3',updatedAt).chargeMinutes,218);
 assert.equal(normalize({'pd.soc':40,'bms_emsStatus.chgRemainTime':90},'d2',updatedAt).chargeMinutes,90);
});

test('transient private-cache transport failures retain only still-fresh MQTT readings',async t=>{
 const prev=globalThis.fetch;t.after(()=>{globalThis.fetch=prev;});
 const now=Date.now(),updatedAt=new Date(now-1000).toISOString();
 const records=Object.fromEntries(['dacha:dp3','dacha:d2','solovky:d2','naumenky:d2','dacha:d3p','dacha:r3pw','solovky:r2'].map(k=>[k,{socPercent:80,inputW:0,outputW:20,updatedAt}]));
 records['home:po']={socPercent:61,gridW:0,homeW:365,batteryW:-365,updatedAt};
 const snapshot={version:1,mode:'private-mqtt',emittedAt:updatedAt,devices:records};
 const map=new Map(),storage={get:async k=>map.get(k),put:async(k,v)=>{map.set(k,v);}};
 const gate=new TelemetryGate({storage},{PRIVATE_MQTT_TOKEN:'x'.repeat(40)});
 globalThis.fetch=async()=>Response.json(snapshot);
 const read=async()=>(await gate.fetch(new Request('https://internal/snapshot'))).json();
 assert.equal((await read()).devices['home:po'].socPercent,61);
 map.get('state').nextAt=0;
 globalThis.fetch=async()=>{throw Error('network');};
 const cached=await read();
 assert.equal(cached.devices['home:po'].updatedAt,updatedAt);
 assert.equal(cached.devices['solovky:r2'].outputW,20);
 assert.equal(map.get('state').problem,'private_unavailable');
 // Explicit successful snapshot omitting a station must supersede the previous snapshot.
 map.get('state').nextAt=0;
 globalThis.fetch=async()=>Response.json({...snapshot,devices:Object.fromEntries(Object.entries(records).filter(([k])=>k!=='home:po'))});
 assert.equal((await read()).devices['home:po'],undefined);
 // Expired fields are never made current by an HTTP retry.
 map.get('state').nextAt=0;
 map.get('state').privateFrame.devices['solovky:r2'].updatedAt=new Date(now-240001).toISOString();
 globalThis.fetch=async()=>{throw Error('network');};
 assert.equal((await read()).devices['solovky:r2'],undefined);
});

test('PowerOcean history survives successful omission, HTTP failure and DO restart without becoming live',async t=>{
 const prev=globalThis.fetch;t.after(()=>{globalThis.fetch=prev;});
 const at=new Date(Date.now()-1000).toISOString();
 const base=Object.fromEntries(['dacha:dp3','dacha:d2','solovky:d2','naumenky:d2'].map(k=>[k,{socPercent:80,inputW:0,outputW:20,updatedAt:at}]));
 const po={socPercent:61,gridW:0,homeW:365,batteryW:-365,updatedAt:at,serial:'must-not-leak'};
 let frame={version:1,mode:'private-mqtt',emittedAt:at,devices:{...base,'home:po':po}};
 globalThis.fetch=async()=>Response.json(frame);
 const map=new Map(),storage={get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)};
 let gate=new TelemetryGate({storage},{PRIVATE_MQTT_TOKEN:'x'.repeat(40)});
 const read=async()=>(await gate.fetch(new Request('https://internal/snapshot'))).json();
 let r=await read();assert.equal(r.devices['home:po'].socPercent,61);
 assert.equal(r.cachedPowerOcean.batteryW,-365);assert.equal(r.cachedPowerOcean.serial,undefined);
 frame={...frame,devices:base};map.get('state').nextAt=0;
 gate=new TelemetryGate({storage},{PRIVATE_MQTT_TOKEN:'x'.repeat(40)});
 r=await read();assert.equal(r.devices['home:po'],undefined);
 assert.equal(r.cachedPowerOcean.updatedAt,at);assert.equal(r.cachedPowerOcean.socPercent,61);
 map.get('state').nextAt=0;globalThis.fetch=async()=>{throw Error('network');};
 r=await read();assert.equal(r.cachedPowerOcean.updatedAt,at);assert.equal(r.devices['home:po'],undefined);
});
test('PowerOcean history rejects old or synthetic SOC, prefers newest genuine measurement',()=>{
 const now=Date.now(),at=new Date(now-300000).toISOString(),next=new Date(now-1000).toISOString();
 const prior={cachedPowerOcean:{socPercent:61,inputW:0,outputW:365,batteryW:-365,updatedAt:at}};
 assert.equal(retainPowerOcean(prior,null,now).updatedAt,at);
 const n=retainPowerOcean(prior,{lastKnown:{'home:po':{socPercent:59,updatedAt:next}}},now);
 assert.equal(n.socPercent,59);assert.equal(n.batteryW,undefined);assert.equal(n.updatedAt,next);
 assert.equal(retainPowerOcean(prior,{devices:{'home:po':{socPercent:0,updatedAt:next,estimated:true}}},now).socPercent,61);
 assert.equal(retainPowerOcean(prior,null,now+86400000),null);
});


test('Telegram confirms active transitions but never posts holding',()=>{
 const t=Date.now(),reading=(at,i,o)=>({socPercent:81,inputW:i,outputW:o,updatedAt:new Date(at).toISOString(),source:'private-mqtt'});
 let r=telegramObservation({},reading(t,200,0),t);
 assert.equal(r.message,null);
 assert.equal(telegramObservation(r.state,reading(t,200,0),t+30000).message,null);
 r=telegramObservation(r.state,reading(t+60000,200,0),t+60000);
 assert.match(r.message,/<b><a href="https:\/\/epicman1997\.github\.io\/nashe-svitlo\/">DELTA Pro 3<\/a><\/b>/);assert.match(r.message,/Заряджається/);
 r=telegramObservation(r.confirmed,reading(t+120000,0,20),t+120000);assert.equal(r.message,null);
 r=telegramObservation(r.state,reading(t+180000,0,30),t+180000);assert.equal(r.message,null);assert.equal(r.state.stable,'charging');
 r=telegramObservation(r.state,reading(t+240000,0,90),t+240000);assert.equal(r.message,null);
 r=telegramObservation(r.state,reading(t+270000,0,90),t+270000);assert.equal(r.message,null);
 r=telegramObservation(r.state,reading(t+300000,0,90),t+300000);assert.match(r.message,/Розряджається/);
 assert.match(r.message,/90 W/);assert.equal(r.confirmed.stable,'discharging');
 assert.equal(telegramObservation(r.confirmed,reading(t+300000,0,90),t+300000).message,null);
 assert.equal(telegramObservation(r.confirmed,reading(t,500,0),t+300000).message,null);
});
test('Telegram missing readings clear pending weak confirmation and failed send can retry on new sample',()=>{
 const now=Date.now(),reading=(at)=>({socPercent:80,inputW:100,outputW:0,updatedAt:new Date(at).toISOString(),source:'private-mqtt'});
 const first=telegramObservation({stable:'discharging'},reading(now-120000),now);
 const gap=telegramObservation(first.state,null,now);
 assert.equal(gap.state.count,0);
 const second=telegramObservation(gap.state,reading(now-60000),now);
 assert.equal(second.message,null);
 const failed=telegramObservation(second.state,reading(now),now);
 assert.match(failed.message,/Заряджається/);
 assert.equal(failed.state.stable,'discharging');
 assert.match(telegramObservation(failed.state,reading(now+60000),now+60000).message,/Заряджається/);
});
test('Telegram scheduled entry is internal only, sends to configured chat and does not expose secrets',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const env={TELEGRAM_BOT_TOKEN:'test-token',TELEGRAM_CHAT_ID:'123'};
 let calls=0;
 globalThis.fetch=async(url,options)=>{
   calls++;assert.equal(url,'https://api.telegram.org/bottest-token/sendMessage');
   assert.equal(options.redirect,'manual');assert.equal(options.method,'POST');
   assert.deepEqual(JSON.parse(options.body),{chat_id:'123',text:'test message',parse_mode:'HTML',link_preview_options:{is_disabled:true}});
   return Response.json({ok:true});
 };
 assert.equal(await sendTelegram(env,'test message'),true);
 assert.equal(await sendTelegram({},'test message'),false);
 globalThis.fetch=async()=>Response.json({ok:false});
 assert.equal(await sendTelegram(env,'test message'),false);
 await worker.scheduled({},{});assert.equal(calls,1);
 let ticks=0;
 env.TELEMETRY={idFromName:name=>name,get:()=>({fetch:async(url,opts)=>{
   ticks++;assert.equal(url,'https://internal/telegram-tick');assert.equal(opts.method,'POST');return Response.json({status:'checked'});
 }})};
 await worker.scheduled({},env);assert.equal(ticks,1);
 await worker.fetch(new Request('https://test/telegram-tick',{method:'POST'}),env);assert.equal(ticks,1);
});
test('Telegram cron reuses existing cached frame and commits confirmed state only on successful send',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const now=Date.now(),map=new Map(),storage={get:async k=>map.get(k),put:async(k,v)=>{map.set(k,v);}};
 const frame=(at)=>({nextAt:Date.now()+60000,frame:{devices:{'dacha:dp3':{socPercent:80,inputW:0,outputW:300,updatedAt:new Date(at).toISOString(),source:'private-mqtt'}}}});
 map.set('state',frame(now-90000));const gate=new TelemetryGate({storage},{TELEGRAM_BOT_TOKEN:'test-token',TELEGRAM_CHAT_ID:'123'});
 let sends=0;globalThis.fetch=async()=>{sends++;return Response.json({ok:true});};
 const tick=()=>gate.fetch(new Request('https://internal/telegram-tick',{method:'POST'}));
 assert.equal((await tick()).status,200);await tick();assert.equal(sends,0);
 map.set('state',frame(now-30000));await tick();assert.equal(sends,1);
 await tick();assert.equal(sends,1);
 map.set('state',frame(now));await tick();assert.equal(sends,1);
});


test('Production Telegram cards have correct energy, colors and mode-specific ETA',()=>{
 const discharge=telegramCard('discharging',{socPercent:30.1,inputW:0,outputW:266,runtimeMinutes:448});
 const charge=telegramCard('charging',{socPercent:45,inputW:2400,outputW:320,chargeMinutes:145});
 const hold=telegramCard('holding',{socPercent:100,inputW:280,outputW:280});
 for(const card of [charge,discharge]){assert.match(card,/<b><a href="https:\/\/epicman1997\.github\.io\/nashe-svitlo\/">DELTA Pro 3<\/a><\/b>/);assert.doesNotMatch(card,/Дача ·/);assert.match(card,/8 192 Wh/);}
 assert.match(charge,/Заряджається ⬆️/);assert.match(charge,/🟩{5}⬛{5}/u);assert.match(charge,/До завершення: <b>2 год 25 хв/);
 assert.equal(hold,null);
 assert.doesNotMatch(discharge,/ТЕСТ|умовні дані/);assert.match(discharge,/Розряджається ⬇️/);assert.match(discharge,/🟥{3}⬛{7}/u);assert.match(discharge,/2 466/);assert.match(discharge,/7 год 28 хв/);
 assert.doesNotMatch(charge+hold,/ТЕСТ/);
});
test('Old preview configuration cannot trigger synthetic production messages; fresh telemetry required',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const map=new Map(),storage={get:async k=>map.get(k),put:async(k,v)=>{map.set(k,v);}};
 const env={TELEGRAM_BOT_TOKEN:'test-token',TELEGRAM_CHAT_ID:'123',TELEGRAM_PREVIEW_BATCH:'card-v2-discharge'};
 const now=Date.now(),raw=(at,extra={})=>({socPercent:80,inputW:0,outputW:300,updatedAt:new Date(at).toISOString(),source:'private-mqtt',...extra});
 const texts=[];globalThis.fetch=async(url,opts)=>{texts.push(JSON.parse(opts.body).text);return Response.json({ok:true});};
 const gate=new TelemetryGate({storage},env),tick=()=>gate.fetch(new Request('https://internal/telegram-tick',{method:'POST'}));
 map.set('state',{nextAt:now+60000,frame:{devices:{}}});
 await tick();assert.equal(texts.length,0);
 map.set('state',{nextAt:now+60000,frame:{devices:{'dacha:dp3':raw(now-241000)}}});
 await tick();assert.equal(texts.length,0);
 map.set('state',{nextAt:now+60000,frame:{devices:{'dacha:dp3':raw(now-90000)}},privateFrame:{devices:{'dacha:dp3':raw(now-90000,{estimated:true})}}});
 await tick();assert.equal(texts.length,0);
 assert.equal(map.get('telegram-dacha-dp3-v2')?.stable,undefined);
 map.set('state',{nextAt:now+60000,frame:{devices:{'dacha:dp3':raw(now-60000)}}});
 await tick();assert.equal(texts.length,0);
 map.set('state',{nextAt:now+60000,frame:{devices:{'dacha:dp3':raw(now)}}});
 await tick();assert.equal(texts.length,1);assert.doesNotMatch(texts[0],/ТЕСТ|умовні дані/);
 await tick();assert.equal(texts.length,1);
});
test('Telegram refuses a confirmation across a long sample gap or source switch',()=>{
 const now=Date.now(),r=(at,source='private-mqtt')=>({socPercent:90,inputW:100,outputW:0,updatedAt:new Date(at).toISOString(),source});
 const first=telegramObservation({stable:'holding'},r(now-181000),now-181000);
 assert.equal(telegramObservation(first.state,r(now),now).message,null);
 assert.equal(telegramObservation(first.state,r(now-120000,'official-api'),now-120000).message,null);
});


test('Telegram confirms charging over a jittered two-minute MQTT cycle without resetting on cached reads',()=>{
 const t=Date.now(),reading=at=>({socPercent:26.5,inputW:100,outputW:0,updatedAt:new Date(at).toISOString(),source:'private-mqtt'});
 const first=telegramObservation({stable:'discharging'},reading(t),t+1000);
 assert.equal(first.state.count,1);
 const repeat=telegramObservation(first.state,reading(t),t+130000);
 assert.equal(repeat.reason,'same_or_older_sample');assert.equal(repeat.state.count,1);
 const next=telegramObservation(repeat.state,reading(t+137000),t+145000);
 assert.match(next.message,/Заряджається/);assert.match(next.message,/100 W/);
 assert.equal(next.confirmed.stable,'charging');
 assert.equal(telegramObservation(next.confirmed,reading(t+257000),t+258000).message,null);
});
test('One-time production resync ignores old delivery baseline and sends only a confirmed live card',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const now=Date.now(),map=new Map([['telegram-dacha-dp3-v1',{stable:'charging'}]]);
 const storage={get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)};
 const env={TELEGRAM_BOT_TOKEN:'test-token',TELEGRAM_CHAT_ID:'123'};
 let texts=[];globalThis.fetch=async(url,opts)=>{texts.push(JSON.parse(opts.body).text);return Response.json({ok:true});};
 const gate=new TelemetryGate({storage},env),tick=()=>gate.fetch(new Request('https://internal/telegram-tick',{method:'POST'}));
 const frame=at=>({nextAt:now+60000,frame:{devices:{'dacha:dp3':{socPercent:26.5,inputW:1492,outputW:0,updatedAt:new Date(at).toISOString(),source:'private-mqtt'}}}});
 map.set('state',frame(now-135000));await tick();assert.equal(texts.length,0);
 map.set('state',frame(now));await tick();assert.equal(texts.length,1);assert.match(texts[0],/Заряджається/);assert.doesNotMatch(texts[0],/ТЕСТ|умовні дані/);
 await tick();assert.equal(texts.length,1);
});


test('Strong fresh charging and discharge changes notify immediately outside anti-flap window',()=>{
 const t=Date.now(),reading=(at,i,o)=>({socPercent:26.5,inputW:i,outputW:o,updatedAt:new Date(at).toISOString(),source:'private-mqtt'});
 let r=telegramObservation({stable:'discharging',lastSentAt:t-300000},reading(t,1492,0),t+1000);
 assert.equal(r.reason,'strong_transition');assert.match(r.message,/1 492 W/);
 r=telegramObservation(r.confirmed,reading(t+240000,0,266),t+241000);
 assert.equal(r.reason,'strong_transition');assert.match(r.message,/Розряджається/);
 assert.equal(telegramObservation(r.confirmed,reading(t+240000,0,266),t+242000).message,null);
});
test('Telegram hysteresis and cooldown suppress alternating samples, then report sustained reverse',()=>{
 const t=Date.now(),reading=(at,i,o)=>({socPercent:85,inputW:i,outputW:o,updatedAt:new Date(at).toISOString(),source:'private-mqtt'});
 let r=telegramObservation({stable:'charging',lastSentAt:t},reading(t+10000,18,0),t+10000);
 assert.equal(r.reason,'unchanged');
 r=telegramObservation(r.state,reading(t+20000,0,300),t+20000);assert.equal(r.message,null);
 r=telegramObservation(r.state,reading(t+40000,500,0),t+40000);assert.equal(r.reason,'unchanged');
 r=telegramObservation(r.state,reading(t+60000,0,300),t+60000);assert.equal(r.message,null);
 r=telegramObservation(r.state,reading(t+115000,0,300),t+115000);assert.equal(r.reason,'cooldown');assert.equal(r.message,null);
 r=telegramObservation(r.state,reading(t+125000,0,300),t+125000);assert.match(r.message,/Розряджається/);
 r=telegramObservation(r.confirmed,reading(t+130000,0,40),t+130000);assert.equal(r.reason,'unchanged');
 r=telegramObservation(r.state,reading(t+140000,500,0),t+140000);assert.equal(r.message,null);
});
test('Strong stale sample does not bypass confirmation',()=>{
 const t=Date.now(),r=telegramObservation({stable:'holding'}, {socPercent:50,inputW:1000,outputW:0,updatedAt:new Date(t-181000).toISOString(),source:'private-mqtt'},t);
 assert.equal(r.message,null);assert.equal(r.reason,'confirming');
});


test('Changing Telegram recipient sends one fresh real card even when the state has not changed',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const now=Date.now(),map=new Map(),storage={get:async k=>map.get(k),put:async(k,v)=>{map.set(k,v);}};
 const env={TELEGRAM_BOT_TOKEN:'test-token',TELEGRAM_CHAT_ID:'123'};
 const gate=new TelemetryGate({storage},env),tick=()=>gate.fetch(new Request('https://internal/telegram-tick',{method:'POST'}));
 const frame=at=>({nextAt:now+60000,frame:{devices:{'dacha:dp3':{socPercent:42,inputW:1492,outputW:0,updatedAt:new Date(at).toISOString(),source:'private-mqtt'}}}});
 const messages=[];let fail=false;
 globalThis.fetch=async(url,opts)=>{messages.push(JSON.parse(opts.body));return Response.json({ok:!fail});};
 map.set('state',frame(now-90000));await tick();
 map.set('state',frame(now-30000));await tick();assert.equal(messages.length,1);
 await tick();assert.equal(messages.length,1);
 env.TELEGRAM_CHAT_ID='-1001234567890';
 map.set('state',frame(now-121000));await tick();assert.equal(messages.length,1);
 map.set('state',frame(now));fail=true;assert.equal((await tick()).status,502);
 fail=false;assert.equal((await (await tick()).json()).status,'retry_backoff');
 map.get('telegram-dacha-dp3-v2').retryAt=0;
 const result=await (await tick()).json();assert.equal(result.reason,'destination_sync');
 assert.equal(messages.length,3);assert.equal(messages[2].chat_id,env.TELEGRAM_CHAT_ID);
 assert.match(messages[2].text,/Заряджається/);assert.match(messages[2].text,/42%/);
 assert.doesNotMatch(messages[2].text,/ТЕСТ|умовні дані/);
 const saved=map.get('telegram-dacha-dp3-v2');assert.match(saved.destination,/^[a-f0-9]{64}$/);
 assert.doesNotMatch(JSON.stringify(saved),/-1001234567890/);
 await tick();assert.equal(messages.length,3);
});


test('A confirmed transition retries on the same genuine sample without counting it twice',()=>{
 const t=Date.now(),raw={socPercent:44,inputW:1200,outputW:200,updatedAt:new Date(t).toISOString(),source:'private-mqtt'};
 const first=telegramObservation({stable:'discharging',lastSentAt:t-240000},raw,t);
 assert.match(first.message,/Заряджається/);assert.equal(first.state.count,1);
 const retry=telegramObservation(first.state,raw,t+60000);
 assert.match(retry.message,/Заряджається/);assert.equal(retry.state.count,1);
 assert.equal(retry.reason,'confirmed_retry');
 assert.equal(telegramObservation(retry.confirmed,raw,t+61000).message,null);
 assert.equal(telegramObservation(first.state,raw,t+181000).message,null);
 const revert={...raw,inputW:0,outputW:300,updatedAt:new Date(t+60000).toISOString()};
 assert.equal(telegramObservation(first.state,revert,t+60000).message,null);
});
test('Confirmed cooldown candidate is released without waiting for another measurement',()=>{
 const t=Date.now(),r=at=>({socPercent:70,inputW:0,outputW:80,updatedAt:new Date(at).toISOString(),source:'private-mqtt'});
 let x=telegramObservation({stable:'charging',lastSentAt:t},r(t+1000),t+1000);
 x=telegramObservation(x.state,r(t+60000),t+60000);assert.equal(x.reason,'cooldown');
 x=telegramObservation(x.state,r(t+60000),t+120000);assert.match(x.message,/Розряджається/);
});
test('Telemetry loss and recovery are silent; changed flow still notifies normally',()=>{
 const t=Date.now(),destination='fingerprint',prior={stable:'charging',destination,lastAt:t,lastGoodAt:t,lastSentAt:t-300000};
 let x=telegramDecision(prior,null,t+359000,destination);assert.equal(x.message,null);
 x=telegramDecision(x.state,null,t+360000,destination);assert.equal(x.reason,'connection_lost_silent');assert.equal(x.message,null);
 const lost=x.state;assert.equal(lost.connectionLost,true);assert.equal(lost.lastSentAt,prior.lastSentAt);
 assert.equal(telegramDecision(lost,null,t+720000,destination).message,null);
 const raw=(at,i,o)=>({socPercent:15,inputW:i,outputW:o,updatedAt:new Date(at).toISOString(),source:'private-mqtt'});
 assert.equal(telegramDecision(lost,raw(t+500000,0,300),t+720000,destination).message,null);
 x=telegramDecision(lost,raw(t+720000,300,0),t+720000,destination);
 assert.equal(x.message,null);assert.equal(x.state.connectionLost,false);assert.equal(x.state.stable,'charging');
 assert.equal(x.reason,'connection_restored_silent');
 x=telegramDecision(lost,raw(t+720000,0,300),t+720000,destination);
 assert.match(x.message,/Розряджається/);assert.doesNotMatch(x.message,/зв’язок|зв’язку/i);
 assert.equal(telegramDecision(x.confirmed,raw(t+720000,0,300),t+721000,destination).message,null);
});
test('Initial telemetry outage is silent at any duration',()=>{
 const t=Date.now();let x=telegramDecision({},null,t,'dest');
 assert.equal(x.message,null);
 x=telegramDecision(x.state,null,t+360000,'dest');
 assert.equal(x.message,null);assert.equal(x.state.connectionLost,true);
});
test('Telegram rate limit uses retry_after without exposing response body',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const env={TELEGRAM_BOT_TOKEN:'test-token',TELEGRAM_CHAT_ID:'123'};
 globalThis.fetch=async()=>Response.json({ok:false,parameters:{retry_after:125},description:'private'},{status:429});
 assert.deepEqual(await sendTelegramResult(env,'test'),{ok:false,kind:'rate_limited',retryMs:125000});
 globalThis.fetch=async()=>Response.json({ok:false},{status:403});
 assert.deepEqual(await sendTelegramResult(env,'test'),{ok:false,kind:'rejected',retryMs:900000});
});

test('DP3 shared mode retains hysteresis independently of the delivered Telegram mode',()=>{
 const t=Date.now(),key='dacha:dp3';
 const frame=(at,i,o,extra={})=>({devices:{[key]:{socPercent:60,inputW:i,outputW:o,updatedAt:new Date(at).toISOString(),source:'private-mqtt',...extra}}});
 let x=classifyDp3Frame(frame(t-120000,1000,0),null,t);
 assert.equal(x.frame.devices[key].operation,'charging');
 x=classifyDp3Frame(frame(t,18,0),x.baseline,t);
 assert.equal(x.frame.devices[key].operation,'charging');assert.equal(x.frame.devices[key].flowVersion,1);
 const observed=telegramObservation({stable:'holding'},x.frame.devices[key],t);
 assert.equal(observed.state.candidate,'charging');
 const repeat=classifyDp3Frame(frame(t,0,0),x.baseline,t);
 assert.equal(repeat.frame.devices[key].operation,'charging');assert.equal(repeat.frame.devices[key].inputW,18);
 const old=classifyDp3Frame(frame(t-60000,0,300),x.baseline,t);
 assert.equal(old.frame.devices[key].updatedAt,new Date(t).toISOString());
 assert.equal(old.frame.devices[key].operation,'charging');
 x=classifyDp3Frame(frame(t+60000,0,300),x.baseline,t+60000);
 assert.equal(x.frame.devices[key].operation,'discharging');
 const n=classifyDp3Frame(frame(t+120000,0,40),x.baseline,t+120000);
 assert.equal(n.frame.devices[key].operation,'discharging');
 assert.equal(telegramObservation({stable:'holding'},n.frame.devices[key],t+120000).state.candidate,'discharging');
 const gap=classifyDp3Frame(frame(t+400000,0,40),n.baseline,t+400000);
 assert.equal(gap.frame.devices[key].operation,'holding');
});
test('Strong shared DP3 transition on a 120 second old MQTT sample is sent without a second collection',()=>{
 const t=Date.now(),key='dacha:dp3',raw={socPercent:28.4,inputW:1496,outputW:0,updatedAt:new Date(t-120000).toISOString(),source:'private-mqtt'};
 const x=classifyDp3Frame({devices:{[key]:raw}},null,t);
 const r=telegramObservation({stable:'discharging',lastSentAt:t-300000},x.frame.devices[key],t);
 assert.equal(r.reason,'strong_transition');assert.match(r.message,/Заряджається/);
 assert.equal(telegramObservation(r.confirmed,x.frame.devices[key],t+1000).message,null);
});
test('Synthetic DP3 readings cannot override genuine official fallback',()=>{
 const t=Date.now(),key='dacha:dp3',updatedAt=new Date(t).toISOString();
 const base={socPercent:50,inputW:1500,outputW:0,updatedAt};
 const frame=mergeSources({devices:{[key]:{...base,socPercent:0,estimated:true}}},{devices:{[key]:base}},t);
 assert.equal(frame.devices[key].source,'official-api');assert.equal(frame.devices[key].socPercent,50);
 const x=classifyDp3Frame(frame,null,t);assert.equal(x.frame.devices[key].operation,'charging');
});
test('Unknown shared DP3 mode is not reinterpreted for Telegram',()=>{
 const t=Date.now(),raw={socPercent:50,inputW:1500,outputW:0,updatedAt:new Date(t).toISOString(),source:'private-mqtt',flowVersion:1,operation:'unknown'};
 assert.equal(telegramObservation({stable:'discharging'},raw,t).message,null);
});

test('Holding is silent even on startup and destination changes; returning to the same direction does not send again',()=>{
 const t=Date.now(),r=(at,i,o)=>({socPercent:80,inputW:i,outputW:o,updatedAt:new Date(at).toISOString(),source:'private-mqtt'});
 assert.equal(telegramObservation({},r(t,100,100),t).message,null);
 const prior={stable:'charging',destination:'old',lastAt:t-60000,lastSentAt:t-300000};
 assert.equal(telegramDecision(prior,r(t,100,100),t,'new').message,null);
 const x=telegramDecision(prior,r(t,100,100),t,'old');
 assert.equal(x.state.stable,'charging');assert.equal(x.message,null);
 assert.equal(telegramDecision(x.state,r(t+60000,1500,0),t+60000,'old').message,null);
});
test('Editing displays Kyiv card update time and requires newer active data and five minutes',()=>{
 const t=Date.parse('2026-12-04T08:00:00Z'),prior={destination:'dest',stable:'charging',messageId:123,lastSentAt:t,lastEditAt:t,messageReadingAt:t-60000};
 const r=(at,i=1500,o=0)=>({socPercent:64,inputW:i,outputW:o,updatedAt:new Date(at).toISOString(),source:'private-mqtt'});
 assert.equal(telegramEdit(prior,r(t+240000),t+299999,'dest'),null);
 const edit=telegramEdit(prior,r(t+240000),t+300000,'dest');
 assert.match(edit.message,/64%/);assert.match(edit.message,/\nОновлено: 10:05$/);assert.doesNotMatch(edit.message,/Повідомлення:|04\.12\.26|10:00/);
 assert.equal(telegramEdit(prior,r(t+240000,100,100),t+300000,'dest'),null);
 assert.equal(telegramEdit(prior,r(t+240000,0,300),t+300000,'dest'),null);
 assert.equal(telegramEdit(prior,r(t+240000),t+300000,'other'),null);
 assert.equal(telegramEdit({...prior,messageReadingAt:t+240000},r(t+240000),t+300000,'dest'),null);
 assert.equal(telegramEdit({...prior,editDisabled:true},r(t+240000),t+300000,'dest'),null);
 assert.equal(telegramEdit({...prior,messageId:null},r(t+240000),t+300000,'dest'),null);
});
test('Cron saves message ID, edits only latest active card, and does not post on holding',async t=>{
 const orig=globalThis.fetch;t.after(()=>{globalThis.fetch=orig;});
 const now=Date.now(),map=new Map(),storage={get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)};
 const env={TELEGRAM_BOT_TOKEN:'test-token',TELEGRAM_CHAT_ID:'123'};
 const gate=new TelemetryGate({storage},env),tick=()=>gate.fetch(new Request('https://internal/telegram-tick',{method:'POST'}));
 const frame=(at,i,o,soc=64)=>({nextAt:now+60000,frame:{devices:{'dacha:dp3':{socPercent:soc,inputW:i,outputW:o,updatedAt:new Date(at).toISOString(),source:'private-mqtt'}}}});
 const calls=[];globalThis.fetch=async(url,opts)=>{calls.push({url,body:JSON.parse(opts.body)});return Response.json({ok:true,result:{message_id:123}});};
 map.set('state',frame(now-120000,1500,0));await tick();
 map.set('state',frame(now-60000,1500,0));await tick();
 assert.equal(calls.length,1);assert.match(calls[0].url,/sendMessage$/);
 const saved=map.get('telegram-dacha-dp3-v2');assert.equal(saved.messageId,123);
 assert.match(calls[0].body.text,/\nОновлено: \d{2}:\d{2}$/);assert.doesNotMatch(calls[0].body.text,/Повідомлення:/);
 saved.lastEditAt=now-300001;saved.lastSentAt=now-300001;
 map.set('state',frame(now-1000,1500,0,68));const result=await (await tick()).json();
 assert.equal(result.recentSend,true);
 assert.equal(result.status,'edited');assert.equal(calls.length,2);assert.match(calls[1].url,/editMessageText$/);
 assert.equal(calls[1].body.message_id,123);assert.match(calls[1].body.text,/68%/);
 await tick();assert.equal(calls.length,2);
 map.get('telegram-dacha-dp3-v2').lastEditAt=now-300001;
 map.set('state',frame(now,80,80));await tick();assert.equal(calls.length,2);
 for(const patch of [{lastSentAt:now-86400000},{lastSentAt:now+60000},{messageId:null},{destination:'other'}]){
  map.set('telegram-dacha-dp3-v2',{...saved,...patch});
  map.set('state',{nextAt:now+60000,frame:{devices:{}}});
  assert.equal((await (await tick()).json()).recentSend,false);
 }
 assert.equal(calls.length,2);
});

test('Explicit one-time card sync sends genuine active data once, never holding or stale data',()=>{
 const t=Date.now(),dest='dest',request='card-20261204-1030',prior={stable:'charging',destination:dest,lastAt:t,lastGoodAt:t,lastSentAt:t-600000};
 const r=(at,i,o)=>({socPercent:50,inputW:i,outputW:o,updatedAt:new Date(at).toISOString(),source:'private-mqtt'});
 const decision=(state,raw)=>telegramRequestedSync(state,telegramDecision(state,raw,t,dest),raw,t,dest,request);
 const active=r(t,1496,0);
 const x=decision(prior,active);
 assert.equal(x.reason,'requested_sync');assert.match(x.message,/Оновлено:/);
 assert.equal(decision({...x.confirmed,cardSync:request},active).message,null);
 assert.equal(decision(prior,r(t,100,100)).message,null);
 assert.equal(decision(prior,r(t-181000,1500,0)).message,null);
 assert.equal(decision(prior,null).message,null);
});
test('Requested sync persists only after successful send and stores editable card ID',async t=>{
 const orig=globalThis.fetch;t.after(()=>{globalThis.fetch=orig;});
 const now=Date.now(),map=new Map(),storage={get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)};
 const env={TELEGRAM_BOT_TOKEN:'test-token',TELEGRAM_CHAT_ID:'123',TELEGRAM_CARD_SYNC:'card-20261204-1030'};
 const gate=new TelemetryGate({storage},env),tick=()=>gate.fetch(new Request('https://internal/telegram-tick',{method:'POST'}));
 map.set('state',{nextAt:now+60000,frame:{devices:{'dacha:dp3':{socPercent:64,inputW:0,outputW:340,updatedAt:new Date(now).toISOString(),source:'private-mqtt'}}}});
 let calls=0;globalThis.fetch=async()=>{calls++;return calls===1?Response.json({ok:false},{status:503}):Response.json({ok:true,result:{message_id:987}});};
 assert.equal((await tick()).status,502);assert.equal(map.get('telegram-dacha-dp3-v2').cardSync,undefined);
 await tick();assert.equal(calls,1);
 map.get('telegram-dacha-dp3-v2').retryAt=0;
 assert.equal((await (await tick()).json()).status,'sent');
 const state=map.get('telegram-dacha-dp3-v2');assert.equal(state.cardSync,env.TELEGRAM_CARD_SYNC);assert.equal(state.messageId,987);
 await tick();assert.equal(calls,2);
});

test('New post and requested sync display publication time, not the older sample time',()=>{
 const t=Date.parse('2026-12-04T13:38:00Z'),r={socPercent:61,inputW:1505,outputW:0,updatedAt:new Date(t-120000).toISOString(),source:'private-mqtt'};
 const prior={stable:'discharging',lastSentAt:t-600000,destination:'dest'};
 const result=telegramObservation(prior,r,t);
 assert.match(result.message,/Оновлено: 15:38$/);
 assert.doesNotMatch(result.message,/15:36/);
 const sync=telegramRequestedSync({...prior,stable:'charging'}, {state:{...prior,stable:'charging'},message:null},r,t,'dest','card-20261204-1030');
 assert.match(sync.message,/Оновлено: 15:38$/);
});

import {trackPowerOceanContact,inferSupply,observeSupply,updateActual,emptyActual,generatorAction,publicActual,authorizedActual,recoverDec5,recoverFullDec5,recoverFullDec5Gap,recoverDec5Evening,recoverHomeDec7,recoverHomeChargingDec7,recoverHomeDec7Points,powerOceanFlow,replayPowerOcean,recoverDachaDec8Limit,mergePowerOceanSamples,recoverHomeDec8Bot,calibrateHomeDec8,classifyPowerOceanSamples,recoverHomeDec11Bot,recoverHomeDec23Bot,powerOceanSocTrend} from './actual.mjs';
test('actual history requires five minutes of distinct coherent samples and preserves unknown gaps',()=>{
 const t=Date.parse('2026-12-05T08:00:00Z'),r=(m,i,o)=>({updatedAt:new Date(t+m*60000).toISOString(),inputW:i,outputW:o,source:'private-mqtt'});
 let p;
 for(const m of [0,2,4])p=observeSupply(p,r(m,0,500),'dacha:dp3',t+m*60000);
 assert.equal(p.confirmed,false);
 assert.equal(observeSupply(p,r(4,0,500),'dacha:dp3',t+5*60000),p);
 p=observeSupply(p,r(6,0,500),'dacha:dp3',t+6*60000);
 assert.equal(p.confirmed,true);assert.equal(p.days['2026-12-05'].slice(480,486),'222222');
 p=observeSupply(p,r(8,0,0),'dacha:dp3',t+8*60000);
 p=observeSupply(p,r(10,500,0),'dacha:dp3',t+10*60000);
 p=observeSupply(p,r(16,500,0),'dacha:dp3',t+16*60000);
 assert.equal(p.confirmed,false);assert.equal(p.days['2026-12-05'].slice(486,496),'0000000000');
});
test('PowerOcean grid import takes priority over battery direction',()=>{
 assert.equal(inferSupply('home:po',{gridW:400,batteryW:-100}), '1');
 assert.equal(inferSupply('home:po',{gridW:0,batteryW:-100,homeW:100,solarW:200}),null);
 assert.equal(inferSupply('home:po',{gridW:0,batteryW:-100,homeW:100,solarW:0}),'2');
 assert.equal(inferSupply('home:po',{batteryW:-100}),'2');
 assert.equal(inferSupply('solovky:d2',{estimated:true,inputW:800,outputW:0}),null);
});
test('generator exclusion persists and overrides only Dacha, including retroactive corrections',()=>{
 const t=Date.parse('2026-12-05T08:00:00Z'),key='2026-12-05',r=(m)=>({updatedAt:new Date(t+m*60000).toISOString(),inputW:800,outputW:0,source:'private-mqtt'});
 let p=emptyActual();
 for(const m of [0,2,4,6])p=updateActual(p,{'dacha:dp3':r(m),'solovky:d2':r(m)},t+m*60000);
 assert.equal(p.locations.dacha.days[key].slice(480,486),'111111');
 p=generatorAction(p,{action:'exclude',from:new Date(t+60000).toISOString(),to:new Date(t+3*60000).toISOString()},t+6*60000);
 assert.equal(p.locations.dacha.days[key].slice(480,486),'133111');
 assert.equal(p.locations.solovky.days[key].slice(480,486),'111111');
 p=generatorAction(p,{action:'start'},t+7*60000);
 for(const m of [8,10,12,14])p=updateActual(p,{'dacha:dp3':r(m)},t+m*60000);
 assert.equal(publicActual(p,t+14*60000).locations.dacha.days[key].slice(487,494),'3333333');
 p=generatorAction(p,{action:'stop'},t+15*60000);
 assert.equal(p.generatorSince,null);assert.equal(p.locations.dacha.days[key].slice(487,495),'33333333');
 assert.throws(()=>generatorAction(p,{action:'exclude',from:new Date(t-8*86400000).toISOString(),to:new Date(t).toISOString()},t));
});
test('generator accounting requires independent strong secret',async()=>{
 const token='a'.repeat(64),origin='https://epicman1997.github.io';
 assert.equal(authorizedActual(token,'Bearer '+token),true);assert.equal(authorizedActual(token,'Bearer '+'b'.repeat(64)),false);
 assert.equal(authorizedActual('password','Bearer password'),false);
 const map=new Map(),gate=new TelemetryGate({storage:{get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)}},{ACTUAL_ADMIN_TOKEN:token});
 const request=auth=>new Request('https://internal/actual-generator',{method:'POST',headers:{Authorization:auth},body:JSON.stringify({action:'start'})});
 assert.equal((await gate.fetch(request('Bearer wrong'))).status,401);
 assert.equal(map.has('actual-v1'),false);
 const response=await gate.fetch(request('Bearer '+token));assert.equal(response.status,200);
 assert.ok((await response.json()).generatorSince);
 assert.equal((await worker.fetch(new Request('https://worker/actual-generator',{method:'POST',headers:{Origin:origin,Authorization:'Bearer wrong'}}),{ACTUAL_ADMIN_TOKEN:token})).status,401);
});

test('confirmed consecutive measurements with seconds do not leave a minute gap',()=>{
 const t=Date.parse('2026-12-05T08:00:15Z'),reading=m=>({updatedAt:new Date(t+m*60000).toISOString(),inputW:0,outputW:300,source:'private-mqtt'});
 let p;for(const m of [0,2,4,6,8,10])p=observeSupply(p,reading(m),'dacha:dp3',t+m*60000);
 assert.equal(p.days['2026-12-05'].slice(481,490),'222222222');
});
test('owner-confirmed Dec 5 intervals are bounded and idempotent and preserve generator/agreeing measurements',()=>{
 const end=Date.parse('2026-12-05T08:24:00Z');
 const days={'2026-12-05':'0'.repeat(390)+'3'+'2'+'0'.repeat(1048)};
 const initial={...emptyActual(),locations:{dacha:{days}}};
 assert.equal(recoverDec5(initial,end-1),initial);
 const p=recoverDec5(initial,end);
 assert.equal(p.locations.dacha.days['2026-12-04'].slice(1320),'5'.repeat(90)+'4'.repeat(30));
 const day=p.locations.dacha.days['2026-12-05'];
 assert.equal(day.slice(0,390),'4'.repeat(390));
 assert.equal(day.slice(390,504),'32'+'5'.repeat(112));
 assert.equal(day[504],'0');assert.equal(recoverDec5(p,end+60000),p);
 assert.equal(p.locations.home,undefined);
});

test('midnight correction applies once to an existing recovered history',()=>{
 const t=Date.parse('2026-12-05T08:24:00Z'),old={...emptyActual(),recoveredDec5:true,locations:{dacha:{days:{'2026-12-04':'0'.repeat(1320)+'3'+'0'.repeat(89)+'4'.repeat(30)}}}};
 const p=recoverDec5(old,t);assert.equal(p.locations.dacha.days['2026-12-04'].slice(1320),'3'+'5'.repeat(89)+'4'.repeat(30));assert.equal(recoverDec5(p,t+60000),p);
});


test('actual supply treats measured low-power holding as charging but preserves genuinely unknown and discharging states',()=>{
 for(const key of ['dacha:dp3']){
  assert.equal(inferSupply(key,{inputW:12,outputW:12}),'1');
  assert.equal(inferSupply(key,{inputW:4,outputW:6}),'1');
  assert.equal(inferSupply(key,{inputW:5,outputW:0}),'1');
  assert.equal(inferSupply(key,{inputW:0,outputW:0}),null);
  assert.equal(inferSupply(key,{inputW:0,outputW:100}),'2');
  assert.equal(inferSupply(key,{inputW:5,outputW:5,estimated:true}),null);
 }
 assert.equal(inferSupply('dacha:dp3',{inputW:8,outputW:35,flowVersion:1,operation:'holding'}),null);
 assert.equal(inferSupply('dacha:dp3',{inputW:8,outputW:70,flowVersion:1,operation:'holding'}),'2');
 assert.equal(inferSupply('home:po',{gridW:8,batteryW:0}),null);
 assert.equal(inferSupply('home:po',{gridW:8,batteryW:5}),null);
 assert.equal(inferSupply('home:po',{gridW:0,batteryW:0}),null);
 assert.equal(inferSupply('home:po',{gridW:0,batteryW:200,solarW:300}),null);
 const t=Date.parse('2026-12-05T08:00:00Z');
 let p;for(const m of [0,2,4,6,8])p=observeSupply(p,{updatedAt:new Date(t+m*60000).toISOString(),socPercent:100,inputW:0,outputW:0,source:'private-mqtt'},'solovky:d2',t+m*60000);
 assert.equal(p.days['2026-12-05'].slice(480,488),'11111111');
});


test('Solovky DELTA 2 net flow determines mains and holding requires full charge',()=>{
 const key='solovky:d2',t=Date.parse('2026-12-11T13:00:00Z');
 const r=(m,i,o,soc=65)=>({inputW:i,outputW:o,socPercent:soc,updatedAt:new Date(t+m*60000).toISOString(),source:'private-mqtt'});
 assert.equal(inferSupply(key,r(0,80,180)),'2');
 assert.equal(inferSupply(key,r(0,100,130)),'2');
 assert.equal(inferSupply(key,r(0,90,94)),'2');
 assert.equal(inferSupply(key,r(0,150,148)),null);
 assert.equal(inferSupply(key,r(0,250,120)),'1');
 assert.equal(inferSupply(key,r(0,0,0)),null);
 assert.equal(inferSupply(key,r(0,0,0,20)),null);
 assert.equal(inferSupply(key,r(0,200,0)),'1');
 assert.equal(inferSupply(key,r(0,199,0)),'1');
 assert.equal(inferSupply(key,r(0,100,200)),'2');
 assert.equal(inferSupply(key,r(0,0,200)),'2');
 assert.equal(inferSupply(key,r(0,8,12)),'2');
 assert.equal(inferSupply(key,r(0,10,12)),null);
 assert.equal(inferSupply(key,{...r(0,100,130),estimated:true}),null);
 assert.equal(inferSupply('dacha:dp3',r(0,100,130)),null);
 let p=observeSupply(undefined,r(0,80,180),key,t);
 assert.equal(p.confirmed,false);
 p=observeSupply(p,r(2,95,180),key,t+120000);
 assert.equal(p.days['2026-12-11'].slice(780,782),'22');
 p=observeSupply(p,r(4,240,0),key,t+240000);
 assert.equal(p.confirmed,false);
 p=observeSupply(p,r(6,0,0,100),key,t+360000);
 assert.equal(p.days['2026-12-11'].slice(780,786),'220011');
 const old={lastAt:t-120000,runStart:t-600000,mode:'2',confirmed:true,days:{}};
 const fresh=observeSupply(old,r(0,80,180),key,t);
 assert.equal(fresh.confirmed,false);assert.equal(fresh.solovkyFlowVersion,3);
 assert.equal(observeSupply(fresh,r(0,80,180),key,t+60000),fresh);
});
test('full portable battery holding at zero input counts as supplied without inventing missing data',()=>{
 for(const key of ['dacha:dp3','solovky:d2']){
  assert.equal(inferSupply(key,{socPercent:100,inputW:0,outputW:0}),'1');
  assert.equal(inferSupply(key,{socPercent:98,inputW:0,outputW:0}),null);
  assert.equal(inferSupply(key,{socPercent:100,inputW:0,outputW:200}),'2');
  assert.equal(inferSupply(key,{socPercent:100,inputW:0}),null);
  assert.equal(inferSupply(key,{socPercent:100,inputW:0,outputW:0,estimated:true}),null);
 }
 assert.equal(inferSupply('dacha:dp3',{socPercent:100,inputW:0,outputW:16,flowVersion:1,operation:'holding'}),null);
 assert.equal(inferSupply('dacha:dp3',{socPercent:100,inputW:0,outputW:16,flowVersion:1,operation:'discharging'}),null);
 const t=Date.parse('2026-12-05T12:00:00Z');
 let p;for(const m of [0,2,4,6,8])p=observeSupply(p,{updatedAt:new Date(t+m*60000).toISOString(),socPercent:100,inputW:0,outputW:0,source:'private-mqtt'},'dacha:dp3',t+m*60000);
 assert.equal(p.days['2026-12-05'].slice(720,728),'11111111');
});
test('Dec 5 full-charge recovery fills only owner-confirmed unknown minutes',()=>{
 const end=Date.parse('2026-12-05T14:22:00Z'),key='2026-12-05';
 const old={...emptyActual(),locations:{dacha:{days:{[key]:'0'.repeat(700)+'1235'+'0'.repeat(736)}}}};
 assert.equal(recoverFullDec5(old,end-1),old);
 const p=recoverFullDec5(old,end);
 assert.equal(p.locations.dacha.days[key].slice(700,862),'1235'+'4'.repeat(158));
 assert.equal(p.locations.dacha.days[key][699],'0');
 assert.equal(p.locations.dacha.days[key][862],'0');
 assert.equal(recoverFullDec5(p,end+60000),p);
});


test('canonical DP3 holding keeps a supplied run continuous across zero watts and SOC rounding',()=>{
 const t=Date.parse('2026-12-05T12:00:00Z');
 const reading=(m,soc,i,o,operation)=>({updatedAt:new Date(t+m*60000).toISOString(),socPercent:soc,inputW:i,outputW:o,flowVersion:1,operation,source:'private-mqtt'});
 let p;for(const m of [0,2,4,6,8,10])p=observeSupply(p,reading(m,m<4?99:99.2,m<4?100:0,0,m<4?'charging':'holding'),'dacha:dp3',t+m*60000);
 assert.equal(p.days['2026-12-05'].slice(720,730),'1111111111');
 assert.equal(inferSupply('dacha:dp3',reading(12,99,0,40,'discharging')),'2');
 assert.equal(inferSupply('dacha:dp3',reading(12,99,0,0,'unknown')),null);
 assert.equal(observeSupply(p,reading(10,99,0,0,'holding'),'dacha:dp3',t+11*60000),p);
 const next=observeSupply(p,reading(20,99,0,0,'holding'),'dacha:dp3',t+20*60000);
 assert.equal(next.confirmed,false);assert.equal(next.days['2026-12-05'].slice(730,740),'0000000000');
});


test('owner confirmed remaining Dec 5 holding gap is recovered independently of first migration',()=>{
 const end=Date.parse('2026-12-05T15:25:00Z'),key='2026-12-05';
 const raw='4'.repeat(862)+'0'.repeat(45)+'1235'+'0'.repeat(10)+'1'.repeat(4)+'0'.repeat(515);
 assert.equal(raw.length,1440);
 const old={...emptyActual(),recoveredFullDec5:true,locations:{dacha:{days:{[key]:raw}},home:{days:{[key]:raw}}}};
 assert.equal(recoverFullDec5Gap(old,end-1),old);
 const p=recoverFullDec5Gap(old,end);
 assert.equal(p.locations.dacha.days[key].slice(862,925),'4'.repeat(45)+'1235'+'4'.repeat(10)+'1'.repeat(4));
 assert.equal(p.locations.dacha.days[key][925],'0');
 assert.equal(p.locations.home,old.locations.home);
 assert.equal(recoverFullDec5Gap(p,end+60000),p);
 const generator=recoverFullDec5Gap({...old,generatorSince:Date.parse('2026-12-05T14:32:00Z')},end);
 assert.equal(generator.locations.dacha.days[key].slice(862,882),'4'.repeat(10)+'0'.repeat(10));
});


test('owner confirmed evening outage restores only the bounded unknown run',()=>{
 const now=Date.parse('2026-12-05T18:14:00Z'),key='2026-12-05';
 const raw='1'.repeat(1023)+'0'.repeat(15)+'1'.repeat(12)+'2'.repeat(44)+'0'.repeat(346);
 const old={...emptyActual(),locations:{dacha:{days:{[key]:raw}},home:{days:{[key]:raw}}}};
 const fixed=recoverDec5Evening(old,now);
 assert.equal(fixed.locations.dacha.days[key],raw.slice(0,1023)+'5'.repeat(15)+raw.slice(1038));
 assert.equal(fixed.locations.home,old.locations.home);
 assert.equal(recoverDec5Evening(fixed,now),fixed);
 assert.equal(recoverDec5Evening({...old,generatorSince:Date.parse('2026-12-05T17:10:00Z')},now).locations.dacha.days[key],raw);
 const long='1'.repeat(1000)+'0'.repeat(45)+'1'.repeat(395);
 const uncertain={...old,locations:{dacha:{days:{[key]:long}}}};
 assert.equal(recoverDec5Evening(uncertain,now),uncertain);
});


test('AVR telemetry coverage tracks neutral and changing readings without claiming supply',()=>{
 const t=Date.parse('2026-12-06T08:00:00Z'),key='2026-12-06';
 const r=(m,i,o)=>({updatedAt:new Date(t+m*60000).toISOString(),inputW:i,outputW:o,source:'private-mqtt'});
 let p;
 for(const [m,i,o] of [[0,200,0],[2,0,200],[4,0,0],[6,200,0]])p=observeSupply(p,r(m,i,o),'dacha:dp3',t+m*60000);
 assert.equal(p.coverage[key].slice(480,486),'111111');
 assert.equal(p.days[key],undefined);
 p=observeSupply(p,r(12,0,200),'dacha:dp3',t+12*60000);
 assert.equal(p.coverage[key].slice(486,492),'000000');
 p=observeSupply(p,r(14,0,200),'dacha:dp3',t+14*60000);
 assert.equal(p.coverage[key].slice(492,494),'11');
 p=observeSupply(p,r(16,0,200),'dacha:dp3',t+16*60000,true);
 p=observeSupply(p,r(18,200,0),'dacha:dp3',t+18*60000);
 assert.equal(p.coverage[key].slice(494,498),'0000');
 const published=publicActual({...emptyActual(),locations:{dacha:p}},t+18*60000);
 assert.equal(published.locations.dacha.coverage[key],p.coverage[key]);
});


test('continuous telemetry coverage has no minute seams between fractional timestamps',()=>{
 const t=Date.parse('2026-12-06T08:00:15Z'),key='2026-12-06';let p;
 for(const m of [0,2,4,6,8])p=observeSupply(p,{updatedAt:new Date(t+m*60000).toISOString(),inputW:0,outputW:0,source:'private-mqtt'},'dacha:dp3',t+m*60000);
 assert.equal(p.coverage[key].slice(480,488),'11111111');
 p=observeSupply(p,{updatedAt:new Date(t+14*60000).toISOString(),inputW:0,outputW:0,source:'private-mqtt'},'dacha:dp3',t+14*60000);
 assert.equal(p.coverage[key].slice(488,494),'000000');
});


test('fresh partial DP3 readings count as online coverage without inventing grid state',()=>{
 const t=Date.parse('2026-12-06T08:00:00Z'),key='2026-12-06';let p;
 for(const m of [0,2,4])p=observeSupply(p,{updatedAt:new Date(t+m*60000).toISOString(),socPercent:100,source:'private-mqtt'},'dacha:dp3',t+m*60000);
 assert.equal(p.coverage[key].slice(480,484),'1111');
 assert.equal(p.days[key],undefined);
 p=observeSupply(p,{updatedAt:new Date(t+6*60000).toISOString(),source:'private-mqtt'},'dacha:dp3',t+6*60000);
 p=observeSupply(p,{updatedAt:new Date(t+8*60000).toISOString(),socPercent:100,source:'private-mqtt'},'dacha:dp3',t+8*60000);
 assert.equal(p.coverage[key].slice(484,488),'0000');
});


test('public actual includes last valid telemetry timestamp even for partial readings',()=>{
 const t=Date.parse('2026-12-06T17:00:00Z'),key='2026-12-06';
 const r=m=>({updatedAt:new Date(t+m*60000).toISOString(),socPercent:99,source:'private-mqtt'});
 let p=observeSupply(undefined,r(0),'dacha:dp3',t);
 p=observeSupply(p,r(2),'dacha:dp3',t+120000);
 const published=publicActual({...emptyActual(),locations:{dacha:p}},t+120000);
 assert.equal(published.locations.dacha.coverageAt,t+120000);
 assert.equal(published.locations.dacha.days[key],undefined);
 p=observeSupply(p,{updatedAt:new Date(t+240000).toISOString(),source:'private-mqtt'},'dacha:dp3',t+240000);
 assert.equal(publicActual({...emptyActual(),locations:{dacha:p}},t+240000).locations.dacha.coverageAt,null);
});

test('PowerOcean confirms two real samples, never stale repeats or gaps',()=>{
 const t=Date.parse('2026-12-07T09:00:00Z'),r=(m,w)=>({updatedAt:new Date(t+m*60000).toISOString(),batteryW:w,source:'private-mqtt'});
 assert.equal(inferSupply('home:po',{batteryW:-331}),'2');
 assert.equal(inferSupply('home:po',{batteryW:0}),null);
 assert.equal(inferSupply('home:po',{inputW:0,outputW:331,solarW:0}),'2');
 assert.equal(inferSupply('home:po',{inputW:0,outputW:331}),null);
 assert.equal(inferSupply('home:po',{batteryW:-331,estimated:true}),null);
 let p=observeSupply(null,r(0,-331),'home:po',t);
 assert.equal(p.confirmed,false);
 assert.equal(observeSupply(p,r(0,-331),'home:po',t+60000),p);
 p=observeSupply(p,r(2,-300),'home:po',t+120000);
 assert.equal(p.days['2026-12-07'].slice(540,542),'22');
 p=observeSupply(p,r(4,0),'home:po',t+240000);
 p=observeSupply(p,r(6,0),'home:po',t+360000);
 assert.equal(p.days['2026-12-07'].slice(542,546),'0000');
 assert.equal(observeSupply(p,r(8,-300),'home:po',t+20*60000),p);
 p=observeSupply(p,r(20,-300),'home:po',t+20*60000);
 assert.equal(p.confirmed,false);
 assert.equal(p.days['2026-12-07'].slice(546,560),'0'.repeat(14));
});

test('PowerOcean owner screenshot recovery preserves observed bins, other locations and unknown periods',()=>{
 const t=Date.parse('2026-12-07T10:12:00Z'),key='2026-12-07';
 const original='0'.repeat(611)+'2'+'0'.repeat(828);
 const old={...emptyActual(),locations:{home:{days:{[key]:original}},dacha:{days:{}}}};
 assert.equal(recoverHomeDec7(old,t-1),old);
 const p=recoverHomeDec7(old,t),day=p.locations.home.days[key];
 assert.equal(day[565],'4');assert.equal(day[579],'5');assert.equal(day[611],'2');
 assert.equal(day.slice(566,579),'0'.repeat(13));
 assert.equal(day.slice(580,611),'0'.repeat(31));
 assert.equal(p.locations.dacha,old.locations.dacha);
 assert.equal(recoverHomeDec7(p,t+60000),p);
});

test('PowerOcean rejects inconsistent battery direction using the independently measured energy balance',()=>{
 const raw={gridW:686,homeW:209,solarW:0,batteryW:-477,socPercent:82};
 assert.equal(powerOceanFlow(raw).state,'charging');
 assert.equal(powerOceanFlow(raw).watts,477);
 assert.equal(inferSupply('home:po',raw),'1');
 const now=Date.now(),updatedAt=new Date(now-1000).toISOString();
 const frame=mergeSources({devices:{'home:po':{...raw,updatedAt}}},null,now);
 assert.equal(frame.devices['home:po'].operation,'charging');
 assert.equal(inferSupply('home:po',{gridW:0,homeW:331,solarW:0,batteryW:331}),'2');
 assert.equal(inferSupply('home:po',{gridW:0,homeW:331} ),'2');
 assert.equal(inferSupply('home:po',{batteryW:0}),null);
});
test('PowerOcean repairs the exact owner-confirmed charging minute, including previously wrong red',()=>{
 const t=Date.parse('2026-12-07T10:40:00Z'),key='2026-12-07',old={...emptyActual(),locations:{home:{days:{[key]:'2'.repeat(1440)}}}};
 const p=recoverHomeChargingDec7(old,t);
 assert.equal(p.locations.home.days[key].slice(638,641),'242');
 assert.equal(recoverHomeChargingDec7(p,t+60000),p);
});

test('PowerOcean screenshot anchors repair legacy disagreement without extrapolation',()=>{
 const key='2026-12-07',now=Date.parse('2026-12-07T10:55:00Z');
 const old={...emptyActual(),locations:{home:{days:{[key]:'2'.repeat(1440)}}}};
 const result=recoverHomeDec7Points(old,now),bins=result.locations.home.days[key];
 assert.equal(bins[565],'4');assert.equal(bins[579],'2');assert.equal(bins[611],'2');assert.equal(bins[639],'4');assert.equal(bins[654],'4');assert.equal(bins[655],'2');
 assert.equal(recoverHomeDec7Points(result,now),result);
});

test('PowerOcean replays raw data, corrects old automatic direction and preserves genuine missing intervals',()=>{
 const day='2026-12-07',t=Date.parse(day+'T09:00:00Z');
 const old={...emptyActual(),locations:{home:{days:{[day]:'0'.repeat(540)+'2'+'0'.repeat(899)}}}};
 const samples=[[t,686,209,0,-477,82],[t+120000,686,209,0,-477,82],[t+1200000,0,331,0,331,81]];
 const p=replayPowerOcean(old,samples,t+1260000),bins=p.locations.home.days[day];
 assert.equal(bins.slice(540,543),'111');assert.equal(bins.slice(543,560),'0'.repeat(17));assert.equal(bins[560],'2');
 assert.equal(replayPowerOcean(p,samples,t+1260000),p);
});

test('PowerOcean fresh power without SOC remains available for the Fact graph',()=>{
 const now=Date.now(),updatedAt=new Date(now-1000).toISOString();
 const raw={gridW:686,homeW:209,solarW:0,batteryW:477,updatedAt};
 const f=mergeSources({devices:{'home:po':raw}},null,now);
 assert.equal(f.devices['home:po'].socPercent,null);
 assert.equal(f.devices['home:po'].operation,'charging');
 assert.equal(inferSupply('home:po',f.devices['home:po']),'1');
 assert.equal(mergeSources({devices:{'home:po':{updatedAt}}},null,now).devices['home:po'],undefined);
 assert.equal(mergeSources({devices:{'home:po':{...raw,estimated:true}}},null,now).devices['home:po'],undefined);
});

test('DP3 stopped at discharge limit is red, not green holding',()=>{
 const raw={socPercent:5.3,inputW:0,outputW:0,flowVersion:1,operation:'holding'};
 assert.equal(inferSupply('dacha:dp3',raw),'2');
 assert.equal(inferSupply('dacha:dp3',{...raw,socPercent:0}),'2');
 assert.equal(inferSupply('dacha:dp3',{...raw,socPercent:99}),null);
 assert.equal(inferSupply('dacha:dp3',{...raw,inputW:100}),'1');
 assert.equal(inferSupply('dacha:dp3',{...raw,estimated:true}),null);
 assert.equal(inferSupply('dacha:dp3',{...raw,outputW:null}),null);
 const t=Date.parse('2026-12-08T00:25:00Z');
 let p=observeSupply(null,{...raw,updatedAt:new Date(t).toISOString()},'dacha:dp3',t);
 p=observeSupply(p,{...raw,updatedAt:new Date(t+120000).toISOString()},'dacha:dp3',t+120000);
 assert.equal(p.days['2026-12-08'].slice(25,27),'22');
 const old={...emptyActual(),locations:{dacha:{days:{'2026-12-08':'1'.repeat(1440)}}}};
 const fixed=recoverDachaDec8Limit(old,t+60000);
 assert.equal(fixed.locations.dacha.days['2026-12-08'].slice(24,27),'151');
 assert.equal(recoverDachaDec8Limit(fixed,t+120000),fixed);
});

test('PowerOcean history accepts out-of-order partial discharge samples without losing newer charging samples',()=>{
 const t=Date.parse('2026-12-08T10:00:00Z'),day='2026-12-08',at=m=>new Date(t+m*60000).toISOString();
 const old=[[t+8*60000,686,209,0,477,82]];
 const candidates=[{updatedAt:at(4),gridW:0,homeW:331,solarW:0,batteryW:-331},
  {updatedAt:at(6),gridW:0,homeW:331,solarW:0,batteryW:-331},
  {updatedAt:at(9),socPercent:82},{updatedAt:at(10),batteryW:-300,estimated:true}];
 const merged=mergePowerOceanSamples(old,candidates,t+11*60000);
 assert.deepEqual(merged.map(r=>r[0]),[t+4*60000,t+6*60000,t+8*60000]);
 const result=replayPowerOcean(emptyActual(),merged,t+11*60000);
 assert.equal(result.locations.home.days[day].slice(604,609),'22201');
 assert.deepEqual(mergePowerOceanSamples(merged,candidates,t+11*60000),merged);
});

test('building reference corrects only closed intervals and ON point, survives replay',()=>{
 const now=Date.parse('2026-12-08T19:00:00Z'),key='2026-12-08';
 const p={...emptyActual(),locations:{home:{days:{[key]:'1'.repeat(1440)}}}};
 const fixed=recoverHomeDec8Bot(p,now),bins=fixed.locations.home.days[key];
 assert.equal(bins.slice(258,380),'5'.repeat(122));
 assert.equal(bins.slice(380,696),'4'.repeat(316));
 assert.equal(bins.slice(696,911),'5'.repeat(215));
 assert.equal(bins[911],'4');assert.equal(bins[912],'1');
 assert.equal(recoverHomeDec8Bot(fixed,now),fixed);
 assert.equal(replayPowerOcean(fixed,[[Date.parse('2026-12-08T12:00:00Z'),686,209,0,477,99]],now).locations.home.days[key][720],'5');
 const q=calibrateHomeDec8([[Date.parse('2026-12-08T04:30:00Z'),0,331,0,-331,80],[Date.parse('2026-12-08T07:00:00Z'),686,209,0,477,82]],p);
 assert.equal(q.off1.samples,1);assert.equal(q.off1.red,1);assert.equal(q.off1.gridCandidateRed,1);assert.equal(q.on1.green,1);assert.equal(q.off2.samples,0);
});

test('PowerOcean stuck vector is superseded by falling and rising SOC, never a perpetual green',()=>{
 const t=Date.parse('2026-12-11T03:00:00Z');
 const rows=Array.from({length:61},(_,i)=>[t+i*120000,180,180,0,0,i<10?100:i<=35?100-Math.floor((i-9)/3):92+Math.floor((i-35)/4)]);
 const result=classifyPowerOceanSamples(rows,t+122*60000);
 assert.equal(result[8].state,'holding');
 assert.equal(result[25].state,'discharging');
 assert.equal(result[25].frozen,true);
 assert.equal(result[25].watts,null);
 assert.equal(result[55].state,'charging');
 const replay=replayPowerOcean(emptyActual(),rows,t+122*60000);
 assert.equal(replay.locations.home.days['2026-12-11'][230],'2');
 const fixed=recoverHomeDec11Bot(replay,Date.parse('2026-12-11T11:00:00Z'));
 assert.equal(fixed.locations.home.days['2026-12-11'].slice(248,416),'5'.repeat(168));
 assert.equal(fixed.locations.home.days['2026-12-11'][416],'4');
 const unknown=classifyPowerOceanSamples(rows.map(r=>[...r.slice(0,5),null]),t+122*60000);
 assert.equal(unknown.at(-1).mode,'0');
 const change=classifyPowerOceanSamples([...rows,[t+122*60000,0,300,0,-300,90]],t+122*60000);
 assert.equal(change.at(-1).state,'discharging');assert.equal(change.at(-1).frozen,false);
});

test('PowerOcean independent SOC preserves its clock and never becomes simultaneous power',()=>{
 const now=Date.now(),powerAt=new Date(now-24000).toISOString(),socAt=new Date(now-130000).toISOString();
 const raw={gridW:450,homeW:150,batteryW:300,solarW:0,updatedAt:powerAt,socObservation:{socPercent:72,updatedAt:socAt}};
 const frame=mergeSources({devices:{'home:po':raw}},null,now);
 assert.equal(frame.devices['home:po'].socPercent,null);
 assert.equal(frame.devices['home:po'].updatedAt,powerAt);
 const independent=independentPowerOceanSoc(raw,now);
 assert.deepEqual(independent,{socPercent:72,updatedAt:socAt,source:'private-mqtt',socOnly:true});
 const cached=retainPowerOcean(null,{devices:{'home:po':raw}},now);
 assert.equal(cached.socPercent,72);assert.equal(cached.updatedAt,socAt);
 assert.equal(cached.inputW,undefined);
 assert.equal(powerOceanComplete(frame.devices['home:po'],cached,now),true);
 assert.equal(powerOceanComplete(frame.devices['home:po'],cached,now+120000),false);
 assert.equal(powerOceanComplete({...frame.devices['home:po'],outputW:undefined},cached,now),false);
 assert.equal(independentPowerOceanSoc({...raw,socObservation:{socPercent:72,updatedAt:new Date(now+1000).toISOString()}},now),null);
 assert.equal(independentPowerOceanSoc({...raw,socObservation:{socPercent:72,updatedAt:new Date(now-241000).toISOString()}},now),null);
 assert.equal(independentPowerOceanSoc({...raw,socObservation:{socPercent:72,updatedAt:socAt,estimated:true}},now),null);
 assert.equal(powerOceanComplete(frame.devices['home:po'],{...cached,estimated:true},now),false);
});

test('PowerOcean historical SOC clock cannot be advanced by a newer power packet',()=>{
 const now=Date.now(),powerAt=new Date(now-20000).toISOString(),socAt=new Date(now-45000).toISOString(),newerSocAt=new Date(now-30000).toISOString();
 const raw={socPercent:70,socUpdatedAt:socAt,gridW:400,homeW:100,batteryW:300,updatedAt:powerAt};
 const cached=retainPowerOcean(null,{devices:{'home:po':raw}},now);
 assert.equal(cached.updatedAt,socAt);assert.equal(cached.inputW,undefined);assert.equal(cached.socPercent,70);
 const next=retainPowerOcean({cachedPowerOcean:raw},{devices:{'home:po':{...raw,socPercent:null,socObservation:{socPercent:71,updatedAt:newerSocAt}}}},now);
 assert.equal(next.updatedAt,newerSocAt);assert.equal(next.socPercent,71);
 const live=mergeSources({devices:{'home:po':raw}},null,now).devices['home:po'];
 assert.equal(powerOceanComplete(live,null,now+196000),false);
});
test('RIVER 2 retains a coherent still-fresh sample only when the next update has no watts',()=>{
 const now=Date.now(),at=new Date(now-130000).toISOString(),next=new Date(now-1000).toISOString();
 const old={socPercent:80,inputW:0,outputW:25,updatedAt:at,source:'private-mqtt'};
 const partial={socPercent:80,updatedAt:next,source:'private-mqtt'};
 const r=river2CoherentReading(partial,old,now);
 assert.equal(r.updatedAt,at);assert.equal(r.outputW,25);assert.equal(r.retained,true);
 assert.equal(river2CoherentReading(partial,old,now+111000),partial);
 const change={...partial,socPercent:77};
 assert.equal(river2CoherentReading(change,old,now),change);
 const newPower={...partial,inputW:100};
 assert.equal(river2CoherentReading(newPower,old,now),newPower);
 assert.equal(river2CoherentReading(undefined,old,now),undefined);
});

test('PowerOcean duplicate packets preserve the chosen SOC and its clock as one observation',()=>{
 const t=Date.parse('2026-12-12T00:00:01Z'), iso=ms=>new Date(ms).toISOString();
 const next={updatedAt:iso(t),socUpdatedAt:iso(t-20000),socPercent:81,homeW:100};
 const prior=[t,150,null,0,50,80];
 const merge=row=>mergePowerOceanSamples([row],[next],t+10000)[0];
 assert.deepEqual(merge(prior),[t,150,100,0,50,80]);
 assert.deepEqual(merge([...prior,t-3000]),[t,150,100,0,50,80,t-3000]);
 assert.deepEqual(merge([...prior.slice(0,5),null]),[t,150,100,0,50,81,t-20000]);
 assert.deepEqual(merge([...prior.slice(0,5),0]),[t,150,100,0,50,0]);
 assert.deepEqual(merge(merge(prior)),merge(prior));
 assert.equal(prior[2],null);
});

test('PowerOcean replay preserves exclusions and confirmed minutes across UTC midnight',()=>{
 const t=Date.parse('2026-12-11T23:58:00Z'),now=t+240000;
 const prior=emptyActual();
 prior.locations.home={days:{'2026-12-11':'0'.repeat(1438)+'34','2026-12-12':'5'+'0'.repeat(1439)}};
 const rows=[0,1,2,3,4].map(m=>[t+m*60000,0,330+m,0,-330-m,50]);
 const next=replayPowerOcean(prior,rows,now);
 assert.equal(next.locations.home.days['2026-12-11'].slice(-2),'34');
 assert.equal(next.locations.home.days['2026-12-12'].slice(0,3),'520');
 assert.equal(replayPowerOcean(next,rows,now),next);
});

test('Concurrent history readers share a single load, generator writes update the cached state',async()=>{
 let reads=0,stored=emptyActual();
 const storage={async get(){reads++;return structuredClone(stored);},async put(_,v){stored=structuredClone(v);}};
 const gate=new TelemetryGate({storage},{ACTUAL_ADMIN_TOKEN:'a'.repeat(64)});
 const request=()=>gate.fetch(new Request('https://internal/actual')).then(r=>r.json());
 await Promise.all(Array.from({length:20},request));
 assert.equal(reads,1);
 const res=await gate.fetch(new Request('https://internal/actual-generator',{
   method:'POST',headers:{Authorization:'Bearer '+'a'.repeat(64)},body:'{"action":"start"}'}));
 assert.equal(res.status,200);
 assert.ok(stored.generatorSince);
 assert.equal((await request()).generatorSince,stored.generatorSince);
 assert.equal(reads,1);
 const cold=new TelemetryGate({storage},{});
 assert.equal((await cold.history()).generatorSince,stored.generatorSince);
 assert.equal(reads,2);
});
test('A failed read retries and an uncommitted write never becomes visible',async()=>{
 let reads=0;
 const gate=new TelemetryGate({storage:{
  async get(){if(++reads===1)throw Error('read failed');return emptyActual();},
  async put(){throw Error('write failed');}
 }},{});
 await assert.rejects(gate.history(),/read failed/);
 assert.equal((await gate.history()).generatorSince,null);
 await assert.rejects(gate.saveHistory({...emptyActual(),generatorSince:1}),/write failed/);
 assert.equal((await gate.history()).generatorSince,null);
 assert.equal(reads,3);
});
test('Estimated station totals cannot become fresh watts during normalization or cache fallback',()=>{
 const now=Date.now(),sample={updatedAt:new Date(now).toISOString(),inputW:0,outputW:0,socPercent:60,estimated:true};
 const devices={'solovky:r2':sample,'solovky:d2':sample};
 assert.deepEqual(mergeSources({devices},{devices},now).devices,{});
 assert.equal(independentPowerOceanSoc({...sample,socObservation:{...sample,estimated:false}},now),null);
 assert.equal(river2CoherentReading(null,sample,now),null);
});

test('independent SOC uses the most recent explicit clock and rejects contradictions',()=>{
 const now=Date.now(),at=new Date(now-110000).toISOString();
 const raw={socPercent:80,socUpdatedAt:at,updatedAt:new Date(now).toISOString(),batteryW:300};
 assert.equal(retainPowerOcean(null,{devices:{'home:po':raw}},now).updatedAt,at);
 assert.equal(independentPowerOceanSoc({...raw,socObservation:{updatedAt:at,socPercent:79}},now),null);
 assert.equal(independentPowerOceanSoc({...raw,socChoice:{conflict:true}},now),null);
 assert.equal(independentPowerOceanSoc(raw,now+131000),null);
});

test('RIVER 2 ignores older full frames without promoting a cached sample',()=>{
 const now=Date.now(),iso=d=>new Date(now-d).toISOString();
 const newer={updatedAt:iso(30000),inputW:50,outputW:0,socPercent:80,source:'private-mqtt'};
 const delayed={...newer,inputW:0,updatedAt:iso(60000)};
 assert.deepEqual(river2CoherentReading(delayed,newer,now),{...newer,operation:'charging',retained:true});
 assert.equal(river2CoherentReading(delayed,{...newer,source:'official-api'},now),delayed);
 assert.equal(river2CoherentReading(delayed,newer,now+220000),delayed);
 assert.equal(river2CoherentReading(newer,delayed,now),newer);
});

test('DELTA 2 history can confirm two genuine power packets without SOC, never a partial or estimate',async()=>{
 const now=Date.now(),key='solovky:d2';
 const map=new Map(),gate=new TelemetryGate({storage:{get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)}},{});
 async function sample(age,fields){
  const data={updatedAt:new Date(now-age).toISOString(),inputW:20,outputW:60,...fields};
  const frame={devices:{}};
  await gate.observeActual({frame,privateFrame:{devices:{[key]:data}}});
  assert.equal(frame.devices[key],undefined);
  return (await gate.history()).locations.solovky;
 }
 for(const bad of [{inputW:null},{inputW:NaN},{estimated:true},{retained:true},{inputW:0,outputW:0},{outputW:25000},{socPercent:-5}])
  assert.equal(await sample(190000,bad),undefined);
 assert.equal(await sample(300000,{}),undefined);
 assert.equal((await sample(175000,{})).confirmed,false);
 const loc=await sample(20000,{});
 assert.equal(loc.confirmed,true);
 assert.equal(loc.mode,'2');
 assert.ok(Object.values(loc.days).join('').includes('2'));
 assert.equal(inferSupply(key,{inputW:99999,outputW:0}),null);
});

test('conflicting charge stays out of live, retained and replay records while valid power survives',()=>{
 const now=Date.now(),at=new Date(now-5000).toISOString();
 const raw={updatedAt:at,batteryW:-72,socPercent:65,socObservation:{updatedAt:at,socPercent:60}};
 const packet={devices:{'home:po':raw}};
 assert.equal(retainPowerOcean(null,packet,now),null);
 const po=mergeSources(packet,null,now).devices['home:po'];
 assert.equal(po.socPercent,null);
 assert.equal(po.batteryW,-72);
 const history=mergePowerOceanSamples([], [raw],now);
 assert.equal(history[0][5],null);
 assert.equal(history[0][4],-72);
});

test('unverified quota, reserve cutoff and small battery loads cannot establish mains',()=>{
 const r={socPercent:60,inputW:0,outputW:40,flowVersion:1,operation:'holding'};
 assert.equal(inferSupply('dacha:dp3',r),null);
 assert.equal(inferSupply('dacha:dp3',{...r,inputW:300,source:'official-api'}),null);
 assert.equal(inferSupply('solovky:d2',{...r,socPercent:5,outputW:0}),null);
 assert.equal(normalize({params:{estimated:true,cmsBattSoc:50}},'dp3','stamp'),null);
});

test('SOC-only history cannot carry cached watts or overwrite independent power',()=>{
 const t=Date.now(),r={updatedAt:new Date(t).toISOString(),socOnly:true,socPercent:60,gridW:400,batteryW:45};
 assert.deepEqual(mergePowerOceanSamples([], [r],t),[[t,null,null,null,null,60]]);
 assert.deepEqual(mergePowerOceanSamples([[t,200,100,0,100,null]], [r],t),[[t,200,100,0,100,60]]);
});

test('a charge rise before a frozen vector cannot supply that run',()=>{
 const t=Date.parse('2026-12-12T10:00Z'),rows=[[-20,50],[-10,50.6]].map(([m,v])=>[t+m*60000,null,null,null,null,v]);
 for(let i=0;i<=45;i++)rows.push([t+i*60000,250,100,0,150,null]);
 assert.deepEqual(classifyPowerOceanSamples(rows,t+46*60000).map(x=>x.mode),Array(46).fill('0'));
});

test('UTC rollover uses the prior freeze without rewriting context minutes',()=>{
 const t=Date.parse('2026-12-12T00:00Z'),rows=Array.from({length:16},(_,i)=>[t+(i-10)*60000,300,100,0,200,null]);
 const old={...emptyActual(),locations:{home:{days:{'2026-12-11':'2'.repeat(1440),'2026-12-12':'1'.repeat(1440)}}}};
 const days=replayPowerOcean(old,rows,t+86400000,t).locations.home.days;
 assert.equal(days['2026-12-11'].slice(-10),'2222222222');
 assert.equal(days['2026-12-12'].slice(0,7),'0000001');
});

test('dense PowerOcean day preserves the first and last observed minutes',()=>{
 const t=Date.parse('2026-12-12T00:00Z');
 const rows=Array.from({length:2880},(_,i)=>[t+i*30000,300,100,0,200,null]);
 const kept=mergePowerOceanSamples(rows,[],t+86400000);
 assert.equal(kept.length,1440);
 assert.ok(kept.every(([at],i)=>Math.floor((at-t)/60000)===i));
});

test('historical generator edits preserve live tracking and delayed readings',()=>{
 const now=Date.parse('2026-12-12T14:00Z'),iso=ms=>new Date(now-ms).toISOString();
 const loc={mode:'2',confirmed:true,lastAt:now-90000,coverageAt:now-90000,runStart:now-900000,days:{}};
 const p=generatorAction({locations:{dacha:loc}},{action:'exclude',from:iso(86400000),to:iso(86000000)},now);
 const live=p.locations.dacha;
 assert.deepEqual({...live,days:{}},loc);
 assert.equal(observeSupply(live,{updatedAt:iso(30000),inputW:0,outputW:100},'dacha:dp3',now).lastAt,now-30000);
});

test('PowerOcean lastKnown watts never become live or replay evidence via the cache',()=>{
 const now=Date.now(),updatedAt=new Date(now-5000).toISOString(),key='home:po';
 const history={updatedAt,socPercent:0,gridW:500,homeW:100,batteryW:400,solarW:0,inputW:500,outputW:100};
 const packet={emittedAt:updatedAt,devices:{},lastKnown:{[key]:history}};
 assert.equal(mergeSources(packet,null,now).devices[key],undefined);
 for(const [prior,mqtt] of [[null,packet],[{privateFrame:packet},null],[{cachedPowerOcean:history},null],[{frame:{devices:{[key]:history}}},null]]){
  const cache=retainPowerOcean(prior,mqtt,now);
  assert.equal(cache.socPercent,0);
  assert.equal(cache.updatedAt,updatedAt);
  assert.equal(cache.gridW,undefined);
  assert.deepEqual(mergePowerOceanSamples([], [cache],now),[[now-5000,null,null,null,null,0]]);
 }
 const live={...packet,devices:{[key]:{...history,gridW:205}}};
 assert.equal(mergeSources(live,null,now).devices[key].gridW,205);
 assert.equal(retainPowerOcean(null,live,now).gridW,205);
 assert.equal(retainPowerOcean(null,{lastKnown:{[key]:{...history,estimated:true}}},now),null);
});

import {collect} from './provider.mjs';
test('API requires explicit online status and does not renew unchanged readings',async t=>{
 let online,requests=0,watts=400;
 t.mock.method(globalThis,'fetch',async url=>{
  if(String(url).includes('/device/list'))return Response.json({data:[{sn:'test',productName:'DELTA Pro 3',online}]});
  requests++;return Response.json({data:{cmsBattSoc:88,powInSumW:watts,powOutSumW:40}});
 });
 const env={ECOFLOW_ACCESS_KEY:'test',ECOFLOW_SECRET_KEY:'test'},key='dacha:dp3';
 for(online of [0,false,undefined,'unknown'])assert.equal((await collect(env)).frame.devices[key],undefined);
 assert.equal(requests,0);
 online=1;
 const first=(await collect(env)).frame;
 const then=new Date(Date.now()-180000).toISOString();
 first.devices[key].updatedAt=then;
 const repeat=(await collect(env,first)).frame;
 assert.equal(repeat.devices[key].updatedAt,then);
 assert.equal(mergeSources(null,repeat).devices[key],undefined);
 watts=500;
 assert.notEqual((await collect(env,repeat)).frame.devices[key].updatedAt,then);
});
test('PowerOcean grid evidence and battery direction are independent in live and replay',()=>{
 const t=Date.parse('2026-12-12T12:00Z');
 for(const [gridW,homeW,solarW,batteryW,mode] of [[0,40,0,-2,'2'],[0,0,0,0,null],[800,900,0,-100,'1'],[0,200,350,150,null]]){
  assert.equal(inferSupply('home:po',{gridW,homeW,solarW,batteryW}),mode);
  assert.equal(classifyPowerOceanSamples([[t,gridW,homeW,solarW,batteryW,null]],t)[0].mode,mode??'0');
 }
});
test('frozen power bridges collection gaps but never interpolates them or extends stale SOC',()=>{
 const t=Date.parse('2026-12-12T10:00Z'),now=t+46*60000;
 const rows=Array.from({length:46},(_,i)=>[t+i*60000,180,180,0,0,({0:60,2:60.5,12:60.5,25:60.5})[i]??null]);
 const samples=classifyPowerOceanSamples(rows,now);
 assert.equal(samples[3].mode,'1');
 assert.ok(samples.slice(18).every(s=>s.frozen&&s.mode==='0'));
 const sparse=[0,3,6,10.5,13.5,16.5].map(m=>[t+m*60000,180,180,0,0,null]);
 assert.ok(classifyPowerOceanSamples(sparse,now).every(s=>s.frozen));
 const prior=emptyActual();prior.locations.home={days:{'2026-12-12':'1'.repeat(1440)}};
 const result=publicActual(replayPowerOcean(prior,sparse,now),now,9).locations.home;
 assert.equal(result.days['2026-12-12'].slice(606,611),'01110');
 assert.equal(result.withdrawn['2026-12-12'].slice(606,611),'10001');
});
test('dense days keep independent charge and power clocks even 50 seconds apart',()=>{
 const t=Date.parse('2026-12-12T00:00Z');
 const rows=Array.from({length:1440},(_,i)=>[[t+i*60000,300,100,0,200,null],[t+i*60000+50000,null,null,null,null,68]]).flat();
 const kept=mergePowerOceanSamples(rows,[],t+86400000);
 assert.equal(kept.length,1440);
 assert.ok(kept.every(([at,g,h,s,b,v,stamp],i)=>at===t+i*60000&&g===300&&v===68&&stamp===at+50000));
 const raw={updatedAt:new Date(t+60000).toISOString(),socUpdatedAt:new Date(t).toISOString(),socPercent:68,gridW:400,homeW:400};
 assert.deepEqual(mergePowerOceanSamples([],[raw],t+70000)[0],[t,null,null,null,null,68]);
});

test('RIVER 2 preserves the newer SOC without extending old watt or runtime validity',()=>{
 const now=Date.now(),at=seconds=>new Date(now-seconds*1000).toISOString();
 const full={source:'private-mqtt',updatedAt:at(230),socPercent:56,inputW:0,outputW:20,runtimeMinutes:200};
 const partial={source:'private-mqtt',updatedAt:at(30),socPercent:55};
 const saved=river2CoherentReading(partial,full,now);
 assert.deepEqual(saved.socObservation,{socPercent:55,updatedAt:at(30)});
 assert.equal(saved.socPercent,56);assert.equal(saved.updatedAt,at(230));
 assert.equal(river2CoherentReading(partial,saved,now+11000),partial);
 const invalid=river2CoherentReading({...partial,updatedAt:at(-20)},full,now);
 assert.equal(invalid.socObservation,undefined);
});
test('PowerOcean cache rejects competing charge values for the same instant and recovers on a newer one',()=>{
 const now=Date.now(),updatedAt=new Date(now-5000).toISOString();
 const prior={cachedPowerOcean:{socPercent:62,updatedAt}};
 const mqtt={devices:{'home:po':{socPercent:63,updatedAt,batteryW:-250}}};
 assert.equal(retainPowerOcean(prior,mqtt,now),null);
 mqtt.devices['home:po'].updatedAt=new Date(now).toISOString();
 assert.equal(retainPowerOcean(prior,mqtt,now).socPercent,63);
});

test('Solovky records contact for undecidable readings without inferring supply or spanning a gap',()=>{
 const start=Date.parse('2026-12-12T23:58Z'),key='solovky:d2';
 const sample=(m,fields={})=>({updatedAt:new Date(start+m*60000).toISOString(),socPercent:42,source:'private-mqtt',...fields});
 let p=observeSupply(null,sample(0),key,start);
 p=observeSupply(p,sample(3,{inputW:120,outputW:120}),key,start+180000);
 assert.equal(p.coverage['2026-12-12'].slice(-2),'11');
 assert.equal(p.coverage['2026-12-13'][0],'1');
 assert.deepEqual(p.days,{});
 assert.equal(observeSupply(p,sample(4,{source:'official-api'}),key,start+240000),p);
 p=observeSupply(p,sample(9),key,start+540000);
 assert.equal(p.coverage['2026-12-13'].slice(1,7),'000000');
 const frame=publicActual({locations:{solovky:p}},start+540000);
 assert.equal(frame.locations.solovky.coverage['2026-12-13'][0],'1');
 assert.deepEqual(frame.locations.solovky.days,{});
});

test('a fallback REST card never vetoes separate measured Solovky watts or lends them a clock',async()=>{
 const now=Date.now(),key='solovky:d2';
 const storage=new Map(),gate=new TelemetryGate({storage:{get:async k=>storage.get(k),put:async(k,v)=>storage.set(k,v)}},{});
 const official={source:'official-api',updatedAt:new Date(now).toISOString(),socPercent:100,inputW:300,outputW:0};
 async function observe(age,patch={}){
  const packet={updatedAt:new Date(now-age).toISOString(),inputW:10,outputW:200,...patch};
  const frame={devices:{[key]:official}};
  await gate.observeActual({frame,privateFrame:{devices:{[key]:packet}}});
  assert.equal(frame.devices[key],official);
  return (await gate.history()).locations.solovky;
 }
 for(const patch of [{source:'official-api'},{socOnly:true},{retained:true},{estimated:true},{inputW:null},{outputW:null}])
  assert.equal(await observe(210000,patch),undefined);
 assert.equal((await observe(190000)).confirmed,false);
 const loc=await observe(10000);
 assert.equal(loc.lastAt,now-10000);
 assert.equal(loc.confirmed,true);assert.equal(loc.mode,'2');
 assert.ok(Object.values(loc.days).join('').includes('2'));
 assert.equal((await observe(10000)).lastAt,loc.lastAt);
});

test('PowerOcean contact spans UTC midnight without changing supply or withdrawals',()=>{
 const t=Date.parse('2026-12-16T23:58:35Z'),m=60000;
 const home={days:{'2026-12-16':'0'.repeat(1440)},withdrawn:{'2026-12-16':'1'.repeat(1440)}};
 const state={...emptyActual(),locations:{home}};
 const power=at=>[at,0,null,null,null,null];
 const charge=at=>[at,null,null,null,null,52];
 const samples=[power(t+4*m),charge(t+2*m),power(t),power(t+4*m),power(t+10*m)];
 const result=trackPowerOceanContact(state,samples,t+11*m);
 const next=result.locations.home;
 assert.equal(next.days,home.days);
 assert.equal(next.withdrawn,home.withdrawn);
 assert.equal(next.coverage['2026-12-16'].slice(-3),'011');
 assert.equal(next.coverage['2026-12-17'].slice(0,9),'110000000');
 assert.equal(next.coverageAt,t+10*m);
 assert.equal(trackPowerOceanContact(result,samples,t+12*m),result);
 assert.equal(publicActual(result,t+11*m).locations.home.coverageAt,t+10*m);
});
test('PowerOcean contact uses the original charge clock and rejects invalid samples',()=>{
 const t=Date.parse('2026-12-17T00:00:00Z'),m=60000;
 const rows=[[t,0,null,null,null,null],[t+4*m,null,null,null,null,56,t+4*m-20000],
  [t+6*m,null,null,null,null,101],[t+7*m,null,null,null,null,null],
  [t+8*m,35000,null,null,null,null],[t+11*m,50,null,null,null,null]];
 const next=trackPowerOceanContact(emptyActual(),rows,t+10*m).locations.home;
 assert.equal(next.coverageAt,t+4*m-20000);
 assert.equal(next.coverage['2026-12-17'],'111'+'0'.repeat(1437));
 assert.equal(next.days,undefined);
});
test('PowerOcean contact includes late evidence without bridging prolonged silence',()=>{
 const t=Date.parse('2026-12-17T00:00:00Z'),m=60000;
 const rows=[0,6].map(n=>[t+n*m,null,null,null,-15,null]);
 const initial=trackPowerOceanContact(emptyActual(),rows,t+7*m);
 assert.equal(initial.locations.home.coverage?.['2026-12-17'],undefined);
 const late=trackPowerOceanContact(initial,[...rows,[t+3*m,null,null,null,-15,null]],t+8*m);
 assert.equal(late.locations.home.coverage['2026-12-17'].slice(0,7),'1111110');
 assert.equal(late.locations.home.coverageAt,t+6*m);
});

test('PowerOcean contact reaches the public history after storage restart without copied watts',async()=>{
 const now=Date.now(),db=new Map();
 const storage={get:async k=>db.get(k),put:async(k,v)=>db.set(k,v)};
 const gate=new TelemetryGate({storage},{});
 for(const ago of [195000,75000,75000]){
  const packet={socPercent:85,socOnly:true,updatedAt:new Date(now-ago).toISOString()};
  await gate.observeActual({frame:{devices:{}},privateFrame:{lastKnown:{'home:po':packet}}});
 }
 const cold=new TelemetryGate({storage},{});
 const home=publicActual(await cold.history(),now).locations.home;
 assert.equal(home.coverageAt,now-75000);
 assert.equal(Object.values(home.coverage).join('').split('1').length-1,2);
 assert.ok(!Object.values(home.days).join('').match(/[12]/));
});

test('DP3 gap counts cross UTC midnight, keep only categories and ignore duplicate clocks',()=>{
 const start=Date.parse('2026-12-19T23:55:00Z'),key='dacha:dp3';
 let p={days:{'2026-12-19':'0'.repeat(1440),'2026-12-20':'0'.repeat(1440)}};
 const add=(minute,patch={})=>{
  const at=start+minute*60000;
  p=observeSupply(p,{source:'private-mqtt',socPercent:81.234,inputW:0,outputW:18,
   updatedAt:new Date(at).toISOString(),...patch},key,at);
 };
 const view=(minute,days=9)=>publicActual({locations:{dacha:p}},start+minute*60000,days);
 add(0);
 add(0,{outputW:1000});
 add(1,{outputW:0});
 add(2,{inputW:null});
 add(3,{outputW:1000});
 add(3.5,{outputW:0});
 add(4,{inputW:40,outputW:200});
 add(6);
 add(8);
 add(9,{outputW:1000});
 assert.equal(Object.values(view(9).dp3ContactGaps24h).reduce((a,b)=>a+b),0);
 add(10);
 const frame=view(10);
 assert.deepEqual(frame.dp3ContactGaps24h,{low_load:3,idle:1,partial:1,mixed:1,other:1,classified:1,untagged:2});
 assert.equal(view(10,3).dp3ContactGaps24h,undefined);
 assert.equal(JSON.stringify(frame).includes('dp3Trace'),false);
 assert.equal(JSON.stringify(p).includes('81.234'),false);
 assert.equal(JSON.stringify(frame.locations),JSON.stringify(view(10,3).locations));
 assert.equal(Object.values(view(1451).dp3ContactGaps24h).reduce((a,b)=>a+b),0);
 add(2890);
 assert.equal(Object.keys(p.dp3Trace).length,1);
});

test('confirmed runs and retroactive generator exclusions remove provisional DP3 gaps',()=>{
 const t=Date.parse('2026-12-20T01:00:00Z'),day='2026-12-20';
 let state={locations:{dacha:{days:{[day]:'0'.repeat(1440)}}}};
 const read=m=>publicActual(state,t+m*60000,9).dp3ContactGaps24h;
 for(let m=0;m<=12;m++){
  const now=t+m*60000;
  state=updateActual(state,{'dacha:dp3':{updatedAt:new Date(now).toISOString(),
   source:'private-mqtt',inputW:0,outputW:m<7?20:400,socPercent:83}},now);
  if(m===10){
   assert.equal(read(m).classified,3);
   const masked=generatorAction(state,{action:'exclude',from:new Date(t+3*60000).toISOString(),
    to:new Date(t+6*60000).toISOString()},now);
   assert.equal(publicActual(masked,now,9).dp3ContactGaps24h.low_load,0);
  }
 }
 assert.equal(read(12).classified,0);
 assert.equal(read(12).low_load,0);
 assert.equal(state.locations.dacha.days[day].slice(60,72),'000000022222');
});

test('PowerOcean unavailable history and unmatched observations are not frozen power',async()=>{
 const now=Date.now(),key='home:po';
 for(const failed of [false,true]){
  const storage={async get(k){if(failed&&k.startsWith('po-raw-'))throw Error('read');},async put(){}};
  const gate=new TelemetryGate({storage},{});
  const po={source:'private-mqtt',updatedAt:new Date(now).toISOString(),socPercent:42};
  await gate.observeActual({frame:{devices:{[key]:po}},privateFrame:{devices:{[key]:po}}});
  assert.equal(po.poEvidenceReason,failed?'history-unavailable':'no-matching-sample');
  assert.equal(po.operation,'unknown');
  assert.equal(inferSupply(key,po),null);
 }
});

test('DP3 independent MQTT power can confirm a run without altering the fallback card',async t=>{
 let now=Date.parse('2026-12-20T12:00:00Z');
 t.mock.method(Date,'now',()=>now);
 const key='dacha:dp3',map=new Map();
 const gate=new TelemetryGate({storage:{get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)}},{});
 const fallback={source:'official-api',socPercent:80,inputW:0,outputW:0};
 async function sample(fields={},age=0){
  const data={updatedAt:new Date(now-age).toISOString(),inputW:0,outputW:50,...fields};
  const frame={devices:{[key]:{...fallback}}};
  await gate.observeActual({frame,privateFrame:{devices:{[key]:data}}});
  assert.deepEqual(frame.devices[key],fallback);
  return (await gate.history()).locations.dacha;
 }
 for(const bad of [{outputW:null},{inputW:NaN},{estimated:true},{retained:true},{socOnly:true},
                   {source:'official-api'},{outputW:0},{outputW:21000},{socPercent:-1}]){
  assert.equal(await sample(bad),undefined);
 }
 for(const age of [-1,240001])assert.equal(await sample({},age),undefined);
 assert.equal((await sample()).confirmed,false);
 for(let i=0;i<5;i++){
  now+=60000;
  const loc=await sample();
  assert.equal(loc.confirmed,i===4);
  assert.equal(loc.mode,'2');
 }
 assert.equal((await gate.history()).locations.dacha.days['2026-12-20'].slice(720,725),'22222');
 now+=60000;
 assert.equal((await sample({outputW:49})).mode,null);
 assert.equal(inferSupply(key,{inputW:4,outputW:20}),null);
 now+=60000;
 const charging=await sample({inputW:100,outputW:0});
 assert.equal(charging.mode,'1');
 assert.equal(charging.confirmed,false);
 assert.equal(charging.days['2026-12-20'].slice(725,727),'00');
});

test('DP3 retained packets cannot confirm a run, advance contact or erase a real measurement',()=>{
 const start=Date.parse('2026-12-20T08:00:15Z');
 const observe=(p,m,patch={})=>{
  const now=start+m*60000;
  return observeSupply(p,{source:'private-mqtt',updatedAt:new Date(now).toISOString(),
   inputW:0,outputW:300,socPercent:80,...patch},'dacha:dp3',now);
 };
 let p;
 for(const m of [0,2,4])p=observe(p,m);
 assert.equal(p.confirmed,false);
 assert.equal(observe(p,6,{retained:true}),p);
 const real=observe(p,6,{inputW:500,outputW:0});
 assert.equal(real.mode,'1');
 assert.equal(real.confirmed,false);
 assert.equal(observe(real,8,{retained:true}),real);
});

test('DELTA 2 retained power cannot advance its one-minute confirmation',()=>{
 const at=Date.parse('2026-12-20T01:00:00Z');
 const raw={source:'private-mqtt',inputW:0,outputW:500,socPercent:80,updatedAt:new Date(at).toISOString()};
 const before=observeSupply(null,raw,'solovky:d2',at);
 const packet={...raw,retained:true,updatedAt:new Date(at+60000).toISOString()};
 assert.equal(observeSupply(before,packet,'solovky:d2',at+60000),before);
 assert.equal(observeSupply(before,{...packet,retained:false},'solovky:d2',at+60000).confirmed,true);
});

test('DP3 short transitions count only fully bounded contact gaps across UTC midnight',()=>{
 const start=Date.parse('2026-12-20T23:52:15Z');
 const key='dacha:dp3';
 function series(interior){
  let state;
  function add(m,inputW,outputW){
   const at=start+m*60000;
   state=updateActual(state,{[key]:{source:'private-mqtt',updatedAt:new Date(at).toISOString(),
    inputW,outputW,socPercent:80}},at);
  }
  for(const m of [0,2,4,6])add(m,500,0);
  interior.forEach((value,i)=>add(8+i*2,0,value));
  for(const m of [8,10,12,14])add(m+2*interior.length,0,500);
  return state;
 }
 const view=(s,m=30,days=9)=>publicActual(s,start+m*60000,days);
 const stats=s=>view(s).dp3ShortTransitions24h;
 const total=s=>Object.values(stats(s)).reduce((n,x)=>n+x.gaps,0);
 for(const [samples,kind] of [[[],'edge_pair'],[[0],'idle'],[[15,15],'low_load'],
                              [[null],'partial'],[[0,15],'mixed']]){
  const state=series(samples);
  assert.deepEqual(stats(state)[kind],{gaps:1,minutes:3+2*samples.length});
  assert.equal(total(state),1);
  assert.equal(view(state,30,3).dp3ShortTransitions24h,undefined);
  assert.equal(JSON.stringify(view(state)).includes('dp3Trace'),false);
 }
 assert.equal(total(series([0,0,0,0])),0);
 const state=series([]);
 const loc=state.locations.dacha;
 assert.equal(view(state,1446).dp3ShortTransitions24h.edge_pair.gaps,0);
 assert.equal(total(generatorAction(state,{action:'exclude',from:new Date(start+6*60000).toISOString(),
  to:new Date(start+7*60000).toISOString()},start+30*60000)),0);
 loc.dp3Trace={};
 assert.deepEqual(stats(state).unresolved,{gaps:1,minutes:3});
 delete loc.coverage['2026-12-21'];
 assert.equal(total(state),0);
});

test('DP3 short transition excludes equal or missing states and separates extra decisions',()=>{
 const day='2026-12-21',now=Date.parse(day+'T01:00:00Z');
 function gaps(s){
  const loc={days:{[day]:s.padEnd(1440,'0')},coverage:{[day]:'1'.repeat(1440)},
   dp3Trace:{[day]:'0C0C0C'.padEnd(1440,'0')}};
  return publicActual({locations:{dacha:loc}},now,9).dp3ShortTransitions24h;
 }
 assert.deepEqual(gaps('2000001').extra_classified,{gaps:1,minutes:5});
 assert.deepEqual(gaps('10201').unresolved,{gaps:2,minutes:2});
 for(const s of ['1000001','3000001','0000001','200000','2000003'])
  assert.ok(Object.values(gaps(s)).every(x=>x.gaps===0&&x.minutes===0));
});

test('DP3 short same-state gaps are disjoint from transitions and respect contact',()=>{
 const day='2026-12-21',now=Date.parse(day+'T01:00:00Z');
 const loc={days:{[day]:'10000010002'.padEnd(1440,'0')},coverage:{[day]:'1'.repeat(1440)},
  dp3Trace:{[day]:'0C0I0C0C0C'.padEnd(1440,'0')}};
 const view=days=>publicActual({locations:{dacha:loc}},now,days);
 assert.equal(view(3).dp3ShortSameState24h,undefined);
 assert.deepEqual(view(9).dp3ShortSameState24h.idle,{gaps:1,minutes:5});
 assert.deepEqual(view(9).dp3ShortTransitions24h.edge_pair,{gaps:1,minutes:3});
 assert.equal(view(9).dp3ShortSameState24h.edge_pair.gaps,0);
 loc.coverage[day]='1110'.padEnd(1440,'1');
 assert.equal(view(9).dp3ShortSameState24h.idle.gaps,0);
});

test('DELTA 2 counts only unique intervals with inclusive 120s and 240s boundaries',()=>{
 const base=Date.parse('2026-12-20T23:58:00Z');
 let loc={};
 function add(sec,extra={}){
  const at=base+sec*1000;
  loc=observeSupply(loc,{updatedAt:new Date(at).toISOString(),source:'private-mqtt',inputW:10,...extra},
   'solovky:d2',at);
 }
 const view=(days=9,now=base+1800000)=>publicActual({locations:{solovky:loc}},now,days);
 for(let i=0;i<=8;i++)add(i*120);
 add(960);add(980,{retained:true});add(990,{source:'official-api'});
 add(1200);
 assert.equal(view().delta2Intervals,undefined);
 add(1441);
 assert.deepEqual(view().delta2Intervals,{upTo120:8,upTo240:1,over240:1});
 assert.equal(view(3).delta2Intervals,undefined);
 assert.equal(JSON.stringify(view()).includes('d2Hours'),false);
 assert.equal(view(9,base+26*3600000).delta2Intervals,undefined);
 add(26*3600);
 assert.equal(Object.keys(loc.d2Hours).length,1);
});

test('Telegram cron emits one parseable receipt without raw state or identifiers',async t=>{
 const lines=[],log=console.log;
 t.after(()=>{console.log=log;});
 console.log=(...args)=>lines.push(args);
 const summary={status:'checked',reason:'unchanged',retryPending:false,deliveryError:null,recentSend:true};
 const stub={fetch:async()=>Response.json({...summary,readingAt:'hidden',messageId:123,destination:'secret'})};
 await worker.scheduled({},{TELEGRAM_BOT_TOKEN:'test',TELEGRAM_CHAT_ID:'123',
  TELEMETRY:{idFromName:x=>x,get:()=>stub}});
 assert.deepEqual(lines,[['telegram cron '+JSON.stringify(summary)]]);
});

test('identical reserve silence has distinct location policy and no device-name fallback',()=>{
 const raw={inputW:0,outputW:0,socPercent:5};
 assert.equal(inferSupply('dacha:dp3',raw),'2');
 for(const other of ['home:po','solovky:d2','other:dp3'])assert.equal(inferSupply(other,raw),null);
 const now=Date.parse('2026-12-21T14:00Z');
 const other={...raw,updatedAt:new Date(now).toISOString()};
 assert.deepEqual(updateActual(emptyActual(),{'other:dp3':other},now).locations,{});
});

test('DP3 short same-state gaps separate opposite decisions and legacy tags without filling history',()=>{
 const day='2026-12-21',now=Date.parse(day+'T01:00Z');
 for(const [state,tags,label] of [['1','A0A0A','consistent'],['2','BBB','consistent'],
   ['1','ABA','opposite'],['2','BAB','opposite'],['1','ACA','extra_classified'],['1','AMA','mixed']]){
  const bins=(state+'0'.repeat(tags.length)+state).padEnd(1440,'0');
  const loc={days:{[day]:bins},coverage:{[day]:'1'.repeat(1440)},dp3Trace:{[day]:('0'+tags).padEnd(1440,'0')}};
  const frame=publicActual({locations:{dacha:loc}},now,9);
  assert.deepEqual(frame.dp3ShortSameState24h[label],{gaps:1,minutes:tags.length});
  assert.equal(Object.values(frame.dp3ShortSameState24h).reduce((n,x)=>n+x.gaps,0),1);
  assert.equal(loc.days[day],bins);
  assert.equal(JSON.stringify(frame).includes('dp3Trace'),false);
 }
});

test('transient quota errors keep only fresh complete online REST cards, never renew or notify',async t=>{
 const key='dacha:dp3',env={ECOFLOW_ACCESS_KEY:'test',ECOFLOW_SECRET_KEY:'test'};
 let online=1,status=503;
 t.mock.method(globalThis,'fetch',async url=>String(url).includes('/device/list')?
   Response.json({data:[{sn:'test',productName:'DELTA Pro 3',online}]}):new Response(null,{status}));
 const now=Date.now(),updatedAt=new Date(now-70000).toISOString();
 const row={source:'official-api',updatedAt,socPercent:65,inputW:300,outputW:0};
 const attempt=patch=>collect(env,{devices:{[key]:{...row,...patch}}});
 for(status of [503,429]){
  const {frame,problem}=await attempt({});
  assert.equal(problem,status===429?'rate_limited':'http_503');
  const card=mergeSources(null,frame,now).devices[key];
  assert.equal(card.retained,true);
  assert.equal(card.updatedAt,updatedAt);
  assert.equal(mergeSources(null,frame,now+80001).devices[key],undefined);
  assert.equal(inferSupply(key,card),null);
  assert.equal(classifyDp3Frame(frame,null,now).baseline,null);
  for(const patch of [{source:'private-mqtt'},{updatedAt:new Date(now-160000).toISOString()},
      {inputW:null},{estimated:true},{socOnly:true},{updatedAt:new Date(now+60000).toISOString()}])
    assert.equal((await attempt(patch)).frame.devices[key],undefined);
 }
 status=403;
 assert.equal((await attempt({})).frame.devices[key],undefined);
 status=503;online=0;
 assert.equal((await attempt({})).frame.devices[key],undefined);
});
test('retained MQTT packet cannot change DP3 baseline, supply or Telegram state',()=>{
 const key='dacha:dp3',now=Date.now(),prior={at:now-20000,mode:'holding'};
 const row={updatedAt:new Date(now).toISOString(),retained:true,socPercent:75,inputW:0,outputW:300};
 const frame=mergeSources({devices:{[key]:row}},null,now);
 const {frame:result,baseline}=classifyDp3Frame(frame,prior,now);
 assert.equal(baseline,prior);
 const card=result.devices[key];
 assert.equal(card.retained,true);
 assert.equal(inferSupply(key,card),null);
 assert.equal(telegramObservation({},card,now).message,null);
 assert.equal(telegramDecision({},card,now,'test').state.lastGoodAt,undefined);
});
test('a retained PowerOcean packet cannot add private replay samples or charge evidence',()=>{
 const now=Date.now(),updatedAt=new Date(now).toISOString();
 const row={updatedAt,socUpdatedAt:updatedAt,socPercent:60,gridW:350,homeW:200,retained:true};
 assert.deepEqual(mergePowerOceanSamples([],[row],now),[]);
 assert.equal(independentPowerOceanSoc(row,now),null);
 assert.equal(retainPowerOcean(null,{devices:{'home:po':row}},now),null);
 assert.equal(mergePowerOceanSamples([],[{...row,retained:false}],now).length,1);
});

test('router keeps original complete MQTT sample through SOC-only interruption within TTL',()=>{
 const now=Date.now(),at=seconds=>new Date(now-seconds*1000).toISOString();
 const old={source:'private-mqtt',updatedAt:at(220),socPercent:81,inputW:0,outputW:0,runtimeMinutes:90};
 const latest={source:'private-mqtt',updatedAt:at(15),socPercent:80.2};
 const kept=routerCoherentReading(latest,old,now);
 assert.equal(kept.retained,true);assert.equal(kept.updatedAt,old.updatedAt);
 assert.equal(kept.inputW,0);assert.equal(kept.outputW,0);
 assert.deepEqual(kept.socObservation,{socPercent:80.2,updatedAt:latest.updatedAt});
 assert.equal(routerCoherentReading(latest,kept,now+20001),latest);
 for(const patch of [{socPercent:77},{inputW:1},{outputW:0},{updatedAt:at(-2)},
  {updatedAt:old.updatedAt},{source:'official-api'},{estimated:true},{retained:true}]){
  const current={...latest,...patch};
  assert.equal(routerCoherentReading(current,old,now),current);
 }
 assert.equal(routerCoherentReading(latest,{...old,source:'official-api'},now),latest);
});

test('gateway retains a router pair after partial collection while reporting degradation',async t=>{
 const key='dacha:d2',now=Date.now(),oldAt=new Date(now-180000).toISOString(),newAt=new Date(now-1000).toISOString();
 const original={source:'private-mqtt',updatedAt:oldAt,socPercent:81,inputW:0,outputW:0};
 const map=new Map([['state',{frame:{devices:{[key]:original},mqttEnabled:true},nextAt:0,officialNextAt:now+60000}]]);
 t.mock.method(globalThis,'fetch',async url=>{
  assert.match(String(url),/nashe-svitlo-private/);
  return Response.json({version:1,mode:'private-mqtt',emittedAt:newAt,devices:{[key]:{updatedAt:newAt,socPercent:80.2}}});
 });
 const gate=new TelemetryGate({storage:{get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)}},{PRIVATE_MQTT_TOKEN:'x'.repeat(40)});
 const result=await gate.current();
 assert.equal(result.frame.devices[key].retained,true);
 assert.equal(result.frame.devices[key].updatedAt,oldAt);
 assert.equal(result.frame.devices[key].socObservation.updatedAt,newAt);
 assert.equal(result.problem,'incomplete_telemetry');
});

test('DP3 idle accepts only a fresh matched private AC sample and keeps the reserve rule',()=>{
 const now=Date.parse('2026-12-22T01:00:00Z'),key='dacha:dp3';
 const row={updatedAt:new Date(now).toISOString(),source:'private-mqtt',inputW:0,outputW:0,
   socPercent:75,operation:'holding',flowVersion:1,dp3IdleAcAt:now};
 const decide=(patch={},at=now)=>inferSupply(key,{...row,...patch},null,now,at);
 assert.equal(decide(),'1');
 assert.equal(decide({dp3IdleAcAt:now-30000}),'1');
 assert.equal(decide({dp3IdleAcAt:now-30001}),null);
 assert.equal(decide({},now+240000),'1');
 assert.equal(decide({},now+240001),null);
 assert.equal(decide({dp3IdleAcAt:now-1000},now+239001),null);
 assert.equal(decide({socPercent:5}),'2');
 for(const change of [{source:'official-api'},{source:undefined},{estimated:true},{retained:true},
   {socOnly:true},{flowVersion:undefined},{operation:'unknown'},{operation:'discharging'},
   {dp3IdleAcAt:now+1},{dp3IdleAcAt:String(now)},{dp3IdleAcAt:null},{dp3IdleAcAt:undefined},
   {updatedAt:new Date(now+1).toISOString()},{socPercent:undefined},{socPercent:110},
   {inputW:undefined},{outputW:null},{outputW:12}])assert.equal(decide(change),null,JSON.stringify(change));
 assert.equal(inferSupply('home:po',row,null,now,now),null);
 assert.equal(inferSupply('solovky:d2',row,null,now,now),inferSupply('solovky:d2',{...row,dp3IdleAcAt:null}));
});

test('Dacha AC idle cannot bridge a gap, count repeats, shorten confirmation or overwrite generator minutes',()=>{
 const t=Date.parse('2026-12-22T00:00:00Z'),key='dacha:dp3',day='2026-12-22';
 const row=m=>({updatedAt:new Date(t+m*60000).toISOString(),source:'private-mqtt',
   inputW:0,outputW:0,socPercent:76,flowVersion:1,operation:'holding',dp3IdleAcAt:t+m*60000});
 let p;
 for(const m of [0,2,4])p=observeSupply(p,row(m),key,t+m*60000);
 assert.equal(p.confirmed,false);
 assert.equal(observeSupply(p,row(4),key,t+6*60000),p);
 p=observeSupply(p,row(6),key,t+6*60000);
 assert.equal(p.days[day].slice(0,6),'111111');
 p=observeSupply(p,row(12),key,t+12*60000);
 assert.equal(p.confirmed,false);
 assert.equal(p.days[day].slice(6,12),'000000');
 const state=generatorAction({...emptyActual(),locations:{dacha:p}},{action:'start'},t+13*60000);
 const excluded=updateActual(state,{[key]:row(15)},t+15*60000);
 assert.equal(excluded.locations.dacha.mode,null);
 assert.equal(publicActual(excluded,t+16*60000).locations.dacha.days[day].slice(13,16),'333');
});

test('matched DP3 idle evidence reaches history and snapshot without disclosing the private timestamp',async()=>{
 const t=Date.now()-15000,key='dacha:dp3',updatedAt=new Date(t).toISOString();
 const raw={socPercent:70,inputW:0,outputW:0,updatedAt,dp3IdleAcAt:t};
 const privateFrame={devices:{[key]:raw}};
 const map=new Map(),gate=new TelemetryGate({storage:{get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)}},{});
 const {frame}=classifyDp3Frame(mergeSources(privateFrame,null,t),null,t);
 const state={frame,privateFrame,nextAt:Date.now()+120000,transportVersion:2};
 map.set('state',state);
 await gate.observeActual(state);
 assert.equal(map.get('actual-v1').locations.dacha.mode,'1');
 const snapshot=async()=>await (await gate.fetch(new Request('https://internal/snapshot'))).json();
 const first=await snapshot();
 assert.equal(first.devices[key].supplyMode,'1');
 assert.equal(JSON.stringify(first).includes('dp3IdleAcAt'),false);
 for(const patch of [{dp3IdleAcAt:t-31000},{updatedAt:new Date(t-1).toISOString()},{estimated:true},{retained:true},{socOnly:true},{source:'official-api'}]){
   privateFrame.devices[key]={...raw,...patch};
   assert.equal((await snapshot()).devices[key].supplyMode,'0');
 }
});

test('a private reading marked as official cannot be relabelled to confirm DP3 idle',async()=>{
 const now=Date.now(),key='dacha:dp3',updatedAt=new Date(now).toISOString();
 const original={source:'official-api',dp3IdleAcAt:now,updatedAt,socPercent:72,inputW:0,outputW:0};
 const chosen={source:'private-mqtt',updatedAt,socPercent:72,inputW:0,outputW:0,operation:'holding',flowVersion:1};
 const map=new Map(),gate=new TelemetryGate({storage:{get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)}},{});
 await gate.observeActual({frame:{devices:{[key]:chosen}},privateFrame:{devices:{[key]:original}}});
 assert.equal(map.get('actual-v1')?.locations?.dacha?.lastAt,undefined);
});

test('Home idle full battery on frozen readings cannot establish grid supply',()=>{
 const t=Date.parse('2026-12-23T00:00Z');
 const rows=Array.from({length:12},(_,i)=>[t+i*60000,180,180,0,0,100]);
 const last=classifyPowerOceanSamples(rows,t+12*60000).at(-1);
 assert.equal(last.state,'holding');
 assert.equal(last.mode,'0');
 assert.equal(inferSupply('home:po',{gridW:180,poPowerStuck:true,poEvidenceVersion:1,operation:'holding'}),null);
 assert.equal(inferSupply('home:po',{solarW:300,batteryW:250}),null);
});

test('Home replay requires corroboration for a grid return across Kyiv midnight',()=>{
 const t=Date.parse('2026-12-22T21:59Z');
 const on=m=>[t+m*60000,300,200,0,100,null];
 const off=m=>[t+m*60000,0,200,0,-200,null];
 const read=rows=>replayPowerOcean(emptyActual(),rows,t+12*60000).locations.home.days;
 const day='2026-12-22';
 assert.equal(read([off(-2),on(0),off(2)])[day][1319],'0');
 assert.equal(read([off(-2),on(0),on(.5),on(6)])[day][1319],'0');
 assert.equal(read([on(0),on(2)])[day].slice(1319,1322),'111');
});

test('Frozen Home power cannot reuse one SOC rise as independent grid observations',()=>{
 const t=Date.parse('2026-12-23T00:00Z');
 const read=levels=>classifyPowerOceanSamples(levels.map((v,i)=>[t+i*60000,180,180,0,0,v]),t+20*60000);
 const single=read([50,51,51,51,51,51,51,51,51,51]);
 assert.ok(single.every(r=>r.mode==='0'));
 assert.equal(inferSupply('home:po',{poPowerStuck:true,operation:'charging',poEvidenceVersion:1,poEvidenceReason:single.at(-1).reason}),null);
 assert.equal(read([50,51,51,52,52,52,52,52,52]).at(-1).mode,'0');
 assert.equal(read([50,51,50,51,51,51,51,51,51]).at(-1).mode,'0');
});

test('Home trend detects sustained decline and recovery even while both raw power vectors are wrong',()=>{
 const t=Date.parse('2026-12-23T04:00Z'),min=60000;
 const samples=Array.from({length:180},(_,i)=>[t+i*min,...(i<90?[180,180,0,0]:[0,180,0,-180]),i<90?90-Math.floor(i/5):72+Math.floor((i-90)/3)]);
 const now=t+180*min, modes=powerOceanSocTrend(samples,now);
 assert.equal(modes.get(t+30*min),'2');
 assert.equal(modes.get(t+70*min),'2');
 assert.equal(modes.get(t+110*min),'1');
 assert.equal(modes.get(t+179*min),'1');
 const actual=replayPowerOcean(emptyActual(),samples,now).locations.home.days['2026-12-23'];
 assert.equal(actual[270],'2'); assert.equal(actual[350],'1');
 const classified=classifyPowerOceanSamples(samples,now).at(-1);
 assert.equal(inferSupply('home:po',{gridW:0,poPowerStuck:true,poEvidenceVersion:1,poEvidenceReason:classified.reason,operation:classified.state}),'1');
});
test('Home trend rejects a single SOC step, and never bridges missing contact',()=>{
 const t=Date.parse('2026-12-23T04:00Z'),min=60000;
 const rows=Array.from({length:70},(_,i)=>[t+i*min,180,180,0,0,i<30?60:70]);
 assert.ok([...powerOceanSocTrend(rows,t+70*min).values()].every(m=>m==='0'));
 const gap=Array.from({length:90},(_,i)=>[t+i*min,180,180,0,0,90-Math.floor(i/4)]).filter(r=>r[0]<t+35*min||r[0]>t+50*min);
 const result=powerOceanSocTrend(gap,t+90*min);
 assert.equal(result.get(t+20*min),'2');assert.equal(result.has(t+42*min),false);assert.equal(result.get(t+70*min),'2');
});
test('Dec 23 owner evidence corrects only the confirmed interval and preserves generator minutes',()=>{
 const p=emptyActual();
 p.locations.home={days:{'2026-12-22':'1'.repeat(1440),'2026-12-23':'2'.repeat(1440)},withdrawn:{'2026-12-22':'1'.repeat(1440)}};
 p.locations.home.days['2026-12-23']=p.locations.home.days['2026-12-23'].slice(0,500)+'3'+p.locations.home.days['2026-12-23'].slice(501);
 const now=Date.parse('2026-12-23T12:31Z'),fixed=recoverHomeDec23Bot(p,now);
 assert.equal(fixed.locations.home.days['2026-12-22'].slice(1263),'5'.repeat(177));
 assert.equal(fixed.locations.home.days['2026-12-23'][500],'3');
 assert.equal(fixed.locations.home.days['2026-12-23'].slice(501,710),'5'.repeat(209));
 assert.equal(fixed.locations.home.days['2026-12-23'].slice(710,745),'4'.repeat(35));
 assert.equal(fixed.locations.home.days['2026-12-23'][745],'2');
 assert.equal(fixed.locations.home.withdrawn['2026-12-22'].slice(1263),'0'.repeat(177));
 assert.equal(recoverHomeDec23Bot(fixed,now),fixed);
});

test('Dacha router tolerates a silent cycle only within original TTL and without newer evidence',async t=>{
 const key='dacha:d2',now=Date.now(),stamp=ms=>new Date(now-ms).toISOString();
 const original={source:'private-mqtt',updatedAt:stamp(180000),socPercent:80,inputW:0,outputW:0};
 let mqtt;
 t.mock.method(globalThis,'fetch',async()=>Response.json(mqtt));
 async function cycle(row,devices={},lastKnown={}){
  mqtt={version:1,mode:'private-mqtt',emittedAt:stamp(1000),devices,lastKnown};
  const map=new Map([['state',{frame:{devices:{[key]:row,'dacha:d3p':original},mqttEnabled:true},nextAt:0,officialNextAt:now+60000}]]);
  return new TelemetryGate({storage:{get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)}},{PRIVATE_MQTT_TOKEN:'x'.repeat(40)}).current();
 }
 const first=await cycle(original);
 assert.deepEqual(first.frame.devices[key],{...original,operation:'holding',retained:true});
 assert.equal(first.frame.devices['dacha:d3p'],undefined);
 assert.equal(first.problem,'incomplete_telemetry');
 assert.equal((await cycle(first.frame.devices[key])).frame.devices[key].updatedAt,original.updatedAt);
 for(const row of [{...original,updatedAt:stamp(240001)},{...original,source:'official-api'},
   {...original,estimated:true},{...original,inputW:null},{...original,updatedAt:stamp(-60000)}])
  assert.equal((await cycle(row)).frame.devices[key],undefined);
 assert.equal((await cycle(original,{}, {[key]:{updatedAt:stamp(1000),socPercent:81}})).frame.devices[key],undefined);
 assert.equal((await cycle(original,{[key]:{updatedAt:stamp(1000),outputW:50}})).frame.devices[key],undefined);
 const fresh=await cycle(original,{[key]:{...original,updatedAt:stamp(1000),outputW:50}});
 assert.equal(fresh.frame.devices[key].outputW,50);assert.equal(fresh.frame.devices[key].retained,undefined);
});

test('Home recharged plateau is supply only with continuous evidence and not active charging',()=>{
 const t=Date.parse('2026-12-25T00:00Z'),m=60000,now=t+180*m;
 const rows=Array.from({length:180},(_,i)=>[t+i*m,0,180,0,-180,Math.min(100,70+Math.floor(i/2))]);
 const read=data=>powerOceanSocTrend(data,now).get(t+135*m);
 assert.equal(read(rows),'1');
 const r=classifyPowerOceanSamples(rows,now)[135];
 assert.equal(r.state,'holding');assert.equal(r.mode,'1');
 assert.equal(inferSupply('home:po',{poPowerStuck:true,poEvidenceVersion:1,poEvidenceReason:r.reason,operation:r.state}),'1');
 assert.equal(replayPowerOcean(emptyActual(),rows,now).locations.home.days['2026-12-25'][135],'1');
 assert.equal(read(rows.slice(80)),'0');
 assert.equal(read(rows.filter((_,i)=>i<96||i>115)),'0');
 assert.equal(read(rows.map((r,i)=>i>95?[...r.slice(0,5),null]:r)),'0');
 assert.equal(read(rows.map((r,i)=>i>95?[...r.slice(0,3),80,...r.slice(4)]:r)),'0');
 const discharge=rows.map((r,i)=>i>=140?[...r.slice(0,5),100-Math.floor((i-140)/2)]:r);
 assert.notEqual(read(discharge),'1');
 assert.equal(powerOceanSocTrend(discharge,now).get(t+170*m),'2');
});

test('Dec 24 building confirmations have exact Kyiv edges, preserve exclusions and stop at capture',async()=>{
 const {recoverHomeDec24Bot}=await import('./actual.mjs');
 const p=emptyActual(),now=Date.parse('2026-12-24T07:31Z');
 const a='2026-12-23',b='2026-12-24';
 p.locations.home={days:{[a]:'0'.repeat(1440),[b]:'3'+'0'.repeat(1439)},withdrawn:{[b]:'1'.repeat(1440)}};
 assert.equal(recoverHomeDec24Bot(p,now-1),p);
 const next=recoverHomeDec24Bot(p,now),h=next.locations.home;
 assert.equal(h.days[a].slice(744),'0'+'4'.repeat(525)+'5'.repeat(107)+'4'.repeat(63));
 assert.equal(h.days[b].slice(0,452),'3'+'4'.repeat(129)+'5'.repeat(115)+'4'.repeat(116)+'5'.repeat(90)+'0');
 assert.equal(h.withdrawn[b].slice(1,452),'0'.repeat(450)+'1');
 assert.equal(recoverHomeDec24Bot(next,now),next);
 assert.equal(next.locations.dacha,p.locations.dacha);
});

test('Home short trend requires two changes, rejects PV and does not extrapolate',()=>{
 const t=Date.parse('2026-12-25T00:00Z'),m=60000;
 function run(levels,pv=-1){
  const rows=levels.map((v,i)=>[t+i*5*m,0,180,i===pv?85:0,-180,v]);
  const contact=Array.from({length:15},(_,i)=>[t+i*m,0,180,0,-180,null]);
  return powerOceanSocTrend([...rows,...contact],t+15*m);
 }
 assert.equal(run([80,82,83]).get(t+5*m),'1');
 assert.equal(run([80,78,77]).get(t+5*m),'2');
 assert.equal(run([80,78,77]).get(t+12*m),'0');
 for(const p of [run([80,82,82]),run([80,82,81]),run([80,82,83],1)])
  assert.equal(p.get(t+5*m),'0');
});

test('Home plateau cannot restart after a loss of contact or a new low battery reading',()=>{
 const t=Date.parse('2026-12-25T00:00Z'),m=60000,now=t+210*m;
 const rows=Array.from({length:210},(_,i)=>[t+i*m,0,180,0,-180,Math.min(100,70+Math.floor(i/2))]);
 const sampled=rows.filter((_,i)=>i<=100||i>=110);
 assert.equal(powerOceanSocTrend(sampled,now).get(t+140*m),'0');
 const low=rows.map((r,i)=>i>=100?[...r.slice(0,5),93]:r);
 assert.notEqual(powerOceanSocTrend(low,now).get(t+140*m),'1');
});

test('Home snapshot uses the same measured load as replay during backup at full charge',async()=>{
 const t=Date.now()-30000,key='home:po',updatedAt=new Date(t).toISOString();
 const raw={updatedAt,socPercent:100,gridW:1,solarW:0,batteryW:-169,homeW:170};
 const privateFrame={devices:{[key]:raw}};
 const map=new Map(),gate=new TelemetryGate({storage:{get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)}},{});
 const state={frame:mergeSources(privateFrame,null,t),privateFrame,nextAt:Date.now()+120000,transportVersion:2};
 map.set('state',state);
 const snapshot=async()=>(await (await gate.fetch(new Request('https://internal/snapshot'))).json()).devices[key];
 assert.equal(inferSupply(key,raw),'2');
 assert.equal((await snapshot()).supplyMode,'2');
 for(const patch of [{updatedAt:new Date(t-1).toISOString()},{homeW:171},{retained:true},{estimated:true},{socOnly:true},{source:'official-api'}]){
  privateFrame.devices[key]={...raw,...patch};
  assert.equal((await snapshot()).supplyMode,'0');
 }
});
test('frozen Home full SOC cannot show ongoing charge or restore a stale direction',()=>{
 const t=Date.parse('2026-12-26T12:00Z');
 const rows=[0,2,4,6,8].map(m=>[t+m*60000,200,100,0,100,100]);
 for(const [mode,state] of [['1','holding'],['0','holding'],['2','discharging']]){
  const trend=new Map(rows.map(([at])=>[at,mode]));
  const result=classifyPowerOceanSamples(rows,t+600000,trend);
  assert.ok(result.length===5&&result.every((x,i)=>x.frozen&&x.state===(mode==='0'&&i<2?'unknown':state)));
 }
});

test('Dec 28 owner correction, depletion through silence and fresh recharge',async()=>{
 const {trackEmptyStations}=await import('./actual.mjs');
 const now=Date.parse('2026-12-28T16:34Z'),day='2026-12-28';
 const frame={devices:{'dacha:dp3':{}},lastKnown:{
  'home:po':{socPercent:1,updatedAt:day+'T14:25Z'},
  'solovky:d2':{socPercent:0,updatedAt:day+'T13:19Z'}}};
 const p=emptyActual();
 p.locations.solovky={days:{[day]:'1'.repeat(1440)}};
 const active=trackEmptyStations(p,frame,now);
 const out=publicActual(active,now).locations;
 for(const k of ['home','solovky']){
  assert.match(out[k].days[day].slice(270,994),/^[25]+$/);
  assert.ok(out[k].emptySince);
 }
 assert.equal(out.dacha.days[day].slice(812,874),'0'+'3'.repeat(60)+'0');
 assert.equal(p.locations.solovky.days[day][270],'1');
 const charge={updatedAt:new Date(now).toISOString(),inputW:200,outputW:0,operation:'charging',socPercent:0};
 const next=trackEmptyStations(active,{devices:{'home:po':{...charge,gridW:200},'solovky:d2':charge}},now);
 for(const k of ['home','solovky'])assert.equal(next.locations[k].emptySince,null);
 assert.equal(trackEmptyStations(next,frame,now+60000),next);
});
test('average uses elapsed sample time and resets on generator',async()=>{
 const {dischargeWindows,meanDischarge}=await import('./actual.mjs');
 const key='dacha:dp3',step=600000;
 let p=emptyActual();
 for(let i=0;i<=42;i++){
  p=dischargeWindows(p,{devices:{[key]:{operation:'discharging',socPercent:100-i,updatedAt:new Date(i*step).toISOString()}}},i*step);
  if(i===36)assert.deepEqual(meanDischarge(p,i*step),{});
 }
 assert.equal(meanDischarge(p,42*step)[key],6);
 assert.deepEqual(meanDischarge(dischargeWindows({...p,generatorSince:42*step},{},42*step),42*step),{});
});

test('withdraw only the Dec 28 Dacha test minute without editing raw observations',()=>{
 const day='2026-12-28',now=Date.parse('2026-12-29T08:10Z');
 const p=emptyActual(),line='0'.repeat(1137)+'333'+'0'.repeat(300);
 p.locations.dacha={days:{[day]:line}};
 const out=publicActual(p,now).locations.dacha.days[day];
 assert.equal(out.slice(1137,1140),'303');
 assert.equal(out.slice(813,873),'3'.repeat(60));
 assert.equal(p.locations.dacha.days[day],line);
 p.locations.dacha.days[day]=line.replace('333','323');
 assert.equal(publicActual(p,now).locations.dacha.days[day].slice(1137,1140),'323');
});

test('completed discharge averages freeze at depletion only and clear on return',async()=>{
 const {dischargeWindows,meanDischarge}=await import('./actual.mjs');
 const at=8*3600000,now=at+3600000;
 for(const [key,last] of [['home:po',1],['solovky:d2',0]]){
  const location=key.split(':')[0],w={start:0,initial:80+last,last,at};
  const p={...emptyActual(),dischargeWindows:{[key]:w,'solovky:r2':w}};
  assert.deepEqual(meanDischarge(p,now),{});
  p.locations[location]={emptySince:at};
  assert.deepEqual(meanDischarge(p,now),{[key]:10});
  const repeat=dischargeWindows(p,{devices:{[key]:{updatedAt:new Date(now).toISOString(),socPercent:last}}},now);
  assert.equal(meanDischarge(repeat,now)[key],10);
  const back=dischargeWindows(repeat,{devices:{[key]:{updatedAt:new Date(now+1).toISOString(),socPercent:last,inputW:100,outputW:0,gridW:100,operation:'charging'}}},now+1);
  assert.equal(back.dischargeWindows[key],undefined);
  if(location==='solovky')assert.equal(back.dischargeWindows['solovky:r2'],undefined);
 }
});

test('Home reserve requires outage evidence and a stop, then releases on grid or further discharge',async()=>{
 const {trackEmptyStations}=await import('./actual.mjs');
 const t=Date.parse('2026-12-29T00:00Z'),minute=60000,key='home:po';
 const p=emptyActual();
 p.locations.home={days:{'2026-12-28':'0'.repeat(1438)+'22'}};
 const sample=(a,extra={})=>({devices:{[key]:{updatedAt:new Date(a).toISOString(),socPercent:10,
  operation:'holding',batteryW:0,gridW:0,solarW:0,...extra}}});
 assert.equal(trackEmptyStations(emptyActual(),sample(t),t).locations.home,undefined);
 for(const extra of [{batteryW:-100},{gridW:70},{poPowerStuck:true},{socPercent:11},{operation:'discharging'},{solarW:200},{socUpdatedAt:new Date(t-600000).toISOString()}])
  assert.equal(trackEmptyStations(p,sample(t,extra),t),p);
 const stopped=trackEmptyStations(p,sample(t),t);
 assert.equal(stopped.locations.home.emptySince,t);
 assert.equal(trackEmptyStations(stopped,sample(t+minute),t+minute),stopped);
 const report=publicActual(stopped,t+6*minute).locations.home;
 assert.equal(report.atReserve,true);
 assert.equal(report.days['2026-12-29'].slice(0,7),'2222220');
 assert.equal(publicActual(stopped,t+6*minute,9).locations.home.atReserve,undefined);
 for(const extra of [{gridW:400},{socPercent:11},{socPercent:9,batteryW:-100},{batteryW:-70}]){
  const next=trackEmptyStations(stopped,sample(t+6*minute,extra),t+6*minute);
  assert.equal(next.locations.home.emptySince,null);
  assert.equal(next.locations.home.atReserve,false);
  assert.deepEqual(next.locations.home.emptyPeriods,[[t,t+6*minute]]);
 }
 const silent={devices:{},lastKnown:{[key]:{socPercent:10,updatedAt:new Date(t).toISOString(),discharging:true}}};
 assert.equal(trackEmptyStations(p,silent,t+6*minute),p);
 silent.devices['dacha:dp3']={updatedAt:new Date(t+6*minute).toISOString()};
 assert.equal(trackEmptyStations(p,silent,t+6*minute).locations.home.atReserve,true);
 p.locations.home.days['2026-12-29']='001'+'0'.repeat(1437);
 assert.equal(trackEmptyStations(p,silent,t+6*minute),p);
});
