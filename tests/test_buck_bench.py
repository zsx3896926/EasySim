import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from engine.buck_bench import build_report, comparison, digest, scope_droop
from engine.jlceda_parser import ingest_jlceda_path

FIXTURE = Path(__file__).resolve().parents[1] / "samples" / "EasySim-Synthetic-Buck.epro2"


class BuckBenchTests(unittest.TestCase):
    def test_native_fixture_produces_no_claim_of_hardware_measurement(self):
        p = ingest_jlceda_path(FIXTURE)
        report = build_report(p, netlist=p["spiceNetlist"], regulator="U1", load_element="RLOAD", ambient=25.0,
                              board_sha=digest(FIXTURE.read_bytes()))
        self.assertEqual(report["rail"], "VOUT")
        self.assertEqual(report["location"]["sheetIndex"], 0)
        for row in report["rows"]:
            self.assertIsNotNone(row["simulated"])
            self.assertEqual(row["status"], "awaitingMeasurement")
            self.assertIsNone(row["measured"])
        self.assertFalse(report["hardwareSignoff"])

    def test_scope_comparison_uses_pre_edge_average_and_post_edge_minimum(self):
        # Synthetic data exercises the reader; it is not part of the measurement corpus.
        with tempfile.TemporaryDirectory() as root:
            trace = Path(root) / "scope.csv"
            trace.write_text("time_us,vout_v\n" + "\n".join(f"{t},{4.94 if t == 12 else 5.0}" for t in range(-60, 346)), encoding="ascii")
            self.assertAlmostEqual(scope_droop(trace), 60.0)
            trace.write_text("time_us,vout_v\n-60,5\n10,4.94\n345,5\n", encoding="ascii")
            with self.assertRaisesRegex(ValueError, "intervals"):
                scope_droop(trace)
        self.assertEqual(comparison(60, 65, 15, ["lowA"])["status"], "notComparable")
        self.assertEqual(comparison(60, 65, 15, [])["status"], "withinTolerance")
        self.assertEqual(comparison(60, 85, 15, [])["status"], "outsideTolerance")

    @patch("engine.buck_bench.dispatch_rpc")
    def test_manifest_checks_hash_and_conditions(self, rpc):
        project = {"name": "Test double, not hardware"}
        rpc.side_effect = lambda req: ({"loadStep":{}} if req["action"] != "full_run" else {
            "powerTree": {"edges": [{"des":"U1", "topology":"BUCK", "fromRail":"VIN", "toRail":"VOUT"}]},
            "pcbPhysics":{"thermal":{}}, "spice":{"tempC":25, "op":{"converged":True,
                "nodes":{"VIN":12,"VOUT":5},"componentCurrentA":{"RLOAD":1}}},
        })
        args = {"netlist":"* test double", "regulator":"U1", "load_element":"RLOAD", "ambient":25, "board_sha":"hash-a"}
        record = {"schemaVersion":1,"boardSha256":"other-hash", "netlistSha256":digest(args["netlist"].encode()),
                  "regulator":"U1", "boardUnit":"test-double", "recordedAt":"2026-12-03T10:00:00+08:00", "measurements":{}}
        with tempfile.TemporaryDirectory() as root:
            spec = Path(root) / "measurements.json"
            spec.write_text(json.dumps(record), encoding="ascii")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                build_report(project, **args, measurement_path=spec)
            record["boardSha256"] = "hash-a"
            reading = {"value":5.02, "instrument":"test double", "location":"VOUT pad", "artifact":"record.txt",
                       "conditions":{"vinV":12,"ambientC":25,"loadA":2}}
            (Path(root) / "record.txt").write_text("Synthetic test fixture only", encoding="ascii")
            record["measurements"]["voutV"] = reading
            spec.write_text(json.dumps(record), encoding="ascii")
            result = build_report(project, **args, measurement_path=spec)["rows"][0]
            self.assertEqual(result["status"], "notComparable")
            self.assertEqual(result["mismatches"], ["loadA"])
            reading["conditions"]["loadA"] = 1
            spec.write_text(json.dumps(record), encoding="ascii")
            result = build_report(project, **args, measurement_path=spec)["rows"][0]
            self.assertEqual(result["status"], "withinTolerance")
            self.assertAlmostEqual(result["error"], 0.02)
