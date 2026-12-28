const test = require('node:test');
const assert = require('node:assert/strict');

const key = 'home:po', day = '2027-01-15', previous = '2027-01-14';
const at = seconds => Date.parse(day + 'T00:00:00Z') + seconds * 1000;
const iso = seconds => new Date(at(seconds)).toISOString();
const imported = seconds => [at(seconds), 400, 180, 0, 220, null];

test('late PowerOcean import in the same minute preserves the corroborated minute and the gap after it', async t => {
  const { TelemetryGate, mergeSources, retainPowerOcean } = await import('../cloudflare/ecoflow/worker.mjs');
  const { publicActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const db = new Map();
  const storage = { get: async k => db.get(k), put: async (k, v) => db.set(k, v) };
  const gate = new TelemetryGate({ storage }, {});
  let now, state;
  t.mock.method(Date, 'now', () => now);
  const history = async () => publicActual(await gate.history(), now, 9).locations.home;
  const packet = s => ({
    updatedAt: iso(s), gridW: 400, homeW: 180, solarW: 0, batteryW: 220,
    socUpdatedAt: iso(s - 15), socPercent: 70
  });
  async function observe(s, raw) {
    now = at(s);
    const privateFrame = { emittedAt: iso(s), devices: raw ? { [key]: raw } : {} };
    const frame = mergeSources(privateFrame, null, now);
    state = { privateFrame, frame, cachedPowerOcean: retainPowerOcean(state, privateFrame, now) };
    await gate.observeActual(state);
  }

  for (const s of [15, 135, 255]) await observe(s, packet(s));
  await observe(330);
  const before = await history();
  assert.equal(before.days[day].slice(0, 6), '111110');
  const late = packet(285);
  for (const patch of [{ retained: true }, { estimated: true }, { updatedAt: iso(285 - 0.001) }]) {
    await observe(1185, { ...late, ...patch });
    assert.deepEqual(await history(), before);
  }

  // At the 15-minute limit the power is historical only. Its SOC is already too old.
  await observe(1185, late);
  assert.equal(state.frame.devices[key], undefined);
  const rows = db.get('po-raw-v1:' + day);
  assert.deepEqual(rows.at(-1), imported(285));
  assert.equal(rows.some(row => row[0] === at(270)), false);
  const home = await history();
  assert.equal(home.coverageAt, at(285));
  assert.deepEqual(home.coverage, before.coverage);
  assert.deepEqual(home.days, before.days);
  assert.deepEqual(home.withdrawn, before.withdrawn);
  await observe(1185, late);
  assert.deepEqual(await history(), home);
  assert.deepEqual(db.get('po-raw-v1:' + day), rows);
});

test('PowerOcean import uses the nearest pair across UTC minutes and the exact 240-second limit', async () => {
  const { replayPowerOcean, emptyActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const cluster = [15, 30, 45].map(imported);
  for (const skew of [-1, 0, 1]) {
    const left = imported(-225), right = imported(285);
    left[0] -= skew;
    right[0] += skew;
    for (const rows of [[...cluster, left], [right, ...cluster]]) {
      const next = replayPowerOcean(emptyActual(), rows, at(360));
      const { days, withdrawn } = next.locations.home;
      assert.equal(days[day]?.[0] ?? '0', skew > 0 ? '0' : '1');
      assert.equal(withdrawn[day]?.[0] ?? '0', skew > 0 ? '1' : '0');
      if (rows.includes(left)) assert.equal(days[previous]?.at(-1) ?? '0', skew > 0 ? '0' : '1');
      assert.equal(replayPowerOcean(next, rows, at(360)), next);
    }
  }
});

test('same-minute PowerOcean imports cannot confirm each other or skip an intervening reading', async () => {
  const { replayPowerOcean, emptyActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const read = rows => replayPowerOcean(emptyActual(), rows, at(300)).locations.home;
  const repeats = [150, 155, 165].map(imported);
  assert.equal(read([...repeats, ...repeats]).withdrawn[day][2], '1');
  const pair = [15, 135].map(imported);
  for (const interruption of [[at(140), 0, 180, 0, -180, null], [at(140), 0, 0, 0, 0, null]]) {
    const home = read([...pair, interruption, ...repeats]);
    assert.equal(home.days[day].slice(0, 3), '110');
    assert.equal(home.withdrawn[day][2], '1');
  }
  const outage = [at(170), 0, 180, 0, -180, null];
  assert.equal(read([...pair, ...repeats, outage]).days[day].slice(0, 3), '112');
});

test('a corroborated PowerOcean minute does not extend into a gap near an outage, even with a SOC trend', async () => {
  const { replayPowerOcean, emptyActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const outage = seconds => [at(seconds), 0, 180, 0, -180, null];
  for (const direction of [-1, 1]) {
    const charge = Array.from({ length: 15 }, (_, i) => [at(120 * i), null, null, null, null, 60 + direction * i]);
    const rows = [...charge, imported(735), imported(765)];
    for (const [left, right, bins, mask] of [
      [imported(615), outage(855), '11102', '00010'],
      [outage(615), imported(855), '20111', '01000']
    ]) {
      const samples = [...rows, left, right];
      const next = replayPowerOcean(emptyActual(), samples, at(1800));
      assert.equal(next.locations.home.days[day].slice(10, 15), bins);
      assert.equal(next.locations.home.withdrawn[day].slice(10, 15), mask);
      assert.equal(replayPowerOcean(next, samples, at(1800)), next);
    }
  }
});

test('repeated imports preserve the original evidence through a replay boundary and respect protected bins', async () => {
  const { replayPowerOcean, emptyActual } = await import('../cloudflare/ecoflow/actual.mjs');
  const rows = [-105, 15, 30, 40, 45].map(imported);
  for (const code of '0345') {
    const old = emptyActual();
    old.locations.home = { days: { [previous]: '2'.repeat(1440), [day]: code.padEnd(1440, '0') } };
    const next = replayPowerOcean(old, rows, at(60), at(0));
    assert.equal(next.locations.home.days[previous], old.locations.home.days[previous]);
    assert.equal(next.locations.home.days[day][0], code === '0' ? '1' : code);
    assert.equal(next.locations.home.withdrawn?.[day]?.[0] ?? '0', '0');
  }
});
