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

    def test_joint_signals_must_coexist_in_one_packet(self):
        from dp3_ac_summary import joint_evidence
        self.assertEqual(joint_evidence([("connected","missing"),("missing","active")]),"incomplete")
        pair=("connected","active")
        self.assertEqual(joint_evidence([pair,("missing","missing")]),"connected_active")
        self.assertEqual(joint_evidence([pair,("missing","inactive")]),"conflict")
        self.assertEqual(joint_evidence([pair,("invalid","missing")]),"invalid")
        self.assertEqual(joint_evidence([("connected","inactive")]),"connected_inactive")

    def test_saturated_queries_split_and_deduplicate(self):
        from dp3_ac_summary import collect_windows
        sample={"flag":"connected","flow":"active","charger":"on","frequency":"nominal","acPower":"zero","pair":"idle"}
        base={"cycle":1766330000000,"evidence":sample}
        def query(start,stop):
            rows=[base,base] if stop-start>1800000 else [base]
            return {"success":True,"result":{"events":{"events":rows}}}
        rows,stats=collect_windows(query,3600000,1,2)
        self.assertEqual(stats,{"hours":1,"requests":3,"saturated_leaves":0,"failed":0})
        result=aggregate(rows)
        self.assertEqual(result["joint_history"],{"connected_active/unavailable":1})
        self.assertEqual(result["packet_cycles"],{"connected/active/zero/idle":1})

    def test_unavailable_window_does_not_suppress_valid_results(self):
        from dp3_ac_summary import collect_windows
        def query(start,stop):
            if start==0:
                raise TimeoutError()
            return {"success":True,"result":{"events":[{}]}}
        rows,stats=collect_windows(query,2*3600000,2)
        self.assertEqual(stats["failed"],1)
        self.assertEqual(len(rows),1)

    def test_saturation_budget_keeps_first_query_for_every_hour(self):
        from dp3_ac_summary import collect_windows
        def query(start,stop):
            return {"success":True,"result":{"events":[{},{}]}}
        rows,stats=collect_windows(query,24*3600000,24,2)
        self.assertEqual(stats["requests"],48)
        self.assertGreater(stats["saturated_leaves"],0)

    def test_attachment_counts_no_duplicate_or_private_labels(self):
        from dp3_ac_summary import attachment_counts
        entry={"message":"dp3 idle path recovered"}
        rows=[{"$metadata":entry,"source":entry},{"message":"dp3 idle path private-value"},
              {"message":"dp3 idle path unpaired"}]
        self.assertEqual(attachment_counts({"events":rows}),{"recovered":1,"unknown":1,"unpaired":1})
