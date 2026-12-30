const test=require('node:test'),assert=require('node:assert/strict');
test('Dacha reference is bounded in Kyiv time and never changes raw or generator minutes',async()=>{
 const {publicActual}=await import('../cloudflare/ecoflow/actual.mjs');
 const a='2026-12-29',b='2026-12-30';
 const days={[a]:'1'.repeat(1440),[b]:'0345'+'0'.repeat(139)+'1'.repeat(71)+'0'.repeat(55)+'1'.repeat(27)+'0'.repeat(1144)};
 const raw={locations:{dacha:{days}}};
 const project=(time,n)=>publicActual(raw,Date.parse(b+'T'+time+'Z'),n).locations.dacha.days;
 for(const n of [3,8]){
  const r=project('08:00',n);
  assert.equal(r[a],'1'.repeat(1320)+'5'.repeat(120));
  assert.equal(r[b],'5345'+'5'.repeat(77)+'4'+days[b].slice(82,297)+'5'.repeat(100)+'0'.repeat(1043));
  assert.equal(project('01:23',n)[b].slice(81,84),'400');
 }
 assert.equal(days[b][82],'0');
 assert.equal(days[a][1320],'1');
});
