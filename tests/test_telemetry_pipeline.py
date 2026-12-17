"""End-to-end gateway, monitor, archive, backup and restore contract."""
from contextlib import redirect_stdout
from io import StringIO
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from actual_history import summarize, verified_merge
from check_live_status import check_actual
from create_snapshot import create, project
from restore_snapshot import restore


# Use the actual worker code on an isolated synthetic day. No network or credentials.
SCENARIO = """
import {updateActual,emptyActual,publicActual,generatorAction,trackPowerOceanContact,
        replayPowerOcean} from './cloudflare/ecoflow/actual.mjs';
const t=Date.parse('2026-12-25T23:56:00Z'), m=60000;
let state=emptyActual();
const power=[];
for(let n=0;n<=12;n+=2){
  const at=t+n*m,updatedAt=new Date(at).toISOString();
  const reading={source:'private-mqtt',updatedAt,inputW:0,outputW:160,socPercent:70};
  state=updateActual(state,{'dacha:dp3':reading,'solovky:d2':reading},at);
  power.push([at,100+n,100,0,n,null]);
}
const now=Date.parse('2026-12-26T22:05:00Z');
state=trackPowerOceanContact(replayPowerOcean(state,power,now),power,now);
state=generatorAction(state,{action:'exclude',from:new Date(t+3*m).toISOString(),
                       to:new Date(t+6*m).toISOString()},now);
console.log(JSON.stringify(publicActual(state,now,9)));
"""


class TelemetryPipelineTests(unittest.TestCase):
    def test_utc_midnight_generator_mask_and_verified_snapshot(self):
        frame = json.loads(subprocess.check_output(
            ["node", "--input-type=module", "-e", SCENARIO], cwd=ROOT, timeout=20))
        now = datetime(2026,12,26,22,5,tzinfo=timezone.utc)
        today = date(2026,12,27)
        day = str(today - timedelta(days=1))
        with redirect_stdout(StringIO()) as warnings:
            rows = [row for row in check_actual(frame, now) if row["period"] == "yesterday"]
        self.assertEqual(warnings.getvalue().count("::warning::"), 3)
        self.assertEqual(len(rows), 3)
        archive = {"version": 1, "locations": {key: {} for key in frame["locations"]}}
        plan = {"days": {day: {"status": "normal", "outages": [["01:56","02:08"]]}}}
        merged = verified_merge(archive, frame, plan, {}, today)
        self.assertEqual(verified_merge(merged,frame,plan,{},today),merged)
        for row in rows:
            records = merged["locations"][row["location"]]
            self.assertEqual(list(records), [day])
            self.assertEqual(records[day]["unknown"], row["unknown"])
            self.assertEqual(records[day]["generator"], row["excluded"])
            self.assertGreater(row["contact_minutes"], 0)
        dacha = summarize(merged["locations"]["dacha"])
        self.assertEqual((dacha["off"],dacha["generator"],dacha["compare_minutes"]), (9,3,9))
        self.assertEqual(dacha["agreement"],100)
        self.assertEqual(merged["locations"]["solovky"][day]["off"],12)
        self.assertEqual(merged["locations"]["home"][day]["on"],13)

        minutes = project(frame,now)
        data = {"state": {**plan,"locations":{},"logs":[]},
                "season":{"daily_plans":{},"seasons":{}}, "actual_history":merged}
        with tempfile.TemporaryDirectory() as tmp:
            path, dest = Path(tmp)/"snapshot.zip", Path(tmp)/"restored"
            create(path,"a"*40,data,minutes)
            restore(path,dest)
            for key, expected in data.items():
                self.assertEqual(json.loads((dest/"state"/(key+".json")).read_text()),expected)
            recovered = json.loads((dest/"public_actual.json").read_text())
            self.assertEqual(recovered,minutes)
            self.assertNotIn("generatorSince",recovered)
