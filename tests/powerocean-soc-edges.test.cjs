const test = require('node:test');
const assert = require('node:assert/strict');

const day = '2027-01-15', previous = '2027-01-14', key = 'home:po';
const minute = 60000;
const at = m => Date.parse(day + 'T00:00Z') + m * minute;
const iso = ms => new Date(ms).toISOString();
const watts = (m, supplied) => {
  const gridW = supplied ? 400 : 0, homeW = 160 + m;
  return { gridW, homeW, solarW: 0, batteryW: gridW - homeW };
};

for (const supplied of [false, true]) {
  test(`PowerOcean SOC alone cannot switch supply at either edge of a continuous ${supplied ? 'import' : 'outage'}`, async t => {
    const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
    const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
    const db = new Map();
    const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, v) };
    const gate = new TelemetryGate({ storage }, {});
    let now, state;
    t.mock.method(Date, 'now', () => now);
    const history = async () => publicActual(await gate.history(), now, 9).locations.home;
    async function observe(time, raw) {
      now = time;
      const privateFrame = { emittedAt: iso(now), devices: raw ? { [key]: raw } : {} };
      const frame = mergeSources(privateFrame, null, now);
      state = { privateFrame, frame, cachedPowerOcean: retainPowerOcean(state, privateFrame, now) };
      await gate.observeActual(state);
    }

    // The first SOC leads watts by 15 s across UTC midnight. The last trails
    // watts by 15 s into minute 27. The long SOC slope opposes every grid reading.
    for (let m = 0; m <= 26; m += 2) {
      const powerAt = at(m) + (m === 26 ? 50000 : 0);
      const chargeAt = powerAt + (m === 26 ? 15000 : -15000);
      const socPercent = 60 + (supplied ? -m : m) / 2;
      const charge = supplied ? { socObservation: { updatedAt: iso(chargeAt), socPercent } }
        : { socUpdatedAt: iso(chargeAt), socPercent };
      await observe(powerAt + 30000, { ...watts(m, supplied), updatedAt: iso(powerAt), ...charge });
    }
    await observe(at(28));
    const home = await history();
    const mode = supplied ? '1' : '2';
    assert.equal(home.coverage[previous].at(-1), '1');
    assert.equal(home.coverageAt, at(27) + 5000);
    assert.equal(home.days[day].slice(0, 27), mode.repeat(27));
    assert.deepEqual([home.days[previous]?.at(-1) ?? '0', home.days[day][27]], ['0', '0']);
    assert.equal(home.withdrawn[previous].at(-1), '1');
    assert.equal(home.withdrawn[day][27], '1');

    // Only genuine watts within the replay window can resolve the last minute.
    const late = { ...watts(27, supplied), updatedAt: iso(at(27) + 5000) };
    const arrival = at(42) + 5000;
    await observe(arrival, { ...late, retained: true });
    await observe(arrival, { ...late, updatedAt: iso(at(27) + 4999) });
    assert.deepEqual(await history(), home);
    await observe(arrival, late);
    assert.equal(state.frame.devices[key], undefined);
    const resolved = await history();
    assert.equal(resolved.days[day][27], mode);
    assert.equal(resolved.withdrawn?.[day]?.[27] ?? '0', '0');
    await observe(arrival, late);
    assert.deepEqual(await history(), resolved);
  });
}

test('replaying grid readings retracts the conflicting SOC edge and preserves protected minutes', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = Array.from({ length: 14 }, (_, i) => [at(2 * i), null, null, null, null, 60 + i]);
  const now = at(28);
  const prior = replayPowerOcean(emptyActual(), rows, now);
  assert.equal(prior.locations.home.days[day].slice(0, 3), '111');
  const replay = (old, offset, grid = 0) => replayPowerOcean(old, [
    ...rows, [at(1) + offset, grid, 170, 0, grid - 170, null], [at(3), grid, 180, 0, grid - 180, null]
  ], now);
  assert.equal(replay(prior, 0, 400).locations.home.days[day].slice(0, 4), '1111');
  // One millisecond earlier, the power reading itself occupies the first minute.
  assert.equal(replay(prior, -1).locations.home.days[day][0], '2');
  const next = replay(prior, 0);
  assert.equal(next.locations.home.days[day].slice(0, 4), '0222');
  assert.equal(next.locations.home.withdrawn[day].slice(0, 4), '1000');
  assert.equal(replay(next, 0), next);
  for (const code of '345') {
    const protectedState = emptyActual();
    protectedState.locations.home = { days: { [day]: code.padEnd(1440, '0') } };
    assert.equal(replay(protectedState, 0).locations.home.days[day][0], code);
  }
});

test('an edge SOC cannot corroborate a lone import, while frozen watts still defer to the trend', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const charge = Array.from({ length: 14 }, (_, i) => [at(2 * i), null, null, null, null, 60 + i]);
  const edge = power => replayPowerOcean(emptyActual(), [...charge, ...power], at(28))
    .locations.home.days[day].slice(0, 2);
  assert.equal(edge([[at(1), 400, 170, 0, 230, null]]), '00');
  assert.equal(edge([[at(1), 0, 0, 0, 0, null]]), '11');
  assert.equal(edge([1, 3, 5, 7, 9].map(m => [at(m), 0, 170, 0, -170, null])), '11');
});
