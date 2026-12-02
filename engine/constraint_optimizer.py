#!/usr/bin/env python3
"""
EasySim Multi-Objective Constrained Pareto ECO Optimizer.
Searches feasible capacitor/thermal-via/copper-pour/Cff/IC-swap combinations
verified by real ngspice AC/load-step + power network + spatial thermal physics.
"""
from __future__ import annotations

import copy
from typing import Any

from engine.auto_fix_loop import _snap_e96_str
from engine.pcb_physics import solve_pcb_thermal_and_pdn
from engine.power_network import _lookup_vref, parse_resistance, solve_power_network
from engine.power_tree import extract_power_tree, extract_regulator_subcircuit


def _find_reg_edge(proj: dict[str, Any], netlist_text: str, target_des: str) -> dict[str, Any] | None:
    tree = extract_power_tree(proj, netlist_text=netlist_text)
    edges = tree.get("edges") or []
    return next((e for e in edges if str(e.get("des", "")).upper() == target_des.upper()), None)


def _find_divider(proj: dict[str, Any], edge: dict[str, Any]) -> dict[str, Any] | None:
    sheets = proj.get("sheets") or []
    sh_idx = int(edge.get("sheetIndex", 0))
    if not (0 <= sh_idx < len(sheets)):
        return None
    fb_net = str(edge.get("fbNet") or "")
    if not fb_net:
        return None
    tops: list[dict[str, Any]] = []
    bots: list[dict[str, Any]] = []
    out_nets = {str(edge.get("rawOutNet") or "").upper(), str(edge.get("outNet") or "").upper()}
    for part in sheets[sh_idx].get("parts") or []:
        if not str(part.get("des", "")).upper().startswith("R"):
            continue
        pins = part.get("pins") or []
        nets = [str(p.get("net") or "") for p in pins]
        if fb_net not in nets:
            continue
        other = next((n for n in nets if n and n != fb_net), "")
        ohm = parse_resistance(part.get("val"))
        if ohm is None or not other:
            continue
        rec = {"des": str(part.get("des", "")), "ohm": ohm, "other": other}
        if other.upper() in {"0", "GND", "AGND", "DGND"}:
            bots.append(rec)
        elif other.upper() in out_nets:
            tops.append(rec)
    return {"top": tops[0], "bot": bots[0]} if tops and bots else None


def _eval_candidate(proj: dict[str, Any], netlist_text: str, target_des: str,
                    rail_loads_w: dict[str, float] | None,
                    pcb_env: dict[str, Any] | None) -> tuple[dict[str, float], dict[str, Any]]:
    tree = extract_power_tree(proj, netlist_text=netlist_text)
    pn = solve_power_network(proj, tree, rail_loads_w=rail_loads_w)
    comp_power_w: dict[str, float] = {}
    source_tags: dict[str, str] = {}
    for reg in pn.get("regulators") or []:
        des, loss = str(reg.get("des", "")), float(reg.get("pLossW") or 0.0)
        if des and loss > 0:
            comp_power_w[des] = loss
            source_tags[des] = "powerNetwork"
    env = pcb_env or {}
    thermal = solve_pcb_thermal_and_pdn(
        proj.get("pcb") or {}, comp_power_w, ambient_c=float(env.get("ambientC", 25.0)),
        convection_h=float(env.get("convectionH", 12.5)), copper_oz=float(env.get("copperOz", 1.0)),
        grid_nx=int(env.get("gridNx", 56)), power_source_tags=source_tags,
    ).get("thermal") or {}
    hs = next((h for h in thermal.get("hotspots") or []
               if str(h.get("des", "")).upper() == target_des.upper()), None)
    t_j = float((hs or {}).get("tJunctionC", thermal.get("maxJunctionC", 25.0)))
    edge = _find_reg_edge(proj, netlist_text, target_des)
    droop_pct = droop_mv = phase_margin = efficiency = loss_w = 0.0
    if edge:
        sub = extract_regulator_subcircuit(proj, target_des, netlist_text=netlist_text,
                                         rail_loads_w=rail_loads_w, include_load_step=True)
        load, loop = sub.get("loadStep") or {}, sub.get("loopStability") or {}
        droop_pct, droop_mv = float(load.get("droopPct") or 0.0), float(load.get("droopMv") or 0.0)
        phase_margin = float(loop.get("phaseMarginDeg") or 0.0)
        reg = next((r for r in pn.get("regulators") or [] if str(r.get("des")) == target_des), {})
        efficiency, loss_w = float(reg.get("efficiency") or 0.0), float(reg.get("pLossW") or 0.0)
    metrics = {"tJunctionC": round(t_j, 3), "droopPct": round(droop_pct, 3),
               "droopMv": round(droop_mv, 3), "phaseMarginDeg": round(phase_margin, 3),
               "efficiency": round(efficiency, 4), "pLossW": round(loss_w, 4)}
    return metrics, {"thermal": thermal, "powerNetwork": pn, "regEdge": edge or {}}


def _add_cap(proj: dict[str, Any], sheet_idx: int, des: str, val: str, net1: str, net2: str) -> None:
    part = {"des": des, "val": val, "pkg": "0603", "mpn": f"GRM188R61A{val}", "pins": [
        {"num": "1", "name": "1", "net": net1}, {"num": "2", "name": "2", "net": net2}
    ]}
    sheets = proj.setdefault("sheets", [])
    if 0 <= sheet_idx < len(sheets):
        sheets[sheet_idx].setdefault("parts", []).append(part)
    proj.setdefault("bom", []).append({"des": des, "val": val, "pkg": "0603", "mpn": part["mpn"], "qty": 1})


def _patch_part(proj: dict[str, Any], des: str, **changes: Any) -> bool:
    found = False
    for sh in proj.get("sheets") or []:
        for part in sh.get("parts") or []:
            if str(part.get("des", "")).upper() == des.upper():
                part.update(changes)
                found = True
    for item in proj.get("bom") or []:
        if str(item.get("des", "")).upper() == des.upper():
            item.update(changes)
    return found


def _recalibrate_fb(proj: dict[str, Any], edge: dict[str, Any], mpn: str) -> str:
    div = _find_divider(proj, edge)
    vref, _ = _lookup_vref(mpn)
    vout = float(edge.get("toV") or 0.0)
    if not div or not vref or vout <= 0:
        return ""
    top_ohm = div["bot"]["ohm"] * (vout / vref - 1.0)
    val = _snap_e96_str(top_ohm)
    _patch_part(proj, div["top"]["des"], val=val)
    return f"Recalibrate {div['top']['des']} to {val} for {mpn} Vref={vref:g}V"


def _add_thermal_eco(proj: dict[str, Any], target_des: str, add_pour: bool = True) -> list[str]:
    pcb = proj.setdefault("pcb", {})
    fp = next((p for p in pcb.get("footprints") or [] if str(p.get("des", "")).upper() == target_des.upper()), None)
    if not fp:
        return []
    x = float(fp.get("xMm", fp.get("x", 0.0)))
    y = float(fp.get("yMm", fp.get("y", 0.0)))
    pcb.setdefault("vias", []).extend(
        [round(x + dx, 3), round(y + dy, 3), 0.30]
        for dx in (-3.0, -1.0, 1.0, 3.0) for dy in (-1.5, 0.0, 1.5)
    )
    if add_pour:
        pcb.setdefault("copperPours", []).append({
            "layer": 1, "net": "GND", "xMm": round(x - 7.0, 3), "yMm": round(y - 7.0, 3),
            "wMm": 14.0, "hMm": 14.0,
        })
    acts = ["Add 12 GND thermal vias around target"]
    return acts + (["Add local 14x14mm GND copper pour"] if add_pour else [])


def run_constrained_pareto_eco(
    project: dict[str, Any],
    netlist_text: str = "",
    goals: dict[str, Any] | None = None,
    rail_loads_w: dict[str, float] | None = None,
    pcb_env: dict[str, Any] | None = None,
) -> dict[str, Any]:
    nt = netlist_text or str((project or {}).get("spiceNetlist") or "")
    defaults = {
        "targetDes": "", "maxDroopPct": 5.0, "maxTjC": 85.0,
        "minPhaseMarginDeg": 45.0, "maxBomDeltaCny": 5.0, "preferLcscBasic": True,
    }
    merged_goals = {**defaults, **(goals or {})}
    target_des = str(merged_goals.get("targetDes") or "").strip()
    proj0 = copy.deepcopy(project)

    if not target_des:
        pt0 = extract_power_tree(proj0, netlist_text=nt)
        pn0 = solve_power_network(proj0, pt0, rail_loads_w=rail_loads_w) if pt0.get("edges") else {}
        cands = [r for r in (pn0.get("regulators") or []) if r.get("topology") in ("BUCK", "PMIC")]
        if cands:
            cands.sort(key=lambda r: -(float(r.get("pLossW") or 0.0) * 10.0 + float(r.get("pOutW") or 0.0)))
            target_des = str(cands[0]["des"])
        elif pt0.get("edges"):
            target_des = str(pt0["edges"][0]["des"])

    def constrain(metrics: dict[str, float], delta: float) -> tuple[list[str], bool]:
        failed: list[str] = []
        if float(metrics.get("tJunctionC", 1e9)) > float(merged_goals["maxTjC"]):
            failed.append("tJunctionC")
        if float(metrics.get("droopPct", 1e9)) > float(merged_goals["maxDroopPct"]):
            failed.append("droopPct")
        if float(metrics.get("phaseMarginDeg", -1e9)) < float(merged_goals["minPhaseMarginDeg"]):
            failed.append("phaseMarginDeg")
        if delta > float(merged_goals["maxBomDeltaCny"]):
            failed.append("bomDeltaCny")
        return failed, not failed

    metrics_before, before_detail = _eval_candidate(proj0, nt, target_des, rail_loads_w, pcb_env)
    edge0 = before_detail.get("regEdge") or _find_reg_edge(proj0, nt, target_des) or {}
    metrics_before = {
        "des": target_des,
        "mpn": str(edge0.get("mpn") or ""),
        "toRail": str(edge0.get("toRail") or ""),
        **metrics_before,
    }
    sh0 = int(edge0.get("sheetIndex", 0))
    raw_out = str(edge0.get("rawOutNet") or edge0.get("outNet") or "")
    fb_net = str(edge0.get("fbNet") or "")
    vin = float(edge0.get("fromV") or 0.0)

    def add_c1(p: dict[str, Any]) -> list[str]:
        for des in ("C_OPT1", "C_OPT2"):
            _add_cap(p, sh0, des, "22uF", raw_out, "0")
        return ["Add 2x 22uF ceramic output caps"]

    def add_c2(p: dict[str, Any]) -> list[str]:
        _add_cap(p, sh0, "C_OPT0", "100uF", raw_out, "0")
        return ["Add 100uF bulk output cap"] + add_c1(p)

    def thermal(p: dict[str, Any]) -> list[str]:
        return _add_thermal_eco(p, target_des)

    def c6(p: dict[str, Any]) -> list[str]:
        acts = ["Add 47pF C_CFF across raw output and feedback"]
        _add_cap(p, sh0, "C_CFF", "47pF", raw_out, fb_net)
        return acts + add_c1(p) + thermal(p)

    def c7(p: dict[str, Any]) -> list[str]:
        mpn = "TPS54302" if vin > 5.5 else "MP2155"
        _patch_part(p, target_des, mpn=mpn, val=mpn)
        acts = [f"Swap {target_des} to {mpn}"] + [_recalibrate_fb(p, edge0, mpn)] + add_c1(p)
        return acts + thermal(p)

    specs = [
        ("C1", "Add 2x 22uF output caps", 0.36, add_c1),
        ("C2", "Add bulk and ceramic output caps", 1.15, add_c2),
        ("C3", "Thermal vias and local copper pour", 0.00, thermal),
        ("C4", "Ceramic caps plus thermal ECO", 0.36, lambda p: add_c1(p) + thermal(p)),
        ("C5", "Bulk caps plus thermal ECO", 1.15, lambda p: add_c2(p) + thermal(p)),
        ("C6", "Feed-forward cap plus ceramic and thermal", 0.42, c6),
        ("C7", "Regulator swap plus ceramic and thermal", 1.85, c7),
    ]
    evaluated: list[dict[str, Any]] = []
    for cid, title, delta, apply_fn in specs:
        cand = copy.deepcopy(proj0)
        actions = [a for a in apply_fn(cand) if a]
        metrics, detail = _eval_candidate(cand, nt, target_des, rail_loads_w, pcb_env)
        failed, all_pass = constrain(metrics, delta)
        evaluated.append({"id": cid, "title": title, "summary": "; ".join(actions),
                          "actions": actions, "allPass": all_pass, "failedConstraints": failed,
                          "bomDeltaCny": delta, "metricsAfter": metrics, "patchedProject": cand,
                          "_detail": detail})
    feasible = [x for x in evaluated if x["allPass"]]
    ranked = sorted(feasible, key=lambda x: (x["bomDeltaCny"], x["metricsAfter"]["tJunctionC"] + x["metricsAfter"]["droopPct"] * 2.0))
    ranked += sorted((x for x in evaluated if not x["allPass"]), key=lambda x: (len(x["failedConstraints"]), x["bomDeltaCny"]))
    clean = [{k: v for k, v in x.items() if k != "_detail"} for x in ranked[:3]]
    return {"targetDes": target_des, "goals": merged_goals, "metricsBefore": metrics_before,
            "solutions": clean, "evaluatedCount": len(evaluated), "feasibleCount": len(feasible)}
