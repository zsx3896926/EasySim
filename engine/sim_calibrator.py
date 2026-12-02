#!/usr/bin/env python3
"""
EasySim Sim-to-Real Measured Oscilloscope CSV Calibrator.
Parses bench oscilloscope CSV captures and uses SciPy Nelder-Mead optimization
to fit real parasitic ESR, capacitance DC-bias derating, and effective load resistance
to align simulation traces with measured hardware data.
"""
from __future__ import annotations

import csv
import io
import math
import re
from typing import Any

import numpy as np
from scipy.optimize import minimize, minimize_scalar

from engine.pcb_physics import solve_pcb_thermal_and_pdn
from engine.spice_solver import parse_eng, run_spice_bundle


def _parse_scope_csv(csv_text: str, target_signal: str | None = None) -> tuple[np.ndarray, np.ndarray, str]:
    lines = [ln.strip() for ln in str(csv_text or "").splitlines() if ln.strip() and not ln.strip().startswith(("#", "*"))]
    if len(lines) < 5:
        raise ValueError("CSV 样本行数不足 (至少需要表头 + 4 个采样点)")
    delim = ";" if (";" in lines[0] and "," not in lines[0]) else ","
    reader = csv.reader(io.StringIO("\n".join(lines)), delimiter=delim)
    rows = list(reader)
    header = [c.strip() for c in rows[0]]
    data_start = 1
    try:
        float(header[0])
        # No text header present -> assume col 0 time_s, col 1 V(VOUT)
        header = ["time_s", target_signal or "V(VOUT)"]
        data_start = 0
    except Exception:
        pass

    time_col = 0
    val_col = min(1, len(header) - 1)
    if target_signal:
        for i, h in enumerate(header):
            if target_signal.upper() in h.upper() or h.upper() in target_signal.upper():
                val_col = i
                break
    elif len(header) > 1:
        for i, h in enumerate(header[1:], start=1):
            if any(k in h.upper() for k in ("VOUT", "OUT", "VDD", "V(")):
                val_col = i
                break

    ts: list[float] = []
    vs: list[float] = []
    for r in rows[data_start:]:
        if len(r) <= max(time_col, val_col):
            continue
        try:
            ts.append(float(r[time_col]))
            vs.append(float(r[val_col]))
        except Exception:
            continue

    if len(ts) < 5:
        raise ValueError("无法从 CSV 中解析出有效的数值采样点")
    t_arr = np.array(ts, dtype=np.float64)
    # Auto-convert millisecond timestamps if monotonically large and unit hint says ms
    if "MS" in header[time_col].upper() or (t_arr[-1] > 0.05 and abs(t_arr[-1] - t_arr[0]) > 0.1):
        t_arr = t_arr * 1e-3 if "MS" in header[time_col].upper() else t_arr
    sig_out = header[val_col] if header[val_col].startswith(("V(", "I(")) else f"V({header[val_col]})"
    return t_arr, np.array(vs, dtype=np.float64), sig_out


def _scale_netlist_parasitics(netlist_text: str, esr_scale: float, cap_scale: float, load_scale: float) -> str:
    """Adjusts capacitor C/ESR and main load resistor in the netlist for parametric fitting."""
    out: list[str] = []
    r_load_lines = []
    for i, raw in enumerate(netlist_text.splitlines()):
        s = raw.strip()
        up = s.upper()
        if s and up.startswith("R") and (" 0 " in up or up.endswith(" 0") or "RLOAD" in up or "R_LOAD" in up or "R_U" in up):
            if not up.startswith(("R_FB", "R_IN", "R_BLEED", "R_ESR", "R_SER")):
                r_load_lines.append(i)

    target_load_idx = r_load_lines[-1] if r_load_lines else -1

    for i, raw in enumerate(netlist_text.splitlines()):
        s = raw.strip()
        if not s or s.startswith(("*", ".")):
            out.append(raw)
            continue
        toks = s.split()
        lead = toks[0][0].upper()
        if lead == "C" and len(toks) >= 4 and not toks[0].upper().startswith("C_POLE"):
            c_base = parse_eng(toks[3], 10e-6)
            toks[3] = f"{max(1e-12, c_base * cap_scale):g}"
            patched = " ".join(toks)
            m_esr = re.search(r"\bESR\s*=\s*([^\s]+)", patched, re.IGNORECASE)
            if m_esr:
                esr_base = parse_eng(m_esr.group(1), 0.02)
                patched = patched[: m_esr.start()] + f"ESR={max(0.001, esr_base * esr_scale):g}" + patched[m_esr.end() :]
            out.append(patched)
        elif i == target_load_idx and len(toks) >= 4:
            r_base = parse_eng(toks[3], 10.0)
            toks[3] = f"{max(0.2, r_base * load_scale):g}"
            out.append(" ".join(toks))
        else:
            out.append(raw)
    return "\n".join(out) + "\n"


def calibrate_from_measured_csv(
    netlist_text: str,
    csv_text: str,
    signal_name: str | None = None,
) -> dict[str, Any]:
    """Fits ESR, effective capacitance (DC-bias loss), and load impedance to minimize RMSE vs CSV waveform."""
    t_meas, v_meas, col_sig = _parse_scope_csv(csv_text, signal_name)
    base_res = run_spice_bundle(netlist_text, analyses=["TRAN"])
    tran0 = base_res.get("tran", {})
    traces0 = tran0.get("traces", {})
    match_sig = col_sig if col_sig in traces0 else next((k for k in traces0 if k.startswith("V(") and "VIN" not in k.upper()), next(iter(traces0.keys()), ""))
    if not match_sig:
        raise ValueError("网表仿真未产生可用于校准的瞬态节点信号")

    def _eval_sim_rmse(params_vec: np.ndarray) -> tuple[float, np.ndarray]:
        e_sc, c_sc, l_sc = [float(np.clip(v, 0.25, 4.0)) for v in params_vec]
        p_net = _scale_netlist_parasitics(netlist_text, e_sc, c_sc, l_sc)
        r_sp = run_spice_bundle(p_net, analyses=["TRAN"])
        tr = r_sp.get("tran", {})
        ts_sim = np.array(tr.get("timeS") or [0.0], dtype=np.float64)
        vs_sim = np.array(tr.get("traces", {}).get(match_sig) or [0.0], dtype=np.float64)
        interp_y = np.interp(t_meas, ts_sim, vs_sim)
        rmse = float(np.sqrt(np.mean((interp_y - v_meas) ** 2)))
        return rmse, interp_y

    rmse_before_v, sim_before = _eval_sim_rmse(np.array([1.0, 1.0, 1.0]))

    def _obj(x_v: np.ndarray) -> float:
        if any(v < 0.25 or v > 4.0 for v in x_v):
            return 1e6 + float(np.sum(np.square(x_v)))
        err, _ = _eval_sim_rmse(x_v)
        return err

    opt = minimize(_obj, np.array([1.0, 1.0, 1.0]), method="Nelder-Mead", options={"maxiter": 18, "xatol": 0.04, "fatol": 1e-4})
    best_e, best_c, best_l = [round(float(np.clip(v, 0.25, 4.0)), 3) for v in opt.x]
    patched_net = _scale_netlist_parasitics(netlist_text, best_e, best_c, best_l)
    rmse_after_v, sim_after = _eval_sim_rmse(np.array([best_e, best_c, best_l]))

    rmse_before_mv = round(rmse_before_v * 1000.0, 2)
    rmse_after_mv = round(rmse_after_v * 1000.0, 2)
    improv_pct = round(max(0.0, (rmse_before_v - rmse_after_v) / max(1e-6, rmse_before_v) * 100.0), 1)

    return {
        "signalName": match_sig,
        "sampleCount": int(len(t_meas)),
        "rmseBeforeMv": rmse_before_mv,
        "rmseAfterMv": rmse_after_mv,
        "improvementPct": improv_pct,
        "fittedParams": {
            "esrScale": best_e,
            "capScale": best_c,
            "loadScale": best_l,
        },
        "patchedNetlist": patched_net,
        "overlay": {
            "timeS": [round(float(v), 7) for v in t_meas[:120]],
            "measured": [round(float(v), 5) for v in v_meas[:120]],
            "simBefore": [round(float(v), 5) for v in sim_before[:120]],
            "simAfter": [round(float(v), 5) for v in sim_after[:120]],
        },
    }


def calibrate_thermal_from_ir(
    pcb: dict[str, Any],
    comp_power_w: dict[str, float] | None,
    comp_current_a: dict[str, float] | None,
    measured_temp_c: float,
    target_des: str = "",
    ambient_c: float = 25.0,
    copper_oz: float = 1.0,
    initial_h: float = 12.5,
    use_surface_temp: bool = False,
) -> dict[str, Any]:
    """
    Back-solves effective surface convection coefficient h [W/(m^2*K)] on the 2D FVM PCB thermal solver
    to match an actual IR thermal camera hotspot measurement (surface/board or junction).
    """
    cp = comp_power_w or {}
    ci = comp_current_a or {}
    t_meas = float(measured_temp_c)
    temp_field_key = "tBoardC" if use_surface_temp else "tJunctionC"

    def _get_target_temp(res_pcb: dict[str, Any], chosen_des: str) -> tuple[float, str]:
        spots = res_pcb.get("thermal", {}).get("hotspots") or []
        if chosen_des:
            hit = next((h for h in spots if str(h.get("des", "")).upper() == chosen_des.upper()), None)
            if hit:
                return float(hit.get(temp_field_key, hit["tJunctionC"])), str(hit["des"])
        if spots:
            top = max(spots, key=lambda h: float(h.get(temp_field_key, h.get("tJunctionC", 0.0))))
            return float(top.get(temp_field_key, top["tJunctionC"])), str(top["des"])
        fallback_k = "maxBoardC" if use_surface_temp else "maxJunctionC"
        return float(res_pcb.get("thermal", {}).get(fallback_k, ambient_c)), chosen_des or "U1"

    base_res = solve_pcb_thermal_and_pdn(pcb, comp_power_w=cp, comp_current_a=ci, ambient_c=ambient_c, convection_h=initial_h, copper_oz=copper_oz)
    sim_before, resolved_des = _get_target_temp(base_res, target_des)

    def _obj_h(h_val: float) -> float:
        r_p = solve_pcb_thermal_and_pdn(pcb, comp_power_w=cp, comp_current_a=ci, ambient_c=ambient_c, convection_h=float(h_val), copper_oz=copper_oz)
        t_cur, _ = _get_target_temp(r_p, resolved_des)
        return (t_cur - t_meas) ** 2

    opt = minimize_scalar(_obj_h, bounds=(4.0, 95.0), method="bounded", options={"xatol": 0.15, "maxiter": 22})
    fitted_h = round(float(opt.x), 2)
    after_res = solve_pcb_thermal_and_pdn(pcb, comp_power_w=cp, comp_current_a=ci, ambient_c=ambient_c, convection_h=fitted_h, copper_oz=copper_oz)
    sim_after, _ = _get_target_temp(after_res, resolved_des)

    err_before = round(abs(sim_before - t_meas), 2)
    err_after = round(abs(sim_after - t_meas), 2)
    status = "PASS" if err_after <= 2.5 else ("WARN" if err_after <= 6.0 else "CRITICAL")

    return {
        "targetDes": resolved_des,
        "measuredC": round(t_meas, 2),
        "simBeforeC": round(sim_before, 2),
        "simAfterC": round(sim_after, 2),
        "errorBeforeC": err_before,
        "errorAfterC": err_after,
        "fittedConvectionH": fitted_h,
        "ambientC": round(float(ambient_c), 1),
        "status": status,
        "recommendation": f"已反演标定实效散热对流系数 h = {fitted_h} W/(m^2*K)",
    }
