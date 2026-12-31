const test=require('node:test'),assert=require('node:assert/strict');
test('Dacha router counts independent cycles only and expires the estimate',async()=>{
 const {routerWindow,routerDirection}=await import('../cloudflare/ecoflow/readings.mjs');
 const start=Date.now()-900000,key='dacha:d2';
 const iso=s=>new Date(start+s*1000).toISOString();
 const add=(prev,t,soc,stamp=t)=>routerWindow(prev,{devices:{},mqttCollectionAt:iso(t),lastKnown:{[key]:{updatedAt:iso(stamp),socPercent:soc}}},start+t*1000);
 const mode=(rows,t)=>routerDirection(rows,start+t*1000);
 const one=add([],0,80),two=add(one,120,80),three=add(two,240,80);
 assert.equal(mode(two,120),null);
 assert.equal(mode(three,240),'holding');
 assert.equal(mode(add(two,240,79),240),'discharging');
 assert.equal(mode(add(one,120,81),120),'charging');
 assert.equal(mode(add(two,240,80,120),240),null);
 assert.equal(mode(add(two,120,81,120),120),null);
 assert.equal(mode(add(two,361,80),361),null);
 assert.equal(mode(three,481),null);
 assert.equal(mode(add(two,240,80,250),240),null);
});
