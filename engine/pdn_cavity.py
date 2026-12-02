#!/usr/bin/env python3
"""
EasySim 2D Power-Ground Cavity Modal Resonance & 3D Via Anti-Pad Parasitic Solver.
Solves rectangular parallel-plate Helmholtz cavity eigenmodes f_mn, 2D standing-wave
impedance distribution |Z(x, y)| damped by decoupling capacitors at real coordinates,
and coaxial 3D via barrel inductance + anti-pad capacitance parasitics.
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np

from engine.jlc_si import JLC_STACKUPS

C0 = 2.99792458e8


def solve_pdn_cavity_resonance(
    pcb: dict[str, Any] | None,
    stackup_id: str = "JLC04161H-7628",
    via_drill_mm: float = 0.25,
    antipad_mm: float = 0.65,
    via_len_mm: float = 1.60,
) -> dict[str, Any]:
    """Computes 2D rectangular PDN plane cavity eigenmodes, cap-damped standing wave heatmap, and 3D via parasitics."""
    pcb_d = pcb or {}
    st = JLC_STACKUPS.get(stackup_id, JLC_STACKUPS["JLC04161H-7628"])
    w_mm = max(15.0, float(pcb_d.get("wMm", 60.0)))
    h_mm = max(15.0, float(pcb_d.get("hMm", 45.0)))
    er = float(st.get("er", 4.6))
    df = float(st.get("df", 0.018))
    d_plane_m = max(0.06e-3, float(st.get("hDielectricMm", 0.21)) * 1e-3)

    w_m = w_mm * 1e-3
    h_m = h_mm * 1e-3
    sqrt_er = math.sqrt(er)

    # Locate capacitor coordinates for cavity mode damping
    caps_xy: list[tuple[float, float]] = []
    for fp in pcb_d.get("footprints") or []:
        if str(fp.get("des", "")).upper().startswith("C"):
            caps_xy.append((float(fp.get("x", w_mm * 0.5)), float(fp.get("y", h_mm * 0.5))))
    if not caps_xy:
        caps_xy = [(w_mm * 0.35, h_mm * 0.5), (w_mm * 0.65, h_mm * 0.5)]

    mode_pairs = [(1, 0), (0, 1), (1, 1), (2, 0), (0, 2), (2, 1)]
    modes_out: list[dict[str, Any]] = []
    # Characteristic cavity sheet impedance Z0_cav ~ (eta0 * d / sqrt(er)) / sqrt(W * H)
    eta0 = 376.73
    base_q = 1.0 / max(0.012, df + 0.015)

    for m, n in mode_pairs:
        f_hz = (C0 / (2.0 * sqrt_er)) * math.sqrt((m / w_m) ** 2 + (n / h_m) ** 2)
        f_mhz = round(f_hz / 1e6, 1)
        # Estimate capacitor modal damping from cap positions
        damp_acc = 0.0
        for cx, cy in caps_xy[:64]:
            u_x = math.cos(m * math.pi * cx / w_mm)
            u_y = math.cos(n * math.pi * cy / h_mm)
            damp_acc += (u_x * u_y) ** 2
        q_eff = base_q / (1.0 + 0.85 * damp_acc)
        # Modal peak impedance
        z_undamped = (2.0 * math.pi * f_hz * 4e-7 * math.pi * d_plane_m / max(1, m + n)) * base_q * 0.12
        z_damped = z_undamped * (q_eff / base_q)
        modes_out.append({
            "mode": f"TM{m}{n}",
            "m": m,
            "n": n,
            "freqMhz": f_mhz,
            "peakZOhm": round(max(0.15, z_undamped), 3),
            "dampedZOhm": round(max(0.06, z_damped), 3),
        })

    modes_out.sort(key=lambda r: r["freqMhz"])
    dom = max(modes_out[:3], key=lambda r: r["dampedZOhm"])

    # 2D standing wave field |Z(x, y)| at dominant resonance mode (TM_m0_n0)
    nx, ny = 40, 28
    xs = np.linspace(0.0, w_mm, nx)
    ys = np.linspace(0.0, h_mm, ny)
    xx, yy = np.meshgrid(xs, ys)
    dm, dn = dom["m"], dom["n"]
    # Modal electric field / voltage standing wave E_z ~ cos(m*pi*x/W)*cos(n*pi*y/H)
    stand = np.abs(np.cos(dm * math.pi * xx / w_mm) * np.cos(dn * math.pi * yy / h_mm))
    # Local capacitor impedance depression wells around real PCB caps
    damp_map = np.ones((ny, nx), dtype=np.float64)
    sigma_mm = max(3.5, min(w_mm, h_mm) * 0.08)
    for cx, cy in caps_xy[:64]:
        r2 = (xx - cx) ** 2 + (yy - cy) ** 2
        damp_map *= 1.0 - 0.55 * np.exp(-r2 / (2.0 * sigma_mm * sigma_mm))

    z_grid = (0.04 + dom["peakZOhm"] * (0.15 + 0.85 * stand ** 1.6)) * damp_map
    max_z = round(float(np.max(z_grid)), 3)

    # 3D Via Barrel & Anti-Pad Parasitic Extractor
    d_pad_mm = via_drill_mm + 0.22
    ratio_ap = max(1.25, antipad_mm / max(0.15, d_pad_mm))
    # Coaxial anti-pad capacitance across copper plane pair + barrel fringe
    c_antipad_pf = round((1.41 * er * (0.035 * 4.0) * d_pad_mm) / max(0.08, antipad_mm - d_pad_mm) + 0.14 * er / math.log(ratio_ap), 3)
    # Goldfarb/bogatin cylinder barrel inductance L = 0.2 * h * (ln(4*h/d) + 1) [nH]
    l_via_nh = round(0.2 * via_len_mm * (math.log(max(2.0, 4.0 * via_len_mm / max(0.1, via_drill_mm))) + 1.0), 3)
    z_via_ohm = round(math.sqrt((l_via_nh * 1e-9) / max(1e-14, c_antipad_pf * 1e-12)), 2)
    f_via_ghz = round(1.0 / (2.0 * math.pi * math.sqrt((l_via_nh * 1e-9) * (c_antipad_pf * 1e-12))) / 1e9, 2)

    status = "PASS" if max_z <= 1.2 else ("WARN" if max_z <= 3.0 else "CRITICAL")
    return {
        "stackupId": st["id"],
        "boardWmm": round(w_mm, 2),
        "boardHmm": round(h_mm, 2),
        "dominantMode": dom["mode"],
        "dominantFreqMhz": dom["freqMhz"],
        "modes": modes_out,
        "gridNx": nx,
        "gridNy": ny,
        "fieldZOhm": [[round(float(v), 3) for v in row] for row in z_grid],
        "maxZOhm": max_z,
        "capCount": len(caps_xy),
        "viaParasitics": {
            "drillMm": via_drill_mm,
            "antipadMm": antipad_mm,
            "viaLenMm": via_len_mm,
            "cAntipadPf": c_antipad_pf,
            "lViaNh": l_via_nh,
            "zViaOhm": z_via_ohm,
            "fResGhz": f_via_ghz,
        },
        "status": status,
        "summary": (
            f"2D 平面谐振主模态 {dom['mode']} @ {dom['freqMhz']}MHz (峰值 |Z|={max_z}Ω, {len(caps_xy)} 颗电容阻尼) | "
            f"3D 过孔反焊盘 C={c_antipad_pf}pF, L={l_via_nh}nH, Z_via={z_via_ohm}Ω (f_res={f_via_ghz}GHz)"
        ),
    }
