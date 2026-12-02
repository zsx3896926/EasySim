import React from 'react';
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
  onExportEpro2,
  exportBusy = false,
  renderMode = 'full', // 'canvas' | 'inspector' | 'full'
}) {
  const bom = project?.bom || [];
  const powerMap = spiceOp?.componentPowerW || {};
  const hotspots = pcbPhysics?.thermal?.hotspots || [];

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
      <div className="es-panel-header">
        <div className="es-panel-title">
          <ShieldCheck size={13} color="var(--pass)" weight="fill" />
          <span>立创商城 BOM 配单与器件电热降额总表 ({bom.length} 项)</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {bomCost && (
            <span className="es-chip es-chip-pass" title={`BOM 预估总价 ¥${bomCost.totalCostCny}，基础库占比 ${bomCost.basicRatioPct}%`}>
              ¥{Number(bomCost.totalCostCny || 0).toFixed(2)} | 基础库 {Number(bomCost.basicRatioPct || 0).toFixed(0)}%
            </span>
          )}
          {ecoDiff && ecoDiff.totalChanges > 0 && (
            <span className="es-chip active" title="对比原始 BOM 检测到的参数/拓扑增量变更">
              ECO: 改 {ecoDiff.modifiedParts?.length || 0} / 增 {ecoDiff.addedParts?.length || 0}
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
              <DownloadSimple size={12} /> {exportBusy ? '导出中...' : '回写导出 .epro2'}
            </button>
          )}
          <button type="button" className="es-tbtn es-tbtn-outline" onClick={exportSignoffReport}>
            <DownloadSimple size={12} /> 导出签核报告 (.md)
          </button>
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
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
