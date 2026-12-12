"""Offline regression tests for the telemetry audit."""
import unittest
from datetime import datetime
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from audit_telemetry_health import history_quality, river_power_origin


class HistoryQualityTests(unittest.TestCase):
    def report(self, days, stamp="2026-12-12T00:02:30+00:00"):
        actual = {"locations": {"home": {"days": days}}}
        return history_quality(actual, datetime.fromisoformat(stamp))["home"]

    def test_utc_seam_and_unfinished_minute(self):
        today = self.report({"2026-12-11": "1"*1438+"00", "2026-12-12": "001"+"0"*1437})["today"]
        self.assertEqual(today["minutes"], 122)
        self.assertEqual(today["longest_gap"], 4)
        self.assertEqual(today["inferred"], 118)

    def test_dst_days(self):
        for date, length in (("03-30", 1380), ("10-26", 1500)):
            report = self.report({}, "2026-"+date+"T05:00:00+00:00")["yesterday"]
            self.assertEqual(report["missing_minutes"], length)
            self.assertEqual(report["longest_gap"], length)

    def test_invalid_is_unknown_and_exclusions_are_separate(self):
        today = self.report({"2026-12-11":"345"*480,"2026-12-12":"X"*1440})["today"]
        self.assertEqual((today["confirmed"], today["excluded"]), (80,40))
        self.assertEqual(today["invalid_minutes"], 2)
        self.assertEqual(today["unknown"], 2)

    def test_midnight(self):
        self.assertEqual(self.report({}, "2026-12-11T22:00:00+00:00")["today"]["minutes"], 0)

    def test_retained_sample_is_not_a_new_packet(self):
        frame = {"mqttCollectionAt":"a","devices":{"solovky:r2":{"retained":True}}}
        private = {"lastAttemptAt":"a","river2":{"missing":[]}}
        row = {"fresh":True,"estimated":False,"missing":[],"source":"private-mqtt"}
        self.assertEqual(river_power_origin(frame,private,row),"retained")
        row["fresh"]=False
        self.assertEqual(river_power_origin(frame,private,row),"missing")


if __name__ == "__main__":
    unittest.main()
