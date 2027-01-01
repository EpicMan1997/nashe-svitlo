const test = require('node:test');
const assert = require('node:assert/strict');

const home = 'home:po', day = '2027-01-15';
const at = s => Date.parse(day + 'T00:00Z') + s * 1000;
const iso = s => new Date(at(s)).toISOString();
const delta = s => ({ updatedAt: iso(s), inputW: 120, outputW: 70, socPercent: 60 });

async function scenario(t, socPercent, peer) {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
  let now, state;
  t.mock.method(Date, 'now', () => now);
  const last = { updatedAt: iso(0), socPercent, discharging: true };
  const mqtt = (s, devices) => ({ version: 1, mode: 'private-mqtt', emittedAt: iso(s), devices,
    lastKnown: s >= 0 ? { [home]: last } : {} });
  const observe = async (s, privateFrame, rest) => {
    now = at(s);
    const officialFrame = rest ? { devices: { [peer]: rest, [home]: rest } } : null;
    const frame = mergeSources(privateFrame, officialFrame, now);
    const cachedPowerOcean = retainPowerOcean(state, privateFrame, now);
    if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
    state = { frame, privateFrame, officialFrame, cachedPowerOcean };
    const gate = new TelemetryGate({ storage }, {});
    await gate.observeActual(state);
    const history = await gate.history();
    return { location: publicActual(history, now, 9).locations.home,
      short: publicActual(history, now).locations.home, devices: frame.devices,
      rows: db.get('po-raw-v1:' + day), cachedPowerOcean };
  };
  const drain = (s, load) => ({ updatedAt: iso(s), gridW: 0, homeW: load, batteryW: -load, solarW: 0 });
  await observe(-65, mqtt(-65, { [home]: drain(-65, 120) }));
  // Silence starts ten seconds after the SOC, at the last paired power reading.
  const prior = mqtt(10, { [home]: { ...drain(10, 130), socPercent, socUpdatedAt: iso(0) } });
  await observe(10, prior);
  return (s, cycle, reading, rest) => observe(s, cycle === null ? prior :
    mqtt(cycle, reading ? { [peer]: reading } : {}), rest);
}

for (const percent of [1, 10]) {
  const peer = 'dacha:dp3';
  test(`REST alone cannot establish PowerOcean silence at ${percent}% during MQTT loss`, async t => {
    const send = await scenario(t, percent, peer);
    const before = await send(309, null);
    // On a transport failure the gateway reuses the previous private snapshot.
    for (const s of [310, 330, 360]) {
      const result = await send(s, null, null, delta(310));
      assert.equal(result.devices[peer].source, 'official-api');
      assert.equal(result.devices[home], undefined);
      assert.deepEqual(result.rows, before.rows);
      assert.equal(result.cachedPowerOcean.updatedAt, iso(0));
      assert.equal(result.location.coverageAt, at(10));
      assert.equal(result.location.emptySince, undefined);
      assert.equal(result.short.atReserve, undefined);
    }
    const later = await send(1200, null);
    assert.equal(later.location.days[day].slice(0, 20), '2' + '0'.repeat(19));
    assert.deepEqual(later.location.coverage, before.location.coverage);
  });

  test(`a duplicate collection cannot complete the five-minute wait at ${percent}%`, async t => {
    const send = await scenario(t, percent, peer);
    const reading = delta(300);
    for (const s of [309.999, 310, 330]) {
      const result = await send(s, 309.999, reading);
      assert.equal(result.location.emptySince, undefined);
    }
    const fresh = await send(340, 340, delta(340));
    assert.equal(fresh.location.emptySince, at(0));
    assert.equal(fresh.short.atReserve, percent === 10 ? true : undefined);
    assert.equal(fresh.location.coverageAt, at(10));
  });

  test(`a newer collection with the same early peer cannot extend the outage at ${percent}%`, async t => {
    const send = await scenario(t, percent, peer);
    const reading = delta(309.999);
    const before = await send(309.999, 309.999, reading);
    for (const s of [310, 320, 420]) {
      const result = await send(s, s, reading, delta(s));
      assert.equal(result.location.emptySince, undefined);
      assert.deepEqual(result.location.coverage, before.location.coverage);
    }
    const later = await send(1200, 1200);
    assert.equal(later.location.days[day].slice(0, 20), '2' + '0'.repeat(19));
  });

  test(`only a genuine MQTT peer in the collection supports silence at ${percent}%`, async t => {
    const send = await scenario(t, percent, peer);
    for (const reading of [null, { ...delta(310), retained: true }, { ...delta(310), estimated: true },
      { ...delta(310), source: 'official-api' }, { ...delta(310), source: 'unknown' },
      { ...delta(310), socPercent: 101 }, { ...delta(310), updatedAt: null },
      delta(79.999), delta(310.001)]) {
      const result = await send(320, 310, reading, delta(315));
      assert.equal(result.location.emptySince, undefined);
    }
    // Isolate the 240 s TTL from the five-minute wait. Both measurements
    // are after the cutoff, and REST supplies the card for a partial packet.
    const expired = await send(551, 540, delta(310.999), delta(545));
    assert.equal(expired.location.emptySince, undefined);
    const result = await send(551, 540, { updatedAt: iso(311), socPercent: 60 }, delta(545));
    assert.equal(result.devices[peer].source, 'official-api');
    assert.equal(result.location.emptySince, at(0));
    assert.equal(result.location.coverageAt, at(10));
  });

  test(`a repeated DELTA 2 charge cannot establish PowerOcean silence at ${percent}%`, async t => {
    const send = await scenario(t, percent, 'solovky:d2');
    const packet = { ...delta(310), socUpdatedAt: iso(79.999) };
    for (const reading of [{ ...packet, socOnly: true }, { ...packet, inputW: undefined },
      { ...packet, socOnly: true, socUpdatedAt: iso(309.999) },
      { ...delta(310), socOnly: true, socChoice: { conflict: true } },
      { ...delta(310), socOnly: true, socObservation: delta(79.999) },
      { ...packet, socOnly: true, socUpdatedAt: iso(310.001) }]) {
      const result = await send(320, 310, reading, delta(315));
      assert.equal(result.location.emptySince, undefined);
    }
    // The same old SOC does not invalidate a genuine fresh power pair.
    const result = await send(320, 310, packet);
    assert.equal(result.location.emptySince, at(0));
  });
}
