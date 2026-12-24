"""Offline regression tests for the telemetry audit."""
import unittest
from datetime import datetime
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from audit_telemetry_health import history_quality, river_power_origin, solovky_observation, solovky_summary


class CollectorPathTests(unittest.TestCase):
    def test_unknown_supply_is_independent_of_charge_and_operation(self):
        from audit_telemetry_health import cycle_diagnostics, record_paths
        paths = {}
        for n, changes in enumerate((
            {"socPercent": 53},
            {},
            {"poEvidenceReason": "power", "operation": "holding"},
            {"supplyMode": "1", "poEvidenceReason": "soc-full"},
            {"retained": True},
            {"updatedAt": "2026-12-17T05:59:59Z"},
            {"batteryW": None, "socPercent": 53},
            {"supplyMode": None},
        )):
            stamp = f"2026-12-17T06:0{n}:00Z"
            row = {"source": "private-mqtt", "updatedAt": stamp, "batteryW": -1234,
                   "supplyMode": "0", "poEvidenceReason": "power-stuck", **changes}
            frame = {"mqttCollectionAt": stamp, "devices": {"home:po": row}}
            for _ in range(2):
                record_paths(paths, frame, {}, datetime.fromisoformat(stamp))
        report = cycle_diagnostics(paths)
        self.assertEqual(report["cycles"], 8)
        self.assertEqual(report["po_modes"], {"known": 1, "power-stuck": 2, "other-unknown": 1,
                                             "unavailable": 2, "no-power-fields": 1, "unclassified": 1})
        self.assertEqual(report["po_unknown"], 3)
        self.assertEqual(report["po_stuck_pct_of_unknown"], 66.67)
        self.assertEqual(report["po_unknown_by_soc"], {
            "power-stuck/direct": 1, "power-stuck/missing": 1, "other-unknown/missing": 1})
        self.assertNotIn("1234", str(report))
        self.assertNotIn(stamp, str(report))
        self.assertIsNone(cycle_diagnostics({})["po_stuck_pct_of_unknown"])

    def test_river_field_age_is_paired_and_never_rounded_into_freshness(self):
        from audit_telemetry_health import cycle_diagnostics, record_paths
        paths = {}
        for n, (oldest, changes) in enumerate((
            (240, {"updatedAt": "2026-12-17T05:55:59.999Z"}),
            (240.001, {}),
            (1, {"outputW": None}),
            (120, {"retained": True}),
        )):
            stamp = f"2026-12-17T06:0{n}:00Z"
            row = {"source": "private-mqtt", "updatedAt": stamp, "inputW": 0, "outputW": 0, **changes}
            frame = {"mqttCollectionAt": stamp, "devices": {"solovky:r2": row}}
            collector = {"lastAttemptAt": stamp, "fieldCacheStatus": {
                "solovky:r2": {"inputW": 0, "outputW": oldest}}}
            for private in ({}, collector, {}):
                record_paths(paths, frame, private, datetime.fromisoformat(stamp))
        self.assertEqual(cycle_diagnostics(paths)["river_pair_age"], {
            "present/missing/over120-240s/expired": 1, "expired/available/expired/fresh": 1,
            "present/missing/0-120s/partial": 1, "present/retained/0-120s/fresh": 1})

    def test_separate_charge_and_unmatched_collector(self):
        from audit_telemetry_health import cycle_diagnostics, record_paths
        stamp = "2026-12-17T06:00:00Z"
        sample = {"updatedAt": stamp, "source": "private-mqtt"}
        frame = {"mqttCollectionAt": stamp, "cachedPowerOcean": {**sample, "socPercent": 60},
                 "devices": {"home:po": {**sample, "inputW": 0, "supplyMode": "0",
                                         "poEvidenceReason": "power-stuck"}}}
        paths = {}
        record_paths(paths, frame, {"lastAttemptAt": "other"}, datetime.fromisoformat(stamp))
        report = cycle_diagnostics(paths)
        self.assertEqual(report["river_pair_age"], {"unverified": 1})
        self.assertEqual(report["po_unknown_by_soc"], {"power-stuck/separate": 1})

    def test_powerocean_power_survives_missing_charge_and_cycle_skew(self):
        from audit_telemetry_health import path_counts, record_paths
        stamp = "2026-12-17T06:00:00+00:00"
        now = datetime.fromisoformat(stamp)
        row = {"source": "private-mqtt", "updatedAt": stamp,
               "operation": "discharging", "batteryW": -15}
        frame = {"mqttCollectionAt": stamp, "devices": {"home:po": row}}
        collector = {"lastAttemptAt": stamp, "fieldCacheStatus": {"home:po": {"batteryW": 0}}}
        paths = {}
        record_paths(paths, frame, collector, now)
        record_paths(paths, frame, {}, now)
        self.assertEqual(path_counts(paths)["po_watts"], {"present/available": 1})
        self.assertEqual(path_counts(paths)["po_soc"], {"unreported/missing": 1})
        record_paths(paths, {**frame, "devices": {}}, collector, now)
        self.assertEqual(path_counts(paths)["po_watts"], {"present/missing": 1})


class HistoryQualityTests(unittest.TestCase):
    def test_gap_boundaries_split_contact_without_imputing_supply(self):
        from audit_telemetry_health import gap_summary
        series = "00400100503020"
        result = gap_summary(series, "10110101111111")["gap_boundaries"]
        self.assertEqual(result["same_state"], {"minutes": 2, "with_contact": 1})
        self.assertEqual(result["between_changes"], {"minutes": 2, "with_contact": 1})
        self.assertEqual(result["unresolved"], {"minutes": 5, "with_contact": 4})

    def test_utc_split_agrees_with_independent_restore(self):
        from restore_snapshot import gap_summary
        days = {"2026-12-11": "1"*1439+"0", "2026-12-12": "05"+"0"*1438}
        captured = datetime.fromisoformat("2026-12-12T00:02:30+00:00")
        today = self.report(days)["today"]
        buckets = today["gap_boundaries"]
        self.assertEqual({k: v["minutes"] for k,v in buckets.items()}, gap_summary(days, captured))
        self.assertEqual(buckets["between_changes"]["minutes"], 2)
        self.assertEqual(sum(v["with_contact"] for v in buckets.values()), 0)

    def report(self, days, stamp="2026-12-12T00:02:30+00:00"):
        actual = {"locations": {"home": {"days": days}}}
        return history_quality(actual, datetime.fromisoformat(stamp))["home"]

    def test_utc_seam_and_unfinished_minute(self):
        today = self.report({"2026-12-11": "1"*1438+"00", "2026-12-12": "001"+"0"*1437})["today"]
        self.assertEqual(today["minutes"], 122)
        self.assertEqual(today["longest_gap"], 4)
        self.assertEqual(today["inferred"], 118)

    def test_contact_does_not_inflate_supply_or_count_pre_rollout_minutes(self):
        loc={"days":{"2026-12-12":"10"+"0"*1438},
             "coverage":{"2026-12-11":"0"*1438+"11","2026-12-12":"11"+"0"*1438}}
        report=history_quality({"locations":{"solovky":loc}},datetime.fromisoformat("2026-12-12T00:02:30+00:00"))
        r=report["solovky"]["today"]
        self.assertEqual((r["contact_minutes"],r["unknown_with_contact"],r["unknown_without_confirmed_contact"]),(4,3,118))
        self.assertEqual((r["inferred"],r["unknown"]),(1,121))

    def test_long_gap_crosses_utc_midnight_despite_contact_changes(self):
        loc = {"days": {"2026-12-11": "1"*1420 + "0"*20,
                        "2026-12-12": "0"*10 + "3" + "0"*1429},
               "coverage": {"2026-12-11": "0"*1430 + "1"*10,
                            "2026-12-12": "1"*1440}}
        actual = {"locations": {"solovky": loc}}
        result = history_quality(actual, datetime.fromisoformat("2026-12-12T00:40:59+00:00"))
        today = result["solovky"]["today"]
        self.assertEqual((today["gap_count"], today["longest_gap"]), (2, 30))
        self.assertEqual(today["gaps_30m_plus"], 1)
        self.assertEqual(today["minutes_in_gaps_30m_plus"], 30)
        self.assertEqual(today["contact_minutes_in_gaps_30m_plus"], 20)
        self.assertEqual((today["unknown"], today["excluded"]), (59, 1))

    def test_gap_count_resets_at_kyiv_midnight(self):
        report = self.report({}, "2026-12-11T22:00:30+00:00")
        self.assertEqual(report["yesterday"]["gap_count"], 1)
        self.assertEqual(report["yesterday"]["contact_minutes_in_gaps_30m_plus"], 0)
        self.assertEqual(report["today"]["gap_count"], 0)
        self.assertEqual(report["today"]["longest_gap"], 0)

    def test_dst_days(self):
        for date, length in (("03-30", 1380), ("10-26", 1500)):
            report = self.report({}, "2026-"+date+"T05:00:00+00:00")["yesterday"]
            self.assertEqual(report["missing_minutes"], length)
            self.assertEqual(report["longest_gap"], length)

    def test_invalid_is_unknown_and_exclusions_are_separate(self):
        today = self.report({"2026-12-11":"345"*480,"2026-12-12":"X"*1440})["today"]
        self.assertEqual((today["confirmed"], today["excluded"]), (80,40))
        self.assertEqual(today["invalid_minutes"], 2)
        self.assertEqual(today["unknown"], 2)

    def test_distinguish_ambiguous_power_from_missing_history(self):
        row = {"source":"private-mqtt", "fresh":True, "estimated":False}
        data = {"updatedAt":"2026-12-12T15:00:00.000Z"}
        stamp = int(datetime.fromisoformat(data["updatedAt"].replace("Z","+00:00")).timestamp()*1000)
        loc = {"lastAt":stamp}
        frame = {"devices":{"solovky:d2":data},"actual":{"locations":{"solovky":loc}}}
        for i,o,kind in [(0,0,"holding_unconfirmed"),(199,0,"decisive"),(200,0,"decisive"),
                         (75,100,"decisive"),(76,100,"decisive"),(98,100,"holding_unconfirmed"),(None,0,"partial")]:
            data.update(inputW=i,outputW=o)
            self.assertEqual(solovky_observation(frame,row),(stamp,kind,"current"))
        loc["lastAt"] += 1
        self.assertEqual(solovky_observation(frame,row)[2],"older_sample")
        loc["lastAt"] -= 2
        self.assertEqual(solovky_observation(frame,row)[2],"history_behind")

    def test_solovky_excludes_poll_clocks_and_ambiguous_reserve(self):
        row = {"source":"private-mqtt", "fresh":True, "estimated":False}
        data = {"updatedAt":"2026-12-13T12:00:00Z", "inputW":0, "outputW":0}
        frame = {"devices":{"solovky:d2":data}}
        for charge, expected in [(0,"reserve"), (6,"reserve"), (6.1,"holding_unconfirmed"), (100,"decisive")]:
            data["socPercent"] = charge
            self.assertEqual(solovky_observation(frame,row)[1], expected)
        data.update(socPercent=5, inputW=200)
        self.assertEqual(solovky_observation(frame,row)[1], "decisive")
        data.update(inputW=20001)
        self.assertEqual(solovky_observation(frame,row)[1], "partial")
        data.update(inputW=0, outputW=100, socOnly=True)
        self.assertEqual(solovky_observation(frame,row)[1], "partial")
        data.update(socOnly=False)
        self.assertEqual(solovky_observation(frame,row)[1], "decisive")
        row["source"] = "official-api"
        self.assertEqual(solovky_observation(frame,row), (None,"unavailable","unknown"))

    def test_deduplicate_and_count_only_strict_gaps(self):
        data = [(t,"decisive","current") for t in (0,0,240000,480001)]
        summary = solovky_summary(data+[(None,"unavailable","unknown")])
        self.assertEqual([summary[k] for k in ("distinct","repeats","unavailable","gaps_over_240s")],[3,1,1,1])
        self.assertEqual(summary["history"],{"current":3})

    def test_contact_runs_do_not_bridge_unknown_or_recorded_minutes(self):
        from audit_telemetry_health import gap_summary
        result = gap_summary("0"*61+"1"+"0"*29, "1"*30+"0"+"1"*60)
        self.assertEqual(result["longest_unknown_with_contact"], 30)
        self.assertEqual(result["contact_runs_30m_plus"], 2)
        self.assertEqual(result["gaps_30m_plus"], 1)
        self.assertEqual(gap_summary("", "")["longest_unknown_with_contact"], 0)

    def test_retained_delta_and_history_delay_are_separate(self):
        row = {"source":"private-mqtt", "fresh":True, "estimated":False}
        frame = {"devices":{"solovky:d2":{"retained":True, "inputW":200, "outputW":0}}}
        old = solovky_observation(frame, row)
        result = solovky_summary([old, (1,"mixed_flow","history_behind"),
                                  (1,"mixed_flow","current"), (1,"mixed_flow","current"),
                                  (2,"decisive","history_behind"), (2,"decisive","older_sample"),
                                  (None,"unavailable","unknown")])
        self.assertEqual(result["retained_probes"], 1)
        self.assertEqual(result["unavailable"], 1)
        self.assertEqual(result["distinct"], 2)
        self.assertEqual(result["history_caught_up"], 1)
        self.assertEqual(result["current_evidence"], {"mixed_flow":1})

    def test_midnight(self):
        self.assertEqual(self.report({}, "2026-12-11T22:00:00+00:00")["today"]["minutes"], 0)

    def test_retained_sample_is_not_a_new_packet(self):
        frame = {"mqttCollectionAt":"a","devices":{"solovky:r2":{"retained":True}}}
        private = {"lastAttemptAt":"a","river2":{"missing":[]}}
        row = {"fresh":True,"estimated":False,"missing":[],"source":"private-mqtt"}
        self.assertEqual(river_power_origin(frame,private,row),"retained")
        row["fresh"]=False
        self.assertEqual(river_power_origin(frame,private,row),"missing")


class EvidenceTests(unittest.TestCase):
    def sample(self, retained=False, missing=False, paired=True, offset=0, soc=240, cache=None):
        from audit_telemetry_health import cycle_evidence, summarize
        from datetime import timedelta
        now = datetime.fromisoformat("2026-12-13T03:00:00+00:00")
        def clock(seconds):
            return (now-timedelta(seconds=seconds)).isoformat()
        river = dict(inputW=0, outputW=0, updatedAt=clock(offset), retained=retained,
                     source="private-mqtt", socPercent=80)
        po = dict(updatedAt=clock(0), socUpdatedAt=clock(soc), socPercent=73, source="private-mqtt")
        frame = dict(mqttCollectionAt=clock(0), devices={"home:po":po, "solovky:r2":river})
        if missing:
            del river["inputW"]
        if cache is not None:
            frame["cachedPowerOcean"] = dict(updatedAt=clock(cache), socPercent=72, source="private-mqtt")
        private = dict(lastAttemptAt=clock(0 if paired else 10), river2={"missing":[]})
        result = summarize({},frame,private,now)
        result["river2_power_origin"] = river_power_origin(frame,private,result["stations"]["solovky:r2"])
        return cycle_evidence(frame,private,result,now)

    def test_repeated_clocks_and_equal_watts(self):
        from audit_telemetry_health import evidence_counts
        counts = evidence_counts({0:self.sample(),1:self.sample(),2:self.sample(offset=1)})
        self.assertEqual(counts["river2_distinct_paired"],2)
        self.assertEqual(counts["powerocean_distinct_soc"],1)
        self.assertNotIn("2026",str(counts))

    def test_collector_has_watts_while_gateway_missing_or_retained(self):
        from audit_telemetry_health import evidence_counts
        counts = evidence_counts({0:self.sample(missing=True),1:self.sample(retained=True),
                                  2:self.sample(paired=False),3:self.sample(offset=240.001)})
        self.assertEqual(counts["river2_collector_gateway"],
                         {"both/missing":2,"both/retained":1,"unverified/unverified":1})
        self.assertEqual(counts["river2_distinct_paired"],0)

    def test_soc_has_own_ttl_and_conflict_guard(self):
        self.assertEqual(self.sample(soc=240)[3],"direct")
        self.assertEqual(self.sample(soc=240.001)[3:4],("missing",))
        self.assertEqual(self.sample(soc=-1,cache=15)[3],"separate")
        self.assertEqual(self.sample(soc=10,cache=10)[3:],("conflict",None))


class CoverageTest(unittest.TestCase):
    def test_cycle_summary_separates_cached_expiry_from_absent_and_unverified(self):
        from audit_telemetry_health import cycle_paths
        observations={1:{"unverified","collector_and_gateway"},2:{"cached_or_partial","missing"},
                      3:{"missing"},4:{"retained"},5:{"unverified"}}
        self.assertEqual(cycle_paths(observations),dict(cycles=5,measured=1,cached=2,
                          missing=1,intermittent=1,unverified=1))


if __name__ == "__main__":
    unittest.main()

class CycleSelectionTests(unittest.TestCase):
    def test_new_collector_cannot_erase_pair_or_freeze_an_unrelated_soc(self):
        from audit_telemetry_health import select_cycle, cycle_totals
        now = datetime.fromisoformat("2026-12-14T12:00:00+00:00")
        stamp = now.isoformat()
        private = dict(lastAttemptAt=stamp, river2={"missing":[]})
        frame = dict(mqttCollectionAt=stamp, devices={
            "solovky:r2":dict(updatedAt=stamp),
            "home:po":dict(updatedAt=stamp,socPercent=50,source="private-mqtt")})
        cycles, selected = {}, {}
        for origin in ("collector_and_gateway","unverified","missing"):
            result = dict(status="ok",stations={"home:po":{"fresh":False}},river2_power_origin=origin)
            select_cycle(cycles,selected,frame,private,result,now)
            self.assertEqual(selected[stamp][1],"collector_and_gateway")
            self.assertEqual(cycle_totals(cycles)["powerocean_soc"],int(origin=="collector_and_gateway"))
            private = {}
            frame["devices"].pop("home:po",None)

    def test_independent_probes_overlap_and_private_failure_is_unverified(self):
        from audit_telemetry_health import probe
        from threading import Barrier
        from unittest.mock import patch
        gate=Barrier(3,timeout=3)
        def sample(worker,path):
            gate.wait()
            if worker=="nashe-svitlo-private":
                raise TimeoutError()
            return {"path":path}
        with patch("audit_telemetry_health.fetch",side_effect=sample) as request:
            self.assertEqual(probe(),({"path":"health"},{"path":"snapshot"},{}))
            self.assertEqual(request.call_count,3)


class RouterDeliveryTests(unittest.TestCase):
    def test_pairs_only_same_cycle_and_retained_ttl(self):
        from audit_telemetry_health import router_delivery
        from datetime import timedelta
        now = datetime.fromisoformat("2026-12-21T15:00:00+00:00")
        stamp = now.isoformat()
        row = dict(source="private-mqtt",updatedAt=stamp,socPercent=80.2)
        frame = dict(mqttCollectionAt=stamp,devices={"dacha:d2":row})
        collector = dict(lastAttemptAt=stamp,stationStatus={"dacha:d2":{"missing":["inputW","outputW"]}})
        self.assertEqual(router_delivery(frame,collector,now),"missing-pair/partial")
        row.update(inputW=0,outputW=0,retained=True)
        self.assertEqual(router_delivery(frame,collector,now),"missing-pair/retained")
        self.assertEqual(router_delivery(frame,collector,now+timedelta(seconds=241)),"missing-pair/missing")
        collector["lastAttemptAt"]="different"
        self.assertEqual(router_delivery(frame,collector,now),"unverified/retained")
