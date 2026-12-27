const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po';
const day = '2027-01-15';
const minute = 60000;
const at = m => Date.parse(day + 'T00:00:00Z') + m * minute;
const iso = ms => new Date(ms).toISOString();
const power = { gridW: 180, homeW: 180, solarW: 0, batteryW: 0 };
const row = (ms, soc = null) => [ms, 180, 180, 0, 0, soc];

test('PowerOcean needs evidence after a silent interval, even when the frozen watts resume', async t => {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, v) };
  const gate = new TelemetryGate({ storage }, {});
  let now, state;
  t.mock.method(Date, 'now', () => now);
  gate.current = async () => state;
  async function snapshot() {
    const response = await gate.fetch(new Request('https://internal/snapshot'));
    return (await response.json()).devices[key];
  }
  const history = async () => publicActual(await gate.history(), now, 9).locations.home;
  async function observe(m, sample, lastKnown = {}) {
    now = at(m);
    const privateFrame = { emittedAt: iso(now), devices: sample ? { [key]: sample } : {}, lastKnown };
    const frame = mergeSources(privateFrame, null, now);
    state = { privateFrame, frame, cachedPowerOcean: retainPowerOcean(state, privateFrame, now) };
    await gate.observeActual(state);
  }
  for (let i = 0; i <= 10; i++) {
    await observe(2 * i, { ...power, updatedAt: iso(at(2 * i)), socPercent: 60 + i });
  }
  await observe(22, null);
  await observe(23, { ...power, updatedAt: iso(at(23)), retained: true });
  for (let m = 25; m <= 35; m += 2) {
    await observe(m, { ...power, updatedAt: iso(at(m)), socUpdatedAt: iso(at(20)), socPercent: 70 });
  }
  const repeat = { ...power, updatedAt: iso(at(35)) };
  const delayed = ms => ({ [key]: { updatedAt: iso(at(24)), socUpdatedAt: iso(ms), socPercent: 70 } });
  await observe(36, repeat, delayed(at(21) - 1));
  const gap = await history();
  assert.equal(gap.coverage[day].slice(20, 36), '0000011111111110');
  assert.equal(gap.days[day].slice(19, 36), '11' + '0'.repeat(15));
  const live = await snapshot();
  assert.equal(live.socPercent, null);
  assert.equal(live.poPowerStuck, true);
  assert.equal(live.supplyMode, '0');
  assert.equal(live.operation, 'unknown');

  // A real SOC exactly 15 minutes late reduces the longest gap to 240 seconds.
  await observe(36, repeat, delayed(at(21)));
  const restored = await history();
  assert.equal(restored.coverage[day].slice(20, 35), '1'.repeat(15));
  assert.equal(restored.days[day].slice(20, 36), '1'.repeat(16));
  assert.equal((await snapshot()).socPercent, null);
  await observe(36, repeat, delayed(at(21)));
  assert.deepEqual(await history(), restored);
});

test('a falling SOC trend stops at a gap over 240 seconds, including within one five-minute bucket', async () => {
  const { powerOceanSocTrend, replayPowerOcean, emptyActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = Array.from({ length: 11 }, (_, i) => row(at(2 * i), 80 - i));
  for (const skew of [-1, 0, 1]) {
    const rows = [...prior, row(at(24) + skew, 69), ...[26, 28, 30].map(m => row(at(m) + skew))];
    const trend = powerOceanSocTrend(rows, at(32));
    assert.equal(trend.get(at(20)), '2');
    assert.equal(trend.get(at(28)), skew > 0 ? '0' : '2');
    if (skew <= 0) continue;
    const old = emptyActual();
    old.locations.home = { days: { [day]: ('0'.repeat(24) + '2345222').padEnd(1440, '0') } };
    const next = replayPowerOcean(old, rows, at(32));
    assert.equal(next.locations.home.days[day].slice(24, 31), '0345000');
    assert.equal(next.locations.home.withdrawn[day].slice(24, 31), '1000111');
    assert.equal(replayPowerOcean(next, rows, at(32)), next);
  }
});

test('later SOC growth cannot classify the last power reading before a gap across UTC midnight', async () => {
  const { powerOceanSocTrend } = await import('../cloudflare/ecoflow/actual.mjs');
  const before = Array.from({ length: 11 }, (_, i) => row(at(2 * i - 23)));
  const after = Array.from({ length: 16 }, (_, i) => row(at(i + 2), i % 5 === 0 ? 60 + i : null));
  const trend = powerOceanSocTrend([...after, ...before], at(18));
  assert.equal(trend.get(at(-3)), '0');
  assert.equal(trend.has(at(0)), false);
  assert.equal(trend.get(at(10)), '1');
});

test('holding on frozen power requires new full readings after contact resumes', async () => {
  const { classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = [0, 2, 4, 6, 8, 10].map(m => row(at(m), 100));
  const resumed = [row(at(15)), row(at(17), 100), row(at(19), 100), row(at(21), 100)];
  const result = classifyPowerOceanSamples([...prior, ...resumed], at(22));
  assert.ok(result.every(r => r.frozen && r.mode === '0'));
  assert.deepEqual(result.slice(-5).map(r => r.state), ['holding', 'unknown', 'unknown', 'unknown', 'holding']);
});
