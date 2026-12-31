/* Run: node --test tests/ecoflow-live.test.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const script = fs.readFileSync('site/ecoflow-live.js', 'utf8');
function fixture(storage=new Map()) {
  let time = Date.now();
  let config = { enabled: true,
    snapshotUrl: 'https://read-only.example.test/api/ecoflow/snapshot',
    streamUrl: 'https://read-only.example.test/api/ecoflow/events' };
  const socket = [], intervals = [], snapshotCalls = [], documentEvents = {};
  const timers=new Map();let timerSeq=0;
  let snapshotResponder = null;
  const FakeDate = class extends Date { static now() { return time; } };
  class FakeEvents {
    constructor(url, options) { this.url = url; this.options = options; this.handlers = {}; socket.push(this); }
    addEventListener(name, handler) { this.handlers[name] = handler; }
    close() {}
  }
  const window = {
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},
    location: { href: 'https://epicman1997.github.io/nashe-svitlo/', origin:'https://epicman1997.github.io' },
    document: { addEventListener(name,fn) { documentEvents[name] = fn; }, visibilityState: 'visible' }
  };
  const context = {
    window, Date: FakeDate, URL, EventSource: FakeEvents, console,
    setInterval(fn,ms) { intervals.push({fn,ms}); },
    setTimeout(fn,ms){
      const id=++timerSeq;
      if(ms<=700){time+=ms;queueMicrotask(fn);}
      else timers.set(id,{fn,due:time+ms});
      return id;
    },
    clearTimeout(id){timers.delete(id);},
    async fetch(url,options) {
      if (url === './ecoflow-live-config.json') return {
        ok: true, async json() { return config; }
      };
      snapshotCalls.push(url);
      if (snapshotResponder) return snapshotResponder(url,options);
      return { ok: true, async json() {
        return { version: 1, emittedAt: new Date(time).toISOString(), devices: {} };
      } };
    }
  };
  vm.runInNewContext(script, context);
  return {
    host: window, api: window.NasheSvitloEcoFlowLive,
    socket, now: () => time, advance: value => { time += value; },
    configure: value => { config = value; },
    intervals, snapshotCalls, document: window.document, documentEvents,
    poll(){const entry=[...timers.entries()].at(-1);if(!entry)return;const [id,timer]=entry;timers.delete(id);time=Math.max(time,timer.due);return timer.fn();},
    timerCount:()=>timers.size,
    setSnapshotResponder: fn => { snapshotResponder = fn; }
  };
}
test('disabled config never accepts live frames or exposes credentials', async () => {
  const f = fixture();
  f.configure({ enabled: false, snapshotUrl: '', streamUrl: '' });
  await f.api.start();
  assert.equal(f.api.summary().status, 'preview');
  assert.equal(f.api.acceptFrame({ version: 1, emittedAt: new Date(f.now()).toISOString(),
    devices: { 'dacha:dp3': { socPercent: 83 } } }), false);
  assert.equal(f.api.reading('dacha:dp3'), null);
  assert.equal(f.socket.length, 0);
});
test('live stream accepts valid zero values without swapping locations', async () => {
  const f = fixture();
  await f.api.start();
  assert.equal(f.socket.length, 1);
  assert.equal(f.socket[0].options.withCredentials, false);
  const at = new Date(f.now()).toISOString();
  const received = f.api.acceptFrame({ version: 1, emittedAt: at, devices: {
    'dacha:dp3': { socPercent: 0, inputW: 0, outputW: 1024, runtimeMinutes: 145, operation: 'discharging' },
    'home:po': { moduleSocPercent: [56, 57], inputW: 200, outputW: 451, operation: 'discharging' }
  } });
  assert.equal(received, true);
  assert.equal(f.api.reading('dacha:dp3').socPercent, 0);
  assert.equal(f.api.reading('dacha:dp3').runtimeMinutes, 145);
  assert.equal(f.api.reading('dacha:dp3').outputW, 1024);
  assert.equal(f.api.reading('home:po').moduleSocPercent.length, 2);
  assert.equal(f.api.reading('solovky:d2'), null);
  assert.equal(f.api.statusFor('home:po'), 'live');
});
test('unrecognised devices, invalid SOC and old frames cannot pollute data', async () => {
  const f = fixture();
  await f.api.start();
  const at = new Date(f.now()).toISOString();
  const frame = { version: 1, emittedAt: at, devices: {
    'dacha:dp3': { socPercent: 189, inputW: -5, outputW: null },
    'other:dp3': { socPercent: 50 }
  } };
  assert.equal(f.api.acceptFrame(frame), true);
  assert.equal(f.api.reading('dacha:dp3').socPercent, null);
  assert.equal(f.api.reading('dacha:dp3').inputW, null);
  assert.equal(f.api.reading('other:dp3'), null);
  f.advance(31000);
  assert.equal(f.api.reading('dacha:dp3'), null);
  assert.equal(f.api.statusFor('dacha:dp3'), 'stale');
  assert.equal(f.api.acceptFrame(frame), false);
});
test('empty or malformed frames never invent a charge', async () => {
  const f = fixture();
  await f.api.start();
  const at = new Date(f.now()).toISOString();
  assert.equal(f.api.acceptFrame({ version: 2, emittedAt: at, devices: {
    'dacha:dp3': { socPercent: 80 }
  } }), false);
  assert.equal(f.api.acceptFrame({ version: 1, emittedAt: at, devices: {
    'dacha:dp3': { socPercent: 80, updatedAt: 'yesterday' }
  } }), false);
  assert.equal(f.api.reading('dacha:dp3'), null);
});
test('no secret or serial number appears in the public device contract', async () => {
  const f = fixture();
  for (const key of f.api.deviceKeys) {
    assert.match(key, /^(dacha|home|solovky|naumenky|unassigned):[a-z0-9-]+$/);
  }
  assert.equal(f.api.deviceKeys.length, 13);
});

test('scheduled EcoFlow snapshot is never called live and expires after 25 min', async () => {
  const f = fixture();
  f.configure({ enabled: true, mode: 'published', snapshotUrl: './ecoflow-snapshot.json', streamUrl: '' });
  await f.api.start();
  assert.equal(f.socket.length, 0);
  f.advance(10 * 60000);
  const at = new Date(f.now() - 10 * 60000).toISOString();
  const read = f.api.acceptFrame({
    version: 1, mode: 'scheduled', emittedAt: at,
    availability: { 'dacha:d3p': 'unsupported', 'dacha:d2': 'unassigned' },
    unassigned: ['unassigned:delta2-1'],
    devices: {
      'dacha:dp3': { updatedAt: at, socPercent: 45, inputW: 0, outputW: 150 },
      'unassigned:delta2-1': { updatedAt: at, socPercent: 80, inputW: 90, outputW: 0 }
    }
  });
  assert.equal(read, true);
  assert.equal(f.api.summary().status, 'published');
  assert.equal(f.api.statusFor('dacha:dp3'), 'published');
  assert.equal(f.api.availabilityFor('dacha:d3p'), 'unsupported');
  assert.equal(f.api.reading('unassigned:delta2-1').socPercent, 80);
  assert.equal(f.api.reading('dacha:d2'), null);
  f.advance(16 * 60000);
  assert.equal(f.api.reading('dacha:dp3'), null);
  assert.equal(f.api.statusFor('dacha:dp3'), 'stale');
});

test('repeated published snapshot is idempotent but corrections remain accepted', async () => {
  const f=fixture();
  f.configure({enabled:true,mode:'published',snapshotUrl:'./ecoflow-snapshot.json',streamUrl:''});
  await f.api.start();
  let count=0;f.api.subscribe(()=>count++);
  f.advance(60000);
  const frame={version:1,emittedAt:new Date(f.now()).toISOString(),
    devices:{'dacha:dp3':{socPercent:42,inputW:0,outputW:200,operation:'discharging'}}};
  assert.equal(f.api.acceptFrame(frame),true);
  const prior=count;
  assert.equal(f.api.acceptFrame(frame),false);
  assert.equal(count,prior);
  const corrected={...frame,devices:{'dacha:dp3':{...frame.devices['dacha:dp3'],socPercent:41}}};
  assert.equal(f.api.acceptFrame(corrected),true);
  assert.equal(f.api.reading('dacha:dp3').socPercent,41);
});

test('edge 09 parallel published snapshot triggers share one HTTP request', async () => {
  const f=fixture();
  f.configure({enabled:true,mode:'published',snapshotUrl:'./ecoflow-snapshot.json',streamUrl:''});
  await f.api.start();
  const poll=f.poll;
  assert.ok(poll);
  assert.equal(f.snapshotCalls.length,1);
  let resolveSnapshot;
  f.setSnapshotResponder(()=>new Promise(resolve=>{resolveSnapshot=resolve;}));
  const first=poll(),second=f.documentEvents.visibilitychange();
  assert.equal(f.snapshotCalls.length,2,'only one in-flight HTTP call allowed');
  resolveSnapshot({ok:true,async json(){
    return {version:1,emittedAt:new Date(f.now()).toISOString(),
      devices:{'dacha:dp3':{socPercent:67,outputW:100,operation:'discharging'}}};
  }});
  await Promise.all([first,second]);
  assert.equal(f.api.reading('dacha:dp3').socPercent,67);
  assert.equal(f.snapshotCalls.length,2);
});

test('edge 10 hidden published PWA pauses polls and refreshes when visible',async()=>{
  const f=fixture();
  f.configure({enabled:true,mode:'published',snapshotUrl:'./ecoflow-snapshot.json',streamUrl:''});
  await f.api.start();
  const poll=f.poll;
  assert.ok(poll);
  const initial=f.snapshotCalls.length;
  f.document.visibilityState='hidden';
  await poll();
  assert.equal(f.snapshotCalls.length,initial);
  f.advance(60000);
  f.document.visibilityState='visible';
  f.documentEvents.visibilitychange();
  await new Promise(setImmediate);
  assert.equal(f.snapshotCalls.length,initial+1);
  assert.equal(f.api.summary().mode,'published');
});

test('published mode schedules a full 20 second countdown after result with a fresh cache key',async()=>{
  const f=fixture();
  f.configure({enabled:true,mode:'published',snapshotUrl:'./ecoflow-snapshot.json',streamUrl:''});
  await f.api.start();
  const poll=f.poll;
  assert.ok(poll,'fast published polling');
  const initial=f.snapshotCalls[0];
  await poll();
  assert.equal(f.snapshotCalls.length,2);
  assert.notEqual(f.snapshotCalls[1],initial);
  await poll();
  assert.equal(f.snapshotCalls.length,3);
  assert.notEqual(f.snapshotCalls[2],f.snapshotCalls[1]);
  assert.equal(f.socket.length,0);
});

test('private API quota interruptions have explicit sanitized availability states',async()=>{
  const f=fixture();
  f.configure({enabled:true,mode:'published',snapshotUrl:'./ecoflow-snapshot.json',streamUrl:''});
  await f.api.start();
  const accepted=f.api.acceptFrame({
    version:1,emittedAt:new Date(f.now()).toISOString(),
    devices:{'dacha:dp3':{socPercent:64,inputW:0,outputW:200,operation:'discharging'}},
    availability:{
      'dacha:dp3':'readable','dacha:d2':'rate_limited',
      'solovky:d2':'not_listed','naumenky:d2':'api_error',
      'dacha:d3p':'unsupported','home:po':'unsupported',
      'dacha:r3pw':'invalid_data'
    },unassigned:[]
  });
  assert.equal(accepted,true);
  for(const [key,reason] of Object.entries({
    'dacha:d2':'rate_limited','solovky:d2':'not_listed',
    'naumenky:d2':'api_error','dacha:d3p':'unsupported',
    'dacha:r3pw':'invalid_data'}))
    assert.equal(f.api.availabilityFor(key),reason);
  assert.equal(f.api.reading('dacha:d2'),null);
  assert.equal(f.api.reading('dacha:dp3').socPercent,64);
});

test('worker mode prefers fresh primary per station and uses scheduled fallback independently', async()=>{
 const f=fixture();
 const url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 let primary=true;
 const frame=(mode,devices,age=0)=>({version:1,mode,emittedAt:new Date(f.now()-age).toISOString(),devices,
   availability:Object.fromEntries(Object.keys(devices).map(k=>[k,'readable'])),connection:'ok'});
 f.setSnapshotResponder(async u=>u===url?{ok:primary,json:async()=>frame('worker-poll',{'dacha:dp3':{socPercent:55,inputW:0,outputW:200}})}:
  {ok:true,json:async()=>frame('scheduled',{'dacha:dp3':{socPercent:50},'dacha:d2':{socPercent:80}},60000)});
 await f.api.start();
 assert.equal(f.api.statusFor('dacha:dp3'),'live');
 assert.equal(f.api.reading('dacha:dp3').socPercent,55);
 assert.equal(f.api.statusFor('dacha:d2'),'published');
 assert.equal(f.api.reading('dacha:d2').socPercent,80);
 assert.equal(f.socket.length,0);
 primary=false;f.advance(151000);
 await f.poll();
 assert.equal(f.api.statusFor('dacha:dp3'),'published');
 assert.equal(f.api.reading('dacha:dp3').socPercent,50);
 primary=true;f.advance(60000);
 await f.poll();
 assert.equal(f.api.statusFor('dacha:dp3'),'live');
 assert.equal(f.api.reading('dacha:dp3').socPercent,55);
 f.document.visibilityState='hidden';
 const count=f.snapshotCalls.length;
 await f.poll();
 assert.equal(f.snapshotCalls.length,count);
});
test('worker mode rejects unexpected gateway host',async()=>{
 const f=fixture();
 f.configure({enabled:true,mode:'worker',snapshotUrl:'https://other.test/snapshot',fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 await f.api.start();
 assert.equal(f.api.summary().status,'error');
 assert.equal(f.snapshotCalls.length,0);
});

test('poll timing is the actual browser check interval, not a claimed upstream refresh',async()=>{
 const f=fixture();f.configure({enabled:true,mode:'published',snapshotUrl:'./ecoflow-snapshot.json',streamUrl:''});
 await f.api.start();
 assert.equal(f.api.summary().nextCheckMs,f.now()+22200);
 const poll=f.poll;
 f.advance(20000);
 let resolve;f.setSnapshotResponder(()=>new Promise(r=>{resolve=r;}));
 const pending=poll();assert.equal(f.api.summary().checking,true);assert.equal(f.api.summary().nextCheckMs,null);
 resolve({ok:true,json:async()=>({version:1,emittedAt:new Date(f.now()).toISOString(),devices:{}})});
 await pending;assert.equal(f.api.summary().checking,false);
 assert.equal(f.api.summary().nextCheckMs,f.api.summary().resultUntilMs+20000);
 assert.equal(f.api.summary().nextCheckMs,f.now()+22200);
});

test('poll subscribers see start and end even for unchanged fast snapshot',async()=>{
 const f=fixture();f.configure({enabled:true,mode:'published',snapshotUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const raw={version:1,emittedAt:new Date(f.now()).toISOString(),devices:{'dacha:dp3':{socPercent:50}}};
 f.setSnapshotResponder(async()=>({ok:true,json:async()=>raw}));
 await f.api.start();
 let changes=0;const events=[];
 f.api.subscribe(()=>changes++);
 f.api.subscribePoll(()=>{const info=f.api.summary();events.push([info.checking,info.checkResult]);});
 f.advance(20000);
 await f.poll();
 assert.deepEqual(events,[[true,null],[false,'ok']]);
 assert.equal(changes,0);
 assert.equal(f.api.summary().checkStartedMs,f.now()-700);
 assert.equal(f.api.summary().checkFinishedMs,f.now());
 assert.equal(f.timerCount(),1);
});

test('worker frame accepts new MQTT stations and keeps partial watts missing',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 f.setSnapshotResponder(async u=>u===url?{ok:true,json:async()=>({version:1,mode:'worker-poll',mqttEnabled:true,emittedAt:new Date(f.now()).toISOString(),connection:'ok',devices:{'dacha:d3p':{socPercent:77,inputW:0,outputW:0,source:'private-mqtt'},'solovky:r2':{socPercent:80,source:'private-mqtt'}},availability:{'dacha:d3p':'readable','solovky:r2':'readable'}})}:{ok:false});
 await f.api.start();
 assert.equal(f.api.summary().mqttEnabled,true);
 assert.equal(f.api.reading('dacha:d3p').socPercent,77);
 assert.equal(f.api.reading('solovky:r2').inputW,null);
});

test('MQTT browser summary exposes scheduled collection timestamp',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const next=f.now()+100000;
 f.setSnapshotResponder(async u=>u===url?{ok:true,json:async()=>({version:1,mode:'worker-poll',mqttEnabled:true,nextCollectionAt:new Date(next).toISOString(),emittedAt:new Date(f.now()).toISOString(),connection:'ok',devices:{'home:po':{socPercent:61,batteryW:-365,source:'private-mqtt'}},availability:{'home:po':'readable'}})}:{ok:false});
 await f.api.start();assert.equal(f.api.summary().nextCollectionMs,next);assert.equal(f.api.reading('home:po').batteryW,-365);
});

test('MQTT metadata survives an omitted schedule, new collection resets countdown',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 let at=f.now(),due=at+100000;
 f.setSnapshotResponder(async u=>u===url?{ok:true,json:async()=>({version:1,mode:'worker-poll',mqttEnabled:true,mqttCollectionAt:new Date(at).toISOString(),...(due?{nextCollectionAt:new Date(due).toISOString()}:{}),emittedAt:new Date(f.now()).toISOString(),connection:'ok',devices:{'home:po':{socPercent:61,source:'private-mqtt'}},availability:{'home:po':'readable'}})}:{ok:false});
 await f.api.start();const original=f.api.summary().nextCollectionMs;due=null;await f.poll();assert.equal(f.api.summary().nextCollectionMs,original);
 at=f.now();due=at+120000;await f.poll();assert.equal(f.api.summary().nextCollectionMs,due);assert.ok(Number.isFinite(f.api.summary().collectionChangedMs));
 assert.equal(f.api.summary().nextCollectionEstimated,false);
 // A genuinely new collection may arrive without schedule metadata.
 const f2=fixture();f2.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 let last=f2.now(),explicit=null;
 f2.setSnapshotResponder(async u=>u===url?{ok:true,json:async()=>({version:1,mode:'worker-poll',mqttEnabled:true,mqttCollectionAt:new Date(last).toISOString(),...(explicit?{nextCollectionAt:new Date(explicit).toISOString()}:{}),emittedAt:new Date(f2.now()).toISOString(),connection:'ok',devices:{'home:po':{socPercent:61,source:'private-mqtt'}},availability:{'home:po':'readable'}})}:{ok:false});
 await f2.api.start();const expected=last+120000;
 assert.equal(f2.api.summary().nextCollectionMs,expected);assert.equal(f2.api.summary().nextCollectionEstimated,true);
 await f2.poll();assert.equal(f2.api.summary().nextCollectionMs,expected);
 explicit=last+100000;await f2.poll();assert.equal(f2.api.summary().nextCollectionMs,explicit);assert.equal(f2.api.summary().nextCollectionEstimated,false);
});

test('a hanging response times out even without AbortSignal.timeout and schedules the next check',async()=>{
 const f=fixture();f.configure({enabled:true,mode:'published',snapshotUrl:'./ecoflow-snapshot.json',streamUrl:''});
 f.setSnapshotResponder(()=>new Promise(()=>{}));
 const starting=f.api.start();
 for(let i=0;i<10&&!f.api.summary().checking;i++)await Promise.resolve();
 assert.equal(f.api.summary().checking,true);
 await f.poll();await starting;
 assert.equal(f.api.summary().checking,false);assert.equal(f.api.summary().checkResult,'failed');
 assert.ok(f.api.summary().nextCheckMs>f.now());assert.equal(f.timerCount(),1);
});

test('navigation fetches missing location readings and shares a single in-flight check',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const frame=devices=>({version:1,mode:'worker-poll',mqttEnabled:true,emittedAt:new Date(f.now()).toISOString(),connection:'ok',devices,availability:Object.fromEntries(Object.keys(devices).map(k=>[k,'readable']))});
 const base=Object.fromEntries(['dacha:dp3','dacha:d2','solovky:d2','naumenky:d2'].map(k=>[k,{socPercent:80,source:'private-mqtt'}]));
 f.setSnapshotResponder(async()=>({ok:true,json:async()=>frame(base)}));
 await f.api.start();
 assert.equal(f.api.reading('home:po'),null);
 f.advance(2500);
 let resolve;
 f.setSnapshotResponder(()=>new Promise(r=>{resolve=r;}));
 const count=f.snapshotCalls.length;
 const first=f.api.refreshForLocation(['home:po']);
 const second=f.api.refreshForLocation(['dacha:dp3']);
 assert.equal(first,second);assert.equal(f.snapshotCalls.length,count+1);
 resolve({ok:true,json:async()=>frame({...base,'home:po':{socPercent:61,inputW:0,outputW:365,batteryW:-365,source:'private-mqtt'}})});
 await first;
 assert.equal(f.api.reading('home:po').socPercent,61);
 assert.equal(f.api.reading('home:po').batteryW,-365);
 assert.equal(f.api.refreshForLocation(['home:po']),undefined);
 assert.equal(f.snapshotCalls.length,count+1);assert.equal(f.timerCount(),1);
 f.document.visibilityState='hidden';f.advance(10000);assert.equal(f.api.refreshForLocation(['home:po']),undefined);
});

test('server history is available after opening a fresh browser and is not live telemetry',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const stamp=new Date(f.now()-300000).toISOString();
 f.setSnapshotResponder(async u=>({ok:true,json:async()=>u===url?{version:1,mode:'worker-poll',mqttEnabled:true,emittedAt:new Date(f.now()).toISOString(),connection:'ok',devices:{'dacha:dp3':{socPercent:60}},lastKnown:{'dacha:r3pw':{socPercent:4,updatedAt:stamp,discharging:true}}}:{version:1,mode:'scheduled',emittedAt:stamp,connection:'ok',devices:{}}}));
 await f.api.start();
 assert.equal(f.api.lastKnownFor('dacha:r3pw').soc,4);
 assert.equal(f.api.lastKnownFor('dacha:r3pw').draining,true);
 assert.equal(f.api.reading('dacha:r3pw'),null);
 assert.notEqual(f.api.statusFor('dacha:r3pw'),'live');
});

test('explicit provider charging duration is normalized independently of discharge time',async()=>{
 const f=fixture();await f.api.start();
 const at=new Date(f.now()).toISOString();
 f.api.acceptFrame({version:1,emittedAt:at,devices:{'dacha:dp3':{socPercent:40,chargeMinutes:218,runtimeMinutes:400},'dacha:r3pw':{socPercent:60,chargeMinutes:5939},'dacha:d3p':{socPercent:80,chargeMinutes:0}}});
 assert.equal(f.api.reading('dacha:dp3').chargeMinutes,218);
 assert.equal(f.api.reading('dacha:dp3').runtimeMinutes,400);
 assert.equal(f.api.reading('dacha:r3pw').chargeMinutes,null);
 assert.equal(f.api.reading('dacha:d3p').chargeMinutes,null);
});

test('PowerOcean cached reading is separate from live, survives reload and expires after 24 hours',async()=>{
 const storage=new Map(),f=fixture(storage),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 const config={enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''};
 const stamp=new Date(f.now()-1000).toISOString();
 const sample={socPercent:61,inputW:0,outputW:365,batteryW:-365,updatedAt:stamp,source:'private-mqtt'};
 const frame=(now,devices,extra={})=>({version:1,mode:'worker-poll',mqttEnabled:true,emittedAt:new Date(now).toISOString(),connection:'ok',devices,...extra});
 f.configure(config);f.setSnapshotResponder(async u=>({ok:true,json:async()=>u===url?frame(f.now(),{'home:po':sample}):{version:1,mode:'scheduled',emittedAt:stamp,devices:{}}}));
 await f.api.start();assert.equal(f.api.reading('home:po').socPercent,61);
 f.advance(300000);f.api.acceptFrame(frame(f.now(),{}));
 assert.equal(f.api.reading('home:po'),null);assert.notEqual(f.api.statusFor('home:po'),'live');
 assert.equal(f.api.cachedPowerOcean().socPercent,61);assert.equal(f.api.cachedPowerOcean().batteryW,-365);
 const g=fixture(storage);g.configure(config);g.advance(300000);
 g.setSnapshotResponder(async u=>({ok:true,json:async()=>u===url?frame(g.now(),{},{connection:'unavailable'}):{version:1,mode:'scheduled',emittedAt:stamp,devices:{}}}));
 await g.api.start();assert.equal(g.api.reading('home:po'),null);
 assert.equal(g.api.cachedPowerOcean().updatedMs,Date.parse(stamp));
 g.advance(86400000);assert.equal(g.api.cachedPowerOcean(),null);
});
test('new browser can recover server PowerOcean history even from unavailable snapshot',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const stamp=new Date(f.now()-900000).toISOString();
 f.setSnapshotResponder(async u=>({ok:true,json:async()=>u===url?{version:1,mode:'worker-poll',mqttEnabled:true,connection:'unavailable',emittedAt:new Date(f.now()).toISOString(),devices:{},cachedPowerOcean:{socPercent:57,updatedAt:stamp}}:{version:1,mode:'scheduled',emittedAt:stamp,devices:{}}}));
 await f.api.start();assert.equal(f.api.cachedPowerOcean().socPercent,57);
 assert.equal(f.api.cachedPowerOcean().updatedMs,Date.parse(stamp));assert.equal(f.api.reading('home:po'),null);
 assert.notEqual(f.api.statusFor('home:po'),'live');assert.equal(f.api.cachedPowerOcean().inputW,null);
});

test('worker grace is bounded by original sample timestamp and never marks stale telemetry live',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const at=new Date(f.now()).toISOString();
 const sample={socPercent:73,inputW:150,outputW:0,chargeMinutes:36,source:'private-mqtt',updatedAt:at};
 const frame=(devices,extra={})=>({version:1,mode:'worker-poll',mqttEnabled:true,connection:'ok',emittedAt:new Date(f.now()).toISOString(),devices,...extra});
 f.setSnapshotResponder(async u=>({ok:true,json:async()=>u===url?frame({'dacha:r3pw':sample}):{version:1,mode:'scheduled',emittedAt:at,devices:{}}}));
 await f.api.start();
 assert.equal(f.api.graceReading('dacha:r3pw'),null);
 f.advance(240000);f.api.acceptFrame(frame({}));
 assert.equal(f.api.reading('dacha:r3pw'),null);
 assert.equal(f.api.statusFor('dacha:r3pw'),'stale');
 assert.equal(f.api.graceReading('dacha:r3pw').socPercent,73);
 assert.equal(f.api.graceReading('dacha:r3pw').updatedMs,Date.parse(at));
 assert.equal(f.api.graceReading('dacha:d3p'),null);
 f.advance(5000);
 f.api.acceptFrame(frame({'dacha:r3pw':{...sample,socPercent:74,updatedAt:new Date(f.now()).toISOString()}}));
 assert.equal(f.api.reading('dacha:r3pw').socPercent,74);
 assert.equal(f.api.graceReading('dacha:r3pw'),null);
 f.advance(241000);f.api.acceptFrame(frame({}));
 assert.equal(f.api.graceReading('dacha:r3pw').socPercent,74);
 f.advance(118000);f.api.acceptFrame(frame({}));
 assert.equal(f.api.graceReading('dacha:r3pw').socPercent,74);
 let notifications=0;f.api.subscribe(()=>notifications++);
 f.advance(2000);f.intervals[0].fn();
 assert.equal(f.api.graceReading('dacha:r3pw'),null);
 assert.equal(f.api.statusFor('dacha:r3pw'),'stale');
 assert.ok(notifications>0);
});
test('official grace does not use older fallback or estimated samples and does not change freshness',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const at=new Date(f.now()).toISOString();
 const frame=(devices,extra={})=>({version:1,mode:'worker-poll',mqttEnabled:true,connection:'ok',emittedAt:new Date(f.now()).toISOString(),devices,...extra});
 const real={socPercent:55,inputW:0,outputW:200,updatedAt:at,source:'official-api'};
 f.setSnapshotResponder(async u=>({ok:true,json:async()=>u===url?frame({'dacha:dp3':real,'dacha:d2':{...real,estimated:true}}):{version:1,mode:'scheduled',emittedAt:at,devices:{}}}));
 await f.api.start();f.advance(151000);
 f.api.acceptFrame(frame({}));
 assert.equal(f.api.reading('dacha:dp3'),null);assert.equal(f.api.graceReading('dacha:dp3').socPercent,55);
 assert.equal(f.api.graceReading('dacha:d2'),null);
 f.api.acceptFrame(frame({},{lastKnown:{'dacha:dp3':{socPercent:52,discharging:true,updatedAt:new Date(f.now()).toISOString()}}}));
 assert.equal(f.api.graceReading('dacha:dp3'),null);
});

test('PowerOcean expires charge on its own clock without dropping newer power or caching mixed watts',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const power=new Date(f.now()-215000).toISOString(),soc=new Date(f.now()-235000).toISOString();
 const po={socPercent:61,socUpdatedAt:soc,updatedAt:power,batteryW:-360,source:'private-mqtt'};
 const frame={version:1,mode:'worker-poll',connection:'ok',emittedAt:new Date(f.now()).toISOString(),devices:{'home:po':po}};
 f.setSnapshotResponder(async u=>u===url?{ok:true,json:async()=>frame}:{ok:false});
 await f.api.start();
 assert.equal(f.api.reading('home:po').socPercent,61);
 assert.equal(f.api.cachedPowerOcean().updatedMs,Date.parse(soc));
 assert.equal(f.api.cachedPowerOcean().batteryW,null);
 f.advance(6000);
 assert.equal(f.api.reading('home:po').socPercent,null);
 assert.equal(f.api.reading('home:po').batteryW,-360);
 f.api.acceptFrame({...frame,devices:{'home:po':{...po,socUpdatedAt:'invalid',socPercent:90}}});
 assert.equal(f.api.cachedPowerOcean().socPercent,61);
 assert.equal(f.api.reading('home:po').socPercent,null);
});

test('an estimated RIVER 2 sample does not displace measured watts',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const at=new Date(f.now()).toISOString();
 const frame=sample=>({version:1,mode:'worker-poll',mqttEnabled:true,connection:'ok',emittedAt:at,devices:{'solovky:r2':sample}});
 const sample={socPercent:65,updatedAt:at,inputW:20,outputW:0,source:'private-mqtt'};
 f.setSnapshotResponder(async u=>u===url?{ok:true,json:async()=>frame(sample)}:{ok:false});
 await f.api.start();
 f.api.acceptFrame(frame({...sample,inputW:100,estimated:true}));
 assert.equal(f.api.reading('solovky:r2').inputW,20);
});

async function independentClockFixture(makeDevices,extras={}){
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const base=f.now(),at=s=>new Date(base-s*1000).toISOString();
 const frame={version:1,mode:'worker-poll',mqttEnabled:true,connection:'ok',emittedAt:at(0),devices:makeDevices(at),...extras};
 f.setSnapshotResponder(async u=>u===url?{ok:true,json:async()=>frame}:{ok:false});
 await f.api.start();
 return {f,frame,at};
}
test('RIVER 2 falls back to the independent SOC after old watts expire, then expires that SOC too',async()=>{
 const key='solovky:r2';
 const {f,at}=await independentClockFixture(at=>({[key]:{
  updatedAt:at(239),source:'private-mqtt',inputW:0,outputW:25,socPercent:80,retained:true,runtimeMinutes:500,
  socObservation:{updatedAt:at(100),socPercent:79,inputW:999,outputW:123,runtimeMinutes:99}}}));
 assert.equal(f.api.reading(key).outputW,25);
 f.advance(2000);
 const charge=f.api.reading(key);
 assert.equal(charge.updatedMs,Date.parse(at(100)));assert.equal(charge.socPercent,79);
 for(const k of ['inputW','outputW','runtimeMinutes'])assert.equal(charge[k],null);
 assert.equal(charge.operation,'unknown');assert.equal(f.api.statusFor(key),'live');
 f.advance(139000);assert.equal(f.api.reading(key),null);
});
test('RIVER 2 never promotes estimated or future SOC after watt expiry',async()=>{
 for(const invalid of [{estimated:true},{future:true},{socPercent:101}]){
  const {f}=await independentClockFixture(at=>({'solovky:r2':{updatedAt:at(239),source:'private-mqtt',inputW:0,outputW:20,socPercent:80,retained:true,
    socObservation:{updatedAt:at(invalid.future?-10:1),socPercent:79,...invalid}}}));
  f.advance(2000);assert.equal(f.api.reading('solovky:r2'),null);
 }
});
test('PowerOcean same-time conflict clears browser cache and charge only, leaving genuine watts',async()=>{
 const key='home:po';
 const {f,frame,at}=await independentClockFixture(at=>({[key]:{updatedAt:at(90),source:'private-mqtt',batteryW:90,socPercent:70}}));
 f.api.acceptFrame({...frame,cachedPowerOcean:{updatedAt:at(90),socPercent:71}});
 assert.equal(f.api.cachedPowerOcean(),null);assert.equal(f.api.reading(key).socPercent,null);
 assert.equal(f.api.reading(key).batteryW,90);
 f.api.acceptFrame({...frame,cachedPowerOcean:{updatedAt:at(2),socPercent:73,batteryW:999,socOnly:true}});
 assert.equal(f.api.cachedPowerOcean().socPercent,73);
 assert.equal(f.api.cachedPowerOcean().batteryW,null);
 assert.equal(f.api.reading(key).socPercent,null);
});

test('partial history cannot erase a loaded day, valid corrections still replace it',async()=>{
 const {f,frame,at}=await independentClockFixture(at=>({'home:po':{updatedAt:at(3),source:'private-mqtt',batteryW:50,socPercent:50}}));
 const day=at(0).slice(0,10);
 const accept=bins=>f.api.acceptFrame({...frame,actual:{version:1,locations:{home:{days:{[day]:bins}}}}});
 const current=()=>f.api.actual().locations.home.days[day];
 accept('1'.repeat(1440));assert.equal(current(),'1'.repeat(1440));
 accept('2'.repeat(1439));assert.equal(current(),'1'.repeat(1440));
 accept('0'.repeat(1440));assert.equal(current(),'0'.repeat(1440));
});

test('first DELTA Pro 3 reading reaches subscribers before the optional fallback resolves', async()=>{
 const f=fixture(), url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const at=new Date(f.now()).toISOString(), key='dacha:dp3';
 const frame={version:1,mode:'worker-poll',mqttEnabled:true,connection:'ok',emittedAt:at,
  devices:{[key]:{source:'private-mqtt',updatedAt:at,socPercent:0,inputW:0,outputW:0}}};
 let finish;
 const fallback=new Promise(resolve=>{finish=resolve;});
 f.setSnapshotResponder(async u=>u===url?{ok:true,json:async()=>frame}:fallback);
 const received=[];
 f.api.subscribe(()=>{if(f.api.reading(key))received.push([f.now(),f.api.summary().checking]);});
 const started=f.api.start();
 for(let i=0;i<40&&f.snapshotCalls.length<2;i++)await Promise.resolve();
 assert.equal(f.snapshotCalls.length,2);
 assert.deepEqual(received,[[Date.parse(at),true]]);
 finish({ok:false});
 await started;
 assert.equal(received.length,1);
 assert.equal(f.api.summary().checking,false);
 assert.equal(f.api.summary().checkResult,'ok');
});

test('DELTA Pro 3 keeps a coherent packet on an incomplete duplicate, never across clocks', async()=>{
 const key='dacha:dp3';
 const {f,frame,at}=await independentClockFixture(at=>({[key]:{
   updatedAt:at(10),source:'private-mqtt',inputW:0,outputW:120,socPercent:55}}));
 const emit=sample=>f.api.acceptFrame({...frame,devices:{[key]:{source:'private-mqtt',socPercent:55,...sample}}});
 emit({updatedAt:at(10),inputW:0});
 assert.equal(f.api.reading(key).outputW,120);
 emit({updatedAt:at(10),inputW:40});
 assert.equal(f.api.reading(key).inputW,40);
 assert.equal(f.api.reading(key).outputW,null);
 emit({updatedAt:at(8),inputW:0,outputW:130});
 emit({updatedAt:at(6)});
 assert.equal(f.api.reading(key).outputW,null);
 assert.equal(f.api.reading(key).inputW,null);
});

test('DELTA Pro 3 drops a separately expired charge without hiding fresh watts', async()=>{
 const key='dacha:dp3';
 const {f}=await independentClockFixture(at=>({[key]:{
  updatedAt:at(220),socUpdatedAt:at(239),source:'private-mqtt',inputW:0,outputW:150,socPercent:60}}));
 assert.equal(f.api.reading(key).socPercent,60);
 f.advance(2000);
 assert.equal(f.api.reading(key).socPercent,null);
 assert.equal(f.api.reading(key).outputW,150);
 f.advance(19000);
 assert.equal(f.api.reading(key),null);
 assert.equal(f.api.graceReading(key),null);
});

test('PowerOcean separate SOC expires by its own timestamp while live watts and history remain independent',async()=>{
 const key='home:po';
 const {f,frame,at}=await independentClockFixture(at=>({[key]:{updatedAt:at(10),source:'private-mqtt',batteryW:-400}}));
 f.api.acceptFrame({...frame,cachedPowerOcean:{updatedAt:at(239),socPercent:0,socOnly:true,source:'private-mqtt'}});
 const cache=f.api.cachedPowerOcean();
 assert.equal(cache.freshCharge,true);
 assert.equal(cache.socPercent,0);
 assert.equal(cache.batteryW,null);
 assert.equal(f.api.reading(key).socPercent,null);
 let changed=0;
 f.api.subscribe(()=>changed++);
 f.advance(2000);
 f.intervals[0].fn();
 assert.ok(changed>0);
 assert.equal(f.api.cachedPowerOcean().freshCharge,false);
 assert.equal(f.api.cachedPowerOcean().socPercent,0);
 assert.equal(f.api.reading(key).batteryW,-400);
});

test('a browser-only record cannot become a verified PowerOcean measurement on restart',async()=>{
 const storage=new Map(), f=fixture(storage);
 storage.set('nashe-svitlo-powerocean-history-v1',JSON.stringify({updatedAt:new Date(f.now()-2000).toISOString(),socPercent:75,freshCharge:true}));
 f.configure({enabled:true,mode:'worker',snapshotUrl:'https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot',fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 f.setSnapshotResponder(async()=>({ok:false}));
 await f.api.start();
 assert.equal(f.api.cachedPowerOcean().freshCharge,false);
});

test('PowerOcean conflict blocks an older direct charge from resurfacing until a newer reading arrives',async()=>{
 const key='home:po';
 const {f,at,frame}=await independentClockFixture(at=>({[key]:{updatedAt:at(100),socPercent:51,source:'private-mqtt',batteryW:120}}));
 f.api.acceptFrame({...frame,cachedPowerOcean:{updatedAt:at(60),socOnly:true,socPercent:52,source:'private-mqtt'},
  lastKnown:{[key]:{updatedAt:at(60),socPercent:53,discharging:false}}});
 assert.equal(f.api.cachedPowerOcean(),null);
 assert.equal(f.api.reading(key).socPercent,null);
 assert.equal(f.api.reading(key).batteryW,120);
 f.api.acceptFrame({...frame,devices:{[key]:{updatedAt:at(5),socPercent:54,source:'private-mqtt',batteryW:122}}});
 assert.equal(f.api.reading(key).socPercent,54);
});

test('cached PowerOcean charge with no source or invalid provenance is never verified',async()=>{
 const {f,frame,at}=await independentClockFixture(()=>({}));
 for(const extra of [{},{estimated:true,source:'private-mqtt'},{source:'official-api'}]){
  f.api.acceptFrame({...frame,cachedPowerOcean:{updatedAt:at(30),socOnly:true,socPercent:70,...extra}});
  assert.notEqual(f.api.cachedPowerOcean()?.freshCharge,true);
 }
});

test('RIVER 2 marks a retained pair, never a fresh zero, as a preceding measurement',async()=>{
 const key='solovky:r2';
 const {f,frame,at}=await independentClockFixture(at=>({[key]:{
  updatedAt:at(50),source:'private-mqtt',socPercent:100,inputW:0,outputW:0,retained:true}}));
 assert.equal(f.api.reading(key).retained,true);
 assert.equal(f.api.reading(key).updatedMs,Date.parse(at(50)));
 f.api.acceptFrame({...frame,devices:{[key]:{...frame.devices[key],updatedAt:at(1),retained:false}}});
 assert.equal(f.api.reading(key).retained,false);
});

test('RIVER 2 never promotes an SOC using the clock of its parent power packet',async()=>{
 const key='solovky:r2';
 const {f}=await independentClockFixture(at=>({[key]:{
  updatedAt:at(239),source:'private-mqtt',socPercent:80,inputW:0,outputW:20,retained:true,
  socObservation:{updatedAt:at(1),socUpdatedAt:at(300),socPercent:79}}}));
 f.advance(2000);
 assert.equal(f.api.reading(key),null);
});

test('early config is consumed once and a disabled gateway stays disabled', async () => {
  const f = fixture();
  f.host.initialEcoFlowConfig = Promise.resolve({enabled:false});
  await f.api.start();
  assert.equal(f.api.summary().status, 'preview');
  assert.equal('initialEcoFlowConfig' in f.host, false);
  assert.equal(f.snapshotCalls.length, 0);
});
test('a failed early config can recover through normal startup', async () => {
  const f = fixture();
  f.host.initialEcoFlowConfig = Promise.resolve(null);
  await f.api.start();
  assert.equal(f.socket.length, 1);
});
test('early config still enforces the worker allowlist', async () => {
  const f = fixture();
  f.host.initialEcoFlowConfig = Promise.resolve({enabled:true, mode:'worker',
    snapshotUrl:'https://example.test/snapshot',fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
  await f.api.start();
  assert.equal(f.api.summary().status, 'error');
  assert.equal(f.snapshotCalls.length, 0);
});

test('DELTA Pro 3 accepts a clocked MQTT pair independently of SOC and rejects expired repeats', async()=>{
 const key='dacha:dp3';
 const {f,frame}=await independentClockFixture(at=>({[key]:{
   source:'private-mqtt',updatedAt:at(239),inputW:0,outputW:127,chargeMinutes:15,runtimeMinutes:142}}));
 const reading=f.api.reading(key);
 assert.equal(reading.inputW,0);
 assert.equal(reading.outputW,127);
 assert.equal(reading.socPercent,null);
 assert.equal(reading.runtimeMinutes,null);
 assert.equal(reading.chargeMinutes,null);
 assert.equal(f.api.acceptFrame(frame),true);
 f.advance(1500);
 assert.equal(f.api.acceptFrame(frame),false);
 assert.equal(f.api.reading(key),null);
});

test('an incomplete or unclocked DP3 power-only packet cannot replace evidence', async()=>{
 const key='dacha:dp3';
 for(const change of [{inputW:null},{source:null},{socOnly:true},{updatedAt:undefined},{estimated:true},{retained:true}]){
  const {f}=await independentClockFixture(at=>({[key]:{
   updatedAt:at(5),source:'private-mqtt',inputW:0,outputW:50,...change}}));
  assert.equal(f.api.reading(key),null);
 }
});

test('PowerOcean invalidated charge cannot resurface from module percentages', async()=>{
 const key='home:po';
 const {f,frame,at}=await independentClockFixture(at=>({[key]:{
   updatedAt:at(30),source:'private-mqtt',batteryW:200,socPercent:70,moduleSocPercent:[70]}}));
 f.api.acceptFrame({...frame,cachedPowerOcean:{updatedAt:at(30),socPercent:71}});
 assert.equal(f.api.reading(key).socPercent,null);
 assert.equal(f.api.reading(key).moduleSocPercent,null);
 assert.equal(f.api.reading(key).batteryW,200);
});

test('charge-only RIVER 2 packets never supply watts or runtime', async()=>{
 const key='solovky:r2';
 const {f}=await independentClockFixture(at=>({[key]:{
   updatedAt:at(10),source:'private-mqtt',socOnly:true,socPercent:50,inputW:0,outputW:100,runtimeMinutes:89}}));
 const row=f.api.reading(key);
 assert.equal(row.socPercent,50);
 for(const field of ['inputW','outputW','runtimeMinutes'])assert.equal(row[field],null);
});

test('two minutes of polling revalidate only the backup and never renew stale readings',async()=>{
 const url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 for(const complete of [true,false]){
  const f=fixture(),start=f.now(),tags=[];
  f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
  const keys=complete?['dacha:dp3','dacha:d2','solovky:d2','naumenky:d2']:['dacha:dp3'];
  let bodies=0;
  f.setSnapshotResponder(async (u,options)=>{
   const tag=options.headers?.['If-None-Match'];
   if(u===url){
    tags.push(['primary',tag]);
    return {ok:true,json:async()=>({version:1,mode:'worker-poll',emittedAt:new Date(f.now()).toISOString(),
     devices:Object.fromEntries(keys.map(k=>[k,{socPercent:60,inputW:0,outputW:10}])),
     availability:Object.fromEntries(keys.map(k=>[k,'readable']))})};
   }
   tags.push(['backup',tag]);
   if(tag)return {status:304,ok:false};
   return {ok:true,headers:{get:()=>'"sample"'},json:async()=>{
    bodies++;
    return {version:1,mode:'scheduled',emittedAt:new Date(f.now()).toISOString(),devices:{'dacha:d2':{socPercent:50}}};
   }};
  });
  await f.api.start();
  for(let i=1;i<6;i++)await f.poll();
  assert.ok(f.now()-start<120000&&f.now()-start+20000>120000);
  assert.deepEqual(tags.filter(([type])=>type==='primary'),Array(6).fill(['primary',undefined]));
  assert.deepEqual(tags.filter(([type])=>type==='backup'),complete?[]:[['backup',undefined],...Array(5).fill(['backup','"sample"'])]);
  assert.equal(bodies,complete?0:1);
  if(!complete){
   assert.equal(f.api.statusFor('dacha:d2'),'published');
   f.advance(26*60000);
   await f.poll();
   assert.equal(f.api.statusFor('dacha:d2'),'stale');
   await f.poll();
   assert.equal(bodies,2);
   assert.equal(f.api.statusFor('dacha:d2'),'published');
  }
 }
});

test('router duplicate preserves the original pair only for the same genuinely matching sample',async()=>{
 const key='dacha:d2';
 for(const [patch,keep] of [[{},true],[{inputW:0},true],[{socPercent:79},false],
   [{inputW:1},false],[{retained:true},false],[{socOnly:true},false],[{source:'official-api'},false],
   [{operation:'charging'},false],[{later:true},false]]){
  const {f,frame,at}=await independentClockFixture(at=>({[key]:{
   updatedAt:at(130),source:'private-mqtt',socPercent:81,inputW:0,outputW:0,operation:'holding'}}));
  f.api.acceptFrame({...frame,devices:{[key]:{source:'private-mqtt',socPercent:81,
   operation:'unknown',updatedAt:at(patch.later?5:130),...patch}}});
  const row=f.api.reading(key);
  assert.equal(row?.outputW??null,keep?0:null,JSON.stringify(patch));
  if(keep){f.advance(111000);assert.equal(f.api.reading(key),null);}
 }
});

test('router requests a backup before expiry or on missing power, uses a newer complete packet as a unit',async()=>{
 const key='dacha:d2',url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 for(const [age,partial,backupAge,expected] of [[225,false,20,'live'],[40,true,20,'published'],[40,true,60,'live'],[40,true,40,'live']]){
  const f=fixture(),at=s=>new Date(f.now()-s*1000).toISOString();
  f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
  const devices=Object.fromEntries(['dacha:dp3',key,'solovky:d2','naumenky:d2'].map(k=>[k,
    {socPercent:81,updatedAt:at(k===key?age:1),source:'private-mqtt',inputW:0,outputW:0}]));
  if(partial)delete devices[key].outputW;
  const backup={updatedAt:at(backupAge),socPercent:78,inputW:5,outputW:3};
  f.setSnapshotResponder(async u=>({ok:true,json:async()=>({version:1,emittedAt:at(0),
   mode:u===url?'worker-poll':'scheduled',devices:u===url?devices:{[key]:backup},
   availability:Object.fromEntries(Object.keys(devices).map(k=>[k,'readable']))})}));
  await f.api.start();
  assert.equal(f.snapshotCalls.length,2);
  assert.equal(f.api.statusFor(key),expected);
  assert.equal(f.api.reading(key).socPercent,expected==='live'?81:78);
  assert.equal(f.api.reading(key).outputW,expected==='published'?3:partial?null:0);
  if(!partial){f.advance(16000);assert.equal(f.api.statusFor(key),'published');}
 }
});

test('restored tab replaces a suspended poll, ignores its late response and coalesces wake events',async()=>{
 const f=fixture(),events={},url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.host.addEventListener=(name,fn)=>{events[name]=fn};
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 let count=0,release;
 const reply=mode=>({ok:true,json:async()=>({version:1,mode:'worker-poll',emittedAt:new Date(f.now()).toISOString(),devices:{},
  actual:{version:1,locations:{dacha:{days:{[new Date(f.now()).toISOString().slice(0,10)]:mode.repeat(1440)}}}}})});
 f.setSnapshotResponder(async u=>u!==url?{ok:false}:++count===2?new Promise(resolve=>{release=resolve}):reply(count===1?'0':'2'));
 await f.api.start();
 const pending=f.poll();
 f.advance(7200000);
 events.pageshow({persisted:true});
 events.focus();
 f.documentEvents.visibilitychange();
 await new Promise(setImmediate);
 assert.equal(count,3);
 const day=new Date(f.now()).toISOString().slice(0,10);
 assert.equal(f.api.actual().locations.dacha.days[day][0],'2');
 release(reply('1'));await pending;
 assert.equal(f.api.actual().locations.dacha.days[day][0],'2');
 assert.equal(f.timerCount(),1);
});

test('worker carries a reserve flag only for an active Home depletion interval',async()=>{
 const f=fixture(),url='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot';
 f.configure({enabled:true,mode:'worker',snapshotUrl:url,fallbackUrl:'./ecoflow-snapshot.json',streamUrl:''});
 const state={atReserve:true,emptySince:f.now()-60000};
 f.setSnapshotResponder(async u=>u===url?{ok:true,json:async()=>({version:1,mode:'worker-poll',emittedAt:new Date(f.now()).toISOString(),
  devices:{},actual:{version:1,locations:{home:state,solovky:state}}})}:{ok:false});
 await f.api.start();
 assert.equal(f.api.actual().locations.home.atReserve,true);
 assert.equal(f.api.actual().locations.solovky.atReserve,undefined);
 delete state.emptySince;
 await f.poll();
 assert.equal(f.api.actual().locations.home.atReserve,undefined);
});

test('Dacha router keeps independently timed charge without relabelling expired power',async()=>{
 const key='dacha:d2';
 for(const retained of [false,true]){
  const {f,frame,at}=await independentClockFixture(at=>({[key]:{
   source:'private-mqtt',updatedAt:at(239),socPercent:76,inputW:0,outputW:24,retained,
   socObservation:{updatedAt:at(100),socPercent:75}}}));
  if(!retained)f.api.acceptFrame({...frame,devices:{},lastKnown:{[key]:{updatedAt:at(100),socPercent:75,discharging:true}}});
  assert.equal(f.api.reading(key).outputW,24);
  f.advance(2000);
  const row=f.api.reading(key);
  assert.equal(row.socPercent,75);
  assert.equal(row.outputW,null);
  assert.equal(row.inputW,null);
  assert.equal(f.api.statusFor(key),'live');
  f.advance(139000);
  assert.equal(f.api.reading(key),null);
  assert.equal(f.api.routerHistory().at,Date.parse(at(100)));
  f.advance(86400000);
  assert.equal(f.api.routerHistory(),null);
 }
});

test('router estimate matches the independent sample clock, never replaces measured flow',async()=>{
 const key='dacha:d2';
 const {f,frame,at}=await independentClockFixture(at=>({[key]:{source:'private-mqtt',updatedAt:at(100),socPercent:80}}));
 const trend={direction:'holding',updatedAt:at(100)};
 f.api.acceptFrame({...frame,routerTrend:trend});
 assert.equal(f.api.reading(key).routerDirection,'holding');
 f.api.acceptFrame({...frame,routerTrend:{...trend,updatedAt:at(99)}});
 assert.equal(f.api.reading(key).routerDirection,undefined);
 f.api.acceptFrame({...frame,routerTrend:trend,devices:{[key]:{...frame.devices[key],inputW:0,outputW:22}}});
 assert.equal(f.api.reading(key).routerDirection,undefined);
 assert.equal(f.api.reading(key).outputW,22);
});
