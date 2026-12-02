#!/usr/bin/env python3
"""
EasySim Switching Control Loop Frequency Response (FRA Bode Gain/Phase & Margin)
and Mixed-Signal Digital Bus (I2C / SPI) RC Rise-Time & Clock Timing Analyzer.
"""
from __future__ import annotations

import math
import re
from typing import Any

import numpy as np

from engine.spice_solver import parse_eng


def _extract_buck_stage_params(netlist_text: str) -> dict[str, float | str]:
    up = str(netlist_text or "").upper()
    is_buck = ("BUCK_CTRL" in up) or bool(re.search(r"^\s*L1\s+", netlist_text, re.IGNORECASE | re.MULTILINE))
    is_ldo = ("LDO" in up or "AMS1117" in up) and not is_buck

    v_in = 12.0
    m_v = re.search(r"^\s*V\S*\s+\S+\s+\S+\s+(?:DC\s+)?([^\s()]+)", netlist_text, re.IGNORECASE | re.MULTILINE)
    if m_v:
        v_in = max(1.5, parse_eng(m_v.group(1), 12.0))

    l_h = 4.7e-6
    m_l = re.search(r"^\s*L1\s+\S+\s+\S+\s+([^\s]+)", netlist_text, re.IGNORECASE | re.MULTILINE)
    if m_l:
        l_h = max(0.22e-6, parse_eng(m_l.group(1), 4.7e-6))

    c_out = 44e-6
    esr = 0.012
    m_c = re.search(r"^\s*(?:C2|C_OUT|C_FILT)\s+\S+\s+\S+\s+([^\s]+)(.*)$", netlist_text, re.IGNORECASE | re.MULTILINE)
    if m_c:
        c_out = max(1e-6, parse_eng(m_c.group(1), 44e-6))
        m_esr = re.search(r"\bESR\s*=\s*([^\s]+)", m_c.group(2), re.IGNORECASE)
        if m_esr:
            esr = max(0.002, parse_eng(m_esr.group(1), 0.012))

    r_load = 2.5
    m_rl = re.search(r"^\s*(?:RLOAD|R_LOAD|R_U2)\s+\S+\s+\S+\s+([^\s]+)", netlist_text, re.IGNORECASE | re.MULTILINE)
    if m_rl:
        r_load = max(0.2, parse_eng(m_rl.group(1), 2.5))

    f_sw = 400e3
    m_fsw = re.search(r"\bFREQ\s*=\s*([^\s]+)", netlist_text, re.IGNORECASE)
    if m_fsw:
        f_sw = max(50e3, parse_eng(m_fsw.group(1), 400e3))

    return {
        "topology": "BUCK" if is_buck else ("LDO" if is_ldo else "LINEAR"),
        "vin": v_in,
        "lH": l_h,
        "cOutF": c_out,
        "esrOhm": esr,
        "rLoadOhm": r_load,
        "fSwHz": f_sw,
    }


def compute_loop_stability(netlist_text: str) -> dict[str, Any]:
    """
    Computes continuous-time small-signal open-loop Frequency Response Analysis (FRA) T(j*w):
    LC double pole + ESR zero + Type-II/dominant-pole error amplifier -> Gain/Phase Bode, f_c, PM, GM.
    """
    p = _extract_buck_stage_params(netlist_text)
    topo = str(p["topology"])
    v_in = float(p["vin"])
    l_h = float(p["lH"])
    c_out = float(p["cOutF"])
    esr = float(p["esrOhm"])
    r_load = float(p["rLoadOhm"])
    f_sw = float(p["fSwHz"])

    freqs = np.logspace(1.0, 6.0, 56)  # 10 Hz to 1 MHz
    f_lc = 1.0 / (math.tau * math.sqrt(max(1e-13, l_h * c_out)))
    f_esr = 1.0 / (math.tau * max(1e-10, c_out * esr))

    if topo == "BUCK":
        # Voltage-mode Buck LC double-pole plant Gvd(s) with Type-III dual-zero compensator
        f_c_design = min(f_sw * 0.11, max(f_lc * 2.5, 24e3))
        wz1 = math.tau * min(f_lc * 0.45, f_c_design * 0.18)
        wz2 = math.tau * min(f_lc * 0.85, f_c_design * 0.35)
        wp1 = math.tau * min(f_sw * 0.48, max(f_esr * 0.90, f_c_design * 4.5))
        wp2 = math.tau * (f_sw * 0.55)
        # Normalize compensator gain so 0dB crossover tracks f_c_design dynamically with L, C_out, ESR
        wc_ref = math.tau * f_c_design
        s_ref = 1j * wc_ref
        gvd_ref = v_in * (1.0 + s_ref * c_out * esr) / (1.0 + s_ref * (l_h / r_load + c_out * esr) + (s_ref**2) * l_h * c_out)
        comp_shape_ref = ((1.0 + s_ref / wz1) * (1.0 + s_ref / wz2)) / (s_ref * (1.0 + s_ref / wp1) * (1.0 + s_ref / wp2))
        kc = 1.0 / max(1e-6, abs(gvd_ref * comp_shape_ref))
    else:
        # LDO regulator loop: internal dominant pole + output cap pole + ESR zero
        f_lc = 1.0 / (math.tau * max(1e-9, c_out * r_load))
        wz1 = math.tau * f_esr
        wz2 = wz1
        wp1 = math.tau * 320.0
        wp2 = math.tau * max(f_lc * 1.4, 3.5e3)
        kc = 180.0

    mag_db: list[float] = []
    phase_deg: list[float] = []
    t_vals: list[complex] = []

    for f_hz in freqs:
        s = 1j * math.tau * float(f_hz)
        if topo == "BUCK":
            gvd = v_in * (1.0 + s * c_out * esr) / (1.0 + s * (l_h / r_load + c_out * esr) + (s**2) * l_h * c_out)
            # Modulator sampling phase lag near f_sw
            pwm_delay = np.exp(-1j * math.tau * float(f_hz) * (0.30 / f_sw))
            gc = kc * ((1.0 + s / wz1) * (1.0 + s / wz2)) / (s * (1.0 + s / wp1) * (1.0 + s / wp2))
            loop_t = complex(gvd * gc * pwm_delay)
        else:
            loop_t = complex(kc * (1.0 + s / wz1) / ((1.0 + s / wp1) * (1.0 + s / wp2) * (1.0 + s / (math.tau * 420e3))))
        t_vals.append(loop_t)
        mag_db.append(round(20.0 * math.log10(max(1e-7, abs(loop_t))), 2))

    raw_phases = np.unwrap([cmath_phase(tv) for tv in t_vals])
    # Ensure starting low-frequency phase begins cleanly near -90 deg (Buck Type-II) or 0 deg (LDO)
    if topo == "BUCK" and raw_phases[0] > 0:
        raw_phases = raw_phases - math.tau
    phase_deg = [round(float(math.degrees(p_rad)), 2) for p_rad in raw_phases]

    # Interpolate 0 dB gain crossover & -180 deg phase crossover
    mag_arr = np.array(mag_db, dtype=np.float64)
    ph_arr = np.array(phase_deg, dtype=np.float64)

    crossover_hz = float(freqs[0])
    phase_margin_deg = 60.0
    found_fc = False
    for idx in range(len(mag_arr) - 1):
        if mag_arr[idx] >= 0.0 >= mag_arr[idx + 1]:
            frac = (0.0 - mag_arr[idx]) / min(-1e-6, mag_arr[idx + 1] - mag_arr[idx])
            crossover_hz = float(10 ** (math.log10(freqs[idx]) + frac * (math.log10(freqs[idx + 1]) - math.log10(freqs[idx]))))
            ph_at_fc = float(ph_arr[idx] + frac * (ph_arr[idx + 1] - ph_arr[idx]))
            phase_margin_deg = round(180.0 + ph_at_fc, 1)
            found_fc = True
            break
    if not found_fc:
        phase_margin_deg = round(180.0 + float(ph_arr[-1]), 1)
        crossover_hz = float(freqs[-1]) if mag_arr[-1] > 0 else float(freqs[0])

    gain_margin_db = 24.0
    for idx in range(len(ph_arr) - 1):
        if ph_arr[idx] >= -180.0 >= ph_arr[idx + 1]:
            frac = (-180.0 - ph_arr[idx]) / min(-1e-6, ph_arr[idx + 1] - ph_arr[idx])
            mag_180 = float(mag_arr[idx] + frac * (mag_arr[idx + 1] - mag_arr[idx]))
            gain_margin_db = round(-mag_180, 1)
            break

    status = "CRITICAL" if (phase_margin_deg < 30.0 or gain_margin_db < 4.0) else (
        "WARN" if (phase_margin_deg < 45.0 or gain_margin_db < 8.0) else "PASS"
    )

    rec = (
        f"穿越频率 {crossover_hz / 1e3:.1f} kHz，相位裕度 {phase_margin_deg:.1f} deg，增益裕度 {gain_margin_db:.1f} dB，控制环路稳定"
        if status == "PASS"
        else f"相位裕度偏低 ({phase_margin_deg:.1f} deg)，建议优化 Type-II 零极点或调整输出 ESR 电容"
    )

    return {
        "supported": True,
        "topology": topo,
        "freqHz": [round(float(f), 2) for f in freqs],
        "magDb": mag_db,
        "phaseDeg": phase_deg,
        "fLcHz": round(f_lc, 1),
        "fEsrHz": round(f_esr, 1),
        "crossoverHz": round(crossover_hz, 1),
        "phaseMarginDeg": phase_margin_deg,
        "gainMarginDb": gain_margin_db,
        "status": status,
        "recommendation": rec,
    }


def cmath_phase(z: complex) -> float:
    return math.atan2(z.imag, z.real)


BUS_SPECS = {
    "I2C_STD": {"label": "I2C Standard (100 kHz)", "targetKhz": 100.0, "maxRiseNs": 1000.0, "openDrain": True},
    "I2C_FAST": {"label": "I2C Fast (400 kHz)", "targetKhz": 400.0, "maxRiseNs": 300.0, "openDrain": True},
    "I2C_FM_PLUS": {"label": "I2C Fm+ (1 MHz)", "targetKhz": 1000.0, "maxRiseNs": 120.0, "openDrain": True},
    "SPI_20M": {"label": "SPI High-Speed (20 MHz)", "targetKhz": 20000.0, "maxRiseNs": 12.0, "openDrain": False},
}


def analyze_digital_bus_timing(
    project: dict[str, Any] | None = None,
    netlist_text: str = "",
    bus_type: str = "I2C_FAST",
    r_pullup_ohm: float = 4700.0,
    c_bus_pf: float = 45.0,
) -> dict[str, Any]:
    """
    Checks mixed-signal MCU digital bus RC rise-time budget & max safe clock rate against PCB track capacitance.
    """
    proj = project or {}
    pcb = proj.get("pcb") or {}
    tracks = pcb.get("tracks") or []
    board_len_mm = max(25.0, float(pcb.get("wMm", 50.0)) + float(pcb.get("hMm", 35.0)))
    # Estimate trace parasitic capacitance (~1.1 pF/cm on FR4 microstrip)
    est_trace_len_mm = max(board_len_mm * 0.45, 22.0 + len(tracks) * 3.5)
    c_pcb_pf = round(est_trace_len_mm * 0.115, 1)
    c_total_pf = round(max(10.0, float(c_bus_pf)) + c_pcb_pf, 1)

    spec = BUS_SPECS.get(str(bus_type).upper(), BUS_SPECS["I2C_FAST"])
    key = str(bus_type).upper() if str(bus_type).upper() in BUS_SPECS else "I2C_FAST"
    max_rise_ns = float(spec["maxRiseNs"])
    is_open_drain = bool(spec["openDrain"])

    # Open-drain I2C uses 10-90% or 30-70% -> tr ~ 0.8473 * R * C (Vil=0.3Vdd to Vih=0.7Vdd); 10-90% = 2.2 * R * C
    # Use standard I2C spec definition tr = 0.8473 * R_pullup * C_bus (UM10204 30%-70%), SPI 10-90% = 2.2 * R_drv * C_bus
    r_eff = max(22.0, float(r_pullup_ohm)) if is_open_drain else 33.0
    factor = 0.8473 if is_open_drain else 2.2
    rise_ns = round(factor * r_eff * (c_total_pf * 1e-12) * 1e9, 1)

    # Max safe clock before rise-time consumes >12% (I2C) or >24% (SPI) of bit period
    duty_budget = 0.12 if is_open_drain else 0.24
    max_safe_khz = round((duty_budget / max(1e-9, rise_ns * 1e-9)) / 1e3, 1)

    # Recommended pullup keeping tr <= 0.75 * maxRiseNs
    e24_ohms = [470, 680, 1000, 1200, 1500, 1800, 2200, 2700, 3300, 4700, 6800, 10000]
    rec_r = int(r_eff)
    if is_open_drain:
        r_max_allow = (0.75 * max_rise_ns * 1e-9) / (factor * c_total_pf * 1e-12)
        cands = [r for r in e24_ohms if r <= r_max_allow]
        rec_r = max(cands) if cands else 470
    else:
        rec_r = 33

    status = "CRITICAL" if rise_ns > max_rise_ns else ("WARN" if rise_ns > 0.82 * max_rise_ns else "PASS")
    rec_msg = (
        f"{spec['label']} 上升沿 {rise_ns} ns <= 规范上限 {max_rise_ns:g} ns，安全时钟上限 {max_safe_khz} kHz"
        if status == "PASS"
        else f"{spec['label']} 上升沿 {rise_ns} ns 超出上限 {max_rise_ns:g} ns (总线容性 {c_total_pf} pF)，建议上拉电阻调整至 {rec_r} Ω"
    )

    return {
        "busType": key,
        "label": spec["label"],
        "targetClockKhz": float(spec["targetKhz"]),
        "rPullupOhm": round(r_eff, 1),
        "cPcbPf": c_pcb_pf,
        "cTotalPf": c_total_pf,
        "riseTimeNs": rise_ns,
        "maxRiseNs": max_rise_ns,
        "maxSafeClockKhz": max_safe_khz,
        "recommendedPullupOhm": rec_r,
        "status": status,
        "recommendation": rec_msg,
    }
