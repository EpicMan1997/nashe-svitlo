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
 def test_yesterday_partial_incident_requires_explicit_matching_plans(self):
  now=datetime(2026,12,31,11,20,tzinfo=KYIV)
  notice='<div class="tgme_widget_message" data-post="dtek_ua/5019"><time datetime="2026-12-30T18:10:00+02:00"></time><div class="tgme_widget_message_text">Київська область: Вишгородський район, екстрені відключення</div></div>'
  region='Графік відключення світла в Київській області: сьогодні, 31 грудня Відключення за графіком діють Черга 3.1 без світла: 01:00–03:00'
  queue='<title>Черга 3.1</title>План на сьогодні, 31.12 01:00–03:00 Всього без світла 2 год'
  def status(t=notice,r=region,q=queue,g=None):
   pages={'telegram':t,'Київщина.info':r,'Карта світла':q,'GPV':g}
   return build_feed(pages,{},now)['locations']['dacha']['status']
  self.assertEqual(status(),'clear')
  for case in [dict(t=notice.replace('30T18','31T10')),dict(t=notice.replace('Вишгородський район','вся область')),
               dict(r=region.replace('діють','не діють')),dict(r=region.replace('31 грудня','30 грудня')),
               dict(q=None),dict(q=queue.replace('01:00–03:00','02:00–04:00')),
               dict(g='Укренерго повідомляє про аварійні відключення в Київській області')]:
   with self.subTest(case=case):self.assertEqual(status(**case),'active')
