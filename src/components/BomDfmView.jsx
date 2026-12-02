import React, { useState } from 'react';
import { ArrowSquareOut, CheckCircle, DownloadSimple, ShieldCheck, Warning } from '@phosphor-icons/react';

export default function BomDfmView({
  project,
  spiceOp,
  pcbPhysics,
  siResult,
  dfmChecks,
  bomCost = null,
  bomAlternatives = [],
  ecoDiff = null,
  baselineSnapshot = null,
  emiResult = null,
  loopStability = null,
  busTiming = null,
  powerTree = null,
  powerNetwork = null,
  powerSequencing = null,
  onRunPowerSequencing = null,
  enableTimingMs = {},
  onEnableTimingChange = null,
  confidence = null,
  consistency = null,
  benchmarkResult = null,
  onRunBenchmark = null,
  onSaveMeasuredCase = null,
  autoFixResult = null,
  onRunAutoFix = null,
  onApplyAutoFix = null,
  onApplyPendingDecision = null,
  railLoadsW = {},
  onImportWorkload = null,
  onResetWorkload = null,
  onInspectRegulator = null,
  electroThermal = null,
  allRegAudit = null,
  onRunAllRegAudit = null,
  constrainedEco = null,
  onRunConstrainedEco = null,
  onApplyConstrainedEco = null,
  onLocateTarget = null,
  simRunning = false,
  onResetBaseline = null,
  onReplaceBomPart = null,
  onExportEpro2,
  exportBusy = false,
  renderMode = 'full', // 'canvas' | 'inspector' | 'full'
}) {
  const [measId, setMeasId] = useState('');
  const [measQty, setMeasQty] = useState('opNode:VOUT');
  const [measVal, setMeasVal] = useState('');
  const [measUnit, setMeasUnit] = useState('V');
  const [measTol, setMeasTol] = useState('3');
  const [wlOpen, setWlOpen] = useState(false);
  const [wlText, setWlText] = useState('');
  const [ecoTarget, setEcoTarget] = useState('');
  const [ecoMaxTj, setEcoMaxTj] = useState('90');
  const [ecoMaxDroop, setEcoMaxDroop] = useState('6.0');
  const [ecoMinPm, setEcoMinPm] = useState('45');
  const [ecoMaxBom, setEcoMaxBom] = useState('5.0');
  const bom = project?.bom || [];
  const powerMap = spiceOp?.componentPowerW || {};
  const hotspots = pcbPhysics?.thermal?.hotspots || [];

  const curMetrics = {
    maxTjC: Number(pcbPhysics?.thermal?.maxJunctionC ?? 25),
    totalPowerMw: Number(((spiceOp?.totalPowerW || 0) * 1000).toFixed(1)),
    pdnPeakZOhm: Number(pcbPhysics?.pdnImpedance?.peakZOhm ?? 0),
    siMismatchPct: Number(siResult?.results?.mismatchPct ?? 0),
    emiMarginDb: Number(emiResult?.marginDb ?? 0),
    phaseMarginDeg: Number(loopStability?.phaseMarginDeg ?? 60),
    bomCostCny: Number(bomCost?.totalCostCny ?? 0),
  };

  const diffRows = baselineSnapshot
    ? [
        {
          label: '最高芯片结温',
          unit: '°C',
          before: baselineSnapshot.maxTjC,
          after: curMetrics.maxTjC,
          betterLower: true,
        },
        {
          label: '整板功耗',
          unit: 'mW',
          before: baselineSnapshot.totalPowerMw,
          after: curMetrics.totalPowerMw,
          betterLower: true,
        },
        {
          label: 'PDN 阻抗尖峰',
          unit: 'Ω',
          before: baselineSnapshot.pdnPeakZOhm,
          after: curMetrics.pdnPeakZOhm,
          betterLower: true,
        },
        {
          label: '叠层阻抗偏差',
          unit: '%',
          before: baselineSnapshot.siMismatchPct,
          after: curMetrics.siMismatchPct,
          betterLower: true,
        },
        {
          label: '传导 EMI 裕量',
          unit: 'dB',
          before: baselineSnapshot.emiMarginDb,
          after: curMetrics.emiMarginDb,
          betterLower: false,
        },
        {
          label: '环路相位裕度',
          unit: '°',
          before: baselineSnapshot.phaseMarginDeg,
          after: curMetrics.phaseMarginDeg,
          betterLower: false,
        },
        {
          label: 'BOM 预估总价',
          unit: '¥',
          before: baselineSnapshot.bomCostCny,
          after: curMetrics.bomCostCny,
          betterLower: true,
        },
      ]
    : [];

  const exportHtmlReport = () => {
    if (!project) return;
    const th = pcbPhysics?.thermal || {};
    const si = siResult?.results || {};
    const esc = (s) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const diffHtml = diffRows
      .map((r) => {
        const delta = Number(r.after) - Number(r.before);
        const improved = r.betterLower ? delta < -1e-3 : delta > 1e-3;
        const regressed = r.betterLower ? delta > 1e-3 : delta < -1e-3;
        const cls = improved ? 'pass' : regressed ? 'crit' : 'neu';
        const dStr = `${delta >= 0 ? '+' : ''}${delta.toFixed(2)} ${r.unit}`;
        return `<tr><td>${esc(r.label)}</td><td>${Number(r.before).toFixed(2)} ${esc(r.unit)}</td><td><strong>${Number(r.after).toFixed(2)} ${esc(r.unit)}</strong></td><td class="${cls}">${esc(dStr)}</td></tr>`;
      })
      .join('');
    const dfmHtml = (dfmChecks || [])
      .map(
        (c) =>
          `<tr><td><span class="badge ${esc(c.status)}">${esc(c.status)}</span></td><td>${esc(c.category)}</td><td>${esc(c.title)}</td><td>${esc(c.measured)}</td><td>${esc(c.detail)}</td></tr>`
      )
      .join('');
    const auditRowsHtml = (allRegAudit?.regulators || [])
      .map(
        (r) =>
          `<tr><td><strong>${esc(r.des)}</strong></td><td>${esc(r.mpn)}</td><td>${esc(r.toRail)}</td><td>${esc(r.crossoverHz)} Hz</td><td>${esc(r.phaseMarginDeg)} deg</td><td>${esc(r.gainMarginDb)} dB</td><td>${esc(r.droopMv)} mV (${esc(r.droopPct)}%)</td><td>${esc(r.compSource || '--')}</td><td><span class="badge ${esc(r.status)}">${esc(r.status)}</span></td></tr>`
      )
      .join('');
    const autoFixHtml = (autoFixResult?.iterations || [])
      .map(
        (it) =>
          `<tr><td>${esc(it.round)}</td><td>${esc(it.proposer)}</td><td>${esc(it.verificationKind || '--')}</td><td>${esc(it.findingId)}</td><td>${esc(it.accepted ? 'ACCEPTED' : 'REJECTED')}</td><td>${esc(it.reason)}</td></tr>`
      )
      .join('');
    const auditHtmlSection = allRegAudit?.regulators?.length
      ? `<h2>4. 全板稳压器 ngspice 环路与负载阶跃体检 (${esc(allRegAudit.summary)})</h2><table><thead><tr><th>位号</th><th>型号</th><th>电源轨</th><th>穿越频率</th><th>相位裕度</th><th>增益裕度</th><th>负载阶跃跌落</th><th>COMP来源</th><th>状态</th></tr></thead><tbody>${auditRowsHtml}</tbody></table>`
      : '';
    const etSummaryLine = electroThermal
      ? `<div><strong>电热耦合反馈:</strong> ${esc(electroThermal.initialTjC ?? '--')} °C -&gt; ${esc(electroThermal.convergedTjC ?? '--')} °C (Rds温漂=${electroThermal.powerNetworkCoupled ? '已耦合' : '未触发'})</div>`
      : '';
    const autoFixSection =
      autoFixHtml || constrainedEco?.appliedTitle
        ? `<h2>5. AI 闭环复核与约束改板记录</h2>${constrainedEco?.appliedTitle ? `<p><strong>已应用帕累托约束方案:</strong> ${esc(constrainedEco.appliedTitle)} (${esc(constrainedEco.targetDes)})</p>` : ''}${autoFixHtml ? `<table><thead><tr><th>轮次</th><th>提出者</th><th>验证类型</th><th>告警</th><th>结论</th><th>说明</th></tr></thead><tbody>${autoFixHtml}</tbody></table>` : ''}`
        : '';
    const bomHtml = bom
      .map((b) => {
        const pwr = powerMap[b.des] ?? powerMap[`X_${b.des}`] ?? 0;
        const hs = hotspots.find((h) => h.des === b.des);
        return `<tr><td><strong>${esc(b.des)}</strong></td><td>${esc(b.val)}</td><td>${esc(b.mpn || b.val)}</td><td>${esc(b.pkg)}</td><td>${esc(b.lcsc || '-')}</td><td>${(pwr * 1000).toFixed(1)} mW</td><td>${hs ? `${hs.tJunctionC.toFixed(1)} °C` : '--'}</td><td><span class="badge ${esc(hs?.status || 'PASS')}">${esc(hs?.status || 'PASS')}</span></td></tr>`;
      })
      .join('');

    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${esc(project.name)} - EasySim 多物理场工程签核报告</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #0f172a; max-width: 1020px; margin: 24px auto; padding: 0 20px; line-height: 1.5; }
  h1 { font-size: 20px; border-bottom: 2px solid #0d9488; padding-bottom: 8px; }
  h2 { font-size: 15px; margin-top: 22px; color: #0f172a; border-left: 3px solid #0d9488; padding-left: 8px; }
  .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; background: #f8fafc; border: 1px solid #cbd5e1; padding: 10px 12px; border-radius: 4px; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
  th { background: #f1f5f9; font-weight: 600; }
  .badge { padding: 1px 6px; border-radius: 3px; font-weight: 700; font-size: 10px; }
  .PASS { background: #dcfce7; color: #166534; }
  .WARN { background: #fef3c7; color: #92400e; }
  .CRITICAL, .FAIL { background: #fee2e2; color: #991b1b; }
  .pass { color: #15803d; font-weight: 700; }
  .crit { color: #b91c1c; font-weight: 700; }
  .neu { color: #64748b; }
  @media print { body { margin: 8mm; } }
</style>
</head>
<body>
  <h1>EasySim 智仿 多物理场工程签核交付报告</h1>
  <div class="meta">
    <div><strong>工程名称:</strong> ${esc(project.name)}</div>
    <div><strong>板框层数:</strong> ${esc(project.pcb?.wMm)}x${esc(project.pcb?.hMm)}mm / ${esc(project.pcb?.layerCount || 2)}层</div>
    <div><strong>最高结温:</strong> ${esc(th.maxJunctionC ?? '--')} °C</div>
    <div><strong>特性阻抗:</strong> ${esc(si.zActualOhm ?? '--')} Ω (偏差 ${esc(si.mismatchPct ?? '--')}%)</div>
    <div><strong>传导 EMI:</strong> ${emiResult ? `${emiResult.marginDb} dB (${emiResult.status})` : '--'}</div>
    <div><strong>环路 PM / 总线:</strong> ${loopStability ? `${loopStability.phaseMarginDeg}° (${loopStability.status})` : '--'}${busTiming ? ` | ${busTiming.busType} tr=${busTiming.riseTimeNs}ns` : ''}</div>
    ${etSummaryLine}
  </div>
  ${diffRows.length ? `<h2>1. 基线 vs 当前优化对比</h2><table><thead><tr><th>KPI 指标</th><th>初始基线</th><th>当前结果</th><th>优化变化</th></tr></thead><tbody>${diffHtml}</tbody></table>` : ''}
  <h2>2. 嘉立创 DFM 与物理门禁签核</h2>
  <table><thead><tr><th>状态</th><th>域</th><th>检查项</th><th>实测值</th><th>工程说明</th></tr></thead><tbody>${dfmHtml}</tbody></table>
  <h2>3. 立创商城 BOM 与电热降额明细</h2>
  <table><thead><tr><th>位号</th><th>参数</th><th>MPN</th><th>封装</th><th>立创 C号</th><th>功耗</th><th>结温</th><th>状态</th></tr></thead><tbody>${bomHtml}</tbody></table>
  ${auditHtmlSection}
  ${autoFixSection}
</body>
</html>`;

    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(project.id || 'easysim').replace(/[^a-zA-Z0-9_-]/g, '_')}_engineering_report.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportSignoffReport = () => {
    if (!project) return;
    const th = pcbPhysics?.thermal || {};
    const pdn = pcbPhysics?.pdn || {};
    const si = siResult?.results || {};
    const md = [
      `# EasySim 智仿 工程多物理场仿真签核报告`,
      ``,
      `- **工程名称**: ${project.name}`,
      `- **工程描述**: ${project.subtitle || '--'}`,
      `- **PCB 规格**: ${project.pcb?.wMm || '--'} x ${project.pcb?.hMm || '--'} mm, ${project.pcb?.layerCount || 2} 层板`,
      `- **SPICE 直流工作点**: ${spiceOp?.converged ? '收敛 (CONVERGED)' : '步进收敛'} | 整板功耗 ${((spiceOp?.totalPowerW || 0) * 1000).toFixed(1)} mW`,
      `- **最高芯片结温**: ${th.maxJunctionC ?? '--'} °C (板面峰值 ${th.maxBoardC ?? '--'} °C)`,
      `- **电源最大压降**: ${pdn.maxDropMv ?? '--'} mV`,
      `- **嘉立创叠层特性阻抗**: ${si.zActualOhm ?? '--'} Ω (目标 ${si.zTargetOhm ?? '--'} Ω, 偏差 ${si.mismatchPct ?? '--'}%)`,
      ``,
      `## 1. 关键节点直流电位 (.OP)`,
      `| 节点 | 电位 (V) |`,
      `|---|---|`,
      ...Object.entries(spiceOp?.nodes || {}).map(([k, v]) => `| ${k} | ${Number(v).toFixed(4)} |`),
      ``,
      `## 2. 立创商城 BOM 与电热降额总表`,
      `| 位号 | 参数 | MPN | 封装 | 立创 C号 | 功耗 (mW) | 结温 (°C) | 状态 |`,
      `|---|---|---|---|---|---|---|---|`,
      ...bom.map((b) => {
        const pwr = powerMap[b.des] ?? powerMap[`X_${b.des}`] ?? 0;
        const hs = hotspots.find((h) => h.des === b.des);
        return `| ${b.des} | ${b.val} | ${b.mpn || b.val} | ${b.pkg} | ${b.lcsc || '-'} | ${(pwr * 1000).toFixed(1)} | ${hs ? hs.tJunctionC.toFixed(1) : '--'} | ${hs ? hs.status : 'PASS'} |`;
      }),
      ``,
      `## 3. 嘉立创制造与仿真签核检查项`,
      ...(dfmChecks || []).map((c) => `- **[${c.status}] ${c.category} - ${c.title}**: ${c.measured} (${c.detail})`),
      ...(allRegAudit?.regulators?.length
        ? [
            ``,
            `## 4. 全板稳压器 ngspice 环路与负载阶跃体检 (${allRegAudit.summary})`,
            `| 位号 | 型号 | 输出轨 | 穿越频率 | 相位裕度 | 增益裕度 | 阶跃跌落 | COMP | 状态 |`,
            `|---|---|---|---|---|---|---|---|---|`,
            ...allRegAudit.regulators.map(
              (r) =>
                `| ${r.des} | ${r.mpn} | ${r.toRail} | ${r.crossoverHz}Hz | ${r.phaseMarginDeg}deg | ${r.gainMarginDb}dB | ${r.droopMv}mV (${r.droopPct}%) | ${r.compSource || '--'} | ${r.status} |`
            ),
          ]
        : []),
      ...(autoFixResult?.iterations?.length || constrainedEco?.appliedTitle
        ? [
            ``,
            `## 5. AI 闭环与约束改板记录`,
            ...(constrainedEco?.appliedTitle
              ? [`- 已应用帕累托约束方案: ${constrainedEco.appliedTitle} (${constrainedEco.targetDes})`]
              : []),
            ...(autoFixResult?.iterations || []).map(
              (it) => `- 第${it.round}轮 [${it.proposer}/${it.verificationKind || '--'}] ${it.findingId}: ${it.accepted ? 'ACCEPTED' : 'REJECTED'} (${it.reason})`
            ),
          ]
        : []),
    ].join('\n');

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(project.id || 'easysim').replace(/[^a-zA-Z0-9_-]/g, '_')}_signoff_report.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const canvasPane = (
    <div className="es-panel" style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
      <div className="es-panel-header" style={{ height: 'auto', minHeight: 32, padding: '4px 10px', flexWrap: 'wrap', gap: 6 }}>
        <div className="es-panel-title">
          <ShieldCheck size={13} color="var(--pass)" weight="fill" />
          <span>BOM 与降额总表 ({bom.length})</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          {bomCost && (
            <span className="es-chip es-chip-pass" title={`BOM 预估总价 ¥${bomCost.totalCostCny}，基础库占比 ${bomCost.basicRatioPct}%`}>
              ¥{Number(bomCost.totalCostCny || 0).toFixed(2)} | 基础 {Number(bomCost.basicRatioPct || 0).toFixed(0)}%
            </span>
          )}
          {ecoDiff && ecoDiff.totalChanges > 0 && (
            <span className="es-chip active" title="对比原始 BOM 检测到的参数/拓扑增量变更">
              ECO 改{ecoDiff.modifiedParts?.length || 0}/增{ecoDiff.addedParts?.length || 0}
            </span>
          )}
          {onExportEpro2 && (
            <button
              type="button"
              className="es-tbtn es-tbtn-outline"
              onClick={onExportEpro2}
              disabled={exportBusy}
              title="将本次 AI ECO 改型与仿真参数无损回写并导出 .epro2 工程包"
            >
              <DownloadSimple size={12} /> {exportBusy ? '导出中...' : '导出 .epro2'}
            </button>
          )}
          <button type="button" className="es-tbtn es-tbtn-outline" onClick={exportSignoffReport}>
            <DownloadSimple size={12} /> 导出 .md
          </button>
          <button type="button" className="es-tbtn es-tbtn-primary" onClick={exportHtmlReport} title="导出可直接浏览器打印或归档的独立 HTML 工程报告">
            <DownloadSimple size={12} /> 导出报告 (.html)
          </button>
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        {(confidence || consistency || onRunBenchmark) && (
          <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--bg-surface)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <div className="es-section-head" style={{ marginBottom: 0 }}>
                仿真可信度与自洽性检查
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {onRunAutoFix && (
                  <button
                    type="button"
                    className="es-chip"
                    disabled={simRunning}
                    onClick={onRunAutoFix}
                  >
                    AI 自动修复并复核
                  </button>
                )}
                {onRunBenchmark && (
                  <button
                    type="button"
                    className="es-chip"
                    disabled={simRunning}
                    onClick={onRunBenchmark}
                  >
                    运行基准对标
                  </button>
                )}
                {confidence && (
                  <span
                    className={`es-badge ${confidence.overallLevel === 'HIGH' ? 'PASS' : confidence.overallLevel === 'MEDIUM' ? 'WARN' : 'CRITICAL'}`}
                  >
                    {confidence.overallLevel} ({confidence.score}/100)
                  </span>
                )}
              </div>
            </div>

            {confidence?.items?.length > 0 && (
              <div style={{ overflowX: 'auto', marginBottom: 6 }}>
                <table className="es-table" style={{ fontSize: 10.5 }}>
                  <thead>
                    <tr>
                      <th>领域</th>
                      <th>等级</th>
                      <th>误差范围</th>
                      <th>估算输入</th>
                    </tr>
                  </thead>
                  <tbody>
                    {confidence.items.map((it) => (
                      <tr key={`conf-${it.domain}`}>
                        <td style={{ fontWeight: 600 }}>{it.label || it.domain}</td>
                        <td>
                          <span className={`es-badge ${it.level === 'HIGH' ? 'PASS' : it.level === 'MEDIUM' ? 'WARN' : 'CRITICAL'}`}>
                            {it.level} ({it.score})
                          </span>
                        </td>
                        <td className="mono" style={{ color: 'var(--text-secondary)' }}>{it.errorBand}</td>
                        <td style={{ color: 'var(--text-muted)', whiteSpace: 'normal', minWidth: 160 }}>
                          {it.estimatedInputs?.length ? it.estimatedInputs.join('; ') : (it.note || '无')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {consistency?.findings && (
              <div style={{ marginTop: 4 }}>
                {consistency.findings.length === 0 ? (
                  <div className="mono" style={{ fontSize: 10.5, color: 'var(--pass)' }}>
                    自洽性检查: 未检出物理矛盾或高风险冲突
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {consistency.findings.map((f, idx) => {
                      const mDes = String(f.message || '').match(/\b(U\d+)\b/);
                      const desHit = mDes ? mDes[1] : null;
                      return (
                        <div
                          key={`${f.id}-${idx}`}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 3,
                            border: '1px solid var(--border)',
                            background: 'var(--bg-subtle)',
                            fontSize: 10.5,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span className={`es-badge ${f.severity === 'CRITICAL' ? 'CRITICAL' : f.severity === 'WARN' ? 'WARN' : 'PASS'}`}>
                                {f.severity}
                              </span>
                              <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{f.message}</span>
                            </div>
                            {desHit && onLocateTarget && (
                              <div style={{ display: 'flex', gap: 4 }}>
                                <button
                                  type="button"
                                  className="es-chip"
                                  style={{ fontSize: 9.5, padding: '1px 5px' }}
                                  onClick={() => onLocateTarget(desHit, 'SCH')}
                                >
                                  定位原理图
                                </button>
                                <button
                                  type="button"
                                  className="es-chip"
                                  style={{ fontSize: 9.5, padding: '1px 5px' }}
                                  onClick={() => onLocateTarget(desHit, 'PCB')}
                                >
                                  定位热图
                                </button>
                              </div>
                            )}
                          </div>
                          {f.evidence && (
                            <div className="mono" style={{ fontSize: 10, color: 'var(--text-secondary)', marginTop: 2 }}>
                              依据: {f.evidence}
                            </div>
                          )}
                          {f.suggestion && (
                            <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 1 }}>
                              建议: {f.suggestion}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {autoFixResult && (
              <div style={{ marginTop: 8, padding: 8, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--bg-subtle)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                    AI 闭环复核记录 ({autoFixResult.iterations?.length || 0} 轮) | LLM 状态: {autoFixResult.llmStatus || 'skipped'}
                  </span>
                  {onApplyAutoFix && (autoFixResult.appliedChanges?.length > 0 || autoFixResult.patchedProject) && (
                    <button
                      type="button"
                      className="es-btn"
                      disabled={simRunning}
                      onClick={onApplyAutoFix}
                    >
                      应用已验证修改 ({autoFixResult.appliedChanges?.length || 0})
                    </button>
                  )}
                </div>
                {autoFixResult.iterations?.length > 0 ? (
                  <div style={{ overflowX: 'auto', marginBottom: 4 }}>
                    <table className="es-table" style={{ fontSize: 10 }}>
                      <thead>
                        <tr>
                          <th>轮次</th>
                          <th>提出者</th>
                          <th>验证类型</th>
                          <th>告警</th>
                          <th>修改</th>
                          <th>复核</th>
                          <th>原因</th>
                        </tr>
                      </thead>
                      <tbody>
                        {autoFixResult.iterations.map((it, idx) => (
                          <tr key={`afx-${idx}`}>
                            <td className="mono">{it.round}</td>
                            <td className="mono">{it.proposer}</td>
                            <td className="mono">
                              {it.verificationKind === 'formula'
                                ? '公式重算'
                                : it.verificationKind === 'transientResim'
                                  ? '瞬态重仿'
                                  : '--'}
                            </td>
                            <td className="mono">{it.findingId}</td>
                            <td className="mono">
                              {Array.isArray(it.change)
                                ? it.change.map((c) => (c.type === 'resistorValue' ? `${c.des}->${c.to}` : `${c.net}=${c.ms}ms`)).join(', ')
                                : it.change?.type === 'resistorValue'
                                  ? `${it.change.des}: ${it.change.from}->${it.change.to}`
                                  : `${it.change?.net}: ${it.change?.from}->${it.change?.to}ms`}
                            </td>
                            <td>
                              <span className={`es-badge ${it.accepted ? 'PASS' : 'CRITICAL'}`}>
                                {it.accepted ? 'ACCEPTED' : 'REJECTED'}
                              </span>
                            </td>
                            <td style={{ color: 'var(--text-secondary)', whiteSpace: 'normal', minWidth: 140 }}>{it.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>
                    未发现可由确定性时序规则直接调整的问题。
                  </div>
                )}
                {autoFixResult.pendingDecisions?.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6, marginBottom: 6 }}>
                    <div className="mono" style={{ fontSize: 10, fontWeight: 700, color: 'var(--warn)' }}>
                      {`待人工确认决策 (待选 ${autoFixResult.pendingDecisions.filter((p) => !p.resolvedChoice).length}/${autoFixResult.pendingDecisions.length} 项，默认不自动改图):`}
                    </div>
                    {autoFixResult.pendingDecisions.map((pd) => (
                      <div
                        key={`pd-${pd.findingId}`}
                        style={{ padding: 6, border: '1px solid var(--border)', borderRadius: 3, background: 'var(--bg-surface)' }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                          <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                            {pd.findingId}: {pd.message}
                          </span>
                          {pd.resolvedChoice && (
                            <span className={`es-badge ${pd.resolvedChoice.accepted === false ? 'CRITICAL' : 'PASS'}`}>
                              已选 {pd.resolvedChoice.optionId}
                            </span>
                          )}
                        </div>
                        {pd.reason && (
                          <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>{pd.reason}</div>
                        )}
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 5 }}>
                          {(pd.options || []).map((opt) => (
                            <button
                              key={`pd-${pd.findingId}-${opt.id}`}
                              type="button"
                              className="es-chip"
                              disabled={simRunning || Boolean(pd.resolvedChoice)}
                              onClick={() => onApplyPendingDecision && onApplyPendingDecision(pd, opt)}
                              style={{ fontSize: 10 }}
                            >
                              {opt.id}: {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {autoFixResult.needsHuman?.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {autoFixResult.needsHuman.map((nh, i) => (
                      <div key={`nh-${i}`} className="mono" style={{ fontSize: 10, color: 'var(--warn)' }}>
                        [需人工确认] {nh.message} — {nh.reason}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {benchmarkResult?.cases?.length > 0 && (
              <div style={{ marginTop: 8, padding: 8, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--bg-subtle)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                    {benchmarkResult.summary}
                  </span>
                  <span className={`es-badge ${benchmarkResult.failCount === 0 ? 'PASS' : 'WARN'}`}>
                    {benchmarkResult.passCount}/{benchmarkResult.passCount + benchmarkResult.failCount} PASS
                  </span>
                </div>
                <table className="es-table" style={{ fontSize: 10, marginBottom: 4 }}>
                  <thead>
                    <tr>
                      <th>用例</th>
                      <th>独立性</th>
                      <th>参考来源</th>
                      <th className="num">参考值</th>
                      <th className="num">仿真值</th>
                      <th className="num">误差%</th>
                      <th className="num">容差%</th>
                      <th>结果</th>
                    </tr>
                  </thead>
                  <tbody>
                    {benchmarkResult.cases.map((bc) => (
                      <tr key={`bench-${bc.id}`}>
                        <td className="mono" style={{ fontWeight: 600 }}>{bc.id}</td>
                        <td className="mono">{bc.independence || '--'}</td>
                        <td className="mono">{bc.referenceSource}</td>
                        <td className="mono num">{bc.skipped ? '--' : `${bc.reference} ${bc.unit}`}</td>
                        <td className="mono num">{bc.skipped ? '--' : `${bc.simulated} ${bc.unit}`}</td>
                        <td className="mono num">{bc.skipped ? '--' : `${bc.errorPct}%`}</td>
                        <td className="mono num">{`${bc.tolerancePct}%`}</td>
                        <td>
                          <span className={`es-badge ${bc.skipped ? 'WARN' : bc.pass ? 'PASS' : 'CRITICAL'}`}>
                            {bc.skipped ? 'SKIP' : bc.pass ? 'PASS' : 'FAIL'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {onSaveMeasuredCase && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center', marginTop: 6, marginBottom: 5 }}>
                    <span className="mono" style={{ fontSize: 10, fontWeight: 700 }}>添加实测对标数据:</span>
                    <input
                      type="text"
                      className="es-input mono"
                      style={{ width: 92, height: 22, fontSize: 10 }}
                      placeholder="ID (e.g. bench1)"
                      value={measId}
                      onChange={(e) => setMeasId(e.target.value)}
                    />
                    <input
                      type="text"
                      className="es-input mono"
                      style={{ width: 120, height: 22, fontSize: 10 }}
                      placeholder="opNode:VOUT"
                      value={measQty}
                      onChange={(e) => setMeasQty(e.target.value)}
                    />
                    <input
                      type="number"
                      step="any"
                      className="es-input mono"
                      style={{ width: 68, height: 22, fontSize: 10 }}
                      placeholder="实测值"
                      value={measVal}
                      onChange={(e) => setMeasVal(e.target.value)}
                    />
                    <input
                      type="text"
                      className="es-input mono"
                      style={{ width: 42, height: 22, fontSize: 10 }}
                      placeholder="单位"
                      value={measUnit}
                      onChange={(e) => setMeasUnit(e.target.value)}
                    />
                    <input
                      type="number"
                      step="0.5"
                      className="es-input mono"
                      style={{ width: 46, height: 22, fontSize: 10 }}
                      placeholder="容差%"
                      value={measTol}
                      onChange={(e) => setMeasTol(e.target.value)}
                    />
                    <button
                      type="button"
                      className="es-chip"
                      disabled={simRunning || !measId.trim() || !measVal}
                      onClick={() => {
                        onSaveMeasuredCase({
                          id: measId.trim(),
                          quantity: measQty.trim(),
                          measured: Number(measVal),
                          unit: measUnit.trim() || 'V',
                          tolerancePct: Number(measTol || 5),
                        });
                        setMeasId('');
                        setMeasVal('');
                      }}
                    >
                      保存并对比
                    </button>
                  </div>
                )}
                {benchmarkResult.referenceNote && (
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    说明: {benchmarkResult.referenceNote}（仅用户台架实测数据代表真实板级误差）
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {powerTree?.stages?.length > 0 && (
          <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--bg-subtle)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 5 }}>
              <div className="es-section-head" style={{ marginBottom: 0 }}>
                电源树拓扑与上电时序 ({powerTree.regulatorCount} 路稳压 | {powerTree.railCount} 条电源轨)
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {onRunPowerSequencing && (
                  <button
                    type="button"
                    className="es-chip"
                    disabled={simRunning}
                    onClick={onRunPowerSequencing}
                  >
                    {simRunning ? '时序求解中...' : '运行数模上电时序'}
                  </button>
                )}
                <span className={`es-badge ${powerTree.overallStatus || 'PASS'}`}>{powerTree.overallStatus || 'PASS'}</span>
              </div>
            </div>
            <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginBottom: 6 }}>
              {powerTree.summary}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {powerTree.stages.map((st) => (
                <div
                  key={`stg-${st.stage}`}
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border)',
                    borderRadius: 3,
                    padding: '4px 8px',
                    fontSize: 10.5,
                  }}
                >
                  <div className="mono" style={{ fontWeight: 700, color: 'var(--accent)' }}>
                    T+{st.delayMs}ms (Stage {st.stage})
                  </div>
                  <div style={{ color: 'var(--text-primary)', fontSize: 10 }}>{st.rails.join(', ')}</div>
                </div>
              ))}
            </div>

            {powerSequencing?.rails?.length > 0 && (() => {
              const tArr = powerSequencing.timeMs || [];
              const maxT = Math.max(1, tArr[tArr.length - 1] || 16);
              const maxV = Math.max(1.0, ...powerSequencing.rails.map((r) => Number(r.targetV) || 1.0)) * 1.1;
              const palette = ['#00d4ff', '#22c55e', '#f59e0b', '#a855f7', '#f43f5e', '#38bdf8'];
              const w = 620;
              const h = 132;
              const padL = 36;
              const padR = 12;
              const padT = 12;
              const padB = 22;
              const pw = w - padL - padR;
              const ph = h - padT - padB;
              return (
                <div style={{ marginTop: 8, padding: 8, background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                      {powerSequencing.solverBackend} | {powerSequencing.summary}
                    </span>
                    <span className={`es-badge ${powerSequencing.status || 'PASS'}`}>{powerSequencing.status || 'PASS'}</span>
                  </div>
                  <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 132, display: 'block', background: '#0b1220', borderRadius: 3 }}>
                    {[0, 0.25, 0.5, 0.75, 1].map((g) => {
                      const yy = padT + ph * (1 - g);
                      const vv = (maxV * g).toFixed(1);
                      return (
                        <g key={`gy-${g}`}>
                          <line x1={padL} y1={yy} x2={w - padR} y2={yy} stroke="rgba(148,163,184,0.16)" strokeDasharray="3 3" />
                          <text x={padL - 4} y={yy + 3} textAnchor="end" fontSize="9" fill="#94a3b8" fontFamily="monospace">
                            {vv}V
                          </text>
                        </g>
                      );
                    })}
                    {[0, 0.25, 0.5, 0.75, 1].map((gt) => {
                      const xx = padL + pw * gt;
                      return (
                        <text key={`gt-${gt}`} x={xx} y={h - 6} textAnchor="middle" fontSize="9" fill="#94a3b8" fontFamily="monospace">
                          {(maxT * gt).toFixed(1)}ms
                        </text>
                      );
                    })}
                    {powerSequencing.rails.map((r, rIdx) => {
                      const col = palette[rIdx % palette.length];
                      const pts = (r.curveV || []).map((vv, i) => {
                        const x = padL + ((tArr[i] ?? 0) / maxT) * pw;
                        const y = padT + (1 - Math.min(1, Math.max(0, Number(vv) / maxV))) * ph;
                        return `${x.toFixed(1)},${y.toFixed(1)}`;
                      });
                      const pgx = padL + ((Number(r.t90Ms) || 0) / maxT) * pw;
                      return (
                        <g key={`seq-${r.name}`}>
                          {pts.length > 1 && (
                            <polyline fill="none" stroke={col} strokeWidth="1.7" points={pts.join(' ')} />
                          )}
                          <circle cx={pgx} cy={padT + 4} r="2.6" fill={r.pgAsserted ? col : '#ef4444'} />
                        </g>
                      );
                    })}
                  </svg>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 5 }}>
                    {powerSequencing.rails.map((r, rIdx) => (
                      <span key={`leg-${r.name}`} className="mono" style={{ fontSize: 10, color: palette[rIdx % palette.length] }}>
                        {r.name}: {Number(r.targetV).toFixed(2)}V | T90={r.t90Ms}ms | {r.pgAsserted ? 'PG OK' : 'PG LOW'}
                      </span>
                    ))}
                  </div>
                  {powerSequencing.checks?.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 6, borderTop: '1px solid var(--border)', paddingTop: 5 }}>
                      {powerSequencing.checks.map((chk) => (
                        <div key={chk.id} className="mono" style={{ fontSize: 10, color: chk.status === 'PASS' ? 'var(--pass)' : chk.status === 'ASSUMED' ? 'var(--warn)' : 'var(--crit)' }}>
                          [{chk.status}] {chk.id}: {chk.detail}
                        </div>
                      ))}
                    </div>
                  )}
                  {powerSequencing.rails.some((r) => r.enableSource) && (
                    <table className="es-table" style={{ fontSize: 10, marginTop: 6 }}>
                      <thead>
                        <tr>
                          <th>电源轨</th>
                          <th>EN 类型</th>
                          <th>驱动源</th>
                          <th>使能时刻 (ms)</th>
                          <th>时间来源</th>
                        </tr>
                      </thead>
                      <tbody>
                        {powerSequencing.rails.map((r) => {
                          const es = r.enableSource || {};
                          return (
                            <tr key={`en-${r.name}`}>
                              <td className="mono" style={{ fontWeight: 600 }}>{r.name}</td>
                              <td className="mono">{es.type || '--'}</td>
                              <td className="mono">{es.driver || '--'}</td>
                              <td className="mono">
                                {es.type === 'gpio' && es.net && onEnableTimingChange ? (
                                  <input
                                    type="number"
                                    step="0.5"
                                    min="0"
                                    className="es-input mono"
                                    style={{ width: 58, height: 20, fontSize: 10 }}
                                    value={enableTimingMs[es.net] ?? es.timingMs ?? 4.0}
                                    onChange={(e) => onEnableTimingChange(es.net, e.target.value)}
                                  />
                                ) : (
                                  es.timingMs != null ? `${es.timingMs}` : '--'
                                )}
                              </td>
                              <td className="mono" style={{ color: es.timingSource === 'assumed' ? 'var(--warn)' : 'var(--text-secondary)' }}>
                                {es.timingSource || '--'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {powerNetwork?.regulators?.length > 0 && (
          <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--bg-surface)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
              <div className="es-section-head" style={{ marginBottom: 0 }}>
                电源网络计算 ({powerNetwork.regulators.length} 路稳压器)
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {onImportWorkload && (
                  <button
                    type="button"
                    className={`es-chip ${wlOpen ? 'active' : ''}`}
                    disabled={simRunning}
                    onClick={() => setWlOpen((o) => !o)}
                  >
                    导入功耗/时序表
                  </button>
                )}
                {onResetWorkload && Object.keys(railLoadsW || {}).length > 0 && (
                  <button
                    type="button"
                    className="es-chip"
                    disabled={simRunning}
                    onClick={onResetWorkload}
                  >
                    清除导入 ({Object.keys(railLoadsW).length})
                  </button>
                )}
                <span className={`es-badge ${powerNetwork.energyBalanceErrPct <= 0.5 ? 'PASS' : 'CRITICAL'}`}>
                  能量误差 {powerNetwork.energyBalanceErrPct}%
                </span>
              </div>
            </div>
            {wlOpen && onImportWorkload && (
              <div style={{ marginBottom: 6, padding: 6, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--bg-subtle)' }}>
                <div className="mono" style={{ fontSize: 10, color: 'var(--text-secondary)', marginBottom: 4 }}>
                  支持 CSV (rail,power_w[,enable_net,enable_ms]) 或 JSON (railLoadsW / enableTimingMs)，覆盖查表估值并同步更新可信度：
                </div>
                <textarea
                  className="es-input mono"
                  rows={3}
                  style={{ width: '100%', fontSize: 10, padding: 5, fontFamily: 'monospace', height: 58 }}
                  placeholder={'rail,power_w\nVCCINT_1V0_FPGA,3.2\nVDD_0V9_SOC,2.4'}
                  value={wlText}
                  onChange={(e) => setWlText(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                  <button
                    type="button"
                    className="es-chip"
                    onClick={() => {
                      const rows = ['rail,power_w'];
                      (powerNetwork.regulators || []).slice(0, 6).forEach((rg) => {
                        if (rg.toRail) rows.push(`${rg.toRail},${Number((rg.pOutW || 0.5) * 1.1).toFixed(2)}`);
                      });
                      setWlText(rows.join('\n'));
                    }}
                  >
                    填入示例
                  </button>
                  <button
                    type="button"
                    className="es-btn"
                    disabled={simRunning || !wlText.trim()}
                    onClick={async () => {
                      await onImportWorkload(wlText);
                      setWlOpen(false);
                    }}
                  >
                    应用并重仿
                  </button>
                </div>
              </div>
            )}
            <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginBottom: 6 }}>
              {powerNetwork.summary}
            </div>
            <div style={{ overflowX: 'auto', marginBottom: 5 }}>
              <table className="es-table" style={{ fontSize: 10 }}>
                <thead>
                  <tr>
                    <th>位号</th>
                    <th>型号</th>
                    <th>输入 -&gt; 输出</th>
                    <th className="num">设定电压</th>
                    <th className="num">命名电压</th>
                    <th className="num">Iout</th>
                    <th className="num">Pin</th>
                    <th className="num">损耗</th>
                    <th className="num">效率</th>
                    <th>负载来源</th>
                    <th>子电路</th>
                  </tr>
                </thead>
                <tbody>
                  {powerNetwork.regulators.map((rg) => {
                    const mismatch = rg.vName > 0.2 && Math.abs(rg.vSet - rg.vName) / rg.vName > 0.05;
                    return (
                      <tr
                        key={`pn-${rg.des}`}
                        style={mismatch ? { background: 'rgba(245, 158, 11, 0.14)' } : undefined}
                      >
                        <td className="mono" style={{ fontWeight: 700 }}>{rg.des}</td>
                        <td className="mono">{rg.mpn}</td>
                        <td className="mono">{rg.fromRail} -&gt; {rg.toRail}</td>
                        <td className="mono num" style={mismatch ? { color: 'var(--warn)', fontWeight: 700 } : undefined}>
                          {rg.vSet}V ({rg.vSetSource})
                        </td>
                        <td className="mono num">{rg.vName}V</td>
                        <td className="mono num">{rg.iOutA}A</td>
                        <td className="mono num">{rg.pInW}W</td>
                        <td
                          className="mono num"
                          title={
                            rg.lossModel
                              ? `${rg.lossModel.source} | cond=${rg.lossModel.conductionW}W sw=${rg.lossModel.switchingW}W diode=${rg.lossModel.diodeW}W iq=${rg.lossModel.quiescentW}W${rg.lossModel.tJunctionUsedC > 25 ? ` | Tj=${rg.lossModel.tJunctionUsedC}C (${rg.lossModel.tempScaleRds}x)` : ''}`
                              : undefined
                          }
                        >
                          {rg.pLossW}W
                        </td>
                        <td className="mono num">{(rg.efficiency * 100).toFixed(1)}%</td>
                        <td className="mono" style={rg.loadSource === 'user' ? { color: 'var(--pass)', fontWeight: 700 } : undefined}>
                          {rg.loadSource}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4 }}>
                            {onInspectRegulator && (
                              <button
                                type="button"
                                className="es-chip"
                                style={{ fontSize: 9.5, padding: '1px 5px' }}
                                disabled={simRunning}
                                onClick={() => onInspectRegulator(rg)}
                              >
                                子电路环路
                              </button>
                            )}
                            {onLocateTarget && (
                              <button
                                type="button"
                                className="es-chip"
                                style={{ fontSize: 9.5, padding: '1px 5px' }}
                                onClick={() => onLocateTarget(rg.des, 'PCB')}
                              >
                                热图
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {powerNetwork.assumptions?.length > 0 && (
              <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                计算假设: {powerNetwork.assumptions.join(' | ')}
              </div>
            )}

            {(onRunAllRegAudit || allRegAudit) && (
              <div style={{ marginTop: 8, padding: 8, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--bg-subtle)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                  <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                    全板电源稳定性体检 (ngspice AC + 负载阶跃){allRegAudit ? `: ${allRegAudit.summary}` : ''}
                  </span>
                  {onRunAllRegAudit && (
                    <button type="button" className="es-chip" disabled={simRunning} onClick={onRunAllRegAudit}>
                      一键全板环路体检
                    </button>
                  )}
                </div>
                {allRegAudit?.regulators?.length > 0 && (
                  <div style={{ overflowX: 'auto' }}>
                    <table className="es-table" style={{ fontSize: 10 }}>
                      <thead>
                        <tr>
                          <th>位号</th>
                          <th>型号</th>
                          <th>输出轨</th>
                          <th className="num">穿越 fc</th>
                          <th className="num">PM</th>
                          <th className="num">GM</th>
                          <th className="num">阶跃跌落</th>
                          <th>COMP</th>
                          <th>状态</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {allRegAudit.regulators.map((ar) => (
                          <tr key={`audit-${ar.des}`}>
                            <td className="mono" style={{ fontWeight: 700 }}>{ar.des}</td>
                            <td className="mono">{ar.mpn}</td>
                            <td className="mono">{ar.toRail}</td>
                            <td className="mono num">{(Number(ar.crossoverHz || 0) / 1000).toFixed(1)}kHz</td>
                            <td className="mono num">{ar.phaseMarginDeg}°</td>
                            <td className="mono num">{ar.gainMarginDb}dB</td>
                            <td className="mono num" style={{ color: ar.loadStepPass ? 'var(--pass)' : 'var(--warn)' }}>
                              {ar.droopMv}mV ({ar.droopPct}%)
                            </td>
                            <td className="mono">{ar.compSource}</td>
                            <td>
                              <span className={`es-badge ${ar.status}`}>{ar.status}</span>
                            </td>
                            <td>
                              {onInspectRegulator && (
                                <button
                                  type="button"
                                  className="es-chip"
                                  style={{ fontSize: 9.5, padding: '1px 5px' }}
                                  disabled={simRunning}
                                  onClick={() => onInspectRegulator(ar)}
                                >
                                  查看
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {(onRunConstrainedEco || constrainedEco) && (
              <div style={{ marginTop: 8, padding: 8, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--bg-subtle)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                  <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                    多目标约束 AI 改板 (帕累托物理寻优)
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                    <select
                      className="es-select mono"
                      style={{ height: 22, fontSize: 10, width: 92 }}
                      value={ecoTarget}
                      onChange={(e) => setEcoTarget(e.target.value)}
                    >
                      <option value="">自动寻靶</option>
                      {powerNetwork.regulators
                        .filter((r) => r.topology === 'BUCK' || r.topology === 'PMIC')
                        .map((r) => (
                          <option key={`eco-opt-${r.des}`} value={r.des}>
                            {r.des} ({r.toRail})
                          </option>
                        ))}
                    </select>
                    <label className="mono" style={{ fontSize: 10 }}>
                      Tj&lt;=
                      <input type="number" className="es-input mono" style={{ width: 46, height: 20, fontSize: 10, marginLeft: 2 }} value={ecoMaxTj} onChange={(e) => setEcoMaxTj(e.target.value)} />
                    </label>
                    <label className="mono" style={{ fontSize: 10 }}>
                      跌落&lt;=%
                      <input type="number" step="0.5" className="es-input mono" style={{ width: 46, height: 20, fontSize: 10, marginLeft: 2 }} value={ecoMaxDroop} onChange={(e) => setEcoMaxDroop(e.target.value)} />
                    </label>
                    <label className="mono" style={{ fontSize: 10 }}>
                      PM&gt;=
                      <input type="number" className="es-input mono" style={{ width: 42, height: 20, fontSize: 10, marginLeft: 2 }} value={ecoMinPm} onChange={(e) => setEcoMinPm(e.target.value)} />
                    </label>
                    <label className="mono" style={{ fontSize: 10 }}>
                      BOM&lt;=¥
                      <input type="number" step="0.5" className="es-input mono" style={{ width: 44, height: 20, fontSize: 10, marginLeft: 2 }} value={ecoMaxBom} onChange={(e) => setEcoMaxBom(e.target.value)} />
                    </label>
                    {onRunConstrainedEco && (
                      <button
                        type="button"
                        className="es-btn"
                        disabled={simRunning}
                        onClick={() =>
                          onRunConstrainedEco({
                            targetDes: ecoTarget,
                            maxTjC: Number(ecoMaxTj) || 90,
                            maxDroopPct: Number(ecoMaxDroop) || 6.0,
                            minPhaseMarginDeg: Number(ecoMinPm) || 45,
                            maxBomDeltaCny: Number(ecoMaxBom) || 5.0,
                          })
                        }
                      >
                        搜索约束最优方案
                      </button>
                    )}
                  </div>
                </div>
                {constrainedEco && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                      目标 {constrainedEco.metricsBefore?.des} ({constrainedEco.metricsBefore?.toRail}): 基线 Tj={constrainedEco.metricsBefore?.tJunctionC}°C | 阶跃跌落={constrainedEco.metricsBefore?.droopPct}% ({constrainedEco.metricsBefore?.droopMv}mV) | PM={constrainedEco.metricsBefore?.phaseMarginDeg}° | 效率={(Number(constrainedEco.metricsBefore?.efficiency || 0) * 100).toFixed(1)}% (评估 {constrainedEco.evaluatedCount} 组，全达标 {constrainedEco.feasibleCount} 组)
                    </div>
                    {(constrainedEco.solutions || []).map((sol) => (
                      <div
                        key={`sol-${sol.id}`}
                        style={{ padding: 6, border: '1px solid var(--border)', borderRadius: 3, background: 'var(--bg-surface)' }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span className={`es-badge ${sol.allPass ? 'PASS' : 'WARN'}`}>
                              {sol.allPass ? 'ALL PASS' : `未达标: ${(sol.failedConstraints || []).join(',')}`}
                            </span>
                            <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                              [{sol.id}] {sol.title} (BOM +¥{Number(sol.bomDeltaCny || 0).toFixed(2)})
                            </span>
                          </div>
                          {onApplyConstrainedEco && (
                            <button
                              type="button"
                              className="es-chip"
                              disabled={simRunning || constrainedEco.appliedId === sol.id}
                              onClick={() => onApplyConstrainedEco(sol)}
                            >
                              {constrainedEco.appliedId === sol.id ? '已应用' : '应用方案并重仿'}
                            </button>
                          )}
                        </div>
                        <div className="mono" style={{ fontSize: 10, color: 'var(--text-secondary)', marginTop: 3 }}>
                          方案后: Tj={sol.metricsAfter?.tJunctionC}°C | 跌落={sol.metricsAfter?.droopPct}% ({sol.metricsAfter?.droopMv}mV) | PM={sol.metricsAfter?.phaseMarginDeg}° | 效率={(Number(sol.metricsAfter?.efficiency || 0) * 100).toFixed(1)}%
                        </div>
                        <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>{sol.summary}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {diffRows.length > 0 && (
          <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--bg-surface)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <div className="es-section-head" style={{ marginBottom: 0 }}>基线 vs 当前优化对比</div>
              {onResetBaseline && (
                <button type="button" className="es-chip" onClick={onResetBaseline}>
                  设为新基线
                </button>
              )}
            </div>
            <table className="es-table" style={{ fontSize: 10.5 }}>
              <thead>
                <tr>
                  <th>关键工程指标</th>
                  <th className="num">初始基线</th>
                  <th className="num">当前结果</th>
                  <th className="num">变化量</th>
                </tr>
              </thead>
              <tbody>
                {diffRows.map((r) => {
                  const delta = Number(r.after) - Number(r.before);
                  const improved = r.betterLower ? delta < -1e-3 : delta > 1e-3;
                  const regressed = r.betterLower ? delta > 1e-3 : delta < -1e-3;
                  const col = improved ? 'var(--pass)' : regressed ? 'var(--crit)' : 'var(--text-muted)';
                  return (
                    <tr key={r.label}>
                      <td style={{ fontWeight: 600 }}>{r.label}</td>
                      <td className="mono num" style={{ color: 'var(--text-muted)' }}>
                        {Number(r.before).toFixed(2)} {r.unit}
                      </td>
                      <td className="mono num" style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                        {Number(r.after).toFixed(2)} {r.unit}
                      </td>
                      <td className="mono num" style={{ fontWeight: 700, color: col }}>
                        {Math.abs(delta) < 1e-3 ? '无变化' : `${delta >= 0 ? '+' : ''}${delta.toFixed(2)} ${r.unit}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <table className="es-table" style={{ border: 'none' }}>
          <thead>
            <tr>
              <th>位号</th>
              <th>标称参数</th>
              <th>完整型号 (MPN)</th>
              <th>封装</th>
              <th>立创商城 C号</th>
              <th className="num">仿真功耗</th>
              <th className="num">稳态结温</th>
              <th>降额状态</th>
            </tr>
          </thead>
          <tbody>
            {bom.map((item, idx) => {
              const pwr = powerMap[item.des] ?? powerMap[`X_${item.des}`] ?? 0;
              const hs = hotspots.find((h) => h.des === item.des);
              const tj = hs?.tJunctionC;
              const st = hs?.status || 'PASS';
              return (
                <tr key={`${item.des}-${idx}`}>
                  <td className="mono" style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                    {item.des}
                  </td>
                  <td className="mono">{item.val}</td>
                  <td className="mono" style={{ color: 'var(--text-primary)' }}>
                    {item.mpn || item.val}
                  </td>
                  <td className="mono">{item.pkg}</td>
                  <td className="mono">
                    {item.lcsc && item.lcsc.startsWith('C') && item.lcsc !== 'C00000' ? (
                      <a
                        href={`https://so.szlcsc.com/global.html?k=${encodeURIComponent(item.lcsc)}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          color: 'var(--accent)',
                          textDecoration: 'none',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          fontWeight: 500,
                        }}
                      >
                        {item.lcsc} <ArrowSquareOut size={11} />
                      </a>
                    ) : (
                      <span style={{ color: 'var(--text-muted)' }}>未绑定</span>
                    )}
                  </td>
                  <td className="mono num">{(pwr * 1000).toFixed(1)} mW</td>
                  <td className="mono num">{typeof tj === 'number' ? `${tj.toFixed(1)} °C` : '--'}</td>
                  <td>
                    <span className={`es-badge ${st}`}>{st}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {bomAlternatives?.length > 0 && (
          <div style={{ padding: '10px 12px', borderTop: '1px solid var(--border)' }}>
            <div className="es-section-head">立创商城基础库替代与降本建议 ({bomAlternatives.length})</div>
            <table className="es-table">
              <thead>
                <tr>
                  <th>位号</th>
                  <th>当前料号</th>
                  <th>推荐立创替代</th>
                  <th className="num">单板价差</th>
                  <th>工程建议</th>
                  {onReplaceBomPart && <th>操作</th>}
                </tr>
              </thead>
              <tbody>
                {bomAlternatives.map((alt, i) => (
                  <tr key={`alt-${i}`}>
                    <td className="mono" style={{ fontWeight: 700 }}>{alt.des}</td>
                    <td className="mono">{alt.currentMpn} ({alt.currentLcsc})</td>
                    <td className="mono" style={{ color: 'var(--pass)', fontWeight: 600 }}>
                      {alt.altMpn} ({alt.altLcsc}{alt.altBasicPart ? ' 基础库' : ''})
                    </td>
                    <td className="mono num" style={{ color: alt.deltaCny <= 0 ? 'var(--pass)' : 'var(--warn)' }}>
                      {alt.deltaCny <= 0 ? `省 ¥${Math.abs(alt.deltaCny).toFixed(2)}` : `+¥${alt.deltaCny.toFixed(2)}`}
                    </td>
                    <td>{alt.reason}</td>
                    {onReplaceBomPart && (
                      <td>
                        <button
                          type="button"
                          className="es-chip active"
                          onClick={() => onReplaceBomPart(alt)}
                          title={`将 ${alt.des} 替换为立创 ${alt.altMpn} (${alt.altLcsc})`}
                        >
                          一键替换
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );

  const inspectorPane = (
    <div>
      <div className="es-section-head">嘉立创制造与仿真签核门禁</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {(dfmChecks || []).map((chk) => {
          const stripe =
            chk.status === 'PASS' ? 'var(--pass)' : chk.status === 'CRITICAL' || chk.status === 'FAIL' ? 'var(--crit)' : 'var(--warn)';
          return (
            <div
              key={chk.id}
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border)',
                borderLeft: `2.5px solid ${stripe}`,
                borderRadius: 3,
                padding: '7px 9px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 600 }}>
                  {chk.category}
                </span>
                <span className={`es-badge ${chk.status}`}>{chk.status}</span>
              </div>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 3 }}>
                {chk.status === 'PASS' ? (
                  <CheckCircle size={12} color="var(--pass)" weight="fill" style={{ verticalAlign: '-2px', marginRight: 5 }} />
                ) : (
                  <Warning size={12} color={stripe} weight="fill" style={{ verticalAlign: '-2px', marginRight: 5 }} />
                )}
                {chk.title}
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--warn)', marginBottom: 3, fontWeight: 600 }}>
                实测: {chk.measured}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.45 }}>{chk.detail}</div>
            </div>
          );
        })}
      </div>
    </div>
  );

  if (renderMode === 'canvas') return canvasPane;
  if (renderMode === 'inspector') return inspectorPane;
  return (
    <div style={{ flex: 1, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 320px', minHeight: 0, overflow: 'hidden' }}>
      {canvasPane}
      <div className="es-insp-scroll" style={{ borderLeft: '1px solid var(--border)' }}>
        {inspectorPane}
      </div>
    </div>
  );
}
