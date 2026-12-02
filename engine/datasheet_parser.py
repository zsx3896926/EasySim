#!/usr/bin/env python3
"""
EasySim Datasheet PDF & Text Auto-Modeler.
Extracts electrical, switching, and thermal parameters from PDF/text datasheets,
synthesizes a SPICE model/subcircuit card, and registers the part in LCSC dynamic catalog.
"""
from __future__ import annotations

import io
import re
from pathlib import Path
from typing import Any

from engine.lcsc_models import register_dynamic_part


def _find_num(pattern: str, text: str) -> float | None:
    m = re.search(pattern, text, re.IGNORECASE)
    if not m:
        return None
    try:
        return float(m.group(1))
    except Exception:
        return None


def parse_datasheet_pdf_or_text(
    raw_bytes: bytes | None = None,
    text: str = "",
    filename: str = "datasheet.pdf",
) -> dict[str, Any]:
    """Parses PDF binary or datasheet text into extracted specs, SPICE model card, and catalog entry."""
    extracted_text = str(text or "")
    page_count = 1
    if raw_bytes and raw_bytes[:5].startswith(b"%PDF"):
        try:
            from pypdf import PdfReader

            reader = PdfReader(io.BytesIO(raw_bytes))
            page_count = len(reader.pages)
            chunks = []
            for pg in reader.pages[:12]:
                chunks.append(pg.extract_text() or "")
            extracted_text = "\n".join(chunks)
        except Exception:
            extracted_text = raw_bytes.decode("utf-8", errors="replace")
    elif raw_bytes and not extracted_text:
        extracted_text = raw_bytes.decode("utf-8", errors="replace")

    up = extracted_text.upper()
    stem = re.sub(r"[^A-Za-z0-9_-]", "", Path(filename).stem) or "CUSTOM_IC"
    mpn_match = re.search(r"\b([A-Z]{2,5}[0-9]{3,6}[A-Z0-9-]{0,6})\b", extracted_text)
    mpn = mpn_match.group(1).upper() if mpn_match else stem.upper()

    if any(k in up for k in ("SYNCHRONOUS BUCK", "STEP-DOWN", "BUCK CONVERTER", "SWITCHING FREQUENCY", "VREF")):
        topology = "BUCK"
    elif any(k in up for k in ("LOW DROPOUT", "LDO", "LINEAR REGULATOR", "DROPOUT VOLTAGE")):
        topology = "LDO"
    elif any(k in up for k in ("N-CHANNEL", "MOSFET", "RDS(ON)", "VGS(TH)")):
        topology = "PMOS" if "P-CHANNEL" in up else "NMOS"
    elif any(k in up for k in ("SCHOTTKY", "DIODE", "RECTIFIER", "REVERSE VOLTAGE")):
        topology = "DIODE"
    elif any(k in up for k in ("OPERATIONAL AMPLIFIER", "OP AMP", "OPAMP", "GAIN BANDWIDTH")):
        topology = "OPAMP"
    else:
        topology = "BUCK" if "KHZ" in up or "MHZ" in up else "LDO"

    vin_max = _find_num(r"(?:VIN|INPUT VOLTAGE)[^0-9]{0,20}(?:\d+(?:\.\d+)?\s*(?:TO|-|~)\s*)?(\d+(?:\.\d+)?)\s*V", extracted_text) or 18.0
    vout_v = _find_num(r"(?:VOUT|OUTPUT VOLTAGE)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*V", extracted_text) or 3.3
    iout_a = _find_num(r"(?:IOUT|OUTPUT CURRENT)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*A", extracted_text) or 3.0
    vref_v = _find_num(r"(?:VREF|FEEDBACK VOLTAGE|REFERENCE VOLTAGE)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*V", extracted_text) or 0.80
    fsw_khz = _find_num(r"(?:FSW|SWITCHING FREQUENCY|FREQUENCY)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*KHZ", extracted_text)
    if fsw_khz is None:
        f_mhz = _find_num(r"(?:FSW|SWITCHING FREQUENCY|FREQUENCY)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*MHZ", extracted_text)
        fsw_khz = (f_mhz * 1000.0) if f_mhz else 500.0
    rds_mohm = _find_num(r"(?:RDS\s*\(ON\)|RON_HS|HIGH[- ]SIDE\s*MOSFET)[^0-9]{0,25}(\d+(?:\.\d+)?)\s*(?:MOHM|M\u03a9)", extracted_text) or 85.0
    rtheta_jc = _find_num(r"(?:RTHETA_?JC|R\u03b8JC|THETA_?JC)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(?:C/W|\u00b0C/W)", extracted_text) or 35.0
    rtheta_ja = _find_num(r"(?:RTHETA_?JA|R\u03b8JA|THETA_?JA)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(?:C/W|\u00b0C/W)", extracted_text) or 65.0
    vf_v = _find_num(r"(?:VF|FORWARD VOLTAGE)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*V", extracted_text) or 0.45

    pkg_match = re.search(r"\b(SOT-?23-?\d|SOT-?223|SOIC-?8|QFN-?\d+|DFN-?\d+|SMA|SMB|SMC|TO-?252|LQFP-?\d+)\b", up)
    pkg = pkg_match.group(1) if pkg_match else ("SOT-23-6" if topology == "BUCK" else "SOT-23")

    if topology == "BUCK":
        ron_hs = round(rds_mohm * 1e-3, 4)
        ron_ls = round(max(0.02, ron_hs * 0.6), 4)
        spice_card = (
            f"* Auto-Extracted from {filename} ({mpn})\n"
            f".SUBCKT {mpn} VIN SW GND FB EN PARAMS: DUTY=0.42\n"
            f"X_CORE VIN SW GND FB EN BUCK_CTRL VREF={vref_v:g} FREQ={fsw_khz * 1e3:g} DUTY={{DUTY}} RON_HS={ron_hs} RON_LS={ron_ls}\n"
            f".ENDS {mpn}"
        )
        cat_entry = register_dynamic_part({
            "lcsc": f"DS_{mpn}",
            "mpn": mpn,
            "pkg": pkg,
            "family": "BUCK",
            "priceCny": 1.20,
            "basicPart": False,
            "rThetaJC": round(rtheta_jc, 1),
            "buckParams": {"freqHz": fsw_khz * 1e3, "vref": vref_v, "ronHs": ron_hs, "ronLs": ron_ls},
        })
    elif topology == "NMOS" or topology == "PMOS":
        rd = round(rds_mohm * 1e-3, 4)
        kp = round(max(1.0, 2.0 / max(0.05, rd)), 2)
        vto = -1.4 if topology == "PMOS" else 1.2
        spice_card = f".MODEL {mpn} {topology}(VTO={vto} KP={kp} LAMBDA=0.02 RD={rd})"
        cat_entry = register_dynamic_part({
            "lcsc": f"DS_{mpn}",
            "mpn": mpn,
            "pkg": pkg,
            "family": topology,
            "priceCny": 0.18,
            "basicPart": False,
            "rThetaJC": round(rtheta_jc, 1),
            "spiceModelName": mpn,
            "spiceModelDef": {"type": topology, "VTO": vto, "KP": kp, "LAMBDA": 0.02, "RD": rd},
        })
    elif topology == "DIODE":
        is_val = 2.0e-5 if vf_v <= 0.55 else 2.5e-9
        n_val = 1.15 if vf_v <= 0.55 else 1.75
        spice_card = f".MODEL {mpn} D(IS={is_val:g} N={n_val} RS=0.045 BV={round(vin_max, 1)})"
        cat_entry = register_dynamic_part({
            "lcsc": f"DS_{mpn}",
            "mpn": mpn,
            "pkg": pkg,
            "family": "DIODE",
            "priceCny": 0.14,
            "basicPart": False,
            "rThetaJC": round(rtheta_jc, 1),
            "spiceModelName": mpn,
            "spiceModelDef": {"type": "D", "IS": is_val, "N": n_val, "RS": 0.045, "BV": round(vin_max, 1)},
        })
    else:
        spice_card = (
            f"* Auto-Extracted from {filename} ({mpn})\n"
            f".SUBCKT {mpn} VIN GND VOUT\n"
            f"X_CORE VIN GND VOUT LDO VOUT={vout_v:g} IQ=5m RPASS=0.35\n"
            f".ENDS {mpn}"
        )
        cat_entry = register_dynamic_part({
            "lcsc": f"DS_{mpn}",
            "mpn": mpn,
            "pkg": pkg,
            "family": "LDO",
            "priceCny": 0.25,
            "basicPart": False,
            "rThetaJC": round(rtheta_jc, 1),
            "ldoParams": {"vout": vout_v, "iq": 5e-3, "rpass": 0.35},
        })

    return {
        "mpn": mpn,
        "topology": topology,
        "pkg": pkg,
        "pageCount": page_count,
        "sourceFile": filename,
        "extractedSpecs": {
            "vinMaxV": round(vin_max, 2),
            "voutV": round(vout_v, 2),
            "ioutMaxA": round(iout_a, 2),
            "vrefV": round(vref_v, 3),
            "fswKhz": round(fsw_khz, 1),
            "rdsOnMohm": round(rds_mohm, 1),
            "rThetaJC": round(rtheta_jc, 1),
            "rThetaJA": round(rtheta_ja, 1),
        },
        "spiceModelCard": spice_card,
        "catalogEntry": cat_entry,
    }
