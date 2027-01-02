const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15';
const at = s => Date.parse(day + 'T00:00Z') + Math.round(s * 1000);
const iso = s => new Date(at(s)).toISOString();
const charge = (s, socPercent) => ({ updatedAt: iso(s), socPercent });
const packet = (power, soc, value, watts = 0) => ({
  ...charge(power, value), socUpdatedAt: iso(soc), socObservation: charge(soc, value),
  gridW: Math.max(0, watts), homeW: Math.max(0, -watts), solarW: 0, batteryW: watts
});

async function gateway(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  let now;
  t.mock.method(Date, 'now', () => now);
  return () => {
    const db = new Map();
    const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
    let prior;
    return async (s, row, last) => {
      now = at(s);
      const devices = { 'dacha:dp3': charge(s, 60) };
      if (row) devices[key] = row;
      const privateFrame = { emittedAt: iso(s), devices, lastKnown: last ? { [key]: last } : {} };
      const rest = { devices: { [key]: { ...charge(s, 90), inputW: 450, outputW: 100 } } };
      const frame = mergeSources(privateFrame, rest, now);
      const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
      if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
      prior = { privateFrame, frame, cachedPowerOcean };
      const gate = new TelemetryGate({ storage }, {});
      await gate.observeActual(prior);
      const history = await gate.history();
      return { home: publicActual(history, now, 9).locations.home, live: frame.devices[key],
        cache: cachedPowerOcean, periods: history.locations.home.emptyPeriods,
        rows: ['2027-01-14', day].flatMap(d => db.get('po-raw-v1:' + d) ?? []) };
    };
  };
}

for (const [low, direction] of [[0, 1], [1, 1], [10, 1], [10, -1]]) {
  test(`late SOC after ${low}% corrects a stop closed by ${direction > 0 ? 'import' : 'discharge'} before its paired SOC`, async t => {
    const start = await gateway(t);
    for (const skew of [0.001, 15, 30]) {
      const earlier = packet(135, 115, low + 2 * direction);
      const ordered = start(), delayed = start();
      for (const send of [ordered, delayed]) {
        await send(-55, { updatedAt: iso(-65), batteryW: -120 });
        await send(20, packet(20, 5, low));
        await send(320, null, { ...charge(5, low), discharging: true });
        if (send === ordered) await send(330, earlier);
        // The watts end the projection in minute 5. SOC can fall in minute 6.
        await send(390, packet(355, 355 + skew, low + 4 * direction, 400 * direction));
        await send(490, packet(475, 485, low + 5 * direction, 450 * direction));
      }
      const expected = await ordered(1015);
      const before = await delayed(1015);
      assert.deepEqual(expected.periods, [[at(5), at(115)]]);
      assert.deepEqual(before.periods, [[at(5), at(355)]]);
      assert.equal(before.home.days[day].slice(0, 5), '22222');
      const result = await delayed(1015, earlier);
      assert.equal(result.live, undefined);
      assert.equal(result.cache.updatedAt, iso(485));
      assert.deepEqual(result.rows, expected.rows);
      assert.deepEqual(result.periods, expected.periods);
      assert.equal(result.home.days[day].slice(0, 8), direction > 0 ? '20000111' : '20000222');
      assert.equal(result.home.withdrawn[day].slice(1, 6), '11110');
      assert.deepEqual(result.home, expected.home);
      assert.deepEqual(await delayed(1015, earlier), result);
    }
  });
}

test('a corroborated late import across UTC midnight corrects the period on its first replay', async t => {
  const start = await gateway(t);
  for (const flat of [true, false]) {
    const send = start();
    await send(-340, packet(-340, -355, 0));
    const pending = await send(340, packet(-225, -245, flat ? 4 : 2));
    assert.equal(pending.home.emptySince, at(-360));
    await send(440, packet(115, 125, flat ? 4 : 6, 450));
    const first = packet(-5, 10, 4, 400);
    // The earlier rise reaches the replay limit now. A retry would be too late.
    const result = await send(655, first);
    assert.deepEqual(result.periods, [[at(-355), at(-245)]]);
    // Preserve an independently established SOC trend. A flat series leaves a gap.
    assert.equal(result.home.days['2027-01-14'].slice(-6), flat ? '200001' : '211111');
    assert.equal(result.home.days[day].slice(0, 3), flat ? '110' : '111');
    assert.equal(result.home.coverageAt, at(125));
    assert.deepEqual(await send(656, first), result);
  }
});

test('a delayed import with earlier paired SOC needs a distinct rise inside the replay window', async t => {
  const start = await gateway(t);
  for (const skew of [-30, -15, -0.001]) {
    const send = start();
    await send(20, packet(20, 5, 0));
    await send(800, packet(535, 545, 6, 450));
    const before = await send(850, packet(415, 415 + skew, 4, 400));
    assert.deepEqual(before.periods, [[at(5), at(415)]]);
    const earlier = packet(135, 115, 2);
    for (const patch of [{ retained: true }, { estimated: true }, { source: 'official-api' },
      { socChoice: { conflict: true } }, packet(135, 114.999, 2)]) {
      const rejected = await send(1015, { ...earlier, ...patch });
      assert.deepEqual(rejected.periods, before.periods);
    }
    const result = await send(1015, earlier);
    assert.deepEqual(result.periods, [[at(5), at(115)]]);
    assert.equal(result.home.days[day].slice(0, 9), '200000111');
    assert.equal(result.home.withdrawn[day].slice(1, 7), '111110');
    assert.equal(result.home.coverageAt, at(545));
    assert.equal(result.home.coverage[day].slice(0, 10), '1100001110');
    assert.deepEqual(await send(1015, earlier), result);
  }
});

test('an independent SOC between the paired charge and import confirms the earlier rise in either order', async t => {
  const start = await gateway(t);
  const first = packet(245, 225, 4, 410), second = packet(365, 375, 4, 420);
  const confirmation = charge(242, 4);
  const ordered = start();
  await ordered(5, charge(5, 0));
  await ordered(245, first);
  await ordered(250, confirmation);
  await ordered(380, second);
  const expected = await ordered(1125);
  assert.deepEqual(expected.periods, [[at(5), at(225)]]);
  assert.equal(expected.home.days[day].slice(0, 7), '2220111');
  for (const [a, b] of [[first, confirmation], [confirmation, first]]) {
    const send = start();
    await send(5, charge(5, 0));
    await send(735, second);
    await send(840, a);
    const result = await send(1125, b);
    assert.deepEqual(result.rows, expected.rows);
    assert.deepEqual(result.periods, expected.periods);
    // The delayed sequence also has to retract the longer open projection.
    const projected = Math.floor((b === first ? 1125 : 840) / 60);
    const mask = '1111000'.padEnd(projected, '1').padEnd(1440, '0');
    assert.deepEqual(result.home, { ...expected.home, withdrawn: { [day]: mask } });
    assert.deepEqual(await send(1126, b), result);
  }
});

test('the paired SOC alone, expired or separated by a low reading cannot shorten a late import', async t => {
  const start = await gateway(t);
  for (const [arrival, extra] of [[1125, [charge(225, 4)]], [1125.001, [charge(242, 4)]],
    [1125, [charge(235, 1), charge(242, 4)]], [1125, [charge(246, 4)]]]) {
    const send = start();
    await send(5, charge(5, 0));
    await send(735, packet(365, 375, 4, 420));
    await send(840, packet(245, 225, 4, 410));
    for (const row of extra) await send(arrival, row);
    const result = await send(arrival);
    assert.deepEqual(result.periods, [[at(5), at(245)]]);
    assert.equal(result.home.days[day].slice(0, 7), '2222111');
  }
});

test('recovery needs an undisputed pair, with no intervening low or reversal', async () => {
  const { emptyActual, trackEmptyStations } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = { emptyPeriods: [[at(5), at(305)]] };
  const soc = (s, v) => [at(s), null, null, null, null, v];
  const pair = (s, v = 4) => [at(305), 400, 0, 0, 400, v, at(s)];
  const correct = rows => trackEmptyStations(prior, {}, at(1015), null, null,
    [soc(5, 0), soc(115, 2), ...rows]);
  for (const rows of [[pair(335.001)], [soc(320, 4), [at(305), 400, 0, 0, 400, null]],
    [[...soc(305, 4), at(320)]], [pair(320, 0)], [pair(320), soc(320, 3)],
    [pair(320), soc(305, 0), soc(305, 4)], [pair(320), soc(315, 1)],
    [pair(320), soc(315, 2), soc(315, 3)], [pair(320), soc(115, 0)],
    [pair(290), soc(295, 1)], [pair(290), soc(295, 2), soc(295, 3)]]) {
    assert.equal(correct(rows), prior);
  }
  assert.deepEqual(correct([pair(335)]).locations.home.emptyPeriods, [[at(5), at(115)]]);
  assert.deepEqual(prior.locations.home.emptyPeriods, [[at(5), at(305)]]);
});
