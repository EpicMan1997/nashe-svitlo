const test = require('node:test');
const assert = require('node:assert/strict');

const day = '2027-01-15', key = 'home:po';
const at = s => Date.parse(day + 'T00:00Z') + Math.round(s * 1000);
const iso = s => new Date(at(s)).toISOString();
const charge = (s, socPercent) => ({ updatedAt: iso(s), socPercent });
const power = (s, gridW, homeW) => ({
  updatedAt: iso(s), gridW, homeW, solarW: 0, batteryW: gridW - homeW
});

test('a late PowerOcean import cannot use an earlier SOC trend as a second watt reading', async t => {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
  let now, prior;
  t.mock.method(Date, 'now', () => now);
  async function send(s, row) {
    now = at(s);
    const privateFrame = { version: 1, mode: 'private-mqtt', emittedAt: iso(s),
      devices: row ? { [key]: row } : {} };
    const rest = { devices: { [key]: { ...charge(s, 90), inputW: 400, outputW: 100 } } };
    const frame = mergeSources(privateFrame, rest, now);
    const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
    if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
    prior = { frame, privateFrame, cachedPowerOcean };
    const gate = new TelemetryGate({ storage }, {});
    await gate.observeActual(prior);
    return publicActual(await gate.history(), now, 9).locations.home;
  }

  // Unchanged watts for ten minutes. The last rising SOC leads the watts by 15 s.
  for (const [i, socPercent] of [60, 60, 60, 61, 61, 62].entries()) {
    const s = i * 120;
    await send(s + 15, { ...power(s + 15, 0, 120), socUpdatedAt: iso(s), socPercent });
  }
  await send(975, power(975, 0, 130));
  const before = await send(1755);
  assert.equal(before.days[day].slice(3, 17), '11111111000002');
  assert.equal(before.coverage[day].slice(10, 16), '000000');

  // Exactly 240 s from the frozen vector, 900 s late, with a copied SOC.
  const lone = { ...power(855, 400, 150), socObservation: charge(600, 62) };
  for (const patch of [{ retained: true }, { estimated: true }, { source: 'official-api' },
    { updatedAt: iso(854.999) }]) assert.deepEqual(await send(1755, { ...lone, ...patch }), before);
  const result = await send(1755, lone);
  assert.equal(prior.frame.devices[key], undefined);
  assert.equal(prior.cachedPowerOcean.updatedAt, iso(600));
  assert.equal(result.coverageAt, at(975));
  assert.equal(result.coverage[day].slice(10, 16), '111111');
  assert.deepEqual(result.days, before.days);
  assert.equal(result.withdrawn[day].slice(10, 17), '0111110');
  assert.deepEqual(await send(1755, lone), result);
  const confirmed = await send(1755, power(918, 490, 150));
  assert.equal(confirmed.days[day].slice(10, 17), '1000112');
  assert.equal(confirmed.withdrawn[day].slice(10, 17), '0111000');
});

for (const first of [true, false]) {
  test(`the SOC accompanying an isolated import cannot confirm it via ${first ? 'later' : 'earlier'} frozen watts`, async () => {
    const { emptyActual, replayPowerOcean, classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
    const s = first ? 255 : 615, now = at(s + 885);
    const lone = [at(s), 400, 150, 0, 250, first ? 60 : 62, at(s - 15)];
    const frozen = (first ? [61, 61, 62, 62, 62] : [60, 60, 60, 61, 61]).map((soc, i) => {
      const stamp = (first ? 360 : 0) + i * 120;
      return [at(stamp + 15), 0, 120, 0, -120, soc, at(stamp)];
    });
    assert.ok(classifyPowerOceanSamples(frozen, now).every(r => r.frozen && r.mode === '0'));
    const rows = [lone, ...frozen];
    const readings = classifyPowerOceanSamples(rows, now);
    assert.equal(readings.at(first ? 1 : -2).reason, 'soc-window');
    const imports = [];
    const result = replayPowerOcean(emptyActual(), rows, now, -Infinity, imports);
    assert.deepEqual(imports, []);
    assert.equal(result.locations.home.days[day][Math.floor(s / 60)], '0');
    assert.equal(replayPowerOcean(result, rows, now), result);
  });
}

test('a late third repeated vector withdraws the former corroboration across UTC midnight', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const previous = '2027-01-14', now = at(135);
  const rows = [60, 60, 60, 61, 61, 62].map((soc, i) => {
    const s = i * 120 - 900;
    return i % 2 ? [at(s + 15), 400, 120, 0, 280, soc, at(s)] : [at(s), null, null, null, null, soc];
  });
  rows.push([at(-45), 450, 150, 0, 300, null], [at(75), 0, 130, 0, -130, null]);
  const before = replayPowerOcean(emptyActual(), rows.filter((_, i) => i !== 1), now);
  assert.equal(before.locations.home.days[previous].at(-1), '1');
  const corrected = replayPowerOcean(before, rows, now);
  assert.equal(corrected.locations.home.days[previous].at(-1), '0');
  assert.equal(corrected.locations.home.withdrawn[previous].at(-1), '1');
  assert.equal(corrected.locations.home.days[day][1], '2');
  assert.equal(replayPowerOcean(corrected, rows, now), corrected);
});
