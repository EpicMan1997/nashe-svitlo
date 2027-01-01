const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = s => Date.parse(day + 'T00:00Z') + Math.round(s * 1000);
const iso = s => new Date(at(s)).toISOString();
const charge = (s, socPercent) => ({ updatedAt: iso(s), socPercent });
const snapshot = (s, row, last) => ({
  version: 1, mode: 'private-mqtt', emittedAt: iso(s),
  devices: row ? { [key]: row } : {}, lastKnown: last ? { [key]: last } : {}
});

async function gateway(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
  let now, prior;
  t.mock.method(Date, 'now', () => now);
  return async (s, privateFrame) => {
    now = at(s);
    const rest = { devices: { [key]: { ...charge(s, 90), inputW: 400, outputW: 100 } } };
    const frame = mergeSources(privateFrame, rest, now);
    const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
    if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
    prior = { frame, privateFrame, cachedPowerOcean };
    const gate = new TelemetryGate({ storage }, {});
    await gate.observeActual(prior);
    return { home: publicActual(await gate.history(), now, 9).locations.home,
      live: frame.devices[key], cached: cachedPowerOcean, last: frame.lastKnown?.[key],
      rows: [previous, day].flatMap(d => db.get('po-raw-v1:' + d) ?? []) };
  };
}

test('a repeated MQTT snapshot cannot turn a future PowerOcean zero into a ten-minute outage', async t => {
  const send = await gateway(t);
  const packet = snapshot(0, { ...charge(-10, 0), batteryW: 0, socUpdatedAt: iso(5),
    socObservation: charge(5, 0) });
  const original = structuredClone(packet);
  const first = await send(0, packet);
  const repeated = await send(20, packet);
  const later = await send(600, snapshot(600));
  assert.equal(later.home.emptySince, undefined);
  assert.doesNotMatch(later.home.days[day] ?? '', /[12]/);
  assert.equal(later.home.coverageAt, at(-10));
  assert.deepEqual(later.rows, [[at(-10), null, null, null, 0, null]]);
  assert.equal(repeated.live.updatedAt, iso(-10));
  assert.equal(repeated.live.socPercent, null);
  assert.deepEqual(repeated.rows, first.rows);
  assert.equal(later.cached, null);
  assert.deepEqual(packet, original);
});

test('a rejected separate SOC cannot be copied to the earlier watt clock or the next cache', async t => {
  const send = await gateway(t);
  await send(-30, snapshot(-30, charge(-30, 60)));
  const row = { ...charge(-5, 0), batteryW: 0, socObservation: charge(0.001, 0) };
  const result = await send(10, snapshot(0, row));
  assert.equal(result.live.socPercent, null);
  assert.equal(result.cached.updatedAt, iso(-30));
  assert.equal(result.home.emptySince, undefined);
  assert.equal((await send(20, snapshot(20))).cached.updatedAt, iso(-30));
  assert.deepEqual(result.rows.at(-1), [at(-5), null, null, null, 0, null]);
});

test('PowerOcean import after collection cannot corroborate a return or hide an independent SOC', async t => {
  const send = await gateway(t);
  const watts = s => ({ updatedAt: iso(s), gridW: 400, homeW: 120, solarW: 0, batteryW: 280 });
  await send(-60, snapshot(-60, watts(-65)));
  const row = { ...watts(5), socPercent: 61, socUpdatedAt: iso(-5) };
  const result = await send(80, snapshot(4.999, row));
  assert.equal(result.live, undefined);
  assert.equal(result.cached.updatedAt, iso(-5));
  assert.equal(result.home.coverageAt, at(-5));
  assert.doesNotMatch(Object.values(result.home.days).join(''), /[12]/);
  assert.deepEqual(result.rows.at(-1), [at(-5), null, null, null, null, 61]);
  const valid = await send(80, snapshot(5, row));
  assert.equal(valid.live.socUpdatedAt, iso(-5));
  assert.equal(valid.home.days[previous].slice(-2), '11');
  assert.equal(valid.home.days[day][0], '1');
});

for (const source of ['devices', 'lastKnown']) {
  test(`late ${source} SOC bridges contact only when measured by the MQTT collection time`, async t => {
    const send = await gateway(t);
    await send(-250, snapshot(-250, charge(-250, 60)));
    const before = await send(230, snapshot(230, charge(230, 60)));
    const packet = cycle => {
      const row = { ...charge(-20, 60), socUpdatedAt: iso(-10), discharging: false };
      return source === 'devices' ? snapshot(cycle, row) : snapshot(cycle, null, row);
    };
    // At the 15-minute replay limit, a 1 ms error would join two 240 s gaps.
    const rejected = await send(890, packet(-10.001));
    assert.deepEqual(rejected.rows, before.rows);
    assert.deepEqual(rejected.home.coverage, {});
    assert.equal(rejected.cached.updatedAt, iso(230));
    const accepted = await send(890, packet(-10));
    assert.deepEqual(accepted.rows.map(r => r[0]), [-250, -10, 230].map(at));
    assert.equal(accepted.home.coverage[previous].slice(-5), '11111');
    assert.equal(accepted.home.coverage[day].slice(0, 4), '1110');
    assert.doesNotMatch(Object.values(accepted.home.days).join(''), /[12]/);
    assert.deepEqual(await send(890, packet(-10)), accepted);
  });
}

test('a future disagreement cannot suppress an earlier charge or count as lastKnown', async t => {
  const send = await gateway(t);
  const row = { ...charge(-5, 62), batteryW: -50, socUpdatedAt: iso(-5), socObservation: charge(5, 0) };
  const result = await send(10, snapshot(0, row, { ...charge(5, 61), discharging: true }));
  assert.equal(result.last, undefined);
  assert.equal(result.live.socPercent, 62);
  assert.equal(result.cached?.updatedAt, iso(-5));
  assert.deepEqual(result.rows.map(r => r[0]), [at(-5)]);
});

test('a valid nested SOC survives later direct SOC and a repeat of the same collection', async t => {
  const send = await gateway(t);
  const row = { ...charge(-10, 0), batteryW: 0, socUpdatedAt: iso(1), socObservation: charge(0, 62) };
  const result = await send(240, snapshot(0, row));
  assert.equal(result.live, undefined);
  assert.equal(result.cached.updatedAt, iso(0));
  assert.equal(result.cached.socPercent, 62);
  assert.equal(result.home.coverageAt, at(0));
  assert.deepEqual((await send(241, snapshot(0, row))).rows, result.rows);
  assert.equal((await send(360, snapshot(360))).cached.updatedAt, iso(0));
});
