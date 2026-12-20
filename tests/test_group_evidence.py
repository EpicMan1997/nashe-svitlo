import sys
import unittest
from pathlib import Path
from datetime import date, timedelta

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from audit_group_evidence import compare, mask, weekly_comparison


class GroupEvidence(unittest.TestCase):
    def test_week_uses_fixed_dates_and_does_not_hide_missing_days(self):
        end = date(2026, 1, 3)
        dates = [(end - timedelta(days=n)).isoformat() for n in range(9)]
        records = {d: {"day_minutes":1440, "segments":[[0,60,"2"]]} for d in dates}
        first = {d: {"outages":[["00:00","01:00"]]} for d in dates}
        second = {d: {"outages":[]} for d in dates}
        report = weekly_comparison(records, first, second, end)
        self.assertEqual((report["start"],report["end"]), ("2025-12-27","2026-01-02"))
        self.assertEqual(report["min_lead"], 420)
        del records[dates[4]]
        del second[dates[2]]
        report = weekly_comparison(records, first, second, end)
        self.assertEqual(report["unavailable_dates"], [dates[4],dates[2]])
        self.assertEqual(report["first"], 300)
        self.assertIsNone(report["min_lead"])
        self.assertIsNone(report["max_lead"])

    def test_only_different_plans_and_observed_minutes(self):
        first = {"day":{"outages":[["00:00","03:00"]]}}
        second = {"day":{"outages":[["02:00","04:00"]]}}
        row = {"day_minutes":1440,"segments":[[0,60,"2"],[60,90,"3"],[120,180,"2"],[180,210,"1"],[210,230,"2"]]}
        result = compare({"day":row}, first, second)
        self.assertEqual(result["different"],180)
        self.assertEqual(result["observed"],110)
        self.assertEqual((result["first"],result["second"]),(90,20))
        self.assertEqual((result["first_outage"],result["first_supplied"]),(60,30))
        self.assertEqual(result["first_days"],1)
        self.assertEqual(compare({"day":row},first,first)["observed"],0)

    def test_lead_bounds_ignore_generator_and_shared_predictions(self):
        first = {"day":{"outages":[["00:00","01:00"]]}}
        second = {"day":{"outages":[]}}
        for n, low, high in [(0,-50,50), (25,0,50), (26,2,50), (50,50,50)]:
            segments = [[50,60,"3"],[60,90,"2"]]
            if n:
                segments.append([0,n,"2"])
            records = {"day":{"day_minutes":1440,"segments":segments}}
            result = compare(records, first, second)
            self.assertEqual((result["excluded"],result["unknown"]), (10,50-n))
            self.assertEqual((result["min_lead"],result["max_lead"]), (low,high))
            reverse = compare(records, second, first)
            self.assertEqual((reverse["min_lead"],reverse["max_lead"]), (-high,-low))

    def test_missing_plan_invalid_or_dst_day(self):
        for invalid in (None,{},{"outages":[["00:00","24:01"]]},
                        {"outages":[["18:00","12:00"]]}, {"outages":[],"total_minutes":10}):
            self.assertIsNone(mask(invalid))
        row={"day_minutes":1500,"segments":[[0,60,"2"]]}
        first={"day":{"outages":[]}}
        second={"day":{"outages":[["00:00","04:00"]]}}
        self.assertEqual(compare({"day":row},first,second)["days"],0)
        row["day_minutes"]=1440
        self.assertEqual(compare({"day":row},first,{})["days"],0)

    def test_overlaps_rejected(self):
        row={"day_minutes":1440,"segments":[[0,60,"1"],[50,90,"2"]]}
        first={"day":{"outages":[]}}
        with self.assertRaises(ValueError):
            compare({"day":row},first,first)
