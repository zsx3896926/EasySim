import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Circuitry,
  Fire,
  MagnifyingGlass,
  Play,
  Robot,
  ShieldCheck,
  Stack,
  UploadSimple,
  X,
} from '@phosphor-icons/react';

export function CommandPalette({
  open,
  onClose,
  project,
  simData,
  theme,
  onLocatePart,
  onNavigateTab,
  onOpenSheet,
  onRunSim,
  onOpenImport,
  onExportEpro2,
  onToggleTheme,
  onOpenAi,
}) {
  const [query, setQuery] = useState('');
  const [selIdx, setSelIdx] = useState(0);
  const inputRef = useRef(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo(() => {
    const out = [];
    const actions = [
      {
        id: 'act-run',
        kind: '指令',
        title: '运行全量多物理场联仿',
        subtitle: 'SPICE + PCB 热场 + 层叠眼图 (F5)',
        keywords: 'run sim simulate 仿真 联仿 f5',
        icon: <Play size={14} weight="fill" color="var(--accent)" />,
        run: () => onRunSim && onRunSim(),
      },
      {
        id: 'act-overview',
        kind: '视图',
        title: '前往 概览与体检',
        subtitle: 'KPI 结论、投板就绪度与帕累托 AI 改板',
        keywords: 'overview signoff bom dfm eco 概览 体检 签核 改板',
        icon: <ShieldCheck size={14} color="var(--accent)" />,
        run: () => onNavigateTab && onNavigateTab('BOM_DFM'),
      },
      {
        id: 'act-sch',
        kind: '视图',
        title: '前往 原理图与波形',
        subtitle: '矢量图纸、SPICE 探针与科学示波器',
        keywords: 'schematic spice scope 原理图 波形 示波器',
        icon: <Circuitry size={14} color="var(--pass)" />,
        run: () => onNavigateTab && onNavigateTab('SCH_SPICE'),
      },
      {
        id: 'act-pcb',
        kind: '视图',
        title: '前往 PCB 热场与电源',
        subtitle: '稳态结温场、直流压降与热过孔编辑',
        keywords: 'pcb thermal pdn 热图 温度 压降 过孔',
        icon: <Fire size={14} color="var(--crit)" />,
        run: () => onNavigateTab && onNavigateTab('PCB_PHYS'),
      },
      {
        id: 'act-si',
        kind: '视图',
        title: '前往 层叠与高速眼图',
        subtitle: 'TDR 连续性、S 参数、串扰与 PRBS 眼图',
        keywords: 'si tdr eye stackup 层叠 阻抗 眼图',
        icon: <Stack size={14} color="var(--accent)" />,
        run: () => onNavigateTab && onNavigateTab('JLC_SI'),
      },
      {
        id: 'act-import',
        kind: '指令',
        title: '导入嘉立创工程 (.epro2)',
        subtitle: '上传或直读工作区本地 .epro2 / .eprj3',
        keywords: 'import epro2 upload 导入 上传 工程',
        icon: <UploadSimple size={14} color="var(--accent)" />,
        run: () => onOpenImport && onOpenImport(),
      },
      {
        id: 'act-ai',
        kind: '指令',
        title: '打开 AI 诊断助手',
        subtitle: '分析热/电/阻风险并预演可验证 ECO',
        keywords: 'ai copilot assistant 助手 诊断',
        icon: <Robot size={14} color="var(--accent)" />,
        run: () => onOpenAi && onOpenAi(),
      },
      {
        id: 'act-theme',
        kind: '设置',
        title: theme === 'dark' ? '切换为浅色极简主题' : '切换为深色仪器主题',
        subtitle: '即时切换全局界面配色',
        keywords: 'theme dark light 主题 深色 浅色',
        icon: <ShieldCheck size={14} color="var(--text-secondary)" />,
        run: () => onToggleTheme && onToggleTheme(),
      },
    ];
    if (project && onExportEpro2) {
      actions.push({
        id: 'act-export',
        kind: '指令',
        title: '导出无损改板工程 (.epro2)',
        subtitle: '回写参数与 ECO 拓扑并打包导出',
        keywords: 'export epro2 导出 回写',
        icon: <UploadSimple size={14} color="var(--pass)" />,
        run: () => onExportEpro2(),
      });
    }
    out.push(...actions);

    const sheets = project?.sheets || [];
    sheets.forEach((sh, idx) => {
      out.push({
        id: `sheet-${idx}`,
        kind: '原理图页',
        title: `P${sh.sheetIndex ?? idx + 1}: ${sh.title}`,
        subtitle: `${(sh.parts || []).length} 颗器件`,
        keywords: `sheet page p${idx + 1} ${sh.title}`,
        icon: <Circuitry size={14} color="var(--text-secondary)" />,
        run: () => onOpenSheet && onOpenSheet(idx),
      });
    });

    const hotspots = simData?.pcbPhysics?.thermal?.hotspots || [];
    const hotMap = new Map(hotspots.map((h) => [String(h.des).toUpperCase(), h]));
    const powerMap = simData?.spice?.op?.componentPowerW || {};
    const sheetByDes = new Map();
    sheets.forEach((sh, idx) => {
      (sh.parts || []).forEach((pt) => {
        if (pt?.des && !sheetByDes.has(pt.des)) {
          sheetByDes.set(pt.des, { idx, title: sh.title || `P${idx + 1}` });
        }
      });
    });

    const seenDes = new Set();
    for (const item of project?.bom || []) {
      const des = item.des;
      if (!des || seenDes.has(des)) continue;
      seenDes.add(des);
      const hs = hotMap.get(String(des).toUpperCase());
      const pwr = powerMap[des] ?? powerMap[`X_${des}`] ?? 0;
      const shInfo = sheetByDes.get(des);
      const valText = item.mpn || item.val || '';
      const tjTag = hs ? `Tj ${hs.tJunctionC.toFixed(1)}°C` : '';
      const pTag = pwr > 1e-4 ? `${(pwr * 1000).toFixed(0)}mW` : '';
      const subParts = [valText, item.lcsc, shInfo ? `P${shInfo.idx + 1}` : '', tjTag, pTag].filter(Boolean);
      out.push({
        id: `part-${des}`,
        kind: '器件',
        des,
        title: `${des}  ${valText}`.trim(),
        subtitle: subParts.join('  '),
        keywords: `${des} ${valText} ${item.pkg || ''} ${item.lcsc || ''} ${shInfo?.title || ''}`,
        badgeStatus: hs?.status || null,
        icon: <Circuitry size={14} color={hs?.status === 'WARN' ? 'var(--warn)' : hs?.status === 'CRITICAL' ? 'var(--crit)' : 'var(--accent)'} />,
        run: () => onLocatePart && onLocatePart(des, 'SCH'),
        runPcb: () => onLocatePart && onLocatePart(des, 'PCB'),
      });
    }

    return out;
  }, [project, simData, theme, onLocatePart, onNavigateTab, onOpenSheet, onRunSim, onOpenImport, onExportEpro2, onToggleTheme, onOpenAi]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      const topActions = items.filter((it) => it.kind === '指令' || it.kind === '视图').slice(0, 7);
      const topParts = items.filter((it) => it.kind === '器件').slice(0, 5);
      return [...topActions, ...topParts];
    }
    const tokens = q.split(/\s+/).filter(Boolean);
    return items
      .filter((it) => {
        const hay = `${it.title} ${it.subtitle} ${it.keywords || ''}`.toLowerCase();
        return tokens.every((tk) => hay.includes(tk));
      })
      .slice(0, 18);
  }, [items, query]);

  useEffect(() => {
    setSelIdx(0);
  }, [query]);

  if (!open) return null;

  return (
    <div className="es-cmd-backdrop" onMouseDown={onClose}>
      <div className="es-cmd-modal" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="全局快捷命令与器件搜索">
        <div className="es-cmd-head">
          <MagnifyingGlass size={17} color="var(--text-muted)" />
          <input
            ref={inputRef}
            className="es-cmd-input"
            placeholder="搜索器件位号 (如 U105)、立创 C 号、图纸分页或快捷操作..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelIdx((i) => Math.min(Math.max(0, filtered.length - 1), i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && filtered[selIdx]) {
                e.preventDefault();
                filtered[selIdx].run();
                onClose();
              }
            }}
          />
          <button type="button" className="es-icon-flat" onClick={onClose} title="关闭 (Esc)" aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="es-cmd-list">
          {filtered.length === 0 ? (
            <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
              没有找到匹配 "{query}" 的器件或命令
            </div>
          ) : (
            filtered.map((it, idx) => (
              <div
                key={it.id}
                className={`es-cmd-row ${idx === selIdx ? 'selected' : ''}`}
                onMouseEnter={() => setSelIdx(idx)}
                onClick={() => {
                  it.run();
                  onClose();
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                  <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center' }}>{it.icon}</span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {it.title}
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {it.subtitle}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  {it.badgeStatus && it.badgeStatus !== 'PASS' && (
                    <span className={`es-badge ${it.badgeStatus}`}>{it.badgeStatus}</span>
                  )}
                  {it.runPcb ? (
                    <>
                      <button
                        type="button"
                        className="es-chip"
                        style={{ height: 24, fontSize: 11 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          it.run();
                          onClose();
                        }}
                      >
                        定位原理图
                      </button>
                      <button
                        type="button"
                        className="es-chip"
                        style={{ height: 24, fontSize: 11 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          it.runPcb();
                          onClose();
                        }}
                      >
                        定位热图
                      </button>
                    </>
                  ) : (
                    <span className="es-kbd">{it.kind}</span>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="es-cmd-foot">
          <span>上下键选择   Enter 跳转执行   Esc 关闭</span>
          <span className="mono">{project ? `${(project.bom || []).length} 器件已索引` : ''}</span>
        </div>
      </div>
    </div>
  );
}
