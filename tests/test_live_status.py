import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from check_live_status import check


class MonitorTests(unittest.TestCase):
    def test_midnight_and_stale(self):
        now=datetime(2026,12,12,23,tzinfo=timezone.utc)
        day="2026-12-13"
        loc={"days":{day:{"date":day}}}
        data={**loc,"updated_at":now.isoformat(),"locations":dict.fromkeys(("home","solovky","naumenky"),loc)}
        check("schedule",json.dumps(data),now)
        with self.assertRaises(ValueError):
            check("schedule",json.dumps(data),now+timedelta(minutes=76))
        del data["locations"]["home"]
        with self.assertRaises(KeyError):
            check("schedule",json.dumps(data),now)

    def test_gateway_and_shell(self):
        now=datetime.now(timezone.utc)
        data=json.dumps(dict(status="ok",devices=8,emittedAt=now.isoformat()))
        check("gateway",data,now)
        with self.assertRaises(ValueError):
            check("gateway",data,now+timedelta(minutes=16))
        with self.assertRaises(ValueError):
            check("site",b"maintenance",now)
