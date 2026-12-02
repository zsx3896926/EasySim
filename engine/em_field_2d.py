#!/usr/bin/env python3
"""
EasySim 2D Quasi-Static Cross-Sectional Electromagnetic Field Solver.
Solves div(eps(x, y) * grad(phi)) = 0 via sparse Finite-Volume Laplace discretization
and computes exact discrete Gauss flux capacitance C, vacuum inductance L,
effective permittivity, Odd/Even differential impedance, and E(x, y) field map.
"""
from __future__ import annotations

import math
import time
from typing import Any

import numpy as np
from scipy import sparse
from scipy.sparse import linalg as spla

from engine.jlc_si import JLC_STACKUPS

EPS0 = 8.854187817e-12
MU0 = 4.0e-7 * math.pi


def _solve_laplace_capacitance(
    eps_grid: np.ndarray,
    dx_m: float,
    dy_m: float,
    cond_masks: list[tuple[np.ndarray, float]],
) -> tuple[float, np.ndarray]:
    """Solves div(eps * grad(phi)) = 0 and returns discrete Gauss charge sum on positive conductor [F/m] + phi."""
    ny, nx = eps_grid.shape
    n_tot = ny * nx
    idx_mat = np.arange(n_tot, dtype=np.int32).reshape((ny, nx))

    dirichlet_mask = np.zeros((ny, nx), dtype=bool)
    dirichlet_val = np.zeros((ny, nx), dtype=np.float64)
    # Outer enclosure ground walls (y=0 GND plane, top/left/right shielding box)
    dirichlet_mask[0, :] = True
    dirichlet_mask[-1, :] = True
    dirichlet_mask[:, 0] = True
    dirichlet_mask[:, -1] = True

    pos_mask = np.zeros((ny, nx), dtype=bool)
    for m_cond, v_cond in cond_masks:
        dirichlet_mask |= m_cond
        dirichlet_val[m_cond] = float(v_cond)
        if v_cond > 0:
            pos_mask |= m_cond

    # Harmonic-mean permittivity weights on interior edges
    kx = (2.0 * eps_grid[:, :-1] * eps_grid[:, 1:] / np.maximum(1e-6, eps_grid[:, :-1] + eps_grid[:, 1:])) * (dy_m / dx_m)
    ky = (2.0 * eps_grid[:-1, :] * eps_grid[1:, :] / np.maximum(1e-6, eps_grid[:-1, :] + eps_grid[1:, :])) * (dx_m / dy_m)

    free = ~dirichlet_mask
    # Zero out couplings leaving Dirichlet rows (we replace them cleanly with 1 on diagonal)
    rows: list[np.ndarray] = [idx_mat[dirichlet_mask], idx_mat[free]]
    cols: list[np.ndarray] = [idx_mat[dirichlet_mask], idx_mat[free]]

    diag_free = np.zeros((ny, nx), dtype=np.float64)
    diag_free[:, :-1] += kx
    diag_free[:, 1:] += kx
    diag_free[:-1, :] += ky
    diag_free[1:, :] += ky
    vals: list[np.ndarray] = [np.ones(int(np.sum(dirichlet_mask)), dtype=np.float64), diag_free[free]]

    # East edges (from free (j, i) to (j, i+1))
    m_e = free[:, :-1]
    rows.append(idx_mat[:, :-1][m_e])
    cols.append(idx_mat[:, 1:][m_e])
    vals.append(-kx[m_e])

    # West edges (from free (j, i+1) to (j, i))
    m_w = free[:, 1:]
    rows.append(idx_mat[:, 1:][m_w])
    cols.append(idx_mat[:, :-1][m_w])
    vals.append(-kx[m_w])

    # North edges (from free (j, i) to (j+1, i))
    m_n = free[:-1, :]
    rows.append(idx_mat[:-1, :][m_n])
    cols.append(idx_mat[1:, :][m_n])
    vals.append(-ky[m_n])

    # South edges (from free (j+1, i) to (j, i))
    m_s = free[1:, :]
    rows.append(idx_mat[1:, :][m_s])
    cols.append(idx_mat[:-1, :][m_s])
    vals.append(-ky[m_s])

    A = sparse.coo_matrix(
        (np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))),
        shape=(n_tot, n_tot),
    ).tocsr()
    rhs = np.where(dirichlet_mask, dirichlet_val, 0.0).ravel()
    phi = spla.spsolve(A, rhs).reshape((ny, nx))

    # Discrete Gauss surface flux leaving positive conductor boundary -> Q/V [F/m]
    q_norm = 0.0
    # East/West across positive conductor faces
    pos_e = pos_mask[:, :-1] & (~pos_mask[:, 1:])
    pos_w = pos_mask[:, 1:] & (~pos_mask[:, :-1])
    pos_n = pos_mask[:-1, :] & (~pos_mask[1:, :])
    pos_s = pos_mask[1:, :] & (~pos_mask[:-1, :])

    q_norm += float(np.sum(kx[pos_e] * (phi[:, :-1][pos_e] - phi[:, 1:][pos_e])))
    q_norm += float(np.sum(kx[pos_w] * (phi[:, 1:][pos_w] - phi[:, :-1][pos_w])))
    q_norm += float(np.sum(ky[pos_n] * (phi[:-1, :][pos_n] - phi[1:, :][pos_n])))
    q_norm += float(np.sum(ky[pos_s] * (phi[1:, :][pos_s] - phi[:-1, :][pos_s])))

    return EPS0 * max(1e-12, q_norm), phi


def solve_2d_em_cross_section(
    stackup_id: str = "JLC04161H-7628",
    mode: str = "DIFF_MICROSTRIP",
    trace_w_mm: float = 0.22,
    trace_gap_mm: float = 0.15,
    nx: int = 84,
    ny: int = 44,
) -> dict[str, Any]:
    """Solves 2D electrostatic cross-section for Z0/Zdiff, L/C per meter, er_eff, and |E(x,y)| field map."""
    t0 = time.perf_counter()
    st = JLC_STACKUPS.get(stackup_id, JLC_STACKUPS["JLC04161H-7628"])
    h_mm = max(0.08, float(st.get("hDielectricMm", 0.2104)))
    t_mm = max(0.0175, float(st.get("copperThicknessMm", 0.035)))
    er = float(st.get("er", 4.6))
    w_mm = max(0.08, float(trace_w_mm))
    gap_mm = max(0.08, float(trace_gap_mm))
    is_diff = "DIFF" in str(mode).upper()

    domain_w_mm = max(8.5 * h_mm, (2.0 * w_mm + gap_mm) * 5.2)
    domain_h_mm = max(4.2 * h_mm, h_mm + t_mm + 3.0 * h_mm)

    gx = max(48, min(110, int(nx)))
    gy = max(28, min(64, int(ny)))
    dx_mm = domain_w_mm / (gx - 1)
    dy_mm = domain_h_mm / (gy - 1)
    dx_m = dx_mm * 1e-3
    dy_m = dy_mm * 1e-3

    # Build dielectric grid: 0 <= y <= h_mm is FR4 er, solder mask thin coating above traces, else air (1.0)
    y_coords = np.linspace(0.0, domain_h_mm, gy)
    eps_grid = np.ones((gy, gx), dtype=np.float64)
    sub_rows = y_coords <= (h_mm + 1e-9)
    eps_grid[sub_rows, :] = er
    sm_rows = (y_coords > h_mm + 1e-9) & (y_coords <= h_mm + t_mm + 0.025)
    eps_grid[sm_rows, :] = 3.2  # Thin solder mask layer

    eps_vac = np.ones((gy, gx), dtype=np.float64)

    x_coords = np.linspace(-0.5 * domain_w_mm, 0.5 * domain_w_mm, gx)
    X, Y = np.meshgrid(x_coords, y_coords)

    y_bot = h_mm - 0.35 * dy_mm
    y_top = max(h_mm + dy_mm * 0.85, h_mm + t_mm)
    trace_rects: list[dict[str, float]] = []

    if is_diff:
        cx_l = -0.5 * (gap_mm + w_mm)
        cx_r = +0.5 * (gap_mm + w_mm)
        m_left = (X >= cx_l - 0.5 * w_mm - 0.25 * dx_mm) & (X <= cx_l + 0.5 * w_mm + 0.25 * dx_mm) & (Y >= y_bot) & (Y <= y_top)
        m_right = (X >= cx_r - 0.5 * w_mm - 0.25 * dx_mm) & (X <= cx_r + 0.5 * w_mm + 0.25 * dx_mm) & (Y >= y_bot) & (Y <= y_top)
        if not np.any(m_left):
            ix_l = int(np.argmin(np.abs(x_coords - cx_l)))
            iy_c = int(np.argmin(np.abs(y_coords - h_mm)))
            m_left[iy_c, ix_l] = True
        if not np.any(m_right):
            ix_r = int(np.argmin(np.abs(x_coords - cx_r)))
            iy_c = int(np.argmin(np.abs(y_coords - h_mm)))
            m_right[iy_c, ix_r] = True

        c_odd_d, phi_odd = _solve_laplace_capacitance(eps_grid, dx_m, dy_m, [(m_left, 1.0), (m_right, -1.0)])
        c_odd_0, _ = _solve_laplace_capacitance(eps_vac, dx_m, dy_m, [(m_left, 1.0), (m_right, -1.0)])
        # Even mode applies +1V on both conductors, so total Gauss flux equals 2 * C_even per trace
        c_even_tot_d, _ = _solve_laplace_capacitance(eps_grid, dx_m, dy_m, [(m_left, 1.0), (m_right, 1.0)])
        c_even_tot_0, _ = _solve_laplace_capacitance(eps_vac, dx_m, dy_m, [(m_left, 1.0), (m_right, 1.0)])
        c_even_d = 0.5 * c_even_tot_d
        c_even_0 = 0.5 * c_even_tot_0

        l_odd = (MU0 * EPS0) / max(1e-13, c_odd_0)
        l_even = (MU0 * EPS0) / max(1e-13, c_even_0)
        z_odd = math.sqrt(l_odd / max(1e-13, c_odd_d))
        z_even = math.sqrt(l_even / max(1e-13, c_even_d))
        z_diff = 2.0 * z_odd
        z_single = 0.5 * (z_odd + z_even)
        er_eff = c_odd_d / max(1e-13, c_odd_0)
        c_pf_m = c_odd_d * 1e12
        l_nh_m = l_odd * 1e9
        kc_pct = max(0.0, (c_odd_d - c_even_d) / max(1e-13, c_odd_d + c_even_d) * 100.0)
        kl_pct = max(0.0, (l_even - l_odd) / max(1e-13, l_even + l_odd) * 100.0)
        phi_vis = phi_odd
        for cx_t in (cx_l, cx_r):
            trace_rects.append({
                "x0Norm": round((cx_t - 0.5 * w_mm + 0.5 * domain_w_mm) / domain_w_mm, 4),
                "x1Norm": round((cx_t + 0.5 * w_mm + 0.5 * domain_w_mm) / domain_w_mm, 4),
                "y0Norm": round(h_mm / domain_h_mm, 4),
                "y1Norm": round((h_mm + t_mm) / domain_h_mm, 4),
            })
    else:
        m_tr = (X >= -0.5 * w_mm - 0.25 * dx_mm) & (X <= 0.5 * w_mm + 0.25 * dx_mm) & (Y >= y_bot) & (Y <= y_top)
        if not np.any(m_tr):
            ix_c = gx // 2
            iy_c = int(np.argmin(np.abs(y_coords - h_mm)))
            m_tr[iy_c, ix_c] = True

        c_d, phi_vis = _solve_laplace_capacitance(eps_grid, dx_m, dy_m, [(m_tr, 1.0)])
        c_0, _ = _solve_laplace_capacitance(eps_vac, dx_m, dy_m, [(m_tr, 1.0)])
        l_d = (MU0 * EPS0) / max(1e-13, c_0)
        z_single = math.sqrt(l_d / max(1e-13, c_d))
        z_odd = z_single
        z_even = z_single
        z_diff = 2.0 * z_single
        er_eff = c_d / max(1e-13, c_0)
        c_pf_m = c_d * 1e12
        l_nh_m = l_d * 1e9
        kc_pct = 0.0
        kl_pct = 0.0
        trace_rects.append({
            "x0Norm": round((-0.5 * w_mm + 0.5 * domain_w_mm) / domain_w_mm, 4),
            "x1Norm": round((0.5 * w_mm + 0.5 * domain_w_mm) / domain_w_mm, 4),
            "y0Norm": round(h_mm / domain_h_mm, 4),
            "y1Norm": round((h_mm + t_mm) / domain_h_mm, 4),
        })

    # Compute electric field intensity |E(x,y)| = |grad(phi)| and normalize for clean canvas plot
    gy_grad, gx_grad = np.gradient(phi_vis, dy_m, dx_m)
    e_mag = np.hypot(gx_grad, gy_grad)
    # Apply gentle log compression so fringe fields around dielectric boundary read sharply
    e_log = np.log1p(e_mag / max(1.0, float(np.percentile(e_mag, 70))))
    e_norm = np.clip(e_log / max(1e-6, float(np.percentile(e_log, 98))), 0.0, 1.0)
    # Flip Y so index 0 is top (air) and bottom is ground plane for HTML canvas rendering
    e_flip = np.flipud(e_norm)
    step_y = max(1, gy // 28)
    step_x = max(1, gx // 48)
    e_ds = e_flip[::step_y, ::step_x]

    return {
        "solver": "2D-Laplace-FDM",
        "stackupId": st["id"],
        "mode": mode,
        "gridNx": int(e_ds.shape[1]),
        "gridNy": int(e_ds.shape[0]),
        "domainWMm": round(domain_w_mm, 3),
        "domainHMm": round(domain_h_mm, 3),
        "hSubNorm": round(h_mm / domain_h_mm, 4),
        "traceRectsNorm": trace_rects,
        "z0FieldOhm": round(float(z_single), 2),
        "zDiffFieldOhm": round(float(z_diff), 2),
        "zOddOhm": round(float(z_odd), 2),
        "zEvenOhm": round(float(z_even), 2),
        "cPfPerM": round(float(c_pf_m), 2),
        "lNhPerM": round(float(l_nh_m), 2),
        "erEff": round(float(er_eff), 3),
        "kcPct": round(float(kc_pct), 2),
        "klPct": round(float(kl_pct), 2),
        "eFieldGrid": [[round(float(val), 3) for val in row] for row in e_ds],
        "elapsedMs": round((time.perf_counter() - t0) * 1000.0, 2),
    }
