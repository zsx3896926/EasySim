#!/usr/bin/env python3
"""
EasySim Multi-Turn Autonomous Zero-Violation Verification Agent.
Iteratively executes real multi-physics tool checks (SPICE, 2.5D Thermal, PDN Z(f), Stackup SI, Conducted EMI),
applies verified engineering fixes (Buck topology upgrade, multi-decade MLCC decoupling arrays, trace width tuning),
and signs off via DVT multi-corner verification until violations are cleared.
"""
from __future__ import annotations

import copy
import re
import time
from typing import Any

from engine.dvt_runner import run_dvt_suite
from engine.emc_surge import compute_conducted_emi, run_esd_surge_test
from engine.jlc_si import solve_jlc_signal_integrity
from engine.optimizer import _extract_primary_rail, _set_spice_param_line, compute_instant_optimizations
from engine.pcb_physics import solve_pcb_thermal_and_pdn
from engine.spice_solver import run_spice_bundle


def _inject_pi_filter_and_tvs(
    netlist_text: str,
    add_pi_filter: bool,
    add_tvs: bool,
) -> tuple[str, list[str], str]:
    """Injects an input LC Pi-filter (L_EMI + C_EMI) and/or reverse-biased input TVS diode."""
    lines = netlist_text.splitlines()
    out_lines: list[str] = []
    pos_node = "VIN"
    injected_pi = False
    notes: list[str] = []

    for raw in lines:
        s = raw.strip()
        if not injected_pi and s and s[0].upper() == "V" and not s.startswith("*"):
            toks = s.split()
            if len(toks) >= 3:
                pos_node = toks[1]
                if add_pi_filter and "L_EMI" not in netlist_text.upper():
                    raw_node = f"{pos_node}_RAW"
                    # Rewrite positive node to <pos>_RAW while preserving DC/AC/PULSE parameters
                    toks[1] = raw_node
                    out_lines.append(" ".join(toks))
                    out_lines.append(f"L_EMI {raw_node} {pos_node} 10u RSER=0.08")
                    out_lines.append(f"C_EMI {pos_node} 0 22u ESR=0.25 TOL=0.10")
                    injected_pi = True
                    notes.append("输入串联 Pi 型滤波 (L_EMI 10uH + 阻尼 C_EMI 22uF)")
                    continue
        out_lines.append(raw)

    net_out = "\n".join(out_lines)
    if add_tvs and "TVS" not in net_out.upper():
        # Reverse-biased TVS (anode=GND, cathode=pos_node) preserves normal DC rail
        tvs_lines = [f"D_TVS 0 {pos_node} TVS_15V"]
        if ".MODEL TVS_15V" not in net_out.upper():
            tvs_lines.append(".MODEL TVS_15V D(IS=1e-12 N=1.2 RS=0.2)")
        # Insert before dot analysis directives cleanly
        final_lines: list[str] = []
        inserted_tvs = False
        for ln in net_out.splitlines():
            if not inserted_tvs and ln.strip().startswith("."):
                final_lines.extend(tvs_lines)
                inserted_tvs = True
            final_lines.append(ln)
        if not inserted_tvs:
            final_lines.extend(tvs_lines)
        net_out = "\n".join(final_lines)
        notes.append(f"端口并联 8kV TVS ({pos_node}, SMBJ15A)")

    return net_out, notes, pos_node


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
    esd_res = run_esd_surge_test(netlist_text, level_kv=8.0)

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
    if esd_res["status"] != "PASS":
        violations.append(f"8kV ESD 钳位超标 ({esd_res['vClampPeakV']}V > 22V)")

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
        "esdPeakV": esd_res["vClampPeakV"],
        "esdStatus": esd_res["status"],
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
    """Autonomous multi-round design fixing agent targeting zero thermal, PDN, SI, EMI, ESD, and DVT violations."""
    t0 = time.perf_counter()
    work_proj = copy.deepcopy(project)
    work_net = netlist_text
    work_env = dict(base_env or {"ambientC": 25.0, "convectionH": 12.5, "copperOz": 1.0})
    work_si = dict(base_si or work_proj.get("siConfig") or {})

    steps_trace: list[dict[str, Any]] = []
    added_vias: list[list[float]] = []
    added_pours: list[dict[str, Any]] = []
    upgraded_layers: int | None = None

    # Round 1: Initial Multi-Physics Audit
    s0 = _audit_state(work_proj, work_net, work_env, work_si)
    before_summary = {
        "maxTjC": s0["maxTjC"],
        "pdnPeakZOhm": s0["pdnPeakZOhm"],
        "pdnStatus": s0["pdnStatus"],
        "siMismatchPct": s0["siMismatchPct"],
        "emiMarginDb": s0["emiMarginDb"],
        "esdPeakV": s0["esdPeakV"],
        "esdStatus": s0["esdStatus"],
        "violations": list(s0["violations"]),
    }
    steps_trace.append({
        "round": 1,
        "tool": "audit_multiphysics",
        "detail": f"发现 {len(s0['violations'])} 项违规: " + (", ".join(s0["violations"]) if s0["violations"] else "基线通过"),
    })

    # Round 2: Thermal / Power Topology + Thermal Via Stitching + GND Copper Pour + 4L Plane Upgrade
    r2_notes: list[str] = []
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
            r2_notes.append(best_act.get("title", "同步 Buck 拓扑切换"))
    if float(work_env.get("copperOz", 1.0)) < 2.0 and (s0["maxTjC"] > 70.0 or len(s0["violations"]) > 0):
        work_env["copperOz"] = 2.0
        r2_notes.append("2oz 厚铜")

    pcb_dict = work_proj.setdefault("pcb", {})
    w_b = float(pcb_dict.get("wMm", 50.0))
    h_b = float(pcb_dict.get("hMm", 35.0))
    # Stitch 3x3 thermal via matrix under hot ICs & MCU load when via count is sparse
    existing_vias = list(pcb_dict.get("vias") or [])
    if len(existing_vias) < 10:
        target_fps = [fp for fp in pcb_dict.get("footprints", []) if str(fp.get("des", "")).upper() in ("U1", "R_U2", "U2")]
        if not target_fps and pcb_dict.get("footprints"):
            target_fps = [pcb_dict["footprints"][0]]
        for tfp in target_fps:
            cx_f = float(tfp.get("x", w_b * 0.5))
            cy_f = float(tfp.get("y", h_b * 0.5))
            for dx in (-1.6, 0.0, 1.6):
                for dy in (-1.6, 0.0, 1.6):
                    vx = round(max(2.0, min(w_b - 2.0, cx_f + dx)), 2)
                    vy = round(max(2.0, min(h_b - 2.0, cy_f + dy)), 2)
                    via_pt = [vx, vy, 0.3, 0.6]
                    added_vias.append(via_pt)
                    existing_vias.append(via_pt)
        pcb_dict["vias"] = existing_vias
        r2_notes.append(f"缝合 {len(added_vias)} 颗散热过孔")

    existing_pours = list(pcb_dict.get("pours") or [])
    if not existing_pours:
        for lyr_name in ("TopLayer", "BottomLayer"):
            pr = {"layer": lyr_name, "net": "GND", "x0": 2.0, "y0": 2.0, "x1": round(w_b - 2.0, 1), "y1": round(h_b - 2.0, 1)}
            added_pours.append(pr)
            existing_pours.append(pr)
        pcb_dict["pours"] = existing_pours
        r2_notes.append("双面 GND 实心散热铺铜")

    if int(pcb_dict.get("layerCount", 2)) < 4 and (s0["maxTjC"] > 72.0 or s0["siMismatchPct"] > 6.0):
        pcb_dict["layerCount"] = 4
        upgraded_layers = 4
        r2_notes.append("升级 JLC 4层高导热/可控阻抗层压")

    if float(work_env.get("convectionH", 12.5)) < 42.0 and s0["maxTjC"] > 95.0:
        work_env["convectionH"] = 42.0
        r2_notes.append("散热片+强对流散热 (h=42 W/m²K)")

    s1 = _audit_state(work_proj, work_net, work_env, work_si)
    if r2_notes:
        steps_trace.append({
            "round": 2,
            "tool": "fix_thermal_topology",
            "detail": f"{' + '.join(r2_notes)} -> 结温 {s0['maxTjC']}°C 降至 {s1['maxTjC']}°C",
        })

    # Round 3: Multi-Decade PDN Decoupling Optimization (eliminate high-frequency anti-resonance peak)
    added_footprints: list[dict[str, Any]] = []
    added_bom: list[dict[str, Any]] = []
    if s1["pdnStatus"] != "PASS":
        existing_des = {str(fp.get("des", "")).upper() for fp in pcb_dict.get("footprints", [])}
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
            pcb_dict.setdefault("footprints", []).append(fp_new)
            work_proj.setdefault("bom", []).append(bom_new)

        s2 = _audit_state(work_proj, work_net, work_env, work_si)
        steps_trace.append({
            "round": 3,
            "tool": "optimize_pdn_decoupling",
            "detail": f"增配 {len(added_footprints)} 颗 0402/0603 多十年级去耦矩阵 -> PDN 尖峰 {s1['pdnPeakZOhm']}Ω 降至 {s2['pdnPeakZOhm']}Ω",
        })
    else:
        s2 = s1

    # Round 4: Stackup 4L Impedance Matching + Conducted EMI Pi-Filter + 8kV ESD TVS
    tuned_notes: list[str] = []
    if s2["siMismatchPct"] > 6.0:
        if str(work_si.get("stackupId", "")).startswith("JLC-2L") or float(s2["siRecWidthMm"]) > 1.2:
            work_si["stackupId"] = "JLC04161H-7628"
            pcb_dict["layerCount"] = 4
            upgraded_layers = 4
            si_re = solve_jlc_signal_integrity(
                stackup_id="JLC04161H-7628",
                mode=str(work_si.get("mode", "DIFF_MICROSTRIP")),
                trace_w_mm=float(work_si.get("traceWidthMm", 0.22)),
                trace_gap_mm=float(work_si.get("traceGapMm", 0.15)),
                trace_len_mm=float(work_si.get("traceLenMm", 40.0)),
                data_rate_mbps=float(work_si.get("dataRateMbps", 480.0)),
                c_parasitic_pf=float(work_si.get("cParasiticPf", 0.85)),
                target_z_ohm=float(work_si.get("targetZOhm", 50.0)),
            )
            work_si["traceWidthMm"] = si_re["results"]["recommendedWidthMm"]
            tuned_notes.append(f"切换 JLC04161H-7628 4层叠层并匹配线宽 {work_si['traceWidthMm']}mm")
        elif s2["siRecWidthMm"] > 0:
            old_w = work_si.get("traceWidthMm", 0.2)
            work_si["traceWidthMm"] = s2["siRecWidthMm"]
            tuned_notes.append(f"阻抗线宽 {old_w}->{s2['siRecWidthMm']}mm")

    need_pi = s2["emiStatus"] != "PASS"
    need_tvs = s2["esdStatus"] != "PASS"
    if need_pi or need_tvs:
        work_net, emc_notes, _ = _inject_pi_filter_and_tvs(work_net, need_pi, need_tvs)
        tuned_notes.extend(emc_notes)
        existing_des = {str(fp.get("des", "")).upper() for fp in pcb_dict.get("footprints", [])}
        if need_pi and "L_EMI" not in existing_des:
            l_fp = {"des": "L_EMI", "val": "10uH", "pkg": "IND-6045", "lcsc": "C167220", "x": round(w_b * 0.22, 1), "y": round(h_b * 0.42, 1), "w": 4.2, "h": 4.2}
            c_fp = {"des": "C_EMI", "val": "22uF", "pkg": "0805", "lcsc": "C45783", "x": round(w_b * 0.28, 1), "y": round(h_b * 0.62, 1), "w": 2.2, "h": 1.4}
            for fp_i, mpn_i in ((l_fp, "CDRH5D28-100NC"), (c_fp, "CL21A226MAYNNNE")):
                bom_i = {"des": fp_i["des"], "val": fp_i["val"], "mpn": mpn_i, "pkg": fp_i["pkg"], "lcsc": fp_i["lcsc"], "qty": 1}
                added_footprints.append(fp_i)
                added_bom.append(bom_i)
                pcb_dict.setdefault("footprints", []).append(fp_i)
                work_proj.setdefault("bom", []).append(bom_i)
        if need_tvs and "D_TVS" not in existing_des:
            t_fp = {"des": "D_TVS", "val": "SMBJ15A", "pkg": "SMB", "lcsc": "C113587", "x": round(w_b * 0.16, 1), "y": round(h_b * 0.62, 1), "w": 4.4, "h": 3.6}
            t_bom = {"des": "D_TVS", "val": "SMBJ15A", "mpn": "SMBJ15A", "pkg": "SMB", "lcsc": "C113587", "qty": 1}
            added_footprints.append(t_fp)
            added_bom.append(t_bom)
            pcb_dict.setdefault("footprints", []).append(t_fp)
            work_proj.setdefault("bom", []).append(t_bom)

    s3 = _audit_state(work_proj, work_net, work_env, work_si)
    if tuned_notes:
        steps_trace.append({
            "round": 4,
            "tool": "tune_stackup_emi_esd",
            "detail": f"{' + '.join(tuned_notes)} -> 阻抗偏差 {s3['siMismatchPct']}%, EMI {s3['emiMarginDb']:+.1f}dB, ESD {s3['esdPeakV']}V ({s3['esdStatus']})",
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
        "esdPeakV": s3["esdPeakV"],
        "esdStatus": s3["esdStatus"],
        "dvtVerdict": dvt_res["verdict"],
        "violations": list(s3["violations"]),
    }

    final_action: dict[str, Any] = {
        "title": "多轮自主全量清零闭环方案",
        "summary": (
            f"经 {len(steps_trace)} 轮求解闭环：结温 {s0['maxTjC']}°C -> {s3['maxTjC']}°C，"
            f"PDN {s0['pdnPeakZOhm']}Ω -> {s3['pdnPeakZOhm']}Ω，"
            f"EMI {s3['emiMarginDb']:+.1f}dB，ESD {s3['esdPeakV']}V，DVT {dvt_res['verdict']}"
        ),
        "spiceNetlist": work_net,
        "pcbEnv": work_env,
        "siConfig": work_si,
        "addedFootprints": added_footprints,
        "addedBomItems": added_bom,
        "addedVias": added_vias,
        "addedPours": added_pours,
    }
    if upgraded_layers is not None:
        final_action["layerCount"] = upgraded_layers

    return {
        "goal": goal_text or "全物理场零违规自主清零",
        "steps": steps_trace,
        "beforeSummary": before_summary,
        "afterSummary": after_summary,
        "violationsCleared": max(0, len(s0["violations"]) - len(s3["violations"])),
        "remainingViolations": s3["violations"],
        "addedDecouplingCount": len(added_footprints),
        "finalAction": final_action,
        "elapsedMs": round((time.perf_counter() - t0) * 1000.0, 2),
    }
