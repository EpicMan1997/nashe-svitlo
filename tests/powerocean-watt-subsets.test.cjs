const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15';
const at = seconds => Date.parse(day + 'T00:00Z') + seconds * 1000;
const iso = seconds => new Date(at(seconds)).toISOString();

for (const falling of [false, true]) {
  test(`late battery watts cannot revive a repeated import without PV readings, ${falling ? 'falling' : 'flat'} SOC`, async t => {
    const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
    const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
    const db = new Map();
    const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
    let now, prior;
    t.mock.method(Date, 'now', () => now);
    async function observe(s, row) {
      now = at(s);
      const privateFrame = { emittedAt: iso(s), devices: row ? { [key]: row } : {} };
      const frame = mergeSources(privateFrame, null, now);
      const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
      if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
      prior = { frame, privateFrame, cachedPowerOcean };
      const gate = new TelemetryGate({ storage }, {});
      await gate.observeActual(prior);
      return publicActual(await gate.history(), now, 9).locations.home;
    }

    for (let i = 0; i <= 14; i++) {
      const watts = i >= 4 && i <= 10 ? { gridW: 400, homeW: 180, batteryW: 220 }
        : { gridW: 0, homeW: 180 + i, solarW: 0, batteryW: -180 - i };
      await observe(i * 120 + 15, { ...watts, updatedAt: iso(i * 120 + 15),
        socUpdatedAt: iso(i * 120), socPercent: falling ? 80 - i : 80 });
    }
    const before = await observe(1800);
    assert.equal(before.days[day].slice(0, 29), falling ? '2'.repeat(29) : '2'.repeat(7) + '0'.repeat(15) + '2'.repeat(7));
    assert.equal(before.coverage[day].slice(0, 29), '1'.repeat(28) + '0');

    // At the history limit the watts are admissible, the separate SOC has expired.
    const late = { updatedAt: iso(900), batteryW: 220, socUpdatedAt: iso(885), socPercent: 75 };
    for (const change of [{ retained: true }, { estimated: true }, { updatedAt: iso(899.999) }])
      assert.deepEqual(await observe(1800, { ...late, ...change }), before);
    const after = await observe(1800, late);
    assert.equal(prior.frame.devices[key], undefined);
    assert.equal(prior.cachedPowerOcean.updatedAt, iso(1680));
    const rows = db.get('po-raw-v1:' + day);
    assert.deepEqual(rows.filter(r => r[0] >= at(885) && r[0] <= at(900)),
      [[at(900), null, null, null, 220, null]]);
    assert.equal(after.days[day].slice(0, 29), before.days[day].slice(0, 29));
    assert.deepEqual(after, before);
    assert.deepEqual(await observe(1800, late), before);
    assert.deepEqual(db.get('po-raw-v1:' + day), rows);
  });
}

const three = s => [at(s), 400, 180, null, 220, null];
const two = s => [at(s), 400, null, null, 220, null];
const one = s => [at(s), null, null, null, 220, null];

test('matching subsets do not count as repeats or renew the last matching power clock', async () => {
  const { classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const frozen = rows => classifyPowerOceanSamples(rows, at(1500)).map(r => r.frozen);
  for (const series of [two, three]) {
    const rows = [series(-240), one(-120), series(0), one(120), series(240)];
    assert.deepEqual(frozen(rows), Array(5).fill(true));
    assert.ok(frozen([series(-240), one(0), one(0), series(240)]).every(v => !v));
    assert.ok(frozen([...rows.slice(0, -1), series(239.999)]).every(v => !v));
    assert.deepEqual(frozen([...rows, one(1140), one(1140.001)]).slice(-2), [true, false]);
  }
});

test('a different or additional watt field interrupts a partial run even if the battery matches', async () => {
  const { classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  for (const other of [[401, null, null, 220], [null, 180, null, 220], [400, null, 0, 220], [null, null, null, 219]]) {
    const rows = [two(0), two(240), [at(360), ...other, null], two(480)];
    assert.ok(classifyPowerOceanSamples(rows, at(600)).every(r => !r.frozen));
  }
});

test('a narrower series can freeze independently inside an unconfirmed wider series', async () => {
  const { classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = [three(0), two(120), one(240), two(360), one(480), two(600), three(720)];
  const readings = classifyPowerOceanSamples(rows, at(800));
  assert.deepEqual(readings.map(r => r.frozen), [false, true, true, true, true, true, false]);
  assert.ok(readings.slice(1, -1).every(r => r.mode === '0' && r.watts === null));
});

test('a battery-only subset keeps the solar exclusion on repeated PV and battery watts', async () => {
  const { emptyActual, replayPowerOcean, classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = Array.from({ length: 14 }, (_, i) => [
    at(120 * i), null, null, i >= 4 && i <= 8 ? null : 90, -90, 60 + i, at(120 * i + 15)
  ]);
  const now = at(1680);
  assert.ok(classifyPowerOceanSamples(rows, now).every(r => r.frozen && r.mode === '0'));
  const home = replayPowerOcean(emptyActual(), rows, now).locations.home;
  assert.equal(home.days[day].slice(0, 27), '0'.repeat(27));
  assert.equal(home.withdrawn[day].slice(0, 27), '1'.repeat(27));
});
