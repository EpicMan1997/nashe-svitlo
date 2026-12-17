import sys
import unittest
from datetime import date,timedelta
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from actual_history import day_record, summarize, utc_minute, archive_frame, apply_home_reference

class ActualHistoryTests(unittest.TestCase):
    def test_reference_crosses_utc_boundary_and_keeps_generator(self):
        from unittest.mock import patch
        d = date(2026, 12, 10)
        days = {"2026-12-09": "0"*1439+"3", str(d): "123"+"0"*1437}
        with patch.dict("actual_history.HOME_REFERENCES", {d:[(118,123,"5")]}):
            result = apply_home_reference(days, d)
            self.assertEqual(result["2026-12-09"][-3:], "053")
            self.assertEqual(result[str(d)][:4], "5530")
            self.assertEqual(days[str(d)][:4], "1230")
            self.assertEqual(apply_home_reference(result, d), result)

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
    def test_partial_correction_merges_without_losing_evidence(self):
        d=date(2026,12,10)
        days={'2026-12-09':'1'*1440,str(d):'1'*1440}
        old=day_record(days,d,{'outages':[]})
        records={str(d):old}
        archive={'locations':{'dacha':records}}
        frame={'version':1,'locations':{'dacha':{'days':days}}}
        days[str(d)]='1'*180+'5'*120+'1'*1017+'0'+'1'*122
        archive_frame(archive,frame,{},{},d+timedelta(days=1))
        r=records[str(d)]
        self.assertEqual((r['off'],r['recovered'],r['unknown'],r['off_starts'],r['on_starts']),(120,120,0,1,1))
        self.assertIsNone(r['plan'])
        days[str(d)]='1'*1440
        archive_frame(archive,frame,{},{},d+timedelta(days=1))
        self.assertEqual(records[str(d)],r)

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
    def test_partial_reference_frame_cannot_replace_archived_day(self):
        for d in (date(2026,12,8),date(2026,12,11)):
            old=day_record({str(d):'1'*1440},d)
            archive={'version':1,'locations':{'home':{str(d):old}}}
            for locations in ({},{'home':{'days':{str(d):'bad'}}}):
                archive_frame(archive,{'version':1,'locations':locations},{},{},d+timedelta(days=1))
                self.assertEqual(archive['locations']['home'][str(d)],old)

    def test_equal_count_in_different_utc_block_cannot_erase_midnight(self):
        d=date(2026,12,9)
        old=day_record({'2026-12-08':'0'*1320+'1'*120},d)
        archive={'version':1,'locations':{'dacha':{str(d):old}}}
        frame={'version':1,'locations':{'dacha':{'days':{str(d):'2'*120+'0'*1320}}}}
        archive_frame(archive,frame,{},{},d+timedelta(days=1))
        self.assertEqual(archive['locations']['dacha'][str(d)],old)

    def test_invalid_clock_does_not_produce_agreement(self):
        d=date(2026,12,9)
        for interval in (['01:60','03:00'],['00x00','24:00'],['00:00','24:01']):
            self.assertIsNone(day_record({str(d):'1'*1440},d,{'outages':[interval]})['plan'])

    def test_clock_change_plan_minutes_and_segments(self):
        for d,count in ((date(2026,3,29),1380),(date(2026,10,25),1500)):
            days={str(d-timedelta(days=1)):'2'*1440,str(d):'2'*1440}
            r=day_record(days,d,{'outages':[['03:00','04:00']]})
            self.assertEqual(r['segments'],[[0,count,'2']])
            self.assertEqual(r['plan']['total'],count-1380)
            self.assertEqual(r['plan']['matched'],count-1380)

    def test_frame_size_limit_stops_stream_without_reading_tail(self):
        from actual_history import read_frame
        class Frame:
            status_code=200
            def iter_content(self,chunk_size):
                yield b'{}'
                yield b' '*99998
                if self.large:
                    yield b'x'
                    raise AssertionError('read past limit')
        frame=Frame()
        frame.large=False
        self.assertEqual(read_frame(frame),{})
        frame.large=True
        with self.assertRaises(ValueError):read_frame(frame)


    def test_zero_filled_utc_day_cannot_displace_older_minutes(self):
        d=date(2026,12,9)
        old=day_record({'2026-12-08':'0'*1320+'1'*120},d)
        for size in (120,180):
            archive={'version':1,'locations':{'solovky':{str(d):old}}}
            days={'2026-12-08':'0'*1440,str(d):'2'*size+'0'*(1440-size)}
            frame={'version':1,'locations':{'solovky':{'days':days}}}
            archive_frame(archive,frame,{},{},d+timedelta(days=1))
            self.assertEqual(archive['locations']['solovky'][str(d)],old)

    def test_manual_recovery_cannot_be_downgraded_to_inference(self):
        d=date(2026,12,9)
        old=day_record({str(d):'5'*1440},d)
        archive={'version':1,'locations':{'dacha':{str(d):old}}}
        frame={'version':1,'locations':{'dacha':{'days':{str(d):'1'*1440}}}}
        archive_frame(archive,frame,{},{},d+timedelta(days=1))
        self.assertEqual(archive['locations']['dacha'][str(d)],old)

    def test_agreement_requires_same_observations_or_recomputed_plan(self):
        d=date(2026,12,9)
        old=day_record({str(d):'1'*1440},d,{'outages':[]})
        archive={'version':1,'locations':{'dacha':{str(d):old}}}
        for mode,expected in [('1',old['plan']),('2',None)]:
            frame={'version':1,'locations':{'dacha':{'days':{str(d):mode*1440}}}}
            archive_frame(archive,frame,{},{},d+timedelta(days=1))
            record=archive['locations']['dacha'][str(d)]
            self.assertEqual(record['plan'],expected)
            self.assertEqual(record['segments'][0][2],mode)

    def test_midnight_transition_with_four_missing_minutes(self):
        d=date(2026,12,9)
        for gap,expected in ((4,1),(5,0)):
            raw='0'*(1319-gap)+'1'+'0'*gap+'2'*120
            r=day_record({'2026-12-08':raw},d)
            self.assertEqual(r['off_starts'],expected)

    def test_generator_exclusion_survives_replayed_supply_across_utc_midnight(self):
        day = date(2026, 12, 16)
        before, after = str(day-timedelta(days=1)), str(day)
        old = day_record({before:'1'*1438+'33', after:'33'+'2'*1438}, day)
        for replacement in '1245':
            fresh = {before:'1'*1438+replacement*2, after:replacement*2+'1'*1438}
            record = day_record(fresh, day, {'outages':[]}, old)
            self.assertEqual(record['generator'], 4)
            self.assertIn([118,122,'3'], record['segments'])
            self.assertEqual(record['plan']['covered'], 1436)
            self.assertEqual(record['on'], 1436)

    def test_partial_midnight_replay_keeps_previous_transition(self):
        day = date(2026, 12, 16)
        before = str(day-timedelta(days=1))
        previous = day_record({before:'1'*1440},day-timedelta(days=1))
        records = {before:previous}
        archive = {'locations':{'dacha':records}}
        frame = {'version':1,'locations':{'dacha':{'days':{before:'0'*1320+'2'*120}}}}
        archive_frame(archive,frame,{},{},day+timedelta(days=1))
        self.assertEqual(records[str(day)]['off_starts'],1)

    def test_midnight_fallback_respects_retraction_and_generator(self):
        day = date(2026,12,16)
        before = str(day-timedelta(days=1))
        fresh = {before:'0'*1320+'2'*120}
        masks = {before:'0'*1315+'1'*5+'0'*120}
        for mode, expected in [('1',0), ('3',0), ('4',1)]:
            previous = day_record({before:mode*1440},day-timedelta(days=1))
            result = day_record(fresh,day,previous=previous,masks=masks)
            self.assertEqual(result['off_starts'],expected)
        previous = day_record({before:'3'*1440},day-timedelta(days=1))
        replay = {before:'1'*1320+'2'*120}
        self.assertEqual(day_record(replay,day,previous=previous)['off_starts'],0)

class WithdrawalTests(unittest.TestCase):
    def test_only_explicit_powerocean_withdrawals_replace_inference(self):
        d=date(2026,12,12)
        key=str(d)
        old=day_record({key:'112345'+'0'*1434},d)
        archive={'locations':{'home':{key:old}}}
        loc={'days':{key:'0'*1440},'withdrawn':{key:'101111'+'0'*1434}}
        frame={'version':1,'locations':{'home':loc}}
        archive_frame(archive,frame,{},{},d+timedelta(days=1))
        result=archive['locations']['home'][key]
        self.assertEqual((result['on'],result['off'],result['generator'],result['recovered']),(2,1,1,2))
        self.assertEqual(result['segments'][0],[121,122,'1'])

    def test_invalid_masks_cannot_retract_archive(self):
        d=date(2026,12,12)
        key=str(d)
        for mask in ['1'*1439,'2'*1440,'1'*1441,None,True]:
            old=day_record({key:'1'*1440},d)
            archive={'locations':{'home':{key:old}}}
            loc={'days':{key:'0'*1440},'withdrawn':{key:mask}}
            archive_frame(archive,{'version':1,'locations':{'home':loc}},{},{},d+timedelta(days=1))
            self.assertEqual(archive['locations']['home'][key],old)

    def test_rejected_candidate_cannot_partly_change_prior_days(self):
        from actual_history import verified_merge
        from unittest.mock import patch
        archive={'version':1,'locations':{'dacha':{},'home':{},'solovky':{}}}
        def damaged(data,*args):
            data['locations']['home']['2026-12-12']={}
            return data
        with patch('actual_history.archive_frame',side_effect=damaged):
            with self.assertRaises(ValueError):
                verified_merge(archive,{}, {},{},date(2026,12,13))
        self.assertEqual(archive['locations']['home'],{})

if __name__=='__main__':unittest.main()
