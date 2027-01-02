const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = seconds => Date.parse(day + 'T00:00Z') + Math.round(seconds * 1000);
const iso = seconds => new Date(at(seconds)).toISOString();
const watts = (s, gridW, homeW) => ({
  updatedAt: iso(s), gridW, homeW, batteryW: gridW - homeW, solarW: 0
});
const rising = Array.from({ length: 11 }, (_, i) =>
  [at(i * 120 + 30), 0, 140, 0, -140, 60 + i, at(i * 120 + 15)]);

for (const first of [true, false]) {
  test(`a late import ${first ? 'before' : 'after'} frozen watts in the same minute still needs independent confirmation`, async t => {
    const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
    const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
    const db = new Map();
    const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
    let now, prior;
    t.mock.method(Date, 'now', () => now);
    async function send(s, row) {
      now = at(s);
      const privateFrame = { emittedAt: iso(s), devices: row ? { [key]: row } : {} };
      const rest = { devices: { [key]: { updatedAt: iso(s), inputW: 400, outputW: 120, socPercent: 90 } } };
      const frame = mergeSources(privateFrame, rest, now);
      const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
      if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
      prior = { privateFrame, frame, cachedPowerOcean };
      const gate = new TelemetryGate({ storage }, {});
      await gate.observeActual(prior);
      return publicActual(await gate.history(), now, 9).locations.home;
    }

    // Two frozen vectors around UTC midnight. Only rising SOC suggests supply.
    const stamp = first ? 15 : 45, phase = first ? 45 : 15, arrival = stamp + 900;
    for (let i = -7; i <= 7; i++) {
      const s = i * 120 + phase;
      await send(s, { ...watts(s, 0, s < stamp ? 130 : 140), socUpdatedAt: iso(s - 15), socPercent: 60 + i });
    }
    const before = await send(arrival);
    assert.equal(before.days[day].slice(0, 15), '1'.repeat(15));
    const late = { ...watts(stamp, 400, 125), socUpdatedAt: iso(stamp - 10), socPercent: 55 };
    for (const patch of [{ retained: true }, { estimated: true }, { source: 'official-api' },
      { updatedAt: iso(stamp - 0.001) }]) assert.deepEqual(await send(arrival, { ...late, ...patch }), before);

    const result = await send(arrival, late);
    assert.equal(prior.frame.devices[key], undefined);
    assert.equal(prior.cachedPowerOcean.updatedAt, iso(7 * 120 + phase - 15));
    const rows = db.get('po-raw-v1:' + day);
    assert.deepEqual(rows.find(r => r[0] === at(stamp)), [at(stamp), 400, 125, 0, 275, null]);
    assert.equal(rows.some(r => r[0] === at(stamp - 10)), false);
    assert.equal(result.days[previous], before.days[previous]);
    assert.equal(result.days[day][0], '0');
    assert.equal(result.days[day].slice(1), before.days[day].slice(1));
    assert.equal(result.withdrawn[day].slice(0, 15), '1' + '0'.repeat(14));
    assert.equal(result.coverage[day][0], '1');
    assert.deepEqual(result.coverage, before.coverage);
    assert.equal(result.coverageAt, before.coverageAt);
    assert.deepEqual(await send(arrival, late), result);
  });
}

test('a rising SOC trend on frozen watts cannot replace a direct outage in either clock order', async () => {
  const { emptyActual, replayPowerOcean, classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const now = at(1300);
  for (const s of [0, 29.999, 1230.001, 1259.999]) {
    const rows = [...rising, [at(s), 0, 125, 0, -125, null]];
    const decisions = classifyPowerOceanSamples(rows, now);
    assert.ok(decisions.every(r => r.at === at(s) ? !r.frozen && r.mode === '2' : r.frozen && r.mode === '1'));
    const next = replayPowerOcean(emptyActual(), rows, now);
    const expected = s < 60 ? '2' + '1'.repeat(20) : '1'.repeat(20) + '2';
    assert.equal(next.locations.home.days[day].slice(0, 21), expected);
    assert.equal(replayPowerOcean(next, rows, now), next);
  }
});

test('a frozen repeat preserves the gap before a direct outage when SOC leads watts across midnight', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = [[at(-5), null, null, null, null, 59], [at(5), 0, 125, 0, -125, 59, at(-5)], ...rising];
  const home = replayPowerOcean(emptyActual(), rows, at(1300)).locations.home;
  assert.equal(home.days[previous].at(-1), '0');
  assert.equal(home.withdrawn[previous].at(-1), '1');
  assert.equal(home.days[day].slice(0, 3), '211');
});

test('frozen repeats preserve a confirmed direct minute without renewing its 240-second window', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const now = at(600);
  const frozen = [35, 45, 275, 515].map(s => [at(s), 0, 140, 0, -140, 60]);
  for (const delay of [240, 240.001]) {
    const pair = [15 - delay, 15].map(s => [at(s), 400, 125, 0, 275, null]);
    const prior = emptyActual(), imports = [];
    prior.locations.home = { days: { [previous]: '2'.repeat(1440), [day]: '0345'.padEnd(1440, '0') } };
    const rows = [...pair, ...frozen];
    const next = replayPowerOcean(prior, rows, now, at(0), imports);
    const home = next.locations.home;
    assert.equal(home.days[previous], prior.locations.home.days[previous]);
    assert.deepEqual(imports, delay === 240 ? [at(15)] : []);
    assert.equal(home.days[day].slice(0, 10), delay === 240 ? '1345000000' : '0345000000');
    assert.equal(home.withdrawn[day][0], delay === 240 ? '0' : '1');
    assert.equal(replayPowerOcean(next, rows, now, at(0)), next);
  }
});
