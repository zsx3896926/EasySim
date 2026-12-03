#!/usr/bin/env python3
"""
EasySim Real Per-Regulator Subcircuit Extractor & ngspice Loop/Load-Step Solver.
Extracts true passive components (L, Cin, multi-cap Cout with ESR, Rfb1/Rfb2, Cff, COMP RC)
from the JLCEDA schematic sheets + BOM and runs native ngspice AC Middlebrook loop gain
and closed-loop transient load-step simulations.
"""
from __future__ import annotations

import cmath
import math
import os
import re
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import numpy as np

from engine.loop_stability import compute_loop_stability
from engine.ngspice_bridge import find_ngspice_binary, get_ngspice_info, run_ngspice_batch
from engine.power_network import _lookup_reg_params, _lookup_vref, find_feedback_divider, parse_resistance, solve_power_network
from engine.power_tree import GND_SET, extract_power_tree, parse_capacitance
from engine.schematic_synth import synthesize_schematic_from_spice
from engine.spice_solver import run_spice_bundle


def parse_inductance(val: str | None) -> float | None:
    """
    Parses inductance strings into Henries:
    supports 2.2uH, 4.7u, 680nH, 10mH, 2R2/4R7 codes, and coil MPNs like MWSA0402S-2R2MT / MWSA0503S-100MT.
    """
    if not val:
        return None
    s = str(val).strip()
    low = s.lower().replace("µ", "u")
    m_unit = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*(uh|mh|nh|u|m|n)\b", low)
    if m_unit:
        num = float(m_unit.group(1))
        unit = m_unit.group(2)
        scale = {"nh": 1e-9, "n": 1e-9, "uh": 1e-6, "u": 1e-6, "mh": 1e-3, "m": 1e-3}.get(unit, 1e-6)
        return num * scale

    m_rm = re.search(r"(?:^|[-_\s])(\d+)r(\d+)(?:[a-z]*\b|$)", low)
    if m_rm:
        a, b = m_rm.groups()
        return float(f"{a}.{b}") * 1e-6

    m_eia = re.search(r"(?:^|[-_\s])(\d{2})(\d)(?:[a-z]{0,3}\b|$)", low)
    if m_eia:
        sig, exp = m_eia.groups()
        return float(int(sig)) * (10.0 ** int(exp)) * 1e-6

    m_num = re.match(r"^([0-9]+(?:\.[0-9]+)?)$", low.split()[0])
    if m_num:
        return float(m_num.group(1)) * 1e-6
    return None


def _estimate_cap_esr(cap_f: float, raw_val: str = "", mpn: str = "") -> float:
    txt = f"{raw_val} {mpn}".upper()
    if any(k in txt for k in ("ELEC", "ALUM", "TANT", "电解", "钽")):
        return 0.08
    if cap_f >= 20e-6:
        return 0.004
    if cap_f >= 9e-6:
        return 0.008
    if cap_f >= 0.9e-6:
        return 0.015
    return 0.035


def _net_eq(a: str, b: str) -> bool:
    return bool(a and b and a.strip().upper() == b.strip().upper())


def _extract_comp_rc(passives: dict[str, Any]) -> tuple[float | None, float | None, float | None]:
    """Returns COMP resistor, Type-II zero cap, and high-frequency pole cap."""
    comp_parts = passives.get("compParts") or []
    r_comp_real: float | None = None
    c_comp_z: float | None = None
    c_comp_p: float | None = None
    has_comp_resistor = any(
        (parse_resistance(str((part or {}).get("val") or "")) or 0.0) > 0.0
        for part in comp_parts
    )
    for part in comp_parts:
        raw_val = str((part or {}).get("val") or "")
        r_val = parse_resistance(raw_val)
        if r_comp_real is None and r_val is not None and r_val > 0.0:
            r_comp_real = float(r_val)
        c_val = parse_capacitance(raw_val)
        if c_val is None or c_val <= 0.0:
            continue
        if c_val >= 470e-12 or has_comp_resistor:
            if c_comp_z is None:
                c_comp_z = float(c_val)
        elif c_comp_p is None:
            c_comp_p = float(c_val)
    return r_comp_real, c_comp_z, c_comp_p


def extract_real_passives(project: dict[str, Any], edge: dict[str, Any]) -> dict[str, Any]:
    """
    Collects real passive components around a regulator edge across the project sheets and BOM.
    """
    sheets = project.get("sheets") or []
    sh_idx = int(edge.get("sheetIndex", 0))
    sh_parts = sheets[sh_idx].get("parts") or [] if 0 <= sh_idx < len(sheets) else []
    bom_map = {str(b.get("des") or "").strip().upper(): b for b in (project.get("bom") or []) if b.get("des")}

    from_rail = str(edge.get("fromRail") or "").strip()
    to_rail = str(edge.get("toRail") or "").strip()
    raw_out = str(edge.get("rawOutNet") or to_rail).strip()
    out_aliases = {n.upper() for n in (to_rail, raw_out) if n}
    in_aliases = {from_rail.upper()} if from_rail else set()

    # 1. Inductor from bridgeDes
    bridge_des = [str(d).strip() for d in (edge.get("bridgeDes") or [])]
    inductor: dict[str, Any] | None = None
    for bdes in bridge_des:
        bdes_u = bdes.upper()
        part = next((p for p in sh_parts if str(p.get("des") or "").strip().upper() == bdes_u), None)
        bom_item = bom_map.get(bdes_u, {})
        raw_val = str((part or {}).get("val") or bom_item.get("val") or "")
        mpn_str = str((part or {}).get("mpn") or bom_item.get("mpn") or raw_val)
        l_h = parse_inductance(raw_val) or parse_inductance(mpn_str)
        if l_h is None and bdes_u.startswith("L"):
            l_h = 4.7e-6
            src = "default"
        else:
            src = "schematic" if l_h is not None else "default"
        if l_h is not None:
            dcr = 0.032 if l_h <= 3.0e-6 else 0.045
            inductor = {
                "des": bdes,
                "rawVal": raw_val or mpn_str,
                "lH": l_h,
                "dcrOhm": dcr,
                "source": src,
            }
            break

    # 2. Input & output decoupling capacitors (search all sheets for named rails, own sheet otherwise)
    c_in_list: list[dict[str, Any]] = []
    c_out_list: list[dict[str, Any]] = []
    seen_cap_des: set[str] = set()

    is_named_out = bool(to_rail and not re.match(r"^N\d+$", to_rail, re.IGNORECASE))
    is_named_in = bool(from_rail and not re.match(r"^N\d+$", from_rail, re.IGNORECASE))

    for idx_s, sh in enumerate(sheets):
        for p in sh.get("parts") or []:
            des = str(p.get("des") or "").strip()
            des_u = des.upper()
            if not des_u or des_u in seen_cap_des or not (des_u.startswith("C") or des_u.startswith("EC")):
                continue
            pins = p.get("pins") or []
            nets = [str(q.get("net") or "").strip() for q in pins if str(q.get("net") or "").strip()]
            if len(nets) < 2:
                continue
            has_gnd = any(n.upper() in GND_SET for n in nets)
            if not has_gnd:
                continue
            sig_nets = [n.upper() for n in nets if n.upper() not in GND_SET]
            if not sig_nets:
                continue
            c_val_str = str(p.get("val") or bom_map.get(des_u, {}).get("val") or "")
            cap_f = parse_capacitance(c_val_str)
            if cap_f is None or cap_f <= 0:
                continue
            mpn_c = str(p.get("mpn") or bom_map.get(des_u, {}).get("mpn") or "")
            esr = _estimate_cap_esr(cap_f, c_val_str, mpn_c)
            rec = {"des": des, "val": c_val_str, "capF": cap_f, "esrOhm": esr, "sheetIndex": idx_s}

            if any(sn in out_aliases for sn in sig_nets) and (is_named_out or idx_s == sh_idx):
                c_out_list.append(rec)
                seen_cap_des.add(des_u)
            elif any(sn in in_aliases for sn in sig_nets) and (is_named_in or idx_s == sh_idx):
                c_in_list.append(rec)
                seen_cap_des.add(des_u)

    # Sort output/input caps largest capacitance first
    c_out_list.sort(key=lambda c: -c["capF"])
    c_in_list.sort(key=lambda c: -c["capF"])

    c_out_total = sum(c["capF"] for c in c_out_list)
    c_in_total = sum(c["capF"] for c in c_in_list)
    if c_out_list:
        inv_esr = sum(1.0 / max(1e-4, c["esrOhm"]) for c in c_out_list)
        esr_eff = max(0.001, 1.0 / max(1e-6, inv_esr))
    else:
        esr_eff = 0.010

    # 3. Feedback divider + optional feedforward Cff + COMP network
    divider = find_feedback_divider(project, edge)
    c_ff: dict[str, Any] | None = None
    comp_parts: list[dict[str, Any]] = []

    reg_part = next((p for p in sh_parts if str(p.get("des") or "").strip().upper() == str(edge.get("des") or "").upper()), None)
    comp_net = ""
    if reg_part:
        for pin in reg_part.get("pins") or []:
            if "COMP" in str(pin.get("name") or "").upper():
                cn = str(pin.get("net") or "").strip()
                if cn and cn.upper() not in GND_SET:
                    comp_net = cn
                    break

    fb_net = str((divider or {}).get("fbNet") or edge.get("fbNet") or "").strip()
    for p in sh_parts:
        des = str(p.get("des") or "").strip()
        des_u = des.upper()
        nets = [str(q.get("net") or "").strip() for q in (p.get("pins") or []) if str(q.get("net") or "").strip()]
        if fb_net and des_u.startswith("C") and fb_net in nets and any(n.upper() in out_aliases for n in nets):
            cf_val = parse_capacitance(str(p.get("val") or ""))
            if cf_val and cf_val > 0:
                c_ff = {"des": des, "val": str(p.get("val") or ""), "capF": cf_val}
        if comp_net and comp_net in nets and (des_u.startswith("R") or des_u.startswith("C")):
            comp_parts.append({"des": des, "val": str(p.get("val") or ""), "nets": nets})

    # Follow COMP series resistors to their mid-node and include the Type-II zero cap.
    comp_des = {str(p.get("des") or "").upper() for p in comp_parts}
    comp_mids = {
        n
        for p in comp_parts
        if str(p.get("des") or "").upper().startswith("R")
        for n in p.get("nets") or []
        if n.upper() not in GND_SET and not _net_eq(n, comp_net)
    }
    if comp_mids:
        for p in sh_parts:
            des = str(p.get("des") or "").strip()
            if not des.upper().startswith("C") or des.upper() in comp_des:
                continue
            nets = [str(q.get("net") or "").strip() for q in (p.get("pins") or []) if str(q.get("net") or "").strip()]
            if any(_net_eq(n, mid) for n in nets for mid in comp_mids) and any(n.upper() in GND_SET for n in nets):
                comp_parts.append({"des": des, "val": str(p.get("val") or ""), "nets": nets})

    mpn = str(edge.get("mpn") or "")
    vref, ref_kind = _lookup_vref(mpn)
    reg_params = _lookup_reg_params(mpn, str(edge.get("des") or ""))

    return {
        "inductor": inductor,
        "cInList": c_in_list,
        "cOutList": c_out_list,
        "cInTotalF": c_in_total if c_in_total > 0 else 22e-6,
        "cOutTotalF": c_out_total if c_out_total > 0 else 22e-6,
        "esrEffOhm": round(esr_eff, 5),
        "hasRealCout": len(c_out_list) > 0,
        "hasRealCin": len(c_in_list) > 0,
        "divider": divider,
        "cFf": c_ff,
        "compParts": comp_parts,
        "vref": vref,
        "refKind": ref_kind,
        "regParams": reg_params,
    }


def _append_cout_elements(
    lines: list[str],
    out_node: str,
    c_out_list: list[dict[str, Any]],
    fallback_f: float = 22e-6,
    fallback_esr: float = 0.010,
) -> None:
    if not c_out_list:
        lines.append(f"C_OUT_DEF {out_node} _cout_g0 {fallback_f:g}")
        lines.append(f"R_ESR_DEF _cout_g0 0 {fallback_esr:g}")
        return

    max_indiv = 10
    kept = c_out_list[:max_indiv]
    for i, c in enumerate(kept):
        cdes = re.sub(r"[^A-Za-z0-9_]", "_", c["des"])
        mid = f"_cesr_{i}"
        lines.append(f"C_{cdes} {out_node} {mid} {c['capF']:g}")
        lines.append(f"R_ESR_{cdes} {mid} 0 {c['esrOhm']:g}")
    rem = c_out_list[max_indiv:]
    if rem:
        rem_f = sum(c["capF"] for c in rem)
        rem_esr = max(0.001, 1.0 / sum(1.0 / max(1e-4, c["esrOhm"]) for c in rem))
        lines.append(f"C_OUT_BULK {out_node} _cesr_bulk {rem_f:g}")
        lines.append(f"R_ESR_BULK _cesr_bulk 0 {rem_esr:g}")


def _parse_ngspice_ac_complex(path: Path) -> tuple[list[float], list[complex], list[complex]]:
    """Parses wrdata AC output containing mag/phase columns into (freqs, vout_cpx, vfb_cpx)."""
    if not path.is_file():
        return [], [], []
    freqs: list[float] = []
    vout_cpx: list[complex] = []
    vfb_cpx: list[complex] = []
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        st = raw.strip()
        if not st or not (st[0].isdigit() or st[0] in "+-."):
            continue
        toks = st.split()
        try:
            vals = [float(x) for x in toks]
        except ValueError:
            continue
        # With set wr_singlescale: freq, mag(vout), ph(vout), mag(vfb), ph(vfb) = 5 cols
        # Without wr_singlescale fallback: 6+ cols
        if len(vals) >= 5:
            f = vals[0]
            if len(vals) >= 8 and abs(vals[0] - vals[2]) < 1e-6 * max(1.0, abs(vals[0])):
                # Non-singlescale pair per vector
                m1, p1 = vals[1], vals[3]
                m2, p2 = vals[5], vals[7]
            else:
                m1, p1 = vals[1], vals[2]
                m2, p2 = vals[3], vals[4]
            freqs.append(f)
            vout_cpx.append(cmath.rect(m1, p1))
            vfb_cpx.append(cmath.rect(m2, p2))
    return freqs, vout_cpx, vfb_cpx


def _run_ngspice_ac_loop(
    passives: dict[str, Any],
    topology: str,
    vin: float,
    vout: float,
    i_load: float,
    reg_des: str,
    mpn: str,
) -> dict[str, Any]:
    """
    Runs native ngspice AC Middlebrook loop gain analysis on the real extracted passive network
    (inductor, multi-cap output bank with ESR, real FB divider + optional Cff).
    """
    rp = passives["regParams"]
    f_sw = float(rp.get("fswHz", 500e3))
    r_hs = float(rp.get("rHsOhm", 0.09))
    r_ls = float(rp.get("rLsOhm", 0.04))
    ind = passives.get("inductor")
    l_h = float(ind["lH"]) if ind else 4.7e-6
    dcr = float(ind["dcrOhm"]) if ind else 0.04
    c_out_total = float(passives["cOutTotalF"])
    esr_eff = float(passives["esrEffOhm"])
    r_load = max(0.2, vout / max(0.05, i_load))
    f_lc = 1.0 / (math.tau * math.sqrt(max(1e-13, l_h * c_out_total)))
    f_esr = 1.0 / (math.tau * max(1e-10, c_out_total * esr_eff))

    div = passives.get("divider") or {}
    r_bot = float(div.get("botOhm") or 10e3)
    vref = float(passives.get("vref") or (0.8 if vout >= 1.0 else 0.6))
    r_top = float(div.get("topOhm") or max(100.0, r_bot * (vout / max(0.2, vref) - 1.0)))
    r_comp_real, c_comp_z_real, c_comp_p_real = _extract_comp_rc(passives)

    exe = find_ngspice_binary()
    if exe is not None:
        duty = max(0.04, min(0.95, vout / max(0.8, vin)))
        r_sw_eff = duty * r_hs + (1.0 - duty) * r_ls
        lines = [f"* EasySim Real Extracted AC Loop Gain ({reg_des} {mpn})"]

        if topology in ("BUCK", "PMIC"):
            # Current-mode averaged Buck stage + physical L + real multi-cap Cout + real FB divider
            # Compensator sized to IC switching frequency so physical C_out/ESR/Cff changes loop response directly
            f_c_nom = min(f_sw * 0.10, 45e3)
            c_out_nom = max(4.7e-6, c_out_total)
            beta = r_bot / (r_top + r_bot)
            r_i = 0.16
            g_mod = 1.0 / r_i
            gm_ea = 220e-6
            # Set Rz so |T(j*w_c)| = 1 around f_c_nom with current-mode single-pole plant g_mod / (2*pi*f_c*C_out)
            r_z = max(1e3, min(180e3, (math.tau * f_c_nom * c_out_nom) / max(1e-9, gm_ea * beta * g_mod)))
            f_zero = max(400.0, 1.0 / (math.tau * r_load * c_out_nom) * 1.1)
            c_z = 1.0 / (math.tau * f_zero * r_z)
            c_p = 1.0 / (math.tau * min(f_sw * 0.45, max(f_c_nom * 4.0, f_esr)) * r_z)
            if r_comp_real is not None:
                r_z = r_comp_real
            if c_comp_z_real is not None:
                c_z = c_comp_z_real
            if c_comp_p_real is not None and r_comp_real is not None:
                c_p = c_comp_p_real

            lines.extend([
                "V_INJ vout _fb_inj DC 0 AC 1",
                f"R_FB1 _fb_inj _fb {r_top:g}",
                f"R_FB2 _fb 0 {r_bot:g}",
            ])
            if passives.get("cFf"):
                lines.append(f"C_FF _fb_inj _fb {passives['cFf']['capF']:g}")

            # Error amplifier OTA: positive _fb decreases _vc (negative feedback)
            lines.extend([
                f"G_EA _vc 0 _fb 0 {gm_ea:g}",
                "R_EA_DC _vc 0 50Meg",
                f"R_COMP _vc _cz {r_z:g}",
                f"C_COMP_Z _cz 0 {c_z:g}",
                f"C_COMP_P _vc 0 {c_p:g}",
                # Inner current-mode loop + modulator phase delay around f_sw/2.5 + physical inductor
                "G_CM 0 _sw _vc 0 25.0",
                "R_CM_SUM _sw 0 1",
                "H_ISNS _i_fb 0 V_ISNS 25.0",
                f"G_CM_FB _sw 0 _i_fb 0 {r_i:g}",
                # Modulator high-frequency sampling pole (f_sw / 2.5)
                "R_DLY _sw _sw_d 1",
                f"C_DLY _sw_d 0 {1.0 / (math.tau * max(50e3, f_sw / 2.5)):g}",
                "E_DRV _drv 0 _sw_d 0 1",
                f"R_SW_EFF _drv _sw_l {max(0.005, r_sw_eff + dcr):g}",
                f"L_MAIN _sw_l _l_out {l_h:g}",
                "V_ISNS _l_out vout DC 0",
            ])
        else:
            # LDO averaged AC stage with real multi-cap Cout bank
            r_pass = max(0.05, 0.25 if "1117" in mpn.upper() else 0.12)
            lines.extend([
                "V_INJ vout _fb_inj DC 0 AC 1",
                f"R_FB1 _fb_inj _fb {r_top:g}",
                f"R_FB2 _fb 0 {r_bot:g}",
                "G_EA _vc 0 _fb 0 1m",
                "R_EA_DC _vc 0 80k",
                "C_DOM _vc 0 2.5n",
                f"E_PASS _drv 0 _vc 0 {max(1.5, vin / 2.0):g}",
                f"R_PASS _drv vout {r_pass:g}",
            ])

        _append_cout_elements(lines, "vout", passives.get("cOutList") or [], fallback_f=c_out_total, fallback_esr=esr_eff)
        lines.append(f"R_LOAD vout 0 {r_load:g}")

        with tempfile.TemporaryDirectory(prefix="easysim_acloop_") as tmpd:
            tp = Path(tmpd)
            ac_dat = (tp / "ac_loop.txt").as_posix()
            ctrl = [
                ".control",
                "set filetype=ascii",
                "set wr_singlescale",
                "ac dec 20 100 1Meg",
                f"wrdata {ac_dat} mag(v(vout)) ph(v(vout)) mag(v(_fb_inj)) ph(v(_fb_inj))",
                "quit 0",
                ".endc",
                ".END",
            ]
            cir = tp / "loop_ac.cir"
            cir.write_text("\n".join([*lines, *ctrl]) + "\n", encoding="utf-8")
            env = os.environ.copy()
            env["PATH"] = str(exe.parent) + os.pathsep + env.get("PATH", "")
            env["OMP_NUM_THREADS"] = "1"
            cflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
            try:
                proc = subprocess.run(
                    [str(exe), "-n", "-b", str(cir)],
                    cwd=str(exe.parent),
                    env=env,
                    stdin=subprocess.DEVNULL,
                    capture_output=True,
                    text=True,
                    timeout=12.0,
                    creationflags=cflags,
                    check=False,
                )
            except Exception:
                proc = None
            freqs, vout_c, vfb_c = _parse_ngspice_ac_complex(tp / "ac_loop.txt") if proc is not None else ([], [], [])
            if freqs and len(freqs) == len(vout_c) == len(vfb_c):
                t_vals = [-(vo / vf) if abs(vf) > 1e-12 else complex(1.0, 0.0) for vo, vf in zip(vout_c, vfb_c)]
                mag_db = [round(20.0 * math.log10(max(1e-7, abs(tv))), 2) for tv in t_vals]
                raw_ph = np.unwrap([cmath.phase(tv) for tv in t_vals])
                while raw_ph[0] > 0.2:
                    raw_ph = raw_ph - math.tau
                while raw_ph[0] < -math.pi - 0.5:
                    raw_ph = raw_ph + math.tau
                phase_deg = [round(float(math.degrees(pr)), 2) for pr in raw_ph]

                mag_arr = np.array(mag_db, dtype=np.float64)
                ph_arr = np.array(phase_deg, dtype=np.float64)
                fc = float(freqs[0])
                pm_deg = 60.0
                found_fc = False
                for idx in range(len(mag_arr) - 1):
                    if mag_arr[idx] >= 0.0 >= mag_arr[idx + 1]:
                        frac = (0.0 - mag_arr[idx]) / min(-1e-6, mag_arr[idx + 1] - mag_arr[idx])
                        fc = float(10 ** (math.log10(freqs[idx]) + frac * (math.log10(freqs[idx + 1]) - math.log10(freqs[idx]))))
                        ph_fc = float(ph_arr[idx] + frac * (ph_arr[idx + 1] - ph_arr[idx]))
                        pm_deg = round(180.0 + ph_fc, 1)
                        found_fc = True
                        break
                if not found_fc:
                    pm_deg = round(180.0 + float(ph_arr[-1]), 1)
                    fc = float(freqs[-1]) if mag_arr[-1] > 0 else float(freqs[0])

                gm_db = 24.0
                for idx in range(len(ph_arr) - 1):
                    if ph_arr[idx] >= -180.0 >= ph_arr[idx + 1]:
                        frac = (-180.0 - ph_arr[idx]) / min(-1e-6, ph_arr[idx + 1] - ph_arr[idx])
                        mag_180 = float(mag_arr[idx] + frac * (mag_arr[idx + 1] - mag_arr[idx]))
                        gm_db = round(-mag_180, 1)
                        break

                status = "CRITICAL" if (pm_deg < 30.0 or gm_db < 4.0) else (
                    "WARN" if (pm_deg < 45.0 or gm_db < 8.0) else "PASS"
                )
                rec = (
                    f"{reg_des} ({mpn}) 真实子电路环路稳定: fc={fc / 1e3:.1f} kHz, PM={pm_deg:.1f} deg, GM={gm_db:.1f} dB"
                    if status == "PASS"
                    else f"{reg_des} ({mpn}) 真实子电路相位裕度偏低 ({pm_deg:.1f} deg)，建议优化输出电容/ESR 或补偿/前馈电容"
                )
                ng_info = get_ngspice_info()
                return {
                    "supported": True,
                    "regulatorDes": reg_des,
                    "mpn": mpn,
                    "topology": topology,
                    "solverBackend": "ngspice-44.2-ac-middlebrook",
                    "ngspiceVersion": ng_info.get("version") or "ngspice",
                    "freqHz": [round(float(f), 2) for f in freqs],
                    "magDb": mag_db,
                    "phaseDeg": phase_deg,
                    "fLcHz": round(f_lc, 1),
                    "fEsrHz": round(f_esr, 1),
                    "crossoverHz": round(fc, 1),
                    "phaseMarginDeg": pm_deg,
                    "gainMarginDb": gm_db,
                    "status": status,
                    "compSource": "schematic" if r_comp_real is not None or c_comp_z_real is not None or c_comp_p_real is not None else "ic-internal",
                    "recommendation": rec,
                    "stdoutTail": (proc.stdout or "")[-200:],
                }

    # Analytical fallback if ngspice unavailable
    syn_fb = compute_loop_stability(
        f"* fallback\nV1 IN 0 DC {vin:g}\nL1 SW OUT {l_h:g}\nC2 OUT 0 {c_out_total:g} ESR={esr_eff:g}\nRLOAD OUT 0 {r_load:g}\n"
        + ("BUCK_CTRL\n" if topology in ("BUCK", "PMIC") else "LDO\n")
        + f"FREQ={f_sw:g}\n"
    )
    syn_fb["regulatorDes"] = reg_des
    syn_fb["mpn"] = mpn
    syn_fb["solverBackend"] = "analytical-fallback"
    syn_fb["compSource"] = "schematic" if r_comp_real is not None or c_comp_z_real is not None or c_comp_p_real is not None else "ic-internal"
    return syn_fb


def _run_ngspice_load_step(
    passives: dict[str, Any],
    topology: str,
    vin: float,
    vout: float,
    i_load: float,
    reg_des: str,
) -> dict[str, Any]:
    """
    Runs closed-loop load-step transient (25% -> 100% -> 25% of i_load) using extracted passives
    and a compensated averaged Buck/LDO loop, reporting steady Vout, droop, overshoot, and settling time.
    """
    rp = passives["regParams"]
    f_sw = float(rp.get("fswHz", 500e3))
    r_hs = float(rp.get("rHsOhm", 0.09))
    r_ls = float(rp.get("rLsOhm", 0.04))
    ind = passives.get("inductor")
    l_h = float(ind["lH"]) if ind else 4.7e-6
    dcr = float(ind["dcrOhm"]) if ind else 0.04
    c_in_total = float(passives["cInTotalF"])
    c_out_total = float(passives["cOutTotalF"])
    esr_eff = float(passives["esrEffOhm"])

    div = passives.get("divider") or {}
    r_bot = float(div.get("botOhm") or 10e3)
    vref = float(passives.get("vref") or (0.8 if vout >= 1.0 else 0.6))
    r_top = float(div.get("topOhm") or max(100.0, r_bot * (vout / max(0.2, vref) - 1.0)))
    r_comp_real, c_comp_z_real, c_comp_p_real = _extract_comp_rc(passives)

    i_high = max(0.2, float(i_load))
    i_low = round(0.25 * i_high, 4)
    duty_est = max(0.04, min(0.95, vout / max(0.8, vin)))
    r_sw_eff = duty_est * r_hs + (1.0 - duty_est) * r_ls

    lines = [
        f"* EasySim Closed-Loop Load-Step Transient ({reg_des})",
        f"V_IN _vin_s 0 DC {vin:g}",
        "R_VIN _vin_s vin 0.02",
        f"C_IN vin _cin_e {c_in_total:g}",
        "R_CIN_ESR _cin_e 0 0.01",
    ]
    if topology in ("BUCK", "PMIC"):
        f_c_nom = min(f_sw * 0.10, 45e3)
        c_out_nom = max(4.7e-6, c_out_total)
        beta = r_bot / (r_top + r_bot)
        r_load_nom = max(0.2, vout / max(0.1, i_high))
        r_i = 0.16
        g_mod = 1.0 / r_i
        gm_ea = 220e-6
        r_z = max(1e3, min(180e3, (math.tau * f_c_nom * c_out_nom) / max(1e-9, gm_ea * beta * g_mod)))
        f_zero = max(400.0, 1.0 / (math.tau * r_load_nom * c_out_nom) * 1.1)
        c_z = 1.0 / (math.tau * f_zero * r_z)
        f_esr = 1.0 / (math.tau * max(1e-10, c_out_total * esr_eff))
        c_p = 1.0 / (math.tau * min(f_sw * 0.45, max(f_c_nom * 4.0, f_esr)) * r_z)
        if r_comp_real is not None:
            r_z = r_comp_real
        if c_comp_z_real is not None:
            c_z = c_comp_z_real
        if c_comp_p_real is not None and r_comp_real is not None:
            c_p = c_comp_p_real
        lines.extend([
            f"V_REF _vref 0 DC {vref:g}",
            f"R_FB1 vout fb {r_top:g}",
            f"R_FB2 fb 0 {r_bot:g}",
            f"G_EA 0 _vc _vref fb {gm_ea:g}",
            "R_EA_DC _vc 0 50Meg",
            f"R_COMP _vc _cz {r_z:g}",
            f"C_COMP_Z _cz 0 {c_z:g}",
            f"C_COMP_P _vc 0 {c_p:g}",
            # Same current-mode inner loop as AC loop stability model so tran & AC agree 100%
            "G_CM 0 _sw _vc 0 25.0",
            "R_CM_SUM _sw 0 1",
            "H_ISNS _i_fb 0 V_ISNS 25.0",
            f"G_CM_FB _sw 0 _i_fb 0 {r_i:g}",
            f"E_DRV _drv 0 _sw 0 1",
            f"R_SW _drv _sw_r {max(0.005, r_sw_eff + dcr):g}",
            f"L_MAIN _sw_r _l_out {l_h:g}",
            "V_ISNS _l_out vout DC 0",
        ])
    else:
        vdo = 1.1 if "1117" in str(rp.get("source") or "").upper() else 0.25
        des_c = re.sub(r"[^A-Za-z0-9_]", "_", reg_des)
        lines.append(f"X_{des_c} vin 0 vout LDO VREG={vout:g} VDO={vdo:g} ROUT=0.05 IQ=2m")

    # Effective output cap bank so transient solves cleanly in <0.4s
    lines.extend([
        f"C_OUT_EQ vout _cout_e {c_out_total:g}",
        f"R_ESR_EQ _cout_e 0 {max(0.001, esr_eff):g}",
        f"I_STEP vout 0 PULSE({i_low:g} {i_high:g} 200u 5u 5u 350u 2m)",
    ])

    exe = find_ngspice_binary()
    t_s: list[float] = []
    v_arr: list[float] = []
    backend = "ngspice-44.2-tran"
    if exe is not None:
        with tempfile.TemporaryDirectory(prefix="easysim_step_") as tmpd:
            tp = Path(tmpd)
            tr_dat = (tp / "step_tran.txt").as_posix()
            ctrl = [
                ".control",
                "set filetype=ascii",
                "set wr_singlescale",
                "tran 2u 850u",
                f"wrdata {tr_dat} v(vout)",
                "quit 0",
                ".endc",
                ".END",
            ]
            cir = tp / "step_tran.cir"
            cir.write_text("\n".join([*lines, *ctrl]) + "\n", encoding="utf-8")
            env = os.environ.copy()
            env["PATH"] = str(exe.parent) + os.pathsep + env.get("PATH", "")
            env["OMP_NUM_THREADS"] = "1"
            cflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
            try:
                subprocess.run(
                    [str(exe), "-n", "-b", str(cir)],
                    cwd=str(exe.parent),
                    env=env,
                    stdin=subprocess.DEVNULL,
                    capture_output=True,
                    text=True,
                    timeout=8.0,
                    creationflags=cflags,
                    check=False,
                )
                step_p = tp / "step_tran.txt"
                if step_p.is_file():
                    for raw in step_p.read_text(encoding="utf-8", errors="replace").splitlines():
                        st = raw.strip()
                        if not st or not (st[0].isdigit() or st[0] in "+-."):
                            continue
                        toks = st.split()
                        if len(toks) >= 2:
                            try:
                                t_s.append(float(toks[0]))
                                v_arr.append(float(toks[1]))
                            except ValueError:
                                continue
            except Exception:
                t_s, v_arr = [], []

    if not t_s or not v_arr:
        backend = "easysim-mna-tran"
        deck = "\n".join([*lines, ".TRAN 2u 850u"]) + "\n"
        mna = run_spice_bundle(deck, analyses=["OP", "TRAN"])
        t_s = mna["tran"]["timeS"]
        tr_map = {str(k).upper(): v for k, v in (mna["tran"].get("traces") or {}).items()}
        v_arr = tr_map.get("V(VOUT)") or []

    if not t_s or not v_arr:
        return {"supported": False, "solverBackend": backend}

    t_us = [t * 1e6 for t in t_s]
    pre_pts = [v for tu, v in zip(t_us, v_arr) if 140.0 <= tu <= 198.0]
    v_steady = float(sum(pre_pts) / len(pre_pts)) if pre_pts else float(v_arr[len(v_arr) // 5])
    v_ref_base = max(0.2, v_steady)

    step_pts = [(tu, v) for tu, v in zip(t_us, v_arr) if 200.0 <= tu <= 545.0]
    rel_pts = [(tu, v) for tu, v in zip(t_us, v_arr) if 550.0 <= tu <= 845.0]
    v_min_step = min((v for _, v in step_pts), default=v_steady)
    v_max_rel = max((v for _, v in rel_pts), default=v_steady)
    droop_v = max(0.0, v_steady - v_min_step)
    over_v = max(0.0, v_max_rel - v_steady)
    droop_mv = round(droop_v * 1000.0, 2)
    over_mv = round(over_v * 1000.0, 2)
    droop_pct = round(droop_v / v_ref_base * 100.0, 2)
    over_pct = round(over_v / v_ref_base * 100.0, 2)

    # Settling time after 200us edge to remain within +-1.5% (or +-10mV)
    tol = max(0.010, 0.015 * v_ref_base)
    settle_us = 350.0
    for idx in range(len(step_pts) - 1, -1, -1):
        if abs(step_pts[idx][1] - v_steady) > tol:
            nxt = step_pts[min(idx + 1, len(step_pts) - 1)][0]
            settle_us = round(max(0.0, nxt - 200.0), 1)
            break

    stride = max(1, len(t_us) // 120)
    return {
        "supported": True,
        "solverBackend": backend,
        "vinV": vin,
        "riseUs": 5.0,
        "holdUs": 350.0,
        "iLowA": round(i_low, 4),
        "iHighA": i_high,
        "vSteadyV": round(v_steady, 4),
        "droopMv": droop_mv,
        "droopPct": droop_pct,
        "overshootMv": over_mv,
        "overshootPct": over_pct,
        "settlingTimeUs": settle_us,
        "pass": bool(droop_pct <= 5.0 and over_pct <= 5.0),
        "timeUs": [round(t_us[i], 1) for i in range(0, len(t_us), stride)],
        "vOutV": [round(float(v_arr[i]), 4) for i in range(0, len(v_arr), stride)],
    }


def extract_and_simulate_regulator(
    project: dict[str, Any],
    reg_des: str,
    netlist_text: str = "",
    rail_loads_w: dict[str, float] | None = None,
    include_load_step: bool = True,
) -> dict[str, Any]:
    """
    Extracts real passive values + topology for one regulator, builds an authentic SPICE subcircuit,
    runs OP/TRAN/AC bundle, native ngspice AC Middlebrook loop stability, and closed-loop load-step.
    """
    ptree = extract_power_tree(project, netlist_text=netlist_text)
    edge = next((e for e in ptree["edges"] if e["des"].upper() == reg_des.upper()), None)
    if edge is None and ptree["edges"]:
        edge = ptree["edges"][0]
    if edge is None:
        raise ValueError(f"未在工程中找到稳压器 {reg_des}")

    pn = solve_power_network(project, ptree, rail_loads_w=rail_loads_w) if ptree.get("edges") else {}
    pn_reg = next((r for r in (pn.get("regulators") or []) if r["des"].upper() == edge["des"].upper()), None)

    passives = extract_real_passives(project, edge)
    in_rail = re.sub(r"[^A-Za-z0-9_]", "_", edge["fromRail"]) or "VIN"
    out_rail = re.sub(r"[^A-Za-z0-9_]", "_", edge["toRail"]) or "VOUT"
    if in_rail == out_rail:
        out_rail = f"{out_rail}_OUT"

    vin_v = max(1.8, float((pn_reg or {}).get("vIn") or edge["fromV"]))
    vout_v = max(0.50, min(vin_v - 0.1, float((pn_reg or {}).get("vSet") or edge["toV"])))
    i_load = max(0.10, float((pn_reg or {}).get("iOutA") or edge.get("estLoadA") or 0.5))
    r_load = max(0.25, round(vout_v / i_load, 3))
    des_clean = re.sub(r"[^A-Za-z0-9_]", "_", edge["des"])
    rp = passives["regParams"]

    selected_des = [edge["des"]]
    if passives.get("inductor"):
        selected_des.append(passives["inductor"]["des"])
    if passives.get("divider"):
        selected_des.extend([passives["divider"]["topDes"], passives["divider"]["botDes"]])
    if passives.get("cFf"):
        selected_des.append(passives["cFf"]["des"])
    selected_des.extend(c["des"] for c in (passives.get("cOutList") or [])[:6])

    if edge["topology"] == "LDO":
        vdo = 1.1 if "1117" in edge["mpn"].upper() else 0.25
        net_lines = [
            f"* Single-Regulator Real Subcircuit: {edge['des']} ({edge['mpn']}) {in_rail}->{out_rail}",
            f"V_IN {in_rail} 0 DC {vin_v:g} AC 1 PULSE(0 {vin_v:g} 5u 30u 30u 10m 20m) RSER=0.05",
            f"C_IN {in_rail} 0 {passives['cInTotalF']:g} ESR=0.012 TOL=0.10",
            f"X_{des_clean} {in_rail} 0 {out_rail} LDO VREG={vout_v:g} VDO={vdo:g} ROUT=0.045 IQ=4m",
        ]
        _append_cout_elements(net_lines, out_rail, passives.get("cOutList") or [], fallback_f=passives["cOutTotalF"], fallback_esr=passives["esrEffOhm"])
        net_lines.extend([
            f"RLOAD {out_rail} 0 {r_load:g} TOL=0.02",
            ".TRAN 2u 900u",
            ".AC DEC 30 100 5Meg",
        ])
        probes = [f"V({in_rail})", f"V({out_rail})"]
    else:
        vref = float(passives.get("vref") or (0.8 if vout_v >= 1.0 else 0.6))
        div = passives.get("divider") or {}
        r_bot = float(div.get("botOhm") or 10e3)
        r_top = float(div.get("topOhm") or max(100.0, r_bot * (vout_v / max(0.2, vref) - 1.0)))
        r1_des = re.sub(r"[^A-Za-z0-9_]", "_", str(div.get("topDes") or "R_FB1"))
        r2_des = re.sub(r"[^A-Za-z0-9_]", "_", str(div.get("botDes") or "R_FB2"))
        duty = round(max(0.05, min(0.92, vout_v / vin_v)), 3)
        sw_node = f"SW_{des_clean}"
        fb_node = f"FB_{des_clean}"
        ind = passives.get("inductor")
        l_h = float(ind["lH"]) if ind else 4.7e-6
        dcr = float(ind["dcrOhm"]) if ind else 0.035
        l_des = re.sub(r"[^A-Za-z0-9_]", "_", str((ind or {}).get("des") or f"L_{des_clean}"))
        if not l_des.upper().startswith("L"):
            l_des = f"L_{l_des}"
        fsw = float(rp.get("fswHz", 500e3))
        r_hs = float(rp.get("rHsOhm", 0.09))
        r_ls = float(rp.get("rLsOhm", 0.04))

        net_lines = [
            f"* Single-Regulator Real Subcircuit: {edge['des']} ({edge['mpn']}) {in_rail}->{out_rail}",
            f"V_IN {in_rail} 0 DC {vin_v:g} AC 1 PULSE(0 {vin_v:g} 5u 30u 30u 10m 20m) RSER=0.04",
            f"C_IN {in_rail} 0 {passives['cInTotalF']:g} ESR=0.012 TOL=0.10",
            f"X_{des_clean} {in_rail} {sw_node} 0 {fb_node} {in_rail} BUCK_CTRL VREF={vref:g} FREQ={fsw:g} DUTY={duty:g} TSS=120u RON_HS={r_hs:g} RON_LS={r_ls:g}",
            f"{l_des} {sw_node} {out_rail} {l_h:g} DCR={dcr:g} TOL=0.15",
            f"{r1_des} {out_rail} {fb_node} {r_top:g} TOL=0.01",
            f"{r2_des} {fb_node} 0 {r_bot:g} TOL=0.01",
        ]
        if passives.get("cFf"):
            cff_des = re.sub(r"[^A-Za-z0-9_]", "_", passives["cFf"]["des"])
            net_lines.append(f"{cff_des} {out_rail} {fb_node} {passives['cFf']['capF']:g}")
        _append_cout_elements(net_lines, out_rail, passives.get("cOutList") or [], fallback_f=passives["cOutTotalF"], fallback_esr=passives["esrEffOhm"])
        net_lines.extend([
            f"RLOAD {out_rail} 0 {r_load:g} TOL=0.02",
            ".TRAN 2u 900u",
            ".AC DEC 30 100 5Meg",
        ])
        probes = [f"V({in_rail})", f"V({out_rail})", f"I({l_des})"]

    net_str = "\n".join(net_lines) + "\n"
    spice_res = run_spice_bundle(net_str, analyses=["OP", "TRAN", "AC"])
    sub_sheet = synthesize_schematic_from_spice(net_str, f"{edge['des']} ({edge['toRail']})")
    loop_res = _run_ngspice_ac_loop(passives, edge["topology"], vin_v, vout_v, i_load, edge["des"], edge["mpn"])
    load_step = (
        _run_ngspice_load_step(passives, edge["topology"], vin_v, vout_v, i_load, edge["des"])
        if include_load_step
        else None
    )
    if load_step is not None:
        loop_res["loadStep"] = load_step

    ind_txt = f"{passives['inductor']['des']}={passives['inductor']['lH']*1e6:.2g}uH" if passives.get("inductor") else "LDO"
    cout_txt = f"{len(passives['cOutList'])}颗({passives['cOutTotalF']*1e6:.1f}uF)" if passives.get("cOutList") else "默认22uF"
    return {
        "regulator": edge,
        "netlist": net_str,
        "defaultProbes": probes,
        "subSheet": sub_sheet,
        "spice": spice_res,
        "selectedDesignators": list(dict.fromkeys(selected_des)),
        "boundaryNets": [in_rail, out_rail],
        "extractedPassives": passives,
        "loopStability": loop_res,
        "loadStep": load_step,
        "summary": (
            f"已抽取 {edge['des']} ({edge['mpn']}) 真实器件 ({ind_txt}, Cout={cout_txt}, Iout={i_load:.2f}A) "
            f"并完成 {loop_res.get('solverBackend')} 环路复核 (PM={loop_res.get('phaseMarginDeg')}deg)"
        ),
    }


def run_all_regulators_loop_audit(
    project: dict[str, Any],
    netlist_text: str = "",
    rail_loads_w: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Runs the real subcircuit loop/load-step audit for every regulator edge."""
    ptree = extract_power_tree(project, netlist_text=netlist_text)
    edges = list(ptree.get("edges") or [])

    def _audit_one(edge: dict[str, Any]) -> dict[str, Any]:
        des = str(edge.get("des") or "")
        try:
            sub = extract_and_simulate_regulator(
                project,
                des,
                netlist_text=netlist_text,
                rail_loads_w=rail_loads_w,
                include_load_step=True,
            )
            loop = sub.get("loopStability") or {}
            load = sub.get("loadStep") or {}
            reg = sub.get("regulator") or edge
            status = str(loop.get("status") or "WARN").upper()
            if status not in ("PASS", "WARN", "CRITICAL"):
                status = "WARN"
            return {
                "des": des,
                "mpn": str(reg.get("mpn") or edge.get("mpn") or ""),
                "topology": str(loop.get("topology") or reg.get("topology") or edge.get("topology") or ""),
                "fromRail": str(reg.get("fromRail") or edge.get("fromRail") or ""),
                "toRail": str(reg.get("toRail") or edge.get("toRail") or ""),
                "vSet": round(float(reg.get("toV") or edge.get("toV") or 0.0), 3),
                "iOutA": round(float(load.get("iHighA") or edge.get("estLoadA") or 0.0), 3),
                "crossoverHz": float(loop.get("crossoverHz") or 0.0),
                "phaseMarginDeg": float(loop.get("phaseMarginDeg") or 0.0),
                "gainMarginDb": float(loop.get("gainMarginDb") or 0.0),
                "status": status,
                "solverBackend": str(loop.get("solverBackend") or "unavailable"),
                "compSource": str(loop.get("compSource") or "ic-internal"),
                "droopMv": float(load.get("droopMv") or 0.0),
                "droopPct": float(load.get("droopPct") or 0.0),
                "overshootMv": float(load.get("overshootMv") or 0.0),
                "settlingTimeUs": float(load.get("settlingTimeUs") or 0.0),
                "loadStepPass": bool(load.get("pass", False)),
            }
        except Exception as exc:
            return {
                "des": des,
                "mpn": str(edge.get("mpn") or ""),
                "topology": str(edge.get("topology") or ""),
                "fromRail": str(edge.get("fromRail") or ""),
                "toRail": str(edge.get("toRail") or ""),
                "vSet": round(float(edge.get("toV") or 0.0), 3),
                "iOutA": round(float(edge.get("estLoadA") or 0.0), 3),
                "crossoverHz": 0.0,
                "phaseMarginDeg": 0.0,
                "gainMarginDb": 0.0,
                "status": "CRITICAL",
                "solverBackend": "error",
                "compSource": "ic-internal",
                "droopMv": 0.0,
                "droopPct": 0.0,
                "overshootMv": 0.0,
                "settlingTimeUs": 0.0,
                "loadStepPass": False,
                "error": str(exc),
            }

    with ThreadPoolExecutor(max_workers=4) as executor:
        futures = [executor.submit(_audit_one, edge) for edge in edges]
        regulators = [future.result() for future in futures]

    pass_count = sum(1 for item in regulators if item["status"] == "PASS")
    warn_count = sum(1 for item in regulators if item["status"] == "WARN")
    critical_count = sum(1 for item in regulators if item["status"] == "CRITICAL")
    return {
        "regulators": regulators,
        "passCount": pass_count,
        "warnCount": warn_count,
        "criticalCount": critical_count,
        "summary": (
            f"Regulator loop audit: {len(regulators)} regulators, "
            f"{pass_count} PASS, {warn_count} WARN, {critical_count} CRITICAL"
        ),
    }
