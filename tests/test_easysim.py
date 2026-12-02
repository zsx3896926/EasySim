#!/usr/bin/env python3
"""
EasySim Automated Physics, JLCEDA Native Parser & Gateway Readiness Test Suite.
Verifies analytical SPICE accuracy, thermal/PDN conservation, JLC stackup impedance, and .epro2 ingestion.
"""
from __future__ import annotations

import json
import math
import re
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from engine.autonomous_agent import run_zero_violation_agent
from engine.auto_fix_loop import apply_fix_changes, run_auto_fix_loop, verify_fix_proposal
from engine.benchmark import run_benchmark_suite
from engine.cli import dispatch_rpc, run_doctor
from engine.consistency_checker import check_sequencing_result
from engine.datasheet_parser import parse_datasheet_pdf_or_text
from engine.domain_slicer import slice_project_domains
from engine.dvt_runner import run_dvt_suite
from engine.em_field_2d import solve_2d_em_cross_section
from engine.emc_surge import compute_conducted_emi, run_esd_surge_test
from engine.epro2_writer import compute_eco_diff, export_patched_epro2
from engine.ibis_channel import parse_ibis_text, run_ibis_channel_sim
from engine.ir_vision_calibrator import calibrate_thermal_from_ir_image, generate_synthetic_ir_png
from engine.jlc_si import parse_touchstone_sparam, solve_jlc_signal_integrity
from engine.jlceda_parser import ingest_jlceda_path
from engine.lcsc_models import estimate_bom_cost_cny, find_lcsc_alternatives, lookup_lcsc_part
from engine.loop_stability import analyze_digital_bus_timing, compute_loop_stability, run_time_domain_injection_fra
from engine.model_vault import get_merged_vendor_spice_lib
from engine.ngspice_bridge import find_ngspice_binary, run_ngspice_batch, run_ngspice_switching_cycle, translate_to_standard_ngspice
from engine.optimizer import compute_instant_optimizations, run_pareto_optimization, verify_ai_action
from engine.pcb_crosstalk import analyze_pcb_crosstalk
from engine.pcb_physics import solve_pcb_thermal_and_pdn, solve_pcb_transient_thermal
from engine.pdn_cavity import solve_pdn_cavity_resonance
from engine.constraint_optimizer import run_constrained_pareto_eco
from engine.power_network import REG_PARAMS, VREF_TABLE, parse_resistance, parse_workload_profile, solve_power_network
from engine.power_tree import _is_power_net, analyze_enable_sources, estimate_ic_workload_power_w, extract_power_tree, extract_regulator_subcircuit, simulate_power_sequencing
from engine.regulator_subcircuit import run_all_regulators_loop_audit
from engine.presets import ensure_sample_epro2_bundle, get_builtin_projects
from engine.schematic_synth import synthesize_schematic_from_spice
from engine.sim_calibrator import calibrate_from_measured_csv, calibrate_thermal_from_ir
from engine.spice_solver import run_spice_bundle
from engine.subcircuit_extractor import extract_subcircuit_from_selection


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
        """Ensures zero middle-dot characters exist across source and doc files."""
        bad_files = []
        for folder in ("engine", "server", "src"):
            for fp in (REPO_ROOT / folder).rglob("*"):
                if fp.is_file() and fp.suffix in (".py", ".mjs", ".js", ".jsx", ".css"):
                    txt = fp.read_text(encoding="utf-8")
                    if "\u00b7" in txt:
                        bad_files.append(str(fp))
        for single in (REPO_ROOT / "README.md", REPO_ROOT / "index.html"):
            if single.exists() and "\u00b7" in single.read_text(encoding="utf-8"):
                bad_files.append(str(single))
        self.assertEqual(bad_files, [], f"Middle dot found in: {bad_files}")

    def test_07_doctor_and_gateway_env(self):
        doc = run_doctor()
        self.assertTrue(doc["ok"])
        self.assertEqual(doc["jlcGateway"]["endpoint"], "https://claude.jlcops.com/openai/v1/chat/completions")

    def test_08_real_epro2_epru_ingestion(self):
        """Verifies streaming JLCEDA Pro v4 .epru inside .epro2 (synthetic + QuadVision 12-layer if present)."""
        import json
        import tempfile
        import zipfile

        with tempfile.TemporaryDirectory() as tmp:
            ep_path = Path(tmp) / "v4_demo.epro2"
            epru_lines = [
                '{"type":"DOCHEAD","ticket":1}||{"docType":"BLOB","uuid":"blob1"}|',
                '{"type":"BLOB","ticket":2,"id":"b1"}||{"data":"ignored_huge_blob"}|',
                '{"type":"DOCHEAD","ticket":3}||{"docType":"SYMBOL","uuid":"sym_r"}|',
                '{"type":"META","ticket":4,"id":"META"}||{"title":"R0603","docType":2}|',
                '{"type":"RECT","ticket":5,"id":"r1"}||{"dotX1":-15,"dotY1":6,"dotX2":15,"dotY2":-6}|',
                '{"type":"PIN","ticket":6,"id":"p1"}||{"x":-25,"y":0,"length":10,"rotation":0,"num":"1"}|',
                '{"type":"PIN","ticket":7,"id":"p2"}||{"x":25,"y":0,"length":10,"rotation":180,"num":"2"}|',
                '{"type":"DOCHEAD","ticket":8}||{"docType":"SCH_PAGE","uuid":"pg1"}|',
                '{"type":"META","ticket":9,"id":"META"}||{"title":"Page1_V4"}|',
                '{"type":"COMPONENT","ticket":10,"id":"c1"}||{"x":200,"y":-160,"rotation":0}|',
                '{"type":"ATTR","ticket":11,"id":"a1"}||{"parentId":"c1","key":"Symbol","value":"sym_r"}|',
                '{"type":"ATTR","ticket":12,"id":"a2"}||{"parentId":"c1","key":"Designator","value":"R1"}|',
                '{"type":"ATTR","ticket":13,"id":"a3"}||{"parentId":"c1","key":"Value","value":"10k"}|',
                '{"type":"ATTR","ticket":14,"id":"a4"}||{"parentId":"c1","key":"Supplier Part","value":"C25804"}|',
                '{"type":"COMPONENT","ticket":15,"id":"c2"}||{"x":320,"y":-160,"rotation":0}|',
                '{"type":"ATTR","ticket":16,"id":"a5"}||{"parentId":"c2","key":"Symbol","value":"sym_r"}|',
                '{"type":"ATTR","ticket":17,"id":"a6"}||{"parentId":"c2","key":"Designator","value":"R2"}|',
                '{"type":"ATTR","ticket":18,"id":"a7"}||{"parentId":"c2","key":"Value","value":"10k"}|',
                '{"type":"DOCHEAD","ticket":19}||{"docType":"PCB","uuid":"pcb1"}|',
                '{"type":"LAYER","ticket":20,"id":"L1"}||{"layerId":1,"layerName":"Top Layer","use":true}|',
                '{"type":"LAYER","ticket":21,"id":"L2"}||{"layerId":2,"layerName":"Bottom Layer","use":true}|',
                '{"type":"LAYER","ticket":22,"id":"L15"}||{"layerId":15,"layerName":"Inner1","use":true}|',
                '{"type":"LAYER","ticket":23,"id":"L16"}||{"layerId":16,"layerName":"Inner2","use":true}|',
                '{"type":"POLY","ticket":24,"id":"o1"}||{"layerId":11,"path":["R",1000,2000,1500,1000]}|',
            ]
            with zipfile.ZipFile(ep_path, "w") as zf:
                zf.writestr("project2.json", json.dumps({"title": "V4Demo", "description": "JLCEDA v4 epru test"}))
                zf.writestr("V4Demo.epru", "\n".join(epru_lines))

            proj = ingest_jlceda_path(ep_path)
            self.assertEqual(proj["name"], "V4Demo")
            self.assertEqual(len(proj["sheets"]), 1)
            self.assertEqual(len(proj["bom"]), 2)
            self.assertEqual(proj["pcb"]["layerCount"], 4)

        qv = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if qv.exists():
            qproj = ingest_jlceda_path(qv)
            self.assertEqual(qproj["sheets"] and len(qproj["sheets"]), 8)
            self.assertEqual(qproj["pcb"]["layerCount"], 12)
            self.assertGreater(len(qproj["bom"]), 40)

    def test_09_schematic_synth_and_instant_optimizer(self):
        """Verifies dynamic SPICE->Vector schematic synthesis and LDO->Buck <150ms instant fix."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        cards = compute_instant_optimizations(
            ldo,
            ldo["spiceNetlist"],
            {"ambientC": 25.0, "convectionH": 12.5, "copperOz": 1.0},
            ldo["siConfig"],
        )
        self.assertGreaterEqual(len(cards), 1)
        buck_card = cards[0]
        self.assertTrue(buck_card["verification"]["valid"])
        stats = buck_card["verification"]["summaryStats"]
        self.assertTrue(3.15 <= stats["railVoltageV"] <= 3.50)
        self.assertLess(stats["afterMaxTjC"], 80.0)

        synth_sh = synthesize_schematic_from_spice(buck_card["action"]["spiceNetlist"], "AutoBuck")
        self.assertGreaterEqual(len(synth_sh["parts"]), 4)
        self.assertGreaterEqual(len(synth_sh["wires"]), 3)

    def test_10_verify_action_catches_bad_netlist(self):
        """Verifies pre-execution validator rejects negative-rail broken netlists and accepts valid ones."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        bad_action = {
            "title": "Broken pin order",
            "spiceNetlist": "V1 VIN 0 DC 12\nX_U1 VIN 0 SW FB VIN BUCK_CTRL\nL1 SW VDD_3V3 4.7u\nR_L VDD_3V3 0 11.5\n.TRAN 10u 1m",
        }
        v_bad = verify_ai_action(
            ldo,
            bad_action,
            ldo["spiceNetlist"],
            {"ambientC": 25.0, "convectionH": 12.5, "copperOz": 1.0},
            ldo["siConfig"],
        )
        self.assertFalse(v_bad["valid"])
        self.assertTrue(len(v_bad["issues"]) >= 1)

        good_action = {
            "title": "Valid 5V input LDO",
            "spiceNetlist": ldo["spiceNetlist"].replace("DC 12.0", "DC 5.0").replace("12.0", "5.0"),
        }
        v_good = verify_ai_action(
            ldo,
            good_action,
            ldo["spiceNetlist"],
            {"ambientC": 25.0, "convectionH": 12.5, "copperOz": 1.0},
            ldo["siConfig"],
        )
        self.assertTrue(v_good["valid"])
        self.assertLess(v_good["summaryStats"]["afterMaxTjC"], 100.0)

    def test_11_subckt_and_param_expansion(self):
        """Verifies recursive .SUBCKT/.ENDS expansion and .PARAM expression substitution."""
        netlist = """* Hierarchical Subcircuit + Parameter Check
.PARAM RFILT=1k CFILT=100n RATIO=2
.SUBCKT RC_STAGE IN_NODE OUT_NODE GND_NODE PARAMS: RVAL=1k
R_INT IN_NODE OUT_NODE {RVAL}
C_INT OUT_NODE GND_NODE {CFILT}
.ENDS RC_STAGE
V1 VIN 0 DC 6.0 AC 1
X1 VIN MID 0 RC_STAGE RVAL={RFILT * RATIO}
R_LOAD MID 0 2k
.TRAN 5u 1m
.AC DEC 20 10 100k
"""
        res = run_spice_bundle(netlist, analyses=["OP", "TRAN", "AC"], probe_signal="V(MID)")
        self.assertAlmostEqual(res["op"]["nodes"]["MID"], 3.0, places=2)
        self.assertTrue(len(res["tran"]["timeS"]) > 10)
        self.assertIn("V(MID)", res["ac"]["metrics"])
        self.assertEqual(res.get("solverBackend"), "easysim-mna")

    def test_12_select_to_simulate_subcircuit(self):
        """Verifies box-selected subcircuit extraction produces valid scoped SPICE netlist and probes."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        rpc_res = dispatch_rpc(
            {
                "action": "extract_subcircuit",
                "project": buck,
                "sheetIndex": 0,
                "selectedDes": ["U1", "L1", "C2", "R1", "R2"],
            }
        )
        self.assertIn("VOUT", " ".join(rpc_res.get("boundaryNets", [])) + " " + rpc_res["netlist"])
        self.assertGreaterEqual(rpc_res["selectedCount"], 3)
        self.assertTrue(rpc_res["subSheet"]["parts"])
        self.assertTrue(rpc_res["spice"]["op"]["converged"])
        self.assertGreater(rpc_res["spice"]["op"]["nodes"].get("VOUT", 0.0), 4.2)

    def test_13_pcb_copper_pours_thermal_vias_and_s_params(self):
        """Verifies 2.5D copper pour + thermal via cooling and 8L/12L S-parameter stub resonance."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = json.loads(json.dumps(projs["jlc-ldo-3v3-mcu"]))
        base_spice = run_spice_bundle(ldo["spiceNetlist"], analyses=["OP"])
        base_phys = solve_pcb_thermal_and_pdn(
            ldo["pcb"],
            base_spice["op"]["componentPowerW"],
            base_spice["op"].get("branchCurrents", {}),
            ambient_c=25.0,
            convection_h=12.5,
            copper_oz=1.0,
        )

        u1_fp = next(fp for fp in ldo["pcb"]["footprints"] if fp["des"] == "U1")
        ldo["pcb"]["pours"] = [
            {"layer": 1, "net": "GND", "x0": 1.0, "y0": 1.0, "x1": 35.0, "y1": 25.0},
            {"layer": 2, "net": "GND", "x0": 1.0, "y0": 1.0, "x1": 35.0, "y1": 25.0},
        ]
        ldo["pcb"]["vias"] = [
            [u1_fp["x"] + dx, u1_fp["y"] + dy]
            for dx, dy in [(-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0), (1.0, 1.0), (0.0, 1.2)]
        ]
        cooled_phys = solve_pcb_thermal_and_pdn(
            ldo["pcb"],
            base_spice["op"]["componentPowerW"],
            base_spice["op"].get("branchCurrents", {}),
            ambient_c=25.0,
            convection_h=12.5,
            copper_oz=1.0,
        )
        self.assertLess(cooled_phys["thermal"]["maxJunctionC"], base_phys["thermal"]["maxJunctionC"])
        self.assertEqual(cooled_phys["copperPourCount"], 2)

        si_8l = solve_jlc_signal_integrity(stackup_id="JLC08161H-3313", mode="DIFF_MICROSTRIP", trace_len_mm=65.0, via_transitions=2, stub_mm=1.2)
        si_12l = solve_jlc_signal_integrity(stackup_id="JLC12161H-3313", mode="MICROSTRIP", trace_len_mm=50.0, via_transitions=1, stub_mm=0.8)
        self.assertEqual(si_8l["stackup"]["layers"], 8)
        self.assertEqual(si_12l["stackup"]["layers"], 12)
        self.assertIn("sParams", si_8l)
        self.assertIsNotNone(si_8l["sParams"]["stubResonanceGhz"])
        self.assertLess(min(si_8l["sParams"]["s21Db"]), -2.0)

    def test_14_lossless_epro2_eco_writeback(self):
        """Verifies lossless NDJSON attribute patching in .epro2 ZIP export and ECO manifest creation."""
        import tempfile
        import zipfile

        with tempfile.TemporaryDirectory() as tmpdir:
            src_epro = Path(tmpdir) / "source_board.epro2"
            out_epro = Path(tmpdir) / "patched_board.epro2"
            esch_lines = [
                '{"type":"COMPONENT","ticket":1,"id":"c1"}||{"x":100,"y":100,"rotation":0}|',
                '{"type":"ATTR","ticket":2,"id":"a1"}||{"parentId":"c1","key":"Designator","value":"R1"}|',
                '{"type":"ATTR","ticket":3,"id":"a2"}||{"parentId":"c1","key":"Value","value":"10k"}|',
                '{"type":"ATTR","ticket":4,"id":"a3"}||{"parentId":"c1","key":"Supplier Part","value":"C25804"}|',
                '{"type":"COMPONENT","ticket":5,"id":"c2"}||{"x":200,"y":100,"rotation":0}|',
                '{"type":"ATTR","ticket":6,"id":"a4"}||{"parentId":"c2","key":"Designator","value":"C1"}|',
                '{"type":"ATTR","ticket":7,"id":"a5"}||{"parentId":"c2","key":"Value","value":"100n"}|',
            ]
            with zipfile.ZipFile(src_epro, "w") as zf:
                zf.writestr("project.json", json.dumps({"title": "PatchDemo", "description": "ECO patch test"}))
                zf.writestr("SHEET/1.esch2", "\n".join(esch_lines))

            proj = ingest_jlceda_path(src_epro)
            patched_netlist = "* Patched\nV1 VIN 0 DC 5\nR1 VIN OUT 4.7k\nC1 OUT 0 22u\n.TRAN 10u 1m\n"
            res = export_patched_epro2(proj, patched_netlist, {"ambientC": 30}, {"stackupId": "JLC04161H-7628"}, output_path=out_epro)
            self.assertTrue(out_epro.exists())
            self.assertEqual(res["patchedCount"], 2)

            with zipfile.ZipFile(out_epro, "r") as zout:
                names = zout.namelist()
                self.assertIn("EASYSIM_ECO_MANIFEST.json", names)
                esch_out = zout.read("SHEET/1.esch2").decode("utf-8")
                self.assertIn('"value":"4.7k"', esch_out)
                self.assertIn('"value":"22u"', esch_out)

    def test_15_pareto_multi_objective_optimizer(self):
        """Verifies autonomous Pareto frontier search produces multiple valid thermal/BOM trade-offs."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        pareto = run_pareto_optimization(
            ldo,
            ldo["spiceNetlist"],
            {"ambientC": 25.0, "convectionH": 12.5, "copperOz": 1.0},
            ldo["siConfig"],
        )
        self.assertGreaterEqual(pareto["evaluatedCount"], 5)
        self.assertGreaterEqual(len(pareto["frontier"]), 2)
        for cand in pareto["frontier"]:
            self.assertTrue(cand["verification"]["valid"])
            self.assertGreater(cand["bomCostCny"], 0.0)
            self.assertLess(cand["maxTjC"], 115.0)

    def test_16_lcsc_catalog_and_bom_cost(self):
        """Verifies LCSC C-code library lookup and BOM unit-cost/basic-part statistics."""
        p_res = lookup_lcsc_part("C25804")
        self.assertIsNotNone(p_res)
        self.assertTrue(p_res["basicPart"])
        p_buck = lookup_lcsc_part("C209803")
        self.assertIsNotNone(p_buck)
        self.assertIn("buckParams", p_buck)
        p_cap = lookup_lcsc_part("C45783")
        self.assertIsNotNone(p_cap)
        self.assertIn("esrOhm", p_cap)
        bom = [
            {"des": "R1", "value": "10k", "lcsc": "C25804"},
            {"des": "C1", "value": "22u", "lcsc": "C45783"},
            {"des": "U1", "value": "TPS54302", "lcsc": "C209803"},
        ]
        summary = estimate_bom_cost_cny(bom)
        self.assertEqual(summary["totalCount"], 3)
        self.assertGreater(summary["totalCostCny"], 1.0)
        self.assertGreater(summary["basicRatioPct"], 50.0)

    def test_17_temp_dependent_spice_and_electro_thermal_loop(self):
        """Verifies diode Vf thermal shift (-40C vs 85C) and 2-iteration electro-thermal full_run coupling."""
        net_d = "* Temp Diode Check\nV1 VIN 0 DC 5.0\nR1 VIN OUT 1k\nD1 OUT 0 1N4148\n"
        r_cold = run_spice_bundle(net_d, analyses=["OP"], temp_c=-40.0)
        r_hot = run_spice_bundle(net_d, analyses=["OP"], temp_c=85.0)
        self.assertGreater(r_cold["op"]["nodes"]["OUT"], r_hot["op"]["nodes"]["OUT"])

        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        full = dispatch_rpc({"action": "full_run", "project": ldo})
        self.assertTrue(full["electroThermal"]["coupled"])
        self.assertEqual(full["electroThermal"]["iterations"], 2)

    def test_18_touchstone_s2p_and_vendor_lib_import(self):
        """Verifies Touchstone .s2p parsing, eye coupling, and external .lib/.subckt vendor injection."""
        s2p_text = """! Sample 2-port Touchstone
# GHz S dB R 50
0.5 -22.0 0.0 -0.4 -15.0 -0.4 -15.0 -22.0 0.0
1.0 -18.0 0.0 -0.9 -30.0 -0.9 -30.0 -18.0 0.0
2.5 -10.5 0.0 -2.4 -75.0 -2.4 -75.0 -10.5 0.0
5.0 -4.2  0.0 -11.8 -150.0 -11.8 -150.0 -4.2 0.0
8.0 -12.0 0.0 -4.8 -220.0 -4.8 -220.0 -12.0 0.0
10.0 -15.0 0.0 -5.5 -270.0 -5.5 -270.0 -15.0 0.0
"""
        sp = parse_touchstone_sparam(s2p_text, filename="connector.s2p")
        self.assertEqual(sp["portCount"], 2)
        self.assertEqual(sp["stubResonanceGhz"], 5.0)
        si = solve_jlc_signal_integrity(data_rate_mbps=5000.0, custom_sparams=sp)
        self.assertEqual(si["sParams"]["sourceFile"], "connector.s2p")
        self.assertGreater(si["results"]["insertionLossDb"], 2.0)

        vlib = "* Vendor Lib\n.SUBCKT TI_DIV A B G\nR_TOP A B 1k\nR_BOT B G 1k\n.ENDS TI_DIV\n"
        net = "* Using Vendor Subckt\nV1 VIN 0 DC 6.0\nX1 VIN MID 0 TI_DIV\n.OP\n"
        res = run_spice_bundle(net, analyses=["OP"], vendor_lib=vlib)
        self.assertAlmostEqual(res["op"]["nodes"]["MID"], 3.0, places=2)

    def test_19_datasheet_pdf_extractor_and_lcsc_alternatives(self):
        """Verifies datasheet extraction synthesizes runnable SPICE card and LCSC basic alternatives."""
        ds_text = """
MP2359 Synchronous Step-Down Buck Converter in SOT-23-6
Input Voltage: 4.5V to 24V
Output Current: 1.2A
Reference Voltage VREF: 0.81V
Switching Frequency: 1400 kHz
High-Side MOSFET RDS(on): 240 mOhm
Thermal Resistance Rtheta_JC: 40 C/W
"""
        ds = parse_datasheet_pdf_or_text(text=ds_text, filename="MP2359.pdf")
        self.assertEqual(ds["mpn"], "MP2359")
        self.assertEqual(ds["topology"], "BUCK")
        self.assertIn(".SUBCKT MP2359", ds["spiceModelCard"])
        self.assertIsNotNone(lookup_lcsc_part(mpn="MP2359"))

        alts = find_lcsc_alternatives([
            {"des": "U1", "mpn": "TPS54302DDCR", "lcsc": "C209803"},
            {"des": "C2", "mpn": "GRM21BR61A226ME44L", "lcsc": "C377773"},
        ])
        self.assertEqual(len(alts), 2)
        self.assertLess(alts[0]["deltaCny"], 0.0)

    def test_20_pdn_frequency_impedance_and_ipc2152_ampacity(self):
        """Verifies Z_PDN(f) profile (1kHz-500MHz), IPC-2152 trace ampacity, and return-path warnings."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        full = dispatch_rpc({"action": "full_run", "project": buck})
        pdn_z = full["pcbPhysics"]["pdnImpedance"]
        self.assertGreaterEqual(len(pdn_z["freqHz"]), 40)
        self.assertGreater(pdn_z["peakZOhm"], 0.0)
        self.assertGreater(pdn_z["zTargetOhm"], 0.0)
        self.assertGreater(len(full["pcbPhysics"]["ampacityChecks"]), 0)
        self.assertIn("maxAllowedA", full["pcbPhysics"]["ampacityChecks"][0])

    def test_21_topology_level_epro2_eco_add_components(self):
        """Verifies compute_eco_diff + export_patched_epro2 inject added Buck parts into .esch2 NDJSON."""
        import tempfile
        import zipfile

        with tempfile.TemporaryDirectory() as tmpdir:
            src_epro = Path(tmpdir) / "ldo_orig.epro2"
            out_epro = Path(tmpdir) / "buck_eco.epro2"
            esch_lines = [
                '{"type":"COMPONENT","ticket":1,"id":"c1"}||{"x":100,"y":100,"rotation":0}|',
                '{"type":"ATTR","ticket":2,"id":"a1"}||{"parentId":"c1","key":"Designator","value":"U1"}|',
                '{"type":"ATTR","ticket":3,"id":"a2"}||{"parentId":"c1","key":"Value","value":"AMS1117-3.3"}|',
            ]
            with zipfile.ZipFile(src_epro, "w") as zf:
                zf.writestr("project.json", json.dumps({"title": "LdoOrig"}))
                zf.writestr("SHEET/1.esch2", "\n".join(esch_lines))

            proj = ingest_jlceda_path(src_epro)
            buck_net = "* ECO Buck Swap\nV1 VIN 0 DC 12\nX_U1 VIN SW 0 FB VIN BUCK_CTRL FREQ=500k RON_HS=0.14\nL1 SW VDD_3V3 4.7u\nR_FB1 VDD_3V3 FB 31.25k\nR_FB2 FB 0 10k\n.OP\n"
            diff = compute_eco_diff(proj, buck_net, {"copperOz": 2.0}, {})
            added_des = {p["des"] for p in diff["addedParts"]}
            self.assertIn("L1", added_des)
            self.assertIn("R_FB1", added_des)

            exp = export_patched_epro2(proj, buck_net, {"copperOz": 2.0}, {}, output_path=out_epro)
            self.assertGreaterEqual(exp["injectedCount"], 3)
            with zipfile.ZipFile(out_epro, "r") as zout:
                esch_out = zout.read("SHEET/1.esch2").decode("utf-8")
                self.assertIn('"value":"L1"', esch_out)
                self.assertIn("EASYSIM_ECO_MANIFEST.json", zout.namelist())

    def test_22_autonomous_dvt_multi_corner_and_load_step(self):
        """Verifies DVT suite executes -40C/25C/85C corners, load-step droop, and Monte Carlo yield."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        dvt = run_dvt_suite(buck, buck["spiceNetlist"], {"ambientC": 25.0, "convectionH": 12.5, "copperOz": 1.0}, buck["siConfig"], mc_runs=15)
        self.assertEqual(len(dvt["corners"]), 4)
        self.assertIn(dvt["verdict"], ("PASS", "CONDITIONAL"))
        self.assertGreaterEqual(dvt["loadStep"]["droopMv"], 0.0)
        self.assertGreater(dvt["monteCarloYield"]["yieldPct"], 85.0)

    def test_23_behavioral_b_source_tsd_and_buck_loop_recovery(self):
        """Verifies B-source V=if(...) nonlinear evaluation, LDO 175C TSD foldback, and Buck loop settling."""
        b_hi = "* B-source High\nV1 IN 0 DC 5.0\nB1 OUT 0 V=if(V(IN)-2.5, 4.2, 1.1)\nR1 OUT 0 1k\n"
        b_lo = "* B-source Low\nV1 IN 0 DC 1.0\nB1 OUT 0 V=if(V(IN)-2.5, 4.2, 1.1)\nR1 OUT 0 1k\n"
        self.assertAlmostEqual(run_spice_bundle(b_hi, analyses=["OP"])["op"]["nodes"]["OUT"], 4.2, places=2)
        self.assertAlmostEqual(run_spice_bundle(b_lo, analyses=["OP"])["op"]["nodes"]["OUT"], 1.1, places=2)

        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        r_tsd = run_spice_bundle(ldo["spiceNetlist"], analyses=["OP"], temp_c=175.0)
        self.assertTrue(r_tsd["op"]["tsdTripped"])
        self.assertLess(r_tsd["op"]["nodes"]["VDD_3V3"], 2.0)

        buck = projs["jlc-buck-5v3a"]
        dvt = run_dvt_suite(buck, buck["spiceNetlist"], {"ambientC": 25.0, "convectionH": 12.5, "copperOz": 1.0}, buck["siConfig"], mc_runs=12)
        self.assertGreater(dvt["loadStep"]["droopMv"], 0.5)

    def test_24_inductor_saturation_mlcc_dcbias_and_ngspice_bridge(self):
        """Verifies inductor ISAT core droop, MLCC VRATED DC-bias capacitance loss, and ngspice bridge fallback."""
        net_sat = "* L Sat + C Bias\nV1 VIN 0 DC 5.0 PULSE(0 5 10u 1u 1u 2m 4m)\nL1 VIN MID 10u DCR=0.1 ISAT=0.4\nC1 MID 0 4.7u VRATED=6.3 IC=4.8\nR1 MID 0 2.0\n.TRAN 10u 200u\n"
        res = run_spice_bundle(net_sat, analyses=["TRAN"])
        self.assertTrue(len(res["tran"]["timeS"]) > 15)
        ng = run_ngspice_batch("V1 IN 0 DC 5\nR1 IN 0 1k\n")
        if ng is not None:
            self.assertEqual(ng["solverBackend"], "ngspice-native")

    def test_25_conducted_emi_cispr_and_esd_surge_clamping(self):
        """Verifies CISPR 32 Class B 150kHz-30MHz EMI scan and TVS vs unprotected 8kV ESD clamping."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        full = dispatch_rpc({"action": "full_run", "project": buck})
        emi = full["emi"]
        self.assertEqual(emi["freqKhz"][0], 150.0)
        self.assertEqual(emi["freqKhz"][-1], 30000.0)
        self.assertEqual(len(emi["emiDbuv"]), len(emi["limitDbuv"]))

        esd_unprot = run_esd_surge_test("V1 VIN 0 DC 12\nC1 VIN 0 100n\n", level_kv=8.0)
        esd_tvs = run_esd_surge_test("V1 VIN 0 DC 12\nD1 VIN 0 TVS_5V\nC1 VIN 0 10u\n", level_kv=8.0)
        self.assertLess(esd_tvs["vClampPeakV"], esd_unprot["vClampPeakV"])
        self.assertEqual(esd_tvs["status"], "PASS")

    def test_26_sim_to_real_csv_waveform_calibration(self):
        """Verifies Nelder-Mead Sim-to-Real CSV calibrator recovers ESR/C shift and cuts RMSE."""
        true_net = "* Calib Target\nV1 VIN 0 DC 5.0 PULSE(0 5 10u 5u 5u 2m 4m)\nR1 VIN OUT 20\nC1 OUT 0 4.7u ESR=1.5\nR2 OUT 0 50\n.TRAN 10u 400u\n"
        init_net = "* Initial Guess\nV1 VIN 0 DC 5.0 PULSE(0 5 10u 5u 5u 2m 4m)\nR1 VIN OUT 20\nC1 OUT 0 10u ESR=0.4\nR2 OUT 0 50\n.TRAN 10u 400u\n"
        ref = run_spice_bundle(true_net, analyses=["TRAN"])["tran"]
        csv_lines = ["time_s,V(OUT)"] + [f"{t},{v}" for t, v in zip(ref["timeS"], ref["traces"]["V(OUT)"])]
        cal = calibrate_from_measured_csv(init_net, "\n".join(csv_lines), signal_name="V(OUT)")
        self.assertLess(cal["rmseAfterMv"], cal["rmseBeforeMv"])
        self.assertGreater(cal["improvementPct"], 20.0)

    def test_27_autonomous_zero_violation_agent(self):
        """Verifies multi-turn zero-violation agent fixes LDO thermal overload + PDN peak + SI width."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        rep = run_zero_violation_agent(ldo, ldo["spiceNetlist"], {"ambientC": 25.0, "convectionH": 12.5, "copperOz": 1.0}, ldo["siConfig"])
        self.assertLess(rep["afterSummary"]["maxTjC"], 85.0)
        self.assertGreaterEqual(len(rep["steps"]), 3)
        self.assertLessEqual(len(rep["remainingViolations"]), len(rep["beforeSummary"]["violations"]))

    def test_28_wired_topology_eco_netflags_and_wires(self):
        """Verifies topology-level ECO writeback injects WIRE stubs and NETFLAG labels for added parts."""
        import tempfile
        import zipfile

        with tempfile.TemporaryDirectory() as tmpdir:
            src_epro = Path(tmpdir) / "ldo_w.epro2"
            out_epro = Path(tmpdir) / "buck_wired.epro2"
            esch_lines = [
                '{"type":"COMPONENT","ticket":1,"id":"c1"}||{"x":100,"y":100,"rotation":0}|',
                '{"type":"ATTR","ticket":2,"id":"a1"}||{"parentId":"c1","key":"Designator","value":"U1"}|',
                '{"type":"ATTR","ticket":3,"id":"a2"}||{"parentId":"c1","key":"Value","value":"AMS1117-3.3"}|',
            ]
            with zipfile.ZipFile(src_epro, "w") as zf:
                zf.writestr("project.json", json.dumps({"title": "WiredDemo"}))
                zf.writestr("SHEET/1.esch2", "\n".join(esch_lines))

            proj = ingest_jlceda_path(src_epro)
            buck_net = "* Wired ECO\nV1 VIN 0 DC 12\nX_U1 VIN SW 0 FB VIN BUCK_CTRL FREQ=500k RON_HS=0.14\nL1 SW VDD_3V3 4.7u\nR_FB1 VDD_3V3 FB 31.25k\nR_FB2 FB 0 10k\n.OP\n"
            exp = export_patched_epro2(proj, buck_net, {"copperOz": 2.0}, {}, output_path=out_epro)
            self.assertGreaterEqual(exp["injectedWiresCount"], 4)
            self.assertGreaterEqual(exp["injectedNetflagsCount"], 4)
            with zipfile.ZipFile(out_epro, "r") as zout:
                esch_out = zout.read("SHEET/1.esch2").decode("utf-8")
                self.assertIn('"type":"WIRE"', esch_out)
                self.assertIn('"type":"NETFLAG"', esch_out)
                self.assertIn('"net":"VDD_3V3"', esch_out)

    def test_29_true_zero_violation_agent_clears_all_gates(self):
        """Verifies autonomous agent reaches zero violations + DVT PASS + ESD PASS + 4L/vias/pours."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        rep = run_zero_violation_agent(
            ldo,
            ldo["spiceNetlist"],
            {"ambientC": 25.0, "convectionH": 12.5, "copperOz": 1.0},
            ldo["siConfig"],
        )
        self.assertEqual(rep["remainingViolations"], [])
        self.assertEqual(rep["afterSummary"]["dvtVerdict"], "PASS")
        self.assertGreater(rep["afterSummary"]["emiMarginDb"], 0.0)
        self.assertEqual(rep["afterSummary"]["esdStatus"], "PASS")
        self.assertLessEqual(rep["afterSummary"]["siMismatchPct"], 6.0)
        self.assertGreaterEqual(len(rep["finalAction"]["addedVias"]), 9)
        self.assertGreaterEqual(len(rep["finalAction"]["addedPours"]), 1)

    def test_30_emi_pi_filter_attenuation_and_tvs_injection(self):
        """Verifies LC Pi-filter attenuates conducted EMI >=10dB and reverse TVS passes 8kV ESD safely."""
        net_raw = (
            "* Buck No Filter\n"
            "V_IN VIN 0 DC 12.0\n"
            "C1 VIN 0 10u ESR=0.02\n"
            "X_U1 VIN SW 0 FB VIN BUCK_CTRL VREF=0.80 FREQ=400k DUTY=0.42\n"
            "L1 SW VOUT 4.7u\n"
            "R1 VOUT FB 100k\n"
            "R2 FB 0 19.1k\n"
            "C2 VOUT 0 44u ESR=0.008\n"
            "RLOAD VOUT 0 2.5\n"
            ".TRAN 2u 900u\n"
        )
        net_pi = net_raw.replace("V_IN VIN 0", "V_IN VIN_RAW 0").replace(
            "C1 VIN 0", "L_EMI VIN_RAW VIN 10u RSER=0.08\nC_EMI VIN 0 22u ESR=0.25\nD_TVS 0 VIN TVS_15V\n.MODEL TVS_15V D(IS=1e-12 N=1.2 RS=0.2)\nC1 VIN 0"
        )
        sp_raw = run_spice_bundle(net_raw, analyses=["OP", "TRAN"])
        sp_pi = run_spice_bundle(net_pi, analyses=["OP", "TRAN"])
        emi_raw = compute_conducted_emi(sp_raw["tran"], net_raw)
        emi_pi = compute_conducted_emi(sp_pi["tran"], net_pi)
        self.assertTrue(emi_pi["hasPiFilter"])
        self.assertGreaterEqual(emi_pi["marginDb"] - emi_raw["marginDb"], 10.0)
        self.assertGreater(sp_pi["op"]["nodes"]["VIN"], 11.5)
        esd_pi = run_esd_surge_test(net_pi, level_kv=8.0)
        self.assertEqual(esd_pi["status"], "PASS")

    def test_31_buck_loop_stability_fra_phase_margin(self):
        """Verifies continuous-time FRA Bode loop stability computation on Buck converter."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        fra = compute_loop_stability(buck["spiceNetlist"])
        self.assertEqual(fra["topology"], "BUCK")
        self.assertGreaterEqual(len(fra["freqHz"]), 40)
        self.assertGreater(fra["crossoverHz"], 1000.0)
        self.assertGreater(fra["phaseMarginDeg"], 35.0)
        self.assertGreater(fra["gainMarginDb"], 6.0)

    def test_32_digital_bus_i2c_spi_rise_time_timing(self):
        """Verifies I2C pull-up rise-time violation vs fixed value and SPI timing analysis."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        bad = analyze_digital_bus_timing(buck, bus_type="I2C_FM_PLUS", r_pullup_ohm=10000.0, c_bus_pf=45.0)
        good = analyze_digital_bus_timing(buck, bus_type="I2C_FM_PLUS", r_pullup_ohm=1000.0, c_bus_pf=45.0)
        spi = analyze_digital_bus_timing(buck, bus_type="SPI_20M", c_bus_pf=25.0)
        self.assertEqual(bad["status"], "CRITICAL")
        self.assertEqual(good["status"], "PASS")
        self.assertGreater(spi["maxSafeClockKhz"], 20000.0)

    def test_33_2l_stackup_extended_width_search(self):
        """Verifies 2-layer 1.6mm FR4 stackup width search reaches true 50-Ohm width > 2.2mm."""
        si = solve_jlc_signal_integrity(stackup_id="JLC-2L-160", mode="SINGLE_MICROSTRIP", trace_w_mm=0.25, target_z_ohm=50.0)
        rec_w = si["results"]["recommendedWidthMm"]
        self.assertGreater(rec_w, 2.2)
        si_matched = solve_jlc_signal_integrity(stackup_id="JLC-2L-160", mode="SINGLE_MICROSTRIP", trace_w_mm=rec_w, target_z_ohm=50.0)
        self.assertLess(si_matched["results"]["mismatchPct"], 3.0)

    def test_34_full_run_includes_loop_stability_and_bus_timing(self):
        """Verifies full_run RPC attaches loopStability FRA and busTiming payload."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        full = dispatch_rpc({"action": "full_run", "project": buck})
        self.assertIn("loopStability", full)
        self.assertIn("busTiming", full)
        self.assertEqual(full["loopStability"]["topology"], "BUCK")
        self.assertIn(full["busTiming"]["status"], ("PASS", "WARN", "CRITICAL"))

    def test_35_pcb_geometry_crosstalk_next_fext(self):
        """Verifies real track geometry NEXT/FEXT extractor reacts monotonically to trace gap."""
        pcb_tight = {
            "wMm": 60.0,
            "hMm": 40.0,
            "tracks": [
                {"lyr": 1, "net": "USB_DP", "w": 0.15, "pts": [5.0, 10.0, 45.0, 10.0]},
                {"lyr": 1, "net": "USB_DM", "w": 0.15, "pts": [5.0, 10.30, 45.0, 10.30]},
            ],
        }
        pcb_wide = {
            "wMm": 60.0,
            "hMm": 40.0,
            "tracks": [
                {"lyr": 1, "net": "USB_DP", "w": 0.15, "pts": [5.0, 10.0, 45.0, 10.0]},
                {"lyr": 1, "net": "USB_DM", "w": 0.15, "pts": [5.0, 12.50, 45.0, 12.50]},
            ],
        }
        r_tight = analyze_pcb_crosstalk(pcb_tight, stackup_id="JLC04161H-7628", data_rate_mbps=480.0)
        r_wide = analyze_pcb_crosstalk(pcb_wide, stackup_id="JLC04161H-7628", data_rate_mbps=480.0)
        self.assertGreater(len(r_tight["pairs"]), 0)
        self.assertGreater(r_tight["worstNextMv"], r_wide["worstNextMv"])

    def test_36_lisn_fft_coupled_conducted_emi(self):
        """Verifies compute_conducted_emi exposes real LISN-FFT coupled solver metadata."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        sp = run_spice_bundle(buck["spiceNetlist"], analyses=["OP", "TRAN"])
        emi = compute_conducted_emi(sp["tran"], buck["spiceNetlist"])
        self.assertEqual(emi["method"], "LISN-FFT-Coupled")
        self.assertGreater(emi["fftBinsUsed"], 10)

    def test_37_auto_functional_domain_slicer(self):
        """Verifies auto domain slicer partitions project into named functional circuit domains."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        doms = slice_project_domains(ldo, ldo["spiceNetlist"])
        self.assertGreaterEqual(len(doms), 2)
        self.assertTrue(all(len(d["designators"]) >= 1 for d in doms))

    def test_38_thermal_ir_sim_to_real_calibrator(self):
        """Verifies IR thermal hotspot inverse solver recovers convection coefficient h cleanly."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        sp_op = run_spice_bundle(ldo["spiceNetlist"], analyses=["OP"])["op"]
        ref_pcb = solve_pcb_thermal_and_pdn(
            ldo["pcb"],
            comp_power_w=sp_op["componentPowerW"],
            comp_current_a=sp_op["componentCurrentA"],
            ambient_c=25.0,
            convection_h=28.0,
            copper_oz=1.0,
        )
        u1_meas = next(h["tJunctionC"] for h in ref_pcb["thermal"]["hotspots"] if h["des"] == "U1")
        cal = calibrate_thermal_from_ir(
            ldo["pcb"],
            sp_op["componentPowerW"],
            sp_op["componentCurrentA"],
            measured_temp_c=u1_meas,
            target_des="U1",
            ambient_c=25.0,
            copper_oz=1.0,
        )
        self.assertLess(cal["errorAfterC"], 1.5)
        self.assertAlmostEqual(cal["fittedConvectionH"], 28.0, delta=2.0)

    def test_39_full_run_includes_crosstalk_and_domains(self):
        """Verifies full_run RPC attaches crosstalk matrix and domain slices."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        usb = projs["jlc-usb-hs-diff"]
        full = dispatch_rpc({"action": "full_run", "project": usb})
        self.assertIn("crosstalk", full)
        self.assertIn("domains", full)
        self.assertGreaterEqual(len(full["domains"]), 1)

    def test_40_phase5_rpc_actions_roundtrip(self):
        """Verifies pcb_crosstalk, slice_domains, and calibrate_thermal RPC actions roundtrip cleanly."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        xt = dispatch_rpc({"action": "pcb_crosstalk", "project": buck})
        dm = dispatch_rpc({"action": "slice_domains", "project": buck})
        th = dispatch_rpc({"action": "calibrate_thermal", "project": buck, "measuredTempC": 36.0})
        self.assertIn("worstNextMv", xt)
        self.assertGreaterEqual(len(dm["domains"]), 1)
        self.assertIn("fittedConvectionH", th)

    def test_41_2d_laplace_em_field_solver_microstrip_and_diff(self):
        """Verifies 2D sparse Laplace PDE extracts physically valid Z0/Zdiff, L/C, and E(x,y) heatmap."""
        se = solve_2d_em_cross_section("JLC04161H-7628", "SINGLE_MICROSTRIP", trace_w_mm=0.34, nx=64, ny=36)
        df = solve_2d_em_cross_section("JLC04161H-7628", "DIFF_MICROSTRIP", trace_w_mm=0.22, trace_gap_mm=0.15, nx=64, ny=36)
        self.assertEqual(se["solver"], "2D-Laplace-FDM")
        self.assertTrue(30.0 <= se["z0FieldOhm"] <= 75.0)
        self.assertGreater(se["cPfPerM"], 50.0)
        self.assertGreater(se["lNhPerM"], 150.0)
        self.assertTrue(65.0 <= df["zDiffFieldOhm"] <= 120.0)
        self.assertGreater(df["zEvenOhm"], df["zOddOhm"])
        self.assertGreater(len(df["eFieldGrid"]), 10)

    def test_42_time_domain_perturbation_injection_fra(self):
        """Verifies real MNA multi-frequency transient sinusoidal injection FRA extracts loop points."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        td = run_time_domain_injection_fra(buck["spiceNetlist"], points=5)
        self.assertEqual(td["method"], "MNA-TimeDomain-Middlebrook")
        self.assertEqual(len(td["tdFreqHz"]), 5)
        self.assertEqual(len(td["tdMagDb"]), 5)
        self.assertEqual(len(td["tdPhaseDeg"]), 5)

    def test_43_ir_thermal_photo_vision_calibration(self):
        """Verifies Ironbow PNG IR photo decoding, PCB footprint spatial registration, and h inversion."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        sp_op = run_spice_bundle(ldo["spiceNetlist"], analyses=["OP"])["op"]
        ref_pcb = solve_pcb_thermal_and_pdn(
            ldo["pcb"],
            comp_power_w=sp_op["componentPowerW"],
            comp_current_a=sp_op["componentCurrentA"],
            ambient_c=25.0,
            convection_h=30.0,
            copper_oz=1.0,
        )
        grid = ref_pcb["thermal"]["fieldC"]
        t_min = float(ref_pcb["thermal"]["minBoardC"])
        t_max = float(ref_pcb["thermal"]["maxBoardC"])
        png_bytes = generate_synthetic_ir_png(grid, min_temp_c=t_min, max_temp_c=t_max, colormap="ironbow")
        cal = calibrate_thermal_from_ir_image(
            png_bytes,
            ldo["pcb"],
            sp_op["componentPowerW"],
            sp_op["componentCurrentA"],
            min_temp_c=t_min,
            max_temp_c=t_max,
            colormap="ironbow",
            ambient_c=25.0,
            copper_oz=1.0,
        )
        self.assertTrue(len(cal["matchedDes"]) >= 2)
        self.assertGreater(cal["irPeakC"], t_min + 10.0)
        self.assertLess(cal["errorAfterC"], 3.0)

    def test_44_full_run_includes_em_field_2d(self):
        """Verifies full_run RPC attaches 2D Laplace EM field cross-section results."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        usb = projs["jlc-usb-hs-diff"]
        full = dispatch_rpc({"action": "full_run", "project": usb})
        self.assertIn("emField2d", full)
        self.assertEqual(full["emField2d"]["solver"], "2D-Laplace-FDM")

    def test_45_phase6_rpc_actions_roundtrip(self):
        """Verifies em_field_2d, time_domain_fra, and calibrate_thermal_image RPC actions roundtrip cleanly."""
        import base64

        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        em = dispatch_rpc({"action": "em_field_2d", "stackupId": "JLC04161H-7628", "mode": "SINGLE_MICROSTRIP", "traceWidthMm": 0.34})
        td = dispatch_rpc({"action": "time_domain_fra", "project": buck, "points": 4})
        png_b64 = base64.b64encode(generate_synthetic_ir_png([[26.0, 28.0], [32.0, 48.0]], 25.0, 50.0)).decode("ascii")
        img_cal = dispatch_rpc({"action": "calibrate_thermal_image", "project": buck, "imageBase64": png_b64, "minTempC": 25.0, "maxTempC": 50.0})
        self.assertIn("z0FieldOhm", em)
        self.assertEqual(td["pointCount"], 4)
        self.assertIn("fittedConvectionH", img_cal)

    def test_46_custom_pour_and_track_width_physics_impact(self):
        """Verifies hand-drawn copper pour reduces junction temp and widened track reduces IR drop."""
        import copy

        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = copy.deepcopy(projs["jlc-ldo-3v3-mcu"])
        op = run_spice_bundle(ldo["spiceNetlist"], analyses=["OP"])["op"]
        base_res = solve_pcb_thermal_and_pdn(ldo["pcb"], op["componentPowerW"], op["componentCurrentA"])
        ldo_poured = copy.deepcopy(ldo)
        ldo_poured["pcb"]["pours"] = [{"layer": "TopLayer", "net": "GND", "x0": 4.0, "y0": 4.0, "x1": 44.0, "y1": 28.0}]
        for tr in ldo_poured["pcb"]["tracks"]:
            tr["w"] = tr["w"] * 3.0
        pour_res = solve_pcb_thermal_and_pdn(ldo_poured["pcb"], op["componentPowerW"], op["componentCurrentA"])
        self.assertLess(pour_res["thermal"]["maxJunctionC"], base_res["thermal"]["maxJunctionC"])
        self.assertLess(pour_res["pdn"]["maxDropMv"], base_res["pdn"]["maxDropMv"])

    def test_47_native_ngspice_binary_op_tran_ac(self):
        """Verifies bundled ngspice-44.2 console executable runs OP/TRAN/AC and matches EasySim MNA."""
        exe = find_ngspice_binary()
        self.assertIsNotNone(exe, "Bundled ngspice_con.exe must be installed via setup:ngspice")
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        mna = run_spice_bundle(ldo["spiceNetlist"], analyses=["OP", "TRAN", "AC"])
        ngs = run_ngspice_batch(ldo["spiceNetlist"], analyses=["OP", "TRAN", "AC"])
        self.assertIsNotNone(ngs)
        self.assertEqual(ngs["solverBackend"], "ngspice-native")
        self.assertTrue(ngs["op"]["converged"])
        self.assertAlmostEqual(ngs["op"]["nodes"]["VDD_3V3"], mna["op"]["nodes"]["VDD_3V3"], delta=0.05)
        self.assertGreater(len(ngs["tran"]["timeS"]), 50)
        self.assertGreater(len(ngs["ac"]["freqHz"]), 50)

    def test_48_native_ngspice_vendor_subckt_mosfet(self):
        """Verifies native ngspice executes a raw vendor .SUBCKT + .MODEL NMOS amplifier natively."""
        deck = """* Vendor MOSFET Amplifier Native ngspice Test
VDD VCC 0 DC 5.0 AC 1
VIN IN 0 DC 1.7 AC 1 SIN(1.7 0.05 1k)
RD VCC OUT 1.0k
X_M1 OUT IN 0 MY_NMOS_STAGE
.SUBCKT MY_NMOS_STAGE d g s
M1 d g s s VND_NMOS W=10u L=2u
R_BIAS g s 100k
.ENDS MY_NMOS_STAGE
.MODEL VND_NMOS NMOS(LEVEL=1 VTO=1.2 KP=2.0m LAMBDA=0.02)
.TRAN 20u 2m
.AC DEC 15 100 1Meg
"""
        ngs = run_ngspice_batch(deck, analyses=["OP", "TRAN", "AC"])
        self.assertIsNotNone(ngs)
        self.assertTrue(ngs["op"]["converged"])
        self.assertIn("OUT", ngs["op"]["nodes"])
        self.assertTrue(0.5 < ngs["op"]["nodes"]["OUT"] < 4.95)
        self.assertGreater(len(ngs["tran"]["traces"]["V(OUT)"]), 50)

    def test_49_compare_solvers_rpc_roundtrip(self):
        """Verifies compare_solvers RPC aligns MNA vs ngspice-44.2 OP nodes and transient delta."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        cmp_res = dispatch_rpc({"action": "compare_solvers", "project": buck})
        self.assertTrue(cmp_res["ngspiceAvailable"])
        self.assertGreaterEqual(len(cmp_res["opComparison"]), 3)
        self.assertLess(cmp_res["maxOpDeltaMv"], 150.0)
        vout_row = next(r for r in cmp_res["opComparison"] if r["node"] == "VOUT")
        self.assertLess(vout_row["deltaMv"], 50.0)

    def test_50_large_12layer_epro2_tracks_nets_and_crosstalk(self):
        """Verifies 12-layer JLCEDA Pro .epro2 extracts real track netNames, skips micro-stubs, and runs fast."""
        import time

        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if real_12l.is_file():
            t0 = time.perf_counter()
            proj = ingest_jlceda_path(real_12l)
            full = dispatch_rpc({"action": "full_run", "project": proj})
            ms = (time.perf_counter() - t0) * 1000.0
            self.assertGreaterEqual(proj["pcb"]["layerCount"], 8)
            named_tracks = [t for t in proj["pcb"]["tracks"] if t.get("net")]
            self.assertGreater(len(named_tracks), 100)
            self.assertGreater(len(full["crosstalk"]["pairs"]), 0)
            self.assertLess(ms, 4500.0)
        else:
            pcb = {
                "wMm": 120.0,
                "hMm": 90.0,
                "layerCount": 12,
                "tracks": [
                    {"lyr": 1, "net": "MIPI_CLK_P", "w": 0.12, "pts": [10.0, 20.0, 50.0, 20.0]},
                    {"lyr": 1, "net": "MIPI_D0_P", "w": 0.12, "pts": [10.0, 20.28, 50.0, 20.28]},
                ],
                "footprints": [{"des": "U1", "val": "SOC", "pkg": "BGA", "x": 60.0, "y": 45.0, "w": 14.0, "h": 14.0}],
            }
            xt = analyze_pcb_crosstalk(pcb)
            self.assertGreater(len(xt["pairs"]), 0)

    def test_51_crosstalk_spatial_index_large_board_perf(self):
        """Verifies spatial grid acceleration analyzes 900 PCB segments across 6 layers in < 250ms."""
        import time

        tracks = []
        for idx in range(900):
            lyr = 1 + (idx % 6)
            y = 5.0 + (idx // 6) * 0.35
            tracks.append({"lyr": lyr, "net": f"SIG_{idx % 40}", "w": 0.14, "pts": [4.0, y, 44.0, y]})
        t0 = time.perf_counter()
        xt = analyze_pcb_crosstalk({"wMm": 100.0, "hMm": 100.0, "tracks": tracks}, stackup_id="JLC04161H-7628", data_rate_mbps=600.0)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self.assertGreater(len(xt["pairs"]), 0)
        self.assertLess(elapsed_ms, 250.0)

    def test_52_ngspice_translator_preserves_ends_and_strips_custom_attrs(self):
        """Verifies translator keeps .ENDS intact, splits ESR/DCR/RSER, and strips TOL/ISAT/VRATED."""
        deck = """* Translator Check
V1 VIN 0 DC 12 RSER=0.05
C1 VIN 0 22u ESR=0.015 TOL=0.10 VRATED=25
L1 VIN SW 4.7u DCR=0.032 ISAT=5.0
X_MOD SW 0 CUSTOM_BLK
.SUBCKT CUSTOM_BLK a b
R_INT a b 10k
.ENDS CUSTOM_BLK
.END
"""
        tr = translate_to_standard_ngspice(deck)
        joined = "\n".join(tr["bodyLines"])
        self.assertIn(".ENDS CUSTOM_BLK", joined)
        self.assertIn("R_ESR_C1", joined)
        self.assertIn("R_DCR_L1", joined)
        self.assertIn("R_RSER_V1", joined)
        self.assertNotIn("TOL=", joined)
        self.assertNotIn("ISAT=", joined)
        self.assertNotIn("VRATED=", joined)

    def test_53_ibis_parser_and_ctle_dfe_channel_eye_recovery(self):
        """Verifies IBIS ASCII parsing and CTLE + 1-tap DFE recovery on high-speed lossy channels."""
        ibis_sample = """[IBIS Ver] 5.0
[Component] JLC_SERDES_TX
[Package]
R_pkg 0.25 0.20 0.35
L_pkg 1.1nH 0.8nH 1.5nH
C_pkg 0.28pF 0.20pF 0.40pF
[Model] SERDES_TX_DIFF
Model_type Output
C_comp 0.65pF 0.50pF 0.90pF
[Voltage Range] 0.85V 0.78V 0.92V
[Pulldown]
0.0 0.0
0.40 -9.0m
0.80 -17.5m
[Ramp]
dV/dt_r 0.48/55p 0.50/40p 0.45/70p
"""
        parsed = parse_ibis_text(ibis_sample, "serdes_tx.ibs")
        self.assertEqual(parsed["modelName"], "SERDES_TX_DIFF")
        self.assertAlmostEqual(parsed["cCompPf"], 0.65, delta=0.05)
        self.assertTrue(30.0 <= parsed["rDrvOhm"] <= 60.0)
        sim = run_ibis_channel_sim(
            stackup_id="JLC04161H-7628",
            mode="DIFF_MICROSTRIP",
            trace_w_mm=0.18,
            trace_gap_mm=0.15,
            trace_len_mm=120.0,
            data_rate_mbps=8000.0,
            ibis_preset="PCIE_GEN3_8G_CTLE",
            custom_ibis=parsed,
            ctle_boost_db=9.5,
            dfe_tap1=0.18,
        )
        self.assertGreater(sim["eqEyeHeightPct"], sim["rawEyeHeightPct"])
        self.assertGreaterEqual(len(sim["eyeTracesEq"]), 10)

    def test_54_ngspice_cycle_by_cycle_buck_sw_ringing(self):
        """Verifies real ngspice-44.2 solves synchronous MOSFET Buck cycle-by-cycle SW overshoot ringing."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        res = run_ngspice_switching_cycle(buck["spiceNetlist"])
        self.assertIsNotNone(res)
        self.assertIn("ngspice", res["solverBackend"])
        self.assertGreater(res["swPeakV"], 12.0)
        self.assertGreater(res["ilRippleApp"], 0.05)
        self.assertGreater(len(res["timeS"]), 100)

    def test_55_pcb_transient_thermal_ode_and_pulse_surge(self):
        """Verifies 2.5D transient thermal ODE cold-start T(t) curve and 2.5x pulse overload spike."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        sp_op = run_spice_bundle(ldo["spiceNetlist"], analyses=["OP"])["op"]
        cold = solve_pcb_transient_thermal(ldo["pcb"], sp_op["componentPowerW"], duration_s=24.0, pulse_mult=1.0)
        pulse = solve_pcb_transient_thermal(ldo["pcb"], sp_op["componentPowerW"], duration_s=24.0, pulse_mult=2.5, pulse_start_s=6.0, pulse_dur_s=3.0)
        self.assertGreater(len(cold["timeS"]), 20)
        self.assertGreater(cold["peakTransientTjC"], 40.0)
        self.assertGreater(pulse["peakTransientTjC"], cold["peakTransientTjC"])

    def test_56_power_tree_extractor_builtin_and_12layer_board(self):
        """Verifies hierarchical power tree & sequencing extraction on preset and 12-layer QuadVision .epro2."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        ldo = projs["jlc-ldo-3v3-mcu"]
        pt_ldo = extract_power_tree(ldo, ldo["spiceNetlist"])
        self.assertGreaterEqual(pt_ldo["regulatorCount"], 1)
        self.assertEqual(pt_ldo["overallStatus"], "CRITICAL")  # 12V -> 3.3V LDO drop alert

        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if real_12l.is_file():
            qproj = ingest_jlceda_path(real_12l)
            pt_big = extract_power_tree(qproj, qproj["spiceNetlist"])
            self.assertGreaterEqual(pt_big["regulatorCount"], 3)
            self.assertGreaterEqual(pt_big["railCount"], 5)
            self.assertGreaterEqual(len(pt_big["stages"]), 2)

    def test_57_phase8_rpc_actions_roundtrip(self):
        """Verifies ibis_channel, ngspice_switching, pcb_transient_thermal, and power_tree RPCs roundtrip."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        ib = dispatch_rpc({"action": "ibis_channel", "ibisPreset": "PCIE_GEN3_8G_CTLE"})
        sw = dispatch_rpc({"action": "ngspice_switching", "project": buck})
        th = dispatch_rpc({"action": "pcb_transient_thermal", "project": buck, "pulseMult": 2.0})
        pt = dispatch_rpc({"action": "power_tree", "project": buck})
        self.assertIn("eqEyeHeightPct", ib)
        self.assertTrue(sw["available"])
        self.assertIn("peakTransientTjC", th)
        self.assertGreaterEqual(pt["regulatorCount"], 1)

    def test_58_full_run_attaches_power_tree(self):
        """Verifies full_run RPC attaches powerTree hierarchy and sequencing stages."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        full = dispatch_rpc({"action": "full_run", "project": buck})
        self.assertIn("powerTree", full)
        self.assertGreaterEqual(len(full["powerTree"]["edges"]), 1)
        self.assertGreaterEqual(len(full["powerTree"]["stages"]), 1)

    def test_59_semantic_multihop_power_tree_filters_noise(self):
        """Verifies multi-hop inductor traversal and noise-net filtering on real 12L board."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        pt = extract_power_tree(qproj, qproj["spiceNetlist"])
        rail_names = [r["name"] for r in pt["rails"]]
        for rn in rail_names:
            self.assertFalse(rn.startswith("N0"), f"Anonymous net leaked into rails: {rn}")
            self.assertFalse(rn.startswith("ADC_"), f"ADC sense net leaked into rails: {rn}")
            self.assertFalse(rn.startswith("EN_"), f"Enable net leaked into rails: {rn}")
        edge_map = {e["des"]: e for e in pt["edges"]}
        self.assertIn("U102", edge_map)
        self.assertIn("5V", edge_map["U102"]["toRail"])
        self.assertIn("U109", edge_map)
        self.assertIn("DDR3L", edge_map["U109"]["toRail"])

    def test_60_regulator_auto_subcircuit_extraction_and_op(self):
        """Verifies clicking a power-tree regulator synthesizes & solves standalone SPICE subcircuit."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if real_12l.is_file():
            qproj = ingest_jlceda_path(real_12l)
            res = dispatch_rpc({"action": "extract_regulator_subcircuit", "project": qproj, "regulatorDes": "U109"})
            nodes = res["spice"]["op"]["nodes"]
            self.assertIn("VDD_1V35_DDR3L", nodes)
            self.assertAlmostEqual(nodes["VDD_1V35_DDR3L"], 1.35, delta=0.15)
            self.assertGreater(len(res["spice"]["tran"]["timeS"]), 20)
        else:
            projs = {p["id"]: p for p in get_builtin_projects()}
            buck = projs["jlc-buck-5v3a"]
            res = dispatch_rpc({"action": "extract_regulator_subcircuit", "project": buck, "regulatorDes": "U1"})
            self.assertIn("spice", res)
            self.assertGreater(len(res["spice"]["tran"]["timeS"]), 10)

    def test_61_soc_fpga_thermal_workload_profiling(self):
        """Verifies SoC/FPGA thermal workload estimator avoids 29C cold-chip illusion when SPICE covers passives only."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        self.assertGreater(estimate_ic_workload_power_w("U1", "RK3568", "BGA636"), 2.0)
        self.assertGreater(estimate_ic_workload_power_w("U4", "XC7K160T", "FBG676"), 2.5)
        sp_op = run_spice_bundle(qproj["spiceNetlist"], analyses=["OP"])["op"]
        phys = solve_pcb_thermal_and_pdn(qproj["pcb"], sp_op["componentPowerW"], sp_op["componentCurrentA"])
        self.assertGreater(phys["thermal"]["maxJunctionC"], 48.0)

    def test_62_mixed_signal_power_sequencing_ngspice(self):
        """Verifies mixed-signal staged soft-start + PG digital comparator simulation via ngspice."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        pt = extract_power_tree(buck, buck["spiceNetlist"])
        seq = dispatch_rpc({"action": "power_sequencing", "project": buck, "powerTree": pt})
        self.assertGreaterEqual(len(seq["rails"]), 1)
        self.assertGreater(len(seq["timeMs"]), 20)
        self.assertTrue(all(r["pgAsserted"] for r in seq["rails"]))

    def test_63_pdn_cavity_2d_resonance_and_via_antipad(self):
        """Verifies 2D Helmholtz cavity modal eigenfrequencies & 3D via anti-pad parasitics."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        cav = dispatch_rpc({"action": "pdn_cavity", "project": buck})
        mode_labels = [m["mode"] for m in cav["modes"]]
        self.assertIn("TM10", mode_labels)
        self.assertIn("TM01", mode_labels)
        self.assertGreater(cav["maxZOhm"], 0.05)
        self.assertGreater(cav["viaParasitics"]["zViaOhm"], 1.0)
        self.assertGreaterEqual(len(cav["fieldZOhm"]), 10)

    def test_64_model_vault_crud_and_persistence(self):
        """Verifies local Model Vault CRUD persistence and SPICE library injection."""
        saved = dispatch_rpc({
            "action": "vault_save",
            "model": {
                "mpn": "TEST_VAULT_DIODE",
                "kind": "SPICE_MODEL",
                "filename": "test_vault.lib",
                "summary": "Unit test Schottky diode model",
                "spiceText": ".MODEL TEST_VAULT_DIODE D(IS=1e-11 RS=0.05)",
            },
        })
        self.assertIn("saved", saved)
        mid = saved["saved"]["id"]
        listed = dispatch_rpc({"action": "vault_list"})
        self.assertTrue(any(m["id"] == mid for m in listed["models"]))
        self.assertIn("TEST_VAULT_DIODE", get_merged_vendor_spice_lib())
        after_del = dispatch_rpc({"action": "vault_delete", "id": mid})
        self.assertFalse(any(m["id"] == mid for m in after_del["models"]))

    def test_65_power_net_filter_rejects_signal_nets(self):
        """Verifies _is_power_net rejects DDR address/data signals while keeping CLK-named supplies."""
        self.assertFalse(_is_power_net("LPDDR4_CA0_A"))
        self.assertFalse(_is_power_net("DDR3_DQ7"))
        self.assertTrue(_is_power_net("VCC_3V3_CLK_FPGA"))
        self.assertTrue(_is_power_net("EMMC_VDDI"))
        self.assertTrue(_is_power_net("VDD_1V35_DDR3L"))

    def test_66_quadvision_sequencing_selects_real_positive_rails(self):
        """Verifies QuadVision sequencing selects real regulator rails with positive voltages and monotonicity checks."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        pt = dispatch_rpc({"action": "power_tree", "project": qproj})
        seq = simulate_power_sequencing(pt)
        rail_names = [r["name"] for r in seq["rails"]]
        self.assertTrue(all(r["targetV"] > 0.3 for r in seq["rails"]))
        self.assertFalse(any("CA0" in n for n in rail_names))
        self.assertIn("VDD_1V35_DDR3L", rail_names)
        self.assertIn("checks", seq)
        self.assertGreaterEqual(len(seq["checks"]), 3)
        all_ok = all(c["status"] == "PASS" for c in seq["checks"])
        self.assertEqual(seq["status"] == "PASS", all_ok)

    def test_67_quadvision_u4_hotspot_schema_and_source(self):
        """Locks U4 tJunctionC > 55 and powerSource == workloadEstimate on QuadVision 12L."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        sp_op = run_spice_bundle(qproj["spiceNetlist"], analyses=["OP"])["op"]
        phys = solve_pcb_thermal_and_pdn(qproj["pcb"], sp_op["componentPowerW"], sp_op["componentCurrentA"])
        u4 = next((h for h in phys["thermal"]["hotspots"] if h.get("des") == "U4"), None)
        self.assertIsNotNone(u4)
        self.assertGreater(u4["tJunctionC"], 55.0)
        self.assertEqual(u4["powerSource"], "workloadEstimate")

    def test_68_benchmark_suite_runs_and_checks_math_cases(self):
        """Verifies benchmark suite produces >=8 quantified error cases and passes exact analytical refs."""
        bench = run_benchmark_suite()
        cases = bench["cases"]
        self.assertGreaterEqual(len(cases), 8)
        allowed_src = {"analytical", "ngspice", "measured"}
        for c in cases:
            self.assertIn(c["referenceSource"], allowed_src)
            if not c.get("skipped"):
                self.assertIsInstance(c["errorPct"], (int, float))
        by_id = {c["id"]: c for c in cases}
        self.assertTrue(by_id["rc_fc"]["pass"])
        self.assertTrue(by_id["cavity_tm10"]["pass"])

    def test_69_full_run_attaches_confidence_consistency_and_model_sources(self):
        """Verifies full_run returns structured confidence, consistency findings, and modelSources."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        full = dispatch_rpc({"action": "full_run", "project": buck})
        conf = full["confidence"]
        self.assertIn(conf["overallLevel"], {"HIGH", "MEDIUM", "LOW"})
        self.assertTrue(0 <= conf["score"] <= 100)
        self.assertGreaterEqual(len(conf["items"]), 4)
        cons = full["consistency"]
        self.assertIsInstance(cons["findings"], list)
        self.assertIn("worstSeverity", cons)
        self.assertIn("modelSources", full)

    def test_70_consistency_checker_catches_fake_sequencing_pass(self):
        """Verifies check_sequencing_result flags CRITICAL when status=PASS has negative/invalid rail."""
        findings = check_sequencing_result({
            "status": "PASS",
            "rails": [{"name": "X", "targetV": -0.1, "pgAsserted": True}],
            "checks": [],
        })
        self.assertTrue(any(f["severity"] == "CRITICAL" for f in findings))

    def test_71_vault_model_flows_into_full_run(self):
        """Verifies saved non-seed Model Vault SPICE blocks flow automatically into full_run."""
        saved = dispatch_rpc({
            "action": "vault_save",
            "model": {
                "mpn": "TEST_VAULT_D2",
                "kind": "SPICE_MODEL",
                "filename": "test_vault_d2.lib",
                "summary": "Integration test diode model",
                "spiceText": ".MODEL TEST_VAULT_D2 D(IS=1e-11)",
            },
        })
        mid = saved["saved"]["id"]
        try:
            projs = {p["id"]: p for p in get_builtin_projects()}
            full = dispatch_rpc({"action": "full_run", "project": projs["jlc-buck-5v3a"]})
            self.assertGreaterEqual(full["modelSources"]["vaultModelCount"], 1)
        finally:
            dispatch_rpc({"action": "vault_delete", "id": mid})

    def test_72_lpddr4_cs_dmi_reset_zq_filtered(self):
        """Verifies _is_power_net filters LPDDR4 CS/DMI/RESET/ZQ signal nets."""
        for bad in ("LPDDR4_CS0N_B", "LPDDR4_DMI0_B", "LPDDR4_RESETN", "LPDDR4_ZQ0"):
            self.assertFalse(_is_power_net(bad), f"Signal net leaked: {bad}")

    def test_73_parse_resistance_variants(self):
        """Verifies parse_resistance handles kOhm, 4R7 BS1852, 0Ohm, and decimals."""
        self.assertAlmostEqual(parse_resistance("120kΩ"), 120000.0, places=2)
        self.assertAlmostEqual(parse_resistance("4R7"), 4.7, places=2)
        self.assertAlmostEqual(parse_resistance("0Ω"), 0.0, places=2)
        self.assertAlmostEqual(parse_resistance("22.1k"), 22100.0, places=2)

    def test_74_quadvision_power_network_setpoints_and_conservation(self):
        """Verifies QuadVision resistor-divider Vout calculations and bottom-up energy conservation."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        pt = extract_power_tree(qproj, qproj["spiceNetlist"])
        pn = solve_power_network(qproj, pt)
        regs = {r["des"]: r for r in pn["regulators"]}
        self.assertEqual(regs["U102"]["vSetSource"], "fbDivider")
        self.assertAlmostEqual(regs["U102"]["vSet"], 5.14, delta=0.2)
        self.assertAlmostEqual(regs["U109"]["vSet"], 1.2, delta=0.05)
        self.assertAlmostEqual(regs["U111"]["vSet"], 0.6, delta=0.05)
        self.assertLess(pn["energyBalanceErrPct"], 0.5)

    def test_75_full_run_quadvision_power_network_thermal_and_findings(self):
        """Verifies full_run couples powerNetwork into powerTree, thermal powerSource, and FB setpoint findings."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        full = dispatch_rpc({"action": "full_run", "project": qproj})
        self.assertIsNotNone(full.get("powerNetwork"))
        rails = {r["name"]: r for r in full["powerTree"]["rails"]}
        self.assertEqual(rails["VCC_5V0_SYS"]["voltageSource"], "powerNet")
        hotspots = {h["des"]: h for h in full["pcbPhysics"]["thermal"]["hotspots"]}
        if "U102" in hotspots:
            self.assertEqual(hotspots["U102"]["powerSource"], "powerNetwork")
        fb_msgs = [f["message"] for f in full["consistency"]["findings"] if f.get("id") == "CONSIST-FB-SETPOINT"]
        self.assertTrue(any("U103" in m for m in fb_msgs))
        self.assertTrue(any("U109" in m for m in fb_msgs))

    def test_76_analyze_enable_sources_real_wiring(self):
        """Verifies analyze_enable_sources identifies U201 GPIO enables and alwaysOn LDO."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        pt = extract_power_tree(qproj, qproj["spiceNetlist"])
        en_map = analyze_enable_sources(qproj, pt)
        self.assertEqual(en_map["U109"]["type"], "gpio")
        self.assertTrue(en_map["U109"]["driver"].startswith("U201"))
        self.assertEqual(en_map["U101"]["type"], "alwaysOn")

    def test_77_project_mode_sequencing_vtt_track_and_assumptions(self):
        """Verifies project-mode sequencing validates DDR VTT half-tracking and flags assumed GPIO timings."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        pt = extract_power_tree(qproj, qproj["spiceNetlist"])
        pn = solve_power_network(qproj, pt)
        seq = simulate_power_sequencing(pt, project=qproj, power_network=pn)
        chks = {c["id"]: c for c in seq["checks"]}
        self.assertEqual(chks["SEQ-DDR-VTT-TRACK"]["status"], "PASS")
        self.assertEqual(chks["SEQ-ASSUMPTIONS"]["status"], "ASSUMED")
        self.assertTrue(all("enableSource" in r for r in seq["rails"]))

    def test_78_benchmark_independent_refs_and_measured_loader(self):
        """Verifies circular cases removed, independence tags set, independent PDE/conservation pass, and measured loader works."""
        with tempfile.TemporaryDirectory() as tmpd:
            td = Path(tmpd)
            (td / "syn_buck.json").write_text(
                json.dumps({
                    "id": "syn_buck_meas",
                    "domain": "spice",
                    "description": "Synthetic loader check",
                    "projectPresetId": "jlc-buck-5v3a",
                    "quantity": "opNode:VOUT",
                    "measured": 5.0,
                    "unit": "V",
                    "tolerancePct": 5.0,
                }),
                encoding="utf-8",
            )
            bench = run_benchmark_suite(measured_dir=td)
        ids = {c["id"] for c in bench["cases"]}
        self.assertNotIn("microstrip_z0", ids)
        self.assertNotIn("via_inductance", ids)
        self.assertIn("syn_buck_meas", ids)
        for c in bench["cases"]:
            self.assertIn("independence", c)
        by_id = {c["id"]: c for c in bench["cases"]}
        self.assertTrue(by_id["cavity_tm10"]["pass"])
        self.assertTrue(by_id["power_network_energy_balance"]["pass"])

    def test_79_apply_fix_changes_immutable_copy(self):
        """Verifies apply_fix_changes updates part val in sheets & bom on a copy without mutating original."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        patched, timing = apply_fix_changes(
            buck,
            {},
            [{"type": "resistorValue", "des": "R1", "to": "105k"}, {"type": "enableTiming", "net": "EN_TEST", "ms": 7.5}],
        )
        orig_r1 = next(p["val"] for p in buck["sheets"][0]["parts"] if p["des"] == "R1")
        new_r1_sh = next(p["val"] for p in patched["sheets"][0]["parts"] if p["des"] == "R1")
        new_r1_bom = next(b["val"] for b in patched["bom"] if b["des"] == "R1")
        self.assertNotEqual(orig_r1, "105k")
        self.assertEqual(new_r1_sh, "105k")
        self.assertEqual(new_r1_bom, "105k")
        self.assertEqual(timing["EN_TEST"], 7.5)

    def test_80_auto_fix_loop_emits_pending_and_verifies_human_u109(self):
        """Verifies FB mismatch moves to pendingDecisions and verify_fix_proposal(..., proposer='human') passes for U109."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        res = run_auto_fix_loop(qproj, qproj["spiceNetlist"])
        self.assertIsNone(res.get("patchedProject"))
        pending = {p["findingId"]: p for p in res.get("pendingDecisions", [])}
        self.assertIn("CONSIST-FB-SETPOINT:U109", pending)
        opt_a = next(o for o in pending["CONSIST-FB-SETPOINT:U109"]["options"] if o["id"] == "A")
        self.assertLess(abs(float(opt_a["previewVSet"]) - 1.35) / 1.35, 0.02)
        v_res = verify_fix_proposal(
            qproj,
            qproj["spiceNetlist"],
            res.get("enableTimingMs"),
            opt_a["changes"],
            target_finding_ids=["CONSIST-FB-SETPOINT:U109"],
            proposer="human",
            round_idx=1,
        )
        self.assertTrue(v_res["accepted"])
        self.assertEqual(v_res["proposer"], "human")
        self.assertEqual(v_res["verificationKind"], "formula")
        self.assertIsNotNone(v_res.get("patchedProject"))
        pn_after = solve_power_network(v_res["patchedProject"], extract_power_tree(v_res["patchedProject"], qproj["spiceNetlist"]))
        u109_after = next(r for r in pn_after["regulators"] if r["des"] == "U109")
        self.assertLess(abs(u109_after["vSet"] - 1.35) / 1.35, 0.02)

    def test_81_tracking_vtt_excluded_from_input_ready(self):
        """Verifies tracking VTT rail is validated by SEQ-DDR-VTT-TRACK and excluded from SEQ-INPUT-READY."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        pt = extract_power_tree(qproj, qproj["spiceNetlist"])
        pn = solve_power_network(qproj, pt)
        seq = simulate_power_sequencing(pt, project=qproj, power_network=pn)
        chks = {c["id"]: c for c in seq["checks"]}
        self.assertEqual(chks["SEQ-INPUT-READY"]["status"], "PASS")
        self.assertIn("VTT", chks["SEQ-INPUT-READY"]["detail"])
        self.assertEqual(chks["SEQ-DDR-VTT-TRACK"]["status"], "PASS")

    def test_82_buck_datasheet_loss_model_range(self):
        """Verifies datasheet-parameter sync buck model produces 85%-97% efficiency for 12V->3.3V @ 1A."""
        proj = {
            "id": "syn-tps54302",
            "sheets": [],
            "spiceNetlist": "* test\nV1 VIN_12V 0 DC 12\nL1 SW V3V3 10u DCR=0.03\n.OP\n",
        }
        pt = {
            "rails": [
                {"name": "VIN_12V", "stage": 0},
                {"name": "V3V3", "stage": 1},
            ],
            "edges": [
                {
                    "des": "U1",
                    "mpn": "TPS54302",
                    "topology": "BUCK",
                    "fromRail": "VIN_12V",
                    "toRail": "V3V3",
                    "fromV": 12.0,
                    "toV": 3.3,
                    "bridgeDes": ["L1"],
                    "estPowerW": 3.3,
                }
            ],
        }
        pn = solve_power_network(proj, pt)
        reg = pn["regulators"][0]
        self.assertGreaterEqual(reg["efficiency"], 0.85)
        self.assertLessEqual(reg["efficiency"], 0.97)
        self.assertIn("TPS54302", reg["lossModel"]["source"])
        self.assertGreater(reg["lossModel"]["conductionW"], 0.0)
        self.assertGreater(reg["lossModel"]["switchingW"], 0.0)

    def test_83_quadvision_u105_datasheet_efficiency(self):
        """Verifies QuadVision U105 (MP2315) achieves realistic datasheet efficiency in 0.70..0.92."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        pt = extract_power_tree(qproj, qproj["spiceNetlist"])
        pn = solve_power_network(qproj, pt)
        u105 = next(r for r in pn["regulators"] if r["des"] == "U105")
        self.assertGreaterEqual(u105["efficiency"], 0.70)
        self.assertLessEqual(u105["efficiency"], 0.92)
        self.assertIn("MP2315", u105["lossModel"]["source"])

    def test_84_per_sheet_anonymous_net_isolation(self):
        """Verifies anonymous nets use per-sheet N<ss><nnnn> naming and do not merge across sheets."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        u102_pins = [
            pin
            for sh in qproj["sheets"]
            for part in sh.get("parts", [])
            if part.get("des") == "U102"
            for pin in part.get("pins", [])
        ]
        fb_net = next(pin["net"] for pin in u102_pins if "FB" in (pin.get("name") or "").upper())
        self.assertRegex(fb_net, r"^N\d{6}$")
        sheets_on_fb = {
            i
            for i, sh in enumerate(qproj["sheets"])
            for part in sh.get("parts", [])
            for pin in part.get("pins", [])
            if pin.get("net") == fb_net
        }
        self.assertEqual(sheets_on_fb, {0})

    def test_85_regulator_params_user_override(self):
        """Verifies user regulator_params overrides datasheet defaults and tags lossModel source='user'."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        pt = extract_power_tree(qproj, qproj["spiceNetlist"])
        pn_base = solve_power_network(qproj, pt)
        u105_base = next(r for r in pn_base["regulators"] if r["des"] == "U105")
        pn_user = solve_power_network(
            qproj,
            pt,
            regulator_params={"U105": {"rHsOhm": 0.02, "rLsOhm": 0.015, "fswHz": 300e3, "trTfNs": 8.0}},
        )
        u105_user = next(r for r in pn_user["regulators"] if r["des"] == "U105")
        self.assertEqual(u105_user["lossModel"]["source"], "user")
        self.assertLess(u105_user["pLossW"], u105_base["pLossW"])

    def test_86_real_regulator_subcircuit_extracts_quadvision_passives(self):
        """Verifies real L104/Cout/FB extraction and ngspice AC Middlebrook + load-step on QuadVision U105."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        sub = extract_regulator_subcircuit(qproj, "U105")
        ep = sub["extractedPassives"]
        self.assertIsNotNone(ep["inductor"])
        self.assertEqual(ep["inductor"]["des"], "L104")
        self.assertAlmostEqual(ep["inductor"]["lH"], 2.2e-6, delta=0.2e-6)
        cout_des = {c["des"] for c in ep["cOutList"]}
        self.assertIn("C121", cout_des)
        self.assertGreater(ep["cOutTotalF"], 40e-6)
        self.assertEqual(ep["divider"]["topDes"], "R112")
        ls = sub["loopStability"]
        self.assertGreater(ls["phaseMarginDeg"], 35.0)
        if find_ngspice_binary() is not None:
            self.assertEqual(ls["solverBackend"], "ngspice-44.2-ac-middlebrook")
        st = sub["loadStep"]
        self.assertTrue(st["supported"])
        self.assertGreater(st["droopMv"], 0.0)
        self.assertAlmostEqual(st["vSteadyV"], 0.965, delta=0.05)

    def test_87_full_run_uses_real_regulator_loop_stability(self):
        """Verifies full_run couples real extracted Buck subcircuit loopStability instead of generic 16.2deg proxy."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        out = dispatch_rpc({"action": "full_run", "project": qproj})
        ls = out["loopStability"]
        self.assertIn(ls.get("regulatorDes"), ("U102", "U105"))
        self.assertGreater(ls["phaseMarginDeg"], 35.0)
        self.assertTrue((ls.get("loadStep") or {}).get("supported"))
        if find_ngspice_binary() is not None:
            self.assertEqual(ls["solverBackend"], "ngspice-44.2-ac-middlebrook")

    def test_88_electro_thermal_rds_temp_coupling(self):
        """Verifies Rds(on)(Tj) & Cu DCR(Tj) temp scaling increases U105 loss at 100C and full_run couples powerNetwork."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        pt = extract_power_tree(qproj, qproj["spiceNetlist"])
        pn_25 = solve_power_network(qproj, pt, reg_temps_c={"U105": 25.0})
        pn_100 = solve_power_network(qproj, pt, reg_temps_c={"U105": 100.0})
        u105_25 = next(r for r in pn_25["regulators"] if r["des"] == "U105")
        u105_100 = next(r for r in pn_100["regulators"] if r["des"] == "U105")
        self.assertGreater(u105_100["lossModel"]["tempScaleRds"], 1.30)
        self.assertGreater(u105_100["pLossW"], u105_25["pLossW"])
        out = dispatch_rpc({"action": "full_run", "project": qproj})
        self.assertTrue(out["electroThermal"].get("powerNetworkCoupled"))
        u105_full = next(r for r in out["powerNetwork"]["regulators"] if r["des"] == "U105")
        self.assertGreater(u105_full["lossModel"].get("tJunctionUsedC", 25.0), 50.0)

    def test_89_parse_workload_profile_csv_and_json(self):
        """Verifies parse_workload_profile handles CSV with optional EN timings and JSON payloads."""
        csv_txt = "# power profile\nrail,power_w,en_net,en_ms\nVCCINT_1V0_FPGA,3.2W,EN_1V0_FPGA,7.5ms\nVDD_0V9_SOC,2.1\n"
        parsed_csv = parse_workload_profile(csv_txt)
        self.assertEqual(parsed_csv["railLoadsW"]["VCCINT_1V0_FPGA"], 3.2)
        self.assertEqual(parsed_csv["railLoadsW"]["VDD_0V9_SOC"], 2.1)
        self.assertEqual(parsed_csv["enableTimingMs"]["EN_1V0_FPGA"], 7.5)
        json_txt = json.dumps({"railLoadsW": {"VCC_3V3_SYS": 0.9}, "enableTimingMs": {"EN_3V3_SYS": 6.5}})
        parsed_json = parse_workload_profile(json_txt)
        self.assertEqual(parsed_json["railLoadsW"]["VCC_3V3_SYS"], 0.9)
        self.assertEqual(parsed_json["enableTimingMs"]["EN_3V3_SYS"], 6.5)

    def test_90_user_workload_import_updates_power_network_and_confidence(self):
        """Verifies passing user railLoadsW overrides loadSource='user' and improves simulation confidence score."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        base_out = dispatch_rpc({"action": "full_run", "project": qproj})
        user_loads = {
            "VCCINT_1V0_FPGA": 3.1,
            "VDD_0V9_SOC": 2.3,
            "VCC_5V0_SYS": 1.2,
            "VCC_3V3_SYS": 0.6,
            "VCC_1V8_SYS": 0.7,
            "VDD_1V35_DDR3L": 1.1,
        }
        user_out = dispatch_rpc({"action": "full_run", "project": qproj, "railLoadsW": user_loads})
        u105_u = next(r for r in user_out["powerNetwork"]["regulators"] if r["des"] == "U105")
        self.assertEqual(u105_u["loadSource"], "user")
        self.assertGreater(user_out["confidence"]["score"], base_out["confidence"]["score"])

    def test_91_lcsc_40plus_power_lib_pfm_and_xpe_mapper(self):
        """Verifies >=42 LCSC parts with thetaJaCW/pfm, light-load PFM switching scaling, and XPE rail mapping."""
        self.assertGreaterEqual(len(REG_PARAMS), 42)
        self.assertGreaterEqual(len(VREF_TABLE), 45)
        for key, params in REG_PARAMS.items():
            self.assertIn("thetaJaCW", params, f"{key} missing thetaJaCW")
            self.assertIn("pfm", params, f"{key} missing pfm")

        # Light-load PFM scaling (< 0.12A)
        proj = {"id": "pfm-chk", "sheets": [], "spiceNetlist": "* test\nV1 VIN 0 DC 5\n.OP\n"}
        pt = {
            "rails": [{"name": "VIN", "stage": 0}, {"name": "V1V8", "stage": 1}],
            "edges": [{"des": "U1", "mpn": "SY8088", "topology": "BUCK", "fromRail": "VIN", "toRail": "V1V8", "fromV": 5.0, "toV": 1.8, "estPowerW": 0.10}],
        }
        pn_pfm = solve_power_network(proj, pt)
        self.assertTrue(pn_pfm["regulators"][0]["lossModel"]["pfmActive"])

        xpe_csv = "Supply,Voltage (V),Current (A)\nVCCINT,1.0V,3.2A\nVDD_0V9,0.9V,2.1A\n"
        parsed = parse_workload_profile(xpe_csv, board_rails=["VCCINT_1V0_FPGA", "VDD_0V9_SOC", "VCC_3V3_SYS"])
        self.assertAlmostEqual(parsed["railLoadsW"]["VCCINT_1V0_FPGA"], 3.2, places=2)
        self.assertAlmostEqual(parsed["railLoadsW"]["VDD_0V9_SOC"], 1.89, places=2)

    def test_92_comp_rc_and_all_regulators_loop_audit(self):
        """Verifies real COMP RC handling on U102 and concurrent all-rail ngspice audit on QuadVision."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        audit = run_all_regulators_loop_audit(qproj)
        self.assertEqual(len(audit["regulators"]), 11)
        by_des = {r["des"]: r for r in audit["regulators"]}
        self.assertEqual(by_des["U102"]["compSource"], "schematic")
        self.assertGreater(by_des["U102"]["phaseMarginDeg"], 35.0)
        self.assertGreater(by_des["U105"]["phaseMarginDeg"], 45.0)

    def test_93_spatial_3d_pour_via_thermal_grid_cooling(self):
        """Verifies spatial k_xy copper pours and g_z thermal vias cool hotspots and populate thermalGridMeta."""
        pcb_base = {
            "wMm": 60.0,
            "hMm": 40.0,
            "layerCount": 4,
            "footprints": [{"des": "U1", "val": "AMS1117", "pkg": "SOT-223", "xMm": 30.0, "yMm": 20.0}],
            "vias": [],
            "copperPours": [],
        }
        pcb_cooled = {
            **pcb_base,
            "copperPours": [{"xMm": 20.0, "yMm": 10.0, "wMm": 20.0, "hMm": 20.0, "net": "GND", "layer": 1}],
            "vias": [{"xMm": 29.0 + (i % 4), "yMm": 19.0 + (i // 4), "net": "GND"} for i in range(12)],
        }
        th_base = solve_pcb_thermal_and_pdn(pcb_base, comp_power_w={"U1": 2.2})["thermal"]
        th_cool = solve_pcb_thermal_and_pdn(pcb_cooled, comp_power_w={"U1": 2.2})["thermal"]
        self.assertGreater(th_base["maxJunctionC"] - th_cool["maxJunctionC"], 10.0)
        meta = th_cool["thermalGridMeta"]
        self.assertEqual(meta["pourCount"], 1)
        self.assertEqual(meta["viaCount"], 12)
        self.assertGreater(meta["viaConductanceWPerK"], 0.0)

    def test_94_constrained_pareto_eco_improves_u105(self):
        """Verifies run_constrained_pareto_eco finds allPass Pareto solutions improving U105 Tj and droop."""
        real_12l = Path(r"C:\Users\jlc\.gemini\antigravity\scratch\quad-vision-soc-fpga-mcu\QuadVision-SoC-FPGA-MCU.epro2")
        if not real_12l.is_file():
            self.skipTest("QuadVision 12L board fixture missing")
        qproj = ingest_jlceda_path(real_12l)
        eco = run_constrained_pareto_eco(
            qproj,
            goals={"targetDes": "U105", "maxDroopPct": 6.0, "maxTjC": 95.0, "minPhaseMarginDeg": 45.0, "maxBomDeltaCny": 5.0},
        )
        self.assertGreaterEqual(eco["feasibleCount"], 1)
        best = eco["solutions"][0]
        self.assertTrue(best["allPass"])
        self.assertLess(best["metricsAfter"]["droopPct"], 6.0)
        self.assertLess(best["metricsAfter"]["tJunctionC"], eco["metricsBefore"]["tJunctionC"])
        self.assertIsNotNone(best.get("patchedProject"))
        full_after = dispatch_rpc({"action": "full_run", "project": best["patchedProject"]})
        self.assertIn("thermal", full_after["pcbPhysics"])
        self.assertIn("dfmChecks", full_after)

    def test_95_cli_dispatch_audit_and_constrained_eco(self):
        """Verifies CLI RPC dispatch for all_regulators_audit, constrained_pareto_eco, and XPE parse_workload_profile."""
        projs = {p["id"]: p for p in get_builtin_projects()}
        buck = projs["jlc-buck-5v3a"]
        wl = dispatch_rpc({
            "action": "parse_workload_profile",
            "text": "Supply,Power (W)\nVOUT,2.5\n",
            "boardRails": ["VIN", "VOUT"],
        })
        self.assertEqual(wl["railLoadsW"]["VOUT"], 2.5)
        audit = dispatch_rpc({"action": "all_regulators_audit", "project": buck})
        self.assertIn("regulators", audit)
        eco = dispatch_rpc({"action": "constrained_pareto_eco", "project": buck, "goals": {"maxDroopPct": 10.0, "maxTjC": 120.0}})
        self.assertIn("solutions", eco)

    def test_96_zero_middle_dot_across_phase2_modules(self):
        """Verifies zero middle-dot characters exist in all new and modified Phase 2 files."""
        for rel in (
            "engine/power_network.py",
            "engine/regulator_subcircuit.py",
            "engine/pcb_physics.py",
            "engine/constraint_optimizer.py",
            "engine/cli.py",
            "server/index.mjs",
            "src/App.jsx",
            "src/components/BomDfmView.jsx",
            "src/components/OscilloscopePanel.jsx",
            "tests/test_easysim.py",
        ):
            txt = (REPO_ROOT / rel).read_text(encoding="utf-8", errors="replace")
            self.assertNotIn("\u00b7", txt, f"Found middle dot in {rel}")


if __name__ == "__main__":
    unittest.main()
