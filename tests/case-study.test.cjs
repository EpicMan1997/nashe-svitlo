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

test('one plan shows the household impact of three return times', () => {
  const late = compare('complete', 'late');
  const onTime = compare('complete', 'scheduled');
  const early = compare('complete', 'early');
  assert.deepEqual(late.planned, onTime.planned);
  assert.deepEqual(late.planned, early.planned);
  assert.equal(late.plannedOn, 16 * 60);
  assert.equal(late.observedOn, 14 * 60);
  assert.equal(late.returnAt, 22 * 60);
  assert.equal(late.agreement, 91.7);
  assert.equal(onTime.returnAt, 20 * 60);
  assert.equal(onTime.agreement, 100);
  assert.equal(early.returnAt, 19 * 60 + 45);
});

test('partial coverage cannot establish full-day uptime or invent a return time', () => {
  for (const timing of ['late','scheduled','early']) {
    const gap = compare('gap', timing);
    assert.equal(gap.observedOn, null);
    assert.equal(gap.returnAt, compare('complete', timing).returnAt);
    const absent = compare('offline', timing);
    assert.equal(absent.observedOn, null);
    assert.equal(absent.returnAt, null);
    assert.equal(absent.agreement, null);
  }
});
