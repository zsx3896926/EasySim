import React, { useMemo, useRef, useState } from 'react';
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

const CHANNEL_COLORS = ['#22d3ee', '#f59e0b', '#34d399', '#fb7185'];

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
  return items.slice(0, 10);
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

  const netLabelPositions = useMemo(() => {
    if (!activeSheet) return [];
    const seen = new Set();
    const out = [];
    for (const w of activeSheet.wires || []) {
      const n = w.net;
      if (!n || n === '0' || seen.has(n)) continue;
      seen.add(n);
      out.push({
        net: n,
        x: (w.x1 + w.x2) * 0.5,
        y: (w.y1 + w.y2) * 0.5 - 8,
      });
    }
    return out;
  }, [activeSheet]);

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

  return (
    <div className="es-panel">
      <div className="es-panel-header">
        <div className="es-panel-title">
          <Crosshair size={15} color="#38bdf8" weight="bold" />
          <span>原理图交互探针台</span>
          {sheets.length > 1 && (
            <select
              className="es-select"
              style={{ padding: '2px 6px', fontSize: 11 }}
              value={sheetIdx}
              onChange={(e) => setSheetIdx(Number(e.target.value))}
            >
              {sheets.map((s, idx) => (
                <option key={idx} value={idx}>
                  P{s.sheetIndex}: {s.title}
                </option>
              ))}
            </select>
          )}
          <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
            点击任意导线或引脚即可挂载示波器通道 CH1-CH4
          </span>
        </div>

        <div className="es-toolbar-inline">
          <button
            type="button"
            className={`es-chip ${tab === 'schematic' ? 'active' : ''}`}
            onClick={() => setTab('schematic')}
          >
            <Eye size={13} /> 矢量原理图
          </button>
          <button
            type="button"
            className={`es-chip ${tab === 'netlist' ? 'active' : ''}`}
            onClick={() => setTab('netlist')}
          >
            <Code size={13} /> SPICE 网表源码
          </button>
          {tab === 'schematic' && (
            <>
              <button
                type="button"
                className={`es-chip ${showOpBadges ? 'active' : ''}`}
                onClick={() => setShowOpBadges((v) => !v)}
              >
                <Lightning size={13} /> 直流电位标注 (.OP)
              </button>
              <button type="button" className="es-chip" onClick={() => setZoom((z) => Math.min(3.5, z * 1.2))} title="放大">
                <MagnifyingGlassPlus size={13} />
              </button>
              <button type="button" className="es-chip" onClick={() => setZoom((z) => Math.max(0.45, z / 1.2))} title="缩小">
                <MagnifyingGlassMinus size={13} />
              </button>
              <button type="button" className="es-chip" onClick={resetView} title="复位视图">
                <ArrowsOutSimple size={13} />
              </button>
            </>
          )}
        </div>
      </div>

      <div className="es-sch-layout">
        {tab === 'schematic' && activeSheet ? (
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
              viewBox={`${vb[0]} ${vb[1]} ${vb[2]} ${vb[3]}`}
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
                cursor: dragRef.current ? 'grabbing' : 'grab',
              }}
            >
              {/* Partition Frame */}
              {(activeSheet.zones || []).map((z, idx) => (
                <rect
                  key={idx}
                  x={z.x}
                  y={z.y}
                  width={z.w}
                  height={z.h}
                  rx="6"
                  fill="rgba(13, 22, 39, 0.45)"
                  stroke="#1e3a5f"
                  strokeWidth="1.2"
                  strokeDasharray="6 4"
                />
              ))}

              {/* Electrical Wires (Clickable to Probe!) */}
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
                      stroke={probeCol || (w.net === '0' ? '#475569' : '#10b981')}
                      strokeWidth={probeCol ? 3.0 : 2.0}
                    />
                  </g>
                );
              })}

              {/* Ground & Supply Flags */}
              {(activeSheet.netFlags || []).map((nf, idx) => {
                const isGnd = nf.net === '0' || nf.net.toUpperCase() === 'GND';
                return isGnd ? (
                  <g key={idx} transform={`translate(${nf.x}, ${nf.y})`}>
                    <line x1="0" y1="0" x2="0" y2="6" stroke="#64748b" strokeWidth="1.8" />
                    <line x1="-9" y1="6" x2="9" y2="6" stroke="#94a3b8" strokeWidth="2" />
                    <line x1="-6" y1="10" x2="6" y2="10" stroke="#94a3b8" strokeWidth="1.7" />
                    <line x1="-3" y1="14" x2="3" y2="14" stroke="#94a3b8" strokeWidth="1.5" />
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
                    <line x1="0" y1="0" x2="0" y2="-10" stroke="#f59e0b" strokeWidth="1.8" />
                    <line x1="-8" y1="-10" x2="8" y2="-10" stroke="#f59e0b" strokeWidth="2.2" />
                    <text x="0" y="-14" textAnchor="middle" fill="#fcd34d" fontSize="9.5" fontFamily="Consolas" fontWeight="bold">
                      {nf.net}
                    </text>
                  </g>
                );
              })}

              {/* Electronic Components */}
              {(activeSheet.parts || []).map((pt) => {
                const pwrW = compPower[pt.des] ?? compPower[`X_${pt.des}`] ?? 0;
                const isHot = pwrW >= 0.8;
                return (
                  <g key={pt.des}>
                    {isHot && (
                      <rect
                        x={pt.x - 4}
                        y={pt.y - 4}
                        width={pt.w + 8}
                        height={pt.h + 8}
                        rx="6"
                        fill="rgba(239, 68, 68, 0.14)"
                        stroke="#ef4444"
                        strokeWidth="1.2"
                        strokeDasharray="3 2"
                      />
                    )}
                    <g dangerouslySetInnerHTML={{ __html: pt.svgBody }} />
                    <text
                      x={pt.h > pt.w * 1.25 ? pt.x + pt.w + 5 : pt.cx}
                      y={pt.h > pt.w * 1.25 ? pt.cy - 4 : pt.y - 6}
                      textAnchor={pt.h > pt.w * 1.25 ? 'start' : 'middle'}
                      fill="#93c5fd"
                      fontSize="10"
                      fontWeight="bold"
                      fontFamily="Consolas"
                    >
                      {pt.des}
                    </text>
                    <text
                      x={pt.h > pt.w * 1.25 ? pt.x + pt.w + 5 : pt.cx}
                      y={pt.h > pt.w * 1.25 ? pt.cy + 8 : pt.y + pt.h + 12}
                      textAnchor={pt.h > pt.w * 1.25 ? 'start' : 'middle'}
                      fill="#cbd5e1"
                      fontSize="9"
                      fontFamily="Consolas"
                    >
                      {pt.val}
                    </text>
                    {showOpBadges && pwrW >= 0.02 && (
                      <g transform={`translate(${pt.cx}, ${pt.y + pt.h + 23})`}>
                        <rect
                          x="-24"
                          y="-8"
                          width="48"
                          height="12"
                          rx="3"
                          fill={isHot ? 'rgba(185, 28, 28, 0.88)' : 'rgba(30, 41, 59, 0.9)'}
                        />
                        <text x="0" y="1" textAnchor="middle" fill="#fff" fontSize="8" fontFamily="Consolas">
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
                          r={pCol ? 4.4 : 2.8}
                          fill={pCol || '#0ea5e9'}
                          stroke="#080d17"
                          strokeWidth="1.2"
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

              {/* Net Name + Live DC .OP Voltage Probe Badges */}
              {netLabelPositions.map((nl) => {
                const sig = `V(${nl.net})`;
                const pCol = probeColorMap[sig];
                const vVal = opNodes[nl.net];
                const labelTxt =
                  showOpBadges && typeof vVal === 'number'
                    ? `${nl.net}: ${vVal.toFixed(2)}V`
                    : nl.net;
                const boxW = Math.max(44, labelTxt.length * 6.2 + 12);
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
                      y="-15"
                      width={boxW}
                      height="16"
                      rx="4"
                      fill={pCol ? pCol : 'rgba(15, 23, 42, 0.92)'}
                      stroke={pCol || '#334155'}
                      strokeWidth="1.2"
                    />
                    <text
                      x="0"
                      y="-4"
                      textAnchor="middle"
                      fill={pCol ? '#041019' : '#e2e8f0'}
                      fontSize="9"
                      fontWeight="bold"
                      fontFamily="Consolas"
                    >
                      {labelTxt}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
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
                padding: '6px 12px',
                background: '#090e19',
                borderTop: '1px solid var(--border-subtle)',
                fontSize: 11,
                color: 'var(--text-muted)',
                display: 'flex',
                justifyContent: 'space-between',
              }}
            >
              <span>支持 R / C(ESR) / L(DCR) / V(SIN,PULSE,PWL) / D / M / Q / OPAMP / NE555 / BUCK_CTRL / LDO</span>
              <span>快捷键 Ctrl + Enter 立即重跑仿真</span>
            </div>
          </div>
        )}

        {/* Right Quick Parameter Tweaker & Active Probes */}
        <div className="es-param-sidebar">
          <div>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 6 }}>
              示波器探针通道 (点击网络切换)
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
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
                          ? { borderColor: col, background: `${col}22`, color: col }
                          : undefined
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
                          ? { borderColor: col, background: `${col}22`, color: col }
                          : undefined
                      }
                      onClick={() => onToggleProbe(sig)}
                    >
                      {sig}
                    </button>
                  );
                })}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-secondary)' }}>
              快速器件调参台
            </span>
            <button
              type="button"
              className="es-btn es-btn-primary"
              style={{ padding: '4px 9px', fontSize: 11 }}
              onClick={onRunSim}
              disabled={simRunning}
            >
              <Play size={12} weight="fill" /> {simRunning ? '求解中...' : '应用重算'}
            </button>
          </div>

          {tweakItems.map((item) => (
            <div key={`${item.name}-${item.lineIdx}`} className="es-param-card">
              <div className="es-param-row">
                <span className="mono" style={{ fontWeight: 700, color: '#93c5fd' }}>
                  {item.name}
                </span>
                <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
                  {item.nodes}
                </span>
              </div>
              <input
                type="text"
                className="es-input"
                style={{ width: '100%' }}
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
  );
}
