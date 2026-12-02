import React, { useMemo, useRef, useState } from 'react';
import {
  ChartBar,
  ChartLine,
  DownloadSimple,
  Eraser,
  Play,
  SlidersHorizontal,
  WaveSine,
} from '@phosphor-icons/react';

const CH_COLORS = ['#22d3ee', '#f59e0b', '#34d399', '#fb7185'];
const SWEEP_COLORS = ['#38bdf8', '#f59e0b', '#34d399', '#a78bfa', '#fb7185', '#facc15'];

function fmtTime(sec) {
  const a = Math.abs(sec);
  if (a === 0) return '0 s';
  if (a < 1e-6) return `${(sec * 1e9).toFixed(2)} ns`;
  if (a < 1e-3) return `${(sec * 1e6).toFixed(1)} us`;
  if (a < 1) return `${(sec * 1e3).toFixed(2)} ms`;
  return `${sec.toFixed(3)} s`;
}

function fmtFreq(hz) {
  if (!hz || hz <= 0) return '--';
  if (hz >= 1e9) return `${(hz / 1e9).toFixed(2)} GHz`;
  if (hz >= 1e6) return `${(hz / 1e6).toFixed(2)} MHz`;
  if (hz >= 1e3) return `${(hz / 1e3).toFixed(2)} kHz`;
  return `${hz.toFixed(1)} Hz`;
}

export default function OscilloscopePanel({
  spiceResult,
  baselineSpice,
  onClearBaseline,
  activeProbes,
  onRunSweep,
  onRunMonteCarlo,
  simRunning,
}) {
  const [mode, setMode] = useState('TRAN'); // TRAN | AC | FFT | STEP | MC
  const [cursorAFrac, setCursorAFrac] = useState(0.28);
  const [cursorBFrac, setCursorBFrac] = useState(0.74);
  const [draggingCursor, setDraggingCursor] = useState(null);
  const [hoverFrac, setHoverFrac] = useState(null);
  const svgRef = useRef(null);

  const [stepTarget, setStepTarget] = useState('RLOAD');
  const [stepStart, setStepStart] = useState('1.5');
  const [stepStop, setStepStop] = useState('10');
  const [stepDomain, setStepDomain] = useState('TRAN');
  const [mcCount, setMcCount] = useState(30);

  const tran = spiceResult?.tran;
  const ac = spiceResult?.ac;
  const sweep = spiceResult?.sweep;
  const mc = spiceResult?.monteCarlo;

  const probesToPlot = useMemo(() => {
    const avail = Object.keys(tran?.traces || {});
    const matched = activeProbes.filter((p) => avail.includes(p));
    return matched.length > 0 ? matched.slice(0, 4) : avail.slice(0, 2);
  }, [tran, activeProbes]);

  const acProbes = useMemo(() => {
    const avail = Object.keys(ac?.magDb || {});
    const matched = activeProbes.filter((p) => avail.includes(p));
    return matched.length > 0 ? matched.slice(0, 3) : avail.slice(0, 2);
  }, [ac, activeProbes]);

  const W = 860;
  const H = 250;
  const PAD = { l: 58, r: 22, t: 16, b: 30 };
  const pw = W - PAD.l - PAD.r;
  const ph = H - PAD.t - PAD.b;

  const handleSvgPointerMove = (e) => {
    const rect = (svgRef.current || e.currentTarget).getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const frac = Math.min(0.99, Math.max(0.01, (relX - PAD.l) / pw));
    setHoverFrac(frac);
    if (!draggingCursor) return;
    if (draggingCursor === 'A') setCursorAFrac(frac);
    else setCursorBFrac(frac);
  };

  const exportCsv = () => {
    if (!tran?.timeS?.length) return;
    const cols = ['time_s', ...probesToPlot];
    const rows = [cols.join(',')];
    tran.timeS.forEach((t, idx) => {
      rows.push([t, ...probesToPlot.map((p) => tran.traces[p]?.[idx] ?? '')].join(','));
    });
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `easysim_waveforms_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Compute transient bounds & cursor readouts
  const tranRender = useMemo(() => {
    if (!tran?.timeS?.length || !probesToPlot.length) return null;
    const times = tran.timeS;
    const tMin = times[0];
    const tMax = times[times.length - 1] || 1e-3;
    let yMin = Infinity;
    let yMax = -Infinity;
    probesToPlot.forEach((sig) => {
      (tran.traces[sig] || []).forEach((v) => {
        if (v < yMin) yMin = v;
        if (v > yMax) yMax = v;
      });
      (baselineSpice?.tran?.traces?.[sig] || []).forEach((v) => {
        if (v < yMin) yMin = v;
        if (v > yMax) yMax = v;
      });
    });
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      yMin = -1;
      yMax = 5;
    }
    const span = Math.max(0.05, yMax - yMin);
    yMin -= span * 0.08;
    yMax += span * 0.1;

    const toX = (t) => PAD.l + ((t - tMin) / Math.max(1e-15, tMax - tMin)) * pw;
    const toY = (v) => PAD.t + (1 - (v - yMin) / (yMax - yMin)) * ph;

    const paths = probesToPlot.map((sig, cIdx) => {
      const arr = tran.traces[sig] || [];
      const d = arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(times[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
      let ghostD = '';
      const baseArr = baselineSpice?.tran?.traces?.[sig];
      const baseT = baselineSpice?.tran?.timeS;
      if (baseArr?.length && baseT?.length) {
        const btMax = baseT[baseT.length - 1] || tMax;
        ghostD = baseArr
          .map((v, i) => `${i === 0 ? 'M' : 'L'}${(PAD.l + (baseT[i] / btMax) * pw).toFixed(1)},${toY(v).toFixed(1)}`)
          .join(' ');
      }
      return { sig, color: CH_COLORS[cIdx % CH_COLORS.length], d, ghostD };
    });

    const idxA = Math.min(times.length - 1, Math.max(0, Math.round(cursorAFrac * (times.length - 1))));
    const idxB = Math.min(times.length - 1, Math.max(0, Math.round(cursorBFrac * (times.length - 1))));
    const primarySig = probesToPlot[0];
    const vA = tran.traces[primarySig]?.[idxA] ?? 0;
    const vB = tran.traces[primarySig]?.[idxB] ?? 0;
    const dt = times[idxB] - times[idxA];

    return {
      tMin,
      tMax,
      yMin,
      yMax,
      paths,
      cursorAx: PAD.l + cursorAFrac * pw,
      cursorBx: PAD.l + cursorBFrac * pw,
      tA: times[idxA],
      tB: times[idxB],
      dt,
      vA,
      vB,
      dv: vB - vA,
      primarySig,
    };
  }, [tran, baselineSpice, probesToPlot, cursorAFrac, cursorBFrac, pw, ph]);

  // Compute AC Bode Gain & Phase paths
  const acRender = useMemo(() => {
    if (!ac?.freqHz?.length || !acProbes.length) return null;
    const freqs = ac.freqHz;
    const logMin = Math.log10(freqs[0]);
    const logMax = Math.log10(freqs[freqs.length - 1]);
    let gMin = Infinity;
    let gMax = -Infinity;
    let pMin = Infinity;
    let pMax = -Infinity;
    acProbes.forEach((sig) => {
      (ac.magDb[sig] || []).forEach((v) => {
        if (v < gMin) gMin = v;
        if (v > gMax) gMax = v;
      });
      (ac.phaseDeg[sig] || []).forEach((v) => {
        if (v < pMin) pMin = v;
        if (v > pMax) pMax = v;
      });
    });
    gMin = Math.min(gMin - 4, -40);
    gMax = Math.max(gMax + 4, 6);
    pMin = Math.min(pMin - 10, -185);
    pMax = Math.max(pMax + 10, 15);

    const hTop = ph * 0.56;
    const hBot = ph * 0.36;
    const yBotStart = PAD.t + hTop + ph * 0.08;

    const toX = (f) => PAD.l + ((Math.log10(f) - logMin) / Math.max(1e-9, logMax - logMin)) * pw;
    const toYG = (db) => PAD.t + (1 - (db - gMin) / (gMax - gMin)) * hTop;
    const toYP = (deg) => yBotStart + (1 - (deg - pMin) / (pMax - pMin)) * hBot;

    const gainPaths = acProbes.map((sig, i) => ({
      sig,
      color: CH_COLORS[i % CH_COLORS.length],
      d: (ac.magDb[sig] || []).map((v, k) => `${k === 0 ? 'M' : 'L'}${toX(freqs[k]).toFixed(1)},${toYG(v).toFixed(1)}`).join(' '),
    }));
    const phasePaths = acProbes.map((sig, i) => ({
      sig,
      color: CH_COLORS[i % CH_COLORS.length],
      d: (ac.phaseDeg[sig] || []).map((v, k) => `${k === 0 ? 'M' : 'L'}${toX(freqs[k]).toFixed(1)},${toYP(v).toFixed(1)}`).join(' '),
    }));

    return { freqs, gMin, gMax, pMin, pMax, hTop, hBot, yBotStart, gainPaths, phasePaths, toX, toYG };
  }, [ac, acProbes, pw, ph]);

  return (
    <div className="es-panel" style={{ borderBottom: 'none' }}>
      <div className="es-panel-header">
        <div className="es-panel-title">
          <WaveSine size={15} color="#22d3ee" weight="bold" />
          <span>数字荧光示波器与频域分析仪</span>
          <div className="es-toolbar-inline" style={{ marginLeft: 8 }}>
            <button type="button" className={`es-chip ${mode === 'TRAN' ? 'active' : ''}`} onClick={() => setMode('TRAN')}>
              <ChartLine size={12} /> 瞬态时域 (.TRAN)
            </button>
            <button type="button" className={`es-chip ${mode === 'AC' ? 'active' : ''}`} onClick={() => setMode('AC')}>
              <WaveSine size={12} /> 波特图 (.AC)
            </button>
            <button type="button" className={`es-chip ${mode === 'FFT' ? 'active' : ''}`} onClick={() => setMode('FFT')}>
              <ChartBar size={12} /> FFT 频谱
            </button>
            <button type="button" className={`es-chip ${mode === 'STEP' ? 'active' : ''}`} onClick={() => setMode('STEP')}>
              <SlidersHorizontal size={12} /> 参数扫描 (.STEP)
            </button>
            <button type="button" className={`es-chip ${mode === 'MC' ? 'active' : ''}`} onClick={() => setMode('MC')}>
              <ChartBar size={12} /> 蒙特卡洛 (.MC)
            </button>
          </div>
        </div>

        <div className="es-toolbar-inline">
          {baselineSpice && (
            <button type="button" className="es-chip" onClick={onClearBaseline} title="清除调参前对比虚线">
              <Eraser size={12} /> 清除对比基准
            </button>
          )}
          <button type="button" className="es-chip" onClick={exportCsv}>
            <DownloadSimple size={12} /> 导出 CSV
          </button>
        </div>
      </div>

      {/* Mode-Specific Control & Telemetry Strip */}
      {mode === 'TRAN' && tranRender && (
        <div
          style={{
            padding: '4px 12px',
            background: '#090e19',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 11,
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            {probesToPlot.map((sig, i) => {
              const m = tran?.metrics?.[sig] || {};
              const isCur = sig.startsWith('I(');
              const uMain = isCur ? 'A' : 'V';
              const uSub = isCur ? 'mA' : 'mV';
              return (
                <span key={sig} className="mono" style={{ color: CH_COLORS[i % CH_COLORS.length] }}>
                  <strong>{sig}</strong> Avg={m.avgSteady?.toFixed(3)}{uMain} | Rip={(m.vppRipple * 1000 || 0).toFixed(1)}{uSub}
                  {m.freqHz > 0 ? ` | f=${fmtFreq(m.freqHz)}` : ''}
                </span>
              );
            })}
          </div>
          <div className="mono" style={{ color: 'var(--text-secondary)' }}>
            游标({tranRender.primarySig}): Δt={fmtTime(tranRender.dt)} | ΔV={tranRender.dv.toFixed(3)}V
            {Math.abs(tranRender.dt) > 1e-12 ? ` | 1/|Δt|=${fmtFreq(1 / Math.abs(tranRender.dt))}` : ''}
          </div>
        </div>
      )}

      {mode === 'AC' && acRender && (
        <div
          style={{
            padding: '4px 12px',
            background: '#090e19',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            gap: 16,
            fontSize: 11,
            flexWrap: 'wrap',
          }}
        >
          {acProbes.map((sig, i) => {
            const m = ac?.metrics?.[sig] || {};
            return (
              <span key={sig} className="mono" style={{ color: CH_COLORS[i % CH_COLORS.length] }}>
                <strong>{sig}</strong> DC={m.dcGainDb}dB | f(-3dB)={fmtFreq(m.bw3dbHz)} | Peak={m.peakGainDb}dB @ {fmtFreq(m.peakFreqHz)}
                {m.phaseMarginDeg ? ` | PM=${m.phaseMarginDeg}°` : ''}
              </span>
            );
          })}
        </div>
      )}

      {mode === 'FFT' && (
        <div
          style={{
            padding: '4px 12px',
            background: '#090e19',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            gap: 16,
            fontSize: 11,
            flexWrap: 'wrap',
          }}
        >
          {probesToPlot.map((sig, i) => {
            const pkHz = tran?.fft?.peakFreqHz?.[sig] || 0;
            const vals = tran?.fft?.magDbv?.[sig] || [];
            const maxDbv = vals.length ? Math.max(...vals) : -120;
            return (
              <span key={sig} className="mono" style={{ color: CH_COLORS[i % CH_COLORS.length] }}>
                <strong>{sig}</strong> 主谐波={pkHz > 0 ? fmtFreq(pkHz) : '直流稳态'} | 峰值幅度={maxDbv.toFixed(1)} dBV
              </span>
            );
          })}
        </div>
      )}

      {mode === 'STEP' && (
        <div
          style={{
            padding: '5px 12px',
            background: '#090e19',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 11.5,
          }}
        >
          <span>扫描元件:</span>
          <input className="es-input" style={{ width: 76 }} value={stepTarget} onChange={(e) => setStepTarget(e.target.value)} />
          <span>起始值:</span>
          <input className="es-input" style={{ width: 68 }} value={stepStart} onChange={(e) => setStepStart(e.target.value)} />
          <span>终止值:</span>
          <input className="es-input" style={{ width: 68 }} value={stepStop} onChange={(e) => setStepStop(e.target.value)} />
          <select className="es-select" style={{ padding: '4px 6px', fontSize: 11.5 }} value={stepDomain} onChange={(e) => setStepDomain(e.target.value)}>
            <option value="TRAN">时域瞬态</option>
            <option value="AC">频域幅频</option>
          </select>
          <button
            type="button"
            className="es-btn es-btn-primary"
            style={{ padding: '4px 10px', fontSize: 11 }}
            disabled={simRunning}
            onClick={() =>
              onRunSweep({
                target: stepTarget,
                start: stepStart,
                stop: stepStop,
                points: 5,
                domain: stepDomain,
              })
            }
          >
            <Play size={11} weight="fill" /> 运行扫描簇
          </button>
        </div>
      )}

      {mode === 'MC' && (
        <div
          style={{
            padding: '5px 12px',
            background: '#090e19',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>高斯阻容容差抽样次数:</span>
            <select className="es-select" style={{ padding: '3px 8px', fontSize: 11.5 }} value={mcCount} onChange={(e) => setMcCount(Number(e.target.value))}>
              <option value={20}>20 次</option>
              <option value={30}>30 次</option>
              <option value={50}>50 次</option>
            </select>
            <button
              type="button"
              className="es-btn es-btn-primary"
              style={{ padding: '4px 10px', fontSize: 11 }}
              disabled={simRunning}
              onClick={() => onRunMonteCarlo(mcCount)}
            >
              <Play size={11} weight="fill" /> 执行蒙特卡洛良率仿真
            </button>
          </div>
          {mc && (
            <span className="mono" style={{ color: '#6ee7b7' }}>
              {mc.kpiName}: μ={mc.kpiMean.toFixed(3)} | σ={mc.kpiStd.toFixed(4)} | Range=[{mc.kpiMin.toFixed(3)}, {mc.kpiMax.toFixed(3)}]
            </span>
          )}
        </div>
      )}

      {/* Main Oscilloscope SVG Plot Area */}
      <div
        style={{ flex: 1, minHeight: 0, background: '#050911', position: 'relative' }}
        onMouseMove={handleSvgPointerMove}
        onMouseUp={() => setDraggingCursor(null)}
        onMouseLeave={() => {
          setDraggingCursor(null);
          setHoverFrac(null);
        }}
      >
        {mode === 'TRAN' && tranRender && (
          <svg ref={svgRef} width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            {/* Oscilloscope Graticule */}
            {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
              const y = PAD.t + f * ph;
              const val = tranRender.yMax - f * (tranRender.yMax - tranRender.yMin);
              return (
                <g key={idx}>
                  <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="#162238" strokeWidth="1" />
                  <text x={PAD.l - 6} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="Consolas">
                    {val.toFixed(2)}
                  </text>
                </g>
              );
            })}
            {[0, 0.2, 0.4, 0.6, 0.8, 1].map((f, idx) => {
              const x = PAD.l + f * pw;
              const tVal = tranRender.tMin + f * (tranRender.tMax - tranRender.tMin);
              return (
                <g key={idx}>
                  <line x1={x} y1={PAD.t} x2={x} y2={H - PAD.b} stroke="#162238" strokeWidth="1" />
                  <text x={x} y={H - 10} textAnchor="middle" fill="#64748b" fontSize="9.5" fontFamily="Consolas">
                    {fmtTime(tVal)}
                  </text>
                </g>
              );
            })}

            {/* Ghost Baseline & Live Phosphor Waveforms */}
            {tranRender.paths.map((p) => (
              <g key={p.sig}>
                {p.ghostD && (
                  <path d={p.ghostD} fill="none" stroke={p.color} strokeWidth="1.4" strokeDasharray="4 4" opacity="0.42" />
                )}
                <path d={p.d} fill="none" stroke={p.color} strokeWidth="2.1" />
              </g>
            ))}

            {/* Draggable Cursor A & B */}
            <g style={{ cursor: 'ew-resize' }} onMouseDown={() => setDraggingCursor('A')}>
              <line x1={tranRender.cursorAx} y1={PAD.t} x2={tranRender.cursorAx} y2={H - PAD.b} stroke="#38bdf8" strokeWidth="1.2" strokeDasharray="4 3" />
              <rect x={tranRender.cursorAx - 8} y={PAD.t} width="16" height="13" rx="2" fill="#0284c7" />
              <text x={tranRender.cursorAx} y={PAD.t + 9.5} textAnchor="middle" fill="#fff" fontSize="8.5" fontFamily="Consolas" fontWeight="bold">
                A
              </text>
            </g>
            <g style={{ cursor: 'ew-resize' }} onMouseDown={() => setDraggingCursor('B')}>
              <line x1={tranRender.cursorBx} y1={PAD.t} x2={tranRender.cursorBx} y2={H - PAD.b} stroke="#f59e0b" strokeWidth="1.2" strokeDasharray="4 3" />
              <rect x={tranRender.cursorBx - 8} y={PAD.t} width="16" height="13" rx="2" fill="#d97706" />
              <text x={tranRender.cursorBx} y={PAD.t + 9.5} textAnchor="middle" fill="#fff" fontSize="8.5" fontFamily="Consolas" fontWeight="bold">
                B
              </text>
            </g>

            {/* Hover Crosshair & Live Readout */}
            {hoverFrac !== null && (
              <line
                x1={PAD.l + hoverFrac * pw}
                y1={PAD.t}
                x2={PAD.l + hoverFrac * pw}
                y2={H - PAD.b}
                stroke="rgba(148, 163, 184, 0.45)"
                strokeWidth="1"
              />
            )}
          </svg>
        )}

        {mode === 'TRAN' && tranRender && hoverFrac !== null && (
          <div
            className="mono"
            style={{
              position: 'absolute',
              top: 8,
              right: 14,
              padding: '4px 9px',
              borderRadius: 5,
              background: 'rgba(9, 14, 25, 0.90)',
              border: '1px solid var(--border-subtle)',
              fontSize: 10.5,
              pointerEvents: 'none',
              display: 'flex',
              gap: 10,
            }}
          >
            {(() => {
              const idx = Math.min(tran.timeS.length - 1, Math.max(0, Math.round(hoverFrac * (tran.timeS.length - 1))));
              return (
                <>
                  <span style={{ color: '#94a3b8' }}>t={fmtTime(tran.timeS[idx])}</span>
                  {probesToPlot.map((sig, i) => (
                    <span key={sig} style={{ color: CH_COLORS[i % CH_COLORS.length] }}>
                      {sig}={(tran.traces[sig]?.[idx] ?? 0).toFixed(3)}
                    </span>
                  ))}
                </>
              );
            })()}
          </div>
        )}

        {mode === 'AC' && acRender && (
          <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            {[0, 0.5, 1].map((f, i) => {
              const y = PAD.t + f * acRender.hTop;
              const db = acRender.gMax - f * (acRender.gMax - acRender.gMin);
              return (
                <g key={i}>
                  <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="#162238" />
                  <text x={PAD.l - 6} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="Consolas">
                    {db.toFixed(0)}dB
                  </text>
                </g>
              );
            })}
            {[0, 0.5, 1].map((f, i) => {
              const y = acRender.yBotStart + f * acRender.hBot;
              const deg = acRender.pMax - f * (acRender.pMax - acRender.pMin);
              return (
                <g key={i}>
                  <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="#162238" />
                  <text x={PAD.l - 6} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="Consolas">
                    {deg.toFixed(0)}°
                  </text>
                </g>
              );
            })}
            {[0, 0.25, 0.5, 0.75, 1].map((f, i) => {
              const idx = Math.min(acRender.freqs.length - 1, Math.round(f * (acRender.freqs.length - 1)));
              const fq = acRender.freqs[idx];
              const x = acRender.toX(fq);
              return (
                <g key={i}>
                  <line x1={x} y1={PAD.t} x2={x} y2={H - PAD.b} stroke="#162238" />
                  <text x={x} y={H - 10} textAnchor="middle" fill="#64748b" fontSize="9.5" fontFamily="Consolas">
                    {fmtFreq(fq)}
                  </text>
                </g>
              );
            })}
            {acRender.gainPaths.map((p) => (
              <path key={`g-${p.sig}`} d={p.d} fill="none" stroke={p.color} strokeWidth="2.1" />
            ))}
            {acRender.phasePaths.map((p) => (
              <path key={`p-${p.sig}`} d={p.d} fill="none" stroke={p.color} strokeWidth="1.6" strokeDasharray="5 3" />
            ))}
            {hoverFrac !== null && (
              <line
                x1={PAD.l + hoverFrac * pw}
                y1={PAD.t}
                x2={PAD.l + hoverFrac * pw}
                y2={H - PAD.b}
                stroke="rgba(148, 163, 184, 0.45)"
                strokeWidth="1"
              />
            )}
          </svg>
        )}

        {mode === 'AC' && acRender && hoverFrac !== null && (
          <div
            className="mono"
            style={{
              position: 'absolute',
              top: 8,
              right: 14,
              padding: '4px 9px',
              borderRadius: 5,
              background: 'rgba(9, 14, 25, 0.90)',
              border: '1px solid var(--border-subtle)',
              fontSize: 10.5,
              pointerEvents: 'none',
              display: 'flex',
              gap: 10,
            }}
          >
            {(() => {
              const idx = Math.min(ac.freqHz.length - 1, Math.max(0, Math.round(hoverFrac * (ac.freqHz.length - 1))));
              return (
                <>
                  <span style={{ color: '#94a3b8' }}>f={fmtFreq(ac.freqHz[idx])}</span>
                  {acProbes.map((sig, i) => (
                    <span key={sig} style={{ color: CH_COLORS[i % CH_COLORS.length] }}>
                      {sig}={(ac.magDb[sig]?.[idx] ?? 0).toFixed(1)}dB
                    </span>
                  ))}
                </>
              );
            })()}
          </div>
        )}

        {mode === 'FFT' && (
          <FftSvg fft={tran?.fft} probes={probesToPlot} W={W} H={H} PAD={PAD} pw={pw} ph={ph} />
        )}

        {mode === 'STEP' && (
          <SweepSvg sweep={sweep} W={W} H={H} PAD={PAD} pw={pw} ph={ph} />
        )}

        {mode === 'MC' && (
          <MonteCarloSvg mc={mc} W={W} H={H} PAD={PAD} pw={pw} ph={ph} />
        )}
      </div>
    </div>
  );
}

function SweepSvg({ sweep, W, H, PAD, pw, ph }) {
  if (!sweep?.curves?.length) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
        点击上方「运行扫描簇」对比不同阻容负载参数下的波形变化簇
      </div>
    );
  }
  const curves = sweep.curves;
  const xs = curves[0].x || [];
  const isLog = sweep.domain === 'AC';
  const xMin = isLog ? Math.log10(Math.max(1e-3, xs[0])) : xs[0];
  const xMax = isLog ? Math.log10(Math.max(1, xs[xs.length - 1])) : xs[xs.length - 1];
  let yMin = Infinity;
  let yMax = -Infinity;
  curves.forEach((c) =>
    (c.y || []).forEach((v) => {
      if (v < yMin) yMin = v;
      if (v > yMax) yMax = v;
    })
  );
  const span = Math.max(0.05, yMax - yMin);
  yMin -= span * 0.08;
  yMax += span * 0.1;

  const toX = (xv) => PAD.l + (((isLog ? Math.log10(Math.max(1e-3, xv)) : xv) - xMin) / Math.max(1e-12, xMax - xMin)) * pw;
  const toY = (yv) => PAD.t + (1 - (yv - yMin) / (yMax - yMin)) * ph;

  return (
    <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      {curves.map((c, idx) => {
        const col = SWEEP_COLORS[idx % SWEEP_COLORS.length];
        const d = (c.y || []).map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(c.x[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
        return (
          <g key={idx}>
            <path d={d} fill="none" stroke={col} strokeWidth="2.0" />
            <text x={PAD.l + 12 + idx * 125} y={PAD.t + 14} fill={col} fontSize="10" fontFamily="Consolas" fontWeight="bold">
              {sweep.target}={c.paramValue}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function MonteCarloSvg({ mc, W, H, PAD, pw, ph }) {
  if (!mc?.x?.length) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
        点击上方「执行蒙特卡洛良率仿真」评估立创 SMT 阻容公差 (1% / 5% / 10%) 造成的包络漂移与直方分布
      </div>
    );
  }
  const leftW = pw * 0.64;
  const histX0 = PAD.l + leftW + 34;
  const histW = pw - leftW - 34;
  const isLog = mc.domain === 'AC';
  const xs = mc.x;
  const xMin = isLog ? Math.log10(Math.max(1e-3, xs[0])) : xs[0];
  const xMax = isLog ? Math.log10(Math.max(1, xs[xs.length - 1])) : xs[xs.length - 1];
  let yMin = Math.min(...mc.minEnv);
  let yMax = Math.max(...mc.maxEnv);
  const span = Math.max(0.05, yMax - yMin);
  yMin -= span * 0.1;
  yMax += span * 0.1;

  const toX = (xv) => PAD.l + (((isLog ? Math.log10(Math.max(1e-3, xv)) : xv) - xMin) / Math.max(1e-12, xMax - xMin)) * leftW;
  const toY = (yv) => PAD.t + (1 - (yv - yMin) / (yMax - yMin)) * ph;

  const upperPts = mc.maxEnv.map((v, i) => `${toX(xs[i]).toFixed(1)},${toY(v).toFixed(1)}`);
  const lowerPts = [...mc.minEnv].reverse().map((v, i) => `${toX(xs[xs.length - 1 - i]).toFixed(1)},${toY(v).toFixed(1)}`);
  const envPoly = [...upperPts, ...lowerPts].join(' ');
  const meanPath = mc.mean.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(xs[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');

  const bins = mc.histogram || [];
  const maxCnt = Math.max(1, ...bins.map((b) => b.count));

  return (
    <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      <polygon points={envPoly} fill="rgba(34, 211, 238, 0.20)" stroke="rgba(34, 211, 238, 0.45)" strokeWidth="1" />
      <path d={meanPath} fill="none" stroke="#22d3ee" strokeWidth="2.2" />
      <text x={PAD.l + 10} y={PAD.t + 14} fill="#22d3ee" fontSize="10" fontFamily="Consolas" fontWeight="bold">
        {mc.signal} ({mc.runs} Runs 包络带 + 均值)
      </text>

      {/* Right Sub-Panel: Yield Histogram */}
      <text x={histX0} y={PAD.t + 14} fill="#fbbf24" fontSize="10" fontFamily="Consolas" fontWeight="bold">
        良率分布直方图 ({mc.kpiName})
      </text>
      {bins.map((b, idx) => {
        const bw = histW / Math.max(1, bins.length) - 3;
        const bh = (b.count / maxCnt) * (ph - 26);
        const bx = histX0 + idx * (bw + 3);
        const by = PAD.t + ph - bh;
        return (
          <g key={idx}>
            <rect x={bx} y={by} width={Math.max(4, bw)} height={bh} rx="2" fill="rgba(245, 158, 11, 0.72)" stroke="#f59e0b" />
          </g>
        );
      })}
    </svg>
  );
}

function FftSvg({ fft, probes, W, H, PAD, pw, ph }) {
  const freqs = fft?.freqHz || [];
  if (!freqs.length || !probes.length) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
        暂无足够稳态周期采样点生成 FFT 频谱
      </div>
    );
  }
  const fMax = freqs[freqs.length - 1] || 1000;
  const dbMin = -110;
  const dbMax = 15;
  const toX = (f) => PAD.l + (f / fMax) * pw;
  const toY = (db) => PAD.t + (1 - (Math.min(dbMax, Math.max(dbMin, db)) - dbMin) / (dbMax - dbMin)) * ph;

  return (
    <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      {[-100, -60, -20, 0].map((db) => (
        <g key={db}>
          <line x1={PAD.l} y1={toY(db)} x2={W - PAD.r} y2={toY(db)} stroke="#162238" />
          <text x={PAD.l - 6} y={toY(db) + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="Consolas">
            {db}dBV
          </text>
        </g>
      ))}
      {[0.1, 0.3, 0.5, 0.7, 0.9].map((fr, idx) => (
        <g key={idx}>
          <line x1={PAD.l + fr * pw} y1={PAD.t} x2={PAD.l + fr * pw} y2={H - PAD.b} stroke="#162238" />
          <text x={PAD.l + fr * pw} y={H - 10} textAnchor="middle" fill="#64748b" fontSize="9.5" fontFamily="Consolas">
            {fmtFreq(fr * fMax)}
          </text>
        </g>
      ))}
      {probes.map((sig, pIdx) => {
        const vals = fft.magDbv?.[sig] || [];
        if (!vals.length) return null;
        const col = CH_COLORS[pIdx % CH_COLORS.length];
        const d = vals.map((db, i) => `${i === 0 ? 'M' : 'L'}${toX(freqs[i]).toFixed(1)},${toY(db).toFixed(1)}`).join(' ');
        const pkF = fft.peakFreqHz?.[sig] || 0;
        return (
          <g key={sig}>
            <path d={d} fill="none" stroke={col} strokeWidth="2.0" />
            {pkF > 0 && (
              <circle cx={toX(pkF)} cy={toY(Math.max(...vals))} r="3.5" fill={col} />
            )}
          </g>
        );
      })}
    </svg>
  );
}
