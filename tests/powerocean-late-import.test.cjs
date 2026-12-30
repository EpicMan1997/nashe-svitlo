const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = seconds => Date.parse(day + 'T00:00Z') + seconds * 1000;
const iso = seconds => new Date(at(seconds)).toISOString();
const imported = seconds => ({
  updatedAt: iso(seconds), gridW: 400, homeW: 180, solarW: 0, batteryW: 220,
  socUpdatedAt: iso(seconds - 20), socPercent: 12
});
const watts = seconds => [at(seconds), 400, 180, 0, 220, null];

async function gateway(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
  let now, state;
  t.mock.method(Date, 'now', () => now);
  return async (seconds, row, last) => {
    now = at(seconds);
    const devices = { 'dacha:dp3': { updatedAt: iso(seconds), socPercent: 60, inputW: 50, outputW: 0 } };
    if (row) devices[key] = row;
    const privateFrame = { emittedAt: iso(seconds), devices, lastKnown: last ? { [key]: last } : {} };
    const frame = mergeSources(privateFrame, null, now);
    const cachedPowerOcean = retainPowerOcean(state, privateFrame, now);
    if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
    state = { privateFrame, frame, cachedPowerOcean };
    const gate = new TelemetryGate({ storage }, {});
    await gate.observeActual(state);
    const history = await gate.history();
    return {
      live: frame.devices[key], raw: history.locations.home,
      short: publicActual(history, now).locations.home,
      home: publicActual(history, now, 9).locations.home
    };
  };
}

for (const percent of [10, 1, 0]) {
  test(`corroborated late import ends the ${percent}% projection on the first power clock`, async t => {
    const send = await gateway(t);
    const low = { updatedAt: iso(0), socPercent: percent, discharging: true };
    const observe = (seconds, row) => send(seconds, row, low);
    await send(-55, { updatedAt: iso(-65), gridW: 0, homeW: 120, batteryW: -120, solarW: 0 });
    await observe(5, { ...low, socOnly: true });
    const stopped = await observe(720);
    assert.equal(stopped.home.emptySince, at(0));
    assert.equal(stopped.home.days[day].slice(0, 12), '2'.repeat(12));
    assert.equal(stopped.short.atReserve, percent === 10 ? true : undefined);
    const late = imported(135);
    // Reversed arrival order. The older packet reaches the 15-minute limit exactly.
    await observe(1000, imported(255));
    for (const row of [imported(255), { ...late, retained: true }, { ...late, estimated: true },
      { ...late, updatedAt: iso(134.999) }, { ...late, updatedAt: iso(1036) }]) {
      const pending = await observe(1035, row);
      assert.equal(pending.home.emptySince, at(0));
      assert.equal(pending.home.coverageAt, at(255));
    }
    const { live, raw, short, home } = await observe(1035, late);
    assert.equal(live, undefined);
    assert.equal(raw.days[day].slice(0, 6), '001110');
    assert.equal(home.coverageAt, at(255));
    assert.equal(home.coverage[day].slice(0, 6), '111100');
    assert.equal(home.days[day].slice(0, 17), '22111' + '0'.repeat(12));
    assert.equal(home.withdrawn[day].slice(2, 18), '000' + '1'.repeat(12) + '0');
    assert.equal(home.emptySince, undefined);
    assert.equal(short.atReserve, undefined);
    assert.deepEqual(short.days, home.days);
    assert.deepEqual(raw.emptyPeriods, [[at(0), at(135)]]);
    assert.deepEqual((await observe(1050, imported(255))).home, home);
    assert.deepEqual((await observe(1200)).home, home);
  });
}

test('a fresh rise preceding a corroborated import still wins across a minute boundary', async t => {
  const observe = await gateway(t);
  await observe(-20, imported(-90));
  await observe(5, { updatedAt: iso(0), socOnly: true, socPercent: 0 });
  const { raw, home } = await observe(200, { ...imported(125), socUpdatedAt: iso(115) });
  assert.deepEqual(raw.emptyPeriods, [[at(0), at(115)]]);
  assert.equal(home.days[day].slice(0, 4), '2110');
});

async function replay(prior, rows, now) {
  const { replayPowerOcean, trackEmptyStations } = await import('../cloudflare/ecoflow/actual.mjs');
  const imports = [];
  const history = replayPowerOcean(prior, rows, now, -Infinity, imports);
  return trackEmptyStations(history, {}, now, null, imports);
}

test('an earlier import shortens a closed period without withdrawing a later depletion', async () => {
  const { emptyActual, publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = {
    emptyPeriods: [[at(-300), at(300)]], emptySince: at(360), atReserve: true,
    days: { [previous]: '0'.repeat(1437) + '345', [day]: '00002'.padEnd(1440, '0') }
  };
  const rows = [-225, 15].map(watts);
  const result = await replay(prior, rows, at(540));
  const home = publicActual(result, at(540), 9).locations.home;
  assert.equal(home.days[previous].slice(-5), '21345');
  assert.equal(home.days[day].slice(0, 9), '100020222');
  assert.equal(home.withdrawn[day].slice(0, 9), '011100000');
  assert.equal(home.emptySince, at(360));
  assert.equal(result.locations.home.atReserve, true);
  assert.deepEqual(result.locations.home.emptyPeriods, [[at(-300), at(-225)]]);
  assert.deepEqual(prior.locations.home.emptyPeriods, [[at(-300), at(300)]]);
  assert.equal(await replay(result, rows, at(540)), result);
});

test('only an independent, corroborated import after depletion can end the projection', async () => {
  const { emptyActual, publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = { emptySince: at(30), atReserve: true };
  for (const times of [[-90, 30], [60, 60], [65, 115], [65, 305.001], [60, 180, 300, 420, 540]]) {
    const result = await replay(prior, times.map(watts), at(600));
    assert.equal(result.locations.home.emptySince, at(30));
    assert.equal(publicActual(result, at(600)).locations.home.atReserve, true);
  }
  const interrupted = [watts(-90), watts(45), [at(55), 0, 180, 0, -180, null]];
  const superseded = await replay(prior, interrupted, at(600));
  assert.equal(superseded.locations.home.days[day][0], '2');
  assert.equal(superseded.locations.home.emptySince, at(30));
  const released = await replay(prior, [-90, 30.001].map(watts), at(600));
  assert.deepEqual(released.locations.home.emptyPeriods, [[at(30), at(30.001)]]);
  assert.equal(publicActual(released, at(600)).locations.home.days[day].slice(0, 3), '100');
});

test('replaying an existing import separates discharge averages and keeps later baselines', async () => {
  const { emptyActual, replayPowerOcean, dischargeWindows, meanDischarge } =
    await import('../cloudflare/ecoflow/actual.mjs');
  const rows = [135, 255].map(watts);
  const prior = replayPowerOcean(emptyActual(), rows, at(600));
  Object.assign(prior.locations.home, { emptySince: at(0), atReserve: true });
  const baseline = { start: at(-7 * 3600), initial: 94, last: 10, at: at(0) };
  prior.dischargeWindows = { [key]: baseline, 'dacha:dp3': baseline };
  assert.equal(meanDischarge(prior, at(600))[key], 12);
  const corrected = await replay(prior, rows, at(600));
  assert.deepEqual(corrected.dischargeWindows, { 'dacha:dp3': baseline });
  assert.equal(prior.dischargeWindows[key], baseline);
  const frame = { devices: { [key]: {
    updatedAt: iso(720), gridW: 0, homeW: 180, batteryW: -180, operation: 'discharging', socPercent: 9
  } } };
  const resumed = dischargeWindows(corrected, frame, at(720));
  assert.equal(resumed.dischargeWindows[key].start, at(720));
  assert.equal(meanDischarge(resumed, at(720))[key], undefined);
  const newer = { ...prior, dischargeWindows: resumed.dischargeWindows };
  assert.deepEqual((await replay(newer, rows, at(720))).dischargeWindows, resumed.dischargeWindows);
});
