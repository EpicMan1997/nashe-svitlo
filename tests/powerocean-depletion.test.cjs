const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = seconds => Date.parse(day + 'T00:00Z') + seconds * 1000;
const iso = seconds => new Date(at(seconds)).toISOString();
const reading = (power, soc, socPercent) => ({
  updatedAt: iso(power), batteryW: 0, socUpdatedAt: iso(soc), socPercent
});

async function gateway(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
  let now, state;
  t.mock.method(Date, 'now', () => now);
  return async (seconds, row, lastKnown = {}, peers = {}) => {
    now = at(seconds);
    const devices = row ? { ...peers, [key]: row } : peers;
    const privateFrame = { emittedAt: iso(seconds), devices, lastKnown };
    const frame = mergeSources(privateFrame, null, now);
    const cachedPowerOcean = retainPowerOcean(state, privateFrame, now);
    if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
    state = { privateFrame, frame, cachedPowerOcean };
    // Reload persisted history so that ordering cannot depend on process memory.
    const gate = new TelemetryGate({ storage }, {});
    await gate.observeActual(state);
    return publicActual(await gate.history(), now, 9).locations.home;
  };
}

test('PowerOcean depletion starts on the SOC minute, including across UTC midnight', async t => {
  const observe = await gateway(t);
  const home = await observe(15, reading(10, -5, 0));
  assert.equal(home.emptySince, at(-60));
  assert.equal(home.days[previous].at(-1), '2');
  assert.equal(home.coverageAt, at(10));
  assert.equal(home.coverage[previous].at(-1), '1');
});

test('a delayed zero on newer watts cannot reopen depletion or fill the following gap', async t => {
  const observe = await gateway(t);
  await observe(75, reading(70, 55, 0));
  await observe(130, reading(115, 125, 3));
  const late = reading(140, 110, 0);
  await observe(145, late);
  await observe(150, late);
  const home = await observe(480);
  assert.equal(home.emptySince, undefined);
  assert.equal(home.days[day].slice(0, 8), '22000000');
  assert.equal(home.coverage[day].slice(0, 8), '11000000');
  assert.equal(home.coverageAt, at(140));
});

test('a rise on either side of a minute boundary ends depletion on its own clock', async t => {
  const observe = await gateway(t);
  await observe(10, reading(5, 5, 0));
  await observe(140, reading(130, 115, 2));
  await observe(190, reading(175, 185, 0));
  await observe(310, reading(295, 305, 2));
  const home = await observe(420);
  assert.equal(home.days[day].slice(0, 7), '2002200');
  assert.equal(home.emptySince, undefined);
});

test('depletion orders observations within a minute before projecting whole minutes', async () => {
  const { emptyActual, trackEmptyStations, publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const update = (p, row) => trackEmptyStations(p, { devices: { [key]: row } }, at(200));
  const active = update(emptyActual(), reading(75, 80, 0));
  for (const soc of [79, 80]) assert.equal(update(active, reading(95, soc, 2)), active);
  const closed = update(active, reading(100, 105, 2));
  assert.equal(closed.locations.home.emptySince, null);
  for (const soc of [80, 104, 105]) assert.equal(update(closed, reading(110, soc, 0)), closed);
  assert.equal(publicActual(closed, at(200)).locations.home.days[day]?.[1] ?? '0', '0');
  assert.equal(publicActual(update(closed, reading(119, 118, 0)), at(200)).locations.home.emptySince, at(60));
});

test('charging watts have their own recovery time and cannot predate the empty SOC', async () => {
  const { emptyActual, trackEmptyStations, publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const update = (p, row) => trackEmptyStations(p, { devices: { [key]: row } }, at(240));
  const charge = power => ({ updatedAt: iso(power), gridW: 300, operation: 'charging' });
  const active = update(emptyActual(), reading(75, 80, 0));
  assert.equal(update(active, charge(79)), active);
  assert.equal(update(active, { ...charge(121), poPowerStuck: true }), active);
  const closed = update(active, charge(125));
  assert.equal(update(closed, reading(145, 124, 0)), closed);
  assert.equal(publicActual(closed, at(240)).locations.home.days[day].slice(0, 4), '0200');
});

test('an expired charge cannot become current through fresh watts or a repeated lastKnown', async t => {
  const observe = await gateway(t);
  const stale = { ...reading(380, 359, 0), discharging: true };
  const home = await observe(600, stale, { [key]: stale });
  assert.equal(home.emptySince, undefined);
  assert.equal(home.coverageAt, at(380));
  const open = await observe(600, reading(380, 360, 0));
  assert.equal(open.emptySince, at(360));
  for (const patch of [{ retained: true }, { estimated: true }, { socUpdatedAt: null },
    { socUpdatedAt: iso(601) }, { socUpdatedAt: iso(359) }, { socChoice: { conflict: true } }]) {
    const invalid = await observe(600, { ...reading(385, 380, 3), ...patch });
    assert.equal(invalid.emptySince, at(360));
  }
});

test('an independent fresh rise ends depletion even when it cannot be paired with watts', async t => {
  const observe = await gateway(t);
  await observe(75, reading(55, 55, 0));
  const packet = patch => ({ updatedAt: iso(100), batteryW: 0,
    socObservation: { updatedAt: iso(185), socPercent: 3, ...patch } });
  for (const patch of [{ retained: true }, { estimated: true }, { updatedAt: iso(201) }]) {
    assert.equal((await observe(200, packet(patch))).emptySince, at(0));
  }
  const home = await observe(200, packet({}));
  assert.equal(home.emptySince, undefined);
  assert.equal(home.coverageAt, at(185));
  assert.equal(home.days[day].slice(0, 4), '2220');
  const delayed = await observe(220, reading(190, 175, 0));
  assert.equal(delayed.emptySince, undefined);
});

test('a more recent SOC blocks a delayed zero even before the first empty period', async t => {
  const observe = await gateway(t);
  await observe(130, reading(115, 125, 3));
  const home = await observe(145, reading(140, 110, 0));
  assert.equal(home.emptySince, undefined);
  assert.equal(home.coverageAt, at(140));
  assert.equal((await observe(155, reading(140, 150, 0))).emptySince, at(120));
});

for (const [kind, row] of [['expired', { updatedAt: iso(359) }], ['retained', { updatedAt: iso(590), retained: true }]]) {
  test(`${kind} lastKnown zero cannot start an outage while only a peer is reporting`, async t => {
    const observe = await gateway(t);
    const peers = { 'dacha:dp3': { updatedAt: iso(600), socPercent: 50, inputW: 0, outputW: 100 } };
    const last = { [key]: { ...row, socPercent: 0, discharging: true } };
    const home = await observe(600, null, last, peers);
    assert.equal(home.emptySince, undefined);
    assert.doesNotMatch(home.days[day] ?? '', /[12]/);
  });
}

test('PowerOcean discharge duration and completed average follow SOC through repeated watts', async () => {
  const { emptyActual, trackEmptyStations, dischargeWindows, meanDischarge } =
    await import('../cloudflare/ecoflow/actual.mjs');
  let history = emptyActual();
  const step = (power, soc, percent) => {
    const frame = { devices: { [key]: { ...reading(power, soc, percent), batteryW: -100, operation: 'discharging' } } };
    const now = at(Math.max(power, soc));
    history = dischargeWindows(trackEmptyStations(history, frame, now), frame, now);
  };
  for (let i = 0; i <= 42; i++) {
    const soc = 55 + 600 * i;
    step(soc + (i === 42 ? 15 : -10), soc, 84 - 2 * i);
    if (i === 36) assert.deepEqual(meanDischarge(history, at(soc)), {});
  }
  const end = 55 + 7 * 3600;
  assert.deepEqual(history.dischargeWindows[key], { start: at(55), initial: 84, at: at(end), last: 0 });
  step(end + 25, end, 0);
  assert.equal(meanDischarge(history, at(end + 3600))[key], 12);
});

test('an older or duplicate SOC on newer watts cannot extend or reset a discharge window', async () => {
  const { emptyActual, dischargeWindows } = await import('../cloudflare/ecoflow/actual.mjs');
  const update = (p, row) => dischargeWindows(p, { devices: { [key]: { ...row, operation: 'discharging' } } }, at(300));
  const initial = update(emptyActual(), reading(100, 100, 40));
  for (const row of [reading(110, 100, 40), reading(110, 99, 41), reading(110, 99, 45),
    reading(285, 301, 30), { ...reading(120, 125, 30), socUpdatedAt: null }]) {
    assert.deepEqual(update(initial, row).dischargeWindows, initial.dischargeWindows);
  }
  assert.equal(update(initial, reading(100, 120, 39)).dischargeWindows[key].at, at(120));
});

test('a later SOC cannot advance the time of older grid evidence', async () => {
  const { emptyActual, dischargeWindows } = await import('../cloudflare/ecoflow/actual.mjs');
  const window = { start: at(5), initial: 41, at: at(100), last: 40 };
  const prior = { ...emptyActual(), dischargeWindows: { [key]: window } };
  const update = power => dischargeWindows(prior, { devices: { [key]: {
    ...reading(power, 110, 39), gridW: 300, operation: 'charging'
  } } }, at(120)).dischargeWindows[key];
  assert.deepEqual(update(90), { ...window, at: at(110), last: 39 });
  assert.equal(update(115), undefined);
});

test('newer lastKnown and conflicting SOCs cannot seed a false depletion', async t => {
  const observe = await gateway(t);
  for (const soc of [120, 155]) {
    const home = await observe(160, reading(135, 120, 0), {
      [key]: { updatedAt: iso(soc), socPercent: 5, discharging: false }
    });
    assert.equal(home.emptySince, undefined);
  }
});

test('a conflicting zero stays rejected on subsequent cycles with the same SOC clock', async t => {
  const observe = await gateway(t);
  await observe(100, reading(100, 95, 10));
  for (const power of [103, 110, 120]) {
    const home = await observe(power + 5, reading(power, 95, 0));
    assert.equal(home.emptySince, undefined);
    assert.equal(home.coverageAt, at(power));
  }
  assert.equal((await observe(165, reading(160, 155, 0))).emptySince, at(120));
});

test('a fresh independent SOC without live watts can complete, but cannot start, an average', async t => {
  const { emptyActual, meanDischarge } = await import('../cloudflare/ecoflow/actual.mjs');
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const now = at(7 * 3600 + 5);
  t.mock.method(Date, 'now', () => now);
  const privateFrame = { emittedAt: iso(7 * 3600 + 5), devices: { [key]: {
    updatedAt: iso(6 * 3600), batteryW: -100, socObservation: { updatedAt: iso(7 * 3600), socPercent: 0 }
  } } };
  const frame = mergeSources(privateFrame, null, now);
  assert.equal(frame.devices[key], undefined);
  frame.cachedPowerOcean = retainPowerOcean(null, privateFrame, now);
  for (const started of [false, true]) {
    const prior = emptyActual();
    if (started) prior.dischargeWindows = { [key]: { start: at(0), at: at(7 * 3600 - 120), initial: 84, last: 2 } };
    const gate = new TelemetryGate({ storage: { get: async k => k === 'actual-v1' ? prior : undefined,
      put: async () => {} } }, {});
    await gate.observeActual({ frame, privateFrame, cachedPowerOcean: frame.cachedPowerOcean });
    const result = await gate.history();
    assert.deepEqual(meanDischarge(result, now + 3600000), started ? { [key]: 12 } : {});
    if (!started) assert.equal(result.dischargeWindows[key], undefined);
  }
});

test('Home reserve ends on the first newer SOC or power evidence, never on an older SOC', async () => {
  const { emptyActual, trackEmptyStations, publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = { days: { [previous]: '0'.repeat(1439) + '2' } };
  const update = (history, power, soc, percent, extra) => trackEmptyStations(history, {
    devices: { [key]: { ...reading(power, soc, percent), gridW: 0, operation: 'holding', ...extra } }
  }, at(210));
  const stopped = update(prior, 70, 55, 10);
  assert.equal(publicActual(stopped, at(210)).locations.home.atReserve, true);
  for (const percent of [0, 9, 11]) assert.equal(update(stopped, 75, 50, percent), stopped);
  for (const percent of [9, 11]) {
    const closed = update(stopped, 130, 115, percent);
    assert.equal(closed.locations.home.atReserve, false);
    assert.equal(publicActual(closed, at(210)).locations.home.days[day].slice(0, 3), '200');
  }
  const grid = update(stopped, 115, 130, 11, { gridW: 200 });
  assert.equal(publicActual(grid, at(210)).locations.home.days[day].slice(0, 3), '200');
  const resumed = update(stopped, 125, 110, 10, { batteryW: -80, operation: 'discharging' });
  assert.equal(publicActual(resumed, at(210)).locations.home.days[day].slice(0, 3), '220');
});

test('a separate 10% observation cannot borrow idle watts to infer a reserve stop', async t => {
  const observe = await gateway(t);
  await observe(5, { updatedAt: iso(0), batteryW: -80, gridW: 0, homeW: 80, solarW: 0 });
  const home = await observe(190, { updatedAt: iso(110), batteryW: 0, gridW: 0, solarW: 0,
    socObservation: { updatedAt: iso(185), socPercent: 10 } });
  assert.equal(home.emptySince, undefined);
  assert.equal(home.coverageAt, at(185));
  assert.equal(home.days[day].slice(0, 3), '200');
});

test('a late rise retracts the projected tail already visible at Kyiv midnight', async t => {
  const observe = await gateway(t);
  const midnight = 22 * 3600;
  const charge = (packet, soc, percent) => ({ updatedAt: iso(midnight + packet),
    socUpdatedAt: iso(midnight + soc), socPercent: percent, socOnly: true });
  await observe(midnight - 175, charge(-180, -185, 0));
  const open = await observe(midnight + 5);
  assert.equal(open.days[day].slice(1316, 1320), '2222');
  const late = charge(-50, -65, 3);
  const closed = await observe(midnight + 55, late);
  assert.equal(closed.days[day].slice(1316, 1320), '2200');
  assert.equal(closed.withdrawn[day].slice(1318, 1321), '110');
  assert.equal(closed.coverageAt, at(midnight - 65));
  assert.deepEqual(await observe(midnight + 90, late), closed);
});

test('closing across UTC midnight retracts only unknown minutes, preserving other evidence', async () => {
  const { emptyActual, trackEmptyStations, publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = { emptySince: at(-185), days: {
    [previous]: '0'.repeat(1437) + '530', [day]: '0401'.padEnd(1440, '0')
  } };
  const frame = { devices: { [key]: reading(-45, -60, 3) } };
  const closed = trackEmptyStations(prior, frame, at(180));
  const home = publicActual(closed, at(180), 9).locations.home;
  assert.equal(home.days[previous].slice(-4), '2530');
  assert.equal(home.days[day].slice(0, 4), '0401');
  assert.equal(home.withdrawn[previous].slice(-4), '0001');
  assert.equal(home.withdrawn[day].slice(0, 4), '1010');
  assert.equal(trackEmptyStations(closed, frame, at(180)), closed);
});

test('a late low SOC cannot overwrite a subsequent supply observation across UTC midnight', async t => {
  const observe = await gateway(t);
  const grid = seconds => ({ updatedAt: iso(seconds), gridW: 200 + seconds, homeW: 90, solarW: 0 });
  await observe(10, grid(5));
  const supplied = await observe(130, grid(65));
  assert.equal(supplied.days[day].slice(0, 3), '110');
  const late = await observe(140, reading(5, -5, 0));
  assert.equal(late.emptySince, undefined);
  assert.equal(late.days[day].slice(0, 3), '110');
  const silent = await observe(350, null, {
    [key]: { socPercent: 1, updatedAt: iso(-1), discharging: true }
  }, { 'solovky:d2': { updatedAt: iso(345), socPercent: 40 } });
  assert.equal(silent.emptySince, undefined);
  assert.equal(silent.days[day].slice(0, 6), '110000');
});

test('missing PowerOcean, REST and cached charge alone cannot mark a new discharge', async () => {
  const { emptyActual, trackEmptyStations, dischargeWindows } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  const zero = { ...reading(80, 85, 0), operation: 'discharging', batteryW: -100 };
  for (const devices of [{}, { [key]: { ...zero, source: 'official-api' } }, { [key]: { ...zero, retained: true } }]) {
    const frame = { devices, cachedPowerOcean: zero };
    assert.equal(trackEmptyStations(prior, frame, at(95)), prior);
    assert.deepEqual(dischargeWindows(prior, frame, at(95)).dischargeWindows, {});
  }
});

test('fresh watts cannot keep an unfinished Home average live after the SOC expires', async () => {
  const { emptyActual, dischargeWindows, meanDischarge } = await import('../cloudflare/ecoflow/actual.mjs');
  const end = 7 * 3600;
  const history = { ...emptyActual(), dischargeWindows: {
    [key]: { start: at(0), initial: 91, last: 21, at: at(end) }
  } };
  const frame = { devices: { [key]: { ...reading(end + 25, end, 21), batteryW: -100 } } };
  const repeat = dischargeWindows(history, frame, at(end + 240));
  assert.equal(meanDischarge(repeat, at(end + 240))[key], 10);
  assert.deepEqual(meanDischarge(repeat, at(end + 240) + 1), {});
});

test('unsupported and repeated power cannot release a Home reserve stop', async () => {
  const { emptyActual, trackEmptyStations } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = { emptySince: at(30), atReserve: true };
  for (const flags of [{ source: 'official-api' }, { retained: true }, { estimated: true }, { socOnly: true }]) {
    const row = { ...flags, updatedAt: iso(120), operation: 'discharging', batteryW: -100 };
    assert.equal(trackEmptyStations(prior, { devices: { [key]: row } }, at(130)), prior);
  }
});
