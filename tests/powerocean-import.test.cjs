const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po';
const day = '2027-01-15';
const previousDay = '2027-01-14';
const minute = 60000;
const at = m => Date.parse(day + 'T00:00:00Z') + m * minute;
const iso = ms => new Date(ms).toISOString();

for (const direction of [1, -1]) {
  test(`a late isolated PowerOcean import stays unknown with ${direction > 0 ? 'rising' : 'falling'} SOC`, async t => {
    const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
    const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
    const db = new Map();
    const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, v) };
    const gate = new TelemetryGate({ storage }, {});
    let now, state;
    t.mock.method(Date, 'now', () => now);
    const history = async () => publicActual(await gate.history(), now, 9).locations.home;
    const sample = (m, gridW = 0) => ({
      updatedAt: iso(at(m)), gridW, homeW: 160 + m, solarW: 0, batteryW: gridW - 160 - m,
      socObservation: { updatedAt: iso(m === 0 ? at(0) : at(m) - 15000), socPercent: 60 + direction * m / 2 }
    });
    async function observe(m, raw) {
      now = at(m);
      const privateFrame = { emittedAt: iso(now), devices: raw ? { [key]: raw } : {} };
      const frame = mergeSources(privateFrame, null, now);
      state = { privateFrame, frame, cachedPowerOcean: retainPowerOcean(state, privateFrame, now) };
      await gate.observeActual(state);
    }

    // The two outage samples initially lie exactly four minutes apart.
    for (let m = 0; m <= 26; m += 2) await observe(m, m === 12 ? null : sample(m));
    const late = sample(12, 400);
    await observe(27, { ...late, retained: true });
    await observe(27, { ...late, updatedAt: iso(at(12) - 1) });
    const before = await history();
    assert.equal(before.days[day].slice(10, 15), '22222');

    // At 15 minutes the watts are still admissible to history. SOC has already expired.
    await observe(27, late);
    assert.equal(state.frame.devices[key], undefined);
    assert.equal(state.cachedPowerOcean.updatedAt, iso(at(26) - 15000));
    const rows = db.get('po-raw-v1:' + day);
    assert.equal(rows.some(r => r[0] === at(12) - 15000), false);
    assert.equal(rows.find(r => r[0] === at(12))[5], null);
    const gap = await history();
    assert.equal(gap.days[day].slice(10, 15), '20002');
    assert.equal(gap.withdrawn[day].slice(10, 15), '01110');
    assert.deepEqual(gap.coverage, before.coverage);
    assert.equal(gap.coverageAt, at(26));
    await observe(27, late);
    assert.deepEqual(await history(), gap);
    await observe(27, { ...late, updatedAt: iso(at(12) + 30000) });
    assert.deepEqual(await history(), gap);

    // A second independent import in another minute can confirm the return.
    await observe(27, sample(13, 420));
    const confirmed = await history();
    assert.equal(confirmed.days[day].slice(12, 14), '11');
    assert.equal(confirmed.withdrawn?.[day]?.slice(12, 14) ?? '00', '00');
  });
}

test('PowerOcean import corroboration uses exact clocks across UTC midnight, preserving protected minutes', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = { days: { [previousDay]: '0'.repeat(1437) + '345' } };
  const rows = Array.from({ length: 31 }, (_, i) => [at(i - 20) + 30000, null, null, null, null, 50 + i]);
  const power = (m, grid, skew = 0) => [at(m) + skew, grid, 150, 0, grid - 150, null];
  for (const skew of [-1, 0, 1]) {
    const samples = [...rows, power(-6, 0), power(-4, 400), power(0, 420, skew), power(2, 0)];
    const next = replayPowerOcean(prior, samples, at(11));
    const home = next.locations.home;
    assert.equal(home.days[previousDay].slice(-4), skew > 0 ? '0345' : '1345');
    assert.equal(home.days[day][2], '2');
    if (skew > 0) assert.equal(home.days[day].slice(0, 2), '00');
    if (skew === 0) assert.equal(home.days[day][0], '1');
    assert.equal(replayPowerOcean(next, samples, at(11)), next);
  }
});

test('a late isolated import also retracts interpolation when solar power blocks SOC inference', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const outages = [10, 14].map(m => [at(m), 0, 100 + m, 0, -100 - m, null]);
  const prior = replayPowerOcean(emptyActual(), outages, at(15));
  assert.equal(prior.locations.home.days[day].slice(10, 15), '22222');
  const rows = [...outages, [at(12), 200, 112, 11, 99, null]];
  const next = replayPowerOcean(prior, rows, at(15));
  assert.equal(next.locations.home.days[day].slice(10, 15), '20002');
  assert.equal(next.locations.home.withdrawn[day].slice(10, 15), '01110');
  assert.equal(replayPowerOcean(next, rows, at(15)), next);
});
