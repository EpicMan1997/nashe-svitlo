const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = seconds => Date.parse(day + 'T00:00Z') + seconds * 1000;
const iso = seconds => new Date(at(seconds)).toISOString();
const charge = (s, socPercent) => ({ updatedAt: iso(s), socPercent });
const paired = (power, soc, socPercent) => ({
  ...charge(power, socPercent), socUpdatedAt: iso(soc), batteryW: 0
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
    return async (seconds, row, last) => {
      now = at(seconds);
      const devices = row ? { [key]: row } : {};
      if (last) devices['dacha:dp3'] = charge(seconds, 60);
      const privateFrame = { emittedAt: iso(seconds), devices, lastKnown: last ? { [key]: last } : {} };
      const frame = mergeSources(privateFrame, null, now);
      const cachedPowerOcean = retainPowerOcean(state, privateFrame, now);
      if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
      state = { privateFrame, frame, cachedPowerOcean };
      const gate = new TelemetryGate({ storage }, {});
      await gate.observeActual(state);
      const history = await gate.history();
      return { home: publicActual(history, now, 9).locations.home,
        periods: history.locations.home.emptyPeriods, live: frame.devices[key],
        cached: cachedPowerOcean, rows: db.get('po-raw-v1:' + day) };
    };
  };
}

for (const [start, earlier, later] of [[0, 3, 4], [10, 11, 12], [10, 9, 8]]) {
  test(`reversed SOC deliveries after ${start}% end the projection at the first ${earlier}% measurement`, async t => {
    const create = await gateway(t);
    const packet = paired(135, 115, earlier);
    async function scenario(delay) {
      const send = create();
      if (start === 10) await send(-55, { updatedAt: iso(-65), batteryW: -150 });
      await send(20, { ...paired(20, 5, start), gridW: 0 });
      if (!delay) await send(135, packet);
      const closed = await send(330, paired(315, 305, later));
      if (delay) {
        assert.deepEqual(closed.periods, [[at(5), at(305)]]);
        assert.equal(closed.home.days[day].slice(0, 5), '22222');
        const fixed = await send(115 + delay, packet);
        assert.equal(fixed.cached.updatedAt, iso(305));
        if (delay > 260) assert.equal(fixed.live, undefined);
        assert.deepEqual(await send(115 + delay, packet), fixed);
      }
      return send(1020);
    }
    const ordered = await scenario(0);
    assert.deepEqual(ordered.periods, [[at(5), at(115)]]);
    assert.equal(ordered.home.days[day].slice(0, 17), '2' + '0'.repeat(16));
    for (const delay of [240, 240.001, 900]) {
      const delayed = await scenario(delay);
      assert.deepEqual(delayed.rows, ordered.rows);
      assert.deepEqual(delayed.periods, ordered.periods);
      assert.deepEqual(delayed.home, ordered.home);
    }
  });
}

test('a late independent rise after 1% retracts only the earlier projection across UTC midnight', async t => {
  const send = (await gateway(t))();
  const low = { ...charge(-470, 1), discharging: true };
  const stopped = await send(-160, null, low);
  assert.equal(stopped.home.emptySince, at(-480));
  await send(70, charge(65, 4));
  await send(190, { ...charge(185, 0), socOnly: true });
  const packet = { updatedAt: iso(25), socObservation: charge(-65, 3) };
  const fixed = await send(835, packet);
  assert.deepEqual(fixed.periods, [[at(-470), at(-65)]]);
  assert.equal(fixed.home.days[previous].slice(-8), '22222200');
  assert.equal(fixed.home.days[day].slice(0, 6), '000222');
  assert.equal(fixed.home.withdrawn[previous].slice(-2), '11');
  assert.equal(fixed.home.withdrawn[day][0], '1');
  assert.equal(fixed.home.coverageAt, at(185));
  assert.equal(fixed.home.emptySince, at(180));
  assert.deepEqual(await send(836, packet), fixed);
});

test('a historical SOC cannot release a live stop alone and is checked again on a fresh recovery', async t => {
  const send = (await gateway(t))();
  await send(5, charge(5, 0));
  const pending = await send(500, charge(115, 2));
  assert.equal(pending.live, undefined);
  assert.equal(pending.home.emptySince, at(0));
  const closed = await send(510, charge(505, 4));
  assert.deepEqual(closed.periods, [[at(5), at(115)]]);
  assert.equal(closed.home.days[day].slice(0, 8), '20000000');
  assert.equal(closed.home.coverage[day].slice(0, 8), '10000000');
});

test('invalid, expired or repeated charges cannot shorten a closed projection through newer watts', async t => {
  const create = await gateway(t);
  for (const patch of [{ socUpdatedAt: iso(114.999) }, { socUpdatedAt: iso(1016) },
    { socUpdatedAt: null }, { socUpdatedAt: iso(5) }, { socPercent: 101 }, { socPercent: 1 },
    { estimated: true }, { retained: true }, { socChoice: { conflict: true } },
    { socObservation: charge(115, 0) }]) {
    const send = create();
    await send(5, charge(5, 0));
    await send(330, charge(305, 4));
    const result = await send(1015, { ...paired(135, 115, 3), ...patch });
    assert.deepEqual(result.periods, [[at(5), at(305)]]);
    assert.equal(result.home.days[day].slice(0, 5), '22222');
  }
});

test('a non-MQTT charge cannot become private recovery evidence through replay or the cache', async t => {
  const create = await gateway(t);
  const { mergeSources } = await import('../cloudflare/ecoflow/worker.mjs');
  const fallback = { devices: { [key]: paired(135, 115, 3) } };
  assert.equal(mergeSources(null, fallback, at(150)).devices[key], undefined);
  for (const source of ['official-api', 'unknown']) {
    const send = create();
    await send(5, charge(5, 0));
    const before = await send(330, charge(305, 4));
    for (const row of [{ ...paired(135, 115, 3), source },
      { updatedAt: iso(135), socObservation: { ...charge(115, 3), source } }]) {
      const result = await send(350, row);
      assert.equal(result.live, undefined);
      assert.deepEqual(result.rows, before.rows);
      assert.deepEqual(result.periods, before.periods);
      assert.equal(result.cached.updatedAt, iso(305));
    }
    const last = { ...charge(340, 5), source, discharging: false };
    const result = await send(355, null, last);
    assert.equal(result.cached.updatedAt, iso(305));
    assert.deepEqual(result.rows, before.rows);
  }
});

test('corrections keep measured minutes, owner confirmations, exclusions and subsequent stops', async () => {
  const { emptyActual, trackEmptyStations, publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const history = emptyActual();
  history.locations.home = { emptyPeriods: [[at(5), at(365)], [at(425), at(605)]],
    days: { [day]: '00134502'.padEnd(1440, '0') } };
  const row = (s, value) => [at(s), null, null, null, null, value];
  const samples = [row(5, 0), row(115, 2), row(365, 4), row(425, 10), row(535, 11), row(605, 12)];
  const correct = (prior, rows) => trackEmptyStations(prior, {}, at(700), null, null, rows);
  const fixed = correct(history, samples.slice().reverse());
  assert.deepEqual(fixed.locations.home.emptyPeriods, [[at(5), at(115)], [at(425), at(535)]]);
  const home = publicActual(fixed, at(700), 9).locations.home;
  assert.equal(home.days[day].slice(0, 11), '20134502000');
  assert.equal(home.withdrawn[day].slice(0, 11), '01000000110');
  assert.equal(correct(fixed, samples), fixed);
  assert.equal(history.locations.home.emptyPeriods[0][1], at(365));
  assert.equal(history.locations.home.withdrawn, undefined);
  for (const extra of [[row(115, 0)], [row(120, 1)], [row(5, 10)], [row(365, 0)]]) {
    const result = correct(history, [...samples.slice(0, 3), ...extra]);
    assert.equal(result, history);
  }
});
