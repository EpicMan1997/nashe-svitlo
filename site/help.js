
(function(){
 const pop=document.getElementById('siteHelpPopover'),selector='[data-site-help],[data-site-help-source]';
 let active=null,pinned=false,rendered='';
 const find=e=>e.target?.closest?.(selector);
 function content(t){const source=t.dataset.siteHelpSource?document.getElementById(t.dataset.siteHelpSource):null;return {text:source?.textContent||t.dataset.siteHelp||'',rows:source?.dataset.helpRows||''};}
 function paint(t){
   const data=content(t),signature=JSON.stringify(data);
   if(signature===rendered)return;
   rendered=signature;pop.textContent='';
   let rows=null;try{rows=JSON.parse(data.rows);}catch(_){}
   pop.classList.toggle('site-help-structured',Array.isArray(rows)&&rows.length>0);
   pop.classList.toggle('site-help-actual',t.dataset.siteHelpSource==='actualInfoDetail');
   if(!Array.isArray(rows)||!rows.length){pop.textContent=data.text;return;}
   for(let i=0;i<rows.length;i++){
     const [label,value]=rows[i],row=document.createElement('div');
     row.className='site-help-row'+(i===0?' site-help-heading':label==='Наступний збір MQTT'?' site-help-section':'');
     const name=document.createElement('span'),detail=document.createElement('span');
     if(t.dataset.siteHelpSource==='actualInfoDetail'&&['Оцінка','Шкала'].includes(label))row.classList.add('site-help-note');
     name.textContent=label;detail.textContent=value;row.append(name,detail);pop.append(row);
   }
 }
 function close(){if(active){active.setAttribute('aria-expanded','false');active.removeAttribute('aria-describedby');}active=null;pinned=false;rendered='';pop.hidden=true;}
 function position(){if(!active)return;const r=active.getBoundingClientRect(),w=Math.min(active.dataset.siteHelpSource==='actualInfoDetail'?460:330,window.innerWidth-24);pop.style.width=w+'px';pop.style.left=Math.max(12,Math.min(r.left+r.width/2-w/2,window.innerWidth-w-12))+'px';const height=pop.getBoundingClientRect().height;pop.style.top=Math.max(10,r.bottom+8+height<=window.innerHeight-10?r.bottom+8:r.top-height-8)+'px';}
 function show(t,lock=false){if(!content(t).text)return;
   const inspector=document.getElementById('inspector');
   if(inspector)inspector.hidden=true;
   if(active!==t)close();active=t;pinned=lock;paint(t);pop.hidden=false;t.setAttribute('aria-expanded','true');t.setAttribute('aria-describedby',pop.id);position();}
 document.addEventListener('pointerover',e=>{const t=find(e);if(t&&e.pointerType==='mouse'&&!pinned&&t!==active)show(t);});
 document.addEventListener('pointerout',e=>{const t=find(e);if(t&&t===active&&!pinned&&e.pointerType==='mouse'&&(!e.relatedTarget||!t.contains(e.relatedTarget)))close();});
 document.addEventListener('focusin',e=>{const t=find(e);if(t&&!pinned)show(t);});
 document.addEventListener('focusout',e=>{if(find(e)===active&&!pinned)close();});
 document.addEventListener('click',e=>{const t=find(e);if(t){e.preventDefault();e.stopPropagation();if(t===active&&pinned)close();else show(t,true);}else close();},true);
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&active)close();});
 window.addEventListener('resize',close);window.addEventListener('scroll',e=>{if(!pop.contains(e.target))close();},true);
 new MutationObserver(()=>{if(active&&!active.isConnected)close();else if(active&&active.dataset.siteHelpSource&&rendered!==JSON.stringify(content(active))){paint(active);position();}}).observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['data-help-rows']});
})();
