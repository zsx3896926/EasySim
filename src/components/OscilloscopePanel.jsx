import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CaretDown,
  ChartBar,
  ChartLine,
  DownloadSimple,
  Eraser,
  Play,
  SlidersHorizontal,
  WaveSine,
} from '@phosphor-icons/react';
import { useElementSize } from '../hooks/useElementSize.js';

const SCOPE_COLORS = ['var(--ch1)', 'var(--ch2)', 'var(--ch3)', 'var(--ch4)'];
const SWEEP_COLORS = ['var(--ch1)', 'var(--ch2)', 'var(--ch3)', '#7c3aed', 'var(--ch4)', 'var(--text-secondary)'];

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
  onToggleProbe = null,
  onRunSweep,
  onRunMonteCarlo,
  emiResult = null,
  esdResult = null,
  onRunEsdTest,
  loopStability = null,
  busTiming = null,
  onRunBusTiming,
  tdFraResult = null,
  onRunTdFra,
  calResult = null,
  onCalibrateCsv,
  onApplyCalibratedNetlist,
  ngspiceInfo = null,
  ngspiceCompare = null,
  onCompareNgspice,
  onClearNgspiceCompare,
  swCycleResult = null,
  onRunSwitchingCycle,
  simRunning,
}) {
  const [mode, setMode] = useState('TRAN'); // TRAN | AC | FFT | EMI | FRA | STEP | MC | SW_CYCLE
  const [dualAxis, setDualAxis] = useState(true);
  const [acCoupled, setAcCoupled] = useState(false);
  const [openScopeMenu, setOpenScopeMenu] = useState(null); // null | 'more' | 'tools' | 'probes'
  const [probeQuery, setProbeQuery] = useState('');
  const scopeMenuRef = useRef(null);
  const [busTypeSel, setBusTypeSel] = useState('I2C_FAST');
  const [pullupSel, setPullupSel] = useState(4700);
  const [cursorAFrac, setCursorAFrac] = useState(0.28);
  const [cursorBFrac, setCursorBFrac] = useState(0.74);

  useEffect(() => {
    const handleOutside = (e) => {
      if (scopeMenuRef.current && !scopeMenuRef.current.contains(e.target)) {
        setOpenScopeMenu(null);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, []);
  const [draggingCursor, setDraggingCursor] = useState(null);
  const [hoverFrac, setHoverFrac] = useState(null);
  const plotRef = useRef(null);
  const svgRef = useRef(null);
  const { width: W, height: H } = useElementSize(plotRef, { width: 820, height: 220 });

  const [stepTarget, setStepTarget] = useState('RLOAD');
  const [stepStart, setStepStart] = useState('1.5');
  const [stepStop, setStepStop] = useState('10');
  const [stepDomain, setStepDomain] = useState('TRAN');
  const [mcCount, setMcCount] = useState(30);

  const tran = spiceResult?.tran;
  const ac = spiceResult?.ac;
  const sweep = spiceResult?.sweep;
  const mc = spiceResult?.monteCarlo;

  const availTranTraces = useMemo(() => Object.keys(tran?.traces || {}), [tran]);

  const probesToPlot = useMemo(() => {
    const avail = availTranTraces;
    const isActiveTrace = (sig) => {
      const m = tran?.metrics?.[sig];
      if (m && (Math.abs(m.avgSteady || 0) >= 1e-3 || (m.vppRipple || 0) >= 1e-4)) return true;
      const arr = tran?.traces?.[sig];
      if (!Array.isArray(arr) || arr.length === 0) return false;
      const step = Math.max(1, Math.floor(arr.length / 24));
      for (let i = 0; i < arr.length; i += step) {
        if (Math.abs(arr[i] || 0) >= 1e-3) return true;
      }
      return false;
    };
    const sigKey = (sig) => {
      const m = tran?.metrics?.[sig] || {};
      const arr = tran?.traces?.[sig] || [];
      const sample = arr.length ? arr[Math.floor(arr.length * 0.5)] : 0;
      return `${Math.round((m.avgSteady ?? sample) * 1000)}:${Math.round((m.vppRipple || 0) * 1000)}:${Math.round(m.freqHz || 0)}`;
    };
    const dedupePick = (list, limit) => {
      const picked = [];
      const seenKeys = new Set();
      for (const sig of list) {
        const k = sigKey(sig);
        if (seenKeys.has(k)) continue;
        seenKeys.add(k);
        picked.push(sig);
        if (picked.length >= limit) break;
      }
      return picked.length > 0 ? picked : list.slice(0, limit);
    };
    const matched = activeProbes.filter((p) => avail.includes(p));
    if (matched.length > 0 && matched.some(isActiveTrace)) {
      const uniqueMatched = dedupePick(matched.filter(isActiveTrace), 4);
      if (uniqueMatched.length >= 2 || avail.length <= 2) return uniqueMatched;
      const extraDistinct = dedupePick([...uniqueMatched, ...avail.filter(isActiveTrace)], 3);
      return extraDistinct;
    }
    const lively = avail.filter(isActiveTrace);
    if (lively.length > 0) return dedupePick(lively, 3);
    return matched.length > 0 ? matched.slice(0, 4) : avail.slice(0, 2);
  }, [tran, availTranTraces, activeProbes]);

  const allFlatZero = useMemo(() => {
    if (!probesToPlot.length || !tran?.traces) return false;
    return probesToPlot.every((sig) => {
      const m = tran?.metrics?.[sig];
      if (m && (Math.abs(m.avgSteady || 0) >= 1e-4 || (m.vppRipple || 0) >= 1e-4)) return false;
      const arr = tran.traces[sig] || [];
      for (let i = 0; i < arr.length; i++) {
        if (Math.abs(arr[i] || 0) >= 1e-4) return false;
      }
      return true;
    });
  }, [probesToPlot, tran]);

  const acProbes = useMemo(() => {
    const avail = Object.keys(ac?.magDb || {});
    const matched = activeProbes.filter((p) => avail.includes(p));
    return matched.length > 0 ? matched.slice(0, 3) : avail.slice(0, 2);
  }, [ac, activeProbes]);

  const hasVoltage = probesToPlot.some((p) => !p.startsWith('I('));
  const hasCurrent = probesToPlot.some((p) => p.startsWith('I('));
  const useSplitAxis = dualAxis && hasVoltage && hasCurrent;

  const PAD = { l: 64, r: useSplitAxis ? 56 : 18, t: 16, b: 25 };
  const pw = Math.max(80, W - PAD.l - PAD.r);
  const ph = Math.max(60, H - PAD.t - PAD.b);

  const handleSvgPointerMove = (e) => {
    const rect = (svgRef.current || e.currentTarget).getBoundingClientRect();
    const relX = e.clientX - rect.left;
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

  const tranRender = useMemo(() => {
    if (!tran?.timeS?.length || !probesToPlot.length) return null;
    const times = tran.timeS;
    const tMin = times[0];
    const tMax = times[times.length - 1] || 1e-3;

    const getDisplayArr = (srcTran, sig) => {
      const raw = srcTran?.traces?.[sig] || [];
      if (!acCoupled || raw.length === 0) return raw;
      const tail = raw.slice(Math.floor(raw.length * 0.55));
      const dcMean = tail.reduce((a, b) => a + b, 0) / Math.max(1, tail.length);
      return raw.map((v) => v - dcMean);
    };

    let yVMin = Infinity;
    let yVMax = -Infinity;
    let yIMin = Infinity;
    let yIMax = -Infinity;

    probesToPlot.forEach((sig) => {
      const isI = useSplitAxis && sig.startsWith('I(');
      const arr = getDisplayArr(tran, sig);
      arr.forEach((v) => {
        if (isI) {
          if (v < yIMin) yIMin = v;
          if (v > yIMax) yIMax = v;
        } else {
          if (v < yVMin) yVMin = v;
          if (v > yVMax) yVMax = v;
        }
      });
      getDisplayArr(baselineSpice?.tran, sig).forEach((v) => {
        if (isI) {
          if (v < yIMin) yIMin = v;
          if (v > yIMax) yIMax = v;
        } else {
          if (v < yVMin) yVMin = v;
          if (v > yVMax) yVMax = v;
        }
      });
    });

    if (!Number.isFinite(yVMin) || !Number.isFinite(yVMax)) {
      yVMin = -1;
      yVMax = 5;
    }
    const spanV = Math.max(acCoupled ? 0.002 : 0.05, yVMax - yVMin);
    yVMin -= spanV * 0.08;
    yVMax += spanV * 0.1;

    if (!Number.isFinite(yIMin) || !Number.isFinite(yIMax)) {
      yIMin = 0;
      yIMax = 1;
    }
    const spanI = Math.max(0.01, yIMax - yIMin);
    yIMin -= spanI * 0.08;
    yIMax += spanI * 0.1;

    const toX = (t) => PAD.l + ((t - tMin) / Math.max(1e-15, tMax - tMin)) * pw;
    const toYV = (v) => PAD.t + (1 - (v - yVMin) / (yVMax - yVMin)) * ph;
    const toYI = (v) => PAD.t + (1 - (v - yIMin) / (yIMax - yIMin)) * ph;

    let currentColor = 'var(--ch3)';
    const paths = probesToPlot.map((sig, cIdx) => {
      const col = SCOPE_COLORS[cIdx % SCOPE_COLORS.length];
      const isI = useSplitAxis && sig.startsWith('I(');
      if (isI) currentColor = col;
      const yFn = isI ? toYI : toYV;
      const arr = getDisplayArr(tran, sig);
      const d = arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(times[i]).toFixed(1)},${yFn(v).toFixed(1)}`).join(' ');
      let ghostD = '';
      const baseArr = getDisplayArr(baselineSpice?.tran, sig);
      const baseT = baselineSpice?.tran?.timeS;
      if (baseArr?.length && baseT?.length) {
        const btMax = baseT[baseT.length - 1] || tMax;
        ghostD = baseArr
          .map((v, i) => `${i === 0 ? 'M' : 'L'}${(PAD.l + (baseT[i] / btMax) * pw).toFixed(1)},${yFn(v).toFixed(1)}`)
          .join(' ');
      }
      let ngD = '';
      const ngTran = ngspiceCompare?.ngspiceResult?.tran;
      const ngArr = getDisplayArr(ngTran, sig);
      const ngT = ngTran?.timeS;
      if (ngArr?.length && ngT?.length) {
        const ntMax = ngT[ngT.length - 1] || tMax;
        ngD = ngArr
          .map((v, i) => `${i === 0 ? 'M' : 'L'}${(PAD.l + (ngT[i] / Math.max(1e-12, ntMax)) * pw).toFixed(1)},${yFn(v).toFixed(1)}`)
          .join(' ');
      }
      return { sig, color: col, d, ghostD, ngD, arr, isI };
    });

    const idxA = Math.min(times.length - 1, Math.max(0, Math.round(cursorAFrac * (times.length - 1))));
    const idxB = Math.min(times.length - 1, Math.max(0, Math.round(cursorBFrac * (times.length - 1))));
    const primary = paths[0];
    const vA = primary?.arr?.[idxA] ?? 0;
    const vB = primary?.arr?.[idxB] ?? 0;
    const dt = times[idxB] - times[idxA];

    return {
      tMin,
      tMax,
      yVMin,
      yVMax,
      yIMin,
      yIMax,
      currentColor,
      paths,
      cursorAx: PAD.l + cursorAFrac * pw,
      cursorBx: PAD.l + cursorBFrac * pw,
      dt,
      dv: vB - vA,
      primarySig: primary?.sig || probesToPlot[0],
    };
  }, [tran, baselineSpice, ngspiceCompare, probesToPlot, acCoupled, useSplitAxis, cursorAFrac, cursorBFrac, pw, ph, PAD.l, PAD.t]);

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
      color: SCOPE_COLORS[i % SCOPE_COLORS.length],
      d: (ac.magDb[sig] || []).map((v, k) => `${k === 0 ? 'M' : 'L'}${toX(freqs[k]).toFixed(1)},${toYG(v).toFixed(1)}`).join(' '),
    }));
    const phasePaths = acProbes.map((sig, i) => ({
      sig,
      color: SCOPE_COLORS[i % SCOPE_COLORS.length],
      d: (ac.phaseDeg[sig] || []).map((v, k) => `${k === 0 ? 'M' : 'L'}${toX(freqs[k]).toFixed(1)},${toYP(v).toFixed(1)}`).join(' '),
    }));

    return { freqs, gMin, gMax, pMin, pMax, hTop, hBot, yBotStart, gainPaths, phasePaths, toX, toYG };
  }, [ac, acProbes, pw, ph, PAD.l, PAD.t]);

  const extraModes = { EMI: '传导 EMI', STEP: '参数扫描', MC: '蒙特卡洛', SW_CYCLE: '开关振铃' };
  const activeExtraLabel = extraModes[mode] || null;

  return (
    <div className="es-panel" style={{ overflow: 'visible' }}>
      <div className="es-panel-header" ref={scopeMenuRef}>
        <div className="es-panel-title" style={{ overflow: 'visible', gap: 8 }}>
          <WaveSine size={14} color="var(--accent)" weight="bold" style={{ flexShrink: 0 }} />
          <div className="es-toolbar-inline" style={{ gap: 4 }}>
            <button type="button" className={`es-chip ${mode === 'TRAN' ? 'active' : ''}`} onClick={() => { setMode('TRAN'); setOpenScopeMenu(null); }}>
              <ChartLine size={12} /> 瞬态
            </button>
            <button type="button" className={`es-chip ${mode === 'AC' ? 'active' : ''}`} onClick={() => { setMode('AC'); setOpenScopeMenu(null); }}>
              <WaveSine size={12} /> 波特
            </button>
            <button type="button" className={`es-chip ${mode === 'FFT' ? 'active' : ''}`} onClick={() => { setMode('FFT'); setOpenScopeMenu(null); }}>
              <ChartBar size={12} /> FFT
            </button>
            <button type="button" className={`es-chip ${mode === 'FRA' ? 'active' : ''}`} onClick={() => { setMode('FRA'); setOpenScopeMenu(null); }}>
              <ChartLine size={12} /> 环路 FRA
            </button>

            <div className="es-pop-wrap">
              <button
                type="button"
                className={`es-chip ${activeExtraLabel || openScopeMenu === 'more' ? 'active' : ''}`}
                onClick={() => setOpenScopeMenu((m) => (m === 'more' ? null : 'more'))}
              >
                <SlidersHorizontal size={12} /> {activeExtraLabel || '更多分析'} <CaretDown size={10} />
              </button>
              {openScopeMenu === 'more' && (
                <div className="es-pop-menu up" style={{ minWidth: 180 }}>
                  <button
                    type="button"
                    className={`es-pop-item ${mode === 'EMI' ? 'active' : ''}`}
                    onClick={() => { setMode('EMI'); setOpenScopeMenu(null); }}
                  >
                    <span>传导 EMI (CISPR 32)</span>
                  </button>
                  <button
                    type="button"
                    className={`es-pop-item ${mode === 'STEP' ? 'active' : ''}`}
                    onClick={() => { setMode('STEP'); setOpenScopeMenu(null); }}
                  >
                    <span>参数扫描 (.STEP)</span>
                  </button>
                  <button
                    type="button"
                    className={`es-pop-item ${mode === 'MC' ? 'active' : ''}`}
                    onClick={() => { setMode('MC'); setOpenScopeMenu(null); }}
                  >
                    <span>蒙特卡洛良率 (.MC)</span>
                  </button>
                  {onRunSwitchingCycle && (
                    <>
                      <div className="es-pop-sep" />
                      <button
                        type="button"
                        className={`es-pop-item ${mode === 'SW_CYCLE' ? 'active' : ''}`}
                        disabled={simRunning}
                        onClick={() => {
                          onRunSwitchingCycle();
                          setMode('SW_CYCLE');
                          setOpenScopeMenu(null);
                        }}
                      >
                        <span>开关周期振铃 (ngspice)</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="es-toolbar-inline" style={{ gap: 6 }}>
          {onToggleProbe && availTranTraces.length > 0 && (
            <div className="es-pop-wrap">
              <button
                type="button"
                className={`es-chip ${openScopeMenu === 'probes' ? 'active' : ''}`}
                onClick={() => {
                  setProbeQuery('');
                  setOpenScopeMenu((m) => (m === 'probes' ? null : 'probes'));
                }}
                title="一键勾选全板任意节点电压或器件电流探针"
              >
                + 探针 ({probesToPlot.length})
              </button>
              {openScopeMenu === 'probes' && (
                <div className="es-pop-menu right up" style={{ minWidth: 256, maxHeight: 300, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {availTranTraces.length > 6 && (
                    <div style={{ padding: '2px 4px 4px' }}>
                      <input
                        className="es-input"
                        style={{ width: '100%', height: 26, fontSize: 11.5 }}
                        placeholder="筛选节点或电流探针..."
                        value={probeQuery}
                        onChange={(e) => setProbeQuery(e.target.value)}
                      />
                    </div>
                  )}
                  <div style={{ overflowY: 'auto', maxHeight: 230 }}>
                    {availTranTraces
                      .filter((sig) => !probeQuery.trim() || sig.toLowerCase().includes(probeQuery.trim().toLowerCase()))
                      .map((sig) => {
                        const isPicked = activeProbes.includes(sig) || probesToPlot.includes(sig);
                        const m = tran?.metrics?.[sig];
                        const valStr = m ? `${(m.avgSteady || 0).toFixed(2)}${sig.startsWith('I(') ? 'A' : 'V'}` : '';
                        return (
                          <button
                            key={sig}
                            type="button"
                            className={`es-pop-item ${isPicked ? 'active' : ''}`}
                            onClick={() => onToggleProbe(sig)}
                          >
                            <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {isPicked ? '✓ ' : ''}{sig}
                            </span>
                            {valStr && (
                              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                                {valStr}
                              </span>
                            )}
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
          )}

          {mode === 'TRAN' && (
            <>
              <button
                type="button"
                className={`es-chip ${dualAxis ? 'active' : ''}`}
                onClick={() => setDualAxis((v) => !v)}
                title="左右双 Y 轴：左轴电压(V)，右轴电流(A)"
              >
                双Y轴
              </button>
              <button
                type="button"
                className={`es-chip ${acCoupled ? 'active' : ''}`}
                onClick={() => setAcCoupled((v) => !v)}
                title="减去稳态直流偏置，放大显示毫伏级纹波"
              >
                AC 耦合
              </button>
            </>
          )}

          <div className="es-pop-wrap">
            <button
              type="button"
              className={`es-chip ${openScopeMenu === 'tools' || ngspiceCompare ? 'active' : ''}`}
              onClick={() => setOpenScopeMenu((m) => (m === 'tools' ? null : 'tools'))}
            >
              <span>工具</span>
              <CaretDown size={10} />
            </button>
            {openScopeMenu === 'tools' && (
              <div className="es-pop-menu right up" style={{ minWidth: 205 }}>
                {onCompareNgspice && (
                  <button
                    type="button"
                    className={`es-pop-item ${ngspiceCompare ? 'active' : ''}`}
                    disabled={simRunning}
                    onClick={() => {
                      onCompareNgspice();
                      setOpenScopeMenu(null);
                    }}
                    title={ngspiceInfo?.available ? `调用本地 ${ngspiceInfo.version} 编译内核并行交叉校验当前网表` : '调用 ngspice 编译内核交叉校验'}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: '50%',
                          background: ngspiceInfo?.available ? '#16a34a' : '#9ca3af',
                          display: 'inline-block',
                        }}
                      />
                      ngspice 实核对比
                    </span>
                  </button>
                )}
                {onCalibrateCsv && (
                  <label className="es-pop-item" style={{ cursor: 'pointer' }} title="上传实测示波器 CSV，自动反演拟合 ESR / 容值 DC-Bias 与负载">
                    <span>实测 CSV 校准...</span>
                    <input
                      type="file"
                      accept=".csv,.txt"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) onCalibrateCsv(f);
                        e.target.value = '';
                        setOpenScopeMenu(null);
                      }}
                    />
                  </label>
                )}
                {baselineSpice && (
                  <button
                    type="button"
                    className="es-pop-item"
                    onClick={() => {
                      onClearBaseline();
                      setOpenScopeMenu(null);
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <Eraser size={12} /> 清除调参对比虚线
                    </span>
                  </button>
                )}
                <div className="es-pop-sep" />
                <button
                  type="button"
                  className="es-pop-item"
                  onClick={() => {
                    exportCsv();
                    setOpenScopeMenu(null);
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <DownloadSimple size={12} /> 导出波形 CSV
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {swCycleResult?.available && mode === 'SW_CYCLE' && (
        <div
          className="mono"
          style={{
            padding: '4px 10px',
            background: 'rgba(29, 78, 216, 0.08)',
            borderBottom: '1px solid var(--border)',
            fontSize: 10.5,
            color: 'var(--accent)',
            fontWeight: 600,
          }}
        >
          {swCycleResult.summary}
        </div>
      )}

      {ngspiceCompare && (
        <div
          className="mono"
          style={{
            padding: '4px 10px',
            background: ngspiceCompare.ngspiceAvailable ? 'rgba(22, 163, 74, 0.08)' : 'rgba(234, 179, 8, 0.1)',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 10.5,
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ color: ngspiceCompare.ngspiceAvailable ? 'var(--pass)' : 'var(--warn)', fontWeight: 600 }}>
            {ngspiceCompare.summary}
            {ngspiceCompare.opComparison?.slice(0, 3).map((c) => ` | ${c.node}: ${c.mnaV}V vs ${c.ngspiceV}V`).join('')}
          </span>
          {onClearNgspiceCompare && (
            <button type="button" className="es-chip" onClick={onClearNgspiceCompare}>
              收起对比
            </button>
          )}
        </div>
      )}

      {calResult && (
        <div
          className="mono"
          style={{
            padding: '4px 10px',
            background: 'rgba(13, 148, 136, 0.08)',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 10.5,
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ color: 'var(--pass)', fontWeight: 600 }}>
            Sim-to-Real 校准 ({calResult.signalName}): RMSE {calResult.rmseBeforeMv}mV -&gt; {calResult.rmseAfterMv}mV (-{calResult.improvementPct}%) | ESRx{calResult.fittedParams?.esrScale} C_effx{calResult.fittedParams?.capScale}
          </span>
          {onApplyCalibratedNetlist && (
            <button type="button" className="es-chip active" onClick={onApplyCalibratedNetlist}>
              应用校准网表
            </button>
          )}
        </div>
      )}

      {/* Mode Readout Bar */}
      {mode === 'TRAN' && tranRender && !allFlatZero && (
        <div className="es-scope-readout">
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            {probesToPlot.map((sig, i) => {
              const m = tran?.metrics?.[sig] || {};
              const isCur = sig.startsWith('I(');
              const uMain = isCur ? 'A' : 'V';
              const uSub = isCur ? 'mA' : 'mV';
              const dotCol = SCOPE_COLORS[i % SCOPE_COLORS.length];
              return (
                <span key={sig} className="mono" style={{ color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: dotCol, display: 'inline-block' }} />
                  <span style={{ fontWeight: 600 }}>{sig}</span>
                  <span style={{ color: 'var(--text-secondary)' }}>{acCoupled ? 'AC' : `${m.avgSteady?.toFixed(3)}${uMain}`}</span>
                  <span style={{ color: 'var(--text-muted)' }}>纹波 {(m.vppRipple * 1000 || 0).toFixed(1)}{uSub}</span>
                  {m.freqHz > 0 ? <span style={{ color: 'var(--text-muted)' }}>f={fmtFreq(m.freqHz)}</span> : null}
                </span>
              );
            })}
          </div>
          <div className="mono" style={{ color: 'var(--text-muted)' }}>
            Δt={fmtTime(tranRender.dt)}   ΔY={tranRender.dv.toFixed(acCoupled ? 4 : 3)}
            {Math.abs(tranRender.dt) > 1e-12 ? `   1/|Δt|=${fmtFreq(1 / Math.abs(tranRender.dt))}` : ''}
          </div>
        </div>
      )}

      {mode === 'AC' && acRender && (
        <div className="es-scope-readout" style={{ justifyContent: 'flex-start', gap: 14 }}>
          {acProbes.map((sig, i) => {
            const m = ac?.metrics?.[sig] || {};
            const dotCol = SCOPE_COLORS[i % SCOPE_COLORS.length];
            return (
              <span key={sig} className="mono" style={{ color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: dotCol, display: 'inline-block' }} />
                <strong>CH{i + 1} {sig}</strong> DC={m.dcGainDb}dB | f(-3dB)={fmtFreq(m.bw3dbHz)} | Peak={m.peakGainDb}dB @ {fmtFreq(m.peakFreqHz)}
                {m.phaseMarginDeg ? ` | PM=${m.phaseMarginDeg}°` : ''}
              </span>
            );
          })}
        </div>
      )}

      {mode === 'FFT' && (
        <div
          style={{
            padding: '4px 10px',
            background: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            gap: 14,
            fontSize: 10.5,
            flexWrap: 'wrap',
          }}
        >
          {probesToPlot.map((sig, i) => {
            const pkHz = tran?.fft?.peakFreqHz?.[sig] || 0;
            const vals = tran?.fft?.magDbv?.[sig] || [];
            const maxDbv = vals.length ? Math.max(...vals) : -120;
            const dotCol = SCOPE_COLORS[i % SCOPE_COLORS.length];
            return (
              <span key={sig} className="mono" style={{ color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: dotCol, display: 'inline-block' }} />
                <strong>CH{i + 1} {sig}</strong> 主谐波={pkHz > 0 ? fmtFreq(pkHz) : '直流稳态'} | 峰值={maxDbv.toFixed(1)} dBV
              </span>
            );
          })}
        </div>
      )}

      {mode === 'FRA' && (
        <div
          style={{
            padding: '4px 10px',
            background: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            fontSize: 10.5,
            flexWrap: 'wrap',
          }}
        >
          <div className="mono" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            {loopStability ? (
              <>
                <span className={`es-badge ${loopStability.status}`}>{loopStability.status}</span>
                {loopStability.regulatorDes && (
                  <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                    [{loopStability.regulatorDes}]
                  </span>
                )}
                {loopStability.solverBackend && (
                  <span className="es-badge PASS" style={{ fontSize: 9.5 }}>
                    {loopStability.solverBackend.startsWith('ngspice') ? 'ngspice-AC' : '解析环路'}
                  </span>
                )}
                <span>拓扑={loopStability.topology}</span>
                <span>穿越频率 f_c={fmtFreq(loopStability.crossoverHz)}</span>
                <span style={{ color: loopStability.phaseMarginDeg >= 45 ? 'var(--pass)' : 'var(--warn)', fontWeight: 700 }}>
                  相位裕度 PM={loopStability.phaseMarginDeg}°
                </span>
                <span>增益裕度 GM={loopStability.gainMarginDb} dB</span>
                <span style={{ color: 'var(--text-muted)' }}>f_LC={fmtFreq(loopStability.fLcHz)}</span>
                {loopStability.loadStep?.supported && (
                  <span style={{ color: loopStability.loadStep.pass ? 'var(--pass)' : 'var(--warn)' }}>
                    阶跃跌落 {loopStability.loadStep.droopMv}mV ({loopStability.loadStep.droopPct}%) / 过冲 {loopStability.loadStep.overshootMv}mV / 恢复 {loopStability.loadStep.settlingTimeUs}us
                  </span>
                )}
                {onRunTdFra && (
                  <button
                    type="button"
                    className={`es-chip ${tdFraResult ? 'active' : ''}`}
                    onClick={onRunTdFra}
                    disabled={simRunning}
                    title="执行多频点真实瞬态正弦注入与单音正交 DFT 提取开环幅相点"
                  >
                    {tdFraResult ? `时域注入(${tdFraResult.pointCount}点)` : '时域注入扫频'}
                  </button>
                )}
              </>
            ) : (
              <span style={{ color: 'var(--text-muted)' }}>等待运行环路频率响应分析 (FRA)</span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>总线时序:</span>
            <select
              className="es-select"
              style={{ height: 21, fontSize: 10, width: 112 }}
              value={busTypeSel}
              onChange={(e) => {
                const bt = e.target.value;
                setBusTypeSel(bt);
                if (onRunBusTiming) onRunBusTiming(bt, pullupSel);
              }}
            >
              <option value="I2C_FAST">I2C 400kHz</option>
              <option value="I2C_FM_PLUS">I2C Fm+ 1MHz</option>
              <option value="SPI_20M">SPI 20MHz</option>
            </select>
            <select
              className="es-select"
              style={{ height: 21, fontSize: 10, width: 70 }}
              value={pullupSel}
              onChange={(e) => {
                const rp = Number(e.target.value);
                setPullupSel(rp);
                if (onRunBusTiming) onRunBusTiming(busTypeSel, rp);
              }}
            >
              <option value={10000}>10kΩ</option>
              <option value={4700}>4.7kΩ</option>
              <option value={2200}>2.2kΩ</option>
              <option value={1000}>1kΩ</option>
            </select>
            {busTiming && (
              <span className="mono" style={{ fontSize: 10, color: busTiming.status === 'PASS' ? 'var(--pass)' : 'var(--crit)', fontWeight: 600 }}>
                tr={busTiming.riseTimeNs}ns/{busTiming.maxRiseNs}ns ({busTiming.status}, 建议 {busTiming.recommendedPullupOhm}Ω)
              </span>
            )}
          </div>
        </div>
      )}

      {mode === 'EMI' && (
        <div
          style={{
            padding: '4px 10px',
            background: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            fontSize: 10.5,
            flexWrap: 'wrap',
          }}
        >
          <div className="mono" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {emiResult ? (
              <>
                <span style={{ fontWeight: 700 }}>CISPR 32 Class B (150kHz-30MHz):</span>
                <span>峰值={emiResult.peakDbuv}dBuV @ {emiResult.peakFreqKhz}kHz</span>
                <span>裕量={emiResult.marginDb >= 0 ? `+${emiResult.marginDb}` : emiResult.marginDb}dB</span>
                <span className={`es-badge ${emiResult.status}`}>{emiResult.status}</span>
              </>
            ) : (
              <span>暂无传导 EMI 扫描结果</span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {esdResult && (
              <span className="mono" style={{ fontSize: 10.5 }}>
                ESD 8kV 钳位={esdResult.vClampPeakV}V | {esdResult.energyMj}mJ{' '}
                <span className={`es-badge ${esdResult.status}`}>{esdResult.status}</span>
              </span>
            )}
            {onRunEsdTest && (
              <button type="button" className="es-chip active" onClick={onRunEsdTest} disabled={simRunning}>
                IEC 8kV ESD 浪涌
              </button>
            )}
          </div>
        </div>
      )}

      {mode === 'STEP' && (
        <div
          style={{
            padding: '4px 10px',
            background: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 11,
          }}
        >
          <span>扫描元件:</span>
          <input className="es-input" style={{ width: 72 }} value={stepTarget} onChange={(e) => setStepTarget(e.target.value)} />
          <span>起始值:</span>
          <input className="es-input" style={{ width: 64 }} value={stepStart} onChange={(e) => setStepStart(e.target.value)} />
          <span>终止值:</span>
          <input className="es-input" style={{ width: 64 }} value={stepStop} onChange={(e) => setStepStop(e.target.value)} />
          <select className="es-select" style={{ height: 24, padding: '0 6px', fontSize: 11 }} value={stepDomain} onChange={(e) => setStepDomain(e.target.value)}>
            <option value="TRAN">时域瞬态</option>
            <option value="AC">频域幅频</option>
          </select>
          <button
            type="button"
            className="es-tbtn es-tbtn-primary"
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
            <Play size={10} weight="fill" /> 运行扫描簇
          </button>
        </div>
      )}

      {mode === 'MC' && (
        <div
          style={{
            padding: '4px 10px',
            background: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>高斯阻容容差抽样次数:</span>
            <select className="es-select" style={{ height: 24, padding: '0 6px', fontSize: 11 }} value={mcCount} onChange={(e) => setMcCount(Number(e.target.value))}>
              <option value={20}>20 次</option>
              <option value={30}>30 次</option>
              <option value={50}>50 次</option>
            </select>
            <button
              type="button"
              className="es-tbtn es-tbtn-primary"
              disabled={simRunning}
              onClick={() => onRunMonteCarlo(mcCount)}
            >
              <Play size={10} weight="fill" /> 执行蒙特卡洛良率仿真
            </button>
          </div>
          {mc && (
            <span className="mono" style={{ color: 'var(--pass)' }}>
              {mc.kpiName}: μ={mc.kpiMean.toFixed(3)} | σ={mc.kpiStd.toFixed(4)} | Range=[{mc.kpiMin.toFixed(3)}, {mc.kpiMax.toFixed(3)}]
            </span>
          )}
        </div>
      )}

      {/* Cohesive 1:1 Pixel Plot Viewport */}
      <div
        ref={plotRef}
        style={{ flex: 1, minHeight: 0, background: 'var(--scope-bg)', position: 'relative', overflow: 'hidden' }}
        onMouseMove={handleSvgPointerMove}
        onMouseUp={() => setDraggingCursor(null)}
        onMouseLeave={() => {
          setDraggingCursor(null);
          setHoverFrac(null);
        }}
      >
        {mode === 'TRAN' && tranRender && (
          <svg
            ref={svgRef}
            width={W}
            height={H}
            viewBox={`0 0 ${W} ${H}`}
            style={{ display: 'block', width: '100%', height: '100%' }}
          >
            {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
              const y = PAD.t + f * ph;
              const valV = tranRender.yVMax - f * (tranRender.yVMax - tranRender.yVMin);
              const valI = tranRender.yIMax - f * (tranRender.yIMax - tranRender.yIMin);
              return (
                <g key={idx}>
                  <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="var(--scope-grid)" strokeWidth="1" />
                  <text x={PAD.l - 6} y={y + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="9.5" fontFamily="Consolas">
                    {acCoupled
                      ? Math.abs(valV) >= 1.0
                        ? `${valV.toFixed(1)}V`
                        : `${(valV * 1000).toFixed(1)}mV`
                      : `${valV.toFixed(2)}V`}
                  </text>
                  {useSplitAxis && (
                    <text x={W - PAD.r + 6} y={y + 3.5} textAnchor="start" fill={tranRender.currentColor} fontSize="9.5" fontFamily="Consolas">
                      {`${valI.toFixed(2)}A`}
                    </text>
                  )}
                </g>
              );
            })}
            {[0, 0.2, 0.4, 0.6, 0.8, 1].map((f, idx) => {
              const x = PAD.l + f * pw;
              const tVal = tranRender.tMin + f * (tranRender.tMax - tranRender.tMin);
              return (
                <g key={idx}>
                  <line x1={x} y1={PAD.t} x2={x} y2={H - PAD.b} stroke="var(--scope-grid)" strokeWidth="1" />
                  <text x={x} y={H - 8} textAnchor="middle" fill="var(--scope-axis)" fontSize="10" fontFamily="Consolas">
                    {fmtTime(tVal)}
                  </text>
                </g>
              );
            })}

            {tranRender.paths.map((p) => (
              <g key={p.sig}>
                {p.ghostD && (
                  <path d={p.ghostD} fill="none" stroke={p.color} strokeWidth="1.3" strokeDasharray="4 4" opacity="0.40" />
                )}
                {p.ngD && (
                  <path d={p.ngD} fill="none" stroke={p.color} strokeWidth="1.5" strokeDasharray="2 3" opacity="0.82" />
                )}
                <path d={p.d} fill="none" stroke={p.color} strokeWidth="1.85" />
              </g>
            ))}

            <g style={{ cursor: 'ew-resize' }} onMouseDown={() => setDraggingCursor('A')}>
              <line x1={tranRender.cursorAx} y1={PAD.t} x2={tranRender.cursorAx} y2={H - PAD.b} stroke="var(--scope-cursor-a)" strokeWidth="1" strokeOpacity="0.72" strokeDasharray="3 3" />
              <rect x={tranRender.cursorAx - 7} y={PAD.t} width="14" height="13" rx="4" fill="var(--scope-cursor-a)" />
              <text x={tranRender.cursorAx} y={PAD.t + 9.5} textAnchor="middle" fill="#fff" fontSize="8.5" fontFamily="Consolas" fontWeight="bold">
                A
              </text>
            </g>
            <g style={{ cursor: 'ew-resize' }} onMouseDown={() => setDraggingCursor('B')}>
              <line x1={tranRender.cursorBx} y1={PAD.t} x2={tranRender.cursorBx} y2={H - PAD.b} stroke="var(--scope-cursor-b)" strokeWidth="1" strokeOpacity="0.72" strokeDasharray="3 3" />
              <rect x={tranRender.cursorBx - 7} y={PAD.t} width="14" height="13" rx="4" fill="var(--scope-cursor-b)" />
              <text x={tranRender.cursorBx} y={PAD.t + 9.5} textAnchor="middle" fill="#fff" fontSize="8.5" fontFamily="Consolas" fontWeight="bold">
                B
              </text>
            </g>

            {hoverFrac !== null && (
              <line
                x1={PAD.l + hoverFrac * pw}
                y1={PAD.t}
                x2={PAD.l + hoverFrac * pw}
                y2={H - PAD.b}
                stroke="var(--scope-crosshair)"
                strokeWidth="1"
              />
            )}
          </svg>
        )}

        {mode === 'TRAN' && allFlatZero && (
          <div className="es-scope-empty">
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
              当前节点暂未捕获到瞬态交流或阶跃波动
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', maxWidth: 460 }}>
              请在原理图中点选电源输出轨或开关节点，或切换频域分析查看系统响应。
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
              <button type="button" className="es-btn" style={{ height: 28, fontSize: 11.5 }} onClick={() => setMode('AC')}>
                查看波特图 (AC)
              </button>
              <button type="button" className="es-btn-primary" style={{ height: 28, fontSize: 11.5 }} onClick={() => setMode('FRA')}>
                查看环路稳定性 (FRA)
              </button>
            </div>
          </div>
        )}

        {mode === 'TRAN' && tranRender && hoverFrac !== null && (
          <div
            className="mono"
            style={{
              position: 'absolute',
              top: 6,
              right: useSplitAxis ? 56 : 12,
              padding: '3px 8px',
              borderRadius: 3,
              background: 'var(--scope-hud-bg)',
              border: '1px solid var(--scope-hud-border)',
              color: 'var(--scope-hud-fg)',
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
                  <span style={{ color: 'var(--text-muted)' }}>t={fmtTime(tran.timeS[idx])}</span>
                  {tranRender.paths.map((p) => (
                    <span key={p.sig} style={{ color: p.color, fontWeight: 600 }}>
                      {p.sig}={(p.arr?.[idx] ?? 0).toFixed(acCoupled ? 4 : 3)}
                    </span>
                  ))}
                </>
              );
            })()}
          </div>
        )}

        {mode === 'AC' && acRender && (
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', width: '100%', height: '100%' }}>
            {[0, 0.5, 1].map((f, i) => {
              const y = PAD.t + f * acRender.hTop;
              const db = acRender.gMax - f * (acRender.gMax - acRender.gMin);
              return (
                <g key={i}>
                  <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="var(--scope-grid)" />
                  <text x={PAD.l - 6} y={y + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="10" fontFamily="Consolas">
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
                  <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="var(--scope-grid)" />
                  <text x={PAD.l - 6} y={y + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="10" fontFamily="Consolas">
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
                  <line x1={x} y1={PAD.t} x2={x} y2={H - PAD.b} stroke="var(--scope-grid)" />
                  <text x={x} y={H - 8} textAnchor="middle" fill="var(--scope-axis)" fontSize="10" fontFamily="Consolas">
                    {fmtFreq(fq)}
                  </text>
                </g>
              );
            })}
            {acRender.gainPaths.map((p) => (
              <path key={`g-${p.sig}`} d={p.d} fill="none" stroke={p.color} strokeWidth="1.9" />
            ))}
            {acRender.phasePaths.map((p) => (
              <path key={`p-${p.sig}`} d={p.d} fill="none" stroke={p.color} strokeWidth="1.4" strokeDasharray="5 3" />
            ))}
            {hoverFrac !== null && (
              <line
                x1={PAD.l + hoverFrac * pw}
                y1={PAD.t}
                x2={PAD.l + hoverFrac * pw}
                y2={H - PAD.b}
                stroke="var(--scope-crosshair)"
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
              top: 6,
              right: 12,
              padding: '3px 8px',
              borderRadius: 3,
              background: 'var(--scope-hud-bg)',
              border: '1px solid var(--scope-hud-border)',
              color: 'var(--scope-hud-fg)',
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
                  <span style={{ color: 'var(--text-muted)' }}>f={fmtFreq(ac.freqHz[idx])}</span>
                  {acProbes.map((sig, i) => (
                    <span key={sig} style={{ color: SCOPE_COLORS[i % SCOPE_COLORS.length], fontWeight: 600 }}>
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

        {mode === 'EMI' && (
          <EmiSvg emi={emiResult} W={W} H={H} PAD={PAD} pw={pw} ph={ph} />
        )}

        {mode === 'FRA' && (
          <FraSvg loopStability={loopStability} tdFraResult={tdFraResult} W={W} H={H} PAD={PAD} pw={pw} ph={ph} />
        )}

        {mode === 'STEP' && (
          <SweepSvg sweep={sweep} W={W} H={H} PAD={PAD} pw={pw} ph={ph} />
        )}

        {mode === 'MC' && (
          <MonteCarloSvg mc={mc} W={W} H={H} PAD={PAD} pw={pw} ph={ph} />
        )}

        {mode === 'SW_CYCLE' && (
          <SwCycleSvg swCycle={swCycleResult} W={W} H={H} PAD={PAD} pw={pw} ph={ph} />
        )}
      </div>
    </div>
  );
}

function SwCycleSvg({ swCycle, W, H, PAD, pw, ph }) {
  const times = swCycle?.timeS || [];
  const swV = swCycle?.traces?.['V(SW)'] || [];
  const ilA = swCycle?.traces?.['I(L1)'] || [];
  if (!times.length || !swV.length) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--scope-axis)', fontSize: 12 }}>
        点击上方「开关周期」启动 ngspice-44.2 逐周期 MOSFET 开关与 SW 振铃仿真
      </div>
    );
  }
  const tMin = times[0];
  const tMax = times[times.length - 1] || 1e-6;
  const vMin = Math.min(-0.8, ...swV);
  const vMax = Math.max(13.0, ...swV) + 0.8;
  const iMin = Math.min(0, ...ilA) - 0.1;
  const iMax = Math.max(0.5, ...ilA) + 0.2;
  const toX = (t) => PAD.l + ((t - tMin) / Math.max(1e-12, tMax - tMin)) * pw;
  const toYV = (v) => PAD.t + (1 - (v - vMin) / Math.max(0.5, vMax - vMin)) * ph;
  const toYI = (i) => PAD.t + (1 - (i - iMin) / Math.max(0.2, iMax - iMin)) * ph;
  const dSw = swV.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(times[i]).toFixed(1)},${toYV(v).toFixed(1)}`).join(' ');
  const dIl = ilA.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(times[i]).toFixed(1)},${toYI(v).toFixed(1)}`).join(' ');

  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', width: '100%', height: '100%' }}>
      {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
        const y = PAD.t + f * ph;
        const vLbl = vMax - f * (vMax - vMin);
        const iLbl = iMax - f * (iMax - iMin);
        return (
          <g key={idx}>
            <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="var(--scope-grid)" />
            <text x={PAD.l - 6} y={y + 3.5} textAnchor="end" fill="var(--ch1)" fontSize="9.5" fontFamily="Consolas">
              {vLbl.toFixed(1)}V
            </text>
            <text x={W - PAD.r + 6} y={y + 3.5} textAnchor="start" fill="var(--ch3)" fontSize="9.5" fontFamily="Consolas">
              {iLbl.toFixed(2)}A
            </text>
          </g>
        );
      })}
      {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
        const x = PAD.l + f * pw;
        const tVal = tMin + f * (tMax - tMin);
        return (
          <text key={`t-${idx}`} x={x} y={H - 8} textAnchor="middle" fill="var(--scope-axis)" fontSize="9.5" fontFamily="Consolas">
            {fmtTime(tVal)}
          </text>
        );
      })}
      <path d={dSw} fill="none" stroke="var(--ch1)" strokeWidth="1.6" />
      <path d={dIl} fill="none" stroke="var(--ch3)" strokeWidth="1.5" />
      <text x={PAD.l + 10} y={PAD.t + 12} fill="var(--ch1)" fontSize="10" fontFamily="Consolas" fontWeight="bold">
        V(SW) 开关节点振铃 (峰值 {swCycle.swPeakV}V / +{swCycle.swOvershootPct}%)
      </text>
      <text x={W - PAD.r - 10} y={PAD.t + 12} textAnchor="end" fill="var(--ch3)" fontSize="10" fontFamily="Consolas" fontWeight="bold">
        I(L1) 三角电流纹波 ({swCycle.ilRippleApp}App)
      </text>
    </svg>
  );
}

function SweepSvg({ sweep, W, H, PAD, pw, ph }) {
  if (!sweep?.curves?.length) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--scope-axis)', fontSize: 12 }}>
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
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', width: '100%', height: '100%' }}>
      {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => (
        <line key={`h-${idx}`} x1={PAD.l} y1={PAD.t + f * ph} x2={W - PAD.r} y2={PAD.t + f * ph} stroke="var(--scope-grid)" />
      ))}
      {curves.map((c, idx) => {
        const col = SWEEP_COLORS[idx % SWEEP_COLORS.length];
        const d = (c.y || []).map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(c.x[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
        return (
          <g key={idx}>
            <path d={d} fill="none" stroke={col} strokeWidth="1.8" />
            <text x={PAD.l + 12 + idx * 125} y={PAD.t + 14} fill={col} fontSize="10.5" fontFamily="Consolas" fontWeight="bold">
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
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--scope-axis)', fontSize: 12 }}>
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
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', width: '100%', height: '100%' }}>
      {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => (
        <line key={`mc-g-${idx}`} x1={PAD.l} y1={PAD.t + f * ph} x2={PAD.l + leftW} y2={PAD.t + f * ph} stroke="var(--scope-grid)" />
      ))}
      <polygon points={envPoly} fill="rgba(2, 132, 199, 0.14)" stroke="var(--ch2)" strokeWidth="0.9" />
      <path d={meanPath} fill="none" stroke="var(--ch2)" strokeWidth="1.9" />
      <text x={PAD.l + 10} y={PAD.t + 14} fill="var(--ch2)" fontSize="10.5" fontFamily="Consolas" fontWeight="bold">
        {mc.signal} ({mc.runs} Runs 包络带 + 均值)
      </text>

      <text x={histX0} y={PAD.t + 14} fill="var(--ch1)" fontSize="10.5" fontFamily="Consolas" fontWeight="bold">
        良率分布直方图 ({mc.kpiName})
      </text>
      {bins.map((b, idx) => {
        const bw = histW / Math.max(1, bins.length) - 3;
        const bh = (b.count / maxCnt) * (ph - 26);
        const bx = histX0 + idx * (bw + 3);
        const by = PAD.t + ph - bh;
        return (
          <g key={idx}>
            <rect x={bx} y={by} width={Math.max(4, bw)} height={bh} rx="1" fill="rgba(217, 119, 6, 0.45)" stroke="var(--ch1)" strokeWidth="0.8" />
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
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--scope-axis)', fontSize: 12 }}>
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
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', width: '100%', height: '100%' }}>
      {[-100, -60, -20, 0].map((db) => (
        <g key={db}>
          <line x1={PAD.l} y1={toY(db)} x2={W - PAD.r} y2={toY(db)} stroke="var(--scope-grid)" />
          <text x={PAD.l - 6} y={toY(db) + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="10" fontFamily="Consolas">
            {db}dBV
          </text>
        </g>
      ))}
      {[0.1, 0.3, 0.5, 0.7, 0.9].map((fr, idx) => (
        <g key={idx}>
          <line x1={PAD.l + fr * pw} y1={PAD.t} x2={PAD.l + fr * pw} y2={H - PAD.b} stroke="var(--scope-grid)" />
          <text x={PAD.l + fr * pw} y={H - 8} textAnchor="middle" fill="var(--scope-axis)" fontSize="10" fontFamily="Consolas">
            {fmtFreq(fr * fMax)}
          </text>
        </g>
      ))}
      {probes.map((sig, pIdx) => {
        const vals = fft.magDbv?.[sig] || [];
        if (!vals.length) return null;
        const col = SCOPE_COLORS[pIdx % SCOPE_COLORS.length];
        const d = vals.map((db, i) => `${i === 0 ? 'M' : 'L'}${toX(freqs[i]).toFixed(1)},${toY(db).toFixed(1)}`).join(' ');
        const pkF = fft.peakFreqHz?.[sig] || 0;
        return (
          <g key={sig}>
            <path d={d} fill="none" stroke={col} strokeWidth="1.8" />
            {pkF > 0 && (
              <circle cx={toX(pkF)} cy={toY(Math.max(...vals))} r="3" fill={col} />
            )}
          </g>
        );
      })}
    </svg>
  );
}

function EmiSvg({ emi, W, H, PAD, pw, ph }) {
  const freqs = emi?.freqKhz || [];
  if (!freqs.length) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--scope-axis)', fontSize: 12 }}>
        暂无传导 EMI 数据
      </div>
    );
  }
  const fMinL = Math.log10(150);
  const fMaxL = Math.log10(30000);
  const dbMin = 15;
  const dbMax = 88;
  const toX = (fk) => PAD.l + ((Math.log10(Math.max(150, fk)) - fMinL) / (fMaxL - fMinL)) * pw;
  const toY = (db) => PAD.t + (1 - (Math.min(dbMax, Math.max(dbMin, db)) - dbMin) / (dbMax - dbMin)) * ph;
  const emiD = (emi.emiDbuv || []).map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(freqs[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
  const limD = (emi.limitDbuv || []).map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(freqs[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');

  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', width: '100%', height: '100%' }}>
      {[20, 40, 56, 66, 80].map((db) => (
        <g key={db}>
          <line x1={PAD.l} y1={toY(db)} x2={W - PAD.r} y2={toY(db)} stroke="var(--scope-grid)" />
          <text x={PAD.l - 6} y={toY(db) + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="9.5" fontFamily="Consolas">
            {db}dBuV
          </text>
        </g>
      ))}
      {[150, 500, 1000, 5000, 15000, 30000].map((fk) => (
        <g key={fk}>
          <line x1={toX(fk)} y1={PAD.t} x2={toX(fk)} y2={H - PAD.b} stroke="var(--scope-grid)" />
          <text x={toX(fk)} y={H - 8} textAnchor="middle" fill="var(--scope-axis)" fontSize="9.5" fontFamily="Consolas">
            {fk >= 1000 ? `${fk / 1000}MHz` : `${fk}kHz`}
          </text>
        </g>
      ))}
      <path d={limD} fill="none" stroke="var(--crit)" strokeWidth="1.4" strokeDasharray="5 4" />
      <path d={emiD} fill="none" stroke="var(--ch1)" strokeWidth="2.0" />
      <text x={W - PAD.r - 8} y={PAD.t + 14} textAnchor="end" fill="var(--crit)" fontSize="10" fontFamily="Consolas">
        CISPR 32 Class B QP Limit
      </text>
    </svg>
  );
}

function FraSvg({ loopStability, tdFraResult = null, W, H, PAD, pw, ph }) {
  const freqs = loopStability?.freqHz || [];
  const mags = loopStability?.magDb || [];
  const phs = loopStability?.phaseDeg || [];
  if (!freqs.length) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--scope-axis)', fontSize: 12 }}>
        暂无 FRA 环路波特图数据
      </div>
    );
  }
  const fMinL = Math.log10(Math.max(10, freqs[0]));
  const fMaxL = Math.log10(Math.max(100, freqs[freqs.length - 1]));
  const magMin = -45;
  const magMax = 55;
  const phMin = -210;
  const phMax = 30;
  const rPad = Math.max(42, PAD.r);
  const plotW = Math.max(80, W - PAD.l - rPad);
  const toX = (f) => PAD.l + ((Math.log10(Math.max(10, f)) - fMinL) / Math.max(1e-6, fMaxL - fMinL)) * plotW;
  const toYM = (db) => PAD.t + (1 - (Math.min(magMax, Math.max(magMin, db)) - magMin) / (magMax - magMin)) * ph;
  const toYP = (deg) => PAD.t + (1 - (Math.min(phMax, Math.max(phMin, deg)) - phMin) / (phMax - phMin)) * ph;

  const magPath = mags.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(freqs[i]).toFixed(1)},${toYM(v).toFixed(1)}`).join(' ');
  const phPath = phs.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(freqs[i]).toFixed(1)},${toYP(v).toFixed(1)}`).join(' ');
  const xFc = toX(Math.max(freqs[0], loopStability.crossoverHz || 1e3));

  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', width: '100%', height: '100%' }}>
      {[-40, -20, 0, 20, 40].map((db) => (
        <g key={`m-${db}`}>
          <line
            x1={PAD.l}
            y1={toYM(db)}
            x2={W - rPad}
            y2={toYM(db)}
            stroke={db === 0 ? 'var(--pass)' : 'var(--scope-grid)'}
            strokeDasharray={db === 0 ? '4 3' : undefined}
          />
          <text x={PAD.l - 6} y={toYM(db) + 3.5} textAnchor="end" fill="var(--ch2)" fontSize="9.5" fontFamily="Consolas">
            {db}dB
          </text>
        </g>
      ))}
      {[-180, -135, -90, -45, 0].map((deg) => (
        <text key={`p-${deg}`} x={W - rPad + 6} y={toYP(deg) + 3.5} textAnchor="start" fill="var(--ch1)" fontSize="9.5" fontFamily="Consolas">
          {deg}°
        </text>
      ))}
      {[10, 100, 1000, 10000, 100000, 1000000].map((f) => (
        <g key={`f-${f}`}>
          <line x1={toX(f)} y1={PAD.t} x2={toX(f)} y2={H - PAD.b} stroke="var(--scope-grid)" />
          <text x={toX(f)} y={H - 8} textAnchor="middle" fill="var(--scope-axis)" fontSize="9.5" fontFamily="Consolas">
            {fmtFreq(f)}
          </text>
        </g>
      ))}
      <line x1={PAD.l} y1={toYP(-180)} x2={W - rPad} y2={toYP(-180)} stroke="var(--crit)" strokeWidth="1" strokeDasharray="3 3" opacity="0.6" />
      <line x1={xFc} y1={PAD.t} x2={xFc} y2={H - PAD.b} stroke="var(--pass)" strokeWidth="1.2" strokeDasharray="4 3" />
      <path d={magPath} fill="none" stroke="var(--ch2)" strokeWidth="2.0" />
      <path d={phPath} fill="none" stroke="var(--ch1)" strokeWidth="1.6" strokeDasharray="5 3" />
      {(tdFraResult?.tdFreqHz || []).map((tf, i) => (
        <g key={`td-${i}`}>
          <circle cx={toX(tf)} cy={toYM(tdFraResult.tdMagDb?.[i] ?? 0)} r="3.4" fill="var(--pass)" stroke="#ffffff" strokeWidth="1" />
        </g>
      ))}
      <text
        x={xFc > W - rPad - 180 ? xFc - 6 : xFc + 6}
        y={PAD.t + 14}
        textAnchor={xFc > W - rPad - 180 ? 'end' : 'start'}
        fill="var(--pass)"
        fontSize="10"
        fontFamily="Consolas"
        fontWeight="bold"
      >
        fc={fmtFreq(loopStability.crossoverHz)} PM={loopStability.phaseMarginDeg}°{tdFraResult ? ` | TD-FRA(${tdFraResult.pointCount})` : ''}
      </text>
    </svg>
  );
}
