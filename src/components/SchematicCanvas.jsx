import React, { useMemo, useRef, useState } from 'react';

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
}) {
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef(null);
  const movedRef = useRef(false);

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

  const handleWheel = (e) => {
    e.preventDefault();
    if (!onZoomChange) return;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    onZoomChange(Math.min(3.5, Math.max(0.45, Number((zoom * factor).toFixed(3)))));
  };

  const handleMouseDown = (e) => {
    if (e.button !== 0) return;
    movedRef.current = false;
    dragRef.current = { startX: e.clientX - pan.x, startY: e.clientY - pan.y };
  };

  const handleMouseMove = (e) => {
    if (!dragRef.current) return;
    movedRef.current = true;
    setPan({
      x: e.clientX - dragRef.current.startX,
      y: e.clientY - dragRef.current.startY,
    });
  };

  const handleMouseUp = () => {
    dragRef.current = null;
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
          <span>支持 R / C(ESR) / L(DCR) / V(SIN,PULSE,PWL) / D / M / Q / OPAMP / NE555 / BUCK_CTRL / LDO</span>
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
              if (!movedRef.current && onSelectPart) onSelectPart(null);
            }}
          >
            <svg
              width="100%"
              height="100%"
              viewBox={`${fX} ${fY} ${fW} ${fH}`}
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
                cursor: dragRef.current ? 'grabbing' : 'default',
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

              {/* Partition Frame */}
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

              {/* Electrical Wires */}
              {(activeSheet.wires || []).map((w, idx) => {
                const sig = w.net && w.net !== '0' ? `V(${w.net})` : '';
                const probeCol = sig ? probeColorMap[sig] : null;
                return (
                  <g
                    key={idx}
                    style={{ cursor: sig ? 'pointer' : 'default' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (sig) onToggleProbe(sig);
                    }}
                  >
                    <line x1={w.x1} y1={w.y1} x2={w.x2} y2={w.y2} stroke="transparent" strokeWidth="10" />
                    <line
                      x1={w.x1}
                      y1={w.y1}
                      x2={w.x2}
                      y2={w.y2}
                      stroke={probeCol || (w.net === '0' ? 'var(--sch-gnd)' : 'var(--sch-wire)')}
                      strokeWidth={probeCol ? 2.3 : 1.45}
                      strokeLinecap="round"
                    />
                  </g>
                );
              })}

              {/* Wire Junction Dots */}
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

              {/* Ground & Supply Flags */}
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

              {/* Electronic Components */}
              {(activeSheet.parts || []).map((pt, ptIdx) => {
                const pwrW = compPower[pt.des] ?? compPower[`X_${pt.des}`] ?? 0;
                const isHot = pwrW >= 0.8;
                const isSel = selectedPartDes && selectedPartDes === pt.des;
                const isIcBox = pt.w >= 64 && pt.h >= 50;
                const isVert = !isIcBox && pt.h > pt.w * 1.25;

                const desX = isIcBox ? pt.x + 12 : isVert ? pt.x + pt.w + 4 : pt.cx;
                const desY = isIcBox ? pt.y + 4 : isVert ? pt.cy - 3 : pt.y - 5;
                const desAnchor = isIcBox || isVert ? 'start' : 'middle';

                const valX = isIcBox ? pt.cx : isVert ? pt.x + pt.w + 4 : pt.cx;
                const valY = isIcBox ? pt.cy + 3 : isVert ? pt.cy + 7 : pt.y + pt.h + 10;
                const valAnchor = isVert ? 'start' : 'middle';

                return (
                  <g
                    key={`${pt.des}-${ptIdx}`}
                    style={{ cursor: 'pointer' }}
                    onClick={(e) => {
                      e.stopPropagation();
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
                    <g dangerouslySetInnerHTML={{ __html: pt.svgBody }} />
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

                    {/* Interactive Pin Probe Dots */}
                    {(pt.pins || []).map((pin, pIdx) => {
                      const sig = pin.net && pin.net !== '0' ? `V(${pin.net})` : '';
                      const pCol = sig ? probeColorMap[sig] : null;
                      return (
                        <circle
                          key={pIdx}
                          cx={pin.x}
                          cy={pin.y}
                          r={pCol ? 3.5 : 2.1}
                          fill={pCol || 'var(--sch-pin)'}
                          stroke="var(--sch-paper)"
                          strokeWidth="0.8"
                          style={{ cursor: sig ? 'pointer' : 'default' }}
                          onClick={(e) => {
                            e.stopPropagation();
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

              {/* Refined CAD Voltage Probe Callouts (Clean hairline card + 3px channel accent bar) */}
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

              {/* Engineering Title Block */}
              <g transform={`translate(${fX + fW - 9 - tbW}, ${fY + fH - 9 - tbH})`}>
                <rect x="0" y="0" width={tbW} height={tbH} fill="var(--sch-op-bg)" stroke="var(--sch-frame)" strokeWidth="0.7" />
                <text x="6" y="11" fill="var(--sch-frame-text)" fontSize="6.5" fontFamily="Consolas">
                  {`EasySim | ${(project?.name || 'Sheet').slice(0, 20)} | P${activeSheet.sheetIndex || 1}/${sheets.length}`}
                </text>
              </g>
            </svg>
          </div>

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
