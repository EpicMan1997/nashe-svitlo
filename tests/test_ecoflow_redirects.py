"""Exercise real urllib redirect handling on local mock endpoints only."""
import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import ecoflow_probe as probe
import ecoflow_mqtt_audit as mqtt


class RedirectTests(unittest.TestCase):
    def setUp(self):
        self.requests = []
        self.code = 302
        self.redirect = True
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                outer.requests.append((self.path, self.headers.get("accessKey")))
                if self.path.startswith("/iot-open/") and outer.redirect:
                    self.send_response(outer.code)
                    self.send_header("Location", outer.target)
                    self.end_headers()
                else:
                    body = json.dumps({"code": "0", "data": {"test": True}}).encode()
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)

        self.servers = [ThreadingHTTPServer(("127.0.0.1", 0), Handler) for _ in range(2)]
        self.threads = [threading.Thread(target=s.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                        for s in self.servers]
        for t in self.threads:
            t.start()
        self.base = "http://127.0.0.1:" + str(self.servers[0].server_port)
        self.other = "http://127.0.0.1:" + str(self.servers[1].server_port)

    def tearDown(self):
        for s in self.servers:
            s.shutdown()
            s.server_close()
        for t in self.threads:
            t.join(timeout=2)

    def test_signed_requests_never_follow_redirects(self):
        with patch.object(probe, "API", self.base):
            for code in (301, 302, 303, 307, 308):
                for target in ("/destination", self.other + "/destination"):
                    with self.subTest(code=code, target=target):
                        self.code, self.target = code, target
                        self.requests.clear()
                        with self.assertRaisesRegex(probe.ProbeError, "HTTP error " + str(code)):
                            probe.request_api(probe.DEVICE_QUOTA, "FAKE_ACCESS", "FAKE_SECRET", {"sn": "FAKE_SN"})
                        self.assertEqual(len(self.requests), 1)
                        self.assertEqual(self.requests[0][1], "FAKE_ACCESS")

    def test_normal_signed_response_still_works(self):
        self.redirect = False
        with patch.object(probe, "API", self.base):
            self.assertEqual(probe.request_api(probe.DEVICE_LIST, "FAKE_ACCESS", "FAKE_SECRET"), {"test": True})
        self.assertEqual(len(self.requests), 1)

    def test_mqtt_certificate_uses_same_no_redirect_transport(self):
        self.target = self.other + "/destination"
        with patch.object(mqtt, "API", self.base):
            self.assertEqual(mqtt.certificate("FAKE_ACCESS", "FAKE_SECRET", "FAKE_SN"),
                             (None, "certificate-request-failed"))
            self.assertEqual(len(self.requests), 1)
            self.redirect = False
            self.assertEqual(mqtt.certificate("FAKE_ACCESS", "FAKE_SECRET", "FAKE_SN"),
                             ({"test": True}, "ok"))


if __name__ == "__main__":
    unittest.main()
