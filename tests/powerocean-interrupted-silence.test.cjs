const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = s => Date.parse(day + 'T00:00Z') + Math.round(1000 * s);
const iso = s => new Date(at(s)).toISOString();
const neutral = s => ({ updatedAt: iso(s), gridW: 0, homeW: 0, solarW: 0, batteryW: 0 });

async function gateways(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  let now;
  t.mock.method(Date, 'now', () => now);
  return async (socPercent, idle = false) => {
    const db = new Map();
    const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
    const last = { updatedAt: iso(-5), socPercent, discharging: true };
    let prior;
    async function send(s, row) {
      now = at(s);
      const delta = { updatedAt: iso(s), socPercent: 65, inputW: 60, outputW: 0 };
      const devices = { 'dacha:dp3': delta, 'solovky:d2': delta };
      if (row) devices[key] = row;
      const privateFrame = { emittedAt: iso(s), devices, lastKnown: s < 0 ? {} : { [key]: last } };
      const rest = { devices: { [key]: { ...delta, inputW: 500 } } };
      const frame = mergeSources(privateFrame, rest, now);
      const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
      if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
      prior = { privateFrame, frame, cachedPowerOcean };
      const gate = new TelemetryGate({ storage }, {});
      await gate.observeActual(prior);
      const history = await gate.history();
      return { home: publicActual(history, now, 9).locations.home,
        short: publicActual(history, now).locations.home, periods: history.locations.home.emptyPeriods,
        live: frame.devices[key], cachedPowerOcean, rows: [previous, day].flatMap(d => db.get('po-raw-v1:' + d) ?? []) };
    }
    await send(-300, { ...neutral(-305), homeW: 130, batteryW: -130 });
    // The SOC leads its own watts across UTC midnight. Silence starts at +15 s.
    await send(15, { ...neutral(15), ...(idle ? {} : { homeW: 140, batteryW: -140 }),
      socPercent, socUpdatedAt: iso(-5), socObservation: { updatedAt: iso(-5), socPercent } });
    return send;
  };
}

for (const percent of [1, 10]) {
  test(`late neutral watts inside the five-minute wait invalidate silence at ${percent}%`, async t => {
    const start = await gateways(t);
    const packet = neutral(314.999);
    const ordered = await start(percent);
    await ordered(314.999, packet);
    await ordered(315);
    const expected = await ordered(1260);
    assert.equal(expected.home.emptySince, undefined);
    assert.equal(expected.home.days[day].slice(0, 21), '2' + '0'.repeat(20));
    for (const delay of [1, 240, 240.001, 900]) {
      const send = await start(percent);
      const before = await send(315);
      assert.equal(before.home.emptySince, at(-60));
      const arrival = 314.999 + delay;
      const fixed = await send(arrival, packet);
      assert.equal(Boolean(fixed.live), delay <= 240);
      assert.equal(fixed.cachedPowerOcean.updatedAt, iso(-5));
      assert.equal(fixed.home.coverageAt, at(314.999));
      assert.equal(fixed.home.emptySince, undefined);
      assert.equal(fixed.short.atReserve, undefined);
      assert.deepEqual(fixed.periods, []);
      assert.equal(fixed.home.withdrawn[previous].at(-1), '1');
      const stop = Math.floor(arrival / 60);
      assert.equal(fixed.home.withdrawn[day].slice(0, stop + 1), '0' + '1'.repeat(stop - 1) + '0');
      assert.deepEqual(await send(arrival, packet), fixed);
      const final = await send(1260);
      assert.deepEqual(final.rows, expected.rows);
      assert.deepEqual(final.home.days, expected.home.days);
      assert.deepEqual(final.home.coverage, expected.home.coverage);
      assert.deepEqual(final.short, expected.short);
    }
  });

  test(`a late partial watt reading retracts a closed silence estimate at ${percent}% only`, async t => {
    const send = await (await gateways(t))(percent);
    await send(315);
    const closed = await send(440, { updatedAt: iso(430), socPercent: 14, socOnly: true });
    assert.deepEqual(closed.periods, [[at(-5), at(430)]]);
    await send(615, { updatedAt: iso(605), socPercent: 0, socOnly: true });
    const late = { updatedAt: iso(290), homeW: 150 };
    const result = await send(1190, late);
    assert.deepEqual(result.periods, []);
    assert.equal(result.home.emptySince, at(600));
    assert.equal(result.home.days[day].slice(0, 19), '2' + '0'.repeat(9) + '2'.repeat(9));
    assert.equal(result.home.withdrawn[day].slice(0, 7), '0111111');
    assert.deepEqual(await send(1191, late), result);
  });

  test(`a rise after independent watts gives the same history in all delivery orders at ${percent}%`, async t => {
    const start = await gateways(t);
    for (const [power, soc] of [[220, 305], [290, 430]]) {
      const rise = { updatedAt: iso(soc), socPercent: 14, socOnly: true };
      const late = { ...neutral(power), socObservation: rise };
      let expected;
      for (const first of [rise, neutral(power), null]) {
        const send = await start(percent);
        await send(315);
        if (first) await send(440, first);
        const result = await send(455, late);
        assert.deepEqual(result.periods, []);
        assert.equal(result.home.coverageAt, at(soc));
        assert.equal(result.home.days[day].slice(0, 7), '2000000');
        if (expected) assert.deepEqual(result, expected);
        expected = result;
        assert.deepEqual(await send(455, late), result);
      }
    }
  });

  test(`invalid, expired or post-wait watts do not undo a ${percent}% stop`, async t => {
    const send = await (await gateways(t))(percent);
    const before = await send(315);
    for (const patch of [{ retained: true }, { estimated: true }, { source: 'official-api' },
      { socOnly: true }, { updatedAt: iso(289.999) }, { updatedAt: iso(1191) }]) {
      const result = await send(1190, { ...neutral(290), ...patch });
      assert.equal(result.home.emptySince, at(-60));
      assert.deepEqual(result.rows, before.rows);
    }
    const result = await send(1190, neutral(315));
    assert.equal(result.home.emptySince, at(-60));
    assert.equal(result.home.coverageAt, at(315));
  });

  test(`a stop at ${percent}% that reached zero survives late watts even at the current millisecond`, async t => {
    const start = await gateways(t);
    for (const soc of [449.999, 450]) {
      const send = await start(percent);
      await send(315);
      const result = await send(450, { ...neutral(290), socObservation: { updatedAt: iso(soc), socPercent: 0 } });
      assert.equal(result.home.emptySince, at(-60));
      assert.equal(result.short.atReserve, undefined);
      assert.equal(result.home.coverageAt, at(soc));
    }
  });
}

test('a measured idle reserve and a real zero do not depend on silence', async t => {
  const start = await gateways(t);
  for (const percent of [0, 10]) {
    const send = await start(percent, true);
    const initial = await send(30);
    const result = await send(1190, neutral(290));
    assert.equal(initial.home.emptySince, at(-60));
    assert.equal(result.home.emptySince, at(-60));
    assert.equal(result.short.atReserve, percent === 10 ? true : undefined);
  }
});

test('a rise between the two clocks of a measured reserve does not turn it into a silence estimate', async t => {
  const send = await (await gateways(t))(10, true);
  const closed = await send(30, { updatedAt: iso(12), socPercent: 14, socOnly: true });
  assert.deepEqual(closed.periods, [[at(-5), at(12)]]);
  const result = await send(320, { updatedAt: iso(3), homeW: 150 });
  assert.deepEqual(result.periods, closed.periods);
  assert.equal(result.home.days[previous].at(-1), '2');
});

test('a withdrawal preserves measured and protected minutes and leaves the input unchanged', async () => {
  const { emptyActual, replayPowerOcean, publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = { emptySince: at(0), atReserve: true,
    days: { [day]: '0345102'.padEnd(1440, '0') } };
  const low = [at(0), null, null, null, null, 10];
  const late = [at(125), null, 130, null, null, null];
  const now = at(600);
  const fixed = replayPowerOcean(prior, [low, late], now);
  const home = publicActual(fixed, now, 9).locations.home;
  assert.equal(home.days[day].slice(0, 10), '0345102000');
  assert.equal(home.withdrawn[day].slice(0, 11), '10000101110');
  assert.equal(prior.locations.home.emptySince, at(0));
  assert.equal(prior.locations.home.withdrawn, undefined);
  assert.equal(replayPowerOcean(fixed, [low, late], now), fixed);
  for (const extra of [[at(0), null, null, null, null, 1], [at(450), null, null, null, null, 0]]) {
    const kept = replayPowerOcean(prior, [low, late, extra], now);
    assert.equal(kept.locations.home.emptySince, at(0));
  }
});
