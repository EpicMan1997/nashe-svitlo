"""PowerOcean replay, the public UTC minute contract and the Kyiv archive."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from actual_history import day_record, verified_merge
from create_snapshot import project
from history_quality import history_quality


NOW = datetime(2027, 1, 15, 0, 16, 10, tzinfo=timezone.utc)
DAY = NOW.date().isoformat()
SCENARIO = """
import {TelemetryGate, mergeSources, retainPowerOcean} from './cloudflare/ecoflow/worker.mjs';
import {publicActual} from './cloudflare/ecoflow/actual.mjs';
const day = process.argv[2], start = Date.parse(day + 'T00:00Z'), key = 'home:po';
const iso = ms => new Date(start + ms).toISOString();
const db = new Map(), storage = {
  get: async k => db.get(k), put: async (k, v) => db.set(k, structuredClone(v))
};
let now, prior;
Date.now = () => now;
async function observe(ms, raw) {
  now = start + ms;
  const delta = {updatedAt: iso(ms), socPercent: 70, inputW: 0, outputW: 120};
  const devices = {'dacha:dp3': delta, 'solovky:d2': delta};
  if (raw) devices[key] = raw;
  const privateFrame = {version: 1, mode: 'private-mqtt', emittedAt: iso(ms), devices};
  const official = {devices: {[key]: {...delta, inputW: 250}}};
  const frame = mergeSources(privateFrame, official, now);
  const cachedPowerOcean = retainPowerOcean(prior, privateFrame, now);
  if (cachedPowerOcean) frame.cachedPowerOcean = cachedPowerOcean;
  prior = {privateFrame, frame, cachedPowerOcean};
  const gate = new TelemetryGate({storage}, {});
  await gate.observeActual(prior);
  return publicActual(await gate.history(), now, 9);
}
const watts = ms => ({updatedAt: iso(ms), gridW: 0, homeW: 130, batteryW: -130,
  solarW: 0, socPercent: 72, socUpdatedAt: iso(ms - 15000)});
// The charge leads power by 15 seconds, crossing UTC midnight.
const minute = 60000, arrival = 16 * minute + 10000;
for (let m = -8; m <= 16; m += 2) {
  const ms = m * minute + 10000;
  await observe(ms, m < 0 || process.argv[1] === 'frozen' ? watts(ms - 1000) : null);
}
const cutoff = arrival - 15 * minute;
const late = {...watts(cutoff), homeW: 140, batteryW: -140};
const isolated = {updatedAt: iso(5 * minute + 20000), socOnly: true, socPercent: 72};
const snapshot = raw => observe(arrival, raw);
const emit = frame => console.log(JSON.stringify(frame));
"""


def scenario(mode, steps):
    output = subprocess.check_output(
        ["node", "--input-type=module", "-e", SCENARIO + steps, mode, DAY], cwd=ROOT, timeout=20)
    return [json.loads(line) for line in output.splitlines()]


class PowerOceanWithdrawalTests(unittest.TestCase):
    def test_midnight_frozen_watts_with_contact_preserve_the_snapshot(self):
        frame, repeat = scenario("frozen", """
            emit(await snapshot(watts(arrival - 1000)));
            emit(await snapshot(watts(arrival - 1000)));
        """)
        self.assertEqual(frame, repeat)
        locations = project(frame, NOW)["locations"]
        home = locations["home"]
        self.assertEqual(home["days"][DAY], "0" * 1440)
        self.assertEqual(home["coverage"][DAY], "1" * 16 + "0" * 1424)
        self.assertEqual(home["withdrawn"][DAY], "1" * 16 + "0" * 1424)
        quality = history_quality(frame, NOW)["home"]["today"]
        self.assertEqual((quality["missing_minutes"], quality["unknown_with_contact"]), (0, 25))
        for key in ("dacha", "solovky"):
            self.assertEqual(locations[key]["days"][DAY][:16], "2" * 16)

    def test_archive_retracts_only_flagged_automatic_minutes(self):
        frame, = scenario("frozen", "emit(await snapshot(null));")
        today = NOW.date() + timedelta(days=1)
        old = day_record({DAY: ("345" + "2" * 14).ljust(1440, "0")}, NOW.date())
        archive = {"version": 1, "locations": {"home": {DAY: old}, "dacha": {}, "solovky": {}}}
        result = verified_merge(archive, frame, {}, {}, today)
        record = result["locations"]["home"][DAY]
        self.assertEqual((record["on"], record["off"], record["generator"], record["recovered"]),
                         (1, 2, 1, 2))
        self.assertEqual(record["confirmed"], old["confirmed"])
        self.assertEqual(record["segments"][-1], [136, 137, "2"])
        self.assertEqual(verified_merge(result, frame, {}, {}, today), result)

    def test_missing_day_and_isolated_charge_do_not_create_supply_blocks(self):
        before, isolated, delayed, repeat = scenario("gap", """
            await snapshot({...late, updatedAt: iso(cutoff - 1)});
            emit(await snapshot({...late, retained: true}));
            emit(await snapshot(isolated));
            emit(await snapshot(late));
            emit(await snapshot(late));
        """)
        for frame in (before, isolated):
            home = project(frame, NOW)["locations"]["home"]
            self.assertNotIn(DAY, home["days"])
            self.assertNotIn(DAY, home.get("withdrawn", {}))
            self.assertNotIn(DAY, home["coverage"])
            self.assertEqual(history_quality(frame, NOW)["home"]["today"]["missing_minutes"], 16)
        charge_at = NOW.replace(minute=5, second=20)
        self.assertEqual(isolated["locations"]["home"]["coverageAt"], int(charge_at.timestamp()) * 1000)
        self.assertEqual(delayed, repeat)
        home = project(delayed, NOW)["locations"]["home"]
        self.assertEqual(home["days"][DAY], "22" + "0" * 1438)
        self.assertEqual(home["coverage"][DAY], "1" + "0" * 1439)
        # The late watts are 250 s away. They cannot authorize a withdrawal
        # at the lone charge timestamp just by creating a block on that date.
        self.assertNotIn(DAY, home.get("withdrawn", {}))

    def test_isolated_charge_cannot_erase_an_existing_automatic_minute(self):
        frame, = scenario("gap", """
            const home = db.get('actual-v1').locations.home;
            home.days[day] = '000002'.padEnd(1440, '0');
            emit(await snapshot(isolated));
        """)
        home = project(frame, NOW)["locations"]["home"]
        self.assertEqual(home["days"][DAY][5], "2")
        self.assertNotIn(DAY, home["withdrawn"])

    def test_existing_unpaired_mask_cannot_invent_a_day_after_restart(self):
        frame, later = scenario("gap", """
            const home = db.get('actual-v1').locations.home;
            home.withdrawn[day] = '000001'.padEnd(1440, '0');
            emit(await snapshot(null));
            emit(await snapshot(late));
        """)
        home = project(frame, NOW)["locations"]["home"]
        self.assertNotIn(DAY, home["days"])
        self.assertNotIn(DAY, home["withdrawn"])
        self.assertIn(str(NOW.date() - timedelta(days=1)), home["withdrawn"])
        self.assertNotIn(DAY, project(later, NOW)["locations"]["home"]["withdrawn"])

    def test_projection_and_late_recovery_cannot_reactivate_an_unpaired_mask(self):
        projected, closed = scenario("gap", """
            const home = db.get('actual-v1').locations.home;
            home.withdrawn[day] = '000001'.padEnd(1440, '0');
            home.emptySince = start + 12 * minute;
            emit(await snapshot(null));
            emit(await snapshot({updatedAt: iso(14 * minute), socPercent: 3}));
        """)
        home = project(projected, NOW)["locations"]["home"]
        self.assertEqual(home["days"][DAY][12:16], "2222")
        self.assertNotIn(DAY, home["withdrawn"])
        home = project(closed, NOW)["locations"]["home"]
        self.assertEqual(home["days"][DAY][12:16], "2200")
        self.assertEqual(home["withdrawn"][DAY], "0" * 14 + "11" + "0" * 1424)
