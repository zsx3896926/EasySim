#!/usr/bin/env python3
"""
EasySim Per-Domain Simulation Confidence Annotator.
Evaluates model fidelity, estimated inputs vs solved quantities, error bands,
and produces a weighted 0-100 confidence score.
"""
from __future__ import annotations

import re
from typing import Any


def assess_confidence(
    full: dict[str, Any],
    benchmark: dict[str, Any] | None = None,
    netlist_text: str = "",
) -> dict[str, Any]:
    items: list[dict[str, Any]] = []

    # 1. Thermal domain
    pn_regs = (full.get("powerNetwork") or {}).get("regulators") or []
    user_load_regs = sum(1 for r in pn_regs if r.get("loadSource") == "user")
    has_user_loads = bool(pn_regs) and (user_load_regs / len(pn_regs) >= 0.5)
    hotspots = (full.get("pcbPhysics") or {}).get("thermal", {}).get("hotspots") or []
    top5 = hotspots[:5]
    est_inputs = [
        f"{h.get('des','?')} {h.get('val','')} {h.get('powerW',0)}W ({h.get('powerSource')})".strip()
        for h in top5
        if h.get("powerSource") in ("workloadEstimate", "default")
    ]
    for h in top5:
        if h.get("powerSource") == "powerNetwork":
            est_inputs.append(
                f"{h.get('des','?')} {h.get('powerW',0)}W ({'用户功耗表+热耦损耗推导' if has_user_loads else 'powerNetwork 损耗推算，下游数字负载仍为估算'})"
            )
    top_src = hotspots[0].get("powerSource") if hotspots else "default"
    if top_src in ("workloadEstimate", "default"):
        th_level = "LOW"
        th_score = 35
        th_band = "结温温升 +-30%"
        th_basis = "最高热点功耗由查表或默认值估算，无 SPICE 或实测功耗"
    elif est_inputs:
        th_level = "MEDIUM"
        th_score = 62 if has_user_loads else 55
        th_band = "结温温升 +-20%" if has_user_loads else "结温温升 +-30%"
        th_basis = (
            "热功耗由用户导入功耗表与电热损耗耦合推导，仍不含实际风道标定"
            if has_user_loads
            else "主热源由 SPICE 或电源网络功率流推导，部分器件含估算负载"
        )
    else:
        th_level = "MEDIUM"
        th_score = 62
        th_band = "结温温升 +-15%"
        th_basis = "2.5D 有限体积网格传导/对流模型（无 3D 散热器或实测标定最高仅 MEDIUM）"
    items.append({
        "domain": "thermal",
        "label": "PCB 2.5D 稳态热场",
        "level": th_level,
        "score": th_score,
        "basis": th_basis,
        "estimatedInputs": est_inputs,
        "errorBand": th_band,
        "note": "含查表数字核心功耗，建议红外热成像标定反演对流系数 h" if est_inputs else "2.5D 平面等价导热系数模型",
    })

    # 2. SPICE circuit domain
    model_sources = full.get("modelSources") or {}
    has_vendor = int(model_sources.get("vaultModelCount", 0)) > 0 or bool(model_sources.get("requestVendorLib"))
    has_macro = bool(re.search(r"\b(?:BUCK_CTRL|LDO)\b|^\s*B\S+", netlist_text or "", re.I | re.M))
    ls_backend = str((full.get("loopStability") or {}).get("solverBackend") or "")
    has_ngspice_loop = ls_backend.startswith("ngspice")
    if has_vendor:
        sp_level = "MEDIUM"
        sp_score = 75
        sp_basis = f"已注入本地 Model Vault ({model_sources.get('vaultModelCount', 0)} 个) 或用户原厂模型库"
        sp_note = "外挂原厂子电路模型生效中"
    elif has_macro or not netlist_text:
        sp_level = "MEDIUM"
        sp_score = 60
        sp_basis = "采用内置通用行为级宏模型 (BUCK_CTRL/LDO/B源) 求解"
        sp_note = "通用行为级模型"
    else:
        sp_level = "MEDIUM"
        sp_score = 64
        sp_basis = "纯无源/标准二极管 MNA 求解"
        sp_note = "缺少实测瞬态开关寄生校准"
    if has_ngspice_loop:
        sp_score = min(85, sp_score + 5)
        sp_basis = f"{sp_basis}; 单路真实子电路 ngspice AC 环路仿真生效"
    items.append({
        "domain": "spice",
        "label": "SPICE 工作点与瞬态",
        "level": sp_level,
        "score": sp_score,
        "basis": sp_basis,
        "estimatedInputs": [],
        "errorBand": "+-5% 直流, 瞬态更大",
        "note": sp_note,
    })

    # 3. Power Tree domain
    rails = (full.get("powerTree") or {}).get("rails") or []
    computed_rails = [r for r in rails if r.get("voltageSource") in ("op", "powerNet")]
    name_rails = [r.get("name", "") for r in rails if r.get("voltageSource") not in ("op", "powerNet")]
    frac_computed = (len(computed_rails) / len(rails)) if rails else 0.0
    if has_user_loads and frac_computed >= 0.5:
        pt_level = "HIGH" if frac_computed >= 0.85 else "MEDIUM"
        pt_score = 78
        pt_basis = f"{len(computed_rails)}/{max(1, len(rails))} 轨分压实算，且 {user_load_regs}/{len(pn_regs)} 路采用导入功耗表"
        pt_note = f"已导入用户功耗表覆盖 {user_load_regs}/{len(pn_regs)} 路负载估值"
    elif frac_computed >= 0.5:
        pt_level = "MEDIUM"
        pt_score = 60
        pt_basis = f"{len(computed_rails)}/{max(1, len(rails))} 条电源轨已由 SPICE OP 或反馈分压网络实算"
        pt_note = "电压来自反馈分压计算，负载功耗为估算"
    else:
        pt_level = "LOW"
        pt_score = 35
        pt_basis = f"{len(name_rails)}/{max(1, len(rails))} 条电源轨标称电压仅由网络命名推断"
        pt_note = "缺少反馈分压计算或 OP 实算驱动"
    items.append({
        "domain": "powerTree",
        "label": "电源树压差与分压",
        "level": pt_level,
        "score": pt_score,
        "basis": pt_basis,
        "estimatedInputs": [f"{n} (命名反推)" for n in name_rails[:5]],
        "errorBand": "+-5% (分压计算) / 负载估值 +-30%" if frac_computed >= 0.5 else "+-10% (名称反推电压未涵盖带载压降)",
        "note": pt_note,
    })

    # 4. Signal Integrity domain
    items.append({
        "domain": "si",
        "label": "嘉立创叠层阻抗与眼图",
        "level": "MEDIUM",
        "score": 60,
        "basis": "Hammerstad-Jensen 闭式耦合 + 2D 准静态横截面场校验",
        "estimatedInputs": [],
        "errorBand": "+-8% 阻抗（闭式/2D 准静态）",
        "note": "未包含真实封装绑定线与连接器 3D 全波 S 参数（除非手动上传 .s2p）",
    })

    # 5. PDN Impedance & Cavity domain
    items.append({
        "domain": "pdn",
        "label": "PDN 阻抗与平面谐振",
        "level": "LOW",
        "score": 42,
        "basis": "矩形平面亥姆霍兹解析本征模与集总电容 ESL 阻尼",
        "estimatedInputs": [],
        "errorBand": "谐振频率 +-10%, |Z| 仅定性",
        "note": "未对异形分割铜皮与过孔回流平面作 3D 全波有限元",
    })

    # Benchmark adjustments if provided
    if benchmark and isinstance(benchmark.get("cases"), list):
        by_dom: dict[str, list[dict[str, Any]]] = {}
        for c in benchmark["cases"]:
            if not c.get("skipped"):
                by_dom.setdefault(str(c.get("domain", "")), []).append(c)
        for it in items:
            d = it["domain"]
            b_cases = by_dom.get(d, [])
            if not b_cases:
                continue
            if all(c.get("pass") for c in b_cases):
                it["score"] = min(92, int(it["score"]) + 10)
                it["basis"] = f"{it['basis']}; 基准对标全部通过 (+10)"
            else:
                it["score"] = min(int(it["score"]), 45)
                it["level"] = "LOW"
                failed_ids = [c["id"] for c in b_cases if not c.get("pass")]
                it["basis"] = f"{it['basis']}; 存在基准对标未通过用例 ({', '.join(failed_ids)})"

    weights = {"thermal": 0.30, "spice": 0.30, "powerTree": 0.15, "si": 0.15, "pdn": 0.10}
    total_w = sum(weights.get(it["domain"], 0.1) for it in items)
    overall_score = int(round(sum(it["score"] * weights.get(it["domain"], 0.1) for it in items) / max(1e-6, total_w)))
    overall_level = "HIGH" if overall_score >= 75 else ("MEDIUM" if overall_score >= 50 else "LOW")

    return {
        "overallLevel": overall_level,
        "score": overall_score,
        "items": items,
    }
