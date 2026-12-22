"""Offline checks for the evidence shared by scheduled and detailed audits."""
import json
import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from audit_telemetry_health import cycle_evidence, river_power_origin, summarize
from check_powerocean_health import record_paths, report_signals
from telemetry_cycles import cycle_diagnostics


class CycleDiagnosticsTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 18, 1, 10, tzinfo=timezone.utc)
        self.packet = {"missing": ["inputW", "outputW"], "cachedComplete": True,
                       "cachedUpdatedAt": self.ago(180)}
        self.private = {"lastAttemptAt": self.ago(60), "river2": self.packet,
                        "fieldCacheStatus": {"solovky:r2": {"inputW": 1, "outputW": 180}}}
        self.river = {"source": "private-mqtt", "updatedAt": self.ago(180),
                      "inputW": 393, "outputW": 1234}
        self.po = {"source": "private-mqtt", "updatedAt": self.ago(60),
                   "batteryW": -987, "supplyMode": "0", "poEvidenceReason": "power-stuck"}
        self.frame = {"mqttCollectionAt": self.ago(60),
                      "devices": {"home:po": self.po, "solovky:r2": self.river}}

    def ago(self, seconds):
        return (self.now - timedelta(seconds=seconds)).isoformat()

    def report(self):
        out = StringIO()
        with patch.dict("os.environ", GITHUB_STEP_SUMMARY=""), redirect_stdout(out):
            report_signals(self.private, self.frame, self.now)
        for value in ("2026", "1234", "393", "-987", "private-mqtt"):
            self.assertNotIn(value, out.getvalue())
        return [json.loads(line.split(" ", 1)[1]) for line in out.getvalue().splitlines()
                if line.startswith("CYCLE_DIAGNOSTICS ")]

    def test_cache_hit_is_not_a_new_pair_and_reports_match(self):
        paths = {}
        record_paths(paths, self.frame, self.private, self.now)
        report, = self.report()
        self.assertEqual(report, cycle_diagnostics(paths))
        self.assertEqual(report["river_delivery"], {"present/available/neither/within-ttl/same-clock": 1})
        self.assertEqual(report["po_unknown_by_soc"], {"power-stuck/missing": 1})
        self.assertEqual(report["po_stuck_pct_of_unknown"], 100)
        result = summarize({}, self.frame, self.private, self.now)
        origin = river_power_origin(self.frame, self.private, result["stations"]["solovky:r2"])
        self.assertEqual(origin, "cached_or_partial")
        result["river2_power_origin"] = origin
        self.assertIsNone(cycle_evidence(self.frame, self.private, result, self.now)[2])

    def test_expiry_after_collection_and_missing_gateway_field(self):
        self.packet["missing"] = ["inputW"]
        self.private["fieldCacheStatus"]["solovky:r2"]["outputW"] = 180.001
        self.river["updatedAt"] = self.ago(181)
        del self.river["inputW"]
        self.assertEqual(self.report()[0]["river_delivery"],
                         {"present/missing/partial/over-ttl/older-gateway": 1})

    def test_mismatched_cycle_and_stale_frame(self):
        self.private["lastAttemptAt"] = self.ago(1)
        self.assertEqual(self.report()[0]["river_delivery"], {"unverified": 1})
        self.frame["mqttCollectionAt"] = self.ago(361)
        self.assertEqual(self.report(), [])

    def test_river_mismatched_clocks_never_borrow_field_ages(self):
        self.river["updatedAt"] = self.ago(240.001)
        for offset, label in ((59, "collector-ahead"), (61, "collector-behind"),
                              (-1, "unverified")):
            self.private["lastAttemptAt"] = self.ago(offset)
            report, = self.report()
            self.assertEqual(report["river_clocks"], {label + "/missing/expired": 1})
            self.assertEqual(report["river_pair_age"], {"unverified": 1})
            self.assertEqual(report["river_delivery"], {"unverified": 1})
        del self.frame["devices"]["solovky:r2"]
        self.assertEqual(self.report()[0]["river_clocks"], {"unverified/missing/absent": 1})

    def test_dp3_contact_gap_uses_completed_utc_minutes_across_midnight(self):
        self.now = self.now.replace(hour=0, minute=3, second=42)
        self.frame["mqttCollectionAt"] = self.ago(0)
        self.frame["devices"]["dacha:dp3"] = dict(self.river, updatedAt=self.ago(0),
                                                   supplyMode="0", inputW=0, outputW=24)
        loc = {"lastAt": round(self.now.timestamp() * 1000),
               "days": {"2026-12-17": "1"*1433 + "0"*7, "2026-12-18": "000" + "1"*1437},
               "coverage": {"2026-12-17": "1"*1440, "2026-12-18": "111" + "0"*1437}}
        self.frame["actual"] = {"locations": {"dacha": loc}}
        paths = {}
        for _ in range(2):
            record_paths(paths, self.frame, {}, self.now)
        self.assertEqual(cycle_diagnostics(paths)["dp3_supply"],
                         {"ambiguous-low-load/current/contact-gap-10m": 1})
        loc["coverage"]["2026-12-17"] = "1"*1433 + "0" + "1"*6
        self.assertEqual(self.report()[0]["dp3_supply"],
                         {"ambiguous-low-load/current/no-continuous-gap": 1})
        del loc["days"]["2026-12-17"]
        self.assertEqual(self.report()[0]["dp3_supply"], {"ambiguous-low-load/current/unverified": 1})

    def test_idle_lag_counts_only_matching_history_and_independent_cycles(self):
        row = self.frame["devices"]["dacha:dp3"] = dict(self.river, supplyMode="1", inputW=0, outputW=0)
        loc = {}
        self.frame["actual"] = {"locations":{"dacha":loc}}
        for gap, group in [(30,"0-30s"), (30.001,"over30-70s"), (70,"over30-70s"), (70.001,"outside")]:
            row["updatedAt"]=self.ago(60+gap)
            loc["lastAt"]=round(datetime.fromisoformat(row["updatedAt"]).timestamp()*1000)
            paths={}
            for _ in range(2):
                record_paths(paths,self.frame,self.private,self.now)
            self.assertEqual(cycle_diagnostics(paths)["dp3_idle"],{group+"/supplied":1})
        row["supplyMode"]="0"
        self.assertEqual(self.report()[0]["dp3_idle"],{"outside/unknown":1})
        loc["lastAt"]-=1
        self.assertEqual(self.report()[0]["dp3_idle"],{})
        loc["lastAt"]+=1
        self.frame["actual"]["generatorSince"]=loc["lastAt"]
        self.assertEqual(self.report()[0]["dp3_idle"],{})

    def test_dp3_supply_uses_gateway_decision_and_matching_cursor_only(self):
        row = self.frame["devices"]["dacha:dp3"] = dict(self.river, supplyMode="0", inputW=0, outputW=0)
        at = round((self.now - timedelta(seconds=180)).timestamp()*1000)
        loc = {"lastAt": at - 1}
        self.frame["actual"] = {"locations": {"dacha": loc}}
        self.assertEqual(self.report()[0]["dp3_supply"], {"ambiguous-idle/history-behind": 1})
        row["supplyMode"] = "2"
        loc["lastAt"] = at + 1
        self.assertEqual(self.report()[0]["dp3_supply"], {"classified/older-sample": 1})
        self.frame["actual"]["generatorSince"] = at
        self.assertEqual(self.report()[0]["dp3_supply"], {"generator": 1})
        for change, label in ((dict(retained=True), "retained"), (dict(updatedAt=self.ago(241)), "missing"),
                              (dict(source="official-api", updatedAt=self.ago(1)), "fallback")):
            self.frame["devices"]["dacha:dp3"] = dict(row, **change)
            self.assertEqual(self.report()[0]["dp3_supply"], {label: 1})

    def test_untrusted_metadata_cannot_supply_log_labels(self):
        self.packet.update(missing=[{}], cachedUpdatedAt="invalid")
        self.assertEqual(self.report()[0]["river_delivery"],
                         {"present/available/unreported/within-ttl/unverified": 1})
        self.packet.update(missing=[], cachedUpdatedAt=self.ago(181))
        self.assertEqual(self.report()[0]["river_delivery"],
                         {"present/available/both/within-ttl/newer-gateway": 1})

    def test_history_failure_and_missing_match_are_not_power_stuck(self):
        paths = {}
        for n, reason in enumerate(("power-stuck", "history-unavailable", "no-matching-sample", "sensitive")):
            self.po["poEvidenceReason"] = reason
            self.frame["mqttCollectionAt"] = self.ago(n)
            record_paths(paths, self.frame, {}, self.now)
        summary = cycle_diagnostics(paths)
        self.assertEqual(summary["po_unknown"], 4)
        self.assertEqual(summary["po_stuck_pct_of_unknown"], 25)
        self.assertEqual(summary["po_unknown_by_soc"], {
            "power-stuck/missing": 1, "history-unavailable/missing": 1,
            "no-matching-sample/missing": 1, "other-unknown/missing": 1})
        self.assertNotIn("sensitive", str(summary))

    def test_gap_report_rejects_unknown_labels_and_impossible_totals(self):
        from history_quality import dp3_contact_gaps
        counts = dict(classified=1, idle=2, partial=0, mixed=0, other=0, untagged=3, low_load=4)
        self.assertEqual(dp3_contact_gaps({"dp3ContactGaps24h": counts}),
                         dict(counts, minutes=10, tagged_minutes=7))
        for invalid in (None, {}, dict(counts, low_load=3), dict(counts, idle=True),
                        dict(counts, partial=1440), dict(counts, raw=1), dict(counts, idle=-1)):
            self.assertIsNone(dp3_contact_gaps({"dp3ContactGaps24h": invalid}))

    def test_short_transition_log_validates_categories_and_durations(self):
        from history_quality import dp3_short_transitions, dp3_short_same_state
        data = {k: dict(gaps=0, minutes=0) for k in
                ("edge_pair", "extra_classified", "idle", "partial", "low_load", "mixed", "other", "unresolved")}
        data["edge_pair"] = dict(gaps=2, minutes=6)
        frame = {"dp3ShortTransitions24h": data}
        self.assertEqual(dp3_short_transitions(frame), data)
        self.assertEqual(dp3_short_same_state({"dp3ShortSameState24h": data}), data)
        self.assertIsNone(dp3_short_same_state(frame))
        directed = dict(data, consistent=dict(gaps=1, minutes=4), opposite=dict(gaps=0, minutes=0))
        self.assertEqual(dp3_short_same_state({"dp3ShortSameState24h": directed}), directed)
        self.assertIsNone(dp3_short_transitions({"dp3ShortTransitions24h": directed}))
        self.assertIsNone(dp3_short_same_state({"dp3ShortSameState24h": dict(directed, raw=1)}))
        for bad in (None, {}, dict(data, private=1), dict(data, idle=True),
                    dict(data, idle=dict(gaps=True, minutes=1)), dict(data, idle=dict(gaps=1, minutes=10)),
                    dict(data, idle=dict(gaps=1, minutes=2)), dict(data, idle=dict(gaps=0, minutes=-1)),
                    dict(data, idle=dict(gaps=180, minutes=1350)), dict(data, idle=dict(gaps=1, minutes=3, raw=1))):
            self.assertIsNone(dp3_short_transitions({"dp3ShortTransitions24h": bad}))

    def test_interval_log_rejects_sparse_or_unexpected_fields(self):
        from history_quality import delta2_intervals
        valid = dict(upTo120=6, upTo240=3, over240=1)
        self.assertEqual(delta2_intervals({"delta2Intervals": valid}), dict(valid, intervals=10))
        for bad in (None, {}, dict(valid, raw=1), dict(valid, over240=True),
                    dict(valid, upTo120=-1), dict(valid, upTo120=5), dict(valid, upTo120=10**9)):
            self.assertIsNone(delta2_intervals({"delta2Intervals": bad}))
