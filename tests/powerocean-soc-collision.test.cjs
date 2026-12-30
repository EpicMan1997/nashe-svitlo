const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = s => Date.parse(day + 'T00:00Z') + s * 1000;
const iso = s => new Date(at(s)).toISOString();
const charge = (s, socPercent) => ({ updatedAt: iso(s), socPercent });
const power = (s, soc) => ({
  ...charge(s, 1), batteryW: 0, socUpdatedAt: iso(soc), socObservation: charge(soc, 1)
});

async function gateway(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  let now;
  t.mock.method(Date, 'now', () => now);
  return () => {
    const db = new Map();
    const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
    let state;
    return async (s, row, last) => {
      now = at(s);
      const privateFrame = { emittedAt: iso(s), devices: row ? { [key]: row } : {} };
      if (last) privateFrame.lastKnown = { [key]: last };
      const frame = mergeSources(privateFrame, null, now);
      const cachedPowerOcean = retainPowerOcean(state, privateFrame, now);
      if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
      state = { privateFrame, frame, cachedPowerOcean };
      const gate = new TelemetryGate({ storage }, {});
      await gate.observeActual(state);
      const history = await gate.history();
      return { home: publicActual(history, now, 9).locations.home, live: frame.devices[key],
        cached: cachedPowerOcean, periods: history.locations.home.emptyPeriods,
        rows: [previous, day].flatMap(date => db.get('po-raw-v1:' + date) ?? []) };
    };
  };
}

test('one late snapshot can supply both SOC clocks, including across UTC midnight', async t => {
  const create = await gateway(t);
  for (const clock of [135, 5]) {
    const send = create();
    await send(clock - 130, charge(clock - 130, 0));
    await send(clock + 195, { ...charge(clock + 170, 4), socOnly: true });
    const watts = power(clock, clock - 20);
    const rise = { ...charge(clock, 2), discharging: false, gridW: 500 };
    const result = await send(clock + 300, watts, rise);
    assert.deepEqual(result.rows.slice(1, 3), [
      [at(clock - 20), null, null, null, null, 1],
      [at(clock), null, null, null, 0, 2]
    ]);
    assert.deepEqual(result.periods, [[at(clock - 130), at(clock)]]);
    assert.equal(result.cached.updatedAt, iso(clock + 170));
    assert.equal(result.live, undefined);
    assert.deepEqual(await send(clock + 300, watts, rise), result);
  }
});

for (const clock of [135, 5]) {
  test(`a distinct SOC at the watt timestamp survives either arrival order at ${iso(clock)}`, async t => {
    const create = await gateway(t);
    const packet = power(clock, clock - 20), rise = charge(clock, 2);
    const first = create(), late = create();
    for (const send of [first, late]) {
      await send(clock - 130, charge(clock - 130, 0));
      await send(clock + 195, charge(clock + 170, 4));
      await send(clock + 300, send === first ? rise : packet);
    }
    await first(clock + 365, packet);
    const expected = await first(clock + 900);
    assert.deepEqual(expected.periods, [[at(clock - 130), at(clock)]]);
    const before = await late(clock + 900);
    assert.deepEqual(before.periods, [[at(clock - 130), at(clock + 170)]]);
    const result = await late(clock + 900, rise);
    assert.equal(result.live, undefined);
    assert.equal(result.cached.updatedAt, iso(clock + 170));
    assert.deepEqual(result.home.coverage, before.home.coverage);
    assert.deepEqual(result.rows, expected.rows);
    assert.deepEqual(result.periods, expected.periods);
    assert.deepEqual(result.home, expected.home);
    assert.equal(result.home.days[day].slice(0, 5), clock === 135 ? '22000' : '00000');
    const end = Math.floor(clock / 60), priorEnd = Math.floor((clock + 170) / 60);
    assert.equal(result.home.withdrawn[day].slice(end, priorEnd), '1'.repeat(priorEnd - end));
    assert.deepEqual(await late(clock + 900, rise), result);
  });
}

test('a later SOC clock stays intact when an earlier independent charge matches the watts', async t => {
  const send = (await gateway(t))();
  await send(20, power(-5, 15));
  const packet = { updatedAt: iso(35), socObservation: charge(-5, 2) };
  const result = await send(895, packet);
  assert.equal(result.home.coverageAt, at(15));
  assert.equal(result.cached.updatedAt, iso(15));
  assert.deepEqual(result.rows, [
    [at(-5), null, null, null, 0, 2], [at(15), null, null, null, null, 1]
  ]);
  assert.deepEqual(await send(895, packet), result);
});

test('PowerOcean preserves the original SOC on repeats, invalid packets and same-clock conflicts', async t => {
  const send = (await gateway(t))();
  await send(145, power(135, 115));
  await send(330, { ...charge(305, 4), socOnly: true });
  const before = await send(1035);
  for (const patch of [{ retained: true }, { estimated: true }, { source: 'official-api' },
    { updatedAt: iso(134.999) }, { socUpdatedAt: null }, { socPercent: 101 },
    { socChoice: { conflict: true } }, { socObservation: charge(135, 5) }]) {
    assert.deepEqual(await send(1035, { ...charge(135, 2), socOnly: true, ...patch }), before);
  }
  const accepted = await send(1035, { ...charge(135, 2), socOnly: true });
  assert.deepEqual(accepted.rows[1], [at(135), null, null, null, 0, 2]);
  assert.deepEqual(await send(1035, charge(135, 0)), accepted);
});

test('an exact SOC on repeated watts can replace only a verified copy, never the only observation', async () => {
  const { mergePowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const watts = [at(135), 0, 150, 0, -150, 1, at(115)];
  const original = [at(115), null, null, null, null, 1];
  const row = { ...charge(135, 2), batteryW: -150, socUpdatedAt: iso(135) };
  const merge = rows => mergePowerOceanSamples(rows, [row], at(1035));
  for (const prior of [[watts], [[...original, at(110)], watts], [[...original.slice(0, 5), 0], watts]]) {
    assert.deepEqual(merge(prior), prior);
  }
  const merged = merge([original, watts]);
  assert.deepEqual(merged, [original, [at(135), 0, 150, 0, -150, 2, at(135)]]);
  assert.deepEqual(merge(merged), merged);
  assert.deepEqual(watts.slice(5), [1, at(115)]);
});

test('the original SOC must survive daily compaction before its copy can be replaced', async () => {
  const { mergePowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = Array.from({ length: 1440 }, (_, i) => [at(i * 60), null, null, null, 0, 50]);
  // The separate SOC is crowded out by another reading in the same full minute.
  rows[1438] = [at(86320), null, null, null, null, 1];
  rows[1439] = [at(86340), null, null, null, 0, 1, at(86320)];
  const result = mergePowerOceanSamples(rows, [
    { ...charge(86340, 2), socOnly: true }, { ...charge(86280, 50), batteryW: 0 }
  ], at(86399));
  assert.equal(result.length, 1440);
  assert.ok(!result.some(row => row[0] === at(86320)));
  assert.deepEqual(result.at(-1), rows[1439]);
});

test('a chain of copied SOCs resolves on the first delivery only with an independent original', async () => {
  const { mergePowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const original = [at(30), null, null, null, null, 1];
  const copies = [[at(10), null, null, null, 0, 2, at(20)], [at(20), null, null, null, 0, 1, at(30)]];
  const packets = [{ ...charge(10, 3), socOnly: true }, { ...charge(20, 2), socOnly: true }];
  const expected = [[at(10), null, null, null, 0, 3], [at(20), null, null, null, 0, 2], original];
  const cycle = [copies[0], [at(20), null, null, null, 0, 3, at(10)]];
  for (const order of [packets, packets.slice().reverse()]) {
    const merge = rows => mergePowerOceanSamples(rows, order, at(120));
    assert.deepEqual(merge(copies), copies);
    assert.deepEqual(merge(cycle), cycle);
    const result = merge([...copies, original]);
    assert.deepEqual(result, expected);
    assert.deepEqual(merge(result), result);
  }
});

test('disputed arrivals cannot displace a copy at a power timestamp', async () => {
  const { mergePowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = [[at(115), null, null, null, null, 1], [at(135), null, null, null, 0, 1, at(115)]];
  const packets = [2, 0].map(value => ({ ...charge(135, value), socOnly: true }));
  for (const order of [packets, packets.slice().reverse()]) {
    assert.deepEqual(mergePowerOceanSamples(rows, order, at(150)), rows);
  }
});
