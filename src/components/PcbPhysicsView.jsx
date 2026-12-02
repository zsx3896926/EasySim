import React, { useEffect, useRef, useState } from 'react';
import { Fire, Lightning, Play, Stack } from '@phosphor-icons/react';

const round1 = (v) => Math.round(v * 10) / 10;

function thermalColor(u) {
  const t = Math.min(1, Math.max(0, u));
  if (t < 0.25) {
    const k = t / 0.25;
    return [Math.round(14 + k * 58), Math.round(18 + k * 14), Math.round(52 + k * 78)];
  }
  if (t < 0.55) {
    const k = (t - 0.25) / 0.3;
    return [Math.round(72 + k * 135), Math.round(32 + k * 34), Math.round(130 - k * 48)];
  }
  if (t < 0.82) {
    const k = (t - 0.55) / 0.27;
    return [Math.round(207 + k * 42), Math.round(66 + k * 98), Math.round(82 - k * 58)];
  }
  const k = (t - 0.82) / 0.18;
  return [252, Math.round(164 + k * 84), Math.round(24 + k * 140)];
}

function pdnColor(u) {
  const t = Math.min(1, Math.max(0, u));
  if (t < 0.4) {
    const k = t / 0.4;
    return [Math.round(10 + k * 16), Math.round(48 + k * 135), Math.round(88 + k * 125)];
  }
  if (t < 0.75) {
    const k = (t - 0.4) / 0.35;
    return [Math.round(26 + k * 215), Math.round(183 - k * 30), Math.round(213 - k * 165)];
  }
  const k = (t - 0.75) / 0.25;
  return [Math.round(241 + k * 14), Math.round(153 - k * 105), Math.round(48 - k * 16)];
}

function bilerp(grid, gx, gy) {
  const ny = grid.length;
  const nx = grid[0]?.length || 0;
  if (!ny || !nx) return 0;
  const x = Math.min(nx - 1, Math.max(0, gx));
  const y = Math.min(ny - 1, Math.max(0, gy));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(nx - 1, x0 + 1);
  const y1 = Math.min(ny - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const v00 = grid[y0][x0];
  const v10 = grid[y0][x1];
  const v01 = grid[y1][x0];
  const v11 = grid[y1][x1];
  return (1 - fx) * (1 - fy) * v00 + fx * (1 - fy) * v10 + (1 - fx) * fy * v01 + fx * fy * v11;
}

export default function PcbPhysicsView({
  project,
  pcbPhysics,
  pcbEnv,
  onPcbEnvChange,
  onReSolvePcb,
  simRunning,
  renderMode = 'full', // 'canvas' | 'inspector' | 'full'
  fieldMode: fieldModeProp,
  onFieldModeChange,
  selectedPartDes = null,
  onSelectPartDes,
  electroThermal = null,
  onMoveFootprint,
  onAddThermalVia,
  onAddCopperPour,
  onUpdateTrackWidth,
  thermalCal = null,
  onCalibrateThermal,
  onCalibrateThermalImage,
  onApplyThermalCal,
  transientThermal = null,
  onRunTransientThermal,
  pdnCavity = null,
  onRunPdnCavity,
}) {
  const [localFieldMode, setLocalFieldMode] = useState('THERMAL');
  const fieldMode = fieldModeProp || localFieldMode;
  const setFieldMode = onFieldModeChange || setLocalFieldMode;

  const [showTracks, setShowTracks] = useState(true);
  const [hoverProbe, setHoverProbe] = useState(null);
  const [editTool, setEditTool] = useState('PROBE'); // 'PROBE' | 'DRAG' | 'VIA' | 'POUR'
  const [draggingFp, setDraggingFp] = useState(null); // { des, x, y }
  const [pourDrag, setPourDrag] = useState(null); // { x0, y0, x1, y1 }
  const [irTargetDes, setIrTargetDes] = useState('');
  const [irTempInput, setIrTempInput] = useState('42.0');
  const [irMinRange, setIrMinRange] = useState('24');
  const [irMaxRange, setIrMaxRange] = useState('85');
  const canvasRef = useRef(null);

  const pcb = project?.pcb || { wMm: 50, hMm: 35, footprints: [], tracks: [], vias: [], pours: [] };
  const thermal = pcbPhysics?.thermal;
  const pdn = pcbPhysics?.pdn;

  const wMm = pcb.wMm || 50;
  const hMm = pcb.hMm || 35;
  const useCanvasTracks = (pcb.tracks?.length || 0) > 250 || (pcb.vias?.length || 0) > 250;

  useEffect(() => {
    if (renderMode === 'inspector' || fieldMode === 'PDN_Z' || fieldMode === 'TRAN_TH' || fieldMode === 'CAVITY') return;
    const cvs = canvasRef.current;
    if (!cvs) return;
    const grid = fieldMode === 'THERMAL' ? thermal?.fieldC : pdn?.fieldDropMv;
    if (!grid?.length) return;

    const W = useCanvasTracks ? 680 : 420;
    const H = Math.max(220, Math.round(W * (hMm / wMm)));
    cvs.width = W;
    cvs.height = H;
    const ctx = cvs.getContext('2d');
    const img = ctx.createImageData(W, H);

    const ny = grid.length;
    const nx = grid[0].length;
    const vMin = fieldMode === 'THERMAL' ? thermal.minBoardC : 0;
    const vMax = fieldMode === 'THERMAL' ? Math.max(thermal.minBoardC + 4, thermal.maxBoardC) : Math.max(5, pdn.maxDropMv);

    for (let py = 0; py < H; py++) {
      const gy = (py / (H - 1)) * (ny - 1);
      for (let px = 0; px < W; px++) {
        const gx = (px / (W - 1)) * (nx - 1);
        const val = bilerp(grid, gx, gy);
        const u = (val - vMin) / Math.max(1e-6, vMax - vMin);
        const [r, g, b] = fieldMode === 'THERMAL' ? thermalColor(u) : pdnColor(u);
        const idx = (py * W + px) * 4;
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
        img.data[idx + 3] = 228;
      }
    }
    ctx.putImageData(img, 0, 0);

    if (useCanvasTracks && showTracks) {
      const sx = W / wMm;
      const sy = H / hMm;
      for (const pr of (pcb.pours || []).slice(0, 80)) {
        ctx.fillStyle = 'rgba(234, 179, 8, 0.09)';
        ctx.strokeStyle = 'rgba(234, 179, 8, 0.28)';
        ctx.lineWidth = 0.8;
        const rx = pr.x0 * sx;
        const ry = pr.y0 * sy;
        const rw = Math.max(2, (pr.x1 - pr.x0) * sx);
        const rh = Math.max(2, (pr.y1 - pr.y0) * sy);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const tr of pcb.tracks || []) {
        const pts = tr.pts || [];
        if (pts.length < 4) continue;
        ctx.strokeStyle =
          tr.lyr === 1
            ? 'rgba(250, 204, 21, 0.72)'
            : tr.lyr === 2
              ? 'rgba(56, 189, 248, 0.68)'
              : 'rgba(52, 211, 153, 0.42)';
        ctx.lineWidth = Math.max(0.8, (tr.w || 0.25) * sx);
        ctx.beginPath();
        ctx.moveTo(pts[0] * sx, pts[1] * sy);
        for (let k = 2; k < pts.length - 1; k += 2) {
          ctx.lineTo(pts[k] * sx, pts[k + 1] * sy);
        }
        ctx.stroke();
      }
      for (const v of pcb.vias || []) {
        const vx = v[0] * sx;
        const vy = v[1] * sy;
        const vr = Math.max(1.2, ((v[3] || 0.5) * 0.45) * sx);
        ctx.fillStyle = 'rgba(234, 179, 8, 0.78)';
        ctx.beginPath();
        ctx.arc(vx, vy, vr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, [renderMode, fieldMode, thermal, pdn, wMm, hMm, useCanvasTracks, showTracks, pcb.pours, pcb.tracks, pcb.vias]);

  const handleBoardMouseMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const fy = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    const xMm = fx * wMm;
    const yMm = fy * hMm;
    if (draggingFp) {
      setDraggingFp({
        ...draggingFp,
        x: round1(Math.max(2.0, Math.min(wMm - 2.0, xMm))),
        y: round1(Math.max(2.0, Math.min(hMm - 2.0, yMm))),
      });
    }
    if (pourDrag) {
      setPourDrag({
        ...pourDrag,
        x1: round1(Math.max(0.5, Math.min(wMm - 0.5, xMm))),
        y1: round1(Math.max(0.5, Math.min(hMm - 0.5, yMm))),
      });
    }
    const tGrid = thermal?.fieldC;
    const pGrid = pdn?.fieldDropMv;
    const tempC = tGrid?.length ? bilerp(tGrid, fx * (tGrid[0].length - 1), fy * (tGrid.length - 1)) : 25;
    const dropMv = pGrid?.length ? bilerp(pGrid, fx * (pGrid[0].length - 1), fy * (pGrid.length - 1)) : 0;
    setHoverProbe({ xMm, yMm, tempC, dropMv });
  };

  const handleBoardMouseDown = (e) => {
    if (editTool !== 'POUR' || fieldMode === 'PDN_Z') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const fx = Math.min(0.98, Math.max(0.02, (e.clientX - rect.left) / rect.width));
    const fy = Math.min(0.98, Math.max(0.02, (e.clientY - rect.top) / rect.height));
    const x0 = round1(fx * wMm);
    const y0 = round1(fy * hMm);
    setPourDrag({ x0, y0, x1: x0, y1: y0 });
  };

  const handleBoardMouseUp = () => {
    if (draggingFp) {
      const done = draggingFp;
      setDraggingFp(null);
      if (onMoveFootprint) onMoveFootprint(done.des, done.x, done.y);
    }
    if (pourDrag) {
      const box = pourDrag;
      setPourDrag(null);
      const x0 = Math.min(box.x0, box.x1);
      const x1 = Math.max(box.x0, box.x1);
      const y0 = Math.min(box.y0, box.y1);
      const y1 = Math.max(box.y0, box.y1);
      if (x1 - x0 >= 1.5 && y1 - y0 >= 1.5 && onAddCopperPour) {
        onAddCopperPour({ layer: 'TopLayer', net: 'GND', x0, y0, x1, y1 });
      }
    }
  };

  const handleBoardClick = (e) => {
    if (editTool !== 'VIA' || fieldMode === 'PDN_Z' || !onAddThermalVia) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const fx = Math.min(0.96, Math.max(0.04, (e.clientX - rect.left) / rect.width));
    const fy = Math.min(0.96, Math.max(0.04, (e.clientY - rect.top) / rect.height));
    onAddThermalVia(round1(fx * wMm), round1(fy * hMm));
  };

  const selectedFp = selectedPartDes
    ? (pcb.footprints || []).find((f) => String(f.des).toUpperCase() === String(selectedPartDes).toUpperCase())
    : null;

  const canvasPane = (
    <div className="es-panel" style={{ flex: 1, minHeight: 0 }}>
      <div className="es-panel-header" style={{ height: 'auto', minHeight: 32, padding: '4px 10px', flexWrap: 'wrap', gap: 6 }}>
        <div className="es-panel-title">
          <Fire size={13} color="var(--crit)" weight="fill" style={{ flexShrink: 0 }} />
          <span>PCB 物理场 ({wMm} x {hMm} mm, {pcb.layerCount || 2}L)</span>
          {useCanvasTracks && (
            <span className="es-badge PASS" style={{ marginLeft: 4 }}>
              Canvas 加速 ({(pcb.footprints || []).length} 器件 / {(pcb.tracks || []).length} 走线)
            </span>
          )}
          {selectedFp && (
            <span className="es-badge PASS" style={{ marginLeft: 4 }}>
              已锁定 {selectedFp.des} ({selectedFp.x}mm, {selectedFp.y}mm)
            </span>
          )}
        </div>
        <div className="es-toolbar-inline" style={{ flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`es-chip ${fieldMode === 'THERMAL' ? 'active' : ''}`}
            onClick={() => setFieldMode('THERMAL')}
          >
            <Fire size={12} /> 温度场
          </button>
          <button
            type="button"
            className={`es-chip ${fieldMode === 'PDN' ? 'active' : ''}`}
            onClick={() => setFieldMode('PDN')}
          >
            <Lightning size={12} /> 压降
          </button>
          <button
            type="button"
            className={`es-chip ${fieldMode === 'PDN_Z' ? 'active' : ''}`}
            onClick={() => setFieldMode('PDN_Z')}
          >
            <Stack size={12} /> PDN Z(f)
          </button>
          <button
            type="button"
            className={`es-chip ${fieldMode === 'TRAN_TH' ? 'active' : ''}`}
            onClick={() => {
              setFieldMode('TRAN_TH');
              if (!transientThermal && onRunTransientThermal) onRunTransientThermal(1.0);
            }}
            title="2.5D 瞬态热扩散 ODE T(t) 升温与脉冲过载曲线"
          >
            <Fire size={12} /> 瞬态 T(t)
          </button>
          <button
            type="button"
            className={`es-chip ${fieldMode === 'CAVITY' ? 'active' : ''}`}
            onClick={() => {
              setFieldMode('CAVITY');
              if (onRunPdnCavity) onRunPdnCavity();
            }}
            title="2D 电源地平面亥姆霍兹腔体谐振驻波热图与 3D 过孔反焊盘寄生求解"
          >
            <Stack size={12} /> 平面谐振 2D
          </button>
          {fieldMode !== 'PDN_Z' && fieldMode !== 'TRAN_TH' && fieldMode !== 'CAVITY' && (
            <>
              <button
                type="button"
                className={`es-chip ${editTool === 'PROBE' ? 'active' : ''}`}
                onClick={() => setEditTool('PROBE')}
                title="点击或悬停测温测压"
              >
                探针
              </button>
              <button
                type="button"
                className={`es-chip ${editTool === 'DRAG' ? 'active' : ''}`}
                onClick={() => setEditTool('DRAG')}
                title="直接按住芯片拖拽改变布局并重算热场"
              >
                拖拽芯片
              </button>
              <button
                type="button"
                className={`es-chip ${editTool === 'VIA' ? 'active' : ''}`}
                onClick={() => setEditTool('VIA')}
                title="在板面任意坐标点放热过孔并即时重算结温"
              >
                点放过孔
              </button>
              <button
                type="button"
                className={`es-chip ${editTool === 'POUR' ? 'active' : ''}`}
                onClick={() => setEditTool('POUR')}
                title="拖拽框画局部实心铜皮区域并重算板级热扩散"
              >
                画铺铜
              </button>
              <button
                type="button"
                className={`es-chip ${showTracks ? 'active' : ''}`}
                onClick={() => setShowTracks((v) => !v)}
              >
                铜皮
              </button>
            </>
          )}
        </div>
      </div>

      <div
        style={{
          flex: 1,
          position: 'relative',
          overflow: 'hidden',
          backgroundColor: fieldMode === 'PDN_Z' || fieldMode === 'TRAN_TH' || fieldMode === 'CAVITY' ? 'var(--scope-bg)' : '#101318',
          backgroundImage: fieldMode === 'PDN_Z' || fieldMode === 'TRAN_TH' || fieldMode === 'CAVITY' ? 'none' : 'radial-gradient(#232934 1px, transparent 1px)',
          backgroundSize: '16px 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: fieldMode === 'PDN_Z' || fieldMode === 'TRAN_TH' || fieldMode === 'CAVITY' ? 12 : 24,
          userSelect: 'none',
        }}
      >
        {fieldMode === 'PDN_Z' ? (
          <PdnImpedancePlot pdnZ={pcbPhysics?.pdnImpedance} />
        ) : fieldMode === 'TRAN_TH' ? (
          <TransientThermalPlot
            transientThermal={transientThermal}
            onRunTransientThermal={onRunTransientThermal}
            simRunning={simRunning}
          />
        ) : fieldMode === 'CAVITY' ? (
          <PdnCavityPlot pdnCavity={pdnCavity} onRunPdnCavity={onRunPdnCavity} simRunning={simRunning} />
        ) : (
        <>
        <div
          style={{
            position: 'relative',
            width: 'min(92%, 640px)',
            maxHeight: '84%',
            aspectRatio: `${wMm} / ${hMm}`,
            borderRadius: 2,
            border: '1.5px solid #ca9a2e',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)',
            overflow: 'hidden',
            cursor: editTool === 'DRAG' ? 'grab' : editTool === 'VIA' ? 'cell' : 'crosshair',
          }}
          onMouseDown={handleBoardMouseDown}
          onMouseMove={handleBoardMouseMove}
          onMouseUp={handleBoardMouseUp}
          onClick={handleBoardClick}
          onMouseLeave={() => {
            setHoverProbe(null);
            if (draggingFp || pourDrag) handleBoardMouseUp();
          }}
        >
          <canvas
            ref={canvasRef}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }}
          />
          <svg
            width="100%"
            height="100%"
            viewBox={`0 0 ${wMm} ${hMm}`}
            style={{ position: 'absolute', inset: 0 }}
          >
            {/* Copper Pours Outline (SVG for small boards; drawn on Canvas for large boards) */}
            {showTracks && !useCanvasTracks &&
              (pcb.pours || []).slice(0, 40).map((pr, idx) => (
                <rect
                  key={`pr-${idx}`}
                  x={pr.x0}
                  y={pr.y0}
                  width={Math.max(0.4, pr.x1 - pr.x0)}
                  height={Math.max(0.4, pr.y1 - pr.y0)}
                  fill="rgba(234, 179, 8, 0.08)"
                  stroke="rgba(234, 179, 8, 0.25)"
                  strokeWidth="0.12"
                />
              ))}

            {pourDrag && (
              <rect
                x={Math.min(pourDrag.x0, pourDrag.x1)}
                y={Math.min(pourDrag.y0, pourDrag.y1)}
                width={Math.max(0.3, Math.abs(pourDrag.x1 - pourDrag.x0))}
                height={Math.max(0.3, Math.abs(pourDrag.y1 - pourDrag.y0))}
                fill="rgba(234, 179, 8, 0.24)"
                stroke="#facc15"
                strokeWidth="0.25"
                strokeDasharray="0.8 0.5"
              />
            )}

            {showTracks && !useCanvasTracks &&
              (pcb.tracks || []).map((tr, idx) => {
                const pts = tr.pts || [];
                const polyPts = [];
                for (let k = 0; k < pts.length - 1; k += 2) {
                  polyPts.push(`${pts[k]},${pts[k + 1]}`);
                }
                const col = tr.lyr === 2 ? 'rgba(56, 189, 248, 0.72)' : 'rgba(234, 179, 8, 0.80)';
                return (
                  <polyline
                    key={idx}
                    points={polyPts.join(' ')}
                    fill="none"
                    stroke={col}
                    strokeWidth={Math.max(0.28, tr.w || 0.3)}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                );
              })}

            {!useCanvasTracks && (pcb.vias || []).map((v, idx) => (
              <g key={idx}>
                <circle cx={v[0]} cy={v[1]} r={Math.max(0.35, (v[3] || 0.6) * 0.5)} fill="#eab308" stroke="#0b0c0f" strokeWidth="0.08" />
                <circle cx={v[0]} cy={v[1]} r={Math.max(0.16, (v[2] || 0.3) * 0.5)} fill="#0b0c0f" />
              </g>
            ))}

            {(pcb.footprints || []).map((fp, fpIdx) => {
              const hs = (thermal?.hotspots || []).find((h) => h.des === fp.des);
              const isCrit = hs?.status === 'CRITICAL';
              const isCrossSel =
                selectedPartDes && String(fp.des).toUpperCase() === String(selectedPartDes).toUpperCase();
              const isDrag = draggingFp && String(draggingFp.des).toUpperCase() === String(fp.des).toUpperCase();
              const fx = isDrag ? draggingFp.x : fp.x;
              const fy = isDrag ? draggingFp.y : fp.y;
              const denseBoard = (pcb.footprints || []).length > 140;
              const showLabel = !denseBoard || isCrossSel || isCrit || fp.w >= 4.2 || fp.h >= 4.2;
              return (
                <g
                  key={`${fp.des}-${fpIdx}`}
                  transform={`translate(${fx}, ${fy})`}
                  style={{ cursor: editTool === 'DRAG' ? 'grabbing' : 'pointer' }}
                  onMouseDown={(e) => {
                    if (editTool !== 'DRAG') return;
                    e.stopPropagation();
                    setDraggingFp({ des: fp.des, x: fp.x, y: fp.y });
                    if (onSelectPartDes) onSelectPartDes(fp.des);
                  }}
                  onClick={(e) => {
                    if (editTool === 'VIA') return;
                    e.stopPropagation();
                    if (onSelectPartDes) onSelectPartDes(fp.des);
                  }}
                >
                  <rect
                    x={-fp.w * 0.5}
                    y={-fp.h * 0.5}
                    width={fp.w}
                    height={fp.h}
                    rx="0.2"
                    fill={isCrossSel ? 'rgba(56, 189, 248, 0.25)' : 'rgba(16, 18, 21, 0.62)'}
                    stroke={isCrossSel ? '#38bdf8' : isCrit ? '#ef4444' : '#cbd5e1'}
                    strokeWidth={isCrossSel ? 0.55 : isCrit ? 0.32 : 0.16}
                  />
                  {showLabel && (
                    <text
                      x="0"
                      y="0.45"
                      textAnchor="middle"
                      fill={isCrossSel ? '#7dd3fc' : '#f3f4f6'}
                      fontSize={Math.min(1.65, Math.max(0.95, fp.w * 0.28))}
                      fontFamily="Consolas"
                      fontWeight="bold"
                    >
                      {fp.des}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Cross-Probe Target Crosshair */}
            {selectedFp && (
              <g pointerEvents="none">
                <line x1={selectedFp.x} y1="0" x2={selectedFp.x} y2={hMm} stroke="rgba(56, 189, 248, 0.55)" strokeWidth="0.22" strokeDasharray="1.2 1.2" />
                <line x1="0" y1={selectedFp.y} x2={wMm} y2={selectedFp.y} stroke="rgba(56, 189, 248, 0.55)" strokeWidth="0.22" strokeDasharray="1.2 1.2" />
              </g>
            )}
          </svg>
        </div>

        {hoverProbe && (
          <div
            className="mono"
            style={{
              position: 'absolute',
              bottom: 12,
              left: 14,
              padding: '4px 8px',
              borderRadius: 3,
              background: 'rgba(16, 20, 27, 0.94)',
              border: '1px solid #2e3542',
              fontSize: 11,
              color: '#e5e7eb',
            }}
          >
            坐标=({hoverProbe.xMm.toFixed(1)}, {hoverProbe.yMm.toFixed(1)})mm | 板温={hoverProbe.tempC.toFixed(2)}°C | 压降={hoverProbe.dropMv.toFixed(2)}mV
          </div>
        )}

        <div
          className="mono"
          style={{
            position: 'absolute',
            bottom: 12,
            right: 14,
            padding: '4px 9px',
            borderRadius: 3,
            background: 'rgba(16, 20, 27, 0.94)',
            border: '1px solid #2e3542',
            fontSize: 10.5,
            color: '#e5e7eb',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <span>
            {fieldMode === 'THERMAL'
              ? `${thermal?.minBoardC?.toFixed(1) ?? 25}°C`
              : '0.0 mV'}
          </span>
          <div
            style={{
              width: 96,
              height: 7,
              borderRadius: 1,
              background:
                fieldMode === 'THERMAL'
                  ? 'linear-gradient(90deg, #12183a 0%, #8a237e 38%, #ee5b2b 72%, #fcf49c 100%)'
                  : 'linear-gradient(90deg, #0b335c 0%, #1ab7d5 45%, #f59e0b 78%, #ef4444 100%)',
            }}
          />
          <span>
            {fieldMode === 'THERMAL'
              ? `${thermal?.maxBoardC?.toFixed(1) ?? 40}°C (Tj_max=${thermal?.maxJunctionC?.toFixed(1)}°C)`
              : `${pdn?.maxDropMv?.toFixed(1) ?? 10} mV`}
          </span>
        </div>
        </>
        )}
      </div>
    </div>
  );

  const ampChecks = pcbPhysics?.ampacityChecks || [];
  const retWarnings = pcbPhysics?.returnPathWarnings || [];

  const inspectorPane = (
    <div>
      <div className="es-section-head">
        <span>边界条件与电热耦合</span>
        {electroThermal?.coupled ? (
          <span className="es-badge PASS" title={`双向电热自迭代 ${electroThermal.iterations} 轮，温漂修正 ${electroThermal.deltaTjC} °C`}>
            双向耦合 Δ{electroThermal.deltaTjC >= 0 ? `+${electroThermal.deltaTjC}` : electroThermal.deltaTjC}°C
          </span>
        ) : pcbPhysics?.copperPourCount > 0 ? (
          <span className="mono">{pcbPhysics.copperPourCount} 铺铜 / {pcbPhysics.viaCount} 过孔</span>
        ) : null}
      </div>
      <table className="es-prop-table">
        <tbody>
          <tr>
            <td className="es-prop-key">环境温度 Ta (°C)</td>
            <td className="es-prop-val">
              <input
                type="number"
                className="es-prop-input"
                value={pcbEnv.ambientC}
                onChange={(e) => onPcbEnvChange({ ...pcbEnv, ambientC: Number(e.target.value) })}
              />
            </td>
          </tr>
          <tr>
            <td className="es-prop-key">对流系数 h (W/m²K)</td>
            <td className="es-prop-val">
              <select
                className="es-select"
                style={{ width: '100%', height: 22, fontSize: 11, border: 'none' }}
                value={pcbEnv.convectionH}
                onChange={(e) => onPcbEnvChange({ ...pcbEnv, convectionH: Number(e.target.value) })}
              >
                <option value={7.5}>密闭外壳 (7.5)</option>
                <option value={12.5}>自然对流 (12.5)</option>
                <option value={28.0}>风扇微风 (28.0)</option>
                <option value={55.0}>强风冷 (55.0)</option>
              </select>
            </td>
          </tr>
          <tr>
            <td className="es-prop-key">外层完成铜厚</td>
            <td className="es-prop-val">
              <select
                className="es-select"
                style={{ width: '100%', height: 22, fontSize: 11, border: 'none' }}
                value={pcbEnv.copperOz}
                onChange={(e) => onPcbEnvChange({ ...pcbEnv, copperOz: Number(e.target.value) })}
              >
                <option value={1.0}>1 oz (35um)</option>
                <option value={2.0}>2 oz (70um)</option>
              </select>
            </td>
          </tr>
        </tbody>
      </table>

      <button
        type="button"
        className="es-tbtn es-tbtn-primary"
        style={{ width: '100%', justifyContent: 'center', marginBottom: 14 }}
        disabled={simRunning}
        onClick={onReSolvePcb}
      >
        <Play size={11} weight="fill" /> 重算热场与直流压降
      </button>

      {(onCalibrateThermal || onCalibrateThermalImage) && (
        <div className="es-prop-group" style={{ padding: '7px 8px', marginBottom: 14 }}>
          <div className="es-section-head" style={{ marginBottom: 5 }}>红外热成像反向标定 (IR)</div>
          <div style={{ display: 'flex', gap: 5, marginBottom: 5, flexWrap: 'wrap' }}>
            <input
              type="text"
              className="es-input mono"
              style={{ width: 68, height: 23, fontSize: 10.5 }}
              placeholder="位号"
              value={irTargetDes}
              onChange={(e) => setIrTargetDes(e.target.value)}
            />
            <input
              type="number"
              step="0.5"
              className="es-input mono"
              style={{ width: 68, height: 23, fontSize: 10.5 }}
              placeholder="实测 °C"
              value={irTempInput}
              onChange={(e) => setIrTempInput(e.target.value)}
            />
            {onCalibrateThermal && (
              <button
                type="button"
                className="es-tbtn es-tbtn-outline"
                style={{ height: 23, padding: '0 8px', fontSize: 10.5, flex: '1 0 auto' }}
                disabled={simRunning}
                onClick={() => onCalibrateThermal(irTargetDes, Number(irTempInput || 42))}
              >
                反演对流 h
              </button>
            )}
          </div>
          {onCalibrateThermalImage && (
            <div style={{ display: 'flex', gap: 5, marginBottom: 5, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                type="number"
                className="es-input mono"
                style={{ width: 52, height: 22, fontSize: 10 }}
                value={irMinRange}
                onChange={(e) => setIrMinRange(e.target.value)}
                title="热图色标下限 (°C)"
              />
              <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>~</span>
              <input
                type="number"
                className="es-input mono"
                style={{ width: 52, height: 22, fontSize: 10 }}
                value={irMaxRange}
                onChange={(e) => setIrMaxRange(e.target.value)}
                title="热图色标上限 (°C)"
              />
              <label
                className="es-tbtn es-tbtn-outline"
                style={{ height: 22, padding: '0 7px', fontSize: 10, cursor: 'pointer', flex: '1 0 auto', justifyContent: 'center' }}
                title="上传 Ironbow/Rainbow PNG/JPG 热成像照片自动提取热点并与封装配准"
              >
                上传热像图 (.png/.jpg)
                <input
                  type="file"
                  accept="image/png,image/jpeg"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) onCalibrateThermalImage(f, Number(irMinRange || 24), Number(irMaxRange || 85));
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          )}
          {thermalCal && (
            <div className="mono" style={{ fontSize: 10, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              <div>
                {thermalCal.matchedDes ? `配准 ${thermalCal.matchedDes} (IR ${thermalCal.irPeakC}°C)` : `热点 ${thermalCal.targetDes}`}: 仿真 {thermalCal.simBeforeC}°C -&gt; 实测 {thermalCal.measuredC}°C (h={thermalCal.fittedConvectionH})
              </div>
              {onApplyThermalCal && (
                <button
                  type="button"
                  className="es-chip active"
                  style={{ marginTop: 4 }}
                  onClick={() => onApplyThermalCal(thermalCal.fittedConvectionH)}
                >
                  应用实效对流系数 h={thermalCal.fittedConvectionH}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="es-section-head">器件稳态结温排行 (点击定位)</div>
      <table className="es-table" style={{ marginBottom: 14 }}>
        <thead>
          <tr>
            <th>位号</th>
            <th className="num">功耗</th>
            <th className="num">结温 Tj</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          {(thermal?.hotspots || []).slice(0, 8).map((h, idx) => {
            const isSel = selectedPartDes && String(h.des).toUpperCase() === String(selectedPartDes).toUpperCase();
            return (
              <tr
                key={`${h.des}-${idx}`}
                style={{
                  cursor: 'pointer',
                  background: isSel ? 'var(--accent-soft)' : undefined,
                }}
                onClick={() => onSelectPartDes && onSelectPartDes(h.des)}
              >
                <td className="mono" style={{ fontWeight: 700, color: isSel ? 'var(--accent)' : 'var(--text-primary)' }}>
                  {h.des}
                </td>
                <td className="mono num">{(h.powerW * 1000).toFixed(0)}mW</td>
                <td className="mono num" style={{ fontWeight: 700, color: h.status === 'CRITICAL' ? 'var(--crit)' : 'var(--text-primary)' }}>
                  {h.tJunctionC.toFixed(1)}°C
                </td>
                <td>
                  <span className={`es-badge ${h.status}`}>{h.status}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="es-section-head">关键走线直流压降与温升</div>
      <table className="es-table">
        <thead>
          <tr>
            <th>网络</th>
            <th className="num">线宽</th>
            <th className="num">压降</th>
            <th className="num">电流密度</th>
          </tr>
        </thead>
        <tbody>
          {(pdn?.tracks || []).slice(0, 8).map((tr, i) => (
            <tr key={`${tr.net}-${i}`}>
              <td className="mono" style={{ color: 'var(--warn)', fontWeight: 600 }}>{tr.net}</td>
              <td className="mono num">
                {onUpdateTrackWidth ? (
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    max="6.0"
                    defaultValue={tr.widthMm}
                    key={`${tr.net}-${tr.widthMm}`}
                    className="es-input mono"
                    style={{ width: 52, height: 20, fontSize: 10.5, textAlign: 'right', padding: '0 3px' }}
                    onBlur={(e) => {
                      const nv = Number(e.target.value);
                      if (nv >= 0.1 && Math.abs(nv - tr.widthMm) > 0.02) {
                        onUpdateTrackWidth(tr.net, nv);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                  />
                ) : (
                  `${tr.widthMm}mm`
                )}
              </td>
              <td className="mono num">{tr.irDropMv}mV</td>
              <td className="mono num">{tr.currentDensityAMm2}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {ampChecks.length > 0 && (
        <>
          <div className="es-section-head" style={{ marginTop: 14 }}>IPC-2152 走线载流与温升裕量</div>
          <table className="es-table" style={{ marginBottom: 10 }}>
            <thead>
              <tr>
                <th>网络</th>
                <th className="num">实际/上限</th>
                <th className="num">利用率</th>
                <th>结论</th>
              </tr>
            </thead>
            <tbody>
              {ampChecks.slice(0, 6).map((ac, idx) => (
                <tr key={`amp-${idx}`}>
                  <td className="mono" style={{ fontWeight: 600 }}>{ac.net}</td>
                  <td className="mono num">{ac.currentA}A / {ac.maxAllowedA}A</td>
                  <td className="mono num">{ac.utilizationPct}%</td>
                  <td><span className={`es-badge ${ac.status}`}>{ac.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {retWarnings.length > 0 && (
        <>
          <div className="es-section-head" style={{ marginTop: 10 }}>高速回流路径与换层孔审计</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {retWarnings.slice(0, 4).map((rw, idx) => (
              <div key={`rw-${idx}`} className="es-prop-group" style={{ fontSize: 10.5, padding: '6px 8px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                  <strong className="mono">{rw.net}</strong>
                  <span className={`es-badge ${rw.severity === 'WARN' ? 'WARN' : 'PASS'}`}>{rw.severity}</span>
                </div>
                <div style={{ color: 'var(--text-secondary)' }}>{rw.issue}</div>
              </div>
            ))}
          </div>
        </>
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

function PdnImpedancePlot({ pdnZ }) {
  if (!pdnZ?.freqHz?.length) {
    return (
      <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>暂无 PDN 频域阻抗扫描数据</div>
    );
  }
  const W = 760;
  const H = 360;
  const PAD = { l: 64, r: 28, t: 28, b: 36 };
  const pw = W - PAD.l - PAD.r;
  const ph = H - PAD.t - PAD.b;
  const freqs = pdnZ.freqHz;
  const zVals = pdnZ.zMagOhm;
  const logF0 = Math.log10(freqs[0]);
  const logF1 = Math.log10(freqs[freqs.length - 1]);
  const zMinLog = Math.log10(Math.max(1e-3, Math.min(...zVals, pdnZ.zTargetOhm) * 0.55));
  const zMaxLog = Math.log10(Math.max(0.5, Math.max(...zVals, pdnZ.zTargetOhm) * 1.8));
  const toX = (f) => PAD.l + ((Math.log10(f) - logF0) / Math.max(0.1, logF1 - logF0)) * pw;
  const toY = (z) => PAD.t + (1 - (Math.log10(Math.max(1e-4, z)) - zMinLog) / Math.max(0.1, zMaxLog - zMinLog)) * ph;

  const pathD = zVals.map((z, i) => `${i === 0 ? 'M' : 'L'}${toX(freqs[i]).toFixed(1)},${toY(z).toFixed(1)}`).join(' ');
  const yTarget = toY(pdnZ.zTargetOhm);
  const peakIdx = zVals.reduce((best, z, i) => (freqs[i] >= 1e5 && z > zVals[best] ? i : best), 0);
  const xPeak = toX(freqs[peakIdx]);
  const yPeak = toY(zVals[peakIdx]);
  const peakAnchorEnd = xPeak > W - 220;

  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, padding: '2px 8px', color: 'var(--text-secondary)', gap: 8, flexWrap: 'wrap' }}>
        <span>PDN 频域目标阻抗 Z_PDN(f) (电源平面 + 电容 ESL/ESR)</span>
        <span style={{ color: pdnZ.status === 'PASS' ? 'var(--pass)' : pdnZ.status === 'WARN' ? 'var(--warn)' : 'var(--crit)', fontWeight: 700, whiteSpace: 'nowrap' }}>
          Z_target={pdnZ.zTargetOhm}Ω | 反谐振峰值={pdnZ.peakZOhm}Ω @ {pdnZ.peakFreqMhz}MHz ({pdnZ.status})
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', flex: 1, minHeight: 0 }}>
        {[1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 5e8].map((fMark, idx) => (
          <g key={idx}>
            <line x1={toX(fMark)} y1={PAD.t} x2={toX(fMark)} y2={H - PAD.b} stroke="var(--scope-grid)" />
            <text x={toX(fMark)} y={H - 12} textAnchor="middle" fill="var(--scope-axis)" fontSize="10" fontFamily="Consolas">
              {fMark >= 1e6 ? `${fMark / 1e6}MHz` : `${fMark / 1e3}kHz`}
            </text>
          </g>
        ))}
        {[0.005, 0.02, 0.05, 0.1, 0.3, 1.0].map((zm, idx) => {
          const lz = Math.log10(zm);
          if (lz < zMinLog || lz > zMaxLog) return null;
          const yy = toY(zm);
          return (
            <g key={idx}>
              <line x1={PAD.l} y1={yy} x2={W - PAD.r} y2={yy} stroke="var(--scope-grid)" />
              <text x={PAD.l - 6} y={yy + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="9.5" fontFamily="Consolas">
                {zm < 0.1 ? `${(zm * 1000).toFixed(0)}mΩ` : `${zm.toFixed(2)}Ω`}
              </text>
            </g>
          );
        })}
        <line x1={PAD.l} y1={yTarget} x2={W - PAD.r} y2={yTarget} stroke="var(--pass)" strokeWidth="1.2" strokeDasharray="5 4" />
        <text x={W - PAD.r - 6} y={yTarget - 5} textAnchor="end" fill="var(--pass)" fontSize="10" fontFamily="Consolas">
          Z_target = {pdnZ.zTargetOhm}Ω ({pdnZ.capCount} 颗去耦电容)
        </text>
        <path d={pathD} fill="none" stroke="var(--ch1)" strokeWidth="2.2" />
        <circle cx={xPeak} cy={yPeak} r="4.5" fill="var(--crit)" />
        <text
          x={peakAnchorEnd ? xPeak - 8 : xPeak + 8}
          y={yPeak + 4}
          textAnchor={peakAnchorEnd ? 'end' : 'start'}
          fill="var(--crit)"
          fontSize="10"
          fontFamily="Consolas"
          fontWeight="bold"
        >
          反谐振尖峰 {pdnZ.peakZOhm}Ω ({pdnZ.peakFreqMhz}MHz)
        </text>
      </svg>
    </div>
  );
}

function TransientThermalPlot({ transientThermal, onRunTransientThermal, simRunning }) {
  const th = transientThermal;
  const times = th?.timeS || [];
  const hotspots = th?.topHotspots || [];
  const cols = ['#ef4444', '#f59e0b', '#38bdf8', '#22c55e'];
  const W = 760;
  const H = 350;
  const PAD = { l: 58, r: 24, t: 26, b: 34 };
  const pw = W - PAD.l - PAD.r;
  const ph = H - PAD.t - PAD.b;

  const tMax = times.length ? times[times.length - 1] : 24;
  let yMin = 20;
  let yMax = 135;
  if (hotspots.length) {
    const allC = hotspots.flatMap((h) => h.curveC || []);
    yMin = Math.floor(Math.min(20, ...allC) / 5) * 5;
    yMax = Math.max(90, Math.ceil((Math.max(...allC, 80) + 12) / 10) * 10);
  }
  const toX = (t) => PAD.l + (t / Math.max(1, tMax)) * pw;
  const toY = (c) => PAD.t + (1 - (c - yMin) / Math.max(10, yMax - yMin)) * ph;

  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, padding: '2px 8px', color: 'var(--text-secondary)', gap: 8, flexWrap: 'wrap' }}>
        <span>{th ? th.summary : '2.5D 瞬态热扩散 T(t) 升温与脉冲热冲击求解器'}</span>
        {onRunTransientThermal && (
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className={`es-chip ${th && th.pulseMult <= 1.1 ? 'active' : ''}`}
              disabled={simRunning}
              onClick={() => onRunTransientThermal(1.0)}
            >
              冷启动 T(t)
            </button>
            <button
              type="button"
              className={`es-chip ${th && th.pulseMult > 1.1 ? 'active' : ''}`}
              disabled={simRunning}
              onClick={() => onRunTransientThermal(2.5)}
            >
              2.5x 脉冲过载
            </button>
          </div>
        )}
      </div>
      {!times.length || !hotspots.length ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--scope-axis)', fontSize: 12 }}>
          点击上方「冷启动 T(t)」或「2.5x 脉冲过载」计算 FR4+铜箔热容瞬态结温曲线
        </div>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', flex: 1, minHeight: 0 }}>
          {th.pulseMult > 1.05 && (
            <rect
              x={toX(th.pulseStartS)}
              y={PAD.t}
              width={Math.max(4, toX(th.pulseStartS + th.pulseDurS) - toX(th.pulseStartS))}
              height={ph}
              fill="rgba(239, 68, 68, 0.12)"
            />
          )}
          {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
            const y = PAD.t + f * ph;
            const cVal = yMax - f * (yMax - yMin);
            return (
              <g key={idx}>
                <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="var(--scope-grid)" />
                <text x={PAD.l - 6} y={y + 3.5} textAnchor="end" fill="var(--scope-axis)" fontSize="9.5" fontFamily="Consolas">
                  {cVal.toFixed(0)}°C
                </text>
              </g>
            );
          })}
          {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
            const tv = f * tMax;
            return (
              <text key={`tx-${idx}`} x={toX(tv)} y={H - 10} textAnchor="middle" fill="var(--scope-axis)" fontSize="9.5" fontFamily="Consolas">
                {tv.toFixed(1)}s
              </text>
            );
          })}
          {125 >= yMin && 125 <= yMax && (
            <g>
              <line x1={PAD.l} y1={toY(125)} x2={W - PAD.r} y2={toY(125)} stroke="var(--crit)" strokeWidth="1" strokeDasharray="4 3" />
              <text x={W - PAD.r - 4} y={toY(125) - 4} textAnchor="end" fill="var(--crit)" fontSize="9.5" fontFamily="Consolas">
                IC 结温上限 125°C
              </text>
            </g>
          )}
          {hotspots.map((hp, idx) => {
            const col = cols[idx % cols.length];
            const d = (hp.curveC || []).map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(times[i]).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
            return (
              <g key={`${hp.des}-${idx}`}>
                <path d={d} fill="none" stroke={col} strokeWidth="2.1" />
                <text x={PAD.l + 10 + idx * 150} y={PAD.t + 14} fill={col} fontSize="10" fontFamily="Consolas" fontWeight="bold">
                  {hp.des}: 峰值 {hp.peakTjC}°C
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

function PdnCavityPlot({ pdnCavity, onRunPdnCavity, simRunning }) {
  const cvsRef = useRef(null);
  const grid = pdnCavity?.fieldZOhm || [];

  useEffect(() => {
    const cvs = cvsRef.current;
    if (!cvs || !grid.length) return;
    const ny = grid.length;
    const nx = grid[0].length;
    const cw = 320;
    const ch = Math.max(160, Math.round(cw * ((pdnCavity?.boardHmm || 40) / (pdnCavity?.boardWmm || 60))));
    cvs.width = cw;
    cvs.height = ch;
    const ctx = cvs.getContext('2d');
    const img = ctx.createImageData(cw, ch);
    const zMax = Math.max(0.5, pdnCavity?.maxZOhm || 1.0);
    for (let py = 0; py < ch; py++) {
      const gy = (py / (ch - 1)) * (ny - 1);
      for (let px = 0; px < cw; px++) {
        const gx = (px / (cw - 1)) * (nx - 1);
        const zVal = bilerp(grid, gx, gy);
        const [r, g, b] = pdnColor(Math.min(1.0, zVal / zMax));
        const i4 = (py * cw + px) * 4;
        img.data[i4] = r;
        img.data[i4 + 1] = g;
        img.data[i4 + 2] = b;
        img.data[i4 + 3] = 245;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [grid, pdnCavity]);

  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, padding: '2px 8px', color: 'var(--text-secondary)', flexWrap: 'wrap', gap: 6 }}>
        <span>{pdnCavity ? pdnCavity.summary : '2D PDN 平面谐振模态与 3D 过孔反焊盘寄生求解器'}</span>
        {onRunPdnCavity && (
          <button type="button" className="es-chip active" disabled={simRunning} onClick={onRunPdnCavity}>
            重算平面谐振
          </button>
        )}
      </div>
      {pdnCavity && grid.length ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 14, alignItems: 'center', padding: '4px 10px', overflow: 'hidden' }}>
          <canvas ref={cvsRef} style={{ maxWidth: '52%', maxHeight: '95%', border: '1px solid var(--border-strong)', borderRadius: 3, flexShrink: 0 }} />
          <div className="mono" style={{ flex: 1, fontSize: 10.5, color: 'var(--scope-fg)', overflowY: 'auto', maxHeight: '100%' }}>
            <div style={{ fontWeight: 700, color: 'var(--pass)', marginBottom: 4 }}>
              2D 谐振模态分布 ({pdnCavity.stackupId} | {pdnCavity.capCount} 颗电容阻尼)
            </div>
            {(pdnCavity.modes || []).slice(0, 5).map((m) => (
              <div key={m.mode} style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--scope-grid)', padding: '2px 0' }}>
                <span>{m.mode} @ {m.freqMhz}MHz</span>
                <span>空板 {m.peakZOhm}Ω -&gt; 阻尼 {m.dampedZOhm}Ω</span>
              </div>
            ))}
            {pdnCavity.viaParasitics && (
              <div style={{ marginTop: 8, padding: '6px 8px', background: 'rgba(56, 189, 248, 0.08)', borderRadius: 3 }}>
                <div style={{ fontWeight: 700, color: '#38bdf8', marginBottom: 2 }}>3D 过孔与反焊盘寄生提取</div>
                <div>钻孔={pdnCavity.viaParasitics.drillMm}mm | 反焊盘={pdnCavity.viaParasitics.antipadMm}mm</div>
                <div>C_antipad={pdnCavity.viaParasitics.cAntipadPf}pF | L_via={pdnCavity.viaParasitics.lViaNh}nH</div>
                <div>Z_via={pdnCavity.viaParasitics.zViaOhm}Ω | 自谐振 f_res={pdnCavity.viaParasitics.fResGhz}GHz</div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--scope-axis)', fontSize: 12 }}>
          点击「平面谐振 2D」求解电源地平面驻波模态与 3D 过孔反焊盘参数
        </div>
      )}
    </div>
  );
}
