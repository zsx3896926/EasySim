#!/usr/bin/env python3
"""
EasySim Functional-Domain Auto-Slicer.
Partitions schematic pages / netlists into coherent verifiable functional blocks
(Power Conversion, EMC Protection, Analog AFE, High-Speed SI) for targeted simulation.
"""
from __future__ import annotations

from typing import Any

from engine.spice_solver import parse_spice_netlist


def slice_project_domains(project: dict[str, Any] | None, netlist_text: str = "") -> list[dict[str, Any]]:
    """Identifies verifiable functional circuit domains across multi-sheet schematics & netlists."""
    proj = project or {}
    sheets = proj.get("sheets") or []

    # Build unified part list with sheetIndex and connected nets
    records: list[dict[str, Any]] = []
    for sh_idx, sh in enumerate(sheets):
        for pt in sh.get("parts") or []:
            des = str(pt.get("des") or "").strip()
            if not des:
                continue
            val = str(pt.get("val") or "")
            mpn = str(pt.get("mpn") or val)
            nets = [str(p.get("net") or "") for p in (pt.get("pins") or []) if p.get("net") and str(p.get("net")) != "0"]
            records.append({"des": des, "val": val, "mpn": mpn, "nets": nets, "sheetIndex": sh_idx})

    # Also include netlist elements not yet in sheets (e.g. dynamically injected parts)
    net_src = netlist_text or str(proj.get("spiceNetlist") or "")
    seen_des = {r["des"].upper() for r in records}
    if net_src.strip():
        try:
            deck = parse_spice_netlist(net_src)
            for el in deck.elements:
                des_clean = el.name[2:] if el.name.upper().startswith("X_") else el.name
                if des_clean.upper() in seen_des or el.kind in ("V", "I"):
                    continue
                nets = [n for n in el.nodes if n and n != "0"]
                records.append({"des": des_clean, "val": el.model or str(el.value), "mpn": el.model or el.kind, "nets": nets, "sheetIndex": 0})
                seen_des.add(des_clean.upper())
        except Exception:
            pass

    if not records:
        return []

    buckets: dict[str, dict[str, Any]] = {
        "POWER_TREE": {
            "id": "dom-power",
            "name": "主电源稳压与功率域",
            "category": "POWER_TREE",
            "suggestedTab": "SCH_SPICE",
            "description": "包含电源芯片、储能电感、反馈分压与输出负载，适合一键热耗与纹波求解",
            "designators": [],
            "nets": set(),
            "sheetIndex": 0,
        },
        "EMC_PROTECTION": {
            "id": "dom-emc",
            "name": "端口防护与 EMI 滤波域",
            "category": "EMC_PROTECTION",
            "suggestedTab": "SCH_SPICE",
            "description": "包含电源端口、TVS 防护器件、防反接与输入 LC/Pi 滤波网络",
            "designators": [],
            "nets": set(),
            "sheetIndex": 0,
        },
        "ANALOG_AFE": {
            "id": "dom-afe",
            "name": "模拟前端与时序调制域",
            "category": "ANALOG_AFE",
            "suggestedTab": "SCH_SPICE",
            "description": "包含运放、比较器、555 振荡器及 RC 调理网络，适合 AC 带宽与环路响应检验",
            "designators": [],
            "nets": set(),
            "sheetIndex": 0,
        },
        "HIGH_SPEED_SI": {
            "id": "dom-si",
            "name": "高速差分与总线通道域",
            "category": "HIGH_SPEED_SI",
            "suggestedTab": "JLC_SI",
            "description": "包含 USB/高速差分 ESD 阵列与控制总线通道，关联叠层 TDR/眼图与串扰",
            "designators": [],
            "nets": set(),
            "sheetIndex": 0,
        },
    }

    for r in records:
        des_u = r["des"].upper()
        txt_u = f"{des_u} {r['val']} {r['mpn']} {' '.join(r['nets'])}".upper()
        matched_any = False

        if any(k in txt_u for k in ("USB", "D+", "D-", "DP", "DM", "DIFF", "TX", "RX", "SPI", "I2C", "USBLC", "ESDA", "CLK")):
            b = buckets["HIGH_SPEED_SI"]
            b["designators"].append(r["des"])
            b["nets"].update(r["nets"])
            b["sheetIndex"] = r["sheetIndex"]
            matched_any = True

        if any(k in txt_u for k in ("TVS", "SMBJ", "PESD", "SS34", "L_EMI", "C_EMI", "EMI", "DC-005", "KF301", "C1 ")) or des_u in ("J1", "D1", "D_TVS", "L_EMI", "C_EMI", "C1"):
            b = buckets["EMC_PROTECTION"]
            b["designators"].append(r["des"])
            b["nets"].update(r["nets"])
            b["sheetIndex"] = r["sheetIndex"]
            matched_any = True

        if any(k in txt_u for k in ("OPA", "OPAMP", "INA", "NE555", "TRIG", "THRES", "PT100", "ADC", "PWM", "AMP")):
            b = buckets["ANALOG_AFE"]
            b["designators"].append(r["des"])
            b["nets"].update(r["nets"])
            b["sheetIndex"] = r["sheetIndex"]
            matched_any = True

        if (not matched_any) or any(k in txt_u for k in ("BUCK", "LDO", "AMS1117", "TPS54", "MP2359", "TP4056", "ME6211", "VOUT", "VDD", "VCC", "VIN", "SW", "FB", "3V3", "5V", "RLOAD", "L1", "C2")):
            if "HIGH_SPEED_SI" not in txt_u and not any(k in txt_u for k in ("OPAMP", "NE555")):
                b = buckets["POWER_TREE"]
                if r["des"] not in b["designators"]:
                    b["designators"].append(r["des"])
                    b["nets"].update(r["nets"])
                    b["sheetIndex"] = r["sheetIndex"]

    out: list[dict[str, Any]] = []
    for key in ("POWER_TREE", "EMC_PROTECTION", "ANALOG_AFE", "HIGH_SPEED_SI"):
        b = buckets[key]
        if len(b["designators"]) >= 2 or (key == "HIGH_SPEED_SI" and len(b["designators"]) >= 1):
            out.append({
                "id": b["id"],
                "name": b["name"],
                "category": b["category"],
                "sheetIndex": int(b["sheetIndex"]),
                "partCount": len(b["designators"]),
                "designators": b["designators"],
                "nets": sorted(b["nets"])[:12],
                "suggestedTab": b["suggestedTab"],
                "description": b["description"],
            })

    if not out:
        all_des = [r["des"] for r in records]
        out.append({
            "id": "dom-core",
            "name": "核心电路全功能域",
            "category": "POWER_TREE",
            "sheetIndex": 0,
            "partCount": len(all_des),
            "designators": all_des,
            "nets": sorted({n for r in records for n in r["nets"]})[:12],
            "suggestedTab": "SCH_SPICE",
            "description": "当前工程全部可求解电气元件集合",
        })
    return out
