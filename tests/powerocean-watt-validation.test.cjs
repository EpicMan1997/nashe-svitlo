const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = seconds => Date.parse(day + 'T00:00Z') + seconds * 1000;
const iso = seconds => new Date(at(seconds)).toISOString();
const charge = (seconds, socPercent = 70) => ({ updatedAt: iso(seconds), socPercent });
const watts = { gridW: 400, homeW: 180, solarW: 0, batteryW: 220 };

async function gateway(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
  let now, prior;
  t.mock.method(Date, 'now', () => now);
  return async (seconds, row) => {
    now = at(seconds);
    const privateFrame = { emittedAt: iso(seconds), devices: row ? { [key]: row } : {} };
    const official = { devices: { [key]: { ...charge(seconds), inputW: 400, outputW: 180 } } };
    const frame = mergeSources(privateFrame, official, now);
    const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
    if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
    prior = { privateFrame, frame, cachedPowerOcean };
    const gate = new TelemetryGate({ storage }, {});
    await gate.observeActual(prior);
    return { home: publicActual(await gate.history(), now, 9).locations.home,
      live: frame.devices[key], cached: cachedPowerOcean,
      rows: [previous, day].flatMap(date => db.get('po-raw-v1:' + date) ?? []) };
  };
}

test('invalid late PV cannot turn repeated PowerOcean watts into independent imports', async t => {
  const send = await gateway(t);
  for (let s = 0; s <= 720; s += 120)
    await send(s, { ...charge(s), ...watts, socUpdatedAt: iso(s - 15) });
  const before = await send(1200);
  assert.equal(before.home.days[day].slice(0, 13), '0'.repeat(13));
  assert.equal(before.home.coverage[day].slice(0, 12), '1'.repeat(12));
  const bad = { ...charge(300), solarW: -1, socUpdatedAt: iso(285) };
  const after = await send(1200, bad);
  assert.equal(after.live, undefined);
  assert.equal(after.cached.updatedAt, iso(705));
  assert.equal(after.home.days[day].slice(0, 13), '0'.repeat(13));
  assert.deepEqual(after, before);
  assert.deepEqual(await send(1200, bad), before);

  // A real partial measurement keeps its own clock, without the invalid PV field.
  const partial = await send(1200, { ...bad, batteryW: 220 });
  assert.deepEqual(partial.rows.find(r => r[0] === at(300)), [at(300), null, null, null, 220, null]);
  assert.deepEqual(partial.home, before.home);
});

test('a delayed valid SOC cannot borrow an invalid power clock to bridge a 260 s gap across UTC midnight', async t => {
  const send = await gateway(t);
  await send(-240, { ...charge(-240), socOnly: true });
  await send(240, { ...charge(240), socOnly: true });
  const late = { ...charge(0), homeW: -0.1, socUpdatedAt: iso(-20) };
  const result = await send(880, late);
  assert.equal(result.home.coverage[previous].slice(-4), '1110');
  assert.equal(result.home.coverage[day], undefined);
  assert.equal(result.home.coverageAt, at(240));
  assert.equal(result.cached.updatedAt, iso(240));
  assert.deepEqual(result.rows.map(r => r[0]), [-240, -20, 240].map(at));
  assert.deepEqual(await send(880, late), result);
  // Exactly 240 seconds to each side, now supported by a genuine signed reading.
  const restored = await send(900, { updatedAt: iso(0), batteryW: -100 });
  assert.equal(restored.home.coverage[previous].slice(-4), '1111');
  assert.equal(restored.home.coverage[day].slice(0, 5), '11110');
  assert.equal(restored.live, undefined);
});

test('out-of-range input and output cannot reach history through the raw MQTT packet or REST', async t => {
  const send = await gateway(t);
  for (const s of [0, 120]) {
    const result = await send(s, { updatedAt: iso(s), inputW: 20001, outputW: -1 });
    assert.equal(result.live, undefined);
    assert.equal(result.home.coverageAt, null);
    assert.deepEqual(result.rows, []);
    assert.equal(result.home.emptySince, undefined);
  }
});

test('rejecting all watts keeps a valid direct SOC even when the cache is newer', async t => {
  const send = await gateway(t);
  await send(0, charge(0));
  await send(480, { ...charge(480), socOnly: true });
  const before = await send(1140);
  const late = { ...charge(240), solarW: -1 };
  for (const patch of [{ updatedAt: iso(239.999) }, { socObservation: charge(0) },
    { socChoice: { conflict: true } }, { retained: true }, { estimated: true }, { source: 'official-api' }])
    assert.deepEqual(await send(1140, { ...late, ...patch }), before);
  const result = await send(1140, late);
  assert.deepEqual(result.rows[1], [at(240), null, null, null, null, 70]);
  assert.equal(result.home.coverage[day].slice(0, 9), '111111110');
  assert.doesNotMatch(result.home.days[day], /[12]/);
  assert.equal(result.cached.updatedAt, iso(480));
  assert.equal(result.live, undefined);
  assert.deepEqual(await send(1140, late), result);
});

test('PowerOcean accepts signed grid and battery watts and applies the correct bounds to each fallback', async () => {
  const { mergePowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const merge = fields => mergePowerOceanSamples([], [{ updatedAt: iso(0), ...fields }], at(900));
  for (const field of ['inputW', 'outputW', 'homeW', 'solarW', 'batteryW', 'gridW']) {
    const max = ['inputW', 'outputW'].includes(field) ? 20000 : 30000;
    const min = ['gridW', 'batteryW'].includes(field) ? -max : 0;
    for (const value of [min - 0.1, max + 0.1, NaN, Infinity, '0', true])
      assert.deepEqual(merge({ [field]: value }), [], field);
    for (const value of [min, 0, max])
      assert.deepEqual(merge({ [field]: value })[0].slice(1, 5).filter(Number.isFinite), [value], field);
  }
  assert.deepEqual(merge({ ...watts, gridW: -30000, inputW: 0, outputW: 50 }),
    [[at(0), -30000, 180, 0, 220, null]]);
  assert.deepEqual(merge({ gridW: 30001, inputW: 300, homeW: -1, outputW: 120 }), []);
});

test('replay ignores invalid stored consumption and PV without rewriting the original rows', async () => {
  const { emptyActual, classifyPowerOceanSamples, trackPowerOceanContact, replayPowerOcean } =
    await import('../cloudflare/ecoflow/actual.mjs');
  const rows = [0, 240, 480].map(s => [at(s), 400, 180, 0, 220, 70]);
  const samples = [...rows, [at(300), null, -1, -1, 220, null],
    [at(720), null, -1, -1, null, 70, at(700)]];
  const original = structuredClone(samples);
  const now = at(800);
  const contact = trackPowerOceanContact(emptyActual(), samples, now);
  assert.equal(contact.locations.home.coverageAt, at(700));
  const readings = classifyPowerOceanSamples(samples, now);
  assert.deepEqual(readings.map(r => r.at), [0, 240, 300, 480].map(at));
  assert.ok(readings.every(r => r.frozen && r.mode === '0'));
  const result = replayPowerOcean(contact, samples, now);
  assert.doesNotMatch(result.locations.home.days[day], /[12]/);
  assert.deepEqual(samples, original);
});

test('valid late watts can supplement invalid fields at the same clock without replacing other evidence', async () => {
  const { mergePowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const original = [[at(15), 400, -1, -1, 220, 70, at(0)]];
  const replacement = { ...charge(15, 72), gridW: 500, homeW: 180, solarW: 50 };
  const merge = (rows, patch) => mergePowerOceanSamples(rows, [{ ...replacement, ...patch }], at(915));
  for (const patch of [{ retained: true }, { estimated: true }, { source: 'official-api' }])
    assert.deepEqual(merge(original, patch), original);
  const fixed = merge(original);
  assert.deepEqual(fixed, [[at(15), 400, 180, 50, 220, 70, at(0)]]);
  assert.deepEqual(merge(fixed), fixed);
  assert.deepEqual(original, [[at(15), 400, -1, -1, 220, 70, at(0)]]);
});
