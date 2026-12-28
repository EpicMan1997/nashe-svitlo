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

    def test_check_sends_no_action_and_requires_authenticated_validation(self):
        from unittest.mock import patch
        from io import BytesIO
        from scripts.generator_log import main
        raw = json.dumps({'action':'check','issuedAt':datetime.now(timezone.utc).isoformat()})
        with patch('scripts.generator_log.HTTPSConnection') as conn, patch('scripts.generator_log.Path.read_text',return_value=raw), patch.dict('os.environ',{'ACTUAL_ADMIN_TOKEN':'a'*64}):
            gateway = conn.return_value
            for code, reason in [(401,'unauthorized'),(400,'invalid_request'),(400,'invalid_period_or_action')]:
                response = BytesIO(json.dumps({'error':reason}).encode())
                response.status = code
                gateway.getresponse.return_value = response
                if reason == 'invalid_period_or_action':
                    main()
                else:
                    with self.assertRaises(SystemExit):
                        main()
                self.assertEqual(gateway.request.call_args.args[2], '{}')
