#!/usr/bin/env python3
"""
EasySim IBIS (.ibs) Driver/Receiver Parser & High-Speed CTLE + DFE Channel Eye Solver.
Supports parsing standard ASCII IBIS files ([Component], [Package], [Model], C_comp, [Ramp],
[Pulldown]/[Pullup]) or built-in JLC interface presets, and solves TX-package + lossy PCB
channel + 1-zero/2-pole CTLE + 1-tap DFE PRBS-7 eye opening.
"""
from __future__ import annotations

import math
import re
from typing import Any

import numpy as np

from engine.jlc_si import JLC_STACKUPS, solve_jlc_signal_integrity

IBIS_PRESETS: dict[str, dict[str, Any]] = {
    "USB2_HS_480M": {
        "name": "USB 2.0 HS 480Mbps PHY",
        "modelType": "I/O_DIFF",
        "vSwingV": 0.40,
        "rDrvOhm": 45.0,
        "cCompPf": 1.20,
        "lPkgNh": 1.80,
        "cPkgPf": 0.35,
        "tRisePs": 500.0,
        "defaultRateMbps": 480.0,
        "defaultCtleDb": 0.0,
        "defaultDfeTap1": 0.0,
    },
    "MIPI_DPHY_1G5": {
        "name": "MIPI CSI-2 D-PHY 1.5Gbps",
        "modelType": "I/O_DIFF",
        "vSwingV": 0.25,
        "rDrvOhm": 50.0,
        "cCompPf": 0.80,
        "lPkgNh": 1.20,
        "cPkgPf": 0.25,
        "tRisePs": 160.0,
        "defaultRateMbps": 1500.0,
        "defaultCtleDb": 3.5,
        "defaultDfeTap1": 0.05,
    },
    "HDMI_TMDS_3G4": {
        "name": "HDMI 1.4/2.0 TMDS 3.4Gbps",
        "modelType": "Output_CML",
        "vSwingV": 0.50,
        "rDrvOhm": 50.0,
        "cCompPf": 0.65,
        "lPkgNh": 1.00,
        "cPkgPf": 0.20,
        "tRisePs": 85.0,
        "defaultRateMbps": 3400.0,
        "defaultCtleDb": 6.0,
        "defaultDfeTap1": 0.10,
    },
    "PCIE_GEN3_8G_CTLE": {
        "name": "PCIe Gen3 / 10G SFP+ 8Gbps",
        "modelType": "Output_SerDes",
        "vSwingV": 0.80,
        "rDrvOhm": 42.0,
        "cCompPf": 0.45,
        "lPkgNh": 0.60,
        "cPkgPf": 0.14,
        "tRisePs": 38.0,
        "defaultRateMbps": 8000.0,
        "defaultCtleDb": 9.5,
        "defaultDfeTap1": 0.18,
    },
}

_UNIT_MAP = {
    "F": 1.0,
    "H": 1.0,
    "V": 1.0,
    "A": 1.0,
    "OHM": 1.0,
    "S": 1.0,
    "M": 1e-3,
    "U": 1e-6,
    "N": 1e-9,
    "P": 1e-12,
    "K": 1e3,
    "MEG": 1e6,
    "G": 1e9,
}


def _parse_ibis_num(tok: str, default: float = 0.0) -> float:
    s = tok.strip()
    if not s or s.upper() == "NA":
        return default
    m = re.match(r"^([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)([A-Za-z]*)$", s)
    if not m:
        return default
    val = float(m.group(1))
    sfx = m.group(2).upper()
    if not sfx:
        return val
    if sfx.startswith("MEG"):
        return val * 1e6
    for ch in sfx:
        if ch in _UNIT_MAP:
            return val * _UNIT_MAP[ch]
    return val


def parse_ibis_text(ibis_text: str, filename: str = "custom.ibs") -> dict[str, Any]:
    """Parses key parameters from a standard ASCII IBIS (.ibs) file."""
    component = filename.rsplit(".", 1)[0]
    model_name = "IBIS_IO"
    model_type = "I/O"
    r_pkg_ohm = 0.18
    l_pkg_nh = 1.1
    c_pkg_pf = 0.30
    c_comp_pf = 0.90
    v_swing_v = 3.3
    r_drv_ohm = 45.0
    t_rise_ps = 220.0

    section = ""
    pulldown_pts: list[tuple[float, float]] = []

    for raw in ibis_text.splitlines():
        line = raw.split("|", 1)[0].strip()
        if not line:
            continue
        if line.startswith("["):
            sec_m = re.match(r"^\[([^\]]+)\]\s*(.*)$", line)
            if sec_m:
                section = sec_m.group(1).strip().lower()
                rest = sec_m.group(2).strip()
                if section == "component" and rest:
                    component = rest
                elif section == "model" and rest:
                    model_name = rest
            continue

        toks = line.split()
        if section == "package" and len(toks) >= 2:
            k = toks[0].lower()
            v = _parse_ibis_num(toks[1], 0.0)
            if k == "r_pkg" and v > 0:
                r_pkg_ohm = v
            elif k == "l_pkg" and v > 0:
                l_pkg_nh = v * 1e9 if v < 1e-4 else v
            elif k == "c_pkg" and v > 0:
                c_pkg_pf = v * 1e12 if v < 1e-6 else v
        elif section == "model":
            low = line.lower()
            if low.startswith("model_type") and len(toks) >= 2:
                model_type = toks[1]
            elif low.startswith("c_comp") and len(toks) >= 2:
                cc = _parse_ibis_num(toks[1], 0.9e-12)
                c_comp_pf = cc * 1e12 if cc < 1e-6 else cc
        elif section == "voltage range" and len(toks) >= 1:
            vv = _parse_ibis_num(toks[0], 3.3)
            if vv > 0.1:
                v_swing_v = vv
        elif section == "ramp" and len(toks) >= 3 and toks[0].lower().startswith("dv/dt_r"):
            # Format: dV/dt_r 1.98/0.20n ...
            ratio_tok = toks[1]
            if "/" in ratio_tok:
                num_s, den_s = ratio_tok.split("/", 1)
                dv = _parse_ibis_num(num_s, 1.0)
                dt = _parse_ibis_num(den_s, 200e-12)
                if dt > 0 and dv > 0:
                    # 20%-80% ramp to full rise time
                    t_rise_ps = max(20.0, (dt * 1e12) / 0.6)
        elif section == "pulldown" and len(toks) >= 2:
            v_p = _parse_ibis_num(toks[0], 0.0)
            i_p = _parse_ibis_num(toks[1], 0.0)
            pulldown_pts.append((v_p, i_p))

    if len(pulldown_pts) >= 2:
        # Estimate small-signal Ron near 0.2V - 0.8V above GND
        cand = [(v, i) for v, i in pulldown_pts if 0.15 <= v <= 1.0 and abs(i) > 1e-4]
        if cand:
            slopes = [v / abs(i) for v, i in cand]
            r_drv_ohm = round(float(np.median(slopes)), 2)

    return {
        "name": f"{component} ({model_name})",
        "filename": filename,
        "modelName": model_name,
        "modelType": model_type,
        "vSwingV": round(float(v_swing_v), 3),
        "rDrvOhm": max(15.0, min(120.0, round(float(r_drv_ohm), 2))),
        "cCompPf": max(0.2, min(6.0, round(float(c_comp_pf), 3))),
        "rPkgOhm": round(float(r_pkg_ohm), 3),
        "lPkgNh": max(0.1, min(6.0, round(float(l_pkg_nh), 3))),
        "cPkgPf": round(float(c_pkg_pf), 3),
        "tRisePs": max(20.0, min(1500.0, round(float(t_rise_ps), 1))),
    }


def _gen_prbs7(length: int = 127) -> np.ndarray:
    reg = 0x7F
    bits = []
    for _ in range(length):
        new_bit = ((reg >> 6) ^ (reg >> 5)) & 1
        bits.append(1.0 if (reg & 1) else -1.0)
        reg = ((reg << 1) | new_bit) & 0x7F
        if reg == 0:
            reg = 0x7F
    return np.array(bits, dtype=np.float64)


def run_ibis_channel_sim(
    stackup_id: str = "JLC04161H-7628",
    mode: str = "DIFF_MICROSTRIP",
    trace_w_mm: float = 0.22,
    trace_gap_mm: float = 0.15,
    trace_len_mm: float = 45.0,
    data_rate_mbps: float | None = None,
    ibis_preset: str = "MIPI_DPHY_1G5",
    custom_ibis: dict[str, Any] | None = None,
    ctle_boost_db: float | None = None,
    dfe_tap1: float | None = None,
    via_transitions: int = 0,
    stub_mm: float = 0.0,
) -> dict[str, Any]:
    """
    Solves TX IBIS package + JLC PCB transmission channel + RX CTLE + 1-tap DFE
    and returns both raw and equalized PRBS-7 eye diagrams for side-by-side comparison.
    """
    preset = IBIS_PRESETS.get(ibis_preset, IBIS_PRESETS["MIPI_DPHY_1G5"])
    model = dict(preset)
    if custom_ibis:
        model.update(custom_ibis)

    rate_mbps = float(data_rate_mbps or model.get("defaultRateMbps", 1500.0))
    rate_mbps = max(50.0, min(16000.0, rate_mbps))
    boost_db = float(ctle_boost_db if ctle_boost_db is not None else model.get("defaultCtleDb", 4.5))
    boost_db = max(0.0, min(14.0, boost_db))
    tap1 = float(dfe_tap1 if dfe_tap1 is not None else model.get("defaultDfeTap1", 0.08))
    tap1 = max(0.0, min(0.35, tap1))

    si = solve_jlc_signal_integrity(
        stackup_id=stackup_id,
        mode=mode,
        trace_w_mm=trace_w_mm,
        trace_gap_mm=trace_gap_mm,
        trace_len_mm=trace_len_mm,
        data_rate_mbps=rate_mbps,
        c_parasitic_pf=float(model.get("cCompPf", 0.8)),
        target_z_ohm=90.0 if "DIFF" in mode.upper() else 50.0,
        via_transitions=via_transitions,
        stub_mm=stub_mm,
    )
    z0_chan = float(si["results"]["zActualOhm"])
    r_drv = float(model.get("rDrvOhm", 50.0))
    z_term = 100.0 if "DIFF" in mode.upper() else 50.0
    if "DIFF" in mode.upper() and r_drv < 80.0:
        r_drv_eff = 2.0 * r_drv
    else:
        r_drv_eff = r_drv

    v_swing = float(model.get("vSwingV", 0.4))
    c_comp = float(model.get("cCompPf", 0.8)) * 1e-12
    l_pkg = float(model.get("lPkgNh", 1.0)) * 1e-9
    t_rise_s = float(model.get("tRisePs", 150.0)) * 1e-12

    ui_s = 1.0 / (rate_mbps * 1e6)
    sps = 24  # samples per UI
    n_bits = 127
    bits = _gen_prbs7(n_bits)
    # Upsample TX NRZ bits with smooth Gaussian/RC rise edge
    n_tot = n_bits * sps
    dt = ui_s / sps
    t_axis = np.arange(n_tot) * dt

    tx_raw = np.repeat(bits * (v_swing * 0.5), sps)
    # Apply rise-time smoothing & channel response in FFT domain
    freqs = np.fft.rfftfreq(n_tot, d=dt)
    w = 2.0 * np.pi * freqs
    f_ghz = freqs * 1e-9

    # 1. TX rise edge filter
    f_rise = 0.35 / max(10e-12, t_rise_s)
    h_edge = 1.0 / np.sqrt(1.0 + (freqs / f_rise) ** 4) * np.exp(-1j * w * 0.35 * t_rise_s)

    # 2. IBIS Package RLC + C_comp pole + driver launch reflection
    # Launch transfer into Z0
    gamma_launch = (z0_chan - r_drv_eff) / max(1.0, z0_chan + r_drv_eff)
    launch_scale = 1.0 - 0.35 * abs(gamma_launch)
    w_pkg = 1.0 / max(1e-12, math.sqrt(max(1e-24, l_pkg * c_comp)))
    h_pkg = 1.0 / (1.0 - (w / w_pkg) ** 2 + 1j * 0.72 * (w / w_pkg))

    # 3. Real JLC Stackup PCB transmission-line attenuation + via stub notch
    # Dielectric loss: 8.686 * (pi * f * sqrt(er_eff) * tan_delta / c0) [dB/m] (~12-20 dB/m @ 4GHz FR4)
    # Conductor skin-effect loss: ~9.5 * sqrt(f_ghz) [dB/m] on narrow 0.15-0.22mm traces
    st = JLC_STACKUPS.get(stackup_id, JLC_STACKUPS["JLC04161H-7628"])
    df = float(st.get("df", 0.018))
    er_eff = 0.65 * float(st.get("er", 4.6)) + 0.35
    len_m = float(trace_len_mm) * 1e-3
    w_scale = max(0.7, 0.22 / max(0.10, float(trace_w_mm)))
    alpha_dielec = 8.686 * (math.pi * freqs * math.sqrt(er_eff) * df / 2.99792e8)
    alpha_cond = 9.5 * w_scale * np.sqrt(np.maximum(0.01, f_ghz))
    loss_db = (alpha_dielec + alpha_cond) * len_m + via_transitions * (0.28 + 0.25 * f_ghz)
    if stub_mm > 0.15:
        f_notch = 75.0 / (stub_mm * math.sqrt(er_eff))
        notch_term = 14.0 * np.exp(-(((f_ghz - f_notch) / max(0.4, 0.16 * f_notch)) ** 2))
        loss_db = loss_db + notch_term
    # Group-delay dispersion phase (skin + dielectric Kramers-Kronig lag)
    h_chan = (10.0 ** (-loss_db / 20.0)) * launch_scale * np.exp(-1j * 0.14 * loss_db * 0.115)

    # 4. Receiver active CTLE transfer function (exact unit DC gain + Nyquist boost_db peaking)
    f_nyq = 0.5 / ui_s
    boost_lin = 10.0 ** (boost_db / 20.0)
    wz = 2.0 * np.pi * (f_nyq / max(1.05, boost_lin))
    wp1 = 2.0 * np.pi * (1.15 * f_nyq)
    wp2 = 2.0 * np.pi * (2.60 * f_nyq)
    if boost_db > 0.2:
        h_ctle = (1.0 + 1j * w / wz) / ((1.0 + 1j * w / wp1) * (1.0 + 1j * w / wp2))
    else:
        h_ctle = np.ones_like(w, dtype=np.complex128)

    tx_spec = np.fft.rfft(tx_raw)
    rx_raw = np.fft.irfft(tx_spec * h_edge * h_pkg * h_chan, n=n_tot)
    rx_ctle = np.fft.irfft(tx_spec * h_edge * h_pkg * h_chan * h_ctle, n=n_tot)

    # 5. Adaptive 1-tap DFE post-cursor ISI cancellation (bounded by user dfe_tap1 ceiling)
    rx_eq = rx_ctle.copy()
    if tap1 > 1e-4:
        best_off = sps // 2
        best_amp = -1.0
        for off in range(sps):
            a_m = float(np.mean(np.abs(rx_ctle[20 * sps + off :: sps])))
            if a_m > best_amp:
                best_amp = a_m
                best_off = off
        sym_vals = rx_ctle[best_off::sps]
        v_scale = max(1e-4, float(np.mean(np.abs(sym_vals[10:]))))
        # Estimate actual post-cursor correlation h1 in the equalized cursor samples
        if len(sym_vals) > 20:
            s_cur = sym_vals[11:]
            s_prev = np.where(sym_vals[10:-1] >= 0.0, 1.0, -1.0)
            s_self = np.where(sym_vals[11:] >= 0.0, 1.0, -1.0)
            res_cur = s_cur - v_scale * s_self
            h1_est = float(np.mean(res_cur * s_prev)) / v_scale
            tap_eff = max(0.0, min(tap1, h1_est))
        else:
            tap_eff = tap1
        if tap_eff > 1e-4:
            for b_idx in range(2, n_bits):
                prev_s = 1.0 if rx_eq[(b_idx - 1) * sps + best_off] >= 0.0 else -1.0
                sl = slice(b_idx * sps, (b_idx + 1) * sps)
                rx_eq[sl] = rx_eq[sl] - tap_eff * v_scale * prev_s

    def _measure_eye(sig: np.ndarray) -> tuple[float, float, list[list[float]]]:
        seg_n = 2 * sps
        traces_out: list[list[float]] = []
        eye_h_cols = []
        for k in range(10, n_bits - 3, 2):
            seg = sig[k * sps : k * sps + seg_n]
            if len(seg) == seg_n and len(traces_out) < 16:
                traces_out.append([round(float(x), 4) for x in seg])
        # Compute eye opening inside middle 40% of 1st UI (samples 0.3*sps .. 0.7*sps)
        u_lo = max(1, int(0.30 * sps))
        u_hi = min(sps - 1, int(0.70 * sps))
        cols = []
        for b in range(10, n_bits - 2):
            cols.append(sig[b * sps : (b + 1) * sps])
        mat = np.vstack(cols)
        for c_idx in range(sps):
            col_vals = mat[:, c_idx]
            pos = col_vals[col_vals > 0.0]
            neg = col_vals[col_vals <= 0.0]
            if len(pos) > 2 and len(neg) > 2:
                eye_h_cols.append(float(np.min(pos) - np.max(neg)))
            else:
                eye_h_cols.append(0.0)
        center_h = max(0.0, float(np.max(eye_h_cols[u_lo : u_hi + 1])))
        open_cols = sum(1 for h_v in eye_h_cols if h_v > 0.08 * v_swing)
        eye_pct = min(98.0, round(center_h / max(1e-4, v_swing) * 100.0, 1))
        eye_width_ps = round((open_cols / sps) * (ui_s * 1e12), 1)
        return eye_pct, eye_width_ps, traces_out

    raw_pct, raw_w_ps, raw_traces = _measure_eye(rx_raw)
    eq_pct, eq_w_ps, eq_traces = _measure_eye(rx_eq)

    ui_ps = round(ui_s * 1e12, 1)
    st_out = "PASS" if eq_pct >= 52.0 else ("WARN" if eq_pct >= 32.0 else "CRITICAL")

    return {
        "presetId": ibis_preset,
        "ibisModel": model,
        "stackupId": st["id"],
        "dataRateMbps": round(rate_mbps, 1),
        "uiPs": ui_ps,
        "ctleBoostDb": round(boost_db, 1),
        "dfeTap1": round(tap1, 3),
        "rawEyeHeightPct": raw_pct,
        "eqEyeHeightPct": eq_pct,
        "eyeGainPct": round(eq_pct - raw_pct, 1),
        "rawEyeWidthPs": raw_w_ps,
        "eqEyeWidthPs": eq_w_ps,
        "eyeTracesRaw": raw_traces,
        "eyeTracesEq": eq_traces,
        "zActualOhm": z0_chan,
        "status": st_out,
        "summary": (
            f"{model['name']} @ {rate_mbps:g}Mbps: 原始眼高 {raw_pct}% ({raw_w_ps}ps) -> "
            f"CTLE({boost_db:.1f}dB)+DFE({tap1:.2f}) 均衡后 {eq_pct}% ({eq_w_ps}ps, 裕量 {eq_pct - raw_pct:+.1f}%)"
        ),
    }
