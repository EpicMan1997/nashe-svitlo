import sys, unittest
from pathlib import Path
from datetime import datetime
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from emergency_feed import build_feed
from refresh import KYIV

class EmergencyFeedTests(unittest.TestCase):
 def test_district_notice_survives_missing_other_sources(self):
  now=datetime(2026,12,7,18,22,tzinfo=KYIV)
  page='Моя черга Діють екстрені відключення: Бориспільський, Броварський, Бучанський, Вишгородський та Фастівський райони. Там графік зараз не діє.'
  result=build_feed({'Київщина.info':page},{},now)
  self.assertEqual(result['locations']['dacha']['status'],'active')
  self.assertTrue(result['locations']['dacha']['alert']['district_affected'])
  self.assertFalse(result['locations']['dacha']['alert']['source_checked'])
  after=build_feed({},result,now)
  self.assertEqual(after['locations']['dacha']['status'],'active')
 def test_no_evidence_does_not_claim_clear(self):
  now=datetime(2026,12,7,18,22,tzinfo=KYIV)
  self.assertEqual(build_feed({}, {},now)['locations']['dacha']['status'],'unknown')
