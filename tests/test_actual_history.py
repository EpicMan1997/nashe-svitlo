import sys
import unittest
from datetime import date,timedelta
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from actual_history import day_record, summarize, utc_minute, archive_frame, apply_home_reference

class ActualHistoryTests(unittest.TestCase):
    def test_compare_only_observed_minutes(self):
        d=date(2026,12,5)
        days={'2026-12-05':'1'*60+'2'*60+'3'*60+'0'*1260}
        r=day_record(days,d,{'outages':[['03:00','04:00']]})
        self.assertEqual((r['on'],r['off'],r['generator'],r['unknown']),(60,60,60,1260))
        self.assertEqual(r['plan']['covered'],120)
        self.assertEqual(r['plan']['matched'],120)
        self.assertEqual(r['off_starts'],1)
        self.assertEqual(summarize({str(d):r})['off_per_24h'],720)
        self.assertEqual(summarize({str(d):r})['agreement'],100)
    def test_midnight_and_generator_not_counted_as_outage(self):
        d=date(2026,12,5)
        days={'2026-12-04':'0'*1320+'2'*120,'2026-12-05':'2'*60+'3'*60+'1'*60+'0'*1260}
        r=day_record(days,d)
        self.assertEqual(r['off'],180)
        self.assertEqual(r['off_starts'],0)
        self.assertEqual(r['on_starts'],0)
    def test_owner_confirmed_bins_are_counted_and_distinguished(self):
        d=date(2026,12,5)
        r=day_record({'2026-12-05':'4'*60+'5'*60+'0'*1320},d,{'outages':[['03:00','04:00']]})
        self.assertEqual((r['on'],r['off'],r['recovered'],r['off_starts']),(60,60,120,1))
        self.assertEqual(r['plan']['matched'],120)
        self.assertEqual(summarize({str(d):r})['recovered'],120)
    def test_dst_days_and_missing_data(self):
        self.assertIsNone(day_record({},date(2026,12,5)))
        for d,n in [(date(2026,3,29),1380),(date(2026,10,25),1500)]:
            self.assertEqual(int((utc_minute(d+timedelta(days=1))-utc_minute(d)).total_seconds()/60),n)
    def test_completed_days_only_and_corrections(self):
        d=date(2026,12,6)
        frame={'version':1,'locations':{'dacha':{'days':{'2026-12-05':'2'*60+'0'*1380}}}}
        a={'version':1,'locations':{}}
        archive_frame(a,frame,{}, {},d)
        self.assertEqual(a['locations']['dacha']['2026-12-05']['off'],60)
        frame['locations']['dacha']['days']['2026-12-05']='3'*60+'0'*1380
        archive_frame(a,frame,{}, {},d)
        self.assertEqual(a['locations']['dacha']['2026-12-05']['generator'],60)
        self.assertEqual(a['locations']['dacha']['2026-12-05']['off'],0)
    def test_building_reference_replaces_wrong_green_not_other_days(self):
        d=date(2026,12,8)
        days={'2026-12-08':'1'*1440}
        fixed=apply_home_reference(days,d)
        self.assertEqual(day_record(fixed,d)['off'],337)
        self.assertEqual(day_record(fixed,d)['recovered'],654)
        self.assertEqual(fixed['2026-12-08'][912],'1')
        self.assertEqual(apply_home_reference(days,d+timedelta(days=1)),days)
    def test_dec11_building_reference_overrides_false_green(self):
        d=date(2026,12,11)
        days={'2026-12-11':'1'*1440}
        fixed=apply_home_reference(days,d)
        self.assertEqual(fixed['2026-12-11'][248:416],'5'*168)
        self.assertEqual(fixed['2026-12-11'][416],'4')
        self.assertEqual(day_record(fixed,d)['off'],168)
        self.assertEqual(day_record(fixed,d)['recovered'],169)
if __name__=='__main__':unittest.main()
