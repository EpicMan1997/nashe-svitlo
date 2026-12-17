"""Exercise growth and recovery without reading production records."""
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from actual_history import summarize, verified_merge
from create_snapshot import create
from restore_snapshot import read_snapshot
from snapshot_checks import KYIV, LOCATIONS


def synthetic_day(day):
    start = datetime.combine(day, datetime.min.time(), KYIV)
    minutes = int(((start + timedelta(days=1)).timestamp() - start.timestamp()) / 60)
    # Four-minute gaps around alternating half-hour states.
    segments = [[i, i + 26, "2" if i % 60 else "1"] for i in range(0, minutes, 30)]
    return dict(day_minutes=minutes, segments=segments, off_starts=minutes // 60,
                on_starts=minutes // 60 - 1, generator=0, recovered=0, plan=None,
                on=minutes // 60 * 26, off=minutes // 60 * 26, unknown=minutes // 30 * 4)


class ArchiveGrowthTests(unittest.TestCase):
    def test_multi_year_archive_survives_merge_and_verified_restore(self):
        today = date(2026, 12, 17)
        rows = {str(today - timedelta(days=i)): synthetic_day(today - timedelta(days=i))
                for i in range(1, 365 * 3 + 1)}
        history = {"version": 1, "locations": {key: dict(rows) for key in LOCATIONS}}
        locations = {key: {"days": {str(today - timedelta(days=i)): "1" * 1440 for i in (1, 2)}}
                     for key in LOCATIONS}
        frame = {"version": 1, "locations": locations}
        merged = verified_merge(history, frame, {}, {}, today)
        for location in LOCATIONS:
            records = merged["locations"][location]
            self.assertEqual(summarize(records)["days"], len(rows))
            self.assertEqual(records[min(rows)], rows[min(rows)])
            self.assertEqual(records[max(rows)]["on"], 1440)
            # The older day has just one UTC block. Reject its partial replacement.
            prior = str(today - timedelta(days=2))
            self.assertEqual(records[prior], rows[prior])
        data = dict(state=dict(days={}, locations={}, logs=[]),
                    season=dict(daily_plans={}, seasons={}), actual_history=merged)
        minutes = {"captured_at": datetime.combine(today, datetime.min.time(), timezone.utc).isoformat(),
                   "locations": locations}
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "daily.zip"
            create(target, "a" * 40, data, minutes)
            restored = read_snapshot(target)
            self.assertEqual(restored["data"], data)
            self.assertEqual(restored["public_actual"], minutes)
