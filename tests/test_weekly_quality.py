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
        self.assertEqual(row["deficit"]["minutes"], 1)

    def test_minimum_minutes_by_contact_and_transition_are_independent_bounds(self):
        self.days["2026-12-15"] = "1"*30 + "0"*300 + "2"*1110
        self.location["coverage"] = {"2026-12-15": "1"*150 + "0"*1290}
        self.assertEqual(self.report()["deficit"], {
            "minutes": 200, "min_with_contact": 20,
            "min_without_confirmed_contact": 80, "min_between_changes": 200})
        self.days["2026-12-15"] = "1"*30 + "0"*100 + "3"*1310
        self.assertEqual(self.report()["deficit"]["minutes"], 13)
        self.assertEqual(self.report()["deficit"]["min_between_changes"], 0)
        self.days["2026-12-15"] = "1"*1440
        self.assertEqual(set(self.report()["deficit"].values()), {0})

    def test_no_score_for_missing_invalid_or_fully_excluded_period(self):
        del self.days["2026-12-12"]
        self.days["2026-12-14"] = "x"*1440
        row = self.report()
        self.assertEqual((row["missing_minutes"], row["invalid_minutes"]), (120, 1440))
        self.assertIsNone(row["target_met"])
        self.assertIsNone(row["coverage_pct"])
        self.assertIsNone(row["deficit"])
        self.location["days"] = {f"2026-12-{n}": "3"*1440 for n in range(12, 20)}
        self.assertIsNone(self.report()["coverage_pct"])

    def test_kyiv_clock_changes(self):
        for today, minutes in ((date(2026, 3, 30), 10020), (date(2026, 10, 26), 10140)):
            row = weekly_quality({"locations": {}}, today)["home"]
            self.assertEqual(row["minutes"], minutes)
            self.assertEqual(row["missing_minutes"], minutes)
            self.assertIsNone(row["target_met"])

    def test_one_gap_across_kyiv_midnight_and_one_across_utc_midnight(self):
        # Midnight in Kyiv is at index 1320 UTC. A contact break does not
        # split a supply gap, but does break a continuous contact run.
        self.days["2026-12-16"] = "1"*1314 + "0"*12 + "2"*110 + "0"*4
        self.days["2026-12-17"] = "0"*6 + "5"*1434
        self.location["coverage"] = {
            "2026-12-16": "1"*1320 + "0" + "1"*119, "2026-12-17": "1"*1440}
        gaps = self.report()["gaps"]
        self.assertEqual(gaps["gap_count"], 2)
        self.assertEqual(gaps["longest_gap"], 12)
        self.assertEqual(gaps["longest_unknown_with_contact"], 10)
        self.assertEqual(gaps["contact_runs_10m_plus"], 1)
        self.assertEqual(gaps["contact_minutes_in_runs_10m_plus"], 10)
        self.assertEqual(gaps["gap_boundaries"]["between_changes"], {"minutes": 12, "with_contact": 11})
        self.assertEqual(gaps["gap_boundaries"]["same_state"], {"minutes": 10, "with_contact": 10})

    def test_week_edges_and_generator_do_not_supply_missing_boundaries(self):
        self.days["2026-12-12"] = "1"*1320 + "0"*2 + "2"*118
        self.days["2026-12-19"] = "1003001" + "1"*1310 + "0"*3 + "2"*120
        row = self.report()
        self.assertEqual(row["gaps"]["gap_boundaries"]["unresolved"], {"minutes": 9, "with_contact": 0})
        self.assertEqual(row["gaps"]["gap_count"], 4)
        self.assertEqual(row["excluded"], 1)
        for bad in (None, "1"*1439, "x"*1440):
            self.days["2026-12-16"] = bad
            self.assertIsNone(self.report()["gaps"])
