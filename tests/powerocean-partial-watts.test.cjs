const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15';
const minute = 60000;
const at = m => Date.parse(day + 'T00:00:00Z') + m * minute;
const iso = t => new Date(t).toISOString();
const full = m => [at(m), 0, 180, 0, -180, null];
const partial = m => [at(m), null, null, null, -180, null];

test('a late battery-only repeat cannot turn frozen PowerOcean watts into an outage', async t => {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, v) };
  const gate = new TelemetryGate({ storage }, {});
  let now, state;
  t.mock.method(Date, 'now', () => now);
  const history = async () => publicActual(await gate.history(), now, 9).locations.home;
  async function observe(time, raw) {
    now = time;
    const privateFrame = { emittedAt: iso(now), devices: raw ? { [key]: raw } : {} };
    const frame = mergeSources(privateFrame, null, now);
    state = { privateFrame, frame, cachedPowerOcean: retainPowerOcean(state, privateFrame, now) };
    await gate.observeActual(state);
  }
  for (let m = 0; m <= 12; m += 2) {
    await observe(at(m), { updatedAt: iso(at(m)), gridW: 0, homeW: 180, solarW: 0, batteryW: -180 });
  }
  await observe(at(13));
  const before = await history();
  assert.equal(before.days[day].slice(0, 13), '0'.repeat(13));
  assert.equal(before.coverage[day].slice(0, 12), '1'.repeat(12));

  const late = { updatedAt: iso(at(7)), batteryW: -180,
    socObservation: { updatedAt: iso(at(7) - 1000), socPercent: 74 } };
  await observe(at(22), { ...late, retained: true });
  await observe(at(22), { ...late, updatedAt: iso(at(7) - 1) });
  assert.equal(db.get('po-raw-v1:' + day).length, 7);
  await observe(at(22), late);
  assert.equal(state.frame.devices[key], undefined);
  const rows = db.get('po-raw-v1:' + day);
  assert.deepEqual(rows[4], partial(7));
  assert.equal(rows.length, 8);
  assert.deepEqual(await history(), before);
  await observe(at(22), late);
  assert.deepEqual(await history(), before);
  assert.deepEqual(db.get('po-raw-v1:' + day), rows);
});

test('missing watts do not split a frozen series or create switches against independent SOC', async () => {
  const { emptyActual, replayPowerOcean, classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = Array.from({ length: 14 }, (_, i) => [...full(2 * i).slice(0, 5), 60 + i, at(2 * i) + 15000]);
  const now = at(28);
  const prior = replayPowerOcean(emptyActual(), rows, now);
  assert.equal(prior.locations.home.days[day].slice(0, 27), '1'.repeat(27));
  for (const missing of [[6], [4, 9], [1, 3, 5, 7, 9, 11, 13]]) {
    const samples = rows.map((r, i) => missing.includes(i) ? [...r.slice(0, 3), null, ...r.slice(4)] : r);
    const readings = classifyPowerOceanSamples(samples, now);
    assert.ok(readings.every(r => r.frozen && r.mode === '1' && r.watts === null));
    assert.equal(replayPowerOcean(prior, samples, now), prior);
  }
});

test('only complete repeats count toward the PowerOcean freeze interval across UTC midnight', async () => {
  const { classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const classify = rows => classifyPowerOceanSamples(rows, at(30));
  const rows = [full(-4), partial(-2), full(0), partial(2), full(4)];
  assert.ok(classify(rows).every(r => r.frozen && r.mode === '0'));
  for (const samples of [
    [full(-4), partial(0), full(4)],
    [...rows.slice(0, -1), [at(4) - 1, ...full(4).slice(1)]],
    [full(-4), full(0), partial(8), [at(15) + 1, ...full(15).slice(1)]],
    [full(-4), full(0), [at(2), null, null, null, -181, null], full(4)]
  ]) assert.ok(classify(samples).every(r => !r.frozen));
  const end = classify([...rows, partial(6), [at(8), null, null, null, -181, null]]);
  assert.equal(end.at(-2).mode, '0');
  assert.equal(end.at(-1).frozen, false);
  assert.equal(end.at(-1).mode, '2');
});

test('a fresh partial PowerOcean packet cannot revive frozen grid import in the snapshot', async t => {
  const { TelemetryGate, mergeSources } = await import('../cloudflare/ecoflow/worker.mjs');
  const db = new Map([['po-raw-v1:' + day, [0, 4, 8].map(m => [at(m), 360, 180, 0, 180, null])]]);
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, v) };
  const gate = new TelemetryGate({ storage }, {});
  const now = at(11);
  t.mock.method(Date, 'now', () => now);
  async function snapshot(m, watts) {
    const raw = { updatedAt: iso(at(m)), ...watts };
    const privateFrame = { devices: { [key]: raw } };
    const frame = mergeSources(privateFrame, null, now);
    const state = { privateFrame, frame };
    await gate.observeActual(state);
    gate.current = async () => state;
    const response = await gate.fetch(new Request('https://internal/snapshot'));
    return (await response.json()).devices[key];
  }
  const same = await snapshot(9, { batteryW: 180 });
  assert.equal(same.poPowerStuck, true);
  assert.equal(same.operation, 'unknown');
  assert.equal(same.supplyMode, '0');
  assert.equal(same.gridW, undefined);
  assert.equal(same.updatedAt, iso(at(9)));
  const changed = await snapshot(10, { batteryW: -190 });
  assert.equal(changed.poPowerStuck, false);
  assert.equal(changed.supplyMode, '2');
});

test('matching subsets cannot renew the 15-minute clock or suppress a changed watt field', async () => {
  const { classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = [full(0), full(4), full(8)];
  const classify = tail => classifyPowerOceanSamples([...rows, ...tail], at(40));
  const tail = classify([partial(20), partial(23), [at(23) + 1, ...partial(23).slice(1)]]);
  assert.deepEqual(tail.slice(-3).map(r => r.frozen), [true, true, false]);
  for (let i = 1; i <= 4; i++) {
    const changed = [at(11), null, null, null, null, null];
    changed[i] = full(0)[i] + 1;
    assert.equal(classify([partial(10), changed]).at(-1).frozen, false);
  }
  // A series of identical battery-only readings can still freeze in its own right.
  assert.ok(classify([partial(20), partial(24), partial(28)]).every(r => r.frozen));
});

test('missing solar fields inside a frozen solar series cannot turn rising SOC into grid supply', async () => {
  const { emptyActual, replayPowerOcean, classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = Array.from({ length: 14 }, (_, i) => [
    at(2 * i), 0, 180, i >= 4 && i <= 8 ? null : 90, -90, 60 + i, at(2 * i) + 15000
  ]);
  const now = at(28);
  const prior = emptyActual();
  prior.locations.home = { days: { [day]: ('1'.repeat(14) + '345').padEnd(1440, '0') } };
  const next = replayPowerOcean(prior, rows, now);
  assert.equal(next.locations.home.days[day].slice(0, 27), '0'.repeat(14) + '345' + '0'.repeat(10));
  assert.equal(next.locations.home.withdrawn[day].slice(0, 27), '1'.repeat(14) + '000' + '1'.repeat(10));
  assert.ok(classifyPowerOceanSamples(rows, now).every(r => r.frozen && r.mode === '0'));
  assert.equal(replayPowerOcean(next, rows, now), next);
});
