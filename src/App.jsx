import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Circuitry,
  Cpu,
  Fire,
  Play,
  Robot,
  ShieldCheck,
  Stack,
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
  const [projects, setProjects] = useState([]);
  const [localCandidates, setLocalCandidates] = useState([]);
  const [activeProject, setActiveProject] = useState(null);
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

  // Compact telemetry context fed to JLC AI Copilot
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
    <div className="es-shell">
      {/* Top Instrument Bar */}
      <header className="es-topbar">
        <div className="es-brand">
          <div className="es-logo-mark">
            <Cpu size={18} weight="duotone" />
          </div>
          <div>
            <div className="es-brand-title">
              <span>EasySim 智仿</span>
              <span className="es-brand-tag">嘉立创生态</span>
            </div>
            <div className="es-brand-sub">原理图 SPICE 与 PCB 多物理场仿真工作台</div>
          </div>
        </div>

        <div className="es-project-bar" style={{ minWidth: 0 }}>
          <select
            className="es-select"
            style={{ width: 195, maxWidth: '18vw', textOverflow: 'ellipsis' }}
            value={activeProject?.id || ''}
            onChange={(e) => selectProjectById(e.target.value)}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.layerCount}L/{p.bomCount}件)
              </option>
            ))}
          </select>

          <button type="button" className="es-btn" style={{ padding: '6px 9px' }} onClick={() => setImportModalOpen(true)}>
            <UploadSimple size={14} weight="bold" /> 导入工程
          </button>
        </div>

        <nav className="es-nav-tabs">
          <button
            type="button"
            className={`es-tab ${workspaceTab === 'SCH_SPICE' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('SCH_SPICE')}
          >
            <Circuitry size={14} /> 原理图仿真
          </button>
          <button
            type="button"
            className={`es-tab ${workspaceTab === 'PCB_PHYS' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('PCB_PHYS')}
          >
            <Fire size={14} /> PCB 热与压降
          </button>
          <button
            type="button"
            className={`es-tab ${workspaceTab === 'JLC_SI' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('JLC_SI')}
          >
            <Stack size={14} /> 层叠与眼图
          </button>
          <button
            type="button"
            className={`es-tab ${workspaceTab === 'BOM_DFM' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('BOM_DFM')}
          >
            <ShieldCheck size={14} /> BOM 与签核
          </button>
        </nav>

        <div className="es-actions" style={{ flexShrink: 0, gap: 6 }}>
          <button
            type="button"
            className="es-btn es-btn-primary"
            style={{ padding: '6px 10px' }}
            disabled={simRunning || !activeProject}
            onClick={() => runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true)}
          >
            <Play size={12} weight="fill" /> {simRunning ? '求解中...' : '全量联仿'}
          </button>

          <button
            type="button"
            className="es-gateway-pill"
            style={{ padding: '5px 8px' }}
            onClick={() => setGatewayModalOpen(true)}
            title="点击查看或配置 JLC-API-KEY 与 claude.jlcops.com 中转设置"
          >
            <span className={`es-dot ${gatewayInfo?.configured ? '' : 'off'}`} />
            <span className="mono">claude.jlcops.com</span>
          </button>

          <button
            type="button"
            className="es-btn"
            style={{ padding: '6px 8px' }}
            onClick={() => setShowCopilot((v) => !v)}
            title="展开或收起右侧智仿 AI 副驾"
          >
            <Robot size={14} color="#60a5fa" weight="fill" /> AI
          </button>
        </div>
      </header>

      {/* Live Multi-Physics Telemetry Strip */}
      <div className="es-kpi-strip">
        <div className="es-kpi-group">
          <div className="es-kpi-item">
            <span className="es-kpi-label">当前工程:</span>
            <span style={{ fontWeight: 600, color: '#93c5fd' }}>{activeProject?.subtitle || '--'}</span>
          </div>
          {errorBanner && (
            <span style={{ color: '#f87171', fontWeight: 600 }}>告警: {errorBanner}</span>
          )}
        </div>

        <div className="es-kpi-group">
          <div className="es-kpi-item">
            <span className="es-kpi-label">整板热耗散:</span>
            <span className="es-kpi-val">{op ? `${(op.totalPowerW * 1000).toFixed(0)} mW` : '--'}</span>
          </div>
          <div className="es-kpi-item">
            <span className="es-kpi-label">最高芯片结温:</span>
            <span
              className="es-kpi-val"
              style={{ color: th?.maxJunctionC > 105 ? '#f87171' : th?.maxJunctionC > 75 ? '#fbbf24' : '#34d399' }}
            >
              {th ? `${th.maxJunctionC.toFixed(1)} °C` : '--'}
            </span>
          </div>
          <div className="es-kpi-item">
            <span className="es-kpi-label">电源最大压降:</span>
            <span className="es-kpi-val">{pdn ? `${pdn.maxDropMv.toFixed(1)} mV` : '--'}</span>
          </div>
          <div className="es-kpi-item">
            <span className="es-kpi-label">层叠特性阻抗:</span>
            <span className="es-kpi-val">{siRes ? `${siRes.zActualOhm} Ω` : '--'}</span>
          </div>
          <div className="es-kpi-item">
            <span className="es-kpi-label">SPICE 耗时:</span>
            <span className="es-kpi-val">{simData?.spice?.elapsedMs ? `${simData.spice.elapsedMs} ms` : '--'}</span>
          </div>
        </div>
      </div>

      {/* Main Split Body */}
      <div className={`es-body ${showCopilot ? '' : 'copilot-collapsed'}`}>
        <main className="es-stage">
          {workspaceTab === 'SCH_SPICE' && (
            <div className="es-sch-split">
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
