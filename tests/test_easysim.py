#!/usr/bin/env python3
"""
EasySim Automated Physics, JLCEDA Native Parser & Gateway Readiness Test Suite.
Verifies analytical SPICE accuracy, thermal/PDN conservation, JLC stackup impedance, and .epro2 ingestion.
"""
from __future__ import annotations

import math
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from engine.cli import dispatch_rpc, run_doctor
from engine.jlc_si import solve_jlc_signal_integrity
from engine.jlceda_parser import ingest_jlceda_path
from engine.pcb_physics import solve_pcb_thermal_and_pdn
from engine.presets import ensure_sample_epro2_bundle, get_builtin_projects
from engine.spice_solver import run_spice_bundle


class EasySimEngineTests(unittest.TestCase):
    def test_01_rc_lowpass_analytical_accuracy(self):
        """Verifies MNA DC + AC -3dB cutoff frequency against exact analytical fc = 1/(2*pi*R*C)."""
        # R = 1k, C = 100nF -> fc = 1591.55 Hz
        netlist = """* Analytical RC Low-Pass Check
V1 VIN 0 DC 5.0 AC 1 PULSE(0 5 0 1n 1n 5m 10m)
R1 VIN VOUT 1k TOL=0.01
C1 VOUT 0 100n TOL=0.05
.TRAN 5u 1m
.AC DEC 50 10 100k
"""
        res = run_spice_bundle(netlist, analyses=["OP", "TRAN", "AC", "MC"], probe_signal="V(VOUT)", mc_runs=20)
        self.assertAlmostEqual(res["op"]["nodes"]["VOUT"], 5.0, places=3)
        fc_expected = 1.0 / (2.0 * math.pi * 1000.0 * 100e-9)
        fc_measured = res["ac"]["metrics"]["V(VOUT)"]["bw3dbHz"]
        self.assertLess(abs(fc_measured - fc_expected) / fc_expected, 0.025)
        self.assertEqual(res["monteCarlo"]["runs"], 20)

    def test_02_nonlinear_shockley_diode_and_ldo_thermal_alert(self):
        """Verifies nonlinear Shockley diode drop + AMS1117 12V->3.3V overheat detection."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        full = dispatch_rpc({"action": "full_run", "project": ldo})
        op = full["spice"]["op"]["nodes"]
        self.assertAlmostEqual(op["VIN"], 12.0, places=2)
        self.assertTrue(11.3 < op["VIN_PROT"] < 11.9)
        self.assertTrue(3.22 < op["VDD_3V3"] < 3.35)
        self.assertGreater(full["pcbPhysics"]["thermal"]["maxJunctionC"], 110.0)

    def test_03_buck_closed_loop_regulation(self):
        """Verifies TPS54302 12V->5V synchronous Buck closed-loop regulation & healthy thermal margin."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        full = dispatch_rpc({"action": "full_run", "project": buck})
        vout = full["spice"]["op"]["nodes"]["VOUT"]
        self.assertTrue(4.85 <= vout <= 5.12, f"Unexpected Buck VOUT={vout}")
        self.assertLess(full["pcbPhysics"]["thermal"]["maxJunctionC"], 85.0)

    def test_04_jlc_stackup_impedance_and_eye(self):
        """Verifies JLC04161H-7628 vs JLC04161H-3313 impedance physics & eye diagram generation."""
        si_7628 = solve_jlc_signal_integrity(stackup_id="JLC04161H-7628", mode="DIFF_MICROSTRIP", trace_w_mm=0.26, trace_gap_mm=0.15)
        si_3313 = solve_jlc_signal_integrity(stackup_id="JLC04161H-3313", mode="DIFF_MICROSTRIP", trace_w_mm=0.15, trace_gap_mm=0.15)
        self.assertTrue(75.0 <= si_7628["results"]["zDiffOhm"] <= 115.0)
        self.assertTrue(75.0 <= si_3313["results"]["zDiffOhm"] <= 110.0)
        self.assertGreater(len(si_7628["eye"]["traces"]), 10)

    def test_05_native_epro2_zero_gui_ingestion(self):
        """Verifies native .epro2 archive ingestion (SYMBOL + SCH_PAGE + FOOTPRINT + PCB + SPICE synthesis)."""
        sample_epro2 = ensure_sample_epro2_bundle(REPO_ROOT / "samples")
        proj = ingest_jlceda_path(sample_epro2)
        self.assertEqual(len(proj["sheets"]), 1)
        self.assertGreaterEqual(len(proj["bom"]), 2)
        sim = run_spice_bundle(proj["spiceNetlist"], analyses=["OP", "TRAN", "AC"])
        self.assertTrue(sim["op"]["converged"])

    def test_06_no_middle_dot_rule_compliance(self):
        """Ensures zero middle-dot characters exist across source files."""
        bad_files = []
        for folder in ("engine", "server", "src"):
            for fp in (REPO_ROOT / folder).rglob("*"):
                if fp.is_file() and fp.suffix in (".py", ".mjs", ".js", ".jsx", ".css"):
                    txt = fp.read_text(encoding="utf-8")
                    if "\u00b7" in txt:
                        bad_files.append(str(fp))
        self.assertEqual(bad_files, [], f"Middle dot found in: {bad_files}")

    def test_07_doctor_and_gateway_env(self):
        doc = run_doctor()
        self.assertTrue(doc["ok"])
        self.assertEqual(doc["jlcGateway"]["endpoint"], "https://claude.jlcops.com/openai/v1/chat/completions")


if __name__ == "__main__":
    unittest.main()
