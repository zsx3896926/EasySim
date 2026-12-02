#!/usr/bin/env python3
"""
EasySim Multi-Turn Autonomous Zero-Violation Verification Agent.
Iteratively executes real multi-physics tool checks (SPICE, 2.5D Thermal, PDN Z(f), Stackup SI, Conducted EMI),
applies verified engineering fixes (Buck topology upgrade, multi-decade MLCC decoupling arrays, trace width tuning),
and signs off via DVT multi-corner verification until violations are cleared.
"""
from __future__ import annotations

import copy
import time
from typing import Any

from engine.dvt_runner import run_dvt_suite
from engine.emc_surge import compute_conducted_emi
from engine.jlc_si import solve_jlc_signal_integrity
from engine.optimizer import _extract_primary_rail, _set_spice_param_line, compute_instant_optimizations
from engine.pcb_physics import solve_pcb_thermal_and_pdn
from engine.spice_solver import run_spice_bundle


def _audit_state(
    project: dict[str, Any],
    netlist_text: str,
    env: dict[str, Any],
    si_cfg: dict[str, Any],
) -> dict[str, Any]:
    amb_c = float(env.get("ambientC", 25.0))
    conv_h = float(env.get("convectionH", 12.5))
    cu_oz = float(env.get("copperOz", 1.0))

    sp = run_spice_bundle(netlist_text, analyses=["OP", "TRAN"], temp_c=amb_c)
    op = sp.get("op", {})
    pcb_res = solve_pcb_thermal_and_pdn(
        project.get("pcb", {}),
        comp_power_w=op.get("componentPowerW", {}),
        comp_current_a=op.get("componentCurrentA", {}),
        ambient_c=amb_c,
        convection_h=conv_h,
        copper_oz=cu_oz,
    )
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
    )
    emi_res = compute_conducted_emi(sp.get("tran", {}), netlist_text)

    max_tj = float(pcb_res["thermal"]["maxJunctionC"])
    pdn_z = pcb_res["pdnImpedance"]
    mismatch = float(si_res["results"]["mismatchPct"])
    rail_n, rail_v = _extract_primary_rail(op.get("nodes", {}))

    violations: list[str] = []
    if max_tj > 95.0:
        violations.append(f"热过载 ({max_tj:.1f}°C > 95°C)")
    if pdn_z["status"] != "PASS":
        violations.append(f"PDN 反谐振超标 ({pdn_z['peakZOhm']}Ω @ {pdn_z['peakFreqMhz']}MHz > {pdn_z['zTargetOhm']}Ω)")
    if mismatch > 6.0:
        violations.append(f"叠层阻抗偏差 ({mismatch}% > 6%)")
    if emi_res["status"] != "PASS":
        violations.append(f"传导 EMI 裕量不足 ({emi_res['marginDb']:+.1f}dB)")

    return {
        "railName": rail_n,
        "railVoltageV": round(rail_v, 3),
        "maxTjC": round(max_tj, 1),
        "pdnPeakZOhm": pdn_z["peakZOhm"],
        "pdnTargetOhm": pdn_z["zTargetOhm"],
        "pdnStatus": pdn_z["status"],
        "siMismatchPct": round(mismatch, 1),
        "siRecWidthMm": si_res["results"]["recommendedWidthMm"],
        "emiMarginDb": emi_res["marginDb"],
        "emiStatus": emi_res["status"],
        "violations": violations,
        "_spice": sp,
        "_pcb": pcb_res,
    }


def run_zero_violation_agent(
    project: dict[str, Any],
    netlist_text: str,
    base_env: dict[str, Any] | None = None,
    base_si: dict[str, Any] | None = None,
    goal_text: str = "",
) -> dict[str, Any]:
    """Autonomous multi-round design fixing agent targeting zero thermal, PDN, SI, and EMI violations."""
    t0 = time.perf_counter()
    work_proj = copy.deepcopy(project)
    work_net = netlist_text
    work_env = dict(base_env or {"ambientC": 25.0, "convectionH": 12.5, "copperOz": 1.0})
    work_si = dict(base_si or work_proj.get("siConfig") or {})

    steps_trace: list[dict[str, Any]] = []

    # Round 1: Initial Multi-Physics Audit
    s0 = _audit_state(work_proj, work_net, work_env, work_si)
    before_summary = {
        "maxTjC": s0["maxTjC"],
        "pdnPeakZOhm": s0["pdnPeakZOhm"],
        "pdnStatus": s0["pdnStatus"],
        "siMismatchPct": s0["siMismatchPct"],
        "emiMarginDb": s0["emiMarginDb"],
        "violations": list(s0["violations"]),
    }
    steps_trace.append({
        "round": 1,
        "tool": "audit_multiphysics",
        "detail": f"发现 {len(s0['violations'])} 项违规: " + (", ".join(s0["violations"]) if s0["violations"] else "基线通过"),
    })

    # Round 2: Thermal / Power Topology Remediation (LDO -> Buck + copper oz)
    if s0["maxTjC"] > 95.0 or "LDO" in work_net.upper() or "AMS1117" in work_net.upper():
        cards = compute_instant_optimizations(work_proj, work_net, work_env, work_si)
        if cards:
            best_act = cards[0]["action"]
            if best_act.get("spiceNetlist"):
                work_net = best_act["spiceNetlist"]
            if best_act.get("pcbEnv"):
                work_env.update(best_act["pcbEnv"])
            if best_act.get("siConfig"):
                work_si.update(best_act["siConfig"])
            s1 = _audit_state(work_proj, work_net, work_env, work_si)
            steps_trace.append({
                "round": 2,
                "tool": "fix_thermal_topology",
                "detail": f"执行 {best_act.get('title', '拓扑切换')} -> 结温 {s0['maxTjC']}°C 降至 {s1['maxTjC']}°C",
            })
        else:
            work_env["copperOz"] = 2.0
            s1 = _audit_state(work_proj, work_net, work_env, work_si)
            steps_trace.append({"round": 2, "tool": "upgrade_copper_2oz", "detail": f"加厚 2oz 铺铜 -> 结温 {s1['maxTjC']}°C"})
    else:
        s1 = s0

    # Round 3: Multi-Decade PDN Decoupling Optimization (eliminate high-frequency anti-resonance peak)
    added_footprints: list[dict[str, Any]] = []
    added_bom: list[dict[str, Any]] = []
    if s1["pdnStatus"] != "PASS":
        w_b = float(work_proj.get("pcb", {}).get("wMm", 50.0))
        h_b = float(work_proj.get("pcb", {}).get("hMm", 35.0))
        existing_des = {str(fp.get("des", "")).upper() for fp in work_proj.get("pcb", {}).get("footprints", [])}
        decoupling_bank = [
            ("C_DEC1", "100n", "0402", "C1525", 0.36, 0.38),
            ("C_DEC2", "100n", "0402", "C1525", 0.42, 0.38),
            ("C_DEC3", "100n", "0402", "C1525", 0.48, 0.38),
            ("C_DEC4", "10n", "0402", "C1525", 0.36, 0.62),
            ("C_DEC5", "10n", "0402", "C1525", 0.42, 0.62),
            ("C_DEC6", "10n", "0402", "C1525", 0.48, 0.62),
            ("C_DEC7", "1u", "0603", "C15849", 0.56, 0.42),
            ("C_DEC8", "1u", "0603", "C15849", 0.56, 0.58),
            ("C_DEC9", "22u", "0805", "C45783", 0.64, 0.50),
        ]
        for d_name, d_val, d_pkg, d_lcsc, fx, fy in decoupling_bank:
            if d_name in existing_des:
                continue
            fp_new = {"des": d_name, "val": d_val, "pkg": d_pkg, "lcsc": d_lcsc, "x": round(w_b * fx, 1), "y": round(h_b * fy, 1), "w": 1.4, "h": 0.8}
            bom_new = {"des": d_name, "val": d_val, "mpn": f"MLCC_{d_val}_{d_pkg}", "pkg": d_pkg, "lcsc": d_lcsc, "qty": 1}
            added_footprints.append(fp_new)
            added_bom.append(bom_new)
            work_proj.setdefault("pcb", {}).setdefault("footprints", []).append(fp_new)
            work_proj.setdefault("bom", []).append(bom_new)

        s2 = _audit_state(work_proj, work_net, work_env, work_si)
        steps_trace.append({
            "round": 3,
            "tool": "optimize_pdn_decoupling",
            "detail": f"增配 {len(added_footprints)} 颗 0402/0603 多十年级去耦矩阵 -> PDN 尖峰 {s1['pdnPeakZOhm']}Ω 降至 {s2['pdnPeakZOhm']}Ω",
        })
    else:
        s2 = s1

    # Round 4: Stackup Trace Width & Conducted EMI Attenuation
    tuned_notes: list[str] = []
    if s2["siMismatchPct"] > 6.0 and s2["siRecWidthMm"] > 0:
        old_w = work_si.get("traceWidthMm", 0.2)
        work_si["traceWidthMm"] = s2["siRecWidthMm"]
        tuned_notes.append(f"阻抗线宽 {old_w}->{s2['siRecWidthMm']}mm")
    if s2["emiStatus"] != "PASS":
        net_emi = _set_spice_param_line(work_net, "C1", "47u")
        if net_emi != work_net:
            work_net = net_emi
            tuned_notes.append("输入滤波 C1 升至 47uF")
    s3 = _audit_state(work_proj, work_net, work_env, work_si)
    if tuned_notes:
        steps_trace.append({
            "round": 4,
            "tool": "tune_stackup_and_emi",
            "detail": f"{' + '.join(tuned_notes)} -> 阻抗偏差 {s3['siMismatchPct']}%, EMI 裕量 {s3['emiMarginDb']:+.1f}dB",
        })

    # Round 5: Final DVT Multi-Corner Signoff
    dvt_res = run_dvt_suite(work_proj, work_net, work_env, work_si, mc_runs=14)
    steps_trace.append({
        "round": 5,
        "tool": "final_dvt_signoff",
        "detail": f"DVT 角点校验 verdict={dvt_res['verdict']} (阶跃跌落 {dvt_res['loadStep']['droopMv']}mV, 良率 {dvt_res['monteCarloYield']['yieldPct']}%)",
    })

    after_summary = {
        "maxTjC": s3["maxTjC"],
        "pdnPeakZOhm": s3["pdnPeakZOhm"],
        "pdnStatus": s3["pdnStatus"],
        "siMismatchPct": s3["siMismatchPct"],
        "emiMarginDb": s3["emiMarginDb"],
        "dvtVerdict": dvt_res["verdict"],
        "violations": list(s3["violations"]),
    }

    return {
        "goal": goal_text or "全物理场零违规自主清零",
        "steps": steps_trace,
        "beforeSummary": before_summary,
        "afterSummary": after_summary,
        "violationsCleared": max(0, len(s0["violations"]) - len(s3["violations"])),
        "remainingViolations": s3["violations"],
        "addedDecouplingCount": len(added_footprints),
        "finalAction": {
            "title": "多轮自主全量清零闭环方案",
            "summary": f"经 {len(steps_trace)} 轮求解闭环：结温 {s0['maxTjC']}°C -> {s3['maxTjC']}°C，PDN 尖峰 {s0['pdnPeakZOhm']}Ω -> {s3['pdnPeakZOhm']}Ω，阻抗偏差 {s3['siMismatchPct']}%",
            "spiceNetlist": work_net,
            "pcbEnv": work_env,
            "siConfig": work_si,
            "addedFootprints": added_footprints,
            "addedBomItems": added_bom,
        },
        "elapsedMs": round((time.perf_counter() - t0) * 1000.0, 2),
    }
