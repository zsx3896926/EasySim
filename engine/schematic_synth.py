#!/usr/bin/env python3
"""
EasySim Dynamic SPICE Netlist -> Interactive IEEE Vector Schematic Synthesizer.
Generates clickable vector symbols, orthogonal Manhattan wires, net flags, and BOM
whenever a SPICE netlist is edited, imported (.cir), or updated by AI/Optimizer.
"""
from __future__ import annotations

import re
from collections import defaultdict, deque
from typing import Any

from engine.presets import _part
from engine.spice_solver import parse_spice_netlist

INTERNAL_PREFIXES = ("R_ESR_", "R_SER_", "R_D_", "R_IN_", "G_OP_", "R_POLE_", "C_POLE_")

LCSC_DEFAULTS = {
    "BUCK": ("TPS54302DDCR", "SOT-23-6", "C209803"),
    "LDO": ("AMS1117-3.3", "SOT-223", "C6186"),
    "OPAMP": ("OPA333AIDBVR", "SOT-23-5", "C80402"),
    "NE555": ("NE555DR", "SOIC-8", "C7593"),
    "R": ("0603-Res", "0603", "C25803"),
    "C": ("0805-MLCC", "0805", "C45783"),
    "L": ("SWPA6045S", "IND-6045", "C69492"),
    "D": ("SS34-SMA", "SMA", "C8678"),
    "V": ("Power-Input", "HDR-2P", "C19197"),
}


def _visible_elements(netlist_text: str):
    deck = parse_spice_netlist(netlist_text)
    return deck, [el for el in deck.elements if not el.name.startswith(INTERNAL_PREFIXES)]


def netlist_matches_sheets(netlist_text: str, sheets: list[dict[str, Any]]) -> bool:
    """Checks whether the active schematic sheets still match the primary topology of `netlist_text`."""
    if not sheets:
        return False
    _, elems = _visible_elements(netlist_text)
    if not elems:
        return True

    sheet_des = {
        re.sub(r"[^A-Za-z0-9_]", "", str(pt.get("des", ""))).upper()
        for sh in sheets
        for pt in sh.get("parts", [])
    }
    sheet_has_buck = any(
        "BUCK" in str(pt.get("val", "")).upper() or "54302" in str(pt.get("val", "")).upper()
        for sh in sheets
        for pt in sh.get("parts", [])
    )
    sheet_has_ldo = any(
        "LDO" in str(pt.get("val", "")).upper() or "1117" in str(pt.get("val", "")).upper() or "6211" in str(pt.get("val", "")).upper()
        for sh in sheets
        for pt in sh.get("parts", [])
    )

    net_has_buck = any(el.kind == "X_BUCK" for el in elems)
    net_has_ldo = any(el.kind == "X_LDO" for el in elems)
    if net_has_buck != sheet_has_buck or net_has_ldo != sheet_has_ldo:
        return False

    # If >40% of netlist components are missing from sheet, topology changed meaningfully
    net_names = set()
    for el in elems:
        nm = el.name.upper()
        if nm.startswith("X_"):
            nm = nm[2:]
        if not nm.startswith(("V_", "C_CTRL")):
            net_names.add(nm)
    if not net_names:
        return True
    matched = sum(1 for nm in net_names if nm in sheet_des or f"X_{nm}" in sheet_des or nm.lstrip("V") in sheet_des)
    return (matched / len(net_names)) >= 0.55


def _fmt_val(kind: str, val: float) -> str:
    if kind == "R":
        if val >= 1e6:
            return f"{val/1e6:g}MΩ"
        if val >= 1e3:
            return f"{val/1e3:g}kΩ"
        return f"{val:g}Ω"
    if kind == "C":
        if val >= 1e-3:
            return f"{val*1e3:g}mF"
        if val >= 1e-6:
            return f"{val*1e6:g}uF"
        if val >= 1e-9:
            return f"{val*1e9:g}nF"
        return f"{val*1e12:g}pF"
    if kind == "L":
        if val >= 1e-3:
            return f"{val*1e3:g}mH"
        if val >= 1e-6:
            return f"{val*1e6:g}uH"
        return f"{val*1e9:g}nH"
    return f"{val:g}V"


def synthesize_schematic_from_spice(netlist_text: str, title: str = "SPICE 拓扑原理图") -> dict[str, Any]:
    deck, elems = _visible_elements(netlist_text)
    if not elems:
        return {
            "sheetIndex": 1,
            "title": title,
            "viewBox": [0, 50, 620, 260],
            "zones": [],
            "parts": [],
            "wires": [],
            "netFlags": [],
            "junctions": [],
            "bom": [],
        }

    # Build node -> element adjacency for topological BFS ordering from sources
    node_to_elems: dict[str, list[int]] = defaultdict(list)
    for idx, el in enumerate(elems):
        for nd in set(el.nodes):
            if nd != "0" and not nd.startswith("__"):
                node_to_elems[nd].append(idx)

    elem_stage: dict[int, int] = {}
    q: deque[tuple[str, int]] = deque()
    for idx, el in enumerate(elems):
        if el.kind in ("V", "I"):
            elem_stage[idx] = 0
            for nd in el.nodes:
                if nd != "0":
                    q.append((nd, 1))

    while q:
        nd, stg = q.popleft()
        for idx in node_to_elems.get(nd, ()):
            if idx not in elem_stage:
                elem_stage[idx] = stg
                for nxt in elems[idx].nodes:
                    if nxt != "0" and not nxt.startswith("__"):
                        q.append((nxt, stg + 1))

    for idx in range(len(elems)):
        if idx not in elem_stage:
            elem_stage[idx] = 2

    # Group elements by topological stage and classify series vs shunt-to-GND
    stages: dict[int, list[Any]] = defaultdict(list)
    for idx, el in enumerate(elems):
        stages[elem_stage[idx]].append(el)

    parts_out: list[dict[str, Any]] = []
    netflags_out: list[dict[str, Any]] = []
    bom_out: list[dict[str, Any]] = []
    pin_locations: dict[str, list[tuple[float, float]]] = defaultdict(list)

    rail_y = 155.0
    cur_x = 45.0

    for stg in sorted(stages.keys()):
        grp = stages[stg]
        # Order: Sources / ICs / Series first, then Shunt to GND at same x or slightly offset
        series_like = [e for e in grp if e.kind in ("V", "I", "X_BUCK", "X_LDO", "X_OPAMP", "X_NE555", "M", "Q") or ("0" not in e.nodes[:2])]
        shunt_like = [e for e in grp if e not in series_like]

        for el in series_like:
            k = el.kind
            des = el.name[2:] if el.name.startswith("X_") else el.name
            if k in ("V", "I"):
                n_pos, n_neg = el.nodes[0], el.nodes[1]
                mpn, pkg, lcsc = LCSC_DEFAULTS["V"]
                pt = _part(
                    des,
                    f"{el.value:g}V",
                    mpn,
                    pkg,
                    lcsc,
                    cur_x,
                    rail_y - 20,
                    68,
                    54,
                    [
                        {"num": "1", "name": n_pos, "x": cur_x + 68, "y": rail_y, "net": n_pos},
                        {"num": "2", "name": "GND", "x": cur_x + 68, "y": rail_y + 22, "net": n_neg},
                    ],
                )
                parts_out.append(pt)
                bom_out.append({"des": des, "val": f"{el.value:g}V", "mpn": mpn, "pkg": pkg, "lcsc": lcsc, "qty": 1})
                pin_locations[n_pos].append((cur_x + 68, rail_y))
                if n_neg == "0":
                    netflags_out.append({"net": "0", "x": cur_x + 68, "y": rail_y + 22})
                cur_x += 105

            elif k == "X_BUCK":
                vin_n, sw_n, gnd_n, fb_n = el.nodes[:4]
                mpn, pkg, lcsc = LCSC_DEFAULTS["BUCK"]
                pt = _part(
                    des,
                    "TPS54302",
                    mpn,
                    pkg,
                    lcsc,
                    cur_x,
                    rail_y - 35,
                    124,
                    98,
                    [
                        {"num": "3", "name": "VIN", "x": cur_x, "y": rail_y, "net": vin_n},
                        {"num": "2", "name": "SW", "x": cur_x + 124, "y": rail_y, "net": sw_n},
                        {"num": "4", "name": "FB", "x": cur_x + 124, "y": rail_y + 34, "net": fb_n},
                        {"num": "1", "name": "GND", "x": cur_x + 62, "y": rail_y + 63, "net": gnd_n},
                    ],
                )
                parts_out.append(pt)
                bom_out.append({"des": des, "val": "TPS54302", "mpn": mpn, "pkg": pkg, "lcsc": lcsc, "qty": 1})
                pin_locations[vin_n].append((cur_x, rail_y))
                pin_locations[sw_n].append((cur_x + 124, rail_y))
                pin_locations[fb_n].append((cur_x + 124, rail_y + 34))
                netflags_out.append({"net": "0", "x": cur_x + 62, "y": rail_y + 63})
                cur_x += 155

            elif k == "X_LDO":
                vin_n, gnd_n, vout_n = el.nodes[:3]
                vreg = el.params.get("VREG", 3.3)
                mpn, pkg, lcsc = LCSC_DEFAULTS["LDO"]
                pt = _part(
                    des,
                    f"LDO {vreg:g}V",
                    mpn,
                    pkg,
                    lcsc,
                    cur_x,
                    rail_y - 30,
                    118,
                    82,
                    [
                        {"num": "3", "name": "VIN", "x": cur_x, "y": rail_y, "net": vin_n},
                        {"num": "2", "name": "VOUT", "x": cur_x + 118, "y": rail_y, "net": vout_n},
                        {"num": "1", "name": "GND", "x": cur_x + 59, "y": rail_y + 52, "net": gnd_n},
                    ],
                )
                parts_out.append(pt)
                bom_out.append({"des": des, "val": f"LDO {vreg:g}V", "mpn": mpn, "pkg": pkg, "lcsc": lcsc, "qty": 1})
                pin_locations[vin_n].append((cur_x, rail_y))
                pin_locations[vout_n].append((cur_x + 118, rail_y))
                netflags_out.append({"net": "0", "x": cur_x + 59, "y": rail_y + 52})
                cur_x += 148

            elif k == "X_OPAMP":
                pole_n, vcc_n, vee_n, out_n = el.nodes[:4]
                mpn, pkg, lcsc = LCSC_DEFAULTS["OPAMP"]
                pt = _part(
                    des,
                    "OPAMP",
                    mpn,
                    pkg,
                    lcsc,
                    cur_x,
                    rail_y - 32,
                    116,
                    86,
                    [
                        {"num": "1", "name": "OUT", "x": cur_x + 116, "y": rail_y, "net": out_n},
                        {"num": "5", "name": "V+", "x": cur_x + 58, "y": rail_y - 32, "net": vcc_n},
                        {"num": "2", "name": "V-", "x": cur_x + 58, "y": rail_y + 54, "net": vee_n},
                    ],
                )
                parts_out.append(pt)
                bom_out.append({"des": des, "val": "OPAMP", "mpn": mpn, "pkg": pkg, "lcsc": lcsc, "qty": 1})
                pin_locations[out_n].append((cur_x + 116, rail_y))
                cur_x += 145

            elif k == "X_NE555":
                gnd_n, trig_n, out_n, _, _, thres_n, disch_n, vcc_n = el.nodes[:8]
                mpn, pkg, lcsc = LCSC_DEFAULTS["NE555"]
                pt = _part(
                    des,
                    "NE555",
                    mpn,
                    pkg,
                    lcsc,
                    cur_x,
                    rail_y - 38,
                    128,
                    110,
                    [
                        {"num": "7", "name": "DIS", "x": cur_x, "y": rail_y - 12, "net": disch_n},
                        {"num": "6", "name": "THR", "x": cur_x, "y": rail_y + 18, "net": thres_n},
                        {"num": "3", "name": "OUT", "x": cur_x + 128, "y": rail_y, "net": out_n},
                        {"num": "8", "name": "VCC", "x": cur_x + 64, "y": rail_y - 38, "net": vcc_n},
                        {"num": "1", "name": "GND", "x": cur_x + 64, "y": rail_y + 72, "net": gnd_n},
                    ],
                )
                parts_out.append(pt)
                bom_out.append({"des": des, "val": "NE555", "mpn": mpn, "pkg": pkg, "lcsc": lcsc, "qty": 1})
                pin_locations[disch_n].append((cur_x, rail_y - 12))
                pin_locations[thres_n].append((cur_x, rail_y + 18))
                pin_locations[out_n].append((cur_x + 128, rail_y))
                pin_locations[vcc_n].append((cur_x + 64, rail_y - 38))
                netflags_out.append({"net": "0", "x": cur_x + 64, "y": rail_y + 72})
                cur_x += 155

            elif k in ("R", "C", "L", "D"):
                n1, n2 = el.nodes[0], el.nodes[1]
                w_p = 74 if k == "L" else 56
                v_str = el.model if k == "D" else _fmt_val(k, el.value)
                mpn, pkg, lcsc = LCSC_DEFAULTS.get(k, ("SMD", "0603", ""))
                pt = _part(
                    des,
                    v_str,
                    mpn,
                    pkg,
                    lcsc,
                    cur_x,
                    rail_y - 14,
                    w_p,
                    28,
                    [
                        {"num": "1", "name": "1", "x": cur_x, "y": rail_y, "net": n1},
                        {"num": "2", "name": "2", "x": cur_x + w_p, "y": rail_y, "net": n2},
                    ],
                    kind=k,
                )
                parts_out.append(pt)
                bom_out.append({"des": des, "val": v_str, "mpn": mpn, "pkg": pkg, "lcsc": lcsc, "qty": 1})
                pin_locations[n1].append((cur_x, rail_y))
                pin_locations[n2].append((cur_x + w_p, rail_y))
                cur_x += w_p + 34

        # Place shunt-to-GND components cleanly below the rail
        for s_idx, el in enumerate(shunt_like):
            k = el.kind
            n_hot = el.nodes[0] if el.nodes[0] != "0" else el.nodes[1]
            des = el.name[2:] if el.name.startswith("X_") else el.name
            sx = cur_x + s_idx * 68
            sy = rail_y + 28
            p_kind = "CV" if k == "C" else ("RV" if k in ("R", "L") else "D")
            v_str = el.model if k == "D" else _fmt_val(k, el.value)
            mpn, pkg, lcsc = LCSC_DEFAULTS.get(k, ("SMD", "0603", ""))
            pt = _part(
                des,
                v_str,
                mpn,
                pkg,
                lcsc,
                sx - 14,
                sy,
                28,
                50,
                [
                    {"num": "1", "name": "1", "x": sx, "y": sy, "net": n_hot},
                    {"num": "2", "name": "2", "x": sx, "y": sy + 50, "net": "0"},
                ],
                kind=p_kind,
            )
            parts_out.append(pt)
            bom_out.append({"des": des, "val": v_str, "mpn": mpn, "pkg": pkg, "lcsc": lcsc, "qty": 1})
            pin_locations[n_hot].append((sx, sy))
            netflags_out.append({"net": "0", "x": sx, "y": sy + 50})

        if shunt_like:
            cur_x += len(shunt_like) * 68 + 18

    # Connect pins sharing the same net with orthogonal Manhattan wires
    wires_out: list[dict[str, Any]] = []
    for net, pts in pin_locations.items():
        if net == "0" or len(pts) < 2:
            continue
        pts_sorted = sorted(pts, key=lambda p: (p[0], p[1]))
        for i in range(len(pts_sorted) - 1):
            x1, y1 = pts_sorted[i]
            x2, y2 = pts_sorted[i + 1]
            if abs(x1 - x2) < 0.5 and abs(y1 - y2) < 0.5:
                continue
            if abs(y1 - y2) < 0.5 or abs(x1 - x2) < 0.5:
                wires_out.append({"x1": round(x1, 1), "y1": round(y1, 1), "x2": round(x2, 1), "y2": round(y2, 1), "net": net})
            else:
                # L-route along rail_y or mid-y
                wires_out.append({"x1": round(x1, 1), "y1": round(y1, 1), "x2": round(x2, 1), "y2": round(y1, 1), "net": net})
                wires_out.append({"x1": round(x2, 1), "y1": round(y1, 1), "x2": round(x2, 1), "y2": round(y2, 1), "net": net})

    max_x = max([pt["x"] + pt["w"] for pt in parts_out] + [480.0]) + 45.0
    max_y = max([pt["y"] + pt["h"] for pt in parts_out] + [260.0]) + 45.0
    return {
        "sheetIndex": 1,
        "title": title[:32],
        "viewBox": [15, 55, round(max_x - 15, 1), round(max_y - 55, 1)],
        "zones": [{"x": 25, "y": 65, "w": round(max_x - 45, 1), "h": round(max_y - 80, 1)}],
        "parts": parts_out,
        "wires": wires_out,
        "netFlags": netflags_out,
        "junctions": [],
        "bom": bom_out,
    }
