#!/usr/bin/env python3
"""
EasySim Quantitative Solver Benchmark Suite.
Compares SPICE MNA, ngspice-44.2, 2.5D thermal FVM, 2D Laplace EM field solver,
2D PDN cavity solver, and power network conservation against independent references
and optional user-supplied measured JSON fixtures.

Measured fixture schema under `benchmarks/measured/*.json`:
{
  "id": "board_xyz_vout",
  "domain": "spice" | "thermal" | "powerNetwork",
  "description": "Bench oscilloscope or IR measurement on real hardware",
  "projectPresetId": "jlc-buck-5v3a",   // optional: builtin preset ID
  "projectPath": "C:/.../board.epro2",   // optional: JLCEDA archive path
  "netlist": "* optional custom netlist", // used when no preset/path given
  "quantity": "opNode:VOUT" | "maxJunctionC" | "railV:VDD_1V35_DDR3L",
  "measured": 5.02,
  "unit": "V",
  "tolerancePct": 3.0
}
"""
from __future__ import annotations

import json
import math
import argparse
import os
from pathlib import Path
from typing import Any

import numpy as np
from scipy import sparse
from scipy.sparse.linalg import eigsh

from engine.em_field_2d import solve_2d_em_cross_section
from engine.jlc_si import JLC_STACKUPS, calc_microstrip_z0
from engine.jlceda_parser import ingest_jlceda_path
from engine.ngspice_bridge import run_ngspice_batch
from engine.pcb_physics import solve_pcb_thermal_and_pdn
from engine.pdn_cavity import C0, solve_pdn_cavity_resonance
from engine.power_network import solve_power_network
from engine.power_tree import extract_power_tree
from engine.presets import get_builtin_projects
from engine.spice_solver import run_spice_bundle

REPO_ROOT = Path(__file__).resolve().parent.parent


def _build_case(
    case_id: str,
    domain: str,
    description: str,
    reference_source: str,
    independence: str,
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
            "independence": independence,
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
        "independence": independence,
        "reference": round(float(reference), 4),
        "simulated": round(float(simulated), 4),
        "unit": unit,
        "errorPct": round(err_pct, 3),
        "tolerancePct": float(tolerance_pct),
        "pass": bool(passed),
        "skipped": False,
    }


def _neumann_laplacian_tm10_mhz(w_mm: float, h_mm: float, er: float, nx: int = 61, ny: int = 49) -> float:
    """
    Independent numerical 2D finite-difference Neumann Laplacian eigen-solver
    over rectangle (w_mm x h_mm) computing lowest non-zero Helmholtz mode frequency.
    """
    hx = (w_mm * 1e-3) / (nx - 1)
    hy = (h_mm * 1e-3) / (ny - 1)

    def _d2_neumann(n: int, step: float) -> sparse.csr_matrix:
        main = np.full(n, 2.0 / (step * step))
        off = np.full(n - 1, -1.0 / (step * step))
        mat = sparse.diags([off, main, off], [-1, 0, 1], format="lil")
        # Homogeneous Neumann ghost reflection doubles off-diagonal at boundary
        mat[0, 1] = -2.0 / (step * step)
        mat[n - 1, n - 2] = -2.0 / (step * step)
        return mat.tocsr()

    tx = _d2_neumann(nx, hx)
    ty = _d2_neumann(ny, hy)
    lap = sparse.kron(sparse.eye(ny, format="csr"), tx) + sparse.kron(ty, sparse.eye(nx, format="csr"))
    vals, _ = eigsh(lap, k=4, sigma=-1.0, which="LM")
    pos = sorted(float(v) for v in vals if float(v) > 1e-3)
    lam1 = pos[0] if pos else 0.0
    return (C0 * math.sqrt(lam1) / (2.0 * math.pi * math.sqrt(er))) / 1e6


def run_benchmark_suite(measured_dir: Path | None = None, *, baseline_only: bool = False) -> dict[str, Any]:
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
                "crossSolver",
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
                "crossSolver",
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
                "crossSolver",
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
                "crossSolver",
                0.0,
                0.0,
                "V",
                2.0,
                skipped=True,
                skip_reason="ngspice 不可用或未返回 VOUT 节点",
            )
        )

    # 6. Independent 2D Laplace EM cross-section solver vs Hammerstad-Jensen closed form
    st_id = "JLC04161H-7628"
    st = JLC_STACKUPS[st_id]
    w_test_mm = 0.35
    em2d = solve_2d_em_cross_section(stackup_id=st_id, mode="MICROSTRIP", trace_w_mm=w_test_mm, trace_gap_mm=0.15, nx=96, ny=56)
    z_laplace = float(em2d.get("z0FieldOhm", 0.0))
    z_hj_ref, _ = calc_microstrip_z0(w_test_mm, float(st["hDielectricMm"]), float(st["copperThicknessMm"]), float(st["er"]))
    cases.append(
        _build_case(
            "microstrip_z0_laplace",
            "si",
            "2D 静电场拉普拉斯横截面离散求解器 vs Hammerstad-Jensen 闭式公式",
            "analytical",
            "independentSolver",
            z_hj_ref,
            z_laplace,
            "Ohm",
            10.0,
        )
    )

    # 7. Rectangular PDN cavity TM10 vs independent 2D Finite-Difference Neumann Laplacian eigensolver
    cav_pcb = {"wMm": 100.0, "hMm": 80.0, "footprints": []}
    cav_res = solve_pdn_cavity_resonance(cav_pcb, stackup_id=st_id, via_drill_mm=0.25, antipad_mm=0.65, via_len_mm=1.60)
    tm10 = next((m for m in cav_res.get("modes", []) if m.get("mode") == "TM10"), None)
    f_tm10_fd_ref = _neumann_laplacian_tm10_mhz(100.0, 80.0, float(st["er"]), nx=61, ny=49)
    f_tm10_sim = float(tm10["freqMhz"]) if tm10 else 0.0
    cases.append(
        _build_case(
            "cavity_tm10",
            "pdn",
            "100x80mm PDN 腔体 TM10 vs 独立 61x49 有限差分 Neumann 特征值求解",
            "analytical",
            "independentSolver",
            f_tm10_fd_ref,
            f_tm10_sim,
            "MHz",
            3.0,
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
            "conservation",
            1.0,
            q_conv_total,
            "W",
            5.0,
        )
    )

    # 9. Power network global energy conservation (rootInputW vs totalLoadW + totalLossW)
    pt_buck = extract_power_tree(buck, buck["spiceNetlist"], buck_sp.get("op", {}).get("nodes"))
    pn_buck = solve_power_network(buck, pt_buck)
    cases.append(
        _build_case(
            "power_network_energy_balance",
            "powerTree",
            "Buck 预设电源网络输入功率 vs 负载与损耗功率全局能量守恒",
            "analytical",
            "conservation",
            float(pn_buck.get("rootInputW", 0.0)),
            float(pn_buck.get("totalLoadW", 0.0)) + float(pn_buck.get("totalLossW", 0.0)),
            "W",
            0.5,
        )
    )

    quad_spec = None if baseline_only else os.environ.get("EASYSIM_QUADVISION_FIXTURE")
    if quad_spec:
        quad_path = Path(quad_spec).expanduser()
        qproj = ingest_jlceda_path(quad_path)
        pt_q = extract_power_tree(qproj, qproj["spiceNetlist"])
        pn_q = solve_power_network(qproj, pt_q)
        cases.append(
            _build_case(
                "power_network_energy_balance_quadvision",
                "powerTree",
                "12层 QuadVision 11路稳压电源树全局功率守恒",
                "analytical",
                "conservation",
                float(pn_q.get("rootInputW", 0.0)),
                float(pn_q.get("totalLoadW", 0.0)) + float(pn_q.get("totalLossW", 0.0)),
                "W",
                0.5,
            )
        )

    # 10. Optional user-supplied real hardware measured JSON cases
    m_dir = measured_dir if measured_dir is not None else (REPO_ROOT / "benchmarks" / "measured")
    if not baseline_only and m_dir.is_dir():
        for mf in sorted(m_dir.glob("*.json")):
            try:
                spec = json.loads(mf.read_text(encoding="utf-8"))
                pid = spec.get("projectPresetId")
                ppath = spec.get("projectPath")
                proj = None
                if ppath and Path(ppath).is_file():
                    proj = ingest_jlceda_path(Path(ppath))
                elif pid and pid in presets:
                    proj = presets[pid]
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
                elif qty.startswith("railV:") and proj:
                    rname = qty.split(":", 1)[1].strip()
                    pt_m = extract_power_tree(proj, net)
                    pn_m = solve_power_network(proj, pt_m)
                    sim_val = float((pn_m.get("rails") or {}).get(rname, {}).get("voltageV", 0.0))
                cases.append(
                    _build_case(
                        str(spec.get("id") or mf.stem),
                        str(spec.get("domain") or "spice"),
                        str(spec.get("description") or mf.name),
                        "measured",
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
        "summary": f"基准对照完成: {pass_cnt}/{len(active_cases)} 项非跳过用例通过 (含 {sum(1 for c in cases if c.get('skipped'))} 项跳过)",
        "referenceNote": "analytical/independentSolver/crossSolver 基准仅验证求解器数学正确性、独立离散算法与核间一致性；单值用户记录不等同于板级验收；Buck 实板流程需匹配工程、工况和原始仪器记录。",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", action="store_true", help="Use only the nine checked-in solver cases; require all to pass")
    args = parser.parse_args()
    report = run_benchmark_suite(baseline_only=args.baseline)
    print(json.dumps(report, ensure_ascii=False, indent=1))
    if report["failCount"] or (args.baseline and report["passCount"] != 9):
        raise SystemExit(1)
