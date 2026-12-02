import React from 'react';
import { Eye, MagicWand, Play, Stack } from '@phosphor-icons/react';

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
        <div className="es-panel">
          <div className="es-panel-header">
            <div className="es-panel-title">
              <Stack size={15} color="#38bdf8" />
              <span>TDR 时域反射阻抗连续性剖析 Z(t)</span>
              <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                实测={res.zActualOhm}Ω | 目标={res.zTargetOhm}Ω | 偏差={res.mismatchPct}% | 反射系数 Γ={res.reflectionGamma}
              </span>
            </div>
            {res.mismatchPct > 3.0 && (
              <button type="button" className="es-btn es-btn-emerald" style={{ padding: '3px 9px', fontSize: 11 }} onClick={applyRecommendedWidth}>
                <MagicWand size={13} /> 一键匹配嘉立创最佳线宽 ({res.recommendedWidthMm} mm)
              </button>
            )}
          </div>
          <div style={{ flex: 1, minHeight: 0, background: '#050911' }}>
            <TdrChart tdr={tdr} zTarget={res.zTargetOhm || 90} />
          </div>
        </div>

        {/* Lower: Multi-UI PRBS-7 High-Speed Eye Diagram */}
        <div className="es-panel" style={{ borderBottom: 'none' }}>
          <div className="es-panel-header">
            <div className="es-panel-title">
              <Eye size={15} color="#34d399" />
              <span>高速数字链路 PRBS-7 接收端眼图 ({siConfig.dataRateMbps} Mbps)</span>
            </div>
            <div className="mono" style={{ fontSize: 11, color: '#6ee7b7' }}>
              眼高={res.eyeHeightV}V ({res.eyeHeightPct}%) | 眼宽={res.eyeWidthPs}ps / {res.uiPs}ps | 插损=-{res.insertionLossDb}dB
            </div>
          </div>
          <div style={{ flex: 1, minHeight: 0, background: '#040810' }}>
            <EyeChart eye={eye} />
          </div>
        </div>
      </div>

      {/* Right: Official JLC Lamination Stackup Selector & Geometry Controls */}
      <div className="es-scroll-pane">
        <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 8 }}>嘉立创官方阻抗层压结构</div>
        <div className="es-param-card" style={{ marginBottom: 12 }}>
          <div style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>层压板编码 (JLC Stackup)</div>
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
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>传输线模型</div>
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
              style={{ width: 92 }}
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
                style={{ width: 92 }}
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
              style={{ width: 92 }}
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
              style={{ width: 92 }}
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
              style={{ width: 92 }}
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
              style={{ width: 92 }}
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
            <Play size={12} weight="fill" /> 重算阻抗、TDR 与眼图
          </button>
        </div>

        {/* Visual JLC Cross-Section Stackup Diagram */}
        {stackup && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
              层压横截面示意 ({stackup.prepregCode}, εr={stackup.er})
            </div>
            <div
              style={{
                borderRadius: 6,
                border: '1px solid var(--border-subtle)',
                overflow: 'hidden',
                marginBottom: 12,
              }}
            >
              {(stackup.stack || []).map((ly, idx) => {
                const isCu = ly.role.includes('CU');
                return (
                  <div
                    key={idx}
                    className="mono"
                    style={{
                      padding: isCu ? '5px 10px' : '8px 10px',
                      background: isCu
                        ? 'linear-gradient(90deg, rgba(217, 119, 6, 0.45), rgba(245, 158, 11, 0.25))'
                        : ly.role === 'PREPREG'
                        ? 'rgba(16, 185, 129, 0.14)'
                        : 'rgba(30, 58, 95, 0.28)',
                      borderBottom: '1px solid rgba(15, 23, 42, 0.6)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11,
                      color: isCu ? '#fde68a' : '#cbd5e1',
                    }}
                  >
                    <span>{ly.name}</span>
                    <span>{ly.thicknessMm} mm</span>
                  </div>
                );
              })}
            </div>

            <div className="es-param-card mono" style={{ fontSize: 11.5, lineHeight: 1.7 }}>
              <div>单端特性阻抗 Z0: <strong>{res.z0SingleOhm} Ω</strong></div>
              <div>差分特性阻抗 Zdiff: <strong>{res.zDiffOhm} Ω</strong></div>
              <div>传播延时 Tpd: <strong>{res.delayPsPerMm} ps/mm</strong> (全程 {res.flightTimePs} ps)</div>
              <div>近端串扰估算 NEXT: <strong>{res.nextCrosstalkDb} dB</strong></div>
              <div>签核结论: <span className={`es-badge ${res.status}`}>{res.status}</span></div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function TdrChart({ tdr, zTarget }) {
  if (!tdr?.timePs?.length) return null;
  const W = 760;
  const H = 200;
  const PAD = { l: 52, r: 20, t: 16, b: 28 };
  const pw = W - PAD.l - PAD.r;
  const ph = H - PAD.t - PAD.b;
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
    <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      <rect
        x={PAD.l}
        y={toY(zTarget * 1.1)}
        width={pw}
        height={Math.abs(toY(zTarget * 0.9) - toY(zTarget * 1.1))}
        fill="rgba(16, 185, 129, 0.09)"
      />
      <line x1={PAD.l} y1={yRef} x2={W - PAD.r} y2={yRef} stroke="#10b981" strokeDasharray="5 4" strokeWidth="1.2" />
      <text x={W - PAD.r - 6} y={yRef - 5} textAnchor="end" fill="#34d399" fontSize="9.5" fontFamily="Consolas">
        目标 {zTarget}Ω (±10% 绿色容差带)
      </text>
      {[yMin, (yMin + yMax) * 0.5, yMax].map((yv, idx) => (
        <text key={idx} x={PAD.l - 6} y={toY(yv) + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="Consolas">
          {yv.toFixed(0)}Ω
        </text>
      ))}
      <path d={d} fill="none" stroke="#38bdf8" strokeWidth="2.4" />
    </svg>
  );
}

function EyeChart({ eye }) {
  if (!eye?.traces?.length) return null;
  const W = 760;
  const H = 200;
  const PAD = { l: 52, r: 20, t: 16, b: 26 };
  const pw = W - PAD.l - PAD.r;
  const ph = H - PAD.t - PAD.b;
  const xs = eye.timePs;
  const xMax = xs[xs.length - 1] || 1000;
  const vSwing = eye.vSwing || 0.8;
  const yMin = -0.22 * vSwing;
  const yMax = 1.22 * vSwing;

  const toX = (x) => PAD.l + (x / xMax) * pw;
  const toY = (y) => PAD.t + (1 - (y - yMin) / (yMax - yMin)) * ph;

  // Hexagonal eye mask in center UI (0.35..0.65 of 2-UI window = center of first UI or 0.5 UI)
  const cx = PAD.l + pw * 0.5;
  const cy = toY(vSwing * 0.5);
  const mw = pw * 0.16;
  const mh = ph * 0.22;
  const maskPts = `${cx - mw},${cy} ${cx - mw * 0.55},${cy - mh} ${cx + mw * 0.55},${cy - mh} ${cx + mw},${cy} ${cx + mw * 0.55},${cy + mh} ${cx - mw * 0.55},${cy + mh}`;

  return (
    <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      {[0, 0.5 * vSwing, vSwing].map((yv, idx) => (
        <g key={idx}>
          <line x1={PAD.l} y1={toY(yv)} x2={W - PAD.r} y2={toY(yv)} stroke="#132036" />
          <text x={PAD.l - 6} y={toY(yv) + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="Consolas">
            {yv.toFixed(2)}V
          </text>
        </g>
      ))}
      <polygon points={maskPts} fill="rgba(239, 68, 68, 0.16)" stroke="#f43f5e" strokeWidth="1.3" strokeDasharray="3 2" />
      {eye.traces.map((seg, idx) => {
        const d = seg.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(xs[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
        return <path key={idx} d={d} fill="none" stroke="#34d399" strokeWidth="1.4" opacity="0.42" />;
      })}
    </svg>
  );
}
