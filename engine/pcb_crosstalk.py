#!/usr/bin/env python3
"""
EasySim Real PCB Geometry Crosstalk (NEXT / FEXT) Extractor.
Extracts parallel same-layer trace segments directly from PCB track geometry
and computes coupled microstrip backward (NEXT) and forward (FEXT) crosstalk.
"""
from __future__ import annotations

import math
from typing import Any

from engine.jlc_si import JLC_STACKUPS

IGNORED_NETS = {"", "0", "GND", "PGND", "AGND", "DGND", "VSS"}


def _point_to_seg_dist(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    if l2 <= 1e-12:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def _seg_to_seg_dist(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ax, ay, bx, by = a
    cx, cy, dx, dy = b
    return min(
        _point_to_seg_dist(ax, ay, cx, cy, dx, dy),
        _point_to_seg_dist(bx, by, cx, cy, dx, dy),
        _point_to_seg_dist(cx, cy, ax, ay, bx, by),
        _point_to_seg_dist(dx, dy, ax, ay, bx, by),
    )


def _parallel_overlap_mm(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ax, ay, bx, by = a
    cx, cy, dx, dy = b
    ux, uy = bx - ax, by - ay
    la = math.hypot(ux, uy)
    vx, vy = dx - cx, dy - cy
    lb = math.hypot(vx, vy)
    if la < 0.2 or lb < 0.2:
        return 0.0
    cos_t = (ux * vx + uy * vy) / (la * lb)
    if abs(cos_t) < 0.70:
        return 0.0
    # Project b onto unit vector of a
    ex, ey = ux / la, uy / la
    p0 = (cx - ax) * ex + (cy - ay) * ey
    p1 = (dx - ax) * ex + (dy - ay) * ey
    lo = max(0.0, min(p0, p1))
    hi = min(la, max(p0, p1))
    return max(0.0, hi - lo)


def _collect_segments(pcb: dict[str, Any]) -> list[dict[str, Any]]:
    segs: list[dict[str, Any]] = []
    for tr in pcb.get("tracks") or []:
        net = str(tr.get("net") or "").strip()
        if net.upper() in IGNORED_NETS:
            continue
        lyr = int(tr.get("lyr", 1))
        w_mm = max(0.10, float(tr.get("w", 0.22)))
        pts = tr.get("pts") or []
        for k in range(0, len(pts) - 3, 2):
            x0, y0, x1, y1 = float(pts[k]), float(pts[k + 1]), float(pts[k + 2]), float(pts[k + 3])
            length = math.hypot(x1 - x0, y1 - y0)
            if length >= 0.4:
                segs.append({"net": net, "lyr": lyr, "w": w_mm, "seg": (x0, y0, x1, y1), "len": length})
    return segs


def analyze_pcb_crosstalk(
    pcb: dict[str, Any] | None,
    stackup_id: str = "JLC04161H-7628",
    data_rate_mbps: float = 480.0,
    v_swing_v: float = 3.3,
) -> dict[str, Any]:
    """
    Extracts adjacent same-layer track pairs from real PCB geometry and calculates
    saturated backward NEXT and forward FEXT crosstalk amplitudes against the active JLC stackup.
    """
    pcb_d = pcb or {}
    st = JLC_STACKUPS.get(stackup_id, JLC_STACKUPS["JLC04161H-7628"])
    h_mm = max(0.08, float(st.get("hDielectricMm", 0.2104)))
    er = float(st.get("er", 4.6))

    segs = _collect_segments(pcb_d)
    if len(segs) > 1200:
        segs.sort(key=lambda s: s["len"], reverse=True)
        segs = segs[:1200]

    pair_acc: dict[tuple[str, str], dict[str, float]] = {}

    # 2D spatial bucket index per PCB layer (4mm cells, +/- 4 cell search covers <=16mm)
    cell_mm = 4.0
    buckets: dict[tuple[int, int, int], list[int]] = {}
    for idx, s in enumerate(segs):
        x0, y0, x1, y1 = s["seg"]
        cx0 = int(math.floor(min(x0, x1) / cell_mm))
        cx1 = int(math.floor(max(x0, x1) / cell_mm))
        cy0 = int(math.floor(min(y0, y1) / cell_mm))
        cy1 = int(math.floor(max(y0, y1) / cell_mm))
        lyr = s["lyr"]
        for gx in range(cx0, cx1 + 1):
            for gy in range(cy0, cy1 + 1):
                buckets.setdefault((lyr, gx, gy), []).append(idx)

    tested_pairs: set[tuple[int, int]] = set()
    for i, s_a in enumerate(segs):
        x0, y0, x1, y1 = s_a["seg"]
        ax_min, ax_max = min(x0, x1) - 15.5, max(x0, x1) + 15.5
        ay_min, ay_max = min(y0, y1) - 15.5, max(y0, y1) + 15.5
        cx0 = int(math.floor(ax_min / cell_mm))
        cx1 = int(math.floor(ax_max / cell_mm))
        cy0 = int(math.floor(ay_min / cell_mm))
        cy1 = int(math.floor(ay_max / cell_mm))
        lyr = s_a["lyr"]
        net_a_u = s_a["net"].upper()
        cand_js: set[int] = set()
        for gx in range(cx0, cx1 + 1):
            for gy in range(cy0, cy1 + 1):
                for j in buckets.get((lyr, gx, gy), ()):
                    if j > i:
                        cand_js.add(j)

        for j in cand_js:
            if (i, j) in tested_pairs:
                continue
            tested_pairs.add((i, j))
            s_b = segs[j]
            if s_b["net"].upper() == net_a_u:
                continue
            bx0, by0, bx1, by1 = s_b["seg"]
            if max(bx0, bx1) < ax_min or min(bx0, bx1) > ax_max or max(by0, by1) < ay_min or min(by0, by1) > ay_max:
                continue
            dist = _seg_to_seg_dist(s_a["seg"], s_b["seg"])
            gap = max(0.08, dist - 0.5 * (s_a["w"] + s_b["w"]))
            if gap > 15.0:
                continue
            ov = _parallel_overlap_mm(s_a["seg"], s_b["seg"])
            eff_len = ov if ov >= 0.5 else (min(s_a["len"], s_b["len"]) * 0.35 if gap <= 6.0 else 0.0)
            if eff_len <= 0.0 and gap > 8.0:
                continue
            n1, n2 = sorted((s_a["net"], s_b["net"]))
            key = (n1, n2)
            cur = pair_acc.get(key)
            if cur is None:
                pair_acc[key] = {"minGapMm": gap, "coupledLenMm": max(0.5, eff_len), "layer": float(lyr)}
            else:
                cur["minGapMm"] = min(cur["minGapMm"], gap)
                cur["coupledLenMm"] += max(0.0, eff_len)

    t_rise_ps = max(80.0, min(2500.0, 0.22 * (1e6 / max(10.0, float(data_rate_mbps)))))
    tpd_ps_mm = 3.336 * math.sqrt(0.65 * er + 0.35)
    l_sat_mm = max(1.0, t_rise_ps / (2.0 * tpd_ps_mm))

    pairs_out: list[dict[str, Any]] = []
    for (n1, n2), info in pair_acc.items():
        gap_mm = round(float(info["minGapMm"]), 3)
        c_len_mm = round(min(180.0, float(info["coupledLenMm"])), 2)
        coupling_factor = 1.0 / (1.0 + (gap_mm / h_mm) ** 2)
        sat_frac = min(1.0, c_len_mm / l_sat_mm)

        next_pct = min(35.0, 0.25 * coupling_factor * sat_frac * 100.0)
        fext_pct = min(30.0, 0.14 * coupling_factor * (c_len_mm / (2.0 * l_sat_mm)) * 100.0)

        next_mv = round(float(v_swing_v) * 1000.0 * (next_pct / 100.0), 2)
        fext_mv = round(float(v_swing_v) * 1000.0 * (fext_pct / 100.0), 2)
        next_db = round(20.0 * math.log10(max(1e-4, next_pct / 100.0)), 1)
        fext_db = round(20.0 * math.log10(max(1e-4, fext_pct / 100.0)), 1)

        st_pair = "CRITICAL" if (next_pct >= 8.0 or fext_pct >= 8.0) else ("WARN" if (next_pct >= 4.0 or fext_pct >= 4.0) else "PASS")
        pairs_out.append({
            "aggressorNet": n1,
            "victimNet": n2,
            "layer": int(info["layer"]),
            "gapMm": gap_mm,
            "coupledLenMm": c_len_mm,
            "nextMv": next_mv,
            "nextDb": next_db,
            "fextMv": fext_mv,
            "fextDb": fext_db,
            "status": st_pair,
        })

    pairs_out.sort(key=lambda r: r["nextMv"], reverse=True)
    worst = pairs_out[0] if pairs_out else None
    worst_next_mv = float(worst["nextMv"]) if worst else 0.0
    worst_next_db = float(worst["nextDb"]) if worst else -80.0
    worst_fext_mv = float(worst["fextMv"]) if worst else 0.0
    worst_fext_db = float(worst["fextDb"]) if worst else -80.0
    overall_status = worst["status"] if worst else "PASS"

    rec = (
        f"最差耦合对 {worst['aggressorNet']} <-> {worst['victimNet']} (间距 {worst['gapMm']}mm, 平行 {worst['coupledLenMm']}mm): "
        f"NEXT={worst_next_mv}mV ({worst_next_db}dB), FEXT={worst_fext_mv}mV"
        if worst
        else "当前 PCB 同层邻近走线间距充裕 (>15mm)，无显著几何串扰"
    )
    if overall_status != "PASS" and worst:
        rec += f" — 建议遵守 3W 间距法则 (>= {round(3.0 * h_mm, 2)}mm) 或改用内层带状线参考面"

    return {
        "stackupId": st["id"],
        "hDielectricMm": round(h_mm, 4),
        "pairs": pairs_out[:12],
        "worstNextMv": worst_next_mv,
        "worstNextDb": worst_next_db,
        "worstFextMv": worst_fext_mv,
        "worstFextDb": worst_fext_db,
        "status": overall_status,
        "recommendation": rec,
    }
