import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"scripts"))
from check_live_status import check_samples, measured


class SamplesTest(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026,12,12,10,tzinfo=timezone.utc)
        self.stamp = lambda seconds: (self.now-timedelta(seconds=seconds)).isoformat()
        self.row = dict(source="private-mqtt",updatedAt=self.stamp(30),inputW=0,outputW=0)
        self.frame = dict(version=1,mode="worker-poll",emittedAt=self.stamp(0),
                          mqttEnabled=True,mqttCollectionAt=self.stamp(60),
                          devices={"solovky:r2":self.row})

    def test_recent_response_cannot_mask_stale_devices_or_stalled_collector(self):
        self.row["updatedAt"] = self.stamp(241)
        with self.assertRaisesRegex(ValueError, "no current"):
            check_samples(self.frame,self.now)
        self.row["updatedAt"] = self.stamp(0)
        self.frame["mqttCollectionAt"] = self.stamp(361)
        with self.assertRaisesRegex(ValueError, "stalled"):
            check_samples(self.frame,self.now)

    def test_independent_clocks_and_zero_watts(self):
        self.frame["devices"]["home:po"] = dict(self.row,socPercent=71,socUpdatedAt=self.stamp(241))
        with redirect_stdout(StringIO()) as output:
            self.assertEqual(check_samples(self.frame,self.now),(False,True))
        self.assertNotIn("71",output.getvalue())
        self.frame["cachedPowerOcean"] = dict(self.row,socPercent=0,updatedAt=self.stamp(240))
        self.assertEqual(check_samples(self.frame,self.now),(True,True))

    def test_invalid_or_future_data_is_not_live(self):
        for change in (dict(inputW=True),dict(outputW=None),dict(inputW=-1),dict(inputW=float("inf")),
                       dict(estimated=True),dict(updatedAt=self.stamp(-1)),dict(updatedAt="bad"),
                       dict(source="official-api",updatedAt=self.stamp(151))):
            self.assertFalse(measured(dict(self.row,**change),self.now,("inputW","outputW")))
