import json
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from dp3_ac_summary import aggregate
class Dp3AcSummary(unittest.TestCase):
    def test_cycle_dedup_and_conflict(self):
        sample={"flag":"connected","flow":"active","charger":"on","frequency":"nominal","acPower":"zero","pair":"idle"}
        base={"cycle":1766330000000,"evidence":sample}
        other={"cycle":1766330000000,"evidence":{**sample,"flag":"disconnected"}}
        later={"cycle":1766330200000,"evidence":sample}
        invalid={"cycle":1766330400000,"evidence":{**sample,"flag":"private-invalid"}}
        output=aggregate([base,base,other,"dp3 ac diagnostics "+json.dumps(later),invalid])
        self.assertEqual(output["cycles"],2)
        self.assertEqual(output["per_cycle"]["flag"],{"conflict":1,"connected":1})
        self.assertEqual(output["flag_pair_cycles"],{"connected/idle":2,"disconnected/idle":1})
        self.assertNotIn("176633",json.dumps(output))
        self.assertNotIn("private-invalid",json.dumps(output))

    def test_missing_not_conflict(self):
        sample={"flag":"disconnected","flow":"inactive","charger":"off","frequency":"zero","acPower":"zero","pair":"battery"}
        base={"cycle":1766330000000,"evidence":sample}
        missing={"cycle":base["cycle"],"evidence":{k:"missing" for k in sample}}
        stats=aggregate([base,missing])
        self.assertEqual(stats["per_cycle"]["flag"],{"disconnected":1})
        self.assertEqual(stats["omitted_cycles"]["flag"],1)
        self.assertEqual(stats["invalid_cycles"],{})
