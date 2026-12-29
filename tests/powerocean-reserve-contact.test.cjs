const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15';
const at = seconds => Date.parse(day + 'T00:00Z') + seconds * 1000;
const iso = seconds => new Date(at(seconds)).toISOString();
const threshold = (socPercent, power = 0) => ({
  updatedAt: iso(power), socUpdatedAt: iso(0), socPercent, discharging: true
});

async function gateway(t, percent) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
  let now, state;
  t.mock.method(Date, 'now', () => now);
  async function observe(seconds, row, last = threshold(percent)) {
    now = at(seconds);
    const devices = { 'dacha:dp3': { updatedAt: iso(seconds), socPercent: 55, inputW: 40, outputW: 0 } };
    if (row) devices[key] = row;
    const privateFrame = { emittedAt: iso(seconds), devices, lastKnown: last ? { [key]: last } : {} };
    const frame = mergeSources(privateFrame, null, now);
    const cachedPowerOcean = retainPowerOcean(state, privateFrame, now);
    if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
    state = { privateFrame, frame, cachedPowerOcean };
    const gate = new TelemetryGate({ storage }, {});
    await gate.observeActual(state);
    return publicActual(await gate.history(), now, 9).locations.home;
  }
  // An outage just before UTC midnight is a prerequisite for the reserve rule.
  await observe(-55, { updatedAt: iso(-65), batteryW: -120, gridW: 0, homeW: 120, solarW: 0 }, null);
  return observe;
}

for (const percent of [10, 1]) {
  test(`newer PowerOcean watts prevent a false stop at ${percent}% after a missing packet`, async t => {
    const observe = await gateway(t, percent);
    await observe(20, { ...threshold(percent, 20), batteryW: -140 });
    const power = { updatedAt: iso(290), batteryW: -150 };
    await observe(295, power);
    await observe(299, power);
    const missing = await observe(300);
    assert.equal(missing.coverageAt, at(290));
    assert.equal(missing.emptySince, undefined);
    const later = await observe(720, null, threshold(percent, 715));
    assert.equal(later.coverageAt, at(290));
    assert.equal(later.days[day].slice(0, 12), '200020000000');
    assert.equal(later.emptySince, undefined);
  });

  test(`late partial power in history vetoes silence at ${percent}% without live watts`, async t => {
    const observe = await gateway(t, percent);
    await observe(0, { ...threshold(percent), socOnly: true });
    const partial = { updatedAt: iso(290), homeW: 100 };
    const home = await observe(600, partial);
    assert.equal(home.coverageAt, at(290));
    assert.equal(home.emptySince, undefined);
    assert.doesNotMatch(home.days[day] ?? '', /[12]/);
    assert.deepEqual(await observe(610, partial), home);
  });

  test(`silence at ${percent}% starts after both clocks of the final paired observation`, async t => {
    const observe = await gateway(t, percent);
    await observe(20, { ...threshold(percent, 20), batteryW: -140 });
    const early = await observe(319.999);
    assert.equal(early.coverageAt, at(20));
    assert.equal(early.emptySince, undefined);
    const stopped = await observe(320);
    assert.equal(stopped.emptySince, at(0));
    assert.equal(stopped.coverageAt, at(20));
    assert.equal(stopped.days[day].slice(0, 6), '222220');
  });
}

test('delayed idle power cannot start reserve after more recent discharge without SOC', async t => {
  const observe = await gateway(t, 10);
  await observe(140, { updatedAt: iso(135), batteryW: -150 }, null);
  const idle = { ...threshold(10, 15), gridW: 0, batteryW: 0, solarW: 0 };
  for (const seconds of [150, 225]) {
    const home = await observe(seconds, idle);
    assert.equal(home.coverageAt, at(135));
    assert.equal(home.emptySince, undefined);
  }
  assert.equal((await observe(720)).days[day].slice(0, 12), '002000000000');
});

test('power between the two clocks of a delayed idle packet takes precedence across UTC midnight', async t => {
  const observe = await gateway(t, 10);
  await observe(5, { updatedAt: iso(-5), batteryW: -100 }, null);
  const idle = { ...threshold(10, -15), batteryW: 0, gridW: 0, solarW: 0 };
  const home = await observe(20, idle);
  assert.equal(home.coverageAt, at(0));
  assert.equal(home.emptySince, undefined);
});

test('proximity alone cannot pair later watts with an independent 10% charge', async t => {
  const observe = await gateway(t, 10);
  await observe(0, { ...threshold(10), socOnly: true });
  await observe(20, { updatedAt: iso(20), batteryW: -140 });
  const home = await observe(320);
  assert.equal(home.coverageAt, at(20));
  assert.equal(home.emptySince, undefined);
});

test('a later paired watt clock never extends the 15 minute limit on the reserve SOC', async t => {
  const observe = await gateway(t, 10);
  await observe(30, { ...threshold(10, 30), batteryW: -140 });
  const home = await observe(900.001);
  assert.equal(home.coverageAt, at(30));
  assert.equal(home.emptySince, undefined);
});

test('repeated SOC envelopes and invalid power never extend the reserve silence clock', async t => {
  const observe = await gateway(t, 10);
  await observe(0, { ...threshold(10), socOnly: true });
  for (const patch of [{ retained: true }, { estimated: true }, { batteryW: -30001 }, { updatedAt: iso(301) }]) {
    const home = await observe(299, { updatedAt: iso(290), batteryW: -100, ...patch }, threshold(10, 290));
    assert.equal(home.coverageAt, at(0));
    assert.equal(home.emptySince, undefined);
  }
  const stopped = await observe(300, null, threshold(10, 290));
  assert.equal(stopped.coverageAt, at(0));
  assert.equal(stopped.emptySince, at(0));
});
