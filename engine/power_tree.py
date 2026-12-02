#!/usr/bin/env python3
"""
EasySim Hierarchical Power-Tree & Sequencing Auto-Extractor.
Traverses multi-sheet schematics, BOM records, and SPICE netlists to reconstruct
the power distribution tree (VIN -> Primary Buck -> Downstream LDOs -> Core Rails),
audit local decoupling capacitors and LDO drop ratios, and infer startup sequencing.
"""
from __future__ import annotations

import re
from collections import defaultdict
from typing import Any

REGULATOR_KEYWORDS = (
    "TPS54",
    "MP23",
    "SY8",
    "RY9",
    "RY8",
    "LM25",
    "TPS62",
    "ETA",
    "LDO",
    "1117",
    "ME6211",
    "XC6206",
    "RT9013",
    "TLV7",
    "RK809",
    "RK806",
    "PMIC",
    "BUCK_CTRL",
    "BUCK",
    "DCDC",
    "AP2112",
    "SGM2019",
)

VOLT_RAIL_HINTS = [
    (re.compile(r"(?:24V|V24)", re.I), 24.0),
    (re.compile(r"(?:12V|V12|VIN_12|DC_IN|DC12)", re.I), 12.0),
    (re.compile(r"(?:VBUS|5V|VDD_5|VCC_5|SYS_5V|5V0)", re.I), 5.0),
    (re.compile(r"(?:VBAT|4V2|LIPO)", re.I), 4.2),
    (re.compile(r"(?:3V3|3\.3V|VDD_3|VCC3|3V3_)", re.I), 3.3),
    (re.compile(r"(?:2V5|2\.5V)", re.I), 2.5),
    (re.compile(r"(?:1V8|1\.8V|VDDIO_18)", re.I), 1.8),
    (re.compile(r"(?:1V5|1\.5V|DDR3)", re.I), 1.5),
    (re.compile(r"(?:1V2|1\.2V)", re.I), 1.2),
    (re.compile(r"(?:1V1|1\.1V|VDD_1V1|LPDDR)", re.I), 1.1),
    (re.compile(r"(?:1V0|1\.0V|VCCINT|CORE_1V0)", re.I), 1.0),
    (re.compile(r"(?:0V9|0\.9V|VDD_CPU|VDD_LOGIC)", re.I), 0.9),
]

GND_SET = {"", "0", "GND", "PGND", "AGND", "DGND", "VSS", "GND_ISO"}


def _infer_rail_voltage(net_name: str, val_hint: str = "", op_nodes: dict[str, float] | None = None) -> float | None:
    if op_nodes:
        for k, v in op_nodes.items():
            if k.upper() == net_name.upper():
                return round(float(v), 2)
    for pat, volts in VOLT_RAIL_HINTS:
        if pat.search(net_name) or (val_hint and pat.search(val_hint)):
            return volts
    if "VIN" in net_name.upper() or "VBUS" in net_name.upper():
        return 12.0 if "12" in val_hint else 5.0
    if "VOUT" in net_name.upper():
        return 3.3 if "3.3" in val_hint or "3V3" in val_hint else 5.0
    return None


def _is_power_net(net: str) -> bool:
    u = net.upper().strip()
    if u in GND_SET:
        return False
    if any(k in u for k in ("VIN", "VBUS", "VBAT", "VCC", "VDD", "VOUT", "PWR", "SYS", "AVDD", "DVDD", "VPP")):
        return True
    return any(pat.search(u) for pat, _ in VOLT_RAIL_HINTS)


def extract_power_tree(
    project: dict[str, Any] | None,
    netlist_text: str = "",
    op_nodes: dict[str, float] | None = None,
) -> dict[str, Any]:
    """
    Reconstructs multi-stage power hierarchy, rail decoupling caps, LDO drop warnings,
    and power-on sequencing schedule across single- or multi-sheet hardware designs.
    """
    proj = project or {}
    sheets = proj.get("sheets") or []
    bom = proj.get("bom") or []
    bom_map = {str(b.get("des", "")).upper(): b for b in bom}

    # Aggregate capacitors and regulator nodes across all schematic sheets
    rail_caps: dict[str, int] = defaultdict(int)
    rail_sources: set[str] = set()
    regulators: dict[str, dict[str, Any]] = {}
    all_power_nets: set[str] = set()

    for sh_idx, sh in enumerate(sheets):
        for pt in sh.get("parts") or []:
            des = str(pt.get("des", "")).strip()
            des_u = des.upper()
            val = str(pt.get("val", "") or "")
            mpn = str(pt.get("mpn", "") or bom_map.get(des_u, {}).get("mpn", "") or "")
            desc = f"{val} {mpn}".upper()
            pins = pt.get("pins") or []
            pin_nets = [str(p.get("net") or "").strip() for p in pins]
            for pn in pin_nets:
                if _is_power_net(pn):
                    all_power_nets.add(pn)

            # Count local decoupling capacitors attached to power rails
            if des_u.startswith("C"):
                pwr_pins = [pn for pn in pin_nets if _is_power_net(pn)]
                gnd_pins = [pn for pn in pin_nets if pn.upper() in GND_SET]
                if pwr_pins and (gnd_pins or len(pins) <= 2):
                    for rn in set(pwr_pins):
                        rail_caps[rn] += 1

            # Power entry connectors
            if des_u.startswith(("J", "CN", "P", "V")) and any(k in desc for k in ("IN", "DC", "USB", "PWR", "BAT", "TYPE-C")):
                for pn in pin_nets:
                    if _is_power_net(pn):
                        rail_sources.add(pn)

            # Regulators (Buck / LDO / PMIC)
            if (des_u.startswith("U") or "BUCK" in desc or "LDO" in desc) and any(k in desc for k in REGULATOR_KEYWORDS):
                in_net = ""
                out_net = ""
                for p in pins:
                    pname = str(p.get("name", "")).upper()
                    pnet = str(p.get("net") or "").strip()
                    if not pnet or pnet.upper() in GND_SET:
                        continue
                    if any(k in pname for k in ("VIN", "PVIN", "IN", "VBAT", "VCC")) and not in_net:
                        in_net = pnet
                    elif any(k in pname for k in ("VOUT", "OUT", "SW", "LX")) and not out_net:
                        out_net = pnet
                if not in_net:
                    in_net = next((n for n in pin_nets if n.upper() not in GND_SET and ("IN" in n.upper() or "12" in n.upper() or "BUS" in n.upper() or "5V" in n.upper())), "")
                if not out_net:
                    out_net = next((n for n in pin_nets if n.upper() not in GND_SET and n != in_net and ("OUT" in n.upper() or "SW" in n.upper() or "3V3" in n.upper() or "1V" in n.upper())), "")

                topo = "LDO" if any(k in desc for k in ("LDO", "1117", "ME6211", "XC6206", "RT9013", "TLV7", "AP2112", "SGM2019")) else ("PMIC" if "PMIC" in desc or "RK80" in desc else "BUCK")
                regulators[des] = {
                    "des": des,
                    "mpn": mpn or val,
                    "topology": topo,
                    "sheetIndex": sh_idx,
                    "inNet": in_net or "VIN",
                    "outNet": out_net or "VOUT",
                }

    # Supplement from SPICE netlist for hand-edited topologies
    ind_bridge: dict[str, str] = {}
    diode_drops: list[tuple[str, str]] = []
    net_v_map: dict[str, float] = {str(k).upper(): float(v) for k, v in (op_nodes or {}).items()}
    for raw in (netlist_text or "").splitlines():
        s = raw.strip()
        if not s or s.startswith(("*", ".")):
            continue
        toks = s.split()
        lead = toks[0][0].upper()
        if lead == "L" and len(toks) >= 4:
            ind_bridge[toks[1]] = toks[2]
        elif lead == "D" and len(toks) >= 4:
            diode_drops.append((toks[1], toks[2]))
        elif lead == "V" and len(toks) >= 4 and toks[1].upper() not in GND_SET:
            rail_sources.add(toks[1])
            all_power_nets.add(toks[1])
            dc_m = re.search(r"\bDC\s+([0-9.]+)", s, re.IGNORECASE)
            if dc_m and toks[1].upper() not in net_v_map:
                net_v_map[toks[1].upper()] = float(dc_m.group(1))
        elif lead == "C" and len(toks) >= 4:
            n1, n2 = toks[1], toks[2]
            if n1.upper() not in GND_SET and n2.upper() in GND_SET:
                rail_caps[n1] += 1
        elif lead == "X" and ("BUCK_CTRL" in s.upper() or " LDO " in f" {s.upper()} "):
            des = toks[0].replace("X_", "", 1)
            if "BUCK_CTRL" in s.upper() and len(toks) >= 5:
                in_n, sw_n = toks[1], toks[2]
                out_n = ind_bridge.get(sw_n, sw_n)
                regulators[des] = {
                    "des": des,
                    "mpn": regulators.get(des, {}).get("mpn") or "BUCK_CTRL",
                    "topology": "BUCK",
                    "sheetIndex": regulators.get(des, {}).get("sheetIndex", 0),
                    "inNet": in_n,
                    "outNet": out_n,
                }
            elif "LDO" in s.upper() and len(toks) >= 4:
                in_n, out_n = toks[1], toks[3]
                vreg_m = re.search(r"\bVREG=([0-9.]+)", s, re.IGNORECASE)
                if vreg_m and out_n.upper() not in net_v_map:
                    net_v_map[out_n.upper()] = float(vreg_m.group(1))
                regulators[des] = {
                    "des": des,
                    "mpn": regulators.get(des, {}).get("mpn") or "LDO",
                    "topology": "LDO",
                    "sheetIndex": regulators.get(des, {}).get("sheetIndex", 0),
                    "inNet": in_n,
                    "outNet": out_n,
                }

    for dn1, dn2 in diode_drops:
        if dn1.upper() in net_v_map and dn2.upper() not in GND_SET and dn2.upper() not in net_v_map:
            net_v_map[dn2.upper()] = max(0.0, net_v_map[dn1.upper()] - 0.35)

    # Resolve SW -> VOUT inductor bridge when regulator outNet stopped at SW
    for reg in regulators.values():
        if reg["outNet"] in ind_bridge:
            reg["outNet"] = ind_bridge[reg["outNet"]]
        all_power_nets.add(reg["inNet"])
        all_power_nets.add(reg["outNet"])

    edges: list[dict[str, Any]] = []
    audits: list[dict[str, Any]] = []
    for reg in regulators.values():
        vin_v = _infer_rail_voltage(reg["inNet"], reg["mpn"], net_v_map) or 12.0
        vout_v = _infer_rail_voltage(reg["outNet"], reg["mpn"], net_v_map) or 3.3
        # Avoid degenerate self-loops when outNet resolved to input
        out_n = reg["outNet"]
        caps_cnt = rail_caps.get(out_n, 0)
        status = "PASS"
        note = "压差与局部去耦正常"
        if reg["topology"] == "LDO" and (vin_v - vout_v) >= 5.0:
            status = "CRITICAL"
            note = f"高耗散串联压差 {vin_v:.1f}V -> {vout_v:.1f}V，建议前端接入同步 Buck 降压"
        elif caps_cnt == 0:
            status = "WARN"
            note = f"下游网络 {out_n} 未检出就近陶瓷去耦电容"
        edges.append({
            "des": reg["des"],
            "mpn": reg["mpn"],
            "topology": reg["topology"],
            "sheetIndex": reg["sheetIndex"],
            "fromRail": reg["inNet"],
            "toRail": out_n,
            "fromV": vin_v,
            "toV": vout_v,
            "outCapCount": caps_cnt,
            "status": status,
            "note": note,
        })
        if status != "PASS":
            audits.append({"des": reg["des"], "rail": out_n, "status": status, "detail": note})

    # Compute topological power-on stage levels
    out_nets_set = {e["toRail"] for e in edges}
    root_nets = sorted([n for n in (rail_sources | {e["fromRail"] for e in edges}) if n not in out_nets_set])
    rail_stage: dict[str, int] = {r: 0 for r in root_nets}
    for _ in range(5):
        changed = False
        for e in edges:
            st_in = rail_stage.get(e["fromRail"], 0)
            st_cur = rail_stage.get(e["toRail"], 99)
            if st_in + 1 < st_cur:
                rail_stage[e["toRail"]] = st_in + 1
                changed = True
        if not changed:
            break

    rails_out: list[dict[str, Any]] = []
    for rn in sorted(all_power_nets):
        if rn.upper() in GND_SET or rn.upper().startswith("SW"):
            continue
        stg = rail_stage.get(rn, 1 if rn not in root_nets else 0)
        v_est = _infer_rail_voltage(rn, "", op_nodes)
        caps = rail_caps.get(rn, 0)
        rails_out.append({
            "name": rn,
            "voltageV": v_est,
            "stage": stg,
            "delayMs": round(stg * 2.5, 1),
            "rampMs": 1.2 if stg <= 1 else 0.8,
            "capCount": caps,
        })
    rails_out.sort(key=lambda r: (r["stage"], -(r["voltageV"] or 0.0), r["name"]))

    # Sequencing stages summary
    stages_map: dict[int, list[str]] = defaultdict(list)
    for r in rails_out:
        stages_map[r["stage"]].append(r["name"])
    stages = [
        {
            "stage": s,
            "delayMs": round(s * 2.5, 1),
            "rails": names[:8],
            "label": "外部主供电上电" if s == 0 else ("一级 DC-DC 主电源轨" if s == 1 else f"第 {s} 级内核与外设域上电"),
        }
        for s, names in sorted(stages_map.items())
    ]

    overall = "CRITICAL" if any(a["status"] == "CRITICAL" for a in audits) else ("WARN" if audits else "PASS")
    return {
        "rails": rails_out[:24],
        "edges": edges[:20],
        "stages": stages,
        "audits": audits,
        "regulatorCount": len(edges),
        "railCount": len(rails_out),
        "overallStatus": overall,
        "summary": (
            f"识别 {len(edges)} 路稳压/电源开关、{len(rails_out)} 条电源轨，分 {len(stages)} 级上电时序"
            + (f"（发现 {len(audits)} 处压差/去耦风险）" if audits else "（电源树架构与时序合规）")
        ),
    }
