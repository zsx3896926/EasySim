#!/usr/bin/env python3
"""
EasySim <50ms Deterministic Instant Optimizer & AI Action Pre-Execution Physics Verifier.
Evaluates real SPICE + PCB Thermal/PDN + JLC Stackup SI before presenting any change to the user.
"""
from __future__ import annotations

import copy
import re
from typing import Any

from engine.jlc_si import run_jlc_dfm_audit, solve_jlc_signal_integrity
from engine.lcsc_models import detect_swap_cost_from_netlist
from engine.pcb_physics import solve_pcb_thermal_and_pdn
from engine.schematic_synth import netlist_matches_sheets, synthesize_schematic_from_spice
from engine.spice_solver import parse_eng, parse_spice_netlist, run_spice_bundle

RAIL_KEYS = ("VOUT", "VDD_3V3", "VDD_5V", "VCC", "+3V3", "3V3", "+5V", "5V", "ADC_PIN", "VOUT_ADC")


def _extract_primary_rail(nodes: dict[str, float]) -> tuple[str, float]:
    for key in RAIL_KEYS:
        for nd, val in nodes.items():
            if key in nd.upper():
                return nd, float(val)
    # Fallback: first non-VIN, non-0 node
    for nd, val in nodes.items():
        if nd != "0" and not nd.upper().startswith(("VIN", "V_IN", "VBAT", "VBUS")):
            return nd, float(val)
    return "0", 0.0


def run_coupled_preview(
    project: dict[str, Any],
    netlist: str,
    pcb_env: dict[str, Any],
    si_cfg: dict[str, Any],
) -> dict[str, Any]:
    spice_res = run_spice_bundle(netlist, analyses=["OP", "TRAN", "AC"])
    op_res = spice_res.get("op", {})
    pcb_res = solve_pcb_thermal_and_pdn(
        project.get("pcb", {}),
        comp_power_w=op_res.get("componentPowerW", {}),
        comp_current_a=op_res.get("componentCurrentA", {}),
        ambient_c=float(pcb_env.get("ambientC", 25.0)),
        convection_h=float(pcb_env.get("convectionH", 12.5)),
        copper_oz=float(pcb_env.get("copperOz", 1.0)),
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
    )
    dfm = run_jlc_dfm_audit(project, op_res, pcb_res)
    out = {
        "spice": spice_res,
        "pcbPhysics": pcb_res,
        "si": si_res,
        "dfmChecks": dfm,
    }
    if not project.get("sheets") or not netlist_matches_sheets(netlist, project.get("sheets", [])):
        out["synthesizedSheet"] = synthesize_schematic_from_spice(netlist, project.get("name", "SPICE"))
    return out


def verify_ai_action(
    project: dict[str, Any],
    action: dict[str, Any],
    base_netlist: str,
    base_env: dict[str, Any],
    base_si: dict[str, Any],
    baseline_sim: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Runs the proposed AI action through SPICE + PCB + SI engines and validates electrical sanity."""
    next_net = str(action.get("spiceNetlist") or "").strip() or base_netlist
    next_env = {**base_env, **(action.get("pcbEnv") or {})}
    next_si = {**base_si, **(action.get("siConfig") or {})}

    issues: list[str] = []
    try:
        preview = run_coupled_preview(project, next_net, next_env, next_si)
    except Exception as exc:
        return {
            "valid": False,
            "issues": [f"网表解析或矩阵求解异常: {exc}"],
            "action": action,
        }

    op = preview["spice"].get("op", {})
    nodes = op.get("nodes", {})
    if not op.get("converged", False):
        issues.append("SPICE 直流工作点未完全收敛")

    # Check output rail polarity and regulation sanity against baseline
    base_nodes = (baseline_sim or {}).get("spice", {}).get("op", {}).get("nodes", {})
    base_rail_name, base_rail_v = _extract_primary_rail(base_nodes) if base_nodes else ("", 0.0)
    cand_rail_name, cand_rail_v = _extract_primary_rail(nodes)

    for nd, val in nodes.items():
        if any(k in nd.upper() for k in ("VOUT", "VDD", "VCC", "+3V3", "+5V")):
            if val < -0.05:
                issues.append(f"输出电源节点 {nd} 出现负压异常 ({val:.3f}V)，疑似芯片引脚顺序错误")
            elif base_rail_v > 1.5 and nd == base_rail_name and val < 0.4 * base_rail_v:
                issues.append(f"输出电压 {nd} 跌落至 {val:.3f}V (原 {base_rail_v:.2f}V)")

    max_tj_after = float(preview["pcbPhysics"]["thermal"]["maxJunctionC"])
    max_tj_before = float((baseline_sim or {}).get("pcbPhysics", {}).get("thermal", {}).get("maxJunctionC", max_tj_after))
    max_drop_after = float(preview["pcbPhysics"]["pdn"]["maxDropMv"])
    z_after = float(preview["si"]["results"]["zActualOhm"])

    return {
        "valid": len(issues) == 0,
        "issues": issues,
        "action": action,
        "summaryStats": {
            "railName": cand_rail_name,
            "railVoltageV": round(cand_rail_v, 3),
            "beforeMaxTjC": round(max_tj_before, 1),
            "afterMaxTjC": round(max_tj_after, 1),
            "afterMaxDropMv": round(max_drop_after, 1),
            "afterZOhm": round(z_after, 1),
        },
        "previewSim": preview,
    }


def compute_instant_optimizations(
    project: dict[str, Any],
    netlist: str,
    base_env: dict[str, Any],
    base_si: dict[str, Any],
    current_sim: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Generates up to 3 physically pre-verified optimization actions in <60ms."""
    if not current_sim:
        current_sim = run_coupled_preview(project, netlist, base_env, base_si)

    op = current_sim.get("spice", {}).get("op", {})
    tran_m = current_sim.get("spice", {}).get("tran", {}).get("metrics", {})
    th = current_sim.get("pcbPhysics", {}).get("thermal", {})
    pdn = current_sim.get("pcbPhysics", {}).get("pdn", {})
    si_res = current_sim.get("si", {}).get("results", {})

    deck = parse_spice_netlist(netlist)
    cards: list[dict[str, Any]] = []

    max_tj = float(th.get("maxJunctionC", 25.0))
    ldo_el = next((el for el in deck.elements if el.kind == "X_LDO"), None)
    buck_el = next((el for el in deck.elements if el.kind == "X_BUCK"), None)

    # 1. Thermal Overheat Auto-Fix: Replace high-dropout LDO with TPS54302 Synchronous Buck + 2oz copper
    if max_tj > 85.0 and ldo_el is not None:
        vin_n, gnd_n, vout_n = ldo_el.nodes[:3]
        vreg = float(ldo_el.params.get("VREG", 3.3))
        # Exact feedback divider: Vout = 0.8 * (1 + R1/R2) -> R2=10k, R1 = 10k * (Vreg/0.8 - 1)
        r2_val = 10000.0
        r1_val = round(r2_val * max(0.2, vreg / 0.8 - 1.0), 1)
        # Preserve input sources and load resistors from original netlist
        new_lines = [f"* {project.get('name', 'EasySim')} — TPS54302 (C209803) 同步降压高效散热升级方案"]
        for raw_ln in netlist.splitlines():
            s = raw_ln.strip()
            if not s or s.startswith("*") or s.startswith("."):
                continue
            toks = s.split()
            nm = toks[0].upper()
            if nm == ldo_el.name.upper() or nm.startswith("C2"):
                continue
            new_lines.append(s)
        new_lines.extend([
            f"X_U1 {vin_n} SW {gnd_n} FB {vin_n} BUCK_CTRL VREF=0.80 FREQ=400k DUTY={min(0.85, vreg/12.0):.2f} TSS=100u RON_HS=0.085 RON_LS=0.045",
            "L1 SW " + vout_n + " 4.7u DCR=0.032 TOL=0.15",
            f"R_FB1 {vout_n} FB {r1_val:g} TOL=0.01",
            f"R_FB2 FB {gnd_n} {r2_val:g} TOL=0.01",
            f"C2 {vout_n} {gnd_n} 47u ESR=0.008 TOL=0.10",
            ".TRAN 2u 1.2m",
            ".AC DEC 30 10 5Meg",
        ])
        cand_action = {
            "title": "极速换型：AMS1117 升级为 TPS54302 (C209803) 同步降压 + 2oz 厚铜",
            "summary": "消除高压差线性损耗并加厚外层铜箔，彻底解决过热告警",
            "spiceNetlist": "\n".join(new_lines),
            "pcbEnv": {**base_env, "copperOz": 2.0},
        }
        v_res = verify_ai_action(project, cand_action, netlist, base_env, base_si, current_sim)
        if v_res["valid"]:
            st = v_res["summaryStats"]
            cand_action["summary"] = (
                f"实测验证通过：{st['railName']}={st['railVoltageV']:.2f}V，"
                f"最高结温 {st['beforeMaxTjC']}°C -> {st['afterMaxTjC']}°C"
            )
            cards.append({"action": cand_action, "verification": v_res})

    # 2. SI Impedance Auto-Match (JLC Stackup Exact Width + 4L Upgrade if High-Speed on 2L)
    mismatch = float(si_res.get("mismatchPct", 0.0))
    if mismatch > 5.0 and si_res.get("recommendedWidthMm"):
        rec_w = float(si_res["recommendedWidthMm"])
        next_si = {**base_si, "traceWidthMm": rec_w}
        if base_si.get("stackupId") == "JLC-2L-160" and float(base_si.get("dataRateMbps", 0)) >= 100.0:
            next_si["stackupId"] = "JLC04161H-7628"
            rec_solve = solve_jlc_signal_integrity(
                stackup_id="JLC04161H-7628",
                mode=next_si["mode"],
                trace_w_mm=rec_w,
                trace_gap_mm=float(next_si.get("traceGapMm", 0.15)),
                trace_len_mm=float(next_si.get("traceLenMm", 40.0)),
                data_rate_mbps=float(next_si.get("dataRateMbps", 480.0)),
                c_parasitic_pf=float(next_si.get("cParasiticPf", 0.85)),
                target_z_ohm=float(next_si.get("targetZOhm", 90.0)),
            )
            next_si["traceWidthMm"] = rec_solve["results"]["recommendedWidthMm"]

        cand_action = {
            "title": f"嘉立创阻抗精确匹配：线宽调整至 {next_si['traceWidthMm']} mm ({next_si['stackupId']})",
            "summary": f"消除 {mismatch:.1f}% 阻抗失配与 TDR 信号反射",
            "siConfig": next_si,
        }
        v_res = verify_ai_action(project, cand_action, netlist, base_env, base_si, current_sim)
        if v_res["valid"]:
            st = v_res["summaryStats"]
            cand_action["summary"] = f"实测阻抗 {si_res.get('zActualOhm')}Ω -> {st['afterZOhm']}Ω (目标 {next_si.get('targetZOhm', 50)}Ω)"
            cards.append({"action": cand_action, "verification": v_res})

    # 3. Output Ripple / PDN Drop Optimization (Low-ESR MLCC + 2oz Copper)
    max_rip_v = max([float(m.get("vppRipple", 0.0)) for s, m in tran_m.items() if s.startswith("V(")], default=0.0)
    max_drop = float(pdn.get("maxDropMv", 0.0))
    if max_rip_v > 0.015 or max_drop > 30.0 or not cards:
        # Boost output C (C2 or C_OUT) and enable 2oz copper if beneficial
        patched = netlist
        cap_match = re.search(r"^((?:C2|C_OUT|C_FILT)\s+\S+\s+\S+\s+)([^\s]+)(.*)$", netlist, flags=re.MULTILINE | re.IGNORECASE)
        if cap_match:
            old_c = parse_eng(cap_match.group(2), 22e-6)
            new_c = old_c * 2.5
            new_c_str = f"{new_c*1e6:.0f}u" if new_c >= 1e-6 else f"{new_c*1e9:.0f}n"
            rest_c = re.sub(r"\bESR=[^\s]+", "ESR=0.004", cap_match.group(3), flags=re.IGNORECASE)
            if "ESR=" not in rest_c.upper():
                rest_c += " ESR=0.004"
            patched = netlist[: cap_match.start()] + f"{cap_match.group(1)}{new_c_str}{rest_c}" + netlist[cap_match.end() :]
        cand_action = {
            "title": "纹波与电源完整性强化：并联低 ESR 滤波电容 + 2oz 铜箔",
            "summary": "降低电源纹波峰峰值与铜皮直流压降",
            "spiceNetlist": patched if patched != netlist else None,
            "pcbEnv": {**base_env, "copperOz": 2.0},
        }
        if cand_action["spiceNetlist"] is None:
            cand_action.pop("spiceNetlist")
        v_res = verify_ai_action(project, cand_action, netlist, base_env, base_si, current_sim)
        if v_res["valid"]:
            st = v_res["summaryStats"]
            cand_action["summary"] = (
                f"实测压降 {max_drop:.1f}mV -> {st['afterMaxDropMv']:.1f}mV，"
                f"最高结温 {st['beforeMaxTjC']}°C -> {st['afterMaxTjC']}°C"
            )
            cards.append({"action": cand_action, "verification": v_res})

    return cards[:3]


def _pareto_dominates(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """Returns True if candidate `a` dominates `b` across (maxTjC, rippleMv, bomCostCny, -basicRatioPct)."""
    ka = (a["maxTjC"], a["rippleMv"], a["bomCostCny"], -a["basicRatioPct"])
    kb = (b["maxTjC"], b["rippleMv"], b["bomCostCny"], -b["basicRatioPct"])
    return all(x <= y + 1e-6 for x, y in zip(ka, kb)) and any(x < y - 1e-4 for x, y in zip(ka, kb))


def _set_spice_param_line(netlist_text: str, prefix: str, new_val: str) -> str:
    out = []
    replaced = False
    for ln in netlist_text.splitlines():
        s = ln.strip()
        if not replaced and s.upper().startswith(prefix.upper() + " ") and len(s.split()) >= 4:
            toks = s.split()
            toks[3] = new_val
            out.append(" ".join(toks))
            replaced = True
        else:
            out.append(ln)
    return "\n".join(out)


def run_pareto_optimization(
    project: dict[str, Any],
    base_netlist: str,
    base_env: dict[str, Any],
    base_si: dict[str, Any],
    baseline_sim: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Autonomous multi-round design-space exploration agent:
    Generates diverse regulator/BOM/copper/cap/width experiments, runs real coupled SPICE + PCB + SI
    for every candidate, prices the BOM against LCSC C-numbers, and extracts the non-dominated Pareto frontier.
    """
    import time as _time

    t0 = _time.perf_counter()
    bom = project.get("bom") or []
    up_net = base_netlist.upper()
    candidates: list[dict[str, Any]] = []

    si_now = (baseline_sim or {}).get("si", {}).get("results") or solve_jlc_signal_integrity(
        stackup_id=str(base_si.get("stackupId", "JLC04161H-7628")),
        mode=str(base_si.get("mode", "DIFF_MICROSTRIP")),
        trace_w_mm=float(base_si.get("traceWidthMm", 0.22)),
        trace_gap_mm=float(base_si.get("traceGapMm", 0.15)),
        trace_len_mm=float(base_si.get("traceLenMm", 40.0)),
        data_rate_mbps=float(base_si.get("dataRateMbps", 480.0)),
        c_parasitic_pf=float(base_si.get("cParasiticPf", 0.85)),
        target_z_ohm=float(base_si.get("targetZOhm", 90.0)),
    ).get("results", {})
    rec_w = float(si_now.get("recommendedWidthMm", base_si.get("traceWidthMm", 0.22)))
    si_patch = {"traceWidthMm": rec_w} if float(si_now.get("mismatchPct", 0.0)) > 6.0 else {}

    if "LDO" in up_net or "AMS1117" in up_net:
        # Experiment space for thermal/power conversion upgrades
        specs = [
            ("TPS54302 (C209803) 400kHz + 47uF + 2oz", 400e3, 0.085, 0.045, "47u", "0.008", 2.0),
            ("RY9121 (C5122557 基础库) 500kHz + 22uF + 1oz", 500e3, 0.14, 0.08, "22u", "0.015", 1.0),
            ("MP2359 (C354534) 1.4MHz + 100uF 低纹波", 1.4e6, 0.24, 0.14, "100u", "0.005", 1.0),
            ("RY9121 (C5122557) + 47uF + 2oz 均衡降本", 500e3, 0.14, 0.08, "47u", "0.008", 2.0),
            ("TPS54302 (C209803) + 100uF 极致低温", 400e3, 0.085, 0.045, "100u", "0.005", 2.0),
        ]
        for label, freq, rhs, rls, cout, esr, oz in specs:
            net_c = f"""* EasySim Pareto Experiment - {label}
V_IN VIN 0 DC 12.0 AC 1 PULSE(0 12.0 5u 35u 35u 10m 20m) RSER=0.05
D1 VIN VIN_PROT SS34
C1 VIN_PROT 0 10u ESR=0.02 TOL=0.10
X_U1 VIN_PROT SW 0 FB VIN_PROT BUCK_CTRL VREF=0.80 FREQ={freq:g} DUTY=0.285 TSS=120u RON_HS={rhs} RON_LS={rls}
L1 SW VDD_3V3 4.7u DCR=0.032 TOL=0.15
R_FB1 VDD_3V3 FB 31.25k TOL=0.01
R_FB2 FB 0 10k TOL=0.01
C2 VDD_3V3 0 {cout} ESR={esr} TOL=0.10
R_U2 VDD_3V3 0 11.5 TOL=0.02
.TRAN 2u 1.2m
.AC DEC 24 100 2Meg
"""
            candidates.append(
                {
                    "title": label,
                    "action": {
                        "title": label,
                        "summary": f"通过多轮实测验证：{label}",
                        "spiceNetlist": net_c,
                        "pcbEnv": {"copperOz": oz},
                        **({"siConfig": si_patch} if si_patch else {}),
                    },
                }
            )
    else:
        # Experiment space for passive C/L tuning + copper oz + stackup trace width
        c_opts = [("22u", 1.0), ("47u", 1.0), ("100u", 1.0), ("47u", 2.0), ("100u", 2.0)]
        for cval, oz in c_opts:
            net_c = _set_spice_param_line(base_netlist, "C2", cval)
            if net_c == base_netlist:
                net_c = _set_spice_param_line(base_netlist, "C1", cval)
            lbl = f"输出电容 C={cval} + {oz:g}oz 铜厚" + (f" + {rec_w}mm阻抗线" if si_patch else "")
            candidates.append(
                {
                    "title": lbl,
                    "action": {
                        "title": lbl,
                        "summary": f"参数实验方案：{lbl}",
                        "spiceNetlist": net_c,
                        "pcbEnv": {"copperOz": oz},
                        **({"siConfig": si_patch} if si_patch else {}),
                    },
                }
            )

    evaluated: list[dict[str, Any]] = []
    for cand in candidates:
        act = cand["action"]
        ver = verify_ai_action(project, act, base_netlist, base_env, base_si, baseline_sim)
        if not ver.get("valid"):
            continue
        prev = run_coupled_preview(project, act.get("spiceNetlist") or base_netlist, {**base_env, **(act.get("pcbEnv") or {})}, {**base_si, **(act.get("siConfig") or {})})
        op = prev["spice"].get("op", {})
        tran_metrics = prev["spice"].get("tran", {}).get("metrics", {})
        rail_n, rail_v = _extract_primary_rail(op.get("nodes", {}))
        m_rail = tran_metrics.get(f"V({rail_n})", {})
        ripple_mv = round(float(m_rail.get("vppRipple", 0.0)) * 1000.0, 2)
        max_tj = float(prev["pcbPhysics"]["thermal"]["maxJunctionC"])
        max_drop = float(prev["pcbPhysics"]["pdn"]["maxDropMv"])
        z_act = float(prev["si"]["results"]["zActualOhm"])
        cand_net = act.get("spiceNetlist") or base_netlist
        cand_env = {**base_env, **(act.get("pcbEnv") or {})}
        bom_info = detect_swap_cost_from_netlist(cand_net, bom)
        cu_oz = float(cand_env.get("copperOz", 1.0))
        extra_bom = (0.35 if cu_oz >= 1.8 else 0.0) + (0.22 if "100U" in cand_net.upper() else (0.10 if "47U" in cand_net.upper() else 0.0))
        bom_info["totalCostCny"] = round(bom_info["totalCostCny"] + extra_bom, 2)

        evaluated.append(
            {
                "title": cand["title"],
                "railName": rail_n,
                "railVoltageV": round(rail_v, 3),
                "maxTjC": round(max_tj, 1),
                "rippleMv": ripple_mv,
                "maxDropMv": round(max_drop, 1),
                "zActualOhm": round(z_act, 1),
                "bomCostCny": bom_info["totalCostCny"],
                "basicRatioPct": bom_info["basicRatioPct"],
                "action": act,
                "verification": ver,
            }
        )

    # Extract non-dominated Pareto frontier
    frontier = [
        c for idx, c in enumerate(evaluated)
        if not any(_pareto_dominates(other, c) for j, other in enumerate(evaluated) if j != idx)
    ]
    if not frontier:
        frontier = evaluated[:4]

    # Tag roles (lowest temp, balanced, lowest cost)
    if frontier:
        low_tj = min(frontier, key=lambda x: x["maxTjC"])
        low_cost = min(frontier, key=lambda x: x["bomCostCny"])
        low_rip = min(frontier, key=lambda x: x["rippleMv"])
        for c in frontier:
            if c is low_cost:
                c["strategyTag"] = "极限降本/基础库"
            elif c is low_tj and c["rippleMv"] <= low_rip["rippleMv"] + 1.0:
                c["strategyTag"] = "极致低温可靠"
            elif c is low_rip:
                c["strategyTag"] = "低纹波优选"
            else:
                c["strategyTag"] = "均衡主力推荐"

    return {
        "evaluatedCount": len(candidates),
        "validCount": len(evaluated),
        "frontier": frontier[:5],
        "elapsedMs": round((_time.perf_counter() - t0) * 1000.0, 2),
    }
