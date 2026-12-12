import sys
import unittest
from pathlib import Path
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

    def test_missing_fields_and_summary_privacy(self):
        del self.private["fieldCacheStatus"]["solovky:r2"]["inputW"]
        self.river["estimated"] = True
        result = signal_states(self.private,self.frame,self.now)
        self.assertEqual(result["river_watts"],["unreported","missing"])
        with TemporaryDirectory() as root:
            path=Path(root)/"summary.md"
            with patch.dict("os.environ",GITHUB_STEP_SUMMARY=str(path)):
                report_signals(self.private,self.frame,self.now)
            body=path.read_text()
            self.assertIn("RIVER 2",body)
            for value in ("237","65","2026","private-mqtt"):
                self.assertNotIn(value,body)
