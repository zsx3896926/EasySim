import React, { useState } from 'react';
import {
  CaretDown,
  CaretRight,
  Circuitry,
  Code,
  FileText,
  Fire,
  FolderOpen,
  Plus,
  ShieldCheck,
  Stack,
  X,
} from '@phosphor-icons/react';

export default function ProjectTree({
  projects,
  activeProject,
  sheets,
  activeSheetIdx,
  schMode,
  workspaceTab,
  pcbFieldMode,
  onSelectProject,
  onOpenSheet,
  onOpenNetlist,
  onOpenPcbField,
  onOpenSi,
  onOpenBom,
  onOpenImport,
  onCloseTree,
  domains = [],
  onSelectDomain,
  powerTree = null,
  onInspectRegulator,
}) {
  const [secSch, setSecSch] = useState(true);
  const [secPhys, setSecPhys] = useState(true);
  const [secDom, setSecDom] = useState(true);
  const [secPwr, setSecPwr] = useState(true);
  const [secWk, setSecWk] = useState(true);

  const bomCount = activeProject?.bom?.length || 0;
  const layerCount = activeProject?.pcb?.layerCount || 2;

  return (
    <aside className="es-tree">
      <div className="es-pane-titlebar">
        <span>工程浏览器</span>
        <button
          type="button"
          className="es-icon-flat"
          onClick={onCloseTree}
          title="收起工程浏览器"
        >
          <X size={12} />
        </button>
      </div>

      <div className="es-tree-scroll">
        {/* Active Project Summary Node */}
        <div className="es-tree-proj-head">
          <FolderOpen size={13} color="var(--accent)" weight="fill" style={{ flexShrink: 0 }} />
          <span className="es-tree-proj-name" title={activeProject?.name || ''}>
            {activeProject?.name || '未打开工程'}
          </span>
        </div>

        {/* Schematics & Netlist Group */}
        <button type="button" className="es-tree-group" onClick={() => setSecSch((v) => !v)}>
          {secSch ? <CaretDown size={11} /> : <CaretRight size={11} />}
          <span>原理图与网表 ({sheets.length})</span>
        </button>
        {secSch && (
          <div className="es-tree-children">
            {sheets.map((s, idx) => {
              const isAct = workspaceTab === 'SCH_SPICE' && schMode === 'schematic' && activeSheetIdx === idx;
              return (
                <button
                  key={`tr-sh-${s.sheetIndex ?? idx}-${idx}`}
                  type="button"
                  className={`es-tree-item ${isAct ? 'active' : ''}`}
                  onClick={() => onOpenSheet(idx)}
                  title={`P${s.sheetIndex}: ${s.title}`}
                >
                  <Circuitry size={13} />
                  <span className="es-tree-item-lbl">P{s.sheetIndex}: {s.title}</span>
                </button>
              );
            })}
            <button
              type="button"
              className={`es-tree-item ${workspaceTab === 'SCH_SPICE' && schMode === 'netlist' ? 'active' : ''}`}
              onClick={onOpenNetlist}
            >
              <Code size={13} />
              <span className="es-tree-item-lbl mono">circuit.cir</span>
            </button>
          </div>
        )}

        {/* PCB Physics, Stackup & Signoff Group */}
        <button type="button" className="es-tree-group" onClick={() => setSecPhys((v) => !v)}>
          {secPhys ? <CaretDown size={11} /> : <CaretRight size={11} />}
          <span>版图仿真与签核</span>
        </button>
        {secPhys && (
          <div className="es-tree-children">
            <button
              type="button"
              className={`es-tree-item ${workspaceTab === 'PCB_PHYS' && pcbFieldMode === 'THERMAL' ? 'active' : ''}`}
              onClick={() => onOpenPcbField('THERMAL')}
            >
              <Fire size={13} />
              <span className="es-tree-item-lbl">稳态温度场 T(x,y)</span>
            </button>
            <button
              type="button"
              className={`es-tree-item ${workspaceTab === 'PCB_PHYS' && pcbFieldMode === 'PDN' ? 'active' : ''}`}
              onClick={() => onOpenPcbField('PDN')}
            >
              <Fire size={13} />
              <span className="es-tree-item-lbl">电源直流压降 ΔV</span>
            </button>
            <button
              type="button"
              className={`es-tree-item ${workspaceTab === 'JLC_SI' ? 'active' : ''}`}
              onClick={onOpenSi}
            >
              <Stack size={13} />
              <span className="es-tree-item-lbl">层叠阻抗 ({layerCount}L / TDR)</span>
            </button>
            <button
              type="button"
              className={`es-tree-item ${workspaceTab === 'BOM_DFM' ? 'active' : ''}`}
              onClick={onOpenBom}
            >
              <ShieldCheck size={13} />
              <span className="es-tree-item-lbl">立创 BOM 与签核 ({bomCount})</span>
            </button>
          </div>
        )}

        {/* Functional Domain Auto-Slices */}
        {domains.length > 0 && (
          <>
            <div className="es-tree-divider" />
            <button type="button" className="es-tree-group" onClick={() => setSecDom((v) => !v)}>
              {secDom ? <CaretDown size={11} /> : <CaretRight size={11} />}
              <span>智能功能域切片 ({domains.length})</span>
            </button>
            {secDom && (
              <div className="es-tree-children">
                {domains.map((dom) => (
                  <button
                    key={dom.id}
                    type="button"
                    className="es-tree-item"
                    title={dom.description}
                    onClick={() => onSelectDomain && onSelectDomain(dom)}
                  >
                    <Circuitry size={12} color="var(--accent)" />
                    <span className="es-tree-item-lbl">{dom.name}</span>
                    <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>
                      {dom.partCount}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {/* Power Tree Rails & Sequencing */}
        {powerTree?.edges?.length > 0 && (
          <>
            <div className="es-tree-divider" />
            <button type="button" className="es-tree-group" onClick={() => setSecPwr((v) => !v)}>
              {secPwr ? <CaretDown size={11} /> : <CaretRight size={11} />}
              <span>电源树与上电时序 ({powerTree.edges.length})</span>
            </button>
            {secPwr && (
              <div className="es-tree-children">
                {powerTree.edges.slice(0, 11).map((ed, idx) => (
                  <button
                    key={`pwr-${ed.des}-${idx}`}
                    type="button"
                    className="es-tree-item"
                    title={`${ed.des} (${ed.mpn}): ${ed.fromRail} -> ${ed.toRail} (${ed.estLoadA || '--'}A) | 去耦=${ed.outCapCount} | 点击自动抠图独立仿真`}
                    onClick={() => (onInspectRegulator ? onInspectRegulator(ed) : onOpenSheet && onOpenSheet(ed.sheetIndex || 0))}
                  >
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        flexShrink: 0,
                        background: ed.status === 'PASS' ? 'var(--pass)' : ed.status === 'WARN' ? 'var(--warn)' : 'var(--crit)',
                      }}
                    />
                    <span className="es-tree-item-lbl mono">
                      {ed.toRail}
                    </span>
                    <span className="mono es-tree-tag">{ed.des}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {/* Workspace Projects Switcher List */}
        <div className="es-tree-divider" />
        <button type="button" className="es-tree-group" onClick={() => setSecWk((v) => !v)}>
          {secWk ? <CaretDown size={11} /> : <CaretRight size={11} />}
          <span>工作区工程 ({projects.length})</span>
        </button>
        {secWk && (
          <div className="es-tree-children">
            {projects.map((p) => {
              const isAct = p.id === activeProject?.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`es-tree-item ${isAct ? 'active' : ''}`}
                  onClick={() => onSelectProject(p.id)}
                  title={`${p.name} (${p.layerCount}L/${p.bomCount}件)`}
                >
                  <FileText size={13} />
                  <span className="es-tree-item-lbl">{p.name}</span>
                  <span className="mono es-tree-tag">{p.layerCount}L</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="es-tree-footer">
        <button type="button" className="es-tbtn" style={{ width: '100%', justifyContent: 'center' }} onClick={onOpenImport}>
          <Plus size={12} /> 导入嘉立创工程...
        </button>
      </div>
    </aside>
  );
}
