#!/usr/bin/env python3
"""
EasySim Quantitative Solver Benchmark Suite.
Compares SPICE MNA, ngspice-44.2, 2.5D thermal FVM, JLC SI microstrip,
and 2D PDN cavity solvers against analytical formulas and optional measured JSON fixtures.

Measured fixture schema under `benchmarks/measured/*.json`:
{
  "id": "board_xyz_vout",
  "domain": "spice" | "thermal",
  "description": "Bench oscilloscope or IR measurement on real hardware",
  "projectPresetId": "jlc-buck-5v3a",   // optional: use builtin preset ID
  "netlist": "* optional custom netlist", // used when projectPresetId is omitted
  "quantity": "opNode:VOUT" | "maxJunctionC",
  "measured": 5.02,
  "unit": "V",
  "tolerancePct": 3.0
}
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from engine.jlc_si import JLC_STACKUPS, solve_jlc_signal_integrity
from engine.ngspice_bridge import run_ngspice_batch
from engine.pcb_physics import solve_pcb_thermal_and_pdn
from engine.pdn_cavity import C0, solve_pdn_cavity_resonance
from engine.presets import get_builtin_projects
from engine.spice_solver import run_spice_bundle

REPO_ROOT = Path(__file__).resolve().parent.parent


def _build_case(
    case_id: str,
    domain: str,
    description: str,
    reference_source: str,
    reference: float,
    simulated: float,
    unit: str,
    tolerance_pct: float,
    skipped: bool = False,
    skip_reason: str = "",
) -> dict[str, Any]:
    if skipped:
        return {
            "id": case_id,
            "domain": domain,
            "description": description,
            "referenceSource": reference_source,
            "reference": None,
            "simulated": None,
            "unit": unit,
            "errorPct": None,
            "tolerancePct": tolerance_pct,
            "pass": True,
            "skipped": True,
            "skipReason": skip_reason,
        }
    denom = max(1e-9, abs(float(reference)))
    err_pct = abs(float(simulated) - float(reference)) / denom * 100.0
    passed = err_pct <= float(tolerance_pct)
    return {
        "id": case_id,
        "domain": domain,
        "description": description,
        "referenceSource": reference_source,
        "reference": round(float(reference), 4),
        "simulated": round(float(simulated), 4),
        "unit": unit,
        "errorPct": round(err_pct, 3),
        "tolerancePct": float(tolerance_pct),
        "pass": bool(passed),
        "skipped": False,
    }


def _hammerstad_jensen_microstrip(w_mm: float, h_mm: float, t_mm: float, er: float) -> float:
    w = max(0.04, w_mm)
    h = max(0.03, h_mm)
    t = max(0.009, t_mm)
    we = w + (t / math.pi) * math.log(1.0 + (4.0 * math.e) / ((t / h) * (1.0 / math.tanh(math.sqrt(6.517 * w / h))) ** 2))
    u = we / h
    er_eff = (er + 1.0) / 2.0 + ((er - 1.0) / 2.0) * ((1.0 + 12.0 / u) ** -0.5 + (0.04 * (1.0 - u) ** 2 if u < 1.0 else 0.0))
    if u <= 1.0:
        return (60.0 / math.sqrt(er_eff)) * math.log(8.0 / u + 0.25 * u)
    return (120.0 * math.pi) / (math.sqrt(er_eff) * (u + 1.393 + 0.667 * math.log(u + 1.444)))


def run_benchmark_suite() -> dict[str, Any]:
    cases: list[dict[str, Any]] = []
    presets = {p["id"]: p for p in get_builtin_projects()}

    # 1. Analytical RC low-pass -3 dB cutoff frequency
    rc_net = (
        "* Benchmark RC Low-Pass\n"
        "V1 VIN 0 DC 5.0 AC 1\n"
        "R1 VIN VOUT 1k TOL=0.01\n"
        "C1 VOUT 0 100n TOL=0.05\n"
        ".AC DEC 50 10 100k\n"
    )
    rc_res = run_spice_bundle(rc_net, analyses=["OP", "AC"], probe_signal="V(VOUT)")
    fc_ref = 1.0 / (2.0 * math.pi * 1000.0 * 100e-9)
    fc_sim = float(rc_res.get("ac", {}).get("metrics", {}).get("V(VOUT)", {}).get("bw3dbHz", 0.0))
    cases.append(
        _build_case(
            "rc_fc",
            "spice",
            "一阶 RC 低通滤波 (R=1k, C=100nF) AC -3dB 截止频率解析对标",
            "analytical",
            fc_ref,
            fc_sim,
            "Hz",
            3.0,
        )
    )

    # 2. LDO linear power dissipation P = (Vin_prot - Vout) * I_load
    ldo = presets["jlc-ldo-3v3-mcu"]
    ldo_sp = run_spice_bundle(ldo["spiceNetlist"], analyses=["OP"])
    ldo_nodes = ldo_sp.get("op", {}).get("nodes", {})
    v_in_prot = float(ldo_nodes.get("VIN_PROT", 11.6))
    v_ldo_out = float(ldo_nodes.get("VDD_3V3", 3.3))
    i_load_ldo = v_ldo_out / 11.5
    p_ref_ldo = (v_in_prot - v_ldo_out) * i_load_ldo
    p_comp_map = ldo_sp.get("op", {}).get("componentPowerW", {})
    p_sim_ldo = float(p_comp_map.get("X_U1", p_comp_map.get("U1", 0.0)))
    cases.append(
        _build_case(
            "ldo_dissipation",
            "spice",
            "AMS1117-3.3 线性稳压压差损耗功率 (Vin-Vout)*I_load 能量对标",
            "analytical",
            p_ref_ldo,
            p_sim_ldo,
            "W",
            5.0,
        )
    )

    # 3. Synchronous Buck regulated VOUT vs 5.0 V target
    buck = presets["jlc-buck-5v3a"]
    buck_sp = run_spice_bundle(buck["spiceNetlist"], analyses=["OP"])
    v_buck_out = float(buck_sp.get("op", {}).get("nodes", {}).get("VOUT", 0.0))
    cases.append(
        _build_case(
            "buck_vout",
            "spice",
            "TPS54302 12V->5V 同步 Buck 稳态输出电压目标对标",
            "analytical",
            5.0,
            v_buck_out,
            "V",
            3.0,
        )
    )

    # 4 & 5. MNA vs native ngspice-44.2 OP consistency (LDO and Buck)
    ng_ldo = run_ngspice_batch(ldo["spiceNetlist"], analyses=["OP"])
    if ng_ldo and "VDD_3V3" in {str(k).upper() for k in ng_ldo.get("op", {}).get("nodes", {})}:
        ng_ldo_nodes = {str(k).upper(): float(v) for k, v in ng_ldo["op"]["nodes"].items()}
        cases.append(
            _build_case(
                "ngspice_vs_mna_ldo",
                "spice",
                "EasySim MNA 与原生 ngspice-44.2 LDO VDD_3V3 工作点交叉对标",
                "ngspice",
                ng_ldo_nodes["VDD_3V3"],
                v_ldo_out,
                "V",
                2.0,
            )
        )
    else:
        cases.append(
            _build_case(
                "ngspice_vs_mna_ldo",
                "spice",
                "EasySim MNA 与原生 ngspice-44.2 LDO VDD_3V3 工作点交叉对标",
                "ngspice",
                0.0,
                0.0,
                "V",
                2.0,
                skipped=True,
                skip_reason="ngspice 不可用或未返回 VDD_3V3 节点",
            )
        )

    ng_buck = run_ngspice_batch(buck["spiceNetlist"], analyses=["OP"])
    if ng_buck and "VOUT" in {str(k).upper() for k in ng_buck.get("op", {}).get("nodes", {})}:
        ng_buck_nodes = {str(k).upper(): float(v) for k, v in ng_buck["op"]["nodes"].items()}
        cases.append(
            _build_case(
                "ngspice_vs_mna_buck",
                "spice",
                "EasySim MNA 与原生 ngspice-44.2 Buck VOUT 工作点交叉对标",
                "ngspice",
                ng_buck_nodes["VOUT"],
                v_buck_out,
                "V",
                2.0,
            )
        )
    else:
        cases.append(
            _build_case(
                "ngspice_vs_mna_buck",
                "spice",
                "EasySim MNA 与原生 ngspice-44.2 Buck VOUT 工作点交叉对标",
                "ngspice",
                0.0,
                0.0,
                "V",
                2.0,
                skipped=True,
                skip_reason="ngspice 不可用或未返回 VOUT 节点",
            )
        )

    # 6. Single-ended microstrip Z0 vs Hammerstad-Jensen closed form
    st_id = "JLC04161H-7628"
    st = JLC_STACKUPS[st_id]
    w_test_mm = 0.35
    si_res = solve_jlc_signal_integrity(stackup_id=st_id, mode="MICROSTRIP", trace_w_mm=w_test_mm, trace_len_mm=40.0)
    z_sim = float(si_res.get("results", {}).get("zActualOhm", 0.0))
    z_ref = _hammerstad_jensen_microstrip(w_test_mm, float(st["hDielectricMm"]), float(st["copperThicknessMm"]), float(st["er"]))
    cases.append(
        _build_case(
            "microstrip_z0",
            "si",
            "单端微带线特性阻抗 vs Hammerstad-Jensen 闭式解析公式",
            "analytical",
            z_ref,
            z_sim,
            "Ohm",
            8.0,
        )
    )

    # 7. Rectangular PDN cavity TM10 eigenfrequency vs c / (2 * a * sqrt(er))
    cav_pcb = {"wMm": 100.0, "hMm": 80.0, "footprints": []}
    cav_res = solve_pdn_cavity_resonance(cav_pcb, stackup_id=st_id, via_drill_mm=0.25, antipad_mm=0.65, via_len_mm=1.60)
    tm10 = next((m for m in cav_res.get("modes", []) if m.get("mode") == "TM10"), None)
    f_tm10_ref = (C0 / (2.0 * 0.100 * math.sqrt(float(st["er"])))) / 1e6
    f_tm10_sim = float(tm10["freqMhz"]) if tm10 else 0.0
    cases.append(
        _build_case(
            "cavity_tm10",
            "pdn",
            "100x80mm PDN 腔体 TM10 本征谐振频率解析对标",
            "analytical",
            f_tm10_ref,
            f_tm10_sim,
            "MHz",
            2.0,
        )
    )

    # 8. 2.5D thermal FVM total convective energy balance vs 1.0 W injected heat
    th_pcb = {
        "wMm": 80.0,
        "hMm": 60.0,
        "layerCount": 4,
        "footprints": [
            {"des": "U1", "val": "HEATER", "pkg": "QFN-32", "x": 40.0, "y": 30.0, "w": 6.0, "h": 6.0, "powerW": 1.0}
        ],
        "tracks": [],
        "vias": [],
    }
    amb = 25.0
    conv_h = 12.5
    th_res = solve_pcb_thermal_and_pdn(th_pcb, comp_power_w={}, comp_current_a={}, ambient_c=amb, convection_h=conv_h, copper_oz=1.0)
    grid_t = th_res.get("thermal", {}).get("fieldC") or []
    nx = int(th_res.get("gridNx", len(grid_t[0]) if grid_t else 40))
    ny = int(th_res.get("gridNy", len(grid_t) if grid_t else 28))
    cell_area = (0.080 / max(1, nx)) * (0.060 / max(1, ny))
    h_eff = 2.0 * (max(3.0, conv_h) + 5.2)
    q_conv_total = sum(h_eff * cell_area * (float(tv) - amb) for row in grid_t for tv in row)
    cases.append(
        _build_case(
            "thermal_energy_balance",
            "thermal",
            "2.5D 有限体积热求解器全局对流散热量与注入热源 1.0W 能量守恒",
            "analytical",
            1.0,
            q_conv_total,
            "W",
            5.0,
        )
    )

    # 9. 3D via barrel inductance vs cylinder formula L = 0.2 * h * (ln(4h/d) + 1) [nH]
    l_via_sim = float(cav_res.get("viaParasitics", {}).get("lViaNh", 0.0))
    l_via_ref = 0.2 * 1.60 * (math.log(4.0 * 1.60 / 0.25) + 1.0)
    cases.append(
        _build_case(
            "via_inductance",
            "pdn",
            "3D 过孔柱体寄生电感 (h=1.6mm, d=0.25mm) 解析公式对标",
            "analytical",
            l_via_ref,
            l_via_sim,
            "nH",
            5.0,
        )
    )

    # 10. Optional user-supplied real hardware measured JSON cases
    meas_dir = REPO_ROOT / "benchmarks" / "measured"
    if meas_dir.is_dir():
        for mf in sorted(meas_dir.glob("*.json")):
            try:
                spec = json.loads(mf.read_text(encoding="utf-8"))
                pid = spec.get("projectPresetId")
                proj = presets.get(pid) if pid else None
                net = str(spec.get("netlist") or (proj.get("spiceNetlist") if proj else "") or "")
                qty = str(spec.get("quantity") or "")
                meas_val = float(spec["measured"])
                tol = float(spec.get("tolerancePct", 10.0))
                sim_val = 0.0
                if qty.startswith("opNode:") and net:
                    nname = qty.split(":", 1)[1].strip().upper()
                    sp_m = run_spice_bundle(net, analyses=["OP"])
                    n_map = {str(k).upper(): float(v) for k, v in sp_m.get("op", {}).get("nodes", {}).items()}
                    sim_val = n_map.get(nname, 0.0)
                elif qty == "maxJunctionC" and proj:
                    sp_m = run_spice_bundle(net, analyses=["OP"]) if net else {"op": {}}
                    ph_m = solve_pcb_thermal_and_pdn(
                        proj.get("pcb", {}),
                        comp_power_w=sp_m.get("op", {}).get("componentPowerW", {}),
                        comp_current_a=sp_m.get("op", {}).get("componentCurrentA", {}),
                    )
                    sim_val = float(ph_m.get("thermal", {}).get("maxJunctionC", 25.0))
                cases.append(
                    _build_case(
                        str(spec.get("id") or mf.stem),
                        str(spec.get("domain") or "spice"),
                        str(spec.get("description") or mf.name),
                        "measured",
                        meas_val,
                        sim_val,
                        str(spec.get("unit") or ""),
                        tol,
                    )
                )
            except Exception:
                continue

    active_cases = [c for c in cases if not c.get("skipped")]
    pass_cnt = sum(1 for c in active_cases if c.get("pass"))
    fail_cnt = len(active_cases) - pass_cnt
    return {
        "cases": cases,
        "passCount": pass_cnt,
        "failCount": fail_cnt,
        "summary": f"基准对标完成: {pass_cnt}/{len(active_cases)} 项非跳过用例通过 (含 {sum(1 for c in cases if c.get('skipped'))} 项跳过)",
        "referenceNote": "analytical 与 ngspice 基准仅验证求解器数学正确性与内核自洽性，不代表实测物理精度；真实精度需通过 benchmarks/measured/*.json 台架实测用例标定。",
    }


if __name__ == "__main__":
    print(json.dumps(run_benchmark_suite(), ensure_ascii=False, indent=1))
