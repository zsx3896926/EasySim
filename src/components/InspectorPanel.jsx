import React, { Suspense, lazy, useMemo } from 'react';
import { ArrowSquareOut, Play, Robot, Sliders, Warning, X } from '@phosphor-icons/react';
import AiCopilotPanel from './AiCopilotPanel.jsx';

const PcbPhysicsView = lazy(() => import('./PcbPhysicsView.jsx'));
const StackupSiView = lazy(() => import('./StackupSiView.jsx'));
const BomDfmView = lazy(() => import('./BomDfmView.jsx'));

const CHANNEL_COLORS = ['var(--ch1)', 'var(--ch2)', 'var(--ch3)', 'var(--ch4)'];

function extractTweakableElements(netlist) {
  if (!netlist) return [];
  const items = [];
  const lines = netlist.split(/\r?\n/);
  lines.forEach((line, lineIdx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('*') || trimmed.startsWith('.')) return;
    const toks = trimmed.split(/\s+/);
    if (toks.length < 4) return;
    const name = toks[0];
    const lead = name[0].toUpperCase();
    if (['R', 'C', 'L'].includes(lead)) {
      items.push({
        lineIdx,
        name,
        nodes: `${toks[1]} - ${toks[2]}`,
        valueToken: toks[3],
      });
    } else if (lead === 'V') {
      const dcMatch = trimmed.match(/\bDC\s+([^\s]+)/i);
      if (dcMatch) {
        items.push({
          lineIdx,
          name,
          nodes: `${toks[1]} - ${toks[2]}`,
          valueToken: dcMatch[1],
          isDcSource: true,
        });
      }
    }
  });
  return items.slice(0, 12);
}

export default function InspectorPanel({
  workspaceTab,
  inspectorTab,
  onInspectorTabChange,
  onCloseInspector,
  project,
  netlist,
  onNetlistChange,
  onRunSim,
  selectedPart,
  opResult,
  activeProbes,
  onToggleProbe,
  pcbPhysics,
  pcbEnv,
  onPcbEnvChange,
  onReSolvePcb,
  siResult,
  siConfig,
  onSiConfigChange,
  onReSolveSi,
  dfmChecks,
  bomCost,
  bomAlternatives = [],
  ecoDiff = null,
  electroThermal = null,
  thermalCal = null,
  onCalibrateThermal,
  onCalibrateThermalImage,
  onApplyThermalCal,
  onUpdateTrackWidth,
  onImportTouchstone,
  customSParamsName = '',
  onJumpToPcb,
  onSelectPartDes,
  onExportEpro2,
  exportBusy = false,
  simRunning,
  gatewayInfo,
  selectedModel,
  onSelectModel,
  simContext,
  verifyPayload,
  onApplyAiAction,
}) {
  const opNodes = opResult?.nodes || {};
  const compPower = opResult?.componentPowerW || {};
  const tweakItems = useMemo(() => extractTweakableElements(netlist), [netlist]);

  const probeColorMap = useMemo(() => {
    const map = {};
    activeProbes.forEach((sig, i) => {
      map[sig] = CHANNEL_COLORS[i % CHANNEL_COLORS.length];
    });
    return map;
  }, [activeProbes]);

  const updateElementValue = (item, newValStr) => {
    const lines = netlist.split(/\r?\n/);
    const raw = lines[item.lineIdx];
    if (!raw) return;
    if (item.isDcSource) {
      lines[item.lineIdx] = raw.replace(/(\bDC\s+)([^\s]+)/i, `$1${newValStr}`);
    } else {
      const toks = raw.trim().split(/\s+/);
      toks[3] = newValStr;
      lines[item.lineIdx] = toks.join(' ');
    }
    onNetlistChange(lines.join('\n'));
  };

  const maxTj = pcbPhysics?.thermal?.maxJunctionC;
  const mismatchPct = siResult?.results?.mismatchPct;

  return (
    <aside className="es-inspector">
      <div className="es-insp-tabs">
        <div className="es-insp-tab-group">
          <button
            type="button"
            className={`es-insp-tab ${inspectorTab === 'props' ? 'active' : ''}`}
            onClick={() => onInspectorTabChange('props')}
          >
            <Sliders size={12} /> 属性与参数
          </button>
          <button
            type="button"
            className={`es-insp-tab ${inspectorTab === 'ai' ? 'active' : ''}`}
            onClick={() => onInspectorTabChange('ai')}
          >
            <Robot size={12} /> AI 诊断
          </button>
        </div>
        <button
          type="button"
          className="es-icon-flat"
          onClick={onCloseInspector}
          title="收起右侧检视面板"
        >
          <X size={12} />
        </button>
      </div>

      {inspectorTab === 'props' && (
        <div className="es-insp-scroll">
          {workspaceTab === 'SCH_SPICE' && (
            <>
              {/* Quiet Diagnostic Pointer when critical thermal/SI condition exists */}
              {(maxTj > 105 || mismatchPct > 12) && (
                <button
                  type="button"
                  onClick={() => onInspectorTabChange('ai')}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    marginBottom: 10,
                    padding: '6px 8px',
                    background: maxTj > 105 ? 'var(--crit-bg)' : 'var(--warn-bg)',
                    border: `1px solid ${maxTj > 105 ? 'var(--crit-border)' : 'var(--warn-border)'}`,
                    borderRadius: 3,
                    color: maxTj > 105 ? 'var(--crit)' : 'var(--warn)',
                    fontSize: 11,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Warning size={13} weight="fill" style={{ flexShrink: 0 }} />
                  <span>
                    {maxTj > 105
                      ? `结温超限 (${maxTj.toFixed(1)}°C)，前往「AI 诊断」预演优化 ->`
                      : `层叠阻抗偏差 ${mismatchPct}%，前往「AI 诊断」优化 ->`}
                  </span>
                </button>
              )}

              {/* Selected Component Property Table */}
              {selectedPart && (
                <>
                  <div className="es-section-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>选中元件属性 ({selectedPart.des})</span>
              {onJumpToPcb && (
                <button type="button" className="es-chip" onClick={() => onJumpToPcb(selectedPart.des)} title="在 PCB 热与压降视图中定位并高亮该器件">
                  定位 PCB
                </button>
              )}
            </div>
                  <table className="es-prop-table mono">
                    <tbody>
                      <tr>
                        <td className="es-prop-key">位号</td>
                        <td style={{ textAlign: 'right', fontWeight: 700 }}>{selectedPart.des}</td>
                      </tr>
                      <tr>
                        <td className="es-prop-key">标称值</td>
                        <td style={{ textAlign: 'right' }}>{selectedPart.val}</td>
                      </tr>
                      <tr>
                        <td className="es-prop-key">MPN</td>
                        <td style={{ textAlign: 'right' }}>{selectedPart.mpn || selectedPart.val}</td>
                      </tr>
                      <tr>
                        <td className="es-prop-key">封装</td>
                        <td style={{ textAlign: 'right' }}>{selectedPart.pkg || '--'}</td>
                      </tr>
                      <tr>
                        <td className="es-prop-key">立创 C号</td>
                        <td style={{ textAlign: 'right' }}>
                          {selectedPart.lcsc && selectedPart.lcsc.startsWith('C') && selectedPart.lcsc !== 'C00000' ? (
                            <a
                              href={`https://so.szlcsc.com/global.html?k=${encodeURIComponent(selectedPart.lcsc)}`}
                              target="_blank"
                              rel="noreferrer"
                              style={{ color: 'var(--accent)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 3 }}
                            >
                              {selectedPart.lcsc} <ArrowSquareOut size={10} />
                            </a>
                          ) : (
                            '--'
                          )}
                        </td>
                      </tr>
                      <tr>
                        <td className="es-prop-key">仿真功耗</td>
                        <td style={{ textAlign: 'right' }}>
                          {(((compPower[selectedPart.des] ?? compPower[`X_${selectedPart.des}`] ?? 0)) * 1000).toFixed(1)} mW
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </>
              )}

              {/* Active Oscilloscope Probes */}
              <div className="es-section-head">
                <span>示波器探针通道</span>
                <span className="mono">{activeProbes.length}/4</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 12 }}>
                {Object.keys(opNodes)
                  .filter((n) => n !== '0')
                  .map((n) => {
                    const sig = `V(${n})`;
                    const col = probeColorMap[sig];
                    return (
                      <button
                        key={sig}
                        type="button"
                        className="es-chip mono"
                        style={
                          col
                            ? { borderColor: col, background: 'var(--bg-surface)', color: col, fontWeight: 700 }
                            : { borderColor: 'var(--border)' }
                        }
                        onClick={() => onToggleProbe(sig)}
                      >
                        {sig}
                      </button>
                    );
                  })}
                {Object.keys(opResult?.branchCurrents || {})
                  .filter((b) => b.startsWith('L'))
                  .map((b) => {
                    const sig = `I(${b})`;
                    const col = probeColorMap[sig];
                    return (
                      <button
                        key={sig}
                        type="button"
                        className="es-chip mono"
                        style={
                          col
                            ? { borderColor: col, background: 'var(--bg-surface)', color: col, fontWeight: 700 }
                            : { borderColor: 'var(--border)' }
                        }
                        onClick={() => onToggleProbe(sig)}
                      >
                        {sig}
                      </button>
                    );
                  })}
              </div>

              {/* SPICE Component Parameter Grid */}
              <div className="es-section-head">
                <span>SPICE 器件参数表</span>
                <button
                  type="button"
                  className="es-tbtn es-tbtn-primary"
                  style={{ height: 20, padding: '0 7px', fontSize: 10.5 }}
                  onClick={onRunSim}
                  disabled={simRunning}
                >
                  <Play size={9} weight="fill" /> {simRunning ? '求解' : '应用重算'}
                </button>
              </div>
              <table className="es-prop-table">
                <tbody>
                  {tweakItems.map((item) => (
                    <tr key={`${item.name}-${item.lineIdx}`}>
                      <td className="es-prop-key">
                        <div className="mono" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{item.name}</div>
                        <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>{item.nodes}</div>
                      </td>
                      <td className="es-prop-val">
                        <input
                          type="text"
                          className="es-prop-input"
                          value={item.valueToken}
                          onChange={(e) => updateElementValue(item, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') onRunSim();
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}

          {workspaceTab === 'PCB_PHYS' && (
            <Suspense fallback={null}>
              <PcbPhysicsView
                renderMode="inspector"
                project={project}
                pcbPhysics={pcbPhysics}
                pcbEnv={pcbEnv}
                onPcbEnvChange={onPcbEnvChange}
                onReSolvePcb={onReSolvePcb}
                selectedPartDes={selectedPart?.des || null}
                onSelectPartDes={onSelectPartDes}
                electroThermal={electroThermal}
                thermalCal={thermalCal}
                onCalibrateThermal={onCalibrateThermal}
                onCalibrateThermalImage={onCalibrateThermalImage}
                onApplyThermalCal={onApplyThermalCal}
                onUpdateTrackWidth={onUpdateTrackWidth}
                simRunning={simRunning}
              />
            </Suspense>
          )}

          {workspaceTab === 'JLC_SI' && (
            <Suspense fallback={null}>
              <StackupSiView
                renderMode="inspector"
                siResult={siResult}
                siConfig={siConfig}
                onSiConfigChange={onSiConfigChange}
                onReSolveSi={onReSolveSi}
                pcbPhysics={pcbPhysics}
                onImportTouchstone={onImportTouchstone}
                customSParamsName={customSParamsName}
                simRunning={simRunning}
              />
            </Suspense>
          )}

          {workspaceTab === 'BOM_DFM' && (
            <Suspense fallback={null}>
              <BomDfmView
                renderMode="inspector"
                project={project}
                spiceOp={opResult}
                pcbPhysics={pcbPhysics}
                siResult={siResult}
                dfmChecks={dfmChecks}
                bomCost={bomCost}
                bomAlternatives={bomAlternatives}
                ecoDiff={ecoDiff}
                onExportEpro2={onExportEpro2}
                exportBusy={exportBusy}
              />
            </Suspense>
          )}
        </div>
      )}

      {/* Keep AI Panel mounted so history & ECO cards persist across tab switches */}
      <div style={{ flex: 1, minHeight: 0, display: inspectorTab === 'ai' ? 'flex' : 'none', flexDirection: 'column' }}>
        <AiCopilotPanel
          gatewayInfo={gatewayInfo}
          selectedModel={selectedModel}
          onSelectModel={onSelectModel}
          simContext={simContext}
          verifyPayload={verifyPayload}
          onApplyAiAction={onApplyAiAction}
        />
      </div>
    </aside>
  );
}
