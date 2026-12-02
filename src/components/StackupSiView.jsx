import React, { useRef } from 'react';
import { Eye, MagicWand, Play, Stack } from '@phosphor-icons/react';
import { useElementSize } from '../hooks/useElementSize.js';

export default function StackupSiView({
  siResult,
  siConfig,
  onSiConfigChange,
  onReSolveSi,
  simRunning,
}) {
  const stackup = siResult?.stackup;
  const available = siResult?.availableStackups || [];
  const res = siResult?.results || {};
  const tdr = siResult?.tdr;
  const eye = siResult?.eye;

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

  return (
    <div className="es-workspace-grid">
      {/* Left: TDR Reflection Profile + Multi-UI High-Speed Eye Diagram */}
      <div style={{ display: 'grid', gridTemplateRows: '1fr 1fr', minHeight: 0 }}>
        {/* Upper: TDR Impedance Profile */}
        <div className="es-panel" style={{ borderBottom: '1px solid var(--border)' }}>
          <div className="es-panel-header">
            <div className="es-panel-title">
              <Stack size={14} color="var(--accent)" />
              <span>TDR 时域反射阻抗连续性剖析 Z(t)</span>
              <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
                实测={res.zActualOhm}Ω | 目标={res.zTargetOhm}Ω | 偏差={res.mismatchPct}% | Γ={res.reflectionGamma}
              </span>
            </div>
            {res.mismatchPct > 3.0 && (
              <button type="button" className="es-btn es-btn-emerald" style={{ height: 22, padding: '0 8px', fontSize: 10.5 }} onClick={applyRecommendedWidth}>
                <MagicWand size={12} /> 匹配最佳线宽 ({res.recommendedWidthMm} mm)
              </button>
            )}
          </div>
          <div ref={tdrRef} style={{ flex: 1, minHeight: 0, background: 'var(--scope-bg)', overflow: 'hidden' }}>
            <TdrChart tdr={tdr} zTarget={res.zTargetOhm || 90} W={tdrSize.width} H={tdrSize.height} />
          </div>
        </div>

        {/* Lower: Multi-UI PRBS-7 High-Speed Eye Diagram */}
        <div className="es-panel">
          <div className="es-panel-header">
            <div className="es-panel-title">
              <Eye size={14} color="var(--pass)" />
              <span>高速数字链路 PRBS-7 接收端眼图 ({siConfig.dataRateMbps} Mbps)</span>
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

      {/* Right: Official JLC Lamination Stackup Selector & Geometry Controls */}
      <div className="es-scroll-pane">
        <div className="es-section-head">嘉立创官方阻抗层压结构</div>
        <div className="es-prop-group" style={{ marginBottom: 12 }}>
          <div style={{ marginBottom: 7 }}>
            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 3 }}>层压板编码 (JLC Stackup)</div>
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

          <div style={{ marginBottom: 8 }}>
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
              <option value="DIFF_MICROSTRIP">外层边缘耦合差分微带线 (目标 90Ω / 100Ω)</option>
              <option value="MICROSTRIP">外层单端微带线 (目标 50Ω)</option>
              <option value="STRIPLINE">内层对称带状线 (目标 50Ω)</option>
            </select>
          </div>

          <div className="es-param-row">
            <span>走线宽度 W (mm)</span>
            <input
              type="number"
              step="0.01"
              className="es-input"
              style={{ width: 88, textAlign: 'right' }}
              value={siConfig.traceWidthMm}
              onChange={(e) => onSiConfigChange({ ...siConfig, traceWidthMm: Number(e.target.value) })}
            />
          </div>

          {siConfig.mode.includes('DIFF') && (
            <div className="es-param-row">
              <span>差分线距 S (mm)</span>
              <input
                type="number"
                step="0.01"
                className="es-input"
                style={{ width: 88, textAlign: 'right' }}
                value={siConfig.traceGapMm}
                onChange={(e) => onSiConfigChange({ ...siConfig, traceGapMm: Number(e.target.value) })}
              />
            </div>
          )}

          <div className="es-param-row">
            <span>目标阻抗 Z_target (Ω)</span>
            <input
              type="number"
              step="5"
              className="es-input"
              style={{ width: 88, textAlign: 'right' }}
              value={siConfig.targetZOhm}
              onChange={(e) => onSiConfigChange({ ...siConfig, targetZOhm: Number(e.target.value) })}
            />
          </div>

          <div className="es-param-row">
            <span>走线长度 L (mm)</span>
            <input
              type="number"
              step="2"
              className="es-input"
              style={{ width: 88, textAlign: 'right' }}
              value={siConfig.traceLenMm}
              onChange={(e) => onSiConfigChange({ ...siConfig, traceLenMm: Number(e.target.value) })}
            />
          </div>

          <div className="es-param-row">
            <span>信号速率 (Mbps)</span>
            <input
              type="number"
              step="20"
              className="es-input"
              style={{ width: 88, textAlign: 'right' }}
              value={siConfig.dataRateMbps}
              onChange={(e) => onSiConfigChange({ ...siConfig, dataRateMbps: Number(e.target.value) })}
            />
          </div>

          <div className="es-param-row">
            <span>TVS / 焊盘寄生电容 (pF)</span>
            <input
              type="number"
              step="0.2"
              className="es-input"
              style={{ width: 88, textAlign: 'right' }}
              value={siConfig.cParasiticPf}
              onChange={(e) => onSiConfigChange({ ...siConfig, cParasiticPf: Number(e.target.value) })}
            />
          </div>

          <button
            type="button"
            className="es-btn es-btn-primary"
            style={{ width: '100%', justifyContent: 'center', marginTop: 8 }}
            disabled={simRunning}
            onClick={() => onReSolveSi(siConfig)}
          >
            <Play size={11} weight="fill" /> 重算阻抗、TDR 与眼图
          </button>
        </div>

        {/* Authentic Polar SI9000 Cross-Section Stackup Diagram */}
        {stackup && (
          <div>
            <div className="es-section-head">
              <span>层压横截面示意 ({stackup.prepregCode}, εr={stackup.er})</span>
            </div>
            <div
              style={{
                borderRadius: 4,
                border: '1px solid var(--border)',
                overflow: 'hidden',
                marginBottom: 10,
              }}
            >
              {(stackup.stack || []).map((ly, idx) => {
                const isCu = ly.role.includes('CU');
                return (
                  <div
                    key={idx}
                    className="mono"
                    style={{
                      padding: isCu ? '4px 9px' : '7px 9px',
                      background: isCu
                        ? 'rgba(217, 119, 6, 0.16)'
                        : ly.role === 'PREPREG'
                        ? 'rgba(22, 163, 74, 0.10)'
                        : 'var(--bg-elevated)',
                      borderBottom: '1px solid var(--border)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 10.5,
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

            <div className="es-prop-group mono" style={{ fontSize: 11, lineHeight: 1.7 }}>
              <div className="es-param-row">
                <span>单端特性阻抗 Z0</span>
                <strong style={{ color: 'var(--text-primary)' }}>{res.z0SingleOhm} Ω</strong>
              </div>
              <div className="es-param-row">
                <span>差分特性阻抗 Zdiff</span>
                <strong style={{ color: 'var(--text-primary)' }}>{res.zDiffOhm} Ω</strong>
              </div>
              <div className="es-param-row">
                <span>传播延时 Tpd</span>
                <strong style={{ color: 'var(--text-primary)' }}>{res.delayPsPerMm} ps/mm ({res.flightTimePs} ps)</strong>
              </div>
              <div className="es-param-row">
                <span>近端串扰 NEXT</span>
                <strong style={{ color: 'var(--text-primary)' }}>{res.nextCrosstalkDb} dB</strong>
              </div>
              <div className="es-param-row">
                <span>签核结论</span>
                <span className={`es-badge ${res.status}`}>{res.status}</span>
              </div>
            </div>
          </div>
        )}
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
        fill="rgba(34, 197, 94, 0.09)"
      />
      <line x1={PAD.l} y1={yRef} x2={W - PAD.r} y2={yRef} stroke="#22c55e" strokeDasharray="5 4" strokeWidth="1.1" />
      <text x={W - PAD.r - 6} y={yRef - 5} textAnchor="end" fill="#4ade80" fontSize="10" fontFamily="Consolas">
        目标 {zTarget}Ω (±10% 容差带)
      </text>
      {[yMin, (yMin + yMax) * 0.5, yMax].map((yv, idx) => (
        <text key={idx} x={PAD.l - 6} y={toY(yv) + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="10" fontFamily="Consolas">
          {yv.toFixed(0)}Ω
        </text>
      ))}
      <path d={d} fill="none" stroke="#38bdf8" strokeWidth="2.1" />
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
      <polygon points={maskPts} fill="rgba(239, 68, 68, 0.14)" stroke="#ef4444" strokeWidth="1.2" strokeDasharray="3 2" />
      {eye.traces.map((seg, idx) => {
        const d = seg.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(xs[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
        return <path key={idx} d={d} fill="none" stroke="#34d399" strokeWidth="1.35" opacity="0.42" />;
      })}
    </svg>
  );
}
