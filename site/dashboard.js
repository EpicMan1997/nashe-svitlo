(function(){'use strict';let tab='today',data=null,dayShown='',modeShown='',locationId='dacha';const $=id=>document.getElementById(id),timeF=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}),dateF=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}),human=new Intl.DateTimeFormat('uk-UA',{timeZone:'UTC',day:'numeric',month:'long'}),weekdayF=new Intl.DateTimeFormat('uk-UA',{timeZone:'UTC',weekday:'long'}),checkF=new Intl.DateTimeFormat('uk-UA',{timeZone:'Europe/Kyiv',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});function formatChecked(x){if(!x)return 'немає даних';const d=new Date(x);if(!Number.isFinite(d.getTime()))return 'немає даних';return checkF.format(d).replace(/[,\s]+/g,' ').trim()}function now(){const t=Object.fromEntries(timeF.formatToParts(new Date()).filter(x=>x.type!=='literal').map(x=>[x.type,x.value])),d=Object.fromEntries(dateF.formatToParts(new Date()).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));return {iso:d.year+'-'+d.month+'-'+d.day,time:t.hour+':'+t.minute+':'+t.second,display:d.day+'.'+d.month+'.'+d.year,h:+t.hour,m:+t.minute,s:+t.second}}function tomorrow(s){const a=s.split('-').map(Number);return new Date(Date.UTC(a[0],a[1]-1,a[2]+1)).toISOString().slice(0,10)}function minute(s){const a=s.split(':').map(Number);return a[0]*60+a[1]}function pct(x){return x*100/1440}
function roundActualTime(m){return Math.max(0,Math.min(1440,Math.round(m/15)*15))}
function timelineSegment(mode,a,b,gaps=0,actual=false,visualA=a,visualB=b){
 const length=b-a;if(length<=0)return '';
 const shown=actual?roundActualTime(b)-roundActualTime(a):length;
 const cls=mode==='2'?'off':mode==='1'?'timeline-on':'timeline-generator';
 const description=actual&&shown===0?'Менше 15 хв':outageDurationText(shown);
 const title=mode==='2'?'Відключення: '+description:mode==='1'?'Зі світлом: '+description:'Генератор: '+description;
 return '<i class="'+cls+'" style="left:'+pct(visualA)+'%;width:'+pct(visualB-visualA)+'%" role="img" aria-label="'+esc(title+(gaps?' · Частину інтервалу оцінено':''))+'">'+(mode==='2'&&shown>=60?'<span class="outage-duration" aria-label="Відключення '+esc(description)+'"><span class="duration-full">'+esc(description)+'</span><span class="duration-short">'+esc(outageDurationCompact(shown))+'</span></span>':'')+'</i>';
}function outageDurationText(minutes){const hours=Math.floor(minutes/60),remainder=minutes%60;return hours+' год'+(remainder?' '+remainder+' хв':'')}function outageDurationCompact(minutes){const hours=Math.floor(minutes/60),remainder=minutes%60;return hours+':'+String(remainder).padStart(2,'0')}function esc(s){return String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))}function safeExternalUrl(value,fallback){
 try{const u=new URL(value);if(u.protocol==='https:'&&!u.username&&!u.password)return u.href}catch{}
 return fallback;
}function activeLocation(){return data?.locations?.[locationId]||(locationId==='dacha'?{name:'Дача',group:'3.1',days:data?.days||{},logs:data?.logs||[],address_verified:true}:null)}function selected(n){const iso=tab==='today'?n.iso:tomorrow(n.iso);return {iso,entry:activeLocation()?.days?.[iso]||{status:'unknown',outages:[],detail:locationId==='dacha'?'Очікуємо графіка':'Потрібне підтвердження міського графіка'}}}function currentStatus(e){return e?.status||'unknown'}
// Only extend an outage through midnight on a real, nonempty preliminary
// next-day plan. Do not treat an unconfirmed zero/gap as a restoration promise.
function overnightContinuation(next,todayEntry,buildingPlan=false){
 if(buildingPlan||next?.local_report||Boolean(next?.address_conflict)!==Boolean(todayEntry?.address_conflict)||!Array.isArray(next?.outages))return null;
 const status=currentStatus(next);
 if(status!=='normal'&&status!=='preliminary')return null;
 const end=currentOutageEnd(next.outages,0);
 if(status==='preliminary'&&end===null)return null;
 return {end:end??0,preliminary:status==='preliminary'};
}
// Use the same selected plan for the graph and its countdown. Source conflicts
// are recorded in the schedule details; a lone zero-outage report is not a plan.
function usablePreliminaryPlan(entry){
 return currentStatus(entry)==='preliminary'&&!entry.address_conflict&&
  !entry.local_report&&Array.isArray(entry.outages)&&entry.outages.length>0&&
  entry.outages.every(x=>Array.isArray(x)&&x.length===2&&Number.isFinite(minute(x[0]))&&Number.isFinite(minute(x[1]))&&minute(x[0])>=0&&minute(x[1])<=1440&&minute(x[1])>minute(x[0]));
}
// Independent emergency feed: newer checked status takes precedence over the
// schedule payload. A failed check cannot erase an active notice.
let emergencyFeed=null,emergencyFetching=false;
function effectiveEmergency(key){
 const original=data?.locations?.[key]?.emergency??null;
 const row=emergencyFeed?.locations?.[key==='dacha'?'dacha':'city'];
 const stamp=Date.parse(row?.checked_at||'');
 const scheduleStamp=Date.parse(data?.updated_at||'');
 if(!Number.isFinite(stamp)||stamp>Date.now()+300000||(Number.isFinite(scheduleStamp)&&stamp<scheduleStamp))return original;
 const age=Date.now()-stamp;
 if(row.status==='active'&&row.alert&&['active','partial'].includes(row.alert.level)&&age<=8*3600000)
  return {...row.alert,source_checked:row.alert.source_checked!==false&&age<=20*60000};
 if(row.status==='clear'&&age<=20*60000)return null;
 return original;
}
async function reloadEmergency(){
 if(document.visibilityState==='hidden'||(emergencyFetching&&Date.now()-emergencyFetching.at<30000))return;
 const request=emergencyFetching={at:Date.now()};
 try{
  const response=await fetch('https://raw.githubusercontent.com/EpicMan1997/nashe-svitlo/emergency-feed/emergency.json?t='+Date.now(),{cache:'no-store'});
  if(!response.ok)return;
  const next=await response.json();
  if(request!==emergencyFetching||next?.version!==1||!next.locations||!Number.isFinite(Date.parse(next.checked_at)))return;
  if(emergencyFeed&&Date.parse(next.checked_at)<Date.parse(emergencyFeed.checked_at))return;
  const before=JSON.stringify(effectiveEmergency(locationId));emergencyFeed=next;
  if(before!==JSON.stringify(effectiveEmergency(locationId))){paint();events();window.dispatchEvent(new CustomEvent('svitlo:outage-update'));}
  else updateLocationHeader();
 }catch(e){/* keep last known evidence, never clear on fetch failure */}
 finally{if(request===emergencyFetching)emergencyFetching=false;}
}
window.NasheSvitloOutageContext=function(key,n=now(),charging=false){
 const loc=data?.locations?.[key]||(key==='dacha'?{days:data?.days||{}}:null);
 const today=loc?.days?.[n.iso],alert=effectiveEmergency(key);
 const emergency=['active','partial'].includes(alert?.level);
 if(!today)return null;
 const queuePlan=key==='home'&&currentStatus(today)==='normal'&&Boolean(today.address_conflict);
 if(today.address_conflict&&!queuePlan)return null;
 const nowMin=n.h*60+n.m+n.s/60;
 const tentative=usablePreliminaryPlan(today);
 if(currentStatus(today)!=='normal'&&!tentative)return null;
 const ranges=entry=>Array.isArray(entry?.outages)?entry.outages
  .map(x=>Array.isArray(x)&&x.length===2?[minute(x[0]),minute(x[1])]:null)
  .filter(x=>x&&Number.isFinite(x[0])&&Number.isFinite(x[1])&&x[1]>x[0]&&x[1]<=1440)
  .sort((a,b)=>a[0]-b[0]):[];
 const startLabel=start=>String(Math.floor(start/60)).padStart(2,'0')+':'+String(start%60).padStart(2,'0');
 const age=Date.now()-Date.parse(data?.updated_at||'');
 const fresh=Number.isFinite(age)&&age>=-5*60000&&age<=75*60000;
 if(!fresh)return null;
 const next=loc?.days?.[tomorrow(n.iso)];
 const nextConfirmed=currentStatus(next)==='normal'&&(!next.address_conflict||queuePlan)&&Array.isArray(next.outages);
 const todayRanges=ranges(today);
 const overnight=todayRanges.some(([,end])=>end===1440)?overnightContinuation(next,today):null;
 const preliminary=overnight?.preliminary===true;
 // For a preliminary tomorrow only join the contiguous overnight outage.
 // Later outages and charge deadlines still require independent confirmation.
 const tomorrowRanges=nextConfirmed?ranges(next):preliminary?[[0,overnight.end]]:[];
 const combined=[...todayRanges,...tomorrowRanges.map(([a,b])=>[1440+a,1440+b])];
 const todays=[];
 for(const [a,b] of combined){const last=todays[todays.length-1];if(last&&a<=last[1])last[1]=Math.max(last[1],b);else todays.push([a,b]);}
 const future=todays.find(([start])=>start>nowMin);
 const deadline=future?{nextStartMinutes:future[0]-nowMin,nextStartLabel:startLabel(future[0]%1440)+(future[0]>=1440?' завтра':'')}:null;
 for(const [start,end] of todays){
  if(nowMin>=end||(charging&&key==='home'&&nowMin>=start))continue;
  const current=nowMin>=start;
  const endKnown=end<1440||(end===1440&&nextConfirmed)|| (end>1440&&end<2880);
  return {minutes:endKnown?end-Math.max(start,nowMin):null,current,emergency,queuePlan,preliminary:tentative||queuePlan||(preliminary&&end>1440),...((!current||emergency)&&deadline?deadline:{nextStartMinutes:null,nextStartLabel:null})};
 }
 return null;
};function tomorrowFingerprintFor(key,n){n=n||now();const iso=tomorrow(n.iso),entry=data?.locations?.[key]?.days?.[iso];if(!entry||!['normal','preliminary'].includes(currentStatus(entry))||!Array.isArray(entry.outages))return null;return {iso,hash:JSON.stringify([entry.status,entry.outages])}}function tomorrowFingerprint(n){return tomorrowFingerprintFor(locationId,n)}function remembered(k){
  let value=null;
  try{value=localStorage.getItem(k)}catch(e){}
  if(value!==null)return value;
  if(k==='dubechnya-selected-location'){
    try{
      const item=document.cookie.split('; ').find(v=>v.startsWith('svitlo_location='));
      return item?decodeURIComponent(item.slice('svitlo_location='.length)):null;
    }catch(e){}
  }
  return null;
}
function remember(k,v){
  try{localStorage.setItem(k,v)}catch(e){}
  if(k==='dubechnya-selected-location'){
    try{document.cookie='svitlo_location='+encodeURIComponent(v)+'; Max-Age=31536000; Path='+new URL('.',location.href).pathname+'; SameSite=Lax; Secure'}catch(e){}
  }
}function markTomorrowSeen(){const f=tomorrowFingerprint();if(f)remember('dubechnya-tomorrow-seen-'+locationId+'-'+f.iso,f.hash)}function updateTomorrowTab(){
 const f=tomorrowFingerprint(),button=document.querySelector('[data-tab="tomorrow"]');
 if(!button)return;
 // The tab describes the CURRENT location only; availability elsewhere is shown in the location menu.
 const available=Boolean(f),unseen=available&&remembered('dubechnya-tomorrow-seen-'+locationId+'-'+f.iso)!==f.hash;
 button.classList.toggle('unavailable',!available);
 button.classList.toggle('available',available);
 button.classList.toggle('preliminary',available&&activeLocation()?.days?.[f.iso]?.status==='preliminary');
 button.title=available?(unseen?'Новий графік на завтра для вибраної локації':'Є графік на завтра для вибраної локації'):'Для вибраної локації графік на завтра ще не підтверджено';
 const dot=$('tomorrowUnread');if(dot)dot.hidden=!unseen;
}function paint(n){n=n||now();updateLocationHeader();
const emergency=tab==='today'?effectiveEmergency(locationId):null;
const emergencyOn=Boolean(emergency&&['active','partial'].includes(emergency.level));const wasExpanded=Boolean(document.querySelector('#scheduleDetailsHost .schedule-details')?.open);const {iso,entry:e}=selected(n),status=currentStatus(e),buildingPlan=status==='preliminary'&&Boolean(e.local_report)&&Array.isArray(e.outages)&&e.outages.length>0,queuePlan=status==='normal'&&Boolean(e.address_conflict),out=Array.isArray(e.outages)?e.outages:[],preliminaryZero=status==='preliminary'&&out.length===0,known=status!=='unknown'&&!preliminaryZero,duration=out.reduce((sum,x)=>sum+minute(x[1])-minute(x[0]),0),mins=duration%60?Math.floor(duration/60)+' год '+duration%60+' хв':Math.floor(duration/60)+' год',powered=1440-duration,lightMins=powered%60?Math.floor(powered/60)+' год '+powered%60+' хв':Math.floor(powered/60)+' год';let html='<div class="heading"><div class="day-wrap"><span class="weekday">'+esc(weekdayF.format(new Date(iso+'T12:00:00Z')).replace(/^./,c=>c.toUpperCase()))+'</span><b class="calendar-date">'+human.format(new Date(iso+'T12:00:00Z'))+'</b></div><div class="status-stack"><span class="status '+(emergencyOn?'suspended':buildingPlan?'building-plan':queuePlan?'queue-plan':status)+'">'+(emergencyOn?'Екстрений графік':buildingPlan?'За графіком будинку':queuePlan?'Орієнтовно':({normal:'За графіком',preliminary:tab==='today'&&usablePreliminaryPlan(e)?'За графіком':'Попередній графік',stale:'Дані застаріли',unknown:tab==='tomorrow'?'Очікуємо графік':'Графіка немає',suspended:'Графік не діє'}[status]||'Графіка немає'))+'</span>'+(tab==='today'?'<span class="power-now power-unknown" id="powerNow" title="Орієнтовно за опублікованим графіком, не фактична наявність мережі"><i aria-hidden="true"></i><span class="power-now-text"><span id="powerNowLabel">Графік недоступний</span><span class="power-remaining" id="powerRemaining" hidden></span></span></span>':'')+'</div></div>';if(emergencyOn){
 const partial=emergency.level==='partial',verified=emergency.source_checked!==false;
 const regional=emergency.source_type==='regional_pages';
 const label=regional&&emergency.district_affected?'Екстрені відключення для цієї локації · Вишгородський район':partial?'Екстрені відключення в регіоні':'Екстрені відключення для цієї локації';
 const note='Графік може не діяти. Прогнози орієнтовні.';
 const source=regional?(emergency.sources||[]).join(' · ')+(verified?'':' · дані уточнюються'):(verified?'ДТЕК':'ДТЕК · дані уточнюються');
 const time=String(emergency.published_at||'').slice(11,16);
 const shortLabel=partial&&!emergency.district_affected?'Екстрені в регіоні':'Екстрені відключення';
 const details=label+'. '+note+' Джерело: '+source+(time?' · '+time:'')+'.';
 const banner='<aside class="emergency-banner'+(verified?'':' emergency-unverified')+'" role="alert" aria-label="'+esc(label)+'. '+esc(note)+'">'+
  '<div class="emergency-primary"><span class="emergency-symbol" aria-hidden="true">!</span>'+
  '<div class="emergency-message"><strong>'+esc(shortLabel)+'</strong><button type="button" class="site-help-button" data-site-help="'+esc(details)+'" aria-label="Деталі екстрених відключень" aria-expanded="false" aria-controls="siteHelpPopover">i</button></div></div>'+
  '<div class="emergency-secondary">'+
  '<a class="emergency-link" href="'+esc(safeExternalUrl(emergency.url,'https://t.me/s/dtek_ua'))+'" target="_blank" rel="noopener noreferrer" aria-label="Відкрити повідомлення про відключення">'+(regional?'Джерело':'ДТЕК')+(time?' · '+esc(time):'')+' <span aria-hidden="true">↗</span></a></div></aside>';
 html=banner+html;
}
if(tab==='tomorrow'&&status==='unknown'){
 html+='<p class="schedule-awaiting" role="status"><strong>На завтра для цієї локації графік ще не підтверджено.</strong><button type="button" class="site-help-button" data-site-help="Перевіряємо джерела приблизно кожні 10 хвилин. Це не означає, що відключень не буде." aria-label="Деталі очікування графіка" aria-expanded="false" aria-controls="siteHelpPopover">i</button></p>';
}
// Only an explicit empty schedule can supply 0/24 totals. Keep comparisons independent.
const emptyPlan=Array.isArray(e.outages)&&out.length===0&&(status==='normal'||preliminaryZero);
const fullDay=emptyPlan&&!emergencyOn&&!e.address_conflict;
const compareToday=(known||emptyPlan)&&tab==='today'&&actualNames[locationId];
if(known||emptyPlan)html+='<div class="metric-summary"><div class="metric-primary"><strong>'+mins+'</strong><span>'+'Без світла'+'</span></div><div class="metric-secondary"><strong'+(fullDay?' data-full-day':'')+'>'+lightMins+'</strong><span>'+'Зі світлом'+'</span></div>'+(compareToday?'<div class="metric-comparison"'+(preliminaryZero?' id="preliminaryComparison" hidden':'')+'><div id="planMatch" role="group" data-caption="Збіг із графіком">Очікуємо</div><div id="factNote" role="group"></div></div>':'')+'<span class="metric-info-control count-control" id="metricInfoControl"><button type="button" class="metric-info-trigger" id="metricInfoTrigger" aria-label="Пояснення годин і збігу із графіком" aria-describedby="metricInfoTooltip" aria-expanded="false">i</button><span class="count-tooltip metric-info-tooltip" id="metricInfoTooltip" role="tooltip"><b>Що означають ці цифри?</b><span>Години показують план на добу.</span>'+(compareToday?'<span><strong>Збіг із графіком</strong> показує, як часто факт відповідав плану. Пропуски й час роботи генератора не враховано.</span><span id="observationCoverage"></span><span id="lightDifferenceInfo"></span><span>Зсув відключення зменшує збіг навіть за тієї ж тривалості.</span>':'')+'</span></span></span></div>';if(status==='stale')html+='<div class="alert">Останній відомий графік. Нові джерела його не підтвердили.</div>';if(status==='suspended')html+='<div class="alert">Графік не діє. Показано заплановані раніше години.</div>';html+='<div class="graph'+(tab==='today'&&actualNames[locationId]?' graph-with-actual':'')+'"><div class="bar '+(!known?'plan-empty':emergencyOn||status==='stale'||status==='suspended'?'stale':status==='preliminary'&&!buildingPlan?'preliminary':'')+'">';if(known)out.forEach(x=>{html+=timelineSegment('2',minute(x[0]),minute(x[1]))});html+='</div>'+(tab==='today'&&actualNames[locationId]?'<span class="actual-plan-label">План</span><span class="actual-fact-label">Факт</span><div id="actualGraphLayer" class="bar unknown actual-integrated" aria-label="Фактичні спостереження"></div><div id="actualBoundaryLayer" class="actual-boundary-layer"></div><div id="actualScheduleHost" class="actual-info-control"><button type="button" class="site-help-button actual-help" data-site-help-source="actualInfoDetail" aria-label="Деталі фактичних спостережень" aria-expanded="false" aria-controls="siteHelpPopover">i</button><span id="actualInfoDetail" hidden>Очікуємо серверні дані.</span></div>':'')+'<span class="axis start">00:00</span><span class="axis end">24:00</span>';if(known){const boundaries=[...new Set(out.flatMap(x=>x).filter(t=>t!=='00:00'&&t!=='24:00'))];boundaries.forEach(t=>{html+='<span class="axis up outage-boundary" data-boundary-minute="'+minute(t)+'" style="left:'+pct(minute(t))+'%">'+esc(t)+'</span>'})}if(tab==='today')html+='<div class="marker" id="marker" aria-label="Поточний час"><i></i></div>';html+='<div class="inspector" id="inspector" hidden><em id="inspectLabel">00:00</em><i></i></div></div>';html+='<details class="schedule-details" '+(wasExpanded?'open':'')+'><summary>Інтервали та джерела <span class="chevron" aria-hidden="true"></span></summary><div class="schedule-body">';if(known)html+=out.length?'<div class="intervals">'+out.map(x=>{const palette=sourcePalette;const dots=Object.entries(e.source_reports||{}).filter(([name,r])=>['match','preliminary'].includes(r.status)&&Array.isArray(r.outages)&&r.outages.some(v=>v[0]===x[0]&&v[1]===x[1])).map(([name])=>'<i class="interval-source-dot" style="background:'+palette[name]+'" title="'+esc(name)+'"></i>').join('');return '<span>'+esc(x[0])+'–'+esc(x[1])+'<span class="interval-confirmers">'+dots+'</span></span>'}).join('')+'</div>':'<div class="muted">Відключень немає</div>';else html+='<div class="muted">'+(preliminaryZero
 ? 'Попередньо без відключень. Очікуємо незалежне підтвердження.'
 : esc(e.detail||'Очікуємо підтвердження'))+'</div>';if(e.address_conflict)html+='<div class="alert">Графік не підтверджено для цього будинку. Перевірте графік за адресою в ДТЕК.</div>';if(e.local_report)html+='<div class="address-note">Графік будинку надано вручну. Зафіксовано відключення о '+esc(e.local_report.observed_off_at)+'.</div>';if(status==='preliminary'&&!preliminaryZero){const others=(e.alternatives||[]).map(v=>esc(v.sources.join(', '))+': '+esc(v.outages.map(x=>x.join('–')).join(', ')||'Без відключень')).join('; ');html+='<div class="alert">Попередні дані з '+esc((e.sources||[]).join(', '))+'. Графік ще не підтверджений.'+(others?' Інші джерела показують інші години: '+others+'.':'')+' Години можуть змінитися.</div>';}html+='<div class="source-list" id="sources"></div><div id="truthOverall" class="source-overall"></div></div></details>';const detailsAt=html.indexOf('<details class="schedule-details"');if(detailsAt<0)throw Error('Schedule details missing');$('display').innerHTML=html.slice(0,detailsAt);$('scheduleDetailsHost').innerHTML=html.slice(detailsAt);prepareBoundaryLabels(out);const city=locationId!=='dacha',urls=city?{'Карта світла':e.url||'https://mapasvitla.com.ua/kyiv','GPV':'https://gpv-ua.com/kyiv','Powercut':'https://powercut.io/ua/kyiv/'}:{'Карта світла':e.url||'https://mapasvitla.com.ua/kyivska-oblast/dtek-krem/3.1','GPV':'https://gpv-ua.com/kyivska-oblast','Київщина.info':'https://kyivshchyna.info/hrafik-vidkliuchen-svitla-kyivska-oblast/'},colors=sourcePalette,rows=e.source_reports||{},allMatch=Object.keys(urls).filter(name=>rows[name]?.status==='match').length;const states={match:'Збігається',preliminary:'Попередні дані',unconfirmed:'Потребує підтвердження',diff:'Інший графік',partial:'Погодинний прогноз',old:'Застарілий знімок',unavailable:'Не підтверджено',unreadable:'Не зчитано',fetch_error:'Сайт недоступний',unpublished:'Не опубліковано'};function fmtRanges(r){if(!Array.isArray(r?.outages))return r?.status==='unreadable'?'Сторінку отримано, але графік не зчитано':r?.status==='unpublished'?'На цю дату графік ще не опубліковано':r?.status==='fetch_error'?'Не вдалося отримати сторінку':'Години не отримано';const periods=r.outages.map(x=>esc(x[0])+'–'+esc(x[1]));if(Array.isArray(r.partial)&&r.partial.length)periods.push('Частково: '+r.partial.map(esc).join(', '));return periods.length?periods.join(' · '):'Без планових відключень'}$('sources').innerHTML=Object.entries(urls).map(([name,url])=>{const r=rows[name]||{status:'unavailable',outages:null},type=r.status||'unavailable',sourceUrl=r.url||url;return '<div class="source-row"><span class="source-icon" style="background:'+colors[name]+'"></span><div class="source-main"><div class="source-head"><a href="'+esc(safeExternalUrl(sourceUrl,safeExternalUrl(url,'https://www.dtek-kem.com.ua/ua/shutdowns')))+'" target="_blank" rel="noopener noreferrer">'+esc(name)+'</a><span class="source-verdict '+(type==='match'?'source-good':['preliminary','unconfirmed','diff','partial'].includes(type)?'source-preliminary':['unreadable','fetch_error'].includes(type)?'source-bad':'source-muted')+'"><i></i>'+esc(r.fetch_failed?'Недоступне серверу':states[type]||'Немає даних')+'</span></div><div class="source-times">'+(r.fetch_failed&&Array.isArray(r.outages)?'Попередні дані: ':'')+fmtRanges(r)+'</div>'+(r.attempted_at||r.checked_at||r.data_seen_at||r.provider_updated_label||r.recent_checks?.length?'<div class="source-meta">'+(r.fetch_failed&&r.attempted_at?'Спроба: '+esc(formatChecked(r.attempted_at)):r.checked_at?'Перевірено: '+esc(formatChecked(r.checked_at)):'')+(r.data_seen_at&&['old','unavailable','fetch_error','unreadable'].includes(type)?' · Останні зчитані години: '+esc(formatChecked(r.data_seen_at)):'')+(r.provider_updated_label?(r.fetch_failed?' · Останнє відоме оновлення: ':' · На сайті: ') +esc(r.provider_updated_label):'')+(Array.isArray(r.recent_checks)&&r.recent_checks.length?' · Зчитано '+r.recent_checks.filter(x=>x==='parsed').length+'/'+r.recent_checks.length+' перевірок':'')+'</div>':'')+'</div></div>'}).join('')+(city?'<div class="source-row source-manual"><span class="source-icon" style="background:'+colors['ДТЕК']+'"></span><div class="source-main"><div class="source-head"><a href="https://www.dtek-kem.com.ua/ua/shutdowns" target="_blank" rel="noopener">ДТЕК</a><span class="source-verdict source-manual-verdict">За адресою</span></div><div class="source-times">Перевірити вручну на сайті ДТЕК</div></div></div>':'')+'<div class="last-check"><span class="verified-time">Перевірено: '+esc(formatChecked(data?.updated_at))+'</span><span class="refresh-clock" title="Індикатор давності останнього фактичного збору. Натисни, щоб оновити сторінку"><svg class="refresh-ring" viewBox="0 0 24 24" aria-hidden="true"><circle class="ring-track" cx="12" cy="12" r="9"></circle><circle class="ring-progress" id="refreshArc" cx="12" cy="12" r="9"></circle></svg><span id="refreshCountdown">Перевіряємо стан</span></span></div>';const conflictCount=Object.keys(urls).filter(name=>rows[name]?.status==='diff').length;const contested=status==='normal'&&allMatch>=2&&conflictCount>0;const healthy=status==='normal'&&allMatch>=2&&!contested;$('truthOverall').innerHTML='<span class="overall-state '+(e.address_conflict?'is-conflict':healthy?'is-healthy':contested?'is-conflict':'is-unhealthy')+'"><i></i>'+(buildingPlan?'Графік будинку (окремо від черги)':e.address_conflict?'Збіг лише для неперевіреної черги':healthy?'Графік підтверджено':contested?'Є розбіжності між джерелами':status==='preliminary'?'Є попередні дані, очікуємо підтвердження':status==='unknown'?'Графік не підтверджено':'Останній графік не підтверджено')+'</span><span class="overall-count">Збігаються: '+allMatch+' з '+Object.keys(urls).length+(conflictCount?' · інші години: '+conflictCount:'')+'</span>';document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.tab===tab)));modeShown=status;updateTomorrowTab();bindInspector(out,emptyPlan||known&&(out.length>0||e.previously_confirmed===true));move(n);updateCurrentPower(n);updateRefreshRing();renderActualSchedule(n)}function bindInspector(out,known){const graph=document.querySelector('#display .graph'),inspect=$('inspector'),label=$('inspectLabel');if(!graph||!inspect||!label)return;const show=e=>{
 const box=graph.getBoundingClientRect();
 // The information button is a child of the graph but sits outside its axis.
 if(!box.width||e.target.closest?.('.actual-info-control')||e.clientX<box.left||e.clientX>box.right||graph.querySelector('.actual-help[aria-expanded="true"]')){
  inspect.hidden=true;return;
 }
 const p=Math.max(0,Math.min(1,(e.clientX-box.left)/box.width)),m=Math.min(1425,Math.floor(p*96)*15),hh=String(Math.floor(m/60)).padStart(2,'0'),mm=String(m%60).padStart(2,'0'),isOff=out.some(a=>m>=minute(a[0])&&m<minute(a[1]));inspect.style.left=(p*100)+'%';inspect.hidden=false;
 label.textContent=hh+':'+mm;
 label.style.transform=p<0.17?'translateX(0)':p>0.83?'translateX(-100%)':'translateX(-50%)';label.style.left=p<0.17||p>0.83?'0':'50%';inspect.classList.toggle('during-outage',known&&isOff)};graph.addEventListener('pointerenter',show);graph.addEventListener('pointermove',show);graph.addEventListener('pointerdown',show);graph.addEventListener('pointerleave',()=>{inspect.hidden=true});graph.addEventListener('pointerup',e=>{if(e.pointerType==='touch'||e.pointerType==='pen')inspect.hidden=true});graph.addEventListener('pointercancel',()=>{inspect.hidden=true});graph.addEventListener('touchend',()=>{inspect.hidden=true},{passive:true});graph.addEventListener('touchcancel',()=>{inspect.hidden=true},{passive:true});}
// One listener for releases outside the graph, even after repeated location changes.
document.addEventListener('pointerup',e=>{
 if(e.pointerType!=='touch'&&e.pointerType!=='pen')return;
 const current=$('inspector');
 if(current)current.hidden=true;
});
function move(n){
 const m=$('marker');
 if(m){
  m.style.left=pct(n.h*60+n.m)+'%';
  m.setAttribute('title',n.time.slice(0,5));
 }
 $('actualGraphLayer')?.style.setProperty('--actual-now',pct(n.h*60+n.m)+'%');
 updateBoundaryLanes(n);
}
function prepareBoundaryLabels(out){
 // Merge only the two ends of one visually narrow outage, not unrelated times.
 const graph=document.querySelector('#display .graph');
 if(!graph||!graph.clientWidth)return;
 const labels=[...graph.querySelectorAll('.axis.outage-boundary')];
 const byMinute=new Map(labels.map(el=>[Number(el.dataset.boundaryMinute),el]));
 const width=graph.clientWidth;
 for(const [from,to] of out){
  const start=minute(from),end=minute(to);
  const a=byMinute.get(start),b=byMinute.get(end);
  if(!a||!b||a.hidden||b.hidden)continue;
  const span=(end-start)*width/1440;
  // Use actual rendered widths, respecting iPhone font scaling.
  if(span>=((a.getBoundingClientRect().width+b.getBoundingClientRect().width)/2+8))continue;
  const center=(start+end)/2;
  const merged=document.createElement('span');
  merged.className='axis up outage-boundary compact-boundary';
  merged.dataset.boundaryMinute=String(center);
  merged.dataset.boundaryStart=String(start);
  merged.dataset.boundaryEnd=String(end);
  merged.textContent=from+'–'+to;
  merged.style.left=pct(center)+'%';
  merged.style.visibility='hidden';
  graph.appendChild(merged);
  const half=merged.getBoundingClientRect().width/2;
  const mid=center*width/1440;
  const overlapsOther=labels.some(label=>{
   if(label===a||label===b||label.hidden)return false;
   const x=Number(label.dataset.boundaryMinute)*width/1440;
   return Math.abs(mid-x)<half+label.getBoundingClientRect().width/2+6;
  });
  if(mid<half+3||mid+half>width-3||overlapsOther){merged.remove();continue}
  a.hidden=true;b.hidden=true;
  merged.style.visibility='';
 }
}
function packBoundaryRow(items,left,right,gap){
 const total=items.reduce((sum,item)=>sum+item.width,0)+Math.max(0,items.length-1)*gap;
 if(total>right-left)return null;
 // Weighted isotonic packing: distribute crowding to both sides, rather than
 // pushing every later time to the right. Minimize total squared displacement.
 const offsets=[],blocks=[];let offset=0;
 items.forEach((item,i)=>{
  const center=offset+item.width/2;offset+=item.width+gap;offsets.push(center);
  blocks.push({start:i,end:i,sum:item.target-center,count:1});
  while(blocks.length>1){
   const b=blocks[blocks.length-1],a=blocks[blocks.length-2];
   if(a.sum/a.count<=b.sum/b.count)break;
   blocks.splice(-2,2,{start:a.start,end:b.end,sum:a.sum+b.sum,count:a.count+b.count});
  }
 });
 const centers=[];
 for(const block of blocks){
  const shift=Math.max(left,Math.min(right-total,block.sum/block.count));
  for(let i=block.start;i<=block.end;i++)centers[i]=offsets[i]+shift;
 }
 return centers;
}
function updateBoundaryLanes(n){
 // Place labels in nonoverlapping lanes according to actual mobile text widths.
 // At narrow viewports not every boundary fits: full intervals remain in Details.
 const graph=document.querySelector('#display .graph');
 if(!graph||!graph.clientWidth)return;
 const width=graph.clientWidth;
 const graphRect=graph.getBoundingClientRect();
 const padding=5;
 const lanes=[
  {top:5,occupied:[]},
  {top:28,occupied:[]},
  {top:graph.classList.contains('graph-with-actual')?128:94,occupied:[]},
  {top:graph.classList.contains('graph-with-actual')?151:117,occupied:[]}
 ];
 // Bottom edge labels are fixed and must never be covered by a boundary time.
 graph.querySelectorAll('.axis.start,.axis.end').forEach(edge=>{
  const rect=edge.getBoundingClientRect();
  if(rect.width)lanes[2].occupied.push([rect.left-graphRect.left-padding,rect.right-graphRect.left+padding]);
 });
 const labels=[...graph.querySelectorAll('.axis.outage-boundary:not([hidden])')]
  .sort((a,b)=>Number(a.dataset.boundaryMinute)-Number(b.dataset.boundaryMinute));
 const hasActual=graph.classList.contains('graph-with-actual');
 const packed=new Set();
 // A short leader ties displaced text to its own transition, not a neighboring one.
 const factBar=graph.querySelector('.bar.actual-integrated'),factRect=factBar?.getBoundingClientRect();
 const placeLeader=(label,center,top)=>{
  if(!label.classList.contains('fact-boundary'))return;
  // Measure the actual painted bar and label, including zoom and responsive
  // layout. A 3px vertical tick joins the line to its exact color boundary.
  const rect=label.getBoundingClientRect();
  const target=factRect?factRect.left+Number(label.dataset.boundaryMinute)*factRect.width/1440:graphRect.left+Number(label.dataset.boundaryMinute)*width/1440;
  const dx=target-(rect.left+rect.width/2),dy=(factRect?factRect.bottom:graphRect.top+112)+3-(rect.top-3);
  label.style.setProperty('--boundary-leader-length',Math.hypot(dx,dy)+'px');
  label.style.setProperty('--boundary-leader-angle',Math.atan2(dy,dx)+'rad');
  label.style.setProperty('--boundary-leader-x',dx+'px');
  label.style.setProperty('--boundary-tick-top',dy+'px');
  label.classList.toggle('boundary-linked',Math.abs(dx)>3||top>128);
 };
 if(hasActual){
  // Keep each timeline on one row by nudging nearby labels horizontally.
  // Retain the secondary lanes only when the measured text cannot fit.
  for(const fact of [false,true]){
   const group=labels.filter(label=>label.classList.contains('fact-boundary')===fact);
   const items=group.map(label=>({width:label.getBoundingClientRect().width,target:Number(label.dataset.boundaryMinute)*width/1440}));
   const edges=lanes[2].occupied;
   const left=fact&&edges.length?Math.max(padding,...edges.filter(([a,b])=>a<=padding).map(([a,b])=>b+padding)):padding;
   const right=fact&&edges.length?Math.min(width-padding,...edges.filter(([a,b])=>b>=width-padding).map(([a,b])=>a-padding)):width-padding;
   const centers=packBoundaryRow(items,left,right,padding);
   if(!centers)continue;
   group.forEach((label,i)=>{
    label.style.left=centers[i]+'px';label.style.top=lanes[fact?2:1].top+'px';
    label.classList.toggle('down',fact);label.classList.toggle('up',!fact);
    label.style.visibility='visible';placeLeader(label,centers[i],lanes[fact?2:1].top);packed.add(label);
   });
  }
 }

 for(const label of labels){
  if(packed.has(label))continue;
  // The previous clock tick may have hidden this label, so restore its geometry.
  label.style.visibility='hidden';
  label.style.left=pct(Number(label.dataset.boundaryMinute))+'%';
  const labelWidth=label.getBoundingClientRect().width;
  const labelHeight=label.getBoundingClientRect().height;
  if(!labelWidth||labelWidth>width-2*padding)continue;
  const boundary=Number(label.dataset.boundaryMinute);
  const first=Number(label.dataset.boundaryStart??boundary);
  const last=Number(label.dataset.boundaryEnd??boundary);
  const center=Math.max(labelWidth/2+padding,Math.min(width-labelWidth/2-padding,boundary*width/1440));
  const x1=center-labelWidth/2,x2=center+labelWidth/2;
  // Plan and Fact have independent label lanes. No current-time badge.
  const order=graph.classList.contains('graph-with-actual')
   ?label.classList.contains('fact-boundary')?[2,3]:[0,1]
   :[0,1,2,3];
  let placed=false;
  for(const laneId of order){
   const lane=lanes[laneId];
   if(lane.occupied.some(([left,right])=>x1<right+padding&&x2>left-padding))continue;

   label.style.left=center+'px';
   label.style.top=lane.top+'px';
   label.classList.toggle('down',laneId>=2);
   label.classList.toggle('up',laneId<2);
   label.style.visibility='visible';
   placeLeader(label,center,lane.top);
   lane.occupied.push([x1,x2]);
   placed=true;
   break;
  }
  if(!placed)label.style.visibility='hidden';
 }
}
const sourcePalette={
 // Five highly distinct hues on the dark background, kept consistent across
 // source lists, interval badges and the history. City DTEK replaces regional Kyivshchyna.info.
 'Карта світла':'#facc15',
 'КолиСвітло':'#38bdf8',
 'Powercut':'#38bdf8',
 'GPV':'#4ade80',
 'КолиБуде':'#4ade80',
 'Київщина.info':'#ff6b57',
 'ДТЕК':'#ff6b57',
 'Alerts Energy':'#c084fc',
 // Historic events may still refer to our retired fifth source.
 'БезСвітла':'#facc15'
};
const eventClock=new Intl.DateTimeFormat('uk-UA',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function eventKind(item){
 return item.kind||(item.message?.startsWith('Змінено графік:')?'changed':'published');
}
function eventParts(item){
 if(Array.isArray(item.after)){
  return {
   before:Array.isArray(item.before)?item.before.map(p=>p.join('–')).join(', ')||'без відключень':null,
   after:item.after.map(p=>p.join('–')).join(', ')||'без відключень'
  };
 }
 const raw=item.message||'';
 if(eventKind(item)==='changed'){
  const halves=raw.replace(/^Змінено графік:\s*/,'').split(/\s*→\s*/);
  return {before:halves[0]||'невідомо',after:halves[1]||'невідомо'};
 }
 return {before:null,after:raw.replace(/^(?:Опубліковано|Попередній) графік:\s*/,'')||'немає даних'};
}
function eventTime(item){
 const t=Date.parse(item.at||'');
 return Number.isFinite(t)?eventClock.format(new Date(t)):null;
}
function sourceInfo(item){
 // A first observation and a generic confirming source are different evidence.
 const first=item.first_observed_source&&sourcePalette[item.first_observed_source]?item.first_observed_source:null;
 const confirmed=Array.isArray(item.sources_confirmed)?item.sources_confirmed.find(x=>sourcePalette[x]):null;
 const name=first||confirmed;
 if(!name)return null;
 return {name,first:Boolean(first),explanation:first
  ?'Перше джерело, де виявлено зміну: '+name
  :'Одне з джерел, що підтвердили зміну: '+name+'. Яке було першим, невідомо.'};
}
function firstSourceDot(item){
 const info=sourceInfo(item);
 if(!info)return '';
 return '<span class="change-source-label">'+(eventKind(item)==='preliminary'?'Перший сигнал':info.first?'Перший сигнал':'Підтвердив')+'</span>'+
  '<span class="first-source" title="'+esc(info.explanation)+'" aria-label="'+esc(info.explanation)+'">'+
  '<i style="background:'+sourcePalette[info.name]+'"></i>'+
  '<span class="change-source-name">'+esc(info.name)+'</span></span>';
}
function formatEventRanges(value){
 // Escape before highlighting to prevent untrusted source data from injecting HTML.
 return esc(value||'').replace(/((?:[01]\d|2[0-4]):[0-5]\d)\s*[–—-]\s*((?:[01]\d|2[0-4]):[0-5]\d)/g,
  (_match,start,end)=>'<span class="outage-start">'+start+'</span><span class="outage-separator">–</span><span class="outage-end">'+end+'</span>');
}
function parseHistoryIntervals(text){
 const raw=String(text??'').trim();
 if(!raw || /^(?:немає даних|невідомо)$/i.test(raw))return null;
 if(/^(?:без відключень|відключень немає)$/i.test(raw))return [];
 const chunks=raw.split(/\s*,\s*/).filter(Boolean);
 const intervals=[];
 for(const chunk of chunks){
  const m=chunk.match(/^([01]\d|2[0-4]):([0-5]\d)\s*[–—-]\s*([01]\d|2[0-4]):([0-5]\d)$/);
  if(!m)return null;
  const a=Number(m[1])*60+Number(m[2]),b=Number(m[3])*60+Number(m[4]);
  if(!(a>=0&&a<b&&b<=1440))return null;
  intervals.push([m[1]+':'+m[2],m[3]+':'+m[4]]);
 }
 return intervals;
}
function historicOutageMinutes(value){
 const intervals=parseHistoryIntervals(value);
 if(!intervals)return null;
 // Reject overlapping duplicate periods instead of double counting downtime.
 const sorted=intervals.map(([from,to])=>[minute(from),minute(to)]).sort((a,b)=>a[0]-b[0]);
 if(sorted.some((r,i)=>i>0&&r[0]<sorted[i-1][1]))return null;
 return sorted.reduce((sum,[from,to])=>sum+to-from,0);
}
function hoursAndMinutes(amount){
 if(!Number.isFinite(amount))return '—';
 const h=Math.floor(amount/60),m=amount%60;
 return h+' год'+(m?' '+m+' хв':'');
}
function historyIntervalBadges(value){
 const ranges=parseHistoryIntervals(value);
 if(ranges===null)return '<span class="history-unavailable">'+esc(value||'Невідомо')+'</span>';
 if(!ranges.length)return '<span class="history-unavailable">Без відключень</span>';
 return ranges.map(([start,end])=>'<span class="historic-range"><span class="outage-start">'+esc(start)+'</span><span class="outage-separator">–</span><span class="outage-end">'+esc(end)+'</span></span>').join('');
}
// Compare actual outage intervals, not array indices: splits and merges are
// shown as exact added/removed time rather than guessed endpoint shifts.
function historyChangeDetails(parts){
 const before=parseHistoryIntervals(parts.before),after=parseHistoryIntervals(parts.after);
 if(!before||!after||historicOutageMinutes(parts.before)===null||historicOutageMinutes(parts.after)===null)return '';
 const b=before.map(r=>r.map(minute)),a=after.map(r=>r.map(minute));
 const overlap=(x,y)=>x[0]<y[1]&&y[0]<x[1];
 const hhmm=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
 const duration=m=>m<60?m+' хв':hoursAndMinutes(m);
 const line=(label,body,kind)=>'<div class="history-change-line '+kind+'"><span class="history-change-label">'+label+'</span><strong>'+body+'</strong></div>';
 const shift=(label,old,next,kind)=>line(label,'<span class="history-old-time">'+hhmm(old)+'</span><span class="history-shift-arrow" aria-label="змінено на">→</span><span class="history-new-time">'+hhmm(next)+'</span>',kind);
 const paired=b.length===a.length&&b.every(x=>a.filter(y=>overlap(x,y)).length===1)&&a.every(y=>b.filter(x=>overlap(x,y)).length===1);
 let rows=[];
 if(paired){
  for(const x of b){
   const y=a.find(z=>overlap(x,z));
   if(x[0]!==y[0])rows.push(shift('Вимкнення',x[0],y[0],y[0]<x[0]?'worse':'better'));
   if(x[1]!==y[1])rows.push(shift('Увімкнення',x[1],y[1],y[1]>x[1]?'worse':'better'));
  }
 }else{
  const mask=rs=>{const out=new Uint8Array(1440);for(const [from,to] of rs)out.fill(1,from,to);return out;};
  const old=mask(b),next=mask(a);
  const diff=(from,to)=>{const ranges=[];let start=null;for(let m=0;m<=1440;m++){const active=m<1440&&from[m]&&!to[m];if(active&&start===null)start=m;if(!active&&start!==null){ranges.push([start,m]);start=null;}}return ranges;};
  for(const [from,to] of diff(next,old))rows.push(line('Додано відключення',hhmm(from)+'–'+hhmm(to)+' <small>+'+duration(to-from)+'</small>','worse'));
  for(const [from,to] of diff(old,next))rows.push(line('Повернуто світло',hhmm(from)+'–'+hhmm(to)+' <small>−'+duration(to-from)+'</small>','better'));
 }
 return rows.length?'<div class="history-change-focus">'+rows.join('')+'</div>':'';
}
function comparisonRow(title,type,value,amount){
 return '<div class="comparison-row comparison-'+type+'">'+
  '<div class="comparison-head"><span>'+title+'</span><b>'+hoursAndMinutes(amount)+' <small>без світла</small></b></div>'+
  '<div class="comparison-intervals">'+historyIntervalBadges(value)+'</div></div>';
}
function changeComparison(parts,key=''){
 const before=historicOutageMinutes(parts.before),after=historicOutageMinutes(parts.after);
 const diff=Number.isFinite(before)&&Number.isFinite(after)?after-before:null;
 const focus=historyChangeDetails(parts);
 const delta=diff===null?'':diff===0?'Тривалість без змін':
  (diff>0?'+':'−')+(Math.abs(diff)<60?Math.abs(diff)+' хв':hoursAndMinutes(Math.abs(diff)))+' без світла';
 const full=comparisonRow('Було','before',parts.before||'немає даних',before)+comparisonRow('Стало','after',parts.after,after);
 return '<div class="change-comparison">'+
  (delta?'<div class="history-impact '+(diff===0?'neutral':diff>0?'worse':'better')+'"><strong>'+delta+'</strong>'+
    '<span>'+hoursAndMinutes(before)+' <span aria-hidden="true">→</span> '+hoursAndMinutes(after)+'</span></div>':'')+
  focus+
  (focus?'<details class="history-full" data-history-key="'+esc(key)+'"><summary>Повне порівняння<span class="history-full-chevron" aria-hidden="true"></span></summary><div class="history-full-grid">'+full+'</div></details>':full)+
  '</div>';
}
function eventCard(item){
 const kind=eventKind(item),changed=kind==='changed',preliminary=kind==='preliminary',initial=kind==='published',parts=eventParts(item),t=eventTime(item);
 const evidence=firstSourceDot(item);
 return '<div class="change-item '+(changed?'change-edited':initial?'change-published change-first-publication':'change-preliminary')+'">'+
  '<div class="change-top"><span class="change-time">'+(t?(initial?'Графік виявлено ':'Виявлено ')+esc(t):'Час невідомий')+'</span>'+
   '<span class="change-type">'+(changed?'Зміна':preliminary?'Попередні дані':initial?'Перша публікація':'Публікація')+'</span></div>'+
  (initial?'<div class="change-publication-note">Початковий графік · не враховується як зміна</div>':'')+
  (changed?changeComparison(parts,locationId+'|'+item.date+'|'+item.at+'|'+parts.after):'<div class="change-initial">'+historyIntervalBadges(parts.after)+'</div>')+
  (evidence?'<div class="change-sources">'+evidence+'</div>':'')+
 '</div>';
}
function compactYesterdayCard(item){
 const p=eventParts(item),time=eventTime(item),source=sourceInfo(item);
 return '<div class="yesterday-item">'+
  '<span class="yesterday-clock">'+esc(time||'--:--')+'</span>'+
  '<div class="yesterday-content">'+
   changeComparison(p,locationId+'|'+item.date+'|'+item.at+'|'+p.after)+
   (source?'<div class="yesterday-source"><i style="background:'+sourcePalette[source.name]+'"></i>'+esc(source.name)+'</div>':'')+
  '</div></div>';
}
function eventDetectedDate(item){
 const date=new Date(item?.at||'');
 if(!Number.isFinite(date.getTime()))return null;
 const parts=Object.fromEntries(dateF.formatToParts(date).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
 return parts.year+'-'+parts.month+'-'+parts.day;
}
function events(){
 const openComparisons=new Set(Array.from(document.querySelectorAll('details.history-full[open]')).map(n=>n.dataset.historyKey));
 const current=now();
 const day=tab==='today'?current.iso:tomorrow(current.iso);
 const loc=activeLocation();
 const all=loc?.logs||[];
 const logs=all.filter(item=>item.date===day);
 const edits=logs.filter(item=>eventKind(item)==='changed').length;
 const changeCount=$('changeDailyCount');
 changeCount.textContent=String(edits);
 changeCount.classList.remove('zero','few','many');
 changeCount.classList.add(edits===0?'zero':edits<=2?'few':'many');
 changeCount.title=edits+' змін у графіку на '+day;
 $('dailyCountTooltip').textContent=edits+' змін графіка на '+day.split('-').reverse().join('.')+'. Враховуються лише зміни годин, а не перша публікація.';
 // Show the newest event, with older confirmed edits available on demand.
 const earlierScope=locationId+'-'+day;
 const earlierOpen=$('earlierChanges')?.dataset.scope===earlierScope&&$('earlierChanges').open;
 const previousEdits=logs.filter(item=>eventKind(item)==='changed'&&item!==logs[0]);
 const initialPublication=logs.filter(item=>eventKind(item)==='published').slice(-1)[0];
 $('latest').innerHTML=(logs.length?eventCard(logs[0]):'<p class="changes-none">За цю дату подій немає</p>')+
  (previousEdits.length?'<details id="earlierChanges" class="earlier-changes" data-scope="'+esc(earlierScope)+'" '+(earlierOpen?'open':'')+'><summary><span class="past-change-label">Минулі зміни сьогодні <span class="past-change-count">'+previousEdits.length+'</span></span><span class="archive-arrow" aria-hidden="true"></span></summary><div class="yesterday-list">'+previousEdits.map(compactYesterdayCard).join('')+'</div></details>':'')+
  (initialPublication&&initialPublication!==logs[0]?eventCard(initialPublication):'');
 // The summary describes the schedule FOR yesterday; events are changes
 // to yesterday's schedule, not changes to future dates observed yesterday.
 const d=new Date(current.iso+'T12:00:00Z');
 d.setUTCDate(d.getUTCDate()-1);
 const yesterday=d.toISOString().slice(0,10);
 const history=all.filter(item=>item.date===yesterday&&eventKind(item)==='changed');
 const saved=loc?.days?.[yesterday];
 let yRanges=saved&&['normal','stale','suspended'].includes(saved.status)&&Array.isArray(saved.outages)?saved.outages:null;
 let fromHistory=false;
 if(!yRanges){
   // Old city archives may contain a confirmed schedule event but no old
   // daily snapshot; use its latest saved after-state, never a guessed value.
   const last=all.find(item=>item.date===yesterday&&eventParts(item).after);
   if(last){
     const parsed=parseHistoryIntervals(eventParts(last).after);
     if(parsed!==null){yRanges=parsed;fromHistory=true}
   }
 }
 const yIntervals=yRanges===null?null:parseHistoryIntervals(yRanges.map(([a,b])=>a+'–'+b).join(', ')||'Без відключень');
 const yMinutes=yIntervals===null?null:historicOutageMinutes(yIntervals.map(([a,b])=>a+'–'+b).join(', ')||'Без відключень');
 const count=history.length;
 $('previousTitle').textContent='Зміни і графік вчора';
 const countLabel=$('yesterdayCount');
 countLabel.textContent=String(count);
 countLabel.classList.remove('zero','few','many');
 countLabel.classList.add(count===0?'zero':count<=2?'few':'many');
 $('yesterdayCountWord').textContent=count===1?'зміна':count>=2&&count<=4?'зміни':'змін';
 $('yesterdayOutageTotal').textContent=yMinutes===null?'немає даних про відключення':hoursAndMinutes(yMinutes)+' без світла';
 $('older').innerHTML=
  '<div class="yesterday-overview">'+
  (yIntervals!==null?'<div class="yesterday-ranges">'+historyIntervalBadges(yIntervals.map(([a,b])=>a+'–'+b).join(', ')||'Без відключень')+'</div>':'<p class="changes-none">Даних немає</p>')+
  '</div>'+
  (history.length?'<div class="yesterday-list">'+history.map(compactYesterdayCard).join('')+'</div>':'');
 $('more').hidden=false;
 for(const n of document.querySelectorAll('details.history-full'))if(openComparisons.has(n.dataset.historyKey))n.open=true;
}
function minutesAgo(totalSeconds){
 const v=Math.max(0,Math.floor(totalSeconds));
 if(v<60)return 'щойно';
 if(v<3600)return Math.floor(v/60)+' хв тому';
 const hours=Math.floor(v/3600);
 return hours+' год '+Math.floor(v%3600/60)+' хв тому';
}
function updateRefreshRing(){
 const arc=$('refreshArc'),label=$('refreshCountdown'),widget=arc?.closest('.refresh-clock');
 if(!arc||!label||!widget)return;
 const publishedAt=data?.updated_at?Date.parse(data.updated_at):NaN;
 const age=Number.isFinite(publishedAt)?Math.max(0,(Date.now()-publishedAt)/1000):Infinity;
 // The circle measures ACTUAL age, never a forecast of GitHub's next scheduled run.
 // Full green on the last actual published update; drains to red over 10 minutes.
 const ageLimit=10*60;
 const freshness=Number.isFinite(age)?Math.max(0,1-age/ageLimit):0;
 const ringLength=2*Math.PI*9;
 arc.style.strokeDasharray=ringLength.toFixed(3);
 arc.style.strokeDashoffset=(ringLength*(1-freshness)).toFixed(3);
 const hue=120*freshness;
 arc.style.stroke='hsl('+hue.toFixed(1)+' 78% 50%)';
 widget.classList.toggle('overdue',!Number.isFinite(age)||age>=15*60);
 widget.classList.toggle('no-check',!Number.isFinite(age));
 let message=Number.isFinite(age)?'Оновлено '+minutesAgo(age):'Даних немає';
 if(Number.isFinite(age)&&age>=15*60)message+=' · перевірка запізнюється';
 if(label.textContent!==message)label.textContent=message;
}
let refreshing=false;
function forcePageRefresh(){
 if(refreshing)return;
 refreshing=true;
 const badge=$('pullRefresh'),text=$('pullRefreshText');
 if(badge){
   badge.classList.add('pull-visible','pull-working');
   badge.classList.remove('pull-ready');
   badge.style.removeProperty('--pulldown');
 }
 if(text)text.textContent='Оновлюємо…';
 // Leave a visible spin before a true full-page reload.
 window.setTimeout(()=>window.location.reload(),550);
}
function installPullToRefresh(){
 const badge=$('pullRefresh'),text=$('pullRefreshText');
 let startedY=null,startedX=null,startedAtTop=false,pulling=false,ready=false;
 function resetVisual(){
   badge?.classList.remove('pull-visible','pull-ready');
   badge?.style.removeProperty('--pulldown');
   badge?.style.removeProperty('--pull-angle');
   if(text)text.textContent='Потягни вниз для оновлення';
 }
 function clearGesture(){startedY=null;startedX=null;startedAtTop=false;pulling=false;ready=false}
 document.addEventListener('touchstart',event=>{
   if(refreshing||event.touches.length!==1){clearGesture();return}
   // The gesture works after any interaction, including taps within
   // the graph, cards, popovers, and open source/history sections.
   // Only activate when the page (or its internal scroller) is at the top.
   const target=event.target;
   let scrolling=target;
   while(scrolling&&scrolling!==document.body){
     if(scrolling.scrollHeight>scrolling.clientHeight+1 &&
        scrolling.scrollTop>2){clearGesture();return}
     scrolling=scrolling.parentElement;
   }
   if(window.scrollY>3){clearGesture();return}
   startedY=event.touches[0].clientY;
   startedX=event.touches[0].clientX;
   startedAtTop=true;pulling=false;ready=false;
 },{passive:true,capture:true});
 document.addEventListener('touchmove',event=>{
   if(!startedAtTop||startedY===null||event.touches.length!==1||refreshing)return;
   const dy=event.touches[0].clientY-startedY;
   const dx=event.touches[0].clientX-startedX;
   if(Math.abs(dx)>Math.max(15,Math.abs(dy)*.85)){clearGesture();resetVisual();return}
   if(dy<10||window.scrollY>3)return;
   // Prevent native overscroll only when clearly pulling down.
   if(event.cancelable)event.preventDefault();
   pulling=true;ready=dy>=78;
   badge?.classList.add('pull-visible');
   badge?.classList.toggle('pull-ready',ready);
   badge?.style.setProperty('--pulldown',Math.min(115,dy).toFixed(0)+'px');
   badge?.style.setProperty('--pull-angle',Math.min(290,dy*2.4).toFixed(0)+'deg');
   if(text)text.textContent=ready?'Відпусти для оновлення':'Потягни вниз';
 },{passive:false,capture:true});
 document.addEventListener('touchend',()=>{
   const shouldReload=pulling&&ready;
   clearGesture();
   if(shouldReload)forcePageRefresh();
   else if(!refreshing)resetVisual();
 },{passive:true,capture:true});
 document.addEventListener('touchcancel',()=>{clearGesture();if(!refreshing)resetVisual()},{passive:true,capture:true});
 // Keep the same tap-to-refresh shortcut beside "Перевірено".
 document.addEventListener('click',event=>{
   if(event.target.closest('.refresh-clock'))forcePageRefresh();
 });
}
function currentOutageEnd(outages,minuteNow){
 // Merge continuous outages; no premature restoration at adjacent boundaries.
 const intervals=outages.map(([from,to])=>[minute(from),minute(to)])
  .filter(([start,end])=>Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end<=1440&&end>start)
  .sort((a,b)=>a[0]-b[0]);
 let activeEnd=null;
 for(const [start,end] of intervals){
  if(activeEnd===null){
   if(minuteNow>=start&&minuteNow<end)activeEnd=end;
  }else if(start<=activeEnd){
   activeEnd=Math.max(activeEnd,end);
  }else break;
 }
 return activeEnd;
}
function nextOutageStart(outages,minuteNow){
 // Find the next planned outage; 1440 means no later outage in this day.
 return outages.reduce((next,[from,to])=>{
  const start=minute(from),end=minute(to);
  return Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&start>minuteNow&&end>start&&end<=1440
   ?Math.min(next,start):next;
 },1440);
}
function remainingOutageLabel(seconds){
 if(seconds<60)return seconds+' с';
 const mins=Math.ceil(seconds/60),hours=Math.floor(mins/60),rest=mins%60;
 return (hours?hours+' год':'')+(rest?(hours?' ':'')+rest+' хв':'');
}
function updateCurrentPower(n){
 const chip=$('powerNow');
 if(!chip||tab!=='today')return;
 n=n||now();
 const selectedEntry=selected(n).entry;
 const outages=selectedEntry?.outages;
 const stamp=data?.updated_at?Date.parse(data.updated_at):NaN;
 const age=Date.now()-stamp;
 const isFresh=Number.isFinite(stamp)&&age>=-5*60000&&age<=75*60000;
 const emergency=effectiveEmergency(locationId);
 const emergencyOn=Boolean(emergency&&['active','partial'].includes(emergency.level));
 const buildingPlan=currentStatus(selectedEntry)==='preliminary'&&Boolean(selectedEntry.local_report)&&selectedEntry.date===n.iso&&Array.isArray(outages)&&outages.length>0;
 const queuePlan=currentStatus(selectedEntry)==='normal'&&Boolean(selectedEntry.address_conflict);
 const minuteNow=n.h*60+n.m+n.s/60;
 const tentative=usablePreliminaryPlan(selectedEntry);
 const status=currentStatus(selectedEntry);
 // A published same-day plan remains a plan after refresh stops. Do not
 // misrepresent its age as absence, or use an unconfirmed empty report.
 const savedPlan=status==='stale'&&Array.isArray(outages)&&(outages.length>0||selectedEntry.previously_confirmed===true);
 const validRanges=Array.isArray(outages)&&outages.every(x=>Array.isArray(x)&&x.length===2&&typeof x[0]==='string'&&typeof x[1]==='string'&&Number.isFinite(minute(x[0]))&&Number.isFinite(minute(x[1]))&&minute(x[0])>=0&&minute(x[1])<=1440&&minute(x[1])>minute(x[0]));
 const canPredict=(status==='normal'||buildingPlan||tentative||savedPlan)&&validRanges&&(!selectedEntry.date||selectedEntry.date===n.iso);
 const stalePlan=canPredict&&(!isFresh||savedPlan);
 const outageEnd=canPredict?currentOutageEnd(outages,minuteNow):null;
 const isOut=outageEnd!==null;
 const state=!canPredict?'power-unknown':isOut?'power-off':'power-on';
 if(chip.dataset.powerState!==state){
  chip.classList.remove('power-on','power-off','power-unknown');
  chip.classList.add(state);
  chip.dataset.powerState=state;
  chip.parentElement?.classList.toggle('status-has-power-off',state==='power-off');
 }
 const nextLabel=!canPredict?'Графік недоступний':(isOut?'Без світла':'Зі світлом')+(stalePlan?' (старий план)':'');
 chip.title=stalePlan?'За останнім відомим графіком. Дані не оновлено; фактичний стан може відрізнятися.':emergencyOn?'За плановим графіком під час екстрених відключень. Фактичний час невідомий.':'Орієнтовно за опублікованим графіком, не фактична наявність мережі';
 // An empty preliminary report is available, but cannot support a live countdown.
 const displayLabel=status==='preliminary'&&validRanges&&!outages.length&&selectedEntry.date===n.iso&&!emergencyOn?'Не підтверджено':nextLabel;
 const powerLabel=$('powerNowLabel');if(powerLabel.textContent!==displayLabel)powerLabel.textContent=displayLabel;
 const remaining=$('powerRemaining');
 if(remaining){
  let boundary=canPredict?(isOut?outageEnd:nextOutageStart(outages,minuteNow)):null;
  let horizon='',preliminary=stalePlan||emergencyOn;
  if(canPredict&&isOut&&boundary===1440){
   const next=activeLocation()?.days?.[tomorrow(n.iso)];
   const continuation=overnightContinuation(next,selectedEntry,buildingPlan);
   if(continuation){boundary=1440+continuation.end;preliminary=stalePlan||emergencyOn||continuation.preliminary;if(boundary===2880)horizon='щонайменше до кінця завтра';}
   else horizon='щонайменше до кінця дня';
  }
  if(canPredict&&!isOut&&boundary===1440){
   const next=activeLocation()?.days?.[tomorrow(n.iso)];
   // A building-specific plan must not silently become a generic queue forecast.
   // For an unverified queue only continue the same explicitly labeled forecast.
   const confirmedNext=!buildingPlan&&currentStatus(next)==='normal'&&
    Boolean(next.address_conflict)===queuePlan&&Array.isArray(next.outages);
   const nextStart=confirmedNext?nextOutageStart(next.outages,-1):1440;
   if(confirmedNext&&nextStart<1440)boundary=1440+nextStart;
   else horizon=confirmedNext&&next.outages.length===0?'до кінця завтра':'до кінця дня';
  }
  const showRemaining=boundary!==null;
  if(remaining.hidden===showRemaining)remaining.hidden=!showRemaining;
  const seconds=showRemaining?Math.max(1,Math.ceil(boundary*60-(n.h*3600+n.m*60+n.s))):0;
  const prefix=preliminary?'':'Ще ';
  const nextRemaining=!showRemaining?'':horizon?horizon[0].toUpperCase()+horizon.slice(1):prefix+remainingOutageLabel(seconds);
  if(remaining.textContent!==nextRemaining)remaining.textContent=nextRemaining;
 }
}
let lastSchedulePayload=null,scheduleFetchInProgress=false,lastMovedMinute=null;
function tick(){
 if(document.visibilityState==='hidden')return;
 const n=now();
 const clock=$('kyivTime'),date=$('kyivDate');
 if(clock.textContent!==n.time)clock.textContent=n.time;
 if(date.textContent!==n.display)date.textContent=n.display;
 updateRefreshRing();const s=currentStatus(selected(n).entry);if(n.iso!==dayShown||s!==modeShown){dayShown=n.iso;paint(n);events()}const minuteKey=n.iso+':'+n.h+':'+n.m;if(minuteKey!==lastMovedMinute){lastMovedMinute=minuteKey;move(n);renderActualSchedule(n)}updateCurrentPower(n);if(n.s===0)window.dispatchEvent(new CustomEvent('svitlo:outage-update'))}let scheduleTag=null;
async function reload(){
 if(document.visibilityState==='hidden'||(scheduleFetchInProgress&&Date.now()-scheduleFetchInProgress.at<12000))return;
 const request=scheduleFetchInProgress={at:Date.now()};
 let initial=window.initialSchedule;
 delete window.initialSchedule;
 if(initial&&Date.now()-initial.started>=12000){
  clearTimeout(initial.timeout);
  initial.controller.abort();
  initial=null;
 }
 const controller=initial?.controller??(typeof AbortController==='function'?new AbortController():null);
 const timeout=initial?.timeout??(controller?setTimeout(()=>controller.abort(),12000):null);
 try{
  // Keep validators in this page only. Reloads always get a complete response.
  const headers=data&&scheduleTag?{'If-None-Match':scheduleTag}:{};
  const r=(initial&&await initial.response)||await fetch('./data.json?t='+Date.now(),{cache:'no-store',headers,signal:controller?.signal});
  if(request!==scheduleFetchInProgress)return;
  if(r.status===304&&scheduleTag&&data){
   updateRefreshRing();
   updateCurrentPower(now());
   return;
  }
  if(!r.ok)throw Error(r.status);
  const j=await r.json();
  if(request!==scheduleFetchInProgress)return;
  if(!j.days||!Array.isArray(j.logs))throw Error('payload');
  const fingerprint=JSON.stringify({...j,updated_at:null});
  scheduleTag=r.headers?.get?.('ETag')||null;
  if(data&&fingerprint===lastSchedulePayload){
   data=j;
   document.querySelectorAll('.verified-time').forEach(el=>{el.textContent='Перевірено: '+formatChecked(j.updated_at)});
   updateRefreshRing();
   updateCurrentPower(now());
   return;
  }
  lastSchedulePayload=fingerprint;
  data=j;
  paint();
  events();
  window.dispatchEvent(new CustomEvent('svitlo:outage-update'));
  if(tab==='tomorrow'&&tomorrowFingerprint()){markTomorrowSeen();updateTomorrowTab()}
 }catch(e){
  if(request!==scheduleFetchInProgress)return;
  scheduleTag=null;
  if(!data)paint();
  console.warn(e);
 }finally{
  if(controller)clearTimeout(timeout);
  if(request!==scheduleFetchInProgress)return;
  scheduleFetchInProgress=false;
  window.svitloOpening?.update(data&&actualNames[locationId]&&tab==='today'?'plan':'skip');
 }
}
window.addEventListener('online',()=>{scheduleTag=null;reload();reloadEmergency()});
function updateLocationHeader(){const names={dacha:'Дача',home:'Дім',solovky:'Соловко',naumenky:'Науменко'};$('locationLabel').textContent=names[locationId]||'Дача';document.querySelectorAll('[data-location]').forEach(b=>{b.classList.toggle('selected',b.dataset.location===locationId);const hint=b.querySelector('.location-group-hint');const location=data?.locations?.[b.dataset.location];
if(hint){
 const f=tomorrowFingerprintFor(b.dataset.location);
 const unread=f&&remembered('dubechnya-tomorrow-seen-'+b.dataset.location+'-'+f.iso)!==f.hash;
 const alert=effectiveEmergency(b.dataset.location);
 const group=location?.address_verified===true&&location.group;
 hint.textContent=[
  group?'Група '+String(group).split('.')[0]:'',
  alert?.level==='active'?'Екстрені відключення':alert?.level==='partial'?'Екстрені в окремих районах':'',
  unread?'Новий графік':''
 ].filter(Boolean).join(' · ');
 hint.hidden=!hint.textContent;
}})}function closeLocationMenu(focus=false){const m=$('locationMenu');m.hidden=true;if(focus)$('locationButton').focus();$('locationButton').setAttribute('aria-expanded','false');document.querySelector('main > header')?.classList.remove('location-menu-expanded')}function selectLocation(key){if(!['dacha','home','solovky','naumenky'].includes(key))return;locationId=key;remember('dubechnya-selected-location',key);closeLocationMenu();paint();events();if(tab==='tomorrow'){markTomorrowSeen();updateTomorrowTab()}window.dispatchEvent(new CustomEvent('svitlo:location-change',{detail:{id:key}}))}function installMetricInfoTooltip(){
 let pressTimer=null,fromLongPress=false;
 document.addEventListener('pointerover',event=>{
   if(event.pointerType==='mouse')event.target.closest?.('#metricInfoControl')?.classList.remove('dismissed');
 });
 const control=()=>document.getElementById('metricInfoControl');
 const button=()=>document.getElementById('metricInfoTrigger');
 const close=()=>{
   const parent=control(),trigger=button();
   parent?.classList.remove('open');
   parent?.classList.add('dismissed');
   trigger?.setAttribute('aria-expanded','false');
 };
 const toggle=()=>{
   const parent=control(),trigger=button();
   if(!parent||!trigger)return;
   const open=!parent.classList.contains('open');
   parent.classList.toggle('open',open);
   parent.classList.toggle('dismissed',!open);
   trigger.setAttribute('aria-expanded',String(open));
 };
 document.addEventListener('pointerdown',event=>{
   if(!event.target.closest('#metricInfoTrigger'))return;
   if(event.pointerType==='touch'){
     fromLongPress=false;
     pressTimer=window.setTimeout(()=>{
       const parent=control(),trigger=button();
       parent?.classList.add('open');
       trigger?.setAttribute('aria-expanded','true');
       fromLongPress=true;
     },450);
   }
 });
 ['pointerup','pointercancel'].forEach(type=>document.addEventListener(type,()=>{
   if(pressTimer!==null){clearTimeout(pressTimer);pressTimer=null}
 }));
 document.addEventListener('click',event=>{
   if(event.target.closest('#metricInfoTrigger')){
     event.preventDefault();event.stopPropagation();
     if(!fromLongPress)toggle();
     fromLongPress=false;
   }else if(!event.target.closest('#metricInfoControl'))close();
 });
 document.addEventListener('keydown',event=>{if(event.key==='Escape')close()});
}
function installDailyCounterTooltip(){
 const control=$('changeCountControl'),count=$('changeDailyCount');
 if(!control||!count)return;
 let hold=null;
 count.addEventListener('pointerdown',event=>{
   if(event.pointerType==='touch'){
     hold=setTimeout(()=>{control.classList.add('open')},450);
   }
 });
 ['pointerup','pointercancel','pointerleave'].forEach(type=>count.addEventListener(type,()=>{
   if(hold!==null){clearTimeout(hold);hold=null}
   if(type!=='pointerup')control.classList.remove('open');
   else setTimeout(()=>control.classList.remove('open'),1600);
 }));
 count.addEventListener('click',event=>{
   event.stopPropagation();
   event.preventDefault();
   control.classList.toggle('open');
 });
 count.addEventListener('keydown',event=>{
   if(event.key==='Enter'||event.key===' '){
     event.stopPropagation();event.preventDefault();control.classList.toggle('open');
   }
 });
 document.addEventListener('click',event=>{
   if(!control.contains(event.target))control.classList.remove('open');
 });
}


const actualNames={dacha:'Дача',home:'Дім',solovky:'Соловко'};
const actualTimeFormat=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function actualKyivMidnight(iso){
 const utc=Date.parse(iso+'T00:00:00Z');
 return utc-minute(actualTimeFormat.format(new Date(utc)))*60000;
}
// Read one UTC block at a time. Local days can span 23, 24 or 25 hours.
function actualWindow(days,start,count){
 let result='';
 while(result.length<count){
  const date=new Date(start+result.length*60000);
  const offset=date.getUTCHours()*60+date.getUTCMinutes();
  const length=Math.min(1440-offset,count-result.length);
  const day=days?.[date.toISOString().slice(0,10)];
  result+=typeof day==='string'&&day.length===1440?day.slice(offset,offset+length):'0'.repeat(length);
 }
 return result;
}
function actualDateTime(value){
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value||''))return null;
 const [d,t]=value.split('T');const utc=Date.parse(d+'T00:00:00Z');
 // Resolve local Kyiv clock via offset at the intended instant, not device timezone.
 let at=actualKyivMidnight(d)+minute(t)*60000;
 for(let i=0;i<2;i++){const delta=minute(t)-minute(actualTimeFormat.format(new Date(at)));if(Math.abs(delta)>120)break;at+=delta*60000;}
 return Number.isFinite(at)?new Date(at).toISOString():null;
}
function actualMinutes(value){
 if(!Number.isFinite(value))return 'Немає даних';
 const m=Math.round(value/15)*15,h=Math.floor(m/60);return (h?h+' год':'')+(m%60?(h?' ':'')+m%60+' хв':'')||'0 хв';
}
// Owner-confirmed brief outage visible around 19:10 Kyiv on Dec 5.
// Restore only the bounded unknown run, not the surrounding measured green.
function repairDec5EveningBins(raw,limit=1440){
 if(typeof raw!=='string'||raw.length!==1440)return raw;
 const lo=1020,hi=1045,anchor=1030;
 if(raw[anchor]!=='0')return raw;
 let a=anchor,b=anchor+1;
 while(a>0&&raw[a-1]==='0')a--;
 while(b<1440&&raw[b]==='0')b++;
 if(a<lo||b>hi||b>limit||!/[14]/.test(raw[a-1]||'')||!/[14]/.test(raw[b]||''))return raw;
 return raw.slice(0,a)+'5'.repeat(b-a)+raw.slice(b);
}
function ownerFullChargeDays(days,location,iso,n,generatorSince){
 if(location!=='dacha'||iso!=='2026-12-05'||!days)return days;
 const key='2026-12-05',old=days[key];if(typeof old!=='string'||old.length!==1440)return days;
 const base=Date.parse(key+'T00:00:00Z'),current=Math.floor((actualKyivMidnight(iso)+(n.h*60+n.m)*60000-base)/60000),limit=Math.min(current,Number.isFinite(generatorSince)?Math.floor((generatorSince-base)/60000):1440);
 let fixed=old;
 // Only fill owner-confirmed periods. Preserve actual observations and generator exclusions.
 const restore=(a,b)=>{
  const end=Math.min(b,limit);
  if(end<=a||!/[14]/.test(fixed.slice(a-15,a)))return;
  fixed=fixed.slice(0,a)+fixed.slice(a,end).replace(/0/g,'4')+fixed.slice(end);
 };
 restore(700,862);
 if(current>=925)restore(862,925);
 if(current>=1045)fixed=repairDec5EveningBins(fixed,limit);
 return fixed===old?days:{...days,[key]:fixed};
}
// Continue the currently displayed green run using the very same fresh
// charging/holding state as the EcoFlow card. No second SOC/watt classifier,
// no arbitrary time cutoff for the still-open run. This is a visual estimate,
// never a rewrite of server observations or statistics.
function continueActualGreen(wall,flow,minuteNow,generatorRunning){
 if(generatorRunning||!flow||!['holding','charging'].includes(flow.state))return null;
 const end=Math.max(0,Math.min(1440,Math.floor(minuteNow)));
 let start=end;while(start>0&&wall[start-1]==='0')start--;
 if(start===end||start===0||wall[start-1]!=='1')return null;
 for(let j=start;j<end;j++)wall[j]='1';
 return {start,end};
}
function actualRuns(days,iso,wallMinute){
 const start=actualKyivMidnight(iso),end=actualKyivMidnight(tomorrow(iso)),count=Math.round((end-start)/60000);
 const runs=[],totals={'0':0,'1':0,'2':0,'3':0,'4':0,'5':0};
 // Ignore future samples even if a cached packet came from a clock ahead of ours.
 const elapsed=Math.max(0,Math.min(count,count===1440?wallMinute:Math.floor((Date.now()-start)/60000)));
 const bins=actualWindow(days,start,elapsed).padEnd(count,'0');
 for(let i=0;i<count;i++){
  const mode=bins[i];totals[mode]++;
  const last=runs[runs.length-1];
  if(last&&last.mode===mode)last.end=i+1;else runs.push({start:i,end:i+1,mode});
 }
 return {start,count,runs,totals,elapsed};
}
// A fresh dashboard creates new elements. Keep the source markup per element,
// since lane placement adds inline styles that change serialized innerHTML.
const factMarkup=new WeakMap();
function patchFactLayer(element,html){
 if(!element||factMarkup.get(element)===html)return false;
 element.innerHTML=html;
 factMarkup.set(element,html);
 return true;
}
// Join brief telemetry/confirmation gaps visually only. The raw wall and
// counters remain untouched; never bridge a generator or a long data outage.
const ACTUAL_VISUAL_GAP=6,ACTUAL_LEGACY_GAP=30,ACTUAL_POLL_GAP=15;
// Distinguish an overdue poll from offline. No extra requests are made.
function actualOnlineFrom(wall,coverage,minuteNow,sampleMinutes=[]){
 let last=-1;
 for(let i=0;i<minuteNow;i++)if(coverage[i]==='1'||['1','2','3'].includes(wall[i]))last=i+1;
 for(const m of sampleMinutes)if(Number.isFinite(m)&&m>=0&&m<=minuteNow)last=Math.max(last,m);
 return last>=0&&minuteNow-last<=ACTUAL_POLL_GAP?last:null;
}
// Retrospective visual recovery: two matching observed states, at most 15
// minutes apart. Keep these separate from measured history and never use Plan.
// Building bot OFF/ON transitions supplied by the owner, Kyiv time.
// The first two closed outages and the intervening on period are reference
// evidence, not inferred power readings. The last ON is only a point.
const HOME_DEC8_REFERENCE=[[378,500,'5'],[500,816,'4'],[816,1031,'5'],[1031,1032,'4']];
function homeDec8ReferenceDays(days,now){
 const start=Date.parse('2026-12-07T22:00:00Z');
 let result={...days},changed=false;
 for(const [a,b,mode] of HOME_DEC8_REFERENCE){
  for(let m=a;m<b&&start+(m+1)*60000<=now;m++){
   const t=new Date(start+m*60000),key=t.toISOString().slice(0,10),idx=t.getUTCHours()*60+t.getUTCMinutes();
   const old=result[key]??'0'.repeat(1440);
   if(old[idx]===mode||old[idx]==='3')continue;
   result[key]=old.slice(0,idx)+mode+old.slice(idx+1);changed=true;
  }
 }
 return changed?result:days;
}
function homeDec11ReferenceDays(days,now){
 const start=Date.parse('2026-12-10T22:00:00Z'),result={...days};let changed=false;
 for(const [a,b,mode] of [[368,536,'5'],[536,537,'4']]){
  for(let m=a;m<b&&start+(m+1)*60000<=now;m++){
   const t=new Date(start+m*60000),key=t.toISOString().slice(0,10),idx=t.getUTCHours()*60+t.getUTCMinutes(),raw=result[key]??'0'.repeat(1440);
   if(raw[idx]===mode||raw[idx]==='3')continue;
   result[key]=raw.slice(0,idx)+mode+raw.slice(idx+1);changed=true;
  }
 }
 return changed?result:days;
}
function homeDec7Points(bins,now){
 const day=Date.parse('2026-12-07T00:00:00Z');
 if(typeof bins!=='string'||bins.length!==1440||!Number.isFinite(now))return bins;
 let result=bins;
 for(const [m,mode] of [[565,'4'],[579,'5'],[611,'5'],[639,'4'],[654,'4']]){
  if(now<day+(m+1)*60000)continue;
  const old=result[m],agree=mode==='4'?/[14]/.test(old):/[25]/.test(old);
  if(!agree&&old!=='3')result=result.slice(0,m)+mode+result.slice(m+1);
 }
 return result;
}
function homeHistoryEstimates(segments,limit=1440,iso=''){
 const estimates=[];
 for(let i=1;i<segments.length;i++){
  const [,a,mode]=segments[i-1],[b,,next]=segments[i];
  // Known collector fault before the Dec 8 repair: bounded same-state
  // gaps may be shown as estimates. Never bridge a transition or an open tail.
  const affected=iso>='2026-12-05'&&iso<='2026-12-08'&&(iso!=='2026-12-08'||b<=378);
  // Dec 8: the building bot establishes the two outage intervals and
  // intervening supply. Outside that reference window, restore bounded
  // same-state estimates only; never bridge an OFF/ON boundary.
  const referenceWindow=iso==='2026-12-08'&&a<1032&&b>378;
  const maxGap=referenceWindow||iso>='2026-12-11'?0:affected?35:15;
  if((mode==='1'||mode==='2')&&next===mode&&b>a&&b-a<=maxGap&&b<=limit)
   estimates.push([a,b,mode]);
 }
 return estimates;
}
function homeTailEstimates(wall,flow,minuteNow,start){
 const mode=flow?.state==='discharging'?'2':['charging','holding'].includes(flow?.state)?'1':null;
 const sample=Math.floor((flow?.updatedMs-start)/60000);
 if(!mode||!Number.isFinite(sample)||sample<Math.max(0,minuteNow-8)||sample>minuteNow)return [];
 let a=minuteNow;
 while(a>0&&wall[a-1]==='0')a--;
 if(a===minuteNow)return [];
 const previous=wall[a-1],from=Math.max(a,sample);
 const result=[];
 // Connect a short missed poll to the last actual state. Do not extend an
 // opposite state past the new observation, or bridge a long outage.
 if(a<from&&from-a<=8&&['1','2'].includes(previous))result.push([a,from,previous]);
 if(from<minuteNow)result.push([from,minuteNow,mode]);
 return result;
}
function mergeHomeEstimates(display,estimates){
 const result=[];
 for(const r of display){
  if(r.mode!=='0'){result.push(r);continue;}
  let at=r.a;
  for(const [a,b,mode] of estimates){
   const lo=Math.max(a,r.a,at),hi=Math.min(b,r.b);
   if(hi<=lo)continue;
   if(at<lo)result.push({mode:'0',a:at,b:lo,gaps:0});
   result.push({mode,a:lo,b:hi,gaps:hi-lo,estimated:true});at=hi;
  }
  if(at<r.b)result.push({mode:'0',a:at,b:r.b,gaps:0});
 }
 // Coalesce contiguous equal colors for the live graph. Provenance stays
 // in gaps and the archive; a missed poll is not a separate visual bar.
 const merged=[];
 for(const r of result){
  const prev=merged.at(-1);
  if(prev&&prev.mode===r.mode&&prev.b===r.a){prev.b=r.b;prev.gaps=(prev.gaps||0)+(r.gaps||0);}
  else merged.push({...r});
 }
 return merged;
}
function actualDisplayRuns(wall,evidence={}){
 const coverage=evidence.coverage??[],ownerUntil=evidence.ownerUntil??0,legacyUntil=evidence.legacyUntil??0;
 const pastUntil=Math.max(0,Math.min(wall.length,evidence.pastUntil??wall.length));
 const coverageFrom=evidence.coverageFrom??(coverage.includes('1')?coverage.indexOf('1'):wall.length);
 const runs=[],gaps=[],display=[];
 for(let a=0;a<wall.length;){
  const mode=wall[a];let b=a+1;while(b<wall.length&&wall[b]===mode)b++;
  runs.push({mode,a,b});a=b;
 }
 const known=m=>m==='1'||m==='2';
 const push=(mode,a,b,gap=0)=>{
  if(b<=a)return;
  const prev=display.at(-1);
  if(prev&&prev.mode===mode&&prev.b===a){prev.b=b;prev.gaps+=gap;}
  else display.push({mode,a,b,gaps:gap});
 };
 for(let i=0;i<runs.length;i++){
  const r=runs[i],prev=runs[i-1],next=runs[i+1];
  if(r.mode!=='0'){push(r.mode,r.a,r.b);continue;}
  const bounded=known(prev?.mode)&&known(next?.mode);
  const generator=prev?.mode==='3'||next?.mode==='3';
  const tail=next===undefined||r.b>=pastUntil;
  // A neutral or unstable supply state is not an offline sample.
  // Use red conservatively when neighboring observations disagree.
  const adjacent=[prev?.mode,next?.mode,tail?evidence.tailMode:null].filter(known);
  // Dacha: a later import cannot establish hours of midnight supply.
  // Only use a previous grid minute as support across continuous contact.
  const leading=r.a===0&&evidence.dachaStart!==undefined&&next?.mode==='1';
  const unsupported=leading&&(evidence.dachaStart==='2'||(r.b>ACTUAL_POLL_GAP&&
   (evidence.dachaStart!=='1'||!coverage.slice(0,r.b).every(v=>v==='1'))));
  // A long online pause between DP3 imports is not continuous grid evidence.
  // Keep this an estimate only, leaving measured totals and generator runs intact.
  const pause=evidence.dachaStart!==undefined&&prev?.mode==='1'&&next?.mode==='1'&&
   r.b<=pastUntil&&r.b-r.a>ACTUAL_POLL_GAP&&coverage.slice(r.a,r.b).every(v=>v==='1');
  const color=unsupported||pause||adjacent.includes('2')?'2':adjacent.includes('1')?'1':'2';
  const reasonAt=m=>{
   if(m>=pastUntil||generator)return null;
   if(coverage[m]==='1')return 'coverage';
   if(m<ownerUntil)return 'owner';
   if(tail&&known(evidence.tailMode)&&m>=(evidence.liveFrom??pastUntil))return 'live';
   if(tail&&Number.isFinite(evidence.onlineFrom)&&m>=evidence.onlineFrom)return 'online';
   // Older collectors cannot separate offline from unconfirmed supply.
   // Keep their existing bounded heuristic, clearly marked as an estimate.
   if(m<coverageFrom&&bounded&&r.b-r.a<=ACTUAL_VISUAL_GAP)return 'short';
   if(m<coverageFrom&&bounded&&r.b<=legacyUntil&&r.b-r.a<=ACTUAL_LEGACY_GAP)return 'legacy';
   return null;
  };
  // A single missed/delayed polling cycle is not proof of an offline device.
  // Fill only an enclosed sampling seam, supported on BOTH sides, never an
  // open-ended offline tail. Keep estimates distinct from measured history.
  const pieces=[];
  for(let x=r.a;x<r.b;){
   const reason=reasonAt(x);let y=x+1;while(y<r.b&&y!==pastUntil&&reasonAt(y)===reason)y++;
   pieces.push({a:x,b:y,reason});x=y;
  }
  for(let j=0;j<pieces.length;j++){
   const {a:x,b:y}=pieces[j];let {reason}=pieces[j];
   const left=j>0?Boolean(pieces[j-1].reason):known(prev?.mode);
   const right=(j+1<pieces.length?Boolean(pieces[j+1].reason):known(next?.mode))||
    (tail&&y===pastUntil&&Number.isFinite(evidence.onlineFrom)&&evidence.onlineFrom===pastUntil);
   if(!reason&&evidence.bridgeSampling&&!generator&&y<=pastUntil&&y-x<=ACTUAL_POLL_GAP&&left&&right)reason='sampling';
   if(reason){
    const estimated=reason==='live'?evidence.tailMode:color;
    gaps.push({a:x,b:y,mode:estimated,reason,avr:reason!=='short'});
    push(estimated,x,y,y-x);
   }else push('0',x,y);
  }
 }
 return {display,gaps};
}
// A quarter-hour bucket may contain several real transitions. Show one
// time label for that bucket; keep each real transition in the history/help.
// Display known power transitions on the same quarter-hour grid as Plan.
// Keep exact positions where rounding would hide a short segment or move a
// boundary across unknown/generator time or the last observed minute.
function withoutGridPulses(runs){
 const result=[];
 for(let i=0;i<runs.length;i++){
  const r=runs[i],left=result.at(-1),right=runs[i+1];
  if(r.mode==='1'&&left?.mode==='2'&&right?.mode==='2'&&left.b===r.a&&r.b===right.a&&
     roundActualTime(r.a)===roundActualTime(r.b)){
   left.b=right.b;
   left.gaps+=r.gaps+right.gaps;
   i++;
  }else result.push({...r});
 }
 return result;
}
function actualVisualGeometry(runs){
 if(!runs.length)return [];
 const original=[runs[0].a,...runs.map(r=>r.b)],edges=original.slice(),counts=new Map(),eligible=[];
 for(let i=1;i<runs.length;i++){
  const left=runs[i-1],right=runs[i];
  if(left.b!==right.a||!['1','2'].includes(left.mode)||!['1','2'].includes(right.mode)||left.mode===right.mode)continue;
  const rounded=roundActualTime(original[i]);
  eligible.push([i,rounded]);counts.set(rounded,(counts.get(rounded)||0)+1);
 }
 for(const [i,rounded] of eligible)if(counts.get(rounded)===1&&rounded>0&&rounded<1440)edges[i]=rounded;
 // Reject a snap if it would collapse or reverse either adjacent segment.
 // Repeat until all intervals are positive; unsnapping is monotonic.
 let changed=true;
 while(changed){
  changed=false;
  for(let i=1;i<edges.length;i++)if(edges[i]<=edges[i-1]){
   for(const j of [i-1,i])if(edges[j]!==original[j]){edges[j]=original[j];changed=true;}
  }
 }
 return runs.map((r,i)=>({...r,visualA:edges[i],visualB:edges[i+1]}));
}
// Home has an independent inverter. Never turn missing minutes into grid supply.
function observedHomeRuns(wall,minuteNow,coverage=[],fresh=null){
 // Use only the display copy. Coverage is independent of the supply decision.
 const view=wall.slice(),limit=Math.min(view.length,minuteNow);
 // A measurement clock can precede the next completed coverage interval.
 if(fresh?.contact>=Math.max(0,limit-4)&&fresh.contact<=limit){
  coverage=Array.from(coverage);
  coverage.fill('1',fresh.contact,limit);
 }
 const known=v=>['1','2','4','5'].includes(v);
 if(fresh&&['1','2'].includes(fresh.mode)&&fresh.minute>=Math.max(0,limit-4)&&fresh.minute<=limit){
  for(let i=fresh.minute;i<limit;i++)if(view[i]==='0')view[i]=fresh.mode;
 }
 for(let i=0;i<limit;){
  if(view[i]!=='0'||coverage[i]!=='1'){i++;continue;}
  let j=i+1;
  while(j<limit&&view[j]==='0'&&coverage[j]==='1')j++;
  const left=view[i-1],right=j<limit?view[j]:null;
  // Estimate the transition halfway between actual observations. Never
  // infer from the schedule or propagate a state across lost contact.
  if(known(left)||known(right)){
   const split=!known(left)?i:!known(right)?j:Math.floor((i+j)/2);
   view.fill(left,i,split);view.fill(right,split,j);
  }
  i=j;
 }
 const runs=[];
 for(let m=0;m<wall.length;m++){
  const value=m<minuteNow?view[m]:'0';
  const mode=value==='4'?'1':value==='5'?'2':['1','2','3'].includes(value)?value:'0';
  const last=runs.at(-1);
  if(last?.mode===mode)last.b=last.visualB=m+1;
  else runs.push({mode,a:m,b:m+1,visualA:m,visualB:m+1,gaps:0});
 }
 return runs;
}
// Legacy quarter rounding is restricted to Solovky.
function homeFactRuns(wall,minuteNow){
 const limit=Math.max(0,Math.min(wall.length,Math.floor(minuteNow)));
 const off=[];
 for(let a=0;a<limit;){
  if(wall[a]!=='2'&&wall[a]!=='5'){a++;continue;}
  let b=a+1;while(b<limit&&(wall[b]==='2'||wall[b]==='5'))b++;
  const lo=Math.min(limit,roundActualTime(a));
  // An ongoing outage reaches the cursor, never paints future time.
  const hi=b===limit?limit:Math.min(limit,roundActualTime(b));
  if(hi>lo){
   const prev=off.at(-1);
   if(prev&&lo<=prev.b)prev.b=Math.max(prev.b,hi);
   else off.push({a:lo,b:hi});
  }
  a=b;
 }
 const result=[];
 const push=(mode,a,b)=>{
  if(b<=a)return;
  let gaps=0;
  if(mode==='1')for(let m=a;m<b;m++)if(wall[m]!=='1'&&wall[m]!=='4')gaps++;
  result.push({mode,a,b,gaps,visualA:a,visualB:b});
 };
 let at=0;
 for(const r of off){push('1',at,r.a);push('2',r.a,r.b);at=r.b;}
 push('1',at,limit);
 push('0',limit,wall.length);
 return result;
}
// Solovko uses net battery discharge (the aggregate input includes EB).
// Join only short gaps bounded by the same state. A fresh sample can extend
// its own state up to now, never infer an outage from the plan or stale data.
function solovkyFactWall(wall,flow,minuteNow,start){
 const result=wall.slice(),limit=Math.max(0,Math.min(wall.length,minuteNow));
 const known=m=>m==='1'||m==='2';
 const gaps=[];
 function estimate(a,b,mode){
  if(b<=a)return;
  for(let m=a;m<b;){
   if(result[m]!=='0'){m++;continue;}
   let end=m+1;while(end<b&&result[end]==='0')end++;
   result.fill(mode,m,end);gaps.push({a:m,b:end,mode,reason:'solovky-continuity'});m=end;
  }
 }
 for(let a=0;a<limit;){
  if(result[a]!=='0'){a++;continue;}
  let b=a+1;while(b<limit&&result[b]==='0')b++;
  if(a>0&&b<limit&&b-a<=15&&known(result[a-1])&&result[a-1]===result[b])estimate(a,b,result[b]);
  a=b;
 }
 const mode=flow?.state==='discharging'?'2':['charging','holding'].includes(flow?.state)?'1':null;
 const sample=Math.floor((flow?.updatedMs-start)/60000);
 if(mode&&Number.isFinite(sample)&&sample>=Math.max(0,limit-4)&&sample<=limit){
  let a=limit;while(a>0&&result[a-1]==='0')a--;
  const from=Math.max(a,sample);
  if(a>0&&result[a-1]===mode&&from-a<=15)estimate(a,from,mode);
  estimate(from,limit,mode);
 }
 return {wall:result,gaps};
}
function groupActualBoundaries(transitions){
 const groups=[];
 for(const t of transitions){
  const last=groups[groups.length-1];
  if(last&&last.rounded===t.rounded){
   last.members.push(t);last.minute=(last.members[0].minute+t.minute)/2;last.visualMinute=((last.members[0].visualMinute??last.members[0].minute)+(t.visualMinute??t.minute))/2;
  }else groups.push({minute:t.minute,visualMinute:t.visualMinute??t.minute,rounded:t.rounded,members:[t]});
 }
 return groups;
}
// During frequent switching keep the colored history but simplify its axis.
 // Long outages take precedence; short transitions remain available in help/hover.
function selectFactBoundaryGroups(groups,runs){
 const visible=groups.filter(g=>g.rounded>0&&g.rounded<1440);
 const dense=visible.length>6||visible.some((g,i)=>i+3<visible.length&&visible[i+3].minute-g.minute<=120);
 if(!dense)return visible;
 const importance=g=>Math.max(0,...runs.filter(r=>['2','3'].includes(r.mode)&&r.b-r.a>=45&&g.members.some(t=>t.minute===r.a||t.minute===r.b)).map(r=>r.b-r.a));
 const major=visible.filter(g=>importance(g)>0).sort((a,b)=>importance(b)-importance(a)||a.minute-b.minute);
 const chosen=major.slice(0,6);
 // Retain the first and last short-event markers only if not adjacent to a
 // selected long-event edge. Avoid a forest of arrows in unstable periods.
 for(const g of [visible[0],visible[visible.length-1]])if(chosen.length<6&&!chosen.includes(g)&&chosen.every(x=>Math.abs(x.minute-g.minute)>=45))chosen.push(g);
 return chosen.sort((a,b)=>a.minute-b.minute);
}
// Sample the middle minute of each quarter. This is equivalent to rounding
// both edges, including the current cursor, without reading future samples.
function quarterStats(visual,elapsed,ranges,wall,gaps=[]){
 let end=0;
 const available=!!ranges?.every(([a,b])=>{
  if(!Number.isInteger(a)||!Number.isInteger(b)||a<end||b<=a||b>1440)return false;
  end=b;return true;
 });
 let on=0,off=0,generator=0,unknown=0,planned=0,matched=0,missingOff=0,i=0;
 for(let m=7;m<elapsed;m+=15){
  while(i<visual.length&&visual[i].visualB<=m)i++;
  const r=visual[i],scheduled=available&&ranges.some(([a,b])=>a<=m&&m<b);
  let mode=r&&r.visualA<=m?r.mode:'0';
  // A default green background at Home or Solovko is not evidence.
  if(wall?.[m]==='3')mode='3';
  else if(wall?.[m]==='0'&&!gaps.some(g=>g.a<=m&&m<g.b))mode='0';
  if(mode==='3'){generator+=15;continue;}
  if(mode!=='1'&&mode!=='2'){unknown+=15;if(scheduled)missingOff+=15;continue;}
  if(mode==='2')off+=15;else on+=15;
  if(scheduled)planned+=15;
  if(available&&scheduled===(mode==='2'))matched+=15;
 }
 return {on,off,generator,unknown,planned,missingOff,matched,compared:on+off,available};
}
function lightDifference(stats,usingGenerator){
 const {available,compared,planned,off,unknown,missingOff,generator}=stats;
 if(!available||!compared||usingGenerator||generator)return 0;
 // A gap could be entirely on or entirely off. Only show the guaranteed gain or loss.
 const best=planned+missingOff-off,worst=best-unknown;
 return worst>0?worst:best<0?best:0;
}
// Keep the 10-minute noise threshold for a single isolated change.
// Multiple shifted edges can cancel in raw minutes, but still move whole quarters.
function visibleDifference(stats,usingGenerator,wall,gaps,ranges,elapsed){
 const delta=lightDifference(stats,usingGenerator);
 if(!delta||stats.compared-stats.matched!==15)return delta;
 let support=0;
 for(let m=0;m<elapsed;m++){
  const mode=wall[m]==='0'?gaps.find(g=>g.a<=m&&m<g.b)?.mode:wall[m];
  if(mode!==(delta>0?'1':'2'))continue;
  if(ranges.some(([a,b])=>a<=m&&m<b)===(delta>0)&&++support>=10)return delta;
 }
 return 0;
}
// Raw completed minutes only. The chart may round or bridge short gaps.
function observationHint(totals,elapsed){
 const eligible=elapsed-totals['3'];
 const known=totals['1']+totals['2']+totals['4']+totals['5'];
 if(eligible<=0||known>=eligible)return '';
 const percent=known>0&&known*200<eligible?'<1%':matchPercent(known,eligible);
 return 'Дані є за '+percent+(totals['3']?' часу без генератора.':' часу від опівночі.');
}
function updateObservationHint(text){
 const hint=$('observationCoverage');
 if(hint&&hint.dataset.hint!==text){
  hint.dataset.hint=text;
  hint.textContent=text;
 }
}
function showPlanMatch(matched,compared,elapsed,available,delta=0){
 // A tentative zero-outage plan is a comparison baseline only when
 // observations contradict it. It still cannot drive a live forecast.
 const tentative=$('preliminaryComparison');
 const mismatch=available&&compared>0&&matched<compared;
 if(tentative)tentative.hidden=!mismatch;
 const full=document.querySelector('#display [data-full-day]');
 if(full)full.classList.toggle('has-outage',mismatch);
 const node=$('planMatch');
 if(!node)return;

 const value=available&&compared?matchPercent(matched,compared):available?(elapsed>=8?'Немає даних':'Очікуємо'):'Недоступно';
 // The same match percentage can represent either more or less light.
 const deficit=available&&compared&&delta<0&&Math.round(100*matched/compared)<90;
 if(available&&compared&&delta>0)node.setAttribute('data-tone','good');
 else if(deficit)node.setAttribute('data-tone','bad');
 else node.removeAttribute('data-tone');
 const caption='Збіг із графіком';
 const label=caption+' '+value+(available&&compared?' · Частка інтервалів, у яких стан мережі збігався з планом':'');
 if(node.getAttribute('aria-label')===label)return;
 node.dataset.state=available&&compared?'ready':available&&elapsed<8?'waiting':'missing';
 node.textContent=value;
 node.setAttribute('data-caption',caption);
 node.setAttribute('aria-label',label);
 node.title=label;
}
function matchPercent(matched,compared){
 const rounded=Math.round(100*matched/compared);
 return rounded===100&&matched<compared?'<100%':rounded+'%';
}
function showToday(delta=0,partial=false){
 const note=$('factNote');
 const prefix=partial?'Щонайменше на ':'На ';
 const duration=delta?actualMinutes(Math.abs(delta)):'';
 const value=delta?prefix+duration:'';
 const caption=delta>0?'більше світла':delta<0?'менше світла':'';
 const text=delta?value+' '+caption+', ніж за графіком':'';
 const detail=$('lightDifferenceInfo');
 if(detail&&detail.textContent!==text)detail.textContent=text;
 if(note&&note.getAttribute('aria-label')!==text){
  note.setAttribute('data-tone',delta>0?'good':delta<0?'bad':'neutral');
  if(delta){
   const lead=document.createElement('span');
   lead.className='fact-prefix';
   lead.textContent=prefix;
   note.replaceChildren(lead,duration);
  }else note.replaceChildren();
  note.setAttribute('data-caption',caption);
  note.setAttribute('aria-label',text);
  note.title=text;
 }
 return text;
}
// Close visual seams only. Do not change measured runs, comparisons or generator time.
function factColors(runs,elapsed){
 return runs.map((r,i)=>{
  if(r.mode!=='0'||r.visualB>elapsed)return r;
  const left=runs[i-1],right=runs[i+1];
  if(!left||!right||left.visualB!==r.visualA||right.visualA!==r.visualB)return r;
  const adjacent=[left.mode,right.mode];
  // Never extend a generator session. On an ambiguous switch prefer an outage.
  const mode=adjacent.includes('2')||!adjacent.includes('1')?'2':'1';
  return {...r,mode,gaps:r.b-r.a};
 });
}
function renderActualSchedule(n=now()){
 const host=$('actualScheduleHost'),info=$('actualInfoDetail'),layer=$('actualGraphLayer'),boundaryLayer=$('actualBoundaryLayer'),live=window.NasheSvitloEcoFlowLive?.actual?.();
 renderGeneratorLog();
 const gen=$('actualGeneratorStatus');
 const toggle=$('actualGenToggle'),running=live?.generatorSince!=null;
 if(gen){gen.textContent=live?(running?'Генератор працює з '+actualTimeFormat.format(new Date(live.generatorSince))+' · облік мережі призупинено':'Генератор вимкнений · облік мережі активний'):'Очікуємо дані моніторингу';gen.classList.toggle('generator-running',running);}
 if(toggle){toggle.disabled=!live||actualGeneratorBusy;toggle.textContent=live?(running?'Позначити вимкнення':'Позначити запуск'):'Очікуємо дані…';toggle.classList.toggle('generator-running',running);}
 if(!host||tab!=='today'||!actualNames[locationId]){return;}
 if(layer)layer.style.setProperty('--actual-now',pct(n.h*60+n.m)+'%');
 if(layer){
  if(!live)layer.dataset.waiting='true';
  else delete layer.dataset.waiting;
 }
 if(!live){updateObservationHint('');showPlanMatch(0,0,0,true);showToday();if(layer){patchFactLayer(layer,'');layer.style.removeProperty('--actual-colors');}if(patchFactLayer(boundaryLayer,''))updateBoundaryLanes(n);if(info){info.textContent='Очікуємо серверні дані.';delete info.dataset.helpRows;}return;}
 let days=ownerFullChargeDays(live.locations?.[locationId]?.days,locationId,n.iso,n,live.generatorSince);
 if(locationId==='home'&&n.iso==='2026-12-07'){
  const key='2026-12-07',raw=days?.[key]??'0'.repeat(1440);
  const fixed=homeDec7Points(raw,actualKyivMidnight(n.iso)+(n.h*60+n.m)*60000);
  if(fixed!==raw)days={...days,[key]:fixed};
 }
 if(locationId==='dacha'&&n.iso==='2026-12-08'&&n.h*60+n.m>=146){
  const key='2026-12-08',raw=days?.[key]??'0'.repeat(1440),at=Date.parse('2026-12-08T00:25:00Z');
  if(!/[235]/.test(raw[25])&&!(live.generatorSince!=null&&at>=live.generatorSince))
   days={...days,[key]:raw.slice(0,25)+'5'+raw.slice(26)};
 }
 if(locationId==='home'&&n.iso==='2026-12-08')days=homeDec8ReferenceDays(days??{},actualKyivMidnight(n.iso)+(n.h*60+n.m)*60000);
 if(locationId==='home'&&n.iso==='2026-12-11')days=homeDec11ReferenceDays(days??{},actualKyivMidnight(n.iso)+(n.h*60+n.m)*60000);
 const {start,count,runs,totals,elapsed}=actualRuns(days,n.iso,n.h*60+n.m);
 updateObservationHint(observationHint(totals,elapsed));
 const clock=i=>actualTimeFormat.format(new Date(start+i*60000));
 const normalized=m=>m==='4'?'1':m==='5'?'2':m;
 // Use the same wall-clock coordinate system and segment renderer as Plan.
 // Provenance stays in the totals/help, not as artificial visual boundaries.
 const wall=Array(1440).fill(null);
 for(const r of runs){
  const mode=normalized(r.mode);
  for(let i=r.start;i<r.end;i++){
   const m=count===1440?i:minute(clock(i));
   if(m<0||m>=1440)continue;
   wall[m]=wall[m]===null?mode:wall[m]===mode?mode:'0';
  }
 }
 const deviceKey=locationId==='dacha'?'dacha:dp3':locationId==='solovky'?'solovky:d2':locationId==='home'?'home:po':null;
 const flow=locationId==='home'?(window.NasheSvitloHomeGraphFlow?.()??window.NasheSvitloActualFlow?.(deviceKey)):deviceKey?window.NasheSvitloActualFlow?.(deviceKey):null;
 const tailMode=flow?.state==='discharging'?'2':['holding','charging'].includes(flow?.state)?'1':null;
 // Owner confirms continuous telemetry for all elapsed minutes on Dec 6
 // up to the latest confirmation (19:03 Kyiv), not future minutes.
 const ownerUntil=locationId==='dacha'&&n.iso==='2026-12-06'&&!running?Math.min(n.h*60+n.m,1143):0;
 const coverageDays=live.locations?.[locationId]?.coverage;
 const coverage=count===1440&&coverageDays?actualWindow(coverageDays,start,1440).split(''):Array(1440).fill('0');
 // Until the new Worker is deployed, use the same bounded visual estimate
 // throughout the day, not only during the previously confirmed morning.
 // After coverage starts, its actual gaps take precedence over the heuristic.
 const firstCovered=coverage.indexOf('1'),hasCoverage=Object.keys(coverageDays??{}).length>0;
 const coverageFrom=firstCovered>=0?firstCovered:hasCoverage?0:1440;
 const legacyUntil=locationId==='dacha'&&!running&&count===1440?Math.min(n.h*60+n.m,coverageFrom):0;
 // Preserve legacy live-card continuation only until real coverage exists.
 // With coverage, do not paint known missing samples, even on a short gap.
 const liveTail=deviceKey&&locationId==='dacha'&&!hasCoverage?continueActualGreen(wall,flow,n.h*60+n.m,locationId==='dacha'&&running):null;
 const minuteNow=n.h*60+n.m,sampleMinute=Math.floor((flow?.updatedMs-start)/60000);
 // The fresh reserve-limit sample supersedes an older holding classification
 // visually from its own timestamp only; no rewriting of earlier green bins.
 if(locationId==='dacha'&&!running&&flow?.atDischargeLimit&&count===1440&&sampleMinute>=Math.max(0,minuteNow-4)&&sampleMinute<minuteNow){
  for(let m=sampleMinute;m<minuteNow;m++)if(wall[m]!=='3')wall[m]='2';
 }
 const liveFrom=count===1440&&tailMode&&sampleMinute>=Math.max(0,minuteNow-4)&&sampleMinute<=minuteNow?sampleMinute:minuteNow;
 const coverageMinute=Math.floor((live.locations?.[locationId]?.coverageAt-start)/60000);
 const onlineFrom=locationId==='dacha'&&!running&&count===1440?actualOnlineFrom(wall,coverage,minuteNow,[sampleMinute,coverageMinute]):null;
 const dachaStart=locationId==='dacha'&&!running?normalized(actualWindow(days,start-60000,1)):undefined;
 const {display,gaps}=actualDisplayRuns(wall,{dachaStart,coverage,coverageFrom:locationId==='home'?0:coverageFrom,ownerUntil,legacyUntil,pastUntil:minuteNow,liveFrom,onlineFrom,bridgeSampling:locationId==='dacha'&&!running,tailMode:locationId==='home'||locationId==='dacha'&&running?null:tailMode});
 if(locationId==='home')gaps.length=0;
 const solovky=locationId==='solovky'?solovkyFactWall(wall,count===1440?flow:null,minuteNow,start):null;
 if(solovky){gaps.length=0;gaps.push(...solovky.gaps);}
 const binaryFact=locationId==='home'||locationId==='solovky';
 const rendered=locationId==='home'?observedHomeRuns(wall,minuteNow,coverage,count===1440?{minute:sampleMinute,mode:tailMode,contact:coverageMinute}:null)
  :solovky?homeFactRuns(solovky.wall,minuteNow):locationId==='dacha'?withoutGridPulses(display):display;
 if(binaryFact)for(const r of rendered)if(r.mode!=='0'){
  r.gaps=0;for(let m=r.a;m<r.b;m++)if(wall[m]==='0')r.gaps++;
 }
 const visual=binaryFact?rendered:actualVisualGeometry(rendered);
 const painted=factColors(visual,minuteNow);
 const colors={'1':'var(--green)','2':'var(--red)','3':'#facc15'};
 // One hard-stop gradient eliminates subpixel seams between positioned elements.
 const stops=painted.map(r=>(colors[r.mode]??'transparent')+' '+pct(r.visualA)+'%, '+(colors[r.mode]??'transparent')+' '+pct(r.visualB)+'%').join(', ');
 const segments=visual.filter(r=>colors[r.mode]).map(r=>timelineSegment(r.mode,r.a,r.b,r.gaps,true,r.visualA,r.visualB)).join('');
 if(layer)layer.style.setProperty('--actual-colors','linear-gradient(to right, '+stops+')');
 patchFactLayer(layer,segments);
 const timeLabel=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
 const transitions=[];
 for(let i=1;i<rendered.length;i++){
  const prev=rendered[i-1],r=rendered[i];
  if(!colors[prev.mode]||!colors[r.mode]||prev.mode===r.mode||prev.b!==r.a)continue;
  const rounded=roundActualTime(r.a);
  transitions.push({minute:r.a,visualMinute:visual[i].visualA,rounded,mode:r.mode});
 }
 const boundaryGroups=groupActualBoundaries(transitions),visibleGroups=selectFactBoundaryGroups(boundaryGroups,rendered);
 const labels=visibleGroups.map(t=>'<span class="axis down outage-boundary fact-boundary" data-boundary-minute="'+t.visualMinute+'" data-observed-minute="'+t.minute+'" style="left:'+pct(t.visualMinute)+'%" title="'+esc('За спостереженнями: '+timeLabel(t.rounded)+(t.members.length>1?' · '+t.members.length+' перемикання у межах 15 хв':'') )+'">'+timeLabel(t.rounded)+'</span>').join('');
 if(patchFactLayer(boundaryLayer,labels))updateBoundaryLanes(n);
 const e=selected(n).entry;
 // Compare the visible plan in the same wall-clock coordinates as Fact.
 // Emergency warnings affect predictions, not the historical comparison.
 const status=currentStatus(e);
 const comparable=Array.isArray(e.outages)&&status!=='unknown'&&
  (status==='normal'||status==='preliminary'||e.outages.length>0||e.previously_confirmed===true)&&(!e.date||e.date===n.iso);
 const ranges=comparable?e.outages.map(([a,b])=>[minute(a),minute(b)]):null;
 const stats=quarterStats(visual,minuteNow,ranges,binaryFact?wall:null,gaps);
 const {matched,compared,available,on,off,unknown,planned,generator}=stats;
 window.svitloOpening?.update('fact');
 const delta=visibleDifference(stats,running||totals['3']>0,wall,gaps,ranges,minuteNow);
 showPlanMatch(matched,compared,minuteNow,available,delta);
 const difference=showToday(delta,unknown>0);
 const rows=[['Фактичні спостереження',''],['Без світла',actualMinutes(off)],['Зі світлом',actualMinutes(on)],['Без даних',actualMinutes(unknown)]];
 if(locationId==='dacha')rows.push(['Генератор',actualMinutes(generator)]);
 if(available&&compared){
  rows.push(['Без світла за планом / фактично (спільний час)',actualMinutes(planned)+' / '+actualMinutes(off)],['Збіг із графіком',matchPercent(matched,compared)]);
  if(difference)rows.push(['Різниця',difference]);
 }
 if(totals['4']+totals['5'])rows.push(['Відновлено за підтвердженням власника','Так']);
 if(gaps.length||liveTail)rows.push(['Оцінка',liveTail?'Поточний зелений період оцінено за станом станції.':'Частину інтервалів оцінено за даними станції.']);
 if(!compared&&!generator)rows.push(['Актуальність','Накопичуємо дані']);
 rows.push(['Шкала',locationId==='solovky'?'Червоний колір позначає розряд DELTA 2. Зелений без вимірів є припущенням.':locationId==='home'?'≈ позначає оцінку за сусідніми вимірами. Вона не впливає на збіг.':'Темний колір позначає майбутнє, сірий вказує на відсутність даних. EcoFlow не вимірює напругу ДТЕК напряму.']);
 if(info){
  const help=JSON.stringify(rows);
  if(info.dataset.helpRows!==help){
   info.textContent=rows.map(r=>r.join(': ')).join(' · ');
   info.dataset.helpRows=help;
  }
 }

}
function actualStatsMarkup(report){
 const records=report?.actual?.locations;
 if(!records)return '';
 return '<div class="actual-season"><h2>Фактичні спостереження EcoFlow</h2><p class="muted">Лише завершені дні. Порівняння з останнім підтвердженим графіком черги на тих самих хвилинах. Середні нормовано на 24 год спостережень, невідомі години й генератор виключено. Це оцінка живлення, не датчик напруги.</p><div class="season-grid">'+Object.entries(actualNames).map(([key,name])=>{
  const r=records[key];if(!r?.days)return '<article class="season-location"><h3>'+name+'</h3><p class="muted">Накопичуємо фактичні спостереження.</p></article>';
  const metric=(label,val)=>'<div class="season-kpi"><div class="season-kpi-heading">'+label+'</div><strong>'+esc(val)+'</strong></div>';
  const recent=(r.recent??[]).map(d=>'<tr><td>'+esc(d.date.slice(8)+'.'+d.date.slice(5,7))+'</td><td>'+actualMinutes(d.off)+'</td><td>'+actualMinutes(d.on+d.off)+'</td><td>'+esc(d.plan?actualMinutes(d.plan.total):'—')+'</td><td>'+esc(d.plan?.covered?matchPercent(d.plan.matched,d.plan.covered):'—')+'</td></tr>').join('');
  return '<article class="season-location"><h3>'+name+'</h3><p class="muted">'+r.days+' дн. · спостережень '+actualMinutes(r.observed)+' · невідомо '+actualMinutes(r.unknown)+(r.recovered?' · відновлено вручну '+actualMinutes(r.recovered):'')+(key==='dacha'?' · генератор '+actualMinutes(r.generator):'')+'</p><div class="season-kpis">'+
   metric('Без живлення / 24 год',actualMinutes(r.off_per_24h))+metric('Разом без живлення',actualMinutes(r.off))+metric('Виявлено початків / 24 год',r.starts_per_24h??'—')+metric('Збіг із графіком',r.agreement==null?'—':r.agreement+'%')+
   metric('За графіком (спільний час)',actualMinutes(r.compare_minutes?r.planned_covered_off:null))+metric('За EcoFlow (спільний час)',actualMinutes(r.compare_minutes?r.observed_comparable_off:null))+'</div>'+
   '<details class="actual-history"><summary>Останні дні</summary><div class="actual-table"><table><thead><tr><th>Дата</th><th>Без живл.</th><th>Покриття</th><th>План за добу</th><th>Збіг</th></tr></thead><tbody>'+recent+'</tbody></table></div></details></article>';
 }).join('')+'</div></div>';
}
let actualGeneratorPending=null,actualGeneratorBusy=false;
function clearActualGenerator(){
 actualGeneratorPending=null;
 const key=$('actualAdminKey'),auth=$('actualGenAuth');if(key)key.value='';if(auth)auth.hidden=true;
 $('actualGenToggle')?.setAttribute('aria-expanded','false');
}
function requestActualGenerator(action,label){
 if(actualGeneratorBusy)return;
 clearActualGenerator();actualGeneratorPending=action;
 $('actualGenConfirmLabel').textContent=label;$('actualGenAuth').hidden=false;
 $('actualGeneratorResult').textContent='';$('actualGenToggle')?.setAttribute('aria-expanded','true');
 $('actualGenAuth').scrollIntoView?.({block:'nearest'});$('actualAdminKey').focus();
}
async function actualGenerator(){
 if(actualGeneratorBusy||!actualGeneratorPending)return;
 const key=$('actualAdminKey'),result=$('actualGeneratorResult'),action=actualGeneratorPending;
 const token=key.value.trim();key.value='';
 if(!/^[a-f0-9]{64}$/i.test(token)){result.textContent='Вставте окремий 64-символьний ключ обліку.';return;}
 actualGeneratorBusy=true;$('actualGenConfirm').disabled=true;result.textContent='Зберігаємо…';
 try{
  const api=window.NasheSvitloEcoFlowLive;if(!api?.generatorAccounting)throw Error('gateway');
  await api.generatorAccounting(action,token);
  clearActualGenerator();result.textContent='Збережено';
 }catch(e){result.textContent=e.message==='admin-key'?'Ключ не підходить або секрет ще не налаштовано.':'Не вдалося зберегти. Перевірте період та зв’язок.';}
 finally{actualGeneratorBusy=false;$('actualGenConfirm').disabled=false;renderActualSchedule();}
}
window.addEventListener('svitlo:actual-update',()=>renderActualSchedule());
window.addEventListener('svitlo:actual-flow-update',()=>renderActualSchedule());
$('actualGenToggle')?.addEventListener('click',()=>{
 const live=window.NasheSvitloEcoFlowLive?.actual?.();if(!live)return;
 const running=live.generatorSince!=null;requestActualGenerator({action:running?'stop':'start'},running?'Підтвердити вимкнення генератора':'Підтвердити запуск генератора');
});
$('actualGenExclude')?.addEventListener('click',()=>{
 const from=actualDateTime($('actualGenFrom')?.value),to=actualDateTime($('actualGenTo')?.value);
 if(!from||!to||Date.parse(from)>=Date.parse(to)){$('actualGeneratorResult').textContent='Вкажіть коректний початок і кінець.';return;}
 requestActualGenerator({action:'exclude',from,to},'Підтвердити виключення періоду');
});
// Autofill or Enter must not change the log without an explicit confirmation.
$('actualGenAuth')?.addEventListener('submit',event=>event.preventDefault());
$('actualGenConfirm')?.addEventListener('click',actualGenerator);
$('actualGenCancel')?.addEventListener('click',clearActualGenerator);
// Keep the confirmation open when switching to a password manager, but never retain a typed key in a hidden page.
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'){const key=$('actualAdminKey');if(key)key.value='';}});
window.addEventListener('pagehide',clearActualGenerator);
// The EcoFlow root itself has data-location; only navigation BUTTONS cancel.
document.addEventListener('click',e=>{if(e.target.closest?.('button[data-location], button[data-eco-panel], button[data-site-view]'))clearActualGenerator();});

let seasonResponse=null,seasonAllExpanded=false,seasonHelpTrigger=null;
const seasonLabels={dacha:'Дача',home:'Дім',solovky:'Соловко',naumenky:'Науменко'};
const seasonHelpDescriptions={
 method:'Завершені дні з підтвердженим графіком. Це статистика опублікованих графіків відключень, а не вимірювання лічильника. Пропущені дні не вважаються днями без відключень. Кількість змін рахується лише за днями, коли сайт зберігав історію спостережень. Відновлені архівні графіки включаються в тривалість, але не створюють вигаданих змін.',
 coverage:'Скільки завершених календарних днів сезону мають збережений підтверджений графік. Показник «із ...» — кількість усіх завершених днів від 1 жовтня; дні без надійних даних не входять до статистики тривалості.',
 longest:'Найдовший один безперервний інтервал «немає світла» серед усіх підтверджених графіків цієї локації. У підписі — дата та години цього інтервалу.',
 maxDaily:'Найбільша сума всіх окремих інтервалів без світла протягом одного календарного дня. Проміжки, коли світло було, не додаються.',
 dailyAverage:'Загальна сума хвилин запланованих відключень ÷ кількість завершених днів із підтвердженим графіком. Дні без даних не додаються як нульові.',
 total:'Сума всіх запланованих годин без світла за дні, для яких є підтверджений графік у сезонному архіві. Це не тривалість одного відключення і не кількість днів.',
 outageDays:'Скільки завершених днів із підтвердженим графіком мали хоча б один інтервал без світла. Невідомі дні не враховуються.',
 zeroDays:'Скільки завершених днів мали підтверджений графік із нульовою тривалістю відключень. Якщо графік відсутній, такий день сюди не потрапляє.',
 changesAverage:'Загальна кількість зафіксованих змін часових інтервалів ÷ кількість днів із підтвердженим графіком, за які збереглися спостереження. Першу публікацію графіка не рахуємо зміною.',
 changesTotal:'Скільки разів моніторинг побачив, що години вже опублікованого графіка змінилися. Перша публікація не враховується; зміни між двома перевірками могли бути пропущені.',
 maxChanges:'Найбільша кількість зафіксованих змін графіка, що стосувалися одного дня. Рахуємо за датою графіка, навіть якщо зміна була опублікована напередодні.',
 intervals:'Кількість усіх окремих проміжків без світла у підтверджених денних графіках сезону. Наприклад, два інтервали в один день дають 2.',
 avgInterval:'Загальна тривалість підтверджених інтервалів без світла ÷ їх кількість. Це середня тривалість одного окремого відключення за графіком.',
 daysSince:'Календарні дні від першої збереженої дати з підтвердженим відключенням до вчора включно. Це не кількість днів із відключеннями; пропуски всередині періоду залишаються пропусками.'
};
function seasonMinutes(minutes){
 if(!Number.isFinite(minutes))return '—';
 const h=Math.floor(minutes/60),m=minutes%60;
 return (h?h+' год':'')+(m?(h?' ':'')+m+' хв':'')||'0 год';
}
function seasonCount(value){return Number.isFinite(value)?String(value).replace('.',','):'—'}
function seasonDate(iso){return /^\d{4}-\d\d-\d\d$/.test(iso||'')?iso.slice(8,10)+'.'+iso.slice(5,7):''}
function seasonLevel(minutes){return !Number.isFinite(minutes)?'unknown':minutes<=240?'low':minutes<=480?'medium':'high'}
function seasonHelpButton(key,title){
 return '<button type="button" class="season-help-button" data-season-help="'+key+
  '" aria-expanded="false" aria-controls="seasonHelpPopover" aria-label="Пояснення: '+esc(title)+'">i</button>';
}
let dailyHistoryReport=null;
function renderDailyHistory(report){
 dailyHistoryReport=report?.history||{};
 const loc=$('historyLocation'),dates=$('historyDate');
 if(!loc||!dates)return;
 const selected=Object.prototype.hasOwnProperty.call(seasonLabels,loc.value)?loc.value:locationId;
 loc.innerHTML=Object.entries(seasonLabels).map(([key,label])=>'<option value="'+key+'">'+esc(label)+'</option>').join('');
 loc.value=selected;
 updateHistoryDates();
}
function updateHistoryDates(){
 const loc=$('historyLocation'),dates=$('historyDate');
 const saved=dates.value,rows=dailyHistoryReport?.[loc.value]||{};
 const keys=Object.keys(rows).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse();
 dates.innerHTML=keys.map(d=>'<option value="'+d+'">'+esc(d.split('-').reverse().join('.'))+'</option>').join('');
 dates.disabled=!keys.length;dates.value=keys.includes(saved)?saved:(keys[0]||'');
 renderHistoryGraph();
}
function dailyHistorySummary(actual,estimates,ranges,hasPlan){
 if(!actual)return null;
 const size=actual.day_minutes||1440;
 const measured=Array(size).fill('0');
 const apply=(target,segments,onlyUnknown=false)=>{
  for(const [a,b,m] of segments){
   if(!Number.isInteger(a)||!Number.isInteger(b)||a<0||b>size||a>=b||!['1','2','3'].includes(m))continue;
   for(let i=a;i<b;i++)if(!onlyUnknown||target[i]==='0')target[i]=m;
  }
 };
 apply(measured,actual.segments||[]);
 const displayed=estimates.length?measured.slice():measured;
 apply(displayed,estimates,true);
 const count=(arr,m)=>arr.reduce((n,v)=>n+(v===m?1:0),0);
 const result={on:count(displayed,'1'),off:count(displayed,'2'),generator:count(displayed,'3'),unknown:count(displayed,'0'),
  observedOn:count(measured,'1'),observedOff:count(measured,'2')};
 result.estimatedOn=result.on-result.observedOn;result.estimatedOff=result.off-result.observedOff;
 result.estimated=result.estimatedOn+result.estimatedOff;
 let previous=null,starts=0;
 for(const m of measured){
  if(m==='3'){previous=null;continue;}
  if(m!=='1'&&m!=='2')continue;
  // Different observed states prove at least one transition even if its exact time is missing.
  if(previous==='1'&&m==='2')starts++;
  previous=m;
 }
 result.starts=Math.max(starts,Number.isInteger(actual.off_starts)?actual.off_starts:0);
 const agreement=arr=>{
  if(!hasPlan||size!==1440)return null;
  let known=0,matched=0;
  for(let i=0;i<size;i++){
   if(arr[i]!=='1'&&arr[i]!=='2')continue;
   known++;
   if(ranges.some(([a,b])=>a<=i&&i<b)===(arr[i]==='2'))matched++;
  }
  return known?Math.round(matched*1000/known)/10:null;
 };
 result.agreement=agreement(displayed);result.observedAgreement=displayed===measured?result.agreement:agreement(measured);
 return result;
}
function outageExcess(summary,plan,ranges,size){
 if(size!==1440||!summary||plan?.status!=='normal'||!Array.isArray(plan.outages))return '';
 let end=0,total=0;
 for(const [a,b] of ranges){
  if(!Number.isInteger(a)||!Number.isInteger(b)||a<end||b<=a||b>1440)return '';
  total+=b-a;end=b;
 }
 if(plan.total_minutes!=null&&plan.total_minutes!==total)return '';
 const excess=Math.round((summary.observedOff-total)/15)*15;
 if(summary.observedOff-total<10||excess<=0)return '';
 const partial=summary.observedOn+summary.observedOff!==size;
 return 'За даними EcoFlow, відключення перевищили графік '+(partial?'щонайменше ':'')+'на '+seasonMinutes(excess)+'.';
}
function historyQuarters(segments){
 return segments.map(([a,b,m])=>[Math.round(a/15)*15,Math.round(b/15)*15,m]).filter(([a,b])=>b>a);
}
function renderHistoryGraph(){
 const host=$('historyGraph'),key=$('historyLocation').value,iso=$('historyDate').value;
 const row=dailyHistoryReport?.[key]?.[iso];
 if(!row){host.innerHTML='<p class="muted">За цією локацією архівних даних поки немає.</p>';return}
 const plan=row.plan,raw=row.actual,changes=row.changes;
 const actual=raw?{...raw,segments:historyQuarters(raw.segments||[])}:null;
 const ranges=(plan?.outages||[]).map(([a,b])=>[minute(a),minute(b)]);
 const size=actual?.day_minutes||1440;
 const clock=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
 const segment=(a,b,mode,total)=>{
  if(!Number.isFinite(a)||!Number.isFinite(b)||a<0||b<=a||b>total||!['1','2','3'].includes(String(mode)))return '';
  const label=clock(a)+' – '+clock(b)+' · '+seasonMinutes(b-a);
  return '<i class="h'+mode+'" style="left:'+a*100/total+'%;width:'+(b-a)*100/total+'%" title="'+esc(label)+'">'+((b-a)/total>=.11&&String(mode)==='2'?esc(outageDurationCompact(b-a)):'')+'</i>';
 };
 const planBar=plan?segment(0,1440,'1',1440)+ranges.map(([a,b])=>segment(a,b,'2',1440)).join(''):'';
 const homeEstimates=key==='home'&&size===1440?historyQuarters(homeHistoryEstimates(raw?.segments||[],1440,iso)):[];
 const summary=dailyHistorySummary(actual,homeEstimates,ranges,Boolean(plan));
 const excess=outageExcess(summary,plan,ranges,size);
 const estimatedMinutes=summary?.estimated||0;
 const actualBar=(actual?.segments||[]).map(([a,b,m])=>segment(a,b,m,size)).join('')+
 homeEstimates.map(([a,b,m])=>'<i class="home-history-estimate h'+m+'" style="left:'+a*100/size+'%;width:'+(b-a)*100/size+'%" title="Оцінка між однаковими вимірами: '+esc(clock(a)+' – '+clock(b))+'"></i>').join('');
 const metric=(label,v,cls='',detail='')=>'<div>'+esc(label)+'<b class="'+cls+'">'+esc(v)+'</b>'+(detail?'<small>'+esc(detail)+'</small>':'')+'</div>';
 const duration=n=>Number.isFinite(n)?seasonMinutes(n):'Немає даних';
 const estimateDetail=(observed,estimated)=>estimated?'Підтверджено '+duration(observed)+' · оцінено '+duration(estimated):'';
 const percent=n=>n===null||n===undefined?'Немає даних':seasonCount(n)+' %';
 const timeline=(name,bar)=>'<div class="daily-history-row"><strong>'+name+'</strong><div class="daily-history-bar" role="img" aria-label="'+name+' за добу">'+bar+'</div></div>';
 const planText=plan?(plan.status==='preliminary'?'Попередній графік':plan.origin==='historical_publications'?'Історичні публікації':'Підтверджений графік'):'План не збережено';
 const planList=plan?(plan.outages.length?plan.outages.map(p=>esc(p.join(' – '))).join(' · '):'Без планових відключень'):'Немає даних';
 const actualList=actual?[...(actual.segments||[]).map(r=>[...r,false]),...homeEstimates.map(r=>[...r,true])].sort((a,b)=>a[0]-b[0]).map(([a,b,m,estimated])=>'<p>'+esc(clock(a)+' – '+clock(b))+' · '+esc({'1':'Зі світлом','2':'Без світла','3':'Генератор'}[m]||'Невідомо')+(estimated?' (оцінка)':'')+'</p>').join(''):'<p>Немає даних</p>';
 host.innerHTML='<p class="muted">'+esc(planText)+'</p>'+timeline('План',planBar)+timeline('Факт',actualBar)+
 '<div class="daily-history-axis"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>'+
 (excess?'<p class="muted">'+esc(excess)+'</p>':'')+
 '<div class="actual-legend"><span><i class="actual-1"></i>Зі світлом</span><span><i class="actual-2"></i>Без світла</span><span><i class="actual-3"></i>Генератор</span><span><i class="actual-0"></i>Немає даних</span></div>'+
 '<div class="daily-history-metrics">'+metric('План: без світла',duration(plan?.total_minutes),'history-off')+
 metric(summary?.estimatedOff?'Без світла (з оцінкою)':'Факт: без світла',duration(summary?.off),'history-off',estimateDetail(summary?.observedOff,summary?.estimatedOff))+
 metric(summary?.estimatedOn?'Зі світлом (з оцінкою)':'Факт: зі світлом',duration(summary?.on),'history-on',estimateDetail(summary?.observedOn,summary?.estimatedOn))+
 metric('Генератор',duration(summary?.generator))+
 metric('Без даних',duration(summary?.unknown))+
 metric('Виявлені відключення',summary?String(summary.starts):'Немає даних','',summary&&(summary.unknown||summary.estimated)?'Мінімальна кількість за спостереженнями':'')+
 metric('Змін графіка',Array.isArray(changes)?String(changes.length):'Немає даних')+
 metric(estimatedMinutes?'Збіг із графіком (з оцінкою)':'Збіг із графіком',percent(summary?.agreement),'',estimatedMinutes?'Лише підтверджені: '+percent(summary?.observedAgreement):'')+'</div>'+
 (size!==1440?'<p class="muted">Доба зі зміною часу: факт показано за тривалістю доби, не за місцевим годинником; порівняння вимкнено.</p>':'')+
 (estimatedMinutes?'<p class="muted">Штрихування: оцінені інтервали. Включені до добового підсумку окремо від підтверджених станів, але не до підтвердженої сезонної статистики.</p>':'')+
 (key==='home'&&iso==='2026-12-08'?'<p class="muted">Інтервали підтверджені будинковим ботом. Автоматична телеметрія за цю добу перевіряється.</p>':key==='home'&&iso==='2026-12-11'?'<p class="muted">Відключення підтверджене будинковим ботом. При зависанні потужності стан оцінюється за динамікою заряду.</p>':'')+
 '<p class="muted">Факт визначено за EcoFlow, а не прямим вимірюванням напруги. Для Дому нові дані: червоний - розряджання PowerOcean, зелений - заряджання або підтримка. Збіг не враховує невідомі хвилини та генератор.</p>'+
 '<details><summary>Інтервали та джерела</summary><p><b>План:</b> '+planList+'</p>'+
 (plan?.sources?.length?'<p>Джерела: '+esc(plan.sources.join(', '))+'</p>':'')+
 (plan?.source_urls?.length?'<p>Історичні джерела: '+esc(plan.source_urls.join(', '))+'</p>':'')+
 '<p><b>Факт'+(size!==1440?' (час від початку доби)':'')+':</b></p>'+actualList+'</details>'+
 '<details><summary>Зміни графіка'+(Array.isArray(changes)?' · '+changes.length:'')+'</summary>'+
 (Array.isArray(changes)?(changes.length?changes.map(e=>'<p>'+esc(formatChecked(e.at))+' · '+esc(e.message)+'</p>').join(''):'<p>Змін не зафіксовано.</p>'):'<p>Історію змін не збережено.</p>')+'</details>';
}
$('historyLocation').addEventListener('change',updateHistoryDates);
$('historyDate').addEventListener('change',renderHistoryGraph);
function renderSeasonStats(report){
 const host=$('seasonContent');if(!host)return;
 renderDailyHistory(report);
 if(!report||!report.locations){host.textContent='Статистика поки недоступна';return}
 closeSeasonHelp();
 const cards=Object.keys(seasonLabels).map(key=>{
  const loc=report.locations[key],label=seasonLabels[key];
  if(!loc||!loc.recorded_days)return '<article class="season-location"><h3>'+label+'</h3><p class="season-days">Поки немає завершених днів із підтвердженим графіком</p></article>';
  const max=loc.longest||{},daily=loc.max_daily||{};
  const period=max.interval?' · '+esc(max.interval.join('–')):'';
  const heading=(title,id)=>'<div class="season-kpi-heading"><span>'+esc(title)+'</span>'+seasonHelpButton(id,title)+'</div>';
  const metric=(id,title,minutes,detail,total=false)=>'<div class="season-kpi level-'+(total?'total':seasonLevel(minutes))+'">'+heading(title,id)+'<strong>'+seasonMinutes(minutes)+'</strong><small>'+esc(detail)+'</small></div>';
  const countMetric=(id,title,count,detail,cls='neutral')=>'<div class="season-kpi level-'+cls+'">'+heading(title,id)+'<strong>'+seasonCount(count)+'</strong><small>'+esc(detail)+'</small></div>';
  const changeValue=loc.average_changes_per_tracked_day;
  const dayLabel=loc.recorded_days+' підтверджених днів із '+loc.elapsed_days+' у сезоні';
  const extras='<div class="season-extra-kpis"'+(seasonAllExpanded?'':' hidden')+'>'+
    countMetric('outageDays','Днів із відключеннями',loc.outage_days,'З '+loc.recorded_days+' підтверджених',loc.outage_days>0?'high':'low')+
    countMetric('zeroDays','Без планових відключень',loc.zero_outage_days,'За підтвердженими графіками','low')+
    countMetric('changesAverage','Змін графіка на день',changeValue,'За '+loc.tracked_change_days+' днями спостереження',changeValue===null?'neutral':changeValue===0?'low':changeValue<2?'medium':'high')+
    countMetric('changesTotal','Усього виявлено змін',loc.total_detected_changes,'Днів зі змінами: '+loc.days_with_changes,loc.total_detected_changes>0?'medium':'neutral')+
    countMetric('maxChanges','Найбільше змін за день',loc.max_changes?.count??null,seasonDate(loc.max_changes?.date),'neutral')+
    countMetric('intervals','Інтервалів відключення',loc.scheduled_intervals,'За збереженими графіками','neutral')+
    metric('avgInterval','Середня довжина інтервалу',loc.average_interval_minutes,'За всіма інтервалами')+
    countMetric('daysSince','Днів від першого запису',loc.days_since_first_recorded_outage,
        loc.first_recorded_outage?'Перший підтверджений: '+seasonDate(loc.first_recorded_outage):'Немає даних','neutral')+
    '</div>';
  return '<article class="season-location"><h3>'+label+'</h3><p class="season-days">'+dayLabel+' '+seasonHelpButton('coverage','Підтверджені дні')+'</p><div class="season-kpis">'+
   metric('longest','Найдовше безперервно',max.minutes,seasonDate(max.date)+period)+
   metric('maxDaily','Найбільше за день',daily.minutes,seasonDate(daily.date))+
   metric('dailyAverage','Середнє за день',loc.average_minutes,'За підтвердженими днями')+
   metric('total','Разом без світла',loc.total_minutes,'За підтвердженими графіками',true)+
   '</div>'+extras+'</article>';
 }).join('');
 const seasonName=String(report.season||'').replace(/^20(\d{2}\/\d{2})$/,'$1');
 host.innerHTML='<div class="season-topbar"><div class="season-topbar-left"><h2>Сезон '+esc(seasonName)+'</h2>'+
  seasonHelpButton('method','Методика підрахунку')+'</div>'+
  '<button id="seasonAllMetrics" class="season-all-toggle" type="button" aria-expanded="'+String(seasonAllExpanded)+'">'+
  (seasonAllExpanded?'Менше показників':'Більше показників')+' <span class="season-all-arrow" aria-hidden="true"></span></button></div>'+
  '<div class="season-legend" aria-label="Кольори добової тривалості"><span class="low"><i></i>до 4 год</span><span class="medium"><i></i>понад 4 до 8 год</span><span class="high"><i></i>понад 8 год</span></div>'+
  '<div class="season-grid">'+cards+'</div>'+actualStatsMarkup(report);
}
function closeSeasonHelp(restoreFocus=false){
 const pop=$('seasonHelpPopover');
 if(!pop)return;
 pop.hidden=true;
 if(seasonHelpTrigger){seasonHelpTrigger.setAttribute('aria-expanded','false');if(restoreFocus&&seasonHelpTrigger.isConnected)seasonHelpTrigger.focus();}
 seasonHelpTrigger=null;
}
function showSeasonHelp(trigger){
 const pop=$('seasonHelpPopover'),text=seasonHelpDescriptions[trigger.dataset.seasonHelp];
 if(!pop||!text)return;
 if(seasonHelpTrigger===trigger&&!pop.hidden){closeSeasonHelp();return}
 closeSeasonHelp();
 pop.textContent=text;
 pop.hidden=false;seasonHelpTrigger=trigger;
 trigger.setAttribute('aria-expanded','true');
 const box=trigger.getBoundingClientRect(),width=Math.min(330,window.innerWidth-24);
 pop.style.width=width+'px';
 pop.style.left=Math.max(12,Math.min(box.left-70,window.innerWidth-width-12))+'px';
 const height=pop.getBoundingClientRect().height;
 const top=box.bottom+8+height<=window.innerHeight-10?box.bottom+8:Math.max(10,box.top-height-8);
 pop.style.top=top+'px';
}
$('seasonPanel').addEventListener('pointerover',event=>{const t=event.target.closest('[data-season-help]');if(event.pointerType==='mouse'&&t&&t!==seasonHelpTrigger)showSeasonHelp(t);});
$('seasonPanel').addEventListener('pointerout',event=>{const t=event.target.closest('[data-season-help]');if(event.pointerType==='mouse'&&t&&t===seasonHelpTrigger&&!t.contains(event.relatedTarget))closeSeasonHelp();});
$('seasonPanel').addEventListener('focusin',event=>{const t=event.target.closest('[data-season-help]');if(t&&t!==seasonHelpTrigger)showSeasonHelp(t);});
$('seasonPanel').addEventListener('click',event=>{
 const show=event.target.closest('[data-season-help]');
 if(show){event.preventDefault();showSeasonHelp(show);return}
 if(event.target.closest('#seasonAllMetrics')){
  seasonAllExpanded=!seasonAllExpanded;
  const button=$('seasonAllMetrics');
  button.setAttribute('aria-expanded',String(seasonAllExpanded));
  button.innerHTML=(seasonAllExpanded?'Менше показників':'Більше показників')+
   ' <span class="season-all-arrow" aria-hidden="true"></span>';
  document.querySelectorAll('#seasonContent .season-extra-kpis').forEach(el=>el.hidden=!seasonAllExpanded);
  closeSeasonHelp();
 }
});
document.addEventListener('click',e=>{
 if(seasonHelpTrigger&&!e.target.closest('[data-season-help]')&&!e.target.closest('#seasonHelpPopover'))closeSeasonHelp();
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&seasonHelpTrigger)closeSeasonHelp(true)});
window.addEventListener('scroll',()=>{if(seasonHelpTrigger)closeSeasonHelp()},true);
window.addEventListener('resize',()=>{if(seasonHelpTrigger)closeSeasonHelp()});
function generatorPeriods(live,archive,until){
 const ranges=[];
 for(const [iso,row] of Object.entries(archive??{})){
  const midnight=actualKyivMidnight(iso);
  for(const [a,b,mode] of row.actual?.segments??[])if(mode==='3')ranges.push([midnight+a*60000,midnight+b*60000]);
 }
 for(const [iso,line] of Object.entries(live?.locations?.dacha?.days??{})){
  const base=Date.parse(iso+'T00:00Z');
  for(const m of line.matchAll(/3+/g))ranges.push([base+m.index*60000,base+(m.index+m[0].length)*60000]);
 }
 if(Number.isFinite(live?.generatorSince))ranges.push([Math.floor(live.generatorSince/60000)*60000,until]);
 const merged=[];
 for(const [start,end] of ranges.sort((x,y)=>x[0]-y[0])){
  const last=merged.at(-1),stop=Math.min(end,until);
  if(!(stop>start))continue;
  if(last&&start<=last[1])last[1]=Math.max(last[1],stop);
  else merged.push([start,stop]);
 }
 return merged.reverse();
}
function generatorEstimate(minutes,rate,price){
 if(!(rate>=0.1&&rate<=20))return '';
 const litres=minutes*rate/60;
 const fuel=litres.toLocaleString('uk-UA',{maximumFractionDigits:2});
 return ' · ≈ '+fuel+' л'+(price>=1&&price<=1000?' · ≈ '+Math.round(litres*price)+' ₴':'');
}
function renderGeneratorLog(){
 const target=$('generatorLog'),recent=$('generatorRecent');
 if(!target||!recent||$('eco-tab-generator')?.hidden)return;
 const live=window.NasheSvitloEcoFlowLive?.actual?.();
 const until=Math.floor(Date.now()/60000)*60000;
 const periods=generatorPeriods(live,seasonResponse?.history?.dacha,until);
 const rate=Number($('generatorFuel')?.value),price=Number($('generatorPrice')?.value);
 const date=new Intl.DateTimeFormat('uk-UA',{day:'2-digit',month:'2-digit',year:'2-digit',timeZone:'Europe/Kyiv'});
 const summary=m=>[m>=60?Math.floor(m/60)+' год':'',m%60||!m?m%60+' хв':''].filter(Boolean).join(' ')+generatorEstimate(m,rate,price);
 const active=([a,b])=>Number.isFinite(live?.generatorSince)&&live.generatorSince>=a&&live.generatorSince<b&&b===until;
 const interval=([a,b])=>date.format(a)+' · '+actualTimeFormat.format(a)+'–'+(active([a,b])?'Працює':
  (date.format(b)===date.format(a)?'':date.format(b)+' ')+actualTimeFormat.format(b));
 const card=([a,b])=>'<div><b>'+(active([a,b])?'Поточний запуск':'Останній запуск')+'</b><span>'+interval([a,b])+'</span><strong>'+summary((b-a)/60000)+'</strong></div>';
 const html=periods.slice(0,periods.length&&active(periods[0])?2:1).map(card).join('');
 recent.hidden=!html;
 if(recent.innerHTML!==html)recent.innerHTML=html;
 if(!$('generatorRecords')?.open)return;
 const total=periods.reduce((sum,[a,b])=>sum+(b-a)/60000,0);
 target.innerHTML=(seasonResponse?'':'<p>Архів ще не завантажено</p>')+
  (periods.length?'<strong>Разом за історію · '+summary(total)+'</strong>':'')+
  periods.map(([a,b])=>'<p>'+interval([a,b])+'<br><b>'+summary((b-a)/60000)+'</b></p>').join('');
}
// The deferred EcoFlow script changes visibility on the button itself.
document.addEventListener('click',event=>{
 if(!event.target.closest?.('#eco-select-generator')||$('eco-tab-generator')?.hidden)return;
 renderGeneratorLog();
 if(!seasonResponse)refreshSeasonStats().then(renderGeneratorLog);
});
$('generatorRecords')?.addEventListener('toggle',async()=>{
 if(!$('generatorRecords').open)return;
 renderGeneratorLog();
 await refreshSeasonStats();
 renderGeneratorLog();
});
for(const id of ['generatorFuel','generatorPrice']){
 const field=$(id);
 if(!field)continue;
 try{const stored=localStorage.getItem(id);if(stored)field.value=stored;}catch{}
 field.addEventListener('input',()=>{
  if(field.validity?.valid)try{localStorage.setItem(id,field.value);}catch{}
  renderGeneratorLog();
 });
}

let seasonLoading=false;
let seasonTag=null;
async function refreshSeasonStats(){
 if(seasonLoading)return;
 seasonLoading=true;
 const controller=typeof AbortController==='function'?new AbortController():null;
 const timeout=controller?setTimeout(()=>controller.abort(),12000):null;
 try{
  const headers=seasonResponse&&seasonTag?{'If-None-Match':seasonTag}:{};
  const response=await fetch('./season.json?t='+Date.now(),{cache:'no-store',headers,signal:controller?.signal});
  if(response.status===304&&seasonTag&&seasonResponse){
   renderSeasonStats(seasonResponse);
   return;
  }
  if(!response.ok)throw Error(response.status);
  const payload=await response.json();
  renderSeasonStats(payload);
  seasonResponse=payload;
  seasonTag=response.headers?.get?.('ETag')||null;
 }catch(e){
  if(!seasonResponse)$('seasonContent').textContent='Статистику не вдалося отримати. Спробуйте ще раз.';
 }finally{
  if(controller)clearTimeout(timeout);
  seasonLoading=false;
 }
}
function closeViewMenu(focus=false){
 $('viewMenu').hidden=true;
 $('viewMenuToggle').setAttribute('aria-expanded','false');
 if(focus)$('viewMenuToggle').focus();
}
function switchSiteView(next){
 closeSeasonHelp();
 const stats=next==='statistics';
 $('dayTabs').classList.toggle('statistics-view',stats);
 document.querySelectorAll('[data-tab]').forEach(b=>{b.hidden=stats});
 $('scheduleLayout').hidden=stats;
 $('ecoflow').hidden=stats;
 $('seasonPanel').hidden=!stats;
 $('viewMenuLabel').textContent=stats?'Статистика':'Графік';
 document.querySelectorAll('[data-site-view]').forEach(b=>b.setAttribute('aria-checked',String(b.dataset.siteView===next)));
 closeViewMenu();
 remember('nashe-svitlo-active-view',stats?'statistics':'schedule');
 if(stats)refreshSeasonStats();
}
$('viewMenuToggle').addEventListener('click',()=>{
 const menu=$('viewMenu'),open=menu.hidden;
 menu.hidden=!open;
 $('viewMenuToggle').setAttribute('aria-expanded',String(open));
 if(open)menu.querySelector('[aria-checked="true"]')?.focus();
});
document.querySelectorAll('[data-site-view]').forEach(b=>b.addEventListener('click',()=>{
 switchSiteView(b.dataset.siteView);
 $('viewMenuToggle').focus();
}));
document.addEventListener('click',e=>{if(!e.target.closest('.view-switch'))closeViewMenu()});
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&!$('viewMenu').hidden)closeViewMenu(true);
 if(!$('viewMenu').hidden&&['ArrowDown','ArrowUp'].includes(e.key)&&e.target.matches('[data-site-view]')){
  e.preventDefault();const options=[...document.querySelectorAll('[data-site-view]')];
  options[(options.indexOf(e.target)+(e.key==='ArrowDown'?1:options.length-1))%options.length].focus();
 }
});
$('locationButton').onclick=()=>{const menu=$('locationMenu');menu.hidden=!menu.hidden;const expanded=!menu.hidden;$('locationButton').setAttribute('aria-expanded',String(expanded));document.querySelector('main > header')?.classList.toggle('location-menu-expanded',expanded);if(expanded)closeViewMenu();if(expanded)(menu.querySelector('.selected')||menu.querySelector('[data-location]'))?.focus()};document.querySelectorAll('[data-location]').forEach(b=>b.onclick=()=>{selectLocation(b.dataset.location);$('locationButton').focus()});document.addEventListener('click',e=>{if(!e.target.closest('.location-shell'))closeLocationMenu()});document.addEventListener('keydown',e=>{
 const menu=$('locationMenu');if(menu.hidden)return;
 if(e.key==='Escape'){closeLocationMenu(true);return}
 if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)&&e.target.matches('[data-location]')){
  e.preventDefault();const options=[...menu.querySelectorAll('[data-location]')],index=options.indexOf(e.target);
  options[e.key==='Home'?0:e.key==='End'?options.length-1:(index+(e.key==='ArrowDown'?1:options.length-1))%options.length]?.focus();
 }
});const restored=remembered('dubechnya-selected-location');if(['dacha','home','solovky','naumenky'].includes(restored))locationId=restored;document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;if(tab==='tomorrow')markTomorrowSeen();paint();events()});dayShown=now().iso;if(remembered('nashe-svitlo-active-view')==='statistics'){switchSiteView('statistics');window.svitloOpening?.update('skip')}tick();reload();installPullToRefresh();installDailyCounterTooltip();installMetricInfoTooltip();setInterval(tick,1000);setInterval(reload,15000);reloadEmergency();setInterval(reloadEmergency,60000);window.addEventListener('resize',()=>{updateBoundaryLanes(now())});
let lastDashboardWake=-Infinity;
window.addEventListener('focus',()=>{
 if(document.visibilityState==='visible'&&Date.now()-lastDashboardWake>15000)refreshDashboard();
});
function refreshDashboard(){
 lastDashboardWake=Date.now();
 lastMovedMinute=null;
 tick();
 reload();
 reloadEmergency();
}
document.addEventListener('visibilitychange',()=>{
 if(document.visibilityState==='visible')refreshDashboard();
 else remember('dubechnya-selected-location',locationId);
});
window.addEventListener('pageshow',event=>{
 if(event.persisted&&document.visibilityState==='visible')refreshDashboard();
});
window.addEventListener('pagehide',()=>remember('dubechnya-selected-location',locationId));if('serviceWorker' in navigator){navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(e=>console.warn('Offline shell unavailable',e))}})();