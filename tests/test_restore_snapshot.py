import hashlib
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"scripts"))
from restore_snapshot import restore


class RestoreTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.target = Path(tmp.name)/"verified"
        self.zip = Path(tmp.name)/"test.zip"
        self.data = dict(state=dict(days={},locations={},logs=[]),
                         actual_history=dict(version=1,locations={}),
                         season=dict(daily_plans={},seasons={}))

    def pack(self, broken=False, extra=False):
        body = json.dumps(dict(version=1,source="f"*40,data=self.data)).encode()
        with zipfile.ZipFile(self.zip,"w") as z:
            z.writestr("snapshot.json",body)
            z.writestr("SHA256SUMS",hashlib.sha256(b"wrong" if broken else body).hexdigest()+"  snapshot.json\n")
            if extra:
                z.writestr("../outside","ignored")

    def test_roundtrip_refuses_overwrite(self):
        self.pack()
        self.assertEqual(restore(self.zip,self.target),"f"*40)
        for key, value in self.data.items():
            self.assertEqual(json.loads((self.target/"state"/(key+".json")).read_text()),value)
        with self.assertRaises(FileExistsError):
            restore(self.zip,self.target)

    def test_checksum_members_and_completeness(self):
        for options in ({"broken":True},{"extra":True},{}):
            if not options:
                del self.data["season"]
            self.pack(**options)
            with self.assertRaises(ValueError):
                restore(self.zip,self.target)
            self.assertFalse(self.target.exists())

    def test_different_reference_leaves_no_partial_output(self):
        self.pack()
        ref = self.target.parent
        for key in self.data:
            (ref/(key+".json")).write_text("{}")
        with self.assertRaisesRegex(ValueError,"Source differs"):
            restore(self.zip,self.target,ref)
        self.assertFalse(self.target.exists())

    def test_v2_restores_public_minutes_outside_state_and_excludes_private_keys(self):
        from create_snapshot import create, project
        from datetime import datetime, timezone
        now=datetime(2026,12,13,10,tzinfo=timezone.utc)
        locs=['dacha','home','solovky']
        self.data['actual_history']['locations']={k:{} for k in locs}
        days={'2026-12-13':'0'*1440}
        minutes=project({'version':1,'locations':{k:{'days':days,'private':'blocked'} for k in locs}},now)
        self.assertNotIn('blocked',json.dumps(minutes))
        create(self.zip,'a'*40,self.data,minutes)
        restore(self.zip,self.target)
        self.assertEqual(json.loads((self.target/'public_actual.json').read_text()),minutes)
        self.assertEqual(len(list((self.target/'state').iterdir())),3)
        with self.assertRaises(FileExistsError):
            create(self.zip,'a'*40,self.data,minutes)

    def test_daily_v2_slot_follows_kyiv_date_and_cannot_hide_a_missed_day(self):
        from create_snapshot import create
        folder = self.target.parent
        locations = {key: {} for key in ("dacha", "home", "solovky")}
        self.data["actual_history"]["locations"] = locations
        for key, value in self.data.items():
            (folder / (key + ".json")).write_text(json.dumps(value))
        for day, utc in (("2026-12-13", "22:00"), ("2026-07-13", "21:00")):
            minutes = {"captured_at": day + "T" + utc + ":00+00:00",
                       "locations": {k: {"days": {day: "0" * 1440}} for k in locations}}
            wrong = folder / f"Nashe-Svitlo-{day}-v2.zip"
            with self.assertRaisesRegex(ValueError, "Kyiv"):
                create(wrong, "a"*40, self.data, minutes)
            self.assertFalse(wrong.exists())
            valid = folder / f"Nashe-Svitlo-{day[:-2]}14-v2.zip"
            create(valid, "a"*40, self.data, minutes)
            restore(valid, folder / day, folder)
            valid.rename(wrong)
            with self.assertRaisesRegex(ValueError, "Kyiv"):
                restore(wrong, self.target, folder)
            self.assertFalse(self.target.exists())

    def test_reference_rejects_boolean_in_place_of_version_number(self):
        self.pack()
        folder = self.target.parent
        self.data["actual_history"]["version"] = True
        for key, value in self.data.items():
            (folder / (key + ".json")).write_text(json.dumps(value))
        with self.assertRaisesRegex(ValueError, "Source differs"):
            restore(self.zip, self.target, folder)
        self.assertFalse(self.target.exists())

    def test_v1_cannot_pass_as_daily_v2(self):
        self.pack()
        daily = self.zip.with_name("Nashe-Svitlo-2026-12-21-v2.zip")
        self.zip.rename(daily)
        with self.assertRaisesRegex(ValueError, "requires a v2"):
            restore(daily, self.target, self.target.parent)
        self.assertFalse(self.target.exists())

    def test_inconsistent_day_rejected_even_with_matching_checksum(self):
        r=dict(day_minutes=1440,on=3,off=0,unknown=1437,generator=0,recovered=1,
               segments=[[0,3,"1"]],confirmed=[[1,2,"4"]])
        self.data['actual_history']['locations']={'home':{'2026-12-12':r}}
        for patch in [dict(confirmed=[[1,2,'5']]),dict(segments=[[0,2,'1'],[1,2,'1']]),
                      dict(unknown=1438),dict(on=True),dict(plan=dict(covered=4,matched=3,total=2,covered_off=1))]:
            self.data['actual_history']['locations']['home']['2026-12-12']={**r,**patch}
            self.pack()
            with self.assertRaises(ValueError):
                restore(self.zip,self.target)
            self.assertFalse(self.target.exists())

    def test_impossible_agreement_rejected_even_with_matching_checksum(self):
        r = dict(day_minutes=1440, on=2, off=3, generator=0, unknown=1435,
                 recovered=0, segments=[[0,2,"1"],[2,5,"2"]])
        self.data["actual_history"]["locations"] = {"home":{"2026-12-12":r}}
        for planned, total, matched in [(1,1,5), (3,3,4), (4,4,0), (0,1440,2)]:
            r["plan"] = dict(covered=5, covered_off=planned, total=total, matched=matched)
            self.pack()
            with self.assertRaises(ValueError):
                restore(self.zip, self.target)
            self.assertFalse(self.target.exists())
        r["plan"] = dict(covered=5, covered_off=3, total=3, matched=3)
        self.pack()
        restore(self.zip, self.target)

    def test_public_projection_requires_valid_bounded_utc_days(self):
        from create_snapshot import project
        from datetime import datetime, timezone
        now=datetime(2026,12,13,10,tzinfo=timezone.utc)
        for day,value in [('2026-12-13','1'*1439),('2026-12-14','0'*1440),('2026-12-04','0'*1440)]:
            with self.assertRaises(ValueError):
                project({'version':1,'locations':{key:{'days':{day:value}} for key in ('dacha','solovky','home')}},now)

    def test_gap_summary_joins_utc_days_and_respects_generator_and_cutoff(self):
        from restore_snapshot import gap_summary
        from datetime import datetime
        days={"2026-12-14":"1"*1438+"00","2026-12-15":"052002300400"+"2"*1428}
        captured=datetime.fromisoformat("2026-12-15T00:12:59+00:00")
        self.assertEqual(gap_summary(days,captured),dict(between_changes=3,same_state=2,unresolved=4))

    def test_gap_summary_uses_kyiv_midnight_and_dst(self):
        from restore_snapshot import gap_summary
        from datetime import datetime
        for iso, minutes in (("2026-12-15T00:00:59+02:00",0),("2026-03-29T23:59:59+03:00",1379),
                             ("2026-10-25T23:59:59+02:00",1499)):
            self.assertEqual(gap_summary({},datetime.fromisoformat(iso))["unresolved"],minutes)

    def test_legacy_gap_report_does_not_invent_a_live_day(self):
        from restore_snapshot import main
        from contextlib import redirect_stdout
        from io import StringIO
        self.pack()
        output=StringIO()
        with redirect_stdout(output):
            main([str(self.zip),str(self.target),"--gaps"])
        self.assertIn("No public minute history",output.getvalue())
