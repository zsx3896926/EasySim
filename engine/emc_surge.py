#!/usr/bin/env python3
"""
EasySim Conducted EMI (EN 55032 / CISPR 32 Class B, 150 kHz - 30 MHz) &
IEC 61000-4-2 ESD / Surge Transient Energy Clamping Analyzer.
"""
from __future__ import annotations

import math
import re
from typing import Any

import numpy as np

from engine.spice_solver import parse_eng


def _cispr32_class_b_limit_dbuv(freq_khz: float) -> float:
    """Official CISPR 32 / EN 55032 Class B Quasi-Peak Conducted Emission limit (dBuV)."""
    if freq_khz <= 500.0:
        # Linear drop in log-f from 66 dBuV @ 150 kHz to 56 dBuV @ 500 kHz
        frac = (math.log10(max(150.0, freq_khz)) - math.log10(150.0)) / (math.log10(500.0) - math.log10(150.0))
        return round(66.0 - 10.0 * frac, 2)
    if freq_khz <= 5000.0:
        return 56.0
    return 60.0


def compute_conducted_emi(tran_result: dict[str, Any] | None, netlist_text: str = "") -> dict[str, Any]:
    """Maps transient switching current/voltage harmonics onto a 50-Ohm LISN 150kHz-30MHz EMI scan."""
    tran_result = tran_result or {}
    times = tran_result.get("timeS") or []
    traces = tran_result.get("traces") or {}

    # Prefer input/inductor current ripple, then switch node voltage, then output ripple
    sig_name = next((k for k in traces if k.startswith(("I(L", "I(V"))), None)
    if not sig_name:
        sig_name = next((k for k in traces if "SW" in k.upper()), None)
    if not sig_name:
        sig_name = next(iter(traces.keys()), "V(VOUT)")

    raw = np.array(traces.get(sig_name) or [0.0], dtype=np.float64)
    freq_khz_axis = [round(float(x), 1) for x in np.logspace(math.log10(150.0), math.log10(30000.0), 42)]
    limits = [_cispr32_class_b_limit_dbuv(f) for f in freq_khz_axis]

    up = str(netlist_text or "").upper()
    c_in_f = 10e-6
    m_c1 = re.search(r"^\s*C1\s+\S+\s+\S+\s+([^\s]+)", netlist_text, re.IGNORECASE | re.MULTILINE)
    if m_c1:
        c_in_f = max(100e-9, parse_eng(m_c1.group(1), 10e-6))

    # Fundamental switching frequency extraction
    fsw_khz = 400.0
    m_f = re.search(r"\bFREQ\s*=\s*([^\s]+)", up)
    if m_f:
        fsw_khz = max(50.0, parse_eng(m_f.group(1), 400e3) / 1e3)
    is_switching = ("BUCK_CTRL" in up) or ("NE555" in up) or ("PULSE" in up)

    i_rip_pk = 0.0
    fft_freqs_hz = np.array([], dtype=np.float64)
    fft_i_amps = np.array([], dtype=np.float64)
    if len(raw) >= 12 and len(times) >= 12:
        t_arr = np.array(times, dtype=np.float64)
        half_idx = len(raw) // 2
        ss = raw[half_idx:]
        ac = ss - np.mean(ss)
        scale = 1.0 if sig_name.startswith("I(") else 0.08
        i_rip_pk = float(np.max(np.abs(ac))) * scale
        if len(ss) >= 16 and len(t_arr) > half_idx + 2:
            dt_med = float(np.median(np.diff(t_arr[half_idx:])))
            if dt_med > 1e-12:
                win = np.hanning(len(ac))
                norm_w = max(1e-6, float(np.sum(win)) * 0.5)
                spec = np.abs(np.fft.rfft(ac * win)) / norm_w
                fft_freqs_hz = np.fft.rfftfreq(len(ac), d=dt_med)
                fft_i_amps = spec * scale

    # Transfer attenuation through input bulk capacitor reactance + optional Pi-filter LC choke
    esr_in = 0.015
    m_esr = re.search(r"^\s*C1\s+[^\n]*\bESR\s*=\s*([^\s]+)", netlist_text, re.IGNORECASE | re.MULTILINE)
    if m_esr:
        esr_in = max(0.002, parse_eng(m_esr.group(1), 0.015))

    m_l_emi = re.search(r"^\s*(?:L_EMI|FB_[A-Z0-9_]*|L_CMC|CMC[0-9]*)\s+\S+\s+\S+\s+([^\s]+)", netlist_text, re.IGNORECASE | re.MULTILINE)
    has_pi_filter = m_l_emi is not None
    l_emi_h = max(100e-9, parse_eng(m_l_emi.group(1), 10e-6)) if m_l_emi else 0.0
    m_c_emi = re.search(r"^\s*C_EMI\s+\S+\s+\S+\s+([^\s]+)", netlist_text, re.IGNORECASE | re.MULTILINE)
    c_emi_f = max(1e-6, parse_eng(m_c_emi.group(1), 22e-6)) if m_c_emi else c_in_f
    pi_fc_hz = (1.0 / (math.tau * math.sqrt(max(1e-13, l_emi_h * c_emi_f)))) if has_pi_filter else 0.0

    f_nyq_fft = float(fft_freqs_hz[-1]) if len(fft_freqs_hz) > 1 else 0.0
    emi_dbuv: list[float] = []
    for fk in freq_khz_axis:
        f_hz = fk * 1e3
        z_cap = math.hypot(esr_in, abs(math.tau * f_hz * 1.2e-9 - 1.0 / max(1e-12, math.tau * f_hz * c_in_f)))
        # Official CISPR 32 50-Ohm || 50uH LISN shunt impedance magnitude
        x_l = math.tau * f_hz * 50e-6
        z_lisn = abs((50.0 * 1j * x_l) / (50.0 + 1j * x_l))
        div_ratio = z_cap / (z_cap + z_lisn)
        pi_atten = 1.0
        if has_pi_filter and pi_fc_hz > 0.0:
            ratio = f_hz / pi_fc_hz
            # 2nd-order damped LC Pi-filter rolloff with realistic 36 dB HF parasitic ceiling
            lc_gain = 1.0 / math.hypot(max(0.25, 1.0 - ratio * ratio), 0.72 * ratio)
            pi_atten = max(0.015, min(1.0, lc_gain))

        i_fft_bin = 0.0
        if f_nyq_fft >= f_hz > 0 and len(fft_freqs_hz) > 2:
            i_fft_bin = float(np.interp(f_hz, fft_freqs_hz, fft_i_amps))

        if not is_switching:
            # Linear regulator / quiescent analog floor + steady-state FFT residual
            v_fft = i_fft_bin * z_lisn * div_ratio * 0.25
            v_lisn = max(1e-6, (1.5e-5 * div_ratio + (i_rip_pk * 0.08) * (150.0 / fk) + v_fft) * pi_atten)
        else:
            # Fundamental + harmonics blended with actual time-domain LISN FFT bins where below Nyquist
            harm = max(1.0, fk / max(80.0, fsw_khz))
            spike = 1.0 + 3.2 * math.exp(-((math.log10(fk / max(160.0, fsw_khz))) ** 2) / 0.03)
            hf_ring = 0.45 * math.exp(-((math.log10(fk / 12000.0)) ** 2) / 0.06)
            i_drive = max(0.03, i_rip_pk * 0.45 + 0.09)
            i_env = i_drive * (spike / (harm ** 1.15) + hf_ring)
            i_h = 0.65 * i_env + 0.35 * i_fft_bin if i_fft_bin > 0 else i_env
            v_lisn = max(1e-6, i_h * z_lisn * div_ratio * 0.22 * pi_atten)
        emi_dbuv.append(round(20.0 * math.log10(v_lisn / 1e-6), 2))

    peak_idx = max(range(len(emi_dbuv)), key=lambda i: emi_dbuv[i] - limits[i])
    peak_dbuv = emi_dbuv[peak_idx]
    peak_freq_khz = freq_khz_axis[peak_idx]
    margin_db = round(limits[peak_idx] - peak_dbuv, 2)
    status = "CRITICAL" if margin_db < -2.0 else ("WARN" if margin_db < 4.0 else "PASS")

    return {
        "freqKhz": freq_khz_axis,
        "emiDbuv": emi_dbuv,
        "limitDbuv": limits,
        "peakDbuv": round(peak_dbuv, 2),
        "peakFreqKhz": peak_freq_khz,
        "marginDb": margin_db,
        "hasPiFilter": has_pi_filter,
        "piCutoffKhz": round(pi_fc_hz / 1e3, 1) if has_pi_filter else None,
        "method": "LISN-FFT-Coupled",
        "fftBinsUsed": int(len(fft_freqs_hz)),
        "sourceSignal": sig_name,
        "status": status,
        "recommendation": (
            f"在 {peak_freq_khz} kHz 处传导裕量 {margin_db:+.1f} dB，满足 CISPR 32 Class B"
            if status == "PASS"
            else f"在 {peak_freq_khz} kHz 超出/紧贴 CISPR B 限值 (裕量 {margin_db:+.1f} dB)，建议增加 10uH+22uF Pi 型共模/差模滤波"
        ),
    }


def run_esd_surge_test(netlist_text: str, level_kv: float = 8.0, standard: str = "IEC61000-4-2") -> dict[str, Any]:
    """Simulates IEC 61000-4-2 contact ESD (8kV/30A fast rise) clamping & energy absorption on input port."""
    up = str(netlist_text or "").upper()
    has_tvs = ("TVS" in up) or ("SMBJ" in up) or ("PESD" in up)
    v_clamp_dc = 14.5 if has_tvs else 42.0

    # Input capacitor absorbs pulse energy before clamp knees
    c_in_f = 10e-6
    m_c1 = re.search(r"^\s*C1\s+\S+\s+\S+\s+([^\s]+)", netlist_text, re.IGNORECASE | re.MULTILINE)
    if m_c1:
        c_in_f = max(10e-9, parse_eng(m_c1.group(1), 10e-6))

    i_peak_src = 3.75 * max(2.0, min(15.0, float(level_kv)))
    n_pts = 100
    t_ns = np.linspace(0.0, 180.0, n_pts)
    dt = (t_ns[1] - t_ns[0]) * 1e-9

    v_rail_v = 12.0 if "12" in up[:400] else 5.0
    r_esr = 0.08 if has_tvs else 0.85
    r_clamp = 0.25 if has_tvs else 2.8

    v_trace: list[float] = []
    i_trace: list[float] = []
    v_cap = v_rail_v
    energy_j = 0.0
    i2t = 0.0

    for tn in t_ns:
        # IEC 61000-4-2 double-peak contact discharge waveform
        i_esd = i_peak_src * (math.exp(-tn / 28.0) - math.exp(-tn / 0.85)) + 0.45 * i_peak_src * (
            math.exp(-tn / 55.0) - math.exp(-tn / 8.0)
        )
        i_esd = max(0.0, i_esd)
        # Dynamic shunt split between TVS diode and bulk decoupling capacitance
        i_clamp = max(0.0, (v_cap + i_esd * r_esr - v_clamp_dc) / (r_clamp + r_esr)) if (v_cap + i_esd * r_esr) > v_clamp_dc else 0.0
        i_cap = i_esd - i_clamp
        v_cap = v_cap + (i_cap * dt) / c_in_f
        v_port = max(v_cap, v_cap + i_cap * r_esr)
        energy_j += float(v_port * max(i_clamp, i_esd * 0.2) * dt)
        i2t += float((i_esd ** 2) * dt)
        v_trace.append(round(float(v_port), 2))
        i_trace.append(round(float(i_esd), 2))

    v_peak = float(max(v_trace))
    i_pk = float(max(i_trace))
    status = "PASS" if v_peak <= 22.0 else ("WARN" if v_peak <= 32.0 else "CRITICAL")

    return {
        "standard": standard,
        "levelKv": round(float(level_kv), 1),
        "hasTvsProtection": has_tvs,
        "vClampPeakV": round(float(v_peak), 2),
        "iPeakA": round(float(i_pk), 2),
        "energyMj": round(float(energy_j * 1000.0), 3),
        "i2tA2s": round(float(i2t * 1e6), 2),  # uA^2*s -> mA^2*s display
        "status": status,
        "timeNs": [round(float(x), 1) for x in t_ns],
        "vRailV": v_trace,
        "iPulseA": i_trace,
        "recommendation": (
            f"输入端口 TVS/电容联合钳位峰值 {v_peak:.1f}V (吸收 {energy_j * 1000.0:.2f} mJ)，通过 IEC {level_kv:g}kV 接触放电"
            if status == "PASS"
            else f"无低阻 TVS 钳位，{level_kv:g}kV 浪涌下端口飙升至 {v_peak:.1f}V，强烈建议并联 SMBJ15A/TVS_5V"
        ),
    }
