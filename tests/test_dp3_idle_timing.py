import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from dp3_ac_summary import idle_timing


def packet(at, start=0, charger="on"):
    data = dict(cycle=start + 25000, evidence=dict(
        flow="active", charger=charger, pair="idle", acPower="zero"))
    return {"timestamp": at, "$metadata": {"message": "dp3 ac diagnostics " + json.dumps(data)}}


def record(at):
    return {"timestamp": at, "source": {"message": "dp3 idle path unpaired"}}


class IdleTiming(unittest.TestCase):
    def test_distinguish_packet_delay_from_wait_and_deduplicate(self):
        batch = [packet(30000), packet(150001, 120000)]
        result = idle_timing([batch, batch], [record(60001), record(60001), record(180001)])
        self.assertEqual(result, dict(cycles=2, unmatched_records=0, paths={
            "unpaired/early/long": 1, "unpaired/late/short": 1}))

    def test_overlapping_and_incomplete(self):
        rows = [packet(100), packet(3000, 2000), packet(130000, 120000, "missing")]
        result = idle_timing([rows], [record(4000), record(140000), record(250000)])
        self.assertEqual(result, dict(cycles=1, unmatched_records=2,
                                     paths={"unpaired/no-observed-idle": 1}))

    def test_different_reports_and_future_evidence(self):
        self.assertEqual(idle_timing([[packet(6000)]], [record(4000), record(5000)])["paths"],
                         {"ambiguous": 1})
        self.assertEqual(idle_timing([[packet(6000)]], [record(4000)])["paths"],
                         {"unpaired/no-observed-idle": 1})
