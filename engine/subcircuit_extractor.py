#!/usr/bin/env python3
"""
EasySim Schematic Select-to-Simulate Subcircuit Extractor.
Takes a subset of parts boxed/selected on any sheet (including 12-layer multi-sheet designs),
crops wires/flags cleanly, attaches LCSC C-number SPICE models, injects boundary excitation
and equivalent load resistance, and returns a converged SPICE netlist + focused subSheet.
"""
from __future__ import annotations

import re
from typing import Any

from engine.lcsc_models import lookup_lcsc_part
from engine.spice_solver import GND_NAMES


def _clean_net(raw: str) -> str:
    n = re.sub(r"[^A-Za-z0-9_+]", "_", str(raw or "").strip())
    if not n or n.upper() in GND_NAMES:
        return "0"
    if n.startswith("+"):
        n = "P_" + n[1:]
    return n


def _parse_val_hint(val_str: str, default_str: str) -> str:
    s = str(val_str or "").strip()
    m = re.search(r"(\d+(?:\.\d+)?)\s*(meg|k|m|u|µ|n|p|r)?", s, re.IGNORECASE)
    if not m:
        return default_str
    num = m.group(1)
    suf = (m.group(2) or "").lower()
    if suf == "µ":
        suf = "u"
    if suf == "r":
        suf = ""
    return f"{num}{suf}" if suf else num


def extract_subcircuit_from_selection(
    project: dict[str, Any],
    sheet_idx: int = 0,
    selected_des: list[str] | None = None,
) -> dict[str, Any]:
    sheets = project.get("sheets") or []
    if not sheets:
        raise ValueError("工程无可用原理图页")
    sidx = max(0, min(len(sheets) - 1, int(sheet_idx)))
    sheet = sheets[sidx]
    all_parts = sheet.get("parts") or []

    wanted = {str(d).strip().upper() for d in (selected_des or []) if str(d).strip()}
    if not wanted:
        chosen_parts = all_parts[: min(8, len(all_parts))]
    else:
        chosen_parts = [pt for pt in all_parts if str(pt.get("des", "")).strip().upper() in wanted]

    if not chosen_parts:
        raise ValueError("框选区域内未匹配到有效电路元件")

    # Gather pin nets touched by selected parts
    touched_nets: set[str] = set()
    for pt in chosen_parts:
        for pin in pt.get("pins") or []:
            nm = _clean_net(pin.get("net", ""))
            if nm != "0":
                touched_nets.add(nm)

    # Crop schematic viewBox and matching wires/netFlags cleanly around chosen parts
    xs = [float(pt.get("x", 0)) for pt in chosen_parts] + [float(pt.get("x", 0)) + float(pt.get("w", 30)) for pt in chosen_parts]
    ys = [float(pt.get("y", 0)) for pt in chosen_parts] + [float(pt.get("y", 0)) + float(pt.get("h", 30)) for pt in chosen_parts]
    x0, x1 = min(xs) - 35.0, max(xs) + 35.0
    y0, y1 = min(ys) - 35.0, max(ys) + 35.0
    kept_wires = [
        w for w in (sheet.get("wires") or [])
        if (_clean_net(w.get("net", "")) in touched_nets)
        or (x0 <= float(w.get("x1", 0)) <= x1 and y0 <= float(w.get("y1", 0)) <= y1)
    ]
    kept_flags = [
        nf for nf in (sheet.get("netFlags") or [])
        if _clean_net(nf.get("net", "")) in touched_nets
        or (x0 <= float(nf.get("x", 0)) <= x1 and y0 <= float(nf.get("y", 0)) <= y1)
    ]
    sub_sheet = {
        "sheetIndex": sheet.get("sheetIndex", sidx + 1),
        "title": f"框选子电路 ({len(chosen_parts)}器件)",
        "viewBox": [round(x0, 1), round(y0, 1), round(max(180.0, x1 - x0), 1), round(max(140.0, y1 - y0), 1)],
        "zones": [],
        "parts": chosen_parts,
        "wires": kept_wires,
        "netFlags": kept_flags,
    }

    # Build self-contained SPICE lines
    spice_lines: list[str] = [f"* EasySim Select-to-Simulate ({project.get('name', 'Board')} / P{sidx + 1}, {len(chosen_parts)} parts)"]
    driven_rails: set[str] = set()
    loaded_rails: set[str] = set()
    reg_outputs: list[tuple[str, float]] = []
    opamp_outputs: list[str] = []
    candidate_probes: list[str] = []

    for idx_p, pt in enumerate(chosen_parts):
        des_raw = re.sub(r"[^A-Za-z0-9_]", "_", str(pt.get("des", f"P{idx_p + 1}"))).strip("_") or f"P{idx_p + 1}"
        val = str(pt.get("val", ""))
        mpn = str(pt.get("mpn", "") or val)
        lcsc_code = str(pt.get("lcsc", ""))
        cat = lookup_lcsc_part(lcsc_code, mpn)
        pins = pt.get("pins") or []
        pin_nets = [_clean_net(p.get("net", "")) for p in pins]
        pin_map = {str(p.get("name", "")).upper(): _clean_net(p.get("net", "")) for p in pins}

        u_des = des_raw.upper()
        u_val = f"{val} {mpn}".upper()

        if u_des.startswith(("V", "J", "CN")) and ("IN" in u_val or "DC" in u_val or "USB" in u_val or "PWR" in u_val or u_des.startswith("V")):
            # Power/Input connector -> DC+AC+PULSE source
            pos_n = next((n for n in pin_nets if n != "0"), "VIN")
            v_nom = 5.0 if "5V" in (val + pos_n).upper() else (3.3 if "3V3" in (val + pos_n).upper() else 12.0)
            spice_lines.append(f"V_{des_raw} {pos_n} 0 DC {v_nom:g} AC 1 PULSE(0 {v_nom:g} 5u 30u 30u 10m 20m) RSER=0.05")
            driven_rails.add(pos_n)
            candidate_probes.append(f"V({pos_n})")

        elif any(k in u_val for k in ("TPS54", "MP23", "BUCK", "RY91", "SY8", "LM2596")):
            vin = pin_map.get("VIN") or pin_map.get("IN") or (pin_nets[0] if len(pin_nets) > 0 else "VIN")
            sw = pin_map.get("SW") or pin_map.get("LX") or (pin_nets[1] if len(pin_nets) > 1 else "SW")
            gnd = pin_map.get("GND") or "0"
            fb = pin_map.get("FB") or (pin_nets[-1] if len(pin_nets) > 3 else "FB")
            en = pin_map.get("EN") or vin
            bp = (cat or {}).get("buckParams") or {"freqHz": 400e3, "vref": 0.80, "ronHs": 0.085, "ronLs": 0.045}
            duty = 0.422
            if "3V3" in " ".join(touched_nets).upper():
                duty = 0.285
            spice_lines.append(
                f"X_{des_raw} {vin} {sw} {gnd} {fb} {en} BUCK_CTRL VREF={bp['vref']} FREQ={bp['freqHz']:g} DUTY={duty} TSS=120u RON_HS={bp['ronHs']} RON_LS={bp['ronLs']}"
            )
            reg_outputs.append((sw, 5.0 if duty > 0.35 else 3.3))
            candidate_probes.extend([f"V({vin})", f"V({sw})"])

        elif any(k in u_val for k in ("1117", "LDO", "XC6206", "ME6211", "RT9013", "TLV7")):
            vin = pin_map.get("VIN") or pin_map.get("IN") or (pin_nets[0] if len(pin_nets) > 0 else "VIN")
            gnd = pin_map.get("GND") or "0"
            vout = pin_map.get("VOUT") or pin_map.get("OUT") or (pin_nets[-1] if len(pin_nets) > 1 else "VOUT")
            v_target = 3.3 if "3.3" in u_val or "3V3" in vout.upper() else (1.8 if "1.8" in u_val else 3.3)
            spice_lines.append(f"X_{des_raw} {vin} {gnd} {vout} LDO VOUT={v_target} IQ=5m RPASS=0.35")
            reg_outputs.append((vout, v_target))
            candidate_probes.extend([f"V({vin})", f"V({vout})"])

        elif any(k in u_val for k in ("OPA", "LM358", "INA", "TL07", "AD8")):
            inp = pin_map.get("IN+") or pin_map.get("+") or (pin_nets[0] if len(pin_nets) > 0 else "INP")
            inn = pin_map.get("IN-") or pin_map.get("-") or (pin_nets[1] if len(pin_nets) > 1 else "INN")
            vcc = pin_map.get("VCC") or pin_map.get("V+") or "VCC"
            vee = pin_map.get("VEE") or pin_map.get("GND") or "0"
            out_n = pin_map.get("OUT") or (pin_nets[-1] if len(pin_nets) > 2 else "OP_OUT")
            spice_lines.append(f"X_{des_raw} {inp} {inn} {vcc} {vee} {out_n} OPAMP GAIN=100k GBW=1.2Meg VMAX=4.9")
            opamp_outputs.append(out_n)
            candidate_probes.append(f"V({out_n})")

        elif any(k in u_val for k in ("555",)):
            if len(pin_nets) >= 8:
                spice_lines.append(f"X_{des_raw} {' '.join(pin_nets[:8])} NE555 VCC=5")

        elif u_des.startswith("R") and len(pin_nets) >= 2:
            n1, n2 = pin_nets[0], pin_nets[1]
            if n1 == n2:
                n2 = "0"
            r_val = (cat or {}).get("val") or _parse_val_hint(val, "10k")
            # Avoid accidental dead-short resistor name conflict
            r_name = des_raw if des_raw.startswith("R") else f"R_{des_raw}"
            spice_lines.append(f"{r_name} {n1} {n2} {r_val} TOL=0.01")
            if n2 == "0":
                loaded_rails.add(n1)
            elif n1 == "0":
                loaded_rails.add(n2)

        elif u_des.startswith("C") and len(pin_nets) >= 2:
            n1, n2 = pin_nets[0], pin_nets[1]
            if n1 == n2:
                n2 = "0"
            c_val = (cat or {}).get("val") or _parse_val_hint(val, "10u")
            esr = (cat or {}).get("esrOhm", 0.015)
            c_name = des_raw if des_raw.startswith("C") else f"C_{des_raw}"
            spice_lines.append(f"{c_name} {n1} {n2} {c_val} ESR={esr} TOL=0.10")

        elif u_des.startswith("L") and len(pin_nets) >= 2:
            n1, n2 = pin_nets[0], pin_nets[1]
            if n1 == n2:
                continue
            l_val = (cat or {}).get("val") or _parse_val_hint(val, "4.7u")
            dcr = (cat or {}).get("dcrOhm", 0.032)
            l_name = des_raw if des_raw.startswith("L") else f"L_{des_raw}"
            spice_lines.append(f"{l_name} {n1} {n2} {l_val} DCR={dcr} TOL=0.15")
            candidate_probes.append(f"I({l_name})")
            candidate_probes.append(f"V({n2})")

        elif u_des.startswith("D") and len(pin_nets) >= 2:
            n1, n2 = pin_nets[0], pin_nets[1]
            mname = (cat or {}).get("spiceModelName") or ("SS34" if "SS" in u_val else ("LED_WARM" if "LED" in u_val else "1N4148"))
            d_name = des_raw if des_raw.startswith("D") else f"D_{des_raw}"
            spice_lines.append(f"{d_name} {n1} {n2} {mname}")

        elif u_des.startswith(("M", "Q")) and len(pin_nets) >= 3:
            m_name = des_raw if des_raw[0] in ("M", "Q") else f"M_{des_raw}"
            if m_name[0] == "M":
                model = (cat or {}).get("spiceModelName") or "AO3400A"
                spice_lines.append(f"{m_name} {pin_nets[0]} {pin_nets[1]} {pin_nets[2]} {model}")
            else:
                spice_lines.append(f"{m_name} {pin_nets[0]} {pin_nets[1]} {pin_nets[2]} 2N3904")

    # Inject boundary voltage sources for undriven supply/input rails
    boundary_nets: list[str] = []
    for net in sorted(touched_nets):
        nu = net.upper()
        if net in driven_rails:
            continue
        if any(k in nu for k in ("VIN", "VBUS", "VBAT", "12V", "24V", "IN_V", "VCC", "V+")):
            v_val = 12.0 if ("12V" in nu or "VIN" in nu) else (3.3 if "3V3" in nu else 5.0)
            spice_lines.append(f"V_SUB_{net} {net} 0 DC {v_val:g} AC 1 PULSE(0 {v_val:g} 5u 30u 30u 10m 20m) RSER=0.05")
            driven_rails.add(net)
            boundary_nets.append(net)
            candidate_probes.append(f"V({net})")

    if not driven_rails and touched_nets:
        first_n = sorted(touched_nets)[0]
        spice_lines.append(f"V_SUB_IN {first_n} 0 DC 5.0 AC 1 PULSE(0 5.0 5u 25u 25u 10m 20m) RSER=0.05")
        driven_rails.add(first_n)
        boundary_nets.append(first_n)
        candidate_probes.append(f"V({first_n})")

    # Inject load resistance on open regulated output rails if no load exists
    for net in sorted(touched_nets):
        nu = net.upper()
        if net in driven_rails or net in loaded_rails:
            continue
        if any(k in nu for k in ("VOUT", "VDD", "OUT")):
            r_load = 3.3 if "3V3" in nu else 5.0
            spice_lines.append(f"R_SUB_LOAD_{net} {net} 0 {r_load} TOL=0.02")
            loaded_rails.add(net)
            candidate_probes.append(f"V({net})")

    for op_o in opamp_outputs:
        if op_o not in loaded_rails:
            spice_lines.append(f"R_SUB_OPL_{op_o} {op_o} 0 10k")
            loaded_rails.add(op_o)

    # Weak bleeders on every floating node so arbitrary partial selections never create singular MNA
    for net in sorted(touched_nets):
        if net not in driven_rails and net not in loaded_rails:
            spice_lines.append(f"R_BLEED_{net} {net} 0 1Meg")

    has_buck = any("BUCK_CTRL" in ln for ln in spice_lines)
    spice_lines.append(".TRAN 2u 900u" if has_buck else ".TRAN 5u 2m")
    spice_lines.append(".AC DEC 30 100 5Meg")

    # Deduplicate probes cleanly
    uniq_probes: list[str] = []
    for p in candidate_probes:
        if p not in uniq_probes:
            uniq_probes.append(p)
        if len(uniq_probes) >= 4:
            break
    if not uniq_probes and touched_nets:
        uniq_probes = [f"V({n})" for n in sorted(touched_nets)[:3]]

    return {
        "netlist": "\n".join(spice_lines) + "\n",
        "defaultProbes": uniq_probes,
        "selectedCount": len(chosen_parts),
        "selectedDesignators": [str(pt.get("des", "")) for pt in chosen_parts],
        "boundaryNets": boundary_nets,
        "subSheet": sub_sheet,
        "summary": f"已抽取 {len(chosen_parts)} 颗框选器件（端口网络 {', '.join(boundary_nets) or '自动识别'}）并完成独立激励装配",
    }
