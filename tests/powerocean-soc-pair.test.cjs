const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = s => Date.parse(day + 'T00:00Z') + s * 1000;
const iso = s => new Date(at(s)).toISOString();
const charge = (s, socPercent) => ({ updatedAt: iso(s), socPercent });
const pair = (power, direct, nested) => ({
  ...direct, updatedAt: iso(power), socUpdatedAt: direct.updatedAt, socObservation: nested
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
      const privateFrame = { version: 1, mode: 'private-mqtt', emittedAt: iso(s),
        devices: row ? { [key]: row } : {}, lastKnown: last ? { [key]: last } : {} };
      const rest = { devices: { [key]: { ...charge(s, 90), inputW: 400, outputW: 120 } } };
      const frame = mergeSources(privateFrame, rest, now);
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

test('PowerOcean recovery uses the first measured rise even when both SOC clocks arrive together', async t => {
  const start = await gateway(t);
  const first = charge(115, 2), latest = charge(305, 4);
  const watts = { ...pair(320, latest, first), batteryW: 0 };
  const ordered = start(), together = start();
  for (const send of [ordered, together]) await send(5, charge(5, 0));
  await ordered(120, first);
  const expected = await ordered(330, { ...watts, socObservation: latest });
  const result = await together(330, watts);
  assert.deepEqual(result.periods, [[at(5), at(115)]]);
  assert.equal(result.home.days[day].slice(0, 6), '200000');
  assert.equal(result.home.coverage[day].slice(0, 6), '111110');
  assert.equal(result.live.socUpdatedAt, iso(305));
  assert.equal(result.live.updatedAt, iso(320));
  assert.equal(result.cached.updatedAt, iso(305));
  assert.deepEqual(result, expected);
  assert.deepEqual(await together(330, watts), result);
});

for (const source of ['devices', 'lastKnown']) {
  test(`PowerOcean replays both SOC clocks from ${source} at the 15-minute limit across UTC midnight`, async t => {
    const start = await gateway(t);
    const early = charge(-10, 65), late = charge(230, 65);
    for (const [direct, nested] of [[late, early], [early, late]]) {
      const send = start();
      await send(-250, charge(-250, 65));
      await send(470, { ...charge(470, 65), socOnly: true });
      const raw = { ...pair(10, direct, nested), discharging: false };
      const observe = () => source === 'devices' ? send(890, raw) : send(890, null, raw);
      const result = await observe();
      assert.deepEqual(result.rows, [-250, -10, 230, 470].map(s => [at(s), null, null, null, null, 65]));
      assert.equal(result.live, undefined);
      assert.equal(result.cached.updatedAt, iso(470));
      assert.equal(result.home.coverage[previous].slice(-5), '11111');
      assert.equal(result.home.coverage[day].slice(0, 8), '11111110');
      assert.doesNotMatch(Object.values(result.home.days).join(''), /[12]/);
      assert.deepEqual(await observe(), result);
    }
  });
}

test('an earlier PowerOcean zero survives without watts but cannot start depletion behind a newer SOC', async t => {
  const send = (await gateway(t))();
  const packet = pair(135, charge(115, 0), charge(305, 4));
  const result = await send(330, packet);
  assert.deepEqual(result.rows, [[at(115), null, null, null, null, 0], [at(305), null, null, null, null, 4]]);
  assert.equal(result.cached.updatedAt, iso(305));
  assert.equal(result.home.emptySince, undefined);
  const omitted = await send(960);
  assert.deepEqual(omitted.rows, result.rows);
  assert.equal(omitted.home.emptySince, undefined);
  assert.doesNotMatch(Object.values(omitted.home.days).join(''), /[12]/);
});

test('a second SOC at the power timestamp preserves watts and the paired SOC on the next UTC day', async t => {
  const send = (await gateway(t))();
  const row = { ...pair(-5, charge(15, 64), charge(-5, 63)), batteryW: 0 };
  const result = await send(30, row);
  assert.deepEqual(result.rows, [
    [at(-5), null, null, null, 0, 63], [at(15), null, null, null, null, 64]
  ]);
  assert.equal(result.live.updatedAt, iso(-5));
  assert.equal(result.live.socUpdatedAt, iso(15));
  assert.equal(result.cached.updatedAt, iso(15));
  assert.deepEqual(await send(30, row), result);
});

test('two delayed SOCs leave a gap over 240 seconds even when the packet time falls inside it', async t => {
  const start = await gateway(t);
  for (const gap of [240, 240.001]) {
    const send = start();
    const row = pair(460, charge(240 + gap, 65), charge(240, 65));
    const result = await send(1140, row);
    assert.deepEqual(result.rows.map(r => r[0]), [at(240), at(240 + gap)]);
    assert.equal(result.home.coverageAt, at(240 + gap));
    assert.equal(result.home.coverage[day]?.slice(4, 8), gap === 240 ? '1111' : undefined);
    assert.doesNotMatch(Object.values(result.home.days).join(''), /[12]/);
    assert.equal(result.live, undefined);
    assert.deepEqual(await send(1140, row), result);
  }
});

test('PowerOcean replay rejects untrusted, expired and repeated secondary SOCs', async t => {
  const start = await gateway(t);
  const latest = charge(470, 65);
  for (const patch of [{ estimated: true }, { retained: true }, { source: 'official-api' },
    { source: 'unknown' }, { socChoice: { conflict: true } }, { socUpdatedAt: iso(241) },
    { updatedAt: iso(239.999) }, { updatedAt: iso(1140.001) }, { updatedAt: null },
    { socPercent: -1 }, { socPercent: 101 }, { socPercent: '65' }, latest]) {
    const send = start();
    await send(0, charge(0, 65));
    const row = { ...pair(480, latest, { ...charge(240, 65), ...patch }), batteryW: 0 };
    const result = await send(1140, row);
    assert.deepEqual(result.rows.map(r => r[0]), [0, 470, 480].map(at));
    assert.equal(result.home.coverage[day].slice(0, 9), '000000010');
    assert.equal(result.home.coverageAt, at(480));
    assert.equal(result.home.emptySince, undefined);
  }
});

test('a disputed earlier SOC cannot shorten depletion alongside a valid later reading', async t => {
  const send = (await gateway(t))();
  await send(5, charge(5, 0));
  const row = { ...pair(320, charge(305, 4), charge(115, 2)), batteryW: 0 };
  const result = await send(330, row, charge(115, 1));
  assert.deepEqual(result.periods, [[at(5), at(305)]]);
  assert.deepEqual(result.rows.map(r => r[0]), [5, 305, 320].map(at));
  assert.equal(result.home.days[day].slice(0, 6), '222220');
  assert.equal(result.cached.updatedAt, iso(305));
});
