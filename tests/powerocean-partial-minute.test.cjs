const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = s => Date.parse(day + 'T00:00Z') + s * 1000;
const iso = s => new Date(at(s)).toISOString();

for (const supplied of [true, false]) {
  test(`late matching watts preserve the last PowerOcean ${supplied ? 'import' : 'outage'} minute and the SOC gap`, async t => {
    const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
    const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
    const db = new Map();
    const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v)) };
    let now, prior;
    t.mock.method(Date, 'now', () => now);
    async function observe(s, raw) {
      now = at(s);
      const privateFrame = { emittedAt: iso(s), devices: raw ? { [key]: raw } : {} };
      const official = { devices: { [key]: { updatedAt: iso(s), inputW: 500, outputW: 150, socPercent: 80 } } };
      const frame = mergeSources(privateFrame, official, now);
      const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
      if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
      prior = { privateFrame, frame, cachedPowerOcean };
      const gate = new TelemetryGate({ storage }, {});
      await gate.observeActual(prior);
      return publicActual(await gate.history(), now, 9).locations.home;
    }

    // The last SOC crosses into minute 27. Its trend opposes the grid readings.
    for (let i = 0; i <= 13; i++) {
      const power = i === 13 ? 1600 : 120 * i + 15, soc = i === 13 ? 1620 : 120 * i;
      const homeW = 180 + i, gridW = supplied ? homeW : 0;
      await observe(Math.max(power, soc), { updatedAt: iso(power), gridW, homeW, solarW: 0,
        batteryW: gridW - homeW, socUpdatedAt: iso(soc), socPercent: supplied ? 80 - i : 50 + i });
    }
    const before = await observe(2515);
    assert.equal(before.days[day].slice(0, 29), (supplied ? '1' : '2').repeat(27) + '00');
    assert.equal(before.withdrawn[day].slice(26, 29), '010');
    assert.equal(before.coverageAt, at(1620));

    // At the 15-minute limit only watts are admissible. No new live SOC or power.
    const watts = supplied ? { batteryW: 0 } : { gridW: 0, batteryW: -193 };
    const late = { updatedAt: iso(1615), ...watts, socUpdatedAt: iso(1595), socPercent: 60 };
    const originalRows = db.get('po-raw-v1:' + day);
    for (const patch of [{ retained: true }, { estimated: true }, { source: 'official-api' },
      { updatedAt: iso(1614.999) }]) {
      assert.deepEqual(await observe(2515, { ...late, ...patch }), before);
      assert.deepEqual(db.get('po-raw-v1:' + day), originalRows);
    }
    const after = await observe(2515, late);
    assert.equal(prior.frame.devices[key], undefined);
    assert.equal(prior.cachedPowerOcean.updatedAt, iso(1620));
    const rows = db.get('po-raw-v1:' + day);
    assert.equal(rows.length, originalRows.length + 1);
    assert.deepEqual(rows.at(-2), [at(1615), watts.gridW ?? null, null, null, watts.batteryW, null]);
    assert.equal(after.days[day].slice(26, 29), before.days[day].slice(26, 29));
    assert.deepEqual(after, before);
    assert.deepEqual(await observe(2515, late), after);
    assert.deepEqual(db.get('po-raw-v1:' + day), rows);
  });
}

const imported = s => [at(s), 180, 180, 0, 0, null];
const partial = s => [at(s), null, null, null, 0, null];

test('matching partial repeats preserve only their own minute and cannot corroborate or extend imports', async () => {
  const { emptyActual, replayPowerOcean, classifyPowerOceanSamples } = await import('../cloudflare/ecoflow/actual.mjs');
  const read = rows => replayPowerOcean(emptyActual(), rows, at(480)).locations.home;
  const rows = [imported(15), imported(135), partial(150), partial(175)];
  assert.equal(classifyPowerOceanSamples(rows, at(480)).at(-1).mode, '0');
  assert.equal(read([...rows, imported(255)]).days[day].slice(0, 6), '111000');
  assert.equal(read([...rows, partial(180)]).withdrawn[day].slice(0, 5), '00010');
  assert.equal(read([...rows, imported(179)]).days[day].slice(0, 4), '1110');
  assert.equal(read(rows.slice(1)).days[day][2], '0');
  assert.equal(read([imported(15), partial(45), imported(135)]).days[day].slice(0, 3), '000');
});

test('a changed, additional or contrary watt reading ends the same-minute match', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const read = rows => replayPowerOcean(emptyActual(), rows, at(300)).locations.home.days[day].slice(0, 3);
  const pair = [imported(15), imported(135)];
  assert.equal(read([...pair, [at(150), null, 181, null, null, null], partial(165)]), '110');
  const noSolar = pair.map(row => [row[0], 180, 180, null, 0, null]);
  assert.equal(read([...noSolar, [at(150), null, null, 0, 0, null]]), '110');
  assert.equal(read([...pair, partial(150), [at(165), 0, 150, 0, -150, null]]), '112');
});

test('UTC replay keeps the exact confirmation limit, protected bins and frozen power rules', async () => {
  const { emptyActual, replayPowerOcean } = await import('../cloudflare/ecoflow/actual.mjs');
  const prior = emptyActual();
  prior.locations.home = { days: { [previous]: '2'.repeat(1440), [day]: '0345'.padEnd(1440, '0') } };
  for (const skew of [0, 0.001]) {
    const rows = [imported(-225 - skew), imported(15), partial(45)];
    const next = replayPowerOcean(prior, rows, at(600), at(0));
    assert.equal(next.locations.home.days[previous], prior.locations.home.days[previous]);
    assert.equal(next.locations.home.days[day].slice(0, 5), skew ? '03450' : '13450');
    assert.equal(replayPowerOcean(next, rows, at(600), at(0)), next);
  }
  const frozen = [imported(15), imported(255), imported(495), partial(510)];
  const home = replayPowerOcean(emptyActual(), frozen, at(600)).locations.home;
  assert.equal(home.days[day].slice(0, 9), '000000000');
});
