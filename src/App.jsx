import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowsOutSimple,
  CaretDown,
  ChartLine,
  Circuitry,
  Code,
  Cpu,
  Crop,
  DotsThree,
  DownloadSimple,
  Eye,
  Fire,
  Lightning,
  MagnifyingGlass,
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
  X,
} from '@phosphor-icons/react';
import SchematicCanvas from './components/SchematicCanvas.jsx';
import OscilloscopePanel from './components/OscilloscopePanel.jsx';
import ProjectTree from './components/ProjectTree.jsx';
import InspectorPanel from './components/InspectorPanel.jsx';
import { CommandPalette } from './components/CommandPalette.jsx';
import { assessSignoff, signoffMetrics } from './signoffStatus.js';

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
  const projMenuRef = useRef(null);

  const [showNav, setShowNav] = useState(true);
  const [showTree, setShowTree] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [inspectorTab, setInspectorTab] = useState('props'); // 'props' (default) | 'ai'
  const [showScope, setShowScope] = useState(true);

  const [workspaceTab, setWorkspaceTab] = useState('BOM_DFM'); // BOM_DFM | SCH_SPICE | PCB_PHYS | JLC_SI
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

  const [schSplitPct, setSchSplitPct] = useState(66);
  const stageRef = useRef(null);
  const splitDragRef = useRef(false);

  const [simData, setSimData] = useState(null);
  const [fullRun, setFullRun] = useState(null);
  // Only a full run for this project revision can supply the overview verdict.
  const overviewRun = fullRun?.project === activeProject ? fullRun : null;
  const overviewResult = overviewRun?.result;
  const fullRunId = useRef(0);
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
  const [cmdOpen, setCmdOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(null);
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);

  const showToast = useCallback((nextToast) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(nextToast);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 7500);
  }, []);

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
      const runId = ++fullRunId.current;
      setFullRun({ project: proj, status: 'running' });
      setAllRegAudit(null);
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
        if (runId !== fullRunId.current) return;
        setSimData(data);
        setFullRun({ project: proj, status: 'complete', result: data });
        if (!keepBaseline) {
          setBaselineSnapshot(signoffMetrics({
            spiceOp: data?.spice?.op, pcbPhysics: data?.pcbPhysics, siResult: data?.si,
            emiResult: data?.emi, loopStability: data?.loopStability, bomCost: data?.bomCost,
          }));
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
        if (runId === fullRunId.current) {
          setFullRun({ project: proj, status: 'failed' });
          setErrorBanner(err.message);
        }
      } finally {
        if (runId === fullRunId.current) setSimRunning(false);
      }
    },
    [pcbEnv, siConfig, simData, vendorLib, customSParams, railLoadsW]
  );

  useEffect(() => {
    const onDocClick = (e) => {
      const inTopMenu = menuRef.current && menuRef.current.contains(e.target);
      const inProjMenu = projMenuRef.current && projMenuRef.current.contains(e.target);
      if (!inTopMenu && !inProjMenu) {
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
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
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
      setSimData(null);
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
    showToast({ title: '已撤销上一次改板操作', detail: '工程参数与仿真基线已恢复', canUndo: false });
  }, [activeProject, netlist, pcbEnv, runFullSimulation, showToast, siConfig, simRunning, undoStack]);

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
    showToast({ title: `已更新 ${des} 参数为 ${newValStr}`, detail: 'SPICE 与热场已重算', canUndo: true });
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
    showToast({
      title: `已移动 ${des} 至 (${xMm}, ${yMm}) mm`,
      detail: '热场与电热耦合已重算',
      canUndo: true,
    });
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
    showToast({
      title: `已在 (${xMm}, ${yMm}) mm 添加热过孔`,
      detail: '三维散热网格已重算',
      canUndo: true,
    });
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
    showToast({ title: `已添加器件 ${des}`, detail: '网表、原理图与仿真已同步', canUndo: true });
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
    showToast({ title: `已移除器件 ${des}`, detail: '网表与 BOM 已更新', canUndo: true });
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
    showToast({
      title: '已新增局部散热铜皮',
      detail: '热扩散与 PDN 压降已重算',
      canUndo: true,
    });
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
    const runId = fullRunId.current;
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
      if (runId === fullRunId.current) setAllRegAudit(data);
    } catch (err) {
      if (runId === fullRunId.current) setErrorBanner(`全板电源稳定性体检失败: ${err.message}`);
    } finally {
      if (runId === fullRunId.current) setSimRunning(false);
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
    const baseTj = constrainedEco?.baselineMetrics?.tJunctionC;
    const newTj = sol?.metrics?.tJunctionC;
    const tjMsg = typeof baseTj === 'number' && typeof newTj === 'number'
      ? `结温 ${baseTj.toFixed(1)}°C -> ${newTj.toFixed(1)}°C`
      : '已完成全板联仿验证';
    showToast({
      title: `已应用方案 [${sol.id}]`,
      detail: tjMsg,
      canUndo: true,
      actionLabel: '查看热图',
      onAction: () => {
        if (constrainedEco?.targetDes) handleLocateTarget(constrainedEco.targetDes, 'PCB');
        else setWorkspaceTab('PCB_PHYS');
      },
    });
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
    showToast({
      title: `已替换 ${alt.des} 为 ${alt.altMpn}`,
      detail: `立创基础库 ${alt.altLcsc}`,
      canUndo: true,
    });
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
    showToast({
      title: `已加宽 ${netName} 走线至 ${Number(widthMm).toFixed(2)} mm`,
      detail: 'PDN 压降与温升已重算',
      canUndo: true,
    });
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
      const mUpper = String(mode || 'SCH').toUpperCase();
      if (mUpper === 'PCB') {
        handleJumpToPcb(targetDes);
        return;
      }
      if (mUpper === 'SUB') {
        handleInspectRegulator({ des: targetDes });
        return;
      }
      const sheetsList = activeProject?.sheets || [];
      let foundIdx = 0;
      let foundPart = null;
      const targetUp = String(targetDes).toUpperCase();
      for (let i = 0; i < sheetsList.length; i += 1) {
        const hit = (sheetsList[i].parts || []).find((p) => String(p.des).toUpperCase() === targetUp);
        if (hit) {
          foundIdx = i;
          foundPart = hit;
          break;
        }
      }
      setActiveSheetIdx(foundIdx);
      setSelectedPart(foundPart || { des: targetDes });
      setSchMode('schematic');
      setWorkspaceTab('SCH_SPICE');
      setFocusRequest({ des: targetDes, seq: Date.now() });
    },
    [activeProject, handleJumpToPcb]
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

  const overviewMetrics = signoffMetrics({
    spiceOp: overviewResult?.spice?.op, pcbPhysics: overviewResult?.pcbPhysics, siResult: overviewResult?.si,
    emiResult: overviewResult?.emi, loopStability: overviewResult?.loopStability, bomCost: overviewResult?.bomCost,
  });
  const overviewSignoff = overviewResult ? assessSignoff({
    metrics: overviewMetrics,
    dfmChecks: overviewResult.dfmChecks,
    bomCost: overviewResult.bomCost,
    loopStability: overviewResult.loopStability,
    allRegAudit,
    confidence: overviewResult.confidence,
    consistency: overviewResult.consistency,
    emiResult: overviewResult.emi,
  }) : null;
  const boardHealthLabel = overviewSignoff && (
    overviewSignoff.issueCount > 0 ? `${overviewSignoff.issueCount} 项待核查`
      : overviewSignoff.missingCount > 0 ? '评估未完成'
        : '仿真检查通过'
  );

  const viewTitleMap = {
    BOM_DFM: '概览与体检',
    SCH_SPICE: '原理图与波形',
    PCB_PHYS: 'PCB 热场与电源',
    JLC_SI: '层叠与高速眼图',
  };

  return (
    <div className="es-shell" data-theme={theme}>
      {/* Clean 52px Contextual Header */}
      <header className="es-topbar" ref={menuRef}>
        <div className="es-topbar-left">
          <button
            type="button"
            className={`es-icon-toggle ${showNav ? 'active' : ''}`}
            onClick={() => setShowNav((v) => !v)}
            title={showNav ? '收起导航栏' : '展开导航栏'}
            aria-label="切换导航栏"
          >
            <SidebarSimple size={17} />
          </button>

          {!showNav && (
            <div className="es-brand" style={{ marginRight: 6 }}>
              <Cpu size={17} weight="duotone" color="var(--accent)" />
              <span>EasySim</span>
            </div>
          )}

          <span className="es-view-heading">{viewTitleMap[workspaceTab] || '工作台'}</span>

          {overviewSignoff && (
            <button
              type="button"
              className={`es-health-pill ${overviewSignoff.status}`}
              onClick={() => setWorkspaceTab('BOM_DFM')}
              title="查看当前工程的仿真体检结果"
            >
              <span className="es-health-dot" />
              <span className="mono">{boardHealthLabel}</span>
            </button>
          )}
        </div>

        <div className="es-topbar-right">
          <button
            type="button"
            className="es-cmd-trigger"
            onClick={() => setCmdOpen(true)}
            title="全局检索器件、电源轨、图纸与快捷指令 (Ctrl+K)"
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <MagnifyingGlass size={13} />
              <span>搜索器件 / 命令...</span>
            </span>
            <span className="es-kbd">Ctrl K</span>
          </button>

          <button
            type="button"
            className="es-run-cta"
            disabled={simRunning || !activeProject}
            onClick={() => runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true)}
            title="运行 SPICE + PCB 热场 + 层叠阻抗全量联仿 (F5)"
          >
            <Play size={12} weight="fill" /> {simRunning ? '求解中...' : '运行仿真'}
          </button>

          {workspaceTab === 'SCH_SPICE' && (
            <button
              type="button"
              className={`es-icon-toggle ${showScope ? 'active' : ''}`}
              onClick={() => setShowScope((v) => !v)}
              title="示波器波形台"
              aria-label="示波器波形台"
            >
              <ChartLine size={16} />
            </button>
          )}

          <button
            type="button"
            className={`es-icon-toggle ${showInspector && inspectorTab === 'props' ? 'active' : ''}`}
            onClick={() => {
              if (showInspector && inspectorTab === 'props') {
                setShowInspector(false);
              } else {
                setShowInspector(true);
                setInspectorTab('props');
              }
            }}
            title="属性与参数面板"
            aria-label="属性与参数面板"
          >
            <Sliders size={16} />
          </button>

          <button
            type="button"
            className={`es-ai-pill ${showInspector && inspectorTab === 'ai' ? 'active' : ''}`}
            onClick={() => {
              if (showInspector && inspectorTab === 'ai') {
                setShowInspector(false);
              } else {
                setShowInspector(true);
                setInspectorTab('ai');
              }
            }}
            title="打开 AI 诊断与 ECO 助手"
          >
            <Robot size={15} color={showInspector && inspectorTab === 'ai' ? 'var(--accent)' : 'currentColor'} />
            <span>AI 助手</span>
          </button>

          <div className="es-pop-wrap">
            <button
              type="button"
              className={`es-icon-toggle ${openMenu === 'tools' ? 'active' : ''}`}
              onClick={() => setOpenMenu((m) => (m === 'tools' ? null : 'tools'))}
              title="撤销、网表、主题与更多工具"
              aria-label="更多工具"
            >
              <DotsThree size={18} weight="bold" />
            </button>
            {openMenu === 'tools' && (
              <div className="es-pop-menu right" style={{ minWidth: 236 }}>
                <button
                  type="button"
                  className="es-pop-item"
                  disabled={undoStack.length === 0 || simRunning}
                  onClick={() => {
                    setOpenMenu(null);
                    handleUndo();
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <ArrowCounterClockwise size={13} /> 撤销上一次变更
                  </span>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>Ctrl+Z</span>
                </button>
                <button
                  type="button"
                  className="es-pop-item"
                  disabled={redoStack.length === 0 || simRunning}
                  onClick={() => {
                    setOpenMenu(null);
                    handleRedo();
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <ArrowClockwise size={13} /> 重做变更
                  </span>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>Ctrl+Y</span>
                </button>
                <div className="es-pop-sep" />
                {workspaceTab === 'SCH_SPICE' && (
                  <>
                    <button
                      type="button"
                      className={`es-pop-item ${schMode === 'schematic' ? 'active' : ''}`}
                      onClick={() => {
                        setSchMode('schematic');
                        setOpenMenu(null);
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                        <Eye size={13} /> 原理图画布视图
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`es-pop-item ${schMode === 'netlist' ? 'active' : ''}`}
                      onClick={() => {
                        setSchMode('netlist');
                        setOpenMenu(null);
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                        <Code size={13} /> SPICE 网表源码
                      </span>
                    </button>
                    {schMode === 'schematic' && (
                      <>
                        <button
                          type="button"
                          className={`es-pop-item ${showOpBadges ? 'active' : ''}`}
                          onClick={() => {
                            setShowOpBadges((v) => !v);
                            setOpenMenu(null);
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                            <Lightning size={13} /> .OP 节点电位标注
                          </span>
                          <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                            {showOpBadges ? '开' : '关'}
                          </span>
                        </button>
                        <button
                          type="button"
                          className={`es-pop-item ${boxSelectMode ? 'active' : ''}`}
                          onClick={() => {
                            setBoxSelectMode((v) => !v);
                            setOpenMenu(null);
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                            <Crop size={13} /> 框选子电路仿真
                          </span>
                        </button>
                        <button
                          type="button"
                          className="es-pop-item"
                          onClick={() => {
                            setSchZoom((z) => Math.min(3.5, z * 1.2));
                            setOpenMenu(null);
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                            <MagnifyingGlassPlus size={13} /> 放大原理图
                          </span>
                        </button>
                        <button
                          type="button"
                          className="es-pop-item"
                          onClick={() => {
                            setSchZoom((z) => Math.max(0.45, z / 1.2));
                            setOpenMenu(null);
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                            <MagnifyingGlassMinus size={13} /> 缩小原理图
                          </span>
                        </button>
                        <button
                          type="button"
                          className="es-pop-item"
                          onClick={() => {
                            setSchZoom(1.0);
                            setOpenMenu(null);
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                            <ArrowsOutSimple size={13} /> 复位缩放 (100%)
                          </span>
                        </button>
                      </>
                    )}
                    <div className="es-pop-sep" />
                  </>
                )}
                <button
                  type="button"
                  className="es-pop-item"
                  onClick={() => {
                    setOpenMenu(null);
                    setGatewayModalOpen(true);
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <span className={`es-dot ${gatewayInfo?.configured ? '' : 'off'}`} />
                    AI 网关配置
                  </span>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>claude.jlcops</span>
                </button>
                <button
                  type="button"
                  className="es-pop-item"
                  onClick={() => {
                    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
                    setOpenMenu(null);
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
                    {theme === 'dark' ? '切换浅色图纸主题' : '切换深色仪器主题'}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Workspace: Airy Left Navigation + Optional Tree + Center Canvas/Overview + Optional Inspector */}
      <div
        className="es-app-body"
        style={{
          '--nav-w': showNav ? '224px' : '0px',
          '--tree-w': showTree ? '224px' : '0px',
          '--right-w': showInspector ? '320px' : '0px',
        }}
      >
        {showNav ? (
          <aside className="es-sidenav" ref={projMenuRef} aria-label="主工作台导航">
            <div className="es-sidenav-brand">
              <div className="es-brand">
                <Cpu size={18} weight="duotone" color="var(--accent)" />
                <span>EasySim 智仿</span>
              </div>
              <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                JLC Pro
              </span>
            </div>

            <div className="es-pop-wrap" style={{ display: 'block' }}>
              <button
                type="button"
                className={`es-proj-card ${openMenu === 'project' ? 'open' : ''}`}
                onClick={() => setOpenMenu((m) => (m === 'project' ? null : 'project'))}
                title="点击切换工程或导入嘉立创 .epro2 文件"
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="es-proj-card-name">
                    {activeProject?.name || '选择或导入工程'}
                  </div>
                  <div className="es-proj-card-meta mono">
                    <span>{activeProject ? `${activeProject.pcb?.layerCount || 2}L` : '--'}</span>
                    <span>{activeProject?.pcb ? `${activeProject.pcb.wMm}x${activeProject.pcb.hMm}mm` : ''}</span>
                  </div>
                </div>
                <CaretDown size={13} color="var(--text-muted)" style={{ flexShrink: 0 }} />
              </button>

              {openMenu === 'project' && (
                <div className="es-pop-menu" style={{ minWidth: 248, width: '100%' }}>
                  <button
                    type="button"
                    className="es-pop-item"
                    onClick={() => {
                      setOpenMenu(null);
                      setImportModalOpen(true);
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <UploadSimple size={13} color="var(--accent)" /> 导入嘉立创工程 (.epro2)
                    </span>
                  </button>
                  <button
                    type="button"
                    className="es-pop-item"
                    disabled={epro2ExportBusy || !activeProject}
                    onClick={() => {
                      setOpenMenu(null);
                      handleExportEpro2();
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <DownloadSimple size={13} /> {epro2ExportBusy ? '导出中...' : '回写导出 ECO (.epro2)'}
                    </span>
                  </button>
                  <div className="es-pop-sep" />
                  {projects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`es-pop-item ${p.id === activeProject?.id ? 'active' : ''}`}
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

            <div>
              <div className="es-nav-group-label">工作视图</div>
              <nav className="es-nav-list">
                <button
                  type="button"
                  className={`es-nav-item ${workspaceTab === 'BOM_DFM' ? 'active' : ''}`}
                  onClick={() => setWorkspaceTab('BOM_DFM')}
                >
                  <span className="es-nav-item-main">
                    <ShieldCheck size={16} weight={workspaceTab === 'BOM_DFM' ? 'fill' : 'regular'} />
                    <span>概览与体检</span>
                  </span>
                  {overviewSignoff?.issueCount > 0 && (
                    <span className={`es-nav-badge ${overviewSignoff.status === 'CRITICAL' ? 'crit' : ''}`}>
                      {overviewSignoff.issueCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  className={`es-nav-item ${workspaceTab === 'SCH_SPICE' ? 'active' : ''}`}
                  onClick={() => setWorkspaceTab('SCH_SPICE')}
                >
                  <span className="es-nav-item-main">
                    <Circuitry size={16} weight={workspaceTab === 'SCH_SPICE' ? 'fill' : 'regular'} />
                    <span>原理图与波形</span>
                  </span>
                </button>

                <button
                  type="button"
                  className={`es-nav-item ${workspaceTab === 'PCB_PHYS' ? 'active' : ''}`}
                  onClick={() => setWorkspaceTab('PCB_PHYS')}
                >
                  <span className="es-nav-item-main">
                    <Fire size={16} weight={workspaceTab === 'PCB_PHYS' ? 'fill' : 'regular'} />
                    <span>PCB 热场与电源</span>
                  </span>
                </button>

                <button
                  type="button"
                  className={`es-nav-item ${workspaceTab === 'JLC_SI' ? 'active' : ''}`}
                  onClick={() => setWorkspaceTab('JLC_SI')}
                >
                  <span className="es-nav-item-main">
                    <Stack size={16} weight={workspaceTab === 'JLC_SI' ? 'fill' : 'regular'} />
                    <span>层叠与高速眼图</span>
                  </span>
                </button>
              </nav>
            </div>

            <div>
              <div className="es-nav-group-label">工程结构</div>
              <div className="es-nav-list">
                <button
                  type="button"
                  className={`es-nav-item ${showTree ? 'active' : ''}`}
                  onClick={() => setShowTree((v) => !v)}
                >
                  <span className="es-nav-item-main">
                    <SidebarSimple size={16} />
                    <span>页目录与电源树</span>
                  </span>
                </button>
              </div>
            </div>

            <div className="es-sidenav-foot">
              <button
                type="button"
                className="es-sidenav-btn"
                onClick={() => setImportModalOpen(true)}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <UploadSimple size={14} color="var(--accent)" /> 导入 .epro2 工程
                </span>
              </button>
              <button
                type="button"
                className="es-sidenav-btn"
                disabled={epro2ExportBusy || !activeProject}
                onClick={handleExportEpro2}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <DownloadSimple size={14} /> {epro2ExportBusy ? '导出中...' : '导出改板 (.epro2)'}
                </span>
              </button>
              <button
                type="button"
                className="es-sidenav-btn"
                onClick={() => setGatewayModalOpen(true)}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <span className={`es-dot ${gatewayInfo?.configured ? '' : 'off'}`} />
                  AI 网关
                </span>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                  {gatewayInfo?.configured ? '在线' : '未配置'}
                </span>
              </button>
              <button
                type="button"
                className="es-sidenav-btn"
                onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
                  {theme === 'dark' ? '浅色产品主题' : '深色夜间模式'}
                </span>
              </button>
            </div>
          </aside>
        ) : (
          <div />
        )}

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
                  focusRequest={focusRequest}
                  hotspots={th?.hotspots || []}
                  onLocatePcb={(des) => handleLocateTarget(des, 'PCB')}
                  onInspectRegulator={handleInspectRegulator}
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
                  onToggleProbe={handleToggleProbe}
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
                focusRequest={focusRequest}
                hotspots={th?.hotspots || []}
                onLocatePcb={(des) => handleLocateTarget(des, 'PCB')}
                onInspectRegulator={handleInspectRegulator}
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
                simulationStatus={overviewRun?.status}
                signoff={overviewSignoff}
                curMetrics={overviewMetrics}
                fullResult={overviewResult}
                spiceOp={overviewResult?.spice?.op}
                pcbPhysics={overviewResult?.pcbPhysics}
                siResult={overviewResult?.si}
                dfmChecks={overviewResult?.dfmChecks}
                bomCost={overviewResult?.bomCost}
                bomAlternatives={overviewResult?.bomAlternatives || []}
                ecoDiff={overviewResult?.ecoDiff || null}
                baselineSnapshot={baselineSnapshot}
                emiResult={overviewResult?.emi}
                loopStability={overviewResult?.loopStability}
                busTiming={simData?.busTiming}
                powerTree={overviewResult?.powerTree || null}
                powerNetwork={overviewResult?.powerNetwork || null}
                powerSequencing={powerSequencing}
                onRunPowerSequencing={handleRunPowerSequencing}
                enableTimingMs={enableTimingMs}
                onEnableTimingChange={handleEnableTimingChange}
                confidence={overviewResult?.confidence || null}
                consistency={overviewResult?.consistency || null}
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
                electroThermal={overviewResult?.electroThermal || null}
                allRegAudit={allRegAudit}
                onRunAllRegAudit={handleRunAllRegAudit}
                constrainedEco={constrainedEco}
                onRunConstrainedEco={handleRunConstrainedEco}
                onApplyConstrainedEco={handleApplyConstrainedEco}
                onLocateTarget={handleLocateTarget}
                simRunning={simRunning}
                onReplaceBomPart={handleReplaceBomPart}
                onResetBaseline={() => setBaselineSnapshot(overviewMetrics)}
                onExportEpro2={handleExportEpro2}
                exportBusy={epro2ExportBusy}
                onOpenImport={() => setImportModalOpen(true)}
                onNavigateTab={setWorkspaceTab}
                onRunSim={() => runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true)}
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

      {/* Quiet Bottom Telemetry Bar */}
      <footer className="es-statusbar">
        <div className="es-status-left">
          <span className="es-status-proj">
            {activeProject ? `${activeProject.pcb?.wMm || '--'}x${activeProject.pcb?.hMm || '--'}mm   ${activeProject.pcb?.layerCount || 2}L   P${safeSheetIdx + 1}/${Math.max(1, sheets.length)}` : '初始化中...'}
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
            <span className="es-kpi-label">热耗散</span>
            <span className="es-kpi-val">{op ? `${(op.totalPowerW * 1000).toFixed(0)} mW` : '--'}</span>
          </div>
          <div className="es-status-cell">
            <span className="es-kpi-label">最高结温</span>
            <span
              className="es-kpi-val"
              style={{ color: th?.maxJunctionC > 105 ? 'var(--crit)' : th?.maxJunctionC > 85 ? 'var(--warn)' : 'var(--pass)' }}
            >
              {th ? `${th.maxJunctionC.toFixed(1)}°C` : '--'}
            </span>
          </div>
          <div className="es-status-cell">
            <span className="es-kpi-label">最大压降</span>
            <span className="es-kpi-val">{pdn ? `${pdn.maxDropMv.toFixed(1)} mV` : '--'}</span>
          </div>
          <div className="es-status-cell">
            <span className="es-kpi-label">特征阻抗</span>
            <span className="es-kpi-val">{siRes ? `${siRes.zActualOhm} Ω` : '--'}</span>
          </div>
          <div className="es-status-cell">
            <span className="es-kpi-label">SPICE</span>
            <span className="es-kpi-val">{simData?.spice?.elapsedMs ? `${simData.spice.elapsedMs} ms` : '--'}</span>
          </div>
          {simData?.confidence && (
            <div
              className="es-status-cell"
              title={(simData.confidence.items || [])
                .map((it) => `${it.domain}: ${it.level} (${it.errorBand})`)
                .join('\n')}
            >
              <span className="es-kpi-label">可信度</span>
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
                {`${simData.confidence.score}`}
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

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        project={activeProject}
        simData={simData}
        theme={theme}
        onLocatePart={handleLocateTarget}
        onNavigateTab={setWorkspaceTab}
        onOpenSheet={(idx) => {
          setWorkspaceTab('SCH_SPICE');
          setSchMode('schematic');
          setActiveSheetIdx(idx);
        }}
        onRunSim={() => activeProject && !simRunning && runFullSimulation(activeProject, netlist, pcbEnv, siConfig, true)}
        onOpenImport={() => setImportModalOpen(true)}
        onExportEpro2={handleExportEpro2}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onOpenAi={() => {
          setShowInspector(true);
          setInspectorTab('ai');
        }}
      />

      {toast && (
        <div className="es-toast-bar" role="status">
          <span style={{ fontWeight: 600 }}>{toast.title}</span>
          {toast.detail && (
            <span className="mono" style={{ color: '#cbd5e1', fontSize: 11.5 }}>{toast.detail}</span>
          )}
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              className="es-toast-btn primary"
              onClick={() => {
                toast.onAction();
                setToast(null);
              }}
            >
              {toast.actionLabel}
            </button>
          )}
          {toast.canUndo && undoStack.length > 0 && (
            <button
              type="button"
              className="es-toast-btn"
              onClick={() => {
                handleUndo();
                setToast(null);
              }}
            >
              一键撤销
            </button>
          )}
          <button
            type="button"
            className="es-toast-btn"
            style={{ width: 24, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
            onClick={() => setToast(null)}
            aria-label="关闭提示"
          >
            <X size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
