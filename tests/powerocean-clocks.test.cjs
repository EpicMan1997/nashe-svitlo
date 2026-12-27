const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po';
const day = '2027-01-15';
const time = seconds => Date.parse(day + 'T00:00:00Z') + seconds * 1000;
const iso = seconds => new Date(time(seconds)).toISOString();

async function historyFixture(t) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const now = time(660);
  t.mock.method(Date, 'now', () => now);
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, v) };
  const gate = new TelemetryGate({ storage }, {});
  const home = async () => publicActual(await gate.history(), now, 9).locations.home;
  async function observe(devices, lastKnown = {}) {
    const privateFrame = { emittedAt: iso(660), devices, lastKnown };
    const frame = mergeSources(privateFrame, null, now);
    await gate.observeActual({ privateFrame, frame, cachedPowerOcean: retainPowerOcean(null, privateFrame, now) });
  }
  const watts = at => observe({ [key]: { updatedAt: iso(at), batteryW: 0 } });
  const charge = (at, value, packet = at) => observe({}, {
    [key]: { updatedAt: iso(packet), socUpdatedAt: iso(at), socPercent: value, discharging: false }
  });
  return { db, home, observe, watts, charge };
}

test('a delayed PowerOcean SOC duplicate cannot bridge a gap in gateway history', async t => {
  const { db, home, watts, charge } = await historyFixture(t);
  await charge(0, 60);
  await watts(120);
  await watts(560);
  await charge(300, 62, 320);
  await charge(300, 62, 320);
  await charge(600, 64);

  // The gap is 260 s from the charge, even though the packet is only 240 s away.
  const gap = await home();
  assert.equal(gap.coverage[day].slice(0, 11), '11111000010');
  assert.doesNotMatch(gap.days[day]?.slice(0, 11) ?? '', /[12]/);
  assert.deepEqual(db.get('po-raw-v1:' + day).map(row => row[0]), [0, 120, 300, 560, 600].map(time));

  // A genuine late measurement at the same packet time does establish contact.
  await watts(320);
  const restored = await home();
  assert.equal(restored.coverage[day].slice(0, 10), '1111111111');
  assert.equal(restored.days[day].slice(1, 11), '1111111111');
});

test('PowerOcean SOC-only history stays on its UTC day across repeats and missing packets', async t => {
  const { db, home, observe, charge } = await historyFixture(t);
  await charge(-10, 85, 5);
  await charge(-10, 85, 5);
  await observe({ [key]: { updatedAt: iso(60), socPercent: 84, batteryW: -50, retained: true } });
  await observe({});
  assert.deepEqual(db.get('po-raw-v1:2027-01-14'), [[time(-10), null, null, null, null, 85]]);
  assert.equal(db.has('po-raw-v1:' + day), false);
  const result = await home();
  assert.equal(result.coverageAt, time(-10));
  assert.deepEqual(result.coverage, {});
  assert.deepEqual(result.days, {});
});

test('PowerOcean trends use both real clocks in stored rows and ignore SOC-only packet times', async () => {
  const { powerOceanSocTrend, mergePowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const charge = [time(320), null, null, null, null, 62, time(300)];
  const next = [time(560), null, null, null, 0, null];
  const trend = row => powerOceanSocTrend([row, next], time(600));
  assert.equal(trend(charge).has(time(420)), false);
  assert.equal(trend([time(300), null, null, null, 0, 62, time(320)]).has(time(420)), true);
  const invalid = [...charge.slice(0, 6), null];
  assert.equal(trend(invalid).has(time(420)), false);
  const dense = Array.from({ length: 1440 }, (_, i) => [time(60 * i), null, null, null, 0, null]);
  const compacted = mergePowerOceanSamples([...dense, invalid], [], time(86400));
  assert.deepEqual(compacted[5], dense[5]);
});

test('PowerOcean snapshot expires SOC independently and keeps the historical charge clock', async () => {
  const { mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const now = time(600);
  const raw = { updatedAt: iso(380), batteryW: -80, socPercent: 0, socUpdatedAt: iso(359), discharging: true };
  const packet = row => ({ emittedAt: iso(600), devices: { [key]: row }, lastKnown: { [key]: row } });
  const snapshot = row => mergeSources(packet(row), null, now);
  const frame = snapshot(raw);
  assert.equal(frame.devices[key].batteryW, -80);
  assert.equal(frame.devices[key].socPercent, null);
  assert.equal(frame.lastKnown[key].updatedAt, iso(359));
  assert.equal(retainPowerOcean(null, packet(raw), now).updatedAt, iso(359));
  assert.equal(snapshot({ ...raw, socUpdatedAt: iso(360) }).devices[key].socPercent, 0);
  for (const socUpdatedAt of ['', null, 'invalid', iso(601)]) {
    const bad = snapshot({ ...raw, socUpdatedAt });
    assert.equal(bad.devices[key].socPercent, null);
    assert.equal(bad.lastKnown[key], undefined);
  }
  const socObservation = { updatedAt: 'invalid', socUpdatedAt: iso(590), socPercent: 40 };
  assert.equal(retainPowerOcean(null, packet({ socObservation }), now), null);
});

test('PowerOcean late replay checks the 15-minute window on each field', async () => {
  const { mergePowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const raw = { updatedAt: iso(20), batteryW: -80, socPercent: 60 };
  const merge = socUpdatedAt => mergePowerOceanSamples([], [{ ...raw, socUpdatedAt }], time(900));
  for (const clock of [iso(-1), '', null, 'invalid', iso(901)]) {
    assert.deepEqual(merge(clock), [[time(20), null, null, null, -80, null]]);
  }
  assert.deepEqual(merge(iso(0)), [[time(20), null, null, null, -80, 60, time(0)]]);
});
