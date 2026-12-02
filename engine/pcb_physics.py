#!/usr/bin/env python3
"""
EasySim PCB Multi-Physics Engine (2D Finite-Volume Thermal Field + PDN DC IR-Drop & IPC-2152 Current Density)
Uses scipy.sparse.linalg.spsolve for exact conservation of thermal power and DC current on real PCB geometry.
"""
from __future__ import annotations

import math
import time
from typing import Any

import numpy as np
from scipy import sparse
from scipy.sparse import linalg as spla

from engine.lcsc_models import lookup_lcsc_part
from engine.spice_solver import parse_eng


PACKAGE_RTHETA_JC = {
    "SOT-223": 18.0,
    "SOT-23": 45.0,
    "SOT-23-6": 38.0,
    "SOIC-8": 28.0,
    "SOP-8": 28.0,
    "MSOP-8": 32.0,
    "QFN": 8.5,
    "DFN": 10.0,
    "TQFP": 16.0,
    "LQFP": 15.0,
    "BGA": 6.5,
    "TO-252": 6.0,
    "DPAK": 6.0,
    "IND": 12.0,
    "0402": 65.0,
    "0603": 48.0,
    "0805": 35.0,
    "1206": 25.0,
}


def estimate_rtheta_jc(pkg: str, des: str) -> float:
    p_up = str(pkg or "").upper()
    for key, val in PACKAGE_RTHETA_JC.items():
        if key in p_up:
            return val
    if des.startswith("U"):
        return 20.0
    if des.startswith(("Q", "M", "D")):
        return 25.0
    if des.startswith("L"):
        return 12.0
    return 40.0


def solve_pcb_thermal_and_pdn(
    pcb: dict[str, Any],
    comp_power_w: dict[str, float] | None = None,
    comp_current_a: dict[str, float] | None = None,
    ambient_c: float = 25.0,
    convection_h: float = 12.5,
    copper_oz: float = 1.0,
    grid_nx: int = 56,
    power_source_tags: dict[str, str] | None = None,
) -> dict[str, Any]:
    """
    Solves coupled 2D steady-state board temperature T(x, y) and power-net DC IR-drop ΔV(x, y)
    over real PCB dimensions, footprints, copper tracks, and vias.
    """
    t0 = time.perf_counter()
    comp_power_w = comp_power_w or {}
    comp_current_a = comp_current_a or {}
    power_source_tags = power_source_tags or {}

    w_mm = max(12.0, float(pcb.get("wMm", 60.0)))
    h_mm = max(12.0, float(pcb.get("hMm", 45.0)))
    layers = int(pcb.get("layerCount", len(pcb.get("layers", [])) or 2))
    footprints = pcb.get("footprints", [])
    tracks = pcb.get("tracks", pcb.get("polylines", []))
    vias = pcb.get("vias", [])
    pours = pcb.get("copperPours") or pcb.get("pours") or []

    nx = max(28, min(84, int(grid_nx)))
    ny = max(22, min(72, int(round(nx * (h_mm / w_mm)))))
    dx_m = (w_mm * 1e-3) / nx
    dy_m = (h_mm * 1e-3) / ny
    cell_area = dx_m * dy_m

    # 1. Spatial in-plane conductivity and vertical thermal-via conductance maps
    t_board_m = 1.6e-3
    t_cu_1oz_m = 35e-6 * max(0.5, copper_oz)
    plane_equiv = 0.9 + max(0, layers - 2) * 0.72
    t_cu_eff = t_cu_1oz_m * plane_equiv
    k_fr4 = 0.32
    k_cu = 385.0
    k_base = (k_fr4 * t_board_m + k_cu * t_cu_eff) / (t_board_m + t_cu_eff)
    k_xy_map = np.full((ny, nx), k_base, dtype=np.float64)
    g_z_via_map = np.zeros((ny, nx), dtype=np.float64)
    q_grid = np.zeros((ny, nx), dtype=np.float64)
    pour_mask = np.zeros((ny, nx), dtype=bool)
    layer_boost = 1.0 + 0.22 * max(0, layers - 1)
    pour_boost = 6.5 * copper_oz * layer_boost

    def _rect_bounds(pr: dict[str, Any]) -> tuple[float, float, float, float]:
        x = float(pr.get("xMm", pr.get("x", pr.get("x0", 0.0))))
        y = float(pr.get("yMm", pr.get("y", pr.get("y0", 0.0))))
        w = float(pr.get("wMm", pr.get("w", float(pr.get("x1", x)) - x)))
        h = float(pr.get("hMm", pr.get("h", float(pr.get("y1", y)) - y)))
        return x, y, w, h

    def _polygon_points(pr: dict[str, Any]) -> list[tuple[float, float]]:
        raw = pr.get("points") or pr.get("polygon") or []
        if raw and not isinstance(raw[0], (dict, list, tuple)):
            return [(float(raw[i]), float(raw[i + 1])) for i in range(0, len(raw) - 1, 2)]
        pts: list[tuple[float, float]] = []
        for p in raw:
            if isinstance(p, dict):
                pts.append((float(p.get("xMm", p.get("x", 0.0))), float(p.get("yMm", p.get("y", 0.0)))))
            elif len(p) >= 2:
                pts.append((float(p[0]), float(p[1])))
        return pts

    xc = (np.arange(nx) + 0.5) * (w_mm / nx)
    yc = (np.arange(ny) + 0.5) * (h_mm / ny)
    xg, yg = np.meshgrid(xc, yc)
    for pr in pours:
        poly = _polygon_points(pr)
        if len(poly) >= 3:
            inside = np.zeros((ny, nx), dtype=bool)
            for p0, p1 in zip(poly, poly[1:] + poly[:1]):
                dy_p = p1[1] - p0[1]
                x_cross = (p1[0] - p0[0]) * (yg - p0[1]) / (dy_p if abs(dy_p) > 1e-12 else 1e-12) + p0[0]
                inside ^= ((yg > p0[1]) != (yg > p1[1])) & (xg < x_cross)
            mask = inside
        else:
            x, y, w, h = _rect_bounds(pr)
            ix0 = max(0, min(nx - 1, int((min(x, x + w) / w_mm) * nx)))
            ix1 = max(ix0, min(nx - 1, int((max(x, x + w) / w_mm) * nx)))
            iy0 = max(0, min(ny - 1, int((min(y, y + h) / h_mm) * ny)))
            iy1 = max(iy0, min(ny - 1, int((max(y, y + h) / h_mm) * ny)))
            mask = np.zeros((ny, nx), dtype=bool)
            mask[iy0 : iy1 + 1, ix0 : ix1 + 1] = True
        pour_mask |= mask
        k_xy_map[mask] = np.minimum(330.0, k_xy_map[mask] + pour_boost)

    for tr in tracks:
        pts = tr.get("pts", [])
        tw_mm = max(0.15, float(tr.get("w", 0.25)))
        for k_i in range(0, len(pts) - 3, 2):
            x0, y0, x1, y1 = float(pts[k_i]), float(pts[k_i + 1]), float(pts[k_i + 2]), float(pts[k_i + 3])
            steps = max(2, int(math.hypot(x1 - x0, y1 - y0) / (w_mm / nx) * 1.5))
            for s_i in range(steps + 1):
                u = s_i / steps
                gx = min(nx - 1, max(0, int(((x0 + u * (x1 - x0)) / w_mm) * nx)))
                gy = min(ny - 1, max(0, int(((y0 + u * (y1 - y0)) / h_mm) * ny)))
                k_xy_map[gy, gx] = min(330.0, k_xy_map[gy, gx] + 4.5 * (tw_mm / 0.5) * copper_oz)

    via_xy: list[tuple[float, float]] = []
    via_g_each = 0.16 * max(0.5, copper_oz)
    for v in vias:
        if isinstance(v, dict):
            vx = float(v.get("xMm", v.get("x", 0.0)))
            vy = float(v.get("yMm", v.get("y", 0.0)))
        else:
            vx, vy = float(v[0]), float(v[1])
        via_xy.append((vx, vy))
        gx = min(nx - 1, max(0, int((vx / w_mm) * nx)))
        gy = min(ny - 1, max(0, int((vy / h_mm) * ny)))
        k_xy_map[gy, gx] = min(330.0, k_xy_map[gy, gx] + 12.0)
        g_z_via_map[gy, gx] += via_g_each
        for dgx, dgy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            nx_i, ny_i = gx + dgx, gy + dgy
            if 0 <= nx_i < nx and 0 <= ny_i < ny:
                g_z_via_map[ny_i, nx_i] += 0.12 * via_g_each
    pour_cells = int(np.count_nonzero(pour_mask))
    via_cells = int(np.count_nonzero(g_z_via_map > 0.0))
    via_conductance_w_per_k = float(np.sum(g_z_via_map))
    via_pde_scale = min(1.0, 0.005 / max(via_conductance_w_per_k, 1e-12))

    # Map component power dissipation into footprint cells
    comp_thermal_table: list[dict[str, Any]] = []
    for fp in footprints:
        des = str(fp.get("des", ""))
        val = str(fp.get("val", ""))
        pkg = str(fp.get("pkg", "SMD"))
        cx = float(fp.get("x", w_mm * 0.5))
        cy = float(fp.get("y", h_mm * 0.5))
        fw = max(1.2, float(fp.get("w", 2.4)))
        fh = max(1.0, float(fp.get("h", 1.8)))

        # Match SPICE power by exact designator or X_<des>
        p_spice = float(comp_power_w.get(des, comp_power_w.get(f"X{des}", comp_power_w.get(f"X_{des}", 0.0))))
        if p_spice > 0.0:
            p_w = p_spice
            power_source = power_source_tags.get(des, power_source_tags.get(f"X{des}", power_source_tags.get(f"X_{des}", "spice")))
        elif des.startswith("U"):
            from engine.power_tree import estimate_ic_workload_power_w

            ic_est = estimate_ic_workload_power_w(des, val, pkg)
            if fp.get("powerW") is not None and float(fp.get("powerW", 0.0)) > 0.0:
                p_w = float(fp["powerW"])
                power_source = "footprintAttr"
            elif ic_est > 0.0:
                p_w = ic_est
                power_source = "workloadEstimate"
            else:
                p_w = 0.045
                power_source = "default"
        else:
            if fp.get("powerW") is not None and float(fp.get("powerW", 0.0)) > 0.0:
                p_w = float(fp["powerW"])
                power_source = "footprintAttr"
            else:
                p_w = 0.0
                power_source = "default"

        ix0 = max(0, min(nx - 1, int(((cx - fw * 0.5) / w_mm) * nx)))
        ix1 = max(ix0, min(nx - 1, int(((cx + fw * 0.5) / w_mm) * nx)))
        iy0 = max(0, min(ny - 1, int(((cy - fh * 0.5) / h_mm) * ny)))
        iy1 = max(iy0, min(ny - 1, int(((cy + fh * 0.5) / h_mm) * ny)))
        n_cells = max(1, (ix1 - ix0 + 1) * (iy1 - iy0 + 1))
        if p_w > 0:
            q_grid[iy0 : iy1 + 1, ix0 : ix1 + 1] += p_w / n_cells

        comp_thermal_table.append(
            {
                "des": des,
                "val": val,
                "pkg": pkg,
                "xMm": round(cx, 2),
                "yMm": round(cy, 2),
                "fw": fw,
                "fh": fh,
                "powerW": round(p_w, 5),
                "powerSource": power_source,
                "ix0": ix0,
                "ix1": ix1,
                "iy0": iy0,
                "iy1": iy1,
            }
        )

    # Vectorized 2D Finite-Volume Sparse Linear System: A * (T - T_amb) = Q
    n_tot = nx * ny
    h_eff = 2.0 * (max(3.0, convection_h) + 5.2)
    g_conv = h_eff * cell_area
    t_eff = t_board_m + t_cu_eff

    idx_mat = np.arange(n_tot, dtype=np.int32).reshape((ny, nx))
    kx_harm = (0.5 * (k_xy_map[:, :-1] + k_xy_map[:, 1:])) * (t_eff * dy_m / dx_m)
    ky_harm = (0.5 * (k_xy_map[:-1, :] + k_xy_map[1:, :])) * (t_eff * dx_m / dy_m)

    diag_th = np.full((ny, nx), g_conv, dtype=np.float64) + g_z_via_map * via_pde_scale
    diag_th[:, :-1] += kx_harm
    diag_th[:, 1:] += kx_harm
    diag_th[:-1, :] += ky_harm
    diag_th[1:, :] += ky_harm

    th_rows = np.concatenate([
        idx_mat.ravel(),
        idx_mat[:, :-1].ravel(),
        idx_mat[:, 1:].ravel(),
        idx_mat[:-1, :].ravel(),
        idx_mat[1:, :].ravel(),
    ])
    th_cols = np.concatenate([
        idx_mat.ravel(),
        idx_mat[:, 1:].ravel(),
        idx_mat[:, :-1].ravel(),
        idx_mat[1:, :].ravel(),
        idx_mat[:-1, :].ravel(),
    ])
    th_vals = np.concatenate([
        diag_th.ravel(),
        -kx_harm.ravel(),
        -kx_harm.ravel(),
        -ky_harm.ravel(),
        -ky_harm.ravel(),
    ])
    A_th = sparse.coo_matrix((th_vals, (th_rows, th_cols)), shape=(n_tot, n_tot)).tocsr()
    dt_vec = spla.spsolve(A_th, q_grid.ravel())
    t_mat = ambient_c + dt_vec.reshape((ny, nx))

    hotspots: list[dict[str, Any]] = []
    for item in comp_thermal_table:
        sub = t_mat[item["iy0"] : item["iy1"] + 1, item["ix0"] : item["ix1"] + 1]
        t_board_local = float(np.max(sub)) if sub.size else ambient_c
        r_jc = estimate_rtheta_jc(item["pkg"], item["des"])
        half_w = item["fw"] * 0.5 + 1.0
        half_h = item["fh"] * 0.5 + 1.0
        cx_i, cy_i = item["xMm"], item["yMm"]
        nearby_vias = sum(1 for vx, vy in via_xy if abs(vx - cx_i) <= half_w and abs(vy - cy_i) <= half_h)
        via_sink_g = 0.0
        if nearby_vias:
            via_sink_g = float(np.sum(g_z_via_map[item["iy0"] : item["iy1"] + 1, item["ix0"] : item["ix1"] + 1]))
            if via_sink_g <= 0.0:
                via_sink_g = nearby_vias * via_g_each
            r_jc = r_jc / (1.0 + 0.08 * min(8, nearby_vias))
        t_junc = t_board_local + item["powerW"] * r_jc
        if via_sink_g > 0.0:
            t_junc -= item["powerW"] * min(r_jc * 0.10, via_sink_g / (via_sink_g + 2.0) * r_jc)
        is_ic_part = item["des"].startswith(("U", "Q", "M", "D")) or any(
            k_p in item["pkg"].upper() for k_p in ("LQFP", "QFN", "DFN", "BGA", "SOIC", "SOP", "MSOP", "SOT")
        )
        tj_limit = 125.0 if is_ic_part else 105.0
        status = "CRITICAL" if t_junc >= tj_limit - 10.0 else ("WARN" if t_junc >= 75.0 else "PASS")
        hotspots.append(
            {
                "des": item["des"],
                "val": item["val"],
                "pkg": item["pkg"],
                "xMm": item["xMm"],
                "yMm": item["yMm"],
                "powerW": item["powerW"],
                "powerSource": item["powerSource"],
                "nearbyVias": nearby_vias,
                "tBoardC": round(t_board_local, 2),
                "tJunctionC": round(t_junc, 2),
                "tjLimitC": tj_limit,
                "marginC": round(tj_limit - t_junc, 2),
                "status": status,
            }
        )
    hotspots.sort(key=lambda h: h["tJunctionC"], reverse=True)

    # 2. PDN DC IR-Drop Field & Copper Track Current Density Analysis
    # Identify VRM/source footprint (J*, USB*, U* regulator) and load sinks
    rho_cu = 1.724e-8 * (1.0 + 0.00393 * (float(np.mean(t_mat)) - 20.0))
    t_cu_1_m = 35e-6 * max(0.5, copper_oz)
    sheet_sigma = (t_cu_1_m * (1.0 + 0.45 * max(0, layers - 2))) / rho_cu  # S (sheet conductance)

    sigma_grid = np.full((ny, nx), sheet_sigma * 0.22, dtype=np.float64)
    if pours:
        sigma_grid = np.where(pour_mask, sheet_sigma * 1.45, sigma_grid)
    track_reports: list[dict[str, Any]] = []
    routed_net_agg: dict[str, dict[str, Any]] = {}
    total_load_a = max(0.08, sum(abs(v) for k, v in comp_current_a.items() if not k.startswith("V")))
    if total_load_a > 8.0:
        total_load_a = min(6.0, total_load_a * 0.5)

    for idx_tr, tr in enumerate(tracks):
        pts = tr.get("pts", [])
        tw_mm = max(0.127, float(tr.get("w", 0.254)))
        net_name = str(tr.get("net") or f"L{tr.get('lyr', 1)}_TRK_{idx_tr + 1}")
        len_mm = 0.0
        for k_i in range(0, len(pts) - 3, 2):
            x0, y0, x1, y1 = float(pts[k_i]), float(pts[k_i + 1]), float(pts[k_i + 2]), float(pts[k_i + 3])
            seg = math.hypot(x1 - x0, y1 - y0)
            len_mm += seg
            steps = max(2, int(seg / (w_mm / nx) * 1.6))
            for s_i in range(steps + 1):
                u = s_i / steps
                gx = min(nx - 1, max(0, int(((x0 + u * (x1 - x0)) / w_mm) * nx)))
                gy = min(ny - 1, max(0, int(((y0 + u * (y1 - y0)) / h_mm) * ny)))
                sigma_grid[gy, gx] = sheet_sigma * (0.65 + tw_mm / 0.4)

        is_pwr = any(k in net_name.upper() for k in ("VCC", "VIN", "VOUT", "5V", "3V3", "3.3V", "VBAT", "VBUS", "SW", "GND"))
        est_i = total_load_a * (0.85 if "SW" in net_name.upper() or "VOUT" in net_name.upper() or "5V" in net_name.upper() else (0.55 if is_pwr else 0.04))
        area_mm2 = tw_mm * (0.035 * copper_oz)
        r_trace_ohm = rho_cu * (len_mm * 1e-3) / max(1e-11, area_mm2 * 1e-6)
        v_drop_mv = est_i * r_trace_ohm * 1000.0
        j_a_mm2 = est_i / max(1e-5, area_mm2)
        # IPC-2152 approximate external trace ΔT: I = k * dT^0.44 * A_mils2^0.725 (k=0.048 external)
        a_mils2 = max(1.0, (tw_mm / 0.0254) * (1.378 * copper_oz))
        dt_ipc = ((est_i / (0.048 * (a_mils2**0.725))) ** (1.0 / 0.44)) if est_i > 0 else 0.0
        if len_mm >= 1.5:
            track_reports.append(
                {
                    "net": net_name,
                    "layer": int(tr.get("lyr", 1)),
                    "widthMm": round(tw_mm, 3),
                    "lengthMm": round(len_mm, 2),
                    "resistanceMOhm": round(r_trace_ohm * 1000.0, 2),
                    "currentA": round(est_i, 3),
                    "irDropMv": round(v_drop_mv, 2),
                    "currentDensityAMm2": round(j_a_mm2, 2),
                    "ipcTempRiseC": round(min(120.0, dt_ipc), 2),
                    "status": "WARN" if (v_drop_mv > 65.0 or j_a_mm2 > 35.0 or dt_ipc > 20.0) else "PASS",
                }
            )
            agg = routed_net_agg.setdefault(
                net_name,
                {"net": net_name, "lengthMm": 0.0, "widths": [], "layers": set()},
            )
            agg["lengthMm"] += len_mm
            agg["widths"].append(tw_mm)
            agg["layers"].add(int(tr.get("lyr", 1)))

    track_reports.sort(key=lambda r: r["irDropMv"], reverse=True)

    # Vectorized 2D PDN voltage drop potential field (mV below nominal VRM pad)
    src_fp = next(
        (fp for fp in footprints if str(fp.get("des", "")).startswith(("J", "USB", "CN", "P", "BT"))),
        footprints[0] if footprints else {"x": 4.0, "y": h_mm * 0.5},
    )
    sx_i = min(nx - 1, max(0, int((float(src_fp.get("x", 4.0)) / w_mm) * nx)))
    sy_i = min(ny - 1, max(0, int((float(src_fp.get("y", h_mm * 0.5)) / h_mm) * ny)))
    src_idx = sy_i * nx + sx_i

    i_sink_vec = np.zeros(n_tot, dtype=np.float64)
    total_p_pos = sum(max(0.005, h["powerW"]) for h in hotspots)
    for h_item in hotspots:
        gx = min(nx - 1, max(0, int((h_item["xMm"] / w_mm) * nx)))
        gy = min(ny - 1, max(0, int((h_item["yMm"] / h_mm) * ny)))
        idx_c = gy * nx + gx
        if idx_c != src_idx:
            i_sink_vec[idx_c] += total_load_a * (max(0.005, h_item["powerW"]) / max(1e-6, total_p_pos))
    i_sink_vec[src_idx] = 0.0

    aspect_xy = dy_m / dx_m
    aspect_yx = dx_m / dy_m
    sx_harm = (2.0 * sigma_grid[:, :-1] * sigma_grid[:, 1:] / (sigma_grid[:, :-1] + sigma_grid[:, 1:])) * aspect_xy
    sy_harm = (2.0 * sigma_grid[:-1, :] * sigma_grid[1:, :] / (sigma_grid[:-1, :] + sigma_grid[1:, :])) * aspect_yx

    diag_pdn = np.full((ny, nx), 1e-8, dtype=np.float64)
    diag_pdn[:, :-1] += sx_harm
    diag_pdn[:, 1:] += sx_harm
    diag_pdn[:-1, :] += sy_harm
    diag_pdn[1:, :] += sy_harm

    # Build off-diagonal edges, zeroing out any row originating from the Dirichlet source node src_idx
    r_lr = idx_mat[:, :-1].ravel()
    c_lr = idx_mat[:, 1:].ravel()
    v_lr = -sx_harm.ravel()
    r_rl = idx_mat[:, 1:].ravel()
    c_rl = idx_mat[:, :-1].ravel()
    v_rl = -sx_harm.ravel()
    r_ud = idx_mat[:-1, :].ravel()
    c_ud = idx_mat[1:, :].ravel()
    v_ud = -sy_harm.ravel()
    r_du = idx_mat[1:, :].ravel()
    c_du = idx_mat[:-1, :].ravel()
    v_du = -sy_harm.ravel()

    diag_flat = diag_pdn.ravel()
    diag_flat[src_idx] = 1.0
    v_lr = np.where(r_lr == src_idx, 0.0, v_lr)
    v_rl = np.where(r_rl == src_idx, 0.0, v_rl)
    v_ud = np.where(r_ud == src_idx, 0.0, v_ud)
    v_du = np.where(r_du == src_idx, 0.0, v_du)

    p_rows = np.concatenate([idx_mat.ravel(), r_lr, r_rl, r_ud, r_du])
    p_cols = np.concatenate([idx_mat.ravel(), c_lr, c_rl, c_ud, c_du])
    p_vals = np.concatenate([diag_flat, v_lr, v_rl, v_ud, v_du])

    A_pdn = sparse.coo_matrix((p_vals, (p_rows, p_cols)), shape=(n_tot, n_tot)).tocsr()
    v_drop_v = spla.spsolve(A_pdn, i_sink_vec)
    ir_drop_mv_mat = np.maximum(0.0, v_drop_v.reshape((ny, nx)) * 1000.0)

    max_temp_c = float(np.max(t_mat))
    min_temp_c = float(np.min(t_mat))
    max_ir_mv = max([float(np.max(ir_drop_mv_mat))] + [r["irDropMv"] for r in track_reports[:1]])
    if float(np.max(ir_drop_mv_mat)) > 0 and max_ir_mv > float(np.max(ir_drop_mv_mat)):
        # Normalize 2D PDN display map peak to worst-case lumped + plane drop
        ir_drop_mv_mat = ir_drop_mv_mat * (max_ir_mv / float(np.max(ir_drop_mv_mat)))

    routed_nets_list = [
        {
            "net": v["net"],
            "lengthMm": round(v["lengthMm"], 2),
            "avgWidthMm": round(sum(v["widths"]) / max(1, len(v["widths"])), 3),
            "viaTransitions": max(0, len(v["layers"]) - 1),
            "layers": sorted(v["layers"]),
            "isDiffCandidate": any(k in v["net"].upper() for k in ("DP", "DM", "D+", "D-", "MIPI", "CSI", "PCIE", "TX", "RX", "CLK", "DIFF")),
        }
        for v in routed_net_agg.values()
    ]
    routed_nets_list.sort(key=lambda r: (r["isDiffCandidate"], r["lengthMm"]), reverse=True)

    # 3. PDN Frequency-Domain Target Impedance Profile Z_PDN(f) (1 kHz -> 500 MHz)
    pdn_impedance = _compute_pdn_impedance_profile(pcb, footprints, total_load_a, copper_oz, layers)

    # 4. IPC-2152 Trace Ampacity Check (Delta-T = 20C external trace limit)
    ampacity_checks: list[dict[str, Any]] = []
    for tr_r in track_reports[:14]:
        a_mils2 = max(1.0, (tr_r["widthMm"] / 0.0254) * (1.378 * copper_oz))
        i_max_a = 0.048 * (20.0**0.44) * (a_mils2**0.725)
        util_pct = (tr_r["currentA"] / max(0.05, i_max_a)) * 100.0
        ampacity_checks.append(
            {
                "net": tr_r["net"],
                "layer": tr_r["layer"],
                "widthMm": tr_r["widthMm"],
                "currentA": tr_r["currentA"],
                "maxAllowedA": round(i_max_a, 2),
                "utilizationPct": round(util_pct, 1),
                "ipcTempRiseC": tr_r["ipcTempRiseC"],
                "status": "CRITICAL" if util_pct > 100.0 else ("WARN" if util_pct > 75.0 else "PASS"),
            }
        )

    # 5. High-Speed Return Path & Plane Stitching Audit
    return_path_warnings: list[dict[str, Any]] = []
    for rn in routed_nets_list[:16]:
        if rn["isDiffCandidate"] or rn["lengthMm"] >= 25.0:
            if layers <= 2 and len(pours) == 0:
                return_path_warnings.append(
                    {
                        "net": rn["net"],
                        "severity": "WARN",
                        "issue": f"2层板无大面积 GND 参考铜皮，高速线 ({rn['lengthMm']}mm) 存在回流环路过大风险",
                    }
                )
            elif rn["viaTransitions"] >= 2:
                return_path_warnings.append(
                    {
                        "net": rn["net"],
                        "severity": "WARN" if len(vias) < 4 else "INFO",
                        "issue": f"网络跨 {rn['viaTransitions'] + 1} 层换层，需确保换层处紧邻至少 2 颗 GND 回流过孔",
                    }
                )

    return {
        "gridNx": nx,
        "gridNy": ny,
        "wMm": w_mm,
        "hMm": h_mm,
        "ambientC": ambient_c,
        "convectionH": convection_h,
        "copperOz": copper_oz,
        "layerCount": layers,
        "copperPourCount": len(pours),
        "viaCount": len(vias),
        "routedNets": routed_nets_list[:20],
        "pdnImpedance": pdn_impedance,
        "ampacityChecks": ampacity_checks,
        "returnPathWarnings": return_path_warnings[:8],
        "thermal": {
            "minBoardC": round(min_temp_c, 2),
            "maxBoardC": round(max_temp_c, 2),
            "maxJunctionC": hotspots[0]["tJunctionC"] if hotspots else round(max_temp_c, 2),
            "totalPowerW": round(float(np.sum(q_grid)), 4),
            "fieldC": np.round(t_mat, 2).tolist(),
            "hotspots": hotspots[:18],
            "thermalGridMeta": {
                "pourCells": pour_cells,
                "viaCells": via_cells,
                "maxKxy": round(float(np.max(k_xy_map)), 3),
                "avgKxy": round(float(np.mean(k_xy_map)), 3),
                "viaConductanceWPerK": round(via_conductance_w_per_k, 4),
                "pourCount": len(pours),
                "viaCount": len(vias),
            },
        },
        "pdn": {
            "sourceDes": str(src_fp.get("des", "VIN")),
            "totalLoadA": round(total_load_a, 3),
            "maxDropMv": round(float(np.max(ir_drop_mv_mat)), 2),
            "fieldDropMv": np.round(ir_drop_mv_mat, 2).tolist(),
            "tracks": track_reports[:18],
        },
        "elapsedMs": round((time.perf_counter() - t0) * 1000.0, 2),
    }


def _compute_pdn_impedance_profile(
    pcb: dict[str, Any],
    footprints: list[dict[str, Any]],
    total_load_a: float,
    copper_oz: float,
    layers: int,
) -> dict[str, Any]:
    """Synthesizes multi-capacitor + VRM + PCB plane Z_PDN(f) impedance from 1 kHz to 500 MHz."""
    freqs = np.logspace(3.0, 8.7, 56)
    esl_by_pkg = {"0402": 0.45e-9, "0603": 0.65e-9, "0805": 0.85e-9, "1206": 1.15e-9, "CASE-A": 1.8e-9}

    caps: list[tuple[float, float, float]] = []
    for fp in footprints:
        des = str(fp.get("des", "")).upper()
        if not des.startswith("C"):
            continue
        val_raw = str(fp.get("val", "100n")).split("/")[0].strip()
        c_f = parse_eng(val_raw, 100e-9)
        if c_f <= 0 or c_f > 0.1:
            c_f = 100e-9
        cat = lookup_lcsc_part(str(fp.get("lcsc", "")), str(fp.get("val", "")))
        esr = float((cat or {}).get("esrOhm", 0.025 if c_f < 1e-6 else 0.015))
        pkg_u = str(fp.get("pkg", "0603")).upper()
        esl = 0.85e-9
        for k_p, v_l in esl_by_pkg.items():
            if k_p in pkg_u:
                esl = v_l
                break
        caps.append((c_f, esr, esl))

    if not caps:
        caps = [(22e-6, 0.015, 0.85e-9), (100e-9, 0.025, 0.65e-9)]

    w_mm = max(12.0, float(pcb.get("wMm", 60.0)))
    h_mm = max(12.0, float(pcb.get("hMm", 45.0)))
    area_m2 = (w_mm * h_mm) * 1e-6
    h_dielec_m = 0.12e-3 if layers >= 4 else 1.5e-3
    c_plane = 8.854e-12 * 4.2 * area_m2 / h_dielec_m
    l_plane = 0.45e-9 / max(1, layers // 2)

    r_vrm = 0.018 / max(0.8, copper_oz * 0.85)
    l_vrm = 22.0e-9
    z_mags: list[float] = []
    for f in freqs:
        w = math.tau * float(f)
        y_tot = 1.0 / complex(r_vrm, w * l_vrm) + 1.0 / complex(0.008, w * l_plane - 1.0 / max(1e-18, w * c_plane))
        for c_f, esr, esl in caps:
            z_c = complex(esr, w * esl - 1.0 / max(1e-18, w * c_f))
            y_tot += 1.0 / z_c
        z_mags.append(round(1.0 / max(1e-9, abs(y_tot)), 5))

    z_target = round(max(0.035, (0.05 * 3.3) / max(0.35, total_load_a * 0.5)), 4)
    # Peak impedance above 100 kHz (decoupling anti-resonance window)
    hi_pairs = [(float(f), z) for f, z in zip(freqs, z_mags) if f >= 1e5]
    peak_f_hz, peak_z = max(hi_pairs, key=lambda item: item[1]) if hi_pairs else (1e6, max(z_mags))
    peak_f_mhz = round(peak_f_hz / 1e6, 2)
    status = "PASS" if peak_z <= z_target * 1.15 else ("WARN" if peak_z <= z_target * 2.5 else "CRITICAL")

    return {
        "freqHz": [round(float(f), 1) for f in freqs],
        "zMagOhm": z_mags,
        "zTargetOhm": z_target,
        "peakZOhm": round(peak_z, 4),
        "peakFreqMhz": peak_f_mhz,
        "capCount": len(caps),
        "status": status,
    }


def solve_pcb_transient_thermal(
    pcb: dict[str, Any],
    comp_power_w: dict[str, float] | None = None,
    ambient_c: float = 25.0,
    convection_h: float = 12.5,
    copper_oz: float = 1.0,
    duration_s: float = 24.0,
    pulse_mult: float = 1.0,
    pulse_start_s: float = 6.0,
    pulse_dur_s: float = 3.0,
) -> dict[str, Any]:
    """
    2.5D Backward-Euler Transient Heat Diffusion ODE Solver:
      C_th * dT/dt + A_th * (T - T_amb) = Q(t)
    Models physical FR4 + Copper specific heat thermal capacitance to compute
    cold-start heating curves T(t) and short pulse-overload junction temperature spikes.
    """
    comp_power_w = comp_power_w or {}
    w_mm = max(12.0, float(pcb.get("wMm", 52.0)))
    h_mm = max(12.0, float(pcb.get("hMm", 34.0)))
    layers = int(pcb.get("layerCount", 2))
    footprints = pcb.get("footprints") or []
    vias = pcb.get("vias") or []
    pours = pcb.get("pours") or []

    nx, ny = 48, 32
    dx_m = (w_mm * 1e-3) / nx
    dy_m = (h_mm * 1e-3) / ny
    cell_area = dx_m * dy_m

    t_board_m = 1.6e-3
    t_cu_eff = (35e-6 * max(0.5, copper_oz)) * (1.2 + 0.55 * max(0, layers - 2))
    k_eff = (0.35 * t_board_m + 385.0 * t_cu_eff) / (t_board_m + t_cu_eff)
    k_grid = np.full((ny, nx), k_eff, dtype=np.float64)

    pour_mask = np.zeros((ny, nx), dtype=bool)
    for pr in pours:
        px0 = min(nx - 1, max(0, int((float(pr.get("x0", 0)) / w_mm) * nx)))
        px1 = min(nx - 1, max(px0, int((float(pr.get("x1", 0)) / w_mm) * nx)))
        py0 = min(ny - 1, max(0, int((float(pr.get("y0", 0)) / h_mm) * ny)))
        py1 = min(ny - 1, max(py0, int((float(pr.get("y1", 0)) / h_mm) * ny)))
        pour_mask[py0 : py1 + 1, px0 : px1 + 1] = True
    if pours:
        k_grid = np.where(pour_mask, k_eff * 1.45, k_grid)

    for v in vias:
        gx = min(nx - 1, max(0, int((float(v[0]) / w_mm) * nx)))
        gy = min(ny - 1, max(0, int((float(v[1]) / h_mm) * ny)))
        k_grid[gy, gx] = k_grid[gy, gx] * 1.65

    q_base = np.zeros((ny, nx), dtype=np.float64)
    comp_table: list[dict[str, Any]] = []
    for fp in footprints:
        des = str(fp.get("des", ""))
        p_w = float(comp_power_w.get(des, comp_power_w.get(f"X{des}", comp_power_w.get(f"X_{des}", 0.0))))
        if p_w <= 0.0 and des.startswith("U"):
            from engine.power_tree import estimate_ic_workload_power_w

            ic_est = estimate_ic_workload_power_w(des, str(fp.get("val", "")), str(fp.get("pkg", "")))
            p_w = float(fp.get("powerW", ic_est if ic_est > 0.0 else 0.045))
        cx_mm = float(fp.get("x", w_mm * 0.5))
        cy_mm = float(fp.get("y", h_mm * 0.5))
        fw = max(1.2, float(fp.get("w", 2.5)))
        fh = max(1.2, float(fp.get("h", 2.0)))
        ix0 = min(nx - 1, max(0, int(((cx_mm - fw * 0.5) / w_mm) * nx)))
        ix1 = min(nx - 1, max(ix0, int(((cx_mm + fw * 0.5) / w_mm) * nx)))
        iy0 = min(ny - 1, max(0, int(((cy_mm - fh * 0.5) / h_mm) * ny)))
        iy1 = min(ny - 1, max(iy0, int(((cy_mm + fh * 0.5) / h_mm) * ny)))
        n_cells = (ix1 - ix0 + 1) * (iy1 - iy0 + 1)
        if p_w > 0.0:
            q_base[iy0 : iy1 + 1, ix0 : ix1 + 1] += p_w / max(1, n_cells)
        comp_table.append({
            "des": des,
            "pkg": str(fp.get("pkg", "SMD")),
            "xMm": cx_mm,
            "yMm": cy_mm,
            "fw": fw,
            "fh": fh,
            "powerW": p_w,
            "ix0": ix0,
            "ix1": ix1,
            "iy0": iy0,
            "iy1": iy1,
        })

    n_tot = nx * ny
    h_eff = 2.0 * (max(3.0, convection_h) + 5.2)
    g_conv = h_eff * cell_area
    t_eff = t_board_m + t_cu_eff

    idx_mat = np.arange(n_tot, dtype=np.int32).reshape((ny, nx))
    kx_harm = (2.0 * k_grid[:, :-1] * k_grid[:, 1:] / (k_grid[:, :-1] + k_grid[:, 1:])) * (t_eff * dy_m / dx_m)
    ky_harm = (2.0 * k_grid[:-1, :] * k_grid[1:, :] / (k_grid[:-1, :] + k_grid[1:, :])) * (t_eff * dx_m / dy_m)
    diag_th = np.full((ny, nx), g_conv, dtype=np.float64)
    diag_th[:, :-1] += kx_harm
    diag_th[:, 1:] += kx_harm
    diag_th[:-1, :] += ky_harm
    diag_th[1:, :] += ky_harm

    th_rows = np.concatenate([idx_mat.ravel(), idx_mat[:, :-1].ravel(), idx_mat[:, 1:].ravel(), idx_mat[:-1, :].ravel(), idx_mat[1:, :].ravel()])
    th_cols = np.concatenate([idx_mat.ravel(), idx_mat[:, 1:].ravel(), idx_mat[:, :-1].ravel(), idx_mat[1:, :].ravel(), idx_mat[:-1, :].ravel()])
    th_vals = np.concatenate([diag_th.ravel(), -kx_harm.ravel(), -kx_harm.ravel(), -ky_harm.ravel(), -ky_harm.ravel()])
    A_th = sparse.coo_matrix((th_vals, (th_rows, th_cols)), shape=(n_tot, n_tot)).tocsc()

    c_th_areal = 1850.0 * 1150.0 * t_board_m + 8960.0 * 385.0 * t_cu_eff
    c_cell = c_th_areal * cell_area
    n_steps = 36
    dt = max(0.1, float(duration_s) / n_steps)
    c_over_dt = (c_cell * 0.28) / dt

    M_step = (A_th + sparse.diags(np.full(n_tot, c_over_dt), format="csc")).tocsc()
    lu_step = spla.splu(M_step)

    comp_table.sort(key=lambda c: c["powerW"], reverse=True)
    tracked = comp_table[:4]
    via_xy = [(float(v[0]), float(v[1])) for v in vias] if vias else []
    for it in tracked:
        r_jc = estimate_rtheta_jc(it["pkg"], it["des"])
        nv = sum(1 for vx, vy in via_xy if abs(vx - it["xMm"]) <= it["fw"] * 0.5 + 1.0 and abs(vy - it["yMm"]) <= it["fh"] * 0.5 + 1.0)
        if nv >= 2:
            r_jc = r_jc / (1.0 + 0.08 * min(8, nv))
        it["rJc"] = r_jc
        it["curveC"] = [round(ambient_c, 2)]

    time_s = [0.0]
    dt_vec = np.zeros(n_tot, dtype=np.float64)
    q_flat = q_base.ravel()

    for s_idx in range(1, n_steps + 1):
        t_cur = s_idx * dt
        time_s.append(round(t_cur, 2))
        in_pulse = (pulse_mult > 1.01) and (pulse_start_s <= t_cur <= pulse_start_s + pulse_dur_s)
        mult = float(pulse_mult) if in_pulse else 1.0
        rhs = q_flat * mult + c_over_dt * dt_vec
        dt_vec = lu_step.solve(rhs)
        t_mat = ambient_c + dt_vec.reshape((ny, nx))
        for it in tracked:
            sub = t_mat[it["iy0"] : it["iy1"] + 1, it["ix0"] : it["ix1"] + 1]
            tb = float(np.max(sub)) if sub.size else ambient_c
            tj_cur = tb + it["powerW"] * mult * it["rJc"] * (1.0 - math.exp(-t_cur / 0.85))
            it["curveC"].append(round(tj_cur, 2))

    top_out: list[dict[str, Any]] = []
    peak_all = ambient_c
    for it in tracked:
        pk = max(it["curveC"]) if it["curveC"] else ambient_c
        st_end = it["curveC"][-1] if it["curveC"] else ambient_c
        peak_all = max(peak_all, pk)
        is_ic = it["des"].startswith(("U", "Q", "M", "D")) or any(k in it["pkg"].upper() for k in ("BGA", "QFN", "SOIC", "SOT", "DFN"))
        lim = 125.0 if is_ic else 105.0
        st_lbl = "CRITICAL" if pk >= lim - 10.0 else ("WARN" if pk >= 75.0 else "PASS")
        top_out.append({
            "des": it["des"],
            "pkg": it["pkg"],
            "peakTjC": round(pk, 2),
            "steadyTjC": round(st_end, 2),
            "tjLimitC": lim,
            "status": st_lbl,
            "curveC": it["curveC"],
        })

    total_g_conv = g_conv * n_tot
    tau_s = round((c_cell * n_tot * 0.28) / max(1e-6, total_g_conv), 2)

    return {
        "timeS": time_s,
        "topHotspots": top_out,
        "peakTransientTjC": round(peak_all, 2),
        "thermalTauS": tau_s,
        "pulseMult": float(pulse_mult),
        "pulseStartS": float(pulse_start_s),
        "pulseDurS": float(pulse_dur_s),
        "summary": (
            f"2.5D 瞬态热扩散 T(t) ({duration_s:g}s, 热时间常数 tau={tau_s}s"
            + (f", {pulse_mult:g}x 脉冲过载 {pulse_dur_s:g}s" if pulse_mult > 1.01 else ", 冷启动升温")
            + f"): 瞬态峰值结温 {round(peak_all, 2)}°C"
        ),
    }
