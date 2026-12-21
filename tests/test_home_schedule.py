"""Only the date and times from the operator's chart belong in these tests."""
import sys
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import refresh
from home_schedule import matching_rows

DAY = date(2026, 12, 21)
RANGES = '00:00–00:30, 07:30–12:30, 16:00–22:30'
GPV = f'Графік відключень у Києві на сьогодні, 21 грудня 2026 3.1 {RANGES} · 12 год 15.1 {RANGES} · 12 год 4.1 08:00–13:00 · 5 год'
POWER = f'Графік на сьогодні 21 грудня 2026 ДТЕК Київські електромережі 3.1 {RANGES} 15.1 {RANGES} 4.1 08:00–13:00'
PLAN = [['00:00', '00:30'], ['07:30', '12:30'], ['16:00', '22:30']]


class HomeScheduleTests(unittest.TestCase):
    def test_common_rows_do_not_establish_unique_assignment(self):
        self.assertEqual(matching_rows(DAY, DAY, GPV, POWER), ('3.1', '15.1'))
        for page in (None, POWER.replace('21 грудня', '22 грудня'),
                     POWER.replace('07:30', '08:00'), POWER.replace('3.1 ', '9.1 ').replace('15.1 ', '10.1 ')):
            self.assertFalse(matching_rows(DAY, DAY, GPV, page))
        self.assertFalse(matching_rows(DAY, DAY, GPV.replace('12 год', '11 год'), POWER))

    def collect(self, power, previous=None):
        pages = {refresh.GPV_CITY: GPV, refresh.POWERCUT_CITY: power}
        now = datetime(2026, 12, 21, 17, tzinfo=ZoneInfo('Europe/Kyiv'))
        with patch.object(refresh, 'fetch', side_effect=lambda url, *_: pages.get(url)) as fetch:
            city = refresh.update_city_locations(now, DAY, {'locations': previous or {}}, [])
        self.assertEqual(fetch.call_count, 4)
        return city

    def test_only_home_and_only_one_date(self):
        city = self.collect(POWER)
        home = city['home']['days'][str(DAY)]
        self.assertTrue(home['address_plan'])
        self.assertEqual(home['outages'], PLAN)
        self.assertEqual(home['status'], 'normal')
        self.assertNotIn('group', home)
        self.assertFalse(city['home']['address_verified'])
        self.assertEqual(city['solovky']['days'][str(DAY)]['outages'], [['08:00', '13:00']])
        tomorrow = city['home']['days'][str(DAY + timedelta(days=1))]
        self.assertNotIn('address_plan', tomorrow)
        self.assertTrue(tomorrow['address_conflict'])
        self.assertNotEqual(tomorrow['outages'], PLAN)
        degraded = self.collect(None, city)['home']['days'][str(DAY)]
        self.assertEqual(degraded['status'], 'preliminary')
        self.assertEqual(degraded['outages'], PLAN)
        self.assertNotIn('Powercut', degraded['sources'])
