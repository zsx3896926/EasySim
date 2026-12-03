#!/usr/bin/env python3
"""
EasySim Zero-GUI Native JLCEDA Pro (.epro2 / .zip / .eprj3 / .esch2 / .epcb2 / .cir) Parser & SPICE Synthesizer.
Extracts vector schematic SVG primitives, pin-to-net connectivity (Union-Find + PAD_NET cross-link),
LCSC C-number BOM, multi-layer PCB geometry, and runnable SPICE netlists.
"""
from __future__ import annotations

import html
import json
import hashlib
import math
import re
import tempfile
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any

from engine.spice_solver import parse_eng, parse_spice_netlist

MIL_TO_MM = 0.0254
NUM_RE = re.compile(r"-?\d+(?:\.\d+)?")


def split_dochead_blocks(ndjson_text: str) -> list[tuple[dict[str, Any], list[tuple[dict[str, Any], dict[str, Any]]]]]:
    blocks: list[tuple[dict[str, Any], list[tuple[dict[str, Any], dict[str, Any]]]]] = []
    cur_head: dict[str, Any] | None = None
    cur_recs: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for line in ndjson_text.splitlines():
        if "||" not in line or line.endswith("|||"):
            continue
        h_s, b_s = line.split("||", 1)
        b_clean = b_s.strip().rstrip("|")
        if not b_clean:
            continue
        try:
            h = json.loads(h_s)
            b = json.loads(b_clean)
        except Exception:
            continue
        if h.get("type") == "DOCHEAD":
            if cur_head is not None:
                blocks.append((cur_head, cur_recs))
            cur_head = b
            cur_recs = []
        elif cur_head is not None:
            cur_recs.append((h, b))
    if cur_head is not None:
        blocks.append((cur_head, cur_recs))
    return blocks


def _xform_sch_pt(lx: float, ly: float, cx: float, cy: float, rot_deg: float, is_mirror: bool) -> tuple[float, float]:
    mx = -lx if is_mirror else lx
    my = ly
    rad = math.radians(rot_deg)
    ca, sa = math.cos(rad), math.sin(rad)
    wx = cx + (mx * ca - my * sa)
    wy_up = cy + (mx * sa + my * ca)
    return wx, -wy_up


class SpatialUnionFind:
    """Groups schematic coordinates (wire vertices, pin tips, netflags) within grid tolerance into electrical nets in O(1)."""

    def __init__(self, tol: float = 3.5):
        self.tol = tol
        self.pts: list[tuple[float, float]] = []
        self.parent: list[int] = []
        self.net_names: dict[int, str] = {}
        self.grid: dict[tuple[int, int], list[int]] = defaultdict(list)

    def add_point(self, x: float, y: float, explicit_net: str = "") -> int:
        gx = int(round(x / self.tol))
        gy = int(round(y / self.tol))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for idx in self.grid.get((gx + dx, gy + dy), ()):
                    px, py = self.pts[idx]
                    if abs(px - x) <= self.tol and abs(py - y) <= self.tol:
                        root = self.find(idx)
                        if explicit_net:
                            self._assign_name(root, explicit_net)
                        return root
        new_id = len(self.pts)
        self.pts.append((x, y))
        self.parent.append(new_id)
        self.grid[(gx, gy)].append(new_id)
        if explicit_net:
            self.net_names[new_id] = explicit_net
        return new_id

    def find(self, i: int) -> int:
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def union(self, a: int, b: int):
        ra, rb = self.find(a), self.find(b)
        if ra == rb:
            return
        name_a = self.net_names.get(ra, "")
        name_b = self.net_names.get(rb, "")
        self.parent[rb] = ra
        if name_b and not name_a:
            self.net_names[ra] = name_b

    def _assign_name(self, root: int, name: str):
        cur = self.net_names.get(root, "")
        if not cur or name.upper() in ("GND", "AGND", "PGND", "VCC", "+5V", "+3V3", "+3.3V", "VBUS", "VIN", "VBAT"):
            self.net_names[root] = name


def _parse_symbol_recs(duuid: str, recs: list[tuple[dict[str, Any], dict[str, Any]]]) -> dict[str, Any]:
    sym_info: dict[str, Any] = {
        "uuid": duuid,
        "title": "",
        "metaDocType": 2,
        "bbox": [-20.0, -15.0, 20.0, 15.0],
        "prims": [],
        "pins": {},
        "pinAttrs": defaultdict(dict),
    }
    for h, b in recs:
        tp = h.get("type")
        if tp == "META":
            sym_info["title"] = str(b.get("title", ""))
            sym_info["metaDocType"] = int(b.get("docType", 2) or 2)
        elif tp == "PART" and isinstance(b.get("BBOX"), list) and len(b["BBOX"]) == 4:
            sym_info["bbox"] = [float(v) for v in b["BBOX"]]
        elif tp in ("RECT", "POLY", "LINE", "CIRCLE", "ELLIPSE"):
            sym_info["prims"].append((tp, b))
        elif tp == "PIN":
            sym_info["pins"][h.get("id", "")] = b
        elif tp == "ATTR" and b.get("parentId"):
            sym_info["pinAttrs"][b["parentId"]][b.get("key", "")] = b
    return sym_info


def _parse_footprint_recs(recs: list[tuple[dict[str, Any], dict[str, Any]]]) -> dict[str, Any]:
    fp_pads = []
    fp_xs, fp_ys = [], []
    fp_title = ""
    for h, b in recs:
        tp = h.get("type")
        if tp == "META":
            fp_title = str(b.get("title", ""))
        elif tp == "PAD":
            dp = b.get("defaultPad") or {}
            pw = float(dp.get("width") or 30.0)
            ph = float(dp.get("height") or 30.0)
            pcx, pcy = float(b.get("centerX", 0)), float(b.get("centerY", 0))
            fp_xs.extend([pcx - pw * 0.5, pcx + pw * 0.5])
            fp_ys.extend([pcy - ph * 0.5, pcy + ph * 0.5])
            fp_pads.append({"num": str(b.get("num", "")), "cx": pcx, "cy": pcy, "w": pw, "h": ph, "lyr": int(b.get("layerId") or 1)})
    return {
        "title": fp_title,
        "wMil": max(40.0, (max(fp_xs) - min(fp_xs)) if fp_xs else 80.0),
        "hMil": max(40.0, (max(fp_ys) - min(fp_ys)) if fp_ys else 60.0),
        "pads": fp_pads,
    }


def _build_sheet_from_recs(
    symbols: dict[str, dict[str, Any]],
    devices: dict[str, dict[str, Any]],
    sch_recs: list[tuple[dict[str, Any], dict[str, Any]]],
    sheet_idx: int = 1,
    page_title: str = "P1",
) -> dict[str, Any]:
    for h, b in sch_recs:
        if h.get("type") == "META" and b.get("title"):
            page_title = str(b["title"])
            break

    comps: dict[str, dict[str, Any]] = {}
    comp_attrs: dict[str, dict[str, dict[str, Any]]] = defaultdict(dict)
    wire_groups: dict[str, list[tuple[float, float, float, float]]] = defaultdict(list)
    explicit_flags: list[dict[str, Any]] = []
    junctions: list[tuple[float, float]] = []
    bg_rects: list[dict[str, Any]] = []

    for h, b in sch_recs:
        tp = h.get("type")
        rid = str(h.get("id", ""))
        if tp == "COMPONENT" and "x" in b and "y" in b:
            comps[rid] = b
        elif tp == "ATTR" and b.get("parentId"):
            comp_attrs[str(b["parentId"])][str(b.get("key", ""))] = b
        elif tp == "WIRE":
            raw_pts = b.get("line") or b.get("points") or []
            if raw_pts and isinstance(raw_pts[0], list):
                pts = raw_pts[0] if isinstance(raw_pts[0][0], list) else raw_pts
                for k in range(len(pts) - 1):
                    wire_groups[rid].append((float(pts[k][0]), -float(pts[k][1]), float(pts[k + 1][0]), -float(pts[k + 1][1])))
        elif tp == "LINE":
            lg = b.get("lineGroup")
            if lg and "startX" in b and "endX" in b:
                wire_groups[str(lg)].append((float(b["startX"]), -float(b["startY"]), float(b["endX"]), -float(b["endY"])))
        elif tp == "RECT" and "dotX1" in b and "dotX2" in b:
            x1, x2 = float(b["dotX1"]), float(b["dotX2"])
            y1, y2 = -float(b["dotY1"]), -float(b["dotY2"])
            bg_rects.append({"x": round(min(x1, x2), 1), "y": round(min(y1, y2), 1), "w": round(abs(x2 - x1), 1), "h": round(abs(y2 - y1), 1)})
        elif tp == "JUNCTION":
            junctions.append((float(b.get("x", 0)), -float(b.get("y", 0))))
        elif tp in ("NETFLAG", "NETPORT", "NETLABEL"):
            explicit_flags.append(
                {
                    "x": round(float(b.get("x", 0)), 1),
                    "y": round(-float(b.get("y", 0)), 1),
                    "net": str(b.get("net") or b.get("text") or "VCC").strip(),
                }
            )

    uf = SpatialUnionFind(tol=4.0)
    wire_segments_raw: list[tuple[float, float, float, float, int]] = []

    for _, segs in wire_groups.items():
        for x0, y0, x1, y1 in segs:
            id0 = uf.add_point(x0, y0)
            id1 = uf.add_point(x1, y1)
            uf.union(id0, id1)
            wire_segments_raw.append((x0, y0, x1, y1, id0))

    for fx, fy, fnet in ((f["x"], f["y"], f["net"]) for f in explicit_flags):
        uf.add_point(fx, fy, explicit_net=fnet)

    parts_out: list[dict[str, Any]] = []
    netflags_out: list[dict[str, Any]] = []
    bom_out: list[dict[str, Any]] = []
    pin_records: list[tuple[int, int, int]] = []  # (part_idx, pin_idx, uf_id)
    xs_all: list[float] = []
    ys_all: list[float] = []

    for cid, cb in comps.items():
        at_map = {k: str(v.get("value", "")) for k, v in comp_attrs[cid].items()}
        inline_attrs = cb.get("attrs") or {}
        sym_uuid = at_map.get("Symbol") or ""
        dev_uuid = at_map.get("Device") or ""
        dev_meta = devices.get(dev_uuid, {})
        if not sym_uuid and dev_meta.get("Symbol"):
            sym_uuid = str(dev_meta["Symbol"])
        sym = symbols.get(sym_uuid)

        cx_up, cy_up = float(cb.get("x", 0)), float(cb.get("y", 0))
        rot = float(cb.get("rotation") or 0)
        mir = bool(cb.get("isMirror", False))

        dev_name_raw = str(inline_attrs.get("DeviceName") or "")
        if (sym and (sym["metaDocType"] == 20 or sym["title"].startswith("Drawing-Symbol"))) or "Drawing-Symbol" in dev_name_raw:
            continue

        des = (at_map.get("Designator") or "").strip()
        net_lbl = (at_map.get("Global Net Name") or at_map.get("Net") or "").strip()
        add_bom = (at_map.get("Add into BOM") or dev_meta.get("Add into BOM") or "yes").lower()

        is_net_sym = (
            (sym and sym["metaDocType"] in (18, 19))
            or bool(net_lbl)
            or (not des and at_map.get("Name") in ("GND", "VCC", "+5V", "+3V3", "+3.3V", "VBUS", "VBAT", "AGND"))
            or (add_bom == "no" and not re.match(r"^[A-Z]+\d+$", des))
        )
        if is_net_sym:
            lbl = (net_lbl or at_map.get("Value") or at_map.get("Name") or (sym["title"] if sym else "GND")).strip()
            wx, wy = cx_up, -cy_up
            # Also register pin tip of netflag symbol
            if sym and sym["pins"]:
                for _, pb in sym["pins"].items():
                    px0, py0 = _xform_sch_pt(float(pb.get("x", 0)), float(pb.get("y", 0)), cx_up, cy_up, rot, mir)
                    uf.add_point(px0, py0, explicit_net=lbl)
            else:
                uf.add_point(wx, wy, explicit_net=lbl)
            xs_all.append(wx)
            ys_all.append(wy)
            netflags_out.append({"net": lbl, "x": round(wx, 1), "y": round(wy, 1)})
            continue

        if not des or des.endswith("?"):
            des = f"U{len(parts_out) + 1}"
        raw_val = (
            at_map.get("Value")
            or dev_meta.get("Value")
            or at_map.get("Manufacturer Part")
            or dev_meta.get("Manufacturer Part")
            or at_map.get("Name")
            or (sym["title"] if sym else des)
        )
        if str(raw_val).startswith("={"):
            raw_val = dev_meta.get("Manufacturer Part") or dev_meta.get("Value") or (sym["title"] if sym else des)
        val = str(raw_val).strip()[:24]
        lcsc_code = str(at_map.get("Supplier Part") or dev_meta.get("Supplier Part") or "").strip()
        mpn_str = str(at_map.get("Manufacturer Part") or dev_meta.get("Manufacturer Part") or val).strip()
        pkg_str = str(at_map.get("Supplier Footprint") or dev_meta.get("Supplier Footprint") or "SMD").strip()

        wx_c, wy_c = cx_up, -cy_up
        svg_elems: list[str] = []
        pxs, pys = [], []
        pins_list: list[dict[str, Any]] = []

        if sym and (sym["prims"] or sym["pins"]):
            for ptype, pb in sym["prims"]:
                if ptype == "RECT":
                    x1, y1 = _xform_sch_pt(float(pb.get("dotX1", 0)), float(pb.get("dotY1", 0)), cx_up, cy_up, rot, mir)
                    x2, y2 = _xform_sch_pt(float(pb.get("dotX2", 0)), float(pb.get("dotY2", 0)), cx_up, cy_up, rot, mir)
                    rx0, ry0, rw, rh = min(x1, x2), min(y1, y2), max(2.0, abs(x2 - x1)), max(2.0, abs(y2 - y1))
                    pxs.extend([rx0, rx0 + rw])
                    pys.extend([ry0, ry0 + rh])
                    svg_elems.append(f'<rect class="sch-ic-body" x="{rx0:.1f}" y="{ry0:.1f}" width="{rw:.1f}" height="{rh:.1f}" rx="1"/>')
                elif ptype == "LINE":
                    x1, y1 = _xform_sch_pt(float(pb.get("startX", 0)), float(pb.get("startY", 0)), cx_up, cy_up, rot, mir)
                    x2, y2 = _xform_sch_pt(float(pb.get("endX", 0)), float(pb.get("endY", 0)), cx_up, cy_up, rot, mir)
                    pxs.extend([x1, x2])
                    pys.extend([y1, y2])
                    svg_elems.append(f'<line class="sch-stroke" x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}"/>')
                elif ptype == "POLY" and isinstance(pb.get("points"), list):
                    pts_s = []
                    pts_raw = pb["points"]
                    if pts_raw and isinstance(pts_raw[0], dict):
                        for pt in pts_raw:
                            px, py = _xform_sch_pt(float(pt.get("x", 0)), float(pt.get("y", 0)), cx_up, cy_up, rot, mir)
                            pxs.append(px)
                            pys.append(py)
                            pts_s.append(f"{px:.1f},{py:.1f}")
                    elif len(pts_raw) >= 4 and isinstance(pts_raw[0], (int, float)):
                        for k in range(0, len(pts_raw) - 1, 2):
                            px, py = _xform_sch_pt(float(pts_raw[k]), float(pts_raw[k + 1]), cx_up, cy_up, rot, mir)
                            pxs.append(px)
                            pys.append(py)
                            pts_s.append(f"{px:.1f},{py:.1f}")
                    if pts_s:
                        svg_elems.append(f'<polyline class="sch-stroke" points="{" ".join(pts_s)}" fill="none"/>')
                elif ptype in ("CIRCLE", "ELLIPSE"):
                    ccx, ccy = _xform_sch_pt(float(pb.get("centerX", 0)), float(pb.get("centerY", 0)), cx_up, cy_up, rot, mir)
                    cr = abs(float(pb.get("radius") or pb.get("radiusX") or 3.0))
                    pxs.extend([ccx - cr, ccx + cr])
                    pys.extend([ccy - cr, ccy + cr])
                    svg_elems.append(f'<circle class="sch-stroke" cx="{ccx:.1f}" cy="{ccy:.1f}" r="{cr:.1f}" fill="none"/>')

            for pid, pb in sym["pins"].items():
                lx0, ly0 = float(pb.get("x", 0)), float(pb.get("y", 0))
                plen = float(pb.get("length") or 10.0)
                prot = float(pb.get("rotation") or 0.0)
                lx1 = lx0 + plen * math.cos(math.radians(prot))
                ly1 = ly0 + plen * math.sin(math.radians(prot))
                wx0, wy0 = _xform_sch_pt(lx0, ly0, cx_up, cy_up, rot, mir)
                wx1, wy1 = _xform_sch_pt(lx1, ly1, cx_up, cy_up, rot, mir)
                pxs.extend([wx0, wx1])
                pys.extend([wy0, wy1])
                svg_elems.append(f'<line class="sch-pin" x1="{wx0:.1f}" y1="{wy0:.1f}" x2="{wx1:.1f}" y2="{wy1:.1f}"/>')
                pat = sym["pinAttrs"].get(pid, {})
                p_num = str((pat.get("Pin Number") or {}).get("value") or pb.get("num") or len(pins_list) + 1)
                p_name = str((pat.get("Pin Name") or {}).get("value") or p_num)
                uf_id = uf.add_point(wx0, wy0)
                pin_records.append((len(parts_out), len(pins_list), uf_id))
                pins_list.append({"num": p_num, "name": p_name, "x": round(wx0, 1), "y": round(wy0, 1), "net": ""})

        x0_p = min(pxs) if pxs else wx_c - 18.0
        y0_p = min(pys) if pys else wy_c - 12.0
        w_p = max(16.0, (max(pxs) - x0_p) if pxs else 36.0)
        h_p = max(14.0, (max(pys) - y0_p) if pys else 24.0)
        xs_all.extend([x0_p, x0_p + w_p])
        ys_all.extend([y0_p, y0_p + h_p])

        parts_out.append(
            {
                "des": des,
                "val": val,
                "mpn": mpn_str,
                "pkg": pkg_str,
                "lcsc": lcsc_code,
                "x": round(x0_p, 1),
                "y": round(y0_p, 1),
                "w": round(w_p, 1),
                "h": round(h_p, 1),
                "cx": round(x0_p + w_p * 0.5, 1),
                "cy": round(y0_p + h_p * 0.5, 1),
                "svgBody": "".join(svg_elems),
                "pins": pins_list,
            }
        )
        bom_out.append({"des": des, "val": val, "mpn": mpn_str, "pkg": pkg_str, "lcsc": lcsc_code, "qty": 1})

    # Merge same-named explicit nets (e.g. multiple GND or +3V3 flags across sheet)
    name_to_root: dict[str, int] = {}
    for root_id in range(len(uf.pts)):
        r = uf.find(root_id)
        nm = uf.net_names.get(r, "")
        if nm:
            key = "0" if nm.upper() in ("GND", "AGND", "PGND", "DGND") else nm
            uf.net_names[r] = key
            if key in name_to_root:
                uf.union(name_to_root[key], r)
            else:
                name_to_root[key] = r

    # Assign per-sheet unique auto names N<sheet_idx:02d><seq:04d> to unnamed nets
    auto_seq = 1
    root_final_name: dict[int, str] = {}
    for i in range(len(uf.pts)):
        r = uf.find(i)
        if r not in root_final_name:
            nm = uf.net_names.get(r, "")
            if not nm:
                nm = f"N{sheet_idx:02d}{auto_seq:04d}"
                auto_seq += 1
            root_final_name[r] = nm

    for p_idx, pin_idx, uf_id in pin_records:
        parts_out[p_idx]["pins"][pin_idx]["net"] = root_final_name[uf.find(uf_id)]

    wires_out: list[dict[str, Any]] = []
    for x0, y0, x1, y1, id0 in wire_segments_raw:
        xs_all.extend([x0, x1])
        ys_all.extend([y0, y1])
        wires_out.append(
            {
                "x1": round(x0, 1),
                "y1": round(y0, 1),
                "x2": round(x1, 1),
                "y2": round(y1, 1),
                "net": root_final_name[uf.find(id0)],
            }
        )

    for fl in explicit_flags:
        netflags_out.append({"net": "0" if fl["net"].upper() == "GND" else fl["net"], "x": fl["x"], "y": fl["y"]})

    pad = 45.0
    vx0 = round((min(xs_all) - pad) if xs_all else 0.0, 1)
    vy0 = round((min(ys_all) - pad) if ys_all else 0.0, 1)
    vw = round(max(420.0, (max(xs_all) - min(xs_all) + pad * 2) if xs_all else 800.0), 1)
    vh = round(max(280.0, (max(ys_all) - min(ys_all) + pad * 2) if ys_all else 540.0), 1)

    return {
        "sheetIndex": sheet_idx,
        "title": page_title,
        "viewBox": [vx0, vy0, vw, vh],
        "zones": bg_rects[:16],
        "parts": parts_out,
        "wires": wires_out,
        "netFlags": netflags_out,
        "junctions": [{"x": round(jx, 1), "y": round(jy, 1)} for jx, jy in junctions],
        "bom": bom_out,
    }


def parse_esch2_file(esch_path: Path, sheet_idx: int = 1) -> dict[str, Any]:
    blocks = split_dochead_blocks(esch_path.read_text(encoding="utf-8", errors="replace"))
    symbols: dict[str, dict[str, Any]] = {}
    devices: dict[str, dict[str, Any]] = {}
    sch_recs: list[tuple[dict[str, Any], dict[str, Any]]] = []
    page_title = esch_path.stem

    for dhead, recs in blocks:
        dt = dhead.get("docType")
        duuid = dhead.get("uuid", "")
        if dt == "SYMBOL" and duuid:
            symbols[duuid] = _parse_symbol_recs(duuid, recs)
        elif dt == "DEVICE" and duuid:
            for h, b in recs:
                if h.get("type") == "META":
                    devices[duuid] = b.get("attributes", {}) or {}
        elif dt in ("SCH_PAGE", "SCHEMATIC"):
            sch_recs = recs

    if not sch_recs and blocks:
        sch_recs = blocks[-1][1]
    return _build_sheet_from_recs(symbols, devices, sch_recs, sheet_idx=sheet_idx, page_title=page_title)


def _build_pcb_from_recs(
    fp_lib: dict[str, dict[str, Any]],
    dev_lib: dict[str, dict[str, Any]],
    pcb_recs: list[tuple[dict[str, Any], dict[str, Any]]],
    sch_bom_map: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    sch_bom_map = sch_bom_map or {}

    all_x_mil, all_y_mil = [], []
    active_layers: list[dict[str, Any]] = []
    for h, b in pcb_recs:
        tp = h.get("type")
        if tp == "LAYER":
            lid_m = NUM_RE.findall(str(h.get("id", "")))
            lid = int(b.get("layerId") or (lid_m[0] if lid_m else 0))
            if b.get("use") and lid in ({1, 2} | set(range(15, 47))):
                active_layers.append({"id": lid, "name": str(b.get("layerName", f"L{lid}"))})
        elif tp == "POLY" and int(b.get("layerId") or 0) == 11:
            p = b.get("path") or []
            if p and p[0] == "R" and len(p) >= 5:
                rx, ry_top, rw, rh = float(p[1]), float(p[2]), float(p[3]), float(p[4])
                all_x_mil.extend([rx, rx + rw])
                all_y_mil.extend([ry_top - rh, ry_top])
            else:
                j = 0
                while j < len(p) - 1:
                    if isinstance(p[j], (int, float)) and isinstance(p[j + 1], (int, float)):
                        all_x_mil.append(float(p[j]))
                        all_y_mil.append(float(p[j + 1]))
                        j += 2
                    else:
                        j += 1

    if not all_x_mil:
        for h, b in pcb_recs:
            if h.get("type") == "COMPONENT" and "x" in b and "y" in b:
                all_x_mil.append(float(b["x"]))
                all_y_mil.append(float(b["y"]))

    x_min = min(all_x_mil) if all_x_mil else 1000.0
    x_max = max(all_x_mil) if all_x_mil else 3200.0
    y_min = min(all_y_mil) if all_y_mil else 1000.0
    y_max = max(all_y_mil) if all_y_mil else 2500.0
    w_mm = round(max(15.0, (x_max - x_min) * MIL_TO_MM), 2)
    h_mm = round(max(15.0, (y_max - y_min) * MIL_TO_MM), 2)

    to_mm_x = lambda xm: round((float(xm) - x_min) * MIL_TO_MM, 3)
    to_mm_y = lambda ym: round((y_max - float(ym)) * MIL_TO_MM, 3)
    to_mm_len = lambda lm: round(abs(float(lm)) * MIL_TO_MM, 3)

    if len(active_layers) < 2:
        active_layers = [{"id": 1, "name": "Top Layer"}, {"id": 2, "name": "Bottom Layer"}]

    pcb_comps: dict[str, dict[str, Any]] = {}
    comp_attrs: dict[str, dict[str, str]] = defaultdict(dict)
    pad_nets: dict[tuple[str, str], str] = {}
    tracks: list[dict[str, Any]] = []
    vias: list[list[float]] = []
    pours: list[dict[str, Any]] = []

    for h, b in pcb_recs:
        tp = h.get("type")
        rid = str(h.get("id", ""))
        if tp == "COMPONENT" and "x" in b and "y" in b:
            pcb_comps[rid] = b
        elif tp == "ATTR" and b.get("parentId"):
            comp_attrs[str(b["parentId"])][str(b.get("key", ""))] = str(b.get("value", ""))
        elif tp == "PAD_NET":
            try:
                arr = json.loads(rid)
                if isinstance(arr, list) and len(arr) >= 3 and b.get("padNet"):
                    pad_nets[(str(arr[1]), str(arr[2]))] = str(b["padNet"])
            except Exception:
                pass
        elif tp == "LINE" and "startX" in b and "endX" in b:
            lid = int(b.get("layerId") or 1)
            if lid in ({1, 2} | set(range(15, 47))):
                tx1, ty1 = to_mm_x(b["startX"]), to_mm_y(b["startY"])
                tx2, ty2 = to_mm_x(b["endX"]), to_mm_y(b["endY"])
                if math.hypot(tx2 - tx1, ty2 - ty1) < 0.35:
                    continue
                t_net = str(b.get("net") or b.get("netName") or "").strip()
                tracks.append(
                    {
                        "lyr": lid,
                        "net": t_net,
                        "w": max(0.127, to_mm_len(b.get("width", 10))),
                        "pts": [tx1, ty1, tx2, ty2],
                    }
                )
        elif tp in ("POUR", "COPPER_AREA", "FILL", "POLY"):
            lid = int(b.get("layerId") or 0)
            if lid in ({1, 2} | set(range(15, 47))):
                p_arr = b.get("path") or b.get("polygon") or []
                pxs_m, pys_m = [], []
                if p_arr and p_arr[0] == "R" and len(p_arr) >= 5:
                    rx, ry_top, rw, rh = float(p_arr[1]), float(p_arr[2]), float(p_arr[3]), float(p_arr[4])
                    pxs_m = [rx, rx + rw]
                    pys_m = [ry_top - rh, ry_top]
                else:
                    j = 0
                    while j < len(p_arr) - 1:
                        if isinstance(p_arr[j], (int, float)) and isinstance(p_arr[j + 1], (int, float)):
                            pxs_m.append(float(p_arr[j]))
                            pys_m.append(float(p_arr[j + 1]))
                            j += 2
                        else:
                            j += 1
                if pxs_m and pys_m:
                    px0, px1 = to_mm_x(min(pxs_m)), to_mm_x(max(pxs_m))
                    py0, py1 = to_mm_y(max(pys_m)), to_mm_y(min(pys_m))
                    if (px1 - px0) >= 2.0 and (py1 - py0) >= 2.0:
                        p_net = str(b.get("net") or b.get("netName") or "GND").strip()
                        pours.append(
                            {
                                "lyr": lid,
                                "net": p_net,
                                "x0": round(min(px0, px1), 2),
                                "y0": round(min(py0, py1), 2),
                                "x1": round(max(px0, px1), 2),
                                "y1": round(max(py0, py1), 2),
                            }
                        )
        elif tp == "VIA" and "centerX" in b and "centerY" in b:
            vias.append(
                [
                    to_mm_x(b["centerX"]),
                    to_mm_y(b["centerY"]),
                    max(0.20, to_mm_len(b.get("holeDiameter", 12))),
                    max(0.45, to_mm_len(b.get("viaDiameter", 24))),
                ]
            )

    footprints: list[dict[str, Any]] = []
    comp_pad_nets: dict[str, dict[str, str]] = defaultdict(dict)

    for idx, (cid, cb) in enumerate(pcb_comps.items()):
        at = comp_attrs[cid]
        inline_at = cb.get("attrs") or {}
        des = (at.get("Designator") or inline_at.get("Designator") or f"U{idx + 1}").strip()
        fp_uuid = at.get("Footprint") or ""
        dev_uuid = at.get("Device") or ""
        dev_meta = dev_lib.get(dev_uuid, {})
        sch_m = sch_bom_map.get(des, {})
        fp_def = fp_lib.get(fp_uuid, {"title": "SMD", "wMil": 80.0, "hMil": 60.0, "pads": []})

        cx_mm = to_mm_x(cb["x"])
        cy_mm = to_mm_y(cb["y"])
        ang = float(cb.get("angle") or 0.0)
        lyr = 2 if int(cb.get("layerId") or 1) == 2 else 1
        mir = -1.0 if lyr == 2 else 1.0
        rad = math.radians(ang)
        ca, sa = math.cos(rad), math.sin(rad)

        bw = max(1.0, fp_def["wMil"] * MIL_TO_MM)
        bh = max(0.9, fp_def["hMil"] * MIL_TO_MM)
        cw = round(abs(bw * ca) + abs(bh * sa), 3)
        ch = round(abs(bw * sa) + abs(bh * ca), 3)

        pads_out = []
        for pd in fp_def["pads"]:
            lx = pd["cx"] * mir
            ly = pd["cy"]
            dx_mm = round((lx * ca - ly * sa) * MIL_TO_MM, 3)
            dy_mm = round(-(lx * sa + ly * ca) * MIL_TO_MM, 3)
            pw_mm = max(0.25, pd["w"] * MIL_TO_MM)
            ph_mm = max(0.25, pd["h"] * MIL_TO_MM)
            net_nm = pad_nets.get((cid, pd["num"]), "")
            if net_nm:
                comp_pad_nets[des][pd["num"]] = "0" if net_nm.upper() in ("GND", "AGND", "PGND") else net_nm
            pads_out.append({"num": pd["num"], "dx": dx_mm, "dy": dy_mm, "w": round(pw_mm, 3), "h": round(ph_mm, 3), "net": net_nm})

        val_str = str(sch_m.get("val") or at.get("Value") or dev_meta.get("Value") or des).strip()
        pkg_str = str(sch_m.get("pkg") or dev_meta.get("Supplier Footprint") or fp_def["title"].split("_")[0] or "SMD").strip()
        lcsc_str = str(sch_m.get("lcsc") or at.get("Supplier Part") or dev_meta.get("Supplier Part") or "").strip()

        footprints.append(
            {
                "des": des,
                "val": val_str,
                "pkg": pkg_str,
                "lcsc": lcsc_str,
                "lyr": lyr,
                "x": cx_mm,
                "y": cy_mm,
                "w": cw,
                "h": ch,
                "rot": ang,
                "pads": pads_out,
            }
        )

    if len(tracks) > 2400:
        # Prioritize named signal/power tracks and longer spans before capping at 2400
        tracks.sort(
            key=lambda tr: (
                1 if tr.get("net") else 0,
                math.hypot(tr["pts"][2] - tr["pts"][0], tr["pts"][3] - tr["pts"][1]) if len(tr.get("pts", [])) >= 4 else 0.0,
            ),
            reverse=True,
        )
        tracks_out = tracks[:2400]
    else:
        tracks_out = tracks
    via_stride = max(1, len(vias) // 1600) if len(vias) > 1600 else 1
    pours.sort(key=lambda pr: (pr["x1"] - pr["x0"]) * (pr["y1"] - pr["y0"]), reverse=True)
    return {
        "wMm": w_mm,
        "hMm": h_mm,
        "layerCount": len(active_layers),
        "layers": active_layers,
        "footprints": footprints,
        "tracks": tracks_out,
        "vias": vias[::via_stride][:1600],
        "pours": pours[:120],
        "compPadNets": dict(comp_pad_nets),
    }


def parse_epcb2_file(epcb_path: Path, sch_bom_map: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    blocks = split_dochead_blocks(epcb_path.read_text(encoding="utf-8", errors="replace"))
    fp_lib: dict[str, dict[str, Any]] = {}
    dev_lib: dict[str, dict[str, Any]] = {}
    pcb_recs: list[tuple[dict[str, Any], dict[str, Any]]] = []

    for dhead, recs in blocks:
        dt = dhead.get("docType")
        duuid = dhead.get("uuid", "")
        if dt == "FOOTPRINT" and duuid:
            fp_lib[duuid] = _parse_footprint_recs(recs)
        elif dt == "DEVICE" and duuid:
            for h, b in recs:
                if h.get("type") == "META":
                    dev_lib[duuid] = b.get("attributes", {}) or {}
        elif dt == "PCB":
            pcb_recs = recs

    if not pcb_recs and blocks:
        pcb_recs = blocks[-1][1]
    return _build_pcb_from_recs(fp_lib, dev_lib, pcb_recs, sch_bom_map)


def parse_epru_file(epru_path: Path, project_meta: dict[str, Any] | None = None) -> tuple[list[dict[str, Any]], dict[str, Any], dict[str, dict[str, Any]]]:
    """Streaming single-pass parser for official JLCEDA Pro v4 unified `.epru` archive files."""
    symbols: dict[str, dict[str, Any]] = {}
    devices: dict[str, dict[str, Any]] = {}
    fp_lib: dict[str, dict[str, Any]] = {}
    sch_pages: list[tuple[str, list[tuple[dict[str, Any], dict[str, Any]]]]] = []
    pcb_recs: list[tuple[dict[str, Any], dict[str, Any]]] = []

    keep_types = {"SYMBOL", "DEVICE", "FOOTPRINT", "SCH_PAGE", "SCHEMATIC", "PCB"}
    cur_dt = ""
    cur_uuid = ""
    cur_recs: list[tuple[dict[str, Any], dict[str, Any]]] = []

    def flush_block():
        if not cur_dt:
            return
        if cur_dt == "SYMBOL" and cur_uuid:
            symbols[cur_uuid] = _parse_symbol_recs(cur_uuid, cur_recs)
        elif cur_dt == "DEVICE" and cur_uuid:
            for h, b in cur_recs:
                if h.get("type") == "META":
                    devices[cur_uuid] = b.get("attributes", {}) or {}
                    break
        elif cur_dt == "FOOTPRINT" and cur_uuid:
            fp_lib[cur_uuid] = _parse_footprint_recs(cur_recs)
        elif cur_dt in ("SCH_PAGE", "SCHEMATIC") and len(sch_pages) < 8:
            sch_pages.append((cur_uuid or f"P{len(sch_pages) + 1}", cur_recs))
        elif cur_dt == "PCB":
            pcb_recs.extend(cur_recs)

    with epru_path.open("r", encoding="utf-8", errors="replace") as fh:
        for raw_line in fh:
            if "||" not in raw_line:
                continue
            if '"DOCHEAD"' in raw_line[:80]:
                flush_block()
                cur_dt = ""
                cur_uuid = ""
                cur_recs = []
                _, b_s = raw_line.split("||", 1)
                b_clean = b_s.strip().rstrip("|")
                if not b_clean:
                    continue
                try:
                    dhead = json.loads(b_clean)
                except Exception:
                    continue
                dt = str(dhead.get("docType") or "")
                if dt in keep_types:
                    cur_dt = dt
                    cur_uuid = str(dhead.get("uuid") or "")
                continue

            if not cur_dt:
                continue
            if raw_line.endswith("|||\n") or raw_line.endswith("|||"):
                continue
            h_s, b_s = raw_line.split("||", 1)
            b_clean = b_s.strip().rstrip("|")
            if not b_clean:
                continue
            try:
                h = json.loads(h_s)
                b = json.loads(b_clean)
                cur_recs.append((h, b))
            except Exception:
                continue
    flush_block()

    sheets: list[dict[str, Any]] = []
    bom_by_des: dict[str, dict[str, Any]] = {}
    for idx, (default_t, recs) in enumerate(sch_pages):
        sh = _build_sheet_from_recs(symbols, devices, recs, sheet_idx=idx + 1, page_title=default_t)
        sheets.append(sh)
        for b in sh["bom"]:
            bom_by_des[b["des"]] = b

    pcb = _build_pcb_from_recs(fp_lib, devices, pcb_recs, bom_by_des) if pcb_recs else _synthesize_fallback_pcb(list(bom_by_des.values()))
    if not bom_by_des:
        for fp in pcb["footprints"]:
            bom_by_des[fp["des"]] = {"des": fp["des"], "val": fp["val"], "mpn": fp["val"], "pkg": fp["pkg"], "lcsc": fp["lcsc"], "qty": 1}

    return sheets, pcb, bom_by_des


def synthesize_spice_from_project(sheets: list[dict[str, Any]], comp_pad_nets: dict[str, dict[str, str]] | None = None, title: str = "Imported JLC Project") -> str:
    """Synthesizes a runnable SPICE testbench netlist from parsed JLCEDA schematic & PCB pad-net data."""
    comp_pad_nets = comp_pad_nets or {}
    lines = [f"* {title} — Auto-Synthesized SPICE Netlist by EasySim"]
    power_rails: set[str] = set()
    signal_nodes: list[str] = []
    emitted_des: set[str] = set()
    passive_count = 0

    for sh in sheets:
        for pt in sh.get("parts", []):
            des = re.sub(r"[^A-Za-z0-9_]", "", str(pt.get("des", "U1")))
            if not des or des in emitted_des:
                continue
            emitted_des.add(des)
            val_raw = str(pt.get("val", ""))
            pins = pt.get("pins", [])
            p_nets = comp_pad_nets.get(des, {})

            resolved_nets = []
            for idx_p, p in enumerate(pins):
                pnum = str(p.get("num", idx_p + 1))
                nm = p_nets.get(pnum) or str(p.get("net", "")) or f"N_{des}_{pnum}"
                nm = re.sub(r"[^A-Za-z0-9_+.-]", "_", nm)
                if nm.upper() in ("GND", "AGND", "PGND", "DGND", "0"):
                    nm = "0"
                resolved_nets.append(nm)
                if any(k in nm.upper() for k in ("VCC", "VDD", "+5V", "5V", "+3V3", "3V3", "3.3V", "VBUS", "VIN", "VBAT", "+12V", "1V8", "1V2", "0V9")):
                    power_rails.add(nm)
                elif nm != "0" and nm not in signal_nodes:
                    signal_nodes.append(nm)

            lead = des[0].upper()
            touches_power = any(n in power_rails or n == "0" for n in resolved_nets[:2])
            if lead in ("R", "C", "L") and (passive_count >= 40 or (len(sheets) > 2 and not touches_power)):
                continue

            if lead == "R" and len(resolved_nets) >= 2:
                rv = max(0.1, parse_eng(val_raw, 1000.0))
                lines.append(f"{des} {resolved_nets[0]} {resolved_nets[1]} {rv:g}")
                passive_count += 1
            elif lead == "C" and len(resolved_nets) >= 2:
                cv = max(1e-12, parse_eng(val_raw, 100e-9))
                if cv >= 0.5:
                    cv = 100e-9
                lines.append(f"{des} {resolved_nets[0]} {resolved_nets[1]} {cv:g} ESR=0.03")
                passive_count += 1
            elif lead == "L" and len(resolved_nets) >= 2:
                lv = max(1e-9, parse_eng(val_raw, 10e-6))
                if lv >= 1.0:
                    lv = 10e-6
                lines.append(f"{des} {resolved_nets[0]} {resolved_nets[1]} {lv:g} DCR=0.045")
                passive_count += 1
            elif (des.upper().startswith("LED") or lead == "D") and len(resolved_nets) >= 2 and passive_count < 45:
                mdl = "LED_WARM" if "LED" in des.upper() else "1N4148"
                lines.append(f"D_{des} {resolved_nets[0]} {resolved_nets[1]} {mdl}")
                passive_count += 1
            elif lead == "U":
                u_val = val_raw.upper()
                if ("1117" in u_val or "6206" in u_val or "6211" in u_val) and len(resolved_nets) >= 3:
                    vin_c = next((n for n in resolved_nets if any(k in n.upper() for k in ("5V", "VBUS", "VIN", "12V", "VBAT"))), resolved_nets[-1])
                    vout_c = next((n for n in resolved_nets if any(k in n.upper() for k in ("3V3", "3.3", "VOUT", "VCC"))), resolved_nets[1])
                    lines.append(f"X_{des} {vin_c} 0 {vout_c} LDO VREG=3.3 VDO=1.1")
                else:
                    rail = next((n for n in resolved_nets if n in power_rails), next(iter(power_rails), "VCC"))
                    power_rails.add(rail)
                    lines.append(f"R_LOAD_{des} {rail} 0 110")

    if not power_rails:
        power_rails.add("VCC")
        if signal_nodes:
            lines.append(f"R_BIAS VCC {signal_nodes[0]} 1k")
        else:
            lines.append("R_DEMO VCC VOUT 1k")
            lines.append("C_DEMO VOUT 0 100n")

    for idx_r, rail in enumerate(sorted(power_rails)[:8]):
        ru = rail.upper()
        v_nom = 12.0 if "12" in ru else (5.0 if ("5V" in ru or "VBUS" in ru) else (3.7 if "BAT" in ru else (1.8 if "1V8" in ru else (1.2 if "1V2" in ru else 3.3))))
        if idx_r == 0:
            lines.append(f"V_{idx_r + 1} {rail} 0 DC {v_nom} AC 1 PULSE(0 {v_nom} 20u 40u 40u 10m 20m)")
        else:
            lines.append(f"V_{idx_r + 1} {rail} 0 DC {v_nom}")

    lines.append(".TRAN 15u 2.5m")
    lines.append(".AC DEC 25 10 10Meg")
    return "\n".join(lines)


def ingest_jlceda_path(target_path: Path) -> dict[str, Any]:
    """Ingests a .epro2/.zip archive, .eprj3 folder/file, standalone .esch2/.epcb2, or .cir SPICE file."""
    p = target_path.resolve()
    if not p.exists():
        raise FileNotFoundError(f"File or folder not found: {p}")

    if p.is_file() and p.suffix.lower() in (".epro2", ".zip"):
        with tempfile.TemporaryDirectory(prefix="easysim_epro2_") as tmp:
            tmp_dir = Path(tmp)
            with zipfile.ZipFile(p, "r") as zf:
                zf.extractall(tmp_dir)
            proj = _ingest_extracted_dir(tmp_dir, default_name=p.stem, source_path=str(p))
            proj["sourceFile"] = p.name
            with p.open("rb") as archive:
                proj["sourceSha256"] = hashlib.file_digest(archive, "sha256").hexdigest()
            return proj

    if p.is_file() and p.suffix.lower() == ".eprj3":
        return _ingest_extracted_dir(p.parent, default_name=p.stem, source_path=str(p))

    if p.is_dir():
        return _ingest_extracted_dir(p, default_name=p.name, source_path=str(p))

    if p.is_file() and p.suffix.lower() == ".esch2":
        sh = parse_esch2_file(p, 1)
        spice = synthesize_spice_from_project([sh], {}, title=p.stem)
        return {
            "id": f"imp-{re.sub(r'[^a-zA-Z0-9_-]', '-', p.stem.lower())}",
            "name": p.stem,
            "subtitle": f"原生 .esch2 原理图直读 ({len(sh['parts'])} 器件)",
            "category": "嘉立创导入工程",
            "sourceType": "ESCH2",
            "sheets": [sh],
            "bom": sh["bom"],
            "pcb": _synthesize_fallback_pcb(sh["bom"]),
            "spiceNetlist": spice,
            "defaultProbes": _pick_default_probes(spice),
            "siConfig": {"stackupId": "JLC-2L-160", "mode": "MICROSTRIP", "traceWidthMm": 0.254, "traceGapMm": 0.20, "traceLenMm": 35.0, "dataRateMbps": 100.0, "cParasiticPf": 1.0, "targetZOhm": 50.0},
        }

    if p.is_file() and p.suffix.lower() == ".epcb2":
        pcb = parse_epcb2_file(p)
        bom = [{"des": fp["des"], "val": fp["val"], "mpn": fp["val"], "pkg": fp["pkg"], "lcsc": fp["lcsc"], "qty": 1} for fp in pcb["footprints"]]
        spice = "* PCB PDN Testbench\nV1 VIN 0 DC 5.0 AC 1 PULSE(0 5 10u 20u 20u 5m 10m)\nR1 VIN VOUT 0.15\nC1 VOUT 0 22u ESR=0.02\nRLOAD VOUT 0 10\n.TRAN 10u 2m\n.AC DEC 25 10 10Meg"
        return {
            "id": f"imp-{re.sub(r'[^a-zA-Z0-9_-]', '-', p.stem.lower())}",
            "name": p.stem,
            "subtitle": f"原生 .epcb2 电路板直读 ({pcb['wMm']}x{pcb['hMm']}mm, {pcb['layerCount']}层)",
            "category": "嘉立创导入工程",
            "sourceType": "EPCB2",
            "sheets": [],
            "bom": bom,
            "pcb": pcb,
            "spiceNetlist": spice,
            "defaultProbes": ["V(VIN)", "V(VOUT)"],
            "siConfig": {"stackupId": "JLC04161H-7628" if pcb["layerCount"] >= 4 else "JLC-2L-160", "mode": "DIFF_MICROSTRIP", "traceWidthMm": 0.20, "traceGapMm": 0.15, "traceLenMm": 42.0, "dataRateMbps": 480.0, "cParasiticPf": 0.85, "targetZOhm": 90.0},
        }

    if p.is_file() and p.suffix.lower() in (".cir", ".sp", ".spice", ".net", ".txt"):
        from engine.schematic_synth import synthesize_schematic_from_spice

        txt = p.read_text(encoding="utf-8", errors="replace")
        deck = parse_spice_netlist(txt)
        sh = synthesize_schematic_from_spice(txt, deck.title or p.stem)
        bom = sh["bom"] or [{"des": el.name, "val": f"{el.value:g}", "mpn": el.model or el.kind, "pkg": "SPICE", "lcsc": "", "qty": 1} for el in deck.elements if not el.name.startswith(("R_ESR_", "R_SER_"))]
        return {
            "id": f"imp-{re.sub(r'[^a-zA-Z0-9_-]', '-', p.stem.lower())}",
            "name": deck.title or p.stem,
            "subtitle": f"标准 SPICE 网表 ({len(bom)} 元件)",
            "category": "SPICE 网表导入",
            "sourceType": "SPICE",
            "sheets": [sh],
            "bom": bom,
            "pcb": _synthesize_fallback_pcb(bom),
            "spiceNetlist": txt,
            "defaultProbes": _pick_default_probes(txt),
            "siConfig": {"stackupId": "JLC04161H-7628", "mode": "MICROSTRIP", "traceWidthMm": 0.30, "traceGapMm": 0.20, "traceLenMm": 40.0, "dataRateMbps": 100.0, "cParasiticPf": 0.8, "targetZOhm": 50.0},
        }

    raise ValueError(f"Unsupported file type: {p.suffix}")


def _ingest_extracted_dir(root_dir: Path, default_name: str, source_path: str | None = None) -> dict[str, Any]:
    eprj_files = sorted(root_dir.rglob("*.eprj3"))
    proj2_files = sorted(root_dir.rglob("project2.json"))
    epru_files = sorted(root_dir.rglob("*.epru"))
    esch_files = sorted(root_dir.rglob("*.esch2"))
    epcb_files = sorted(root_dir.rglob("*.epcb2"))
    cir_files = sorted(list(root_dir.rglob("*.cir")) + list(root_dir.rglob("*.sp")))

    proj_name = default_name
    proj_desc = ""
    if proj2_files:
        try:
            meta2 = json.loads(proj2_files[0].read_text(encoding="utf-8", errors="replace"))
            proj_name = str(meta2.get("title") or default_name)
            proj_desc = str(meta2.get("description") or "")
        except Exception:
            pass
    if eprj_files:
        try:
            meta = json.loads(eprj_files[0].read_text(encoding="utf-8", errors="replace"))
            proj_name = str(meta.get("name") or proj_name)
            proj_desc = str(meta.get("content") or proj_desc)
        except Exception:
            pass

    bom_by_des: dict[str, dict[str, Any]] = {}
    if esch_files or epcb_files:
        sheets = [parse_esch2_file(ef, i + 1) for i, ef in enumerate(esch_files[:8])]
        for sh in sheets:
            for b in sh["bom"]:
                bom_by_des[b["des"]] = b

        if epcb_files:
            pcb = parse_epcb2_file(epcb_files[0], bom_by_des)
            if not bom_by_des:
                for fp in pcb["footprints"]:
                    bom_by_des[fp["des"]] = {"des": fp["des"], "val": fp["val"], "mpn": fp["val"], "pkg": fp["pkg"], "lcsc": fp["lcsc"], "qty": 1}
        else:
            pcb = _synthesize_fallback_pcb(list(bom_by_des.values()))
    elif epru_files:
        sheets, pcb, bom_by_des = parse_epru_file(epru_files[0])
    else:
        sheets = []
        pcb = _synthesize_fallback_pcb([])

    if cir_files:
        spice_txt = cir_files[0].read_text(encoding="utf-8", errors="replace")
    else:
        spice_txt = synthesize_spice_from_project(sheets, pcb.get("compPadNets", {}), title=proj_name)

    if pcb["layerCount"] >= 10:
        stack_id = "JLC12161H-3313"
    elif pcb["layerCount"] >= 8:
        stack_id = "JLC08161H-3313"
    elif pcb["layerCount"] >= 6:
        stack_id = "JLC06161H-3313"
    elif pcb["layerCount"] >= 4:
        stack_id = "JLC04161H-7628"
    else:
        stack_id = "JLC-2L-160"
    return {
        "id": f"jlc-{re.sub(r'[^a-zA-Z0-9_-]', '-', proj_name.lower())[:36]}",
        "name": proj_name,
        "subtitle": proj_desc[:90] or f"嘉立创原生工程 ({len(sheets)}页原理图, {pcb['layerCount']}层 PCB {pcb['wMm']}x{pcb['hMm']}mm)",
        "category": "嘉立创原生工程",
        "sourceType": "EPRO2_EPRJ3",
        "sourcePath": source_path or str(root_dir),
        "sheets": sheets,
        "bom": list(bom_by_des.values()),
        "pcb": pcb,
        "spiceNetlist": spice_txt,
        "defaultProbes": _pick_default_probes(spice_txt),
        "siConfig": {
            "stackupId": stack_id,
            "mode": "DIFF_MICROSTRIP" if pcb["layerCount"] >= 4 else "MICROSTRIP",
            "traceWidthMm": 0.16 if pcb["layerCount"] >= 6 else 0.22,
            "traceGapMm": 0.15,
            "traceLenMm": round(max(25.0, pcb["wMm"] * 0.65), 1),
            "dataRateMbps": 480.0 if pcb["layerCount"] >= 4 else 100.0,
            "cParasiticPf": 0.85,
            "targetZOhm": 90.0 if pcb["layerCount"] >= 4 else 50.0,
        },
    }


def _synthesize_fallback_pcb(bom: list[dict[str, Any]]) -> dict[str, Any]:
    n = max(4, len(bom))
    cols = max(3, int(math.ceil(math.sqrt(n * 1.4))))
    rows = max(2, int(math.ceil(n / cols)))
    w_mm = round(max(36.0, cols * 10.5 + 10.0), 1)
    h_mm = round(max(28.0, rows * 9.5 + 10.0), 1)
    fps = []
    tracks = []
    for idx, b in enumerate(bom[:48]):
        gx = idx % cols
        gy = idx // cols
        cx = round(8.0 + gx * 10.0, 2)
        cy = round(8.0 + gy * 9.0, 2)
        des = str(b.get("des", f"U{idx + 1}"))
        fw, fh = (5.0, 4.2) if des.startswith("U") else (2.4, 1.5)
        fps.append({"des": des, "val": b.get("val", ""), "pkg": b.get("pkg", "0603"), "lcsc": b.get("lcsc", ""), "lyr": 1, "x": cx, "y": cy, "w": fw, "h": fh, "rot": 0, "pads": []})
        if idx > 0:
            prev = fps[idx - 1]
            tracks.append({"lyr": 1, "net": "VCC" if idx % 3 == 0 else f"NET_{idx}", "w": 0.4 if idx % 3 == 0 else 0.25, "pts": [prev["x"], prev["y"], cx, cy]})
    return {"wMm": w_mm, "hMm": h_mm, "layerCount": 2, "layers": [{"id": 1, "name": "Top Layer"}, {"id": 2, "name": "Bottom Layer"}], "footprints": fps, "tracks": tracks, "vias": [[10.0, 10.0, 0.3, 0.6]]}


def _pick_default_probes(spice_txt: str) -> list[str]:
    deck = parse_spice_netlist(spice_txt)
    nodes = []
    for el in deck.elements:
        for nd in el.nodes:
            if nd != "0" and not nd.startswith("__") and nd not in nodes:
                nodes.append(nd)
    preferred = [f"V({n})" for n in nodes if any(k in n.upper() for k in ("OUT", "SW", "FILT", "THRES", "FB", "3V3", "5V"))]
    others = [f"V({n})" for n in nodes if f"V({n})" not in preferred]
    return (preferred + others)[:3]
