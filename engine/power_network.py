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

from engine.power_tree import GND_SET, _infer_rail_voltage

VREF_TABLE: dict[str, float] = {
    "TPS54560": 0.8,
    "TPS54302": 0.596,
    "MP2315": 0.791,
    "SY8089": 0.6,
    "MP1584": 0.8,
    "TPS5430": 1.221,
    "LM2596": 1.23,
}

REG_PARAMS: dict[str, dict[str, Any]] = {
    "TPS54560": {
        "sync": False,
        "rHsOhm": 0.09,
        "rLsOhm": 0.0,
        "fswHz": 600e3,
        "iqA": 0.000146,
        "trTfNs": 10.0,
        "vfDiode": 0.45,
        "source": "TI TPS54560 datasheet (non-sync, Rds(on)=90mOhm, 600kHz)",
    },
    "TPS54302": {
        "sync": True,
        "rHsOhm": 0.098,
        "rLsOhm": 0.06,
        "fswHz": 400e3,
        "iqA": 0.000045,
        "trTfNs": 8.0,
        "vfDiode": 0.0,
        "source": "TI TPS54302 datasheet (sync, HS=98mOhm/LS=60mOhm, 400kHz)",
    },
    "MP2315": {
        "sync": True,
        "rHsOhm": 0.09,
        "rLsOhm": 0.04,
        "fswHz": 500e3,
        "iqA": 0.00055,
        "trTfNs": 20.0,
        "vfDiode": 0.0,
        "source": "MPS MP2315 datasheet (sync, HS=90mOhm/LS=40mOhm, 500kHz)",
    },
    "SY8089": {
        "sync": True,
        "rHsOhm": 0.11,
        "rLsOhm": 0.08,
        "fswHz": 1.5e6,
        "iqA": 0.000055,
        "trTfNs": 6.0,
        "vfDiode": 0.0,
        "source": "Silergy SY8089A approx datasheet (sync, 110/80mOhm, 1.5MHz)",
    },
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
            if reg["topology"] in ("BUCK", "PMIC"):
                rp = reg["regParams"]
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
                switching_w = 0.5 * v_in * i_out * (tr_tf * 1e-9) * fsw * 2.0
                quiescent_w = iq * v_in
                p_loss = conduction_w + diode_w + switching_w + quiescent_w
                reg["lossModel"] = {
                    "source": str(rp.get("source") or "datasheet"),
                    "conductionW": round(conduction_w, 4),
                    "switchingW": round(switching_w, 4),
                    "diodeW": round(diode_w, 4),
                    "quiescentW": round(quiescent_w, 4),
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


def parse_workload_profile(raw_text: str) -> dict[str, Any]:
    """
    Parses external rail load power & optional firmware EN timing CSV/TSV or JSON.
    CSV columns: rail, power_w [, enable_net, enable_ms]
    JSON shape: { "railLoadsW": {...}, "enableTimingMs": {...}, "rootVoltages": {...} }
    """
    import json

    txt = str(raw_text or "").strip()
    rail_loads: dict[str, float] = {}
    enable_timing: dict[str, float] = {}
    root_voltages: dict[str, float] = {}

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
        for raw_ln in txt.splitlines():
            ln = raw_ln.strip()
            if not ln or ln.startswith("#"):
                continue
            cols = [c.strip() for c in re.split(r"[,;\t]+", ln)]
            if len(cols) < 2:
                continue
            rail = cols[0]
            if rail.lower() in ("rail", "railname", "net", "powerrail", "电源轨"):
                continue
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

    return {
        "railLoadsW": rail_loads,
        "enableTimingMs": enable_timing,
        "rootVoltages": root_voltages,
        "parsedRails": len(rail_loads),
        "parsedTimings": len(enable_timing),
    }
