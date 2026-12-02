import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowsOutSimple,
  Code,
  Crosshair,
  Eye,
  Lightning,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  Play,
} from '@phosphor-icons/react';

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
        kind: lead,
        nodes: `${toks[1]} - ${toks[2]}`,
        valueToken: toks[3],
      });
    } else if (lead === 'V') {
      const dcMatch = trimmed.match(/\bDC\s+([^\s]+)/i);
      if (dcMatch) {
        items.push({
          lineIdx,
          name,
          kind: 'V',
          nodes: `${toks[1]} - ${toks[2]}`,
          valueToken: dcMatch[1],
          isDcSource: true,
        });
      }
    }
  });
  return items.slice(0, 12);
}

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
  simRunning,
}) {
  const [tab, setTab] = useState('schematic'); // 'schematic' | 'netlist'
  const [sheetIdx, setSheetIdx] = useState(0);
  const [showOpBadges, setShowOpBadges] = useState(true);
  const [zoom, setZoom] = useState(1.0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef(null);

  useEffect(() => {
    setSheetIdx(0);
    setZoom(1.0);
    setPan({ x: 0, y: 0 });
  }, [project?.id]);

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

  const tweakItems = useMemo(() => extractTweakableElements(netlist), [netlist]);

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

  // Auto-compute wire junction dots where 3+ wire endpoints meet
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

  // Net labels with simple component bounding-box collision avoidance
  const netLabelPositions = useMemo(() => {
    if (!activeSheet) return [];
    const partBoxes = (activeSheet.parts || []).map((pt) => ({
      x: pt.x - 4,
      y: pt.y - 10,
      w: pt.w + 8,
      h: pt.h + 24,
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
      const txt = showOpBadges && typeof vVal === 'number' ? `${n}: ${vVal.toFixed(2)}V` : n;
      const bw = Math.max(40, txt.length * 5.6 + 10);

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
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom((z) => Math.min(3.5, Math.max(0.45, Number((z * factor).toFixed(3)))));
  };

  const handleMouseDown = (e) => {
    if (e.button !== 0) return;
    dragRef.current = { startX: e.clientX - pan.x, startY: e.clientY - pan.y };
  };

  const handleMouseMove = (e) => {
    if (!dragRef.current) return;
    setPan({
      x: e.clientX - dragRef.current.startX,
      y: e.clientY - dragRef.current.startY,
    });
  };

  const handleMouseUp = () => {
    dragRef.current = null;
  };

  const resetView = () => {
    setZoom(1.0);
    setPan({ x: 0, y: 0 });
  };

  const vb = activeSheet?.viewBox || [0, 50, 650, 280];
  const padF = 16;
  const fX = vb[0] - padF;
  const fY = vb[1] - padF;
  const fW = vb[2] + padF * 2;
  const fH = vb[3] + padF * 2;
  const tbW = Math.min(185, fW * 0.34);
  const tbH = 18;

  return (
    <div className="es-panel">
      <div className="es-panel-header">
        <div className="es-panel-title">
          <Crosshair size={14} color="var(--text-secondary)" weight="bold" style={{ flexShrink: 0 }} />
          <span>原理图交互探针台</span>
          {sheets.length > 1 && (
            <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
              ({sheets.length} 页)
            </span>
          )}
          <span style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
            点击导线或引脚挂载 CH1-CH4
          </span>
        </div>

        <div className="es-toolbar-inline">
          <button
            type="button"
            className={`es-chip ${tab === 'schematic' ? 'active' : ''}`}
            onClick={() => setTab('schematic')}
          >
            <Eye size={12} /> 矢量原理图
          </button>
          <button
            type="button"
            className={`es-chip ${tab === 'netlist' ? 'active' : ''}`}
            onClick={() => setTab('netlist')}
          >
            <Code size={12} /> SPICE 网表源码
          </button>
          {tab === 'schematic' && (
            <>
              <button
                type="button"
                className={`es-chip ${showOpBadges ? 'active' : ''}`}
                onClick={() => setShowOpBadges((v) => !v)}
              >
                <Lightning size={12} /> .OP 电位
              </button>
              <button type="button" className="es-chip" onClick={() => setZoom((z) => Math.min(3.5, z * 1.2))} title="放大">
                <MagnifyingGlassPlus size={12} />
              </button>
              <button type="button" className="es-chip" onClick={() => setZoom((z) => Math.max(0.45, z / 1.2))} title="缩小">
                <MagnifyingGlassMinus size={12} />
              </button>
              <button type="button" className="es-chip" onClick={resetView} title="复位视图">
                <ArrowsOutSimple size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      <div className="es-sch-layout">
        {tab === 'schematic' ? (
          activeSheet ? (
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
              <div
                className="es-canvas-wrap"
                onWheel={handleWheel}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp}
              >
                <svg
                  width="100%"
                  height="100%"
                  viewBox={`${fX} ${fY} ${fW} ${fH}`}
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    transformOrigin: 'center center',
                    cursor: dragRef.current ? 'grabbing' : 'grab',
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

                  {/* Electrical Wires (Clickable to Probe) */}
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
                          strokeWidth={probeCol ? 2.4 : 1.5}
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
                    return (
                      <g key={`${pt.des}-${ptIdx}`}>
                        {isHot && (
                          <rect
                            x={pt.x - 4}
                            y={pt.y - 4}
                            width={pt.w + 8}
                            height={pt.h + 8}
                            rx="2"
                            fill="rgba(220, 38, 38, 0.08)"
                            stroke="#dc2626"
                            strokeWidth="1.1"
                            strokeDasharray="3 2"
                          />
                        )}
                        <g dangerouslySetInnerHTML={{ __html: pt.svgBody }} />
                        <text
                          x={pt.h > pt.w * 1.25 ? pt.x + pt.w + 5 : pt.cx}
                          y={pt.h > pt.w * 1.25 ? pt.cy - 3 : pt.y - 5}
                          textAnchor={pt.h > pt.w * 1.25 ? 'start' : 'middle'}
                          fill="var(--sch-label)"
                          fontSize="9"
                          fontWeight="bold"
                          fontFamily="Consolas"
                        >
                          {pt.des}
                        </text>
                        <text
                          x={pt.h > pt.w * 1.25 ? pt.x + pt.w + 5 : pt.cx}
                          y={pt.h > pt.w * 1.25 ? pt.cy + 8 : pt.y + pt.h + 10}
                          textAnchor={pt.h > pt.w * 1.25 ? 'start' : 'middle'}
                          fill="var(--sch-val)"
                          fontSize="8.2"
                          fontFamily="Consolas"
                        >
                          {pt.val}
                        </text>
                        {showOpBadges && pwrW >= 0.02 && (
                          <g transform={`translate(${pt.cx}, ${pt.y + pt.h + 21})`}>
                            <rect
                              x="-21"
                              y="-7"
                              width="42"
                              height="11"
                              rx="2"
                              fill={isHot ? 'rgba(185, 28, 28, 0.92)' : 'var(--sch-op-bg)'}
                              stroke={isHot ? '#b91c1c' : 'var(--sch-op-border)'}
                              strokeWidth="0.8"
                            />
                            <text x="0" y="1" textAnchor="middle" fill={isHot ? '#ffffff' : 'var(--sch-val)'} fontSize="7.5" fontFamily="Consolas" fontWeight="600">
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
                              r={pCol ? 3.8 : 2.3}
                              fill={pCol || 'var(--sch-pin)'}
                              stroke="var(--sch-paper)"
                              strokeWidth="0.9"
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

                  {/* Net Name + Live DC .OP Voltage Callouts */}
                  {netLabelPositions.map((nl) => {
                    const sig = `V(${nl.net})`;
                    const pCol = probeColorMap[sig];
                    const vVal = opNodes[nl.net];
                    const labelTxt =
                      showOpBadges && typeof vVal === 'number'
                        ? `${nl.net}: ${vVal.toFixed(2)}V`
                        : nl.net;
                    const boxW = Math.max(40, labelTxt.length * 5.6 + 10);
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
                          x={-boxW * 0.5}
                          y="-14"
                          width={boxW}
                          height="14.5"
                          rx="2"
                          fill={pCol ? pCol : 'var(--sch-op-bg)'}
                          stroke={pCol || 'var(--sch-op-border)'}
                          strokeWidth="0.9"
                        />
                        <text
                          x="0"
                          y="-4"
                          textAnchor="middle"
                          fill={pCol ? '#ffffff' : 'var(--sch-label)'}
                          fontSize="8.2"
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
                      onClick={() => setSheetIdx(idx)}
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
              正在加载嘉立创矢量图纸...
            </div>
          )
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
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
              <span>Ctrl + Enter 立即重跑仿真</span>
            </div>
          </div>
        )}

        {/* Right Flat Altium/Figma Property Inspector */}
        <div className="es-param-sidebar">
          <div>
            <div className="es-section-head">
              <span>示波器探针通道</span>
              <span className="mono">{activeProbes.length}/4</span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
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
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div className="es-section-head" style={{ marginBottom: 2 }}>
              <span>快速器件调参</span>
              <button
                type="button"
                className="es-btn es-btn-primary"
                style={{ height: 21, padding: '0 8px', fontSize: 10.5 }}
                onClick={onRunSim}
                disabled={simRunning}
              >
                <Play size={10} weight="fill" /> {simRunning ? '求解' : '应用重算'}
              </button>
            </div>

            <div>
              {tweakItems.map((item) => (
                <div key={`${item.name}-${item.lineIdx}`} className="es-inspector-row">
                  <div style={{ minWidth: 0, overflow: 'hidden' }}>
                    <div className="mono" style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {item.name}
                    </div>
                    <div
                      className="mono"
                      style={{ fontSize: 9.5, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                    >
                      {item.nodes}
                    </div>
                  </div>
                  <input
                    type="text"
                    className="es-input"
                    style={{ width: '100%', textAlign: 'right', height: 23 }}
                    value={item.valueToken}
                    onChange={(e) => updateElementValue(item, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onRunSim();
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
