"""Exercise the post-publication probe without network traffic."""
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from refresh_telemetry import diagnostics, main, read_pair, router_cycle


class RefreshTelemetryTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime.now(timezone.utc)
        self.stamp = (self.now - timedelta(seconds=15)).isoformat()
        sample = dict(updatedAt=self.stamp, source="private-mqtt", inputW=0, outputW=1234)
        self.frame = dict(version=1, mode="worker-poll", mqttEnabled=True,
                          emittedAt=self.stamp, mqttCollectionAt=self.stamp, devices={
                              "dacha:dp3": dict(sample, socPercent=87.65),
                              "home:po": dict(sample, poEvidenceReason="power-stuck", supplyMode="0"),
                              "solovky:r2": dict(sample, retained=True),
                              "solovky:d2": dict(sample),
                          })
        self.private = dict(lastAttemptAt=self.stamp, river2={"missing": ["inputW"]},
                            fieldCacheStatus={"solovky:r2": {"inputW": 230, "outputW": 10}})

    def test_router_cycle_deduplicates_without_exposing_values(self):
        self.frame["devices"]["dacha:d2"] = dict(self.frame["devices"]["dacha:dp3"])
        self.private.update(routerWindowVersion=1, stationStatus={"dacha:d2":{"missing":[]}})
        result = router_cycle(self.frame, self.private, self.now)
        self.assertEqual(result, {"cycle":int(datetime.fromisoformat(self.stamp).timestamp()),
                                  "delivery":"complete-pair/mqtt","window_version":1})
        self.assertEqual(router_cycle(self.frame,self.private,self.now+timedelta(seconds=1)),result)
        self.private["lastAttemptAt"]="other"
        self.assertEqual(router_cycle(self.frame,self.private,self.now)["delivery"],"unverified/mqtt")
        self.assertIsNone(router_cycle(self.frame,self.private,self.now)["window_version"])
        self.assertIsNone(router_cycle(self.frame,self.private,self.now+timedelta(minutes=7)))
        self.assertNotIn("87.65", str(result))
        self.assertNotIn("1234", str(result))

    def test_cycle_preserves_supply_uncertainty_and_independent_clocks(self):
        signals, cycles, delta = diagnostics(self.frame, self.private, self.now)
        self.assertEqual(signals["dp3_soc"][1], "available")
        self.assertEqual(cycles["po_unknown_by_soc"], {"power-stuck/missing": 1})
        self.assertEqual(cycles["river_delivery"], {"present/retained/partial/over-ttl/unverified": 1})
        self.assertEqual(delta, {"evidence": "decisive", "history": "unknown"})
        self.frame["devices"]["solovky:d2"]["source"] = "official-api"
        self.assertEqual(diagnostics(self.frame, self.private, self.now)[2]["evidence"], "unavailable")

    def test_unavailable_collector_does_not_erase_gateway_evidence(self):
        start = threading.Barrier(2, timeout=3)

        def fetch(worker, endpoint):
            start.wait()
            if worker == "nashe-svitlo-private":
                raise TimeoutError("sensitive")
            return self.frame

        with patch("refresh_telemetry.fetch", side_effect=fetch) as mock:
            frame, private = read_pair()
        self.assertCountEqual([call.args for call in mock.call_args_list],
                              [("nashe-svitlo-private", "health"), ("nashe-svitlo-ecoflow", "snapshot")])
        signals, cycles, _ = diagnostics(frame, private, self.now)
        self.assertEqual(signals["dp3_watts"], ["unverified", "available"])
        self.assertEqual(cycles["river_delivery"], {"unverified": 1})

    def test_stale_cycle_or_stale_response_never_counts(self):
        for field, delay in (("emittedAt", 151), ("mqttCollectionAt", 361), ("mqttCollectionAt", -1)):
            with self.subTest(field=field, delay=delay), self.assertRaises(ValueError):
                diagnostics({**self.frame, field: (self.now - timedelta(seconds=delay)).isoformat()},
                            self.private, self.now)

    def test_logs_are_aggregate_only_on_success_and_failure(self):
        out = StringIO()
        with patch("refresh_telemetry.read_pair", return_value=(self.frame, self.private)), redirect_stdout(out):
            self.assertEqual(main(), 0)
        self.assertEqual(out.getvalue().count("CYCLE_DIAGNOSTICS "), 1)
        for value in ("1234", "87.65", self.stamp, "private-mqtt"):
            self.assertNotIn(value, out.getvalue())
        out = StringIO()
        with patch("refresh_telemetry.read_pair", side_effect=OSError("sensitive")), redirect_stdout(out):
            self.assertEqual(main(), 1)
        self.assertIn("::warning::", out.getvalue())
        self.assertNotIn("sensitive", out.getvalue())
        self.assertNotIn("CYCLE_DIAGNOSTICS", out.getvalue())


class StationWarningTests(unittest.TestCase):
    def test_station_degradation_is_independent_and_values_never_reach_warnings(self):
        from refresh_telemetry import station_warnings, STATIONS
        now = datetime.now(timezone.utc)
        stamp = now.isoformat()
        row = dict(updatedAt=stamp, source="private-mqtt", inputW=0, outputW=0, socPercent=73.21)
        devices = {key: dict(row) for key in STATIONS}
        frame = dict(version=1, mode="worker-poll", mqttEnabled=True, emittedAt=stamp,
                     mqttCollectionAt=stamp, devices=devices)
        devices["home:po"].update(batteryW=0, operation="holding", supplyMode="1")

        def warnings():
            return list(station_warnings(frame, *diagnostics(frame, {}, now), now))

        self.assertEqual(warnings(), [])
        for key in STATIONS:
            with self.subTest(key=key):
                original = devices.pop(key)
                self.assertTrue(warnings())
                devices[key] = original
        devices["home:po"].update(supplyMode="0", operation="unknown", poEvidenceReason="power-stuck")
        devices["solovky:r2"]["retained"] = True
        devices["solovky:d2"]["source"] = "official-api"
        devices["unknown-secret"] = {}
        result = warnings()
        self.assertEqual(len(result), 3)
        self.assertIn("PowerOcean supply unknown because power readings are frozen", result)
        self.assertIn("solovky:r2 power retained", result)
        self.assertIn("solovky:d2 has no fresh private supply evidence", result)
        self.assertNotIn("73.21", str(result))
        self.assertNotIn("unknown-secret", str(result))

    def test_fresh_classified_dp3_warns_only_for_continuous_prior_contact_gap(self):
        from refresh_telemetry import station_warnings
        now = datetime(2026, 12, 21, 1, 30, 15, tzinfo=timezone.utc)
        stamp = now.isoformat()
        row = dict(updatedAt=stamp, source="private-mqtt", inputW=100, outputW=20,
                   supplyMode="1", socPercent=70)
        day = now.date().isoformat()
        history = dict(lastAt=int(now.timestamp()*1000), days={day: "0"*1440},
                       coverage={day: "1"*1440})
        frame = dict(version=1, mode="worker-poll", mqttEnabled=True, emittedAt=stamp,
                     mqttCollectionAt=stamp, devices={"dacha:dp3": row},
                     actual={"locations": {"dacha": history}})

        def warnings():
            return [w for w in station_warnings(frame, *diagnostics(frame, {}, now), now)
                    if w.startswith("DELTA Pro 3")]

        self.assertEqual(warnings(), ["DELTA Pro 3 supply unknown for 10 minutes with contact before sample"])
        history["coverage"][day] = "0"*81 + "1"*1359
        self.assertEqual(warnings(), [])
        history["coverage"][day] = "1"*1440
        history["lastAt"] -= 1
        self.assertEqual(warnings(), [])
