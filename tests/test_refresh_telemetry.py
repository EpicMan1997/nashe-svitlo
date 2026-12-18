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
from refresh_telemetry import diagnostics, main, read_pair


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
