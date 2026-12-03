import React, { useMemo, useState } from 'react';
import {
  ArrowSquareOut,
  CheckCircle,
  DownloadSimple,
  Lightning,
  Play,
  ShieldCheck,
  Sliders,
  UploadSimple,
  Warning,
} from '@phosphor-icons/react';
import { signoffMetrics } from '../signoffStatus.js';
import { buildReportEvidence, evidenceDisclaimer, evidenceStatusLabels, diagnoseBuckReport, describeBuckRow, compareBaseline, splitEvidence } from '../reportEvidence.js';

function EvidenceList({ items, onAction }) {
  return (
    <ul className="es-evidence-list">
      {items.map((item, index) => {
        const action = onAction(item);
        return (
          <li key={`${item.id}-${index}`}>
            <div className="es-evidence-result">
              <span className={`es-badge ${item.status === 'INFO' ? 'PENDING' : item.status}`}>{evidenceStatusLabels[item.status] || item.status}</span>
              <strong>{item.title}</strong><span className="es-evidence-value">{item.value}</span>
            </div>
            <p className="es-evidence-basis">{item.basis}</p>
            <div className="es-evidence-next">
              <p>{item.next}</p>
              {action && <button className="es-btn-subtle" type="button" onClick={action.run}>{action.label}</button>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const ECO_TITLE_ZH = {
  'Bulk caps plus thermal ECO': '输出电容扩容 + 局部散热强化',
  'Add bulk and ceramic output caps': '扩容输出大电容与高频陶瓷电容',
  'Thermal vias and local copper pour': '增加热过孔阵列与局部铺铜',
  'Swap high-efficiency synchronous Buck IC': '切换高效率同步降压芯片',
  'Add feedforward cap Cff': '增加前馈加速电容 Cff',
  'Add bulk, ceramic, and Cff caps + thermal ECO': '全套电容扩容与散热组合优化',
};

const CONSTRAINT_LABEL_ZH = {
  droopPct: '阶跃跌落',
  tJunctionC: '芯片结温',
  phaseMarginDeg: '相位裕度',
  bomDeltaCny: 'BOM 预算',
};

function formatEcoTitle(title) {
  const s = String(title || '').trim();
  return ECO_TITLE_ZH[s] || s;
}

function formatConstraintTag(key) {
  return CONSTRAINT_LABEL_ZH[key] || key;
}

function formatEcoSummary(summary) {
  const txt = String(summary || '');
  if (!txt) return '';
  const parts = txt
    .split(/;\s*/)
    .map((seg) => {
      const s = seg.trim();
      if (/^Add 100uF bulk output cap/i.test(s)) return '输出端并联 100uF 大容量储能电容';
      if (/^Add 2x 22uF ceramic output caps/i.test(s)) return '并联 2 颗 22uF 高频低 ESR 陶瓷电容';
      if (/^Add 12 GND thermal vias/i.test(s)) return '目标器件底部布置 12 颗 GND 散热过孔阵列';
      if (/^Add local 14x14mm GND copper pour/i.test(s)) return '周围补充 14x14mm 局部 GND 散热铜皮';
      if (/^Add feedforward cap/i.test(s)) return s.replace(/^Add feedforward cap/i, '增加前馈加速电容');
      if (/^Swap /i.test(s)) return s.replace(/^Swap /i, '替换为高效率同步器件 ');
      return s;
    })
    .filter(Boolean);
  return parts.join('；');
}

export default function BomDfmView({
  project,
  simulationStatus = 'idle',
  signoff,
  curMetrics: overviewMetrics,
  fullResult,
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
  onOpenImport = null,
  onNavigateTab = null,
  onRunSim = null,
  renderMode = 'full', // 'canvas' | 'inspector' | 'full'
}) {
  const [subTab, setSubTab] = useState('overview'); // 'overview' | 'power' | 'autofix' | 'bom'
  const [bomQuery, setBomQuery] = useState('');
  const [benchReport, setBenchReport] = useState(null);
  const [benchError, setBenchError] = useState('');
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

  const filteredBom = useMemo(() => {
    const q = bomQuery.trim().toLowerCase();
    if (!q) return bom;
    return bom.filter((item) =>
      [item.des, item.val, item.mpn, item.pkg, item.lcsc]
        .filter(Boolean)
        .some((f) => String(f).toLowerCase().includes(q))
    );
  }, [bom, bomQuery]);

  const curMetrics = overviewMetrics ?? signoffMetrics({ spiceOp, pcbPhysics, siResult, emiResult, loopStability, bomCost });
  const evidence = signoff ? buildReportEvidence({ run: fullResult, metrics: curMetrics, signoff, allRegAudit, bomCost,
    schematicDesignators: (project?.sheets || []).flatMap((sheet) => (sheet.parts || []).map(({ des }) => des).filter(Boolean)),
  }) : [];
  const { attention, other } = splitEvidence(evidence);
  const orderedEvidence = [...attention, ...other];
  const evidenceInput = fullResult?.evidenceInputs;
  const benchMismatch = benchReport ? diagnoseBuckReport(benchReport, project?.sourceSha256, evidenceInput) : null;
  const attachedBench = benchMismatch ? null : benchReport;
  const reportNote = attachedBench
    ? '附有用户导入的原始记录索引和对照结果；未独立复核记录，不可作为硬件签核。'
    : evidenceDisclaimer;
  const importBuckReport = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 1_000_000) throw new Error('文件超过 1 MB');
      const record = JSON.parse(await file.text());
      const issue = diagnoseBuckReport(record, project?.sourceSha256, evidenceInput);
      if (issue) throw new Error(issue.message);
      setBenchReport(record);
      setBenchError('');
    } catch (error) {
      setBenchError(`未关联记录：${error instanceof SyntaxError ? '文件不是有效的 JSON。' : error.message}`);
    }
  };
  const reportConclusion = signoff?.issueCount > 0 ? '待核查' : signoff?.missingCount > 0 ? '评估未完成' : '仿真检查通过';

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
      ].filter((row) => Number.isFinite(row.before) && Number.isFinite(row.after))
    : [];

  const delta = (key) => Number.isFinite(curMetrics[key]) && Number.isFinite(baselineSnapshot?.[key])
    ? curMetrics[key] - baselineSnapshot[key]
    : 0;
  const tjDelta = delta('maxTjC');
  const pmDelta = delta('phaseMarginDeg');
  const bomDelta = delta('bomCostCny');
  const pendingCount = (autoFixResult?.pendingDecisions || []).filter((p) => !p.resolvedChoice).length;
  const findingCount = consistency?.findings?.length || 0;

  const exportJlcBomCsv = () => {
    if (!project) return;
    const grouped = new Map();
    for (const item of bom) {
      const comment = String(item.mpn || item.val || 'PART').trim();
      const fp = String(item.pkg || '0603').trim();
      const lcsc = String(item.lcsc || '').trim();
      const key = `${comment}||${fp}||${lcsc}`;
      const existing = grouped.get(key) || { comment, fp, lcsc, designators: [] };
      if (item.des) existing.designators.push(String(item.des).trim());
      grouped.set(key, existing);
    }
    const csvEsc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = ['Comment,Designator,Footprint,LCSC Part #'];
    for (const g of grouped.values()) {
      rows.push([csvEsc(g.comment), csvEsc(g.designators.join(',')), csvEsc(g.fp), csvEsc(g.lcsc)].join(','));
    }
    const blob = new Blob([`\uFEFF${rows.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(project.id || 'easysim').replace(/[^a-zA-Z0-9_-]/g, '_')}_jlc_smt_bom.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportHtmlReport = () => {
    if (!project) return;
    const th = pcbPhysics?.thermal || {};
    const si = siResult?.results || {};
    const esc = (s) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const benchHtml = attachedBench ? `<h2>Buck 用户台架对照</h2><p>${esc(attachedBench.boardUnit)} / ${esc(attachedBench.recordedAt)} / ${esc(attachedBench.regulator)}</p><ul>${attachedBench.rows.map((r) => `<li>${esc(describeBuckRow(r))} ${esc(r.evidence?.instrument || '')} ${esc(r.evidence?.location || '')} ${esc(r.evidence?.artifact || '')} ${esc(r.evidence?.artifactSha256 || '')}</li>`).join('')}</ul>` : '';
    const evidenceHtml = orderedEvidence.map((item) => `<tr><td>${esc(item.title)}</td><td>${esc(evidenceStatusLabels[item.status] || item.status)}</td><td>${esc(item.value)}</td><td>${esc(item.basis)}</td><td>${esc(item.next)}</td></tr>`).join('');
    const diffHtml = diffRows.map((r) => {
      const { before, after, change, trend } = compareBaseline(r);
      const cls = { improved: 'pass', regressed: 'crit', neutral: 'neu' }[trend];
      return `<tr><td>${esc(r.label)}</td><td>${esc(before)}</td><td><strong>${esc(after)}</strong></td><td class="${cls}">${esc(change)}</td></tr>`;
    }).join('');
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
        return `<tr><td><strong>${esc(b.des)}</strong></td><td>${esc(b.val)}</td><td>${esc(b.mpn || b.val)}</td><td>${esc(b.pkg)}</td><td>${esc(b.lcsc || '-')}</td><td>${(pwr * 1000).toFixed(1)} mW</td><td>${hs ? `${hs.tJunctionC.toFixed(1)} °C` : '--'}</td><td><span class="badge ${esc(hs?.status || '未评估')}">${esc(hs?.status || '未评估')}</span></td></tr>`;
      })
      .join('');

    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${esc(project.name)} - EasySim 投板前仿真检查报告</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #0f172a; max-width: 1020px; margin: 24px auto; padding: 0 20px; line-height: 1.5; }
  h1 { font-size: 20px; border-bottom: 2px solid #2563eb; padding-bottom: 8px; }
  h2 { font-size: 15px; margin-top: 22px; color: #0f172a; border-left: 3px solid #2563eb; padding-left: 8px; }
  .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; background: #f8fafc; border: 1px solid #cbd5e1; padding: 10px 12px; border-radius: 6px; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
  th { background: #f1f5f9; font-weight: 600; }
  .badge { padding: 2px 7px; border-radius: 999px; font-weight: 700; font-size: 10px; }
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
  <h1>EasySim 智仿 投板前仿真检查报告</h1>
  <p><strong>${esc(reportConclusion)}</strong>：${esc(reportNote)}</p>
  <div class="meta">
    <div><strong>工程名称:</strong> ${esc(project.name)}</div>
    <div><strong>原工程 SHA-256:</strong> ${esc(project.sourceSha256 || '未记录')}</div>
    <div><strong>模型几何与 BOM SHA-256:</strong> ${esc(evidenceInput?.geometrySha256 || '未记录')}</div>
    <div><strong>仿真网表 SHA-256:</strong> ${esc(evidenceInput?.netlistSha256 || '未记录')}</div>
    <div><strong>器件模型库 SHA-256:</strong> ${esc(evidenceInput?.vendorLibrarySha256 || '无自定义模型库')}</div>
    <div><strong>板框层数:</strong> ${esc(project.pcb?.wMm)}x${esc(project.pcb?.hMm)}mm / ${esc(project.pcb?.layerCount || 2)}层</div>
    <div><strong>最高结温:</strong> ${esc(th.maxJunctionC ?? '--')} °C</div>
    <div><strong>特性阻抗:</strong> ${esc(si.zActualOhm ?? '--')} Ω (偏差 ${esc(si.mismatchPct ?? '--')}%)</div>
    <div><strong>传导 EMI:</strong> ${emiResult ? `${emiResult.marginDb} dB (${emiResult.status})` : '--'}</div>
    <div><strong>环路 PM / 总线:</strong> ${loopStability ? `${loopStability.phaseMarginDeg}° (${loopStability.status})` : '--'}${busTiming ? ` | ${busTiming.busType} tr=${busTiming.riseTimeNs}ns` : ''}</div>
    ${etSummaryLine}
  </div>
  ${diffRows.length ? `<h2>1. 基线 vs 当前优化对比</h2><table><thead><tr><th>KPI 指标</th><th>初始基线</th><th>当前结果</th><th>优化变化</th></tr></thead><tbody>${diffHtml}</tbody></table>` : ''}
  <h2>结果依据与建议验证</h2>
  <table><thead><tr><th>检查项</th><th>状态</th><th>模型/规则结果</th><th>依据与输入</th><th>下一步验证</th></tr></thead><tbody>${evidenceHtml}</tbody></table>
  ${benchHtml}
  <h2>2. 嘉立创 DFM 与物理检查</h2>
  <table><thead><tr><th>状态</th><th>域</th><th>检查项</th><th>模型/规则结果</th><th>工程说明</th></tr></thead><tbody>${dfmHtml}</tbody></table>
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
      `# EasySim 智仿 投板前仿真检查报告`,
      ``,
      `- **结论**: ${reportConclusion}。${reportNote}`,
      `- **工程名称**: ${project.name}`,
      `- **原工程 SHA-256**: ${project.sourceSha256 || '未记录'}`,
      `- **模型几何与 BOM SHA-256**: ${evidenceInput?.geometrySha256 || '未记录'}`,
      `- **仿真网表 SHA-256**: ${evidenceInput?.netlistSha256 || '未记录'}`,
      `- **器件模型库 SHA-256**: ${evidenceInput?.vendorLibrarySha256 || '无自定义模型库'}`,
      `- **工程描述**: ${project.subtitle || '--'}`,
      `- **PCB 规格**: ${project.pcb?.wMm || '--'} x ${project.pcb?.hMm || '--'} mm, ${project.pcb?.layerCount || 2} 层板`,
      `- **SPICE 直流工作点**: ${spiceOp?.converged ? '收敛 (CONVERGED)' : spiceOp ? '未收敛' : '未评估'} | 整板功耗 ${((spiceOp?.totalPowerW || 0) * 1000).toFixed(1)} mW`,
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
        return `| ${b.des} | ${b.val} | ${b.mpn || b.val} | ${b.pkg} | ${b.lcsc || '-'} | ${(pwr * 1000).toFixed(1)} | ${hs ? hs.tJunctionC.toFixed(1) : '--'} | ${hs ? hs.status : '未评估'} |`;
      }),
      ``,
      ...(diffRows.length ? [
        `## 基线与当前对比`,
        `| 指标 | 基线 | 当前 | 变化量 |`,
        `|---|---|---|---|`,
        ...diffRows.map((r) => {
          const { before, after, change } = compareBaseline(r);
          return `| ${r.label} | ${before} | ${after} | ${change} |`;
        }),
        ``,
      ] : []),
      `## 结果依据与建议验证`,
      ...orderedEvidence.map((item) => `- ${item.title} [${evidenceStatusLabels[item.status] || item.status}]：${item.value}。依据：${item.basis}。下一步：${item.next}`),
      ``,
      ...(attachedBench ? [
        `## Buck 用户台架对照：${attachedBench.boardUnit} / ${attachedBench.recordedAt} / ${attachedBench.regulator}`,
        ...attachedBench.rows.map((r) => `- ${describeBuckRow(r)} ${r.evidence?.instrument || ''} ${r.evidence?.location || ''} ${r.evidence?.artifact || ''} ${r.evidence?.artifactSha256 || ''}`),
        ``,
      ] : []),
      `## 3. 嘉立创制造与仿真检查项`,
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

  if (!project || !signoff) {
    const [label, message] = !project
      ? ['未加载工程', '选择或导入工程后运行仿真，才能查看体检结果和投板就绪度。']
      : simulationStatus === 'running'
        ? ['仿真中', '正在计算当前工程的体检结果，完成后才会评估投板就绪度。']
        : simulationStatus === 'failed'
          ? ['仿真失败', '本次联仿没有生成体检结果。请查看错误提示后重试。']
          : ['未仿真', '当前工程尚无联仿结果。运行仿真后查看体检结果。'];
    return (
      <div className="es-panel" style={{ flex: 1, minHeight: 0, background: 'var(--bg-canvas)' }}>
        <div className="es-view-wrap">
          <div className="es-signoff-container">
            <section className="es-hero-banner">
              <div role="status">
                <div className="es-hero-title">
                  <span>{project?.name || '电路工程体检'}</span>
                  <span className={`es-badge ${project && simulationStatus === 'failed' ? 'CRITICAL' : 'PENDING'}`}>{label}</span>
                </div>
                <div className="es-hero-sub">{message}</div>
              </div>
              <div className="es-hero-actions">
                {!project && onOpenImport && (
                  <button type="button" className="es-btn" onClick={onOpenImport}>
                    <UploadSimple size={14} /> 导入 .epro2
                  </button>
                )}
                {project && onRunSim && simulationStatus !== 'running' && (
                  <button type="button" className="es-btn-primary" onClick={onRunSim} disabled={simRunning}>
                    <Play size={14} /> {simulationStatus === 'failed' ? '重试仿真' : '运行联仿'}
                  </button>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
    );
  }

  const { gates } = signoff;
  const metricLabel = (value, digits, unit) => Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : '未评估';
  const hasAudit = Boolean(allRegAudit?.regulators?.length);
  const loopLabel = hasAudit ? `${allRegAudit.passCount}/${allRegAudit.regulators.length} 通过` : metricLabel(curMetrics.phaseMarginDeg, 1, '°');
  const basicLabel = metricLabel(bomCost?.totalCount > 0 ? bomCost.basicRatioPct : null, 0, '%');
  const readinessGates = [
    { id: 'thermal', label: '热降额安全', detail: metricLabel(curMetrics.maxTjC, 1, '°C'), onClick: () => onNavigateTab?.('PCB_PHYS') },
    { id: 'loop', label: '环路稳定裕度', detail: loopLabel, onClick: () => setSubTab('power') },
    { id: 'si', label: '层叠阻抗匹配', detail: metricLabel(Number.isFinite(curMetrics.siMismatchPct) ? Math.abs(curMetrics.siMismatchPct) : null, 1, '% 偏差'), onClick: () => onNavigateTab?.('JLC_SI') },
    { id: 'bom', label: '立创基础库覆盖', detail: basicLabel, onClick: () => setSubTab('bom') },
    { id: 'conf', label: '仿真可信度', detail: metricLabel(confidence?.score, 0, '/100'), onClick: () => setSubTab('autofix') },
  ];
  const heroLabel = signoff.issueCount > 0 ? '待核查' : signoff.missingCount > 0 ? '评估未完成' : '仿真检查通过';
  const heroHeadline = signoff.status === 'PASS'
    ? '当前仿真检查通过；投板前仍需完成实板验证。'
    : [
        signoff.issueCount > 0 ? `${signoff.issueCount} 项检查需核查。` : '',
        signoff.missingCount > 0 ? `${signoff.missingCount} 项未评估。` : '',
        (signoff.emi === 'WARN' || signoff.emi === 'CRITICAL') && Number.isFinite(curMetrics.emiMarginDb)
          ? `传导 EMI 裕量 ${curMetrics.emiMarginDb.toFixed(2)} dB。` : '',
      ].join('');

  const evidenceAction = (item) => {
    if (item.des && onLocateTarget) return { label: `定位 ${item.des}`, run: () => onLocateTarget(item.des, item.workspace) };
    if (item.id === 'thermal' && onNavigateTab) return { label: '打开热场', run: () => onNavigateTab('PCB_PHYS') };
    if (item.id === 'si' && onNavigateTab) return { label: '核对层叠', run: () => onNavigateTab('JLC_SI') };
    if (item.id === 'emi' && onNavigateTab) return { label: '查看原理图', run: () => onNavigateTab('SCH_SPICE') };
    if (item.id === 'bom') return { label: '查看 BOM', run: () => setSubTab('bom') };
    if (item.id === 'loop') return { label: '查看电源分析', run: () => setSubTab('power') };
    return null;
  };

  const canvasPane = (
    <div className="es-panel" style={{ flex: 1, minHeight: 0, overflow: 'hidden', background: 'var(--bg-canvas)' }}>
      <div className="es-view-wrap">
        <div className="es-signoff-container">
          {/* Airy Executive Board Summary Hero */}
          <section className="es-hero-banner">
            <div style={{ minWidth: 0, flex: '1 1 380px' }}>
              <div className="es-hero-title">
                <span>{project?.name || '电路工程体检'}</span>
                <span className={`es-badge ${signoff.status}`} role="status">{heroLabel}</span>
                {ecoDiff && ecoDiff.totalChanges > 0 && (
                  <span className="es-chip active" style={{ height: 22, padding: '0 8px', fontSize: 11 }}>
                    ECO 改{ecoDiff.modifiedParts?.length || 0}/增{ecoDiff.addedParts?.length || 0}
                  </span>
                )}
              </div>
              <div className="es-hero-sub">
                {project?.pcb ? `${project.pcb.wMm} x ${project.pcb.hMm} mm  ` : ''}
                {project?.pcb ? `${project.pcb.layerCount || 2} 层板  ` : ''}
                {`${bom.length} 颗器件  `}
                {heroHeadline} <a href="#es-report-evidence" className="es-evidence-link" onClick={() => {
                  const details = document.getElementById('es-report-evidence');
                  if (details) details.open = true;
                }}>查看全部依据与台架记录</a>
              </div>
            </div>

            <div className="es-hero-actions">
              {onOpenImport && (
                <button type="button" className="es-btn" style={{ borderRadius: 999 }} onClick={onOpenImport}>
                  <UploadSimple size={14} /> 导入 .epro2
                </button>
              )}
              {onExportEpro2 && (
                <button
                  type="button"
                  className="es-btn"
                  style={{ borderRadius: 999 }}
                  onClick={onExportEpro2}
                  disabled={exportBusy}
                  title="将本次 AI ECO 改型与仿真参数无损回写并导出 .epro2 工程包"
                >
                  <DownloadSimple size={14} /> {exportBusy ? '导出中...' : '导出 .epro2'}
                </button>
              )}
              <button type="button" className="es-btn-subtle" style={{ borderRadius: 999, height: 30, padding: '0 12px' }} onClick={exportJlcBomCsv} title="按嘉立创 SMT 标准格式导出合并后的立创 C 编号配单表">
                导出 SMT BOM (.csv)
              </button>
              <button type="button" className="es-btn-subtle" style={{ borderRadius: 999, height: 30, padding: '0 12px' }} onClick={exportSignoffReport}>
                导出 .md
              </button>
              <button
                type="button"
                className="es-btn-primary"
                style={{ borderRadius: 999, height: 32, padding: '0 14px' }}
                onClick={exportHtmlReport}
                title="导出可直接浏览器打印或归档的独立 HTML 工程报告"
              >
                <DownloadSimple size={14} /> 工程报告 (.html)
              </button>
            </div>
          </section>

          <section className="es-card es-evidence-card" aria-labelledby="es-triage-heading">
            <div className="es-card-head">
              <div>
                <h2 id="es-triage-heading" className="es-card-title">优先排查</h2>
                <p className="es-card-desc">先看未达标，再核查异常或补齐未评估项。以下为模型或规则结果。</p>
              </div>
            </div>
            {attention.length ? <EvidenceList items={attention} onAction={evidenceAction} />
              : <p className="es-card-desc">当前没有未达标、待核查或未评估项；投板前仍需实板验证。</p>}
          </section>

          {/* 4-Card Airy Executive KPI Grid (Clickable) */}
          <div className="es-kpi-grid">
            <div
              className="es-kpi-card clickable"
              onClick={() => onNavigateTab && onNavigateTab('PCB_PHYS')}
              title="点击前往 PCB 热场视图查看热点分布"
            >
              <div className="es-kpi-title">
                <span>最高结温</span>
                <span className={`es-badge ${gates.thermal}`}>
                  {{ PASS: '安全余量', WARN: '降额预警', CRITICAL: '过温告警', PENDING: '未评估' }[gates.thermal]}
                </span>
              </div>
              <div className="es-kpi-num" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>{Number.isFinite(curMetrics.maxTjC) ? metricLabel(curMetrics.maxTjC, 1, ' °C') : '—'}</span>
                {baselineSnapshot && Math.abs(tjDelta) >= 0.05 && (
                  <span className={`es-delta-tag ${tjDelta < 0 ? 'good' : 'bad'}`}>
                    {tjDelta > 0 ? '+' : ''}{tjDelta.toFixed(1)}°C
                  </span>
                )}
              </div>
              <div className="es-kpi-sub">
                {baselineSnapshot && Math.abs(tjDelta) >= 0.05
                  ? `较基线 ${tjDelta > 0 ? '+' : ''}${tjDelta.toFixed(2)} °C`
                  : `点击进入 PCB 热场定位`}
              </div>
            </div>

            <div
              className="es-kpi-card clickable"
              onClick={() => setSubTab('power')}
              title="点击查看全板电源树与上电时序"
            >
              <div className="es-kpi-title">
                <span>全板环路</span>
                <span className={`es-badge ${gates.loop}`}>{hasAudit || !Number.isFinite(curMetrics.phaseMarginDeg) ? loopLabel : `PM ${loopLabel}`}</span>
              </div>
              <div className="es-kpi-num" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>{hasAudit ? `${allRegAudit.regulators.length} 路` : Number.isFinite(curMetrics.phaseMarginDeg) ? loopLabel : '—'}</span>
                {baselineSnapshot && Math.abs(pmDelta) >= 0.1 && (
                  <span className={`es-delta-tag ${pmDelta > 0 ? 'good' : 'bad'}`}>
                    {pmDelta > 0 ? '+' : ''}{pmDelta.toFixed(1)}°
                  </span>
                )}
              </div>
              <div className="es-kpi-sub">
                {hasAudit
                  ? `通过 ${allRegAudit.passCount} / 警告 ${allRegAudit.warnCount} / 严重 ${allRegAudit.criticalCount}`
                  : '支持全板 ngspice 环路体检'}
              </div>
            </div>

            <div
              className="es-kpi-card clickable"
              onClick={() => setSubTab('autofix')}
              title="点击查看可信度明细、自动修复与实测对标"
            >
              <div className="es-kpi-title">
                <span>仿真可信度</span>
                <span className={`es-badge ${gates.conf}`}>{gates.conf === 'PENDING' ? '未评估' : confidence.overallLevel}</span>
              </div>
              <div className="es-kpi-num">{Number.isFinite(confidence?.score) ? `${confidence.score}/100` : '—'}</div>
              <div className="es-kpi-sub">
                {findingCount > 0 ? `检出 ${findingCount} 项核查提醒` : Array.isArray(consistency?.findings) ? '自洽性检查未发现问题' : '尚无自洽性检查结果'}
              </div>
            </div>

            <div
              className="es-kpi-card clickable"
              onClick={() => setSubTab('bom')}
              title="点击查看完整 BOM 器件明细与立创基础库平替"
            >
              <div className="es-kpi-title">
                <span>BOM 总价</span>
                <span className={`es-badge ${gates.bom}`}>{gates.bom === 'PENDING' ? '未评估' : `${basicLabel} 基础库`}</span>
              </div>
              <div className="es-kpi-num" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>{Number.isFinite(curMetrics.bomCostCny) ? `¥${curMetrics.bomCostCny.toFixed(2)}` : '—'}</span>
                {baselineSnapshot && Math.abs(bomDelta) >= 0.02 && (
                  <span className={`es-delta-tag ${bomDelta <= 0 ? 'good' : 'neu'}`}>
                    {bomDelta > 0 ? '+' : '-'}¥{Math.abs(bomDelta).toFixed(2)}
                  </span>
                )}
              </div>
              <div className="es-kpi-sub">
                共 {bom.length} 颗器件{bomAlternatives?.length ? ` / 可降本 ${bomAlternatives.length} 项` : ''}
              </div>
            </div>
          </div>

          <details id="es-report-evidence" className="es-card es-evidence-card">
            <summary>达标项、模型参考与台架记录 <span className="es-badge PENDING">{attachedBench ? '有用户台架记录' : '未关联实测'}</span></summary>
            <p className="es-card-desc">{reportNote}</p>
            {project.sourceSha256 && (
              <label className="es-bench-import">
                关联 Buck 对照报告 <input type="file" accept=".json,application/json" onChange={importBuckReport} />
              </label>
            )}
            {benchError && <p role="alert" className="es-card-desc">{benchError}</p>}
            {benchMismatch && <p className="es-card-desc" role="status">已暂停关联：{benchMismatch.message}</p>}
            {attachedBench && (
              <div className="es-card-desc">
                <strong>{attachedBench.boardUnit} / {attachedBench.regulator} / {attachedBench.recordedAt}</strong>
                <ul>{attachedBench.rows.map((item) => (
                  <li key={item.quantity}>{describeBuckRow(item)}
                    {item.evidence && ` ${item.evidence.instrument} / ${item.evidence.location} / ${item.evidence.artifact}`}
                  </li>
                ))}</ul>
                <button type="button" className="es-btn-subtle" onClick={() => setBenchReport(null)}>取消关联</button>
              </div>
            )}
            {other.length > 0 && <EvidenceList items={other} onAction={evidenceAction} />}
            {evidenceInput?.netlistSha256 && <p className="es-card-desc es-evidence-hash">仿真网表 SHA-256：<code>{evidenceInput.netlistSha256}</code></p>}
          </details>

          {/* Pre-Fab Tapeout Readiness Checklist */}
          <section className="es-readiness-card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                  打样投板就绪度自检
                </span>
                <span className={`es-badge ${signoff.checklistStatus}`}>
                  {signoff.checklistComplete
                    ? `${signoff.passCount}/${readinessGates.length} 项达标`
                    : `${signoff.passCount} 项达标 / ${signoff.pendingCount} 项未评估`}
                </span>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                点击任一项直接进入对应排查或优化页面
              </span>
            </div>
            {signoff.checklistComplete && (
              <div className="es-readiness-bar" aria-hidden="true">
                <div className="es-readiness-fill" style={{ width: `${Math.round((signoff.passCount / readinessGates.length) * 100)}%` }} />
              </div>
            )}
            <div className="es-readiness-items">
              {readinessGates.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  className="es-readiness-pill"
                  onClick={g.onClick}
                  aria-label={`${g.label}：${g.detail}${gates[g.id] === 'PENDING' ? '' : `，${{ PASS: '达标', WARN: '待核查', CRITICAL: '未达标' }[gates[g.id]]}`}`}
                >
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: { PASS: 'var(--pass)', WARN: 'var(--warn)', CRITICAL: 'var(--crit)', PENDING: 'var(--text-muted)' }[gates[g.id]],
                      flexShrink: 0,
                    }}
                  />
                  <span>{g.label}</span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{g.detail}</span>
                </button>
              ))}
            </div>
          </section>

        {/* Clean Segmented Sub-Tabs */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div className="es-subtabs" role="tablist">
            <button
              type="button"
              className={`es-subtab ${subTab === 'overview' ? 'active' : ''}`}
              onClick={() => setSubTab('overview')}
            >
              <Sliders size={14} /> 体检与改板
            </button>
            <button
              type="button"
              className={`es-subtab ${subTab === 'power' ? 'active' : ''}`}
              onClick={() => setSubTab('power')}
            >
              <Lightning size={14} /> 电源与时序 ({powerNetwork?.regulators?.length || 0})
            </button>
            <button
              type="button"
              className={`es-subtab ${subTab === 'autofix' ? 'active' : ''}`}
              onClick={() => setSubTab('autofix')}
            >
              <ShieldCheck size={14} /> 自动修复与对标{pendingCount > 0 ? ` (${pendingCount})` : ''}
            </button>
            <button
              type="button"
              className={`es-subtab ${subTab === 'bom' ? 'active' : ''}`}
              onClick={() => setSubTab('bom')}
            >
              BOM 总表与平替 ({bom.length})
            </button>
          </div>
        </div>

        {/* SUB-TAB 1: Overview (Pareto ECO + Loop Audit + Baseline Diff + Confidence/Consistency) */}
        {subTab === 'overview' && (
          <>
            {(onRunConstrainedEco || constrainedEco) && (
              <section className="es-card">
                <div className="es-card-head">
                  <div>
                    <div className="es-card-title">多目标约束 AI 改板（帕累托物理寻优）</div>
                    <div className="es-card-desc">
                      设定结温、动态跌落、相位裕度与预算约束，自动组合并验证改板方案
                    </div>
                  </div>
                  {onRunConstrainedEco && (
                    <button
                      type="button"
                      className="es-btn-primary"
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
                      <Play size={12} weight="fill" /> 搜索约束最优方案
                    </button>
                  )}
                </div>

                <div className="es-form-grid es-form-pareto">
                  <label className="es-field">
                    <span className="es-field-label">目标稳压器</span>
                    <select
                      className="es-select"
                      value={ecoTarget}
                      onChange={(e) => setEcoTarget(e.target.value)}
                    >
                      <option value="">自动寻靶 (最差器件)</option>
                      {(powerNetwork?.regulators || [])
                        .filter((r) => r.topology === 'BUCK' || r.topology === 'PMIC')
                        .map((r) => (
                          <option key={`eco-opt-${r.des}`} value={r.des}>
                            {r.des} ({r.toRail})
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="es-field">
                    <span className="es-field-label">结温上限 (°C)</span>
                    <input
                      type="number"
                      className="es-input"
                      value={ecoMaxTj}
                      onChange={(e) => setEcoMaxTj(e.target.value)}
                    />
                  </label>
                  <label className="es-field">
                    <span className="es-field-label">最大跌落 (%)</span>
                    <input
                      type="number"
                      step="0.5"
                      className="es-input"
                      value={ecoMaxDroop}
                      onChange={(e) => setEcoMaxDroop(e.target.value)}
                    />
                  </label>
                  <label className="es-field">
                    <span className="es-field-label">最小 PM (°)</span>
                    <input
                      type="number"
                      className="es-input"
                      value={ecoMinPm}
                      onChange={(e) => setEcoMinPm(e.target.value)}
                    />
                  </label>
                  <label className="es-field">
                    <span className="es-field-label">BOM 预算 (¥)</span>
                    <input
                      type="number"
                      step="0.5"
                      className="es-input"
                      value={ecoMaxBom}
                      onChange={(e) => setEcoMaxBom(e.target.value)}
                    />
                  </label>
                </div>

                {constrainedEco && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div className="es-metric-strip">
                      <div className="es-metric-pill">
                        <span style={{ color: 'var(--text-muted)' }}>优化目标</span>
                        <strong className="mono">
                          {constrainedEco.metricsBefore?.des} ({constrainedEco.metricsBefore?.toRail})
                        </strong>
                      </div>
                      <div className="es-metric-pill">
                        <span style={{ color: 'var(--text-muted)' }}>优化前基线</span>
                        <span className="mono">
                          Tj {constrainedEco.metricsBefore?.tJunctionC}°C / 跌落 {constrainedEco.metricsBefore?.droopPct}% ({constrainedEco.metricsBefore?.droopMv}mV) / PM {constrainedEco.metricsBefore?.phaseMarginDeg}°
                        </span>
                      </div>
                      <div className="es-metric-pill">
                        <span style={{ color: 'var(--text-muted)' }}>评估结果</span>
                        <strong className="mono" style={{ color: constrainedEco.feasibleCount > 0 ? 'var(--pass)' : 'var(--warn)' }}>
                          共评估 {constrainedEco.evaluatedCount} 组，全达标 {constrainedEco.feasibleCount} 组
                        </strong>
                      </div>
                    </div>

                    {(constrainedEco.solutions || []).map((sol) => {
                      const applied = constrainedEco.appliedId === sol.id;
                      const failedTxt = (sol.failedConstraints || []).map(formatConstraintTag).join('、');
                      return (
                        <div key={`sol-${sol.id}`} className={`es-sol-card ${sol.allPass ? 'pass' : ''}`}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span className={`es-badge ${sol.allPass ? 'PASS' : 'WARN'}`}>
                                {sol.allPass ? '全部达标 (ALL PASS)' : `未达标: ${failedTxt}`}
                              </span>
                              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                                [{sol.id}] {formatEcoTitle(sol.title)}
                              </span>
                              <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                                BOM +¥{Number(sol.bomDeltaCny || 0).toFixed(2)}
                              </span>
                            </div>
                            {onApplyConstrainedEco && (
                              <button
                                type="button"
                                className={applied ? 'es-btn-subtle' : sol.allPass ? 'es-btn-primary' : 'es-btn'}
                                disabled={simRunning || applied}
                                onClick={() => onApplyConstrainedEco(sol)}
                              >
                                {applied ? '已应用至工程' : '应用方案并重仿'}
                              </button>
                            )}
                          </div>

                          <div className="es-metric-strip">
                            <div className="es-metric-pill">
                              <span style={{ color: 'var(--text-muted)' }}>方案后结温</span>
                              <strong className="mono" style={{ color: 'var(--pass)' }}>
                                {sol.metricsAfter?.tJunctionC}°C
                              </strong>
                            </div>
                            <div className="es-metric-pill">
                              <span style={{ color: 'var(--text-muted)' }}>阶跃跌落</span>
                              <strong className="mono">
                                {sol.metricsAfter?.droopPct}% ({sol.metricsAfter?.droopMv}mV)
                              </strong>
                            </div>
                            <div className="es-metric-pill">
                              <span style={{ color: 'var(--text-muted)' }}>相位裕度</span>
                              <strong className="mono">{sol.metricsAfter?.phaseMarginDeg}°</strong>
                            </div>
                            <div className="es-metric-pill">
                              <span style={{ color: 'var(--text-muted)' }}>稳压效率</span>
                              <strong className="mono">{(Number(sol.metricsAfter?.efficiency || 0) * 100).toFixed(1)}%</strong>
                            </div>
                          </div>

                          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                            {formatEcoSummary(sol.summary)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {(onRunAllRegAudit || allRegAudit) && (
              <section className="es-card">
                <div className="es-card-head">
                  <div>
                    <div className="es-card-title">
                      全板电源环路与负载阶跃体检
                      {allRegAudit && (
                        <span className={`es-badge ${allRegAudit.warnCount > 0 ? 'WARN' : 'PASS'}`}>
                          {allRegAudit.passCount} PASS / {allRegAudit.warnCount} WARN
                        </span>
                      )}
                    </div>
                    <div className="es-card-desc">
                      {allRegAudit
                        ? allRegAudit.summary
                        : '对全板所有电源稳压器并发提取周边 LC 与 COMP 补偿网络，通过 ngspice 执行 Middlebrook 环路与瞬态阶跃仿真'}
                    </div>
                  </div>
                  {onRunAllRegAudit && (
                    <button type="button" className="es-btn" disabled={simRunning} onClick={onRunAllRegAudit}>
                      一键全板环路体检
                    </button>
                  )}
                </div>

                {allRegAudit?.regulators?.length > 0 && (
                  <div className="es-table-wrap">
                    <table className="es-table">
                      <thead>
                        <tr>
                          <th>位号</th>
                          <th>型号</th>
                          <th>输出轨</th>
                          <th className="num">穿越 fc</th>
                          <th className="num">相位裕度</th>
                          <th className="num">增益裕度</th>
                          <th className="num">阶跃跌落</th>
                          <th>COMP 来源</th>
                          <th>状态</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {allRegAudit.regulators.map((ar) => (
                          <tr key={`audit-${ar.des}`}>
                            <td className="mono" style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{ar.des}</td>
                            <td className="mono">{ar.mpn}</td>
                            <td className="mono">{ar.toRail}</td>
                            <td className="mono num">{(Number(ar.crossoverHz || 0) / 1000).toFixed(1)} kHz</td>
                            <td className="mono num">{ar.phaseMarginDeg}°</td>
                            <td className="mono num">{ar.gainMarginDb} dB</td>
                            <td className="mono num" style={{ color: ar.loadStepPass ? 'var(--pass)' : 'var(--warn)', fontWeight: 600 }}>
                              {ar.droopMv} mV ({ar.droopPct}%)
                            </td>
                            <td className="mono">{ar.compSource === 'schematic' ? '原理图实测 RC' : '芯片内置补偿'}</td>
                            <td>
                              <span className={`es-badge ${ar.status}`}>{ar.status}</span>
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: 5 }}>
                                {onInspectRegulator && (
                                  <button
                                    type="button"
                                    className="es-btn-subtle"
                                    disabled={simRunning}
                                    onClick={() => onInspectRegulator(ar)}
                                  >
                                    查看
                                  </button>
                                )}
                                {onLocateTarget && (
                                  <button
                                    type="button"
                                    className="es-btn-subtle"
                                    onClick={() => onLocateTarget(ar.des, 'PCB')}
                                  >
                                    热图
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}

            {diffRows.length > 0 && (
              <section className="es-card">
                <div className="es-card-head">
                  <div>
                    <div className="es-card-title">基线 vs 当前优化对比</div>
                    <div className="es-card-desc">直观跟踪改板 ECO 应用前后整板热场、环路与 BOM 成本的变化</div>
                  </div>
                  {onResetBaseline && (
                    <button type="button" className="es-btn-subtle" onClick={onResetBaseline}>
                      设为新基线
                    </button>
                  )}
                </div>
                <div className="es-table-wrap">
                  <table className="es-table">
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
                        const { before, after, change, trend } = compareBaseline(r);
                        const col = trend === 'improved' ? 'var(--pass)' : trend === 'regressed' ? 'var(--crit)' : 'var(--text-muted)';
                        return (
                          <tr key={r.label}>
                            <td style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{r.label}</td>
                            <td className="mono num" style={{ color: 'var(--text-muted)' }}>
                              {before}
                            </td>
                            <td className="mono num" style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                              {after}
                            </td>
                            <td className="mono num" style={{ fontWeight: 700, color: col }}>
                              {change}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {(confidence || consistency) && (
              <section className="es-card">
                <div className="es-card-head">
                  <div>
                    <div className="es-card-title">仿真可信度与自洽性告警</div>
                    <div className="es-card-desc">诚实披露当前模型来源与估算假设，点击定位即可跳转核查原理图或热图</div>
                  </div>
                  {confidence && (
                    <span className={`es-badge ${confidence.overallLevel === 'HIGH' ? 'PASS' : confidence.overallLevel === 'MEDIUM' ? 'WARN' : 'CRITICAL'}`}>
                      综合可信度 {confidence.overallLevel} ({confidence.score}/100)
                    </span>
                  )}
                </div>

                {consistency?.findings && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {consistency.findings.length === 0 ? (
                      <div className="mono" style={{ fontSize: 12, color: 'var(--pass)' }}>
                        自洽性检查: 未检出物理矛盾或高风险冲突
                      </div>
                    ) : (
                      consistency.findings.map((f, idx) => {
                        const mDes = String(f.message || '').match(/\b(U\d+)\b/);
                        const desHit = mDes ? mDes[1] : null;
                        return (
                          <div key={`${f.id}-${idx}`} className="es-alert-card">
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span className={`es-badge ${f.severity === 'CRITICAL' ? 'CRITICAL' : f.severity === 'WARN' ? 'WARN' : 'PASS'}`}>
                                  {f.severity}
                                </span>
                                <span style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--text-primary)' }}>{f.message}</span>
                              </div>
                              {desHit && onLocateTarget && (
                                <div style={{ display: 'flex', gap: 6 }}>
                                  <button type="button" className="es-btn-subtle" onClick={() => onLocateTarget(desHit, 'SCH')}>
                                    定位原理图
                                  </button>
                                  <button type="button" className="es-btn-subtle" onClick={() => onLocateTarget(desHit, 'PCB')}>
                                    定位热图
                                  </button>
                                </div>
                              )}
                            </div>
                            {f.evidence && (
                              <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                                依据: {f.evidence}
                              </div>
                            )}
                            {f.suggestion && (
                              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                                建议: {f.suggestion}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {confidence?.items?.length > 0 && (
                  <div className="es-table-wrap">
                    <table className="es-table">
                      <thead>
                        <tr>
                          <th>物理域</th>
                          <th>可信度等级</th>
                          <th>误差评估</th>
                          <th>模型依据与待补全输入</th>
                        </tr>
                      </thead>
                      <tbody>
                        {confidence.items.map((it) => (
                          <tr key={`conf-${it.domain}`}>
                            <td style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{it.label || it.domain}</td>
                            <td>
                              <span className={`es-badge ${it.level === 'HIGH' ? 'PASS' : it.level === 'MEDIUM' ? 'WARN' : 'CRITICAL'}`}>
                                {it.level} ({it.score})
                              </span>
                            </td>
                            <td className="mono">{it.errorBand}</td>
                            <td style={{ color: 'var(--text-muted)', whiteSpace: 'normal', minWidth: 200 }}>
                              {it.estimatedInputs?.length ? it.estimatedInputs.join('；') : (it.note || '无估算项')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {/* SUB-TAB 2: Power Network & Sequencing */}
        {subTab === 'power' && (
          <>
            {powerNetwork?.regulators?.length > 0 && (
              <section className="es-card">
                <div className="es-card-head">
                  <div>
                    <div className="es-card-title">
                      电源网络计算 ({powerNetwork.regulators.length} 路稳压器)
                    </div>
                    <div className="es-card-desc mono">{powerNetwork.summary}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {onImportWorkload && (
                      <button
                        type="button"
                        className={`es-btn-subtle ${wlOpen ? 'active' : ''}`}
                        disabled={simRunning}
                        onClick={() => setWlOpen((o) => !o)}
                      >
                        导入功耗与时序表
                      </button>
                    )}
                    {onResetWorkload && Object.keys(railLoadsW || {}).length > 0 && (
                      <button
                        type="button"
                        className="es-btn-subtle"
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
                  <div className="es-sol-card">
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      支持 XPE 功耗导出 CSV、<code>rail,power_w[,enable_net,enable_ms]</code> 或 JSON（将自动匹配电源轨并提升仿真可信度）：
                    </div>
                    <textarea
                      className="es-input mono"
                      rows={3}
                      style={{ width: '100%', padding: 8, height: 74, resize: 'vertical' }}
                      placeholder={'Supply,Voltage (V),Current (A)\nVCCINT_1V0_FPGA,1.0V,3.2A\nVDD_0V9_SOC,0.9V,2.4A'}
                      value={wlText}
                      onChange={(e) => setWlText(e.target.value)}
                    />
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="es-btn-subtle"
                        onClick={() => {
                          const rows = ['rail,power_w'];
                          (powerNetwork.regulators || []).slice(0, 6).forEach((rg) => {
                            if (rg.toRail) rows.push(`${rg.toRail},${Number((rg.pOutW || 0.5) * 1.1).toFixed(2)}`);
                          });
                          setWlText(rows.join('\n'));
                        }}
                      >
                        填入示例功耗表
                      </button>
                      <button
                        type="button"
                        className="es-btn-primary"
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

                <div className="es-table-wrap">
                  <table className="es-table">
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
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {powerNetwork.regulators.map((rg) => {
                        const mismatch = rg.vName > 0.2 && Math.abs(rg.vSet - rg.vName) / rg.vName > 0.05;
                        return (
                          <tr
                            key={`pn-${rg.des}`}
                            style={mismatch ? { background: 'var(--warn-bg)' } : undefined}
                          >
                            <td className="mono" style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{rg.des}</td>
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
                              <div style={{ display: 'flex', gap: 5 }}>
                                {onInspectRegulator && (
                                  <button
                                    type="button"
                                    className="es-btn-subtle"
                                    disabled={simRunning}
                                    onClick={() => onInspectRegulator(rg)}
                                  >
                                    子电路环路
                                  </button>
                                )}
                                {onLocateTarget && (
                                  <button
                                    type="button"
                                    className="es-btn-subtle"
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
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    计算假设: {powerNetwork.assumptions.join(' | ')}
                  </div>
                )}
              </section>
            )}

            {powerTree?.stages?.length > 0 && (
              <section className="es-card">
                <div className="es-card-head">
                  <div>
                    <div className="es-card-title">
                      电源树拓扑与上电时序 ({powerTree.regulatorCount} 路稳压 / {powerTree.railCount} 条电源轨)
                    </div>
                    <div className="es-card-desc">{powerTree.summary}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {onRunPowerSequencing && (
                      <button
                        type="button"
                        className="es-btn"
                        disabled={simRunning}
                        onClick={onRunPowerSequencing}
                      >
                        {simRunning ? '时序求解中...' : '运行数模上电时序'}
                      </button>
                    )}
                    <span className={`es-badge ${powerTree.overallStatus || 'PASS'}`}>{powerTree.overallStatus || 'PASS'}</span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {powerTree.stages.map((st) => (
                    <div key={`stg-${st.stage}`} className="es-sol-card" style={{ padding: '8px 12px', gap: 3 }}>
                      <div className="mono" style={{ fontWeight: 700, fontSize: 12, color: 'var(--accent)' }}>
                        T+{st.delayMs}ms (Stage {st.stage})
                      </div>
                      <div style={{ color: 'var(--text-primary)', fontSize: 11.5 }}>{st.rails.join(', ')}</div>
                    </div>
                  ))}
                </div>

                {powerSequencing?.rails?.length > 0 && (() => {
                  const tArr = powerSequencing.timeMs || [];
                  const maxT = Math.max(1, tArr[tArr.length - 1] || 16);
                  const maxV = Math.max(1.0, ...powerSequencing.rails.map((r) => Number(r.targetV) || 1.0)) * 1.1;
                  const palette = ['#00d4ff', '#22c55e', '#f59e0b', '#a855f7', '#f43f5e', '#38bdf8'];
                  const w = 620;
                  const h = 140;
                  const padL = 38;
                  const padR = 14;
                  const padT = 12;
                  const padB = 22;
                  const pw = w - padL - padR;
                  const ph = h - padT - padB;
                  return (
                    <div className="es-sol-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
                          {powerSequencing.solverBackend} | {powerSequencing.summary}
                        </span>
                        <span className={`es-badge ${powerSequencing.status || 'PASS'}`}>{powerSequencing.status || 'PASS'}</span>
                      </div>
                      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 140, display: 'block', background: '#0b1220', borderRadius: 6 }}>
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
                                <polyline fill="none" stroke={col} strokeWidth="1.8" points={pts.join(' ')} />
                              )}
                              <circle cx={pgx} cy={padT + 4} r="2.8" fill={r.pgAsserted ? col : '#ef4444'} />
                            </g>
                          );
                        })}
                      </svg>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                        {powerSequencing.rails.map((r, rIdx) => (
                          <span key={`leg-${r.name}`} className="mono" style={{ fontSize: 11, color: palette[rIdx % palette.length] }}>
                            {r.name}: {Number(r.targetV).toFixed(2)}V (T90={r.t90Ms}ms, {r.pgAsserted ? 'PG OK' : 'PG LOW'})
                          </span>
                        ))}
                      </div>
                      {powerSequencing.checks?.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, borderTop: '1px solid var(--border)', paddingTop: 6 }}>
                          {powerSequencing.checks.map((chk) => (
                            <div key={chk.id} className="mono" style={{ fontSize: 11, color: chk.status === 'PASS' ? 'var(--pass)' : chk.status === 'ASSUMED' ? 'var(--warn)' : 'var(--crit)' }}>
                              [{chk.status}] {chk.id}: {chk.detail}
                            </div>
                          ))}
                        </div>
                      )}
                      {powerSequencing.rails.some((r) => r.enableSource) && (
                        <div className="es-table-wrap">
                          <table className="es-table">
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
                                          className="es-input"
                                          style={{ width: 76, height: 26 }}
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
                        </div>
                      )}
                    </div>
                  );
                })()}
              </section>
            )}
          </>
        )}

        {/* SUB-TAB 3: Auto-Fix & Sim-to-Real Benchmarks */}
        {subTab === 'autofix' && (
          <>
            {onRunAutoFix && (
              <section className="es-card">
                <div className="es-card-head">
                  <div>
                    <div className="es-card-title">AI 闭环自动修复与人工确认决策</div>
                    <div className="es-card-desc">
                      自动检视时序与分压设置冲突，通过确定性公式和瞬态重仿独立复核，涉及器件架构改动时交由工程师确认
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {onApplyAutoFix && autoFixResult && (autoFixResult.appliedChanges?.length > 0 || autoFixResult.patchedProject) && (
                      <button type="button" className="es-btn-primary" disabled={simRunning} onClick={onApplyAutoFix}>
                        应用已验证修改 ({autoFixResult.appliedChanges?.length || 0})
                      </button>
                    )}
                    <button type="button" className="es-btn" disabled={simRunning} onClick={onRunAutoFix}>
                      AI 自动修复并复核
                    </button>
                  </div>
                </div>

                {autoFixResult ? (
                  <>
                    <div className="es-metric-strip">
                      <div className="es-metric-pill">
                        <span style={{ color: 'var(--text-muted)' }}>闭环轮数</span>
                        <strong className="mono">{autoFixResult.iterations?.length || 0} 轮</strong>
                      </div>
                      <div className="es-metric-pill">
                        <span style={{ color: 'var(--text-muted)' }}>大模型协同</span>
                        <strong className="mono">{autoFixResult.llmStatus || 'skipped'}</strong>
                      </div>
                    </div>

                    {autoFixResult.iterations?.length > 0 ? (
                      <div className="es-table-wrap">
                        <table className="es-table">
                          <thead>
                            <tr>
                              <th>轮次</th>
                              <th>提出者</th>
                              <th>验证类型</th>
                              <th>告警项</th>
                              <th>变更详情</th>
                              <th>复核结论</th>
                              <th>说明</th>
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
                                <td style={{ color: 'var(--text-secondary)', whiteSpace: 'normal', minWidth: 160 }}>{it.reason}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        未发现可由确定性时序规则直接调整的问题。
                      </div>
                    )}

                    {autoFixResult.pendingDecisions?.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--warn)' }}>
                          {`待人工确认决策 (待选 ${pendingCount}/${autoFixResult.pendingDecisions.length} 项，默认不自动改图):`}
                        </div>
                        {autoFixResult.pendingDecisions.map((pd) => (
                          <div key={`pd-${pd.findingId}`} className="es-sol-card">
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                                {pd.findingId}: {pd.message}
                              </span>
                              {pd.resolvedChoice && (
                                <span className={`es-badge ${pd.resolvedChoice.accepted === false ? 'CRITICAL' : 'PASS'}`}>
                                  已选 {pd.resolvedChoice.optionId}
                                </span>
                              )}
                            </div>
                            {pd.reason && (
                              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{pd.reason}</div>
                            )}
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              {(pd.options || []).map((opt) => (
                                <button
                                  key={`pd-${pd.findingId}-${opt.id}`}
                                  type="button"
                                  className="es-btn-subtle"
                                  disabled={simRunning || Boolean(pd.resolvedChoice)}
                                  onClick={() => onApplyPendingDecision && onApplyPendingDecision(pd, opt)}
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
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {autoFixResult.needsHuman.map((nh, i) => (
                          <div key={`nh-${i}`} style={{ fontSize: 12, color: 'var(--warn)' }}>
                            [需人工确认] {nh.message} — {nh.reason}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    尚未运行 AI 自动修复与复核，点击右上角按钮即可发起分析。
                  </div>
                )}
              </section>
            )}

            {onRunBenchmark && (
              <section className="es-card">
                <div className="es-card-head">
                  <div>
                    <div className="es-card-title">
                      Sim-to-Real 物理基准与台架实测对标
                      {benchmarkResult && (
                        <span className={`es-badge ${benchmarkResult.failCount === 0 ? 'PASS' : 'WARN'}`}>
                          {benchmarkResult.passCount}/{benchmarkResult.passCount + benchmarkResult.failCount} PASS
                        </span>
                      )}
                    </div>
                    <div className="es-card-desc">
                      {benchmarkResult?.summary || '对照标准解析解与您的示波器/万用表台架实测数据，量化当前引擎误差'}
                    </div>
                  </div>
                  <button type="button" className="es-btn" disabled={simRunning} onClick={onRunBenchmark}>
                    运行基准对标
                  </button>
                </div>

                {benchmarkResult?.cases?.length > 0 && (
                  <>
                    <div className="es-table-wrap">
                      <table className="es-table">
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
                    </div>

                    {onSaveMeasuredCase && (
                      <div className="es-form-grid">
                        <label className="es-field">
                          <span className="es-field-label">实测编号</span>
                          <input
                            type="text"
                            className="es-input"
                            placeholder="bench1"
                            value={measId}
                            onChange={(e) => setMeasId(e.target.value)}
                          />
                        </label>
                        <label className="es-field">
                          <span className="es-field-label">物理量 (如 opNode:VOUT)</span>
                          <input
                            type="text"
                            className="es-input"
                            placeholder="opNode:VOUT"
                            value={measQty}
                            onChange={(e) => setMeasQty(e.target.value)}
                          />
                        </label>
                        <label className="es-field">
                          <span className="es-field-label">台架实测值</span>
                          <input
                            type="number"
                            step="any"
                            className="es-input"
                            placeholder="3.30"
                            value={measVal}
                            onChange={(e) => setMeasVal(e.target.value)}
                          />
                        </label>
                        <label className="es-field">
                          <span className="es-field-label">单位</span>
                          <input
                            type="text"
                            className="es-input"
                            placeholder="V"
                            value={measUnit}
                            onChange={(e) => setMeasUnit(e.target.value)}
                          />
                        </label>
                        <label className="es-field">
                          <span className="es-field-label">容差 (%)</span>
                          <input
                            type="number"
                            step="0.5"
                            className="es-input"
                            placeholder="3"
                            value={measTol}
                            onChange={(e) => setMeasTol(e.target.value)}
                          />
                        </label>
                        <button
                          type="button"
                          className="es-btn-primary"
                          style={{ height: 32 }}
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
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        说明: {benchmarkResult.referenceNote}
                      </div>
                    )}
                  </>
                )}
              </section>
            )}
          </>
        )}

        {/* SUB-TAB 4: BOM Table & LCSC Alternatives */}
        {subTab === 'bom' && (
          <>
            <section className="es-card">
              <div className="es-card-head">
                <div>
                  <div className="es-card-title">立创商城 BOM 与电热降额总表</div>
                  <div className="es-card-desc">
                    显示 {filteredBom.length} / {bom.length} 颗器件 | 预估总价 ¥{Number(bomCost?.totalCostCny || 0).toFixed(2)} | 基础库 {Number(bomCost?.basicRatioPct || 0).toFixed(0)}%
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    type="search"
                    className="es-search-input"
                    placeholder="按位号、参数、MPN 或 C 号搜索..."
                    value={bomQuery}
                    onChange={(e) => setBomQuery(e.target.value)}
                  />
                  <button
                    type="button"
                    className="es-btn"
                    style={{ borderRadius: 999 }}
                    onClick={exportJlcBomCsv}
                    title="导出可直接导入嘉立创下单助手的 SMT 标准 BOM CSV"
                  >
                    <DownloadSimple size={14} /> 导出立创 SMT BOM (.csv)
                  </button>
                </div>
              </div>

              <div className="es-table-wrap" style={{ maxHeight: 520, overflowY: 'auto' }}>
                <table className="es-table">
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
                    {filteredBom.map((item, idx) => {
                      const pwr = powerMap[item.des] ?? powerMap[`X_${item.des}`] ?? 0;
                      const hs = hotspots.find((h) => h.des === item.des);
                      const tj = hs?.tJunctionC;
                      const st = hs?.status || '未评估';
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
                                  gap: 4,
                                  fontWeight: 600,
                                }}
                              >
                                {item.lcsc} <ArrowSquareOut size={12} />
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
              </div>
            </section>

            {bomAlternatives?.length > 0 && (
              <section className="es-card">
                <div className="es-card-head">
                  <div>
                    <div className="es-card-title">立创商城基础库替代与降本建议 ({bomAlternatives.length})</div>
                    <div className="es-card-desc">优先切换立创 SMT 基础库以降低换料费与交期风险</div>
                  </div>
                </div>
                <div className="es-table-wrap">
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
                          <td className="mono num" style={{ color: alt.deltaCny <= 0 ? 'var(--pass)' : 'var(--warn)', fontWeight: 600 }}>
                            {alt.deltaCny <= 0 ? `省 ¥${Math.abs(alt.deltaCny).toFixed(2)}` : `+¥${alt.deltaCny.toFixed(2)}`}
                          </td>
                          <td style={{ whiteSpace: 'normal', minWidth: 160 }}>{alt.reason}</td>
                          {onReplaceBomPart && (
                            <td>
                              <button
                                type="button"
                                className="es-btn-subtle"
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
              </section>
            )}
          </>
        )}
        </div>
      </div>
    </div>
  );

  const inspectorPane = (
    <div>
      <div className="es-section-head">嘉立创制造与仿真签核门禁</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {(dfmChecks || []).map((chk) => {
          const isPass = chk.status === 'PASS';
          const isCrit = chk.status === 'CRITICAL' || chk.status === 'FAIL';
          const stripe = isPass ? 'var(--pass)' : isCrit ? 'var(--crit)' : 'var(--warn)';
          const measuredColor = isPass ? 'var(--text-primary)' : stripe;
          return (
            <div
              key={chk.id}
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border)',
                borderLeft: `3px solid ${stripe}`,
                borderRadius: 8,
                padding: '10px 12px',
                boxShadow: 'var(--shadow-xs)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>
                  {chk.category}
                </span>
                <span className={`es-badge ${chk.status}`}>{chk.status}</span>
              </div>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 }}>
                {isPass ? (
                  <CheckCircle size={13} color="var(--pass)" weight="fill" style={{ verticalAlign: '-2px', marginRight: 5 }} />
                ) : (
                  <Warning size={13} color={stripe} weight="fill" style={{ verticalAlign: '-2px', marginRight: 5 }} />
                )}
                {chk.title}
              </div>
              <div className="mono" style={{ fontSize: 11.5, color: measuredColor, marginBottom: 4, fontWeight: 600 }}>
                模型/规则结果: {chk.measured}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>{chk.detail}</div>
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
