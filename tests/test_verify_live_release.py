from datetime import datetime
from http.client import IncompleteRead
from threading import Barrier
import sys
import tempfile
import unittest
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from verify_live_release import schedule_timing, ASSETS, validate_base, verify_once


class LiveReleaseVerificationTests(unittest.TestCase):
    def test_base_requires_https_and_no_credentials(self):
        self.assertEqual(validate_base("https://example.com/app"), "https://example.com/app/")
        for bad in ("http://example.com", "https://a:b@example.com", "https://example.com/?x=1", ""):
            with self.assertRaises(ValueError):
                validate_base(bad)

    def test_concurrent_checks_preserve_order_and_revalidate_every_asset(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ASSETS:
                (root / name).parent.mkdir(exist_ok=True)
                (root / name).write_bytes(name.encode())
            ready = Barrier(4, timeout=5)

            def fetch(url):
                parsed = urlsplit(url)
                name = parsed.path.lstrip("/")
                if name in ASSETS[:4]:
                    ready.wait()
                if parsed.query == "verify=1":
                    if name == ASSETS[0]:
                        raise IncompleteRead(b"partial")
                    if name == ASSETS[2]:
                        return b"old"
                elif name == ASSETS[1]:
                    return b"changed"
                return name.encode()

            self.assertEqual(verify_once("https://example.com/", root, 1, fetch), [ASSETS[0], ASSETS[2]])
            self.assertEqual(verify_once("https://example.com/", root, 2, fetch), [ASSETS[1]])

    def test_full_build_is_verified_and_mismatch_is_reported(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ASSETS:
                (root / name).parent.mkdir(exist_ok=True)
                (root / name).write_bytes(name.encode())
            (root / "ecoflow-snapshot.json").write_bytes(b"snapshot")
            def fetch(url):
                return (root / urlsplit(url).path.lstrip("/")).read_bytes()
            self.assertEqual(verify_once("https://example.com/", root, "test", fetch), [])
            def mismatch(url):
                return b"old" if "/ecoflow.js?" in url else fetch(url)
            self.assertEqual(verify_once("https://example.com/", root, "test", mismatch), ["ecoflow.js"])
            def unavailable(url):
                if "/data.json?" in url:
                    raise OSError("offline")
                return fetch(url)
            self.assertEqual(verify_once("https://example.com/", root, "test", unavailable), ["data.json"])
            (root / "sw.js").unlink()
            self.assertIn("sw.js", verify_once("https://example.com/", root, "test", fetch))



class ScheduleTimingTests(unittest.TestCase):
    def test_only_current_confirmed_events_use_matching_source_clocks(self):
        day = "2026-12-17"
        stamp = day + "T10:03+02:00"
        event = {"date":day,"kind":"published","at":stamp,"after":[]}
        seen = {"fingerprint":"[]","first_seen":day+"T09:58+02:00"}
        entry = {"outages":[],"address_conflict":True,"sources":["A","B"],
                 "source_observations":{"A":seen,"B":{**seen,"fingerprint":'[["01:00","02:00"]]'},
                                        "C":{**seen,"first_seen":day+"T01:00+02:00"}}}
        data = {"updated_at":day+"T10:03:32+02:00","today_date":day,"tomorrow_date":"2026-12-18",
                "locations":{"home":{"days":{day:entry},"logs":[event]}}}
        verified = datetime.fromisoformat(day+"T08:04:02+00:00")
        self.assertEqual(schedule_timing(data,verified),
                         {"collection_to_verification_s":30,"new_events":1,
                          "first_match_to_decision_max_s":300,"address_conflicts":1})
        events = []
        data["locations"]["dacha"] = {"days": {day: {**entry, "source_observations": {}}},
                                       "logs": [event]}
        schedule_timing(data, verified, events=events)
        self.assertEqual([e["location"] for e in events], ["home", "dacha"])
        self.assertEqual([e["first_match_to_decision_s"] for e in events], [300, None])
        self.assertEqual(events[0]["collection_to_verification_s"], 30)
        self.assertNotIn("sources", events[0])
        for kind, at in [("preliminary",stamp),("published",day+"T09:10+02:00")]:
            event.update(kind=kind,at=at)
            result = schedule_timing(data, verified)
            self.assertEqual(result["new_events"],0)
            self.assertIsNone(result["first_match_to_decision_max_s"])
        with self.assertRaises(ValueError):
            schedule_timing(data,datetime.fromisoformat(day+"T07:00:00+00:00"))


if __name__ == "__main__":
    unittest.main()
