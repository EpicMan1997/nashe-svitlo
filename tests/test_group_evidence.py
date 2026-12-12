import sys
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from audit_group_evidence import compare, mask


class GroupEvidence(unittest.TestCase):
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
