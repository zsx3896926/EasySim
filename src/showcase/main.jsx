import React, { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, Check, Circuitry, Cpu, GithubLogo, Lightning, Moon, SlidersHorizontal, Sun, Thermometer, WaveSine } from '@phosphor-icons/react';
import './showcase.css';

const GITHUB = 'https://github.com/zsx3896926/EasySim';
const scenes = [
  { key: 'power', name: '电源', icon: WaveSine, metric: '输出电压', digits: '4.994', unit: 'V', summary: '从输出波形看稳态与过渡。', domain: [4.82, 5.02], x: [0, 120, 240, 360], y: [5.02, 4.92, 4.82], xUnit: '时间（µs）', points: [4.994,4.994,4.994,4.994,4.994,4.994,4.994,4.994,4.986,4.929,4.875,4.898,4.935,4.961,4.976,4.989,5.001,5.004,5.001,4.997,4.994,4.992,4.991,4.992,4.993,4.994,4.994,4.994,4.994,4.994,4.994,4.994] },
  { key: 'heat', name: '热场', icon: Thermometer, metric: '估计最高结温', digits: '48.4', unit: '°C', summary: '沿板面截线查看模型温升。', domain: [24, 52], x: [0, 10, 20, 30], y: [52, 38, 24], xUnit: '板面位置（mm）', points: [26,26,27,29,31,34,36,43,46,48,48.4,47.5,46,44,42,40,37,35,33,32,31,30,29.5,29,28,27.8,27.5,27,26.5,26.2,26,26] },
  { key: 'drop', name: '压降', icon: Lightning, metric: '最大压降', digits: '42.6', unit: 'mV', summary: '观察供电路径上的电压损失。', domain: [0, 48], x: [0, 10, 20, 30], y: [48, 24, 0], xUnit: '路径位置（mm）', points: [0,1,2,3,5,6,7,8,10,12,17,18,19,20,21,22,23,24,26,27,29,30,31,32,33,34,36,36.5,38,39,40,42.6] },
];
const swatches = [['画布','canvas'],['表面','surface'],['正文','ink'],['次级文字','muted'],['主色','accent'],['正向反馈','ok']];
const icons = [[WaveSine, '波形'], [Cpu, '器件'], [Circuitry, '电路'], [Thermometer, '温度'], [Lightning, '电源'], [SlidersHorizontal, '设置']];

function readTheme() {
  try { const saved = localStorage.getItem('easysim-showcase-theme'); if (saved === 'light' || saved === 'dark') return saved; } catch { /* Storage can be unavailable. */ }
  return null;
}

function ModeTabs({ value, onChange }) {
  return <fieldset className="sc-segment"><legend className="sc-sr">界面版本</legend>
    {[['before','优化前'],['after','优化后']].map(([id, text]) => <label key={id}><input type="radio" name="design-mode" value={id} checked={value === id} onChange={() => onChange(id)} /><span>{text}</span></label>)}
  </fieldset>;
}

function Waveform({ scene, guides, before }) {
  const [min,max] = scene.domain;
  const points = scene.points.map((v,i) => `${(52 + i * (608 / (scene.points.length - 1))).toFixed(1)},${(22 + 132 * (1 - (v-min)/(max-min))).toFixed(1)}`).join(' ');
  return <div className="sc-plot" role="img" aria-label={`${scene.name}示例曲线，${scene.metric} ${scene.digits} ${scene.unit}，非实测`}>
    <svg className="sc-wave" viewBox="0 0 690 188" aria-hidden="true">
      <defs><linearGradient id="sc-fill" x1="0" y1="0" x2="0%" y2="100%" gradientUnits="objectBoundingBox"><stop stopColor="currentColor" stopOpacity=".24"/><stop offset="1" stopColor="currentColor" stopOpacity=".02"/></linearGradient></defs>
      {guides && <g className="sc-gridlines">
        {[22,88,154].map(y => <path key={y} d={`M52 ${y}H660`} />)}
        {scene.x.map((x,i) => <path key={x} d={`M${52+i*608/3} 22V154`} />)}
      </g>}
      {!before && <polygon points={`52,154 ${points} 660,154`} fill="url(#sc-fill)"/>}
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={before ? '1.5' : '2.5'} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
      <g className="sc-ticks">
        {scene.y.map((label,i) => <text key={label} x="45" y={26+i*66} textAnchor="end">{label}</text>)}
        {scene.x.map((label,i) => <text className="sc-tick-x" key={label} x={52+i*608/3} y="178" textAnchor="middle">{label}</text>)}
      </g>
    </svg>
    <div className="sc-compact-ticks" aria-hidden="true">{scene.x.map(label => <span key={label}>{label}</span>)}</div>
    <div className="sc-axis">{scene.xUnit}</div>
  </div>;
}

function Showcase() {
  const [chosenTheme, setTheme] = useState(readTheme);
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const theme = chosenTheme ?? (systemDark ? 'dark' : 'light');
  const [mode, setMode] = useState('after');
  const [sceneIndex, setSceneIndex] = useState(0);
  const scene = scenes[sceneIndex];
  const [guides, setGuides] = useState(true);
  const [name, setName] = useState('Buck 5V / 3A');
  const [target, setTarget] = useState('50');
  const [preset, setPreset] = useState('buck');
  const [run, setRun] = useState(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [dialogMode, setDialogMode] = useState(null);
  const [pickedIcon, setPickedIcon] = useState('波形');
  const [pickedToken, setPickedToken] = useState('accent');
  const dialog = useRef(null);
  const menu = useRef(null);
  const menuSummary = useRef(null);
  const targetField = useRef(null);
  const previousDialogFocus = useRef(null);
  const before = mode === 'before';

  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)');
    const update = event => setSystemDark(event.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.scTheme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#101114' : '#f5f5f7';
  }, [theme]);
  useEffect(() => {
    const closeOutside = event => { if (menu.current?.open && !menu.current.contains(event.target)) menu.current.open = false; };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => { document.removeEventListener('pointerdown',closeOutside); document.removeEventListener('focusin',closeOutside); };
  }, []);

  function changeTheme(next) {
    setTheme(next);
    try { if (next) localStorage.setItem('easysim-showcase-theme', next); else localStorage.removeItem('easysim-showcase-theme'); } catch { /* Theme still applies to the session. */ }
  }
  function openDialog(trigger, kind) {
    previousDialogFocus.current = trigger;
    flushSync(() => setDialogMode(kind));
    dialog.current.showModal();
    dialog.current.querySelector('button')?.focus();
  }
  function closeDialog() {
    dialog.current.close();
    setDialogMode(null);
    previousDialogFocus.current?.focus();
  }
  function requestRun(event) {
    event.preventDefault();
    const threshold = Number(target);
    if (!target.trim() || !Number.isFinite(threshold) || threshold <= 0 || threshold > 500) {
      setError('请输入大于 0 且不超过 500 mV 的目标。'); targetField.current?.focus(); return;
    }
    setError('');
    openDialog(event.nativeEvent.submitter ?? document.activeElement, 'run');
  }
  function applyDemo() {
    const threshold = Number(target);
    const reading = preset === 'buck' ? 119 : 84;
    setRun({ name: name.trim() || '未命名试验', reading, threshold, pass: reading <= threshold });
    setError(''); setStatus(''); closeDialog();
  }
  function loadPreset(next) {
    setPreset(next); setName(next === 'buck' ? 'Buck 5V / 3A' : 'Buck 3.3V / 2A');
    setTarget(next === 'buck' ? '50' : '100'); setError(''); setRun(null);
    menu.current.open = false; menuSummary.current.focus();
    setStatus('已载入预设。可以修改目标，再运行示例。');
  }
  function resetDemo() {
    setName('Buck 5V / 3A'); setPreset('buck'); setTarget('50'); setGuides(true); setSceneIndex(0); setRun(null); setError(''); setStatus('已恢复默认试验。');
  }
  const renderedToken = theme === 'dark' ? darkColors[pickedToken] : lightColors[pickedToken];

  return <>
    <a className="sc-skip" href="#sc-main">跳至主要内容</a>
    <header className="sc-header"><nav className="sc-nav sc-wrap" aria-label="页面导航">
      <a href="#sc-main" className="sc-brand"><span className="sc-mark"><Circuitry size="1.2em" weight="bold" aria-hidden="true"/></span><span>EasySim <small>智仿</small></span></a>
      <div className="sc-navlinks"><a href="#compare">设计对比</a><a href="#components">组件</a><a href="#system">设计系统</a></div>
      <div className="sc-nav-actions"><button type="button" className="sc-icon-btn" onClick={() => changeTheme(theme === 'light' ? 'dark' : 'light')} aria-label={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}>{theme === 'light' ? <Moon size="1.15em" aria-hidden="true"/> : <Sun size="1.15em" aria-hidden="true"/>}</button><a className="sc-icon-btn" href={GITHUB} aria-label="EasySim GitHub 仓库"><GithubLogo size="1.25em" weight="fill" aria-hidden="true"/></a></div>
    </nav></header>
    <main id="sc-main" tabIndex={-1}>
      <section className="sc-hero">
        <div className="sc-wrap sc-hero-inner">
          <p className="sc-kicker"><span aria-hidden="true" /> EasySim UI Showcase</p>
          <h1>打样前，<br className="sc-mobile-break"/>先看清楚。</h1>
          <p className="sc-lede">找到最值得先查的地方，看清改动带来的收益。<br className="sc-wide-only"/>在这个交互展台，亲手体验 EasySim 的设计。</p>
          <div className="sc-hero-actions"><a href="#compare" className="sc-button sc-primary">体验观察台 <ArrowDown size="1em" aria-hidden="true"/></a><a href={GITHUB} className="sc-button sc-secondary">查看源码 <ArrowUpRight size="1em" aria-hidden="true"/></a></div>
        </div>
      </section>
      <section id="compare" aria-labelledby="compare-title" className="sc-wrap sc-compare">
        <div className="sc-section-head sc-work-head"><div><p className="sc-kicker">01 / 交互观察台</p><h2 id="compare-title">同一组数据，两种界面。</h2></div><ModeTabs value={mode} onChange={setMode}/></div>
        <p className="sc-diff-note">{before ? '优化前演绎：紧凑工具栏与平铺读数，信息同屏但重点不突出。' : '优化后演绎：读数、趋势与切换分层组织。切换版本时，所选卡片和设置都会保留。'}</p>
        <div className={`sc-workbench ${before ? 'is-before' : ''}`}>
          <div className="sc-work-toolbar"><span><Circuitry size="1.2em" aria-hidden="true"/> 电源观察台</span><span className="sc-sample"><i aria-hidden="true" />演示数据</span></div>
          <div className="sc-work-body">
            <div className="sc-chart-area">
              <div className="sc-reading" aria-live="polite"><span className="sc-metric">{scene.metric}</span><strong>{scene.digits} <small>{scene.unit}</small></strong><span className="sc-reading-desc">{scene.summary}</span></div>
              <Waveform key={scene.key} scene={scene} guides={guides} before={before}/>
            </div>
            <div className="sc-scene-list" aria-label="选择观察卡片" role="group">
              {scenes.map(({ key, name: label, icon: Icon, metric },i) => <button type="button" key={key} aria-pressed={sceneIndex===i} className="sc-scene" onClick={()=>setSceneIndex(i)}><span className="sc-scene-icon"><Icon size="1.25em" aria-hidden="true"/></span><span className="sc-scene-label"><strong>{label}</strong><small>{metric}</small></span>{sceneIndex===i ? <Check className="sc-scene-check" size="1em" weight="bold" aria-hidden="true"/> : <ArrowRight className="sc-scene-arrow" size="1em" aria-hidden="true"/>}</button>)}
            </div>
          </div>
          <div className="sc-work-footer"><span>内置 Buck 示例的界面演示</span><label className="sc-toggle"><input type="checkbox" role="switch" checked={guides} onChange={e=>setGuides(e.target.checked)} /><span className="sc-switch" aria-hidden="true"/>波形网格</label></div>
        </div>
        <p className="sc-caption">图形与数值是交互示例，不进行 SPICE 求解，也不代表实板测量。</p>
      </section>
      <section id="components" className="sc-wrap sc-section" aria-labelledby="components-title">
        <div className="sc-section-head"><div><p className="sc-kicker">02 / 交互组件</p><h2 id="components-title">从一个输入，到一个结果。</h2></div><p>先选工况，再设定目标。表单、菜单、弹窗和结果反馈串成一次可完成的操作。</p></div>
        <div className="sc-lab">
          <form className="sc-panel sc-controls" onSubmit={requestRun} noValidate>
            <div className="sc-panel-head"><div><h3>设定试验</h3><p>调整参数，预览阈值判断。</p></div>
              <details className="sc-menu" ref={menu} onKeyDown={e=>{if (e.key==='Escape' && menu.current.open) { e.preventDefault(); menu.current.open=false; menuSummary.current.focus(); }}}>
                <summary className="sc-button sc-secondary" ref={menuSummary}><SlidersHorizontal size="1em" aria-hidden="true"/>预设</summary>
                <div className="sc-menu-items" role="group" aria-label="试验预设"><button type="button" onClick={()=>loadPreset('buck')}>Buck 5V / 3A {preset==='buck' && <Check size="1em" aria-hidden="true"/>}</button><button type="button" onClick={()=>loadPreset('low')}>Buck 3.3V / 2A {preset==='low' && <Check size="1em" aria-hidden="true"/>}</button></div>
              </details>
            </div>
            <div className="sc-fields"><label htmlFor="trial-name">试验名称</label><input id="trial-name" type="text" maxLength={45} value={name} onChange={e=>setName(e.target.value)}/></div>
            <div className="sc-fields"><label htmlFor="trial-target">最大允许跌落（mV）</label><input id="trial-target" ref={targetField} type="number" max="500" step="any" inputMode="decimal" value={target} onChange={e=>{setTarget(e.target.value); setError('');}} aria-invalid={Boolean(error)} aria-describedby={error ? 'sc-error' : 'sc-hint'}/><small id="sc-hint">输入大于 0 且不超过 500 的数值。</small>{error && <span className="sc-error" id="sc-error" role="alert">{error}</span>}</div>
            <div className="sc-inline"><button type="submit" className="sc-button sc-primary">运行示例 <ArrowRight aria-hidden="true" size="1em"/></button><button type="button" className="sc-button sc-secondary" onClick={resetDemo}>重置</button></div>
          </form>
          <div className="sc-panel sc-result">
            <div className="sc-panel-head"><div><h3>试验结果</h3><p>示例读数与输入目标对比。</p></div><span className="sc-result-icon">{run?.pass ? <Check aria-hidden="true" size="1.35em"/> : <WaveSine aria-hidden="true" size="1.35em"/>}</span></div>
            <div className="sc-result-state" role="status">{run ? <><span className={`sc-result-status ${run.pass ? 'is-met' : ''}`}>{run.pass ? '达到示例阈值' : '未达到示例阈值'}</span><strong>{run.reading} <small>mV</small></strong><p>{run.name}，设定上限 {run.threshold} mV。</p></> : <><span>尚未运行</span><p>{status || '选择参数并运行示例，结果会显示在这里。'}</p></>}</div>
            <button className="sc-button sc-secondary" type="button" onClick={e=>openDialog(e.currentTarget, 'info')}>了解演示数据</button>
          </div>
        </div>
      </section>
      <section id="system" className="sc-wrap sc-section" aria-labelledby="system-title">
        <div className="sc-section-head"><div><p className="sc-kicker">03 / 设计系统</p><h2 id="system-title">细节服务于判断。</h2></div><p>语义颜色、可缩放的文字和一致的图标，让状态清楚，操作容易找到。</p></div>
        <div className="sc-system">
          <div className="sc-panel sc-type"><h3>字体排版</h3><div><span className="sc-type-display">看清重点</span><small>Display / 大标题</small></div><div><span className="sc-type-heading">先查反馈网络</span><small>Heading / 小标题</small></div><div><span>先核对工况，再判断读数。</span><small>Body / 正文</small></div><div><span className="sc-mono">4.994 V</span><small>Data / 等宽数值</small></div></div>
          <div className="sc-panel sc-palette"><h3>颜色系统</h3><div className="sc-swatches" role="group" aria-label="选取颜色标记">{swatches.map(([label,id])=><button type="button" key={id} aria-label={label} aria-pressed={pickedToken===id} onClick={()=>setPickedToken(id)}><i style={{background:`var(--sc-${id})`}} aria-hidden="true"/><span>{label}</span>{pickedToken===id && <Check size=".9em" aria-hidden="true"/>}</button>)}</div><p className="sc-token" aria-live="polite">{swatches.find(([,id])=>id===pickedToken)[0]} <code>{renderedToken}</code></p></div>
          <div className="sc-panel sc-icons"><h3>图标与外观</h3><div className="sc-icon-grid" role="group" aria-label="图标选择">{icons.map(([Icon,label])=><button className="sc-icon-btn" type="button" key={label} aria-label={label} aria-pressed={pickedIcon===label} onClick={()=>setPickedIcon(label)}><Icon size="1.25em" aria-hidden="true"/></button>)}</div><p className="sc-token" aria-live="polite">已选图标：{pickedIcon}</p><label className="sc-appearance">外观模式<select value={chosenTheme ?? 'system'} onChange={e=>changeTheme(e.target.value==='system' ? null : e.target.value)}><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></label></div>
        </div>
      </section>
    </main>
    <footer className="sc-footer"><div className="sc-wrap"><span><strong>EasySim 智仿</strong> <span>界面体验展台</span></span><a href={GITHUB}>GitHub <ArrowUpRight size="1em" aria-hidden="true"/></a><a href="#sc-main">返回顶部 <ArrowLeft className="sc-up" size="1em" aria-hidden="true"/></a></div></footer>
    <dialog className="sc-dialog" ref={dialog} aria-labelledby="sc-dialog-title" aria-describedby="sc-dialog-note" onCancel={e=>{ e.preventDefault(); closeDialog(); }}>
      <div className="sc-dialog-content">
        <span className="sc-result-icon"><Cpu size="1.45em" aria-hidden="true"/></span>
        <h2 id="sc-dialog-title">{dialogMode === 'run' ? '运行界面示例' : '关于演示数据'}</h2><p id="sc-dialog-note">此展台使用内置读数，仅展示软件如何比较读数与阈值。不发送数据，不运行仿真，也不修改工程文件。</p>
        <div className="sc-inline"><button type="button" className="sc-button sc-secondary" onClick={closeDialog}>关闭</button>{dialogMode === 'run' && <button type="button" className="sc-button sc-primary" onClick={applyDemo}>确认运行</button>}</div>
      </div>
    </dialog>
  </>;
}

const lightColors = { canvas:'#F5F5F7', surface:'#FFFFFF', ink:'#1B1D23', muted:'#535A68', accent:'#005DC1', ok:'#176542' };
const darkColors = { canvas:'#101114', surface:'#1B1D22', ink:'#F3F4F7', muted:'#B3B9C6', accent:'#82B9FF', ok:'#7DD7AB' };

createRoot(document.getElementById('showcase-root')).render(<Showcase/>);
