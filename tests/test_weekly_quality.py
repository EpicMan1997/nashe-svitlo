"""Completed Kyiv days only, including winter/summer time changes."""
import sys
import unittest
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from history_quality import weekly_quality


class WeeklyQualityTests(unittest.TestCase):
    def setUp(self):
        self.today = date(2026, 12, 20)
        self.days = {str(self.today - timedelta(days=n)): "1"*1440 for n in range(1, 9)}
        self.location = {"days": self.days}
        self.frame = {"locations": {"dacha": self.location}}

    def report(self):
        return weekly_quality(self.frame, self.today)["dacha"]

    def test_boundaries_exclude_today_and_count_only_observations(self):
        self.days["2026-12-12"] = "0"*1320 + "4"*120
        self.days["2026-12-19"] = "3"*20 + "5"*1200 + "0"*220
        self.location["coverage"] = {"2026-12-19": "1"*1440}
        row = self.report()
        self.assertEqual((row["start"], row["end"]), ("2026-12-13", "2026-12-19"))
        self.assertEqual((row["minutes"], row["excluded"], row["confirmed"]), (10080, 20, 1320))
        self.assertEqual((row["unknown"], row["unknown_with_contact"]), (100, 100))
        self.assertEqual(row["coverage_pct"], round(100 * 9960 / 10060, 2))
        self.assertTrue(row["target_met"])

    def test_rounding_cannot_pass_a_target(self):
        self.days["2026-12-15"] = "0"*101 + "2"*1339
        row = self.report()
        self.assertEqual(row["coverage_pct"], 99)
        self.assertFalse(row["target_met"])

    def test_no_score_for_missing_invalid_or_fully_excluded_period(self):
        del self.days["2026-12-12"]
        self.days["2026-12-14"] = "x"*1440
        row = self.report()
        self.assertEqual((row["missing_minutes"], row["invalid_minutes"]), (120, 1440))
        self.assertIsNone(row["target_met"])
        self.assertIsNone(row["coverage_pct"])
        self.location["days"] = {f"2026-12-{n}": "3"*1440 for n in range(12, 20)}
        self.assertIsNone(self.report()["coverage_pct"])

    def test_kyiv_clock_changes(self):
        for today, minutes in ((date(2026, 3, 30), 10020), (date(2026, 10, 26), 10140)):
            row = weekly_quality({"locations": {}}, today)["home"]
            self.assertEqual(row["minutes"], minutes)
            self.assertEqual(row["missing_minutes"], minutes)
            self.assertIsNone(row["target_met"])
