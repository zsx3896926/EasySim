import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowCounterClockwise, Play } from '@phosphor-icons/react';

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
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, []);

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

  const vb = activeSheet?.viewBox || [0, 50, 650, 280];
  const padF = 16;
  const fX = vb[0] - padF;
  const fY = vb[1] - padF;
  const fW = vb[2] + padF * 2;
  const fH = vb[3] + padF * 2;
  const tbW = Math.min(188, fW * 0.34);
  const tbH = 18;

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
            {/* Floating Box-Select Subcircuit Bar */}
            {(boxSelectMode || boxSelectedDes.length > 0 || subcircuitActive) && (
              <div
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                style={{
                  position: 'absolute',
                  top: 8,
                  left: 10,
                  zIndex: 10,
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 4,
                  padding: '4px 8px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 11,
                  boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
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
              {/* CAD Engineering Drawing Sheet Border & Coordinate Grid */}
              <rect x={fX + 2} y={fY + 2} width={fW - 4} height={fH - 4} fill="none" stroke="var(--sch-frame)" strokeWidth="0.8" />
              <rect x={fX + 9} y={fY + 9} width={fW - 18} height={fH - 18} fill="none" stroke="var(--sch-frame)" strokeWidth="0.5" />
              {[1, 2, 3, 4].map((col, idx) => {
                const cxPos = fX + 9 + ((idx + 0.5) / 4) * (fW - 18);
                return (
                  <text key={`hc-${col}`} x={cxPos} y={fY + 7.5} textAnchor="middle" fill="var(--sch-frame-text)" fontSize="5.5" fontFamily="Consolas">
                    {col}
                  </text>
                );
              })}
              {['A', 'B'].map((rowLbl, idx) => {
                const cyPos = fY + 9 + ((idx + 0.5) / 2) * (fH - 18);
                return (
                  <text key={`vr-${rowLbl}`} x={fX + 5.5} y={cyPos} textAnchor="middle" fill="var(--sch-frame-text)" fontSize="5.5" fontFamily="Consolas">
                    {rowLbl}
                  </text>
                );
              })}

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

              {marquee && (
                <rect
                  x={Math.min(marquee.x0, marquee.x1)}
                  y={Math.min(marquee.y0, marquee.y1)}
                  width={Math.abs(marquee.x1 - marquee.x0)}
                  height={Math.abs(marquee.y1 - marquee.y0)}
                  fill="rgba(29, 78, 216, 0.12)"
                  stroke="var(--accent)"
                  strokeWidth="1.2"
                  strokeDasharray="4 2"
                />
              )}

              <g transform={`translate(${fX + fW - 9 - tbW}, ${fY + fH - 9 - tbH})`}>
                <rect x="0" y="0" width={tbW} height={tbH} fill="var(--sch-op-bg)" stroke="var(--sch-frame)" strokeWidth="0.7" />
                <text x="6" y="11" fill="var(--sch-frame-text)" fontSize="6.5" fontFamily="Consolas">
                  {`EasySim | ${(project?.name || 'Sheet').slice(0, 20)} | P${activeSheet.sheetIndex || 1}/${sheets.length}`}
                </text>
              </g>
            </svg>
          </div>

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

          {(onAddComponent || onDeleteComponent || onMoveSchematicPart || onConnectPins) && (
            <div
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                bottom: sheets.length > 1 ? 34 : 10,
                left: 10,
                zIndex: 10,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-strong)',
                borderRadius: 4,
                padding: '3px 6px',
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 5,
                fontSize: 10.5,
                boxShadow: '0 4px 10px rgba(0,0,0,0.08)',
                maxWidth: 'calc(100% - 24px)',
              }}
            >
              {[
                { id: 'SELECT', label: '选择', title: '点选器件 / 放置电压电流探针' },
                { id: 'MOVE', label: '移动', title: '按住器件直接拖拽挪位，相连导线同步联动' },
                { id: 'WIRE', label: '连线', title: '依次点击引脚 A 与引脚 B 进行正交连线并同步网表' },
                { id: 'DEL_WIRE', label: '删线', title: '点击任意导线删除一段连接' },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`es-chip ${schTool === m.id ? 'active' : ''}`}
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
              <span style={{ color: 'var(--border-strong)' }}>|</span>
              {onAddComponent && (
                <>
                  <button type="button" className="es-chip" onClick={() => onAddComponent('R')} title="向主输出轨自由并联新电阻并自动重绘网表与原理图">
                    + R
                  </button>
                  <button type="button" className="es-chip" onClick={() => onAddComponent('C')} title="向主输出轨自由并联新去耦电容">
                    + C
                  </button>
                  <button type="button" className="es-chip" onClick={() => onAddComponent('TVS')} title="在输入端自由并联 8kV TVS 钳位器件">
                    + TVS
                  </button>
                </>
              )}
              {onDeleteComponent && selectedPartDes && !/^V/i.test(selectedPartDes) && (
                <>
                  {onRotateSchematicPart && (
                    <button
                      type="button"
                      className="es-chip"
                      onClick={() => onRotateSchematicPart(selectedPartDes)}
                      title="顺时针旋转当前选中器件 90 度"
                    >
                      旋转 90°
                    </button>
                  )}
                  <button
                    type="button"
                    className="es-chip"
                    style={{ color: 'var(--crit)', borderColor: 'var(--crit-border)' }}
                    onClick={() => onDeleteComponent(selectedPartDes)}
                    title="从网表与 BOM 中移除当前选中的器件"
                  >
                    删除 {selectedPartDes}
                  </button>
                </>
              )}
              {schTool === 'WIRE' && wireStart && (
                <span className="mono" style={{ color: 'var(--accent)', fontSize: 10 }}>
                  起点 {wireStart.partDes}.{wireStart.pinName} -&gt; 请点击目标引脚 (Esc 取消)
                </span>
              )}
            </div>
          )}

          {sheets.length > 1 && (
            <div className="es-sheet-tabs">
              {sheets.map((s, idx) => (
                <button
                  key={`sheet-${s.sheetIndex ?? idx}-${idx}`}
                  type="button"
                  className={`es-sheet-tab ${idx === sheetIdx ? 'active' : ''}`}
                  onClick={() => onSheetIdxChange && onSheetIdxChange(idx)}
                >
                  P{s.sheetIndex}: {s.title}
                </button>
              ))}
            </div>
          )}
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
