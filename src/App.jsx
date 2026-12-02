import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowsOutSimple,
  ChartLine,
  Circuitry,
  Code,
  Cpu,
  Crop,
  DownloadSimple,
  Eye,
  Fire,
  Lightning,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  Moon,
  Play,
  Robot,
  ShieldCheck,
  SidebarSimple,
  Sliders,
  Stack,
  Sun,
  UploadSimple,
} from '@phosphor-icons/react';
import SchematicCanvas from './components/SchematicCanvas.jsx';
import OscilloscopePanel from './components/OscilloscopePanel.jsx';
import ProjectTree from './components/ProjectTree.jsx';
import InspectorPanel from './components/InspectorPanel.jsx';

const PcbPhysicsView = lazy(() => import('./components/PcbPhysicsView.jsx'));
const StackupSiView = lazy(() => import('./components/StackupSiView.jsx'));
const BomDfmView = lazy(() => import('./components/BomDfmView.jsx'));
const ImportModal = lazy(() => import('./components/ImportModal.jsx').then((m) => ({ default: m.ImportModal })));
const GatewayModal = lazy(() => import('./components/ImportModal.jsx').then((m) => ({ default: m.GatewayModal })));

export default function App() {
  const [theme, setTheme] = useState('light'); // 'light' | 'dark'
  const [projects, setProjects] = useState([]);
  const [localCandidates, setLocalCandidates] = useState([]);
  const [activeProject, setActiveProject] = useState(null);

  const [openMenu, setOpenMenu] = useState(null);
  const menuRef = useRef(null);

  const [showTree, setShowTree] = useState(true);
  const [showInspector, setShowInspector] = useState(true);
  const [inspectorTab, setInspectorTab] = useState('props'); // 'props' (default) | 'ai'
  const [showScope, setShowScope] = useState(true);

  const [workspaceTab, setWorkspaceTab] = useState('SCH_SPICE'); // SCH_SPICE | PCB_PHYS | JLC_SI | BOM_DFM
  const [schMode, setSchMode] = useState('schematic'); // 'schematic' | 'netlist'
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [showOpBadges, setShowOpBadges] = useState(true);
  const [schZoom, setSchZoom] = useState(1.0);
  const [selectedPart, setSelectedPart] = useState(null);
  const [boxSelectMode, setBoxSelectMode] = useState(false);
  const [subcircuitInfo, setSubcircuitInfo] = useState(null); // { active, fullNetlist, subSheet, selectedDesignators, boundaryNets }
  const [epro2ExportBusy, setEpro2ExportBusy] = useState(false);
  const [pcbFieldMode, setPcbFieldMode] = useState('THERMAL'); // 'THERMAL' | 'PDN'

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

  const [schSplitPct, setSchSplitPct] = useState(56);
  const stageRef = useRef(null);
  const splitDragRef = useRef(false);

  const [simData, setSimData] = useState(null);
  const [baselineSpice, setBaselineSpice] = useState(null);
  const [baselineSnapshot, setBaselineSnapshot] = useState(null);
  const [simRunning, setSimRunning] = useState(false);
  const [errorBanner, setErrorBanner] = useState('');

  const [gatewayInfo, setGatewayInfo] = useState(null);
  const [selectedModel, setSelectedModel] = useState('auto');
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [gatewayModalOpen, setGatewayModalOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [vendorLib, setVendorLib] = useState('');
  const [customSParams, setCustomSParams] = useState(null);
  const [customSParamsName, setCustomSParamsName] = useState('');
  const [modelStatusMsg, setModelStatusMsg] = useState('');
  const [esdResult, setEsdResult] = useState(null);
  const [calResult, setCalResult] = useState(null);
  const [thermalCalResult, setThermalCalResult] = useState(null);
  const [tdFraResult, setTdFraResult] = useState(null);
  const [ngspiceInfo, setNgspiceInfo] = useState(null);
  const [ngspiceCompare, setNgspiceCompare] = useState(null);
  const [swCycleResult, setSwCycleResult] = useState(null);
  const [transientThermal, setTransientThermal] = useState(null);
  const [ibisResult, setIbisResult] = useState(null);
  const [powerSequencing, setPowerSequencing] = useState(null);
  const [pdnCavity, setPdnCavity] = useState(null);
  const [benchmarkResult, setBenchmarkResult] = useState(null);
  const [enableTimingMs, setEnableTimingMs] = useState({});
  const [railLoadsW, setRailLoadsW] = useState({});
  const [autoFixResult, setAutoFixResult] = useState(null);
  const [allRegAudit, setAllRegAudit] = useState(null);
  const [constrainedEco, setConstrainedEco] = useState(null);
  const [vaultModels, setVaultModels] = useState([]);
  const [bridgeStatus, setBridgeStatus] = useState(null);
  const [bridgeToast, setBridgeToast] = useState('');
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);

  const runFullSimulation = useCallback(
    async (
      proj,
      netlistOverride,
      envOverride,
      siOverride,
      keepBaseline = false,
      libOverride = null,
      sparamOverride = null,
      railLoadsOverride = null
    ) => {
      if (!proj) return;
      setSimRunning(true);
      setErrorBanner('');
      if (keepBaseline && simData?.spice) {
        setBaselineSpice(simData.spice);
      }
      const effRailLoads = railLoadsOverride ?? railLoadsW;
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
            vendorLib: (libOverride ?? vendorLib) || null,
            customSParams: sparamOverride ?? customSParams,
            railLoadsW: Object.keys(effRailLoads || {}).length > 0 ? effRailLoads : null,
          }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Simulation failed');
        setSimData(data);
        if (!keepBaseline) {
          setBaselineSnapshot({
            maxTjC: Number(data?.pcbPhysics?.thermal?.maxJunctionC ?? 25),
            totalPowerMw: Number(((data?.spice?.op?.totalPowerW || 0) * 1000).toFixed(1)),
            pdnPeakZOhm: Number(data?.pcbPhysics?.pdnImpedance?.peakZOhm ?? 0),
            siMismatchPct: Number(data?.si?.results?.mismatchPct ?? 0),
            emiMarginDb: Number(data?.emi?.marginDb ?? 0),
            phaseMarginDeg: Number(data?.loopStability?.phaseMarginDeg ?? 60),
            bomCostCny: Number(data?.bomCost?.totalCostCny ?? 0),
          });
        }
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
    [pcbEnv, siConfig, simData, vendorLib, customSParams, railLoadsW]
  );

  useEffect(() => {
    const onDocClick = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setOpenMenu(null);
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
    const onKeyDown = (e) => {
      if (e.key === 'F5') {
        e.preventDefault();
        if (activeProject && !simRunning) {
          runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true);
        }
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeProject, netlist, pcbEnv, runFullSimulation, siConfig, simRunning]);

  const applyLoadedProject = useCallback(
    async (proj) => {
      setActiveProject(proj);
      setActiveSheetIdx(0);
      setSelectedPart(null);
      setBoxSelectMode(false);
      setSubcircuitInfo(null);
      setCustomSParams(null);
      setCustomSParamsName('');
      setEsdResult(null);
      setCalResult(null);
      setThermalCalResult(null);
      setTdFraResult(null);
      setNgspiceCompare(null);
      setSwCycleResult(null);
      setTransientThermal(null);
      setIbisResult(null);
      setPowerSequencing(null);
      setPdnCavity(null);
      setEnableTimingMs({});
      setRailLoadsW({});
      setAutoFixResult(null);
      setAllRegAudit(null);
      setConstrainedEco(null);
      setUndoStack([]);
      setRedoStack([]);
      setSchZoom(1.0);
      setNetlist(proj.spiceNetlist || '');
      setActiveProbes(proj.defaultProbes || []);
      setBaselineSpice(null);
      setBaselineSnapshot(null);
      const nextSi = proj.siConfig || siConfig;
      setSiConfig(nextSi);
      await runFullSimulation(proj, proj.spiceNetlist, pcbEnv, nextSi, false, null, null, {});
    },
    [pcbEnv, runFullSimulation, siConfig]
  );

  const selectProjectById = useCallback(
    async (projectId) => {
      setOpenMenu(null);
      try {
        const resp = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
        const data = await resp.json();
        if (!resp.ok || !data.project) throw new Error(data.error || 'Failed to load project');
        await applyLoadedProject(data.project);
      } catch (err) {
        setErrorBanner(err.message);
      }
    },
    [applyLoadedProject]
  );

  useEffect(() => {
    (async () => {
      try {
        const [healthRes, projRes] = await Promise.all([fetch('/api/health'), fetch('/api/projects')]);
        const healthJson = await healthRes.json();
        const projJson = await projRes.json();
        setGatewayInfo(healthJson.gateway);
        setNgspiceInfo(healthJson.ngspice || null);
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

  useEffect(() => {
    (async () => {
      try {
        const [vaultRes, bridgeRes] = await Promise.all([
          fetch('/api/vault/models'),
          fetch('/api/bridge/status'),
        ]);
        if (vaultRes.ok) {
          const vj = await vaultRes.json();
          setVaultModels(vj.models || []);
        }
        if (bridgeRes.ok) {
          const bj = await bridgeRes.json();
          setBridgeStatus(bj);
        }
      } catch {
        // Non-fatal startup metadata load
      }
    })();

    const es = new EventSource('/api/bridge/events');
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (String(msg?.eventType || '').toLowerCase() === 'connected') return;
        const label = `${msg.source || 'bridge'}: ${msg.summary || msg.eventType || '实时事件'}`;
        setBridgeToast(label);
        fetch('/api/bridge/status')
          .then((r) => (r.ok ? r.json() : null))
          .then((bj) => {
            if (bj) setBridgeStatus(bj);
          })
          .catch(() => {});
      } catch {
        // Ignore malformed SSE payload
      }
    };
    return () => {
      es.close();
    };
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

  const handleReSolveSi = async (overrideCfg, overrideSParams = undefined) => {
    const cfg = overrideCfg || siConfig;
    const spUse = overrideSParams === undefined ? customSParams : overrideSParams;
    setSimRunning(true);
    try {
      const [resp, emResp] = await Promise.all([
        fetch('/api/simulate/si', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...cfg, customSParams: spUse }),
        }),
        fetch('/api/simulate/em-field', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cfg),
        }),
      ]);
      const si = await resp.json();
      if (!resp.ok) throw new Error(si.error || 'SI solve failed');
      const emField2d = emResp.ok ? await emResp.json() : null;
      setSimData((prev) => ({ ...prev, si, emField2d: emField2d || prev?.emField2d }));
    } catch (err) {
      setErrorBanner(err.message);
    } finally {
      setSimRunning(false);
    }
  };

  const handleImportTouchstone = async (file) => {
    if (!file) return;
    setErrorBanner('');
    try {
      const txt = await file.text();
      const resp = await fetch('/api/models/parse-touchstone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: txt, filename: file.name }),
      });
      const sp = await resp.json();
      if (!resp.ok || !sp.freqGhz?.length) throw new Error(sp.error || 'Touchstone S-parameter parse failed');
      setCustomSParams(sp);
      setCustomSParamsName(file.name);
      setModelStatusMsg(`已导入 ${file.name} (${sp.portCount}端口, ${sp.freqGhz.length}频点)`);
      await handleReSolveSi(siConfig, sp);
    } catch (err) {
      setErrorBanner(`Touchstone 导入失败: ${err.message}`);
    }
  };

  const handleImportModelFile = async (file) => {
    if (!file) return;
    const low = file.name.toLowerCase();
    setErrorBanner('');
    if (low.endsWith('.s2p') || low.endsWith('.s4p') || low.endsWith('.snp')) {
      await handleImportTouchstone(file);
      return;
    }
    if (low.endsWith('.pdf')) {
      try {
        const buf = await file.arrayBuffer();
        const resp = await fetch('/api/models/parse-datasheet', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/pdf',
            'X-Filename': encodeURIComponent(file.name),
          },
          body: buf,
        });
        const ds = await resp.json();
        if (!resp.ok || !ds.spiceModelCard) throw new Error(ds.error || 'Datasheet extraction failed');
        const nextLib = `${vendorLib ? `${vendorLib}\n` : ''}${ds.spiceModelCard}`;
        setVendorLib(nextLib);
        setModelStatusMsg(`已从 ${file.name} 提取 ${ds.mpn} (${ds.topology}, Rθjc=${ds.extractedSpecs?.rThetaJC}°C/W)`);
        try {
          const vResp = await fetch('/api/vault/models', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mpn: ds.mpn || file.name,
              kind: ds.topology || 'DATASHEET',
              filename: file.name,
              summary: `Datasheet 提取 (${ds.topology || 'IC'}, Rθjc=${ds.extractedSpecs?.rThetaJC ?? '--'}C/W)`,
              spiceText: ds.spiceModelCard,
            }),
          });
          if (vResp.ok) {
            const vj = await vResp.json();
            setVaultModels(vj.models || []);
          }
        } catch {
          // Non-fatal vault persistence
        }
        if (activeProject) {
          await runFullSimulation(activeProject, netlist, pcbEnv, siConfig, false, nextLib);
        }
      } catch (err) {
        setErrorBanner(`Datasheet 解析失败: ${err.message}`);
      }
      return;
    }
    try {
      const txt = await file.text();
      const nextLib = `${vendorLib ? `${vendorLib}\n` : ''}${txt}`;
      setVendorLib(nextLib);
      setModelStatusMsg(`已载入原厂 SPICE 模型库 ${file.name}`);
      try {
        const parsedName = txt.match(/^\.(?:SUBCKT|MODEL)\s+([^\s(]+)/im)?.[1] || file.name;
        const vResp = await fetch('/api/vault/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mpn: parsedName,
            kind: 'SPICE_MODEL',
            filename: file.name,
            summary: `用户导入原厂 SPICE 模型库 (${parsedName})`,
            spiceText: txt,
          }),
        });
        if (vResp.ok) {
          const vj = await vResp.json();
          setVaultModels(vj.models || []);
        }
      } catch {
        // Non-fatal vault persistence
      }
      if (activeProject) {
        await runFullSimulation(activeProject, netlist, pcbEnv, siConfig, false, nextLib);
      }
    } catch (err) {
      setErrorBanner(`模型库读取失败: ${err.message}`);
    }
  };

  const pushUndoSnapshot = useCallback(
    (projSnap, netSnap, envSnap, siSnap) => {
      if (!projSnap) return;
      const entry = {
        project: JSON.parse(JSON.stringify(projSnap)),
        netlist: netSnap,
        pcbEnv: { ...envSnap },
        siConfig: { ...siSnap },
      };
      setUndoStack((prev) => [...prev.slice(-19), entry]);
      setRedoStack([]);
    },
    []
  );

  const handleUndo = useCallback(async () => {
    if (!undoStack.length || simRunning) return;
    const prevEntry = undoStack[undoStack.length - 1];
    const curEntry = {
      project: JSON.parse(JSON.stringify(activeProject)),
      netlist,
      pcbEnv: { ...pcbEnv },
      siConfig: { ...siConfig },
    };
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s.slice(-19), curEntry]);
    setActiveProject(prevEntry.project);
    setNetlist(prevEntry.netlist);
    setPcbEnv(prevEntry.pcbEnv);
    setSiConfig(prevEntry.siConfig);
    await runFullSimulation(prevEntry.project, prevEntry.netlist, prevEntry.pcbEnv, prevEntry.siConfig, true);
  }, [activeProject, netlist, pcbEnv, runFullSimulation, siConfig, simRunning, undoStack]);

  const handleRedo = useCallback(async () => {
    if (!redoStack.length || simRunning) return;
    const nextEntry = redoStack[redoStack.length - 1];
    const curEntry = {
      project: JSON.parse(JSON.stringify(activeProject)),
      netlist,
      pcbEnv: { ...pcbEnv },
      siConfig: { ...siConfig },
    };
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s.slice(-19), curEntry]);
    setActiveProject(nextEntry.project);
    setNetlist(nextEntry.netlist);
    setPcbEnv(nextEntry.pcbEnv);
    setSiConfig(nextEntry.siConfig);
    await runFullSimulation(nextEntry.project, nextEntry.netlist, nextEntry.pcbEnv, nextEntry.siConfig, true);
  }, [activeProject, netlist, pcbEnv, redoStack, runFullSimulation, siConfig, simRunning]);

  useEffect(() => {
    const onUndoRedoKey = (e) => {
      const tag = String(e.target?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onUndoRedoKey);
    return () => window.removeEventListener('keydown', onUndoRedoKey);
  }, [handleUndo, handleRedo]);

  const handleApplyAiAction = async (action) => {
    if (!activeProject || !action) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    let targetProj = activeProject;
    const hasGeomUpdate =
      (action.addedFootprints?.length > 0) ||
      (action.addedBomItems?.length > 0) ||
      (action.addedVias?.length > 0) ||
      (action.addedPours?.length > 0) ||
      Boolean(action.layerCount);
    if (hasGeomUpdate) {
      const curFps = activeProject.pcb?.footprints || [];
      const curBom = activeProject.bom || [];
      const curVias = activeProject.pcb?.vias || [];
      const curPours = activeProject.pcb?.pours || [];
      const fpSeen = new Set(curFps.map((f) => String(f.des).toUpperCase()));
      const bomSeen = new Set(curBom.map((b) => String(b.des).toUpperCase()));
      targetProj = {
        ...activeProject,
        pcb: {
          ...(activeProject.pcb || {}),
          layerCount: action.layerCount || activeProject.pcb?.layerCount || 2,
          footprints: [
            ...curFps,
            ...(action.addedFootprints || []).filter((f) => !fpSeen.has(String(f.des).toUpperCase())),
          ],
          vias: [...curVias, ...(action.addedVias || [])],
          pours: [...curPours, ...(action.addedPours || [])],
        },
        bom: [
          ...curBom,
          ...(action.addedBomItems || []).filter((b) => !bomSeen.has(String(b.des).toUpperCase())),
        ],
      };
      setActiveProject(targetProj);
    }
    const nextNet = action.spiceNetlist ? action.spiceNetlist.trim() : netlist;
    const nextEnv = action.pcbEnv ? { ...pcbEnv, ...action.pcbEnv } : pcbEnv;
    const nextSi = action.siConfig ? { ...siConfig, ...action.siConfig } : siConfig;
    if (action.spiceNetlist) setNetlist(nextNet);
    if (action.pcbEnv) setPcbEnv(nextEnv);
    if (action.siConfig) setSiConfig(nextSi);
    await runFullSimulation(targetProj, nextNet, nextEnv, nextSi, true);
  };

  const handleRunBusTiming = async (busType, rPullupOhm) => {
    if (!activeProject) return;
    try {
      const resp = await fetch('/api/simulate/bus-timing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: activeProject, netlist, busType, rPullupOhm }),
      });
      const data = await resp.json();
      if (resp.ok && data.busType) {
        setSimData((prev) => (prev ? { ...prev, busTiming: data } : prev));
      }
    } catch (err) {
      setErrorBanner(`总线时序分析失败: ${err.message}`);
    }
  };

  const handleQuickEditPart = async (des, newValStr) => {
    if (!activeProject || !des || !newValStr) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const escDes = des.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lines = netlist.split(/\r?\n/).map((raw) => {
      const s = raw.trim();
      const mComp = s.match(new RegExp(`^(?:X_)?${escDes}\\s+\\S+\\s+\\S+\\s+([^\\s]+)(.*)$`, 'i'));
      if (mComp && !s.toUpperCase().startsWith('V') && !s.toUpperCase().startsWith('X_')) {
        const toks = s.split(/\s+/);
        toks[3] = newValStr;
        return toks.join(' ');
      }
      if (new RegExp(`^${escDes}\\s+`, 'i').test(s) && /\bDC\s+[^\s]+/i.test(s)) {
        return s.replace(/(\bDC\s+)([^\s]+)/i, `$1${newValStr}`);
      }
      return raw;
    });
    const nextNet = lines.join('\n');
    const nextProj = {
      ...activeProject,
      sheets: (activeProject.sheets || []).map((sh) => ({
        ...sh,
        parts: (sh.parts || []).map((p) => (p.des === des ? { ...p, val: newValStr } : p)),
      })),
      bom: (activeProject.bom || []).map((b) => (b.des === des ? { ...b, val: newValStr } : b)),
    };
    setNetlist(nextNet);
    setActiveProject(nextProj);
    await runFullSimulation(nextProj, nextNet, pcbEnv, siConfig, true);
  };

  const handleMoveFootprint = async (des, xMm, yMm) => {
    if (!activeProject || !des) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const nextProj = {
      ...activeProject,
      pcb: {
        ...(activeProject.pcb || {}),
        footprints: (activeProject.pcb?.footprints || []).map((fp) =>
          String(fp.des).toUpperCase() === String(des).toUpperCase() ? { ...fp, x: xMm, y: yMm } : fp
        ),
      },
    };
    setActiveProject(nextProj);
    await runFullSimulation(nextProj, netlist, pcbEnv, siConfig, true);
  };

  const handleAddThermalVia = async (xMm, yMm) => {
    if (!activeProject) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const nextProj = {
      ...activeProject,
      pcb: {
        ...(activeProject.pcb || {}),
        vias: [...(activeProject.pcb?.vias || []), [xMm, yMm, 0.3, 0.6]],
      },
    };
    setActiveProject(nextProj);
    await runFullSimulation(nextProj, netlist, pcbEnv, siConfig, true);
  };

  const handleCalibrateThermal = async (targetDes, measuredTempC) => {
    if (!activeProject) return;
    setErrorBanner('');
    try {
      const resp = await fetch('/api/calibrate/thermal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist,
          measuredTempC,
          targetDes,
          ambientC: pcbEnv.ambientC,
          copperOz: pcbEnv.copperOz,
          convectionH: pcbEnv.convectionH,
          componentPowerW: simData?.spice?.op?.componentPowerW || null,
          componentCurrentA: simData?.spice?.op?.componentCurrentA || null,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Thermal IR calibration failed');
      setThermalCalResult(data);
    } catch (err) {
      setErrorBanner(`热成像反向标定失败: ${err.message}`);
    }
  };

  const handleApplyThermalCal = async (fittedH) => {
    if (!activeProject || !fittedH) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const nextEnv = { ...pcbEnv, convectionH: Number(fittedH) };
    setPcbEnv(nextEnv);
    await runFullSimulation(activeProject, netlist, nextEnv, siConfig, true);
  };

  const handleSelectDomain = async (domain) => {
    if (!domain || !activeProject) return;
    if (domain.suggestedTab === 'JLC_SI') {
      setWorkspaceTab('JLC_SI');
      return;
    }
    if (Array.isArray(domain.designators) && domain.designators.length > 0) {
      setWorkspaceTab('SCH_SPICE');
      setSchMode('schematic');
      await handleRunSubcircuit(domain.sheetIndex || 0, domain.designators);
    }
  };

  const handleAddComponent = async (kind) => {
    if (!activeProject) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const opNodes = simData?.spice?.op?.nodes || {};
    const outRail =
      Object.keys(opNodes).find((n) => /^(VOUT|VDD_3V3|VDD_5V|VCC|VDD)$/i.test(n)) ||
      Object.keys(opNodes).find((n) => n !== '0' && !/^VIN/i.test(n)) ||
      'VOUT';
    const inRail = Object.keys(opNodes).find((n) => /^VIN/i.test(n)) || 'VIN';

    const existingDes = new Set((activeProject.bom || []).map((b) => String(b.des).toUpperCase()));
    const lines = netlist.split(/\r?\n/);
    const prefix = kind === 'R' ? 'R_ADD' : kind === 'TVS' ? 'D_TVS' : 'C_ADD';
    let idxNum = 1;
    while (existingDes.has(`${prefix}${idxNum}`.toUpperCase()) || new RegExp(`^${prefix}${idxNum}\\b`, 'im').test(netlist)) {
      idxNum += 1;
    }
    const des = kind === 'TVS' && !existingDes.has('D_TVS') ? 'D_TVS' : `${prefix}${idxNum}`;
    let spiceLine = '';
    let bomEntry = null;
    if (kind === 'R') {
      spiceLine = `${des} ${outRail} 0 10k TOL=0.01`;
      bomEntry = { des, val: '10k', mpn: '0603WAF1002T5E', pkg: '0603', lcsc: 'C25804', qty: 1 };
    } else if (kind === 'TVS') {
      spiceLine = `${des} 0 ${inRail} TVS_15V`;
      bomEntry = { des, val: 'SMBJ15A', mpn: 'SMBJ15A', pkg: 'SMB', lcsc: 'C113587', qty: 1 };
    } else {
      spiceLine = `${des} ${outRail} 0 100n ESR=0.015 TOL=0.10`;
      bomEntry = { des, val: '100n', mpn: 'CL05B104KO5NNNC', pkg: '0402', lcsc: 'C1525', qty: 1 };
    }

    const insertAt = lines.findIndex((ln) => ln.trim().startsWith('.'));
    const nextLines = [...lines];
    if (insertAt >= 0) nextLines.splice(insertAt, 0, spiceLine);
    else nextLines.push(spiceLine);
    if (kind === 'TVS' && !netlist.toUpperCase().includes('.MODEL TVS_15V')) {
      nextLines.push('.MODEL TVS_15V D(IS=1e-12 N=1.2 RS=0.2)');
    }
    const nextNet = nextLines.join('\n');
    const wB = activeProject.pcb?.wMm || 50;
    const hB = activeProject.pcb?.hMm || 35;
    const nextProj = {
      ...activeProject,
      pcb: {
        ...(activeProject.pcb || {}),
        footprints: [
          ...(activeProject.pcb?.footprints || []),
          { des, val: bomEntry.val, pkg: bomEntry.pkg, lcsc: bomEntry.lcsc, x: Number((wB * 0.68).toFixed(1)), y: Number((hB * 0.25).toFixed(1)), w: 1.8, h: 1.0 },
        ],
      },
      bom: [...(activeProject.bom || []), bomEntry],
    };
    setNetlist(nextNet);
    setActiveProject(nextProj);
    await runFullSimulation(nextProj, nextNet, pcbEnv, siConfig, true);
  };

  const handleDeleteComponent = async (des) => {
    if (!activeProject || !des || /^V/i.test(des)) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const esc = des.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const nextNet = netlist
      .split(/\r?\n/)
      .filter((ln) => !new RegExp(`^(?:X_)?${esc}\\s+`, 'i').test(ln.trim()))
      .join('\n');
    const nextProj = {
      ...activeProject,
      sheets: (activeProject.sheets || []).map((sh) => ({
        ...sh,
        parts: (sh.parts || []).filter((p) => String(p.des).toUpperCase() !== String(des).toUpperCase()),
      })),
      bom: (activeProject.bom || []).filter((b) => String(b.des).toUpperCase() !== String(des).toUpperCase()),
      pcb: {
        ...(activeProject.pcb || {}),
        footprints: (activeProject.pcb?.footprints || []).filter((fp) => String(fp.des).toUpperCase() !== String(des).toUpperCase()),
      },
    };
    setSelectedPart(null);
    setNetlist(nextNet);
    setActiveProject(nextProj);
    await runFullSimulation(nextProj, nextNet, pcbEnv, siConfig, true);
  };

  const handleAddCopperPour = async (pourRect) => {
    if (!activeProject || !pourRect) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const nextProj = {
      ...activeProject,
      pcb: {
        ...(activeProject.pcb || {}),
        pours: [...(activeProject.pcb?.pours || []), pourRect],
      },
    };
    setActiveProject(nextProj);
    await runFullSimulation(nextProj, netlist, pcbEnv, siConfig, true);
  };

  const handleMoveSchematicPart = (des, dx, dy) => {
    if (!activeProject || !des || (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5)) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const sheetTargetIdx = Math.min(activeSheetIdx, Math.max(0, (activeProject.sheets || []).length - 1));
    const nearPt = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by) <= 4.0;
    const nextProj = {
      ...activeProject,
      sheets: (activeProject.sheets || []).map((sh, sIdx) => {
        if (sIdx !== sheetTargetIdx) return sh;
        let oldPins = [];
        const nextParts = (sh.parts || []).map((pt) => {
          if (pt.des !== des) return pt;
          oldPins = (pt.pins || []).map((p) => ({ x: p.x, y: p.y }));
          return {
            ...pt,
            x: Number((pt.x + dx).toFixed(1)),
            y: Number((pt.y + dy).toFixed(1)),
            cx: Number(((pt.cx ?? pt.x + pt.w * 0.5) + dx).toFixed(1)),
            cy: Number(((pt.cy ?? pt.y + pt.h * 0.5) + dy).toFixed(1)),
            moveDx: Number(((pt.moveDx || 0) + dx).toFixed(1)),
            moveDy: Number(((pt.moveDy || 0) + dy).toFixed(1)),
            pins: (pt.pins || []).map((p) => ({
              ...p,
              x: Number((p.x + dx).toFixed(1)),
              y: Number((p.y + dy).toFixed(1)),
            })),
          };
        });
        const nextWires = (sh.wires || []).map((w) => {
          let x1 = w.x1;
          let y1 = w.y1;
          let x2 = w.x2;
          let y2 = w.y2;
          if (oldPins.some((opPin) => nearPt(w.x1, w.y1, opPin.x, opPin.y))) {
            x1 = Number((w.x1 + dx).toFixed(1));
            y1 = Number((w.y1 + dy).toFixed(1));
          }
          if (oldPins.some((opPin) => nearPt(w.x2, w.y2, opPin.x, opPin.y))) {
            x2 = Number((w.x2 + dx).toFixed(1));
            y2 = Number((w.y2 + dy).toFixed(1));
          }
          return { ...w, x1, y1, x2, y2 };
        });
        return { ...sh, parts: nextParts, wires: nextWires };
      }),
    };
    setActiveProject(nextProj);
  };

  const handleConnectPins = async (pinA, pinB) => {
    if (!activeProject || !pinA || !pinB) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const isGndA = pinA.net === '0' || /^GND$/i.test(pinA.net || '');
    const isGndB = pinB.net === '0' || /^GND$/i.test(pinB.net || '');
    const targetNet = isGndA || isGndB ? '0' : pinA.net || pinB.net || `NET_${Date.now().toString().slice(-3)}`;
    const newSegs = [];
    if (Math.abs(pinB.x - pinA.x) > 0.5) {
      newSegs.push({ x1: pinA.x, y1: pinA.y, x2: pinB.x, y2: pinA.y, net: targetNet });
    }
    if (Math.abs(pinB.y - pinA.y) > 0.5) {
      newSegs.push({ x1: pinB.x, y1: pinA.y, x2: pinB.x, y2: pinB.y, net: targetNet });
    }
    if (newSegs.length === 0) {
      newSegs.push({ x1: pinA.x, y1: pinA.y, x2: pinB.x, y2: pinB.y, net: targetNet });
    }
    const sheetTargetIdx = Math.min(activeSheetIdx, Math.max(0, (activeProject.sheets || []).length - 1));
    const nextProj = {
      ...activeProject,
      sheets: (activeProject.sheets || []).map((sh, sIdx) => {
        if (sIdx !== sheetTargetIdx) return sh;
        return {
          ...sh,
          wires: [...(sh.wires || []), ...newSegs],
          parts: (sh.parts || []).map((pt) => {
            if (pt.des !== pinB.partDes && pt.des !== pinA.partDes) return pt;
            return {
              ...pt,
              pins: (pt.pins || []).map((p, idx) => {
                const matchA = pt.des === pinA.partDes && String(p.num ?? idx) === String(pinA.pinNum);
                const matchB = pt.des === pinB.partDes && String(p.num ?? idx) === String(pinB.pinNum);
                if (matchA || matchB) return { ...p, net: targetNet };
                return p;
              }),
            };
          }),
        };
      }),
    };
    let nextNet = netlist;
    const oldNetB = pinB.net;
    if (oldNetB && oldNetB !== targetNet && !/^(0|GND)$/i.test(oldNetB)) {
      const escDes = pinB.partDes.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escOld = oldNetB.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      nextNet = netlist
        .split(/\r?\n/)
        .map((raw) => {
          if (!new RegExp(`^(?:X_)?${escDes}\\s+`, 'i').test(raw.trim())) return raw;
          return raw.replace(new RegExp(`\\b${escOld}\\b`, 'g'), targetNet);
        })
        .join('\n');
    }
    setActiveProject(nextProj);
    if (nextNet !== netlist) {
      setNetlist(nextNet);
      await runFullSimulation(nextProj, nextNet, pcbEnv, siConfig, true);
    }
  };

  const handleDeleteWire = (wireIdx) => {
    if (!activeProject || wireIdx < 0) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const sheetTargetIdx = Math.min(activeSheetIdx, Math.max(0, (activeProject.sheets || []).length - 1));
    const nextProj = {
      ...activeProject,
      sheets: (activeProject.sheets || []).map((sh, sIdx) => {
        if (sIdx !== sheetTargetIdx) return sh;
        return {
          ...sh,
          wires: (sh.wires || []).filter((_, i) => i !== wireIdx),
        };
      }),
    };
    setActiveProject(nextProj);
  };

  const handleCompareNgspice = async () => {
    if (!activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/compare-ngspice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist,
          analyses: ['OP', 'TRAN', 'AC'],
          vendorLib: vendorLib || '',
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'ngspice comparison failed');
      setNgspiceCompare(data);
    } catch (err) {
      setErrorBanner(`ngspice 实核对比失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleRotateSchematicPart = (des) => {
    if (!activeProject || !des) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const sheetTargetIdx = Math.min(activeSheetIdx, Math.max(0, (activeProject.sheets || []).length - 1));
    const nextProj = {
      ...activeProject,
      sheets: (activeProject.sheets || []).map((sh, sIdx) => {
        if (sIdx !== sheetTargetIdx) return sh;
        return {
          ...sh,
          parts: (sh.parts || []).map((pt) => {
            if (pt.des !== des) return pt;
            const cx = pt.cx ?? pt.x + pt.w * 0.5;
            const cy = pt.cy ?? pt.y + pt.h * 0.5;
            const nextRot = ((pt.rot || 0) + 90) % 360;
            const rotPt = (px, py) => ({
              x: Number((cx - (py - cy)).toFixed(1)),
              y: Number((cy + (px - cx)).toFixed(1)),
            });
            return {
              ...pt,
              rot: nextRot,
              pins: (pt.pins || []).map((p) => ({ ...p, ...rotPt(p.x, p.y) })),
            };
          }),
        };
      }),
    };
    setActiveProject(nextProj);
  };

  const handleRunSwitchingCycle = async () => {
    if (!activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/ngspice-switching', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: activeProject, netlist }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Switching cycle simulation failed');
      setSwCycleResult(data);
    } catch (err) {
      setErrorBanner(`ngspice 开关周期仿真失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleRunTransientThermal = async (pulseMult = 1.0) => {
    if (!activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/pcb-transient-thermal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist,
          componentPowerW: simData?.spice?.op?.componentPowerW || null,
          ambientC: pcbEnv.ambientC,
          convectionH: pcbEnv.convectionH,
          copperOz: pcbEnv.copperOz,
          durationS: 24.0,
          pulseMult,
          pulseStartS: 6.0,
          pulseDurS: 3.0,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Transient thermal solve failed');
      setTransientThermal(data);
    } catch (err) {
      setErrorBanner(`PCB 瞬态热计算失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleRunIbisSim = async ({ ibisPreset, ctleBoostDb, dfeTap1, traceLenMm, ibisText = '', filename = '' }) => {
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/ibis-channel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stackupId: siConfig.stackupId,
          mode: siConfig.mode,
          traceWidthMm: siConfig.traceWidthMm,
          traceGapMm: siConfig.traceGapMm,
          traceLenMm: traceLenMm ?? siConfig.traceLenMm,
          viaTransitions: siConfig.viaTransitions ?? 0,
          stubMm: siConfig.stubMm ?? 0,
          ibisPreset,
          ctleBoostDb,
          dfeTap1,
          ibisText,
          filename,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'IBIS channel sim failed');
      setIbisResult(data);
    } catch (err) {
      setErrorBanner(`IBIS 通道均衡仿真失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleInspectRegulator = async (edge) => {
    if (!activeProject || !edge?.des) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const savedFullNetlist = subcircuitInfo?.active ? subcircuitInfo.fullNetlist : netlist;
      const resp = await fetch('/api/simulate/regulator-subcircuit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist: savedFullNetlist,
          regulatorDes: edge.des,
          railLoadsW: Object.keys(railLoadsW || {}).length > 0 ? railLoadsW : null,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.netlist) throw new Error(data.error || 'Regulator subcircuit extraction failed');
      setWorkspaceTab('SCH_SPICE');
      setSchMode('schematic');
      setNetlist(data.netlist);
      if (Array.isArray(data.defaultProbes) && data.defaultProbes.length > 0) {
        setActiveProbes(data.defaultProbes);
      }
      setSubcircuitInfo({
        active: true,
        fullNetlist: savedFullNetlist,
        subSheet: data.subSheet || null,
        selectedDesignators: data.selectedDesignators || [edge.des],
        boundaryNets: data.boundaryNets || [],
        summary: data.summary || '',
      });
      setSimData((prev) =>
        prev
          ? {
              ...prev,
              spice: data.spice || prev.spice,
              loopStability: data.loopStability || prev.loopStability,
            }
          : prev
      );
    } catch (err) {
      setErrorBanner(`稳压器子电路抽取仿真失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleRunPowerSequencing = async () => {
    if (!activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/power-sequencing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist,
          powerTree: simData?.powerTree || null,
          enableTimingMs,
          powerNetwork: simData?.powerNetwork || null,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Power sequencing sim failed');
      setPowerSequencing(data);
    } catch (err) {
      setErrorBanner(`上电时序混仿失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleRunPdnCavity = async () => {
    if (!activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/pdn-cavity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          siConfig,
          stackupId: siConfig?.stackupId,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'PDN cavity solve failed');
      setPdnCavity(data);
    } catch (err) {
      setErrorBanner(`2D PDN 平面谐振求解失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleDeleteVaultModel = async (id) => {
    if (!id) return;
    setErrorBanner('');
    try {
      const resp = await fetch(`/api/vault/models/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Delete vault model failed');
      setVaultModels(data.models || []);
    } catch (err) {
      setErrorBanner(`删除模型失败: ${err.message}`);
    }
  };

  const handleTestBridgePush = async () => {
    setErrorBanner('');
    try {
      const resp = await fetch('/api/bridge/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'EasySim-Bench',
          eventType: 'LIVE_PROBE_SYNC',
          summary: 'JLCEDA 交叉探针与仪器实测 3.31V / 48.2C 已推送',
          payload: { rail: 'VCC_3V3', measuredV: 3.31, tempC: 48.2 },
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Bridge push failed');
      setBridgeToast(`EasySim-Bench: JLCEDA 交叉探针与仪器实测 3.31V / 48.2C 已推送`);
      const stResp = await fetch('/api/bridge/status');
      if (stResp.ok) setBridgeStatus(await stResp.json());
    } catch (err) {
      setErrorBanner(`实时桥接推送失败: ${err.message}`);
    }
  };

  const handleRunBenchmark = async () => {
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/benchmark/run');
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Benchmark run failed');
      setBenchmarkResult(data);
    } catch (err) {
      setErrorBanner(`基准对标运行失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleSaveMeasuredCase = async (form) => {
    if (!form?.id || !Number.isFinite(Number(form.measured))) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const payload = {
        ...form,
        measured: Number(form.measured),
        tolerancePct: Number(form.tolerancePct || 5.0),
        ...(activeProject?.sourcePath
          ? { projectPath: activeProject.sourcePath }
          : activeProject?.id
            ? { projectPresetId: activeProject.id }
            : { netlist }),
      };
      const resp = await fetch('/api/benchmark/measured', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Save measured benchmark failed');
      await handleRunBenchmark();
    } catch (err) {
      setErrorBanner(`实测用例保存失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleEnableTimingChange = (net, ms) => {
    if (!net) return;
    const v = Number(ms);
    if (!Number.isFinite(v)) return;
    setEnableTimingMs((prev) => ({ ...prev, [net]: v }));
  };

  const handleImportWorkload = async (rawText) => {
    if (!activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/project/import-workload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: rawText || '',
          boardRails: (simData?.powerTree?.rails || []).map((r) => r.name).filter(Boolean),
        }),
      });
      const parsed = await resp.json();
      if (!resp.ok) throw new Error(parsed.error || 'Workload import failed');
      const nextLoads = { ...railLoadsW, ...(parsed.railLoadsW || {}) };
      const nextTiming = { ...enableTimingMs, ...(parsed.enableTimingMs || {}) };
      setRailLoadsW(nextLoads);
      setEnableTimingMs(nextTiming);
      await runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true, null, null, nextLoads);
      try {
        const seqResp = await fetch('/api/simulate/power-sequencing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            project: activeProject,
            netlist,
            enableTimingMs: nextTiming,
          }),
        });
        if (seqResp.ok) setPowerSequencing(await seqResp.json());
      } catch {
        // Non-fatal follow-up refresh
      }
    } catch (err) {
      setErrorBanner(`功耗/时序表导入失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleResetWorkload = async () => {
    if (!activeProject) return;
    setRailLoadsW({});
    await runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true, null, null, {});
  };

  const handleRunAllRegAudit = async () => {
    if (!activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/all-regulators-audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist,
          railLoadsW: Object.keys(railLoadsW || {}).length > 0 ? railLoadsW : null,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'All-regulator audit failed');
      setAllRegAudit(data);
    } catch (err) {
      setErrorBanner(`全板电源稳定性体检失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleRunConstrainedEco = async (goals) => {
    if (!activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/ai/constrained-eco', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist,
          goals: goals || {},
          railLoadsW: Object.keys(railLoadsW || {}).length > 0 ? railLoadsW : null,
          pcbEnv,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Constrained Pareto ECO failed');
      setConstrainedEco(data);
    } catch (err) {
      setErrorBanner(`多目标约束改板搜索失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleApplyConstrainedEco = async (sol) => {
    if (!activeProject || !sol?.patchedProject) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    setActiveProject(sol.patchedProject);
    setConstrainedEco((prev) => (prev ? { ...prev, appliedId: sol.id, appliedTitle: sol.title } : prev));
    await runFullSimulation(sol.patchedProject, netlist, pcbEnv, siConfig, true);
    try {
      const seqResp = await fetch('/api/simulate/power-sequencing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: sol.patchedProject, netlist, enableTimingMs }),
      });
      if (seqResp.ok) setPowerSequencing(await seqResp.json());
    } catch {
      // Non-fatal follow-up refresh
    }
  };

  const handleRunAutoFix = async () => {
    if (!activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/ai/auto-fix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist,
          enableTimingMs,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Auto-fix loop failed');
      setAutoFixResult(data);
    } catch (err) {
      setErrorBanner(`AI 自动修复闭环失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleApplyAutoFix = async () => {
    if (!activeProject || !autoFixResult) return;
    const nextProj = autoFixResult.patchedProject || activeProject;
    const nextTiming = autoFixResult.enableTimingMs || enableTimingMs;
    if (autoFixResult.patchedProject) {
      pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
      setActiveProject(nextProj);
    }
    setEnableTimingMs(nextTiming);
    await runFullSimulation(nextProj, netlist, pcbEnv, siConfig, true);
    try {
      const seqResp = await fetch('/api/simulate/power-sequencing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: nextProj,
          netlist,
          enableTimingMs: nextTiming,
        }),
      });
      if (seqResp.ok) {
        setPowerSequencing(await seqResp.json());
      }
    } catch {
      // Non-fatal follow-up refresh
    }
  };

  const handleApplyPendingDecision = async (decision, option) => {
    if (!activeProject || !decision || !option) return;
    const changes = Array.isArray(option.changes) ? option.changes : [];
    if (changes.length === 0) {
      setAutoFixResult((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          pendingDecisions: (prev.pendingDecisions || []).map((pd) =>
            pd.findingId === decision.findingId
              ? { ...pd, resolvedChoice: { optionId: option.id, label: option.label, accepted: true } }
              : pd
          ),
        };
      });
      return;
    }

    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/ai/verify-fix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist,
          enableTimingMs,
          changes,
          targetFindingIds: [decision.findingId],
          proposer: 'human',
          round: (autoFixResult?.iterations?.length || 0) + 1,
        }),
      });
      const vRes = await resp.json();
      if (!resp.ok) throw new Error(vRes.error || 'Verify fix failed');

      const nextProj = vRes.patchedProject || activeProject;
      const nextTiming = vRes.enableTimingMs || enableTimingMs;
      if (vRes.accepted && vRes.patchedProject) {
        pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
        setActiveProject(vRes.patchedProject);
      }
      if (vRes.accepted && vRes.enableTimingMs) {
        setEnableTimingMs(vRes.enableTimingMs);
      }
      setAutoFixResult((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          iterations: [
            ...(prev.iterations || []),
            {
              round: vRes.round,
              proposer: 'human',
              verificationKind: vRes.verificationKind || 'formula',
              findingId: vRes.findingId,
              change: vRes.change,
              before: vRes.before,
              after: vRes.after,
              accepted: vRes.accepted,
              reason: vRes.reason,
            },
          ],
          appliedChanges: vRes.accepted ? [...(prev.appliedChanges || []), ...changes] : prev.appliedChanges,
          remainingFindings: vRes.remainingFindings || prev.remainingFindings,
          pendingDecisions: (prev.pendingDecisions || []).map((pd) =>
            pd.findingId === decision.findingId
              ? { ...pd, resolvedChoice: { optionId: option.id, label: option.label, accepted: vRes.accepted } }
              : pd
          ),
        };
      });
      if (vRes.accepted) {
        await runFullSimulation(nextProj, netlist, pcbEnv, siConfig, true);
        try {
          const seqResp = await fetch('/api/simulate/power-sequencing', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              project: nextProj,
              netlist,
              enableTimingMs: nextTiming,
            }),
          });
          if (seqResp.ok) {
            setPowerSequencing(await seqResp.json());
          }
        } catch {
          // Non-fatal follow-up refresh
        }
      }
    } catch (err) {
      setErrorBanner(`人工确认修复失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleReplaceBomPart = async (alt) => {
    if (!activeProject || !alt?.des) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const nextProj = {
      ...activeProject,
      bom: (activeProject.bom || []).map((b) =>
        String(b.des).toUpperCase() === String(alt.des).toUpperCase()
          ? { ...b, mpn: alt.altMpn, lcsc: alt.altLcsc }
          : b
      ),
    };
    setActiveProject(nextProj);
    await runFullSimulation(nextProj, netlist, pcbEnv, siConfig, true);
  };

  const handleUpdateTrackWidth = async (netName, widthMm) => {
    if (!activeProject || !netName || !(widthMm >= 0.1)) return;
    pushUndoSnapshot(activeProject, netlist, pcbEnv, siConfig);
    const nextProj = {
      ...activeProject,
      pcb: {
        ...(activeProject.pcb || {}),
        tracks: (activeProject.pcb?.tracks || []).map((tr) =>
          String(tr.net || '').toUpperCase() === String(netName).toUpperCase() ? { ...tr, w: Number(widthMm.toFixed(2)) } : tr
        ),
      },
    };
    setActiveProject(nextProj);
    await runFullSimulation(nextProj, netlist, pcbEnv, siConfig, true);
  };

  const handleRunTdFra = async () => {
    if (!activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const resp = await fetch('/api/simulate/time-domain-fra', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: activeProject, netlist, points: 7 }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Time-domain FRA failed');
      setTdFraResult(data);
    } catch (err) {
      setErrorBanner(`时域注入扫频失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleCalibrateThermalImage = async (file, minTempC, maxTempC) => {
    if (!file || !activeProject) return;
    setErrorBanner('');
    setSimRunning(true);
    try {
      const arrBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrBuf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const imageBase64 = btoa(bin);
      const resp = await fetch('/api/calibrate/thermal-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist,
          imageBase64,
          minTempC,
          maxTempC,
          colormap: 'ironbow',
          ambientC: pcbEnv.ambientC,
          copperOz: pcbEnv.copperOz,
          convectionH: pcbEnv.convectionH,
          componentPowerW: simData?.spice?.op?.componentPowerW || null,
          componentCurrentA: simData?.spice?.op?.componentCurrentA || null,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'IR photo calibration failed');
      setThermalCalResult(data);
    } catch (err) {
      setErrorBanner(`热像图反演标定失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleRunEsdTest = async () => {
    if (!activeProject) return;
    setErrorBanner('');
    try {
      const resp = await fetch('/api/simulate/esd', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: activeProject, netlist, levelKv: 8.0, standard: 'IEC61000-4-2' }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'ESD test failed');
      setEsdResult(data);
    } catch (err) {
      setErrorBanner(`ESD 浪涌测试失败: ${err.message}`);
    }
  };

  const handleCalibrateCsv = async (file) => {
    if (!file || !activeProject) return;
    setErrorBanner('');
    try {
      const csvText = await file.text();
      const resp = await fetch('/api/calibrate/csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: activeProject, netlist, csvText }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.patchedNetlist) throw new Error(data.error || 'Calibration failed');
      setCalResult(data);
    } catch (err) {
      setErrorBanner(`CSV 波形校准失败: ${err.message}`);
    }
  };

  const handleApplyCalibratedNetlist = async () => {
    if (!calResult?.patchedNetlist || !activeProject) return;
    setNetlist(calResult.patchedNetlist);
    await runFullSimulation(activeProject, calResult.patchedNetlist, pcbEnv, siConfig, true);
  };

  const handleRunSubcircuit = async (sheetIndex, selectedDes) => {
    if (!activeProject || !Array.isArray(selectedDes) || selectedDes.length === 0) return;
    setSimRunning(true);
    setErrorBanner('');
    try {
      const savedFullNetlist = subcircuitInfo?.active ? subcircuitInfo.fullNetlist : netlist;
      const resp = await fetch('/api/simulate/subcircuit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          sheetIndex,
          selectedDes,
          analyses: ['OP', 'TRAN', 'AC'],
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.netlist) throw new Error(data.error || 'Subcircuit simulation failed');
      setNetlist(data.netlist);
      if (Array.isArray(data.defaultProbes) && data.defaultProbes.length > 0) {
        setActiveProbes(data.defaultProbes);
      }
      setSubcircuitInfo({
        active: true,
        fullNetlist: savedFullNetlist,
        subSheet: data.subSheet || null,
        selectedDesignators: data.selectedDesignators || selectedDes,
        boundaryNets: data.boundaryNets || [],
        summary: data.summary || '',
      });
      setBoxSelectMode(false);
      await runFullSimulation(activeProject, data.netlist, pcbEnv, siConfig, true);
    } catch (err) {
      setErrorBanner(`子电路提取失败: ${err.message}`);
    } finally {
      setSimRunning(false);
    }
  };

  const handleRestoreFullNetlist = async () => {
    if (!activeProject || !subcircuitInfo?.fullNetlist) {
      setSubcircuitInfo(null);
      return;
    }
    const restored = subcircuitInfo.fullNetlist;
    setSubcircuitInfo(null);
    setNetlist(restored);
    setActiveProbes(activeProject.defaultProbes || []);
    await runFullSimulation(activeProject, restored, pcbEnv, siConfig, false);
  };

  const handleSelectPartDes = useCallback(
    (des) => {
      if (!des) {
        setSelectedPart(null);
        return;
      }
      const sheetsList = activeProject?.sheets || [];
      let found = null;
      for (const sh of sheetsList) {
        const hit = (sh.parts || []).find((p) => p.des === des);
        if (hit) {
          found = hit;
          break;
        }
      }
      setSelectedPart(found || { des });
    },
    [activeProject]
  );

  const handleJumpToPcb = useCallback(
    (des) => {
      handleSelectPartDes(des);
      setWorkspaceTab('PCB_PHYS');
    },
    [handleSelectPartDes]
  );

  const handleLocateTarget = useCallback(
    (targetDes, mode = 'SCH') => {
      if (!targetDes) return;
      if (mode === 'PCB') {
        handleJumpToPcb(targetDes);
        return;
      }
      if (mode === 'SUB') {
        handleInspectRegulator({ des: targetDes });
        return;
      }
      handleSelectPartDes(targetDes);
      setSchMode('schematic');
      setWorkspaceTab('SCH_SPICE');
    },
    [handleJumpToPcb, handleSelectPartDes]
  );

  const handleExportEpro2 = async () => {
    if (!activeProject || epro2ExportBusy) return;
    setEpro2ExportBusy(true);
    setErrorBanner('');
    try {
      const resp = await fetch('/api/export/epro2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          netlist,
          pcbEnv,
          siConfig,
        }),
      });
      if (!resp.ok) {
        const errJson = await resp.json().catch(() => ({}));
        throw new Error(errJson.error || `HTTP ${resp.status}`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${activeProject.id || 'easysim_project'}_easysim_eco.epro2`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorBanner(`回写导出 .epro2 失败: ${err.message}`);
    } finally {
      setEpro2ExportBusy(false);
    }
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
      const listRes = await fetch('/api/projects');
      const listJson = await listRes.json();
      setProjects(listJson.projects || []);
      setImportModalOpen(false);
      await applyLoadedProject(data.project);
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
      const listRes = await fetch('/api/projects');
      const listJson = await listRes.json();
      setProjects(listJson.projects || []);
      setImportModalOpen(false);
      await applyLoadedProject(data.project);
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
      confidence: simData?.confidence
        ? {
            overallLevel: simData.confidence.overallLevel,
            score: simData.confidence.score,
            items: (simData.confidence.items || []).map(({ domain, level, errorBand, estimatedInputs }) => ({
              domain,
              level,
              errorBand,
              estimatedInputs,
            })),
          }
        : null,
      consistencyFindings: (simData?.consistency?.findings || []).slice(0, 8),
    };
  }, [activeProject, netlist, pcbEnv, siConfig, simData]);

  const schematicProject = useMemo(() => {
    if (!activeProject) return null;
    if (subcircuitInfo?.active && subcircuitInfo.subSheet) {
      return { ...activeProject, sheets: [subcircuitInfo.subSheet] };
    }
    if (simData?.synthesizedSheet) {
      return { ...activeProject, sheets: [simData.synthesizedSheet] };
    }
    return activeProject;
  }, [activeProject, simData?.synthesizedSheet, subcircuitInfo]);

  const sheets = schematicProject?.sheets || [];
  const safeSheetIdx = Math.min(activeSheetIdx, Math.max(0, sheets.length - 1));

  const verifyPayload = useMemo(() => {
    if (!activeProject) return null;
    return {
      project: activeProject,
      netlist,
      ambientC: pcbEnv.ambientC,
      convectionH: pcbEnv.convectionH,
      copperOz: pcbEnv.copperOz,
      siConfig,
      vendorLib: vendorLib || null,
      currentSim: simData,
    };
  }, [activeProject, netlist, pcbEnv, siConfig, vendorLib, simData]);

  const op = simData?.spice?.op;
  const th = simData?.pcbPhysics?.thermal;
  const pdn = simData?.pcbPhysics?.pdn;
  const siRes = simData?.si?.results;

  return (
    <div className="es-shell" data-theme={theme}>
      {/* Row 1: Native Desktop Menu Bar (28px) */}
      <header className="es-menubar" ref={menuRef}>
        <div className="es-menubar-left">
          <div className="es-app-id">
            <Cpu size={13} weight="bold" color="var(--accent)" />
            <span>EasySim</span>
          </div>

          <div className="es-menu-wrap">
            <button
              type="button"
              className={`es-menu-btn ${openMenu === 'file' ? 'open' : ''}`}
              onClick={() => setOpenMenu((m) => (m === 'file' ? null : 'file'))}
            >
              文件(F)
            </button>
            {openMenu === 'file' && (
              <div className="es-menu-pop">
                <button
                  type="button"
                  className="es-menu-item"
                  onClick={() => {
                    setOpenMenu(null);
                    setImportModalOpen(true);
                  }}
                >
                  <span>导入嘉立创工程 (.epro2)...</span>
                </button>
                <button
                  type="button"
                  className="es-menu-item"
                  onClick={() => {
                    setOpenMenu(null);
                    handleExportEpro2();
                  }}
                >
                  <span>回写导出 ECO 工程 (.epro2)...</span>
                </button>
                <div className="es-menu-sep" />
                {projects.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="es-menu-item"
                    onClick={() => selectProjectById(p.id)}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.name}
                    </span>
                    <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10 }}>{p.layerCount}L</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="es-menu-wrap">
            <button
              type="button"
              className={`es-menu-btn ${openMenu === 'view' ? 'open' : ''}`}
              onClick={() => setOpenMenu((m) => (m === 'view' ? null : 'view'))}
            >
              视图(V)
            </button>
            {openMenu === 'view' && (
              <div className="es-menu-pop">
                <button
                  type="button"
                  className="es-menu-item"
                  onClick={() => {
                    setShowTree((v) => !v);
                    setOpenMenu(null);
                  }}
                >
                  <span>{showTree ? '隐藏工程浏览器' : '显示工程浏览器'}</span>
                </button>
                <button
                  type="button"
                  className="es-menu-item"
                  onClick={() => {
                    setShowScope((v) => !v);
                    setOpenMenu(null);
                  }}
                >
                  <span>{showScope ? '隐藏示波器波形台' : '显示示波器波形台'}</span>
                </button>
                <button
                  type="button"
                  className="es-menu-item"
                  onClick={() => {
                    setShowInspector((v) => !v);
                    setOpenMenu(null);
                  }}
                >
                  <span>{showInspector ? '隐藏右侧属性面板' : '显示右侧属性面板'}</span>
                </button>
                <div className="es-menu-sep" />
                <button
                  type="button"
                  className="es-menu-item"
                  onClick={() => {
                    setTheme((t) => (t === 'light' ? 'dark' : 'light'));
                    setOpenMenu(null);
                  }}
                >
                  <span>切换{theme === 'light' ? '深色仪器' : '浅色图纸'}主题</span>
                </button>
              </div>
            )}
          </div>

          <div className="es-menu-wrap">
            <button
              type="button"
              className={`es-menu-btn ${openMenu === 'sim' ? 'open' : ''}`}
              onClick={() => setOpenMenu((m) => (m === 'sim' ? null : 'sim'))}
            >
              仿真(S)
            </button>
            {openMenu === 'sim' && (
              <div className="es-menu-pop">
                <button
                  type="button"
                  className="es-menu-item"
                  onClick={() => {
                    setOpenMenu(null);
                    runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true);
                  }}
                >
                  <span>全量多物理场联仿</span>
                  <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10 }}>F5</span>
                </button>
                <button
                  type="button"
                  className="es-menu-item"
                  onClick={() => {
                    setShowOpBadges((v) => !v);
                    setOpenMenu(null);
                  }}
                >
                  <span>{showOpBadges ? '隐藏 .OP 节点电位' : '显示 .OP 节点电位'}</span>
                </button>
                <div className="es-menu-sep" />
                <button
                  type="button"
                  className="es-menu-item"
                  onClick={() => {
                    setShowInspector(true);
                    setInspectorTab('ai');
                    setOpenMenu(null);
                  }}
                >
                  <span>打开 AI 诊断与 ECO 预演</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            className="es-menu-btn"
            onClick={() => setGatewayModalOpen(true)}
          >
            网关(G)
          </button>
        </div>

        <div className="es-menubar-center mono">
          {activeProject ? `${activeProject.name} - P${safeSheetIdx + 1}/${Math.max(1, sheets.length)}` : 'EasySim 智仿'}
        </div>

        <div className="es-menubar-right">
          <button
            type="button"
            className="es-gateway-mini"
            onClick={() => setGatewayModalOpen(true)}
            title="点击查看或配置 JLC-API-KEY 与 claude.jlcops.com 中转设置"
          >
            <span className={`es-dot ${gatewayInfo?.configured ? '' : 'off'}`} />
            <span className="mono">claude.jlcops.com</span>
          </button>

          <button
            type="button"
            className="es-icon-flat"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            title={theme === 'light' ? '切换深色仪器视图' : '切换浅色图纸视图'}
            aria-label="切换浅色与深色主题"
          >
            {theme === 'light' ? <Moon size={13} /> : <Sun size={13} />}
          </button>
        </div>
      </header>

      {/* Row 2: CAD Icon Toolbar (34px) */}
      <div className="es-toolbar">
        <div className="es-toolbar-group">
          <button type="button" className="es-tbtn es-tbtn-outline" onClick={() => setImportModalOpen(true)}>
            <UploadSimple size={13} weight="bold" /> 导入工程
          </button>

          <button
            type="button"
            className="es-tbtn es-tbtn-primary"
            disabled={simRunning || !activeProject}
            onClick={() => runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true)}
            title="运行 SPICE + PCB 热场 + 层叠阻抗全量联仿 (F5)"
          >
            <Play size={11} weight="fill" /> {simRunning ? '求解中...' : '全量联仿'}
          </button>

          <button
            type="button"
            className="es-tbtn es-tbtn-outline"
            disabled={undoStack.length === 0 || simRunning}
            onClick={handleUndo}
            title="撤销上一次画布或参数变更"
          >
            <ArrowCounterClockwise size={12} /> 撤销
          </button>
          <button
            type="button"
            className="es-tbtn es-tbtn-outline"
            disabled={redoStack.length === 0 || simRunning}
            onClick={handleRedo}
            title="重做已撤销的变更"
          >
            <ArrowClockwise size={12} /> 重做
          </button>

          <div className="es-tsep" />

          {workspaceTab === 'SCH_SPICE' && (
            <>
              <button
                type="button"
                className={`es-tbtn ${schMode === 'schematic' ? 'active' : ''}`}
                onClick={() => setSchMode('schematic')}
              >
                <Eye size={13} /> 原理图
              </button>
              <button
                type="button"
                className={`es-tbtn ${schMode === 'netlist' ? 'active' : ''}`}
                onClick={() => setSchMode('netlist')}
              >
                <Code size={13} /> SPICE 网表
              </button>
              {schMode === 'schematic' && (
                <>
                  <div className="es-tsep" />
                  <button
                    type="button"
                    className={`es-tbtn ${showOpBadges ? 'active' : ''}`}
                    onClick={() => setShowOpBadges((v) => !v)}
                  >
                    <Lightning size={13} /> .OP 电位
                  </button>
                  <button
                    type="button"
                    className={`es-tbtn ${boxSelectMode ? 'active' : ''}`}
                    onClick={() => setBoxSelectMode((v) => !v)}
                    title="框选原理图局部器件并提取独立子电路仿真 (也可按住 Shift 框选)"
                  >
                    <Crop size={13} /> 框选仿真
                  </button>
                  <button
                    type="button"
                    className="es-tbtn"
                    onClick={handleExportEpro2}
                    disabled={epro2ExportBusy || !activeProject}
                    title="将仿真/AI ECO 改动回写并导出 .epro2 工程包"
                  >
                    <DownloadSimple size={13} /> {epro2ExportBusy ? '导出中...' : '回写 .epro2'}
                  </button>
                  <button type="button" className="es-tbtn" onClick={() => setSchZoom((z) => Math.min(3.5, z * 1.2))} title="放大原理图">
                    <MagnifyingGlassPlus size={13} />
                  </button>
                  <button type="button" className="es-tbtn" onClick={() => setSchZoom((z) => Math.max(0.45, z / 1.2))} title="缩小原理图">
                    <MagnifyingGlassMinus size={13} />
                  </button>
                  <button type="button" className="es-tbtn" onClick={() => setSchZoom(1.0)} title="复位缩放">
                    <ArrowsOutSimple size={13} />
                  </button>
                </>
              )}
            </>
          )}
        </div>

        <div className="es-toolbar-group">
          <button
            type="button"
            className={`es-tbtn ${showTree ? 'active' : ''}`}
            onClick={() => setShowTree((v) => !v)}
            title="显示/隐藏左侧工程浏览器"
          >
            <SidebarSimple size={13} /> 工程树
          </button>
          {workspaceTab === 'SCH_SPICE' && (
            <button
              type="button"
              className={`es-tbtn ${showScope ? 'active' : ''}`}
              onClick={() => setShowScope((v) => !v)}
              title="显示/隐藏下方波形分析台"
            >
              <ChartLine size={13} /> 波形台
            </button>
          )}
          <button
            type="button"
            className={`es-tbtn ${showInspector && inspectorTab === 'props' ? 'active' : ''}`}
            onClick={() => {
              if (showInspector && inspectorTab === 'props') {
                setShowInspector(false);
              } else {
                setShowInspector(true);
                setInspectorTab('props');
              }
            }}
            title="属性与参数检视"
          >
            <Sliders size={13} /> 属性面板
          </button>
          <button
            type="button"
            className={`es-tbtn ${showInspector && inspectorTab === 'ai' ? 'active' : ''}`}
            onClick={() => {
              setShowInspector(true);
              setInspectorTab('ai');
            }}
            title="切换至 AI 诊断与 ECO 预演标签页"
          >
            <Robot size={13} /> AI 诊断
          </button>
        </div>
      </div>

      {/* Row 3: Classic 3-Pane CAD Workspace (Left ProjectTree + Center Doc Stage + Single Right Inspector) */}
      <div
        className="es-workspace-3pane"
        style={{
          '--left-w': showTree ? '224px' : '0px',
          '--right-w': showInspector ? '320px' : '0px',
        }}
      >
        {showTree ? (
          <ProjectTree
            projects={projects}
            activeProject={activeProject}
            sheets={sheets}
            activeSheetIdx={safeSheetIdx}
            schMode={schMode}
            workspaceTab={workspaceTab}
            pcbFieldMode={pcbFieldMode}
            onSelectProject={selectProjectById}
            onOpenSheet={(idx) => {
              setWorkspaceTab('SCH_SPICE');
              setSchMode('schematic');
              setActiveSheetIdx(idx);
            }}
            onOpenNetlist={() => {
              setWorkspaceTab('SCH_SPICE');
              setSchMode('netlist');
            }}
            onOpenPcbField={(fm) => {
              setWorkspaceTab('PCB_PHYS');
              setPcbFieldMode(fm);
            }}
            onOpenSi={() => setWorkspaceTab('JLC_SI')}
            onOpenBom={() => setWorkspaceTab('BOM_DFM')}
            onOpenImport={() => setImportModalOpen(true)}
            onCloseTree={() => setShowTree(false)}
            domains={simData?.domains || []}
            onSelectDomain={handleSelectDomain}
            powerTree={simData?.powerTree || null}
            onInspectRegulator={handleInspectRegulator}
          />
        ) : (
          <div />
        )}

        {/* Center Document Area */}
        <main className="es-center" ref={stageRef}>
          <div className="es-docbar">
            <div className="es-doctabs">
              <button
                type="button"
                className={`es-doctab ${workspaceTab === 'SCH_SPICE' ? 'active' : ''}`}
                onClick={() => setWorkspaceTab('SCH_SPICE')}
              >
                <Circuitry size={13} /> 原理图仿真
              </button>
              <button
                type="button"
                className={`es-doctab ${workspaceTab === 'PCB_PHYS' ? 'active' : ''}`}
                onClick={() => setWorkspaceTab('PCB_PHYS')}
              >
                <Fire size={13} /> PCB 热与压降
              </button>
              <button
                type="button"
                className={`es-doctab ${workspaceTab === 'JLC_SI' ? 'active' : ''}`}
                onClick={() => setWorkspaceTab('JLC_SI')}
              >
                <Stack size={13} /> 层叠与眼图
              </button>
              <button
                type="button"
                className={`es-doctab ${workspaceTab === 'BOM_DFM' ? 'active' : ''}`}
                onClick={() => setWorkspaceTab('BOM_DFM')}
              >
                <ShieldCheck size={13} /> BOM 与签核
              </button>
            </div>

            <div className="es-doc-meta mono">
              {activeProject && (
                <span>
                  {activeProject.pcb?.wMm || '--'}x{activeProject.pcb?.hMm || '--'}mm | {activeProject.pcb?.layerCount || 2}L
                </span>
              )}
            </div>
          </div>

          {workspaceTab === 'SCH_SPICE' && (
            showScope ? (
              <div
                className="es-sch-split"
                style={{ gridTemplateRows: `${schSplitPct}% 5px minmax(170px, 1fr)` }}
              >
                <SchematicCanvas
                  project={schematicProject}
                  netlist={netlist}
                  onNetlistChange={setNetlist}
                  onRunSim={() => runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true)}
                  opResult={op}
                  activeProbes={activeProbes}
                  onToggleProbe={handleToggleProbe}
                  sheetIdx={safeSheetIdx}
                  onSheetIdxChange={setActiveSheetIdx}
                  mode={schMode}
                  showOpBadges={showOpBadges}
                  zoom={schZoom}
                  onZoomChange={setSchZoom}
                  selectedPartDes={selectedPart?.des || null}
                  onSelectPart={setSelectedPart}
                  boxSelectMode={boxSelectMode}
                  onBoxSelectModeChange={setBoxSelectMode}
                  onRunSubcircuit={handleRunSubcircuit}
                  subcircuitActive={Boolean(subcircuitInfo?.active)}
                  onRestoreFullNetlist={handleRestoreFullNetlist}
                  onQuickEditPart={handleQuickEditPart}
                  onAddComponent={handleAddComponent}
                  onDeleteComponent={handleDeleteComponent}
                  onMoveSchematicPart={handleMoveSchematicPart}
                  onRotateSchematicPart={handleRotateSchematicPart}
                  onConnectPins={handleConnectPins}
                  onDeleteWire={handleDeleteWire}
                />
                <div
                  className="es-split-handle"
                  onMouseDown={() => {
                    splitDragRef.current = true;
                  }}
                  title="拖拽调整原理图与波形屏高度"
                />
                <OscilloscopePanel
                  spiceResult={simData?.spice}
                  baselineSpice={baselineSpice}
                  onClearBaseline={() => setBaselineSpice(null)}
                  activeProbes={activeProbes}
                  onRunSweep={handleRunSweep}
                  onRunMonteCarlo={handleRunMonteCarlo}
                  emiResult={simData?.emi}
                  esdResult={esdResult}
                  onRunEsdTest={handleRunEsdTest}
                  loopStability={simData?.loopStability}
                  busTiming={simData?.busTiming}
                  onRunBusTiming={handleRunBusTiming}
                  tdFraResult={tdFraResult}
                  onRunTdFra={handleRunTdFra}
                  calResult={calResult}
                  onCalibrateCsv={handleCalibrateCsv}
                  onApplyCalibratedNetlist={handleApplyCalibratedNetlist}
                  ngspiceInfo={ngspiceInfo}
                  ngspiceCompare={ngspiceCompare}
                  onCompareNgspice={handleCompareNgspice}
                  onClearNgspiceCompare={() => setNgspiceCompare(null)}
                  swCycleResult={swCycleResult}
                  onRunSwitchingCycle={handleRunSwitchingCycle}
                  simRunning={simRunning}
                />
              </div>
            ) : (
              <SchematicCanvas
                project={schematicProject}
                netlist={netlist}
                onNetlistChange={setNetlist}
                onRunSim={() => runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true)}
                opResult={op}
                activeProbes={activeProbes}
                onToggleProbe={handleToggleProbe}
                sheetIdx={safeSheetIdx}
                onSheetIdxChange={setActiveSheetIdx}
                mode={schMode}
                showOpBadges={showOpBadges}
                zoom={schZoom}
                onZoomChange={setSchZoom}
                selectedPartDes={selectedPart?.des || null}
                onSelectPart={setSelectedPart}
                boxSelectMode={boxSelectMode}
                onBoxSelectModeChange={setBoxSelectMode}
                onRunSubcircuit={handleRunSubcircuit}
                subcircuitActive={Boolean(subcircuitInfo?.active)}
                onRestoreFullNetlist={handleRestoreFullNetlist}
                onQuickEditPart={handleQuickEditPart}
                onAddComponent={handleAddComponent}
                onDeleteComponent={handleDeleteComponent}
                onMoveSchematicPart={handleMoveSchematicPart}
                onRotateSchematicPart={handleRotateSchematicPart}
                onConnectPins={handleConnectPins}
                onDeleteWire={handleDeleteWire}
              />
            )
          )}

          {workspaceTab === 'PCB_PHYS' && (
            <Suspense fallback={<div className="es-panel" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>正在加载 PCB 物理场引擎...</div>}>
              <PcbPhysicsView
                renderMode="canvas"
                fieldMode={pcbFieldMode}
                onFieldModeChange={setPcbFieldMode}
                project={activeProject}
                pcbPhysics={simData?.pcbPhysics}
                pcbEnv={pcbEnv}
                onPcbEnvChange={setPcbEnv}
                onReSolvePcb={handleReSolvePcb}
                selectedPartDes={selectedPart?.des || null}
                onSelectPartDes={handleSelectPartDes}
                electroThermal={simData?.electroThermal}
                onMoveFootprint={handleMoveFootprint}
                onAddThermalVia={handleAddThermalVia}
                onAddCopperPour={handleAddCopperPour}
                transientThermal={transientThermal}
                onRunTransientThermal={handleRunTransientThermal}
                pdnCavity={pdnCavity}
                onRunPdnCavity={handleRunPdnCavity}
                simRunning={simRunning}
              />
            </Suspense>
          )}

          {workspaceTab === 'JLC_SI' && (
            <Suspense fallback={<div className="es-panel" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>正在加载信号完整性求解器...</div>}>
              <StackupSiView
                renderMode="canvas"
                siResult={simData?.si}
                siConfig={siConfig}
                onSiConfigChange={setSiConfig}
                onReSolveSi={handleReSolveSi}
                pcbPhysics={simData?.pcbPhysics}
                crosstalk={simData?.crosstalk}
                emField2d={simData?.emField2d}
                onImportTouchstone={handleImportTouchstone}
                customSParamsName={customSParamsName}
                ibisResult={ibisResult}
                onRunIbisSim={handleRunIbisSim}
                simRunning={simRunning}
              />
            </Suspense>
          )}

          {workspaceTab === 'BOM_DFM' && (
            <Suspense fallback={<div className="es-panel" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>正在加载 BOM / DFM 审计视图...</div>}>
              <BomDfmView
                renderMode="canvas"
                project={activeProject}
                spiceOp={op}
                pcbPhysics={simData?.pcbPhysics}
                siResult={simData?.si}
                dfmChecks={simData?.dfmChecks}
                bomCost={simData?.bomCost}
                bomAlternatives={simData?.bomAlternatives || []}
                ecoDiff={simData?.ecoDiff || null}
                baselineSnapshot={baselineSnapshot}
                emiResult={simData?.emi}
                loopStability={simData?.loopStability}
                busTiming={simData?.busTiming}
                powerTree={simData?.powerTree || null}
                powerNetwork={simData?.powerNetwork || null}
                powerSequencing={powerSequencing}
                onRunPowerSequencing={handleRunPowerSequencing}
                enableTimingMs={enableTimingMs}
                onEnableTimingChange={handleEnableTimingChange}
                confidence={simData?.confidence || null}
                consistency={simData?.consistency || null}
                benchmarkResult={benchmarkResult}
                onRunBenchmark={handleRunBenchmark}
                onSaveMeasuredCase={handleSaveMeasuredCase}
                autoFixResult={autoFixResult}
                onRunAutoFix={handleRunAutoFix}
                onApplyAutoFix={handleApplyAutoFix}
                onApplyPendingDecision={handleApplyPendingDecision}
                railLoadsW={railLoadsW}
                onImportWorkload={handleImportWorkload}
                onResetWorkload={handleResetWorkload}
                onInspectRegulator={handleInspectRegulator}
                electroThermal={simData?.electroThermal || null}
                allRegAudit={allRegAudit}
                onRunAllRegAudit={handleRunAllRegAudit}
                constrainedEco={constrainedEco}
                onRunConstrainedEco={handleRunConstrainedEco}
                onApplyConstrainedEco={handleApplyConstrainedEco}
                onLocateTarget={handleLocateTarget}
                simRunning={simRunning}
                onReplaceBomPart={handleReplaceBomPart}
                onResetBaseline={() =>
                  setBaselineSnapshot({
                    maxTjC: Number(simData?.pcbPhysics?.thermal?.maxJunctionC ?? 25),
                    totalPowerMw: Number(((op?.totalPowerW || 0) * 1000).toFixed(1)),
                    pdnPeakZOhm: Number(simData?.pcbPhysics?.pdnImpedance?.peakZOhm ?? 0),
                    siMismatchPct: Number(simData?.si?.results?.mismatchPct ?? 0),
                    emiMarginDb: Number(simData?.emi?.marginDb ?? 0),
                    phaseMarginDeg: Number(simData?.loopStability?.phaseMarginDeg ?? 60),
                    bomCostCny: Number(simData?.bomCost?.totalCostCny ?? 0),
                  })
                }
                onExportEpro2={handleExportEpro2}
                exportBusy={epro2ExportBusy}
              />
            </Suspense>
          )}
        </main>

        {/* Single Unified Right Inspector */}
        {showInspector ? (
          <InspectorPanel
            workspaceTab={workspaceTab}
            inspectorTab={inspectorTab}
            onInspectorTabChange={setInspectorTab}
            onCloseInspector={() => setShowInspector(false)}
            project={activeProject}
            netlist={netlist}
            onNetlistChange={setNetlist}
            onRunSim={() => runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true)}
            selectedPart={selectedPart}
            opResult={op}
            activeProbes={activeProbes}
            onToggleProbe={handleToggleProbe}
            pcbPhysics={simData?.pcbPhysics}
            pcbEnv={pcbEnv}
            onPcbEnvChange={setPcbEnv}
            onReSolvePcb={handleReSolvePcb}
            siResult={simData?.si}
            siConfig={siConfig}
            onSiConfigChange={setSiConfig}
            onReSolveSi={handleReSolveSi}
            dfmChecks={simData?.dfmChecks}
            bomCost={simData?.bomCost}
            bomAlternatives={simData?.bomAlternatives || []}
            ecoDiff={simData?.ecoDiff || null}
            electroThermal={simData?.electroThermal || null}
            thermalCal={thermalCalResult}
            onCalibrateThermal={handleCalibrateThermal}
            onCalibrateThermalImage={handleCalibrateThermalImage}
            onApplyThermalCal={handleApplyThermalCal}
            onUpdateTrackWidth={handleUpdateTrackWidth}
            onImportTouchstone={handleImportTouchstone}
            customSParamsName={customSParamsName}
            onJumpToPcb={handleJumpToPcb}
            onSelectPartDes={handleSelectPartDes}
            onExportEpro2={handleExportEpro2}
            exportBusy={epro2ExportBusy}
            simRunning={simRunning}
            gatewayInfo={gatewayInfo}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            simContext={simContext}
            verifyPayload={verifyPayload}
            onApplyAiAction={handleApplyAiAction}
          />
        ) : (
          <div />
        )}
      </div>

      {/* Row 4: Docked Bottom CAD Status Bar (24px) */}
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
          {bridgeToast && (
            <span className="mono" style={{ color: 'var(--accent)', fontWeight: 600, flexShrink: 0 }}>
              [SSE] {bridgeToast}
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
          {simData?.confidence && (
            <div
              className="es-status-cell"
              title={(simData.confidence.items || [])
                .map((it) => `${it.domain}: ${it.level} (${it.errorBand})`)
                .join('\n')}
            >
              <span className="es-kpi-label">仿真可信度:</span>
              <span
                className="es-kpi-val"
                style={{
                  color:
                    simData.confidence.overallLevel === 'HIGH'
                      ? 'var(--pass)'
                      : simData.confidence.overallLevel === 'MEDIUM'
                        ? 'var(--warn)'
                        : 'var(--crit)',
                }}
              >
                {`${
                  simData.confidence.overallLevel === 'HIGH'
                    ? '高'
                    : simData.confidence.overallLevel === 'MEDIUM'
                      ? '中'
                      : '低'
                } (${simData.confidence.score})`}
              </span>
            </div>
          )}
        </div>
      </footer>

      {importModalOpen && (
        <Suspense fallback={null}>
          <ImportModal
            open={importModalOpen}
            onClose={() => setImportModalOpen(false)}
            localCandidates={localCandidates}
            onImportFile={handleImportFile}
            onImportPath={handleImportPath}
            onImportModelFile={handleImportModelFile}
            modelStatusMsg={modelStatusMsg}
            busy={importBusy}
            vaultModels={vaultModels}
            onDeleteVaultModel={handleDeleteVaultModel}
            bridgeStatus={bridgeStatus}
            onTestBridgePush={handleTestBridgePush}
          />
        </Suspense>
      )}

      {gatewayModalOpen && (
        <Suspense fallback={null}>
          <GatewayModal
            open={gatewayModalOpen}
            onClose={() => setGatewayModalOpen(false)}
            gatewayInfo={gatewayInfo}
            onSaveGateway={handleSaveGateway}
          />
        </Suspense>
      )}
    </div>
  );
}
