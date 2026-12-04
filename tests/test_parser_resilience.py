"""Regression cases from real 23.11.26 outages and provider layout changes."""
import sys
import unittest
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from refresh import parse_mapasvitla, choose, parse_kyivshchyna, guard_map_rollover, active_source_reports

TODAY = date(2026, 11, 23)
EXPECTED = (('11:00', '18:00'), ('22:30', '24:00'))


def map_page(body, group='3.1', tagged=True):
    container = ('<section data-day="today">' + body + '</section>') if tagged else body
    return ('<html><head><title>Черга ' + group +
            ', ДТЕК Київські регіональні</title></head><body>' +
            '<h1>Черга ' + group + '</h1>' + container + '</body></html>')


class MapSourceResilience(unittest.TestCase):
    def test_current_2026_11_23_layout(self):
        body = ('План на сьогодні, пн 23.11 Час за київським часом. '
                '11:00–18:00 7 год 22:30–24:00 1,5 год '
                'Всього планових відключень 8,5 год '
                'Графік черги 3.1 на завтра ще не опубліковано. '
                'За останні 7 днів було 09:00–18:00')
        self.assertEqual(parse_mapasvitla(map_page(body), TODAY, TODAY, '3.1')['candidates'],
                         [EXPECTED])

    def test_can_recover_when_provider_removes_data_day(self):
        body = ('Планове відключення 22:30–24:00 '
                'План на сьогодні, пн 23.11 '
                '11:00–18:00 22:30–24:00 '
                'Всього планових відключень 8,5 год '
                'План на завтра, вт 24.11 08:00–18:00 '
                'Всього планових відключень 10 год')
        self.assertEqual(parse_mapasvitla(map_page(body, tagged=False), TODAY, TODAY, '3.1')['candidates'],
                         [EXPECTED])

    def test_legacy_summary_remains_supported(self):
        body = ('План на сьогодні, пн 23.11 '
                '11:00–18:00 22:30–24:00 Всього без світла 8,5 год')
        self.assertEqual(parse_mapasvitla(map_page(body), TODAY, TODAY, '3.1')['candidates'],
                         [EXPECTED])

    def test_wrong_group_and_wrong_day_never_leak(self):
        body = ('План на сьогодні, пн 23.11 '
                '11:00–18:00 22:30–24:00 Всього планових відключень 8,5 год')
        self.assertFalse(parse_mapasvitla(map_page(body, group='3.2'), TODAY, TODAY, '3.1')['candidates'])
        self.assertFalse(parse_mapasvitla(map_page(body), TODAY + timedelta(days=1),
                                          TODAY, '3.1')['candidates'])

    def test_inconsistent_total_is_not_mistaken_for_confirmed_data(self):
        body = ('План на сьогодні, пн 23.11 '
                '11:00–18:00 22:30–24:00 Всього планових відключень 7 год')
        self.assertFalse(parse_mapasvitla(map_page(body), TODAY, TODAY, '3.1')['candidates'])

    def test_valid_zero_hours_not_treated_as_missing(self):
        body = 'План на сьогодні, пн 23.11 Світло весь день Всього планових відключень 0 год'
        self.assertEqual(parse_mapasvitla(map_page(body), TODAY, TODAY, '3.1')['candidates'], [()])

    def test_tomorrow_placeholder_does_not_hide_today(self):
        body = ('<section data-day="today">План на сьогодні, пн 23.11 '
                '11:00–18:00 22:30–24:00 Всього планових відключень 8,5 год</section>'
                '<section data-day="tomorrow">Очікуємо графік. '
                'Оператор ще не опублікував графік на завтра.</section>')
        html = map_page(body, tagged=False)
        self.assertEqual(parse_mapasvitla(html, TODAY, TODAY, '3.1')['candidates'], [EXPECTED])
        self.assertTrue(parse_mapasvitla(html, TODAY + timedelta(days=1),
                                         TODAY, '3.1')['unpublished'])

    def test_independent_confirmation_with_kyivshchyna(self):
        html = ('<h2>Графік відключення світла в Київській області: '
                'сьогодні, 23 листопада</h2>'
                '<p>Черга 3.1 8,5 год без світла: '
                '11:00–18:00 22:30–24:00</p>'
                '<p>Черга 3.2 8 год без світла: 13:00–21:00</p>'
                '<h2>Новини про світло на Київщині</h2>')
        report = parse_kyivshchyna(html, TODAY, TODAY)
        self.assertEqual(report, EXPECTED)
        map_report = parse_mapasvitla(map_page(
            'План на сьогодні, пн 23.11 11:00–18:00 22:30–24:00 '
            'Всього планових відключень 8,5 год'), TODAY, TODAY, '3.1')
        result = choose(TODAY, map_report, None, None, {},
                        {'Київщина.info': report},
                        primary_source='Карта світла', allow_early=True)
        self.assertEqual(result['status'], 'normal')
        self.assertEqual(result['outages'], [list(x) for x in EXPECTED])

    def test_single_source_shown_without_false_confirmation(self):
        report = parse_mapasvitla(map_page(
            'План на сьогодні, пн 23.11 11:00–18:00 22:30–24:00 '
            'Всього планових відключень 8,5 год'), TODAY, TODAY, '3.1')
        result = choose(TODAY, report, None, None, {}, {},
                        primary_source='Карта світла', allow_early=True)
        self.assertEqual(result['status'], 'preliminary')
        self.assertEqual(result['outages'], [list(x) for x in EXPECTED])


class MapMidnightRollover(unittest.TestCase):
    # Actual 04.12.26 incident: 00:20 relabelled yesterday and today's old plan.
    today = date(2026, 12, 4)
    copied = (('00:30','04:00'),('10:00','17:00'),('22:00','24:00'))
    corrected = (('00:30','04:30'),('10:00','17:00'),('22:00','24:00'))
    yesterday = (('04:00','10:30'),('14:30','20:30'))
    source = 'Карта світла'

    def entry(self, day, hours, status='preliminary', sources=None):
        return {'date':day.isoformat(),'status':status,'outages':[list(r) for r in hours],
                'sources':sources if sources is not None else [self.source]}

    def event(self, day, hours):
        return {'date':day.isoformat(),'kind':'preliminary','after':[list(r) for r in hours],
                'before':None,'first_observed_source':self.source,'sources_confirmed':[]}

    def primary(self, hours=None):
        return {'candidates':[] if hours is None else [hours],'updated':'','unpublished':False}

    def test_midnight_relabelled_both_panels(self):
        d=self.today; yesterday=d-timedelta(days=1)
        old_today=self.entry(d,self.copied)
        old_yesterday=self.entry(yesterday,self.yesterday,'normal',[self.source,'GPV'])
        primary,prev,logs=guard_map_rollover(d,self.primary(self.yesterday),{'GPV':None},
                                            old_today,[old_yesterday],[self.event(d,self.copied)])
        self.assertEqual(primary['candidates'],[])
        self.assertEqual(choose(d,primary,None,None,prev,allow_early=True)['outages'],old_today['outages'])
        next_day=d+timedelta(days=1)
        primary,prev,logs=guard_map_rollover(next_day,self.primary(self.copied),{'GPV':None},
                                            {},[old_today],logs)
        self.assertEqual(choose(next_day,primary,None,None,prev,allow_early=True)['status'],'unknown')

    def test_old_copied_tomorrow_is_removed_after_today_correction(self):
        d=self.today; t=d+timedelta(days=1)
        past=self.entry(t,self.copied)
        past['source_reports']={self.source:{'status':'preliminary','outages':past['outages']}}
        today=self.entry(d,self.corrected,'normal',['GPV',self.source])
        today_event=self.event(d,self.copied)
        bad_event=self.event(t,self.copied)
        for hours in (self.copied,None):
            primary,prev,logs=guard_map_rollover(t,self.primary(hours),{'GPV':None,'Київщина.info':None},
                                                past,[today],[today_event,bad_event])
            result=choose(t,primary,None,None,prev,allow_early=True)
            self.assertEqual(result['status'],'unknown')
            self.assertEqual(result['outages'],[])
            self.assertEqual(logs,[today_event])
            reports=active_source_reports(result,{self.source:(None,'map')},prev)
            self.assertIsNone(reports[self.source]['outages'])

    def test_equal_real_days_can_be_confirmed(self):
        d=self.today; t=d+timedelta(days=1)
        primary,prev,logs=guard_map_rollover(t,self.primary(self.copied),{'GPV':self.copied},
                                            {},[self.entry(d,self.copied)],[])
        self.assertEqual(choose(t,primary,None,None,prev,{'GPV':self.copied},
                                primary_source=self.source,allow_early=True)['status'],'normal')

    def test_different_early_plan_and_independent_single_are_preserved(self):
        d=self.today;t=d+timedelta(days=1)
        primary,prev,logs=guard_map_rollover(t,self.primary(self.corrected),{},
                                            {},[self.entry(d,self.copied)],[])
        self.assertEqual(choose(t,primary,None,None,prev,primary_source=self.source,
                                allow_early=True)['status'],'preliminary')
        primary,prev,logs=guard_map_rollover(t,self.primary(self.copied),{'GPV':self.corrected},
                                            {},[self.entry(d,self.copied)],[])
        self.assertEqual(choose(t,primary,None,None,prev,{'GPV':self.corrected},
                                primary_source=self.source,allow_early=True)['sources'],['GPV'])

    def test_previously_confirmed_target_survives_equal_day_and_missing_sources(self):
        d=self.today;t=d+timedelta(days=1)
        confirmed=self.entry(t,self.copied,'normal',[self.source,'GPV'])
        primary,prev,logs=guard_map_rollover(t,self.primary(),{},confirmed,
                                            [self.entry(d,self.copied)],[])
        self.assertEqual(choose(t,primary,None,None,prev,allow_early=True)['status'],'stale')
        self.assertEqual(prev['outages'],confirmed['outages'])


if __name__ == '__main__':
    unittest.main()
