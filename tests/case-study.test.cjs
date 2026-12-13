const {test} = require('node:test');
const assert = require('node:assert/strict');
const {compare, describe} = require('../site/case-study/story.js');

test('full coverage compares one day of synthetic readings', ()=>{
  const r = compare('complete');
  assert.equal(r.planned.filter(x=>x===2).length,480);
  assert.equal(r.known,1440);
  assert.equal(r.matched,1394);
  assert.equal(r.agreement,96.8);
  assert.equal(describe(r.off),'7h 14m');
});

test('the missing interval is excluded from both the numerator and denominator', ()=>{
  const r = compare('gap');
  assert.equal(r.known,1407);
  assert.equal(r.matched,1361);
  assert.equal(r.actual[759],1);
  assert.equal(r.actual[793],1);
  assert.ok(r.actual.slice(760,793).every(x=>x===0));
  assert.equal(r.agreement,96.7);
});

test('loss of every signal does not imply an all-day outage or perfect agreement', ()=>{
  const r = compare('offline');
  assert.equal(r.off,null);
  assert.equal(r.agreement,null);
  assert.equal(r.known,0);
  assert.equal(describe(r.off),'N/A');
  assert.equal(describe(1440-r.known),'24h');
});
