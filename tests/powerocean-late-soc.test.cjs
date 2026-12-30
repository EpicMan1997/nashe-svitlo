const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = seconds => Date.parse(day + 'T00:00Z') + seconds * 1000;
const iso = seconds => new Date(at(seconds)).toISOString();
const charge = (seconds, socPercent) => ({ updatedAt: iso(seconds), socPercent });

async function gateway(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  let now;
  t.mock.method(Date, 'now', () => now);
  return () => {
    const db = new Map();
    const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
    let prior;
    return async (seconds, row) => {
      now = at(seconds);
      const privateFrame = { emittedAt: iso(seconds), devices: row ? { [key]: row } : {} };
      const frame = mergeSources(privateFrame, null, now);
      const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
      if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
      prior = { privateFrame, frame, cachedPowerOcean };
      const gate = new TelemetryGate({ storage }, {});
      await gate.observeActual(prior);
      return { home: publicActual(await gate.history(), now, 9).locations.home,
        rows: db.get('po-raw-v1:' + day), earlier: db.get('po-raw-v1:' + previous),
        live: frame.devices[key], cached: cachedPowerOcean };
    };
  };
}

test('late PowerOcean charge without a socOnly flag reaches history independently of the newest cache', async t => {
  const start = await gateway(t);
  const ordered = start(), delayed = start();
  for (let i = 0; i <= 5; i++) {
    const row = charge(i * 240, 60 + i);
    await ordered(i * 240, row);
    if (i !== 3) await delayed(i * 240, row);
  }
  const expected = await ordered(1620);
  const before = await delayed(1620);
  assert.equal(before.home.coverage[day].slice(8, 16), '00000000');
  assert.doesNotMatch(before.home.days[day] ?? '', /[12]/);
  const packet = charge(720, 63);
  const restored = await delayed(1620, packet);
  assert.equal(restored.live, undefined);
  assert.equal(restored.cached.updatedAt, iso(1200));
  assert.equal(restored.home.coverageAt, at(1200));
  assert.deepEqual(restored.rows, expected.rows);
  assert.deepEqual(restored.home, expected.home);
  assert.equal(restored.home.coverage[day].slice(0, 21), '1'.repeat(20) + '0');
  assert.equal(restored.home.days[day].slice(0, 22), '1'.repeat(21) + '0');
  assert.deepEqual(await delayed(1620, packet), restored);
});

test('a late flat SOC adds contact across UTC midnight only up to the 240 s gap limit', async t => {
  const start = await gateway(t);
  for (const skew of [0, 0.001]) {
    const send = start();
    await send(-250, charge(-250, 74));
    await send(230, charge(230, 74));
    const { home, earlier, rows } = await send(890, charge(-10 + skew, 74));
    assert.deepEqual(earlier, [-250, -10 + skew].map(s => [at(s), null, null, null, null, 74]));
    assert.deepEqual(rows, [[at(230), null, null, null, null, 74]]);
    assert.equal(home.coverage[previous].slice(-5), skew ? '00001' : '11111');
    assert.equal(home.coverage[day].slice(0, 4), '1110');
    assert.equal(home.coverageAt, at(230));
    assert.equal(home.emptySince, undefined);
    assert.doesNotMatch(Object.values(home.days).join(''), /[12]/);
  }
});

test('late SOC uses its own clock, preserves matching watts and cannot replace an existing charge', async t => {
  const send = (await gateway(t))();
  await send(130, { updatedAt: iso(115), gridW: 0, homeW: 120, solarW: 0, batteryW: -120 });
  await send(240, charge(240, 60));
  await send(500); // Only the cached charge remains when the late packet arrives.
  const merged = await send(1015, { ...charge(115, 61), source: 'private-mqtt' });
  assert.deepEqual(merged.rows, [[at(115), 0, 120, 0, -120, 61], [at(240), null, null, null, null, 60]]);
  const repeat = await send(1015, { ...charge(130, 61), socUpdatedAt: iso(115) });
  assert.deepEqual(repeat, merged);
  assert.deepEqual(await send(1015, charge(115, 59)), merged);
});

test('expired, invalid, conflicting and reused charges cannot close a PowerOcean contact gap', async t => {
  const send = (await gateway(t))();
  await send(0, charge(0, 70));
  await send(480, charge(480, 70));
  const before = await send(1140);
  for (const patch of [{ updatedAt: iso(239.999) }, { updatedAt: iso(1141) }, { estimated: true },
    { retained: true }, { source: 'official-api' }, { source: 'unknown' },
    { socUpdatedAt: null }, { socUpdatedAt: iso(239.999) }, { socPercent: 101 },
    { socPercent: -1 }, { socPercent: '70' }, { socChoice: { conflict: true } },
    { socObservation: charge(240, 71) }]) {
    const result = await send(1140, { ...charge(240, 70), ...patch });
    assert.deepEqual(result.rows, before.rows);
    assert.deepEqual(result.home, before.home);
  }
});

test('a repeated independent charge cannot create a second contact at the packet time', async t => {
  const send = (await gateway(t))();
  await send(0, charge(0, 70));
  await send(480, charge(480, 70));
  const before = await send(1140);
  for (const clock of [0, 480]) {
    const packet = { ...charge(240, 70), socObservation: charge(clock, 70) };
    const repeated = await send(1140, packet);
    assert.deepEqual(repeated.rows, before.rows);
    assert.deepEqual(repeated.home, before.home);
  }
});
