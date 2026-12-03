#!/usr/bin/env python3
"""
EasySim Closed-Loop Verified Auto-Fix Engine.
Applies proposed schematic resistor/enable-timing changes on isolated copies,
re-runs power network + EN/PG sequencing physics, and ONLY accepts changes
that resolve the targeted finding without introducing new FAIL/CRITICAL issues.
"""
from __future__ import annotations

import copy
import math
from typing import Any

from engine.power_network import parse_resistance, solve_power_network
from engine.power_tree import extract_power_tree, simulate_power_sequencing

_E96_MANTISSAS = [
    1.00, 1.02, 1.05, 1.07, 1.10, 1.13, 1.15, 1.18, 1.21, 1.24, 1.27, 1.30,
    1.33, 1.37, 1.40, 1.43, 1.47, 1.50, 1.54, 1.58, 1.62, 1.65, 1.69, 1.74,
    1.78, 1.82, 1.87, 1.91, 1.96, 2.00, 2.05, 2.10, 2.15, 2.21, 2.26, 2.32,
    2.37, 2.43, 2.49, 2.55, 2.61, 2.67, 2.74, 2.80, 2.87, 2.94, 3.01, 3.09,
    3.16, 3.24, 3.32, 3.40, 3.48, 3.57, 3.65, 3.74, 3.83, 3.92, 4.02, 4.12,
    4.22, 4.32, 4.42, 4.53, 4.64, 4.75, 4.87, 4.99, 5.11, 5.23, 5.36, 5.49,
    5.62, 5.76, 5.90, 6.04, 6.19, 6.34, 6.49, 6.65, 6.81, 6.98, 7.15, 7.32,
    7.50, 7.68, 7.87, 8.06, 8.25, 8.45, 8.66, 8.87, 9.09, 9.31, 9.53, 9.76,
]


def _snap_e96_str(ohms: float) -> str:
    ohms = max(1.0, float(ohms))
    exp = math.floor(math.log10(ohms))
    mant = ohms / (10.0 ** exp)
    best_m = min(_E96_MANTISSAS, key=lambda m: abs(m - mant))
    val = best_m * (10.0 ** exp)
    if val >= 1e6:
        return f"{round(val / 1e6, 2):g}M"
    if val >= 1e3:
        return f"{round(val / 1e3, 2):g}k"
    return f"{round(val, 1):g}"


def apply_fix_changes(
    project: dict[str, Any],
    enable_timing_ms: dict[str, float] | None,
    changes: list[dict[str, Any]],
) -> tuple[dict[str, Any], dict[str, float]]:
    """Applies resistorValue and enableTiming edits cleanly on deep copies."""
    proj_copy = copy.deepcopy(project)
    timing_copy: dict[str, float] = {str(k): float(v) for k, v in (enable_timing_ms or {}).items()}
    for ch in changes or []:
        ctype = str(ch.get("type") or "")
        if ctype == "resistorValue":
            des_u = str(ch.get("des") or "").strip().upper()
            to_val = str(ch.get("to") or "").strip()
            if not des_u or not to_val:
                continue
            for sh in proj_copy.get("sheets") or []:
                for pt in sh.get("parts") or []:
                    if str(pt.get("des") or "").strip().upper() == des_u:
                        pt["val"] = to_val
            for b in proj_copy.get("bom") or []:
                if str(b.get("des") or "").strip().upper() == des_u:
                    b["val"] = to_val
        elif ctype == "enableTiming":
            net = str(ch.get("net") or "").strip()
            if net and ch.get("ms") is not None:
                timing_copy[net] = round(float(ch["ms"]), 2)
    return proj_copy, timing_copy


def _evaluate_power_state(
    project: dict[str, Any],
    netlist: str,
    timing: dict[str, float] | None,
) -> dict[str, Any]:
    pt = extract_power_tree(project, netlist)
    pn = solve_power_network(project, pt) if pt.get("edges") else None
    seq = simulate_power_sequencing(
        pt,
        project=project if project.get("sheets") else None,
        enable_timing_ms=timing,
        power_network=pn,
    )
    findings: list[dict[str, Any]] = []
    needs_human: list[dict[str, Any]] = []

    if pn:
        if float(pn.get("energyBalanceErrPct") or 0.0) > 1.0:
            findings.append({
                "key": "CONSIST-PN-ENERGY",
                "id": "CONSIST-PN-ENERGY",
                "severity": "CRITICAL",
                "domain": "powerNetwork",
                "message": "电源网络能量不守恒",
                "fixable": False,
            })
        for reg in pn.get("regulators") or []:
            v_name = float(reg.get("vDesignTarget") or 0.0)
            v_set = float(reg.get("vSet") or 0.0)
            if reg.get("vSetSource") == "fbDivider" and v_name > 0.2 and abs(v_set - v_name) / v_name > 0.05:
                div = reg.get("divider") or {}
                findings.append({
                    "key": f"CONSIST-FB-SETPOINT:{reg.get('des')}",
                    "id": "CONSIST-FB-SETPOINT",
                    "severity": "WARN",
                    "domain": "powerNetwork",
                    "regDes": reg.get("des"),
                    "toRail": reg.get("toRail"),
                    "vName": v_name,
                    "vSet": v_set,
                    "vref": reg.get("vref"),
                    "divider": div,
                    "message": f"{reg.get('des')} ({reg.get('toRail')}) 分压计算={v_set}V vs 命名={v_name}V",
                    "fixable": bool(div.get("topDes") and div.get("botOhm") and reg.get("vref")),
                })
            if reg.get("dropout"):
                needs_human.append({
                    "id": f"CONSIST-LDO-DROPOUT:{reg.get('des')}",
                    "message": f"LDO {reg.get('des')} 压差受限 ({reg.get('vIn')}V -> {v_set}V)",
                    "reason": "需人工更换器件或调整供电拓扑，规则修复不自动更换拓扑",
                })

    for chk in seq.get("checks") or []:
        st = str(chk.get("status") or "")
        if st == "FAIL":
            findings.append({
                "key": chk["id"],
                "id": chk["id"],
                "severity": "CRITICAL",
                "domain": "powerSequencing",
                "message": str(chk.get("detail") or chk["id"]),
                "fixable": chk["id"] in ("SEQ-INPUT-READY", "SEQ-PARENT-ORDER", "SEQ-GPIO-AFTER-MCU"),
            })
        elif st == "ASSUMED" and "假设" in str(chk.get("detail") or ""):
            needs_human.append({
                "id": "SEQ-ASSUMPTIONS",
                "message": str(chk.get("detail")),
                "reason": "EN 由 MCU 固件控制，需硬件/软件工程师填入真实使能延时",
            })

    needs_human.append({
        "id": "THERMAL-ESTIMATES",
        "message": "数字芯片结温与热功耗仍基于 BOM 经验查表估算",
        "reason": "需实测热像图或功耗工具导出后人工确认，自动闭环不会编造实测值",
    })

    return {"pt": pt, "pn": pn, "seq": seq, "findings": findings, "needsHuman": needs_human}


def _propose_pending_decision(
    finding: dict[str, Any],
    project: dict[str, Any],
    netlist: str,
    timing: dict[str, float],
) -> dict[str, Any]:
    div = finding.get("divider") or {}
    vref = float(finding["vref"])
    v_target = float(finding["vName"])
    r_top_des = str(div["topDes"])
    r_bot = float(div["botOhm"])
    r_top_new = max(100.0, r_bot * (v_target / vref - 1.0))
    to_str = _snap_e96_str(r_top_new)
    old_val = f"{div.get('topOhm')}Ohm"
    chg = {"type": "resistorValue", "des": r_top_des, "from": old_val, "to": to_str}

    cand_proj, _ = apply_fix_changes(project, timing, [chg])
    pt_p = extract_power_tree(cand_proj, netlist)
    pn_p = solve_power_network(cand_proj, pt_p) if pt_p.get("edges") else {}
    reg_match = next((r for r in (pn_p.get("regulators") or []) if r.get("des") == finding.get("regDes")), None)
    r_new_ohm = parse_resistance(to_str) or r_top_new
    preview_v = float(reg_match["vSet"]) if reg_match else round(vref * (1.0 + r_new_ohm / r_bot), 3)

    return {
        "findingId": finding["key"],
        "regDes": finding.get("regDes"),
        "toRail": finding.get("toRail"),
        "vName": v_target,
        "vSet": float(finding.get("vSet") or 0.0),
        "vref": vref,
        "divider": div,
        "message": finding["message"],
        "reason": "反馈分压反推电压与网络命名不符（疑似，可能为阻值误标、网络标错或 IC 后缀 Vref 差异），默认不自动改阻值，请人工选择方案",
        "options": [
            {
                "id": "A",
                "label": f"修改上分压 {r_top_des}: {old_val} -> {to_str} (公式预览 {preview_v}V)",
                "previewVSet": preview_v,
                "changes": [chg],
            },
            {
                "id": "B",
                "label": f"保持当前阻值，确认网络名 {finding.get('toRail')} 标错（仅记录人工核查，不改图）",
                "changes": [],
            },
            {
                "id": "C",
                "label": f"核查 IC 规格书后缀 Vref 是否有误（当前按 Vref={vref}V 计算）",
                "changes": [],
            },
        ],
    }


def _propose_rule_fix(
    findings: list[dict[str, Any]],
    seq: dict[str, Any],
    timing: dict[str, float],
    skip_keys: set[str],
) -> tuple[dict[str, Any] | None, dict[str, Any] | None, str]:
    rails_by_name = {r["name"]: r for r in (seq.get("rails") or [])}
    for f in findings:
        if f["key"] in skip_keys or not f.get("fixable"):
            continue
        if f["id"] in ("SEQ-INPUT-READY", "SEQ-PARENT-ORDER", "SEQ-GPIO-AFTER-MCU"):
            # Compute worst-case required enable timing per GPIO EN net across all rails sharing it
            net_needed: dict[str, float] = {}
            net_cur: dict[str, float] = {}
            for r in seq.get("rails") or []:
                es = r.get("enableSource") or {}
                if es.get("type") != "gpio" or not es.get("net"):
                    continue
                net_n = str(es["net"])
                req_ms = float(net_needed.get(net_n, 0.0))
                pr = r.get("parentRail")
                if pr and pr in rails_by_name:
                    req_ms = max(req_ms, float(rails_by_name[pr]["t90Ms"]) + 1.0)
                mcu_r = es.get("driverSupplyRail")
                if mcu_r and mcu_r in rails_by_name:
                    req_ms = max(req_ms, float(rails_by_name[mcu_r]["t90Ms"]) + 1.2)
                net_needed[net_n] = req_ms
                net_cur[net_n] = float(timing.get(net_n, es.get("timingMs") or 4.0))

            msg = str(f.get("message") or "")
            ordered_nets = sorted(
                net_needed.keys(),
                key=lambda k: (0 if k in msg or any(r["name"] in msg and (r.get("enableSource") or {}).get("net") == k for r in (seq.get("rails") or [])) else 1, -net_needed[k]),
            )
            for net_n in ordered_nets:
                if net_needed[net_n] > net_cur[net_n] + 0.05:
                    new_ms = round(net_needed[net_n], 2)
                    chg = {"type": "enableTiming", "net": net_n, "from": net_cur[net_n], "to": new_ms, "ms": new_ms}
                    return f, chg, f"推迟 {net_n} GPIO 使能至 {new_ms}ms 以满足所有共线电源轨的上级供电就绪要求"
    return None, None, ""


def _count_severe(findings: list[dict[str, Any]]) -> int:
    return sum(1 for f in findings if f.get("severity") in ("CRITICAL", "FAIL"))


def verify_fix_proposal(
    project: dict[str, Any],
    netlist: str,
    enable_timing_ms: dict[str, float] | None,
    changes: list[dict[str, Any]],
    target_finding_ids: list[str] | None = None,
    proposer: str = "llm",
    round_idx: int = 0,
) -> dict[str, Any]:
    """Re-simulates proposed changes and accepts ONLY if targets clear without regression."""
    base_state = _evaluate_power_state(project, netlist, enable_timing_ms)
    base_keys = {f["key"] for f in base_state["findings"]}
    base_sev = _count_severe(base_state["findings"])

    cand_proj, cand_timing = apply_fix_changes(project, enable_timing_ms, changes)
    cand_state = _evaluate_power_state(cand_proj, netlist, cand_timing)
    cand_keys = {f["key"] for f in cand_state["findings"]}
    cand_sev = _count_severe(cand_state["findings"])

    targets = set(target_finding_ids or [])
    if targets:
        resolved = any((t in base_keys or any(k.startswith(t) for k in base_keys)) and not any(k == t or k.startswith(t) for k in cand_keys) for t in targets)
    else:
        resolved = len(cand_keys) < len(base_keys) or cand_sev < base_sev
    no_regression = cand_sev <= base_sev and not any(
        f.get("severity") in ("CRITICAL", "FAIL") and f["key"] not in base_keys for f in cand_state["findings"]
    )
    accepted = bool(changes) and resolved and no_regression

    only_resistors = bool(changes) and all(str(c.get("type") or "") == "resistorValue" for c in changes)
    verification_kind = "formula" if only_resistors else "transientResim"
    reason = (
        "重算复核通过：目标告警已消除且未引入新 FAIL/CRITICAL 问题"
        if accepted
        else ("重算引入了新的时序/能量错误，方案已拒绝回滚" if not no_regression else "重算后目标告警仍未消除，方案已拒绝")
    )
    return {
        "round": round_idx,
        "proposer": proposer,
        "verificationKind": verification_kind,
        "findingId": ", ".join(target_finding_ids or ["GENERAL"]),
        "change": changes,
        "before": [f["message"] for f in base_state["findings"][:4]],
        "after": [f["message"] for f in cand_state["findings"][:4]],
        "accepted": accepted,
        "reason": reason,
        "patchedProject": cand_proj if accepted and any(c.get("type") == "resistorValue" for c in changes) else None,
        "enableTimingMs": cand_timing if accepted else dict(enable_timing_ms or {}),
        "remainingFindings": cand_state["findings"] if accepted else base_state["findings"],
    }


def run_auto_fix_loop(
    project: dict[str, Any],
    netlist: str,
    enable_timing_ms: dict[str, float] | None = None,
    max_iter: int = 4,
) -> dict[str, Any]:
    work_proj = copy.deepcopy(project)
    work_timing: dict[str, float] = {str(k): float(v) for k, v in (enable_timing_ms or {}).items()}
    iterations: list[dict[str, Any]] = []
    applied_changes: list[dict[str, Any]] = []
    resistor_changed = False
    skip_keys: set[str] = set()

    cur_state = _evaluate_power_state(work_proj, netlist, work_timing)

    for rnd in range(1, max_iter + 1):
        target_f, chg, rationale = _propose_rule_fix(cur_state["findings"], cur_state["seq"], work_timing, skip_keys)
        if not target_f or not chg:
            break

        cand_proj, cand_timing = apply_fix_changes(work_proj, work_timing, [chg])
        cand_state = _evaluate_power_state(cand_proj, netlist, cand_timing)

        target_gone = target_f["key"] not in {f["key"] for f in cand_state["findings"]}
        base_sev = _count_severe(cur_state["findings"])
        cand_sev = _count_severe(cand_state["findings"])
        base_keys = {f["key"] for f in cur_state["findings"]}
        new_severe = any(
            f.get("severity") in ("CRITICAL", "FAIL") and f["key"] not in base_keys for f in cand_state["findings"]
        )
        accepted = target_gone and cand_sev <= base_sev and not new_severe

        after_msg = "该告警已消除"
        if not target_gone:
            still = next((f for f in cand_state["findings"] if f["key"] == target_f["key"]), None)
            after_msg = still["message"] if still else "仍未满足阈值"

        iterations.append({
            "round": rnd,
            "proposer": "rule",
            "verificationKind": "transientResim" if chg.get("type") == "enableTiming" else "formula",
            "findingId": target_f["key"],
            "change": chg,
            "before": target_f["message"],
            "after": after_msg,
            "accepted": accepted,
            "reason": rationale if accepted else f"复核失败 ({after_msg})，已回滚",
        })

        if accepted:
            work_proj = cand_proj
            work_timing = cand_timing
            cur_state = cand_state
            applied_changes.append(chg)
            if chg.get("type") == "resistorValue":
                resistor_changed = True
        else:
            skip_keys.add(target_f["key"])

    pending_decisions: list[dict[str, Any]] = []
    for f in cur_state["findings"]:
        if f["id"] == "CONSIST-FB-SETPOINT" and f.get("fixable"):
            pending_decisions.append(_propose_pending_decision(f, work_proj, netlist, work_timing))

    return {
        "iterations": iterations,
        "appliedChanges": applied_changes,
        "pendingDecisions": pending_decisions,
        "patchedProject": work_proj if resistor_changed else None,
        "enableTimingMs": work_timing,
        "remainingFindings": cur_state["findings"],
        "needsHuman": cur_state["needsHuman"],
        "llmStatus": "skipped",
    }
