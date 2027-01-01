const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = seconds => Date.parse(day + 'T00:00Z') + seconds * 1000;
const iso = seconds => new Date(at(seconds)).toISOString();
const charge = (s, socPercent) => ({ updatedAt: iso(s), socPercent, discharging: false });
const idle = (power, soc, value) => ({
  ...charge(power, value), socUpdatedAt: iso(soc), socObservation: charge(soc, value),
  gridW: 0, homeW: 0, solarW: 0, batteryW: 0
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
      const rest = { devices: { [key]: { ...charge(s, 99), inputW: 400, outputW: 100 } } };
      const frame = mergeSources(privateFrame, rest, now);
      const cachedPowerOcean = retainPowerOcean(state, privateFrame, now);
      if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
      state = { privateFrame, frame, cachedPowerOcean };
      const gate = new TelemetryGate({ storage }, {});
      await gate.observeActual(state);
      const history = await gate.history();
      return { home: publicActual(history, now, 9).locations.home, live: frame.devices[key],
        last: frame.lastKnown?.[key], cached: cachedPowerOcean, periods: history.locations.home.emptyPeriods,
        rows: [previous, day].flatMap(date => db.get('po-raw-v1:' + date) ?? []) };
    };
  };
}

for (const sign of [1, -1]) {
  test(`a disputed PowerOcean SOC cannot complete a ${sign > 0 ? 'rising' : 'falling'} trend on frozen watts`, async t => {
    const start = await gateway(t);
    for (const skew of [0, 0.001, 20]) {
      const send = start();
      for (const s of [0, 180, 360, 540]) {
        const value = s < 300 ? 60 : 60 + sign;
        await send(s, idle(s, s, value), charge(s, value));
      }
      const row = idle(660 + skew, 660, 60 + 2 * sign), last = charge(660, 60 + sign);
      const first = await send(685, row, last);
      const after = await send(780, row, last);
      assert.equal(after.home.days[day].slice(0, 12), '0'.repeat(12));
      assert.equal(after.home.coverage[day].slice(0, 12), '1'.repeat(11) + '0');
      assert.equal(after.home.coverageAt, at(660 + skew));
      assert.deepEqual(after.rows.at(-1), [at(660 + skew), 0, 0, 0, 0, null]);
      assert.equal(after.rows.length, 5);
      assert.deepEqual(first.rows, after.rows);
      assert.equal(first.live.operation, 'unknown');
      assert.equal(first.live.socPercent, null);
      assert.equal(first.last, undefined);
      assert.equal(first.cached, null);
      assert.deepEqual(await send(780, row, last), after);
    }
  });
}

test('a late disputed SOC cannot shorten a closed depletion or replace a newer cache', async t => {
  const start = await gateway(t);
  for (const [direct, last] of [[2, 0], [0, 2]]) {
    const send = start();
    await send(5, charge(5, 0));
    const closed = await send(330, charge(305, 4));
    const row = idle(115, 115, direct);
    const result = await send(1015, row, charge(115, last));
    assert.deepEqual(result.periods, [[at(5), at(305)]]);
    assert.equal(result.home.days[day].slice(0, 6), '222220');
    assert.deepEqual(result.rows[1], [at(115), 0, 0, 0, 0, null]);
    assert.deepEqual(result.cached, closed.cached);
    assert.equal(result.live, undefined);
    // A consistent correction at exactly 15 minutes still supplies the missing SOC.
    const fixed = await send(1015, idle(115, 115, 2), charge(115, 2));
    assert.deepEqual(fixed.periods, [[at(5), at(115)]]);
    assert.equal(fixed.home.days[day].slice(0, 6), '200000');
    // All six underlying minutes lack a trend. Only the projected tail changes.
    assert.equal(result.home.withdrawn[day].slice(0, 7), '1111110');
    assert.deepEqual(fixed.home.withdrawn, result.home.withdrawn);
  }
});

test('disputed charge alone cannot bridge an eight-minute gap across UTC midnight', async t => {
  const start = await gateway(t);
  for (const row of [{ ...charge(-5, 50), socOnly: true },
    { ...charge(15, 50), socUpdatedAt: iso(-5) },
    { ...charge(15, 50), socObservation: charge(-5, 50) }]) {
    const send = start();
    await send(-245, charge(-245, 50));
    const before = await send(235, charge(235, 50));
    const result = await send(895, row, charge(-5, 49));
    assert.deepEqual(result.rows, before.rows);
    assert.deepEqual(result.home.coverage, {});
    assert.equal(result.home.emptySince, undefined);
    const clean = await send(895, row, charge(-5, 50));
    assert.deepEqual(clean.rows.map(r => r[0]), [-245, -5, 235].map(at));
    assert.equal(clean.home.coverage[previous].slice(-5), '11111');
    assert.equal(clean.home.coverage[day].slice(0, 4), '1110');
    assert.doesNotMatch(Object.values(clean.home.days).join(''), /[12]/);
  }
});

test('a copied zero cannot borrow the power clock when its separate SOC is disputed', async t => {
  const send = (await gateway(t))();
  const row = { ...charge(10, 0), batteryW: 0, socObservation: charge(-10, 0) };
  const last = charge(-10, 7);
  const before = structuredClone({ row, last });
  const first = await send(20, row, last);
  assert.deepEqual(first.rows, [[at(10), null, null, null, 0, null]]);
  assert.equal(first.live.socPercent, null);
  assert.equal(first.last, undefined);
  assert.equal(first.cached, null);
  const omitted = await send(180);
  assert.deepEqual(omitted.rows, first.rows);
  assert.equal(omitted.cached, null);
  assert.equal(omitted.home.emptySince, undefined);
  assert.deepEqual({ row, last }, before);
});

test('a dispute affects only its own SOC clock and preserves valid power across UTC midnight', async t => {
  const start = await gateway(t);
  const row = { ...idle(10, -10, 0), socObservation: charge(20, 5) };
  const result = await start()(25, row, charge(-10, 3));
  assert.equal(result.live.socPercent, null);
  assert.equal(result.cached.updatedAt, iso(20));
  assert.deepEqual(result.rows, [[at(10), 0, 0, 0, 0, null], [at(20), null, null, null, null, 5]]);
  assert.equal(result.home.emptySince, undefined);
  const distinct = await start()(25, idle(10, -10, 60), charge(-9.999, 59));
  assert.equal(distinct.live.socPercent, 60);
  assert.equal(distinct.cached.updatedAt, iso(-9.999));
  assert.equal(distinct.rows.length, 3);
});

test('an earlier zero survives in history but cannot start depletion behind a newer disputed SOC', async t => {
  const start = await gateway(t);
  for (const [power, value, sample] of [[175, 52, charge(20, 0)], [20, 0, charge(175, 52)]]) {
    const send = start();
    const row = { ...idle(power, power, value), socObservation: sample };
    const first = await send(200, row, charge(175, 51));
    const later = await send(720);
    for (const result of [first, later]) {
      assert.equal(result.home.emptySince, undefined);
      assert.doesNotMatch(Object.values(result.home.days).join(''), /[12]/);
      assert.equal(result.cached, null);
      assert.deepEqual(result.rows.filter(r => r[5] !== null).map(r => [r[0], r[5]]), [[at(20), 0]]);
    }
  }
});

test('invalid lastKnown data cannot veto a genuine PowerOcean observation', async t => {
  const start = await gateway(t);
  for (const patch of [{ estimated: true }, { retained: true }, { source: 'official-api' },
    { source: 'unknown' }, { socPercent: -1 }, { socPercent: 101 }, { socPercent: '0' },
    { socChoice: { conflict: true } }, { socUpdatedAt: null }]) {
    const result = await start()(240, idle(10, 0, 65), { ...charge(0, 0), ...patch });
    assert.equal(result.live.socPercent, 65);
    assert.equal(result.cached.socPercent, 65);
    assert.equal(result.home.emptySince, undefined);
    assert.equal(result.rows.at(-1)[5], 65);
  }
});
