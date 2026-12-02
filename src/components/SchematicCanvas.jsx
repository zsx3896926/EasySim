import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowCounterClockwise,
  ArrowSquareOut,
  ArrowsOutSimple,
  CaretDown,
  CaretLeft,
  CaretRight,
  Fire,
  Lightning,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  Play,
  X,
} from '@phosphor-icons/react';

const CHANNEL_COLORS = ['var(--ch1)', 'var(--ch2)', 'var(--ch3)', 'var(--ch4)'];

function rectsOverlap(a, b) {
  return !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y);
}

export default function SchematicCanvas({
  project,
  netlist,
  onNetlistChange,
  onRunSim,
  opResult,
  activeProbes,
  onToggleProbe,
  sheetIdx = 0,
  onSheetIdxChange,
  mode = 'schematic', // 'schematic' | 'netlist'
  showOpBadges = true,
  zoom = 1.0,
  onZoomChange,
  selectedPartDes = null,
  onSelectPart,
  boxSelectMode = false,
  onBoxSelectModeChange,
  onRunSubcircuit,
  subcircuitActive = false,
  onRestoreFullNetlist,
  onQuickEditPart,
  onAddComponent,
  onDeleteComponent,
  onMoveSchematicPart,
  onRotateSchematicPart,
  onConnectPins,
  onDeleteWire,
  focusRequest = null,
  hotspots = [],
  onLocatePcb = null,
  onInspectRegulator = null,
}) {
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [marquee, setMarquee] = useState(null); // { x0, y0, x1, y1 } in SVG coords
  const [boxSelectedDes, setBoxSelectedDes] = useState([]);
  const [quickEdit, setQuickEdit] = useState(null); // { des, val }
  const [schTool, setSchTool] = useState('SELECT'); // 'SELECT' | 'MOVE' | 'WIRE' | 'DEL_WIRE'
  const [draggingPart, setDraggingPart] = useState(null); // { des, startX, startY, dx, dy }
  const draggingPartRef = useRef(null);
  const [wireStart, setWireStart] = useState(null); // { partDes, pinNum, pinName, x, y, net }
  const [wireCursor, setWireCursor] = useState(null); // { x, y }
  const [hoveredWireIdx, setHoveredWireIdx] = useState(null);
  const [sheetMenuOpen, setSheetMenuOpen] = useState(false);
  const [pulsingDes, setPulsingDes] = useState(null);
  const sheetMenuRef = useRef(null);
  const wrapRef = useRef(null);
  const svgRef = useRef(null);
  const dragRef = useRef(null);
  const boxDragRef = useRef(null);
  const movedRef = useRef(false);

  useEffect(() => {
    const onEsc = (e) => {
      if (e.key === 'Escape') {
        setWireStart(null);
        setWireCursor(null);
        draggingPartRef.current = null;
        setDraggingPart(null);
        setSheetMenuOpen(false);
      }
    };
    const onOutside = (e) => {
      if (sheetMenuRef.current && !sheetMenuRef.current.contains(e.target)) {
        setSheetMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    window.addEventListener('mousedown', onOutside);
    return () => {
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('mousedown', onOutside);
    };
  }, []);

  useEffect(() => {
    setPan({ x: 0, y: 0 });
    setSheetMenuOpen(false);
  }, [sheetIdx, project?.id]);

  const sheets = project?.sheets || [];
  const activeSheet = sheets[sheetIdx] || sheets[0] || null;
  const opNodes = opResult?.nodes || {};
  const compPower = opResult?.componentPowerW || {};

  const probeColorMap = useMemo(() => {
    const map = {};
    activeProbes.forEach((sig, i) => {
      map[sig] = CHANNEL_COLORS[i % CHANNEL_COLORS.length];
    });
    return map;
  }, [activeProbes]);

  const junctionPoints = useMemo(() => {
    if (!activeSheet) return [];
    const counts = new Map();
    const record = (x, y, net) => {
      const k = `${Math.round(x * 2) / 2},${Math.round(y * 2) / 2}`;
      const cur = counts.get(k) || { x, y, n: 0, net };
      cur.n += 1;
      if (!cur.net && net) cur.net = net;
      counts.set(k, cur);
    };
    for (const w of activeSheet.wires || []) {
      record(w.x1, w.y1, w.net);
      record(w.x2, w.y2, w.net);
    }
    const out = [];
    for (const item of counts.values()) {
      if (item.n >= 3) out.push(item);
    }
    for (const j of activeSheet.junctions || []) {
      const jx = Array.isArray(j) ? j[0] : j.x;
      const jy = Array.isArray(j) ? j[1] : j.y;
      if (typeof jx === 'number' && typeof jy === 'number') {
        out.push({ x: jx, y: jy, net: '' });
      }
    }
    return out;
  }, [activeSheet]);

  const netLabelPositions = useMemo(() => {
    if (!activeSheet) return [];
    const partBoxes = (activeSheet.parts || []).map((pt) => ({
      x: pt.x - 4,
      y: pt.y - 10,
      w: pt.w + 8,
      h: pt.h + 22,
    }));
    const seen = new Set();
    const out = [];
    for (const w of activeSheet.wires || []) {
      const n = w.net;
      if (!n || n === '0' || seen.has(n)) continue;
      seen.add(n);
      const bx = (w.x1 + w.x2) * 0.5;
      let by = (w.y1 + w.y2) * 0.5 - 10;
      const vVal = opNodes[n];
      const txt = showOpBadges && typeof vVal === 'number' ? `${n} ${vVal.toFixed(2)}V` : n;
      const bw = Math.max(40, txt.length * 5.5 + 12);

      const testBox = (cy) => ({ x: bx - bw * 0.5, y: cy - 14, w: bw, h: 15 });
      if (partBoxes.some((pb) => rectsOverlap(testBox(by), pb))) {
        const upY = by - 16;
        const downY = by + 22;
        if (!partBoxes.some((pb) => rectsOverlap(testBox(upY), pb))) {
          by = upY;
        } else if (!partBoxes.some((pb) => rectsOverlap(testBox(downY), pb))) {
          by = downY;
        }
      }
      out.push({ net: n, x: bx, y: by });
    }
    return out;
  }, [activeSheet, opNodes, showOpBadges]);

  const clientToSvgPoint = (clientX, clientY) => {
    const svg = svgRef.current;
    if (!svg || !svg.getScreenCTM) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const res = pt.matrixTransform(ctm.inverse());
    return { x: res.x, y: res.y };
  };

  const handleWheel = (e) => {
    e.preventDefault();
    if (!onZoomChange) return;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    onZoomChange(Math.min(3.5, Math.max(0.45, Number((zoom * factor).toFixed(3)))));
  };

  const handleMouseDown = (e) => {
    if (e.button !== 0) return;
    movedRef.current = false;
    if (boxSelectMode || e.shiftKey) {
      const sp = clientToSvgPoint(e.clientX, e.clientY);
      if (sp) {
        boxDragRef.current = { x0: sp.x, y0: sp.y };
        setMarquee({ x0: sp.x, y0: sp.y, x1: sp.x, y1: sp.y });
      }
      return;
    }
    dragRef.current = { startX: e.clientX - pan.x, startY: e.clientY - pan.y };
  };

  const handleMouseMove = (e) => {
    const activeDrag = draggingPartRef.current;
    if (activeDrag) {
      movedRef.current = true;
      const sp = clientToSvgPoint(e.clientX, e.clientY);
      if (sp) {
        const dx = Math.round((sp.x - activeDrag.startX) / 2) * 2;
        const dy = Math.round((sp.y - activeDrag.startY) / 2) * 2;
        const updated = { ...activeDrag, dx, dy };
        draggingPartRef.current = updated;
        setDraggingPart(updated);
      }
      return;
    }
    if (schTool === 'WIRE' && wireStart) {
      const sp = clientToSvgPoint(e.clientX, e.clientY);
      if (sp) setWireCursor({ x: Math.round(sp.x), y: Math.round(sp.y) });
    }
    if (boxDragRef.current) {
      movedRef.current = true;
      const sp = clientToSvgPoint(e.clientX, e.clientY);
      if (sp) {
        setMarquee({ x0: boxDragRef.current.x0, y0: boxDragRef.current.y0, x1: sp.x, y1: sp.y });
      }
      return;
    }
    if (!dragRef.current) return;
    movedRef.current = true;
    setPan({
      x: e.clientX - dragRef.current.startX,
      y: e.clientY - dragRef.current.startY,
    });
  };

  const handleMouseUp = () => {
    const done = draggingPartRef.current;
    if (done) {
      draggingPartRef.current = null;
      setDraggingPart(null);
      if ((Math.abs(done.dx) >= 2 || Math.abs(done.dy) >= 2) && onMoveSchematicPart) {
        onMoveSchematicPart(done.des, done.dx, done.dy);
      }
    }
    if (boxDragRef.current && marquee && activeSheet) {
      const rx0 = Math.min(marquee.x0, marquee.x1);
      const rx1 = Math.max(marquee.x0, marquee.x1);
      const ry0 = Math.min(marquee.y0, marquee.y1);
      const ry1 = Math.max(marquee.y0, marquee.y1);
      if (rx1 - rx0 > 6 && ry1 - ry0 > 6) {
        const box = { x: rx0, y: ry0, w: rx1 - rx0, h: ry1 - ry0 };
        const enclosed = (activeSheet.parts || [])
          .filter((pt) => rectsOverlap(box, { x: pt.x, y: pt.y, w: pt.w, h: pt.h }))
          .map((pt) => pt.des);
        setBoxSelectedDes(enclosed);
      }
    }
    boxDragRef.current = null;
    dragRef.current = null;
    setMarquee(null);
  };

  const vb = useMemo(() => {
    const fallback = activeSheet?.viewBox || [0, 50, 650, 280];
    if (!activeSheet) return fallback;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of activeSheet.parts || []) {
      const px = Number(pt?.x);
      const py = Number(pt?.y);
      const pw = Number(pt?.w || 0);
      const ph = Number(pt?.h || 0);
      if (Number.isFinite(px) && Number.isFinite(py)) {
        minX = Math.min(minX, px - 14);
        minY = Math.min(minY, py - 20);
        maxX = Math.max(maxX, px + pw + 14);
        maxY = Math.max(maxY, py + ph + 20);
      }
    }
    for (const w of activeSheet.wires || []) {
      const x1 = Number(w?.x1);
      const y1 = Number(w?.y1);
      const x2 = Number(w?.x2);
      const y2 = Number(w?.y2);
      if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
        minX = Math.min(minX, x1, x2);
        minY = Math.min(minY, y1, y2);
        maxX = Math.max(maxX, x1, x2);
        maxY = Math.max(maxY, y1, y2);
      }
    }
    if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return fallback;
    const rawW = maxX - minX;
    const rawH = maxY - minY;
    const padX = Math.max(22, rawW * 0.05);
    const padY = Math.max(22, rawH * 0.08);
    const w = Math.max(280, rawW + padX * 2);
    const h = Math.max(160, rawH + padY * 2);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    return [cx - w * 0.5, cy - h * 0.5, w, h];
  }, [activeSheet]);
  const fX = vb[0];
  const fY = vb[1];
  const fW = vb[2];
  const fH = vb[3];

  useEffect(() => {
    if (!focusRequest?.des || !activeSheet) return;
    const targetUp = String(focusRequest.des).toUpperCase();
    const pt = (activeSheet.parts || []).find((p) => String(p.des).toUpperCase() === targetUp);
    if (!pt || !Number.isFinite(Number(pt.x)) || !Number.isFinite(Number(pt.y))) return;

    const timer = setTimeout(() => {
      const wrap = wrapRef.current;
      const cw = wrap?.clientWidth || 860;
      const ch = wrap?.clientHeight || 460;
      const baseScale = Math.min(cw / Math.max(1, fW), ch / Math.max(1, fH));
      const targetZoom = 2.0;
      const cx = Number(pt.x) + Number(pt.w || 30) * 0.5;
      const cy = Number(pt.y) + Number(pt.h || 20) * 0.5;
      const dx = (cx - (fX + fW * 0.5)) * baseScale;
      const dy = (cy - (fY + fH * 0.5)) * baseScale;
      if (onZoomChange) onZoomChange(targetZoom);
      setPan({ x: Math.round(-targetZoom * dx), y: Math.round(-targetZoom * dy) });
      setPulsingDes(pt.des);
    }, 60);

    const clearTimer = setTimeout(() => setPulsingDes(null), 3200);
    return () => {
      clearTimeout(timer);
      clearTimeout(clearTimer);
    };
  }, [focusRequest, activeSheet, fX, fY, fW, fH, onZoomChange]);

  const selectedQuickInfo = useMemo(() => {
    if (!selectedPartDes || !project) return null;
    const up = String(selectedPartDes).toUpperCase();
    const bomItem = (project.bom || []).find((b) => String(b.des).toUpperCase() === up) || null;
    const sheetPart = (activeSheet?.parts || []).find((p) => String(p.des).toUpperCase() === up) || null;
    if (!bomItem && !sheetPart) return null;
    const hs = (hotspots || []).find((h) => String(h.des).toUpperCase() === up) || null;
    const pwr = compPower[selectedPartDes] ?? compPower[`X_${selectedPartDes}`] ?? 0;
    const isReg = /^U\d+/i.test(selectedPartDes) || Boolean(hs && hs.tJunctionC > 45);
    return {
      des: sheetPart?.des || bomItem?.des || selectedPartDes,
      val: sheetPart?.val || bomItem?.mpn || bomItem?.val || '',
      mpn: bomItem?.mpn || '',
      pkg: bomItem?.pkg || '',
      lcsc: bomItem?.lcsc || '',
      powerMw: Number((pwr * 1000).toFixed(1)),
      tjC: hs ? Number(hs.tJunctionC) : null,
      status: hs?.status || 'PASS',
      isReg,
    };
  }, [selectedPartDes, project, activeSheet, hotspots, compPower]);

  if (mode === 'netlist') {
    return (
      <div className="es-panel" style={{ flex: 1, minHeight: 0 }}>
        <textarea
          className="es-netlist-editor"
          value={netlist}
          onChange={(e) => onNetlistChange(e.target.value)}
          spellCheck={false}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              onRunSim();
            }
          }}
        />
        <div
          style={{
            padding: '5px 12px',
            background: 'var(--bg-subtle)',
            borderTop: '1px solid var(--border)',
            fontSize: 10.5,
            color: 'var(--text-muted)',
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          <span>支持 .SUBCKT / .PARAM / R / C(ESR) / L(DCR) / V(SIN,PULSE,PWL) / D / M / Q / OPAMP / NE555 / BUCK_CTRL / LDO</span>
          <span>快捷键 F5 或 Ctrl + Enter 运行全量联仿</span>
        </div>
      </div>
    );
  }

  return (
    <div className="es-panel" style={{ flex: 1, minHeight: 0 }}>
      {activeSheet ? (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
          <div
            ref={wrapRef}
            className="es-canvas-wrap"
            onWheel={handleWheel}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            onClick={() => {
              if (schTool === 'WIRE' && wireStart) {
                setWireStart(null);
                setWireCursor(null);
              }
              if (!movedRef.current && !boxSelectMode && onSelectPart) onSelectPart(null);
            }}
          >
            {/* Top-Left Floating Glass Sheet Switcher */}
            {sheets.length > 1 && (
              <div
                ref={sheetMenuRef}
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                style={{ position: 'absolute', top: 12, left: 14, zIndex: 18 }}
              >
                <div className="es-sheet-pill">
                  <button
                    type="button"
                    className="es-hud-btn"
                    style={{ width: 24, padding: 0 }}
                    disabled={sheetIdx <= 0}
                    onClick={() => onSheetIdxChange && onSheetIdxChange(Math.max(0, sheetIdx - 1))}
                    title="上一页原理图"
                    aria-label="上一页"
                  >
                    <CaretLeft size={12} />
                  </button>
                  <button
                    type="button"
                    className="es-hud-btn"
                    style={{ maxWidth: 240, overflow: 'hidden' }}
                    onClick={() => setSheetMenuOpen((v) => !v)}
                    title="切换原理图分页"
                  >
                    <span className="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                      P{sheetIdx + 1}/{sheets.length}
                    </span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)' }}>
                      {activeSheet.title || `Sheet ${sheetIdx + 1}`}
                    </span>
                    <CaretDown size={11} style={{ flexShrink: 0 }} />
                  </button>
                  <button
                    type="button"
                    className="es-hud-btn"
                    style={{ width: 24, padding: 0 }}
                    disabled={sheetIdx >= sheets.length - 1}
                    onClick={() => onSheetIdxChange && onSheetIdxChange(Math.min(sheets.length - 1, sheetIdx + 1))}
                    title="下一页原理图"
                    aria-label="下一页"
                  >
                    <CaretRight size={12} />
                  </button>
                </div>

                {sheetMenuOpen && (
                  <div className="es-pop-menu" style={{ minWidth: 250, maxHeight: 280, overflowY: 'auto' }}>
                    {sheets.map((s, idx) => (
                      <button
                        key={`sheet-${s.sheetIndex ?? idx}-${idx}`}
                        type="button"
                        className={`es-pop-item ${idx === sheetIdx ? 'active' : ''}`}
                        onClick={() => {
                          if (onSheetIdxChange) onSheetIdxChange(idx);
                          setSheetMenuOpen(false);
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          P{s.sheetIndex ?? idx + 1}: {s.title}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Floating Box-Select Subcircuit Bar */}
            {(boxSelectMode || boxSelectedDes.length > 0 || subcircuitActive) && (
              <div
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                className="es-hud-pill"
                style={{
                  position: 'absolute',
                  top: sheets.length > 1 ? 52 : 12,
                  left: 14,
                  zIndex: 16,
                  gap: 8,
                  padding: '4px 12px',
                  fontSize: 11.5,
                }}
              >
                {subcircuitActive && (
                  <>
                    <span className="es-badge PASS">局部子电路仿真</span>
                    <button
                      type="button"
                      className="es-tbtn es-tbtn-outline"
                      style={{ height: 22 }}
                      onClick={() => onRestoreFullNetlist && onRestoreFullNetlist()}
                    >
                      <ArrowCounterClockwise size={11} /> 恢复全板网表
                    </button>
                  </>
                )}
                {boxSelectMode && boxSelectedDes.length === 0 && (
                  <span style={{ color: 'var(--text-secondary)' }}>按住左键拖拽框选目标器件子电路...</span>
                )}
                {boxSelectedDes.length > 0 && (
                  <>
                    <span className="mono" style={{ fontWeight: 600 }}>
                      已框选 {boxSelectedDes.length} 颗 ({boxSelectedDes.slice(0, 4).join(', ')}{boxSelectedDes.length > 4 ? '...' : ''})
                    </span>
                    <button
                      type="button"
                      className="es-tbtn es-tbtn-primary"
                      style={{ height: 22 }}
                      onClick={() => {
                        if (onRunSubcircuit) onRunSubcircuit(sheetIdx, boxSelectedDes);
                        if (onBoxSelectModeChange) onBoxSelectModeChange(false);
                      }}
                    >
                      <Play size={10} weight="fill" /> 仿真选中子电路
                    </button>
                    <button
                      type="button"
                      className="es-chip"
                      onClick={() => {
                        setBoxSelectedDes([]);
                        if (onBoxSelectModeChange) onBoxSelectModeChange(false);
                      }}
                    >
                      取消
                    </button>
                  </>
                )}
              </div>
            )}

            <svg
              ref={svgRef}
              width="100%"
              height="100%"
              viewBox={`${fX} ${fY} ${fW} ${fH}`}
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
                cursor: boxSelectMode ? 'crosshair' : dragRef.current ? 'grabbing' : 'default',
              }}
            >
              {/* Clean Subtle Drawing Sheet Boundary */}
              <rect x={fX + 4} y={fY + 4} width={fW - 8} height={fH - 8} fill="none" stroke="var(--sch-frame)" strokeOpacity="0.45" strokeWidth="0.7" rx="4" />

              {(activeSheet.zones || []).map((z, idx) => (
                <rect
                  key={idx}
                  x={z.x}
                  y={z.y}
                  width={z.w}
                  height={z.h}
                  rx="1"
                  fill="none"
                  stroke="var(--sch-frame)"
                  strokeWidth="0.8"
                  strokeDasharray="4 3"
                />
              ))}

              {(activeSheet.wires || []).map((w, idx) => {
                const sig = w.net && w.net !== '0' ? `V(${w.net})` : '';
                const probeCol = sig ? probeColorMap[sig] : null;
                const isDelHover = schTool === 'DEL_WIRE' && hoveredWireIdx === idx;
                return (
                  <g
                    key={idx}
                    style={{ cursor: schTool === 'DEL_WIRE' ? 'not-allowed' : sig && !boxSelectMode ? 'pointer' : 'inherit' }}
                    onMouseEnter={() => {
                      if (schTool === 'DEL_WIRE') setHoveredWireIdx(idx);
                    }}
                    onMouseLeave={() => {
                      if (hoveredWireIdx === idx) setHoveredWireIdx(null);
                    }}
                    onClick={(e) => {
                      if (boxSelectMode) return;
                      e.stopPropagation();
                      if (schTool === 'DEL_WIRE' && onDeleteWire) {
                        onDeleteWire(idx);
                        setHoveredWireIdx(null);
                        return;
                      }
                      if (sig) onToggleProbe(sig);
                    }}
                  >
                    <line x1={w.x1} y1={w.y1} x2={w.x2} y2={w.y2} stroke="transparent" strokeWidth="10" />
                    <line
                      x1={w.x1}
                      y1={w.y1}
                      x2={w.x2}
                      y2={w.y2}
                      stroke={isDelHover ? 'var(--crit)' : probeCol || (w.net === '0' ? 'var(--sch-gnd)' : 'var(--sch-wire)')}
                      strokeWidth={isDelHover ? 2.6 : probeCol ? 2.3 : 1.45}
                      strokeLinecap="round"
                    />
                  </g>
                );
              })}

              {schTool === 'WIRE' && wireStart && wireCursor && (
                <path
                  d={`M ${wireStart.x} ${wireStart.y} L ${wireCursor.x} ${wireStart.y} L ${wireCursor.x} ${wireCursor.y}`}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="1.7"
                  strokeDasharray="4 3"
                  pointerEvents="none"
                />
              )}

              {junctionPoints.map((jp, idx) => {
                const sig = jp.net && jp.net !== '0' ? `V(${jp.net})` : '';
                const pCol = sig ? probeColorMap[sig] : null;
                return (
                  <circle
                    key={`j-${idx}`}
                    cx={jp.x}
                    cy={jp.y}
                    r="2.2"
                    fill={pCol || (jp.net === '0' ? 'var(--sch-gnd)' : 'var(--sch-wire)')}
                  />
                );
              })}

              {(activeSheet.netFlags || []).map((nf, idx) => {
                const isGnd = nf.net === '0' || nf.net.toUpperCase() === 'GND';
                return isGnd ? (
                  <g key={idx} transform={`translate(${nf.x}, ${nf.y})`}>
                    <line x1="0" y1="0" x2="0" y2="6" stroke="var(--sch-gnd)" strokeWidth="1.4" />
                    <line x1="-8" y1="6" x2="8" y2="6" stroke="var(--sch-gnd)" strokeWidth="1.6" />
                    <line x1="-5" y1="9.5" x2="5" y2="9.5" stroke="var(--sch-gnd)" strokeWidth="1.4" />
                    <line x1="-2" y1="13" x2="2" y2="13" stroke="var(--sch-gnd)" strokeWidth="1.2" />
                  </g>
                ) : (
                  <g
                    key={idx}
                    transform={`translate(${nf.x}, ${nf.y})`}
                    style={{ cursor: 'pointer' }}
                    onClick={(e) => {
                      if (boxSelectMode) return;
                      e.stopPropagation();
                      onToggleProbe(`V(${nf.net})`);
                    }}
                  >
                    <line x1="0" y1="0" x2="0" y2="-10" stroke="var(--sch-sup)" strokeWidth="1.5" />
                    <line x1="-7" y1="-10" x2="7" y2="-10" stroke="var(--sch-sup)" strokeWidth="1.8" />
                    <text x="0" y="-13" textAnchor="middle" fill="var(--sch-sup)" fontSize="8.5" fontFamily="Consolas" fontWeight="bold">
                      {nf.net}
                    </text>
                  </g>
                );
              })}

              {(activeSheet.parts || []).map((pt, ptIdx) => {
                if (!Number.isFinite(Number(pt?.x)) || !Number.isFinite(Number(pt?.y))) {
                  return null;
                }
                const pwrW = compPower[pt.des] ?? compPower[`X_${pt.des}`] ?? 0;
                const isHot = pwrW >= 0.8;
                const isSel = (selectedPartDes && selectedPartDes === pt.des) || boxSelectedDes.includes(pt.des);
                const isIcBox = pt.w >= 64 && pt.h >= 50;
                const isVert = !isIcBox && pt.h > pt.w * 1.25;

                const desX = isIcBox ? pt.x + 12 : isVert ? pt.x + pt.w + 4 : pt.cx;
                const desY = isIcBox ? pt.y + 4 : isVert ? pt.cy - 3 : pt.y - 5;
                const desAnchor = isIcBox || isVert ? 'start' : 'middle';

                const valX = isIcBox ? pt.cx : isVert ? pt.x + pt.w + 4 : pt.cx;
                const valY = isIcBox ? pt.cy + 3 : isVert ? pt.cy + 7 : pt.y + pt.h + 10;
                const valAnchor = isVert ? 'start' : 'middle';

                const isDragging = draggingPart && draggingPart.des === pt.des;
                const dragTx = isDragging ? draggingPart.dx : 0;
                const dragTy = isDragging ? draggingPart.dy : 0;
                const bodyTx = pt.moveDx || 0;
                const bodyTy = pt.moveDy || 0;

                return (
                  <g
                    key={`${pt.des}-${ptIdx}`}
                    transform={dragTx || dragTy ? `translate(${dragTx}, ${dragTy})` : undefined}
                    style={{ cursor: boxSelectMode ? 'crosshair' : schTool === 'MOVE' ? 'grab' : 'pointer' }}
                    onMouseDown={(e) => {
                      if (boxSelectMode || schTool !== 'MOVE' || e.button !== 0) return;
                      e.stopPropagation();
                      const sp = clientToSvgPoint(e.clientX, e.clientY);
                      if (sp) {
                        const initDrag = { des: pt.des, startX: sp.x, startY: sp.y, dx: 0, dy: 0 };
                        draggingPartRef.current = initDrag;
                        setDraggingPart(initDrag);
                        if (onSelectPart) onSelectPart(pt);
                      }
                    }}
                    onClick={(e) => {
                      if (boxSelectMode) return;
                      e.stopPropagation();
                      if (onSelectPart) onSelectPart(pt);
                    }}
                    onDoubleClick={(e) => {
                      if (boxSelectMode || !onQuickEditPart) return;
                      e.stopPropagation();
                      setQuickEdit({ des: pt.des, val: String(pt.val || '') });
                      if (onSelectPart) onSelectPart(pt);
                    }}
                  >
                    {isSel && (
                      <rect
                        x={pt.x - 4}
                        y={pt.y - 4}
                        width={pt.w + 8}
                        height={pt.h + 8}
                        rx="2"
                        fill="var(--accent-soft)"
                        stroke="var(--accent)"
                        strokeWidth="1.1"
                        strokeDasharray="3 2"
                      />
                    )}
                    {isHot && !isSel && (
                      <rect
                        x={pt.x - 3}
                        y={pt.y - 3}
                        width={pt.w + 6}
                        height={pt.h + 6}
                        rx="2"
                        fill="rgba(220, 38, 38, 0.06)"
                        stroke="#dc2626"
                        strokeWidth="1.0"
                        strokeDasharray="3 2"
                      />
                    )}
                    <g
                      transform={`${bodyTx || bodyTy ? `translate(${bodyTx}, ${bodyTy}) ` : ''}${pt.rot ? `rotate(${pt.rot}, ${pt.cx - bodyTx}, ${pt.cy - bodyTy})` : ''}`.trim() || undefined}
                      dangerouslySetInnerHTML={{ __html: pt.svgBody }}
                    />
                    <text
                      x={desX}
                      y={desY}
                      textAnchor={desAnchor}
                      fill="var(--sch-label)"
                      fontSize="8.8"
                      fontWeight="bold"
                      fontFamily="Consolas"
                    >
                      {pt.des}
                    </text>
                    <text
                      x={valX}
                      y={valY}
                      textAnchor={valAnchor}
                      fill="var(--sch-val)"
                      fontSize="8"
                      fontFamily="Consolas"
                    >
                      {pt.val}
                    </text>
                    {showOpBadges && pwrW >= 0.02 && (
                      <g
                        transform={
                          isIcBox
                            ? `translate(${pt.x + pt.w - 30}, ${pt.y + 1})`
                            : `translate(${pt.cx}, ${pt.y + pt.h + 21})`
                        }
                      >
                        <rect
                          x={isIcBox ? '-18' : '-19'}
                          y="-6.5"
                          width={isIcBox ? '36' : '38'}
                          height="10.5"
                          rx="1.5"
                          fill={isHot ? 'var(--crit-bg)' : 'var(--sch-op-bg)'}
                          stroke={isHot ? 'var(--crit-border)' : 'var(--sch-op-border)'}
                          strokeWidth="0.7"
                        />
                        <text
                          x="0"
                          y="1"
                          textAnchor="middle"
                          fill={isHot ? 'var(--crit)' : 'var(--sch-val)'}
                          fontSize="7.2"
                          fontFamily="Consolas"
                          fontWeight="600"
                        >
                          {pwrW >= 1 ? `${pwrW.toFixed(2)}W` : `${(pwrW * 1000).toFixed(0)}mW`}
                        </text>
                      </g>
                    )}

                    {(pt.pins || []).map((pin, pIdx) => {
                      const sig = pin.net && pin.net !== '0' ? `V(${pin.net})` : '';
                      const pCol = sig ? probeColorMap[sig] : null;
                      const isWireStart =
                        schTool === 'WIRE' &&
                        wireStart &&
                        wireStart.partDes === pt.des &&
                        String(wireStart.pinNum) === String(pin.num ?? pIdx);
                      const isWireTargetReady = schTool === 'WIRE';
                      return (
                        <circle
                          key={pIdx}
                          cx={pin.x}
                          cy={pin.y}
                          r={isWireStart ? 4.8 : isWireTargetReady ? 3.8 : pCol ? 3.5 : 2.1}
                          fill={isWireStart ? 'var(--accent)' : pCol || 'var(--sch-pin)'}
                          stroke={isWireTargetReady ? 'var(--accent)' : 'var(--sch-paper)'}
                          strokeWidth={isWireTargetReady ? '1.1' : '0.8'}
                          style={{ cursor: isWireTargetReady ? 'crosshair' : sig && !boxSelectMode ? 'pointer' : 'inherit' }}
                          onMouseDown={(e) => {
                            if (isWireTargetReady) e.stopPropagation();
                          }}
                          onClick={(e) => {
                            if (boxSelectMode) return;
                            e.stopPropagation();
                            if (isWireTargetReady) {
                              const clickedPin = {
                                partDes: pt.des,
                                pinNum: String(pin.num ?? pIdx),
                                pinName: pin.name || String(pIdx + 1),
                                x: pin.x,
                                y: pin.y,
                                net: pin.net || '',
                              };
                              if (!wireStart) {
                                setWireStart(clickedPin);
                                setWireCursor({ x: pin.x, y: pin.y });
                              } else {
                                if (wireStart.partDes !== clickedPin.partDes || wireStart.pinNum !== clickedPin.pinNum) {
                                  if (onConnectPins) onConnectPins(wireStart, clickedPin);
                                }
                                setWireStart(null);
                                setWireCursor(null);
                              }
                              return;
                            }
                            if (sig) onToggleProbe(sig);
                          }}
                        >
                          <title>{`${pt.des}.${pin.name} -> Net: ${pin.net || 'NC'}`}</title>
                        </circle>
                      );
                    })}
                  </g>
                );
              })}

              {netLabelPositions.map((nl) => {
                const sig = `V(${nl.net})`;
                const pCol = probeColorMap[sig];
                const vVal = opNodes[nl.net];
                const labelTxt =
                  showOpBadges && typeof vVal === 'number'
                    ? `${nl.net} ${vVal.toFixed(2)}V`
                    : nl.net;
                const boxW = Math.max(40, labelTxt.length * 5.5 + 12);
                const x0 = -boxW * 0.5;
                return (
                  <g
                    key={nl.net}
                    transform={`translate(${nl.x}, ${nl.y})`}
                    style={{ cursor: 'pointer' }}
                    onClick={(e) => {
                      if (boxSelectMode) return;
                      e.stopPropagation();
                      onToggleProbe(sig);
                    }}
                  >
                    <rect
                      x={x0}
                      y="-14"
                      width={boxW}
                      height="14"
                      rx="1.5"
                      fill="var(--sch-op-bg)"
                      stroke={pCol || 'var(--sch-op-border)'}
                      strokeWidth="0.85"
                    />
                    {pCol && (
                      <rect x={x0} y="-14" width="3" height="14" rx="1" fill={pCol} />
                    )}
                    <text
                      x={pCol ? '1.5' : '0'}
                      y="-4.2"
                      textAnchor="middle"
                      fill="var(--sch-label)"
                      fontSize="8"
                      fontWeight="600"
                      fontFamily="Consolas"
                    >
                      {labelTxt}
                    </text>
                  </g>
                );
              })}

              {pulsingDes && (() => {
                const pt = (activeSheet.parts || []).find((p) => p.des === pulsingDes);
                if (!pt || !Number.isFinite(Number(pt.x)) || !Number.isFinite(Number(pt.y))) return null;
                return (
                  <rect
                    className="es-focus-ring"
                    x={Number(pt.x) - 10}
                    y={Number(pt.y) - 10}
                    width={Number(pt.w || 30) + 20}
                    height={Number(pt.h || 20) + 20}
                    rx="6"
                    fill="rgba(0, 102, 255, 0.08)"
                    stroke="var(--accent)"
                    pointerEvents="none"
                  />
                );
              })()}

              {marquee && (
                <rect
                  x={Math.min(marquee.x0, marquee.x1)}
                  y={Math.min(marquee.y0, marquee.y1)}
                  width={Math.abs(marquee.x1 - marquee.x0)}
                  height={Math.abs(marquee.y1 - marquee.y0)}
                  fill="rgba(76, 139, 245, 0.14)"
                  stroke="var(--accent)"
                  strokeWidth="1.2"
                  strokeDasharray="4 2"
                />
              )}
            </svg>
          </div>

          {/* Lightweight Floating Component Quick-Card */}
          {selectedQuickInfo && !quickEdit && (
            <div
              className="es-quick-card"
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                  <span className="mono" style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--accent)' }}>
                    {selectedQuickInfo.des}
                  </span>
                  {selectedQuickInfo.lcsc && (
                    <a
                      href={`https://so.szlcsc.com/global.html?k=${encodeURIComponent(selectedQuickInfo.lcsc)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="es-chip"
                      style={{ height: 21, padding: '0 7px', fontSize: 10.5, textDecoration: 'none' }}
                    >
                      {selectedQuickInfo.lcsc} <ArrowSquareOut size={10} />
                    </a>
                  )}
                </div>
                <button
                  type="button"
                  className="es-icon-flat"
                  onClick={() => onSelectPart && onSelectPart(null)}
                  title="关闭悬浮卡"
                  aria-label="关闭悬浮卡"
                >
                  <X size={13} />
                </button>
              </div>

              <div style={{ fontSize: 12, color: 'var(--text-primary)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {selectedQuickInfo.mpn || selectedQuickInfo.val}
                {selectedQuickInfo.pkg ? ` (${selectedQuickInfo.pkg})` : ''}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5 }} className="mono">
                <span style={{ color: 'var(--text-secondary)' }}>功耗 {selectedQuickInfo.powerMw} mW</span>
                {selectedQuickInfo.tjC !== null && (
                  <span style={{ color: selectedQuickInfo.status === 'PASS' ? 'var(--pass)' : selectedQuickInfo.status === 'WARN' ? 'var(--warn)' : 'var(--crit)', fontWeight: 600 }}>
                    结温 {selectedQuickInfo.tjC.toFixed(1)}°C
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {onQuickEditPart && (
                  <button
                    type="button"
                    className="es-btn-subtle"
                    style={{ borderRadius: 999 }}
                    onClick={() => setQuickEdit({ des: selectedQuickInfo.des, val: selectedQuickInfo.val })}
                  >
                    改值重仿
                  </button>
                )}
                {onLocatePcb && (
                  <button
                    type="button"
                    className="es-btn-subtle"
                    style={{ borderRadius: 999 }}
                    onClick={() => onLocatePcb(selectedQuickInfo.des)}
                  >
                    <Fire size={12} color="var(--crit)" /> 热图定位
                  </button>
                )}
                {onInspectRegulator && selectedQuickInfo.isReg && (
                  <button
                    type="button"
                    className="es-btn-subtle"
                    style={{ borderRadius: 999 }}
                    onClick={() => onInspectRegulator({ des: selectedQuickInfo.des })}
                  >
                    <Lightning size={12} color="var(--accent)" /> 环路体检
                  </button>
                )}
              </div>
            </div>
          )}

          {quickEdit && (
            <div
              style={{
                position: 'absolute',
                top: 10,
                right: 12,
                zIndex: 20,
                background: 'var(--bg-surface)',
                border: '1.5px solid var(--accent)',
                borderRadius: 4,
                padding: '8px 10px',
                boxShadow: '0 8px 20px rgba(0,0,0,0.18)',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11.5,
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <span className="mono" style={{ fontWeight: 700, color: 'var(--accent)' }}>
                {quickEdit.des}
              </span>
              <input
                type="text"
                autoFocus
                className="es-input mono"
                style={{ width: 98, height: 24, fontSize: 11.5 }}
                value={quickEdit.val}
                onChange={(e) => setQuickEdit({ ...quickEdit, val: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (onQuickEditPart && quickEdit.val.trim()) {
                      onQuickEditPart(quickEdit.des, quickEdit.val.trim());
                    }
                    setQuickEdit(null);
                  } else if (e.key === 'Escape') {
                    setQuickEdit(null);
                  }
                }}
              />
              <button
                type="button"
                className="es-tbtn es-tbtn-primary"
                style={{ height: 24, padding: '0 8px' }}
                onClick={() => {
                  if (onQuickEditPart && quickEdit.val.trim()) {
                    onQuickEditPart(quickEdit.des, quickEdit.val.trim());
                  }
                  setQuickEdit(null);
                }}
              >
                应用重算
              </button>
              <button
                type="button"
                className="es-tbtn es-tbtn-outline"
                style={{ height: 24, padding: '0 6px' }}
                onClick={() => setQuickEdit(null)}
              >
                取消
              </button>
            </div>
          )}

          {/* Bottom-Center Floating Glass Canvas HUD */}
          <div
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            className="es-hud-pill"
            style={{
              position: 'absolute',
              bottom: 16,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 15,
            }}
          >
            {(onAddComponent || onDeleteComponent || onMoveSchematicPart || onConnectPins) && (
              <>
                {[
                  { id: 'SELECT', label: '选择', title: '点选器件 / 放置电压电流探针' },
                  { id: 'MOVE', label: '移动', title: '按住器件直接拖拽挪位，相连导线同步联动' },
                  { id: 'WIRE', label: '连线', title: '依次点击引脚 A 与引脚 B 进行正交连线并同步网表' },
                  { id: 'DEL_WIRE', label: '删线', title: '点击任意导线删除一段连接' },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`es-hud-btn ${schTool === m.id ? 'active' : ''}`}
                    title={m.title}
                    onClick={() => {
                      setSchTool(m.id);
                      setWireStart(null);
                      setWireCursor(null);
                      setHoveredWireIdx(null);
                    }}
                  >
                    {m.label}
                  </button>
                ))}
                {onAddComponent && (
                  <>
                    <span className="es-hud-sep" />
                    <button type="button" className="es-hud-btn" onClick={() => onAddComponent('R')} title="向主输出轨自由并联新电阻并自动重绘网表与原理图">
                      + R
                    </button>
                    <button type="button" className="es-hud-btn" onClick={() => onAddComponent('C')} title="向主输出轨自由并联新去耦电容">
                      + C
                    </button>
                    <button type="button" className="es-hud-btn" onClick={() => onAddComponent('TVS')} title="在输入端自由并联 8kV TVS 钳位器件">
                      + TVS
                    </button>
                  </>
                )}
                {onDeleteComponent && selectedPartDes && !/^V/i.test(selectedPartDes) && (
                  <>
                    <span className="es-hud-sep" />
                    {onRotateSchematicPart && (
                      <button
                        type="button"
                        className="es-hud-btn"
                        onClick={() => onRotateSchematicPart(selectedPartDes)}
                        title="顺时针旋转当前选中器件 90 度"
                      >
                        旋转 90°
                      </button>
                    )}
                    <button
                      type="button"
                      className="es-hud-btn danger"
                      onClick={() => onDeleteComponent(selectedPartDes)}
                      title="从网表与 BOM 中移除当前选中的器件"
                    >
                      删除 {selectedPartDes}
                    </button>
                  </>
                )}
                <span className="es-hud-sep" />
              </>
            )}

            {onZoomChange && (
              <>
                <button
                  type="button"
                  className="es-hud-btn"
                  style={{ width: 24, padding: 0 }}
                  onClick={() => onZoomChange(Math.max(0.45, Number((zoom / 1.2).toFixed(3))))}
                  title="缩小画布"
                  aria-label="缩小画布"
                >
                  <MagnifyingGlassMinus size={13} />
                </button>
                <button
                  type="button"
                  className="es-hud-btn mono"
                  style={{ fontSize: 11, padding: '0 6px' }}
                  onClick={() => {
                    onZoomChange(1.0);
                    setPan({ x: 0, y: 0 });
                  }}
                  title="点击复位视角至 100%"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  className="es-hud-btn"
                  style={{ width: 24, padding: 0 }}
                  onClick={() => onZoomChange(Math.min(3.5, Number((zoom * 1.2).toFixed(3))))}
                  title="放大画布"
                  aria-label="放大画布"
                >
                  <MagnifyingGlassPlus size={13} />
                </button>
                {(zoom !== 1 || pan.x !== 0 || pan.y !== 0) && (
                  <button
                    type="button"
                    className="es-hud-btn"
                    style={{ width: 24, padding: 0 }}
                    onClick={() => {
                      onZoomChange(1.0);
                      setPan({ x: 0, y: 0 });
                    }}
                    title="适应画布"
                    aria-label="适应画布"
                  >
                    <ArrowsOutSimple size={12} />
                  </button>
                )}
              </>
            )}

            {schTool === 'WIRE' && wireStart && (
              <>
                <span className="es-hud-sep" />
                <span className="mono" style={{ color: 'var(--accent)', fontSize: 10.5, paddingRight: 4 }}>
                  起点 {wireStart.partDes}.{wireStart.pinName} (Esc 取消)
                </span>
              </>
            )}
          </div>
        </div>
      ) : (
        <div
          className="es-canvas-wrap"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', fontSize: 12 }}
        >
          正在加载嘉立创矢量原理图...
        </div>
      )}
    </div>
  );
}
