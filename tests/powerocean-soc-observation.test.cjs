const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = s => Date.parse(day + 'T00:00Z') + s * 1000;
const iso = s => new Date(at(s)).toISOString();
const charge = (s, socPercent) => ({ updatedAt: iso(s), socPercent });
const copy = (packet, soc, value) => ({ ...charge(packet, value), socObservation: charge(soc, value) });
const idle = { gridW: 0, homeW: 0, solarW: 0, batteryW: 0 };

async function gateway(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
  let now, prior;
  t.mock.method(Date, 'now', () => now);
  return async (s, row, last) => {
    now = at(s);
    const devices = row ? { [key]: row } : {};
    if (last) devices['dacha:dp3'] = charge(s, 60);
    const privateFrame = { emittedAt: iso(s), devices, lastKnown: last ? { [key]: last } : {} };
    const official = { devices: { [key]: { ...charge(s, 80), inputW: 400, outputW: 180 } } };
    const frame = mergeSources(privateFrame, official, now);
    const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
    if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
    prior = { privateFrame, frame, cachedPowerOcean };
    const gate = new TelemetryGate({ storage }, {});
    await gate.observeActual(prior);
    return { home: publicActual(await gate.history(), now, 9).locations.home,
      live: frame.devices[key], cached: cachedPowerOcean,
      rows: [previous, day].flatMap(date => db.get('po-raw-v1:' + date) ?? []) };
  };
}

test('a copied PowerOcean SOC cannot bridge an eight-minute gap through the live cache', async t => {
  const send = await gateway(t);
  await send(0, charge(0, 60));
  const repeated = await send(240, copy(240, 0, 60));
  const after = await send(480, charge(480, 60));
  assert.deepEqual(after.home.coverage, {});
  assert.deepEqual(after.rows.map(row => row[0]), [at(0), at(480)]);
  assert.equal(repeated.live, undefined);
  assert.equal(repeated.cached.updatedAt, iso(0));
  assert.equal(repeated.home.coverageAt, at(0));
  // A real late SOC at that instant is still admissible at the 15-minute limit.
  const expired = await send(1140, copy(300, 239.999, 60));
  assert.deepEqual(expired.rows, after.rows);
  assert.deepEqual(expired.home.coverage, {});
  const late = copy(300, 240, 60);
  const restored = await send(1140, late);
  assert.equal(restored.cached.updatedAt, iso(480));
  assert.deepEqual(restored.rows.map(row => row[0]), [at(0), at(240), at(480)]);
  assert.equal(restored.home.coverage[day].slice(0, 9), '111111110');
  assert.doesNotMatch(restored.home.days[day], /[12]/);
  assert.deepEqual(await send(1140, late), restored);
});

test('fresh PowerOcean watts cannot turn a stale independent zero into an outage', async t => {
  const send = await gateway(t);
  const packet = { ...idle, ...copy(500, 0, 0) };
  const first = await send(500, packet);
  const after = await send(1020, packet);
  assert.equal(after.home.days[day].slice(8, 17), '000000000');
  assert.equal(after.home.emptySince, undefined);
  assert.equal(first.live.socPercent, null);
  assert.equal(first.live.updatedAt, iso(500));
  assert.equal(first.live.batteryW, 0);
  assert.deepEqual(after.rows, [[at(0), null, null, null, null, 0], [at(500), 0, 0, 0, 0, null]]);
  assert.equal(after.home.coverageAt, at(500));
  assert.deepEqual(after.home.coverage, {});
});

test('lastKnown and socOnly repeats cannot move an expired zero across UTC midnight', async t => {
  const send = await gateway(t);
  const row = { ...copy(5, -15, 0), discharging: true };
  const first = await send(225.001, null, row);
  const repeat = await send(245, { ...row, socOnly: true }, row);
  for (const result of [first, repeat]) {
    assert.equal(result.home.emptySince, undefined);
    assert.equal(result.home.coverageAt, at(-15));
    assert.deepEqual(result.rows, [[at(-15), null, null, null, null, 0]]);
  }
});

test('an unusable nested observation cannot fall back to a charge on the power clock', async t => {
  const send = await gateway(t);
  const packet = { ...idle, ...copy(10, 0, 0) };
  for (const patch of [{ retained: true }, { estimated: true }, { source: 'official-api' },
    { socChoice: { conflict: true } }, { updatedAt: iso(10), retained: true },
    { updatedAt: 'invalid' }, { updatedAt: iso(31) }, { socUpdatedAt: iso(1) },
    { updatedAt: iso(10), socPercent: 3 }]) {
    const result = await send(30, { ...packet, socObservation: { ...packet.socObservation, ...patch } });
    assert.equal(result.live.socPercent, null);
    assert.equal(result.cached, null);
    assert.deepEqual(result.rows, [[at(10), 0, 0, 0, 0, null]]);
    assert.equal(result.home.emptySince, undefined);
  }
});

test('PowerOcean keeps legacy, simultaneous and explicitly paired charge clocks', async t => {
  const send = await gateway(t);
  for (const [packet, clock] of [[charge(0, 60), 0], [copy(120, 120, 61), 120],
    [{ ...copy(240, 220, 62), socUpdatedAt: iso(220) }, 220]]) {
    const result = await send(clock + 240, { ...idle, ...packet });
    assert.equal(result.live.socPercent, packet.socPercent);
    assert.equal(result.live.socUpdatedAt, iso(clock));
    assert.equal(result.cached.updatedAt, iso(clock));
  }
});
