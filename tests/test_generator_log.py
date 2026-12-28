import json
import unittest
from datetime import datetime, timezone, timedelta
from scripts.generator_log import command


class GeneratorCommands(unittest.TestCase):
    def test_command(self):
        now = datetime.now(timezone.utc)
        for action in ('start','stop','exclude'):
            data = {'action': action}
            if action == 'exclude':
                data.update({'from':(now-timedelta(hours=1)).isoformat(),'to':now.isoformat()})
            self.assertEqual(command(json.dumps(dict(data,issuedAt=now.isoformat())),now),data)
            for extra in ({'issuedAt':(now-timedelta(minutes=6)).isoformat()},
                          {'issuedAt':now.isoformat(),'url':'invalid'},
                          {'issuedAt':now.isoformat(),'action':'invalid'}):
                with self.assertRaises(ValueError):
                    command(json.dumps({**data,**extra}),now)
