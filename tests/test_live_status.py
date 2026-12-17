import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from check_live_status import check


class MonitorTests(unittest.TestCase):
    def test_history_metrics_use_completed_minutes_and_separate_contact(self):
        from check_live_status import check_actual
        now = datetime.fromisoformat("2026-12-17T00:03:42+00:00")
        days = {"2026-12-16": "1"*1439 + "0", "2026-12-17": "021" + "0"*1437}
        loc = {"days": days, "coverage": {"2026-12-16": "1"*1440}}
        actual = {"version": 1, "locations": dict.fromkeys(("home", "dacha", "solovky"), loc)}
        rows = list(check_actual(actual, now))
        self.assertEqual(len(rows), 6)
        row = next(r for r in rows if r["location"] == "dacha" and r["period"] == "today")
        self.assertEqual((row["minutes"], row["unknown"], row["gaps"]), (123, 2, 1))
        self.assertEqual(row["gap_boundaries"]["between_changes"], {"minutes": 2, "with_contact": 1})
        self.assertNotIn("days", row)
        self.assertNotIn("coverage", row)

    def test_history_metrics_respect_kyiv_clock_change(self):
        from check_live_status import history_metrics
        for stamp, minutes in (("2026-03-30", 1380), ("2026-10-26", 1500)):
            now = datetime.fromisoformat(stamp + "T00:00:00+00:00")
            rows = list(history_metrics({"locations": {}}, now))
            for row in rows:
                if row["period"] == "yesterday":
                    self.assertEqual(row["minutes"], minutes)
                    self.assertEqual(row["missing_minutes"], minutes)
                    self.assertEqual(row["unknown"], minutes)
                    self.assertEqual(row["contact_minutes"], 0)

    def test_powerocean_verification_uses_gateway_clock_and_mqtt(self):
        from check_live_status import powerocean_observation
        now = datetime(2026, 12, 17, 3, tzinfo=timezone.utc)
        emitted = now - timedelta(seconds=10)
        row = dict(source="private-mqtt", socPercent=60, updatedAt=emitted.isoformat())
        frame = dict(emittedAt=emitted.isoformat(), devices={"home:po": row})
        self.assertEqual(powerocean_observation(frame, now), ("direct", emitted))
        row["socUpdatedAt"] = (emitted + timedelta(milliseconds=1)).isoformat()
        self.assertEqual(powerocean_observation(frame, now), ("missing", None))
        frame["cachedPowerOcean"] = dict(row, socUpdatedAt=emitted.isoformat())
        self.assertEqual(powerocean_observation(frame, now), ("separate", emitted))
        del frame["cachedPowerOcean"]
        row.update(source="official-api", socUpdatedAt=emitted.isoformat())
        self.assertEqual(powerocean_observation(frame, now), ("fallback", None))
        row["source"] = "private-mqtt"
        frame["emittedAt"] = "invalid"
        self.assertEqual(powerocean_observation(frame, now), ("missing", None))

    def test_retained_measurements_are_named_and_never_advance_charge(self):
        from check_live_status import check_samples, powerocean_observation
        from contextlib import redirect_stdout
        from io import StringIO
        now = datetime(2026, 12, 17, 3, tzinfo=timezone.utc)
        row = dict(source="private-mqtt", socPercent=72, updatedAt=now.isoformat(), retained=True)
        frame = dict(version=1, mode="worker-poll", mqttEnabled=True, mqttCollectionAt=now.isoformat(),
                     devices={"home:po": row, "solovky:r2": dict(row, inputW=987, outputW=0)})
        self.assertEqual(powerocean_observation(frame, now), ("retained", None))
        with redirect_stdout(StringIO()) as log:
            check_samples(frame, now)
        self.assertEqual(log.getvalue().count("retained"), 2)
        self.assertNotIn("987", log.getvalue())
        self.assertNotIn("72", log.getvalue())

    def test_midnight_and_stale(self):
        now=datetime(2026,12,12,23,tzinfo=timezone.utc)
        day="2026-12-13"
        loc={"days":{day:{"date":day}}}
        data={**loc,"updated_at":now.isoformat(),"locations":dict.fromkeys(("home","solovky","naumenky"),loc)}
        check("schedule",json.dumps(data),now)
        with self.assertRaises(ValueError):
            check("schedule",json.dumps(data),now+timedelta(minutes=76))
        del data["locations"]["home"]
        with self.assertRaises(KeyError):
            check("schedule",json.dumps(data),now)

    def test_gateway_and_shell(self):
        now=datetime.now(timezone.utc)
        data=json.dumps(dict(status="ok",devices=8,emittedAt=now.isoformat()))
        check("gateway",data,now)
        with self.assertRaises(ValueError):
            check("gateway",data,now+timedelta(minutes=16))
        with self.assertRaises(ValueError):
            check("site",b"maintenance",now)

    def test_history_shape_and_midnight_warning(self):
        from check_live_status import check_actual
        from contextlib import redirect_stdout
        from io import StringIO
        now=datetime(2026,12,13,0,10,tzinfo=timezone.utc)
        previous='2026-12-12'
        loc={"days":{previous:'0'*1439+'1'}}
        data={"version":1,"locations":dict.fromkeys(("home","dacha","solovky"),loc)}
        with redirect_stdout(StringIO()) as out:
            check_actual(data,now)
        self.assertEqual(out.getvalue(),"")
        with redirect_stdout(StringIO()) as out:
            check_actual(data,now+timedelta(hours=1))
        self.assertEqual(out.getvalue().count("::warning::"),3)
        for field,raw in [('coverage','2'*1440),('days','0'*1439),('days','x'*1440)]:
            data['locations']['home']={**loc,field:{previous:raw}}
            with self.assertRaises(ValueError):
                check_actual(data,now)


class ConcurrentMonitorTests(unittest.TestCase):
    def test_partial_failure_retries_only_the_failed_endpoint(self):
        from check_live_status import main, SNAPSHOT
        from threading import Barrier
        from contextlib import redirect_stdout
        from io import StringIO
        from unittest.mock import patch
        gate = Barrier(4, timeout=3)
        calls = []
        def read(url):
            base = url.split("?")[0]
            calls.append(base)
            if len(calls) <= 4:
                gate.wait()
                if base == SNAPSHOT:
                    raise TimeoutError("private response must not be logged")
            return b"{}"
        with patch("check_live_status.read", side_effect=read), patch("check_live_status.check"), \
                patch("check_live_status.time.sleep") as sleep, redirect_stdout(StringIO()) as log:
            self.assertEqual(main(), 0)
        self.assertEqual((len(calls), len(set(calls)), calls[-1]), (5, 4, SNAPSHOT))
        self.assertNotIn("private response", log.getvalue())
        sleep.assert_called_once_with(20)

    def test_snapshot_age_is_checked_even_when_collector_is_fresh(self):
        from unittest.mock import patch
        now = datetime(2026,12,16,19,tzinfo=timezone.utc)
        with patch("check_live_status.check_samples") as sample, patch("check_live_status.check_delta_pro"), \
                patch("check_live_status.check_actual"):
            for seconds in (-60, 0, 150):
                check("samples", json.dumps({"emittedAt":(now-timedelta(seconds=seconds)).isoformat()}), now)
            for seconds in (-60.001, 150.001, 240):
                with self.assertRaisesRegex(ValueError, "snapshot age"):
                    check("samples", json.dumps({"emittedAt":(now-timedelta(seconds=seconds)).isoformat()}), now)
            with self.assertRaises(ValueError):
                check("samples", "{}", now)
            self.assertEqual(sample.call_count, 3)

    def test_device_count_is_a_positive_integer(self):
        now = datetime.now(timezone.utc)
        for invalid in (True, -1, 0, "8"):
            with self.assertRaises(ValueError):
                check("gateway",json.dumps(dict(status="ok",devices=invalid,emittedAt=now.isoformat())),now)
