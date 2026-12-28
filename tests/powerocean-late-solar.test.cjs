const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = m => Date.parse(day + 'T00:00Z') + m * 60000;
const iso = ms => new Date(ms).toISOString();
const charge = (start, direction) => Array.from({ length: 15 }, (_, i) =>
  [at(start + 2 * i), null, null, null, null, 60 + direction * i]);
const solar = (m, watts = 85) => [at(m), null, null, watts, null, null];

test('late PowerOcean solar watts withdraw SOC estimates without renewing charge or contact', async t => {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, v) };
  const gate = new TelemetryGate({ storage }, {});
  let now, state;
  t.mock.method(Date, 'now', () => now);
  const history = async () => publicActual(await gate.history(), now, 9).locations.home;
  async function observe(m, raw) {
    now = at(m);
    const privateFrame = { emittedAt: iso(now), devices: raw ? { [key]: raw } : {} };
    const frame = mergeSources(privateFrame, null, now);
    state = { privateFrame, frame, cachedPowerOcean: retainPowerOcean(state, privateFrame, now) };
    await gate.observeActual(state);
  }

  for (let m = 0; m <= 26; m += 2) {
    await observe(m + 0.25, { updatedAt: iso(at(m + 0.25)), socUpdatedAt: iso(at(m)),
      socOnly: true, socPercent: 60 + m / 2 });
  }
  await observe(27);
  const before = await history();
  assert.equal(before.days[day].slice(0, 27), '1'.repeat(27));
  const late = { updatedAt: iso(at(12.25)), solarW: 85, socUpdatedAt: iso(at(12)), socPercent: 66 };
  for (const patch of [{ retained: true }, { estimated: true }, { solarW: 30001 }, { updatedAt: iso(at(12.25) - 1) }]) {
    await observe(27.25, { ...late, ...patch });
    assert.deepEqual(await history(), before);
  }

  // Only the power clock is still within the 15-minute history window.
  await observe(27.25, late);
  assert.equal(state.frame.devices[key], undefined);
  assert.equal(state.cachedPowerOcean.updatedAt, iso(at(26)));
  const rows = db.get('po-raw-v1:' + day);
  assert.deepEqual(rows[7], solar(12.25));
  const after = await history();
  assert.equal(after.days[day].slice(0, 27), '1'.repeat(8) + '0'.repeat(9) + '1'.repeat(10));
  assert.equal(after.withdrawn[day].slice(7, 18), '01111111110');
  assert.deepEqual(after.coverage, before.coverage);
  assert.equal(after.coverageAt, at(26));
  await observe(27.25, late);
  assert.deepEqual(await history(), after);
  assert.deepEqual(db.get('po-raw-v1:' + day), rows);

  // Independent grid readings exactly 240 seconds apart can resolve part of the gap.
  for (const m of [12.25, 16.25]) {
    await observe(27.25, { updatedAt: iso(at(m)), gridW: 400, homeW: 180 });
  }
  const resolved = await history();
  assert.equal(resolved.days[day].slice(8, 17), '000011111');
  assert.equal(resolved.withdrawn[day].slice(8, 17), '111100000');
});

test('late and simultaneous solar evidence agree across UTC midnight for either SOC direction', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const now = at(15.25);
  for (const direction of [1, -1]) {
    const rows = charge(-14, direction), all = [...rows, solar(0.25)];
    const before = replayPowerOcean(emptyActual(), rows, now);
    const together = replayPowerOcean(emptyActual(), all, now);
    const late = replayPowerOcean(before, all, now);
    const home = late.locations.home;
    const mode = direction > 0 ? '1' : '2';
    assert.equal(home.days[previous].slice(-5), mode + '0000');
    assert.equal(home.days[day].slice(0, 6), '00000' + mode);
    assert.equal(home.withdrawn[previous].slice(-5), '01111');
    assert.equal(home.withdrawn[day].slice(0, 6), '111110');
    assert.deepEqual(home, together.locations.home);
    assert.equal(replayPowerOcean(late, all, now), late);

    const bounded = replayPowerOcean(before, all, now, at(0)).locations.home;
    assert.equal(bounded.days[previous], before.locations.home.days[previous]);
    assert.equal(bounded.withdrawn[previous], undefined);
    assert.equal(bounded.days[day], home.days[day]);
  }
});

test('solar veto preserves independent power intervals, generator and owner confirmations', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const now = at(30), rows = charge(0, 1);
  const prior = replayPowerOcean(emptyActual(), rows, now);
  prior.locations.home.days[day] = ('1'.repeat(11) + '345' + '1'.repeat(15)).padEnd(1440, '0');
  const all = [...rows, solar(12.25), solar(16.25),
    [at(8.5), 0, 180, 0, -180, null], [at(10.5), 0, 190, 0, -190, null],
    [at(17.5), 400, 180, 0, 220, null], [at(19.5), 410, 180, 0, 230, null]];
  const next = replayPowerOcean(prior, all, now);
  assert.equal(next.locations.home.days[day].slice(7, 22), '122234500011101');
  assert.equal(next.locations.home.withdrawn[day].slice(7, 22), '000000011100010');
  assert.equal(replayPowerOcean(next, all, now), next);
});

test('solar watts alone cannot erase a direct reading earlier in the same minute', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const now = at(27.75);
  for (const grid of [0, 400]) {
    const mode = grid ? '1' : '2';
    const rows = [...charge(0, 1).slice(0, 14),
      ...[10.25, 12.25].map(m => [at(m), grid, 180, 0, grid - 180, null])];
    const prior = replayPowerOcean(emptyActual(), rows, now);
    const samples = [...rows, solar(12.75)];
    const next = replayPowerOcean(prior, samples, now);
    const home = next.locations.home;
    assert.equal(home.days[day].slice(10, 13), mode.repeat(3));
    assert.equal(home.withdrawn[day].slice(8, 17), '110001111');
    assert.deepEqual(home, replayPowerOcean(emptyActual(), samples, now).locations.home);
    assert.equal(replayPowerOcean(next, samples, now), next);
  }
});

test('a solar withdrawal keeps the part of a direct interval inside the UTC replay boundary', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const now = at(15.5);
  for (const grid of [0, 400]) {
    const pair = [-1.75, 2.25].map(m => [at(m), grid, 180, 0, grid - 180, null]);
    const rows = [...charge(-14, 1), ...pair, solar(3.75)];
    const full = replayPowerOcean(emptyActual(), rows, now);
    const repeated = replayPowerOcean(full, rows, now, at(0));
    const mode = grid ? '1' : '2';
    assert.equal(repeated.locations.home.days[day].slice(0, 9), mode.repeat(3) + '000001');
    assert.equal(repeated.locations.home.withdrawn[day].slice(0, 9), '000111110');
    assert.equal(repeated, full);

    // One millisecond beyond the limit cannot support the interval.
    pair[0][0]--;
    const gap = replayPowerOcean(emptyActual(), rows, now, at(0)).locations.home;
    assert.equal(gap.days[previous], undefined);
    assert.equal(gap.days[day].slice(0, 3), grid ? '000' : '002');
  }
});

test('solar veto is limited to completed minutes with contact and measured solar above 10 W', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = charge(0, -1), now = at(28.5);
  const before = replayPowerOcean(emptyActual(), rows, now);
  const low = replayPowerOcean(before, [...rows, solar(26.25, 10)], now);
  assert.equal(low.locations.home.days[day], before.locations.home.days[day]);
  const high = replayPowerOcean(before, [...rows, solar(26.25, 11)], now);
  assert.equal(high.locations.home.days[day].slice(21, 29), '20000000');
  assert.equal(high.locations.home.withdrawn[day].slice(21, 29), '01111110');

  // The adjacent missing minutes carry no evidence for a retraction.
  const sparse = replayPowerOcean(before, [solar(26.25)], now);
  assert.equal(sparse.locations.home.days[day].slice(22, 28), '222202');
  assert.equal(sparse.locations.home.withdrawn[day].slice(22, 28), '000010');
});

test('future solar observations cannot suppress SOC evidence in a first or repeated replay', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = charge(0, 1), now = at(29);
  const prior = replayPowerOcean(emptyActual(), rows, now);
  const future = solar(29);
  future[0]++;
  assert.deepEqual(replayPowerOcean(emptyActual(), [...rows, future], now), prior);
  const next = replayPowerOcean(prior, [...rows, future], now);
  assert.equal(next, prior);
});

test('frozen power cannot reassert a vetoed SOC mode during replay or in the shared classifier', async () => {
  const { emptyActual, replayPowerOcean, classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = charge(0, 1).map(([ms, , , , , soc]) => [ms, 0, 180, 0, -180, soc]);
  const now = at(30), all = [...rows, solar(13.25)];
  const prior = replayPowerOcean(emptyActual(), rows, now);
  const next = replayPowerOcean(prior, all, now);
  const frozen = classifyPowerOceanSamples(all, now).filter(r => r.frozen);
  assert.equal(frozen.map(r => r.mode).join(''), '111110000111111');
  assert.equal(next.locations.home.days[day].slice(8, 19), '10000000001');
  assert.equal(next.locations.home.withdrawn[day].slice(8, 19), '01111111110');
  assert.equal(replayPowerOcean(next, all, now), next);
});
