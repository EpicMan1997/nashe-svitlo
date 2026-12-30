/* Exercise the outage dashboard in Node without network or browser packages. */
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');
const html=fs.readFileSync('site/index.html','utf8');
const source=fs.readFileSync('site/dashboard.js','utf8');
assert.ok(html.includes('<script src="./dashboard.js"></script>'));
assert.ok(source.includes('function updateCurrentPower'));
class NodeStub {
  constructor(id) {
    this.id=id;this.dataset={};this.style={
      setProperty(){},removeProperty(){}};
    this.hidden=false;this.open=false;this.innerHTML='';this.textContent='';
    this.attributes=new Map();this.events={};this.parentElement=null;
    this.scrollHeight=0;this.clientHeight=0;this.scrollTop=0;
    const state=new Set();
    this.classList={
      add(...a){a.forEach(x=>state.add(x));},remove(...a){a.forEach(x=>state.delete(x));},
      toggle(x,force){if(force===false || (force===undefined&&state.has(x))){state.delete(x);return false;}state.add(x);return true;},
      contains:x=>state.has(x)};
  }
  replaceChildren(...parts){
    this.parts=parts;
    this.textContent=parts.map(part=>part.textContent??part).join('');
  }
  addEventListener(ev, fn){this.events[ev]=fn;}
  setAttribute(k,v){this.attributes.set(k,String(v));}
  getAttribute(k){return this.attributes.get(k)??null;}
  removeAttribute(k){this.attributes.delete(k);}
  querySelector(){return null;}
  querySelectorAll(){return [];}
  closest(){return this;}
  focus(){}
  getBoundingClientRect(){return {width:0,height:0,left:0,top:0,right:0,bottom:0};}
}

function makePayload(today) {
  const day=(offset=0)=>{const d=new Date(today+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10);};
  const todayIso=day(),tomorrow=day(1);
  const normal={status:'normal',date:todayIso,outages:[['07:30','10:00'],['18:00','20:00']],
    sources:['КолиСвітло','КолиБуде'],source_reports:{
      'КолиСвітло':{status:'match',outages:[['07:30','10:00'],['18:00','20:00']]},
      'КолиБуде':{status:'match',outages:[['07:30','10:00'],['18:00','20:00']]}}};
  const unknown={status:'unknown',date:tomorrow,outages:[],sources:[],source_reports:{}};
  const locations={};
  for(const [key,group] of Object.entries({dacha:'3.1',home:'4.1',solovky:'4.1',naumenky:'10.1'})) {
    locations[key]={name:key,group,days:{[todayIso]:normal,[tomorrow]:unknown},logs:[],emergency:null};
  }
  locations.home.emergency={level:'active',source_checked:true,url:'https://t.me/dtek_ua/12345',
    published_at:todayIso+'T08:00:00+02:00'};
  return {updated_at:new Date().toISOString(),today_date:todayIso,tomorrow_date:tomorrow,
    days:locations.dacha.days,logs:[],locations,source_health:{issues:[]}};
}
function runDashboard(customizePayload,fixedDate) {
  const Clock=fixedDate?class extends Date{constructor(...args){super(...(args.length?args:[fixedDate]));}static now(){return Date.parse(fixedDate);}}:Date;
  const nodes=new Map(),docEvents={},documentListeners={},windowEvents={},storage=new Map(),tabs=[],siteViews=[],locations=[],timers=[];
  const node=id=>{if(!nodes.has(id))nodes.set(id,new NodeStub(id));return nodes.get(id);};
  ['today','tomorrow'].forEach(tab=>{const e=new NodeStub('tab-'+tab);e.dataset.tab=tab;tabs.push(e);});
  ['schedule','statistics'].forEach(view=>{const e=new NodeStub('view-'+view);e.dataset.siteView=view;siteViews.push(e);});
  ['dacha','home','solovky','naumenky'].forEach(key=>{
    const e=new NodeStub('location-'+key);
    e.dataset.location=key;
    e.querySelector=sel=>sel==='.location-group-hint'?node('hint-'+key):null;
    locations.push(e);
  });
  node('viewMenu').hidden=true;
  node('seasonPanel').hidden=true;
  node('marker').querySelector=()=>null;
  const document={
    getElementById:node,body:node('body'),documentElement:node('documentElement'),
    addEventListener:(k,fn)=>{docEvents[k]=fn;(documentListeners[k]??=[]).push(fn);},
    querySelector:sel=>{
      if(sel==='[data-tab="tomorrow"]')return tabs[1];
      if(sel==='#display .graph')return null;
      if(sel==='main > header')return node('header');
      return null;
    },
    querySelectorAll:sel=>{
      if(sel==='[data-tab]')return tabs;
      if(sel==='[data-site-view]')return siteViews;
      if(sel==='[data-location]')return locations;
      return [];
    },
    createElement:()=>new NodeStub('created'),cookie:''
  };
  const dateParts=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Clock());
  const f=Object.fromEntries(dateParts.map(x=>[x.type,x.value]));
  const current=`${f.year}-${f.month}-${f.day}`;
  const payload=makePayload(current);
  if (customizePayload) customizePayload(payload);
  const events=[],requests=[];
  const window={
    scrollY:0,location:{href:'https://epicman1997.github.io/nashe-svitlo/'},
    addEventListener:(k,fn)=>{windowEvents[k]=fn;},
    dispatchEvent:ev=>{events.push(ev);windowEvents[ev.type]?.(ev);}
  };
  const context={window,document,location:window.location,
    navigator:{},console,URL,Date:Clock,Intl,
    setInterval(fn,ms){timers.push({fn,ms});return timers.length;},clearInterval(){},setTimeout(){return 1;},clearTimeout(){},
    localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,String(v))},
    CustomEvent:class{constructor(type,opts){this.type=type;this.detail=opts?.detail;}},
    fetch:async url=>{
      requests.push(String(url).split("?")[0]);
      return {ok:true,json:async()=>String(url).includes('season.json')?{
      season:'2026/27',basis:'confirmed_schedules_not_actual_outages',
      locations:Object.fromEntries(Object.keys(payload.locations).map(k=>[k,{name:k,recorded_days:0}]))
    }:payload};
    }
  };
  const instrumented=source.replace(/\}\)\(\);\s*$/, 'window.__testRenderActualSchedule=renderActualSchedule;window.__testUpdateCurrentPower=updateCurrentPower;window.__testHistoryChangeDetails=historyChangeDetails;window.__testChangeComparison=changeComparison;})();');
  assert.notEqual(instrumented,source,'Expected dashboard closure for test hook');
  vm.runInNewContext(instrumented,context);
  return {node,tabs,siteViews,locations,payload,events,requests,context,windowEvents,timers,document,documentListeners};
}

test('dashboard initializes, shows loaded schedules and an emergency beside the graph',async()=>{
  const r=runDashboard();
  await new Promise(setImmediate);
  assert.match(r.node('display').innerHTML,/graph/);
  assert.match(r.node('display').innerHTML,/07:30/);
  r.locations[1].onclick();
  assert.match(r.node('display').innerHTML,/Екстрені відключення/);
  assert.match(r.node('display').innerHTML,/Екстрений графік/);
  assert.doesNotMatch(r.node('display').innerHTML,/emergency-source|За планом|Плановий графік/);
  assert.match(r.node('display').innerHTML,/data-site-help="[^"]*Прогнози орієнтовні/);
  assert.match(r.node('display').innerHTML,/07:30/);
  assert.equal(r.node('locationLabel').textContent,'Дім');
});

test('unknown tomorrow does not invent intervals, city tabs remain switchable',async()=>{
  const r=runDashboard();
  await new Promise(setImmediate);
  r.tabs[1].onclick();
  assert.match(r.node('display').innerHTML,/Очікуємо графік/);
  assert.doesNotMatch(r.node('display').innerHTML,/class="off"/);
  r.locations[3].onclick();
  assert.equal(r.node('locationLabel').textContent,'Науменко');
  assert.match(r.node('display').innerHTML,/Очікуємо графік/);
});

test('season view can load records without crashing the scheduling view',async()=>{
  const r=runDashboard();
  await new Promise(setImmediate);
  r.siteViews[1].events.click();
  await new Promise(setImmediate);
  assert.equal(r.node('seasonPanel').hidden,false);
  assert.equal(r.node('ecoflow').hidden,true);
  assert.match(r.node('seasonContent').innerHTML,/Сезон/);
  r.siteViews[0].events.click();
  assert.equal(r.node('ecoflow').hidden,false);
});

test('tomorrow badge belongs to the selected location, not other preliminary schedules',async()=>{
 const r=runDashboard(payload=>{
   const day=payload.tomorrow_date;
   for(const loc of ['home','solovky','naumenky']){
     payload.locations[loc].days[day]={
       status:'preliminary',date:day,outages:[['08:00','10:00']],
       sources:['Alerts Energy'],source_reports:{'Alerts Energy':{status:'preliminary',outages:[['08:00','10:00']]}}
     };
   }
 });
 await new Promise(setImmediate);
 assert.equal(r.tabs[1].classList.contains('available'),false);
 assert.equal(r.tabs[1].classList.contains('unavailable'),true);
 assert.equal(r.node('tomorrowUnread').hidden,true);
 r.tabs[1].onclick();
 assert.match(r.node('display').innerHTML,/Очікуємо графік/);
 assert.match(r.node('display').innerHTML,/На завтра для цієї локації графік ще не підтверджено/);
 assert.doesNotMatch(r.node('display').innerHTML,/class="off"/);
 r.locations[1].onclick();
 assert.equal(r.tabs[1].classList.contains('available'),true);
 assert.match(r.node('display').innerHTML,/Попередній графік/);
 assert.match(r.node('display').innerHTML,/08:00/);
 assert.doesNotMatch(r.node('display').innerHTML,/schedule-awaiting/);
 assert.equal(r.node('tomorrowUnread').hidden,true);
 r.tabs[0].onclick();
 r.locations[0].onclick();
 assert.equal(r.tabs[1].classList.contains('available'),false);
 assert.equal(r.node('tomorrowUnread').hidden,true);
});

test('two visible minutes use eight schedules and two emergency checks, with no history or hidden polls',async()=>{
  const r=runDashboard();
  await new Promise(setImmediate);
  for(let at=1000;at<120000;at+=1000){
    for(const {fn,ms} of r.timers)if(at%ms===0)await fn();
  }
  const count=name=>r.requests.filter(url=>url.endsWith('/'+name)).length;
  assert.equal(count('data.json'),8);
  assert.equal(count('emergency.json'),2);
  assert.equal(count('season.json'),0);
  assert.equal(r.requests.length,10);
  r.document.visibilityState='hidden';
  for(const {fn} of r.timers)await fn();
  assert.equal(r.requests.length,10);
});

test('unchanged 15-second schedule polling does not repaint the timeline', async () => {
  const r=runDashboard();
  await new Promise(setImmediate);
  const timer=r.timers.find(x=>x.ms===15000);
  assert.ok(timer,'dashboard must keep its current 15-second fetch cadence');
  const display=r.node('display');
  let markup=display.innerHTML,writes=0;
  Object.defineProperty(display,'innerHTML',{configurable:true,
    get(){return markup;},set(value){markup=value;writes++;}});
  await timer.fn();
  assert.equal(writes,0,'an identical JSON payload must not remount the graph');
  r.payload.days[r.payload.today_date].outages=[['11:00','13:00']];
  await timer.fn();
  assert.ok(writes>0,'a genuine schedule change must still repaint');
  assert.match(display.innerHTML,/11:00/);
  const before=writes;
  r.document.visibilityState='hidden';
  await timer.fn();
  assert.equal(writes,before,'the hidden PWA should not spend work on redraws');
});

test('preliminary empty plan shows 0/24 hours without a live forecast',async()=>{
 const r=runDashboard(payload=>{
  const day=payload.today_date;
  payload.locations.dacha.days[day]={
   status:'preliminary',date:day,outages:[],sources:['Київщина.info'],
   source_reports:{'Київщина.info':{status:'preliminary',outages:[]},
     'КолиБуде':{status:'old',outages:[['14:00','17:30']]}}
  };
 });
 await new Promise(setImmediate);
 const markup=r.node('display').innerHTML;
 assert.match(markup,/Попередній графік/);
 assert.doesNotMatch(markup,/schedule-unconfirmed-zero/);
 assert.match(markup,/id="preliminaryComparison" hidden/);
 assert.equal(r.node('preliminaryComparison').hidden,true);
 assert.match(markup,/class="metric-primary"><strong>0 год/);
 assert.match(markup,/class="metric-secondary"><strong data-full-day>24 год/);
 assert.doesNotMatch(markup,/не гарантія фактичної наявності світла/);
 assert.match(markup,/<div class="bar plan-empty"><\/div>/);
 assert.match(markup,/class="metric-summary"/);
 assert.doesNotMatch(markup,/class="bar preliminary"/);
 assert.match(r.node('scheduleDetailsHost').innerHTML,/Очікуємо незалежне підтвердження/);
 assert.equal(r.node('powerNowLabel').textContent,'Не підтверджено');
});

test('missing plan paints an uninterrupted green day without inferring actual supply',async()=>{
 const r=runDashboard(payload=>{
  const day=payload.today_date;
  payload.locations.dacha.days[day]={date:day,status:'unknown',sources:[],source_reports:{}};
 });
 await new Promise(setImmediate);
 const markup=r.node('display').innerHTML;
 assert.match(markup,/<div class="bar plan-empty"><\/div>/);
 assert.match(markup,/class="bar unknown actual-integrated"/);
 assert.doesNotMatch(markup,/class="off"|class="metric-summary"/);
 assert.equal(r.node('powerNowLabel').textContent,'Графік недоступний');
 assert.equal(r.node('powerRemaining').hidden,true);
});

test('two-source confirmed zero outages still show full day without scheduled interruptions',async()=>{
 const r=runDashboard(payload=>{
  const day=payload.today_date;
  payload.locations.dacha.days[day]={
   status:'normal',date:day,outages:[],sources:['Київщина.info','Alerts Energy'],
   source_reports:{'Київщина.info':{status:'match',outages:[]},
     'Alerts Energy':{status:'match',outages:[]}}
  };
 });
 await new Promise(setImmediate);
 const markup=r.node('display').innerHTML;
 assert.match(markup,/class="metric-summary"/);
 assert.match(markup,/data-full-day>24 год/);
 assert.match(markup,/class="bar "/);
 assert.doesNotMatch(markup,/schedule-unconfirmed-zero/);
 assert.doesNotMatch(markup,/<div class="bar unknown /);
});

test('preliminary nonzero outages remain visible as tentative hours',async()=>{
 const r=runDashboard(payload=>{
  const day=payload.today_date;
  payload.locations.dacha.days[day]={
   status:'preliminary',date:day,outages:[['14:00','17:30']],
   sources:['Київщина.info'],source_reports:{'Київщина.info':{
     status:'preliminary',outages:[['14:00','17:30']]}}
  };
 });
 await new Promise(setImmediate);
 const markup=r.node('display').innerHTML;
 assert.match(markup,/class="metric-summary"/);
 assert.match(markup,/class="bar preliminary"/);
 assert.doesNotMatch(markup,/data-full-day/);
 assert.match(markup,/class="off"/);
 assert.doesNotMatch(markup,/schedule-unconfirmed-zero/);
});

test('edge 07 cancellation switches to the preliminary 0/24 plan',async()=>{
  const r=runDashboard();
  await new Promise(setImmediate);
  assert.match(r.node('display').innerHTML,/class="off"/);
  const day=r.payload.today_date;
  r.payload.locations.dacha.days[day]={
    date:day,status:'preliminary',outages:[],sources:['Київщина.info'],
    source_reports:{'Київщина.info':{status:'preliminary',outages:[]},
      'КолиСвітло':{status:'old',outages:[['07:30','10:00']]}}
  };
  const poll=r.timers.find(x=>x.ms===15000);
  await poll.fn();
  const markup=r.node('display').innerHTML;
  assert.match(markup,/Попередній графік/);
  assert.doesNotMatch(markup,/schedule-unconfirmed-zero/);
 assert.match(markup,/id="preliminaryComparison" hidden/);
 assert.equal(r.node('preliminaryComparison').hidden,true);
  assert.match(markup,/class="metric-primary"><strong>0 год/);
  assert.match(markup,/class="metric-secondary"><strong data-full-day>24 год/);
  assert.match(markup,/<div class="bar plan-empty"><\/div>/);
  assert.match(markup,/class="metric-summary"/);
  assert.doesNotMatch(markup,/class="off"/);
});

test('edge 08 timestamp-only refresh preserves DOM while exposing the new verification time',async()=>{
  const r=runDashboard();
  await new Promise(setImmediate);
  const display=r.node('display');
  const original=display.innerHTML;
  let markup=original,writes=0;
  Object.defineProperty(display,'innerHTML',{configurable:true,
    get(){return markup;},set(v){markup=v;writes++;}});
  r.payload.updated_at=new Date(Date.now()-15*1000).toISOString();
  const poll=r.timers.find(x=>x.ms===15000);
  await poll.fn();
  assert.equal(writes,0,'fresh verification timestamp alone should not redraw the schedule');
  assert.equal(display.innerHTML,original);
  r.payload.locations.dacha.days[r.payload.today_date].outages=[['12:00','13:00']];
  await poll.fn();
  assert.ok(writes>0,'actual change must trigger new layout');
  assert.match(display.innerHTML,/12:00/);
});

test('right-hand power countdown switches between light and outage at exact boundaries',async()=>{
 const r=runDashboard();
 await new Promise(setImmediate);
 const check=(h,m,s,state,label)=>{
  r.context.window.__testUpdateCurrentPower({iso:r.payload.today_date,h,m,s});
  assert.equal(r.node('powerNow').dataset.powerState,state);
  assert.equal(r.node('powerRemaining').hidden,false);
  assert.equal(r.node('powerRemaining').textContent,label);
 };
 check(6,3,0,'power-on','Ще 1 год 27 хв');
 check(7,29,59,'power-on','Ще 1 с');
 check(7,30,0,'power-off','Ще 2 год 30 хв');
 check(9,59,59,'power-off','Ще 1 с');
 check(10,0,0,'power-on','Ще 8 год');
 check(20,0,0,'power-on','До кінця дня');
});

test('power countdown retains the last same-day plan with an explicit stale warning during refresh failure',async()=>{
 const r=runDashboard(p=>{p.locations.home.emergency=null;});
 await new Promise(setImmediate);
 r.locations[1].onclick();
 const tickAt={iso:r.payload.today_date,h:6,m:3,s:0};
 r.context.window.__testUpdateCurrentPower(tickAt);
 assert.equal(r.node('powerRemaining').textContent,'Ще 1 год 27 хв');
 assert.equal(r.node('powerNowLabel').textContent,'Зі світлом');
 r.payload.updated_at=new Date(Date.now()-76*60000).toISOString();
 await r.timers.find(x=>x.ms===15000).fn();
 r.context.window.__testUpdateCurrentPower(tickAt);
 assert.equal(r.node('powerNowLabel').textContent,'Зі світлом (старий план)');
 assert.equal(r.node('powerNow').dataset.powerState,'power-on');
 assert.equal(r.node('powerRemaining').hidden,false);
 assert.equal(r.node('powerRemaining').textContent,'1 год 27 хв');
});

test('building plan has a clean main graph, planned timer and full source caveats in details',async()=>{
 const r=runDashboard(payload=>{
  const date=payload.today_date;
  payload.locations.home.emergency=null;
  payload.locations.home.address_verified=false;
  payload.locations.home.days[date]={date,status:'preliminary',outages:[['12:30','17:00']],sources:['Повідомлення будинку'],local_report:{observed_off_at:'12:38'},source_reports:{}};
 });
 await new Promise(setImmediate);
 r.locations[1].onclick();
 const main=r.node('display').innerHTML,details=r.node('scheduleDetailsHost').innerHTML;
 assert.match(main,/За графіком будинку/);
 assert.match(main,/class="bar "/);
 assert.doesNotMatch(main,/Група з попереднього|Графік будинку надано вручну|Попередні дані з/);
 assert.match(details,/Графік будинку надано вручну/);
 assert.match(details,/Попередні дані з/);
 r.context.window.__testUpdateCurrentPower({iso:r.payload.today_date,h:16,m:11,s:0});
 assert.equal(r.node('powerNowLabel').textContent,'Без світла');
 assert.equal(r.node('powerRemaining').textContent,'Ще 49 хв');
 assert.equal(r.node('powerRemaining').hidden,false);
});
test('unverified home queue shows a clearly labeled queue forecast, not actual voltage',async()=>{
 const r=runDashboard(payload=>{
  const date=payload.today_date;
  payload.locations.home.emergency=null;
  payload.locations.home.days[date]={...payload.locations.home.days[date],address_conflict:true};
 });
 await new Promise(setImmediate);
 r.locations[1].onclick();
 assert.match(r.node('display').innerHTML,/Орієнтовно/);
 assert.doesNotMatch(r.node('display').innerHTML+r.node('scheduleDetailsHost').innerHTML,/Графік черги 4\.1|Група з попереднього/);
 assert.doesNotMatch(r.node('display').innerHTML,/не підтверджено для цього будинку/);
 assert.match(r.node('scheduleDetailsHost').innerHTML,/не підтверджено для цього будинку/);
 r.context.window.__testUpdateCurrentPower({iso:r.payload.today_date,h:6,m:3,s:0});
 assert.equal(r.node('powerNowLabel').textContent,'Зі світлом');
 assert.equal(r.node('powerRemaining').textContent,'Ще 1 год 27 хв');
});

test('green countdown continues to the first confirmed outage tomorrow for the selected location',async()=>{
 const r=runDashboard(payload=>{
  const date=payload.tomorrow_date;
  payload.locations.dacha.days[date]={date,status:'normal',outages:[['06:00','08:00'],['01:30','03:00']]};
  payload.locations.solovky.days[date]={date,status:'normal',outages:[['00:00','02:00']]};
  payload.locations.naumenky.days[date]={date,status:'normal',outages:[]};
 });
 await new Promise(setImmediate);
 const tick=(h,m,s=0)=>r.context.window.__testUpdateCurrentPower({iso:r.payload.today_date,h,m,s});
 tick(21,17);
 assert.equal(r.node('powerRemaining').textContent,'Ще 4 год 13 хв');
 tick(19,0);
 assert.equal(r.node('powerRemaining').textContent,'Ще 1 год');
 r.locations[2].onclick();
 tick(21,17);
 assert.equal(r.node('powerRemaining').textContent,'Ще 2 год 43 хв');
 r.locations[3].onclick();
 tick(21,17);
 assert.equal(r.node('powerRemaining').textContent,'До кінця завтра');
});
test('green countdown never extends through preliminary, stale or mismatched tomorrow schedules',async()=>{
 const r=runDashboard();
 await new Promise(setImmediate);
 const date=r.payload.tomorrow_date;
 const tick=()=>r.context.window.__testUpdateCurrentPower({iso:r.payload.today_date,h:21,m:17,s:0});
 for(const status of ['unknown','preliminary','stale','suspended']){
  r.payload.locations.dacha.days[date]={date,status,outages:[['01:30','03:00']]};
  tick();
  assert.equal(r.node('powerRemaining').textContent,'До кінця дня');
 }
 r.payload.locations.dacha.days[date]={date,status:'normal',address_conflict:true,outages:[['01:30','03:00']]};
 tick();
 assert.equal(r.node('powerRemaining').textContent,'До кінця дня');
 r.payload.locations.dacha.days[date]={date,status:'normal',outages:[['01:30','03:00']]};
 tick();
 assert.equal(r.node('powerRemaining').textContent,'Ще 4 год 13 хв');
});

test('history clearly identifies shifted endpoints, splits, cancellations and unknown data',async()=>{
 const r=runDashboard();
 await new Promise(setImmediate);
 const d=r.context.window.__testHistoryChangeDetails;
 const example={before:'06:00–08:30, 16:00–20:00',after:'06:00–09:00, 16:00–20:00'};
 const html=d(example);
 assert.match(html,/Увімкнення/);
 assert.match(html,/08:30<\/span>.*→.*09:00/);
 assert.match(html,/history-change-line worse/);
 assert.doesNotMatch(html,/16:00|20:00/);
 assert.match(r.context.window.__testChangeComparison(example),/\+30 хв без світла/);
 const split=d({before:'06:00–10:00',after:'06:00–07:00, 08:00–10:00'});
 assert.match(split,/Повернуто світло.*07:00–08:00/);
 assert.match(split,/history-change-line better/);
 assert.match(d({before:'без відключень',after:'23:30–24:00'}),/Додано відключення.*23:30–24:00/);
 assert.match(d({before:'06:00–07:00',after:'без відключень'}),/Повернуто світло/);
 assert.equal(d({before:'невідомо',after:'06:00–07:00'}),'');
 assert.equal(d({before:'06:00–09:00, 08:00–10:00',after:'06:00–07:00'}),'');
});

test('new history highlights exact changes and keeps full schedules optional',async()=>{
 const r=runDashboard();await new Promise(setImmediate);
 const compare=r.context.window.__testChangeComparison;
 const html=compare({before:'06:00–08:30, 16:00–20:00',after:'06:00–09:00, 16:00–20:00'});
 assert.match(html,/history-impact worse.*\+30 хв без світла/);
 assert.match(html,/6 год 30 хв.*→.*7 год/);
 assert.match(html,/<details class="history-full"[^>]*><summary>Повне порівняння/);
 assert.ok(html.indexOf('Увімкнення')<html.indexOf('Повне порівняння'));
 assert.ok(html.indexOf('16:00')>html.indexOf('Повне порівняння'));
 const unknown=compare({before:'невідомо',after:'06:00–07:00'});
 assert.doesNotMatch(unknown,/history-impact|<details class="history-full"/);
 assert.match(unknown,/Стало/);
});

test('outage context includes separate charge deadline across midnight, rejects stale or unconfirmed schedules',async()=>{
 const r=runDashboard(payload=>{
  const days=payload.locations.dacha.days;
  days[payload.today_date]={status:'normal',outages:[['22:00','24:00']]};
  days[payload.tomorrow_date]={status:'normal',outages:[['06:00','08:00']]};
 });
 await new Promise(setImmediate);
 const ctx=r.context.window.NasheSvitloOutageContext;
 const n={iso:r.payload.today_date,h:18,m:35,s:0};
 assert.equal(ctx('dacha',n).minutes,120);
 assert.equal(ctx('dacha',n).nextStartMinutes,205);
 assert.equal(ctx('dacha',n).nextStartLabel,'22:00');
 assert.equal(ctx('dacha',{...n,h:23}).nextStartMinutes,null);
 r.payload.locations.dacha.days[r.payload.today_date].outages=[];
 assert.equal(ctx('dacha',{...n,h:23,m:0}).nextStartMinutes,420);
 assert.equal(ctx('dacha',{...n,h:23,m:0}).nextStartLabel,'06:00 завтра');
 r.payload.locations.dacha.days[r.payload.tomorrow_date].status='preliminary';
 assert.equal(ctx('dacha',n),null);
 r.payload.locations.dacha.days[r.payload.tomorrow_date].status='normal';
 r.payload.updated_at=new Date(Date.now()-76*60000).toISOString();
 assert.equal(ctx('dacha',n),null);
});

test('regional emergency is explicitly attributed and preserves conditional forecasts',async()=>{
 const r=runDashboard(payload=>{
  payload.locations.dacha.days[payload.today_date]={status:'normal',outages:[['08:30','13:30'],['18:30','23:30']]};
  payload.locations.dacha.emergency={level:'partial',source_type:'regional_pages',source_checked:true,district_affected:true,
   sources:['Київщина.info','GPV','Карта світла'],url:'https://kyivshchyna.info/hrafik-vidkliuchen-svitla-kyivska-oblast/'};
 });
 await new Promise(setImmediate);
 assert.match(r.node('display').innerHTML,/Вишгородський район/);
 assert.match(r.node('display').innerHTML,/Київщина.info · GPV · Карта світла/);
 assert.match(r.node('display').innerHTML,/status suspended/);
 assert.match(r.node('powerNowLabel').textContent,/^(Без світла|Зі світлом)$/);
 const ctx=r.context.window.NasheSvitloOutageContext;
 const n={iso:r.payload.today_date,h:16,m:14,s:0};
 assert.equal(ctx('dacha',n).emergency,true);
 assert.equal(ctx('dacha',n).nextStartMinutes,136);
 assert.equal(ctx('dacha',n).nextStartLabel,'18:30');
 assert.equal(ctx('dacha',{...n,h:19,m:7}).minutes,263);
 assert.equal(ctx('dacha',{...n,h:19,m:7}).current,true);
 assert.equal(ctx('dacha',{...n,h:10,m:0}).nextStartLabel,'18:30');
});

test('overnight outages join across midnight for all locations; unknown endpoints never promise restoration',async()=>{
 const r=runDashboard(payload=>{for(const key of ['dacha','home','solovky','naumenky']){const loc=payload.locations[key];loc.days[payload.today_date]={status:'normal',outages:[['22:00','24:00']]};loc.days[payload.tomorrow_date]={status:'normal',outages:[['00:00','04:00'],['08:00','10:00']]};}});
 await new Promise(setImmediate);const ctx=r.context.window.NasheSvitloOutageContext,n={iso:r.payload.today_date,h:23,m:0,s:0};
 for(const key of ['dacha','home','solovky','naumenky']){assert.equal(ctx(key,n).minutes,300);assert.equal(ctx(key,{...n,h:21}).minutes,360);assert.equal(ctx(key,{...n,h:21}).nextStartLabel,'22:00');r.payload.locations[key].days[r.payload.tomorrow_date].status='unknown';assert.equal(ctx(key,n).minutes,null);}
 r.payload.updated_at=new Date(Date.now()-76*60000).toISOString();assert.equal(ctx('dacha',n),null);
});

test('initial publication is distinct from edits and retained after a later edit',async()=>{
 const r=runDashboard(p=>{const date=p.today_date;p.locations.dacha.logs=[{date,kind:'published',at:date+'T01:00:00Z',after:[['07:30','10:00']]}];});
 await new Promise(setImmediate);
 assert.equal(r.node('changeDailyCount').textContent,'0');
 assert.match(r.node('latest').innerHTML,/change-first-publication/);
 assert.match(r.node('latest').innerHTML,/Перша публікація/);
 const date=r.payload.today_date;
 r.payload.locations.dacha.logs.unshift({date,kind:'changed',at:date+'T02:00:00Z',before:[['07:30','10:00']],after:[['07:30','11:00']]});
 await r.timers.find(x=>x.ms===15000).fn();
 assert.equal(r.node('changeDailyCount').textContent,'1');
 assert.match(r.node('latest').innerHTML,/change-edited/);
 assert.match(r.node('latest').innerHTML,/Перша публікація/);
});

test('preliminary overnight blackout continues through midnight in the timer and EcoFlow context',async()=>{
 const r=runDashboard(p=>{
  const loc=p.locations.dacha;
  loc.days[p.today_date]={date:p.today_date,status:'normal',outages:[['22:00','24:00']]};
  loc.days[p.tomorrow_date]={date:p.tomorrow_date,status:'preliminary',outages:[['00:00','01:30'],['08:00','12:00'],['18:30','22:30']]};
  loc.emergency={level:'partial',source_checked:true};
 });
 await new Promise(setImmediate);
 const n={iso:r.payload.today_date,h:23,m:0,s:0},ctx=r.context.window.NasheSvitloOutageContext;
 const tick=()=>r.context.window.__testUpdateCurrentPower(n);
 tick();assert.equal(r.node('powerRemaining').textContent,'2 год 30 хв');
 assert.equal(ctx('dacha',n).minutes,150);assert.equal(ctx('dacha',n).preliminary,true);
 assert.equal(ctx('dacha',n).nextStartMinutes,null);
 const next=r.payload.locations.dacha.days[r.payload.tomorrow_date];
 next.status='normal';tick();assert.equal(r.node('powerRemaining').textContent,'2 год 30 хв');
 assert.equal(ctx('dacha',n).preliminary,false);
 next.status='preliminary';next.outages=[['08:00','12:00']];tick();
 assert.equal(r.node('powerRemaining').textContent,'Щонайменше до кінця дня');assert.equal(ctx('dacha',n).minutes,null);
 next.outages=[];tick();assert.equal(ctx('dacha',n).minutes,null);
 next.outages=[['00:00','01:30']];next.address_conflict=true;tick();assert.equal(ctx('dacha',n).minutes,null);
 next.address_conflict=false;next.status='stale';tick();assert.equal(ctx('dacha',n).minutes,null);
 next.status='preliminary';next.outages=[['00:00','24:00']];tick();
 assert.equal(r.node('powerRemaining').textContent,'Щонайменше до кінця завтра');assert.equal(ctx('dacha',n).minutes,null);
});

test('actual observation overlay separates unknown, battery and generator time',async()=>{
 const r=runDashboard(undefined,'2026-12-07T12:00:00Z');await new Promise(setImmediate);
 const iso=r.payload.today_date,midnight=Date.parse(iso+'T00:00:00Z');
 const utcDay=new Date(midnight).toISOString().slice(0,10);
 const bins='0'.repeat(60)+'5'.repeat(60)+'3'.repeat(60)+'4'.repeat(60)+'0'.repeat(1200);
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:null,locations:{dacha:{days:{[utcDay]:bins}}}})};
 r.windowEvents['svitlo:actual-update']();
 const html=r.node('actualInfoDetail').textContent;
 assert.match(html,/Фактичні спостереження/);assert.match(html,/Без світла: 1 год/);assert.match(html,/Зі світлом: 1 год/);
 assert.match(html,/Генератор: 1 год/);assert.match(html,/Без даних/);assert.match(html,/Відновлено за підтвердженням власника/);
 const layer=r.node('actualGraphLayer').innerHTML;
 assert.match(layer,/class="off"/);assert.match(layer,/timeline-on/);assert.match(layer,/timeline-generator/);assert.doesNotMatch(layer,/actual-mark|actual-recovered/);
 assert.doesNotMatch(html,/actual-bar|actual-axis|<p class="muted">/);assert.match(r.node('display').innerHTML,/data-site-help-source="actualInfoDetail"/);assert.match(r.node('display').innerHTML,/actual-integrated/);assert.match(r.node('display').innerHTML,/actual-plan-label">План/);assert.match(r.node('display').innerHTML,/actual-fact-label">Факт/);
});

test('Plan and Fact use identical segment geometry and merge recovered and measured runs',async()=>{
 const r=runDashboard(p=>{p.locations.dacha.days[p.today_date].outages=[['08:00','12:00']];},'2026-12-07T12:00:00Z');
 await new Promise(setImmediate);
 const iso=r.payload.today_date,midnight=Date.parse(iso+'T00:00:00Z');
 const tz=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const [h,m]=tz.format(new Date(midnight)).split(':').map(Number);
 const start=midnight-(h*60+m)*60000,days={};
 for(let i=0;i<1440;i++){
  const d=new Date(start+i*60000),key=d.toISOString().slice(0,10),at=d.getUTCHours()*60+d.getUTCMinutes();
  const bins=days[key]??Array(1440).fill('0');
  bins[at]=i<480?'1':i<600?'5':i<720?'2':'0';days[key]=bins;
 }
 for(const k of Object.keys(days))days[k]=days[k].join('');
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:null,locations:{dacha:{days}}})};
 r.windowEvents['svitlo:actual-update']();
 const plan=r.node('display').innerHTML.match(/<i class="off"[^>]*>[\s\S]*?<\/i>/)[0];
 const fact=r.node('actualGraphLayer').innerHTML.match(/<i class="off"[^>]*>[\s\S]*?<\/i>/g);
 assert.deepEqual(fact,[plan]);
 assert.match(r.node('display').innerHTML,/class="bar unknown actual-integrated"/);
 const css=fs.readFileSync('site/ecoflow.css','utf8');
 assert.match(css,/graph-with-actual>\.bar\{height:28px;border-radius:7px;overflow:hidden\}/);
});

test('Fact includes drawn transitions in displayed quarter-hour totals',async()=>{
 const r=runDashboard(p=>{p.locations.dacha.days[p.today_date].outages=[['00:00','01:00'],['09:00','13:00']];},'2026-12-07T12:00:00Z');
 await new Promise(setImmediate);
 const iso=r.payload.today_date,midnight=Date.parse(iso+'T00:00:00Z');
 const tz=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const [h,m]=tz.format(new Date(midnight)).split(':').map(Number);
 const start=midnight-(h*60+m)*60000,days={};
 for(let i=0;i<1440;i++){
  const d=new Date(start+i*60000),key=d.toISOString().slice(0,10),at=d.getUTCHours()*60+d.getUTCMinutes();
  const bins=days[key]??Array(1440).fill('0');
  bins[at]=i<90?'5':i<510?'4':i<624?'5':i<627?'0':i<683?'2':'0';days[key]=bins;
 }
 for(const k of Object.keys(days))days[k]=days[k].join('');
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:null,locations:{dacha:{days}}})};
 r.windowEvents['svitlo:actual-update']();
 const layer=r.node('actualGraphLayer').innerHTML;
 assert.equal((layer.match(/class="off"/g)||[]).length,2);
 assert.match(layer,/<span class="duration-full">3 год<\/span>/);assert.doesNotMatch(layer,/<span class="duration-full">[^<]*\*/);assert.doesNotMatch(layer,/timeline-gap/);
 const labels=r.node('actualBoundaryLayer').innerHTML;
 assert.match(labels,/>01:30</);assert.match(labels,/>08:30</);
 assert.doesNotMatch(labels,/>10:24<|>10:27<|>11:23</);
 assert.match(r.node('actualInfoDetail').textContent,/Без світла: 4 год 30 хв/);
 assert.doesNotMatch(r.node('actualInfoDetail').textContent,/\b3 хв|20 хв|точн/);
});

test('Fact uses displayed quarters and marks estimates in compact info',async()=>{
 const r=runDashboard(undefined,'2026-12-07T12:00:00Z');await new Promise(setImmediate);
 const iso=r.payload.today_date,midnight=Date.parse(iso+'T00:00:00Z');
 const tz=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const [h,m]=tz.format(new Date(midnight)).split(':').map(Number);
 const start=midnight-(h*60+m)*60000,days={};
 for(let i=0;i<1440;i++){
  const d=new Date(start+i*60000),key=d.toISOString().slice(0,10),at=d.getUTCHours()*60+d.getUTCMinutes();
  const bins=days[key]??Array(1440).fill('0');
  bins[at]=i<90?'2':i<95?'0':i<500?'1':i<520?'0':i<650?'2':'0';days[key]=bins;
 }
 for(const k of Object.keys(days))days[k]=days[k].join('');
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:null,locations:{dacha:{days}}})};
 r.windowEvents['svitlo:actual-update']();
 const labels=r.node('actualBoundaryLayer').innerHTML;
 assert.match(labels,/data-boundary-minute="90" data-observed-minute="95"[^>]*title="За спостереженнями: 01:30">01:30</);
 assert.doesNotMatch(labels,/data-boundary-minute="520"/);
 const layer=r.node('actualGraphLayer').innerHTML;
 assert.match(layer,/width:6\.25%/);
 assert.doesNotMatch(layer,/timeline-gap/);
 const info=r.node('actualInfoDetail').textContent;
 assert.match(info,/Без світла: 4 год/);
 assert.match(info,/Зі світлом: 6 год 45 хв/);
 assert.match(info,/Частину інтервалів оцінено/);
 assert.doesNotMatch(info,/25 хв|3 год 40 хв/);
 assert.doesNotMatch(info,/Зі світлом з:|Без світла з:|Перемикання о|Перехідні інтервали AVR|\d{2}:\d{2}–\d{2}:\d{2}/);
 assert.ok(JSON.parse(r.node('actualInfoDetail').dataset.helpRows).length<=12);
 assert.doesNotMatch(labels,/≈/);
 assert.doesNotMatch(info,/01:35/);
 const markup=r.node('display').innerHTML;
 assert.doesNotMatch(markup,/id="markerLabel"|class="actual-legend"/);
 assert.match(markup,/data-site-help-source="actualInfoDetail"/);
});


test('Fact label packing keeps close times on one row without covering day edges',()=>{
 const code=source.slice(source.indexOf('function packBoundaryRow('),source.indexOf('function updateBoundaryLanes('));
 const pack=vm.runInNewContext(code+';packBoundaryRow');
 const items=[{width:34,target:18},{width:34,target:106},{width:34,target:270}];
 const centers=pack(items,40,280,5);
 assert.ok(centers);
 assert.ok(centers[0]-17>=40);
 assert.ok(centers[2]+17<=280);
 for(let i=1;i<centers.length;i++)assert.ok(centers[i]-centers[i-1]>=39);
 assert.equal(pack(items,40,100,5),null);
 const crowded=pack([{width:40,target:260},{width:40,target:265}],5,280,5);
 assert.ok(crowded[1]-crowded[0]>=45);
 assert.ok(crowded[1]+20<=280);
});


test('Fact duration uses the same rounded endpoints as its boundary labels, without asterisk',()=>{
 const start=source.indexOf('function roundActualTime('),end=source.indexOf('function activeLocation()',start);
 assert.ok(start>=0&&end>start);
 const segment=vm.runInNewContext('function pct(x){return x*100/1440}\n'+source.slice(start,end)+';timelineSegment');
 const fact=segment('2',510,704,0,true);
 assert.match(fact,/<span class="duration-full">3 год 15 хв<\/span>/);
 assert.match(fact,/<span class="duration-short">3:15<\/span>/);
 const gap=segment('2',510,709,5,true);
 assert.match(gap,/<span class="duration-full">3 год 15 хв<\/span>/);
 assert.doesNotMatch(gap,/\*/);
 assert.match(gap,/Частину інтервалу оцінено/);
 assert.doesNotMatch(gap,/5 хв без даних|точний облік|3 год 14 хв/);
 const plan=segment('2',510,704);
 assert.match(plan,/<span class="duration-full">3 год 14 хв<\/span>/);
 // Rounding each endpoint (rather than independently rounding the difference) matters.
 assert.match(segment('2',517,698,0,true),/<span class="duration-full">3 год 15 хв<\/span>/);
});


test('preliminary selected plan drives the status timer and tentative EcoFlow forecast even if sources disagree',async()=>{
 const r=runDashboard(p=>{p.locations.dacha.days[p.today_date]={status:'preliminary',date:p.today_date,sources:['Карта світла'],outages:[['00:00','01:00'],['09:00','13:00'],['18:30','22:00']],alternatives:[{sources:['GPV'],outages:[['00:00','01:00'],['08:30','12:00'],['19:30','22:30']]}]};});
 await new Promise(setImmediate);
 const n={iso:r.payload.today_date,h:13,m:46,s:0},tick=r.context.window.__testUpdateCurrentPower,ctx=r.context.window.NasheSvitloOutageContext;
 assert.match(r.node('display').innerHTML,/За графіком/);
 assert.doesNotMatch(r.node('display').innerHTML,/Попередній графік/);
 assert.match(r.node('scheduleDetailsHost').innerHTML,/Попередні дані/);
 tick(n);assert.equal(r.node('powerNowLabel').textContent,'Зі світлом');assert.equal(r.node('powerRemaining').textContent,'Ще 4 год 44 хв');assert.equal(ctx('dacha',n).minutes,210);assert.equal(ctx('dacha',n).nextStartLabel,'18:30');assert.equal(ctx('dacha',n).preliminary,true);
 tick({...n,h:12,m:30});assert.equal(r.node('powerNowLabel').textContent,'Без світла');assert.equal(r.node('powerRemaining').textContent,'Ще 30 хв');assert.equal(ctx('dacha',{...n,h:12,m:30}).minutes,30);
 const entry=r.payload.locations.dacha.days[r.payload.today_date];entry.alternatives=[];tick(n);assert.equal(r.node('powerRemaining').hidden,false);assert.equal(ctx('dacha',n).preliminary,true);
 tick({...n,h:18,m:30});assert.equal(r.node('powerNowLabel').textContent,'Без світла');assert.equal(r.node('powerRemaining').textContent,'Ще 3 год 30 хв');
 tick({...n,h:22,m:0});assert.equal(r.node('powerNowLabel').textContent,'Зі світлом');
 entry.outages=[];tick(n);assert.equal(r.node('powerRemaining').hidden,true);assert.equal(ctx('dacha',n),null);
});


test('owner confirmed full-charge gap on Dec 5 is green without overwriting measured or generator bins',()=>{
 const code=source.slice(source.indexOf('function repairDec5EveningBins('),source.indexOf('function actualRuns('));
 const apply=vm.runInNewContext('function actualKyivMidnight(iso){return Date.parse(iso+"T00:00:00+02:00")}\n'+code+';ownerFullChargeDays');
 const date='2026-12-05',days={[date]:'1'.repeat(700)+'0235'+'0'.repeat(736)};
 const result=apply(days,'dacha',date,{h:16,m:22},null);
 assert.equal(result[date].slice(700,862),'4235'+'4'.repeat(158));
 assert.equal(result[date][862],'0');
 assert.equal(apply(days,'home',date,{h:16,m:22},null),days);
 assert.equal(apply(days,'dacha',date,{h:13,m:39},null),days);
});


test('shared card holding extends the green Fact run without a time cutoff',()=>{
 const code=source.slice(source.indexOf('function continueActualGreen('),source.indexOf('function actualRuns('));
 const apply=vm.runInNewContext(code+';continueActualGreen');
 const flow={state:'holding',updatedMs:Date.now()};
 const make=()=>[...'1'.repeat(982)+'0'.repeat(458)];
 const wall=make(),tail=apply(wall,flow,1029,false);
 assert.equal(tail.start,982);assert.equal(tail.end,1029);assert.equal(wall.slice(982,1029).join(''),'1'.repeat(47));assert.equal(wall[1029],'0');
 assert.equal(apply(make(),flow,1200,false).end,1200);
 for(const [state,running] of [[null,false],[{state:'discharging'},false],[{state:'unknown'},false],[flow,true]]){const w=make();assert.equal(apply(w,state,1029,running),null);assert.equal(w[982],'0');}
 const red=make();red[1010]='2';assert.equal(apply(red,flow,1029,false),null);
 const gen=make();gen[1010]='3';assert.equal(apply(gen,flow,1029,false),null);
});
test('rendered Fact gradient reaches the clock when the card is holding and updates on telemetry',async()=>{
 const r=runDashboard();await new Promise(setImmediate);
 const iso=r.payload.today_date,midnight=Date.parse(iso+'T00:00:00Z');
 const tz=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const [hh,mm]=tz.format(new Date(midnight)).split(':').map(Number),start=midnight-(hh*60+mm)*60000,days={};
 for(let i=0;i<1440;i++){
  const date=new Date(start+i*60000),key=date.toISOString().slice(0,10),at=date.getUTCHours()*60+date.getUTCMinutes();
  const bins=days[key]??Array(1440).fill('0');bins[at]=i<705?'2':i<982?'1':'0';days[key]=bins;
 }
 for(const key of Object.keys(days))days[key]=days[key].join('');
 let state='holding';const layer=r.node('actualGraphLayer'),styles={};layer.style.setProperty=(k,v)=>{styles[k]=v;};
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:null,locations:{dacha:{days}}})};
 r.context.window.NasheSvitloActualFlow=()=>({state,updatedMs:Date.now()});
 const render=r.context.window.__testRenderActualSchedule,n={iso,h:17,m:18,s:0};
 render(n);
 const stop=String(1038/1440*100);
 assert.ok(styles['--actual-colors'].includes('var(--green) '+stop+'%'),styles['--actual-colors']);
 assert.match(r.node('actualInfoDetail').textContent,/Поточний зелений період/);
 assert.match(r.node('actualInfoDetail').textContent,/Зі світлом: 5 год 30 хв/);
 state='discharging';render(n);
 assert.ok(!styles['--actual-colors'].includes('var(--green) '+stop+'%'));
 assert.doesNotMatch(r.node('actualInfoDetail').textContent,/Поточний зелений період/);
 assert.equal(typeof r.windowEvents['svitlo:actual-flow-update'],'function');
});


test('remaining owner-confirmed historical green gap is repaired before server migration',()=>{
 const code=source.slice(source.indexOf('function repairDec5EveningBins('),source.indexOf('function actualRuns('));
 const apply=vm.runInNewContext('function actualKyivMidnight(iso){return Date.parse(iso+"T00:00:00+02:00")}\n'+code+';ownerFullChargeDays');
 const date='2026-12-05',raw='4'.repeat(862)+'0'.repeat(50)+'1'.repeat(13)+'0'.repeat(515),days={[date]:raw};
 const result=apply(days,'dacha',date,{h:17,m:25},null);
 assert.equal(result[date].slice(862,925),'4'.repeat(50)+'1'.repeat(13));
 assert.equal(result[date][925],'0');
 assert.equal(apply(days,'dacha',date,{h:17,m:18},null),days);
 assert.equal(apply(days,'home',date,{h:17,m:25},null),days);
 const mixed={[date]:raw.slice(0,880)+'235'+raw.slice(883)};
 assert.equal(apply(mixed,'dacha',date,{h:17,m:25},null)[date].slice(880,883),'235');
});


test('owner confirmed evening outage appears red in the UI without altering neighboring green',()=>{
 const code=source.slice(source.indexOf('function repairDec5EveningBins('),source.indexOf('function actualRuns('));
 const apply=vm.runInNewContext('function actualKyivMidnight(iso){return Date.parse(iso+"T00:00:00+02:00")}\n'+code+';ownerFullChargeDays');
 const date='2026-12-05',raw='1'.repeat(1023)+'0'.repeat(15)+'1'.repeat(12)+'2'.repeat(44)+'0'.repeat(346);
 const days={[date]:raw};
 const fixed=apply(days,'dacha',date,{h:20,m:14},null);
 assert.equal(fixed[date],raw.slice(0,1023)+'5'.repeat(15)+raw.slice(1038));
 assert.equal(apply(days,'home',date,{h:20,m:14},null),days);
 assert.equal(apply(days,'dacha',date,{h:19,m:10},null),days);
});
test('short unknown transition visually favors red without changing raw data',()=>{
 const code=source.slice(source.indexOf('const ACTUAL_VISUAL_GAP='),source.indexOf('function renderActualSchedule('));
 const apply=vm.runInNewContext(code+';actualDisplayRuns');
 const wall=[...'1111100022222'];
 const r=apply(wall);
 assert.equal(r.display[1].mode,'2');assert.equal(r.display[1].a,5);assert.equal(r.display[1].b,13);assert.equal(r.display[1].gaps,3);
 assert.equal(wall.join(''),'1111100022222');
 assert.equal(apply([...'11111000000022222']).display[1].mode,'0');
 assert.equal(apply([...'1111100033333']).display[1].mode,'0');
});


test('crowded evening boundary labels are balanced around their real positions',()=>{
 const code=source.slice(source.indexOf('function packBoundaryRow('),source.indexOf('function updateBoundaryLanes('));
 const pack=vm.runInNewContext(code+';packBoundaryRow');
 const items=[{width:44,target:750},{width:44,target:760},{width:44,target:770}];
 const result=pack(items,0,1000,5);
 assert.deepEqual(Array.from(result),[711,760,809]);
 const edge=pack(items.map(x=>({...x,target:x.target+220})),0,1000,5);
 assert.ok(edge[2]+22<=1000);
 assert.ok(edge[1]-edge[0]>=49);
});
test('Solovky legacy renderer fills elapsed gaps green and rounds only observed outages',()=>{
 const code=source.slice(source.indexOf('function homeFactRuns('),source.indexOf('function groupActualBoundaries('));
 const paint=vm.runInNewContext('function roundActualTime(m){return Math.max(0,Math.min(1440,Math.round(m/15)*15))}\n'+code+';homeFactRuns');
 const wall=Array(1440).fill('0');
 wall.fill('1',15,360);wall.fill('5',368,536);wall[536]='4';wall.fill('1',555,630);wall.fill('1',645,820);
 const original=wall.join('');
 const runs=paint(wall,825);
 assert.equal(JSON.stringify(runs.map(r=>[r.a,r.b,r.mode])),JSON.stringify([[0,375,'1'],[375,540,'2'],[540,825,'1'],[825,1440,'0']]));
 assert.equal(wall.join(''),original);
 assert.ok(runs[0].gaps>0&&runs[2].gaps>0);
 const empty=paint(Array(1440).fill('0'),825);
 assert.equal(JSON.stringify(empty.map(r=>[r.a,r.b,r.mode])),JSON.stringify([[0,825,'1'],[825,1440,'0']]));
 const live=Array(1440).fill('0');live.fill('2',608,625);
 assert.equal(JSON.stringify(paint(live,625).map(r=>[r.a,r.b,r.mode])),JSON.stringify([[0,615,'1'],[615,625,'2'],[625,1440,'0']]));
 const brief=Array(1440).fill('1');brief.fill('2',601,603);
 assert.equal(paint(brief,825).filter(r=>r.mode==='2').length,0);
});

test('Solovko Fact bridges only short matching gaps and uses fresh net discharge at the cursor',()=>{
 const code=source.slice(source.indexOf('function homeFactRuns('),source.indexOf('function groupActualBoundaries('));
 const {prepare,paint}=vm.runInNewContext('function roundActualTime(m){return Math.max(0,Math.min(1440,Math.round(m/15)*15))}\n'+code+';({prepare:solovkyFactWall,paint:homeFactRuns})');
 const wall=Array(1440).fill('0');
 wall.fill('1',0,360);wall.fill('2',375,420);wall.fill('2',430,540);wall.fill('1',555,900);wall.fill('2',935,943);
 const original=wall.join('');
 const ready=prepare(wall,{state:'discharging',updatedMs:947*60000},951,0);
 assert.equal(wall.join(''),original);
 assert.equal(ready.wall.slice(420,430).join(''),'2'.repeat(10));
 assert.equal(ready.wall.slice(900,935).join(''),'0'.repeat(35));
 assert.equal(ready.wall.slice(943,951).join(''),'2'.repeat(8));
 const runs=paint(ready.wall,951);
 assert.equal(JSON.stringify(runs.map(r=>[r.a,r.b,r.mode])),JSON.stringify([[0,375,'1'],[375,540,'2'],[540,930,'1'],[930,951,'2'],[951,1440,'0']]));
 const stale=prepare(wall,{state:'discharging',updatedMs:940*60000},951,0);
 assert.equal(stale.wall[950],'0');
 const transition=Array(1440).fill('0');transition.fill('2',600,620);transition.fill('1',630,640);
 assert.equal(prepare(transition,null,640,0).wall[625],'0');
});

test('actual time buckets deduplicate without losing real transitions',()=>{
 const code=source.slice(source.indexOf('function groupActualBoundaries('),source.indexOf('function renderActualSchedule('));
 const group=vm.runInNewContext(code+';groupActualBoundaries');
 const items=[{minute:1143,rounded:1140,mode:'2'},{minute:1156,rounded:1155,mode:'1'},{minute:1158,rounded:1155,mode:'2'},{minute:1170,rounded:1170,mode:'1'}];
 const result=group(items);
 assert.equal(result.length,3);assert.equal(result[1].minute,1157);assert.equal(result[1].members.length,2);assert.equal(result[1].members[1].mode,'2');
 assert.equal(items.length,4);
});
test('Fact segments shorter than the rounded resolution do not claim zero duration',()=>{
 const start=source.indexOf('function roundActualTime('),end=source.indexOf('function activeLocation()',start);
 const segment=vm.runInNewContext('function pct(x){return x*100/1440}\n'+source.slice(start,end)+';timelineSegment');
 assert.match(segment('2',1154,1156,0,true),/Менше 15 хв/);
});


test('Fact paint uses the same rounded time coordinates as Plan without collapsing brief intervals',()=>{
 const code=source.slice(source.indexOf('function actualVisualGeometry('),source.indexOf('function groupActualBoundaries('));
 const geometry=vm.runInNewContext('function roundActualTime(m){return Math.max(0,Math.min(1440,Math.round(m/15)*15))}\n'+code+';actualVisualGeometry');
 const runs=[{a:0,b:1143,mode:'1'},{a:1143,b:1156,mode:'2'},{a:1156,b:1166,mode:'1'},{a:1166,b:1350,mode:'2'},{a:1350,b:1440,mode:'0'}];
 const painted=geometry(runs);
 assert.deepEqual(Array.from(painted,r=>r.visualB),[1140,1155,1170,1350,1440]);
 assert.equal(painted[3].visualA,1170);
 assert.equal(runs[3].a,1166);
 const short=geometry([{a:0,b:1154,mode:'1'},{a:1154,b:1156,mode:'2'},{a:1156,b:1440,mode:'1'}]);
 assert.equal(short[1].visualA,1154);assert.equal(short[1].visualB,1156);
 const cutoff=geometry([{a:0,b:1166,mode:'1'},{a:1166,b:1169,mode:'2'},{a:1169,b:1440,mode:'0'}]);
 assert.equal(cutoff[1].visualA,1166);assert.equal(cutoff[1].visualB,1169);
});


test('AVR gaps with continuous telemetry or bounded owner confirmation get estimated colors only',()=>{
 const code=source.slice(source.indexOf('const ACTUAL_VISUAL_GAP='),source.indexOf('function actualVisualGeometry('));
 const apply=vm.runInNewContext(code+';actualDisplayRuns');
 const wall=[...'11111'+'0'.repeat(20)+'22222'+'0'.repeat(12)+'11111'+'0'.repeat(15)+'11111'+'0'.repeat(10)];
 const coverage=Array(wall.length).fill('1');
 let r=apply(wall,{coverage});
 assert.equal(r.gaps.length,4);assert.equal(r.gaps[0].mode,'2');assert.equal(r.gaps[1].mode,'2');assert.equal(r.gaps[2].mode,'1');assert.equal(r.display.at(-1).mode,'1');
 assert.equal(wall[6],'0');
 coverage[7]='0';r=apply(wall,{coverage});
 assert.equal(r.display.some(x=>x.mode==='0'&&x.a===7&&x.b===8),true);
 assert.equal(apply(wall,{ownerUntil:30}).gaps.length,1);
 assert.equal(apply(wall).gaps.length,0);
 assert.equal(apply([...'11111'+'0'.repeat(46)+'22222'],{ownerUntil:100}).gaps[0].mode,'2');
 assert.equal(apply([...'11111'+'0'.repeat(20)+'33333'],{ownerUntil:100}).gaps.length,0);
});
test('dense AVR labels retain long outage endpoints and hide short switches',()=>{
 const code=source.slice(source.indexOf('function groupActualBoundaries('),source.indexOf('function renderActualSchedule('));
 const select=vm.runInNewContext(code+';selectFactBoundaryGroups');
 const mins=[270,285,315,330,360,375,465,480,555,570,585,660];
 const groups=mins.map(minute=>({minute,rounded:minute,members:[{minute}]}));
 const result=select(groups,[{mode:'2',a:585,b:660}]);
 assert.ok(result.length<=4);
 assert.ok(result.some(g=>g.minute===585));assert.ok(result.some(g=>g.minute===660));
 assert.ok(result.some(g=>g.minute===270));assert.equal(groups.length,12);
 const simple=groups.slice(0,3);
 assert.equal(select(simple,[]).length,3);
});


test('legacy Dacha AVR bridge works after the morning cutoff and respects known coverage gaps',()=>{
 const code=source.slice(source.indexOf('const ACTUAL_VISUAL_GAP='),source.indexOf('function actualVisualGeometry('));
 const apply=vm.runInNewContext(code+';actualDisplayRuns');
 const wall=[...'1'.repeat(748)+'0'.repeat(16)+'1'.repeat(30)+'0'.repeat(646)];
 let result=apply(wall,{legacyUntil:804,ownerUntil:709});
 assert.equal(result.gaps.length,1);assert.equal(result.gaps[0].mode,'1');
 assert.equal(result.gaps[0].reason,'legacy');assert.equal(result.display[0].b,794);
 assert.equal(result.display.at(-1).mode,'0');assert.equal(wall[748],'0');
 result=apply(wall,{legacyUntil:740,coverage:Array(1440).fill('0')});
 assert.equal(result.gaps.length,0);
 const coverage=Array(1440).fill('0');coverage.fill('1',748,764);
 assert.equal(apply(wall,{coverage}).gaps[0].reason,'coverage');
 assert.equal(apply([...'11111'+'0'.repeat(31)+'11111'],{legacyUntil:100}).gaps.length,0);
 assert.equal(apply([...'11111'+'0'.repeat(16)+'22222'],{legacyUntil:100}).gaps[0].mode,'2');
 assert.equal(apply([...'11111'+'0'.repeat(16)+'33333'],{legacyUntil:100}).gaps.length,0);
});


test('continuous AVR telemetry has no duration cap; only missing coverage is gray and future stays dark',()=>{
 const code=source.slice(source.indexOf('const ACTUAL_VISUAL_GAP='),source.indexOf('function actualVisualGeometry('));
 const apply=vm.runInNewContext(code+';actualDisplayRuns');
 const wall=[...'1'.repeat(100)+'0'.repeat(100)+'2'.repeat(20)+'0'.repeat(100)+'1'.repeat(20)+'0'.repeat(1100)];
 const coverage=Array(1440).fill('0');coverage.fill('1',100,200);coverage.fill('1',220,320);coverage[260]='0';coverage.fill('1',340,400);
 const r=apply(wall,{coverage,pastUntil:400,tailMode:'1'});
 assert.equal(r.display.some(x=>x.mode==='0'&&x.a===260&&x.b===261),true);
 assert.equal(r.gaps[0].b-r.gaps[0].a,100);
 assert.equal(r.display.at(-1).mode,'0');assert.equal(r.display.at(-1).a,400);
 assert.equal(wall[100],'0');
 const owner=apply(wall,{ownerUntil:820,pastUntil:820,tailMode:'1'});
 assert.equal(owner.display.filter(x=>x.mode==='0'&&x.a<820).length,0);
 assert.equal(owner.display.at(-1).a,820);
 const offline=apply([...'1111100011111'],{coverage:Array(13).fill('0'),coverageFrom:0,pastUntil:13});
 assert.equal(offline.gaps.length,0);
});


test('owner confirmation overrides incomplete rollout coverage and fresh tail never fills future',()=>{
 const code=source.slice(source.indexOf('const ACTUAL_VISUAL_GAP='),source.indexOf('function actualVisualGeometry('));
 const apply=vm.runInNewContext(code+';actualDisplayRuns');
 const wall=[...'1111100000222220000000000'],coverage=Array(wall.length).fill('0');coverage[5]='1';
 const r=apply(wall,{coverage,ownerUntil:20,pastUntil:23,tailMode:'1',liveFrom:21});
 assert.equal(r.display.some(x=>x.mode==='0'&&x.a<20),false);
 assert.equal(r.display.some(x=>x.mode==='0'&&x.a===20&&x.b===21),true);
 assert.equal(r.display.some(x=>x.mode==='1'&&x.a===21&&x.b===23),true);
 assert.equal(r.display.at(-1).a,23);
});


test('Dacha sampling seams between green observations or covered and live tail do not create gray stripes',()=>{
 const code=source.slice(source.indexOf('const ACTUAL_VISUAL_GAP='),source.indexOf('function actualVisualGeometry('));
 const apply=vm.runInNewContext(code+';actualDisplayRuns');
 const wall=[...'1'.repeat(800)+'0'.repeat(4)+'1'.repeat(20)+'0'.repeat(616)];
 const coverage=Array(1440).fill('0');coverage.fill('1',780,800);coverage.fill('1',804,824);
 const r=apply(wall,{coverage,pastUntil:824,bridgeSampling:true});
 assert.equal(r.display[0].mode,'1');assert.equal(r.display[0].b,824);
 assert.equal(r.gaps[0].reason,'sampling');assert.equal(wall[800],'0');
 const tail=[...'1'.repeat(800)+'0'.repeat(640)],c=Array(1440).fill('0');c.fill('1',800,810);
 const live=apply(tail,{coverage:c,pastUntil:816,tailMode:'1',liveFrom:814,bridgeSampling:true});
 assert.equal(live.display[0].b,816);assert.equal(live.display.at(-1).a,816);
 assert.equal(live.gaps.some(g=>g.reason==='sampling'&&g.a===810&&g.b===814),true);
 const offline=apply(tail,{coverage:c,pastUntil:830,tailMode:'1',liveFrom:828,bridgeSampling:true});
 assert.ok(offline.display.some(r=>r.mode==='0'&&r.a===810&&r.b===828));
 assert.ok(apply(tail,{coverage:c,pastUntil:816,bridgeSampling:true}).display.some(r=>r.mode==='0'&&r.a===810));
 const red=apply([...'11111000022222'],{coverage:Array(14).fill('0'),coverageFrom:0,pastUntil:14,bridgeSampling:true});
 assert.equal(red.gaps[0].mode,'2');
 const generator=apply([...'11111000033333'],{coverage:Array(14).fill('0'),coverageFrom:0,pastUntil:14,bridgeSampling:true});
 assert.equal(generator.gaps.length,0);
});


test('Dacha online continuity handles red tail, delayed polls, cursor-aligned readings and actual offline',()=>{
 const code=source.slice(source.indexOf('const ACTUAL_VISUAL_GAP='),source.indexOf('function actualVisualGeometry('));
 const {apply,online}=vm.runInNewContext(code+';({apply:actualDisplayRuns,online:actualOnlineFrom})');
 const wall=[...'1'.repeat(960)+'2'.repeat(165)+'0'.repeat(315)];
 const coverage=Array(1440).fill('0');
 coverage.fill('1',960,1125);
 const current=1143;
 // Latest sample at the exact cursor: there is no positive-width live
 // piece on its right, but the last 13 minutes are still enclosed evidence.
 coverage.fill('1',1125,1130);
 let from=online(wall,coverage,current,[1143]);
 let r=apply(wall,{coverage,pastUntil:current,onlineFrom:from,liveFrom:1143,tailMode:'2',bridgeSampling:true});
 assert.equal(r.display.at(-2).mode,'2');assert.equal(r.display.at(-2).b,current);
 assert.equal(r.display.at(-1).a,current);
 // The same result while a new poll is overdue, based on recent coverage.
 from=online(wall,coverage,current);
 assert.equal(from,1130);
 r=apply(wall,{coverage,pastUntil:current,onlineFrom:from,bridgeSampling:true});
 assert.equal(r.display.at(-2).mode,'2');assert.equal(r.display.at(-2).b,current);
 // After 15 minutes without any response the unsupported tail stays gray.
 from=online(wall,coverage,1150);
 assert.equal(from,null);
 r=apply(wall,{coverage,pastUntil:1150,onlineFrom:from,bridgeSampling:true});
 assert.equal(r.display.at(-1).a,1130);
 // Internal missed polls are joined; sustained historical loss is not.
 const internal=[...'11111'+'0'.repeat(12)+'11111'+'0'.repeat(16)+'11111'];
 r=apply(internal,{coverage:Array(internal.length).fill('0'),coverageFrom:0,bridgeSampling:true});
 assert.equal(r.display[0].b,22);assert.equal(r.display[1].mode,'0');assert.equal(r.display[1].b-r.display[1].a,16);
 assert.equal(wall[1125],'0'); // raw observations stay untouched
});

test('Home charging before planned restoration still uses next queue outage',async()=>{
 const r=runDashboard(p=>{p.locations.home.days[p.today_date]={status:'normal',address_conflict:true,outages:[['00:00','01:00'],['08:00','13:00'],['16:30','22:00']]};});
 await new Promise(setImmediate);
 const ctx=r.context.window.NasheSvitloOutageContext,n={iso:r.payload.today_date,h:12,m:54,s:0};
 const charge=ctx('home',n,true);
 assert.equal(charge.queuePlan,true);assert.equal(charge.current,false);assert.equal(charge.nextStartMinutes,216);assert.equal(charge.nextStartLabel,'16:30');
 assert.equal(ctx('home',n).current,true);
});

test('PowerOcean short current gaps retain last known state and do not color long outages',()=>{
 const code=source.slice(source.indexOf('function homeTailEstimates('),source.indexOf('function actualDisplayRuns('));
 const {tail,merge}=vm.runInNewContext(code+';({tail:homeTailEstimates,merge:mergeHomeEstimates})');
 const wall=[...'1'.repeat(10)+'0'.repeat(20)];
 const result=tail(wall,{state:'charging',updatedMs:12*60000},16,0);
 assert.equal(JSON.stringify(result),JSON.stringify([[10,12,'1'],[12,16,'1']]));
 assert.equal(tail(wall,{state:'charging',updatedMs:12*60000},22,0).length,0);
 const runs=merge([{mode:'1',a:0,b:10,gaps:0},{mode:'0',a:10,b:30,gaps:0}],result);
 assert.equal(runs.at(-1).a,16);assert.equal(runs.at(-1).mode,'0');
 assert.equal(runs.length,2);assert.equal(runs[0].a,0);assert.equal(runs[0].b,16);assert.equal(runs[0].gaps,6);
 assert.equal(wall[10],'0');
});

test('Dacha stale same-day published plan retains countdown but unknown and wrong-date plans never do',async()=>{
 const r=runDashboard(p=>{
  p.locations.dacha.days[p.today_date]={status:'normal',date:p.today_date,outages:[['02:00','03:00'],['11:00','17:00'],['22:00','24:00']]};
  p.updated_at=new Date(Date.now()-180*60000).toISOString();
 });
 await new Promise(setImmediate);
 const tick=r.context.window.__testUpdateCurrentPower,n={iso:r.payload.today_date,h:18,m:16,s:0};
 tick(n);
 assert.equal(r.node('powerNowLabel').textContent,'Зі світлом (старий план)');
 assert.equal(r.node('powerRemaining').textContent,'3 год 44 хв');
 const entry=r.payload.locations.dacha.days[n.iso];
 entry.status='stale';tick(n);
 assert.equal(r.node('powerRemaining').hidden,false);
 entry.status='unknown';tick(n);
 assert.equal(r.node('powerNowLabel').textContent,'Графік недоступний');
 assert.equal(r.node('powerRemaining').hidden,true);
 entry.status='normal';entry.date='2020-01-01';tick(n);
 assert.equal(r.node('powerRemaining').hidden,true);
});

test('independent emergency feed overrides stale schedule without requiring a Pages refresh',async()=>{
 const r=runDashboard(p=>{p.updated_at=new Date(Date.now()-180*60000).toISOString();p.locations.dacha.emergency=null;});
 await new Promise(setImmediate);
 const stamp=new Date().toISOString(),alert={level:'partial',source_type:'regional_pages',district_affected:true,source_checked:true,sources:['Київщина.info','Карта світла']};
 const timer=r.timers.find(x=>x.ms===60000);
 r.context.fetch=async()=>({ok:true,json:async()=>({version:1,checked_at:stamp,locations:{dacha:{status:'active',checked_at:stamp,alert}}})});
 await timer.fn();
 assert.match(r.node('display').innerHTML,/Екстрені відключення/);
 r.context.fetch=async()=>{throw Error('network');};
 await timer.fn();
 assert.match(r.node('display').innerHTML,/Екстрені відключення/);
});

test('emergency planned countdown stays color coded and compact without implying actual supply',async()=>{
 const r=runDashboard(p=>{
  p.locations.dacha.emergency={level:'partial',source_checked:true};
  p.locations.dacha.days[p.today_date]={date:p.today_date,status:'normal',outages:[['02:00','03:00'],['11:00','17:30'],['21:00','24:00']]};
 });
 await new Promise(setImmediate);
 const tick=r.context.window.__testUpdateCurrentPower,n={iso:r.payload.today_date,h:18,m:42,s:0};
 tick(n);
 assert.equal(r.node('powerNow').dataset.powerState,'power-on');
 assert.equal(r.node('powerRemaining').textContent,'2 год 18 хв');
 assert.match(r.node('display').innerHTML,/Екстрені відключення/);
 tick({...n,h:12,m:0});
 assert.equal(r.node('powerNow').dataset.powerState,'power-off');
 assert.equal(r.node('powerRemaining').textContent,'5 год 30 хв');
 r.payload.locations.dacha.days[n.iso].status='unknown';tick(n);
 assert.equal(r.node('powerNow').dataset.powerState,'power-unknown');
 assert.equal(r.node('powerRemaining').hidden,true);
});

test('PowerOcean historical collector outage gaps are bounded same-state estimates, not measured minutes',()=>{
 const code=source.slice(source.indexOf('function homeHistoryEstimates('),source.indexOf('function homeTailEstimates('));
 const estimate=vm.runInNewContext(code+';homeHistoryEstimates');
 const rows=[[5,20,'1'],[50,60,'1'],[80,90,'2'],[120,140,'2'],[180,190,'2']];
 const expected=[[20,50,'1'],[90,120,'2']];
 assert.equal(JSON.stringify(estimate(rows,200,'2026-12-07')),JSON.stringify(expected));
 assert.equal(estimate(rows,200,'2026-12-09').length,0);
 assert.equal(estimate([[780,800,'1'],[834,840,'1']],900,'2026-12-08').length,0);
 assert.equal(estimate([[10,20,'1'],[40,50,'1']],35,'2026-12-08').length,0);
 assert.equal(estimate([[10,20,'1'],[40,50,'1']],1440,'2026-12-07').length,1);
 assert.equal(estimate([[10,20,'1'],[40,50,'2']],1440,'2026-12-07').length,0);
 assert.equal(estimate([[10,20,'1']],1440,'2026-12-08').length,0);
});

test('daily history totals match colored graph and keep estimate and observed statistics separate',()=>{
 const code=source.slice(source.indexOf('function dailyHistorySummary('),source.indexOf('function renderHistoryGraph('));
 const summarize=vm.runInNewContext(code+';dailyHistorySummary');
 const actual={day_minutes:1440,off_starts:0,segments:[[0,60,'1'],[90,150,'1'],[180,240,'2'],[270,330,'2'],[400,450,'1'],[500,530,'2']]};
 const estimates=[[60,90,'1'],[240,270,'2']];
 const s=summarize(actual,estimates,[[180,330],[500,530]],true);
 assert.equal(s.on,200);assert.equal(s.off,180);assert.equal(s.unknown,1060);
 assert.equal(s.estimatedOn,30);assert.equal(s.estimatedOff,30);assert.equal(s.observedOn,170);assert.equal(s.observedOff,150);
 assert.equal(s.starts,2);assert.equal(s.agreement,100);assert.equal(s.observedAgreement,100);
 assert.equal(s.on+s.off+s.generator+s.unknown,1440);
 assert.equal(summarize(null,[],[],false),null);
 const partial=summarize({day_minutes:1440,off_starts:0,segments:[[0,30,'2']]},[],[],false);
 assert.equal(partial.starts,0);assert.equal(partial.agreement,null);
 const overlap=summarize(actual,[[0,90,'2']],[],true);
 assert.equal(overlap.on,170);assert.equal(overlap.estimatedOff,30);
});

test('Dec 8 building reference stays intact while bounded same-state gaps outside it can be estimated',()=>{
 const code=source.slice(source.indexOf('const HOME_DEC8_REFERENCE='),source.indexOf('function homeDec7Points('));
 const repair=vm.runInNewContext(code+';homeDec8ReferenceDays');
 const raw={'2026-12-08':'1'.repeat(1440)},now=Date.parse('2026-12-08T19:00:00Z');
 const fixed=repair(raw,now)['2026-12-08'];
 assert.equal(fixed.slice(258,380),'5'.repeat(122));assert.equal(fixed.slice(696,911),'5'.repeat(215));assert.equal(fixed[912],'1');
 const est=vm.runInNewContext(source.slice(source.indexOf('function homeHistoryEstimates('),source.indexOf('function homeTailEstimates('))+';homeHistoryEstimates');
 assert.equal(JSON.stringify(est([[0,10,'1'],[20,30,'1']],1440,'2026-12-08')),JSON.stringify([[10,20,'1']]));
 assert.equal(est([[0,10,'1'],[46,60,'1']],1440,'2026-12-08').length,0);
 assert.equal(est([[360,370,'1'],[378,500,'2']],1440,'2026-12-08').length,0);
 assert.equal(est([[380,390,'1'],[400,410,'1']],1440,'2026-12-08').length,0);
 assert.equal(JSON.stringify(est([[1031,1040,'1'],[1050,1070,'1']],1440,'2026-12-08')),JSON.stringify([[1040,1050,'1']]));
 assert.equal(est([[1031,1040,'1'],[1056,1070,'1']],1440,'2026-12-08').length,0);
});

test('generator accounting opens and stays open inside location-tagged EcoFlow root; start and stop are authenticated',async()=>{
 const r=runDashboard();await new Promise(setImmediate);
 let since=null;const calls=[];
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:since,locations:{}}),generatorAccounting:async(action,token)=>{calls.push({action:action.action,token});since=action.action==='start'?Date.now():null;}};
 const toggle=r.node('actualGenToggle'),auth=r.node('actualGenAuth'),key=r.node('actualAdminKey');
 r.context.window.__testRenderActualSchedule();
 assert.equal(toggle.disabled,false);
 toggle.events.click();
 // Simulate bubbling inside an ancestor with data-location, not a navigation button.
 const cancelHandler=r.documentListeners.click.find(fn=>fn.toString().includes('clearActualGenerator'));
 assert.ok(cancelHandler);
 cancelHandler({target:{closest:sel=>sel.includes('button[data-location]')?null:r.node('ecoflow')}});
 assert.equal(auth.hidden,false);assert.equal(toggle.getAttribute('aria-expanded'),'true');
 key.value='wrong';await r.node('actualGenConfirm').events.click();assert.equal(calls.length,0);assert.equal(auth.hidden,false);
 key.value='a'.repeat(64);await r.node('actualGenConfirm').events.click();
 assert.equal(calls.length,1);assert.equal(calls[0].action,'start');assert.equal(key.value,'');assert.equal(auth.hidden,true);assert.match(toggle.textContent,/вимкнення/);
 toggle.events.click();assert.equal(auth.hidden,false);
 key.value='a'.repeat(64);await r.node('actualGenConfirm').events.click();
 assert.equal(calls[1].action,'stop');assert.match(toggle.textContent,/запуск/);
 toggle.events.click();key.value='secret';
 r.document.visibilityState='hidden';
 r.documentListeners.visibilitychange.find(fn=>fn.toString().includes('actualAdminKey'))();
 assert.equal(key.value,'');assert.equal(auth.hidden,false);
 cancelHandler({target:{closest:()=>r.locations[0]}});assert.equal(auth.hidden,true);
});

test('conditional schedule polling uses only validated in-memory data and resets after reconnect',async()=>{
  const r=runDashboard();
  await new Promise(setImmediate);
  const poll=r.timers.find(t=>t.ms===15000).fn;
  const calls=[];
  const replies=[
    {ok:true,headers:{get:()=>'"day1"'},json:async()=>r.payload},
    {ok:false,status:304,json:async()=>assert.fail('304 has no body')},
    {ok:true,headers:{get:()=>'"day2"'},json:async()=>({...r.payload,revision:2})},
    {ok:true,json:async()=>r.payload}
  ];
  r.context.fetch=async(url,opts)=>{
    if(!url.startsWith('./data.json'))return {ok:false};
    calls.push(opts);
    return replies.shift();
  };
  await poll();
  const count=r.events.length;
  await poll();
  assert.equal(r.events.length,count);
  await poll();
  assert.ok(r.events.length>count);
  r.windowEvents.online();
  await new Promise(setImmediate);
  assert.deepEqual(calls.map(o=>o.headers['If-None-Match']),[undefined,'"day1"','"day1"',undefined]);
  assert.ok(calls.every(o=>o.cache==='no-store'));
});

test('clock updates immediately on resume and keeps the date node intact', async()=>{
  const r=runDashboard(null,'2026-12-12T12:34:56Z');
  await new Promise(setImmediate);
  assert.equal(r.node('kyivTime').textContent,'14:34:56');
  const date=r.node('kyivDate').textContent;
  let writes=0;
  Object.defineProperty(r.node('kyivDate'),'textContent',{get:()=>date,set:()=>{writes++;}});
  r.node('kyivTime').textContent='--:--:--';
  r.document.visibilityState='visible';
  for(const listener of r.documentListeners.visibilitychange)listener();
  assert.equal(r.node('kyivTime').textContent,'14:34:56');
  assert.equal(writes,0);
});

test('rapid statistics navigation shares the pending request and retries after a failure',async()=>{
  const r=runDashboard();
  await new Promise(setImmediate);
  let calls=0,reject;
  r.context.fetch=()=>{calls++;return new Promise((_,fail)=>{reject=fail;});};
  r.siteViews[1].events.click();
  r.siteViews[0].events.click();
  r.siteViews[1].events.click();
  assert.equal(calls,1);
  reject(new Error('offline'));
  await new Promise(setImmediate);
  assert.match(r.node('seasonContent').textContent,/не вдалося/);
  r.siteViews[0].events.click();
  r.siteViews[1].events.click();
  assert.equal(calls,2);
  reject(new Error('offline'));
  await new Promise(setImmediate);
});

test('UTC block reads preserve minute order across midnight, missing days and DST',()=>{
 const read=vm.runInNewContext(source.slice(source.indexOf('function actualWindow('),source.indexOf('function actualDateTime('))+';actualWindow');
 const start=Date.parse('2026-10-24T21:00:00Z');
 const days={'2026-10-24':'4'.repeat(1440),'2026-10-25':'520'.repeat(480)};
 for(const size of [1380,1440,1500]){
  assert.equal(read(days,start,size),'4'.repeat(180)+days['2026-10-25'].slice(0,size-180));
 }
 assert.equal(read({...days,'2026-10-24':'5'},start,1440),'0'.repeat(180)+days['2026-10-25'].slice(0,1260));
 assert.equal(read(null,start,1500),'0'.repeat(1500));
});

test('daily excess uses observed outage time only and labels lower bounds',()=>{
 const excess=vm.runInNewContext(source.slice(source.indexOf('function outageExcess('),source.indexOf('function renderHistoryGraph('))+';outageExcess',{seasonMinutes:m=>m+' хв'});
 const plan={status:'normal',outages:[['00:00','01:00']],total_minutes:60};
 const run=(off,on,p=plan,r=[[0,60]],size=1440)=>excess({observedOff:off,observedOn:on,off:off+50},p,r,size);
 assert.match(run(103,1337),/графік на 45 хв/);
 assert.match(run(103,900),/щонайменше на 45 хв/);
 assert.equal(run(60,900),'');
 assert.equal(run(69,900),'');
 assert.match(run(70,900),/щонайменше на 15 хв/);
 assert.equal(run(103,1337,{...plan,status:'preliminary'}),'');
 assert.equal(run(103,1337,plan,[[0,60],[50,70]]),'');
 assert.equal(run(103,1337,plan,[[0,60]],1500),'');
 assert.equal(run(103,1337,null),'');
});

function comparisonHelpers(){
 return Function(source.slice(source.indexOf('function quarterStats('),source.indexOf('function showPlanMatch('))+';return {quarterStats,lightDifference,visibleDifference}')();
}
test('quarter comparison excludes missing slots, background green, generator and future samples',()=>{
 const {quarterStats,lightDifference}=comparisonHelpers();
 const visual=['1','2','3','1','0','2'].map((mode,i)=>({mode,visualA:i*15,visualB:(i+1)*15}));
 const wall=('1'.repeat(15)+'2'.repeat(15)+'3'.repeat(15)+'0'.repeat(30)+'2'.repeat(15)).split('');
 const stats=quarterStats(visual,75,[[0,15],[45,60]],wall);
 assert.deepEqual(stats,{on:15,off:15,generator:15,unknown:30,planned:15,missingOff:15,matched:0,compared:30,available:true});
 assert.equal(lightDifference(stats,false),0);
 assert.equal(quarterStats(visual,75,[],wall,[{a:45,b:60,mode:'1'}]).on,30);
 assert.equal(quarterStats(visual,22,[]).off,0);
 assert.equal(quarterStats(visual,23,[]).off,15);
 for(const bad of [null,[[0,15],[12,30]],[[0,1441]],[[5,1]]]){
  const stats=quarterStats(visual,30,bad);
  assert.equal(stats.available,false);
  assert.equal(lightDifference(stats,false),0);
 }
});
test('partial comparison only shows differences guaranteed for every possible gap state',()=>{
 const {lightDifference}=comparisonHelpers();
 const base={available:true,compared:600,off:240,unknown:45,missingOff:15,generator:0};
 const change=(planned,other={})=>lightDifference({...base,planned,...other},false);
 assert.equal(change(300),30);
 assert.equal(change(195),-30);
 for(const p of [225,240,255,270])assert.equal(change(p),0);
 for(const other of [{available:false},{compared:0},{generator:15}])assert.equal(change(300,other),0);
 assert.equal(lightDifference({...base,planned:300},true),0);
});

test('12:10 dashboard shows one perfect match and four hours everywhere',async()=>{
 const r=runDashboard(payload=>{
  const date=payload.today_date;
  payload.locations.dacha.days[date]={date,status:'normal',sources:[],
    outages:[['02:00','06:00'],['13:00','19:00'],['23:30','24:00']]};
 },'2026-12-14T10:10:00Z');
 await new Promise(setImmediate);
 const days={'2026-12-13':'0'.repeat(1320)+'1'.repeat(120),
  '2026-12-14':'11'+'2'.repeat(235)+'1'.repeat(366)+'0'.repeat(837)};
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:null,locations:{dacha:{days}}})};
 r.windowEvents['svitlo:actual-update']();
 const markup=r.node('display').innerHTML;
 assert.match(markup,/metric-primary.*metric-secondary.*id="factNote".*id="metricInfoControl".*id="actualGraphLayer"/);
 assert.equal(r.node('planMatch').textContent,'100%');
 assert.equal(r.node('factNote').textContent,'');
 assert.equal(r.node('factNote').getAttribute('aria-label'),'');
 assert.match(r.node('actualInfoDetail').textContent,/Без світла: 4 год/);
 assert.doesNotMatch(r.node('actualInfoDetail').textContent,/3 год 55 хв|Точні виміри/);
 days['2026-12-14']='0'.repeat(1440);
 r.windowEvents['svitlo:actual-update']();
 assert.equal(r.node('factNote').textContent,'');
});

test('61% match and 5h30 deficit turn red and reset when observations disappear',async()=>{
 const r=runDashboard(payload=>{
  const date=payload.today_date;
  payload.locations.dacha.days[date]={date,status:'normal',sources:[],outages:[]};
 },'2026-12-20T12:00:00Z');
 await new Promise(setImmediate);
 const days={};
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:null,locations:{dacha:{days}}})};
 function update(raw){
  days['2026-12-19']='0'.repeat(1320)+raw.slice(0,120);
  days['2026-12-20']=raw.slice(120).padEnd(1440,'0');
  r.windowEvents['svitlo:actual-update']();
 }
 update('2'.repeat(330)+'1'.repeat(510));
 assert.equal(r.node('planMatch').textContent,'61%');
 const [lead,duration]=r.node('factNote').parts;
 assert.equal(lead.className,'fact-prefix');
 assert.equal(lead.textContent,'На ');
 assert.equal(duration,'5 год 30 хв');
 assert.equal(r.node('factNote').textContent,'На 5 год 30 хв');
 assert.equal(r.node('planMatch').getAttribute('data-tone'),'bad');
 update('0'.repeat(840));
 assert.equal(r.node('planMatch').getAttribute('data-tone'),null);
});

test('match uses quarters and extra light never triggers a red percentage',async()=>{
 const r=runDashboard(payload=>{
  const date=payload.today_date;
  payload.locations.dacha.days[date]={date,status:'normal',sources:[],outages:[['00:00','04:00'],['10:00','13:00'],['15:00','16:00'],['18:30','23:30']]};
 },'2026-12-15T18:55:00Z');
 await new Promise(setImmediate);
 const days={};
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:null,locations:{dacha:{days}}})};
 function check(raw,value){
  days['2026-12-14']='0'.repeat(1320)+raw.slice(0,120);
  days['2026-12-15']=raw.slice(120).padEnd(1440,'1');
  r.windowEvents['svitlo:actual-update']();
  assert.equal(r.node('planMatch').textContent,value);
 }
 const plan='2'.repeat(240)+'1'.repeat(360)+'2'.repeat(180)+'1'.repeat(120)+'2'.repeat(60)+'1'.repeat(150)+'2'.repeat(145);
 check(plan,'100%');
 for(const [missed,value] of [[1,'100%'],[13,'99%'],[38,'96%'],[125,'90%'],[138,'89%'],[225,'82%']]){
  check('1'.repeat(missed)+plan.slice(missed),value);
  assert.equal(r.node('planMatch').getAttribute('data-tone'),missed===1?null:'good');
 }
 for(const [missed,value,tone] of [[135,'89%','bad'],[120,'90%',null]]){
  check(plan.slice(0,240)+'2'.repeat(missed)+plan.slice(240+missed),value);
  assert.equal(r.node('planMatch').getAttribute('data-tone'),tone);
  check('1'.repeat(missed)+plan.slice(missed),value);
  assert.equal(r.node('planMatch').getAttribute('data-tone'),'good');
 }
 check(plan.slice(0,780)+'2'.repeat(15)+'1'.repeat(315)+plan.slice(1110),'94%');
 assert.equal(r.node('factNote').textContent,'На 45 хв');
 assert.equal(r.node('factNote').getAttribute('data-tone'),'good');
 check('2'.repeat(1255),'50%');
 assert.equal(r.node('factNote').getAttribute('data-tone'),'bad');
 check('0'.repeat(20)+'3'.repeat(10)+plan.slice(30),'100%');
 assert.equal(r.node('planMatch').getAttribute('data-caption'),'Збіг із графіком');
 assert.equal(r.node('factNote').textContent,'');
 check('0'.repeat(1255),'Немає даних');
});

test('identical flow events preserve Fact nodes and telemetry loss clears them',async()=>{
 const r=runDashboard(()=>{},'2026-12-15T10:00:00Z');
 await new Promise(setImmediate);
 const days={'2026-12-14':'1'.repeat(1440),'2026-12-15':'2'.repeat(120)+'1'.repeat(1320)};
 let frame={locations:{dacha:{days}}};
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>frame};
 const update=r.windowEvents['svitlo:actual-flow-update'];
 update();
 const bars=r.node('actualGraphLayer'),labels=r.node('actualBoundaryLayer');
 const original=frame;
 assert.ok(bars.innerHTML&&labels.innerHTML);
 let writes=0;
 for(const el of [bars,labels]){
  let value=el.innerHTML;
  Object.defineProperty(el,'innerHTML',{get:()=>value,set:v=>{writes++;value=v;}});
 }
 for(let i=0;i<50;i++)update();
 assert.equal(writes,0);
 frame=null;update();
 assert.equal(bars.innerHTML,'');
 assert.equal(labels.innerHTML,'');
 assert.equal(r.node('planMatch').textContent,'Очікуємо');
 frame=original;update();
 assert.ok(bars.innerHTML&&labels.innerHTML);
 const old=labels.innerHTML;
 days['2026-12-15']='2'.repeat(60)+'1'.repeat(1380);
 update();
 assert.notEqual(labels.innerHTML,old);
});

test('today totals stop at the current Kyiv minute even with future samples',async()=>{
 const r=runDashboard(()=>{},'2026-12-15T22:05:00Z');
 await new Promise(setImmediate);
 const days={'2026-12-15':'1'.repeat(1320)+'2'.repeat(120),'2026-12-16':'2'.repeat(1440)};
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({locations:{dacha:{days}}})};
 r.windowEvents['svitlo:actual-update']();
 const rows=Object.fromEntries(JSON.parse(r.node('actualInfoDetail').dataset.helpRows));
 assert.equal(rows['Без світла'],'0 хв');
 assert.equal(rows['Зі світлом'],'0 хв');
 assert.equal(rows['Без даних'],'0 хв');
 assert.equal(rows['Актуальність'],'Накопичуємо дані');
 assert.doesNotMatch(JSON.stringify(rows),/00:05|5 хв/);
});

test('December 17 screenshot: three different quarters, one extra quarter with power',async()=>{
 const r=runDashboard(payload=>{
  const date=payload.today_date;
  payload.locations.dacha.days[date]={date,status:'normal',sources:[],outages:[['03:30','08:00'],['13:00','20:30'],['23:30','24:00']]};
 },'2026-12-17T19:25:00Z');
 await new Promise(setImmediate);
 const days={};
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({locations:{dacha:{days}}})};
 function update(raw){
  days['2026-12-16']='0'.repeat(1320)+raw.slice(0,120);
  days['2026-12-17']=raw.slice(120).padEnd(1440,'0');
  r.windowEvents['svitlo:actual-update']();
 }
 update('1'.repeat(220)+'000'+'2'.repeat(265)+'00000'+'1'.repeat(287)+'000'+'2'.repeat(435)+'000'+'1'.repeat(63)+'0');
 assert.equal(r.node('planMatch').textContent,'97%');
 const note=r.node('factNote');
 assert.equal(note.textContent,'На 15 хв');
 assert.equal(note.getAttribute('data-caption'),'більше світла');
 assert.equal(note.getAttribute('data-tone'),'good');
 assert.match(note.title,/На 15 хв більше світла/);
 assert.equal(r.node('lightDifferenceInfo').textContent,note.title);
 const info=r.node('actualInfoDetail').textContent;
 assert.match(info,/12 год \/ 11 год 45 хв/);
 assert.match(info,/На 15 хв більше світла/);
 assert.doesNotMatch(info,/Точні виміри|Останні дані до/);
 for(const [,n] of info.matchAll(/(\d+) хв/g))assert.equal(+n%15,0);
 const layer=r.node('actualGraphLayer').innerHTML;
 assert.match(layer,/4 год 30 хв/);
 assert.match(layer,/7 год 15 хв/);
 assert.doesNotMatch(layer,/точний облік|хв без даних/);
 update('1'.repeat(225)+'2'.repeat(270)+'1'.repeat(285)+'2'.repeat(450)+'1'.repeat(55));
 assert.equal(r.node('planMatch').textContent,'98%');
 assert.equal(note.textContent,'');
 assert.equal(note.title,'');
 assert.equal(r.node('lightDifferenceInfo').textContent,'');
});
test('history rounds shared boundaries without modifying the archive or inventing a gap',()=>{
 const quarters=Function(source.slice(source.indexOf('function historyQuarters('),source.indexOf('function renderHistoryGraph('))+';return historyQuarters')();
 const raw=[[0,65,'1'],[65,208,'2'],[208,209,'1'],[209,461,'2'],[461,1500,'1']];
 const before=JSON.stringify(raw);
 assert.deepEqual(quarters(raw),[[0,60,'1'],[60,210,'2'],[210,465,'2'],[465,1500,'1']]);
 assert.equal(JSON.stringify(raw),before);
});

test('estimated transition uses the same quarters as the chart and clears on recovery',async()=>{
 const r=runDashboard(payload=>{
  const date=payload.today_date;
  payload.locations.dacha.days[date]={date,status:'normal',sources:[],outages:[['00:00','04:00']]};
 },'2026-12-15T10:00:00Z');
 await new Promise(setImmediate);
 const days={'2026-12-14':'1'.repeat(1320)+'2'.repeat(120),'2026-12-15':'2'.repeat(60)+'0'.repeat(20)+'1'.repeat(1360)};
 r.context.window.NasheSvitloEcoFlowLive={actual:()=>({locations:{dacha:{days}}})};
 r.windowEvents['svitlo:actual-update']();
 assert.equal(r.node('factNote').textContent,'На 45 хв');
 assert.equal(r.node('factNote').getAttribute('data-caption'),'більше світла');
 assert.match(r.node('factNote').getAttribute('aria-label'),/На 45 хв більше/);
 assert.equal(r.node('planMatch').textContent,'94%');
 for(const [minutes,shown] of [[10,15],[14,15],[15,15],[22,15],[23,30],[27,30],[29,30],[30,30],[37,30],[38,45]]){
  days['2026-12-15']='2'.repeat(100-minutes)+'0'.repeat(20)+'1'.repeat(1320+minutes);
  r.windowEvents['svitlo:actual-update']();
  assert.equal(r.node('factNote').textContent,'На '+shown+' хв');
  assert.ok(r.node('factNote').getAttribute('aria-label').includes('На '+shown+' хв'));
 }
 for(const off of [91,92,98,99,101,108,109]){
  days['2026-12-15']='2'.repeat(off)+'0'.repeat(20)+'1'.repeat(1420-off);
  r.windowEvents['svitlo:actual-update']();
  assert.equal(r.node('factNote').textContent,'');
  assert.equal(r.node('factNote').getAttribute('aria-label')??'','');
  assert.ok(r.node('planMatch').textContent);
 }
 days['2026-12-15']='2'.repeat(123)+'0'.repeat(20)+'1'.repeat(1297);
 r.windowEvents['svitlo:actual-update']();
 assert.equal(r.node('factNote').textContent,'На 30 хв');
 assert.equal(r.node('factNote').getAttribute('data-caption'),'менше світла');
 assert.equal(r.node('factNote').getAttribute('data-tone'),'bad');
 days['2026-12-15']='2'.repeat(120)+'1'.repeat(1320);
 r.windowEvents['svitlo:actual-update']();
 assert.equal(r.node('factNote').textContent,'');
 assert.equal(r.node('planMatch').textContent,'100%');
});

function openingHarness() {
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const timers=new Map(), events=[], root=new NodeStub('html');
  const window={dispatchEvent:e=>events.push(e.type)};
  vm.runInNewContext(script,{
    window,Event,document:{visibilityState:'hidden',documentElement:root,
      querySelector:()=>({}),getElementById:()=>null,addEventListener(){}},
    setTimeout(fn,ms){timers.set(ms,fn);return ms;},clearTimeout:id=>timers.delete(id)
  });
  return {opening:window.svitloOpening,events,timers,root};
}

test('dashboard reveals together in either load order and only once',()=>{
  for(const order of [['plan','station','fact'],['fact','station','plan']]){
    const {opening,events,timers,root}=openingHarness();
    for(const part of order){
      assert.ok(opening.pending && root.classList.contains('launching'));
      opening.update(part);
    }
    opening.update('fact');
    assert.deepEqual(events,['svitlo:revealed']);
    assert.ok(!opening.pending && !root.classList.contains('launching'));
    assert.equal(timers.size,0);
  }
});

test('late telemetry cannot restart the opening or indefinitely delay the schedule',()=>{
  for(const timeout of [850,2600]){
    const {opening,timers,events}=openingHarness();
    if(timeout===850)opening.update('plan');
    timers.get(timeout)();
    assert.equal(opening.pending,false);
    for(const part of ['station','fact','plan'])opening.update(part);
    assert.deepEqual(events,['svitlo:revealed']);
  }
});

test('match help uses elapsed observations without future padding, estimates or generator time',()=>{
 const hint=Function(source.slice(source.indexOf('function observationHint('),source.indexOf('function showToday('))+';return observationHint')();
 const totals=[1410,5,5,10,5,5];
 assert.equal(hint(totals,50),'Дані є за 50% часу без генератора.');
 assert.equal(hint(totals,30),'');
 assert.equal(hint([1430,0,0,10,0,0],10),'');
 assert.equal(hint([1440,0,0,0,0,0],0),'');
 assert.equal(hint([1440,0,0,0,0,0],10),'Дані є за 0% часу від опівночі.');
 assert.equal(hint([1439,1,0,0,0,0],600),'Дані є за <1% часу від опівночі.');
 assert.equal(hint([1,1498,0,0,0,0],1499),'Дані є за <100% часу від опівночі.');
});

test('only verified locations show a group and alerts need no leading separator',async()=>{
 const r=runDashboard(p=>{
  p.locations.dacha.address_verified=true;
  p.locations.home.address_verified=false;
  p.locations.home.emergency={level:'active',message:'Екстрені відключення'};
 });
 await new Promise(setImmediate);
 assert.match(r.node('hint-dacha').textContent,/^Група 3/);
 assert.match(r.node('hint-home').textContent,/^Екстрені відключення/);
 assert.doesNotMatch(r.node('hint-solovky').textContent,/Група/);
});

test('cached visible pages resume immediately without a visibility event',async()=>{
 const r=runDashboard(null,'2026-12-12T12:34:56Z');
 await new Promise(setImmediate);
 const calls=[];
 r.context.fetch=url=>{calls.push(String(url));return new Promise(()=>{});};
 r.node('kyivTime').textContent='stale';
 r.document.visibilityState='hidden';
 r.windowEvents.pageshow({persisted:true});
 r.document.visibilityState='visible';
 r.windowEvents.pageshow({persisted:false});
 assert.equal(r.node('kyivTime').textContent,'stale');
 assert.equal(calls.length,0);
 r.windowEvents.pageshow({persisted:true});
 for(const fn of r.documentListeners.visibilitychange)fn();
 assert.equal(r.node('kyivTime').textContent,'14:34:56');
 for(const name of ['data.json','emergency.json'])
  assert.equal(calls.filter(url=>url.includes(name)).length,1);
});

test('Home never paints gaps, short outages or future minutes green',()=>{
 const code=source.slice(source.indexOf('function observedHomeRuns('),source.indexOf('function homeFactRuns('));
 const paint=vm.runInNewContext(code+';observedHomeRuns');
 const wall='222000215441'.split('');
 const raw=paint(wall,11).map(r=>r.mode.repeat(r.b-r.a)).join('');
 assert.equal(raw,'222000212110');
 assert.equal(paint(Array(1440).fill('0'),705)[0].mode,'0');
});

test('Home compares the displayed plan while preserving emergency warnings',async()=>{
 for(const [level,status,conflict,outages,want] of [
  ['active','normal',false,[['00:00','06:00']],'50%'],
  ['partial','normal',true,[['00:00','06:00']],'50%'],
  ['active','preliminary',false,[['00:00','06:00']],'50%'],
  ['partial','stale',false,[['00:00','06:00']],'50%'],
  ['active','normal',false,[],'100%'],
  ['active','stale',false,[],'100%'],
  ['active','suspended',false,[],'Недоступно']
 ]){
  const r=runDashboard(p=>{
   const loc=p.locations.home,date=p.today_date;
   loc.emergency.level=level;
   loc.days[date]={date,status,address_conflict:conflict,previously_confirmed:status==='stale',outages,sources:[]};
  },'2026-12-24T10:00:00Z');
  await new Promise(setImmediate);
  r.locations[1].onclick();
  const days={'2026-12-23':'0'.repeat(1320)+'4'.repeat(120),'2026-12-24':'1'.repeat(600)+'0'.repeat(840)};
  r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:null,locations:{home:{days}}})};
  r.windowEvents['svitlo:actual-update']();
  assert.equal(r.node('planMatch').textContent,want,level+' '+status);
  assert.match(r.node('display').innerHTML,/Екстрений графік/);
 }
});

test('Home estimates only connected transitions and keeps the original observation mask',()=>{
 const code=source.slice(source.indexOf('function observedHomeRuns('),source.indexOf('function homeFactRuns('));
 const paint=vm.runInNewContext(code+';observedHomeRuns');
 const wall='110000220000'.split('');
 const run=(coverage,fresh)=>paint(wall,10,coverage,fresh).map(r=>r.mode.repeat(r.b-r.a)).join('');
 assert.equal(run('111111111111'),'111122222200');
 assert.equal(run('110000110000'),'110000220000');
 assert.equal(run('111111110000',{minute:9,mode:'1'}),'111122220100');
 assert.equal(run('111111110000',{contact:8}),'111122222200');
 assert.equal(run('111111110000',{minute:2,mode:'1'}),'111122220000');
 assert.equal(wall.join(''),'110000220000');
});

test('Dacha shows a deficit against an explicit preliminary 24 h plan only after a mismatch',async()=>{
 const r=runDashboard(p=>{
  const date=p.today_date;
  p.locations.dacha.days[date]={date,status:'preliminary',outages:[],sources:[]};
 },'2026-12-27T19:09:21Z');
 await new Promise(setImmediate);
 const days={'2026-12-26':'0'.repeat(1320)+'1'.repeat(120)};
 const update=(mode)=>{
  days['2026-12-27']='1'.repeat(810)+mode.repeat(459)+'0'.repeat(171);
  r.context.window.NasheSvitloEcoFlowLive={actual:()=>({generatorSince:null,locations:{dacha:{days}}})};
  r.windowEvents['svitlo:actual-update']();
 };
 update('1');
 assert.equal(r.node('preliminaryComparison').hidden,true);
 update('2');
 assert.equal(r.node('preliminaryComparison').hidden,false);
 assert.equal(r.node('planMatch').textContent,'73%');
 assert.equal(r.node('planMatch').getAttribute('data-tone'),'bad');
 assert.match(r.node('factNote').getAttribute('aria-label'),/5 год 45 хв менше світла/);
 assert.equal(r.node('powerNowLabel').textContent,'Не підтверджено');
 update('1');
 assert.equal(r.node('preliminaryComparison').hidden,true);
 assert.equal(r.node('factNote').textContent,'');
});

test('generator history merges duplicate archive and live periods across midnight',()=>{
 const code=source.slice(source.indexOf('function generatorPeriods('),source.indexOf('function renderGeneratorLog('));
 const periods=vm.runInNewContext(code+';generatorPeriods',{actualKyivMidnight:iso=>Date.parse(iso+'T00:00+02:00')});
 const day='2026-12-28',start=Date.parse(day+'T21:30Z');
 const log=periods({locations:{dacha:{days:{[day]:'0'.repeat(1290)+'3'.repeat(60)}}}},
  {[day]:{actual:{segments:[[1410,1440,'3']]}}},start+3600000);
 assert.equal(log.length,1);
 assert.equal(log[0][1]-log[0][0],3600000);
});

test('generator transitions paint to both edges without extending runtime or changing source evidence',()=>{
 const fn=vm.runInNewContext(source.slice(source.indexOf('function factColors('),source.indexOf('function renderActualSchedule('))+';factColors');
 const edges=[0,809,813,873,876,930,1440];
 const runs=[...'203020'].map((mode,i)=>({mode,a:edges[i],b:edges[i+1],visualA:edges[i],visualB:edges[i+1]}));
 const paint=fn(runs,930);
 assert.equal(paint.map(r=>r.mode).join(''),'223220');
 assert.equal(runs.map(r=>r.mode).join(''),'203020');
 assert.equal(paint[2].b-paint[2].a,60);
 runs[0].mode='1';
 assert.equal(fn(runs,930)[1].mode,'1');
 assert.equal(fn(runs,810)[1].mode,'0');
});
test('password manager field is scoped to generator and native submit cannot post the secret',()=>{
 const form=html.match(/<form id="actualGenAuth"[\s\S]*?<\/form>/)[0];
 assert.match(form,/autocomplete="username" value="generator"/);
 assert.match(form,/id="actualAdminKey" type="password" autocomplete="current-password"/);
 assert.doesNotMatch(form,/<input[^>]*type="password"[^>]* name=/);
 const r=runDashboard();let blocked=false;
 r.node('actualGenAuth').events.submit({preventDefault(){blocked=true;}});
 assert.equal(blocked,true);
});

test('timeline pointer shows only time, with no native tooltip over generator',()=>{
 const snippet=source.slice(source.indexOf('function roundActualTime('),source.indexOf('function activeLocation('));
 const segment=vm.runInNewContext('function pct(x){return x*100/1440}\n'+snippet+';timelineSegment');
 for(const mode of ['1','2','3']){
  const html=segment(mode,933,993,0,true);
  assert.doesNotMatch(html,/ title=/);
  assert.match(html,/role="img" aria-label="/);
 }
 const label={},inspect={style:{}};
 vm.runInNewContext(source.slice(source.indexOf('const p=Math.max(0,Math.min(1,(e.clientX-box.left)'),source.indexOf(' label.style.transform=p<')),{
  e:{clientX:960},box:{left:0,width:1440},label,inspect,out:[]
 });
 assert.equal(label.textContent,'16:00');
});

test('generator summary keeps last completed run beside active one and reprices on input',()=>{
 const code=source.slice(source.indexOf('function generatorPeriods('),source.indexOf("$('generatorRecords')?.addEventListener"));
 const day='2026-12-29',start=Date.parse(day+'T07:59Z');
 const live={generatorSince:start+7000,locations:{dacha:{days:{[day]:'0'.repeat(479)+'3'.repeat(97)}}}};
 const fields={generatorRecent:{},generatorLog:{},generatorRecords:{open:false},generatorFuel:{value:'1.8'},generatorPrice:{value:'60'}};
 let onClick;
 const render=vm.runInNewContext(code+';renderGeneratorLog',{document:{addEventListener:(name,fn)=>{if(name==='click')onClick=fn}},window:{NasheSvitloEcoFlowLive:{actual:()=>live}},$:id=>fields[id],
  Date:class extends Date{static now(){return start+96*60000}},actualKyivMidnight:iso=>Date.parse(iso+'T00:00+02:00'),
  actualTimeFormat:new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Kyiv'}),
  seasonResponse:{history:{dacha:{'2026-12-28':{actual:{segments:[[933,993,'3']]}}}}}});
 const event={target:{closest:q=>q==='#eco-select-generator'}};
 fields['eco-tab-generator']={hidden:true};
 onClick(event);
 assert.equal(fields.generatorRecent.innerHTML,undefined);
 fields['eco-tab-generator'].hidden=false;
 onClick(event);
 assert.match(fields.generatorRecent.innerHTML,/Поточний запуск.*09:59.*1 год 36 хв · ≈ 2,88 л · ≈ 173 ₴.*Останній запуск.*15:33–16:33.*1 год · ≈ 1,8 л · ≈ 108 ₴/);
 live.generatorSince=null;fields.generatorRecords.open=true;fields.generatorPrice.value='50';render();
 assert.match(fields.generatorRecent.innerHTML,/Останній запуск.*09:59–11:35.*144 ₴/);
 assert.doesNotMatch(fields.generatorRecent.innerHTML,/Поточний|15:33/);
 assert.match(fields.generatorLog.innerHTML,/234 ₴/);
 fields.generatorFuel.value='';render();assert.doesNotMatch(fields.generatorRecent.innerHTML,/₴|NaN/);
});

test('focus after a suspended tab replaces stalled schedule and emergency requests',async()=>{
 const r=runDashboard(null,'2026-12-29T12:34:56Z');
 await new Promise(setImmediate);
 const calls=[];
 r.context.fetch=url=>{calls.push(String(url));return new Promise(()=>{});};
 r.document.visibilityState='visible';
 r.windowEvents.focus();
 r.context.Date.now=()=>Date.parse('2026-12-29T15:34:56Z');
 r.windowEvents.focus();
 r.windowEvents.pageshow({persisted:true});
 for(const name of ['data.json','emergency.json'])
  assert.equal(calls.filter(url=>url.includes(name)).length,2);
});

test('Dacha does not project the first grid observation back over a long midnight gap',()=>{
 const code=source.slice(source.indexOf('const ACTUAL_VISUAL_GAP='),source.indexOf('function renderActualSchedule('));
 const apply=vm.runInNewContext(code+';actualDisplayRuns');
 const wall=[...('0'.repeat(263)+'1'.repeat(71))],coverage=wall.map(()=>'1');
 const view=dachaStart=>apply(wall,{coverage,dachaStart}).display;
 assert.equal(view('0')[0].mode,'2');
 assert.equal(view('2')[1].a,263);
 assert.equal(view('1')[0].mode,'1');
 assert.equal(view(undefined)[0].mode,'1');
 coverage[25]='0';
 assert.equal(view('1')[0].mode,'2');
 assert.equal(view('0')[1].mode,'0');
 assert.equal(wall[0],'0');
 assert.equal(apply([...'001'],{dachaStart:'0',coverage}).display[0].mode,'1');
});

test('Dacha separates online pauses between imports without adding measured outages',()=>{
 const code=source.slice(source.indexOf('const ACTUAL_VISUAL_GAP='),source.indexOf('function renderActualSchedule('));
 const apply=vm.runInNewContext(code+';actualDisplayRuns');
 const wall=[...('2'.repeat(201)+'1'+'0'.repeat(61)+'1'.repeat(71)+'0'.repeat(55)+'1'.repeat(27)+'0'+'2'.repeat(100))];
 const coverage=wall.map(()=>'1');
 const {display,gaps}=apply(wall,{coverage,dachaStart:'0'});
 assert.equal(display.map(r=>r.mode+r.a).join(','),'20,1201,2202,1263,2334,1389,2416');
 assert.equal(gaps.reduce((n,r)=>n+r.b-r.a,0),117);
 assert.equal(wall.filter(m=>m==='0').length,117);
 assert.equal(apply(wall,{coverage}).display[1].b,416);
 assert.equal(apply([...'10000000000000001'],{coverage,dachaStart:'0'}).display.length,1);
});

test('Dacha omits a grid pulse rounded to zero quarters only between outages',()=>{
 const extract=name=>source.slice(source.indexOf('function '+name+'('),source.indexOf('\nfunction ',source.indexOf('function '+name+'(')));
 const clean=vm.runInNewContext(extract('roundActualTime')+'\n'+extract('withoutGridPulses')+';withoutGridPulses');
 const runs=[{mode:'2',a:0,b:201,gaps:0},{mode:'1',a:201,b:202,gaps:0},{mode:'2',a:202,b:263,gaps:61}];
 assert.deepEqual(JSON.parse(JSON.stringify(clean(runs))),[{mode:'2',a:0,b:263,gaps:61}]);
 assert.equal(runs[0].b,201);
 for(const mode of ['3','0'])assert.equal(clean([runs[0],{...runs[1],mode},runs[2]]).length,3);
 assert.equal(clean(runs.slice(0,2)).length,2);
 assert.equal(clean([runs[0],{...runs[1],b:218},{...runs[2],a:218}]).length,3);
});
