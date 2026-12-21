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

    def test_history_comparison_rejects_gaps_and_generator(self):
        from dp3_ac_summary import reference_state
        from datetime import datetime,timezone
        cycle=int(datetime(2026,12,21,12,0,tzinfo=timezone.utc).timestamp()*1000)
        def history(series,captured="2026-12-21T13:00:00+00:00"):
            return {"captured_at":captured,"locations":{"dacha":{"days":{"2026-12-21":series}}}}
        self.assertEqual(reference_state(cycle,history("1"*1440)),"on")
        self.assertEqual(reference_state(cycle,history("5"*1440)),"off")
        self.assertEqual(reference_state(cycle,history("1"*720+"2"*720)),"transition")
        self.assertEqual(reference_state(cycle,history("1"*720+"3"+"1"*719)),"generator")
        self.assertEqual(reference_state(cycle,history("1"*720+"0"+"1"*719)),"unknown")
        self.assertEqual(reference_state(cycle,history("1"*1440,"2026-12-21T12:00:00+00:00")),"pending")
