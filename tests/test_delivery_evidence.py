from contextlib import redirect_stdout
from io import BytesIO, StringIO
from pathlib import Path
import json
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from delivery_evidence import probe, statuses


class DeliveryEvidenceTests(unittest.TestCase):
    def test_nested_and_serialized_events_are_not_double_counted(self):
        record = {"retryPending": False, "deliveryError": None, "reason": "confirmed", "status": "sent", "private": "never-log"}
        self.assertEqual(statuses([record, "telegram cron " + json.dumps(record),
                                   {"status": "sent"}, {"reason": "x", "status": "never-log"}]), {"sent"})
        self.assertFalse(statuses(["telegram cron {broken", {"status": [], "reason": "x"}]))

    def test_edits_errors_and_failed_queries_cannot_confirm_sends(self):
        cf = Mock(root="https://api.cloudflare.com/client/v4/accounts/test/workers/scripts/test", headers={})
        def response(status):
            event = {"retryPending": False, "deliveryError": None, "status": status, "reason": "private"}
            return BytesIO(json.dumps({"success": True, "result": {"events": [event]}}).encode())
        cf.opener.open.side_effect = [OSError("private"), response("send_failed"), response("edited")]
        with redirect_stdout(StringIO()) as output:
            probe(cf)
        self.assertNotIn("private", output.getvalue())
        self.assertIn('"unavailable_queries": 1', output.getvalue())
        self.assertIn("No Telegram send acknowledgement", output.getvalue())
        self.assertIn("delivery failure", output.getvalue())
        for call in cf.opener.open.call_args_list:
            req = call.args[0]
            self.assertTrue(req.full_url.endswith("/workers/observability/telemetry/query"))
            self.assertIs(json.loads(req.data)["dry"], True)

    def test_stored_send_at_tick_is_distinct_from_current_send(self):
        record = dict(status="checked", reason="unchanged", deliveryError=None,
                      retryPending=False, recentSend=True)
        self.assertEqual(statuses("telegram cron " + json.dumps(record)), {"stored_ack_at_tick"})
        self.assertEqual(statuses(dict(record, status="edit_failed")), {"stored_ack_at_tick", "edit_failed"})
        for value in (False, None, "true", 1):
            self.assertFalse(statuses(dict(record, recentSend=value)))
        self.assertFalse(statuses({"recentSend": True}))
