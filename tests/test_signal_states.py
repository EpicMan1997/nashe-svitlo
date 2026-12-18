import sys
import unittest
from pathlib import Path
from contextlib import redirect_stdout
from io import StringIO
from datetime import datetime,timedelta,timezone
from unittest.mock import patch
from tempfile import TemporaryDirectory

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from check_powerocean_health import signal_states, report_signals


class SignalTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026,12,12,20,tzinfo=timezone.utc)
        at = self.now.isoformat()
        self.private = {"lastAttemptAt":at,"fieldCacheStatus":{
            "home:po":{"socPercent":243},"solovky:r2":{"inputW":120,"outputW":125}}}
        self.po = dict(updatedAt=at,socPercent=65,source="private-mqtt",
                       socUpdatedAt=(self.now-timedelta(seconds=241)).isoformat())
        self.river = dict(updatedAt=at,inputW=237,outputW=0,source="private-mqtt")
        self.frame = dict(mqttCollectionAt=at,devices={"home:po":self.po,"solovky:r2":self.river})

    def test_independent_timestamps_and_cycle_mismatch(self):
        result = signal_states(self.private,self.frame,self.now)
        self.assertEqual(result["po_soc"],["expired","missing"])
        self.assertEqual(result["river_watts"],["present","available"])
        self.private["lastAttemptAt"] = None
        self.frame["cachedPowerOcean"] = dict(self.river,socPercent=71)
        self.river["retained"] = True
        result = signal_states(self.private,self.frame,self.now)
        self.assertEqual(result["po_soc"],["unverified","separate"])
        self.assertEqual(result["river_watts"],["unverified","retained"])

    def test_signed_battery_and_balanced_flows_are_independent_of_charge(self):
        cache=self.private["fieldCacheStatus"]["home:po"]
        cache.update(batteryW=260,gridW=3,homeW=3,solarW=8)
        self.po.update(operation="discharging",batteryW=-400)
        def pair():
            return signal_states(self.private,self.frame,self.now)["po_watts"]
        self.assertEqual(pair(),["present","available"])
        del self.po["batteryW"]
        self.po.update(inputW=0,outputW=410,solarW=10)
        self.assertEqual(pair(),["present","available"])
        self.po["socOnly"]=True
        self.assertEqual(pair()[1],"missing")
        self.po["socOnly"]=False
        self.po["retained"]=True
        self.assertEqual(pair()[1],"retained")
        del self.po["retained"]
        self.po.update(source="official-api",updatedAt=(self.now-timedelta(seconds=151)).isoformat())
        self.assertEqual(pair()[1],"missing")
        self.po["updatedAt"]=self.now.isoformat()
        self.assertEqual(pair()[1],"fallback")
        self.po["solarW"]=float("inf")
        self.assertEqual(pair()[1],"missing")
        del self.private["lastAttemptAt"]
        self.assertEqual(pair()[0],"unverified")

    def test_missing_fields_and_summary_privacy(self):
        del self.private["fieldCacheStatus"]["solovky:r2"]["inputW"]
        self.river["estimated"] = True
        result = signal_states(self.private,self.frame,self.now)
        self.assertEqual(result["river_watts"],["unreported","missing"])
        with TemporaryDirectory() as root:
            path=Path(root)/"summary.md"
            log = StringIO()
            with patch.dict("os.environ", GITHUB_STEP_SUMMARY=str(path)), redirect_stdout(log):
                report_signals(self.private,self.frame,self.now)
            self.assertEqual(log.getvalue().count("CYCLE_DIAGNOSTICS "), 1)
            self.assertEqual(log.getvalue().count("SIGNAL_STATES "), 1)
            body=path.read_text()
            self.assertIn("RIVER 2",body)
            self.assertIn("Потужність PowerOcean",body)
            for value in ("237","65","2026","private-mqtt"):
                self.assertNotIn(value,body)
                self.assertNotIn(value,log.getvalue())

    def test_both_monitors_reject_simultaneous_conflicts_and_prefer_the_newest(self):
        from check_live_status import check_samples
        self.frame.update(version=1,mode="worker-poll",mqttEnabled=True)
        self.po["socUpdatedAt"] = (self.now-timedelta(seconds=20)).isoformat()
        cached = self.frame["cachedPowerOcean"] = dict(self.po,socPercent=72)
        out = StringIO()
        with redirect_stdout(out):
            self.assertEqual(check_samples(self.frame,self.now),(False,True))
        self.assertIn("conflict",out.getvalue())
        self.assertNotIn("72",out.getvalue())
        def source():
            return signal_states(self.private,self.frame,self.now)["po_soc"][1]
        self.assertEqual(source(),"conflict")
        cached["socUpdatedAt"] = self.now.isoformat()
        self.assertEqual(source(),"separate")
        self.assertEqual(check_samples(self.frame,self.now),(True,True))
        cached["estimated"] = True
        self.assertEqual(source(),"direct")
        cached.update(estimated=False,socPercent=65,socUpdatedAt=self.po["socUpdatedAt"])
        self.assertEqual(source(),"direct")
