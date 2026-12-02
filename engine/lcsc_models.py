#!/usr/bin/env python3
"""
EasySim Authentic LCSC (立创商城) C-Number Component & SPICE Model Catalog.
Provides real part pricing, SMT basic/extended status, parasitic ESR/DCR,
junction-to-case thermal resistance, and calibrated SPICE model definitions.
"""
from __future__ import annotations

import re
from typing import Any

LCSC_CATALOG: dict[str, dict[str, Any]] = {
    "C209803": {
        "lcsc": "C209803",
        "mpn": "TPS54302DDCR",
        "pkg": "SOT-23-6",
        "family": "BUCK",
        "priceCny": 1.68,
        "basicPart": False,
        "rThetaJC": 38.0,
        "buckParams": {"freqHz": 400e3, "vref": 0.80, "ronHs": 0.085, "ronLs": 0.045},
    },
    "C354534": {
        "lcsc": "C354534",
        "mpn": "MP2359DJ-LF-Z",
        "pkg": "SOT-23-6",
        "family": "BUCK",
        "priceCny": 0.92,
        "basicPart": False,
        "rThetaJC": 40.0,
        "buckParams": {"freqHz": 1.4e6, "vref": 0.81, "ronHs": 0.24, "ronLs": 0.14},
    },
    "C5122557": {
        "lcsc": "C5122557",
        "mpn": "RY9121",
        "pkg": "SOT-23-6",
        "family": "BUCK",
        "priceCny": 0.42,
        "basicPart": True,
        "rThetaJC": 42.0,
        "buckParams": {"freqHz": 500e3, "vref": 0.80, "ronHs": 0.14, "ronLs": 0.08},
    },
    "C6186": {
        "lcsc": "C6186",
        "mpn": "AMS1117-3.3",
        "pkg": "SOT-223",
        "family": "LDO",
        "priceCny": 0.19,
        "basicPart": True,
        "rThetaJC": 18.0,
        "ldoParams": {"vout": 3.3, "iq": 5e-3, "rpass": 0.35},
    },
    "C1117": {
        "lcsc": "C1117",
        "mpn": "AMS1117-3.3",
        "pkg": "SOT-223",
        "family": "LDO",
        "priceCny": 0.19,
        "basicPart": True,
        "rThetaJC": 18.0,
        "ldoParams": {"vout": 3.3, "iq": 5e-3, "rpass": 0.35},
    },
    "C8678": {
        "lcsc": "C8678",
        "mpn": "SS34",
        "pkg": "SMA",
        "family": "DIODE",
        "priceCny": 0.11,
        "basicPart": True,
        "rThetaJC": 24.0,
        "spiceModelName": "SS34",
        "spiceModelDef": {"type": "D", "IS": 2.5e-5, "N": 1.18, "RS": 0.045},
    },
    "C22452": {
        "lcsc": "C22452",
        "mpn": "SS54",
        "pkg": "SMC",
        "family": "DIODE",
        "priceCny": 0.18,
        "basicPart": True,
        "rThetaJC": 18.0,
        "spiceModelName": "SS54",
        "spiceModelDef": {"type": "D", "IS": 4.2e-5, "N": 1.15, "RS": 0.028},
    },
    "C2150": {
        "lcsc": "C2150",
        "mpn": "1N4148W",
        "pkg": "SOD-123",
        "family": "DIODE",
        "priceCny": 0.04,
        "basicPart": True,
        "rThetaJC": 45.0,
        "spiceModelName": "1N4148",
        "spiceModelDef": {"type": "D", "IS": 2.5e-9, "N": 1.75, "RS": 0.56},
    },
    "C20917": {
        "lcsc": "C20917",
        "mpn": "AO3400A",
        "pkg": "SOT-23",
        "family": "NMOS",
        "priceCny": 0.09,
        "basicPart": True,
        "rThetaJC": 42.0,
        "spiceModelName": "AO3400A",
        "spiceModelDef": {"type": "NMOS", "VTO": 1.05, "KP": 8.5, "LAMBDA": 0.02, "RD": 0.026},
    },
    "C15127": {
        "lcsc": "C15127",
        "mpn": "AO3401A",
        "pkg": "SOT-23",
        "family": "PMOS",
        "priceCny": 0.11,
        "basicPart": True,
        "rThetaJC": 42.0,
        "spiceModelName": "AO3401A",
        "spiceModelDef": {"type": "PMOS", "VTO": -0.95, "KP": 5.2, "LAMBDA": 0.02, "RD": 0.045},
    },
    "C7593": {
        "lcsc": "C7593",
        "mpn": "NE555DR",
        "pkg": "SOIC-8",
        "family": "NE555",
        "priceCny": 0.28,
        "basicPart": True,
        "rThetaJC": 28.0,
    },
    "C80402": {
        "lcsc": "C80402",
        "mpn": "OPA333AIDBVR",
        "pkg": "SOT-23-5",
        "family": "OPAMP",
        "priceCny": 2.15,
        "basicPart": False,
        "rThetaJC": 45.0,
    },
    "C7972": {
        "lcsc": "C7972",
        "mpn": "LM358DR",
        "pkg": "SOIC-8",
        "family": "OPAMP",
        "priceCny": 0.22,
        "basicPart": True,
        "rThetaJC": 28.0,
    },
    "C15850": {
        "lcsc": "C15850",
        "mpn": "CL21A106KAYNNNE",
        "pkg": "0805",
        "family": "C",
        "val": "10u",
        "esrOhm": 0.022,
        "priceCny": 0.06,
        "basicPart": True,
        "rThetaJC": 35.0,
    },
    "C45783": {
        "lcsc": "C45783",
        "mpn": "CL21A226MAQNNNE",
        "pkg": "0805",
        "family": "C",
        "val": "22u",
        "esrOhm": 0.015,
        "priceCny": 0.11,
        "basicPart": True,
        "rThetaJC": 35.0,
    },
    "C377773": {
        "lcsc": "C377773",
        "mpn": "GRM21BR61A226ME44L",
        "pkg": "0805",
        "family": "C",
        "val": "22u",
        "esrOhm": 0.008,
        "priceCny": 0.16,
        "basicPart": False,
        "rThetaJC": 35.0,
    },
    "C167247": {
        "lcsc": "C167247",
        "mpn": "CL31A476MQHNNNE",
        "pkg": "1206",
        "family": "C",
        "val": "47u",
        "esrOhm": 0.007,
        "priceCny": 0.24,
        "basicPart": True,
        "rThetaJC": 25.0,
    },
    "C69492": {
        "lcsc": "C69492",
        "mpn": "SWPA6045S4R7NT",
        "pkg": "IND-6045",
        "family": "L",
        "val": "4.7u",
        "dcrOhm": 0.032,
        "priceCny": 0.38,
        "basicPart": True,
        "rThetaJC": 12.0,
    },
    "C20572": {
        "lcsc": "C20572",
        "mpn": "SWPA6045S100MT",
        "pkg": "IND-6045",
        "family": "L",
        "val": "10u",
        "dcrOhm": 0.055,
        "priceCny": 0.36,
        "basicPart": True,
        "rThetaJC": 12.0,
    },
    "C25803": {
        "lcsc": "C25803",
        "mpn": "0603WAF1003T5E",
        "pkg": "0603",
        "family": "R",
        "val": "100k",
        "priceCny": 0.01,
        "basicPart": True,
        "rThetaJC": 48.0,
    },
    "C22859": {
        "lcsc": "C22859",
        "mpn": "0603WAF1912T5E",
        "pkg": "0603",
        "family": "R",
        "val": "19.1k",
        "priceCny": 0.01,
        "basicPart": True,
        "rThetaJC": 48.0,
    },
    "C25804": {
        "lcsc": "C25804",
        "mpn": "0603WAF1002T5E",
        "pkg": "0603",
        "family": "R",
        "val": "10k",
        "priceCny": 0.01,
        "basicPart": True,
        "rThetaJC": 48.0,
    },
    "C19197": {
        "lcsc": "C19197",
        "mpn": "KF301-2P",
        "pkg": "CONN-TH-5.0",
        "family": "CONN",
        "priceCny": 0.32,
        "basicPart": False,
        "rThetaJC": 20.0,
    },
}


def get_model_defaults_for_spice() -> dict[str, dict[str, Any]]:
    models: dict[str, dict[str, Any]] = {}
    for entry in LCSC_CATALOG.values():
        mname = entry.get("spiceModelName")
        mdef = entry.get("spiceModelDef")
        if mname and isinstance(mdef, dict):
            models[str(mname).upper()] = dict(mdef)
    models.setdefault("1N5819", {"type": "D", "IS": 3.5e-5, "N": 1.12, "RS": 0.055})
    return models


def lookup_lcsc_part(lcsc_code: str = "", mpn: str = "") -> dict[str, Any] | None:
    code = str(lcsc_code or "").strip().upper()
    if code in LCSC_CATALOG:
        return dict(LCSC_CATALOG[code])
    mpn_u = str(mpn or "").strip().upper()
    if mpn_u:
        for entry in LCSC_CATALOG.values():
            em = str(entry.get("mpn", "")).upper()
            if em and (em in mpn_u or mpn_u in em):
                return dict(entry)
    return None


def estimate_bom_cost_cny(bom: list[dict[str, Any]], overrides: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    overrides = overrides or {}
    total_cost = 0.0
    basic_cnt = 0
    total_cnt = len(bom or [])
    for item in bom or []:
        des = str(item.get("des", "")).upper()
        if des in overrides:
            ov = overrides[des]
            total_cost += float(ov.get("priceCny", 0.08))
            if ov.get("basicPart", True):
                basic_cnt += 1
            continue
        matched = lookup_lcsc_part(item.get("lcsc", ""), item.get("mpn", "") or item.get("val", ""))
        if matched:
            total_cost += float(matched["priceCny"])
            if matched.get("basicPart"):
                basic_cnt += 1
        else:
            pkg = str(item.get("pkg", "")).upper()
            val_u = str(item.get("val", "")).upper()
            if any(k in pkg for k in ("BGA", "QFN", "LQFP", "TQFP")):
                total_cost += 6.50
            elif des.startswith("U"):
                total_cost += 1.20
            elif des.startswith("J") or "USB" in pkg or "HDR" in pkg:
                total_cost += 0.45
            elif des.startswith("L"):
                total_cost += 0.35
            elif des.startswith(("R", "C")):
                total_cost += 0.03
                basic_cnt += 1
            elif "LED" in val_u or des.startswith("D"):
                total_cost += 0.08
                basic_cnt += 1
            else:
                total_cost += 0.15
    ratio = round((basic_cnt / max(1, total_cnt)) * 100.0, 1) if total_cnt > 0 else 100.0
    return {
        "totalCostCny": round(total_cost, 2),
        "basicCount": basic_cnt,
        "totalCount": total_cnt,
        "basicRatioPct": ratio,
    }


def detect_swap_cost_from_netlist(netlist_text: str, base_bom: list[dict[str, Any]]) -> dict[str, Any]:
    """Adjusts estimated BOM cost & basic-part ratio if netlist swaps AMS1117<->Buck or adds C/L parts."""
    up = str(netlist_text or "").upper()
    overrides: dict[str, dict[str, Any]] = {}
    extra_cny = 0.0
    if "BUCK_CTRL" in up:
        if "FREQ=1.4MEG" in up or "MP2359" in up:
            overrides["U1"] = LCSC_CATALOG["C354534"]
        elif "RON_HS=0.14" in up or "RY9121" in up:
            overrides["U1"] = LCSC_CATALOG["C5122557"]
        else:
            overrides["U1"] = LCSC_CATALOG["C209803"]
        # Account for added Buck inductor if original LDO BOM had no L1
        if not any(str(b.get("des", "")).upper() == "L1" for b in base_bom):
            extra_cny += float(LCSC_CATALOG["C69492"]["priceCny"])
    res = estimate_bom_cost_cny(base_bom, overrides=overrides)
    res["totalCostCny"] = round(res["totalCostCny"] + extra_cny, 2)
    return res
