import sys, unittest
from pathlib import Path
from datetime import datetime, timezone, timedelta
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from check_powerocean_health import assess, powerocean_watts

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

    def test_frozen_is_neither_healthy_nor_a_gateway_gap(self):
        now = datetime(2026, 12, 20, 12, tzinfo=timezone.utc)
        row = dict(source="private-mqtt", batteryW=0, updatedAt=now.isoformat(),
                   supplyMode="0", operation="unknown", poEvidenceReason="power-stuck")
        frame = {"devices":{"home:po":row}}
        self.assertEqual(assess({}, {}, frame, now), ("power_stuck", 0))
        self.assertEqual(powerocean_watts(row, now + timedelta(seconds=240)), "frozen")
        self.assertEqual(powerocean_watts(row, now + timedelta(seconds=241)), "missing")
        for change in (dict(socOnly=True), dict(estimated=True), dict(retained=True),
                       dict(batteryW=None), dict(batteryW=True), dict(source="official-api"),
                       dict(poEvidenceReason="history-unavailable")):
            self.assertEqual(powerocean_watts(dict(row, **change), now), "missing")

    def test_frozen_stream_and_supply_decision_are_independent_per_cycle(self):
        from check_powerocean_health import record_paths, cycle_diagnostics
        now = datetime(2026, 12, 29, 12, tzinfo=timezone.utc)
        paths = {}
        for i, (mode, reason) in enumerate([('0','soc-window-unknown'),('2','soc-window'),
                                            ('0','history-unavailable'),('1','soc-recharged')]):
            t = now + timedelta(minutes=i)
            row = dict(source='private-mqtt', updatedAt=t.isoformat(), batteryW=-407,
                       supplyMode=mode, poPowerStuck=True, poEvidenceReason=reason,
                       operation='unknown' if mode=='0' else 'holding')
            frame = {'devices':{'home:po':row},'mqttCollectionAt':t.isoformat()}
            for _ in range(2):
                record_paths(paths, frame, {}, t)
            if reason != 'history-unavailable':
                self.assertEqual(powerocean_watts(row,t),'frozen')
        result = cycle_diagnostics(paths)
        self.assertEqual(result['cycles'],4)
        self.assertEqual(result['po_modes'],{'known':2,'history-unavailable':1,'power-stuck':1})
        self.assertEqual(result['po_stuck_pct_of_unknown'],50)
        self.assertEqual(result['po_unknown_by_soc']['power-stuck/missing'],1)
        self.assertNotIn('407',str(result))
