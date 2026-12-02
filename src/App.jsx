import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CaretDown,
  Check,
  Circuitry,
  Cpu,
  Fire,
  Moon,
  Play,
  Robot,
  ShieldCheck,
  Stack,
  Sun,
  UploadSimple,
} from '@phosphor-icons/react';
import SchematicCanvas from './components/SchematicCanvas.jsx';
import OscilloscopePanel from './components/OscilloscopePanel.jsx';
import PcbPhysicsView from './components/PcbPhysicsView.jsx';
import StackupSiView from './components/StackupSiView.jsx';
import BomDfmView from './components/BomDfmView.jsx';
import AiCopilotPanel from './components/AiCopilotPanel.jsx';
import { GatewayModal, ImportModal } from './components/ImportModal.jsx';

export default function App() {
  const [theme, setTheme] = useState('light'); // 'light' | 'dark'
  const [projects, setProjects] = useState([]);
  const [localCandidates, setLocalCandidates] = useState([]);
  const [activeProject, setActiveProject] = useState(null);
  const [projMenuOpen, setProjMenuOpen] = useState(false);
  const projMenuRef = useRef(null);

  const [netlist, setNetlist] = useState('');
  const [activeProbes, setActiveProbes] = useState([]);
  const [pcbEnv, setPcbEnv] = useState({ ambientC: 25, convectionH: 12.5, copperOz: 1.0 });
  const [siConfig, setSiConfig] = useState({
    stackupId: 'JLC04161H-7628',
    mode: 'DIFF_MICROSTRIP',
    traceWidthMm: 0.22,
    traceGapMm: 0.15,
    traceLenMm: 40.0,
    dataRateMbps: 480.0,
    cParasiticPf: 0.85,
    targetZOhm: 90.0,
  });

  const [workspaceTab, setWorkspaceTab] = useState('SCH_SPICE'); // SCH_SPICE | PCB_PHYS | JLC_SI | BOM_DFM
  const [schSplitPct, setSchSplitPct] = useState(54);
  const stageRef = useRef(null);
  const splitDragRef = useRef(false);

  const [simData, setSimData] = useState(null);
  const [baselineSpice, setBaselineSpice] = useState(null);
  const [simRunning, setSimRunning] = useState(false);
  const [errorBanner, setErrorBanner] = useState('');

  const [gatewayInfo, setGatewayInfo] = useState(null);
  const [selectedModel, setSelectedModel] = useState('auto');
  const [showCopilot, setShowCopilot] = useState(true);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [gatewayModalOpen, setGatewayModalOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);

  useEffect(() => {
    const onDocClick = (e) => {
      if (projMenuRef.current && !projMenuRef.current.contains(e.target)) {
        setProjMenuOpen(false);
      }
    };
    const onMouseMove = (e) => {
      if (!splitDragRef.current || !stageRef.current) return;
      const rect = stageRef.current.getBoundingClientRect();
      if (rect.height <= 0) return;
      const pct = ((e.clientY - rect.top) / rect.height) * 100;
      setSchSplitPct(Math.min(72, Math.max(30, Number(pct.toFixed(1)))));
    };
    const onMouseUp = () => {
      splitDragRef.current = false;
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  const runFullSimulation = useCallback(
    async (proj, netlistOverride, envOverride, siOverride, keepBaseline = false) => {
      if (!proj) return;
      setSimRunning(true);
      setErrorBanner('');
      if (keepBaseline && simData?.spice) {
        setBaselineSpice(simData.spice);
      }
      try {
        const resp = await fetch('/api/simulate/full', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            project: proj,
            netlist: netlistOverride ?? proj.spiceNetlist,
            analyses: ['OP', 'TRAN', 'AC'],
            ambientC: (envOverride ?? pcbEnv).ambientC,
            convectionH: (envOverride ?? pcbEnv).convectionH,
            copperOz: (envOverride ?? pcbEnv).copperOz,
            siConfig: siOverride ?? proj.siConfig ?? siConfig,
          }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Simulation failed');
        setSimData(data);
        const availTraces = Object.keys(data?.spice?.tran?.traces || {});
        if (availTraces.length > 0) {
          setActiveProbes((prev) => {
            const valid = prev.filter((p) => availTraces.includes(p));
            if (valid.length > 0) return valid;
            const preferred = availTraces.filter((t) => /V\((VOUT|VDD|VCC|OUT|SW|ADC|PWM)/i.test(t));
            return (preferred.length > 0 ? preferred : availTraces).slice(0, 3);
          });
        }
      } catch (err) {
        setErrorBanner(err.message);
      } finally {
        setSimRunning(false);
      }
    },
    [pcbEnv, siConfig, simData]
  );

  const selectProjectById = useCallback(
    async (projectId) => {
      setProjMenuOpen(false);
      try {
        const resp = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
        const data = await resp.json();
        if (!resp.ok || !data.project) throw new Error(data.error || 'Failed to load project');
        const proj = data.project;
        setActiveProject(proj);
        setNetlist(proj.spiceNetlist || '');
        setActiveProbes(proj.defaultProbes || []);
        setBaselineSpice(null);
        const nextSi = proj.siConfig || siConfig;
        setSiConfig(nextSi);
        await runFullSimulation(proj, proj.spiceNetlist, pcbEnv, nextSi, false);
      } catch (err) {
        setErrorBanner(err.message);
      }
    },
    [pcbEnv, runFullSimulation, siConfig]
  );

  useEffect(() => {
    (async () => {
      try {
        const [healthRes, projRes] = await Promise.all([fetch('/api/health'), fetch('/api/projects')]);
        const healthJson = await healthRes.json();
        const projJson = await projRes.json();
        setGatewayInfo(healthJson.gateway);
        const list = projJson.projects || [];
        setProjects(list);
        setLocalCandidates(projJson.localCandidates || []);
        if (list.length > 0) {
          await selectProjectById(list[0].id);
        }
      } catch (err) {
        setErrorBanner(`后端连接失败: ${err.message}`);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleToggleProbe = (sig) => {
    setActiveProbes((prev) => {
      if (prev.includes(sig)) {
        return prev.length > 1 ? prev.filter((s) => s !== sig) : prev;
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), sig];
      }
      return [...prev, sig];
    });
  };

  const pickResponseProbe = () =>
    activeProbes.find((p) => !/V\((VIN|VBAT|VBUS|VDD_5V)\)/i.test(p)) || activeProbes[0];

  const handleRunSweep = async (stepCfg) => {
    if (!activeProject) return;
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/spice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          netlist,
          analyses: ['OP', 'TRAN', 'AC', 'STEP'],
          probeSignal: pickResponseProbe(),
          stepConfig: stepCfg,
        }),
      });
      const spice = await resp.json();
      if (!resp.ok) throw new Error(spice.error || 'Sweep failed');
      setSimData((prev) => ({ ...prev, spice }));
    } catch (err) {
      setErrorBanner(err.message);
    } finally {
      setSimRunning(false);
    }
  };

  const handleRunMonteCarlo = async (runs) => {
    if (!activeProject) return;
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/spice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          netlist,
          analyses: ['OP', 'TRAN', 'AC', 'MC'],
          probeSignal: pickResponseProbe(),
          mcRuns: runs,
        }),
      });
      const spice = await resp.json();
      if (!resp.ok) throw new Error(spice.error || 'Monte Carlo failed');
      setSimData((prev) => ({ ...prev, spice }));
    } catch (err) {
      setErrorBanner(err.message);
    } finally {
      setSimRunning(false);
    }
  };

  const handleReSolvePcb = async () => {
    if (!activeProject) return;
    await runFullSimulation(activeProject, netlist, pcbEnv, siConfig, false);
  };

  const handleReSolveSi = async (overrideCfg) => {
    const cfg = overrideCfg || siConfig;
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/si', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg),
      });
      const si = await resp.json();
      if (!resp.ok) throw new Error(si.error || 'SI solve failed');
      setSimData((prev) => ({ ...prev, si }));
    } catch (err) {
      setErrorBanner(err.message);
    } finally {
      setSimRunning(false);
    }
  };

  const handleApplyAiAction = async (action) => {
    if (!activeProject || !action) return;
    const nextNet = action.spiceNetlist ? action.spiceNetlist.trim() : netlist;
    const nextEnv = action.pcbEnv ? { ...pcbEnv, ...action.pcbEnv } : pcbEnv;
    const nextSi = action.siConfig ? { ...siConfig, ...action.siConfig } : siConfig;
    if (action.spiceNetlist) setNetlist(nextNet);
    if (action.pcbEnv) setPcbEnv(nextEnv);
    if (action.siConfig) setSiConfig(nextSi);
    await runFullSimulation(activeProject, nextNet, nextEnv, nextSi, true);
  };

  const handleImportFile = async (file) => {
    setImportBusy(true);
    setErrorBanner('');
    try {
      const buf = await file.arrayBuffer();
      const resp = await fetch('/api/import/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
        },
        body: buf,
      });
      const data = await resp.json();
      if (!resp.ok || !data.project) throw new Error(data.error || 'Import failed');
      const proj = data.project;
      const listRes = await fetch('/api/projects');
      const listJson = await listRes.json();
      setProjects(listJson.projects || []);
      setActiveProject(proj);
      setNetlist(proj.spiceNetlist || '');
      setActiveProbes(proj.defaultProbes || []);
      setSiConfig(proj.siConfig || siConfig);
      setImportModalOpen(false);
      await runFullSimulation(proj, proj.spiceNetlist, pcbEnv, proj.siConfig || siConfig, false);
    } catch (err) {
      setErrorBanner(`工程导入失败: ${err.message}`);
    } finally {
      setImportBusy(false);
    }
  };

  const handleImportPath = async (targetPath) => {
    setImportBusy(true);
    setErrorBanner('');
    try {
      const resp = await fetch('/api/import/path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: targetPath }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.project) throw new Error(data.error || 'Path import failed');
      const proj = data.project;
      const listRes = await fetch('/api/projects');
      const listJson = await listRes.json();
      setProjects(listJson.projects || []);
      setActiveProject(proj);
      setNetlist(proj.spiceNetlist || '');
      setActiveProbes(proj.defaultProbes || []);
      setSiConfig(proj.siConfig || siConfig);
      setImportModalOpen(false);
      await runFullSimulation(proj, proj.spiceNetlist, pcbEnv, proj.siConfig || siConfig, false);
    } catch (err) {
      setErrorBanner(`路径导入失败: ${err.message}`);
    } finally {
      setImportBusy(false);
    }
  };

  const handleSaveGateway = async ({ endpoint, apiKey }) => {
    const resp = await fetch('/api/gateway/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint, apiKey }),
    });
    if (resp.ok) {
      const hRes = await fetch('/api/health');
      const hJson = await hRes.json();
      setGatewayInfo(hJson.gateway);
    }
  };

  const simContext = useMemo(() => {
    if (!activeProject) return null;
    return {
      projectId: activeProject.id,
      projectName: activeProject.name,
      subtitle: activeProject.subtitle,
      pcbSummary: {
        wMm: activeProject.pcb?.wMm,
        hMm: activeProject.pcb?.hMm,
        layerCount: activeProject.pcb?.layerCount,
        pcbEnv,
      },
      bom: (activeProject.bom || []).slice(0, 20),
      spiceNetlist: netlist,
      dcOperatingPoint: simData?.spice?.op
        ? {
            nodes: simData.spice.op.nodes,
            componentPowerW: simData.spice.op.componentPowerW,
            totalPowerW: simData.spice.op.totalPowerW,
          }
        : null,
      transientMetrics: simData?.spice?.tran?.metrics || null,
      acMetrics: simData?.spice?.ac?.metrics || null,
      pcbThermal: simData?.pcbPhysics?.thermal
        ? {
            maxBoardC: simData.pcbPhysics.thermal.maxBoardC,
            maxJunctionC: simData.pcbPhysics.thermal.maxJunctionC,
            topHotspots: simData.pcbPhysics.thermal.hotspots.slice(0, 5),
          }
        : null,
      pcbPdn: simData?.pcbPhysics?.pdn
        ? {
            maxDropMv: simData.pcbPhysics.pdn.maxDropMv,
            topTracks: simData.pcbPhysics.pdn.tracks.slice(0, 5),
          }
        : null,
      signalIntegrity: simData?.si?.results || null,
      siConfig,
      dfmChecks: simData?.dfmChecks || [],
    };
  }, [activeProject, netlist, pcbEnv, siConfig, simData]);

  const schematicProject = useMemo(() => {
    if (!activeProject) return null;
    if (simData?.synthesizedSheet) {
      return { ...activeProject, sheets: [simData.synthesizedSheet] };
    }
    return activeProject;
  }, [activeProject, simData?.synthesizedSheet]);

  const verifyPayload = useMemo(() => {
    if (!activeProject) return null;
    return {
      project: activeProject,
      netlist,
      ambientC: pcbEnv.ambientC,
      convectionH: pcbEnv.convectionH,
      copperOz: pcbEnv.copperOz,
      siConfig,
      currentSim: simData,
    };
  }, [activeProject, netlist, pcbEnv, siConfig, simData]);

  const op = simData?.spice?.op;
  const th = simData?.pcbPhysics?.thermal;
  const pdn = simData?.pcbPhysics?.pdn;
  const siRes = simData?.si?.results;

  return (
    <div className="es-shell" data-theme={theme}>
      {/* Top Studio Command Bar */}
      <header className="es-topbar">
        <div className="es-topbar-left">
          <div className="es-brand">
            <div className="es-logo-mark">
              <Cpu size={13} weight="bold" />
            </div>
            <span className="es-brand-title">EasySim</span>
          </div>

          <div className="es-vsep" />

          {/* Custom Single-Line Project Switcher */}
          <div className="es-proj-wrap" ref={projMenuRef}>
            <button
              type="button"
              className="es-proj-trigger"
              onClick={() => setProjMenuOpen((v) => !v)}
              title={activeProject?.name || '切换工程'}
            >
              <span className="es-proj-name">{activeProject?.name || '加载工程中...'}</span>
              {activeProject && (
                <span className="es-proj-meta">
                  {activeProject.pcb?.layerCount || activeProject.layerCount || 2}L/{activeProject.bom?.length || activeProject.bomCount || 0}件
                </span>
              )}
              <CaretDown size={12} style={{ flexShrink: 0, color: 'var(--text-muted)' }} />
            </button>

            {projMenuOpen && (
              <div className="es-proj-menu">
                {projects.map((p) => {
                  const isAct = p.id === activeProject?.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`es-proj-item ${isAct ? 'active' : ''}`}
                      onClick={() => selectProjectById(p.id)}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.name}
                        </div>
                        <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {p.layerCount} 层板 | {p.bomCount} 件 BOM
                        </div>
                      </div>
                      {isAct && <Check size={14} color="var(--accent)" weight="bold" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button type="button" className="es-btn" onClick={() => setImportModalOpen(true)}>
            <UploadSimple size={13} weight="bold" /> 导入工程
          </button>
        </div>

        <div className="es-actions">
          <button
            type="button"
            className="es-btn es-btn-primary"
            disabled={simRunning || !activeProject}
            onClick={() => runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true)}
          >
            <Play size={11} weight="fill" /> {simRunning ? '求解中...' : '全量联仿'}
          </button>

          <button
            type="button"
            className="es-gateway-pill"
            onClick={() => setGatewayModalOpen(true)}
            title="查看或配置 JLC-API-KEY 与 claude.jlcops.com 中转设置"
          >
            <span className={`es-dot ${gatewayInfo?.configured ? '' : 'off'}`} />
            <span className="mono">claude.jlcops.com</span>
          </button>

          <button
            type="button"
            className="es-btn es-icon-btn"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            title={theme === 'light' ? '切换深色仪器视图' : '切换浅色精密图纸视图'}
            aria-label="切换浅色与深色主题"
          >
            {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
          </button>

          <button
            type="button"
            className={`es-btn ${showCopilot ? 'active' : ''}`}
            onClick={() => setShowCopilot((v) => !v)}
            title="展开或收起右侧 AI 副驾"
          >
            <Robot size={13} weight={showCopilot ? 'fill' : 'regular'} /> AI 助手
          </button>
        </div>
      </header>

      {/* Main Docked Body: Left CAD Rail + Center Stage + Right AI Copilot */}
      <div className={`es-body ${showCopilot ? '' : 'copilot-collapsed'}`}>
        <aside className="es-rail">
          <button
            type="button"
            className={`es-rail-btn ${workspaceTab === 'SCH_SPICE' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('SCH_SPICE')}
            title="原理图仿真 (Schematic + SPICE)"
            aria-label="原理图仿真"
          >
            <Circuitry size={17} weight={workspaceTab === 'SCH_SPICE' ? 'fill' : 'regular'} />
            <span>原理图</span>
          </button>
          <button
            type="button"
            className={`es-rail-btn ${workspaceTab === 'PCB_PHYS' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('PCB_PHYS')}
            title="PCB 热与压降 (Thermal & PDN)"
            aria-label="PCB 热与压降"
          >
            <Fire size={17} weight={workspaceTab === 'PCB_PHYS' ? 'fill' : 'regular'} />
            <span>PCB</span>
          </button>
          <button
            type="button"
            className={`es-rail-btn ${workspaceTab === 'JLC_SI' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('JLC_SI')}
            title="层叠与眼图 (JLC Stackup & Eye)"
            aria-label="层叠与眼图"
          >
            <Stack size={17} weight={workspaceTab === 'JLC_SI' ? 'fill' : 'regular'} />
            <span>阻抗</span>
          </button>
          <button
            type="button"
            className={`es-rail-btn ${workspaceTab === 'BOM_DFM' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('BOM_DFM')}
            title="BOM 与签核 (LCSC BOM & DFM)"
            aria-label="BOM 与签核"
          >
            <ShieldCheck size={17} weight={workspaceTab === 'BOM_DFM' ? 'fill' : 'regular'} />
            <span>BOM</span>
          </button>
        </aside>

        <main className="es-stage" ref={stageRef}>
          {workspaceTab === 'SCH_SPICE' && (
            <div
              className="es-sch-split"
              style={{ gridTemplateRows: `${schSplitPct}% 5px minmax(180px, 1fr)` }}
            >
              <SchematicCanvas
                project={schematicProject}
                netlist={netlist}
                onNetlistChange={setNetlist}
                onRunSim={() => runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true)}
                opResult={op}
                activeProbes={activeProbes}
                onToggleProbe={handleToggleProbe}
                simRunning={simRunning}
              />
              <div
                className="es-split-handle"
                onMouseDown={() => {
                  splitDragRef.current = true;
                }}
                title="拖拽调整原理图与示波器高度比例"
              />
              <OscilloscopePanel
                spiceResult={simData?.spice}
                baselineSpice={baselineSpice}
                onClearBaseline={() => setBaselineSpice(null)}
                activeProbes={activeProbes}
                onRunSweep={handleRunSweep}
                onRunMonteCarlo={handleRunMonteCarlo}
                simRunning={simRunning}
              />
            </div>
          )}

          {workspaceTab === 'PCB_PHYS' && (
            <PcbPhysicsView
              project={activeProject}
              pcbPhysics={simData?.pcbPhysics}
              pcbEnv={pcbEnv}
              onPcbEnvChange={setPcbEnv}
              onReSolvePcb={handleReSolvePcb}
              simRunning={simRunning}
            />
          )}

          {workspaceTab === 'JLC_SI' && (
            <StackupSiView
              siResult={simData?.si}
              siConfig={siConfig}
              onSiConfigChange={setSiConfig}
              onReSolveSi={handleReSolveSi}
              simRunning={simRunning}
            />
          )}

          {workspaceTab === 'BOM_DFM' && (
            <BomDfmView
              project={activeProject}
              spiceOp={op}
              pcbPhysics={simData?.pcbPhysics}
              siResult={simData?.si}
              dfmChecks={simData?.dfmChecks}
            />
          )}
        </main>

        {showCopilot && (
          <AiCopilotPanel
            gatewayInfo={gatewayInfo}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            simContext={simContext}
            verifyPayload={verifyPayload}
            onApplyAiAction={handleApplyAiAction}
          />
        )}
      </div>

      {/* Docked Bottom CAD Status Bar */}
      <footer className="es-statusbar">
        <div className="es-status-left">
          <span className="es-kpi-label">当前工程:</span>
          <span className="es-status-proj" title={activeProject?.subtitle || activeProject?.name || ''}>
            {activeProject?.subtitle || activeProject?.name || '初始化工程...'}
          </span>
          {errorBanner && (
            <span className="mono" style={{ color: 'var(--crit)', fontWeight: 600, flexShrink: 0 }}>
              [告警] {errorBanner}
            </span>
          )}
        </div>

        <div className="es-status-right">
          <div className="es-status-cell">
            <span className="es-kpi-label">整板热耗散:</span>
            <span className="es-kpi-val">{op ? `${(op.totalPowerW * 1000).toFixed(0)} mW` : '--'}</span>
          </div>
          <div className="es-status-cell">
            <span className="es-kpi-label">最高芯片结温:</span>
            <span
              className="es-kpi-val"
              style={{ color: th?.maxJunctionC > 105 ? 'var(--crit)' : th?.maxJunctionC > 75 ? 'var(--warn)' : 'var(--pass)' }}
            >
              {th ? `${th.maxJunctionC.toFixed(1)} °C` : '--'}
            </span>
          </div>
          <div className="es-status-cell">
            <span className="es-kpi-label">电源最大压降:</span>
            <span className="es-kpi-val">{pdn ? `${pdn.maxDropMv.toFixed(1)} mV` : '--'}</span>
          </div>
          <div className="es-status-cell">
            <span className="es-kpi-label">层叠特性阻抗:</span>
            <span className="es-kpi-val">{siRes ? `${siRes.zActualOhm} Ω` : '--'}</span>
          </div>
          <div className="es-status-cell">
            <span className="es-kpi-label">SPICE 耗时:</span>
            <span className="es-kpi-val">{simData?.spice?.elapsedMs ? `${simData.spice.elapsedMs} ms` : '--'}</span>
          </div>
        </div>
      </footer>

      <ImportModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        localCandidates={localCandidates}
        onImportFile={handleImportFile}
        onImportPath={handleImportPath}
        busy={importBusy}
      />

      <GatewayModal
        open={gatewayModalOpen}
        onClose={() => setGatewayModalOpen(false)}
        gatewayInfo={gatewayInfo}
        onSaveGateway={handleSaveGateway}
      />
    </div>
  );
}
