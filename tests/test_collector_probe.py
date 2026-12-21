import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from collector_probe import SCENARIOS,run,validated


class ProbeTests(unittest.TestCase):
    def test_probe_does_not_expose_diagnostics_or_secret_values(self):
        summary=dict.fromkeys(SCENARIOS,"absent")
        for change in ({"private":"secret"},{"complete":"sensitive"},{"zero":77}):
            with self.assertRaises(ValueError):
                validated({**summary,**change})

    def test_no_probe_success_when_station_not_reached(self):
        blind="const now=Date.now(),empty=()=>({});" \
              "const stabilizeFrame=()=>({devices:{}}),safeFrame=x=>x;"
        self.assertEqual(run(b'',blind,require_control=False)["complete"],"absent")
        with self.assertRaisesRegex(ValueError,"fixture did not reach"):
            run(b'', "const now=Date.now(),empty=()=>({});"
                "const stabilizeFrame=()=>({devices:{}}),safeFrame=x=>x;")

    def test_synthetic_clock_categories(self):
        harness="""
        const now=Date.now(),empty=()=>({}),safeFrame=frame=>frame;
        function stabilizeFrame(_,raw,prior,current){
          const row=raw.devices[station];
          const previous=prior?.devices[station];
          if(row.fields.inputW==null&&previous&&current-Date.parse(previous.updatedAt)<=240000)
            return prior;
          return {devices:{[station]:{...row.telemetry,updatedAt:row.fields.inputW?.at??row.receivedAt}}};
        }
        """
        flags=run(b'',harness)
        self.assertEqual(run(b'',harness,"dacha:d2"),flags)
        with self.assertRaises(ValueError):
            run(b'',harness,"invalid")
        self.assertEqual(flags["zero"],"pair_current")
        self.assertEqual(flags["charge_after_full"],"pair_previous")
        self.assertEqual(flags["repeat_partial"],"charge_only")
        self.assertEqual(flags["expired_after_full"],"charge_only")
