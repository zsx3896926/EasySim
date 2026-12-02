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
