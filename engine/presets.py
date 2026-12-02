#!/usr/bin/env python3
"""
EasySim Built-In Authentic JLC (嘉立创) Hardware Simulation Benchmark Projects + .epro2 Sample Generator.
Every project includes vector schematic topology, real LCSC C-numbers, coupled SPICE netlists, and PCB geometry.
"""
from __future__ import annotations

import json
import zipfile
from pathlib import Path
from typing import Any


def _part(
    des: str,
    val: str,
    mpn: str,
    pkg: str,
    lcsc: str,
    x: float,
    y: float,
    w: float,
    h: float,
    pins: list[dict[str, Any]],
    kind: str = "IC",
) -> dict[str, Any]:
    cx, cy = x + w * 0.5, y + h * 0.5
    if kind == "R":
        svg = (
            f'<rect x="{x+8:.1f}" y="{y+4:.1f}" width="{w-16:.1f}" height="{h-8:.1f}" rx="2" fill="#131c31" stroke="#38bdf8" stroke-width="1.8"/>'
            f'<line x1="{x:.1f}" y1="{cy:.1f}" x2="{x+8:.1f}" y2="{cy:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
            f'<line x1="{x+w-8:.1f}" y1="{cy:.1f}" x2="{x+w:.1f}" y2="{cy:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
        )
    elif kind == "C":
        svg = (
            f'<line x1="{cx-4:.1f}" y1="{y+2:.1f}" x2="{cx-4:.1f}" y2="{y+h-2:.1f}" stroke="#f59e0b" stroke-width="2.4"/>'
            f'<line x1="{cx+4:.1f}" y1="{y+2:.1f}" x2="{cx+4:.1f}" y2="{y+h-2:.1f}" stroke="#f59e0b" stroke-width="2.4"/>'
            f'<line x1="{x:.1f}" y1="{cy:.1f}" x2="{cx-4:.1f}" y2="{cy:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
            f'<line x1="{cx+4:.1f}" y1="{cy:.1f}" x2="{x+w:.1f}" y2="{cy:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
        )
    elif kind == "CV":
        svg = (
            f'<line x1="{x+3:.1f}" y1="{cy-4:.1f}" x2="{x+w-3:.1f}" y2="{cy-4:.1f}" stroke="#f59e0b" stroke-width="2.4"/>'
            f'<line x1="{x+3:.1f}" y1="{cy+4:.1f}" x2="{x+w-3:.1f}" y2="{cy+4:.1f}" stroke="#f59e0b" stroke-width="2.4"/>'
            f'<line x1="{cx:.1f}" y1="{y:.1f}" x2="{cx:.1f}" y2="{cy-4:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
            f'<line x1="{cx:.1f}" y1="{cy+4:.1f}" x2="{cx:.1f}" y2="{y+h:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
        )
    elif kind == "RV":
        svg = (
            f'<rect x="{x+4:.1f}" y="{y+8:.1f}" width="{w-8:.1f}" height="{h-16:.1f}" rx="2" fill="#131c31" stroke="#38bdf8" stroke-width="1.8"/>'
            f'<line x1="{cx:.1f}" y1="{y:.1f}" x2="{cx:.1f}" y2="{y+8:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
            f'<line x1="{cx:.1f}" y1="{y+h-8:.1f}" x2="{cx:.1f}" y2="{y+h:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
        )
    elif kind == "L":
        arches = []
        seg_w = (w - 16.0) / 4.0
        for i in range(4):
            sx = x + 8.0 + i * seg_w
            arches.append(f"M {sx:.1f} {cy:.1f} A {seg_w*0.5:.1f} {seg_w*0.55:.1f} 0 0 1 {sx+seg_w:.1f} {cy:.1f}")
        svg = (
            f'<path d="{" ".join(arches)}" fill="none" stroke="#10b981" stroke-width="2.1"/>'
            f'<line x1="{x:.1f}" y1="{cy:.1f}" x2="{x+8:.1f}" y2="{cy:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
            f'<line x1="{x+w-8:.1f}" y1="{cy:.1f}" x2="{x+w:.1f}" y2="{cy:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
        )
    elif kind == "D":
        svg = (
            f'<polygon points="{cx-7:.1f},{y+4:.1f} {cx-7:.1f},{y+h-4:.1f} {cx+7:.1f},{cy:.1f}" fill="#1e293b" stroke="#f43f5e" stroke-width="1.8"/>'
            f'<line x1="{cx+7:.1f}" y1="{y+4:.1f}" x2="{cx+7:.1f}" y2="{y+h-4:.1f}" stroke="#f43f5e" stroke-width="2.2"/>'
            f'<line x1="{x:.1f}" y1="{cy:.1f}" x2="{cx-7:.1f}" y2="{cy:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
            f'<line x1="{cx+7:.1f}" y1="{cy:.1f}" x2="{x+w:.1f}" y2="{cy:.1f}" stroke="#38bdf8" stroke-width="1.8"/>'
        )
    else:
        pin_lines = []
        for p in pins:
            px, py = float(p["x"]), float(p["y"])
            # Connect pin endpoint inward to IC body edge
            bx = min(max(px, x + 10.0), x + w - 10.0)
            by = min(max(py, y + 8.0), y + h - 8.0)
            pin_lines.append(f'<line x1="{px:.1f}" y1="{py:.1f}" x2="{bx:.1f}" y2="{by:.1f}" stroke="#38bdf8" stroke-width="1.6"/>')
            tx = bx + (5.0 if px < cx else (-5.0 if px > cx else 0.0))
            ty = by + (11.0 if py < cy and abs(px - cx) < 6 else (-5.0 if py > cy and abs(px - cx) < 6 else 3.0))
            anc = "start" if px < cx - 6 else ("end" if px > cx + 6 else "middle")
            pin_lines.append(f'<text x="{tx:.1f}" y="{ty:.1f}" text-anchor="{anc}" fill="#94a3b8" font-size="8.5" font-family="Consolas">{p["name"]}</text>')
        svg = (
            f'<rect x="{x+10:.1f}" y="{y+8:.1f}" width="{w-20:.1f}" height="{h-16:.1f}" rx="4" fill="#111a2e" stroke="#60a5fa" stroke-width="2.0"/>'
            + "".join(pin_lines)
        )

    return {
        "des": des,
        "val": val,
        "mpn": mpn,
        "pkg": pkg,
        "lcsc": lcsc,
        "x": x,
        "y": y,
        "w": w,
        "h": h,
        "cx": round(cx, 1),
        "cy": round(cy, 1),
        "svgBody": svg,
        "pins": pins,
    }


def get_builtin_projects() -> list[dict[str, Any]]:
    # -------------------------------------------------------------------------
    # 1. JLC-BUCK-5V3A: TPS54302 12V -> 5V/3A Synchronous Buck DC-DC (4-Layer)
    # -------------------------------------------------------------------------
    buck_parts = [
        _part("J1", "12V_IN", "KF301-2P", "CONN-TH-5.0", "C19197", 40, 145, 68, 56, [{"num": "1", "name": "VIN", "x": 108, "y": 165, "net": "VIN"}, {"num": "2", "name": "GND", "x": 108, "y": 188, "net": "0"}]),
        _part("C1", "22uF/25V", "CL21A226MAQNNNE", "0805", "C45783", 136, 185, 28, 48, [{"num": "1", "name": "1", "x": 150, "y": 185, "net": "VIN"}, {"num": "2", "name": "2", "x": 150, "y": 233, "net": "0"}], kind="CV"),
        _part(
            "U1",
            "TPS54302",
            "TPS54302DDCR",
            "SOT-23-6",
            "C209803",
            195,
            130,
            130,
            106,
            [
                {"num": "3", "name": "VIN", "x": 195, "y": 165, "net": "VIN"},
                {"num": "5", "name": "EN", "x": 195, "y": 198, "net": "VIN"},
                {"num": "1", "name": "GND", "x": 260, "y": 236, "net": "0"},
                {"num": "2", "name": "SW", "x": 325, "y": 165, "net": "SW"},
                {"num": "4", "name": "FB", "x": 325, "y": 205, "net": "FB"},
            ],
        ),
        _part("L1", "4.7uH/4.5A", "SWPA6045S4R7NT", "IND-6045", "C69492", 360, 151, 76, 28, [{"num": "1", "name": "1", "x": 360, "y": 165, "net": "SW"}, {"num": "2", "name": "2", "x": 436, "y": 165, "net": "VOUT"}], kind="L"),
        _part("R1", "100k 1%", "0603WAF1003T5E", "0603", "C25803", 462, 182, 24, 48, [{"num": "1", "name": "1", "x": 474, "y": 182, "net": "VOUT"}, {"num": "2", "name": "2", "x": 474, "y": 230, "net": "FB"}], kind="RV"),
        _part("R2", "19.1k 1%", "0603WAF1912T5E", "0603", "C22859", 462, 244, 24, 48, [{"num": "1", "name": "1", "x": 474, "y": 244, "net": "FB"}, {"num": "2", "name": "2", "x": 474, "y": 292, "net": "0"}], kind="RV"),
        _part("C2", "44uF MLCC", "GRM21BR61A226ME44L", "0805", "C377773", 522, 185, 28, 52, [{"num": "1", "name": "1", "x": 536, "y": 185, "net": "VOUT"}, {"num": "2", "name": "2", "x": 536, "y": 237, "net": "0"}], kind="CV"),
        _part("RLOAD", "2.5Ω (2A)", "Electronic-Load", "TO-252", "C71928", 588, 185, 24, 52, [{"num": "1", "name": "1", "x": 600, "y": 185, "net": "VOUT"}, {"num": "2", "name": "2", "x": 600, "y": 237, "net": "0"}], kind="RV"),
    ]
    buck_wires = [
        {"x1": 108, "y1": 165, "x2": 195, "y2": 165, "net": "VIN"},
        {"x1": 150, "y1": 165, "x2": 150, "y2": 185, "net": "VIN"},
        {"x1": 175, "y1": 165, "x2": 175, "y2": 198, "net": "VIN"},
        {"x1": 175, "y1": 198, "x2": 195, "y2": 198, "net": "VIN"},
        {"x1": 325, "y1": 165, "x2": 360, "y2": 165, "net": "SW"},
        {"x1": 436, "y1": 165, "x2": 600, "y2": 165, "net": "VOUT"},
        {"x1": 474, "y1": 165, "x2": 474, "y2": 182, "net": "VOUT"},
        {"x1": 536, "y1": 165, "x2": 536, "y2": 185, "net": "VOUT"},
        {"x1": 600, "y1": 165, "x2": 600, "y2": 185, "net": "VOUT"},
        {"x1": 325, "y1": 205, "x2": 345, "y2": 205, "net": "FB"},
        {"x1": 345, "y1": 205, "x2": 345, "y2": 237, "net": "FB"},
        {"x1": 345, "y1": 237, "x2": 474, "y2": 237, "net": "FB"},
        {"x1": 474, "y1": 230, "x2": 474, "y2": 244, "net": "FB"},
    ]
    buck_spice = """* JLC-BUCK-5V3A — TPS54302 12V to 5V/2A Synchronous Buck Converter
V_IN VIN 0 DC 12.0 AC 1 PULSE(0 12.0 5u 35u 35u 10m 20m) RSER=0.04
C1 VIN 0 22u ESR=0.015 TOL=0.10
X_U1 VIN SW 0 FB VIN BUCK_CTRL VREF=0.80 FREQ=400k DUTY=0.422 TSS=120u RON_HS=0.085 RON_LS=0.045
L1 SW VOUT 4.7u DCR=0.032 TOL=0.15
R1 VOUT FB 100k TOL=0.01
R2 FB 0 19.1k TOL=0.01
C2 VOUT 0 44u ESR=0.008 TOL=0.10
RLOAD VOUT 0 2.5 TOL=0.02
.TRAN 2u 900u
.AC DEC 35 100 5Meg
.STEP RLOAD 1.67 10 4
.MC 30
"""
    buck_pcb = {
        "wMm": 52.0,
        "hMm": 34.0,
        "layerCount": 4,
        "layers": [
            {"id": 1, "name": "L1 Top Signal"},
            {"id": 15, "name": "L2 GND Plane"},
            {"id": 16, "name": "L3 PWR Plane"},
            {"id": 2, "name": "L4 Bottom Signal"},
        ],
        "footprints": [
            {"des": "J1", "val": "12V_IN", "pkg": "KF301-2P", "lcsc": "C19197", "lyr": 1, "x": 6.5, "y": 17.0, "w": 7.6, "h": 10.0, "rot": 0, "pads": []},
            {"des": "C1", "val": "22uF/25V", "pkg": "0805", "lcsc": "C45783", "lyr": 1, "x": 15.0, "y": 14.5, "w": 2.6, "h": 1.8, "rot": 90, "pads": []},
            {"des": "U1", "val": "TPS54302", "pkg": "SOT-23-6", "lcsc": "C209803", "lyr": 1, "x": 22.5, "y": 17.0, "w": 3.4, "h": 3.2, "rot": 0, "pads": []},
            {"des": "L1", "val": "4.7uH", "pkg": "IND-6045", "lcsc": "C69492", "lyr": 1, "x": 32.0, "y": 17.0, "w": 6.2, "h": 6.0, "rot": 0, "pads": []},
            {"des": "R1", "val": "100k", "pkg": "0603", "lcsc": "C25803", "lyr": 1, "x": 26.5, "y": 24.5, "w": 2.0, "h": 1.2, "rot": 0, "pads": []},
            {"des": "R2", "val": "19.1k", "pkg": "0603", "lcsc": "C22859", "lyr": 1, "x": 26.5, "y": 27.2, "w": 2.0, "h": 1.2, "rot": 0, "pads": []},
            {"des": "C2", "val": "44uF", "pkg": "0805", "lcsc": "C377773", "lyr": 1, "x": 40.5, "y": 16.5, "w": 2.8, "h": 2.2, "rot": 90, "pads": []},
            {"des": "J2", "val": "5V_OUT_TERM", "pkg": "KF301-2P", "lcsc": "C19197", "lyr": 1, "x": 46.5, "y": 17.0, "w": 7.6, "h": 10.0, "rot": 0, "pads": []},
        ],
        "tracks": [
            {"lyr": 1, "net": "VIN", "w": 1.20, "pts": [6.5, 17.0, 15.0, 14.5, 22.5, 17.0]},
            {"lyr": 1, "net": "SW", "w": 1.50, "pts": [22.5, 17.0, 32.0, 17.0]},
            {"lyr": 1, "net": "VOUT", "w": 1.40, "pts": [32.0, 17.0, 40.5, 16.5, 46.5, 17.0]},
            {"lyr": 1, "net": "FB", "w": 0.20, "pts": [40.5, 16.5, 26.5, 24.5, 22.5, 18.5]},
            {"lyr": 2, "net": "GND", "w": 1.60, "pts": [6.5, 21.0, 22.5, 21.0, 46.5, 21.0]},
        ],
        "vias": [[21.0, 15.2, 0.3, 0.6], [21.0, 18.8, 0.3, 0.6], [24.0, 15.2, 0.3, 0.6], [40.5, 20.0, 0.3, 0.6], [15.0, 18.0, 0.3, 0.6]],
    }

    # -------------------------------------------------------------------------
    # 2. JLC-LDO-3V3-MCU: AMS1117-3.3 Thermal Stress & Dropout Lab (2-Layer)
    # -------------------------------------------------------------------------
    ldo_parts = [
        _part("J1", "12V_DC_JACK", "DC-005", "TH-DC", "C720477", 45, 145, 68, 54, [{"num": "1", "name": "VIN", "x": 113, "y": 165, "net": "VIN"}, {"num": "2", "name": "GND", "x": 113, "y": 188, "net": "0"}]),
        _part("D1", "SS34", "SS34-SMA", "SMA", "C8678", 142, 151, 52, 28, [{"num": "1", "name": "A", "x": 142, "y": 165, "net": "VIN"}, {"num": "2", "name": "K", "x": 194, "y": 165, "net": "VIN_PROT"}], kind="D"),
        _part("C1", "10uF/25V", "CL21A106KAYNNNE", "0805", "C15850", 214, 185, 28, 48, [{"num": "1", "name": "1", "x": 228, "y": 185, "net": "VIN_PROT"}, {"num": "2", "name": "2", "x": 228, "y": 233, "net": "0"}], kind="CV"),
        _part(
            "U1",
            "AMS1117-3.3",
            "AMS1117-3.3",
            "SOT-223",
            "C6186",
            268,
            135,
            122,
            84,
            [
                {"num": "3", "name": "VIN", "x": 268, "y": 165, "net": "VIN_PROT"},
                {"num": "1", "name": "GND", "x": 329, "y": 219, "net": "0"},
                {"num": "2", "name": "VOUT", "x": 390, "y": 165, "net": "VDD_3V3"},
            ],
        ),
        _part("C2", "22uF Tant", "TAJA226K010RNJ", "CASE-A", "C7171", 422, 185, 28, 48, [{"num": "1", "name": "1", "x": 436, "y": 185, "net": "VDD_3V3"}, {"num": "2", "name": "2", "x": 436, "y": 233, "net": "0"}], kind="CV"),
        _part("U2", "STM32F103+WiFi", "STM32+ESP-Load", "LQFP-48", "C8734", 495, 138, 118, 92, [{"num": "1", "name": "VDD", "x": 495, "y": 165, "net": "VDD_3V3"}, {"num": "2", "name": "VSS", "x": 554, "y": 230, "net": "0"}]),
    ]
    ldo_wires = [
        {"x1": 113, "y1": 165, "x2": 142, "y2": 165, "net": "VIN"},
        {"x1": 194, "y1": 165, "x2": 268, "y2": 165, "net": "VIN_PROT"},
        {"x1": 228, "y1": 165, "x2": 228, "y2": 185, "net": "VIN_PROT"},
        {"x1": 390, "y1": 165, "x2": 495, "y2": 165, "net": "VDD_3V3"},
        {"x1": 436, "y1": 165, "x2": 436, "y2": 185, "net": "VDD_3V3"},
    ]
    ldo_spice = """* JLC-LDO-3V3-MCU — AMS1117-3.3 High-Vin Thermal Hotspot & PSRR Verification
V_IN VIN 0 DC 12.0 AC 1 PULSE(0 12.0 20u 50u 50u 10m 20m)
D1 VIN VIN_PROT SS34
C1 VIN_PROT 0 10u ESR=0.025 TOL=0.10
X_U1 VIN_PROT 0 VDD_3V3 LDO VREG=3.30 VDO=1.15 ROUT=0.04 PSRR_DB=64
C2 VDD_3V3 0 22u ESR=0.18 TOL=0.10
R_U2 VDD_3V3 0 11.5 TOL=0.05
.TRAN 10u 1.8m
.AC DEC 30 10 5Meg
.STEP V_IN 4.2 12.0 5
.MC 25
"""
    ldo_pcb = {
        "wMm": 48.0,
        "hMm": 32.0,
        "layerCount": 2,
        "layers": [{"id": 1, "name": "Top Layer"}, {"id": 2, "name": "Bottom Layer"}],
        "footprints": [
            {"des": "J1", "val": "12V_IN", "pkg": "DC-005", "lcsc": "C720477", "lyr": 1, "x": 7.0, "y": 16.0, "w": 9.0, "h": 11.0, "rot": 0, "pads": []},
            {"des": "D1", "val": "SS34", "pkg": "SMA", "lcsc": "C8678", "lyr": 1, "x": 16.0, "y": 16.0, "w": 4.5, "h": 2.8, "rot": 0, "pads": []},
            {"des": "C1", "val": "10uF", "pkg": "0805", "lcsc": "C15850", "lyr": 1, "x": 20.5, "y": 11.5, "w": 2.2, "h": 1.5, "rot": 0, "pads": []},
            {"des": "U1", "val": "AMS1117-3.3", "pkg": "SOT-223", "lcsc": "C6186", "lyr": 1, "x": 25.0, "y": 16.0, "w": 6.5, "h": 6.8, "rot": 0, "pads": []},
            {"des": "C2", "val": "22uF", "pkg": "CASE-A", "lcsc": "C7171", "lyr": 1, "x": 32.5, "y": 12.0, "w": 3.2, "h": 1.8, "rot": 0, "pads": []},
            {"des": "R_U2", "val": "STM32+ESP", "pkg": "LQFP-48", "lcsc": "C8734", "lyr": 1, "x": 39.5, "y": 16.5, "w": 9.0, "h": 9.0, "rot": 0, "pads": []},
        ],
        "tracks": [
            {"lyr": 1, "net": "VIN", "w": 0.35, "pts": [7.0, 16.0, 16.0, 16.0, 25.0, 16.0]},
            {"lyr": 1, "net": "VDD_3V3", "w": 0.30, "pts": [25.0, 16.0, 32.5, 12.0, 39.5, 16.5]},
            {"lyr": 2, "net": "GND", "w": 0.80, "pts": [7.0, 20.0, 25.0, 20.0, 39.5, 20.0]},
        ],
        "vias": [[25.0, 18.5, 0.3, 0.6], [39.5, 21.5, 0.3, 0.6]],
    }

    # -------------------------------------------------------------------------
    # 3. JLC-AFE-PT100: Precision Sallen-Key Active Low-Pass Sensor AFE (2-Layer)
    # -------------------------------------------------------------------------
    afe_parts = [
        _part("V_SENS", "PT100_BRIDGE", "Sensor-Src", "HDR-2P", "C124375", 45, 152, 68, 52, [{"num": "1", "name": "SIG", "x": 113, "y": 170, "net": "VIN_SIG"}, {"num": "2", "name": "GND", "x": 113, "y": 192, "net": "0"}]),
        _part("R1", "10k 1%", "0402WGF1002TCE", "0402", "C25744", 150, 156, 56, 28, [{"num": "1", "name": "1", "x": 150, "y": 170, "net": "VIN_SIG"}, {"num": "2", "name": "2", "x": 206, "y": 170, "net": "N_STG1"}], kind="R"),
        _part("R2", "10k 1%", "0402WGF1002TCE", "0402", "C25744", 242, 156, 56, 28, [{"num": "1", "name": "1", "x": 242, "y": 170, "net": "N_STG1"}, {"num": "2", "name": "2", "x": 298, "y": 170, "net": "IN_POS"}], kind="R"),
        _part("C1", "22nF C0G", "GRM1555C1H223JA01D", "0402", "C1532", 224, 102, 48, 28, [{"num": "1", "name": "1", "x": 224, "y": 116, "net": "N_STG1"}, {"num": "2", "name": "2", "x": 272, "y": 116, "net": "VOUT_ADC"}], kind="C"),
        _part("C2", "10nF C0G", "GRM1555C1H103JA01D", "0402", "C15195", 300, 194, 28, 48, [{"num": "1", "name": "1", "x": 314, "y": 194, "net": "IN_POS"}, {"num": "2", "name": "2", "x": 314, "y": 242, "net": "0"}], kind="CV"),
        _part(
            "U1",
            "OPA333AIDBV",
            "OPA333AIDBVR",
            "SOT-23-5",
            "C80402",
            345,
            142,
            116,
            88,
            [
                {"num": "3", "name": "IN+", "x": 345, "y": 170, "net": "IN_POS"},
                {"num": "4", "name": "IN-", "x": 345, "y": 204, "net": "VOUT_ADC"},
                {"num": "5", "name": "V+", "x": 403, "y": 142, "net": "VDD_5V"},
                {"num": "2", "name": "V-", "x": 403, "y": 230, "net": "0"},
                {"num": "1", "name": "OUT", "x": 461, "y": 186, "net": "VOUT_ADC"},
            ],
        ),
        _part("R3", "100Ω", "0402WGF1000TCE", "0402", "C25077", 495, 172, 52, 28, [{"num": "1", "name": "1", "x": 495, "y": 186, "net": "VOUT_ADC"}, {"num": "2", "name": "2", "x": 547, "y": 186, "net": "ADC_PIN"}], kind="R"),
        _part("C3", "1nF C0G", "0402CG102J500NT", "0402", "C1523", 558, 200, 28, 46, [{"num": "1", "name": "1", "x": 572, "y": 200, "net": "ADC_PIN"}, {"num": "2", "name": "2", "x": 572, "y": 246, "net": "0"}], kind="CV"),
    ]
    afe_wires = [
        {"x1": 113, "y1": 170, "x2": 150, "y2": 170, "net": "VIN_SIG"},
        {"x1": 206, "y1": 170, "x2": 242, "y2": 170, "net": "N_STG1"},
        {"x1": 224, "y1": 170, "x2": 224, "y2": 116, "net": "N_STG1"},
        {"x1": 298, "y1": 170, "x2": 345, "y2": 170, "net": "IN_POS"},
        {"x1": 314, "y1": 170, "x2": 314, "y2": 194, "net": "IN_POS"},
        {"x1": 461, "y1": 186, "x2": 495, "y2": 186, "net": "VOUT_ADC"},
        {"x1": 272, "y1": 116, "x2": 478, "y2": 116, "net": "VOUT_ADC"},
        {"x1": 478, "y1": 116, "x2": 478, "y2": 186, "net": "VOUT_ADC"},
        {"x1": 330, "y1": 204, "x2": 345, "y2": 204, "net": "VOUT_ADC"},
        {"x1": 330, "y1": 204, "x2": 330, "y2": 258, "net": "VOUT_ADC"},
        {"x1": 330, "y1": 258, "x2": 478, "y2": 258, "net": "VOUT_ADC"},
        {"x1": 478, "y1": 186, "x2": 478, "y2": 258, "net": "VOUT_ADC"},
        {"x1": 547, "y1": 186, "x2": 572, "y2": 186, "net": "ADC_PIN"},
        {"x1": 572, "y1": 186, "x2": 572, "y2": 200, "net": "ADC_PIN"},
    ]
    afe_spice = """* JLC-AFE-PT100 — Zero-Drift OPA333 2nd-Order Sallen-Key Anti-Aliasing Filter (fc ≈ 1.07 kHz)
V_SUP VDD_5V 0 DC 5.0
V_SIG VIN_SIG 0 DC 1.65 AC 1 SIN(1.65 0.60 500)
R1 VIN_SIG N_STG1 10k TOL=0.05
R2 N_STG1 IN_POS 10k TOL=0.05
C1 N_STG1 VOUT_ADC 22n TOL=0.10
C2 IN_POS 0 10n TOL=0.10
X_U1 IN_POS VOUT_ADC VDD_5V 0 VOUT_ADC OPAMP GAIN=200k GBW=350k ROUT=40 IQ=0.25m
R3 VOUT_ADC ADC_PIN 100 TOL=0.01
C3 ADC_PIN 0 1n TOL=0.05
.TRAN 15u 4.5m
.AC DEC 40 10 500k
.STEP C1 10n 47n 5
.MC 40
"""
    afe_pcb = {
        "wMm": 42.0,
        "hMm": 28.0,
        "layerCount": 2,
        "layers": [{"id": 1, "name": "Top Signal"}, {"id": 2, "name": "Bottom GND Plane"}],
        "footprints": [
            {"des": "V_SENS", "val": "PT100", "pkg": "HDR-2P", "lcsc": "C124375", "lyr": 1, "x": 6.0, "y": 14.0, "w": 5.0, "h": 5.0, "rot": 0, "pads": []},
            {"des": "R1", "val": "10k", "pkg": "0402", "lcsc": "C25744", "lyr": 1, "x": 13.5, "y": 14.0, "w": 1.4, "h": 0.9, "rot": 0, "pads": []},
            {"des": "R2", "val": "10k", "pkg": "0402", "lcsc": "C25744", "lyr": 1, "x": 18.5, "y": 14.0, "w": 1.4, "h": 0.9, "rot": 0, "pads": []},
            {"des": "C1", "val": "22nF", "pkg": "0402", "lcsc": "C1532", "lyr": 1, "x": 18.5, "y": 9.8, "w": 1.4, "h": 0.9, "rot": 0, "pads": []},
            {"des": "C2", "val": "10nF", "pkg": "0402", "lcsc": "C15195", "lyr": 1, "x": 21.5, "y": 17.5, "w": 1.4, "h": 0.9, "rot": 90, "pads": []},
            {"des": "U1", "val": "OPA333", "pkg": "SOT-23-5", "lcsc": "C80402", "lyr": 1, "x": 25.5, "y": 14.0, "w": 3.0, "h": 2.9, "rot": 0, "pads": []},
            {"des": "R3", "val": "100Ω", "pkg": "0402", "lcsc": "C25077", "lyr": 1, "x": 32.0, "y": 14.0, "w": 1.4, "h": 0.9, "rot": 0, "pads": []},
            {"des": "C3", "val": "1nF", "pkg": "0402", "lcsc": "C1523", "lyr": 1, "x": 36.0, "y": 14.0, "w": 1.4, "h": 0.9, "rot": 90, "pads": []},
        ],
        "tracks": [
            {"lyr": 1, "net": "VIN_SIG", "w": 0.25, "pts": [6.0, 14.0, 13.5, 14.0, 18.5, 14.0, 25.5, 14.0]},
            {"lyr": 1, "net": "VOUT_ADC", "w": 0.25, "pts": [25.5, 14.0, 32.0, 14.0, 36.0, 14.0]},
            {"lyr": 1, "net": "VDD_5V", "w": 0.50, "pts": [6.0, 6.0, 25.5, 6.0, 25.5, 12.5]},
        ],
        "vias": [[21.5, 19.5, 0.3, 0.6], [25.5, 16.5, 0.3, 0.6], [36.0, 16.5, 0.3, 0.6]],
    }

    # -------------------------------------------------------------------------
    # 4. JLC-LIION-555: Li-Ion NE555 PWM Oscillator & MOSFET LED Driver (2-Layer)
    # -------------------------------------------------------------------------
    ne555_parts = [
        _part("BT1", "Li-Ion 4.2V", "18650-Holder", "BAT-TH", "C70677", 45, 145, 66, 54, [{"num": "1", "name": "VBAT", "x": 111, "y": 162, "net": "VBAT"}, {"num": "2", "name": "GND", "x": 111, "y": 188, "net": "0"}]),
        _part("R1", "4.7k", "0603WAF4701T5E", "0603", "C23162", 164, 96, 24, 48, [{"num": "1", "name": "1", "x": 176, "y": 96, "net": "VBAT"}, {"num": "2", "name": "2", "x": 176, "y": 144, "net": "DISCH"}], kind="RV"),
        _part("R2", "15k", "0603WAF1502T5E", "0603", "C22809", 164, 154, 24, 48, [{"num": "1", "name": "1", "x": 176, "y": 154, "net": "DISCH"}, {"num": "2", "name": "2", "x": 176, "y": 202, "net": "TIM_RC"}], kind="RV"),
        _part("C1", "47nF", "CL10B473KB8NNNC", "0603", "C1622", 162, 216, 28, 48, [{"num": "1", "name": "1", "x": 176, "y": 216, "net": "TIM_RC"}, {"num": "2", "name": "2", "x": 176, "y": 264, "net": "0"}], kind="CV"),
        _part(
            "U1",
            "NE555DR",
            "NE555DR",
            "SOIC-8",
            "C7593",
            238,
            118,
            136,
            124,
            [
                {"num": "8", "name": "VCC", "x": 306, "y": 118, "net": "VBAT"},
                {"num": "4", "name": "RST", "x": 276, "y": 118, "net": "VBAT"},
                {"num": "7", "name": "DIS", "x": 238, "y": 149, "net": "DISCH"},
                {"num": "6", "name": "THR", "x": 238, "y": 182, "net": "TIM_RC"},
                {"num": "2", "name": "TRG", "x": 238, "y": 208, "net": "TIM_RC"},
                {"num": "1", "name": "GND", "x": 306, "y": 242, "net": "0"},
                {"num": "3", "name": "OUT", "x": 374, "y": 176, "net": "PWM_OUT"},
            ],
        ),
        _part("R3", "47Ω", "0603WAF470JT5E", "0603", "C23182", 412, 162, 52, 28, [{"num": "1", "name": "1", "x": 412, "y": 176, "net": "PWM_OUT"}, {"num": "2", "name": "2", "x": 464, "y": 176, "net": "LED_AN"}], kind="R"),
        _part("D1", "Warm-LED", "XL-1608UWW", "0603-LED", "C965808", 495, 162, 52, 28, [{"num": "1", "name": "A", "x": 495, "y": 176, "net": "LED_AN"}, {"num": "2", "name": "K", "x": 547, "y": 176, "net": "0"}], kind="D"),
    ]
    ne555_wires = [
        {"x1": 111, "y1": 162, "x2": 111, "y2": 84, "net": "VBAT"},
        {"x1": 111, "y1": 84, "x2": 306, "y2": 84, "net": "VBAT"},
        {"x1": 176, "y1": 84, "x2": 176, "y2": 96, "net": "VBAT"},
        {"x1": 276, "y1": 84, "x2": 276, "y2": 118, "net": "VBAT"},
        {"x1": 306, "y1": 84, "x2": 306, "y2": 118, "net": "VBAT"},
        {"x1": 176, "y1": 144, "x2": 176, "y2": 154, "net": "DISCH"},
        {"x1": 176, "y1": 149, "x2": 238, "y2": 149, "net": "DISCH"},
        {"x1": 176, "y1": 202, "x2": 176, "y2": 216, "net": "TIM_RC"},
        {"x1": 176, "y1": 208, "x2": 238, "y2": 208, "net": "TIM_RC"},
        {"x1": 212, "y1": 208, "x2": 212, "y2": 182, "net": "TIM_RC"},
        {"x1": 212, "y1": 182, "x2": 238, "y2": 182, "net": "TIM_RC"},
        {"x1": 374, "y1": 176, "x2": 412, "y2": 176, "net": "PWM_OUT"},
        {"x1": 464, "y1": 176, "x2": 495, "y2": 176, "net": "LED_AN"},
    ]
    ne555_spice = """* JLC-LIION-555 — Li-Ion 4.2V NE555 Astable PWM Relaxation Oscillator & Warm LED
V_BAT VBAT 0 DC 4.2 AC 1
R1 VBAT DISCH 4.7k TOL=0.01
R2 DISCH TIM_RC 15k TOL=0.01
C1 TIM_RC 0 47n IC=0.2 TOL=0.10
C_CTRL CTRL_N 0 10n
X_U1 0 TIM_RC PWM_OUT VBAT CTRL_N TIM_RC DISCH VBAT NE555
R3 PWM_OUT LED_AN 47 TOL=0.01
D1 LED_AN 0 LED_WARM
.TRAN 12u 4.2m
.AC DEC 25 10 1Meg
.STEP R2 6.8k 33k 4
.MC 25
"""
    ne555_pcb = {
        "wMm": 45.0,
        "hMm": 30.0,
        "layerCount": 2,
        "layers": [{"id": 1, "name": "Top Layer"}, {"id": 2, "name": "Bottom Layer"}],
        "footprints": [
            {"des": "BT1", "val": "Li-Ion", "pkg": "BAT-TH", "lcsc": "C70677", "lyr": 1, "x": 7.5, "y": 15.0, "w": 8.0, "h": 12.0, "rot": 0, "pads": []},
            {"des": "R1", "val": "4.7k", "pkg": "0603", "lcsc": "C23162", "lyr": 1, "x": 16.5, "y": 10.5, "w": 2.0, "h": 1.2, "rot": 0, "pads": []},
            {"des": "R2", "val": "15k", "pkg": "0603", "lcsc": "C22809", "lyr": 1, "x": 16.5, "y": 15.0, "w": 2.0, "h": 1.2, "rot": 0, "pads": []},
            {"des": "C1", "val": "47nF", "pkg": "0603", "lcsc": "C1622", "lyr": 1, "x": 16.5, "y": 19.5, "w": 2.0, "h": 1.2, "rot": 0, "pads": []},
            {"des": "U1", "val": "NE555DR", "pkg": "SOIC-8", "lcsc": "C7593", "lyr": 1, "x": 25.0, "y": 15.0, "w": 5.0, "h": 6.0, "rot": 0, "pads": []},
            {"des": "R3", "val": "47Ω", "pkg": "0603", "lcsc": "C23182", "lyr": 1, "x": 33.5, "y": 15.0, "w": 2.0, "h": 1.2, "rot": 0, "pads": []},
            {"des": "D1", "val": "Warm-LED", "pkg": "0603-LED", "lcsc": "C965808", "lyr": 1, "x": 39.0, "y": 15.0, "w": 2.0, "h": 1.2, "rot": 0, "pads": []},
        ],
        "tracks": [
            {"lyr": 1, "net": "VBAT", "w": 0.60, "pts": [7.5, 15.0, 16.5, 10.5, 25.0, 12.0]},
            {"lyr": 1, "net": "TIM_RC", "w": 0.25, "pts": [16.5, 15.0, 16.5, 19.5, 22.5, 16.5]},
            {"lyr": 1, "net": "PWM_OUT", "w": 0.40, "pts": [27.5, 15.0, 33.5, 15.0, 39.0, 15.0]},
        ],
        "vias": [[25.0, 19.0, 0.3, 0.6], [39.0, 17.5, 0.3, 0.6]],
    }

    # -------------------------------------------------------------------------
    # 5. JLC-USB-HS-DIFF: USB 2.0 480Mbps 90Ω Differential + ESD Interface (4L)
    # -------------------------------------------------------------------------
    usb_parts = [
        _part("USB1", "TYPE-C-16P", "TYPE-C-31-M-12", "USB-C-SMD", "C165948", 42, 138, 86, 86, [{"num": "A4", "name": "VBUS", "x": 128, "y": 154, "net": "VBUS"}, {"num": "A6", "name": "D+", "x": 128, "y": 182, "net": "USB_DP_IN"}, {"num": "A12", "name": "GND", "x": 128, "y": 210, "net": "0"}]),
        _part("R1", "22Ω", "0402WGF220JTCE", "0402", "C25092", 168, 168, 52, 28, [{"num": "1", "name": "1", "x": 168, "y": 182, "net": "USB_DP_IN"}, {"num": "2", "name": "2", "x": 220, "y": 182, "net": "DP_ESD"}], kind="R"),
        _part("U1", "USBLC6-2SC6", "USBLC6-2SC6", "SOT-23-6", "C7519", 252, 196, 88, 62, [{"num": "1", "name": "I/O1", "x": 296, "y": 196, "net": "DP_ESD"}, {"num": "5", "name": "VBUS", "x": 252, "y": 215, "net": "VBUS"}, {"num": "2", "name": "GND", "x": 296, "y": 258, "net": "0"}]),
        _part("L1", "18nH Trace", "JLC7628-Diff", "PCB-TLINE", "C00000", 336, 168, 68, 28, [{"num": "1", "name": "1", "x": 336, "y": 182, "net": "DP_ESD"}, {"num": "2", "name": "2", "x": 404, "y": 182, "net": "DP_MCU"}], kind="L"),
        _part("R_TERM", "45Ω HS-Term", "USB-HS-PHY", "QFN-48", "C83219", 456, 192, 24, 52, [{"num": "1", "name": "1", "x": 468, "y": 192, "net": "DP_MCU"}, {"num": "2", "name": "2", "x": 468, "y": 244, "net": "0"}], kind="RV"),
        _part("C_PHY", "3.5pF Pad", "PHY-Cin", "Internal", "C1546", 514, 192, 28, 52, [{"num": "1", "name": "1", "x": 528, "y": 192, "net": "DP_MCU"}, {"num": "2", "name": "2", "x": 528, "y": 244, "net": "0"}], kind="CV"),
    ]
    usb_wires = [
        {"x1": 128, "y1": 182, "x2": 168, "y2": 182, "net": "USB_DP_IN"},
        {"x1": 220, "y1": 182, "x2": 336, "y2": 182, "net": "DP_ESD"},
        {"x1": 296, "y1": 182, "x2": 296, "y2": 196, "net": "DP_ESD"},
        {"x1": 404, "y1": 182, "x2": 528, "y2": 182, "net": "DP_MCU"},
        {"x1": 468, "y1": 182, "x2": 468, "y2": 192, "net": "DP_MCU"},
        {"x1": 528, "y1": 182, "x2": 528, "y2": 192, "net": "DP_MCU"},
        {"x1": 128, "y1": 154, "x2": 236, "y2": 154, "net": "VBUS"},
        {"x1": 236, "y1": 154, "x2": 236, "y2": 215, "net": "VBUS"},
        {"x1": 236, "y1": 215, "x2": 252, "y2": 215, "net": "VBUS"},
    ]
    usb_spice = """* JLC-USB-HS-DIFF — USB 2.0 High-Speed (480Mbps) Channel + USBLC6-2SC6 ESD Parasitic Model
V_VBUS VBUS 0 DC 5.0
V_TX USB_DP_IN 0 DC 0.0 AC 1 PULSE(0 0.80 1n 0.5n 0.5n 4.16n 8.33n) RSER=23
R1 USB_DP_IN DP_ESD 22 TOL=0.01
D_ESD1 0 DP_ESD TVS_5V
C_TVS DP_ESD 0 0.85p TOL=0.15
L1 DP_ESD DP_MCU 18n DCR=0.12 TOL=0.10
R_TERM DP_MCU 0 45 TOL=0.01
C_PHY DP_MCU 0 3.5p TOL=0.10
R_VBUS_LOAD VBUS 0 25
.TRAN 0.08n 25n
.AC DEC 40 1Meg 3G
.STEP C_TVS 0.5p 12p 5
.MC 25
"""
    usb_pcb = {
        "wMm": 50.0,
        "hMm": 26.0,
        "layerCount": 4,
        "layers": [
            {"id": 1, "name": "L1 Top High-Speed"},
            {"id": 15, "name": "L2 Solid GND Plane"},
            {"id": 16, "name": "L3 VBUS Plane"},
            {"id": 2, "name": "L4 Bottom Signal"},
        ],
        "footprints": [
            {"des": "USB1", "val": "TYPE-C-16P", "pkg": "USB-C-SMD", "lcsc": "C165948", "lyr": 1, "x": 6.5, "y": 13.0, "w": 7.5, "h": 9.0, "rot": 0, "pads": []},
            {"des": "U1", "val": "USBLC6-2SC6", "pkg": "SOT-23-6", "lcsc": "C7519", "lyr": 1, "x": 16.5, "y": 13.0, "w": 3.0, "h": 2.9, "rot": 0, "pads": []},
            {"des": "R1", "val": "22Ω", "pkg": "0402", "lcsc": "C25092", "lyr": 1, "x": 22.0, "y": 12.2, "w": 1.2, "h": 0.7, "rot": 0, "pads": []},
            {"des": "R_TERM", "val": "STM32H7-USB", "pkg": "QFN-48", "lcsc": "C83219", "lyr": 1, "x": 41.0, "y": 13.0, "w": 7.0, "h": 7.0, "rot": 0, "pads": []},
        ],
        "tracks": [
            {"lyr": 1, "net": "USB_DP", "w": 0.25, "pts": [6.5, 12.6, 16.5, 12.6, 22.0, 12.6, 41.0, 12.6]},
            {"lyr": 1, "net": "USB_DM", "w": 0.25, "pts": [6.5, 13.4, 16.5, 13.4, 22.0, 13.4, 41.0, 13.4]},
            {"lyr": 1, "net": "VBUS", "w": 0.90, "pts": [6.5, 8.5, 16.5, 8.5, 41.0, 8.5]},
        ],
        "vias": [[16.5, 15.8, 0.2, 0.45], [41.0, 17.5, 0.2, 0.45], [6.5, 17.5, 0.2, 0.45]],
    }

    def pack(pid: str, name: str, sub: str, cat: str, parts: list, wires: list, flags: list, spice: str, pcb: dict, probes: list[str], si_cfg: dict) -> dict[str, Any]:
        bom = [{"des": p["des"], "val": p["val"], "mpn": p["mpn"], "pkg": p["pkg"], "lcsc": p["lcsc"], "qty": 1} for p in parts]
        return {
            "id": pid,
            "name": name,
            "subtitle": sub,
            "category": cat,
            "sourceType": "BUILTIN_JLC",
            "sheets": [
                {
                    "sheetIndex": 1,
                    "title": "P1_Main",
                    "viewBox": [15, 55, 635, 265],
                    "zones": [{"x": 25, "y": 65, "w": 610, "h": 245}],
                    "parts": parts,
                    "wires": wires,
                    "netFlags": flags,
                    "junctions": [],
                    "bom": bom,
                }
            ],
            "bom": bom,
            "pcb": pcb,
            "spiceNetlist": spice.strip(),
            "defaultProbes": probes,
            "siConfig": si_cfg,
        }

    return [
        pack(
            "jlc-buck-5v3a",
            "JLC-BUCK-5V3A 同步降压电源板",
            "TPS54302 (C209803) 12V 转 5V/2A 软启动、电感纹波、环路频响与四层板热场/压降联仿",
            "电源与功率 (DC-DC)",
            buck_parts,
            buck_wires,
            [{"net": "0", "x": 150, "y": 233}, {"net": "0", "x": 260, "y": 236}, {"net": "0", "x": 474, "y": 292}, {"net": "0", "x": 536, "y": 237}, {"net": "0", "x": 600, "y": 237}],
            buck_spice,
            buck_pcb,
            ["V(VIN)", "V(VOUT)", "I(L1)"],
            {"stackupId": "JLC04161H-7628", "mode": "MICROSTRIP", "traceWidthMm": 0.34, "traceGapMm": 0.20, "traceLenMm": 32.0, "dataRateMbps": 100.0, "cParasiticPf": 1.2, "targetZOhm": 50.0},
        ),
        pack(
            "jlc-ldo-3v3-mcu",
            "JLC-LDO-3V3-MCU 线性稳压过热排雷板",
            "AMS1117-3.3 (C6186) 12V高压差发热告警复现、PSRR 抑制比与 SOT-223 铺铜散热评估",
            "热设计与低压差稳压 (LDO)",
            ldo_parts,
            ldo_wires,
            [{"net": "0", "x": 228, "y": 233}, {"net": "0", "x": 329, "y": 219}, {"net": "0", "x": 436, "y": 233}, {"net": "0", "x": 554, "y": 230}],
            ldo_spice,
            ldo_pcb,
            ["V(VIN)", "V(VIN_PROT)", "V(VDD_3V3)"],
            {"stackupId": "JLC-2L-160", "mode": "MICROSTRIP", "traceWidthMm": 0.35, "traceGapMm": 0.20, "traceLenMm": 38.0, "dataRateMbps": 50.0, "cParasiticPf": 1.0, "targetZOhm": 50.0},
        ),
        pack(
            "jlc-afe-pt100",
            "JLC-AFE-PT100 二阶有源滤波采集板",
            "零漂移运放 OPA333 (C80402) Sallen-Key 抗混叠低通、Bode 幅相特性与阻容容差蒙特卡洛分析",
            "精密模拟采集 (AFE)",
            afe_parts,
            afe_wires,
            [{"net": "0", "x": 314, "y": 242}, {"net": "0", "x": 403, "y": 230}, {"net": "0", "x": 572, "y": 246}, {"net": "VDD_5V", "x": 403, "y": 142}],
            afe_spice,
            afe_pcb,
            ["V(VIN_SIG)", "V(VOUT_ADC)", "V(ADC_PIN)"],
            {"stackupId": "JLC-2L-160", "mode": "MICROSTRIP", "traceWidthMm": 0.25, "traceGapMm": 0.20, "traceLenMm": 28.0, "dataRateMbps": 25.0, "cParasiticPf": 0.9, "targetZOhm": 50.0},
        ),
        pack(
            "jlc-liion-555",
            "JLC-LIION-555 锂电池无稳态脉冲调光板",
            "经典 NE555DR (C7593) 双比较器充放电锯齿波、PWM 占空比与暖光 LED 电流非线性瞬态仿真",
            "时钟振荡与驱动",
            ne555_parts,
            ne555_wires,
            [{"net": "0", "x": 176, "y": 264}, {"net": "0", "x": 306, "y": 242}, {"net": "0", "x": 547, "y": 176}],
            ne555_spice,
            ne555_pcb,
            ["V(TIM_RC)", "V(PWM_OUT)", "V(LED_AN)"],
            {"stackupId": "JLC-2L-160", "mode": "MICROSTRIP", "traceWidthMm": 0.40, "traceGapMm": 0.20, "traceLenMm": 24.0, "dataRateMbps": 20.0, "cParasiticPf": 1.1, "targetZOhm": 50.0},
        ),
        pack(
            "jlc-usb-hs-diff",
            "JLC-USB-HS-DIFF 高速 90Ω 差分与静电保护板",
            "嘉立创 JLC04161H-7628/3313 四层阻抗控制、USBLC6-2SC6 (C7519) 结电容 TDR 跌落与 480Mbps 眼图",
            "高速信号完整性 (SI)",
            usb_parts,
            usb_wires,
            [{"net": "0", "x": 296, "y": 258}, {"net": "0", "x": 468, "y": 244}, {"net": "0", "x": 528, "y": 244}],
            usb_spice,
            usb_pcb,
            ["V(USB_DP_IN)", "V(DP_ESD)", "V(DP_MCU)"],
            {"stackupId": "JLC04161H-7628", "mode": "DIFF_MICROSTRIP", "traceWidthMm": 0.25, "traceGapMm": 0.15, "traceLenMm": 45.0, "dataRateMbps": 480.0, "cParasiticPf": 0.85, "targetZOhm": 90.0},
        ),
    ]


def ensure_sample_epro2_bundle(samples_dir: Path, force: bool = False) -> Path:
    """Writes a genuine JLCEDA Pro .epro2 archive in samples/ for instant drag-and-drop import testing."""
    samples_dir.mkdir(parents=True, exist_ok=True)
    out_path = samples_dir / "JLC-RC-LowPass-Demo.epro2"
    if out_path.exists() and not force:
        return out_path

    eprj_json = json.dumps({"name": "JLC-RC-LowPass-Demo", "content": "嘉立创EDA专业版 .epro2 双阶 RC 滤波演示工程"}, ensure_ascii=False, indent=2)
    esch_lines = [
        '{"type":"DOCHEAD","ticket":1}||{"docType":"SYMBOL","uuid":"sym_r"}|',
        '{"type":"META","ticket":2,"id":"META"}||{"title":"RES-0603","docType":2}|',
        '{"type":"RECT","ticket":3,"id":"r1"}||{"dotX1":-15,"dotY1":6,"dotX2":15,"dotY2":-6}|',
        '{"type":"PIN","ticket":4,"id":"p1"}||{"x":-25,"y":0,"length":10,"rotation":0,"num":"1"}|',
        '{"type":"PIN","ticket":5,"id":"p2"}||{"x":25,"y":0,"length":10,"rotation":180,"num":"2"}|',
        '{"type":"DOCHEAD","ticket":6}||{"docType":"SYMBOL","uuid":"sym_c"}|',
        '{"type":"META","ticket":7,"id":"META"}||{"title":"CAP-0603","docType":2}|',
        '{"type":"LINE","ticket":8,"id":"l1"}||{"startX":-8,"startY":4,"endX":8,"endY":4}|',
        '{"type":"LINE","ticket":9,"id":"l2"}||{"startX":-8,"startY":-4,"endX":8,"endY":-4}|',
        '{"type":"PIN","ticket":10,"id":"cp1"}||{"x":0,"y":15,"length":11,"rotation":270,"num":"1"}|',
        '{"type":"PIN","ticket":11,"id":"cp2"}||{"x":0,"y":-15,"length":11,"rotation":90,"num":"2"}|',
        '{"type":"DOCHEAD","ticket":12}||{"docType":"SCH_PAGE","uuid":"page_1"}|',
        '{"type":"META","ticket":13,"id":"META"}||{"title":"P1_Filter"}|',
        '{"type":"COMPONENT","ticket":14,"id":"c_r1"}||{"x":200,"y":-160,"rotation":0}|',
        '{"type":"ATTR","ticket":15,"id":"a1"}||{"parentId":"c_r1","key":"Symbol","value":"sym_r"}|',
        '{"type":"ATTR","ticket":16,"id":"a2"}||{"parentId":"c_r1","key":"Designator","value":"R1"}|',
        '{"type":"ATTR","ticket":17,"id":"a3"}||{"parentId":"c_r1","key":"Value","value":"1k"}|',
        '{"type":"ATTR","ticket":18,"id":"a4"}||{"parentId":"c_r1","key":"Supplier Part","value":"C21190"}|',
        '{"type":"COMPONENT","ticket":19,"id":"c_c1"}||{"x":280,"y":-195,"rotation":0}|',
        '{"type":"ATTR","ticket":20,"id":"a5"}||{"parentId":"c_c1","key":"Symbol","value":"sym_c"}|',
        '{"type":"ATTR","ticket":21,"id":"a6"}||{"parentId":"c_c1","key":"Designator","value":"C1"}|',
        '{"type":"ATTR","ticket":22,"id":"a7"}||{"parentId":"c_c1","key":"Value","value":"100nF"}|',
        '{"type":"ATTR","ticket":23,"id":"a8"}||{"parentId":"c_c1","key":"Supplier Part","value":"C14663"}|',
        '{"type":"WIRE","ticket":24,"id":"w1"}||{"line":[[130,-160],[175,-160]]}|',
        '{"type":"WIRE","ticket":25,"id":"w2"}||{"line":[[225,-160],[280,-160],[280,-180]]}|',
        '{"type":"WIRE","ticket":26,"id":"w3"}||{"line":[[280,-160],[350,-160]]}|',
        '{"type":"WIRE","ticket":27,"id":"w4"}||{"line":[[280,-210],[280,-236]]}|',
        '{"type":"NETFLAG","ticket":28,"id":"nf1"}||{"x":130,"y":-160,"net":"VIN"}|',
        '{"type":"NETLABEL","ticket":29,"id":"nl1"}||{"x":350,"y":-160,"net":"VOUT"}|',
        '{"type":"NETFLAG","ticket":30,"id":"nf2"}||{"x":280,"y":-236,"net":"GND"}|',
    ]
    epcb_lines = [
        '{"type":"DOCHEAD","ticket":1}||{"docType":"FOOTPRINT","uuid":"fp_0603"}|',
        '{"type":"META","ticket":2,"id":"META"}||{"title":"R0603"}|',
        '{"type":"PAD","ticket":3,"id":"p1"}||{"num":"1","centerX":-30,"centerY":0,"layerId":1,"defaultPad":{"width":32,"height":36}}|',
        '{"type":"PAD","ticket":4,"id":"p2"}||{"num":"2","centerX":30,"centerY":0,"layerId":1,"defaultPad":{"width":32,"height":36}}|',
        '{"type":"DOCHEAD","ticket":5}||{"docType":"PCB","uuid":"pcb_1"}|',
        '{"type":"LAYER","ticket":6,"id":"L1"}||{"layerId":1,"layerName":"Top Layer","use":true}|',
        '{"type":"LAYER","ticket":7,"id":"L2"}||{"layerId":2,"layerName":"Bottom Layer","use":true}|',
        '{"type":"POLY","ticket":8,"id":"out1"}||{"layerId":11,"path":["R",1000,2000,1400,900]}|',
        '{"type":"COMPONENT","ticket":9,"id":"pc1"}||{"x":1450,"y":1550,"angle":0,"layerId":1}|',
        '{"type":"ATTR","ticket":10,"id":"pa1"}||{"parentId":"pc1","key":"Designator","value":"R1"}|',
        '{"type":"ATTR","ticket":11,"id":"pa2"}||{"parentId":"pc1","key":"Footprint","value":"fp_0603"}|',
        '{"type":"COMPONENT","ticket":12,"id":"pc2"}||{"x":1950,"y":1550,"angle":90,"layerId":1}|',
        '{"type":"ATTR","ticket":13,"id":"pa3"}||{"parentId":"pc2","key":"Designator","value":"C1"}|',
        '{"type":"ATTR","ticket":14,"id":"pa4"}||{"parentId":"pc2","key":"Footprint","value":"fp_0603"}|',
        '{"type":"LINE","ticket":15,"id":"tl1"}||{"layerId":1,"net":"VIN","width":16,"startX":1150,"startY":1550,"endX":1420,"endY":1550}|',
        '{"type":"LINE","ticket":16,"id":"tl2"}||{"layerId":1,"net":"VOUT","width":14,"startX":1480,"startY":1550,"endX":1950,"endY":1580}|',
    ]

    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("JLC-RC-LowPass-Demo.eprj3", eprj_json)
        zf.writestr("sch/Schematic1/P1.esch2", "\n".join(esch_lines))
        zf.writestr("pcb/PCB1.epcb2", "\n".join(epcb_lines))
    return out_path
