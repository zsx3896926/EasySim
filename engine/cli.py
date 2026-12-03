#!/usr/bin/env python3
"""
EasySim CLI & Persistent Warm Physics Worker Daemon.
Commands:
  python engine/cli.py doctor
  python engine/cli.py ingest <path_to_epro2_eprj3_esch2_epcb2_cir>
  python engine/cli.py simulate --project jlc-buck-5v3a
  python engine/cli.py --daemon
"""
from __future__ import annotations

import argparse
import hashlib
import base64
import json
import os
import platform
import shutil
import sys
import traceback
from pathlib import Path
from typing import Any

# Ensure repo root is on sys.path when invoked as `python engine/cli.py`
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import numpy as np
import scipy

from engine.autonomous_agent import run_zero_violation_agent
from engine.auto_fix_loop import run_auto_fix_loop, verify_fix_proposal
from engine.benchmark import run_benchmark_suite
from engine.confidence import assess_confidence
from engine.consistency_checker import check_sequencing_result, run_consistency_checks
from engine.datasheet_parser import parse_datasheet_pdf_or_text
from engine.domain_slicer import slice_project_domains
from engine.dvt_runner import run_dvt_suite
from engine.em_field_2d import solve_2d_em_cross_section
from engine.emc_surge import compute_conducted_emi, run_esd_surge_test
from engine.epro2_writer import compute_eco_diff, export_patched_epro2
from engine.ibis_channel import IBIS_PRESETS, parse_ibis_text, run_ibis_channel_sim
from engine.ir_vision_calibrator import calibrate_thermal_from_ir_image
from engine.jlc_si import JLC_STACKUPS, parse_touchstone_sparam, run_jlc_dfm_audit, solve_jlc_signal_integrity
from engine.jlceda_parser import ingest_jlceda_path
from engine.lcsc_models import estimate_bom_cost_cny, find_lcsc_alternatives
from engine.loop_stability import analyze_digital_bus_timing, compute_loop_stability, run_time_domain_injection_fra
from engine.model_vault import delete_vault_model, get_merged_vendor_spice_lib, list_vault_models, save_vault_model
from engine.ngspice_bridge import compare_solvers_with_ngspice, get_ngspice_info, run_ngspice_batch, run_ngspice_switching_cycle
from engine.optimizer import compute_instant_optimizations, run_pareto_optimization, verify_ai_action
from engine.pcb_crosstalk import analyze_pcb_crosstalk
from engine.pcb_physics import solve_pcb_thermal_and_pdn, solve_pcb_transient_thermal
from engine.pdn_cavity import solve_pdn_cavity_resonance
from engine.constraint_optimizer import run_constrained_pareto_eco
from engine.power_network import parse_workload_profile, solve_power_network
from engine.power_tree import extract_power_tree, extract_regulator_subcircuit, simulate_power_sequencing
from engine.regulator_subcircuit import run_all_regulators_loop_audit
from engine.presets import ensure_sample_epro2_bundle, get_builtin_projects
from engine.schematic_synth import netlist_matches_sheets, synthesize_schematic_from_spice
from engine.sim_calibrator import calibrate_from_measured_csv, calibrate_thermal_from_ir
from engine.spice_solver import run_spice_bundle
from engine.subcircuit_extractor import extract_subcircuit_from_selection


def get_jlc_api_key_status() -> dict[str, Any]:
    if os.environ.get("EASYSIM_OFFLINE") == "1":
        return {"configured": False, "length": 0, "source": "offline",
                "endpoint": "https://claude.jlcops.com/openai/v1/chat/completions"}
    key = os.environ.get("JLC-API-KEY") or os.environ.get("JLC_API_KEY") or ""
    source = "process.env" if key else "missing"
    if not key and platform.system() == "Windows":
        try:
            import winreg

            for root_hive, label in ((winreg.HKEY_CURRENT_USER, "HKCU\\Environment"), (winreg.HKEY_LOCAL_MACHINE, "HKLM\\Environment")):
                subkey = "Environment" if root_hive == winreg.HKEY_CURRENT_USER else r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"
                try:
                    with winreg.OpenKey(root_hive, subkey) as reg_k:
                        val, _ = winreg.QueryValueEx(reg_k, "JLC-API-KEY")
                        if val:
                            key = str(val)
                            source = label
                            break
                except OSError:
                    continue
        except Exception:
            pass
    return {
        "configured": bool(key),
        "length": len(key),
        "source": source,
        "endpoint": "https://claude.jlcops.com/openai/v1/chat/completions",
    }


def run_doctor() -> dict[str, Any]:
    sample_epro2 = ensure_sample_epro2_bundle(REPO_ROOT / "samples")
    ng_info = get_ngspice_info()
    return {
        "ok": True,
        "engine": "EasySim Multi-Physics & JLCEDA Native Engine v1.0",
        "python": sys.version.split()[0],
        "numpy": np.__version__,
        "scipy": scipy.__version__,
        "ngspiceExternal": ng_info.get("path") or shutil.which("ngspice"),
        "ngspice": ng_info,
        "jlcGateway": get_jlc_api_key_status(),
        "builtinProjects": len(get_builtin_projects()),
        "stackups": list(JLC_STACKUPS.keys()),
        "sampleEpro2": str(sample_epro2),
    }


def _stable_json_numbers(value: Any) -> Any:
    # JavaScript serializes an integral float such as 1.0 as 1.
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, list):
        return [_stable_json_numbers(item) for item in value]
    if isinstance(value, dict):
        return {key: _stable_json_numbers(item) for key, item in value.items()}
    return value


def dispatch_rpc(req: dict[str, Any]) -> dict[str, Any]:
    action = str(req.get("action", "")).lower()
    if action == "doctor":
        return run_doctor()

    if action == "ngspice_status":
        return get_ngspice_info()

    if action == "compare_solvers":
        netlist = str(req.get("netlist") or (req.get("project") or {}).get("spiceNetlist") or "")
        return compare_solvers_with_ngspice(
            netlist,
            analyses=req.get("analyses") or ["OP", "TRAN", "AC"],
            extra_models=str(req.get("vendorLib") or ""),
        )

    if action == "presets":
        ensure_sample_epro2_bundle(REPO_ROOT / "samples")
        return {"projects": get_builtin_projects()}

    if action == "ingest":
        target = Path(str(req["path"]))
        return {"project": ingest_jlceda_path(target)}

    if action == "spice":
        netlist = str(req.get("netlist", ""))
        analyses = req.get("analyses") or ["OP", "TRAN", "AC"]
        probe = req.get("probeSignal")
        step_cfg = req.get("stepConfig")
        mc_runs = int(req.get("mcRuns") or 0)
        res = run_spice_bundle(
            netlist,
            analyses=analyses,
            probe_signal=probe,
            step_cfg=step_cfg,
            mc_runs=mc_runs,
            temp_c=float(req.get("tempC", req.get("ambientC", 25.0))),
            vendor_lib=req.get("vendorLib"),
        )
        if str(req.get("solverEngine", "")).lower() == "ngspice-native":
            ng_res = run_ngspice_batch(netlist, analyses=analyses, extra_models=str(req.get("vendorLib") or ""))
            if ng_res and ng_res.get("op", {}).get("converged"):
                res = {**res, **ng_res, "op": {**res.get("op", {}), "nodes": ng_res["op"]["nodes"]}}
        return res

    if action == "pcb":
        pcb = req.get("pcb") or {}
        comp_p = req.get("componentPowerW") or {}
        comp_i = req.get("componentCurrentA") or {}
        amb = float(req.get("ambientC", 25.0))
        conv = float(req.get("convectionH", 12.5))
        oz = float(req.get("copperOz", 1.0))
        return solve_pcb_thermal_and_pdn(pcb, comp_power_w=comp_p, comp_current_a=comp_i, ambient_c=amb, convection_h=conv, copper_oz=oz)

    if action == "si":
        return solve_jlc_signal_integrity(
            stackup_id=str(req.get("stackupId", "JLC04161H-7628")),
            mode=str(req.get("mode", "DIFF_MICROSTRIP")),
            trace_w_mm=float(req.get("traceWidthMm", 0.20)),
            trace_gap_mm=float(req.get("traceGapMm", 0.15)),
            trace_len_mm=float(req.get("traceLenMm", 45.0)),
            data_rate_mbps=float(req.get("dataRateMbps", 480.0)),
            c_parasitic_pf=float(req.get("cParasiticPf", 0.85)),
            target_z_ohm=float(req.get("targetZOhm", 90.0)),
            via_transitions=int(req.get("viaTransitions", 0)),
            stub_mm=float(req.get("stubMm", 0.0)),
            custom_sparams=req.get("customSParams"),
        )

    if action == "full_run":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        analyses = req.get("analyses") or ["OP", "TRAN", "AC"]
        mc_runs = int(req.get("mcRuns") or 0)
        step_cfg = req.get("stepConfig")
        amb_c = float(req.get("ambientC", 25.0))
        conv_h = float(req.get("convectionH", 12.5))
        cu_oz = float(req.get("copperOz", 1.0))
        vault_lib = get_merged_vendor_spice_lib()
        req_vendor = str(req.get("vendorLib") or "")
        vendor_lib = "\n".join(s for s in (vault_lib, req_vendor) if s.strip()) or None
        vault_model_count = sum(
            1
            for m in list_vault_models()
            if not str(m.get("id", "")).startswith("seed-") and str(m.get("spiceText") or "").strip()
        )

        spice_res = run_spice_bundle(
            netlist,
            analyses=analyses,
            probe_signal=req.get("probeSignal"),
            step_cfg=step_cfg,
            mc_runs=mc_runs,
            temp_c=amb_c,
            vendor_lib=vendor_lib,
        )
        if str(req.get("solverEngine", "")).lower() == "ngspice-native":
            ng_res = run_ngspice_batch(netlist, analyses=analyses, extra_models=str(vendor_lib or ""))
            if ng_res and ng_res.get("op", {}).get("converged"):
                spice_res = {
                    **spice_res,
                    "solverBackend": "ngspice-native",
                    "ngspiceVersion": ng_res.get("ngspiceVersion"),
                    "op": {**spice_res.get("op", {}), "nodes": ng_res["op"]["nodes"]},
                    "tran": ng_res.get("tran") or spice_res.get("tran"),
                    "ac": ng_res.get("ac") or spice_res.get("ac"),
                }
        op_res = spice_res.get("op", {})
        pt = extract_power_tree(project, netlist, op_res.get("nodes"))
        pn = solve_power_network(project, pt, req.get("railLoadsW"), req.get("rootVoltages"), req.get("regulatorParams")) if pt.get("edges") else None

        def _merge_pn_powers(base_pw: dict[str, Any]) -> tuple[dict[str, float], dict[str, str]]:
            eff = {str(k): float(v) for k, v in (base_pw or {}).items()}
            tags: dict[str, str] = {}
            if pn:
                for reg in pn.get("regulators") or []:
                    r_des = str(reg.get("des") or "")
                    existing = eff.get(r_des, eff.get(f"X{r_des}", eff.get(f"X_{r_des}", 0.0)))
                    if existing <= 0.0 and float(reg.get("pLossW") or 0.0) > 0.0:
                        eff[r_des] = float(reg["pLossW"])
                        tags[r_des] = "powerNetwork"
            return eff, tags

        comp_pw_eff, pw_tags = _merge_pn_powers(op_res.get("componentPowerW", {}))
        pcb_geom = project.get("pcb", {})
        pcb_res = solve_pcb_thermal_and_pdn(
            pcb_geom,
            comp_power_w=comp_pw_eff,
            comp_current_a=op_res.get("componentCurrentA", {}),
            ambient_c=amb_c,
            convection_h=conv_h,
            copper_oz=cu_oz,
            power_source_tags=pw_tags,
        )
        tj_1 = float(pcb_res["thermal"]["maxJunctionC"])
        et_info = {"coupled": False, "iterations": 1, "initialTjC": tj_1, "convergedTjC": tj_1, "deltaTjC": 0.0}
        if tj_1 - amb_c > 25.0:
            t_si_eff = min(175.0, amb_c + 0.65 * (tj_1 - amb_c))
            sp_feedback = run_spice_bundle(netlist, analyses=["OP"], temp_c=t_si_eff, vendor_lib=vendor_lib)
            op_fb = sp_feedback.get("op", {})
            reg_temps_fb = {
                str(h["des"]): float(h["tJunctionC"])
                for h in (pcb_res.get("thermal", {}).get("hotspots") or [])
                if h.get("des") and h.get("tJunctionC") is not None
            }
            if pt.get("edges"):
                pn = solve_power_network(
                    project,
                    pt,
                    req.get("railLoadsW"),
                    req.get("rootVoltages"),
                    req.get("regulatorParams"),
                    reg_temps_c=reg_temps_fb,
                )
            comp_pw_fb, pw_tags_fb = _merge_pn_powers(op_fb.get("componentPowerW", {}))
            pcb_fb = solve_pcb_thermal_and_pdn(
                pcb_geom,
                comp_power_w=comp_pw_fb,
                comp_current_a=op_fb.get("componentCurrentA", {}),
                ambient_c=amb_c,
                convection_h=conv_h,
                copper_oz=cu_oz,
                power_source_tags=pw_tags_fb,
            )
            tj_2 = float(pcb_fb["thermal"]["maxJunctionC"])
            pcb_res = pcb_fb
            et_info = {
                "coupled": True,
                "powerNetworkCoupled": bool(pn),
                "iterations": 2,
                "initialTjC": round(tj_1, 2),
                "convergedTjC": round(tj_2, 2),
                "deltaTjC": round(tj_2 - tj_1, 2),
            }

        if pn:
            op_nodes_u = {str(k).upper(): float(v) for k, v in (op_res.get("nodes") or {}).items()}
            pn_rails = pn.get("rails") or {}
            for r in pt.get("rails") or []:
                rn = str(r.get("name") or "")
                op_v = op_nodes_u.get(rn.upper())
                if (op_v is None or op_v <= 0.3) and rn in pn_rails:
                    r["voltageV"] = pn_rails[rn]["voltageV"]
                    r["voltageSource"] = "powerNet"
            for e in pt.get("edges") or []:
                tr = str(e.get("toRail") or "")
                op_v = op_nodes_u.get(tr.upper())
                if (op_v is None or op_v <= 0.3) and tr in pn_rails:
                    e["toV"] = pn_rails[tr]["voltageV"]
                    e["toVSource"] = "powerNet"

        si_cfg = req.get("siConfig") or project.get("siConfig") or {}
        si_res = solve_jlc_signal_integrity(
            stackup_id=str(si_cfg.get("stackupId", "JLC04161H-7628")),
            mode=str(si_cfg.get("mode", "DIFF_MICROSTRIP")),
            trace_w_mm=float(si_cfg.get("traceWidthMm", 0.22)),
            trace_gap_mm=float(si_cfg.get("traceGapMm", 0.15)),
            trace_len_mm=float(si_cfg.get("traceLenMm", 40.0)),
            data_rate_mbps=float(si_cfg.get("dataRateMbps", 480.0)),
            c_parasitic_pf=float(si_cfg.get("cParasiticPf", 0.85)),
            target_z_ohm=float(si_cfg.get("targetZOhm", 90.0)),
            via_transitions=int(si_cfg.get("viaTransitions", 0)),
            stub_mm=float(si_cfg.get("stubMm", 0.0)),
            custom_sparams=req.get("customSParams") or si_cfg.get("customSParams"),
        )
        dfm = run_jlc_dfm_audit(project, op_res, pcb_res)
        pcb_env = {"ambientC": amb_c, "convectionH": conv_h, "copperOz": cu_oz}
        et_info["tsdTripped"] = bool(op_res.get("tsdTripped", False))
        loop_stab = None
        cand_regs = [
            r for r in ((pn or {}).get("regulators") or []) if r.get("topology") in ("BUCK", "PMIC")
        ]
        if cand_regs:
            cand_regs.sort(key=lambda r: -float(r.get("pOutW") or 0.0))
            top_reg_des = str(cand_regs[0]["des"])
        elif pt.get("edges"):
            buck_edges = [e for e in pt["edges"] if str(e.get("topology") or "").upper() in ("BUCK", "PMIC")]
            top_reg_des = str((buck_edges or pt["edges"])[0]["des"])
        else:
            top_reg_des = ""
        if top_reg_des:
            try:
                sub_loop = extract_regulator_subcircuit(
                    project,
                    top_reg_des,
                    netlist_text=netlist,
                    rail_loads_w=req.get("railLoadsW"),
                    include_load_step=True,
                )
                loop_stab = sub_loop.get("loopStability")
            except Exception:
                loop_stab = None
        if not loop_stab:
            loop_stab = compute_loop_stability(netlist)

        out_full = {
            "spice": spice_res,
            "pcbPhysics": pcb_res,
            "electroThermal": et_info,
            "si": si_res,
            "emField2d": solve_2d_em_cross_section(
                stackup_id=str(si_cfg.get("stackupId", "JLC04161H-7628")),
                mode=str(si_cfg.get("mode", "DIFF_MICROSTRIP")),
                trace_w_mm=float(si_cfg.get("traceWidthMm", 0.22)),
                trace_gap_mm=float(si_cfg.get("traceGapMm", 0.15)),
                nx=64,
                ny=36,
            ),
            "crosstalk": analyze_pcb_crosstalk(
                pcb_geom,
                stackup_id=str(si_cfg.get("stackupId", "JLC04161H-7628")),
                data_rate_mbps=float(si_cfg.get("dataRateMbps", 480.0)),
            ),
            "emi": compute_conducted_emi(spice_res.get("tran", {}), netlist),
            "loopStability": loop_stab,
            "busTiming": analyze_digital_bus_timing(project, netlist),
            "domains": slice_project_domains(project, netlist),
            "powerTree": pt,
            "powerNetwork": pn,
            "dfmChecks": dfm,
            "bomCost": estimate_bom_cost_cny(project.get("bom") or []),
            "bomAlternatives": find_lcsc_alternatives(project.get("bom") or []),
            "ecoDiff": compute_eco_diff(project, netlist, pcb_env, si_cfg),
            "evidenceInputs": {
                "netlistSha256": hashlib.sha256(netlist.encode("utf-8")).hexdigest(),
                "geometrySha256": hashlib.sha256(json.dumps(
                    _stable_json_numbers({"pcb": pcb_geom, "sheets": project.get("sheets", []), "bom": project.get("bom", [])}),
                    sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest(),
                "vendorLibrarySha256": hashlib.sha256(vendor_lib.encode("utf-8")).hexdigest() if vendor_lib else None,
                "ambientC": amb_c,
                "convectionH": conv_h,
                "copperOz": cu_oz,
                "spiceTemperatureC": spice_res.get("tempC"),
                "analyses": analyses,
                "si": si_cfg,
                "railLoadsW": req.get("railLoadsW") or {},
                "stackupSource": "request" if req.get("siConfig") else "project/default",
            },
            "modelSources": {
                "vaultModelCount": vault_model_count,
                "requestVendorLib": bool(req_vendor.strip()),
            },
        }
        out_full["confidence"] = assess_confidence(out_full, netlist_text=netlist)
        out_full["consistency"] = run_consistency_checks(out_full, project)
        if not project.get("sheets") or not netlist_matches_sheets(netlist, project.get("sheets", [])):
            out_full["synthesizedSheet"] = synthesize_schematic_from_spice(netlist, project.get("name", "SPICE"))
        return out_full

    if action == "instant_optimize":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        base_env = {
            "ambientC": float(req.get("ambientC", 25.0)),
            "convectionH": float(req.get("convectionH", 12.5)),
            "copperOz": float(req.get("copperOz", 1.0)),
        }
        base_si = req.get("siConfig") or project.get("siConfig") or {}
        cards = compute_instant_optimizations(project, netlist, base_env, base_si, req.get("currentSim"))
        return {"cards": cards}

    if action == "pareto_optimize":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        base_env = {
            "ambientC": float(req.get("ambientC", 25.0)),
            "convectionH": float(req.get("convectionH", 12.5)),
            "copperOz": float(req.get("copperOz", 1.0)),
        }
        base_si = req.get("siConfig") or project.get("siConfig") or {}
        return run_pareto_optimization(project, netlist, base_env, base_si, req.get("currentSim"))

    if action == "extract_subcircuit":
        project = req.get("project") or {}
        sheet_idx = int(req.get("sheetIndex", 0))
        selected_des = req.get("selectedDes") or []
        ext = extract_subcircuit_from_selection(project, sheet_idx, selected_des)
        spice_res = run_spice_bundle(ext["netlist"], analyses=["OP", "TRAN", "AC"])
        return {**ext, "spice": spice_res}

    if action == "export_epro2":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        pcb_env = {
            "ambientC": float(req.get("ambientC", 25.0)),
            "convectionH": float(req.get("convectionH", 12.5)),
            "copperOz": float(req.get("copperOz", 1.0)),
        }
        si_cfg = req.get("siConfig") or project.get("siConfig") or {}
        out_p = Path(req["outputPath"]) if req.get("outputPath") else None
        return export_patched_epro2(project, netlist, pcb_env, si_cfg, output_path=out_p)

    if action == "verify_action":
        project = req.get("project") or {}
        action_obj = req.get("proposedAction") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        base_env = {
            "ambientC": float(req.get("ambientC", 25.0)),
            "convectionH": float(req.get("convectionH", 12.5)),
            "copperOz": float(req.get("copperOz", 1.0)),
        }
        base_si = req.get("siConfig") or project.get("siConfig") or {}
        return verify_ai_action(project, action_obj, netlist, base_env, base_si, req.get("currentSim"))

    if action == "run_dvt":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        base_env = {
            "ambientC": float(req.get("ambientC", 25.0)),
            "convectionH": float(req.get("convectionH", 12.5)),
            "copperOz": float(req.get("copperOz", 1.0)),
        }
        base_si = req.get("siConfig") or project.get("siConfig") or {}
        return run_dvt_suite(
            project,
            netlist,
            base_env,
            base_si,
            mc_runs=int(req.get("mcRuns", 24)),
            vendor_lib=req.get("vendorLib"),
        )

    if action == "parse_datasheet":
        b64 = req.get("pdfBase64") or ""
        raw_bytes = base64.b64decode(b64) if b64 else None
        return parse_datasheet_pdf_or_text(
            raw_bytes=raw_bytes,
            text=str(req.get("text") or ""),
            filename=str(req.get("filename") or "datasheet.pdf"),
        )

    if action == "parse_touchstone":
        return parse_touchstone_sparam(
            str(req.get("text") or ""),
            filename=str(req.get("filename") or "channel.s2p"),
        )

    if action == "eco_diff":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        pcb_env = {
            "ambientC": float(req.get("ambientC", 25.0)),
            "convectionH": float(req.get("convectionH", 12.5)),
            "copperOz": float(req.get("copperOz", 1.0)),
        }
        return compute_eco_diff(project, netlist, pcb_env, req.get("siConfig") or {})

    if action == "bom_alternatives":
        project = req.get("project") or {}
        return {"alternatives": find_lcsc_alternatives(project.get("bom") or req.get("bom") or [])}

    if action == "esd_surge":
        netlist = str(req.get("netlist") or (req.get("project") or {}).get("spiceNetlist") or "")
        return run_esd_surge_test(
            netlist,
            level_kv=float(req.get("levelKv", 8.0)),
            standard=str(req.get("standard", "IEC61000-4-2")),
        )

    if action == "calibrate_csv":
        netlist = str(req.get("netlist") or (req.get("project") or {}).get("spiceNetlist") or "")
        csv_text = str(req.get("csvText") or "")
        return calibrate_from_measured_csv(netlist, csv_text, signal_name=req.get("signalName"))

    if action == "autonomous_fix":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        base_env = {
            "ambientC": float(req.get("ambientC", 25.0)),
            "convectionH": float(req.get("convectionH", 12.5)),
            "copperOz": float(req.get("copperOz", 1.0)),
        }
        base_si = req.get("siConfig") or project.get("siConfig") or {}
        return run_zero_violation_agent(
            project,
            netlist,
            base_env=base_env,
            base_si=base_si,
            goal_text=str(req.get("goal") or ""),
        )

    if action == "loop_stability":
        netlist = str(req.get("netlist") or (req.get("project") or {}).get("spiceNetlist") or "")
        return compute_loop_stability(netlist)

    if action == "bus_timing":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        return analyze_digital_bus_timing(
            project,
            netlist,
            bus_type=str(req.get("busType") or "I2C_FAST"),
            r_pullup_ohm=float(req.get("rPullupOhm", 4700.0)),
            c_bus_pf=float(req.get("cBusPf", 45.0)),
        )

    if action == "pcb_crosstalk":
        project = req.get("project") or {}
        pcb = req.get("pcb") or project.get("pcb") or {}
        si_cfg = req.get("siConfig") or project.get("siConfig") or {}
        return analyze_pcb_crosstalk(
            pcb,
            stackup_id=str(si_cfg.get("stackupId", "JLC04161H-7628")),
            data_rate_mbps=float(si_cfg.get("dataRateMbps", 480.0)),
            v_swing_v=float(req.get("vSwingV", 3.3)),
        )

    if action == "slice_domains":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        return {"domains": slice_project_domains(project, netlist)}

    if action == "calibrate_thermal":
        project = req.get("project") or {}
        pcb = req.get("pcb") or project.get("pcb") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        comp_p = req.get("componentPowerW")
        comp_i = req.get("componentCurrentA")
        if comp_p is None:
            sp_op = run_spice_bundle(netlist, analyses=["OP"], temp_c=float(req.get("ambientC", 25.0))).get("op", {})
            comp_p = sp_op.get("componentPowerW", {})
            comp_i = sp_op.get("componentCurrentA", {})
        return calibrate_thermal_from_ir(
            pcb,
            comp_p,
            comp_i or {},
            measured_temp_c=float(req.get("measuredTempC", 45.0)),
            target_des=str(req.get("targetDes") or ""),
            ambient_c=float(req.get("ambientC", 25.0)),
            copper_oz=float(req.get("copperOz", 1.0)),
            initial_h=float(req.get("convectionH", 12.5)),
        )

    if action == "em_field_2d":
        return solve_2d_em_cross_section(
            stackup_id=str(req.get("stackupId", "JLC04161H-7628")),
            mode=str(req.get("mode", "DIFF_MICROSTRIP")),
            trace_w_mm=float(req.get("traceWidthMm", 0.22)),
            trace_gap_mm=float(req.get("traceGapMm", 0.15)),
            nx=int(req.get("nx", 84)),
            ny=int(req.get("ny", 44)),
        )

    if action == "time_domain_fra":
        netlist = str(req.get("netlist") or (req.get("project") or {}).get("spiceNetlist") or "")
        return run_time_domain_injection_fra(netlist, points=int(req.get("points", 7)))

    if action == "calibrate_thermal_image":
        project = req.get("project") or {}
        pcb = req.get("pcb") or project.get("pcb") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        b64 = str(req.get("imageBase64") or "")
        if "," in b64:
            b64 = b64.split(",", 1)[1]
        img_bytes = base64.b64decode(b64) if b64 else b""
        comp_p = req.get("componentPowerW")
        comp_i = req.get("componentCurrentA")
        if comp_p is None:
            sp_op = run_spice_bundle(netlist, analyses=["OP"], temp_c=float(req.get("ambientC", 25.0))).get("op", {})
            comp_p = sp_op.get("componentPowerW", {})
            comp_i = sp_op.get("componentCurrentA", {})
        return calibrate_thermal_from_ir_image(
            img_bytes,
            pcb,
            comp_p,
            comp_i or {},
            min_temp_c=float(req.get("minTempC", 24.0)),
            max_temp_c=float(req.get("maxTempC", 85.0)),
            colormap=str(req.get("colormap", "ironbow")),
            ambient_c=float(req.get("ambientC", 25.0)),
            copper_oz=float(req.get("copperOz", 1.0)),
            initial_h=float(req.get("convectionH", 12.5)),
        )

    if action == "ibis_channel":
        custom_ibis = None
        if req.get("ibisText"):
            custom_ibis = parse_ibis_text(str(req["ibisText"]), filename=str(req.get("filename") or "custom.ibs"))
        elif req.get("customIbis"):
            custom_ibis = req["customIbis"]
        return {
            **run_ibis_channel_sim(
                stackup_id=str(req.get("stackupId", "JLC04161H-7628")),
                mode=str(req.get("mode", "DIFF_MICROSTRIP")),
                trace_w_mm=float(req.get("traceWidthMm", 0.22)),
                trace_gap_mm=float(req.get("traceGapMm", 0.15)),
                trace_len_mm=float(req.get("traceLenMm", 45.0)),
                data_rate_mbps=float(req["dataRateMbps"]) if req.get("dataRateMbps") else None,
                ibis_preset=str(req.get("ibisPreset", "MIPI_DPHY_1G5")),
                custom_ibis=custom_ibis,
                ctle_boost_db=float(req["ctleBoostDb"]) if req.get("ctleBoostDb") is not None else None,
                dfe_tap1=float(req["dfeTap1"]) if req.get("dfeTap1") is not None else None,
                via_transitions=int(req.get("viaTransitions", 0)),
                stub_mm=float(req.get("stubMm", 0.0)),
            ),
            "availablePresets": [{"id": k, "name": v["name"], "rateMbps": v["defaultRateMbps"]} for k, v in IBIS_PRESETS.items()],
        }

    if action == "ngspice_switching":
        netlist = str(req.get("netlist") or (req.get("project") or {}).get("spiceNetlist") or "")
        res = run_ngspice_switching_cycle(netlist)
        if not res:
            return {"available": False, "summary": "ngspice 逐周期开关仿真未完成"}
        return {"available": True, **res}

    if action == "pcb_transient_thermal":
        project = req.get("project") or {}
        pcb = req.get("pcb") or project.get("pcb") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        comp_p = req.get("componentPowerW")
        if comp_p is None:
            sp_op = run_spice_bundle(netlist, analyses=["OP"], temp_c=float(req.get("ambientC", 25.0))).get("op", {})
            comp_p = sp_op.get("componentPowerW", {})
        return solve_pcb_transient_thermal(
            pcb,
            comp_power_w=comp_p,
            ambient_c=float(req.get("ambientC", 25.0)),
            convection_h=float(req.get("convectionH", 12.5)),
            copper_oz=float(req.get("copperOz", 1.0)),
            duration_s=float(req.get("durationS", 24.0)),
            pulse_mult=float(req.get("pulseMult", 1.0)),
            pulse_start_s=float(req.get("pulseStartS", 6.0)),
            pulse_dur_s=float(req.get("pulseDurS", 3.0)),
        )

    if action == "power_tree":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        op_nodes = req.get("opNodes")
        if op_nodes is None and netlist:
            op_nodes = run_spice_bundle(netlist, analyses=["OP"]).get("op", {}).get("nodes")
        return extract_power_tree(project, netlist, op_nodes=op_nodes)

    if action == "extract_regulator_subcircuit":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        reg_des = str(req.get("regulatorDes") or req.get("des") or "")
        res = extract_regulator_subcircuit(
            project,
            reg_des,
            netlist_text=netlist,
            rail_loads_w=req.get("railLoadsW"),
            include_load_step=True,
        )
        return res

    if action == "parse_workload_profile":
        return parse_workload_profile(str(req.get("text") or ""), board_rails=req.get("boardRails"))

    if action == "all_regulators_audit":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        return run_all_regulators_loop_audit(
            project,
            netlist_text=netlist,
            rail_loads_w=req.get("railLoadsW"),
        )

    if action == "constrained_pareto_eco":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        return run_constrained_pareto_eco(
            project,
            netlist_text=netlist,
            goals=req.get("goals"),
            rail_loads_w=req.get("railLoadsW"),
            pcb_env=req.get("pcbEnv"),
        )

    if action == "power_network":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        op_nodes = req.get("opNodes")
        if op_nodes is None and netlist:
            op_nodes = run_spice_bundle(netlist, analyses=["OP"]).get("op", {}).get("nodes")
        pt = req.get("powerTree") or extract_power_tree(project, netlist, op_nodes=op_nodes)
        return solve_power_network(project, pt, req.get("railLoadsW"), req.get("rootVoltages"), req.get("regulatorParams"))

    if action == "power_sequencing":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        pt = req.get("powerTree") or extract_power_tree(project, netlist)
        pn = req.get("powerNetwork") or (solve_power_network(project, pt) if pt.get("edges") else None)
        seq_res = simulate_power_sequencing(
            pt,
            project=project if project.get("sheets") else None,
            enable_timing_ms=req.get("enableTimingMs"),
            power_network=pn,
        )
        seq_res["confidence"] = {
            "level": "LOW",
            "errorBand": "时序 +-40%",
            "note": "含固件使能假设与行为级 RC 软启动模型" if any(c.get("id") == "SEQ-ASSUMPTIONS" and "假设" in str(c.get("detail")) for c in seq_res.get("checks", [])) else "行为级 RC 软启动与 EN/PG 硬件逻辑仿真",
        }
        seq_res["consistency"] = check_sequencing_result(seq_res)
        return seq_res

    if action == "benchmark_suite":
        return run_benchmark_suite(baseline_only=bool(req.get("baselineOnly")))

    if action == "auto_fix_loop":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        return run_auto_fix_loop(
            project,
            netlist,
            enable_timing_ms=req.get("enableTimingMs"),
            max_iter=int(req.get("maxIter", 4)),
        )

    if action == "verify_fix_proposal":
        project = req.get("project") or {}
        netlist = str(req.get("netlist") or project.get("spiceNetlist") or "")
        return verify_fix_proposal(
            project,
            netlist,
            enable_timing_ms=req.get("enableTimingMs"),
            changes=req.get("changes") or [],
            target_finding_ids=req.get("targetFindingIds"),
            proposer=str(req.get("proposer") or "llm"),
            round_idx=int(req.get("round", 0)),
        )

    if action == "pdn_cavity":
        project = req.get("project") or {}
        pcb = req.get("pcb") or project.get("pcb") or {}
        si_cfg = req.get("siConfig") or project.get("siConfig") or {}
        return solve_pdn_cavity_resonance(
            pcb,
            stackup_id=str(req.get("stackupId") or si_cfg.get("stackupId", "JLC04161H-7628")),
            via_drill_mm=float(req.get("viaDrillMm", 0.25)),
            antipad_mm=float(req.get("antipadMm", 0.65)),
            via_len_mm=float(req.get("viaLenMm", 1.60)),
        )

    if action == "vault_list":
        return {"models": list_vault_models(), "mergedSpiceLib": get_merged_vendor_spice_lib()}

    if action == "vault_save":
        rec = save_vault_model(req.get("model") or req)
        return {"saved": rec, "models": list_vault_models()}

    if action == "vault_delete":
        models = delete_vault_model(str(req.get("id") or ""))
        return {"models": models}

    raise ValueError(f"Unknown RPC action: {action}")


def run_daemon_loop():
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    # Signal ready line
    sys.stdout.write(json.dumps({"ready": True}, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            payload = json.loads(line)
            req_id = payload.get("id")
            res = dispatch_rpc(payload)
            out = {"id": req_id, "ok": True, "data": res}
        except Exception as exc:
            out = {"id": req_id, "ok": False, "error": str(exc), "trace": traceback.format_exc(limit=4)}
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def main():
    if "--daemon" in sys.argv:
        run_daemon_loop()
        return

    parser = argparse.ArgumentParser(description="EasySim Physics & JLCEDA CLI")
    sub = parser.add_subparsers(dest="cmd")
    sub.add_parser("doctor", help="Check Python/NumPy/SciPy & JLC-API-KEY environment")
    p_ing = sub.add_parser("ingest", help="Parse a JLCEDA .epro2/.eprj3/.esch2/.epcb2/.cir file")
    p_ing.add_argument("path", help="Target path")
    p_sim = sub.add_parser("simulate", help="Run full multi-physics simulation on a project ID")
    p_sim.add_argument("--project", default="jlc-buck-5v3a", help="Builtin project ID")

    args = parser.parse_args()
    if args.cmd == "doctor" or not args.cmd:
        print(json.dumps(run_doctor(), ensure_ascii=False, indent=2))
    elif args.cmd == "ingest":
        proj = ingest_jlceda_path(Path(args.path))
        print(json.dumps({"id": proj["id"], "name": proj["name"], "sheets": len(proj["sheets"]), "bomCount": len(proj["bom"]), "pcbLayers": proj["pcb"]["layerCount"]}, ensure_ascii=False, indent=2))
    elif args.cmd == "simulate":
        projs = {p["id"]: p for p in get_builtin_projects()}
        proj = projs.get(args.project)
        if not proj:
            raise SystemExit(f"Unknown project: {args.project}. Choices: {list(projs.keys())}")
        res = dispatch_rpc({"action": "full_run", "project": proj})
        summary = {
            "project": proj["id"],
            "opNodes": res["spice"]["op"]["nodes"],
            "totalPowerW": res["spice"]["op"]["totalPowerW"],
            "maxJunctionC": res["pcbPhysics"]["thermal"]["maxJunctionC"],
            "maxDropMv": res["pcbPhysics"]["pdn"]["maxDropMv"],
            "zActualOhm": res["si"]["results"]["zActualOhm"],
            "dfmStatuses": [c["status"] for c in res["dfmChecks"]],
        }
        print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
