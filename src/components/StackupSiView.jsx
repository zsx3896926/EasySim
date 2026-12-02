import React, { useEffect, useRef, useState } from 'react';
import { Eye, MagicWand, Play, Stack } from '@phosphor-icons/react';
import { useElementSize } from '../hooks/useElementSize.js';

export default function StackupSiView({
  siResult,
  siConfig,
  onSiConfigChange,
  onReSolveSi,
  pcbPhysics,
  crosstalk = null,
  emField2d = null,
  onImportTouchstone,
  customSParamsName = '',
  ibisResult = null,
  onRunIbisSim,
  simRunning,
  renderMode = 'full', // 'canvas' | 'inspector' | 'full'
}) {
  const [upperTab, setUpperTab] = useState('TDR'); // 'TDR' | 'SPARAM' | 'XTALK' | 'EM2D' | 'IBIS'
  const [ibisPreset, setIbisPreset] = useState('MIPI_DPHY_1G5');
  const [ctleDb, setCtleDb] = useState(6.0);
  const [dfeTap1, setDfeTap1] = useState(0.10);
  const [ibisLenMm, setIbisLenMm] = useState(180);
  const [ibisFileText, setIbisFileText] = useState('');
  const [ibisFileName, setIbisFileName] = useState('');
  const stackup = siResult?.stackup;
  const available = siResult?.availableStackups || [];
  const res = siResult?.results || {};
  const tdr = siResult?.tdr;
  const sParams = siResult?.sParams;
  const eye = siResult?.eye;
  const routedNets = pcbPhysics?.routedNets || [];

  const tdrRef = useRef(null);
  const eyeRef = useRef(null);
  const tdrSize = useElementSize(tdrRef, { width: 760, height: 220 });
  const eyeSize = useElementSize(eyeRef, { width: 760, height: 220 });

  const applyRecommendedWidth = () => {
    if (!res.recommendedWidthMm) return;
    const next = { ...siConfig, traceWidthMm: res.recommendedWidthMm };
    onSiConfigChange(next);
    onReSolveSi(next);
  };

  const applyRoutedNet = (netName) => {
    const picked = routedNets.find((n) => n.net === netName);
    if (!picked) return;
    const isDiff = Boolean(picked.isDiffCandidate);
    const next = {
      ...siConfig,
      mode: isDiff ? 'DIFF_MICROSTRIP' : 'MICROSTRIP',
      traceWidthMm: picked.avgWidthMm,
      traceLenMm: Math.max(8, picked.lengthMm),
      viaTransitions: picked.viaTransitions || 0,
      stubMm: picked.viaTransitions > 0 ? 0.65 : 0.0,
      targetZOhm: isDiff ? 90 : 50,
    };
    onSiConfigChange(next);
    onReSolveSi(next);
  };

  const canvasPane = (
    <div className="es-gallery-wrap" style={{ display: 'grid', gridTemplateRows: '1fr 1fr', gap: 14 }}>
      <div className="es-gallery-card">
        <div className="es-panel-header" style={{ height: 'auto', minHeight: 38, padding: '6px 14px', flexWrap: 'wrap', gap: 8 }}>
          <div className="es-panel-title" style={{ flexWrap: 'wrap', overflow: 'visible', whiteSpace: 'normal', gap: 6 }}>
            <Stack size={13} color="var(--accent)" />
            <span>
              {upperTab === 'TDR'
                ? 'TDR 连续性 Z(t)'
                : upperTab === 'SPARAM'
                ? 'S参数 S21/S11'
                : upperTab === 'XTALK'
                ? 'PCB 几何串扰'
                : upperTab === 'IBIS'
                ? 'IBIS 通道与 CTLE/DFE'
                : '2D 电磁场截面'}
            </span>
            <div className="es-toolbar-inline" style={{ flexWrap: 'wrap', gap: 4 }}>
              <button type="button" className={`es-chip ${upperTab === 'TDR' ? 'active' : ''}`} onClick={() => setUpperTab('TDR')}>
                TDR Z(t)
              </button>
              <button type="button" className={`es-chip ${upperTab === 'SPARAM' ? 'active' : ''}`} onClick={() => setUpperTab('SPARAM')}>
                S参数 (S11/S21)
              </button>
              <button type="button" className={`es-chip ${upperTab === 'XTALK' ? 'active' : ''}`} onClick={() => setUpperTab('XTALK')}>
                几何串扰
              </button>
              <button type="button" className={`es-chip ${upperTab === 'EM2D' ? 'active' : ''}`} onClick={() => setUpperTab('EM2D')}>
                2D 电磁场
              </button>
              <button
                type="button"
                className={`es-chip ${upperTab === 'IBIS' ? 'active' : ''}`}
                onClick={() => {
                  setUpperTab('IBIS');
                  if (!ibisResult && onRunIbisSim) {
                    onRunIbisSim({ ibisPreset, ctleBoostDb: ctleDb, dfeTap1, traceLenMm: ibisLenMm, ibisText: ibisFileText, filename: ibisFileName });
                  }
                }}
              >
                IBIS/均衡
              </button>
            </div>
            <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10.5, whiteSpace: 'nowrap' }}>
              实测={res.zActualOhm}Ω | 目标={res.zTargetOhm}Ω | 偏差={res.mismatchPct}%
              {sParams?.stubResonanceGhz > 0 ? ` | Stub=${sParams.stubResonanceGhz}GHz` : ''}
            </span>
          </div>
          {res.mismatchPct > 3.0 && (
            <button type="button" className="es-tbtn es-tbtn-outline" onClick={applyRecommendedWidth}>
              <MagicWand size={11} /> 匹配线宽 ({res.recommendedWidthMm} mm)
            </button>
          )}
        </div>
        <div ref={tdrRef} style={{ flex: 1, minHeight: 0, background: upperTab === 'XTALK' ? 'var(--bg-surface)' : 'var(--scope-bg)', overflow: upperTab === 'XTALK' ? 'auto' : 'hidden' }}>
          {upperTab === 'TDR' ? (
            <TdrChart tdr={tdr} zTarget={res.zTargetOhm || 90} W={tdrSize.width} H={tdrSize.height} />
          ) : upperTab === 'SPARAM' ? (
            <SParamChart sParams={sParams} W={tdrSize.width} H={tdrSize.height} />
          ) : upperTab === 'XTALK' ? (
            <CrosstalkTable crosstalk={crosstalk} />
          ) : upperTab === 'IBIS' ? (
            <IbisEqualizerView
              ibisResult={ibisResult}
              ibisPreset={ibisPreset}
              setIbisPreset={setIbisPreset}
              ctleDb={ctleDb}
              setCtleDb={setCtleDb}
              dfeTap1={dfeTap1}
              setDfeTap1={setDfeTap1}
              ibisLenMm={ibisLenMm}
              setIbisLenMm={setIbisLenMm}
              ibisFileName={ibisFileName}
              onUploadIbis={(txt, fname) => {
                setIbisFileText(txt);
                setIbisFileName(fname);
                if (onRunIbisSim) onRunIbisSim({ ibisPreset, ctleBoostDb: ctleDb, dfeTap1, traceLenMm: ibisLenMm, ibisText: txt, filename: fname });
              }}
              onRun={() => onRunIbisSim && onRunIbisSim({ ibisPreset, ctleBoostDb: ctleDb, dfeTap1, traceLenMm: ibisLenMm, ibisText: ibisFileText, filename: ibisFileName })}
              simRunning={simRunning}
              W={tdrSize.width}
              H={tdrSize.height}
            />
          ) : (
            <EmField2dView emField2d={emField2d} W={tdrSize.width} H={tdrSize.height} />
          )}
        </div>
      </div>

      <div className="es-gallery-card">
        <div className="es-panel-header" style={{ height: 40, minHeight: 40, padding: '0 16px' }}>
          <div className="es-panel-title">
            <Eye size={13} color="var(--pass)" />
            <span>PRBS-7 高速接收端眼图 ({siConfig.dataRateMbps} Mbps)</span>
          </div>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--pass)' }}>
            眼高={res.eyeHeightV}V ({res.eyeHeightPct}%) | 眼宽={res.eyeWidthPs}ps / {res.uiPs}ps | 插损=-{res.insertionLossDb}dB
          </div>
        </div>
        <div ref={eyeRef} style={{ flex: 1, minHeight: 0, background: 'var(--scope-bg)', overflow: 'hidden' }}>
          <EyeChart eye={eye} W={eyeSize.width} H={eyeSize.height} />
        </div>
      </div>
    </div>
  );

  const inspectorPane = (
    <div>
      {routedNets.length > 0 && (
        <>
          <div className="es-section-head">PCB 实测网络快速导入</div>
          <div className="es-prop-group" style={{ marginBottom: 10 }}>
            <select
              className="es-select"
              style={{ width: '100%' }}
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) applyRoutedNet(e.target.value);
              }}
            >
              <option value="">选择实板走线网络自动填入 W / L / 过孔...</option>
              {routedNets.map((rn) => (
                <option key={rn.net} value={rn.net}>
                  {rn.net} ({rn.avgWidthMm}mm / {rn.lengthMm}mm / {rn.viaTransitions}过孔)
                </option>
              ))}
            </select>
          </div>
        </>
      )}

      <div className="es-section-head">嘉立创官方阻抗层压结构</div>
      <div className="es-prop-group" style={{ marginBottom: 10 }}>
        <div style={{ marginBottom: 7 }}>
          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 3 }}>层压板编码 (2L/4L/6L/8L/12L)</div>
          <select
            className="es-select"
            style={{ width: '100%' }}
            value={siConfig.stackupId}
            onChange={(e) => onSiConfigChange({ ...siConfig, stackupId: e.target.value })}
          >
            {available.map((st) => (
              <option key={st.id} value={st.id}>
                {st.name}
              </option>
            ))}
          </select>
        </div>

        <div style={{ marginBottom: 2 }}>
          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 3 }}>传输线模型</div>
          <select
            className="es-select"
            style={{ width: '100%' }}
            value={siConfig.mode}
            onChange={(e) => {
              const nextMode = e.target.value;
              onSiConfigChange({
                ...siConfig,
                mode: nextMode,
                targetZOhm: nextMode.includes('DIFF') ? 90 : 50,
              });
            }}
          >
            <option value="DIFF_MICROSTRIP">外层边缘耦合差分微带线 (90Ω / 100Ω)</option>
            <option value="MICROSTRIP">外层单端微带线 (50Ω)</option>
            <option value="STRIPLINE">内层对称带状线 (50Ω)</option>
          </select>
        </div>
      </div>

      <table className="es-prop-table">
        <tbody>
          <tr>
            <td className="es-prop-key">走线宽度 W (mm)</td>
            <td className="es-prop-val">
              <input
                type="number"
                step="0.01"
                className="es-prop-input"
                value={siConfig.traceWidthMm}
                onChange={(e) => onSiConfigChange({ ...siConfig, traceWidthMm: Number(e.target.value) })}
              />
            </td>
          </tr>
          {siConfig.mode.includes('DIFF') && (
            <tr>
              <td className="es-prop-key">差分线距 S (mm)</td>
              <td className="es-prop-val">
                <input
                  type="number"
                  step="0.01"
                  className="es-prop-input"
                  value={siConfig.traceGapMm}
                  onChange={(e) => onSiConfigChange({ ...siConfig, traceGapMm: Number(e.target.value) })}
                />
              </td>
            </tr>
          )}
          <tr>
            <td className="es-prop-key">目标阻抗 (Ω)</td>
            <td className="es-prop-val">
              <input
                type="number"
                step="5"
                className="es-prop-input"
                value={siConfig.targetZOhm}
                onChange={(e) => onSiConfigChange({ ...siConfig, targetZOhm: Number(e.target.value) })}
              />
            </td>
          </tr>
          <tr>
            <td className="es-prop-key">走线长度 L (mm)</td>
            <td className="es-prop-val">
              <input
                type="number"
                step="2"
                className="es-prop-input"
                value={siConfig.traceLenMm}
                onChange={(e) => onSiConfigChange({ ...siConfig, traceLenMm: Number(e.target.value) })}
              />
            </td>
          </tr>
          <tr>
            <td className="es-prop-key">换层过孔数</td>
            <td className="es-prop-val">
              <input
                type="number"
                min="0"
                step="1"
                className="es-prop-input"
                value={siConfig.viaTransitions ?? 0}
                onChange={(e) => onSiConfigChange({ ...siConfig, viaTransitions: Number(e.target.value) })}
              />
            </td>
          </tr>
          <tr>
            <td className="es-prop-key">过孔残桩 Stub (mm)</td>
            <td className="es-prop-val">
              <input
                type="number"
                min="0"
                step="0.1"
                className="es-prop-input"
                value={siConfig.stubMm ?? 0}
                onChange={(e) => onSiConfigChange({ ...siConfig, stubMm: Number(e.target.value) })}
              />
            </td>
          </tr>
          <tr>
            <td className="es-prop-key">信号速率 (Mbps)</td>
            <td className="es-prop-val">
              <input
                type="number"
                step="20"
                className="es-prop-input"
                value={siConfig.dataRateMbps}
                onChange={(e) => onSiConfigChange({ ...siConfig, dataRateMbps: Number(e.target.value) })}
              />
            </td>
          </tr>
          <tr>
            <td className="es-prop-key">寄生电容 (pF)</td>
            <td className="es-prop-val">
              <input
                type="number"
                step="0.2"
                className="es-prop-input"
                value={siConfig.cParasiticPf}
                onChange={(e) => onSiConfigChange({ ...siConfig, cParasiticPf: Number(e.target.value) })}
              />
            </td>
          </tr>
        </tbody>
      </table>

      <button
        type="button"
        className="es-tbtn es-tbtn-primary"
        style={{ width: '100%', justifyContent: 'center', marginBottom: 8 }}
        disabled={simRunning}
        onClick={() => onReSolveSi(siConfig)}
      >
        <Play size={11} weight="fill" /> 重算阻抗、S参数与眼图
      </button>

      {onImportTouchstone && (
        <label
          className="es-tbtn es-tbtn-outline"
          style={{ width: '100%', justifyContent: 'center', marginBottom: 14, cursor: 'pointer' }}
          title="导入实测 VNA 或连接器/过孔 Touchstone (.s2p / .s4p) S 参数"
        >
          {customSParamsName ? `已载入: ${customSParamsName}` : '导入实测 .s2p / .s4p 模型'}
          <input
            type="file"
            accept=".s2p,.s4p,.snp"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImportTouchstone(f);
              e.target.value = '';
            }}
          />
        </label>
      )}

      {stackup && (
        <div>
          <div className="es-section-head">层压截面 ({stackup.prepregCode}, εr={stackup.er})</div>
          <div style={{ border: '1px solid var(--border)', borderRadius: 3, overflow: 'hidden', marginBottom: 10, maxHeight: 210, overflowY: 'auto' }}>
            {(stackup.stack || []).map((ly, idx) => {
              const isCu = ly.role.includes('CU');
              return (
                <div
                  key={idx}
                  className="mono"
                  style={{
                    padding: isCu ? '3.5px 8px' : '5px 8px',
                    background: isCu
                      ? 'rgba(217, 119, 6, 0.14)'
                      : ly.role === 'PREPREG'
                      ? 'rgba(21, 128, 61, 0.08)'
                      : 'var(--bg-subtle)',
                    borderBottom: '1px solid var(--border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 10,
                    color: isCu ? 'var(--warn)' : 'var(--text-secondary)',
                    fontWeight: isCu ? 600 : 400,
                  }}
                >
                  <span>{ly.name}</span>
                  <span>{ly.thicknessMm} mm</span>
                </div>
              );
            })}
          </div>

          <table className="es-prop-table mono">
            <tbody>
              <tr>
                <td className="es-prop-key">单端特性阻抗 Z0</td>
                <td style={{ textAlign: 'right', fontWeight: 600 }}>{res.z0SingleOhm} Ω</td>
              </tr>
              <tr>
                <td className="es-prop-key">差分特性阻抗 Zdiff</td>
                <td style={{ textAlign: 'right', fontWeight: 600 }}>{res.zDiffOhm} Ω</td>
              </tr>
              <tr>
                <td className="es-prop-key">传播延时 Tpd</td>
                <td style={{ textAlign: 'right', fontWeight: 600 }}>{res.delayPsPerMm} ps/mm</td>
              </tr>
              <tr>
                <td className="es-prop-key">近端串扰 NEXT</td>
                <td style={{ textAlign: 'right', fontWeight: 600 }}>{res.nextCrosstalkDb} dB</td>
              </tr>
              <tr>
                <td className="es-prop-key">签核结论</td>
                <td style={{ textAlign: 'right' }}>
                  <span className={`es-badge ${res.status}`}>{res.status}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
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

function TdrChart({ tdr, zTarget, W, H }) {
  if (!tdr?.timePs?.length) return null;
  const PAD = { l: 52, r: 20, t: 16, b: 24 };
  const pw = Math.max(80, W - PAD.l - PAD.r);
  const ph = Math.max(60, H - PAD.t - PAD.b);
  const xs = tdr.timePs;
  const ys = tdr.zOhm;
  const xMax = xs[xs.length - 1] || 500;
  const yMin = Math.min(20, ...ys, zTarget * 0.65);
  const yMax = Math.max(130, ...ys, zTarget * 1.35);

  const toX = (x) => PAD.l + (x / xMax) * pw;
  const toY = (y) => PAD.t + (1 - (y - yMin) / (yMax - yMin)) * ph;
  const d = ys.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(xs[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
  const yRef = toY(zTarget);

  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', width: '100%', height: '100%' }}>
      {[0, 0.25, 0.5, 0.75, 1].map((f, i) => (
        <line key={`tg-${i}`} x1={PAD.l} y1={PAD.t + f * ph} x2={W - PAD.r} y2={PAD.t + f * ph} stroke="var(--scope-grid)" />
      ))}
      <rect
        x={PAD.l}
        y={toY(zTarget * 1.1)}
        width={pw}
        height={Math.abs(toY(zTarget * 0.9) - toY(zTarget * 1.1))}
        fill="rgba(21, 128, 61, 0.08)"
      />
      <line x1={PAD.l} y1={yRef} x2={W - PAD.r} y2={yRef} stroke="var(--pass)" strokeDasharray="5 4" strokeWidth="1.1" />
      <text x={W - PAD.r - 6} y={yRef - 5} textAnchor="end" fill="var(--pass)" fontSize="10" fontFamily="Consolas">
        目标 {zTarget}Ω (±10% 容差带)
      </text>
      {[yMin, (yMin + yMax) * 0.5, yMax].map((yv, idx) => (
        <text key={idx} x={PAD.l - 6} y={toY(yv) + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="10" fontFamily="Consolas">
          {yv.toFixed(0)}Ω
        </text>
      ))}
      <path d={d} fill="none" stroke="var(--ch2)" strokeWidth="2.0" />
    </svg>
  );
}

function CrosstalkTable({ crosstalk }) {
  const pairs = crosstalk?.pairs || [];
  return (
    <div style={{ padding: '8px 12px', height: '100%', overflowY: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8, flexWrap: 'wrap' }}>
        <div className="mono" style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-primary)' }}>
          PCB 真实几何耦合串扰矩阵 (NEXT/FEXT) | {crosstalk?.stackupId || '--'} (H={crosstalk?.hDielectricMm || '--'}mm)
        </div>
        <span className={`es-badge ${crosstalk?.status || 'PASS'}`}>
          最差 NEXT={crosstalk?.worstNextMv ?? 0}mV ({crosstalk?.worstNextDb ?? -80}dB)
        </span>
      </div>
      {crosstalk?.recommendation && (
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 8 }}>{crosstalk.recommendation}</div>
      )}
      {pairs.length > 0 ? (
        <table className="es-table" style={{ fontSize: 10.5 }}>
          <thead>
            <tr>
              <th>攻击网络</th>
              <th>受扰网络</th>
              <th className="num">层</th>
              <th className="num">线距</th>
              <th className="num">耦合长</th>
              <th className="num">NEXT</th>
              <th className="num">FEXT</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {pairs.map((pr, idx) => (
              <tr key={idx}>
                <td className="mono" style={{ fontWeight: 600 }}>{pr.aggressorNet}</td>
                <td className="mono" style={{ fontWeight: 600 }}>{pr.victimNet}</td>
                <td className="mono num">L{pr.layer}</td>
                <td className="mono num">{pr.gapMm} mm</td>
                <td className="mono num">{pr.coupledLenMm} mm</td>
                <td className="mono num">{pr.nextMv} mV ({pr.nextDb} dB)</td>
                <td className="mono num">{pr.fextMv} mV</td>
                <td><span className={`es-badge ${pr.status}`}>{pr.status}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', padding: '12px 0' }}>
          同层邻近网络间距均高于耦合阈值，未检出显著平行串扰对。
        </div>
      )}
    </div>
  );
}

function EmField2dView({ emField2d, W, H }) {
  const cvsRef = useRef(null);
  const grid = emField2d?.eFieldGrid || [];

  useEffect(() => {
    const cvs = cvsRef.current;
    if (!cvs || !grid.length) return;
    const ny = grid.length;
    const nx = grid[0].length || 1;
    const cw = Math.max(240, Math.min(540, Math.round(W - 220)));
    const ch = Math.max(120, Math.min(200, Math.round(H - 28)));
    cvs.width = cw;
    cvs.height = ch;
    const ctx = cvs.getContext('2d');
    const img = ctx.createImageData(cw, ch);

    for (let py = 0; py < ch; py++) {
      const gy = Math.min(ny - 1, Math.floor((py / Math.max(1, ch - 1)) * (ny - 1)));
      for (let px = 0; px < cw; px++) {
        const gx = Math.min(nx - 1, Math.floor((px / Math.max(1, cw - 1)) * (nx - 1)));
        const u = Math.min(1, Math.max(0, grid[gy][gx] || 0));
        // Dark indigo -> teal -> amber -> white electric field intensity colormap
        let r, g, b;
        if (u < 0.35) {
          const k = u / 0.35;
          r = Math.round(12 + k * 14);
          g = Math.round(18 + k * 95);
          b = Math.round(48 + k * 120);
        } else if (u < 0.72) {
          const k = (u - 0.35) / 0.37;
          r = Math.round(26 + k * 212);
          g = Math.round(113 + k * 45);
          b = Math.round(168 - k * 130);
        } else {
          const k = (u - 0.72) / 0.28;
          r = Math.round(238 + k * 17);
          g = Math.round(158 + k * 90);
          b = Math.round(38 + k * 195);
        }
        const i4 = (py * cw + px) * 4;
        img.data[i4] = r;
        img.data[i4 + 1] = g;
        img.data[i4 + 2] = b;
        img.data[i4 + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Draw FR4 substrate top interface line & copper trace conductor(s)
    const subY = Math.round((1 - (emField2d.hSubNorm || 0.24)) * ch);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.75)';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(0, subY);
    ctx.lineTo(cw, subY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#eab308';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    (emField2d.traceRectsNorm || []).forEach((tr) => {
      const rx = Math.round(tr.x0Norm * cw);
      const rw = Math.max(4, Math.round((tr.x1Norm - tr.x0Norm) * cw));
      const ryTop = Math.round((1 - tr.y1Norm) * ch);
      const rh = Math.max(4, Math.round((tr.y1Norm - tr.y0Norm) * ch));
      ctx.fillRect(rx, ryTop, rw, rh);
      ctx.strokeRect(rx, ryTop, rw, rh);
    });
  }, [emField2d, grid, W, H]);

  if (!emField2d || !grid.length) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--scope-axis)', fontSize: 12 }}>
        暂无 2D Laplace 截面电磁场数据
      </div>
    );
  }
  const isDiff = String(emField2d.mode || '').toUpperCase().includes('DIFF');

  return (
    <div style={{ display: 'flex', height: '100%', padding: '8px 12px', gap: 12, alignItems: 'center', overflow: 'hidden' }}>
      <canvas ref={cvsRef} style={{ borderRadius: 3, border: '1px solid var(--border-strong)', flexShrink: 0 }} />
      <div className="mono" style={{ flex: 1, fontSize: 10.5, color: 'var(--scope-fg)', lineHeight: 1.55, overflowY: 'auto' }}>
        <div style={{ fontWeight: 700, color: 'var(--pass)', marginBottom: 4 }}>
          {emField2d.solver} ({emField2d.stackupId}, {emField2d.elapsedMs}ms)
        </div>
        <div>{isDiff ? `差分阻抗 Zdiff_2D: ${emField2d.zDiffFieldOhm} Ω` : `特性阻抗 Z0_2D: ${emField2d.z0FieldOhm} Ω`}</div>
        {isDiff && (
          <div>奇/偶模: Zodd={emField2d.zOddOhm} Ω / Zeven={emField2d.zEvenOhm} Ω</div>
        )}
        <div>单位电容 C: {emField2d.cPfPerM} pF/m</div>
        <div>单位电感 L: {emField2d.lNhPerM} nH/m</div>
        <div>有效介电常数 ε_eff: {emField2d.erEff}</div>
        {isDiff && (
          <div>容性/感性耦合: Kc={emField2d.kcPct}% | Kl={emField2d.klPct}%</div>
        )}
      </div>
    </div>
  );
}

function SParamChart({ sParams, W, H }) {
  const freqs = sParams?.freqGhz || [];
  if (!freqs.length) return null;
  const PAD = { l: 52, r: 20, t: 16, b: 24 };
  const pw = Math.max(80, W - PAD.l - PAD.r);
  const ph = Math.max(60, H - PAD.t - PAD.b);
  const fMax = freqs[freqs.length - 1] || 10.0;
  const dbMin = -42;
  const dbMax = 2;

  const toX = (f) => PAD.l + (f / fMax) * pw;
  const toY = (db) => PAD.t + (1 - (Math.min(dbMax, Math.max(dbMin, db)) - dbMin) / (dbMax - dbMin)) * ph;

  const d21 = (sParams.s21Db || []).map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(freqs[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
  const d11 = (sParams.s11Db || []).map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(freqs[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
  const stubF = sParams.stubResonanceGhz || 0;

  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', width: '100%', height: '100%' }}>
      {[0, -10, -20, -30, -40].map((db) => (
        <g key={db}>
          <line x1={PAD.l} y1={toY(db)} x2={W - PAD.r} y2={toY(db)} stroke="var(--scope-grid)" />
          <text x={PAD.l - 6} y={toY(db) + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="9.5" fontFamily="Consolas">
            {db}dB
          </text>
        </g>
      ))}
      {[1, 2.5, 5, 7.5, 10].map((fg) => (
        <g key={fg}>
          <line x1={toX(fg)} y1={PAD.t} x2={toX(fg)} y2={H - PAD.b} stroke="var(--scope-grid)" />
          <text x={toX(fg)} y={H - 6} textAnchor="middle" fill="var(--scope-axis)" fontSize="9.5" fontFamily="Consolas">
            {fg}GHz
          </text>
        </g>
      ))}
      <line x1={PAD.l} y1={toY(-3)} x2={W - PAD.r} y2={toY(-3)} stroke="var(--pass)" strokeWidth="0.9" strokeDasharray="4 3" />
      <path d={d21} fill="none" stroke="var(--ch2)" strokeWidth="2.0" />
      <path d={d11} fill="none" stroke="var(--ch1)" strokeWidth="1.5" strokeDasharray="5 3" />
      {stubF > 0 && stubF <= fMax && (
        <g>
          <line x1={toX(stubF)} y1={PAD.t} x2={toX(stubF)} y2={H - PAD.b} stroke="var(--crit)" strokeWidth="1.1" strokeDasharray="3 2" />
          <text x={toX(stubF) + 4} y={PAD.t + 12} fill="var(--crit)" fontSize="9.5" fontFamily="Consolas" fontWeight="bold">
            Stub {stubF}GHz
          </text>
        </g>
      )}
      <text x={W - PAD.r - 6} y={PAD.t + 12} textAnchor="end" fill="var(--ch2)" fontSize="9.5" fontFamily="Consolas" fontWeight="bold">
        S21(实线) / S11(虚线)
      </text>
    </svg>
  );
}

function EyeChart({ eye, W, H }) {
  if (!eye?.traces?.length) return null;
  const PAD = { l: 52, r: 20, t: 16, b: 22 };
  const pw = Math.max(80, W - PAD.l - PAD.r);
  const ph = Math.max(60, H - PAD.t - PAD.b);
  const xs = eye.timePs;
  const xMax = xs[xs.length - 1] || 1000;
  const vSwing = eye.vSwing || 0.8;
  const yMin = -0.22 * vSwing;
  const yMax = 1.22 * vSwing;

  const toX = (x) => PAD.l + (x / xMax) * pw;
  const toY = (y) => PAD.t + (1 - (y - yMin) / (yMax - yMin)) * ph;

  const cx = PAD.l + pw * 0.5;
  const cy = toY(vSwing * 0.5);
  const mw = pw * 0.16;
  const mh = ph * 0.22;
  const maskPts = `${cx - mw},${cy} ${cx - mw * 0.55},${cy - mh} ${cx + mw * 0.55},${cy - mh} ${cx + mw},${cy} ${cx + mw * 0.55},${cy + mh} ${cx - mw * 0.55},${cy + mh}`;

  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', width: '100%', height: '100%' }}>
      {[0, 0.5 * vSwing, vSwing].map((yv, idx) => (
        <g key={idx}>
          <line x1={PAD.l} y1={toY(yv)} x2={W - PAD.r} y2={toY(yv)} stroke="var(--scope-grid)" />
          <text x={PAD.l - 6} y={toY(yv) + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="10" fontFamily="Consolas">
            {yv.toFixed(2)}V
          </text>
        </g>
      ))}
      <polygon points={maskPts} fill="rgba(185, 28, 28, 0.10)" stroke="var(--crit)" strokeWidth="1.1" strokeDasharray="3 2" />
      {eye.traces.map((seg, idx) => {
        const d = seg.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(xs[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
        return <path key={idx} d={d} fill="none" stroke="var(--ch3)" strokeWidth="1.25" opacity="0.48" />;
      })}
    </svg>
  );
}

function IbisEqualizerView({
  ibisResult,
  ibisPreset,
  setIbisPreset,
  ctleDb,
  setCtleDb,
  dfeTap1,
  setDfeTap1,
  ibisLenMm,
  setIbisLenMm,
  ibisFileName,
  onUploadIbis,
  onRun,
  simRunning,
}) {
  const presets = [
    { id: 'USB2_HS_480M', label: 'USB 2.0 HS (480M)', defCtle: 0, defDfe: 0 },
    { id: 'MIPI_DPHY_1G5', label: 'MIPI D-PHY (1.5G)', defCtle: 3.5, defDfe: 0.05 },
    { id: 'HDMI_TMDS_3G4', label: 'HDMI TMDS (3.4G)', defCtle: 6.0, defDfe: 0.10 },
    { id: 'PCIE_GEN3_8G_CTLE', label: 'PCIe Gen3 / SFP+ (8G)', defCtle: 9.5, defDfe: 0.18 },
  ];

  const renderMiniEye = (traces, title, col) => {
    if (!traces?.length) return null;
    const wE = 250;
    const hE = 115;
    const allV = traces.flat();
    const vMax = Math.max(0.15, ...allV, -Math.min(-0.15, ...allV)) * 1.15;
    const nPts = traces[0].length;
    const toX = (i) => 8 + (i / Math.max(1, nPts - 1)) * (wE - 16);
    const toY = (v) => 18 + (1 - (v + vMax) / (2 * vMax)) * (hE - 24);
    return (
      <div style={{ flex: 1, minWidth: 180, background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 3, padding: '4px 6px' }}>
        <div className="mono" style={{ fontSize: 10, fontWeight: 700, color: col, marginBottom: 2 }}>{title}</div>
        <svg viewBox={`0 0 ${wE} ${hE}`} style={{ width: '100%', height: 108, display: 'block' }}>
          <line x1="8" y1={toY(0)} x2={wE - 8} y2={toY(0)} stroke="var(--scope-grid)" strokeDasharray="3 3" />
          {traces.slice(0, 14).map((seg, i) => (
            <path
              key={i}
              d={seg.map((v, k) => `${k === 0 ? 'M' : 'L'}${toX(k).toFixed(1)},${toY(v).toFixed(1)}`).join(' ')}
              fill="none"
              stroke={col}
              strokeWidth="1.2"
              opacity="0.62"
            />
          ))}
        </svg>
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: '6px 10px', gap: 6, overflow: 'auto', background: 'var(--bg-canvas)' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <select
          className="es-select"
          style={{ height: 23, fontSize: 10.5, width: 175 }}
          value={ibisPreset}
          onChange={(e) => {
            const pid = e.target.value;
            setIbisPreset(pid);
            const found = presets.find((p) => p.id === pid);
            if (found) {
              setCtleDb(found.defCtle);
              setDfeTap1(found.defDfe);
            }
          }}
        >
          {presets.map((p) => (
            <option key={p.id} value={p.id}>{p.label}</option>
          ))}
        </select>
        <label className="mono" style={{ fontSize: 10, display: 'flex', alignItems: 'center', gap: 4 }}>
          CTLE:{ctleDb}dB
          <input type="range" min="0" max="12" step="0.5" value={ctleDb} onChange={(e) => setCtleDb(Number(e.target.value))} style={{ width: 64 }} />
        </label>
        <label className="mono" style={{ fontSize: 10, display: 'flex', alignItems: 'center', gap: 4 }}>
          DFE:{dfeTap1}
          <input type="range" min="0" max="0.28" step="0.02" value={dfeTap1} onChange={(e) => setDfeTap1(Number(e.target.value))} style={{ width: 58 }} />
        </label>
        <label className="mono" style={{ fontSize: 10, display: 'flex', alignItems: 'center', gap: 4 }}>
          线长:{ibisLenMm}mm
          <input type="range" min="30" max="280" step="10" value={ibisLenMm} onChange={(e) => setIbisLenMm(Number(e.target.value))} style={{ width: 58 }} />
        </label>
        <label className="es-chip" style={{ cursor: 'pointer' }} title="上传原厂 .ibs IBIS I/O 驱动模型">
          {ibisFileName ? `.ibs: ${ibisFileName.slice(0, 12)}` : '导入 .ibs 模型'}
          <input
            type="file"
            accept=".ibs,.txt"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) onUploadIbis(await f.text(), f.name);
              e.target.value = '';
            }}
          />
        </label>
        <button type="button" className="es-tbtn es-tbtn-primary" style={{ height: 22, padding: '0 8px' }} disabled={simRunning} onClick={onRun}>
          <Play size={10} weight="fill" /> 运行 IBIS+均衡
        </button>
      </div>

      {ibisResult ? (
        <>
          <div className="mono" style={{ fontSize: 10.5, color: ibisResult.status === 'PASS' ? 'var(--pass)' : 'var(--warn)', fontWeight: 600 }}>
            {ibisResult.summary} | Rdrv={ibisResult.ibisModel?.rDrvOhm}Ω Ccomp={ibisResult.ibisModel?.cCompPf}pF
          </div>
          <div style={{ display: 'flex', gap: 8, flex: 1, minHeight: 0 }}>
            {renderMiniEye(ibisResult.eyeTracesRaw, `均衡前原始眼图 (眼高 ${ibisResult.rawEyeHeightPct}% | 眼宽 ${ibisResult.rawEyeWidthPs}ps)`, 'var(--crit)')}
            {renderMiniEye(ibisResult.eyeTracesEq, `CTLE+DFE 均衡后 (眼高 ${ibisResult.eqEyeHeightPct}% | 眼宽 ${ibisResult.eqEyeWidthPs}ps)`, 'var(--pass)')}
          </div>
        </>
      ) : (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', fontSize: 11.5 }}>
          选择高速接口 IBIS 模型或导入 .ibs 文件后点击「运行 IBIS+均衡」
        </div>
      )}
    </div>
  );
}
