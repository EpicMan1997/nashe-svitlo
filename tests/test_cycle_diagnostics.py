"""Offline checks for the evidence shared by scheduled and detailed audits."""
import json
import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from audit_telemetry_health import cycle_evidence, river_power_origin, summarize
from check_powerocean_health import record_paths, report_signals
from telemetry_cycles import cycle_diagnostics


class CycleDiagnosticsTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 18, 1, 10, tzinfo=timezone.utc)
        self.packet = {"missing": ["inputW", "outputW"], "cachedComplete": True,
                       "cachedUpdatedAt": self.ago(180)}
        self.private = {"lastAttemptAt": self.ago(60), "river2": self.packet,
                        "fieldCacheStatus": {"solovky:r2": {"inputW": 1, "outputW": 180}}}
        self.river = {"source": "private-mqtt", "updatedAt": self.ago(180),
                      "inputW": 393, "outputW": 1234}
        self.po = {"source": "private-mqtt", "updatedAt": self.ago(60),
                   "batteryW": -987, "supplyMode": "0", "poEvidenceReason": "power-stuck"}
        self.frame = {"mqttCollectionAt": self.ago(60),
                      "devices": {"home:po": self.po, "solovky:r2": self.river}}

    def ago(self, seconds):
        return (self.now - timedelta(seconds=seconds)).isoformat()

    def report(self):
        out = StringIO()
        with patch.dict("os.environ", GITHUB_STEP_SUMMARY=""), redirect_stdout(out):
            report_signals(self.private, self.frame, self.now)
        for value in ("2026", "1234", "393", "-987", "private-mqtt"):
            self.assertNotIn(value, out.getvalue())
        return [json.loads(line.split(" ", 1)[1]) for line in out.getvalue().splitlines()
                if line.startswith("CYCLE_DIAGNOSTICS ")]

    def test_cache_hit_is_not_a_new_pair_and_reports_match(self):
        paths = {}
        record_paths(paths, self.frame, self.private, self.now)
        report, = self.report()
        self.assertEqual(report, cycle_diagnostics(paths))
        self.assertEqual(report["river_delivery"], {"present/available/neither/within-ttl/same-clock": 1})
        self.assertEqual(report["po_unknown_by_soc"], {"power-stuck/missing": 1})
        self.assertEqual(report["po_stuck_pct_of_unknown"], 100)
        result = summarize({}, self.frame, self.private, self.now)
        origin = river_power_origin(self.frame, self.private, result["stations"]["solovky:r2"])
        self.assertEqual(origin, "cached_or_partial")
        result["river2_power_origin"] = origin
        self.assertIsNone(cycle_evidence(self.frame, self.private, result, self.now)[2])

    def test_expiry_after_collection_and_missing_gateway_field(self):
        self.packet["missing"] = ["inputW"]
        self.private["fieldCacheStatus"]["solovky:r2"]["outputW"] = 180.001
        self.river["updatedAt"] = self.ago(181)
        del self.river["inputW"]
        self.assertEqual(self.report()[0]["river_delivery"],
                         {"present/missing/partial/over-ttl/older-gateway": 1})

    def test_mismatched_cycle_and_stale_frame(self):
        self.private["lastAttemptAt"] = self.ago(1)
        self.assertEqual(self.report()[0]["river_delivery"], {"unverified": 1})
        self.frame["mqttCollectionAt"] = self.ago(361)
        self.assertEqual(self.report(), [])

    def test_untrusted_metadata_cannot_supply_log_labels(self):
        self.packet.update(missing=[{}], cachedUpdatedAt="invalid")
        self.assertEqual(self.report()[0]["river_delivery"],
                         {"present/available/unreported/within-ttl/unverified": 1})
        self.packet.update(missing=[], cachedUpdatedAt=self.ago(181))
        self.assertEqual(self.report()[0]["river_delivery"],
                         {"present/available/both/within-ttl/newer-gateway": 1})
