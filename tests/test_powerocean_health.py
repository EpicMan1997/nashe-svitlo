import sys, unittest
from pathlib import Path
from datetime import datetime, timezone, timedelta
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from check_powerocean_health import assess

class PowerOceanHealthTests(unittest.TestCase):
    def test_conflicted_soc_does_not_make_live_power_unhealthy(self):
        now=datetime(2026,12,8,12,tzinfo=timezone.utc)
        private={'fieldCacheStatus':{'home:po':{'batteryW':24}}}
        snapshot={'devices':{'home:po':{'batteryW':-331,'operation':'discharging','updatedAt':(now-timedelta(seconds=24)).isoformat()}}}
        self.assertEqual(assess(private,{},snapshot,now),('ok',24))
        public={'powerOceanCachedAt':(now-timedelta(minutes=28)).isoformat()}
        self.assertEqual(assess(private,public,{},now)[0],'gateway_gap')
        self.assertEqual(assess({},public,{},now)[0],'upstream_no_fresh_power')
        public={'powerOceanCachedAt':(now-timedelta(minutes=3)).isoformat()}
        self.assertEqual(assess(private,public,{},now)[0],'awaiting_fresh_gateway_sample')
