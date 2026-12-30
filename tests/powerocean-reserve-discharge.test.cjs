const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = seconds => Date.parse(day + 'T00:00Z') + seconds * 1000;
const iso = seconds => new Date(at(seconds)).toISOString();
const draining = seconds => ({
  updatedAt: iso(seconds), gridW: 0, solarW: 0, homeW: 140, batteryW: -140
});
const idle = { updatedAt: iso(15), socUpdatedAt: iso(0), socPercent: 10,
  gridW: 0, solarW: 0, homeW: 0, batteryW: 0 };

async function gateway(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
  let state, now;
  t.mock.method(Date, 'now', () => now);
  async function observe(seconds, row, last) {
    now = at(seconds);
    const devices = { 'dacha:dp3': { updatedAt: iso(seconds), socPercent: 65, inputW: 70, outputW: 0 } };
    if (row) devices[key] = row;
    const privateFrame = { emittedAt: iso(seconds), devices, lastKnown: last ? { [key]: last } : {} };
    const frame = mergeSources(privateFrame, null, now);
    const cachedPowerOcean = retainPowerOcean(state, privateFrame, now);
    if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
    state = { privateFrame, frame, cachedPowerOcean };
    const gate = new TelemetryGate({ storage }, {});
    await gate.observeActual(state);
    const history = await gate.history();
    return { live: frame.devices[key], raw: history.locations.home,
      short: publicActual(history, now).locations.home, home: publicActual(history, now, 9).locations.home };
  }
  await observe(-55, { ...draining(-65), homeW: 120, batteryW: -120 });
  return observe;
}

for (const delay of [240, 240.001, 900]) {
  test(`PowerOcean discharge delayed ${delay}s ends reserve at its power clock without filling the gap`, async t => {
    const send = await gateway(t);
    await send(20, idle);
    const before = await send(300);
    assert.equal(before.short.atReserve, true);
    assert.equal(before.home.days[day].slice(0, 5), '22222');
    // The earlier SOC belongs to another minute. At the history limit it has expired.
    const packet = { ...draining(125), socUpdatedAt: iso(105), socPercent: 10 };
    const received = await send(125 + delay, packet);
    assert.equal(Boolean(received.live), delay <= 240);
    assert.equal(received.home.coverageAt, at(125));
    assert.deepEqual(received.raw.emptyPeriods, [[at(0), at(125)]]);
    const { home, short } = await send(1050);
    assert.equal(short.atReserve, undefined);
    assert.equal(home.emptySince, undefined);
    assert.equal(home.days[day].slice(0, 17), '222' + '0'.repeat(14));
    assert.equal(home.withdrawn[day].slice(2, 5), '011');
    assert.equal(home.coverage[day].slice(0, 17), '11' + '0'.repeat(15));
    assert.deepEqual(short.days, home.days);
    assert.deepEqual((await send(1060, packet)).home, home);
  });
}

test('invalid, expired or inconclusive watts cannot release a reserve stop', async t => {
  const send = await gateway(t);
  await send(20, idle);
  for (const row of [{ ...draining(125), estimated: true }, { ...draining(125), retained: true },
    { ...draining(125), socOnly: true }, draining(124.999), draining(1026),
    { updatedAt: iso(125), batteryW: -30001 }, { updatedAt: iso(125), homeW: 140 },
    { updatedAt: iso(185), gridW: 0, homeW: 30, solarW: 0, batteryW: 0, socPercent: 10, socUpdatedAt: iso(165) }]) {
    const { short } = await send(1025, row);
    assert.equal(short.atReserve, true);
  }
  const late = { updatedAt: iso(125), batteryW: -140 };
  const fixed = await send(1025, late);
  assert.deepEqual(fixed.raw.emptyPeriods, [[at(0), at(125)]]);
  assert.deepEqual((await send(1025, late)).home, fixed.home);
});

test('a delayed, earlier discharge shortens a closed reserve period but preserves a later empty battery', async t => {
  const send = await gateway(t);
  await send(20, idle);
  await send(510, { updatedAt: iso(500), socOnly: true, socPercent: 11 });
  await send(620, { updatedAt: iso(615), socOnly: true, socPercent: 0 });
  const late = await send(1025, draining(125));
  assert.deepEqual(late.raw.emptyPeriods, [[at(0), at(125)]]);
  assert.equal(late.home.emptySince, at(600));
  assert.equal(late.home.days[day].slice(0, 17), '22200000002222222');
  assert.equal(late.home.coverageAt, at(615));
});

test('reversed fresh deliveries keep the earliest end of a closed reserve period', async t => {
  const send = await gateway(t);
  await send(20, idle);
  await send(225, { updatedAt: iso(200), socOnly: true, socPercent: 11 });
  const earlier = await send(365, draining(125));
  assert.deepEqual(earlier.raw.emptyPeriods, [[at(0), at(125)]]);
  const later = await send(370, draining(230));
  assert.deepEqual(later.raw.emptyPeriods, earlier.raw.emptyPeriods);
});

test('a confirmed import after resumed discharge still separates discharge averages', async () => {
  const { emptyActual, replayPowerOcean, trackEmptyStations } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = { emptySince: at(0), atReserve: true };
  const rows = [[at(0), 0, 0, 0, 0, 10], [at(125), 0, 140, 0, -140, null],
    [at(210), 250, 140, 0, 110, null], [at(330), 255, 140, 0, 115, null]];
  const window = { start: at(-25200), initial: 80, last: 10, at: at(0) };
  prior.dischargeWindows = { [key]: window, 'solovky:d2': window };
  const now = at(600), imports = [];
  const replayed = replayPowerOcean(prior, rows, now, -Infinity, imports);
  const result = trackEmptyStations(replayed, {}, now, null, imports);
  assert.deepEqual(result.dischargeWindows, { 'solovky:d2': window });
  assert.deepEqual(result.locations.home.emptyPeriods, [[at(0), at(125)]]);
});

test('the final paired discharge before silence cannot revoke its own 10% stop', async t => {
  const send = await gateway(t);
  const last = { updatedAt: iso(0), socPercent: 10, discharging: true };
  await send(25, { ...draining(20), socPercent: 10, socUpdatedAt: iso(0) }, last);
  assert.equal((await send(320, null, last)).short.atReserve, true);
  const repeat = await send(700, { updatedAt: iso(350), homeW: 140 }, last);
  assert.equal(repeat.short.atReserve, true);
  assert.equal(repeat.home.emptySince, at(0));
  const discharged = await send(800, draining(400), last);
  assert.deepEqual(discharged.raw.emptyPeriods, [[at(0), at(400)]]);
});

test('replay distinguishes a reserve from 1%, 0%, a later zero, and frozen watts', async () => {
  const { emptyActual, replayPowerOcean, trackEmptyStations } = await import('../cloudflare/ecoflow/actual.mjs');
  const power = s => [at(s), 0, 140, 0, -140, null];
  const charge = (s, v) => [at(s), null, null, null, null, v];
  const prior = emptyActual();
  prior.locations.home = { emptyPeriods: [[at(0), at(700)]] };
  for (const rows of [[charge(0, 0)], [charge(0, 1)], [], [charge(0, 10), charge(300, 0)],
    [charge(0, 10), charge(0, 1)], [charge(0, 10), power(365), power(605)]]) {
    const imports = [];
    const next = replayPowerOcean(prior, [...rows, power(125)], at(1025), -Infinity, imports);
    const result = trackEmptyStations(next, {}, at(1025), null, imports);
    assert.deepEqual(result.locations.home.emptyPeriods, prior.locations.home.emptyPeriods);
  }
});

test('reserve corrections cross UTC midnight without erasing exclusions, owner evidence or the discharge baseline', async () => {
  const { emptyActual, replayPowerOcean, trackEmptyStations, publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = { emptySince: at(-300), atReserve: true, days: {
    [previous]: '0'.repeat(1439) + '3', [day]: '045'.padEnd(1440, '0')
  } };
  prior.dischargeWindows = { [key]: { initial: 80, start: at(-25500), at: at(-300), last: 10 } };
  const rows = [[at(-300), 0, 0, 0, 0, 10], [at(-125), 0, 140, 0, -140, null]];
  const now = at(420), imports = [];
  const next = replayPowerOcean(prior, rows, now, -Infinity, imports);
  const result = trackEmptyStations(next, {}, now, null, imports);
  assert.deepEqual(result.locations.home.emptyPeriods, [[at(-300), at(-125)]]);
  const home = publicActual(result, now, 9).locations.home;
  assert.equal(home.days[previous].slice(-5), '22203');
  assert.equal(home.days[day].slice(0, 7), '0450000');
  assert.equal(home.withdrawn[day].slice(0, 7), '1001111');
  assert.deepEqual(result.dischargeWindows, prior.dischargeWindows);
  assert.equal(prior.locations.home.emptySince, at(-300));
});
