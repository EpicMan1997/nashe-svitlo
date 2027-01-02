const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = s => Date.parse(day + 'T00:00Z') + Math.round(s * 1000);
const iso = s => new Date(at(s)).toISOString();
const charge = (s, socPercent) => ({ updatedAt: iso(s), socPercent });
const idle = (power, soc, value) => ({
  ...charge(power, value), socUpdatedAt: iso(soc), socObservation: charge(soc, value),
  gridW: 0, homeW: 0, solarW: 0, batteryW: 0
});

async function scenarios(t, low) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  let now;
  t.mock.method(Date, 'now', () => now);
  return async () => {
    const db = new Map();
    const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
    let prior;
    async function send(s, row) {
      now = at(s);
      const peer = { ...charge(s, 65), inputW: 80, outputW: 60 };
      const devices = { 'dacha:dp3': peer, 'solovky:d2': peer };
      if (row) devices[key] = row;
      const privateFrame = { emittedAt: iso(s), devices,
        lastKnown: row ? {} : { [key]: { ...charge(-5, low), discharging: true } } };
      const frame = mergeSources(privateFrame, { devices: { [key]: peer } }, now);
      const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
      if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
      prior = { privateFrame, frame, cachedPowerOcean };
      const gate = new TelemetryGate({ storage }, {});
      await gate.observeActual(prior);
      const history = await gate.history();
      return { home: publicActual(history, now, 9).locations.home, periods: history.locations.home.emptyPeriods,
        live: frame.devices[key], cachedPowerOcean, rows: db.get('po-raw-v1:' + day) };
    }
    await send(-300, { updatedAt: iso(-305), batteryW: -130 });
    // The last pair spans UTC midnight. The five-minute wait ends at +315 s.
    await send(15, { ...idle(15, -5, low), homeW: 140, batteryW: -140 });
    return send;
  };
}

for (const low of [1, 10]) {
  test(`later SOC in a delayed pair cannot hide contact during the ${low}% wait`, async t => {
    const start = await scenarios(t, low);
    const packet = idle(300, 320, low + 2);
    const ordered = await start();
    await ordered(330, packet);
    const expected = await ordered(1260);
    assert.equal(expected.home.days[day].slice(0, 21), '2' + '0'.repeat(20));
    for (const delay of [900, 260.001, 260, 240.001, 240]) {
      const send = await start();
      assert.equal((await send(330)).home.emptySince, at(-60));
      const result = await send(300 + delay, packet);
      assert.equal(Boolean(result.live), delay <= 240);
      assert.equal(result.cachedPowerOcean.updatedAt, iso(320));
      assert.equal(result.home.coverageAt, at(320));
      assert.equal(result.home.emptySince, undefined);
      assert.deepEqual(result.periods, []);
      assert.equal(result.home.withdrawn[previous].at(-1), '1');
      const completed = Math.floor((300 + delay) / 60);
      assert.equal(result.home.withdrawn[day].slice(0, completed + 1), '0' + '1'.repeat(completed - 1) + '0');
      assert.deepEqual(await send(300 + delay, packet), result);
      const final = await send(1260);
      assert.deepEqual(final.rows, expected.rows);
      assert.deepEqual(final.home.days, expected.home.days);
      assert.deepEqual(final.home.coverage, expected.home.coverage);
    }
  });

  test(`the ${low}% wait is interrupted even if the paired SOC already closed the estimate`, async t => {
    const send = await (await scenarios(t, low))();
    await send(330);
    const closed = await send(350, charge(320, low + 2));
    assert.deepEqual(closed.periods, [[at(-5), at(320)]]);
    await send(615, { ...charge(605, 0), socOnly: true });
    const packet = idle(300, 320, low + 2);
    const result = await send(1200, packet);
    assert.deepEqual(result.periods, []);
    assert.equal(result.home.emptySince, at(600));
    assert.equal(result.cachedPowerOcean.updatedAt, iso(605));
    assert.equal(result.cachedPowerOcean.socPercent, 0);
    assert.equal(result.home.days[day].slice(0, 20), '2' + '0'.repeat(9) + '2'.repeat(10));
    assert.equal(result.home.withdrawn[day].slice(0, 5), '01111');
    assert.deepEqual(await send(1200, packet), result);
  });
}

test('expired, reused or post-wait watts and earlier or low SOC do not invalidate silence', async t => {
  const start = await scenarios(t, 10);
  for (const row of [idle(315, 320, 12), idle(300, 300, 12), idle(310, 300, 12),
    idle(300, 320, 10), idle(300, 320, 0), idle(299.999, 320, 12),
    { ...idle(300, 320, 12), source: 'official-api' },
    ...['retained', 'estimated', 'socOnly'].map(flag => ({ ...idle(300, 320, 12), [flag]: true }))]) {
    const send = await start();
    await send(330);
    assert.equal((await send(1200, row)).home.emptySince, at(-60));
  }
});

test('watts one millisecond before the cutoff interrupt the wait even with SOC at the cutoff', async t => {
  const send = await (await scenarios(t, 10))();
  await send(330);
  assert.equal((await send(1200, idle(314.999, 315, 12))).home.emptySince, undefined);
});

test('a disputed closing SOC or a pair spanning separate periods cannot retract the first stop', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  const periods = [[at(-5), at(320)]];
  prior.locations.home = { emptyPeriods: periods, emptySince: at(325) };
  const soc = (s, value) => [at(s), null, null, null, null, value];
  const rows = [soc(-5, 10), [at(15), 0, 140, 0, -140, 10, at(-5)], soc(320, 12), soc(325, 0)];
  for (const [stamp, value] of [[320, 11], [320, 0], [325, 0], [330, 12]]) {
    const pair = [at(300), 0, 0, 0, 0, value, at(stamp)];
    const home = replayPowerOcean(prior, [...rows, pair], at(1200)).locations.home;
    assert.deepEqual(home.emptyPeriods, periods);
    assert.equal(home.emptySince, at(325));
  }
});
