/* Runtime smoke tests with a minimal DOM surface; no external packages needed.
 * Validate the actual EcoFlow script execution and event-driven rendering.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const eco = fs.readFileSync('site/ecoflow.js', 'utf8');
const index = fs.readFileSync('site/index.html', 'utf8');

class Element {
  constructor(id) {
    this.id = id;
    this.dataset = {};
    this.attributes = new Map();
    this.style = {};
    this.hidden = false;
    this.textContent = '';
    this.innerHTML = '';
    this.offsetTop = 0;
    this.offsetHeight = 100;
    this.scrollTop = 0;
    this.listeners = {};
    this.classList = {
      values: new Set(), add: (...args) => args.forEach(x => this.classList.values.add(x)),
      remove: (...args) => args.forEach(x => this.classList.values.delete(x)),
      toggle: (s, value) => {
        if (value === false || (value === undefined && this.classList.values.has(s))) {
          this.classList.values.delete(s); return false;
        }
        this.classList.values.add(s); return true;
      },
      contains: s => this.classList.values.has(s)
    };
  }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) || null; }
  removeAttribute(name) { this.attributes.delete(name); }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  closest() { return this; }
  contains() { return true; }
  focus() {}
}

function mount(live = null, outageContext = undefined) {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, new Element(id));
    return nodes.get(id);
  };
  const windowEvents = {};
  const doc = {
    getElementById: get, body: get('body'),
    querySelector: selector => selector === 'main > header' ? get('header') : null,
    querySelectorAll: selector => selector === '[data-location].selected'
      ? [{ dataset: { location: 'dacha' } }] : [],
    addEventListener: () => {}
  };
  const root = get('ecoflow');
  root.querySelector = selector => selector === '.eco-status' ? get('eco-status') : null;
  const window = {
    document: doc,
    scrollY: 0,
    addEventListener(name, callback) { windowEvents[name] = callback; },
    NasheSvitloEcoFlowLive: live,
    NasheSvitloOutageContext: outageContext
  };
  vm.runInNewContext(eco, {window, document:doc, console});
  return {get, events:windowEvents, root, window};
}

test('legacy EcoFlow Admin controls are absent and generator is a static guide', () => {
  assert.doesNotMatch(index, /id="ecoAdminToggle"|id="eco-admin-bulk"/);
  assert.doesNotMatch(eco, /setAdminMode|adminControls\(|powerOceanAdmin\(|renderBulkPanel\(/);
  assert.match(index, /GRETOR GRT-IG5500IE/);
  assert.match(index, /5 <small>кВт<\/small>/);
  const generator=index.split('id="eco-tab-generator"')[1].split('</article>')[0];
  assert.match(generator, /Промислова розетка <b>CEE 32 А<\/b>/);
  assert.doesNotMatch(generator, /DELTA Pro 3|aria-label="Характеристики генератора"/);
  assert.match(generator, /Підключення <button/);
  assert.doesNotMatch(generator, /АВР · підключено/);
  assert.match(generator, /Підключення <button[^>]*data-site-help="[^"]*Під час роботи генератора моніторинг мережі недоступний\. Можна перевіряти індикатором на вході в будинок\./);
  assert.doesNotMatch(generator, /eco-generator-cautions|eco-generator-grid-warning/);
  assert.match(index, /✕ Пульт \(стоп\)/);
  assert.match(index, /11 <small>л<\/small>/);
  assert.match(index, /223 <small>см³<\/small>/);
  assert.doesNotMatch(index, /Ручний; електро та пульт/);
  assert.match(index, /id="eco-generator-guide"/);
  assert.doesNotMatch(index, /id="eco-gen-|data-eco-gen-target|eco-generator-planner/);
  assert.doesNotMatch(eco, /renderGeneratorPlanner|generatorPlan/);
});

test('inline main page JS syntax is valid', () => {
  const blocks = [...index.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter(match => !/\bsrc\s*=/.test(match[1]));
  assert.ok(blocks.length >= 1);
  for(const name of ['help.js','dashboard.js']){
    assert.ok(index.includes(`src="./${name}"`));
    assert.doesNotThrow(()=>new vm.Script(fs.readFileSync('site/'+name,'utf8')));
  }
  for(const block of blocks) assert.doesNotThrow(() => new vm.Script(block[2]));
});

test('all four locations render without a gateway and never show demo readings', () => {
  const m = mount();
  assert.equal(m.root.dataset.location, 'dacha');
  assert.match(m.get('eco-devices').innerHTML, /DELTA Pro 3/);
  assert.doesNotMatch(m.get('eco-devices').innerHTML, /DELTA 3 Plus|RIVER 3|84%/);
  assert.match(m.get('eco-status').innerHTML, /очікуємо дані/);
  assert.equal(m.get('eco-count').textContent, '3');
  assert.match(m.get('eco-capacity').textContent, /9[\s\u00a0\u202f]216/);
  m.events['svitlo:location-change']({detail:{id:'home'}});
  assert.match(m.get('eco-devices').innerHTML, /Немає станцій, доступних через API/);
  assert.equal(m.get('eco-count').textContent, '0');
  m.events['svitlo:location-change']({detail:{id:'solovky'}});
  assert.match(m.get('eco-devices').innerHTML, /DELTA 2/);
  assert.doesNotMatch(m.get('eco-devices').innerHTML, /RIVER 2/);
  assert.equal(m.get('eco-count').textContent, '2');
  m.events['svitlo:location-change']({detail:{id:'naumenky'}});
  assert.match(m.get('eco-devices').innerHTML, /DELTA 2/);
  assert.equal(m.get('eco-count').textContent, '1');
});

test('partially connected live location shows unknown data, not sample values', () => {
  let subscriber = () => {};
  let mode = 'live';
  let online = {
    'dacha:dp3': { socPercent: 40, inputW: 0, outputW: 500, operation: 'discharging' },
    'dacha:dp3eb': { socPercent: 36, inputW: null, outputW: null, operation: 'unknown' }
  };
  const live = {
    summary: () => ({status:mode}),
    statusFor: key => online[key] ? 'live' : 'waiting',
    reading: key => online[key] || null,
    subscribe: fn => {subscriber = fn;},
    start: () => {}
  };
  const m = mount(live);
  assert.match(m.get('eco-devices').innerHTML, /40%/);
  assert.doesNotMatch(m.get('eco-devices').innerHTML, /36%/);
  assert.doesNotMatch(m.get('eco-devices').innerHTML, />84%/);
  assert.equal(m.get('eco-demo-total').textContent, '40%');
  assert.equal(m.get('eco-location-charge-label').textContent, 'Заряд доступних станцій');
  assert.match(m.get('eco-devices').innerHTML, /500 W/);
  assert.match(m.get('eco-status-detail').textContent, /1\/2/);
  // Simulate a disconnected gateway; stale numbers must never linger.
  mode = 'stale';
  online = {};
  subscriber();
  assert.doesNotMatch(m.get('eco-devices').innerHTML, /500 W/);
  assert.doesNotMatch(m.get('eco-devices').innerHTML, />40%/);
  assert.equal(m.get('eco-demo-total').textContent, '—');
  assert.match(m.get('eco-status').innerHTML, /застаріли/);
});

test('opened battery metric details are recalculated in place on new readings', () => {
  let notify = () => {};
  let reading = {'home:po': {
    socPercent: 67, moduleSocPercent:[60,74], inputW:0, outputW:450, operation:'discharging'
  }};
  const live = {summary:()=>({status:'live'}),statusFor:key=>reading[key]?'live':'waiting',
    reading:key=>reading[key]||null,subscribe:fn=>{notify=fn;},start:()=>{}};
  const m = mount(live);
  m.events['svitlo:location-change']({detail:{id:'home'}});
  const btn = {dataset:{ecoMetric:'charge'}};
  btn.closest = ()=>btn;
  m.get('eco-metrics-area').listeners.click({target:btn});
  const detail = m.get('eco-metric-detail');
  assert.equal(detail.hidden,false);
  assert.match(detail.innerHTML, /67%/);
  reading = {'home:po': {
    socPercent:50,moduleSocPercent:[40,60], inputW:120,outputW:600,operation:'charging'
  }};
  notify();
  assert.equal(detail.hidden,false);
  assert.match(detail.innerHTML, /50%/);
  assert.doesNotMatch(detail.innerHTML, /40%|60%|74%/);
  assert.doesNotMatch(detail.innerHTML, /NaN|undefined|null/);
});

test('scheduled API snapshot excludes unsupported devices and shows 3 unassigned DELTA 2', () => {
  const map = {
    'dacha:dp3': { socPercent: 62, inputW: 0, outputW: 224, operation: 'discharging' },
    'unassigned:delta2-1': { socPercent: 23, inputW: 120, outputW: 0, operation: 'charging' },
    'unassigned:delta2-2': { socPercent: 52, inputW: 0, outputW: 52, operation: 'discharging' },
    'unassigned:delta2-3': { socPercent: 0, inputW: 0, outputW: 0, operation: 'holding' }
  };
  const live = {
    summary: () => ({ status: 'published', lastFrameMs: Date.now(),
      unassigned: ['unassigned:delta2-1', 'unassigned:delta2-2', 'unassigned:delta2-3'] }),
    reading: key => map[key] ?? null,
    statusFor: key => map[key] ? 'published' : 'waiting',
    availabilityFor: key => key === 'dacha:d2' ? 'unassigned' : 'unsupported',
    subscribe() {}, start() {}
  };
  const m = mount(live);
  assert.match(m.get('eco-status-detail').textContent, /Станції: 1\/2/);
  assert.match(m.get('eco-devices').innerHTML, /62%/);
  assert.match(m.get('eco-devices').innerHTML, /eco-api-unavailable/);
  assert.doesNotMatch(m.get('eco-devices').innerHTML, /DELTA 3 Plus|RIVER 3/);
  assert.match(m.get('eco-devices').innerHTML, /Локації не підтверджено/);
  assert.match(m.get('eco-devices').innerHTML, /DELTA 2 №3/);
  assert.match(m.get('eco-devices').innerHTML, /Заряд <b>0%<\/b>/);
  assert.equal(m.get('eco-demo-total').textContent, '62%');
  m.events['svitlo:location-change']({detail:{id:'home'}});
  assert.match(m.get('eco-devices').innerHTML, /Немає станцій, доступних через API/);
  assert.equal(m.get('eco-demo-total').textContent, '—');
});

test('expanded batteries have one rounded provider SOC and clearly doubled capacities', () => {
  const readings = {
    'dacha:dp3': { socPercent: 90.37937, inputW: 0, outputW: 171, runtimeMinutes: 1245, operation: 'discharging' },
    'dacha:d2': { socPercent: 98, inputW: 0, outputW: 0, operation: 'holding' },
    'solovky:d2': { socPercent: 80.46, inputW: 0, outputW: 30, operation: 'discharging' }
  };
  const live = {
    summary: () => ({status: 'published', lastFrameMs: Date.now(), unassigned: []}),
    reading: key => readings[key] ?? null,
    statusFor: key => readings[key] ? 'published' : 'waiting',
    availabilityFor: key => readings[key] ? 'readable' : 'unsupported',
    subscribe() {}, start() {}
  };
  const m = mount(live);
  let markup = m.get('eco-devices').innerHTML;
  assert.match(markup, /Заряд усієї системи/);
  assert.match(markup, /90,4%/);
  assert.match(markup, /Залишок: <span[^>]*>7/);
  assert.match(markup, /7[\s\u00a0\u202f]404 Wh/);
  assert.match(markup, /20 год 45 хв/);
  assert.doesNotMatch(markup, /За графіком/); // no outage context in this fixture
  assert.match(markup, /class="eco-operation eco-operation-discharging(?: eco-flow-motion)?"/);
  assert.match(markup, /Розряджається/);
  assert.match(markup, /8[\s\u00a0\u202f]192 Wh/);
  assert.match(markup, /4[\s\u00a0\u202f]096 Wh/);
  assert.equal((markup.match(/class="eco-system-combined-percent"/g) || []).length, 1);
  assert.doesNotMatch(markup, /88,2%|bmsBattSoc/);
  m.events['svitlo:location-change']({detail:{id:'solovky'}});
  markup = m.get('eco-devices').innerHTML;
  assert.match(markup, /80,5%/);
  assert.match(markup, /class="eco-operation eco-operation-discharging(?: eco-flow-motion)?"/);
  assert.match(markup, /2[\s\u00a0\u202f]048 Wh/);
  assert.match(markup, /1[\s\u00a0\u202f]024 Wh/);
  assert.equal((markup.match(/class="eco-system-combined-percent"/g) || []).length, 1);
  assert.doesNotMatch(markup, /70%|60%/);
  m.events['svitlo:location-change']({detail:{id:'dacha'}});
  const text = m.get('eco-devices').innerHTML;
  assert.match(text, /DELTA 2/);
  assert.match(text, /1[\s\u00a0\u202f]024 Wh/);
  assert.match(text, /98%/);
});


test('partial monitor keeps physical capacity and pending devices grouped',()=>{
 const live={summary:()=>({status:'published',lastFrameMs:Date.now()}),
  statusFor:key=>key==='dacha:dp3'?'published':'waiting',
  reading:key=>key==='dacha:dp3'?{socPercent:83,inputW:0,outputW:123,operation:'discharging'}:null,
  availabilityFor:()=> 'unsupported',subscribe(){},start(){}};
 const m=mount(live);
 assert.match(m.get('eco-devices').innerHTML,/class="eco-pending"/);
 assert.match(m.get('eco-devices').innerHTML,/Немає свіжих даних/);
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/eco-autonomy-unknown|DELTA 3 Plus|RIVER 3/);
 assert.match(m.get('eco-data-coverage').textContent,/1\/2 станцій/);
});

test('Delta 2 router shows holding at 0/0 outside the normal maintenance band',()=>{
 const readings={'dacha:d2':{socPercent:77,inputW:0,outputW:0,
   runtimeMinutes:1200,operation:'holding',updatedMs:Date.now()}};
 const live={summary:()=>({status:'published',lastFrameMs:Date.now(),unassigned:[]}),
  reading:key=>readings[key]??null,
  statusFor:key=>readings[key]?'published':'waiting',
  availabilityFor:key=>readings[key]?'readable':'unsupported',
  subscribe(){},start(){}};
 const m=mount(live);
 const html=m.get('eco-devices').innerHTML;
 assert.match(html,/Підтримує заряд/);
 assert.doesNotMatch(html,/Низьке навантаження|20 год|Автономність/);
});

test('router ignores both short and long ETAs until a real output is reported',()=>{
 const now=Date.now();
 const readings={'dacha:d2':{socPercent:81,inputW:0,outputW:0,runtimeMinutes:79,operation:'holding',updatedMs:now}};
 let refresh;
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(fn){refresh=fn;},start(){}});
 const html=()=>m.get('eco-devices').innerHTML;
 assert.match(html(),/81%/);assert.match(html(),/Підтримує заряд/);assert.match(html(),/0 W/);
 assert.doesNotMatch(html(),/1 год 19 хв|eco-compact-runtime|Автономність/);
 readings['dacha:d2']={...readings['dacha:d2'],runtimeMinutes:1200,updatedMs:now+1000};refresh();
 assert.doesNotMatch(html(),/20 год|Автономність|Низьке навантаження/);
 readings['dacha:d2']={...readings['dacha:d2'],outputW:630,runtimeMinutes:79,updatedMs:now+2000};refresh();
 assert.match(html(),/Розряджається/);assert.match(html(),/1 год 19 хв/);
});

test('zero watts never produce an active red discharge card even with falling SOC or conflicting status',()=>{
 const now=Date.now();
 const readings={'dacha:d2':{socPercent:82,inputW:0,outputW:0,operation:'holding',updatedMs:now-600000}};
 let notify=()=>{};
 const m=mount({summary:()=>({status:'live'}),statusFor:k=>readings[k]?'live':'waiting',reading:k=>readings[k]??null,subscribe:fn=>{notify=fn;},start(){}});
 readings['dacha:d2']={socPercent:80,inputW:0,outputW:0,operation:'discharging',updatedMs:now};
 notify();
 const html=m.get('eco-devices').innerHTML;
 assert.match(html,/charge-high flow-idle/);
 assert.match(html,/Підтримує заряд/);
 assert.doesNotMatch(html,/Низьке навантаження|flow-discharging|Розряджається/);
});

test('no-op EcoFlow outage update does not replace stable station markup', () => {
  const m=mount();
  const el=m.get('eco-devices');
  const original=el.innerHTML;
  let writes=0,markup=original;
  Object.defineProperty(el,'innerHTML',{configurable:true,
    get(){return markup;},set(v){markup=v;writes++;}});
  m.events['svitlo:outage-update']({});
  assert.equal(writes,0);
  assert.equal(el.innerHTML,original);
  m.events['svitlo:location-change']({detail:{id:'home'}});
  assert.equal(writes,1);
  assert.match(el.innerHTML,/Немає станцій, доступних через API/);
});

test('paired battery details start collapsed, can expand and survive location switches',()=>{
  const readings={'dacha:dp3':{socPercent:84,inputW:0,outputW:200,operation:'discharging'}};
  const m=mount({summary:()=>({status:'published'}),reading:key=>readings[key]??null,statusFor:key=>readings[key]?'published':'waiting',subscribe(){},start(){}});
  const html=m.get('eco-devices').innerHTML;
  assert.match(html,/class="eco-card-details"/);
  assert.match(html,/data-eco-card="dacha:dp3"/);
  assert.match(html,/<summary>Склад системи/);
  assert.doesNotMatch(html,/data-eco-card="dacha:dp3" open/);
  const onToggle=m.root.listeners.toggle;
  assert.equal(typeof onToggle,'function');
  onToggle({target:{matches:selector=>selector==='details.eco-card-details',
    dataset:{ecoCard:'dacha:dp3'},open:true}});
  m.events['svitlo:location-change']({detail:{id:'home'}});
  m.events['svitlo:location-change']({detail:{id:'dacha'}});
  assert.match(m.get('eco-devices').innerHTML,/data-eco-card="dacha:dp3" open/);
  onToggle({target:{matches:selector=>selector==='details.eco-card-details',
    dataset:{ecoCard:'dacha:dp3'},open:false}});
  m.events['svitlo:location-change']({detail:{id:'home'}});
  m.events['svitlo:location-change']({detail:{id:'dacha'}});
  assert.doesNotMatch(m.get('eco-devices').innerHTML,/data-eco-card="dacha:dp3" open/);
});

test('static generator tab stays available only for dacha and has no calculator controls', () => {
  const m=mount();
  assert.equal(m.get('eco-select-generator').hidden,false);
  assert.equal(m.get('eco-tab-ecoflow').hidden,false);
  assert.equal(m.get('eco-tab-generator').hidden,true);
  assert.equal(m.get('eco-select-ecoflow').getAttribute('aria-expanded'),'true');
  m.get('eco-select-generator').listeners.click();
  assert.equal(m.get('eco-tab-generator').hidden,false);
  assert.equal(m.get('eco-tab-ecoflow').hidden,true);
  m.events['svitlo:location-change']({detail:{id:'home'}});
  assert.equal(m.get('eco-select-generator').hidden,true);
  assert.equal(m.get('eco-tab-generator').hidden,true);
  assert.equal(m.get('eco-tab-ecoflow').hidden,false);
  m.get('eco-select-ecoflow').listeners.click();
  assert.equal(m.get('eco-tab-ecoflow').hidden,true);
  m.get('eco-select-ecoflow').listeners.click();
  assert.equal(m.get('eco-tab-ecoflow').hidden,false);
});

test('charging without output hides capped runtime while preserving measured zero watts',()=>{
 const readings={'dacha:dp3':{socPercent:89.4,inputW:1493,outputW:0,runtimeMinutes:5939,operation:'charging'}};
 const m=mount({summary:()=>({status:'published'}),reading:key=>readings[key]??null,statusFor:key=>readings[key]?'published':'waiting',subscribe(){},start(){}});
 const html=m.get('eco-devices').innerHTML;
 assert.match(html,/89,4%/);
 assert.match(html,/1493 W/);
 assert.match(html,/>0 W</);
 assert.doesNotMatch(html,/98 год|eco-autonomy-runtime/);
 assert.equal(m.get('eco-overview-details').hidden,true);
});

test('charge labels are keyed by location and contain exact provider SOC',()=>{
 const online={'dacha:dp3':{socPercent:39.9,inputW:1000,outputW:0,operation:'charging'},'dacha:d2':{socPercent:80}};
 const m=mount({summary:()=>({status:'live'}),statusFor:k=>online[k]?'live':'waiting',reading:k=>online[k]??null,subscribe(){},start(){}});
 const html=m.get('eco-devices').innerHTML;
 assert.match(html,/data-eco-soc-key="dacha:dp3" data-eco-soc="39.9"/);
 assert.match(html,/data-eco-soc-key="dacha:d2" data-eco-soc="80"/);
 assert.match(html,/eco-operation-charging/);
});
test('charge animation interpolates only received endpoints and respects reduced motion',()=>{
 const instrumented=eco.replace(/\}\)\(\);\s*$/, 'window.testCharge={captureChargeLabels,animateChargeChanges};})();');
 assert.notEqual(instrumented,eco);
 const nodes=new Map();
 const get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
 const doc={getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],visibilityState:'visible',addEventListener(){}};
 let seq=0,reduced=false;const callbacks=new Map();
 const window={document:doc,addEventListener(){},matchMedia:()=>({matches:reduced}),requestAnimationFrame:fn=>{callbacks.set(++seq,fn);return seq;},cancelAnimationFrame:id=>callbacks.delete(id)};
 vm.runInNewContext(instrumented,{window,document:doc,console});
 const fill={style:{}},card={querySelector:()=>fill};
 const label=(key,pct)=>{const n=new Element(key);n.dataset={ecoSocKey:key,ecoSoc:String(pct)};n.closest=()=>card;n.textContent=pct+'%';return n;};
 let n=label('dacha:dp3',40);const grid={querySelectorAll:()=>[n]};
 const {captureChargeLabels,animateChargeChanges}=window.testCharge;
 const step=time=>{const batch=[...callbacks.values()];callbacks.clear();batch.forEach(fn=>fn(time));};
 let old=captureChargeLabels(grid);n=label('dacha:dp3',42);
 animateChargeChanges(grid,old);assert.equal(n.textContent,'40%');step(0);step(180);
 assert.ok(Number(n.dataset.ecoSocShown)>40&&Number(n.dataset.ecoSocShown)<42);
 step(360);assert.equal(n.textContent,'42%');assert.equal(fill.style.width,'42%');assert.equal(callbacks.size,0);
 old=captureChargeLabels(grid);n=label('dacha:dp3',42);animateChargeChanges(grid,old);assert.equal(callbacks.size,0);
 old=captureChargeLabels(grid);n=label('dacha:dp3',38);animateChargeChanges(grid,old);step(1000);step(1180);
 assert.ok(Number(n.dataset.ecoSocShown)<42&&Number(n.dataset.ecoSocShown)>38);
 step(1360);assert.equal(n.textContent,'38%');
 old=captureChargeLabels(grid);n=label('solovky:d2',80);animateChargeChanges(grid,old);assert.equal(callbacks.size,0);assert.equal(n.textContent,'80%');
 old=captureChargeLabels(grid);n=label('solovky:d2',81);reduced=true;animateChargeChanges(grid,old);assert.equal(callbacks.size,0);assert.equal(n.textContent,'81%');
});

test('power, energy, and autonomy labels use stable per-station numeric keys',()=>{
 const readings={'dacha:dp3':{socPercent:40,inputW:0,outputW:506,runtimeMinutes:351,operation:'discharging'}};
 const m=mount({summary:()=>({mode:'worker',status:'live',nextCheckMs:Date.now()+20000}),statusFor:k=>readings[k]?'live':'waiting',reading:k=>readings[k]??null,subscribe(){},start(){}});
 const html=m.get('eco-devices').innerHTML;
 assert.match(html,/data-eco-number-key="dacha:dp3:out:" data-eco-number="506" data-eco-number-kind="watts"/);
 assert.match(html,/data-eco-number-key="dacha:dp3:energy:" data-eco-number="3277" data-eco-number-kind="wh"/);
 assert.match(html,/data-eco-number-key="dacha:dp3:runtime:Прогноз EcoFlow" data-eco-number="351" data-eco-number-kind="minutes"/);
 assert.match(m.get('eco-status').innerHTML,/eco-poll-timer/);
});
test('numeric animation handles watts, Wh and minutes with no duplicate animations',()=>{
 const instrumented=eco.replace(/\}\)\(\);\s*$/, 'window.testCharge={captureChargeLabels,animateChargeChanges};})();');
 const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
 const doc={getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],visibilityState:'visible',addEventListener(){}};
 let seq=0;const callbacks=new Map();
 const window={document:doc,addEventListener(){},requestAnimationFrame:fn=>{callbacks.set(++seq,fn);return seq;},cancelAnimationFrame:id=>callbacks.delete(id)};
 vm.runInNewContext(instrumented,{window,document:doc,console});
 const label=(key,value,kind)=>{const n=new Element(key);n.dataset={ecoNumberKey:key,ecoNumber:String(value),ecoNumberKind:kind};return n;};
 let list=[label('out',100,'watts'),label('energy',1000,'wh'),label('runtime',60,'minutes')];const grid={querySelectorAll:()=>list};
 const {captureChargeLabels,animateChargeChanges}=window.testCharge;
 const old=captureChargeLabels(grid);list=[label('out',300,'watts'),label('energy',1200,'wh'),label('runtime',90,'minutes')];
 const step=time=>{const batch=[...callbacks.values()];callbacks.clear();batch.forEach(fn=>fn(time));};
 animateChargeChanges(grid,old);
 assert.equal(list[0].textContent,'100 W');
 assert.equal(get('ecoflow').classList.contains('is-telemetry-animating'),true);
 step(0);step(180);assert.ok(Number(list[0].dataset.ecoSocShown)>100&&Number(list[0].dataset.ecoSocShown)<300);
 step(360);assert.equal(list[0].textContent,'300 W');assert.match(list[1].textContent,/1[\s\u00a0\u202f]200 Wh/);assert.equal(list[2].textContent,'1 год 30 хв');
 assert.equal(get('ecoflow').classList.contains('is-telemetry-animating'),false);
 const same=captureChargeLabels(grid);animateChargeChanges(grid,same);assert.equal(callbacks.size,0);
});

test('poll result is based on formatted numeric changes in the current location and countdown starts at 20',()=>{
 const instrumented=eco.replace(/\}\)\(\);\s*$/, 'window.testPoll={pollPresentation,numericOutcome};})();');
 const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
 const doc={getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
 const window={document:doc,addEventListener(){}};
 vm.runInNewContext(instrumented,{window,document:doc,console});
 const {pollPresentation,numericOutcome}=window.testPoll;
 const show=(now,local=null,extra={})=>pollPresentation({mode:'worker',checking:false,checkId:7,checkFinishedMs:1700,resultUntilMs:3900,checkResult:'ok',nextCheckMs:23900,...extra},now,local).text;
 const reading=(target,kind='soc')=>({target,shown:target,kind});
 const baseline=new Map([['dacha:dp3',reading(40)],['dacha:dp3:out',reading(100,'watts')]]);
 assert.equal(numericOutcome(baseline,new Map([['dacha:dp3',reading(40.01)],['dacha:dp3:out',reading(100,'watts')]])),'same');
 assert.equal(numericOutcome(baseline,new Map([['dacha:dp3',reading(40.2)],['dacha:dp3:out',reading(100,'watts')]])),'changed');
 assert.equal(numericOutcome(new Map(),baseline),'received');
 assert.equal(numericOutcome(baseline,new Map()),'lost');
 assert.equal(show(1100,null,{checking:true}),'Перевірка…');
 assert.equal(show(1900),'Без змін');
 assert.equal(show(1900,{checkId:7,outcome:'changed'}),'Оновлено');
 assert.equal(show(1900,{checkId:6,outcome:'changed'}),'Без змін');
 assert.equal(show(1900,{checkId:7,outcome:'received'}),'Дані отримано');
 assert.equal(show(1900,null,{checkResult:'failed'}),'Немає відповіді');
 assert.equal(show(3900),'Через 20 с');
 assert.equal(show(4900),'Через 19 с');
});

test('mobile layout uses a complete two-column stat grid and keeps summary energy transparent',()=>{
 const readings={'dacha:dp3':{socPercent:82,inputW:0,outputW:484,runtimeMinutes:709,operation:'discharging'},'dacha:d2':{socPercent:80,inputW:0,outputW:0}};
 const m=mount({summary:()=>({mode:'worker',status:'live'}),statusFor:k=>readings[k]?'live':'waiting',reading:k=>readings[k]??null,subscribe(){},start(){}});
 assert.equal(m.get('eco-location-charge-label').textContent,'Загальний заряд');
 assert.equal(m.get('eco-location-charge-value').textContent,'81,8%');
 assert.match(m.get('eco-data-coverage').textContent,/7[\s\u00a0\u202f]537 \/ 9[\s\u00a0\u202f]216 Wh · 2 станції/);
 const css=fs.readFileSync('site/ecoflow.css','utf8');
 const mobile=css.slice(css.indexOf('/* v77:'));
 assert.match(mobile,/\.eco-common-stats\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
 assert.match(mobile,/\.eco-device-stat:last-child:nth-child\(odd\)\{grid-column:1\/-1!important\}/);
 assert.match(m.get('eco-devices').innerHTML,/eco-addon-short/);
 assert.match(m.get('eco-devices').innerHTML,/eco-mobile-charge-label/);
});

test('active EcoFlow flow is explicit on cards and disclosure uses unified chevron',()=>{
 const reading={'dacha:dp3':{socPercent:36.8,inputW:1494,outputW:0,operation:'charging'},'dacha:d2':{socPercent:80,inputW:0,outputW:200,operation:'discharging'}};
 const m=mount({summary:()=>({mode:'worker',status:'live'}),statusFor:k=>reading[k]?'live':'waiting',reading:k=>reading[k]??null,subscribe(){},start(){}});
 const html=m.get('eco-devices').innerHTML;
 assert.match(html,/eco-system-combined charge-medium flow-charging/);
 assert.match(html,/eco-standalone size-medium charge-high flow-discharging/);
 assert.match(html,/class="eco-card-chevron" aria-hidden="true"><\/span>/);
 assert.doesNotMatch(html,/eco-card-chevron[^>]*>⌄/);
 const css=fs.readFileSync('site/ecoflow.css','utf8');
 assert.match(css,/article\.flow-charging\{\s*--charge:#22c55e/);
 assert.match(css,/article\.flow-discharging\{\s*--charge:#f87171/);
});

test('EcoFlow grid stretches cards to equal row height',()=>{
 const css=fs.readFileSync('site/ecoflow.css','utf8');
 assert.match(css,/#ecoflow #eco-tab-ecoflow \.eco-devices\{[^}]*align-items:stretch\}/);
});

test('EcoFlow cards use symmetric outlines and neutral idle colors',()=>{
 const css=fs.readFileSync('site/ecoflow.css','utf8');
 const active=[...css.matchAll(/article\.flow-(?:charging|discharging)\{([^}]+)\}/g)];
 assert.ok(active.length>=2);
 for(const [,rule] of active){
  assert.match(rule,/box-shadow:none/);
  assert.doesNotMatch(rule,/border-left|box-shadow:inset/);
 }
 const idle=css.match(/article\.flow-idle\{([^}]+)\}/);
 assert.ok(idle);
 assert.match(idle[1],/--charge:#cbd5e1/);
 assert.match(idle[1],/border-color:#40556e;box-shadow:none/);
});

test('EcoFlow is initially open in HTML and generator remains collapsed',()=>{
 assert.match(index,/id="eco-select-ecoflow"[^>]*aria-expanded="true"/);
 assert.doesNotMatch(index,/id="eco-tab-ecoflow"[^>]* hidden>/);
 assert.match(index,/id="eco-tab-generator"[^>]* hidden>/);
 const css=fs.readFileSync('site/ecoflow.css','utf8');
 assert.match(css,/#ecoflow #eco-select-generator\{margin-left:auto\}/);
 assert.match(css,/flow-charging\{\s*--charge:#22c55e;--charge-muted:#14532d;background:linear-gradient/);
});

test('system composition shows the actual station model and generator button is understated',()=>{
 const reading={'dacha:dp3':{socPercent:60,inputW:0,outputW:100,operation:'discharging'}};
 const m=mount({summary:()=>({status:'live'}),statusFor:k=>reading[k]?'live':'waiting',reading:k=>reading[k]??null,subscribe(){},start(){}});
 const html=m.get('eco-devices').innerHTML;
 assert.match(html, /class="eco-system-module"><span>DELTA Pro 3<\/span><strong>/);
 assert.doesNotMatch(html,/Основна станція/);
 const css=fs.readFileSync('site/ecoflow.css','utf8');
 assert.match(css,/#ecoflow #eco-select-generator\{background:#19283b;border-color:#344b63;color:#b8cbe0\}/);
});

test('station purpose labels remain location-specific for current and future telemetry',()=>{
 const keys=['dacha:dp3','dacha:d2','dacha:d3p','dacha:r3pw','home:po','solovky:d2','solovky:r2','naumenky:d2'];
 const online=new Set(keys);
 const m=mount({summary:()=>({status:'live'}),statusFor:k=>online.has(k)?'live':'waiting',reading:k=>online.has(k)?{socPercent:50,inputW:0,outputW:10}:null,subscribe(){},start(){}});
 const html=()=>m.get('eco-devices').innerHTML;
 for(const label of ['Живлення будинку','Головний роутер','PlayStation 5 &amp; MacBook','Додатковий роутер'])assert.ok(html().includes('class="eco-device-purpose">'+label+'</span>'),label);
 for(const [id,labels] of [['home',['Квартира']],['solovky',['Квартира','Роутер']],['naumenky',['Роутер і телевізор']]]){
  m.events['svitlo:location-change']({detail:{id}});
  for(const label of labels)assert.ok(html().includes('class="eco-device-purpose">'+label+'</span>'),label);
  assert.doesNotMatch(html(),/Головний роутер|PlayStation 5 &amp; MacBook/);
 }
});

test('balanced input and output are neutral holding, not unknown',()=>{
 const readings={'dacha:d3p':{socPercent:77.1,inputW:38,outputW:38,operation:'unknown',updatedMs:Date.now()}};
 const m=mount({summary:()=>({status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}});
 const markup=m.get('eco-devices').innerHTML;
 assert.match(markup,/flow-idle flow-holding/);assert.match(markup,/Підтримує заряд/);
});

test('PowerOcean battery discharge and Solovky net output both color cards red',()=>{
 const readings={'home:po':{socPercent:61,inputW:0,outputW:365,batteryW:-365,operation:'unknown'},'solovky:d2':{socPercent:81,inputW:24,outputW:61,operation:'unknown'},'solovky:r2':{socPercent:80,operation:'unknown'}};
 const m=mount({summary:()=>({status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}});
 m.events['svitlo:location-change']({detail:{id:'home'}});
 assert.match(m.get('eco-devices').innerHTML,/eco-powerocean charge-\w+ flow-discharging/);
 assert.match(m.get('eco-devices').innerHTML,/Розряджається/);
 m.events['svitlo:location-change']({detail:{id:'solovky'}});
 assert.match(m.get('eco-devices').innerHTML,/eco-system-combined charge-\w+ flow-discharging/);
 assert.match(m.get('eco-devices').innerHTML,/додатковою батареєю/);
 assert.match(m.get('eco-devices').innerHTML,/eco-standalone[^"]*flow-idle/);
});
test('PowerOcean no grid and no solar can infer discharge, but missing battery data alone cannot',()=>{
 const r={'home:po':{socPercent:61,inputW:0,outputW:365,solarW:0,operation:'unknown'}};
 let refresh;
 const m=mount({summary:()=>({status:'live',mqttEnabled:true}),reading:k=>r[k]??null,statusFor:k=>r[k]?'live':'waiting',subscribe(fn){refresh=fn;},start(){}});
 m.events['svitlo:location-change']({detail:{id:'home'}});
 assert.match(m.get('eco-devices').innerHTML,/flow-discharging/);
 delete r['home:po'].solarW;refresh();
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/flow-discharging/);
});

test('MQTT countdown never waits indefinitely and resets after a new collection',()=>{
 const instrumented=eco.replace(/\}\)\(\);\s*$/, 'window.testPoll={pollPresentation};})();');
 const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
 const doc={getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
 const window={document:doc,addEventListener(){}};
 vm.runInNewContext(instrumented,{window,document:doc,console});
 const show=(now,extra={})=>window.testPoll.pollPresentation({mode:'worker',mqttEnabled:true,nextCollectionMs:120000,nextCheckMs:now+18000,...extra},now,null);
 assert.equal(show(60000).text,'1:00');assert.equal(show(60000,{checking:true}).text,'1:00');
 assert.equal(show(60000,{nextCollectionEstimated:true}).text,'1:00');
 assert.equal(show(130000).state,'checking');assert.equal(show(130000).text,'↻ 0:18');
 assert.equal(show(135000,{nextCheckMs:148000}).text,'↻ 0:13');
 assert.equal(show(130000,{checking:true}).text,'↻ 0:00');assert.equal(show(600000,{checking:true}).text,'! 0:00');
 assert.equal(show(130000,{nextCheckMs:null}).text,'↻ 0:00');
 assert.equal(show(180000).state,'failed');assert.equal(show(180000).text,'! 0:18');
 assert.equal(show(600000).text,'! 0:18');assert.equal(show(180000,{nextCollectionMs:240000,collectionChangedMs:179999}).state,'updated');
 assert.equal(show(180000,{nextCollectionMs:240000,collectionChangedMs:179999}).text,'1:00');
 assert.equal(show(183000,{nextCollectionMs:240000,collectionChangedMs:179999}).text,'0:57');
});
test('single capacity-weighted charge bar and compact row grouping reflect the actual four Dacha stations',()=>{
 const readings={'dacha:dp3':{socPercent:93.8,inputW:0,outputW:335,operation:'discharging'},'dacha:d3p':{socPercent:77,inputW:32,outputW:32,operation:'holding'},'dacha:d2':{socPercent:80,inputW:23,outputW:23,operation:'holding'},'dacha:r3pw':{socPercent:100,inputW:0,outputW:72,runtimeMinutes:2459,operation:'discharging'}};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),statusFor:k=>readings[k]?'live':'waiting',reading:k=>readings[k]??null,subscribe(){},start(){}});
 const markup=m.get('eco-devices').innerHTML;
 assert.equal((markup.match(/eco-layout-wide/g)||[]).length,1);assert.equal((markup.match(/eco-layout-third/g)||[]).length,3);
 assert.ok(markup.indexOf('Живлення будинку')<markup.indexOf('PlayStation 5 &amp; MacBook'));
 assert.ok(markup.indexOf('PlayStation 5 &amp; MacBook')<markup.indexOf('Головний роутер'));
 assert.ok(markup.indexOf('Головний роутер')<markup.indexOf('Додатковий роутер'));
 assert.doesNotMatch(markup,/40 год 59 хв/);assert.match(markup,/Додатковий роутер/);
 const bar=m.get('eco-location-charge-fill');
 assert.equal(bar.style.width,'91%');
 assert.equal(bar.innerHTML,'');
 assert.equal(m.get('eco-location-charge-value').textContent,'91%');
});

test('DELTA 3 Plus maintenance profile distinguishes cycling from real discharge',()=>{
 const instrumented=eco.replace(/\}\)\(\);\s*$/, 'window.testFlow={operationFromReading, runtimeReading};})();');
 const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
 const doc={getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
 const window={document:doc,addEventListener(){}};
 vm.runInNewContext(instrumented,{window,document:doc,console});
 const flow=(socPercent,inputW,outputW,key='dacha:d3p')=>window.testFlow.operationFromReading(key,{socPercent,inputW,outputW,updatedMs:Date.now(),operation:'unknown'});
 for(const [soc,i,o] of [[80,20,30],[77,100,20],[76.9,15,20]]){
  const r=flow(soc,i,o);assert.equal(r.state,'holding');assert.equal(r.maintenance,true);
 }
 for(const soc of [80.1,85,95,99.9,100]){const r=flow(soc,200,20);assert.equal(r.state,'charging');assert.notEqual(r.maintenance,true);}
 assert.equal(flow(95,20,30).state,'discharging');
 assert.equal(flow(100,32,32).state,'holding');
 assert.equal(flow(79,0,30).state,'discharging');
 const zero=flow(79,0,0);assert.equal(zero.state,'holding');assert.equal(zero.restingAtLimit,true);assert.equal(zero.maintenance,true);
 assert.equal(flow(80,12,100).state,'discharging');
 assert.equal(flow(75,12,30).state,'discharging');
 assert.equal(flow(75,100,20).state,'charging');
 assert.equal(flow(79,20,30,'dacha:d2').state,'discharging');
 assert.equal(flow(79,null,30).state,'unknown');
 assert.equal(window.testFlow.runtimeReading({id:'d3p',maintenance:true,inputW:20,outputW:30,runtimeMinutes:1000},1024,79).minutes,null);
});
test('DELTA 3 Plus maintenance card remains neutral with real watts and SOC',()=>{
 const r={'dacha:d3p':{socPercent:78,inputW:20,outputW:32,operation:'discharging',runtimeMinutes:500}};
 let refresh;
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>r[k]??null,statusFor:k=>r[k]?'live':'waiting',subscribe(fn){refresh=fn;},start(){}});
 let markup=m.get('eco-devices').innerHTML;
 assert.match(markup,/flow-idle flow-holding/);assert.match(markup,/Підтримує заряд/);assert.match(markup,/Підтримка ліміту 80%/);
 assert.doesNotMatch(markup,/Автономність/);
 assert.match(markup,/78%/);assert.match(markup,/20 W/);assert.match(markup,/32 W/);
 r['dacha:d3p'].inputW=0;refresh();markup=m.get('eco-devices').innerHTML;
 assert.match(markup,/flow-discharging/);assert.match(markup,/Розряджається/);
});

test('location navigation rereads the current cache and requests telemetry without page reload',()=>{
 const readings={'dacha:dp3':{socPercent:80,inputW:0,outputW:200}};
 const calls=[];let subscriber;
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(fn){subscriber=fn;},start(){},refreshForLocation(keys){calls.push([...keys]);}});
 // New data can be in the transport cache before the coalesced UI notification.
 readings['home:po']={socPercent:61,inputW:0,outputW:365,batteryW:-365,operation:'discharging'};
 m.events['svitlo:location-change']({detail:{id:'home'}});
 assert.match(m.get('eco-devices').innerHTML,/61%/);
 assert.match(m.get('eco-devices').innerHTML,/flow-discharging/);
 assert.deepEqual(calls[0],['home:po']);
 m.events['svitlo:location-change']({detail:{id:'dacha'}});
 assert.match(m.get('eco-devices').innerHTML,/80%/);
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/PowerOcean/);
 delete readings['home:po'];
 m.events['svitlo:location-change']({detail:{id:'home'}});
 assert.match(m.get('eco-devices').innerHTML,/Немає свіжих даних/);
 readings['home:po']={socPercent:72,inputW:1000,outputW:365,batteryW:635};
 subscriber({kind:'poll',checkId:1});
 assert.match(m.get('eco-devices').innerHTML,/72%/);
 assert.match(m.get('eco-devices').innerHTML,/flow-charging/);
 m.events['svitlo:location-change']({detail:{id:'invalid'}});
 assert.equal(m.root.dataset.location,'home');
});

test('autonomy audit uses measured net deficit, rejects capped provider time, and hides balanced flow',()=>{
 const instrumented=eco.replace(/\}\)\(\);\s*$/, 'window.testRuntime=runtimeReading;})();');
 const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
 const doc={getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
 const window={document:doc,addEventListener(){}};
 vm.runInNewContext(instrumented,{window,document:doc,console});
 const calc=(inputW,outputW,runtimeMinutes,operation='discharging')=>window.testRuntime({id:'d2',inputW,outputW,runtimeMinutes,operation},1000,80).minutes;
 assert.equal(calc(20,60,null),1020);
 assert.equal(calc(0,80,5939),510);
 assert.equal(calc(20,60,1000),1000);
 assert.equal(calc(20,60,5000),1020);
 assert.equal(calc(60,60,500),null);
 assert.equal(calc(60,61,500),null);
 assert.equal(calc(80,60,500,'charging'),null);
 assert.equal(calc(null,60,null),null);
});

test('missing station after low discharging SOC stays visible as estimated empty, not live',()=>{
 const readings={'dacha:dp3':{socPercent:60,inputW:0,outputW:300},'dacha:r3pw':{socPercent:4,inputW:0,outputW:50,updatedMs:Date.now()}};
 let refresh;const m=mount({summary:()=>({status:'live',mode:'worker',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'stale',subscribe(fn){refresh=fn;},start(){}});
 delete readings['dacha:r3pw'];refresh();
 const markup=m.get('eco-devices').innerHTML;
 assert.match(markup,/Повна розрядка/);assert.match(markup,/останній заряд 4%/);assert.match(markup,/data-eco-soc="0"/);
 assert.match(m.get('eco-status-detail').textContent,/ймовірна повна розрядка/);
 readings['dacha:r3pw']={socPercent:12,inputW:100,outputW:0,updatedMs:Date.now()+1000};refresh();
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/Повна розрядка/);
 delete readings['dacha:r3pw'];refresh();assert.doesNotMatch(m.get('eco-devices').innerHTML,/Повна розрядка/);
});
test('low charge without discharge or global connection loss does not invent zero',()=>{
 const readings={'dacha:dp3':{socPercent:60,inputW:0,outputW:300},'dacha:r3pw':{socPercent:5,inputW:100,outputW:0,updatedMs:Date.now()}};
 let refresh;const m=mount({summary:()=>({status:'live',mode:'worker',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'stale',subscribe(fn){refresh=fn;},start(){}});
 delete readings['dacha:r3pw'];refresh();assert.doesNotMatch(m.get('eco-devices').innerHTML,/Повна розрядка/);
 readings['dacha:r3pw']={socPercent:3,inputW:0,outputW:40,updatedMs:Date.now()+1000};refresh();
 delete readings['dacha:r3pw'];delete readings['dacha:dp3'];refresh();assert.doesNotMatch(m.get('eco-devices').innerHTML,/Повна розрядка/);
});

test('explanatory text is available through compact help controls instead of depletion footnotes',()=>{
 const r={'dacha:dp3':{socPercent:60,inputW:0,outputW:300,runtimeMinutes:300},'dacha:r3pw':{socPercent:4,inputW:0,outputW:50,updatedMs:Date.now()}};
 let refresh;const m=mount({summary:()=>({status:'live',mode:'worker',mqttEnabled:true}),reading:k=>r[k]??null,statusFor:k=>r[k]?'live':'stale',subscribe(fn){refresh=fn;},start(){}});
 delete r['dacha:r3pw'];refresh();const markup=m.get('eco-devices').innerHTML;
 assert.match(markup,/data-site-help="Ймовірна повна розрядка[^"]*останній заряд 4%/);
 assert.doesNotMatch(markup,/<div class="eco-api-note">Ймовірна повна розрядка/);
 assert.match(markup,/data-site-help="Прогноз EcoFlow"/);assert.doesNotMatch(markup,/<small>Прогноз EcoFlow<\/small>/);
 assert.match(index,/id="siteHelpPopover" role="tooltip" hidden/);
});

test('server low-SOC history renders depletion without prior browser readings',()=>{
 const readings={'dacha:dp3':{socPercent:60,inputW:0,outputW:300}};
 let refresh;let last={soc:4,at:Date.now()-300000,draining:true};
 const m=mount({summary:()=>({status:'live',mode:'worker',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'stale',lastKnownFor:k=>k==='dacha:r3pw'?last:null,subscribe(fn){refresh=fn;},start(){}});
 assert.match(m.get('eco-devices').innerHTML,/Повна розрядка/);
 last={soc:70,at:Date.now()-1000,draining:true};refresh();
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/Повна розрядка/);
});

test('monitor help uses compact rows and charging/discharging motion excludes idle and depleted stations',()=>{
 const readings={'dacha:dp3':{socPercent:60,inputW:0,outputW:300,source:'private-mqtt',updatedMs:Date.now()},'dacha:d2':{socPercent:60,inputW:500,outputW:0,source:'private-mqtt',updatedMs:Date.now()},'dacha:d3p':{socPercent:80,inputW:0,outputW:0,source:'private-mqtt',updatedMs:Date.now()}};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true,nextCollectionMs:Date.now()+120000}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',lastKnownFor:k=>k==='dacha:r3pw'?{soc:4,at:Date.now()-300000,draining:true}:null,subscribe(){},start(){}});
 const rows=JSON.parse(m.get('eco-status-detail').dataset.helpRows);
 assert.equal(rows[0][1],'Станції: 3/4');
 assert.ok(rows.some(([k,v])=>k==='Інтервал збору'&&v==='2 хв'));
 assert.ok(rows.some(([k,v])=>k==='↻ / !'&&v==='До перевірки кешу'));
 const markup=m.get('eco-devices').innerHTML;
 assert.equal((markup.match(/eco-flow-motion/g)||[]).length,2);
 assert.match(markup,/aria-controls="siteHelpPopover">i<\/button>/);
 assert.doesNotMatch(index,/aria-controls="siteHelpPopover">\?<\/button>/);
});

test('charging forecast uses full system capacity, net power and signed PowerOcean battery power',()=>{
 const instrumented=eco.replace(/\}\)\(\);\s*$/, 'window.testCharge=chargeForecast;})();');
 const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
 const doc={getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
 const window={document:doc,addEventListener(){}};
 vm.runInNewContext(instrumented,{window,document:doc,console});
 const calc=(d,cap,pct)=>window.testCharge({id:'d2',operation:'charging',...d},cap,pct)?.minutes??null;
 assert.equal(calc({inputW:1531,outputW:0},8192,37.4),201);
 assert.equal(calc({inputW:1500,outputW:0,chargeMinutes:218},8192,40),218);
 assert.equal(calc({inputW:1531,outputW:0,chargeMinutes:5939},8192,37.4),201);
 assert.equal(calc({inputW:1531,outputW:0,chargeMinutes:0},8192,37.4),201);
 assert.equal(calc({inputW:100,outputW:100,chargeMinutes:218},1000,50),null);
 assert.equal(calc({inputW:150,outputW:0},286,61),45);
 assert.equal(calc({inputW:500,outputW:200},1000,50),100);
 assert.equal(calc({id:'po',inputW:1000,outputW:300,batteryW:500},5000,80),120);
 assert.equal(calc({id:'po',inputW:1000,outputW:300},5000,80),null);
 assert.equal(calc({inputW:100,outputW:null},1000,50),null);
 assert.equal(calc({inputW:100,outputW:100},1000,50),null);
 assert.equal(calc({inputW:100,outputW:0},1000,100),null);
 assert.equal(calc({inputW:100,outputW:0,maintenance:true},1000,78),null);
 assert.equal(calc({inputW:100,outputW:0,depleted:true},1000,0),null);
 assert.equal(calc({inputW:0,outputW:100,operation:'discharging'},1000,50),null);
});
test('charging cards show compact time to 100 percent and idle cards omit it',()=>{
 const readings={'dacha:dp3':{socPercent:37.4,inputW:1531,outputW:0},'dacha:r3pw':{socPercent:61,inputW:150,outputW:0},'dacha:d2':{socPercent:80,inputW:85,outputW:85},'dacha:d3p':{socPercent:78,inputW:0,outputW:0},'home:po':{socPercent:80,inputW:1000,outputW:300,batteryW:500}};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}});
 const markup=m.get('eco-devices').innerHTML;
 assert.equal((markup.match(/class="eco-device-stat eco-charge-forecast"/g)||[]).length,1);assert.equal((markup.match(/class="eco-compact-forecast eco-compact-charge-forecast"/g)||[]).length,1);
 assert.match(markup,/3 год 21 хв/);assert.match(markup,/45 хв/);
 m.events['svitlo:location-change']({detail:{id:'home'}});
 assert.match(m.get('eco-devices').innerHTML,/eco-charge-forecast/);
 assert.match(m.get('eco-devices').innerHTML,/2 год/);
});

test('native charging forecast is preferred and calculation remains fallback',()=>{
 const readings={'dacha:dp3':{socPercent:40,inputW:1500,outputW:0,chargeMinutes:218},'dacha:r3pw':{socPercent:61,inputW:150,outputW:0}};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}});
 const markup=m.get('eco-devices').innerHTML;
 assert.match(markup,/До завершення/);assert.match(markup,/3 год 38 хв/);
 assert.match(markup,/До 100%/);assert.match(markup,/45 хв/);
 assert.match(markup,/Прогноз EcoFlow до завершення/);
});

test('directional entrance follows measured status and aggregate net, without inventing charge',()=>{
 const instrumented=eco.replace(/\}\)\(\);\s*$/, 'window.testEntrance={energyDirection,aggregateDirection,entranceFrames};})();');
 const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
 const doc={getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
 const window={document:doc,addEventListener(){}};
 vm.runInNewContext(instrumented,{window,document:doc,console});
 const {energyDirection,aggregateDirection,entranceFrames}=window.testEntrance;
 const up={pct:40,operation:'charging',inputW:1500,outputW:0},down={pct:80,operation:'discharging',inputW:0,outputW:500};
 assert.equal(energyDirection(up),'up');assert.equal(energyDirection(down),'down');
 assert.equal(energyDirection({...down,estimated:true}),'idle');
 assert.equal(energyDirection({...up,maintenance:true}),'idle');
 assert.equal(aggregateDirection([up,down]),'up');
 assert.equal(aggregateDirection([{...up,inputW:300},down]),'down');
 assert.equal(aggregateDirection([{...up,inputW:500},down]),'idle');
 assert.equal(aggregateDirection([up,{...down,pct:null}]),'idle');
 assert.equal(aggregateDirection([{id:'po',pct:40,operation:'discharging',batteryW:-100}]),'down');
 assert.equal(entranceFrames(40,'up')[0].width,'0%');
 assert.equal(entranceFrames(40,'up')[1].width,'40%');
 assert.equal(entranceFrames(80,'down')[0].width,'100%');
 assert.equal(entranceFrames(80,'down')[1].width,'80%');
 assert.equal(entranceFrames(100,'down'),null);assert.equal(entranceFrames(0,'up'),null);
 assert.equal(entranceFrames(0,'down')[1].width,'0%');
 assert.equal(entranceFrames(50,'idle'),null);
});
test('rendered energy tracks reflect station and location direction',()=>{
 const readings={'dacha:dp3':{socPercent:45,inputW:1497,outputW:0},'dacha:r3pw':{socPercent:82,inputW:150,outputW:0},'dacha:d2':{socPercent:81,inputW:95,outputW:95},'dacha:d3p':{socPercent:77.3,inputW:0,outputW:0}};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}});
 const markup=m.get('eco-devices').innerHTML;
 assert.equal((markup.match(/data-energy-direction="up"/g)||[]).length,2);
 assert.equal((markup.match(/data-energy-direction="idle"/g)||[]).length,2);
 assert.equal(m.get('eco-location-charge-track').dataset.energyDirection,'up');
});

test('entrance waits for each visible bar, survives redraws and runs only once',()=>{
 const instrumented=eco.replace(/\}\)\(\);\s*$/, 'window.testEntrance=playEnergyEntrance;})();');
 const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
 const doc={getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
 let reduced=false,observer;
 class Observer{
   constructor(callback,options){this.callback=callback;this.options=options;this.targets=new Set();observer=this;}
   observe(t){this.targets.add(t);}
   unobserve(t){this.targets.delete(t);}
   emit(t,ratio){this.callback([{target:t,isIntersecting:ratio>0,intersectionRatio:ratio}]);}
 }
 const window={document:doc,addEventListener(){},matchMedia:()=>({matches:reduced}),requestAnimationFrame:()=>1,IntersectionObserver:Observer};
 vm.runInNewContext(instrumented,{window,document:doc,console});
 const calls=[];
 function track(name,pct,direction){
   const t=new Element(name),fill=new Element(name+'fill');
   t.dataset.energyDirection=direction;t.setAttribute('aria-label',name);
   if(pct!==null)t.setAttribute('aria-valuenow',pct);
   fill.animate=(frames,options)=>{calls.push({name,frames,options});return {cancel(){}};};
   t.querySelector=()=>fill;return t;
 }
 const up=track('up',45,'up'),down=track('down',30,'down'),idle=track('idle',80,'idle'),unknown=track('unknown',null,'up');
 const total=track('eco-location-charge-track',55,'up');
 nodes.set('eco-location-charge-track',total);
 let tracks=[up,down,idle,unknown];
 get('eco-devices').querySelectorAll=()=>tracks;
 get('eco-location-summary').hidden=false;
 window.testEntrance('dacha',true);
 assert.equal(calls.length,0);assert.equal(observer.options.threshold,.5);
 assert.equal(up.dataset.energyEntrance,'up');assert.equal(down.dataset.energyEntrance,'down');
 assert.equal(idle.dataset.energyEntrance,undefined);
 assert.equal(observer.targets.has(unknown),false);
 observer.emit(up,0);observer.emit(up,.2);assert.equal(calls.length,0);
 observer.emit(up,1);assert.equal(calls.length,1);assert.equal(calls[0].frames[0].width,'0%');
 assert.equal(calls[0].options.duration,1100);assert.equal(calls[0].options.delay,undefined);
 assert.equal(up.dataset.energyEntrance,undefined);
 observer.emit(up,1);assert.equal(calls.length,1);
 // Background telemetry replaces an off-screen card before it enters.
 const newDown=track('down',25,'down');tracks=[up,newDown,idle,unknown];
 window.testEntrance('dacha',true);assert.equal(observer.targets.has(down),false);
 observer.emit(down,1);assert.equal(calls.length,1);
 observer.emit(newDown,1);assert.equal(calls.length,2);
 assert.equal(calls[1].frames[0].width,'100%');assert.equal(calls[1].frames[1].width,'25%');
 observer.emit(idle,1);assert.equal(calls.length,2);
 observer.emit(total,1);assert.equal(calls.length,3);assert.equal(calls[2].name,'eco-location-charge-track');
 window.testEntrance('dacha',true);assert.equal(calls.length,3);
 unknown.setAttribute('aria-valuenow','25');window.testEntrance('dacha',true);
 assert.equal(calls.length,3);assert.equal(observer.targets.has(unknown),true);
 reduced=true;window.testEntrance('dacha',true);
 assert.equal(observer.targets.size,0);assert.equal(unknown.dataset.energyEntrance,undefined);
 observer.emit(unknown,1);assert.equal(calls.length,3);
});

test('charge deadline uses time until outage, not its duration, and honors configured 80% limit',()=>{
 const readings={'dacha:dp3':{socPercent:58,inputW:1497,outputW:0,chargeMinutes:159},'dacha:d3p':{socPercent:50,inputW:600,outputW:0}};
 let context={minutes:120,current:false,nextStartMinutes:205,nextStartLabel:'22:00'};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}},()=>context);
 const html=()=>m.get('eco-devices').innerHTML;
 assert.match(html(),/Встигне до 22:00<\/strong><small class="eco-outage-detail">Запас: 46 хв/);
 assert.match(html(),/До 80%/);
 assert.match(html(),/Ціль: 80%/);
 context={minutes:120,current:false,nextStartMinutes:114,nextStartLabel:'20:29'};
 m.events['svitlo:outage-update']({});
 assert.match(html(),/Не встигне до 20:29<\/strong><small class="eco-outage-detail">Бракує: 45 хв/);
 context={minutes:120,current:false,nextStartMinutes:114,nextStartLabel:'00:30 завтра'};
 m.events['svitlo:outage-update']({});
 assert.match(html(),/Не встигне до 00:30 завтра/);
 context={minutes:120,current:true,nextStartMinutes:null};
 m.events['svitlo:outage-update']({});
 assert.match(html(),/Триває відключення/);
 assert.doesNotMatch(html(),/Встигне до \d{2}:\d{2}/i);
 context=null;
 m.events['svitlo:outage-update']({});
 assert.match(html(),/Час відключення невідомий/);
});

test('emergency preserves charge and discharge comparisons and labels them conditional',()=>{
 const readings={'dacha:dp3':{socPercent:50.9,inputW:0,outputW:376,runtimeMinutes:604},'dacha:r3pw':{socPercent:50,inputW:150,outputW:0,chargeMinutes:55}};
 let context={minutes:263,current:true,nextStartMinutes:600,nextStartLabel:'05:07 завтра',emergency:true};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}},()=>context);
 const html=()=>m.get('eco-devices').innerHTML;
 assert.match(html(),/Орієнтовно за графіком<\/span><strong>Вистачить/);
 assert.match(html(),/До світла за планом: 4 год 23 хв/);
 assert.match(html(),/Запас: 5 год 41 хв/);
 assert.match(html(),/eco-compact-charge-forecast/);
 assert.doesNotMatch(html(),/data-site-help="[^"]*Орієнтовно за графіком: Встигне до 05:07 завтра/);
 context={minutes:263,current:false,nextStartMinutes:30,nextStartLabel:'19:37',emergency:true};
 m.events['svitlo:outage-update']({});
 assert.doesNotMatch(html(),/Не встигне до 19:37/);
 context={...context,emergency:false};
 m.events['svitlo:outage-update']({});
 assert.doesNotMatch(html(),/data-site-help="[^"]*Орієнтовно за графіком: Не встигне до 19:37/);
 assert.match(html(),/За графіком<\/span><strong>Вистачить/);
});

test('portable stations share SOC structure, forecast tiles and omit approximation signs',()=>{
 const readings={'dacha:dp3':{socPercent:45.9,inputW:0,outputW:274,runtimeMinutes:730},'dacha:r3pw':{socPercent:62,inputW:0,outputW:75,runtimeMinutes:128}};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}},()=>({minutes:199,current:true}));
 const html=m.get('eco-devices').innerHTML;
 assert.equal((html.match(/eco-system-combined-charge eco-portable-charge/g)||[]).length,2);
 assert.equal((html.match(/class="eco-system-total"/g)||[]).length,2);
 assert.match(html,/Залишок: [\s\S]*3[\s\u00a0\u202f]760/);
 assert.match(html,/Залишок: [\s\S]*177/);
 assert.match(html,/Вистачить/);
 assert.doesNotMatch(html,/Не вистачить/);
 assert.doesNotMatch(html,/≈/);
});

test('PowerOcean history keeps a visible card without live status or stale autonomy and restores fresh data',()=>{
 const at=Date.now()-300000;let fresh=null,cache={socPercent:61,inputW:0,outputW:365,batteryW:-365,updatedMs:at};
 let refresh;
 const live={summary:()=>({mode:'worker',mqttEnabled:true,status:fresh?'live':'stale'}),reading:k=>k==='home:po'?fresh:null,
 statusFor:k=>k==='home:po'&&fresh?'live':'stale',cachedPowerOcean:()=>cache,subscribe(fn){refresh=fn;},start(){}};
 const m=mount(live,()=>({minutes:150,current:true}));
 m.events['svitlo:location-change']({detail:{id:'home'}});
 const html=()=>m.get('eco-devices').innerHTML;
 assert.match(html(),/eco-cached-powerocean/);assert.match(html(),/Застарілі дані/);assert.match(html(),/61%/);assert.match(html(),/365 W/);
 assert.match(html(),/Останнє вимірювання/);assert.doesNotMatch(html(),/eco-autonomy-runtime|eco-flow-motion|eco-pending/);
 assert.equal(m.get('eco-location-charge-value').textContent,'—');
 fresh={socPercent:58,inputW:0,outputW:300,batteryW:-300,updatedMs:Date.now(),source:'private-mqtt'};refresh();
 assert.doesNotMatch(html(),/eco-cached-powerocean/);assert.match(html(),/58%/);assert.match(html(),/eco-autonomy-runtime/);
 fresh=null;cache=null;refresh();assert.match(html(),/eco-pending/);
});

test('zero external watts have neutral holding label without ETA; future low-load forecast is conditional',()=>{
 const now=Date.now();
 const readings={'dacha:dp3':{socPercent:29.1,inputW:0,outputW:0,runtimeMinutes:500,updatedMs:now},
 'dacha:r3pw':{socPercent:4,inputW:0,outputW:0,runtimeMinutes:70,updatedMs:now-600000}};
 let refresh;let context={minutes:240,current:false};
 const m=mount({summary:()=>({mode:'worker',mqttEnabled:true,status:'live'}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(fn){refresh=fn;},start(){}},()=>context);
 const html=()=>m.get('eco-devices').innerHTML;
 assert.match(html(),/Підтримує заряд/);assert.doesNotMatch(html(),/Автономність|Не вистачить/);
 readings['dacha:r3pw']={socPercent:3,inputW:0,outputW:0,runtimeMinutes:52,updatedMs:now};refresh();
 assert.match(html(),/Низьке навантаження/);assert.match(html(),/Автономність · EcoFlow/);
 assert.match(html(),/52 хв/);assert.doesNotMatch(html(),/Якщо заряд не зміниться|Наступне відключення: 4 год/);
 assert.doesNotMatch(html(),/Бракує: 3 год 8 хв/);assert.equal((html().match(/>Підтримує заряд/g)||[]).length,1);
 context={minutes:40,current:true};m.events['svitlo:outage-update']({});
 assert.doesNotMatch(html(),/Вистачить|Якщо заряд не зміниться/);
 readings['dacha:r3pw']={socPercent:3,inputW:100,outputW:0,updatedMs:now+1000};refresh();
 assert.match(html(),/Заряджається/);assert.doesNotMatch(html(),/Низьке навантаження/);
});
test('prior active discharge is not mistaken for zero-watt low load',()=>{
 const now=Date.now();const readings={'dacha:r3pw':{socPercent:10,inputW:0,outputW:75,updatedMs:now-600000}};
 let refresh;const m=mount({summary:()=>({mode:'worker',mqttEnabled:true,status:'live'}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(fn){refresh=fn;},start(){}},()=>({minutes:240,current:false}));
 readings['dacha:r3pw']={socPercent:3,inputW:0,outputW:0,runtimeMinutes:52,updatedMs:now};refresh();
 assert.match(m.get('eco-devices').innerHTML,/Підтримує заряд/);
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/Низьке навантаження|Автономність|Не вистачить/);
});

test('Dacha separates primary home reserve from downstream UPS without counting them as house reserve',()=>{
 const readings={'dacha:dp3':{socPercent:62,inputW:0,outputW:335},'dacha:d3p':{socPercent:80,inputW:32,outputW:32},'dacha:d2':{socPercent:80,inputW:23,outputW:23},'dacha:r3pw':{socPercent:80,inputW:10,outputW:10}};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}});
 const html=m.get('eco-devices').innerHTML;
 assert.ok(html.indexOf('Живлення будинку')<html.indexOf('class="eco-power-separator"'));
 assert.ok(html.indexOf('class="eco-power-separator"')<html.indexOf('PlayStation 5 &amp; MacBook'));
 assert.ok(html.indexOf('PlayStation 5 &amp; MacBook')<html.indexOf('Головний роутер'));
 assert.ok(html.indexOf('Головний роутер')<html.indexOf('Додатковий роутер'));
 assert.equal((html.match(/class="eco-power-separator"/g)||[]).length,1);
 assert.doesNotMatch(html,/eco-power-group|>Локальні ДБЖ<|>Основне живлення будинку</);
 assert.match(html,/data-site-help="[^"]*AC заряджання до 2 900 W/);
 assert.match(html,/aria-label="Схема резервного живлення Дачі"/);
 assert.match(html,/data-site-help="[^"]*CEE 16 А \(IEC 60309\)/);
 assert.equal(m.get('eco-location-summary').hidden,false);
 m.events['svitlo:location-change']({detail:{id:'home'}});
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/eco-power-separator|Схема резервного живлення Дачі/);
});

test('RIVER 3 Wireless display name keeps telemetry key and capacity',()=>{
 const readings={'dacha:r3pw':{socPercent:62,inputW:0,outputW:75,runtimeMinutes:128}};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}});
 const html=m.get('eco-devices').innerHTML;
 assert.match(html,/RIVER 3 Wireless/);assert.doesNotMatch(html,/RIVER 3 Plus Wireless/);assert.match(html,/286 Wh/);assert.match(html,/62%/);
});

test('Dacha secondary layout stays three compact cards across charge, discharge and idle, with complete forecasts in info',()=>{
 const readings={'dacha:dp3':{socPercent:60,inputW:0,outputW:300,runtimeMinutes:500},'dacha:r3pw':{socPercent:61,inputW:150,outputW:0,chargeMinutes:45},'dacha:d3p':{socPercent:70,inputW:0,outputW:300,runtimeMinutes:110},'dacha:d2':{socPercent:80,inputW:23,outputW:23}};
 let refresh;const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(fn){refresh=fn;},start(){}},()=>({minutes:240,current:false,nextStartMinutes:100,nextStartLabel:'22:00'}));
 const html=()=>m.get('eco-devices').innerHTML;
 const check=()=>{const cards=html().match(/<article[^>]*eco-secondary-card[^>]*>[\s\S]*?<\/article>/g)||[];assert.equal(cards.length,3);for(const c of cards){assert.match(c,/eco-layout-third/);assert.doesNotMatch(c,/eco-layout-wide|eco-layout-half|eco-device-stat eco-autonomy|eco-device-stat eco-charge-forecast/);assert.match(c,/Вхід/);assert.match(c,/Вихід/);}return cards;};
 const [d3,d2,river]=check();assert.match(d3,/DELTA 3 Plus/);assert.match(d2,/Головний роутер/);assert.match(river,/RIVER 3 Wireless/);assert.match(river,/eco-compact-charge-forecast/);assert.match(river,/data-site-help="Час за даними EcoFlow\."/);assert.match(d3,/eco-compact-runtime/);assert.match(d3,/data-site-help="Час за даними EcoFlow\."/);assert.doesNotMatch(river+d3,/Встигне|Не вистачить|Запас:|Бракує:/);assert.doesNotMatch(d2,/eco-compact-forecast/);
 readings['dacha:r3pw']={socPercent:80,inputW:10,outputW:10};readings['dacha:d2']={socPercent:70,inputW:0,outputW:60};refresh();check();
 assert.equal((html().match(/eco-layout-wide/g)||[]).length,1);
});

test('Dacha UPS near full or planned 80 percent share maintenance state without fabricated watts or ETA',()=>{
 const now=Date.now();const readings={'dacha:r3pw':{socPercent:100,inputW:0,outputW:0,updatedMs:now-600000},'dacha:d3p':{socPercent:78.1,inputW:0,outputW:0,runtimeMinutes:3108,updatedMs:now-600000},'dacha:d2':{socPercent:80,inputW:0,outputW:0,runtimeMinutes:5106,updatedMs:now-600000},'dacha:dp3':{socPercent:80,inputW:0,outputW:0,updatedMs:now-600000}};
 let refresh;const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(fn){refresh=fn;},start(){}});
 const html=()=>m.get('eco-devices').innerHTML;
 assert.equal((html().match(/>Підтримує заряд/g)||[]).length,4);assert.doesNotMatch(html(),/51 год 48 хв|85 год 6 хв/);assert.match(html(),/Це не підтверджує наявність зовнішньої мережі/);
 readings['dacha:d2']={socPercent:78,inputW:0,outputW:0,runtimeMinutes:100,updatedMs:now};readings['dacha:r3pw']={socPercent:100,inputW:0,outputW:75,updatedMs:now};readings['dacha:d3p']={socPercent:65,inputW:150,outputW:0,updatedMs:now};refresh();
 assert.equal((html().match(/>Підтримує заряд/g)||[]).length,2);assert.doesNotMatch(html(),/Низьке навантаження/);assert.match(html(),/Розряджається/);assert.match(html(),/Заряджається/);
});

test('brief station gap preserves compact position and last readings but not live predictions or aggregate',()=>{
 const readings={'dacha:dp3':{socPercent:60,inputW:0,outputW:300},'dacha:r3pw':{socPercent:4,inputW:0,outputW:75,runtimeMinutes:10},'dacha:d3p':{socPercent:80,inputW:10,outputW:10},'dacha:d2':{socPercent:80,inputW:10,outputW:10}};
 let refresh,grace=null;
 const live={summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'stale',graceReading:k=>k==='dacha:r3pw'?grace:null,lastKnownFor:k=>k==='dacha:r3pw'?{at:Date.now()-241000,soc:4,draining:true}:null,subscribe(fn){refresh=fn;},start(){}};
 const m=mount(live,()=>({minutes:120,current:true}));
 const html=()=>m.get('eco-devices').innerHTML;
 const card=()=>html().match(/<article[^>]*eco-secondary-card[^>]*>[\s\S]*?RIVER 3 Wireless[\s\S]*?<\/article>/)?.[0]||'';
 assert.match(card(),/eco-compact-runtime/);
 grace={...readings['dacha:r3pw'],updatedMs:Date.now()-241000};delete readings['dacha:r3pw'];refresh();
 assert.equal((html().match(/eco-secondary-card/g)||[]).length,3);
 assert.match(card(),/eco-grace-card/);assert.match(card(),/Оновлюється/);assert.match(card(),/4%/);assert.match(card(),/75 W/);
 assert.doesNotMatch(card(),/eco-compact-runtime|Повна розрядка|eco-flow-motion/);assert.doesNotMatch(html(),/class="eco-pending"/);
 assert.match(m.get('eco-data-coverage').textContent,/3\/4/);
 readings['dacha:r3pw']={socPercent:3,inputW:0,outputW:75,runtimeMinutes:8};grace=null;refresh();
 assert.equal((html().match(/eco-secondary-card/g)||[]).length,3);
 assert.doesNotMatch(card(),/eco-grace-card|Оновлюється/);assert.match(card(),/3%/);
 delete readings['dacha:r3pw'];live.lastKnownFor=()=>null;refresh();
 assert.match(html(),/class="eco-pending"/);
});

test('Dacha primary reserve treats small net draw as neutral without hiding real watts or house discharge',()=>{
 const readings={'dacha:dp3':{socPercent:99.4,inputW:0,outputW:7,runtimeMinutes:5500}};
 let refresh;
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(fn){refresh=fn;},start(){}},()=>({minutes:107,current:true}));
 const html=()=>m.get('eco-devices').innerHTML;
 const primary=()=>html().match(/<article[^>]*eco-system-paired[^>]*>[\s\S]*?<\/article>/)?.[0]||'';
 for(const [inputW,outputW] of [[0,7],[0,50],[150,190]]){
  readings['dacha:dp3']={socPercent:99.4,inputW,outputW};refresh();
  assert.match(primary(),/flow-idle flow-holding/);assert.match(primary(),/Низьке навантаження/);
  assert.match(primary(),new RegExp(outputW+' W'));assert.doesNotMatch(primary(),/eco-autonomy-runtime|eco-flow-motion|Розряджається/);
 }
 for(const outputW of [51,150,376]){
  readings['dacha:dp3']={socPercent:95,inputW:0,outputW};refresh();
  assert.match(primary(),/flow-discharging/);assert.match(primary(),/Розряджається/);assert.match(primary(),/eco-autonomy-runtime/);
 }
 readings['dacha:dp3']={socPercent:95,inputW:150,outputW:7};refresh();
 assert.match(primary(),/flow-charging/);assert.match(primary(),/До 100%/);
 readings['dacha:dp3']={socPercent:95,inputW:0,outputW:0};refresh();
 assert.match(primary(),/Підтримує заряд/);
 readings['dacha:r3pw']={socPercent:90,inputW:0,outputW:7};refresh();
 const river=html().match(/<article[^>]*eco-secondary-card[^>]*>[\s\S]*?<\/article>/)?.[0]||'';
 assert.match(river,/flow-discharging/);
});

test('DP3 renders the shared server mode even when local watt thresholds would disagree',()=>{
 const readings={'dacha:dp3':{socPercent:60,inputW:18,outputW:0,operation:'charging',flowVersion:1}};
 let refresh;
 const m=mount({summary:()=>({mode:'worker',mqttEnabled:true,status:'live'}),reading:k=>readings[k]??null,statusFor:k=>readings[k]?'live':'waiting',subscribe(fn){refresh=fn;},start(){}});
 const html=()=>m.get('eco-devices').innerHTML;
 assert.match(html(),/eco-operation-charging/);
 readings['dacha:dp3']={socPercent:60,inputW:0,outputW:40,operation:'discharging',flowVersion:1};refresh();
 assert.match(html(),/eco-operation-discharging/);
 readings['dacha:dp3']={socPercent:60,inputW:18,outputW:0,operation:'charging'};refresh();
 assert.match(html(),/eco-operation-holding/);
 readings['dacha:dp3']={socPercent:60,inputW:1500,outputW:0,operation:'unknown',flowVersion:1};refresh();
 assert.match(html(),/eco-operation-unknown/);
});


test('actual graph receives the same holding state as the rendered EcoFlow card, only while fresh',()=>{
 const now=Date.now(),key='dacha:dp3';
 const readings={[key]:{socPercent:99,inputW:0,outputW:0,operation:'holding',flowVersion:1,updatedMs:now,source:'private-mqtt'}};
 let refresh;let status='live';
 const m=mount({summary:()=>({mode:'worker',mqttEnabled:true,status:'live'}),reading:k=>readings[k]??null,statusFor:k=>k===key?status:'waiting',subscribe(fn){refresh=fn;},start(){}});
 assert.match(m.get('eco-devices').innerHTML,/Підтримує заряд/);
 assert.equal(m.window.NasheSvitloActualFlow(key).state,'holding');
 readings[key]={...readings[key],inputW:0,outputW:100,operation:'discharging'};refresh();
 assert.equal(m.window.NasheSvitloActualFlow(key).state,'discharging');
 readings[key]={...readings[key],updatedMs:now-241000};assert.equal(m.window.NasheSvitloActualFlow(key),null);
 readings[key]={...readings[key],updatedMs:now,estimated:true};assert.equal(m.window.NasheSvitloActualFlow(key),null);
 status='stale';readings[key]={...readings[key],estimated:false};assert.equal(m.window.NasheSvitloActualFlow(key),null);
});

test('PowerOcean card and live graph use balanced charging direction despite opposite battery field',()=>{
 const key='home:po',now=Date.now(),r={socPercent:82,inputW:686,outputW:209,solarW:0,batteryW:-477,operation:'discharging',updatedMs:now,source:'private-mqtt'};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>k===key?r:null,statusFor:k=>k===key?'live':'waiting',subscribe(){},start(){}});
 m.events['svitlo:location-change']({detail:{id:'home'}});
 assert.match(m.get('eco-devices').innerHTML,/flow-charging/);
 assert.equal(m.window.NasheSvitloActualFlow(key).state,'charging');
});

test('PowerOcean fresh power without SOC renders a colored card and graph without forecasts',()=>{
 const key='home:po',now=Date.now(),r={socPercent:null,inputW:686,outputW:209,solarW:0,batteryW:477,updatedMs:now,source:'private-mqtt'};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>k===key?r:null,statusFor:k=>k===key?'live':'waiting',cachedPowerOcean:()=>({socPercent:83,updatedMs:now-300000}),subscribe(){},start(){}});
 m.events['svitlo:location-change']({detail:{id:'home'}});
 assert.match(m.get('eco-devices').innerHTML,/flow-charging/);
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/Потужність актуальна|eco-api-note/);
 assert.match(m.get('eco-devices').innerHTML,/eco-ocean-stale-soc/);
 assert.match(m.get('eco-devices').innerHTML,/eco-system-combined-percent">83%/);
 assert.match(m.get('eco-devices').innerHTML,/width:83%/);
 assert.match(m.get('eco-devices').innerHTML,/Залишок: [\s\S]*4[\s\u00a0\u202f]150/);
 assert.match(m.get('eco-devices').innerHTML,/Вимір:/);
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/data-eco-soc="83"/);
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/eco-charge-forecast/);
 assert.equal(m.window.NasheSvitloActualFlow(key).state,'charging');
});

test('DP3 reserve limit zero-watt reading is red for Fact graph but not fabricated battery flow',()=>{
 const key='dacha:dp3',now=Date.now();
 let r={socPercent:5.3,inputW:0,outputW:0,operation:'holding',flowVersion:1,updatedMs:now,source:'private-mqtt'};
 const m=mount({summary:()=>({mode:'worker',mqttEnabled:true,status:'live'}),reading:k=>k===key?r:null,statusFor:k=>k===key?'live':'waiting',subscribe(){},start(){}});
 assert.equal(m.window.NasheSvitloActualFlow(key).state,'discharging');
 assert.equal(m.window.NasheSvitloActualFlow(key).atDischargeLimit,true);
 r={...r,inputW:100,operation:'charging'};
 assert.equal(m.window.NasheSvitloActualFlow(key).state,'charging');
 r={...r,inputW:0,socPercent:99,operation:'holding'};
 assert.equal(m.window.NasheSvitloActualFlow(key).state,'holding');
 r={...r,socPercent:5.3,updatedMs:now-241000};
 assert.equal(m.window.NasheSvitloActualFlow(key),null);
});

test('PowerOcean frozen watts cannot override server SOC evidence or produce autonomy forecast',()=>{
 const key='home:po',now=Date.now(),r={socPercent:82,inputW:180,outputW:180,solarW:0,batteryW:0,operation:'discharging',poEvidenceVersion:1,poPowerStuck:true,poEvidenceReason:'soc-trend',updatedMs:now,source:'private-mqtt'};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>k===key?r:null,statusFor:k=>k===key?'live':'waiting',subscribe(){},start(){}});
 m.events['svitlo:location-change']({detail:{id:'home'}});
 assert.equal(m.window.NasheSvitloActualFlow(key).state,'discharging');
 assert.match(m.get('eco-devices').innerHTML,/flow-discharging/);
 assert.match(m.get('eco-devices').innerHTML,/Потужність не оновлюється/);
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/180 W|eco-autonomy-runtime|eco-charge-forecast/);
 r.operation='unknown';assert.equal(m.window.NasheSvitloActualFlow(key).state,'unknown');
});

test('live graph follows gateway supply inference independently of battery flow',()=>{
 const key='home:po',r={socPercent:60,inputW:800,outputW:900,solarW:0,batteryW:-100,updatedMs:Date.now(),source:'private-mqtt',supplyMode:'1'};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>k===key?r:null,statusFor:k=>k===key?'live':'waiting',subscribe(){},start(){}});
 assert.equal(m.window.NasheSvitloActualFlow(key).state,'holding');
 r.supplyMode='0';assert.equal(m.window.NasheSvitloActualFlow(key),null);
 r.supplyMode='2';assert.equal(m.window.NasheSvitloActualFlow(key).state,'discharging');
 r.source='official-api';assert.equal(m.window.NasheSvitloActualFlow(key),null);
});

test('an independently verified PowerOcean charge has its own label and never enables forecasts',()=>{
 const key='home:po', now=Date.now();
 let refresh, power={updatedMs:now,source:'private-mqtt',inputW:0,outputW:290,batteryW:-290,socPercent:null};
 const c={socPercent:64,updatedMs:now-80000,freshCharge:true};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),
  reading:k=>k===key?power:null,statusFor:k=>k===key&&power?'live':'waiting',cachedPowerOcean:()=>c,
  subscribe(fn){refresh=fn;},start(){}});
 m.events['svitlo:location-change']({detail:{id:'home'}});
 const html=()=>m.get('eco-devices').innerHTML;
 assert.match(html(),/Заряд · окремий вимір/);
 assert.match(html(),/64%/);
 assert.doesNotMatch(html(),/eco-ocean-stale-soc|eco-autonomy-runtime|eco-charge-forecast/);
 power=null;refresh();
 assert.match(html(),/Тільки заряд/);
 assert.doesNotMatch(html(),/Застарілі дані|eco-autonomy-runtime/);
 assert.equal(m.get('eco-location-charge-value').textContent,'—');
 c.freshCharge=false;refresh();
 assert.match(html(),/Застарілі дані/);
 assert.doesNotMatch(html(),/Тільки заряд/);
});

test('RIVER 2 shows charge without inventing direction or runtime when watts are missing',()=>{
 const key='solovky:r2';
 let refresh;
 const row={source:'private-mqtt',updatedMs:Date.now(),socPercent:76,
  inputW:null,outputW:null,runtimeMinutes:43,operation:'discharging'};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),
  reading:k=>k===key?row:null,statusFor:k=>k===key?'live':'waiting',subscribe(fn){refresh=fn;},start(){}});
 m.events['svitlo:location-change']({detail:{id:'solovky'}});
 const card=()=>m.get('eco-devices').innerHTML.split('aria-label="RIVER 2,')[1].split('</article>')[0];
 assert.match(card(),/76%/);
 assert.match(card(),/Тільки заряд/);
 assert.doesNotMatch(card(),/Розряджається|Вистачить|43 хв/);
 row.inputW=0;refresh();
 assert.match(card(),/Неповні дані/);
 assert.doesNotMatch(card(),/Розряджається|Вистачить|43 хв/);
 row.outputW=20;row.retained=true;refresh();
 assert.match(card(),/Попередній вимір/);
 assert.match(card(),/20 W/);
 row.retained=false;refresh();
 assert.doesNotMatch(card(),/Попередній вимір|Тільки заряд|Неповні дані/);
 assert.match(card(),/Розряджається/);
});

test('router cannot turn a missing field into zero or inherit a holding label',()=>{
 const key='dacha:d2',row={socPercent:81,operation:'holding',updatedMs:Date.now()};
 let refresh;
 const m=mount({summary:()=>({status:'live'}),statusFor:k=>k===key?'live':'waiting',reading:k=>k===key?row:null,subscribe(fn){refresh=fn;},start(){}});
 for(const [inputW,outputW] of [[undefined,0],[0,null],[null,null]]){
  Object.assign(row,{inputW,outputW});refresh();
  assert.doesNotMatch(m.get('eco-devices').innerHTML,/Підтримує заряд|Низьке навантаження|Автономність/);
 }
});

test('Home frozen full charge never shows charging while graph follows measured discharge',()=>{
 const key='home:po',r={socPercent:100,inputW:300,outputW:100,operation:'charging',supplyMode:'1',poEvidenceVersion:1,poPowerStuck:true,updatedMs:Date.now(),source:'private-mqtt'};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),reading:k=>k===key?r:null,statusFor:()=> 'live',subscribe(){},start(){}});
 m.events['svitlo:location-change']({detail:{id:'home'}});
 assert.equal(m.window.NasheSvitloHomeGraphFlow().state,'holding');
 assert.doesNotMatch(m.get('eco-devices').innerHTML,/flow-charging/);
 r.supplyMode='0';
 assert.equal(m.window.NasheSvitloHomeGraphFlow(),null);
 Object.assign(r,{poPowerStuck:false,supplyMode:'2',gridW:1,solarW:0,outputW:170,batteryW:-169,operation:'discharging'});
 assert.equal(m.window.NasheSvitloHomeGraphFlow().state,'discharging');
});

test('empty paired system and silent Ocean keep red cards until charging',()=>{
 const readings={'solovky:d2':{socPercent:0,inputW:0,outputW:0,operation:'holding'}};
 const m=mount({summary:()=>({status:'live',mqttEnabled:true}),reading:k=>readings[k]??null,
  actual:()=>({locations:{home:{emptySince:1},solovky:{emptySince:1}},dischargeRates:{'solovky:d2':5}}),
  statusFor:k=>readings[k]?'live':'waiting',subscribe(){},start(){}});
 const card=id=>{m.events['svitlo:location-change']({detail:{id}});return m.get('eco-devices').innerHTML;};
 for(const id of ['home','solovky']){
  assert.match(card(id),/Повна розрядка/);
  assert.match(card(id),/flow-discharging/);
 }
 assert.match(card('solovky'),/Середня розрядка.*102 W/);
 readings['solovky:d2']={socPercent:0,inputW:400,outputW:0,operation:'charging'};
 assert.doesNotMatch(card('solovky'),/Повна розрядка/);
});

test('Home reserve preserves last SOC, charges normally and estimates time to the reserve',()=>{
 let reading=null;
 const actual={locations:{home:{emptySince:1,atReserve:true}}};
 const m=mount({summary:()=>({status:'live',mqttEnabled:true}),reading:k=>k==='home:po'?reading:null,
  actual:()=>actual,statusFor:()=>reading?'live':'waiting',subscribe(){},start(){}});
 const card=()=>{m.events['svitlo:location-change']({detail:{id:'home'}});return m.get('eco-devices').innerHTML;};
 assert.match(card(),/Повна розрядка/);
 assert.match(card(),/data-eco-soc="10"/);
 assert.doesNotMatch(card(),/eco-autonomy-runtime/);
 reading={socPercent:10,gridW:0,batteryW:0,solarW:0,operation:'holding',supplyMode:'0'};
 assert.match(card(),/Досягнуто резерву 10%/);
 reading={...reading,batteryW:-100,operation:'discharging',supplyMode:'2',socPercent:9};
 assert.doesNotMatch(card(),/Повна розрядка|eco-autonomy-runtime/);
 reading={...reading,socPercent:10,gridW:400,batteryW:200,operation:'charging',supplyMode:'1'};
 assert.doesNotMatch(card(),/Повна розрядка/);
 actual.locations.home={};
 reading={socPercent:20,batteryW:-425,gridW:0,outputW:425,solarW:0,operation:'discharging'};
 assert.match(card(),/home:po:runtime:[^"]*" data-eco-number="60"/);
});

test('Dacha router stays in the row during a silent cycle and recovers without stale watts',()=>{
 const key='dacha:d2',readings=Object.fromEntries(['dacha:dp3','dacha:d3p','dacha:r3pw'].map(k=>[k,{socPercent:60,inputW:0,outputW:0}]));
 let refresh,h={soc:77,at:Date.now()-600000};
 const m=mount({summary:()=>({mode:'worker',status:'live',mqttEnabled:true}),statusFor:k=>readings[k]?'live':'waiting',reading:k=>readings[k]??null,routerHistory:()=>h,subscribe(fn){refresh=fn;},start(){}});
 const html=()=>m.get('eco-devices').innerHTML;
 const card=()=>html().split('<article').find(x=>x.includes('Головний роутер')).split('</article>')[0];
 assert.match(card(),/Застарілі дані/);assert.match(card(),/77%/);assert.match(card(),/Попередній вимір/);
 assert.doesNotMatch(card(),/Підтримує заряд|Автономність|0 W/);
 assert.match(m.get('eco-data-coverage').textContent,/3\/4/);
 h=null;refresh();assert.match(card(),/Немає свіжих даних/);
 readings[key]={socPercent:79,inputW:0,outputW:0,updatedMs:Date.now()};refresh();
 assert.match(card(),/79%/);assert.doesNotMatch(card(),/Застарілі дані/);
 assert.match(m.get('eco-data-coverage').textContent,/4 станції/);
});

test('router renders charge-only data, estimates and recovery without invented watts',()=>{
 const key='dacha:d2',row={socPercent:80,updatedMs:Date.now()};
 let refresh;
 const m=mount({summary:()=>({status:'live',mode:'worker',mqttEnabled:true}),statusFor:k=>k===key?'live':'waiting',reading:k=>k===key?row:null,subscribe(fn){refresh=fn;},start(){}});
 const card=()=>m.get('eco-devices').innerHTML.split('<article').find(x=>x.includes('Головний роутер')).split('</article>')[0];
 assert.match(card(),/Тільки заряд/);
 for(const [routerDirection,label] of Object.entries({charging:'Заряджається',discharging:'Розряджається',holding:'Підтримує заряд'})){
  Object.assign(row,{routerDirection,runtimeMinutes:100,chargeMinutes:20});refresh();
  assert.ok(card().includes('≈ '+label));
  assert.match(card(),/Вхід/);assert.match(card(),/Вихід/);
  assert.doesNotMatch(card(),/Статус невідомий|0 W|eco-compact-forecast|eco-compact-runtime/);
 }
 Object.assign(row,{inputW:0,outputW:25});refresh();
 assert.match(card(),/Розряджається/);
 assert.doesNotMatch(card(),/≈|Оцінка за зміною/);
});
