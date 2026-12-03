#!/usr/bin/env python3
"""
EasySim Self-Consistency Checker.
Detects contradictions, physical conservation violations, unverified estimates,
and false-PASS reports before conclusions reach the engineer or AI Copilot.
"""
from __future__ import annotations

from typing import Any

from engine.power_tree import _infer_explicit_rail_voltage


def check_sequencing_result(seq: dict[str, Any] | None) -> list[dict[str, Any]]:
    findings: list[dict[str, Any]] = []
    if not seq:
        return findings

    rails = seq.get("rails") or []
    checks = seq.get("checks") or []
    status = str(seq.get("status") or "").upper()
    bad_targets = [r for r in rails if r.get("targetV") is None or float(r["targetV"]) <= 0.3]
    failed_checks = [c for c in checks if str(c.get("status") or "").upper() == "FAIL"]
    unasserted = [r for r in rails if not r.get("pgAsserted")]

    if status == "PASS" and (bad_targets or failed_checks or unasserted):
        ev_parts = []
        if bad_targets:
            bad_desc = ", ".join(f"{r.get('name')}={r.get('targetV')}V" for r in bad_targets)
            ev_parts.append(f"异常目标电压: {bad_desc}")
        if failed_checks:
            ev_parts.append(f"失败检查: {[c.get('id') for c in failed_checks]}")
        if unasserted:
            ev_parts.append(f"PG未置位: {[r.get('name') for r in unasserted]}")
        findings.append({
            "id": "CONSIST-SEQ-FAKE-PASS",
            "severity": "CRITICAL",
            "domain": "powerSequencing",
            "message": "上电时序报告为 PASS 但存在异常目标电压或失败门禁",
            "evidence": "; ".join(ev_parts),
            "suggestion": "拒绝将本次上电时序作为签核通过结论，先剔除负压/信号网络并排查父子时序顺序",
        })
    elif failed_checks:
        findings.append({
            "id": "CONSIST-SEQ-CHECK-FAIL",
            "severity": "WARN",
            "domain": "powerSequencing",
            "message": "上电时序存在核查未通过项",
            "evidence": "; ".join(f"{c.get('id')}: {c.get('detail')}" for c in failed_checks),
            "suggestion": "调整各级 EN 延时或 RC 软启动时间常数以满足先后顺序与 PG 门槛",
        })
    assumed_chk = next((c for c in checks if c.get("id") == "SEQ-ASSUMPTIONS" and "假设" in str(c.get("detail") or "")), None)
    if assumed_chk:
        findings.append({
            "id": "CONSIST-SEQ-ASSUMED-EN",
            "severity": "INFO",
            "domain": "powerSequencing",
            "message": "上电顺序由 MCU 固件控制，当前使能时刻为假设值",
            "evidence": str(assumed_chk.get("detail") or ""),
            "suggestion": "在时序卡片手动输入真实固件各 EN 引脚延时（ms）后重新仿真核验",
        })
    return findings


def run_consistency_checks(full: dict[str, Any], project: dict[str, Any] | None = None) -> dict[str, Any]:
    findings: list[dict[str, Any]] = []
    pt = full.get("powerTree") or {}
    op = (full.get("spice") or {}).get("op") or {}
    op_nodes_u = {str(k).upper(): float(v) for k, v in (op.get("nodes") or {}).items()} if op.get("converged") else {}

    # 1. Power tree invalid voltages
    low_rails = [r for r in (pt.get("rails") or []) if r.get("voltageV") is None or float(r["voltageV"]) <= 0.3]
    if low_rails:
        findings.append({
            "id": "CONSIST-PT-LOW-VOLT",
            "severity": "WARN",
            "domain": "powerTree",
            "message": f"电源树中存在 {len(low_rails)} 条无法确定正标称电压的节点",
            "evidence": ", ".join(f"{r.get('name')}={r.get('voltageV')}V" for r in low_rails[:5]),
            "suggestion": "在原理图电源网络名中明确标注电压等级或接入直流源驱动后再做时序与压降分析",
        })

    # 2. Regulator edges where SPICE OP actually solved that rail (`voltageSource == "op"`) and deviates > 10%
    rail_vsrc = {str(r.get("name") or ""): r.get("voltageSource") for r in (pt.get("rails") or [])}
    for e in pt.get("edges") or []:
        to_r = str(e.get("toRail") or "")
        to_u = to_r.upper()
        if rail_vsrc.get(to_r) != "op" and e.get("toVSource") != "op":
            continue
        name_v = _infer_explicit_rail_voltage(to_r)
        if to_u in op_nodes_u and name_v and name_v > 0.3:
            op_v = op_nodes_u[to_u]
            if abs(op_v - name_v) / name_v > 0.10:
                findings.append({
                    "id": "CONSIST-PT-OP-MISMATCH",
                    "severity": "WARN",
                    "domain": "powerTree",
                    "message": f"稳压器 {e.get('des')} 输出轨 {to_r} OP 实算与网络命名标称电压偏差 >10%",
                    "evidence": f"SPICE OP={op_v:.3f}V vs 命名推断={name_v:.3f}V",
                    "suggestion": "核对反馈分压电阻比值或网表负载连接",
                })

    # 2b. Power network checks: FB setpoint vs net name mismatch, LDO dropout, and energy balance
    pn = full.get("powerNetwork") or {}
    for reg in pn.get("regulators") or []:
        rail = str(reg.get("toRail") or "")
        target_v = reg.get("vDesignTarget")
        op_v = op_nodes_u.get(rail.upper())
        v_set = float(reg.get("vSet") or 0.0)
        reference = target_v if target_v is not None else op_v
        if reg.get("vSetSource") == "fbDivider" and reference is not None and reference > 0.2 and abs(v_set - reference) / reference > 0.05:
            div = reg.get("divider") or {}
            target_label = f"{target_v:.3f} V（网络名推断）" if target_v is not None else "未声明"
            op_label = f"{op_v:.3f} V" if op_v is not None else "未评估"
            comparison = "设计目标" if target_v is not None else "SPICE 工作点"
            findings.append({
                "id": "CONSIST-FB-SETPOINT",
                "severity": "WARN",
                "domain": "powerNetwork",
                "des": reg.get("des"),
                "message": f"稳压器 {reg.get('des')} ({rail}) 反馈分压计算与{comparison}不一致",
                "evidence": f"设计目标：{target_label}；SPICE 工作点：{op_label}；反馈分压计算：{v_set:.3f} V（{div.get('topDes', 'Rtop')}={div.get('topOhm')} Ω / {div.get('botDes', 'Rbot')}={div.get('botOhm')} Ω，Vref={reg.get('vref')} V）",
                "suggestion": "核对设计目标、实际阻值、芯片后缀及 Vref；检查 SPICE 模型是否真实反映反馈网络。",
            })
        if reg.get("dropout"):
            findings.append({
                "id": "CONSIST-LDO-DROPOUT",
                "severity": "WARN",
                "domain": "powerNetwork",
                "message": f"LDO {reg.get('des')} ({reg.get('toRail')}) 输入余量不足进入压差受限区 (Dropout)",
                "evidence": f"Vin={reg.get('vIn')}V -> 实际输出受限于 {v_set}V",
                "suggestion": "抬高前级供电或更换超低压差 LDO/同步 Buck",
            })
    if pn and float(pn.get("energyBalanceErrPct") or 0.0) > 1.0:
        findings.append({
            "id": "CONSIST-PN-ENERGY",
            "severity": "CRITICAL",
            "domain": "powerNetwork",
            "message": "电源网络功率树全局能量不守恒",
            "evidence": f"rootInputW={pn.get('rootInputW')}W vs load+loss={round((pn.get('totalLoadW',0)+pn.get('totalLossW',0)),3)}W (err={pn.get('energyBalanceErrPct')}%)",
            "suggestion": "检查多路并联拓扑或供电环路配置",
        })

    # 3. Thermal power estimation vs SPICE coverage
    th = (full.get("pcbPhysics") or {}).get("thermal") or {}
    hotspots = th.get("hotspots") or []
    if hotspots:
        top_h = hotspots[0]
        if top_h.get("powerSource") in ("workloadEstimate", "default"):
            findings.append({
                "id": "CONSIST-TH-ESTIMATED-TOP",
                "severity": "INFO",
                "domain": "thermal",
                "message": "最高结温由查表功耗主导",
                "evidence": f"最热器件 {top_h.get('des')} ({top_h.get('val','')}) = {top_h.get('tJunctionC')}°C, 功耗 {top_h.get('powerW')}W 来自 {top_h.get('powerSource')}",
                "suggestion": "在报告中如实声明功耗为型号经验估值，并以实测红外热像图校准对流系数 h",
            })

    sum_hot_w = sum(float(h.get("powerW") or 0.0) for h in hotspots)
    spice_tot_w = float(op.get("totalPowerW") or 0.0)
    if spice_tot_w > 0.0 and sum_hot_w > 3.0 * spice_tot_w:
        findings.append({
            "id": "CONSIST-TH-SPICE-GAP",
            "severity": "WARN",
            "domain": "thermal",
            "message": "热功耗主要来自估算，SPICE 未覆盖数字负载",
            "evidence": f"PCB 热汇总 {sum_hot_w:.2f}W vs SPICE OP 整板 {spice_tot_w:.2f}W (>3x)",
            "suggestion": "切勿把 SPICE OP 整板功耗当作整板总耗散，应结合 FPGA/SoC 功耗评估工具核实",
        })

    # 4. Thermal critical hotspot vs DFM thermal pass conflict
    dfm = full.get("dfmChecks")
    dfm_thermal_pass = False
    if isinstance(dfm, dict) and str(dfm.get("overall", "")).upper() == "PASS":
        dfm_thermal_pass = True
    elif isinstance(dfm, list):
        for chk in dfm:
            if chk.get("id") == "SIM-THERMAL-DERATING" and str(chk.get("status", "")).upper() == "PASS":
                dfm_thermal_pass = True
                break
    over_temp = [h for h in hotspots if float(h.get("tJunctionC", 0.0)) >= float(h.get("tjLimitC", 125.0)) - 10.0]
    if over_temp and dfm_thermal_pass:
        findings.append({
            "id": "CONSIST-TH-DFM-CONFLICT",
            "severity": "CRITICAL",
            "domain": "thermal",
            "message": "存在逼近结温极限的热点器件但 DFM 热降额门禁却显示 PASS",
            "evidence": ", ".join(f"{h.get('des')} Tj={h.get('tJunctionC')}°C (限值 {h.get('tjLimitC')}°C)" for h in over_temp[:3]),
            "suggestion": "立即排查结温降额阈值并采取散热过孔/铜皮增强或降压降额措施",
        })

    # 5. Loop stability phase margin
    pm = (full.get("loopStability") or {}).get("phaseMarginDeg")
    if pm is not None:
        pm_val = float(pm)
        if pm_val < 0.0:
            findings.append({
                "id": "CONSIST-LOOP-UNSTABLE",
                "severity": "CRITICAL",
                "domain": "loopStability",
                "message": "反馈环路相位裕度为负，存在振荡风险",
                "evidence": f"phaseMarginDeg={pm_val:.1f}deg",
                "suggestion": "重新设计反馈补偿网络（增大超前电容或降低穿越频率）",
            })
        elif pm_val < 30.0:
            findings.append({
                "id": "CONSIST-LOOP-LOW-PM",
                "severity": "WARN",
                "domain": "loopStability",
                "message": "反馈环路相位裕度低于 30deg 工程安全线",
                "evidence": f"phaseMarginDeg={pm_val:.1f}deg (<30deg)",
                "suggestion": "调整输出电容 ESR 或反馈补偿零极点以提高瞬态阻尼",
            })

    # 6. Electro-thermal coupling non-convergence
    et = full.get("electroThermal") or {}
    if et.get("coupled") and abs(float(et.get("deltaTjC") or 0.0)) > 10.0:
        findings.append({
            "id": "CONSIST-ET-DIVERGE",
            "severity": "WARN",
            "domain": "electroThermal",
            "message": "电热耦合两次迭代未收敛",
            "evidence": f"initialTjC={et.get('initialTjC')}°C -> convergedTjC={et.get('convergedTjC')}°C (delta={et.get('deltaTjC')}°C)",
            "suggestion": "器件处于温升-功耗正反馈强耦合区，需降低环境温度或强化散热路径",
        })

    # 7. SPICE conservation check
    if spice_tot_w < -1e-4:
        findings.append({
            "id": "CONSIST-SPICE-NEG-POWER",
            "severity": "CRITICAL",
            "domain": "spice",
            "message": "能量不守恒：SPICE OP 整板耗散功率为负值",
            "evidence": f"totalPowerW={spice_tot_w:.4f}W",
            "suggestion": "检查受控源/激励极性或电源分支电流方向定义是否异常",
        })

    rank = {"CRITICAL": 3, "WARN": 2, "INFO": 1}
    worst = "NONE"
    best_r = 0
    for f in findings:
        r = rank.get(f["severity"], 0)
        if r > best_r:
            best_r = r
            worst = f["severity"]

    return {
        "findings": findings,
        "count": len(findings),
        "worstSeverity": worst,
    }
