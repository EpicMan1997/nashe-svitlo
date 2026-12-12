"""Validate release identity and public JSON boundaries without logging values."""
import json
import re
import unittest
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class ReleaseTests(unittest.TestCase):
    def test_release(self):
        release = json.loads((ROOT/'site/version.json').read_text())
        self.assertRegex(release['version'], r'^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$')
        date.fromisoformat(release['date'])
        headings = re.findall(r'^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$',
                              (ROOT/'CHANGELOG.md').read_text(), re.M)
        self.assertEqual(headings[0], (release['version'],release['date']))
        versions = [tuple(map(int,v.split('.'))) for v,_ in headings]
        self.assertEqual(versions,sorted(set(versions),reverse=True))
        self.assertIn('nashe-svitlo-static-v'+str(release['shell'])+'"',
                      (ROOT/'site/sw.js').read_text())

    def test_public_keys(self):
        restricted = {'serial','serialnumber','sn','deviceid','accesskey','secretkey',
                      'password','token','authorization','chatid','email','phone',
                      'latitude','longitude','streetaddress','apikey','refreshtoken'}
        def walk(obj):
            if isinstance(obj,dict):
                for k,v in obj.items():
                    if re.sub('[^a-z0-9]','',k.lower()) in restricted:
                        self.fail('Unexpected sensitive field in '+path.name)
                    walk(v)
            elif isinstance(obj,list):
                for v in obj:
                    walk(v)
        for name in ('site/data.json','site/season.json','site/ecoflow-snapshot.json',
                     'state/state.json','state/season.json','state/actual_history.json'):
            path=ROOT/name
            if path.exists():
                walk(json.loads(path.read_text()))
