import io
import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from audit_telemetry_health import delta_coverage, delta_observation
from check_live_status import check_delta_pro, delta_pro_signals
from check_powerocean_health import signal_states


class DeltaProChecks(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 13, 19, tzinfo=timezone.utc)
        self.row = dict(source="private-mqtt", socPercent=0, inputW=0, outputW=0, updatedAt=self.at(0))
        self.frame = {"devices": {"dacha:dp3": self.row, "dacha:d2": dict(self.row)},
                      "mqttCollectionAt": self.at(0)}

    def at(self, age):
        return (self.now - timedelta(seconds=age)).isoformat()

    def test_other_devices_cannot_mask_delta_failure(self):
        del self.frame["devices"]["dacha:dp3"]
        with redirect_stdout(io.StringIO()), self.assertRaisesRegex(ValueError, "DELTA Pro 3"):
            check_delta_pro(self.frame, self.now)

    def test_zero_is_valid_and_independent_charge_expires_first(self):
        self.row.update(updatedAt=self.at(240), socUpdatedAt=self.at(240.001))
        self.assertEqual(delta_pro_signals(self.frame, self.now), {"charge":"missing", "power":"available"})
        self.row.update(socUpdatedAt=self.at(0), updatedAt=self.at(241))
        self.assertEqual(delta_pro_signals(self.frame, self.now), {"charge":"available", "power":"missing"})

    def test_fallback_and_retention_are_explicit(self):
        self.row.update(source="official-api", updatedAt=self.at(150))
        states = signal_states({}, self.frame, self.now)
        self.assertEqual(states["dp3_soc"], ["unverified", "fallback"])
        self.row["updatedAt"] = self.at(151)
        self.assertEqual(delta_pro_signals(self.frame, self.now)["power"], "missing")
        self.row.update(source="private-mqtt", retained=True)
        self.assertEqual(delta_pro_signals(self.frame, self.now)["power"], "retained")

    def test_clock_progress_ignores_retained_and_out_of_order_values(self):
        from audit_telemetry_health import measurement_progress
        stamps = [self.at(i) for i in (4,3,2,1,0)]
        samples, selected = {}, {}
        for i in (4,1,2,3,0):
            self.row.update(updatedAt=self.at([10,10,15,10,1][i]), socUpdatedAt=stamps[i])
            samples[stamps[i]] = delta_observation(self.frame, self.now)
            selected[stamps[i]] = ("both", "retained", None,
                                   "separate" if i == 1 else "direct", self.now)
        report = measurement_progress(samples, selected)
        self.assertEqual(report["dp3_charge"], {"baseline":1, "advanced":4})
        self.assertEqual(report["dp3_power"], {"baseline":1, "advanced":1, "repeated":2, "regressed":1})
        self.assertEqual(report["powerocean_soc"], {"baseline":1, "separate":1, "repeated":3})
        self.assertEqual(report["river2_power"], {"retained":5})
        self.assertNotIn("2026", str(report))
        self.assertEqual(measurement_progress(samples, {})["unpaired"], 5)

    def test_malformed_delta_device_does_not_abort_other_stations(self):
        self.frame["devices"]["dacha:dp3"] = "invalid"
        self.assertEqual(delta_observation(self.frame,self.now),
                         {"charge":("missing",None),"power":("missing",None)})

    def test_partial_malformed_future_and_estimated_watts(self):
        for change in [dict(socOnly=True), dict(inputW=None), dict(outputW=20001),
                       dict(inputW=False), dict(updatedAt=self.at(-1)), dict(estimated=True)]:
            with self.subTest(change=change):
                frame = {"devices":{"dacha:dp3":dict(self.row, **change)}}
                self.assertEqual(delta_pro_signals(frame, self.now)["power"], "missing")

    def test_repeated_measurements_are_not_new_cycles_of_data(self):
        first = delta_observation(self.frame, self.now)
        self.row["socUpdatedAt"] = self.at(5)
        last = delta_observation(self.frame, self.now)
        result = delta_coverage({0:first, 1:first, 2:last})
        self.assertEqual(result["both"], 3)
        self.assertEqual(result["charge"]["distinct"], 2)
        self.assertEqual(result["power"]["distinct"], 1)
        self.assertNotIn("2026", str(result))

    def test_pair_does_not_depend_on_river_or_newer_unmatched_poll(self):
        from audit_telemetry_health import record_paths, path_counts
        paths = {}
        private = {"lastAttemptAt":self.at(0), "fieldCacheStatus":{
            "dacha:dp3":{"socPercent":0, "inputW":240, "outputW":240.01}}}
        record_paths(paths, self.frame, {}, self.now)
        record_paths(paths, self.frame, private, self.now)
        self.row.update(retained=True)
        record_paths(paths, self.frame, {}, self.now)
        self.frame["mqttCollectionAt"] = self.at(361)
        record_paths(paths, self.frame, private, self.now)
        self.assertEqual(len(paths), 1)
        report = path_counts(paths)
        self.assertEqual(report["dp3_soc"], {"present/available":1})
        self.assertEqual(report["dp3_watts"], {"expired/available":1})
        self.assertNotIn("2026", str(report))

    def test_independent_soc_clock_and_source_in_both_checks(self):
        from audit_telemetry_health import summarize
        from check_live_status import powerocean_observation
        cached = dict(self.row, source="official-api", socUpdatedAt=self.at(150))
        self.frame["cachedPowerOcean"] = cached
        for seconds, expected in ((150, True), (150.01, False), (-1, False)):
            cached["socUpdatedAt"] = self.at(seconds)
            report = summarize({}, self.frame, {}, self.now)["stations"]["home:po"]
            self.assertEqual(report["separate_soc_fresh"], expected)
            source, instant = powerocean_observation(self.frame, self.now)
            self.assertEqual(source, "separate" if expected else "missing")
            self.assertEqual(instant is not None, expected)
        cached.update(source="unknown",socUpdatedAt=self.at(0))
        self.assertEqual(powerocean_observation(self.frame,self.now), ("missing",None))

    def test_charge_only_never_supplies_watts(self):
        from audit_telemetry_health import summarize, river_power_origin
        self.frame["devices"]["solovky:r2"] = dict(self.row, socOnly=True)
        row = summarize({},self.frame,{},self.now)["stations"]["solovky:r2"]
        self.assertEqual(river_power_origin(self.frame,{},row), "missing")
        self.assertEqual(signal_states({},self.frame,self.now)["river_watts"][1],"missing")
