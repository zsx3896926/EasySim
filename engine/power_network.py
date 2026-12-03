#!/usr/bin/env python3
"""
EasySim Hierarchical DC Power Network Solver.
Computes regulator output setpoints directly from schematic feedback divider
resistors and datasheet Vref, checks LDO dropout, and solves bottom-up power
flow, inductor DCR/conduction losses, efficiency, and energy balance.
"""
from __future__ import annotations

import re
from collections import defaultdict
from typing import Any

from engine.power_tree import GND_SET, _infer_explicit_rail_voltage, _infer_rail_voltage

VREF_TABLE: dict[str, float] = {
    "TPS54560": 0.8, "TPS54302": 0.596, "MP2315": 0.791, "SY8089": 0.6,
    "MP1584": 0.8, "TPS5430": 1.221, "LM2596": 1.23, "SY8113": 0.6,
    "SY8088": 0.6, "SY8009": 0.6, "SY8303": 0.8, "MP1470": 0.8,
    "MP1471": 0.8, "MP2359": 0.81, "MP2155": 0.6, "MP2143": 0.6,
    "MP2307": 0.925, "MP9943": 0.8, "TLV62569": 0.6, "TPS62130": 0.8,
    "TPS63020": 0.5, "TPS562201": 0.768, "TPS563201": 0.768, "TPS54331": 0.8,
    "TPS54202": 0.596, "TPS54325": 0.8, "TPS54225": 0.8, "ETA3410": 0.6,
    "ETA1471": 0.8, "MT2492": 0.6, "MT3608": 0.6, "XL4015": 1.25,
    "RY8310": 0.8, "RT8259": 0.8, "JW5068": 0.8, "JW5026": 0.8,
    "LP3220": 0.6, "SGM6132": 0.8, "LMR14030": 0.8, "TPS51200": 0.5,
    "TPS65217": 0.6, "AXP209": 0.7, "RK809": 0.6, "RK806": 0.6,
    "AMS1117": 1.25, "TLV1117": 1.25, "ME6211": 0.6, "RT9013": 0.6,
    "XC6206": 1.0, "HT7333": 3.3, "AP2112": 0.8, "LP5907": 1.2,
    "TPS7A02": 1.2, "SGM2019": 0.6,
}

REG_PARAMS: dict[str, dict[str, Any]] = {
    "TPS54560": {"sync": False, "rHsOhm": 0.09, "rLsOhm": 0.0, "fswHz": 600e3, "iqA": 0.000146, "trTfNs": 10.0, "vfDiode": 0.45, "thetaJaCW": 42.0, "pfm": False, "vref": 0.8, "source": "TI TPS54560 datasheet (non-sync, Rds(on)=90mOhm, 600kHz)"},
    "TPS54302": {"sync": True, "rHsOhm": 0.098, "rLsOhm": 0.06, "fswHz": 400e3, "iqA": 0.000045, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 68.0, "pfm": False, "vref": 0.596, "source": "TI TPS54302 datasheet (sync, HS=98mOhm/LS=60mOhm, 400kHz)"},
    "MP2315": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.04, "fswHz": 500e3, "iqA": 0.00055, "trTfNs": 20.0, "vfDiode": 0.0, "thetaJaCW": 90.0, "pfm": False, "vref": 0.791, "source": "MPS MP2315 datasheet (sync, HS=90mOhm/LS=40mOhm, 500kHz)"},
    "SY8089": {"sync": True, "rHsOhm": 0.11, "rLsOhm": 0.08, "fswHz": 1.5e6, "iqA": 0.000055, "trTfNs": 6.0, "vfDiode": 0.0, "thetaJaCW": 100.0, "pfm": False, "vref": 0.6, "source": "Silergy SY8089A approx datasheet (sync, 110/80mOhm, 1.5MHz)"},
    "SY8113": {"sync": True, "rHsOhm": 0.10, "rLsOhm": 0.07, "fswHz": 500e3, "iqA": 0.00004, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 90.0, "pfm": True, "vref": 0.6, "source": "Silergy SY8113 approximate datasheet"},
    "SY8088": {"sync": True, "rHsOhm": 0.12, "rLsOhm": 0.10, "fswHz": 1.5e6, "iqA": 0.000045, "trTfNs": 6.0, "vfDiode": 0.0, "thetaJaCW": 100.0, "pfm": True, "vref": 0.6, "source": "Silergy SY8088 approximate datasheet"},
    "SY8009": {"sync": True, "rHsOhm": 0.12, "rLsOhm": 0.08, "fswHz": 1.0e6, "iqA": 0.000055, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 100.0, "pfm": True, "vref": 0.6, "source": "Silergy SY8009 approximate datasheet"},
    "SY8303": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.05, "fswHz": 500e3, "iqA": 0.00020, "trTfNs": 12.0, "vfDiode": 0.0, "thetaJaCW": 80.0, "pfm": True, "vref": 0.8, "source": "Silergy SY8303 approximate datasheet"},
    "MP1470": {"sync": True, "rHsOhm": 0.12, "rLsOhm": 0.08, "fswHz": 500e3, "iqA": 0.00030, "trTfNs": 12.0, "vfDiode": 0.0, "thetaJaCW": 95.0, "pfm": True, "vref": 0.8, "source": "MPS MP1470 approximate datasheet"},
    "MP1471": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.06, "fswHz": 500e3, "iqA": 0.00020, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 90.0, "pfm": True, "vref": 0.8, "source": "MPS MP1471 approximate datasheet"},
    "MP2359": {"sync": False, "rHsOhm": 0.20, "rLsOhm": 0.0, "fswHz": 1.4e6, "iqA": 0.00050, "trTfNs": 10.0, "vfDiode": 0.45, "thetaJaCW": 100.0, "pfm": True, "vref": 0.81, "source": "MPS MP2359 approximate datasheet"},
    "MP2155": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.07, "fswHz": 1.5e6, "iqA": 0.00004, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 90.0, "pfm": True, "vref": 0.6, "source": "MPS MP2155 approximate datasheet"},
    "MP2143": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.04, "fswHz": 2.0e6, "iqA": 0.00004, "trTfNs": 6.0, "vfDiode": 0.0, "thetaJaCW": 85.0, "pfm": True, "vref": 0.6, "source": "MPS MP2143 approximate datasheet"},
    "MP2307": {"sync": True, "rHsOhm": 0.10, "rLsOhm": 0.10, "fswHz": 340e3, "iqA": 0.00045, "trTfNs": 15.0, "vfDiode": 0.0, "thetaJaCW": 80.0, "pfm": True, "vref": 0.925, "source": "MPS MP2307 approximate datasheet"},
    "MP9943": {"sync": True, "rHsOhm": 0.065, "rLsOhm": 0.03, "fswHz": 410e3, "iqA": 0.00050, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 65.0, "pfm": True, "vref": 0.8, "source": "MPS MP9943 approximate datasheet"},
    "TLV62569": {"sync": True, "rHsOhm": 0.12, "rLsOhm": 0.08, "fswHz": 1.5e6, "iqA": 0.000035, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 120.0, "pfm": True, "vref": 0.6, "source": "TI TLV62569 approximate datasheet"},
    "TPS62130": {"sync": True, "rHsOhm": 0.10, "rLsOhm": 0.07, "fswHz": 2.5e6, "iqA": 0.000017, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 60.0, "pfm": True, "vref": 0.8, "source": "TI TPS62130 approximate datasheet"},
    "TPS63020": {"sync": True, "rHsOhm": 0.10, "rLsOhm": 0.07, "fswHz": 2.4e6, "iqA": 0.000025, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 55.0, "pfm": True, "vref": 0.5, "source": "TI TPS63020 approximate datasheet"},
    "TPS562201": {"sync": True, "rHsOhm": 0.08, "rLsOhm": 0.05, "fswHz": 580e3, "iqA": 0.00045, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 70.0, "pfm": True, "vref": 0.768, "source": "TI TPS562201 approximate datasheet"},
    "TPS563201": {"sync": True, "rHsOhm": 0.08, "rLsOhm": 0.05, "fswHz": 580e3, "iqA": 0.00045, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 65.0, "pfm": True, "vref": 0.768, "source": "TI TPS563201 approximate datasheet"},
    "TPS54331": {"sync": False, "rHsOhm": 0.15, "rLsOhm": 0.0, "fswHz": 570e3, "iqA": 0.00040, "trTfNs": 10.0, "vfDiode": 0.45, "thetaJaCW": 75.0, "pfm": False, "vref": 0.8, "source": "TI TPS54331 approximate datasheet"},
    "TPS54202": {"sync": True, "rHsOhm": 0.10, "rLsOhm": 0.06, "fswHz": 500e3, "iqA": 0.000045, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 65.0, "pfm": True, "vref": 0.596, "source": "TI TPS54202 approximate datasheet"},
    "TPS54325": {"sync": True, "rHsOhm": 0.08, "rLsOhm": 0.04, "fswHz": 600e3, "iqA": 0.00060, "trTfNs": 12.0, "vfDiode": 0.0, "thetaJaCW": 65.0, "pfm": True, "vref": 0.8, "source": "TI TPS54325 approximate datasheet"},
    "TPS54225": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.05, "fswHz": 600e3, "iqA": 0.00060, "trTfNs": 12.0, "vfDiode": 0.0, "thetaJaCW": 70.0, "pfm": True, "vref": 0.8, "source": "TI TPS54225 approximate datasheet"},
    "ETA3410": {"sync": True, "rHsOhm": 0.08, "rLsOhm": 0.04, "fswHz": 1.0e6, "iqA": 0.00003, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 90.0, "pfm": True, "vref": 0.6, "source": "ETA ETA3410 approximate datasheet"},
    "ETA1471": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.05, "fswHz": 500e3, "iqA": 0.00015, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 85.0, "pfm": True, "vref": 0.8, "source": "ETA ETA1471 approximate datasheet"},
    "MT2492": {"sync": True, "rHsOhm": 0.10, "rLsOhm": 0.06, "fswHz": 1.0e6, "iqA": 0.00005, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 100.0, "pfm": True, "vref": 0.6, "source": "Aerosemi MT2492 approximate datasheet"},
    "MT3608": {"sync": False, "rHsOhm": 0.10, "rLsOhm": 0.0, "fswHz": 1.2e6, "iqA": 0.00010, "trTfNs": 10.0, "vfDiode": 0.45, "thetaJaCW": 100.0, "pfm": True, "vref": 0.6, "source": "Aerosemi MT3608 approximate boost datasheet"},
    "XL4015": {"sync": False, "rHsOhm": 0.05, "rLsOhm": 0.0, "fswHz": 180e3, "iqA": 0.00200, "trTfNs": 20.0, "vfDiode": 0.5, "thetaJaCW": 50.0, "pfm": False, "vref": 1.25, "source": "XLSEMI XL4015 approximate datasheet"},
    "RY8310": {"sync": True, "rHsOhm": 0.08, "rLsOhm": 0.05, "fswHz": 500e3, "iqA": 0.00005, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 85.0, "pfm": True, "vref": 0.8, "source": "Ruiyuan RY8310 approximate datasheet"},
    "RT8259": {"sync": False, "rHsOhm": 0.20, "rLsOhm": 0.0, "fswHz": 1.4e6, "iqA": 0.00030, "trTfNs": 10.0, "vfDiode": 0.45, "thetaJaCW": 100.0, "pfm": True, "vref": 0.8, "source": "Richtek RT8259 approximate datasheet"},
    "JW5068": {"sync": True, "rHsOhm": 0.07, "rLsOhm": 0.04, "fswHz": 500e3, "iqA": 0.00012, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 70.0, "pfm": True, "vref": 0.8, "source": "Joulwatt JW5068 approximate datasheet"},
    "JW5026": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.05, "fswHz": 500e3, "iqA": 0.00020, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 80.0, "pfm": True, "vref": 0.8, "source": "Joulwatt JW5026 approximate datasheet"},
    "LP3220": {"sync": True, "rHsOhm": 0.10, "rLsOhm": 0.08, "fswHz": 1.5e6, "iqA": 0.00004, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 100.0, "pfm": True, "vref": 0.6, "source": "Lowpower LP3220 approximate datasheet"},
    "SGM6132": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.05, "fswHz": 500e3, "iqA": 0.00050, "trTfNs": 10.0, "vfDiode": 0.0, "thetaJaCW": 80.0, "pfm": True, "vref": 0.8, "source": "SG Micro SGM6132 approximate datasheet"},
    "LMR14030": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.05, "fswHz": 500e3, "iqA": 0.00004, "trTfNs": 12.0, "vfDiode": 0.0, "thetaJaCW": 60.0, "pfm": False, "vref": 0.75, "source": "TI LMR14030 approximate datasheet"},
    "TPS51200": {"sync": True, "rHsOhm": 0.10, "rLsOhm": 0.06, "fswHz": 500e3, "iqA": 0.00050, "trTfNs": 12.0, "vfDiode": 0.0, "thetaJaCW": 70.0, "pfm": False, "vref": 0.5, "source": "TI TPS51200 approximate DDR tracking regulator datasheet"},
    "TPS65217": {"sync": True, "rHsOhm": 0.10, "rLsOhm": 0.06, "fswHz": 2.25e6, "iqA": 0.00020, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 45.0, "pfm": True, "vref": 0.6, "source": "TI TPS65217 PMIC approximate datasheet"},
    "AXP209": {"sync": True, "rHsOhm": 0.12, "rLsOhm": 0.08, "fswHz": 1.5e6, "iqA": 0.00015, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 50.0, "pfm": True, "vref": 0.7, "source": "X-Powers AXP209 PMIC approximate datasheet"},
    "RK809": {"sync": True, "rHsOhm": 0.09, "rLsOhm": 0.05, "fswHz": 2.0e6, "iqA": 0.00010, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 45.0, "pfm": True, "vref": 0.6, "source": "Rockchip RK809 PMIC approximate datasheet"},
    "RK806": {"sync": True, "rHsOhm": 0.08, "rLsOhm": 0.04, "fswHz": 2.0e6, "iqA": 0.00010, "trTfNs": 8.0, "vfDiode": 0.0, "thetaJaCW": 40.0, "pfm": True, "vref": 0.6, "source": "Rockchip RK806 PMIC approximate datasheet"},
    "AMS1117": {"sync": False, "rHsOhm": 0.0, "rLsOhm": 0.0, "fswHz": 0.0, "iqA": 0.005, "trTfNs": 0.0, "vfDiode": 0.0, "thetaJaCW": 60.0, "pfm": False, "vref": 1.25, "source": "AMS1117 LDO approximate datasheet"},
    "TLV1117": {"sync": False, "rHsOhm": 0.0, "rLsOhm": 0.0, "fswHz": 0.0, "iqA": 0.005, "trTfNs": 0.0, "vfDiode": 0.0, "thetaJaCW": 60.0, "pfm": False, "vref": 1.25, "source": "TI TLV1117 LDO approximate datasheet"},
    "ME6211": {"sync": False, "rHsOhm": 0.0, "rLsOhm": 0.0, "fswHz": 0.0, "iqA": 0.00004, "trTfNs": 0.0, "vfDiode": 0.0, "thetaJaCW": 120.0, "pfm": False, "vref": 0.6, "source": "Microne ME6211 LDO approximate datasheet"},
    "RT9013": {"sync": False, "rHsOhm": 0.0, "rLsOhm": 0.0, "fswHz": 0.0, "iqA": 0.00005, "trTfNs": 0.0, "vfDiode": 0.0, "thetaJaCW": 120.0, "pfm": False, "vref": 0.6, "source": "Richtek RT9013 LDO approximate datasheet"},
    "XC6206": {"sync": False, "rHsOhm": 0.0, "rLsOhm": 0.0, "fswHz": 0.0, "iqA": 0.00001, "trTfNs": 0.0, "vfDiode": 0.0, "thetaJaCW": 130.0, "pfm": False, "vref": 1.0, "source": "Torex XC6206 LDO approximate datasheet"},
    "HT7333": {"sync": False, "rHsOhm": 0.0, "rLsOhm": 0.0, "fswHz": 0.0, "iqA": 0.000004, "trTfNs": 0.0, "vfDiode": 0.0, "thetaJaCW": 130.0, "pfm": False, "vref": 3.3, "source": "Holtek HT7333 fixed LDO approximate datasheet"},
    "AP2112": {"sync": False, "rHsOhm": 0.0, "rLsOhm": 0.0, "fswHz": 0.0, "iqA": 0.000055, "trTfNs": 0.0, "vfDiode": 0.0, "thetaJaCW": 110.0, "pfm": False, "vref": 0.8, "source": "Diodes AP2112 LDO approximate datasheet"},
    "LP5907": {"sync": False, "rHsOhm": 0.0, "rLsOhm": 0.0, "fswHz": 0.0, "iqA": 0.000012, "trTfNs": 0.0, "vfDiode": 0.0, "thetaJaCW": 120.0, "pfm": False, "vref": 1.2, "source": "TI LP5907 LDO approximate datasheet"},
    "TPS7A02": {"sync": False, "rHsOhm": 0.0, "rLsOhm": 0.0, "fswHz": 0.0, "iqA": 0.000001, "trTfNs": 0.0, "vfDiode": 0.0, "thetaJaCW": 150.0, "pfm": False, "vref": 1.2, "source": "TI TPS7A02 LDO approximate datasheet"},
    "SGM2019": {"sync": False, "rHsOhm": 0.0, "rLsOhm": 0.0, "fswHz": 0.0, "iqA": 0.00003, "trTfNs": 0.0, "vfDiode": 0.0, "thetaJaCW": 120.0, "pfm": False, "vref": 0.6, "source": "SG Micro SGM2019 LDO approximate datasheet"},
}

DEFAULT_BUCK_PARAMS: dict[str, Any] = {
    "sync": True,
    "rHsOhm": 0.10,
    "rLsOhm": 0.08,
    "fswHz": 500e3,
    "iqA": 0.0005,
    "trTfNs": 15.0,
    "vfDiode": 0.0,
    "source": "Generic Buck approx (HS=100mOhm/LS=80mOhm, 500kHz)",
}


def _lookup_reg_params(
    mpn: str,
    des: str = "",
    user_overrides: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    u_mpn = (mpn or "").upper()
    matched_key = ""
    base = dict(DEFAULT_BUCK_PARAMS)
    for key, val in REG_PARAMS.items():
        if key in u_mpn:
            matched_key = key
            base = dict(val)
            break
    if user_overrides:
        ov = None
        for cand in (des, mpn, matched_key):
            if cand and cand in user_overrides and isinstance(user_overrides[cand], dict):
                ov = user_overrides[cand]
                break
        if ov is not None:
            for k, v in ov.items():
                base[k] = v
            base["source"] = str(ov.get("source") or "user")
    return base


def parse_resistance(val: str | None) -> float | None:
    """Parses resistance strings like 120kΩ, 22.1k, 4R7, 0Ω, 10K, 1M, 100 ohm into Ohms."""
    if not val:
        return None
    s = str(val).strip()
    is_meg = "M" in s and "mΩ" not in s and "mohm" not in s.lower() and not re.search(r"\dm\b", s)
    low = re.sub(r"[?\ufffd]+", "", s.lower().replace("Ω", "").replace("ω", "").replace("ohms", "").replace("ohm", "")).strip()
    if not low:
        return None
    # Pick first resistance token if annotation carries tolerance or wattage (e.g. "10k 1%")
    tok = low.split()[0]
    m_bs = re.match(r"^(\d+)([rkm])(\d+)$", tok)
    if m_bs:
        a, unit, b = m_bs.groups()
        base = float(f"{a}.{b}")
        if unit == "r":
            return base
        if unit == "k":
            return base * 1e3
        if unit == "m":
            return base * (1e6 if is_meg else 1e-3)
    m_num = re.match(r"^([0-9]+(?:\.[0-9]+)?)(meg|k|m|r)?$", tok)
    if not m_num:
        return None
    num = float(m_num.group(1))
    suf = m_num.group(2) or ""
    if suf == "k":
        return num * 1e3
    if suf == "meg":
        return num * 1e6
    if suf == "m":
        return num * (1e6 if is_meg else 1e-3)
    return num


def _lookup_vref(mpn: str) -> tuple[float | None, str]:
    up = str(mpn or "").upper()
    if "51200" in up:
        return None, "tracking"
    for key, vref in VREF_TABLE.items():
        if key in up:
            return vref, "vref"
    m_fix = re.search(r"-(\d+\.\d+)", up)
    if m_fix and any(k in up for k in ("1117", "LDO", "6211", "6206", "9013", "2112", "733", "736")):
        return float(m_fix.group(1)), "fixedPart"
    return None, "unknown"


def find_feedback_divider(project: dict[str, Any], edge: dict[str, Any]) -> dict[str, Any] | None:
    """
    Searches ONLY the regulator's own sheetIndex for top and bottom FB/REFIN resistors
    (critical because anonymous N0xx nets may merge unrelated pins across sheets).
    """
    sheets = project.get("sheets") or []
    sh_idx = int(edge.get("sheetIndex", 0))
    if not (0 <= sh_idx < len(sheets)):
        return None
    sheet = sheets[sh_idx]
    parts = sheet.get("parts") or []
    reg_des = str(edge.get("des") or "")
    mpn_up = str(edge.get("mpn") or "").upper()

    fb_net = str(edge.get("fbNet") or "").strip()
    if "51200" in mpn_up:
        reg_part = next((p for p in parts if str(p.get("des") or "") == reg_des), None)
        if reg_part:
            for pin in reg_part.get("pins") or []:
                if "REFIN" in str(pin.get("name") or "").upper():
                    rn = str(pin.get("net") or "").strip()
                    if rn and rn.upper() not in GND_SET:
                        fb_net = rn
                        break
    if not fb_net or fb_net.upper() in GND_SET:
        return None

    out_candidates = {str(edge.get("toRail") or "").upper(), str(edge.get("rawOutNet") or "").upper()}
    tops: list[dict[str, Any]] = []
    bots: list[dict[str, Any]] = []

    for p in parts:
        des = str(p.get("des") or "").strip()
        if not des.upper().startswith("R"):
            continue
        pins = p.get("pins") or []
        nets = [str(q.get("net") or "").strip() for q in pins]
        if fb_net not in nets:
            continue
        others = [n for n in nets if n != fb_net]
        if not others:
            continue
        other = others[0]
        r_ohm = parse_resistance(p.get("val"))
        if r_ohm is None:
            continue
        rec = {"des": des, "ohm": r_ohm, "otherNet": other, "val": str(p.get("val") or "")}
        if other.upper() in GND_SET:
            bots.append(rec)
        else:
            tops.append(rec)

    if not tops or not bots:
        return None

    tops.sort(key=lambda r: (0 if r["otherNet"].upper() in out_candidates else 1, r["des"]))
    top = tops[0]
    bot = bots[0]
    return {
        "fbNet": fb_net,
        "topDes": top["des"],
        "topOhm": round(top["ohm"], 3),
        "botDes": bot["des"],
        "botOhm": round(bot["ohm"], 3),
        "topNet": top["otherNet"],
    }


def _extract_inductor_dcrs(netlist_text: str) -> dict[str, float]:
    dcr_map: dict[str, float] = {}
    for raw in (netlist_text or "").splitlines():
        s = raw.strip()
        if not s or not s.upper().startswith("L"):
            continue
        toks = s.split()
        m = re.search(r"\bDCR=([0-9.eE+-]+)", s, re.I)
        if m:
            try:
                dcr_map[toks[0].upper()] = float(m.group(1))
            except ValueError:
                pass
    return dcr_map


def _find_vldoin_net(project: dict[str, Any], edge: dict[str, Any]) -> str:
    sheets = project.get("sheets") or []
    sh_idx = int(edge.get("sheetIndex", 0))
    if 0 <= sh_idx < len(sheets):
        for p in sheets[sh_idx].get("parts") or []:
            if str(p.get("des") or "") == str(edge.get("des") or ""):
                for pin in p.get("pins") or []:
                    if "VLDOIN" in str(pin.get("name") or "").upper():
                        n = str(pin.get("net") or "").strip()
                        if n and n.upper() not in GND_SET:
                            return n
    return str(edge.get("fromRail") or "")


def solve_power_network(
    project: dict[str, Any],
    power_tree: dict[str, Any] | None,
    rail_loads_w: dict[str, float] | None = None,
    root_voltages: dict[str, float] | None = None,
    regulator_params: dict[str, dict[str, Any]] | None = None,
    reg_temps_c: dict[str, float] | None = None,
) -> dict[str, Any]:
    """
    Computes regulator output setpoints (divider/Vref/fixed/tracking) and propagates
    bottom-up current, power losses, efficiency, and global energy balance.
    """
    pt = power_tree or {}
    edges = list(pt.get("edges") or [])
    rail_stage_map = {str(r.get("name")): int(r.get("stage", 1)) for r in (pt.get("rails") or []) if r.get("name")}
    user_loads = rail_loads_w or {}
    user_roots = root_voltages or {}
    dcr_map = _extract_inductor_dcrs(str(project.get("spiceNetlist") or ""))

    rails_out: dict[str, dict[str, Any]] = {}
    to_names = {str(e.get("toRail") or "") for e in edges if e.get("toRail")}
    for e in edges:
        fr = str(e.get("fromRail") or "").strip()
        if fr and fr not in to_names and fr not in rails_out:
            if fr in user_roots:
                rv = float(user_roots[fr])
                rsrc = "user"
            else:
                rv = float(e.get("fromV") or _infer_rail_voltage(fr, "", None) or 12.0)
                rsrc = "rootAssumption"
            rails_out[fr] = {"voltageV": round(rv, 3), "voltageSource": rsrc}

    reg_specs: list[dict[str, Any]] = []
    seen_load_rails: set[str] = set()
    for e in edges:
        des = str(e.get("des") or "")
        mpn = str(e.get("mpn") or "")
        topo = str(e.get("topology") or "BUCK").upper()
        fr = str(e.get("fromRail") or "")
        tr = str(e.get("toRail") or "")
        v_name = float(e.get("toV") or _infer_rail_voltage(tr, mpn, None) or 3.3)
        vref, ref_kind = _lookup_vref(mpn)
        divider = find_feedback_divider(project, e)

        v_set = v_name
        v_set_src = "name"
        ratio = 0.5
        vldoin_net = _find_vldoin_net(project, e) if ref_kind == "tracking" else fr

        if ref_kind == "tracking":
            if divider and (divider["topOhm"] + divider["botOhm"]) > 0:
                ratio = divider["botOhm"] / (divider["topOhm"] + divider["botOhm"])
            v_ref_base = rails_out.get(vldoin_net, {}).get("voltageV") or float(e.get("fromV") or v_name * 2.0)
            v_set = round(v_ref_base * ratio, 3)
            v_set_src = "tracking"
        elif ref_kind == "fixedPart" and vref is not None:
            v_set = round(vref, 3)
            v_set_src = "fixedPart"
        elif divider and vref is not None and divider["botOhm"] > 0:
            v_set = round(vref * (1.0 + divider["topOhm"] / divider["botOhm"]), 3)
            v_set_src = "fbDivider"

        if tr in user_loads:
            load_w = float(user_loads[tr])
            load_src = "user"
        elif tr not in seen_load_rails:
            load_w = float(e.get("estPowerW") or 0.35)
            load_src = str(e.get("loadSource") or "default")
        else:
            load_w = 0.0
            load_src = "shared"
        seen_load_rails.add(tr)

        dcr = 0.04
        for bdes in e.get("bridgeDes") or []:
            if str(bdes).upper() in dcr_map:
                dcr = dcr_map[str(bdes).upper()]
                break

        reg_specs.append({
            "des": des,
            "mpn": mpn,
            "topology": topo,
            "fromRail": fr,
            "toRail": tr,
            "vldoinNet": vldoin_net,
            "vName": round(v_name, 3),
            "vDesignTarget": _infer_explicit_rail_voltage(tr),
            "vSet": round(v_set, 3),
            "vSetSource": v_set_src,
            "divider": divider,
            "vref": vref,
            "ratio": ratio,
            "refKind": ref_kind,
            "loadW": load_w,
            "loadSource": load_src,
            "dcr": dcr,
            "regParams": _lookup_reg_params(mpn, des, regulator_params),
            "lossModel": {},
            "stage": rail_stage_map.get(tr, 1),
            "pInW": 0.0,
            "pOutW": 0.0,
            "pLossW": 0.0,
            "iOutA": 0.0,
            "efficiency": 0.0,
            "vIn": float(e.get("fromV") or 12.0),
            "dropout": False,
        })
        if tr:
            rails_out[tr] = {"voltageV": round(v_set, 3), "voltageSource": "powerNet"}

    # Sort descending by stage for bottom-up power aggregation
    reg_specs.sort(key=lambda r: (-r["stage"], r["des"]))

    for _ in range(8):
        changed = False
        # Recompute voltages top-down first (handles tracking LDOs & LDO dropout)
        for reg in sorted(reg_specs, key=lambda r: (r["stage"], r["des"])):
            v_in = float(rails_out.get(reg["fromRail"], {}).get("voltageV") or reg["vIn"])
            reg["vIn"] = round(v_in, 3)
            target_v = reg["vSet"]
            if reg["refKind"] == "tracking":
                v_ref_in = float(rails_out.get(reg["vldoinNet"], {}).get("voltageV") or v_in)
                target_v = round(v_ref_in * reg["ratio"], 3)
                reg["vSet"] = target_v
            if reg["topology"] == "LDO":
                drop_min = 1.1 if "1117" in reg["mpn"].upper() else 0.3
                if v_in - target_v < drop_min:
                    reg["dropout"] = True
                    target_v = max(0.1, round(v_in - drop_min, 3))
                    reg["vSet"] = target_v
                else:
                    reg["dropout"] = False
            if reg["toRail"] and abs(rails_out[reg["toRail"]]["voltageV"] - target_v) > 1e-4:
                rails_out[reg["toRail"]]["voltageV"] = target_v
                changed = True

        downstream_pin: dict[str, float] = defaultdict(float)
        for reg in reg_specs:
            downstream_pin[reg["fromRail"]] += reg["pInW"]

        # Recompute currents & losses bottom-up (with Tj temperature derating on Rds(on) & Cu DCR)
        temps_map = {str(k).upper(): float(v) for k, v in (reg_temps_c or {}).items()}
        for reg in reg_specs:
            v_out = max(0.15, float(rails_out.get(reg["toRail"], {}).get("voltageV") or reg["vSet"]))
            v_in = float(reg["vIn"])
            p_out = reg["loadW"] + downstream_pin.get(reg["toRail"], 0.0)
            i_out = p_out / v_out
            tj_c = temps_map.get(str(reg["des"]).upper(), 25.0)
            si_scale = max(0.75, 1.0 + 0.0045 * (tj_c - 25.0))
            cu_scale = max(0.75, 1.0 + 0.00393 * (tj_c - 25.0))
            rp = reg["regParams"]
            if reg["topology"] in ("BUCK", "PMIC"):
                duty = max(0.02, min(0.98, v_out / max(0.5, v_in)))
                r_hs = float(rp.get("rHsOhm", 0.10)) * si_scale
                r_ls = float(rp.get("rLsOhm", 0.08)) * si_scale
                dcr_eff = float(reg["dcr"]) * cu_scale
                fsw = float(rp.get("fswHz", 500e3))
                iq = float(rp.get("iqA", 0.0005))
                tr_tf = float(rp.get("trTfNs", 15.0))
                vf = float(rp.get("vfDiode", 0.45))
                is_sync = bool(rp.get("sync", True))
                conduction_w = (i_out ** 2) * (duty * r_hs + (1.0 - duty) * r_ls + dcr_eff)
                diode_w = (1.0 - duty) * i_out * vf if not is_sync else 0.0
                pfm_active = bool(rp.get("pfm", False)) and i_out < 0.12
                switching_w = 0.5 * v_in * i_out * (tr_tf * 1e-9) * fsw * 2.0
                if pfm_active:
                    switching_w *= 0.35
                quiescent_w = iq * v_in
                p_loss = conduction_w + diode_w + switching_w + quiescent_w
                reg["lossModel"] = {
                    "source": str(rp.get("source") or "datasheet"),
                    "conductionW": round(conduction_w, 4),
                    "switchingW": round(switching_w, 4),
                    "diodeW": round(diode_w, 4),
                    "quiescentW": round(quiescent_w, 4),
                    "thetaJaCW": float(rp.get("thetaJaCW", 80.0)),
                    "pfmActive": pfm_active,
                    "tJunctionUsedC": round(tj_c, 2),
                    "tempScaleRds": round(si_scale, 4),
                }
            else:
                conduction_w = max(0.0, v_in - v_out) * i_out
                iq = 0.005 if "1117" in reg["mpn"].upper() else 0.001
                quiescent_w = iq * v_in
                p_loss = conduction_w + quiescent_w
                ldo_src = (
                    "LDO 1117 datasheet approx (Iq=5mA)"
                    if "1117" in reg["mpn"].upper()
                    else "LDO/Tracking linear pass approx (Iq=1mA)"
                )
                reg["lossModel"] = {
                    "source": ldo_src,
                    "conductionW": round(conduction_w, 4),
                    "switchingW": 0.0,
                    "diodeW": 0.0,
                    "quiescentW": round(quiescent_w, 4),
                    "thetaJaCW": float(rp.get("thetaJaCW", 80.0)),
                    "pfmActive": False,
                    "tJunctionUsedC": round(tj_c, 2),
                    "tempScaleRds": 1.0,
                }
            p_in = p_out + p_loss
            eff = (p_out / p_in) if p_in > 1e-9 else 0.0
            if abs(reg["pInW"] - p_in) > 1e-4:
                changed = True
            reg["iOutA"] = round(i_out, 3)
            reg["pOutW"] = round(p_out, 3)
            reg["pLossW"] = round(p_loss, 3)
            reg["pInW"] = round(p_in, 3)
            reg["efficiency"] = round(eff, 4)

        if not changed:
            break

    total_load_w = round(sum(r["loadW"] for r in reg_specs), 3)
    total_loss_w = round(sum(r["pLossW"] for r in reg_specs), 3)
    root_input_w = round(sum(r["pInW"] for r in reg_specs if r["fromRail"] not in to_names), 3)
    bal_err_pct = round(
        abs(root_input_w - (total_load_w + total_loss_w)) / max(1e-6, root_input_w) * 100.0,
        4,
    ) if root_input_w > 0 else 0.0

    # Order regulator list cleanly by stage & designator for UI display
    reg_out = [
        {
            "des": r["des"],
            "mpn": r["mpn"],
            "topology": r["topology"],
            "fromRail": r["fromRail"],
            "toRail": r["toRail"],
            "vIn": r["vIn"],
            "vName": r["vName"],
            "vDesignTarget": r["vDesignTarget"],
            "vSet": r["vSet"],
            "vSetSource": r["vSetSource"],
            "divider": r["divider"],
            "vref": r["vref"],
            "iOutA": r["iOutA"],
            "pOutW": r["pOutW"],
            "pInW": r["pInW"],
            "pLossW": r["pLossW"],
            "efficiency": r["efficiency"],
            "loadSource": r["loadSource"],
            "dropout": r["dropout"],
            "lossModel": r["lossModel"],
        }
        for r in sorted(reg_specs, key=lambda x: (x["stage"], x["des"]))
    ]

    user_cnt = sum(1 for r in reg_out if r["loadSource"] == "user")
    assumptions = [
        "根电源输入默认采信网络命名标称电压 (如 VIN_12V=12V)，未考虑上游适配器带载跌落",
        (
            f"已由用户导入功耗表覆盖 {user_cnt}/{len(reg_out)} 路电源轨负载；其余路采用型号/BOM 查表估值"
            if user_cnt > 0
            else "数字 SoC/FPGA/存储负载功耗采用型号/BOM 查表估值，非实测电源轨电流"
        ),
        (
            "Buck 损耗采用器件手册 Rds(on)(Tj)/铜箔 DCR(Tj) 温漂反馈耦合、开关时间及静态电流计算，暂未含轻载 PFM 跳频"
            if reg_temps_c
            else "Buck 损耗采用器件手册 Rds(on)/电感 DCR 导通损耗、开关损耗(0.5*Vin*Iout*(tr+tf)*2*Fsw)、非同步二极管及静态电流计算，暂未含轻载 PFM 跳频"
        ),
    ]
    return {
        "rails": rails_out,
        "regulators": reg_out,
        "rootInputW": root_input_w,
        "totalLoadW": total_load_w,
        "totalLossW": total_loss_w,
        "energyBalanceErrPct": bal_err_pct,
        "assumptions": assumptions,
        "summary": (
            f"电源网络求解 {len(reg_out)} 路稳压器: 根输入 {root_input_w:.2f}W = "
            f"负载 {total_load_w:.2f}W + 稳压损耗 {total_loss_w:.2f}W (能量误差 {bal_err_pct:.3f}%)"
        ),
    }


def parse_workload_profile(
    raw_text: str, board_rails: list[str] | None = None
) -> dict[str, Any]:
    """
    Parses rail power CSV/TSV (including XPE/SoC exports) or JSON.
    Supports Supply/Rail plus Power, or Voltage multiplied by Current.
    """
    import json
    from difflib import SequenceMatcher

    txt = str(raw_text or "").strip()
    rail_loads: dict[str, float] = {}
    enable_timing: dict[str, float] = {}
    root_voltages: dict[str, float] = {}
    matched_mappings: dict[str, str] = {}

    if not txt:
        return {"railLoadsW": {}, "enableTimingMs": {}, "rootVoltages": {}, "parsedRails": 0, "parsedTimings": 0}

    if txt.startswith("{"):
        obj = json.loads(txt)
        for k, v in (obj.get("railLoadsW") or {}).items():
            try:
                val = float(v)
                if val >= 0.0:
                    rail_loads[str(k).strip()] = round(val, 4)
            except (TypeError, ValueError):
                pass
        for k, v in (obj.get("enableTimingMs") or {}).items():
            try:
                val = float(v)
                if val >= 0.0:
                    enable_timing[str(k).strip()] = round(val, 3)
            except (TypeError, ValueError):
                pass
        for k, v in (obj.get("rootVoltages") or {}).items():
            try:
                val = float(v)
                if val > 0.0:
                    root_voltages[str(k).strip()] = round(val, 4)
            except (TypeError, ValueError):
                pass
    else:
        header: list[str] = []
        for raw_ln in txt.splitlines():
            ln = raw_ln.strip()
            if not ln or ln.startswith("#"):
                continue
            cols = [c.strip() for c in re.split(r"[,;\t]+", ln)]
            if len(cols) < 2:
                continue
            low = [re.sub(r"[^a-z0-9]", "", c.lower()) for c in cols]

            def col(*names: str) -> int:
                return next((i for i, h in enumerate(low) if h in names), -1)

            if not header and col("supply", "rail", "railname", "net", "powerrail") >= 0:
                header = low
                continue
            if header:
                hcol = lambda *names: next(
                    (i for i, h in enumerate(header) if h in names), -1
                )
                i_rail = hcol("supply", "rail", "railname", "net", "powerrail")
                i_power = hcol("power", "powerw", "powerwatts", "w")
                i_volt = hcol("voltage", "voltagev", "volt", "v")
                i_curr = hcol("current", "currenta", "amps", "a")
                i_en = hcol("ennet", "enable", "enablenet")
                i_ms = hcol("enms", "enablems", "delayms")
                if i_rail < 0 or i_rail >= len(cols):
                    continue
                rail = cols[i_rail]

                def _num_val(raw_str: str, milli_unit: str, base_unit: str) -> float:
                    s = str(raw_str or "").strip()
                    mult = 1.0
                    if re.search(rf"{milli_unit}$", s, flags=re.IGNORECASE):
                        mult = 1e-3
                        s = re.sub(rf"{milli_unit}$", "", s, flags=re.IGNORECASE).strip()
                    elif re.search(rf"{base_unit}$", s, flags=re.IGNORECASE):
                        s = re.sub(rf"{base_unit}$", "", s, flags=re.IGNORECASE).strip()
                    return float(s) * mult

                try:
                    if i_power >= 0:
                        pw = _num_val(cols[i_power], "mw", "w")
                    elif i_volt >= 0 and i_curr >= 0:
                        pw = _num_val(cols[i_volt], "mv", "v") * _num_val(cols[i_curr], "ma", "a")
                    else:
                        pw = -1.0
                    if rail and pw >= 0.0:
                        rail_loads[rail] = round(pw, 4)
                except (ValueError, IndexError):
                    pass
                try:
                    if 0 <= i_en < len(cols) and i_ms >= 0:
                        ms = float(
                            re.sub(r"ms$", "", cols[i_ms], flags=re.IGNORECASE)
                        )
                        enable_timing[cols[i_en]] = round(ms, 3)
                except (ValueError, IndexError):
                    pass
                continue

            # Legacy two-or-more column rail,power_w[,en_net,en_ms] format.
            rail = cols[0]
            try:
                pw = float(re.sub(r"w$", "", cols[1], flags=re.IGNORECASE).strip())
                if rail and pw >= 0.0:
                    rail_loads[rail] = round(pw, 4)
            except ValueError:
                pass
            if len(cols) >= 4 and cols[2] and cols[3]:
                try:
                    ms = float(re.sub(r"ms$", "", cols[3], flags=re.IGNORECASE).strip())
                    if ms >= 0.0:
                        enable_timing[cols[2]] = round(ms, 3)
                except ValueError:
                    pass

    if board_rails:
        def _rail_sim(src_raw: str, cand_raw: str) -> float:
            src_n = re.sub(r"[^a-z0-9]", "", src_raw.lower())
            tgt_n = re.sub(r"[^a-z0-9]", "", str(cand_raw).lower())
            if not src_n or not tgt_n:
                return 0.0
            if src_n == tgt_n:
                return 1.0
            base = SequenceMatcher(None, src_n, tgt_n).ratio()
            if len(src_n) >= 4 and (src_n in tgt_n or tgt_n in src_n):
                shorter, longer = min(len(src_n), len(tgt_n)), max(len(src_n), len(tgt_n))
                return max(base, 0.78 + 0.2 * (shorter / longer))
            return base

        for source, load in list(rail_loads.items()):
            best = max(board_rails, key=lambda r: _rail_sim(source, str(r)))
            score = _rail_sim(source, str(best))
            if score >= 0.72:
                matched_mappings[source] = best
                if best != source and best not in rail_loads:
                    rail_loads.pop(source, None)
                    rail_loads[best] = load

    return {
        "railLoadsW": rail_loads,
        "enableTimingMs": enable_timing,
        "rootVoltages": root_voltages,
        "matchedMappings": matched_mappings,
        "parsedRails": len(rail_loads),
        "parsedTimings": len(enable_timing),
    }
