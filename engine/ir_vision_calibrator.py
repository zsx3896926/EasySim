#!/usr/bin/env python3
"""
EasySim IR Thermal Camera Image Vision Calibrator.
Parses PNG/JPG thermal camera captures, maps RGB Ironbow/Rainbow pixels to temperature maps,
registers hotspots to PCB footprints, and inverts effective convection coefficient h.
"""
from __future__ import annotations

import base64
import io
from typing import Any

import numpy as np
from PIL import Image

from engine.sim_calibrator import calibrate_thermal_from_ir


def _build_colormap_lut(colormap: str = "ironbow", n: int = 256) -> np.ndarray:
    """Builds an (N, 3) uint8 colormap lookup table matching FLIR Ironbow / Rainbow / Grayscale."""
    cm = str(colormap or "ironbow").lower()
    t = np.linspace(0.0, 1.0, n)
    if cm == "grayscale":
        v = np.round(t * 255.0).astype(np.uint8)
        return np.stack([v, v, v], axis=-1)
    if cm == "rainbow":
        r = np.clip(1.5 - np.abs(4.0 * t - 3.0), 0.0, 1.0)
        g = np.clip(1.5 - np.abs(4.0 * t - 2.0), 0.0, 1.0)
        b = np.clip(1.5 - np.abs(4.0 * t - 1.0), 0.0, 1.0)
        return np.round(np.stack([r, g, b], axis=-1) * 255.0).astype(np.uint8)

    # Classic FLIR Ironbow stops: dark navy -> purple -> red -> orange -> yellow -> white
    stops_t = np.array([0.0, 0.22, 0.45, 0.70, 0.88, 1.0])
    stops_r = np.array([12, 82, 198, 245, 254, 255], dtype=np.float64)
    stops_g = np.array([16, 28, 48, 132, 224, 255], dtype=np.float64)
    stops_b = np.array([48, 128, 72, 28, 92, 236], dtype=np.float64)
    r = np.interp(t, stops_t, stops_r)
    g = np.interp(t, stops_t, stops_g)
    b = np.interp(t, stops_t, stops_b)
    return np.round(np.stack([r, g, b], axis=-1)).astype(np.uint8)


def generate_synthetic_ir_png(
    temp_grid: list[list[float]],
    min_temp_c: float,
    max_temp_c: float,
    colormap: str = "ironbow",
) -> bytes:
    """Renders a 2D board temperature grid into a standard RGB PNG thermal camera capture."""
    arr = np.array(temp_grid, dtype=np.float64)
    span = max(0.5, float(max_temp_c) - float(min_temp_c))
    u = np.clip((arr - float(min_temp_c)) / span, 0.0, 1.0)
    lut = _build_colormap_lut(colormap, 256)
    idx = np.clip(np.round(u * 255.0).astype(np.int32), 0, 255)
    rgb = lut[idx]
    img = Image.fromarray(rgb, mode="RGB").resize((256, 192), Image.Resampling.BILINEAR)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def calibrate_thermal_from_ir_image(
    image_bytes: bytes,
    pcb: dict[str, Any],
    comp_power_w: dict[str, float] | None,
    comp_current_a: dict[str, float] | None,
    min_temp_c: float = 24.0,
    max_temp_c: float = 85.0,
    colormap: str = "ironbow",
    ambient_c: float = 25.0,
    copper_oz: float = 1.0,
    initial_h: float = 12.5,
) -> dict[str, Any]:
    """
    Decodes an uploaded PNG/JPG IR thermal photo, extracts spatial temperature distribution via color LUT matching,
    registers the IR peak onto the closest PCB footprint, and inverts real convection coefficient h.
    """
    if not image_bytes:
        raise ValueError("空图像载荷，请上传有效 PNG/JPG 红外热成像图")
    im = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    orig_w, orig_h = im.size
    im_small = im.resize((64, 48), Image.Resampling.BILINEAR)
    rgb = np.array(im_small, dtype=np.float64).reshape(-1, 3)

    lut = _build_colormap_lut(colormap, 256).astype(np.float64)
    # Vectorized nearest RGB distance in color space -> normalized temperature fraction u in [0, 1]
    diff = rgb[:, None, :] - lut[None, :, :]
    dist2 = np.sum(diff * diff, axis=2)
    lut_idx = np.argmin(dist2, axis=1)
    u_flat = lut_idx.astype(np.float64) / 255.0

    t_min = float(min_temp_c)
    t_max = max(t_min + 1.0, float(max_temp_c))
    t_map = (t_min + u_flat * (t_max - t_min)).reshape(48, 64)

    peak_flat_idx = int(np.argmax(t_map))
    py, px = divmod(peak_flat_idx, 64)
    ir_peak_c = round(float(np.max(t_map)), 2)
    ir_mean_c = round(float(np.mean(t_map)), 2)

    w_mm = max(12.0, float((pcb or {}).get("wMm", 50.0)))
    h_mm = max(12.0, float((pcb or {}).get("hMm", 35.0)))
    peak_x_mm = round((px / 63.0) * w_mm, 2)
    peak_y_mm = round((py / 47.0) * h_mm, 2)

    # Spatial registration to nearest active PCB footprint
    fps = (pcb or {}).get("footprints") or []
    matched_des = ""
    if fps:
        best_d = 1e9
        for fp in fps:
            dx = float(fp.get("x", w_mm * 0.5)) - peak_x_mm
            dy = float(fp.get("y", h_mm * 0.5)) - peak_y_mm
            d = dx * dx + dy * dy
            if d < best_d:
                best_d = d
                matched_des = str(fp.get("des", ""))

    cal = calibrate_thermal_from_ir(
        pcb,
        comp_power_w,
        comp_current_a,
        measured_temp_c=ir_peak_c,
        target_des=matched_des,
        ambient_c=ambient_c,
        copper_oz=copper_oz,
        initial_h=initial_h,
        use_surface_temp=True,
    )

    return {
        **cal,
        "imageWidth": int(orig_w),
        "imageHeight": int(orig_h),
        "colormap": str(colormap),
        "irPeakC": ir_peak_c,
        "irMeanC": ir_mean_c,
        "peakXMm": peak_x_mm,
        "peakYMm": peak_y_mm,
        "matchedDes": cal.get("targetDes") or matched_des,
        "recommendation": (
            f"热像图 ({orig_w}x{orig_h}) 识别峰值 {ir_peak_c}°C @ ({peak_x_mm},{peak_y_mm})mm -> 自动配准 {cal.get('targetDes')}，反演 h = {cal.get('fittedConvectionH')} W/(m^2*K)"
        ),
    }
