#!/usr/bin/env node
/**
 * EasySim Backend API Server & JLC-API-KEY Intelligent Simulation Gateway
 * - Persistent warm Python NumPy/SciPy multi-physics RPC daemon (<45ms per solve)
 * - Native JLCEDA Pro (.epro2 / .zip / .eprj3 / .esch2 / .epcb2 / .cir) upload & local workspace discovery
 * - SSE Streaming AI Copilot wired to https://claude.jlcops.com/openai/v1/chat/completions via JLC-API-KEY
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const DEFAULT_GATEWAY_URL = 'https://claude.jlcops.com/openai/v1/chat/completions';
const PORT = Number(process.env.EASYSIM_API_PORT || 8786);
const OFFLINE = process.env.EASYSIM_OFFLINE === '1';
const IS_PROD = process.argv.includes('--prod') || process.env.NODE_ENV === 'production';

// ---------------------------------------------------------------------------
// 1. Resilient JLC-API-KEY Resolution (Process Env -> Windows User/Machine Env)
// ---------------------------------------------------------------------------
function resolveJlcApiKey() {
  if (OFFLINE) return { key: '', source: 'offline' };
  if (process.env['JLC-API-KEY']) {
    return { key: process.env['JLC-API-KEY'].trim(), source: 'process.env[JLC-API-KEY]' };
  }
  if (process.env.JLC_API_KEY) {
    return { key: process.env.JLC_API_KEY.trim(), source: 'process.env[JLC_API_KEY]' };
  }
  if (process.platform === 'win32') {
    const regTargets = [
      { keyPath: 'HKCU\\Environment', label: 'Windows User Env (HKCU)' },
      {
        keyPath: 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
        label: 'Windows Machine Env (HKLM)',
      },
    ];
    for (const target of regTargets) {
      try {
        const out = execFileSync('reg.exe', ['query', target.keyPath, '/v', 'JLC-API-KEY'], {
          encoding: 'utf8',
          timeout: 3000,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        const match = out.match(/JLC-API-KEY\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i);
        if (match && match[1]?.trim()) {
          return { key: match[1].trim(), source: target.label };
        }
      } catch {
        // Ignore if value not in this hive
      }
    }
  }
  return { key: '', source: 'missing' };
}

const gatewayState = {
  endpoint: process.env.JLC_API_URL || DEFAULT_GATEWAY_URL,
  ...resolveJlcApiKey(),
  models: [
    'deepseek-v4.1-flash',
    'minimax-m3.1-flash',
    'claude-sonnet-5-5',
    'claude-opus-5-5',
    'claude-sonnet-5',
    'claude-opus-5',
    'claude-opus-4-8',
  ],
  lastVerifiedModel: '',
};

const bridgeState = {
  clients: new Set(),
  lastEvent: null,
  history: [],
};

function broadcastBridgeEvent(evt) {
  const rec = {
    id: `br-${Date.now()}`,
    ts: new Date().toISOString(),
    source: evt.source || 'jlceda-pro',
    eventType: evt.eventType || 'sync',
    payload: evt.payload || {},
    summary: evt.summary || '已收到实时桥接同步事件',
  };
  bridgeState.lastEvent = rec;
  bridgeState.history = [rec, ...bridgeState.history.slice(0, 14)];
  const msg = `data: ${JSON.stringify(rec)}\n\n`;
  for (const res of bridgeState.clients) {
    try {
      res.write(msg);
    } catch {
      bridgeState.clients.delete(res);
    }
  }
  return rec;
}

async function refreshGatewayModels() {
  if (!gatewayState.key) return gatewayState.models;
  try {
    const modelsUrl = gatewayState.endpoint.replace(/\/chat\/completions\/?$/, '/models');
    const resp = await fetch(modelsUrl, {
      headers: { Authorization: `Bearer ${gatewayState.key}` },
      signal: AbortSignal.timeout(6000),
    });
    if (resp.ok) {
      const data = await resp.json();
      if (Array.isArray(data?.data) && data.data.length > 0) {
        gatewayState.models = data.data.map((m) => m.id).filter(Boolean);
      }
    }
  } catch {
    // Keep default model list
  }
  return gatewayState.models;
}

// ---------------------------------------------------------------------------
// 2. Persistent Warm Python Physics Engine Daemon
// ---------------------------------------------------------------------------
class PythonPhysicsDaemon {
  constructor() {
    this.proc = null;
    this.seq = 1;
    this.pending = new Map();
    this.readyPromise = null;
    this.start();
  }

  start() {
    const cliPath = path.join(ROOT_DIR, 'engine', 'cli.py');
    const pyCmd = process.env.PYTHON_BIN || 'python';
    this.proc = spawn(pyCmd, [cliPath, '--daemon'], {
      cwd: ROOT_DIR,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const rl = readline.createInterface({ input: this.proc.stdout });
    let resolvedReady;
    this.readyPromise = new Promise((resolve) => {
      resolvedReady = resolve;
    });

    rl.on('line', (line) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line);
        if (msg.ready) {
          resolvedReady(true);
          return;
        }
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.ok) entry.resolve(msg.data);
          else entry.reject(new Error(msg.error || 'Python engine error'));
        }
      } catch (err) {
        console.error('[EasySim] Failed to parse daemon JSON:', err.message);
      }
    });

    this.proc.stderr.on('data', (chunk) => {
      const s = chunk.toString().trim();
      if (s && !s.includes('LinAlgWarning')) {
        console.warn('[EasySim Engine]', s);
      }
    });

    this.proc.on('exit', () => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error('Physics daemon restarted'));
      }
      this.pending.clear();
      setTimeout(() => this.start(), 500);
    });
  }

  async call(payload) {
    await this.readyPromise;
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('Simulation request timed out after 30s'));
        }
      }, 30000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.proc.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
    });
  }
}

const physics = new PythonPhysicsDaemon();
const projectStore = new Map();

async function bootstrapProjects() {
  const { projects } = await physics.call({ action: 'presets' });
  for (const p of projects) {
    projectStore.set(p.id, p);
  }
}

function discoverLocalJlcFiles() {
  const results = [];
  const samplesDir = path.join(ROOT_DIR, 'samples');
  if (fs.existsSync(samplesDir)) {
    for (const f of fs.readdirSync(samplesDir)) {
      if (/\.(epro2|eprj3|esch2|epcb2|cir)$/i.test(f)) {
        results.push({ name: f, path: path.join(samplesDir, f), tag: 'EasySim 示例包' });
      }
    }
  }
  if (OFFLINE) return results;
  // Shallow scan of sibling scratch folders for .epro2 / .eprj3 convenience
  const scratchRoot = path.resolve(ROOT_DIR, '..');
  try {
    for (const dirEntry of fs.readdirSync(scratchRoot, { withFileTypes: true })) {
      if (!dirEntry.isDirectory() || dirEntry.name === 'EasySim' || dirEntry.name.startsWith('.')) continue;
      const subDir = path.join(scratchRoot, dirEntry.name);
      for (const f of fs.readdirSync(subDir)) {
        if (/\.(epro2|eprj3)$/i.test(f)) {
          results.push({ name: f, path: path.join(subDir, f), tag: dirEntry.name });
        }
      }
    }
    const cirqData = path.join(scratchRoot, 'EasyCirq', 'app', 'data', 'eprj3');
    if (fs.existsSync(cirqData)) {
      for (const d of fs.readdirSync(cirqData, { withFileTypes: true }).slice(0, 8)) {
        if (!d.isDirectory()) continue;
        const pDir = path.join(cirqData, d.name);
        for (const f of fs.readdirSync(pDir)) {
          if (f.endsWith('.eprj3')) {
            results.push({ name: `${d.name}/${f}`, path: path.join(pDir, f), tag: 'EasyCirq 工程' });
          }
        }
      }
    }
  } catch {
    // Ignore permission or missing sibling errors
  }
  return results.slice(0, 16);
}

// ---------------------------------------------------------------------------
// 3. JLC AI Simulation Copilot System Prompt & Smart Failover Streamer
// ---------------------------------------------------------------------------
function compactContextForPrompt(ctx) {
  if (!ctx) return '当前暂无工程上下文';
  const compact = {
    project: `${ctx.projectName || ''} (${ctx.subtitle || ''})`,
    pcb: ctx.pcbSummary,
    spiceNetlist: ctx.spiceNetlist,
    dcNodes: ctx.dcOperatingPoint?.nodes,
    totalPowerW: ctx.dcOperatingPoint?.totalPowerW,
    maxJunctionC: ctx.pcbThermal?.maxJunctionC,
    hotspots: (ctx.pcbThermal?.topHotspots || []).slice(0, 3).map((h) => `${h.des}:${h.tJunctionC}C(${h.powerW}W)`),
    maxDropMv: ctx.pcbPdn?.maxDropMv,
    si: ctx.signalIntegrity
      ? {
          zActual: ctx.signalIntegrity.zActualOhm,
          zTarget: ctx.signalIntegrity.zTargetOhm,
          recWidthMm: ctx.signalIntegrity.recommendedWidthMm,
          eyeHeightPct: ctx.signalIntegrity.eyeHeightPct,
        }
      : null,
    siConfig: ctx.siConfig,
  };
  return JSON.stringify(compact, null, 2);
}

function buildCopilotSystemPrompt(context) {
  const ctxSummary = compactContextForPrompt(context);
  const findings = Array.isArray(context?.consistencyFindings) ? context.consistencyFindings : [];
  const conf = context?.confidence || null;

  let consistencySection = '';
  if (findings.length > 0) {
    const rows = findings.map((f) => `- [${f.severity}] ${f.message} (${f.evidence || ''})`).join('\n');
    consistencySection = `\n\n【自动检测到的仿真自洽性问题（请优先正面回应并说明可信度限制）】：\n${rows}\n在给出任何设计结论前，必须先逐条回应上述自洽性告警，明确指出其影响，不要忽略矛盾数据。`;
  }

  let confidenceSection = '';
  if (conf) {
    const itemRows = (conf.items || [])
      .map((it) => `- ${it.domain}: 等级 ${it.level} | 误差范围 ${it.errorBand}${it.estimatedInputs?.length ? ` | 估算输入: ${it.estimatedInputs.join(', ')}` : ''}`)
      .join('\n');
    confidenceSection = `\n\n【仿真可信度评级】：总评 ${conf.overallLevel} (${conf.score}/100)\n${itemRows}\n请务必引用上述误差范围，严禁将查表估算值当成芯片实测值或 3D 精确求解结果。`;
  }

  return `你是 EasySim 智仿 — 嘉立创 (JLC / EasyEDA Pro) 电路板与原理图仿真工作台的首席硬件专家。
请直接给出简明扼要的工程诊断（控制在 220 字以内，思考务必极速简短，不要冗长铺垫），引用下方实测节点电压、功耗、结温、压降或阻抗数据，并给出立创商城真实 C 编号选型参考（如同步降压 TPS54302 C209803、低压差稳压 ME6211C33M5G C82942、AMS1117-3.3 C6186、OPA333 C80402、USBLC6-2SC6 C7519）。
禁止输出间隔号字符（不要使用 middle dot 符号，请用连字符 - 或破折号 —）。

当用户要求排雷、优化发热/纹波/过冲/阻抗或生成新电路时，必须在末尾输出一个合法 JSON 代码块 \`\`\`easysim-action ... \`\`\` 供工作台一键写入重算。编写 \`spiceNetlist\` 时必须严格遵循以下 EasySim 内置宏引脚顺序（不可颠倒引脚）：
- 同步降压: \`X_U1 <vin> <sw> 0 <fb> <vin> BUCK_CTRL VREF=0.80 FREQ=400k DUTY=0.28\`（外配 \`L1 <sw> <vout> 4.7u\` 及反馈分压 \`R1 <vout> <fb>\`、\`R2 <fb> 0\` 使 \`Vout = 0.8*(1+R1/R2)\`）
- 线性稳压: \`X_U1 <vin> 0 <vout> LDO VREG=3.30 VDO=1.10\`
- 运算放大器: \`X_U1 <inp> <inn> <vcc> <vee> <out> OPAMP GAIN=100k GBW=1Meg\`
- 555定时器: \`X_U1 0 <trig> <out> <rst> <ctrl> <thres> <disch> <vcc> NE555\`

\`\`\`easysim-action
{
  "title": "例如：将供电切换为 5V VBUS 并增加 2oz 厚铜散热",
  "summary": "预计 U1 稳态结温从 172.9°C 降至 46°C，彻底消除热关断风险",
  "spiceNetlist": "修改后的完整 SPICE 网表（包含所有元件行与 .TRAN / .AC 指令；若不改网表则省略此键）",
  "siConfig": { "stackupId": "JLC04161H-3313", "mode": "DIFF_MICROSTRIP", "traceWidthMm": 0.145, "traceGapMm": 0.15, "traceLenMm": 45, "dataRateMbps": 480, "cParasiticPf": 0.5, "targetZOhm": 90 },
  "pcbEnv": { "ambientC": 25, "convectionH": 15, "copperOz": 2.0 }
}
\`\`\`
（仅填写需要变更的键 \`spiceNetlist\` / \`siConfig\` / \`pcbEnv\`。）${confidenceSection}${consistencySection}

【当前工程实测遥测】：
${ctxSummary}`;
}

function buildCandidateModels(requestedModel) {
  const reliablePool = ['deepseek-v4.1-flash', 'minimax-m3.1-flash', 'claude-sonnet-5-5', 'claude-opus-5-5'];
  if (!requestedModel || requestedModel === 'auto') {
    if (gatewayState.lastVerifiedModel) {
      return [gatewayState.lastVerifiedModel, ...reliablePool.filter((m) => m !== gatewayState.lastVerifiedModel)];
    }
    return ['deepseek-v4.1-flash', 'minimax-m3.1-flash', 'claude-sonnet-5-5'];
  }
  return [requestedModel, ...reliablePool.filter((m) => m !== requestedModel)];
}

async function requestActionRepairFromGateway(badAction, issues) {
  if (!gatewayState.key) return null;
  const repairPrompt = `你生成的 EasySim SPICE 网表未通过本地物理引擎预演校验，错误原因：
${issues.join('\n')}

请立即修正该 JSON 中的 spiceNetlist，严格遵守内置宏引脚顺序：
- 同步降压: X_U1 <vin> <sw> 0 <fb> <vin> BUCK_CTRL VREF=0.80 FREQ=400k DUTY=0.28 （外配 L1 <sw> <vout> 4.7u，R1 <vout> <fb> 与 R2 <fb> 0 分压使 Vout=0.8*(1+R1/R2)）
- 线性稳压: X_U1 <vin> 0 <vout> LDO VREG=3.30 VDO=1.10
- 运算放大器: X_U1 <inp> <inn> <vcc> <vee> <out> OPAMP GAIN=100k GBW=1Meg
- 555定时器: X_U1 0 <trig> <out> <rst> <ctrl> <thres> <disch> <vcc> NE555

仅输出修正后的 \`\`\`easysim-action ... \`\`\` JSON 代码块。原始方案：
${JSON.stringify(badAction, null, 2)}`;

  try {
    const resp = await fetch(gatewayState.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${gatewayState.key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'deepseek-v4.1-flash',
        stream: true,
        temperature: 0.1,
        messages: [{ role: 'user', content: repairPrompt }],
      }),
      signal: AbortSignal.timeout(22000),
    });
    if (!resp.ok || !resp.body) return null;

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let acc = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const rawLine of lines) {
        const ln = rawLine.trim();
        if (!ln.startsWith('data:') || ln.includes('[DONE]')) continue;
        try {
          const d = JSON.parse(ln.slice(5).trim())?.choices?.[0]?.delta;
          if (d?.content) acc += d.content;
        } catch {
          // Ignore partial chunks
        }
      }
    }
    const m = acc.match(/```(?:easysim-action|json)?\s*([\s\S]*?)```/i);
    if (!m) return null;
    return JSON.parse(m[1].trim());
  } catch {
    return null;
  }
}

async function requestFixProposalFromGateway(remainingFindings, regulatorsSummary) {
  if (!gatewayState.key) return null;
  const prompt = `你是硬件电源与时序纠偏助手。以下告警经过第一轮确定性规则后仍未解决：
${JSON.stringify(remainingFindings.slice(0, 6), null, 2)}

稳压器概况：
${JSON.stringify(regulatorsSummary.slice(0, 12), null, 2)}

请仅输出一个 JSON 代码块，给出可执行修改建议（仅允许两种类型 resistorValue / enableTiming）：
\`\`\`json
{
  "changes": [
    { "type": "resistorValue", "des": "R120", "to": "12.4k" },
    { "type": "enableTiming", "net": "EN_MEM_PWR", "ms": 9.0 }
  ]
}
\`\`\``;
  try {
    const resp = await fetch(gatewayState.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${gatewayState.key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'deepseek-v4.1-flash',
        stream: true,
        temperature: 0.1,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!resp.ok || !resp.body) return null;
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let acc = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const ln of lines) {
        const s = ln.trim();
        if (!s.startsWith('data:') || s === 'data: [DONE]') continue;
        try {
          const j = JSON.parse(s.slice(5).trim());
          const d = j.choices?.[0]?.delta?.content || j.choices?.[0]?.message?.content || '';
          if (d) acc += d;
        } catch {
          // ignore chunk parse error
        }
      }
    }
    const m = acc.match(/```(?:json)?\s*([\s\S]*?)```/i) || acc.match(/(\{[\s\S]*"changes"[\s\S]*\})/);
    if (!m) return null;
    const parsed = JSON.parse(m[1].trim());
    return Array.isArray(parsed?.changes) ? parsed.changes : null;
  } catch {
    return null;
  }
}

async function streamGatewayCompletion({ messages, requestedModel, allowFallback = true, res }) {
  if (!gatewayState.key) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '未检测到环境变量 JLC-API-KEY，请检查系统环境变量或在右上角网关设置中填入。' }));
    return;
  }

  const candidates = allowFallback ? buildCandidateModels(requestedModel) : [requestedModel];
  let lastErrText = '';

  for (let i = 0; i < candidates.length; i++) {
    const modelName = candidates[i];
    const ac = new AbortController();
    // 18s initial TTFB / connection timeout; cleared as soon as HTTP 200 stream opens!
    let watchdog = setTimeout(() => ac.abort(new Error('Upstream connect timeout')), 18000);
    const resetChunkWatchdog = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => ac.abort(new Error('Stream idle timeout')), 35000);
    };

    try {
      const upstream = await fetch(gatewayState.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewayState.key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modelName,
          stream: true,
          temperature: 0.2,
          messages,
        }),
        signal: ac.signal,
      });

      if (!upstream.ok || !upstream.body) {
        clearTimeout(watchdog);
        const errBody = await upstream.text();
        lastErrText = `[${modelName} HTTP ${upstream.status}] ${errBody.slice(0, 180)}`;
        continue;
      }

      resetChunkWatchdog();
      gatewayState.lastVerifiedModel = modelName;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });

      res.write(
        `data: ${JSON.stringify({
          type: 'meta',
          modelUsed: modelName,
          requestedModel: requestedModel || 'auto',
          fallback: i > 0 ? lastErrText : null,
        })}\n\n`
      );

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetChunkWatchdog();
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';

        for (const rawLine of lines) {
          const ln = rawLine.trim();
          if (!ln.startsWith('data:')) continue;
          const payloadStr = ln.slice(5).trim();
          if (payloadStr === '[DONE]') {
            continue;
          }
          try {
            const parsed = JSON.parse(payloadStr);
            const delta = parsed?.choices?.[0]?.delta || {};
            if (delta.reasoning_content) {
              res.write(`data: ${JSON.stringify({ type: 'reasoning', text: delta.reasoning_content })}\n\n`);
            }
            if (delta.content) {
              res.write(`data: ${JSON.stringify({ type: 'delta', text: delta.content })}\n\n`);
            }
          } catch {
            // Ignore partial keepalive frames
          }
        }
      }

      clearTimeout(watchdog);
      res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
      res.end();
      return;
    } catch (err) {
      clearTimeout(watchdog);
      lastErrText = `[${modelName}] ${err.message}`;
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ type: 'delta', text: `\n\n[流中断: ${err.message}]` })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
        res.end();
        return;
      }
    }
  }

  if (!res.headersSent) {
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: `网关调用失败: ${lastErrText}` }));
  }
}

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'run_dvt_corners',
      description: 'Execute -40C/25C/85C and +/-10% Vin DVT corners, transient load-step droop, and Monte Carlo yield on the live SPICE + thermal coupled engine.',
      parameters: {
        type: 'object',
        properties: {
          mcRuns: { type: 'integer', description: 'Monte Carlo runs (default 18)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_esd_test',
      description: 'Simulate IEC 61000-4-2 contact ESD surge clamping peak voltage and energy on the input port.',
      parameters: {
        type: 'object',
        properties: {
          levelKv: { type: 'number', description: 'ESD contact voltage in kV (default 8.0)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_loop_stability',
      description: 'Compute small-signal open-loop Frequency Response Analysis (FRA Bode) returning crossover Hz, phase margin deg, and gain margin dB.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_zero_violation_fix',
      description: 'Run 5-round autonomous multi-physics zero-violation repair (thermal Buck/vias/pour, PDN decoupling matrix, 4L stackup impedance, EMI Pi-filter, ESD TVS) and produce a ready-to-apply easysim-action.',
      parameters: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: 'Repair objective' },
        },
      },
    },
  },
];

async function executeAgentTool(name, rawArgs, verifyPayload) {
  let args = {};
  try {
    args = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : rawArgs || {};
  } catch {
    args = {};
  }
  const proj = verifyPayload?.project || {};
  const netlist = verifyPayload?.netlist || proj.spiceNetlist || '';
  const baseRpc = {
    project: proj,
    netlist,
    ambientC: verifyPayload?.ambientC ?? 25.0,
    convectionH: verifyPayload?.convectionH ?? 12.5,
    copperOz: verifyPayload?.copperOz ?? 1.0,
    siConfig: verifyPayload?.siConfig || proj.siConfig || {},
  };

  if (name === 'run_dvt_corners') {
    const dvt = await physics.call({ action: 'run_dvt', ...baseRpc, mcRuns: args.mcRuns || 18 });
    return {
      summary: `DVT verdict=${dvt.verdict}, worstTj=${Math.max(...(dvt.corners || []).map((c) => c.maxTjC))}C, droop=${dvt.loadStep?.droopMv}mV, yield=${dvt.monteCarloYield?.yieldPct}%`,
      data: { verdict: dvt.verdict, corners: dvt.corners, loadStep: dvt.loadStep, yield: dvt.monteCarloYield, rootCauses: dvt.rootCauses },
    };
  }
  if (name === 'run_esd_test') {
    const kv = Number(args.levelKv || 8.0);
    const esd = await physics.call({ action: 'esd_surge', project: proj, netlist, levelKv: kv, standard: 'IEC61000-4-2' });
    return {
      summary: `${kv}kV ESD clamp=${esd.vClampPeakV}V (${esd.status}), iPeak=${esd.iPeakA}A`,
      data: { vClampPeakV: esd.vClampPeakV, status: esd.status, hasTvsProtection: esd.hasTvsProtection, recommendation: esd.recommendation },
    };
  }
  if (name === 'run_loop_stability') {
    const fra = await physics.call({ action: 'loop_stability', project: proj, netlist });
    return {
      summary: `FRA fc=${(fra.crossoverHz / 1e3).toFixed(1)}kHz, PM=${fra.phaseMarginDeg}deg, GM=${fra.gainMarginDb}dB (${fra.status})`,
      data: { topology: fra.topology, crossoverHz: fra.crossoverHz, phaseMarginDeg: fra.phaseMarginDeg, gainMarginDb: fra.gainMarginDb, status: fra.status, recommendation: fra.recommendation },
    };
  }
  if (name === 'run_zero_violation_fix') {
    const fix = await physics.call({ action: 'autonomous_fix', ...baseRpc, goal: args.goal || '全物理场零违规自主清零' });
    return {
      summary: `清零结果: 余${(fix.remainingViolations || []).length}项告警, 结温${fix.afterSummary?.maxTjC}C, PDN=${fix.afterSummary?.pdnPeakZOhm}Ω, EMI=${fix.afterSummary?.emiMarginDb}dB, DVT=${fix.afterSummary?.dvtVerdict}`,
      data: { beforeSummary: fix.beforeSummary, afterSummary: fix.afterSummary, remainingViolations: fix.remainingViolations, finalAction: fix.finalAction },
    };
  }
  return { summary: `Unknown tool ${name}`, data: { error: `Unknown tool: ${name}` } };
}

async function runToolCallingChatWithFallback({ messages, requestedModel, allowFallback = true, verifyPayload, res }) {
  if (!gatewayState.key || !verifyPayload?.project) {
    await streamGatewayCompletion({ messages, requestedModel, allowFallback, res });
    return;
  }

  const candidates = allowFallback ? buildCandidateModels(requestedModel) : [requestedModel];
  const modelName = candidates[0] || 'deepseek-v4.1-flash';
  const workMsgs = [...messages];
  let sseOpened = false;
  let capturedZeroAction = null;

  const ensureSse = () => {
    if (sseOpened) return;
    sseOpened = true;
    gatewayState.lastVerifiedModel = modelName;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    res.write(
      `data: ${JSON.stringify({
        type: 'meta',
        modelUsed: modelName,
        requestedModel: requestedModel || 'auto',
        fallback: null,
      })}\n\n`
    );
  };

  try {
    for (let round = 0; round < 2; round++) {
      const resp = await fetch(gatewayState.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewayState.key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modelName,
          stream: false,
          temperature: 0.2,
          messages: workMsgs,
          tools: AGENT_TOOLS,
          tool_choice: 'auto',
        }),
        signal: AbortSignal.timeout(18000),
      });

      if (!resp.ok) {
        if (!sseOpened) {
          await streamGatewayCompletion({ messages, requestedModel, allowFallback, res });
          return;
        }
        break;
      }

      const json = await resp.json();
      const msg = json?.choices?.[0]?.message;
      const toolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];

      if (toolCalls.length === 0) {
        let finalText = String(msg?.content || '').trim();
        if (!sseOpened && !finalText) {
          await streamGatewayCompletion({ messages, requestedModel, allowFallback, res });
          return;
        }
        ensureSse();
        if (capturedZeroAction && !finalText.includes('```easysim-action')) {
          finalText += `\n\n\`\`\`easysim-action\n${JSON.stringify(capturedZeroAction, null, 2)}\n\`\`\``;
        }
        if (finalText) {
          res.write(`data: ${JSON.stringify({ type: 'delta', text: finalText })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
        res.end();
        return;
      }

      ensureSse();
      workMsgs.push({
        role: 'assistant',
        content: msg.content || '',
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        const fnName = tc?.function?.name || '';
        const fnArgs = tc?.function?.arguments || '{}';
        res.write(`data: ${JSON.stringify({ type: 'tool_call', name: fnName, args: fnArgs })}\n\n`);
        const exec = await executeAgentTool(fnName, fnArgs, verifyPayload);
        if (fnName === 'run_zero_violation_fix' && exec.data?.finalAction) {
          capturedZeroAction = exec.data.finalAction;
        }
        res.write(`data: ${JSON.stringify({ type: 'tool_result', name: fnName, summary: exec.summary })}\n\n`);
        workMsgs.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${Date.now()}`,
          content: JSON.stringify(exec.data),
        });
      }
    }

    // After executing 2 tool rounds, stream final grounded response with collected tool outputs
    const upstream = await fetch(gatewayState.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${gatewayState.key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelName,
        stream: true,
        temperature: 0.2,
        messages: workMsgs,
      }),
      signal: AbortSignal.timeout(25000),
    });

    ensureSse();
    if (upstream.ok && upstream.body) {
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const rawLine of lines) {
          const ln = rawLine.trim();
          if (!ln.startsWith('data:')) continue;
          const pStr = ln.slice(5).trim();
          if (pStr === '[DONE]') continue;
          try {
            const delta = JSON.parse(pStr)?.choices?.[0]?.delta || {};
            if (delta.content) res.write(`data: ${JSON.stringify({ type: 'delta', text: delta.content })}\n\n`);
          } catch {
            // ignore keepalive chunks
          }
        }
      }
    }
    if (capturedZeroAction) {
      res.write(`data: ${JSON.stringify({ type: 'delta', text: `\n\n\`\`\`easysim-action\n${JSON.stringify(capturedZeroAction, null, 2)}\n\`\`\`` })}\n\n`);
    }
    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
    res.end();
  } catch (err) {
    if (!sseOpened) {
      await streamGatewayCompletion({ messages, requestedModel, allowFallback, res });
      return;
    }
    res.write(`data: ${JSON.stringify({ type: 'delta', text: `\n\n[工具协同流中断: ${err.message}]` })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
    res.end();
  }
}

// ---------------------------------------------------------------------------
// 4. HTTP Request Helpers & Routes
// ---------------------------------------------------------------------------
function sendJson(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-Filename',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  });
  res.end(JSON.stringify(obj));
}

function readBodyBuffer(req, maxBytes = 60 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('Payload exceeds 60MB limit'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBodyBuffer(req);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    sendJson(res, 200, { ok: true });
    return;
  }

  const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = urlObj.pathname;

  try {
    if (pathname === '/api/health' && req.method === 'GET') {
      const doc = await physics.call({ action: 'doctor' });
      sendJson(res, 200, {
        ok: true,
        engine: doc,
        ngspice: doc.ngspice || { available: false },
        gateway: {
          configured: Boolean(gatewayState.key),
          keyLength: gatewayState.key.length,
          keyPreview: gatewayState.key ? `${gatewayState.key.slice(0, 6)}...${gatewayState.key.slice(-4)}` : '未配置',
          source: gatewayState.source,
          endpoint: gatewayState.endpoint,
          models: gatewayState.models,
          lastVerifiedModel: gatewayState.lastVerifiedModel || null,
        },
      });
      return;
    }

    if (pathname === '/api/gateway/config' && req.method === 'POST') {
      if (OFFLINE) return sendJson(res, 503, { error: 'AI gateway disabled in offline mode' });
      const body = await readJsonBody(req);
      if (typeof body.endpoint === 'string' && body.endpoint.trim()) {
        gatewayState.endpoint = body.endpoint.trim();
      }
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
        gatewayState.key = body.apiKey.trim();
        gatewayState.source = 'UI Session Override';
      }
      await refreshGatewayModels();
      sendJson(res, 200, {
        ok: true,
        configured: Boolean(gatewayState.key),
        source: gatewayState.source,
        endpoint: gatewayState.endpoint,
        models: gatewayState.models,
      });
      return;
    }

    if (pathname === '/api/projects' && req.method === 'GET') {
      const list = Array.from(projectStore.values()).map((p) => ({
        id: p.id,
        name: p.name,
        subtitle: p.subtitle,
        category: p.category,
        sourceType: p.sourceType,
        bomCount: p.bom?.length || 0,
        layerCount: p.pcb?.layerCount || 2,
      }));
      sendJson(res, 200, { projects: list, localCandidates: discoverLocalJlcFiles() });
      return;
    }

    if (pathname.startsWith('/api/projects/') && req.method === 'GET') {
      const pid = decodeURIComponent(pathname.slice('/api/projects/'.length));
      const proj = projectStore.get(pid);
      if (!proj) {
        sendJson(res, 404, { error: `Project not found: ${pid}` });
        return;
      }
      sendJson(res, 200, { project: proj });
      return;
    }

    if (pathname === '/api/import/path' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (!body.path) {
        sendJson(res, 400, { error: 'Missing path parameter' });
        return;
      }
      const { project } = await physics.call({ action: 'ingest', path: body.path });
      projectStore.set(project.id, project);
      sendJson(res, 200, { project });
      return;
    }

    if (pathname === '/api/import/upload' && req.method === 'POST') {
      const rawName = decodeURIComponent(req.headers['x-filename'] || 'uploaded.epro2');
      const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_');
      const savePath = path.join(UPLOADS_DIR, `${Date.now()}_${safeName}`);
      const buf = await readBodyBuffer(req);
      fs.writeFileSync(savePath, buf);
      const { project } = await physics.call({ action: 'ingest', path: savePath });
      projectStore.set(project.id, project);
      sendJson(res, 200, { project });
      return;
    }

    if (pathname === '/api/simulate/full' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project payload or valid projectId required' });
        return;
      }
      const result = await physics.call({
        action: 'full_run',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist,
        analyses: body.analyses || ['OP', 'TRAN', 'AC'],
        probeSignal: body.probeSignal,
        stepConfig: body.stepConfig,
        mcRuns: body.mcRuns || 0,
        ambientC: body.ambientC ?? 25.0,
        convectionH: body.convectionH ?? 12.5,
        copperOz: body.copperOz ?? 1.0,
        siConfig: body.siConfig || proj.siConfig,
        vendorLib: body.vendorLib || null,
        customSParams: body.customSParams || null,
        railLoadsW: body.railLoadsW || null,
        rootVoltages: body.rootVoltages || null,
        regulatorParams: body.regulatorParams || null,
        solverEngine: body.solverEngine || 'easysim-mna',
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/spice' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await physics.call({
        action: 'spice',
        netlist: body.netlist,
        analyses: body.analyses || ['OP', 'TRAN', 'AC'],
        probeSignal: body.probeSignal,
        stepConfig: body.stepConfig,
        mcRuns: body.mcRuns || 0,
        solverEngine: body.solverEngine || 'easysim-mna',
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/compare-ngspice' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'compare_solvers',
        project: proj || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        analyses: body.analyses || ['OP', 'TRAN', 'AC'],
        vendorLib: body.vendorLib || '',
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/pcb' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await physics.call({
        action: 'pcb',
        pcb: body.pcb,
        componentPowerW: body.componentPowerW,
        componentCurrentA: body.componentCurrentA,
        ambientC: body.ambientC ?? 25.0,
        convectionH: body.convectionH ?? 12.5,
        copperOz: body.copperOz ?? 1.0,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/si' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await physics.call({ action: 'si', ...body });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/subcircuit' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required for subcircuit extraction' });
        return;
      }
      const result = await physics.call({
        action: 'extract_subcircuit',
        project: proj,
        sheetIndex: body.sheetIndex ?? 0,
        selectedDes: body.selectedDes || body.selectedDesignators || [],
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/optimize/instant' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required' });
        return;
      }
      const result = await physics.call({
        action: 'instant_optimize',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist,
        ambientC: body.ambientC ?? 25.0,
        convectionH: body.convectionH ?? 12.5,
        copperOz: body.copperOz ?? 1.0,
        siConfig: body.siConfig || proj.siConfig,
        currentSim: body.currentSim || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/optimize/pareto' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required' });
        return;
      }
      const result = await physics.call({
        action: 'pareto_optimize',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist,
        ambientC: body.ambientC ?? 25.0,
        convectionH: body.convectionH ?? 12.5,
        copperOz: body.copperOz ?? 1.0,
        siConfig: body.siConfig || proj.siConfig,
        currentSim: body.currentSim || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/export/epro2' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required for export' });
        return;
      }
      const exp = await physics.call({
        action: 'export_epro2',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist,
        ambientC: body.ambientC ?? 25.0,
        convectionH: body.convectionH ?? 12.5,
        copperOz: body.copperOz ?? 1.0,
        siConfig: body.siConfig || proj.siConfig,
      });
      const buf = Buffer.from(exp.base64Zip || '', 'base64');
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(exp.filename || 'easysim_eco.epro2')}"`,
        'X-Patched-Count': String(exp.patchedCount || 0),
        'X-Injected-Count': String(exp.injectedCount || 0),
        'Content-Length': String(buf.length),
      });
      res.end(buf);
      return;
    }

    if (pathname === '/api/simulate/dvt' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required for DVT' });
        return;
      }
      const dvt = await physics.call({
        action: 'run_dvt',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist,
        ambientC: body.ambientC ?? 25.0,
        convectionH: body.convectionH ?? 12.5,
        copperOz: body.copperOz ?? 1.0,
        siConfig: body.siConfig || proj.siConfig,
        mcRuns: body.mcRuns || 24,
        vendorLib: body.vendorLib || null,
      });
      sendJson(res, 200, dvt);
      return;
    }

    if (pathname === '/api/models/parse-datasheet' && req.method === 'POST') {
      const ctype = String(req.headers['content-type'] || '').toLowerCase();
      const rawName = decodeURIComponent(req.headers['x-filename'] || 'datasheet.pdf');
      let result;
      if (ctype.includes('application/json')) {
        const body = await readJsonBody(req);
        result = await physics.call({
          action: 'parse_datasheet',
          text: body.text || '',
          pdfBase64: body.pdfBase64 || '',
          filename: body.filename || rawName,
        });
      } else {
        const buf = await readBodyBuffer(req);
        result = await physics.call({
          action: 'parse_datasheet',
          pdfBase64: buf.toString('base64'),
          filename: rawName,
        });
      }
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/models/parse-touchstone' && req.method === 'POST') {
      const ctype = String(req.headers['content-type'] || '').toLowerCase();
      const rawName = decodeURIComponent(req.headers['x-filename'] || 'channel.s2p');
      let result;
      if (ctype.includes('application/json')) {
        const body = await readJsonBody(req);
        result = await physics.call({
          action: 'parse_touchstone',
          text: body.text || '',
          filename: body.filename || rawName,
        });
      } else {
        const buf = await readBodyBuffer(req);
        result = await physics.call({
          action: 'parse_touchstone',
          text: buf.toString('utf-8'),
          filename: rawName,
        });
      }
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/eco/diff' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required for ECO diff' });
        return;
      }
      const diff = await physics.call({
        action: 'eco_diff',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist,
        ambientC: body.ambientC ?? 25.0,
        convectionH: body.convectionH ?? 12.5,
        copperOz: body.copperOz ?? 1.0,
        siConfig: body.siConfig || proj.siConfig,
      });
      sendJson(res, 200, diff);
      return;
    }

    if (pathname === '/api/simulate/esd' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'esd_surge',
        project: proj || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        levelKv: body.levelKv ?? 8.0,
        standard: body.standard || 'IEC61000-4-2',
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/bus-timing' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'bus_timing',
        project: proj || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        busType: body.busType || 'I2C_FAST',
        rPullupOhm: body.rPullupOhm ?? 4700.0,
        cBusPf: body.cBusPf ?? 45.0,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/calibrate/csv' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'calibrate_csv',
        project: proj || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        csvText: body.csvText || '',
        signalName: body.signalName || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/calibrate/thermal' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'calibrate_thermal',
        project: proj || {},
        pcb: body.pcb || proj?.pcb || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        componentPowerW: body.componentPowerW || null,
        componentCurrentA: body.componentCurrentA || null,
        measuredTempC: body.measuredTempC ?? 45.0,
        targetDes: body.targetDes || '',
        ambientC: body.ambientC ?? 25.0,
        copperOz: body.copperOz ?? 1.0,
        convectionH: body.convectionH ?? 12.5,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/project/domains' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'slice_domains',
        project: proj || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/em-field' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await physics.call({
        action: 'em_field_2d',
        stackupId: body.stackupId || 'JLC04161H-7628',
        mode: body.mode || 'DIFF_MICROSTRIP',
        traceWidthMm: body.traceWidthMm ?? 0.22,
        traceGapMm: body.traceGapMm ?? 0.15,
        nx: body.nx ?? 84,
        ny: body.ny ?? 44,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/time-domain-fra' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'time_domain_fra',
        project: proj || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        points: body.points ?? 7,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/calibrate/thermal-image' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'calibrate_thermal_image',
        project: proj || {},
        pcb: body.pcb || proj?.pcb || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        imageBase64: body.imageBase64 || '',
        minTempC: body.minTempC ?? 24.0,
        maxTempC: body.maxTempC ?? 85.0,
        colormap: body.colormap || 'ironbow',
        ambientC: body.ambientC ?? 25.0,
        copperOz: body.copperOz ?? 1.0,
        convectionH: body.convectionH ?? 12.5,
        componentPowerW: body.componentPowerW || null,
        componentCurrentA: body.componentCurrentA || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/ai/autonomous-fix' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required for autonomous zero-violation agent' });
        return;
      }
      const result = await physics.call({
        action: 'autonomous_fix',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist,
        ambientC: body.ambientC ?? 25.0,
        convectionH: body.convectionH ?? 12.5,
        copperOz: body.copperOz ?? 1.0,
        siConfig: body.siConfig || proj.siConfig,
        goal: body.goal || '',
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/ai/auto-fix' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required for auto-fix loop' });
        return;
      }
      const netText = body.netlist || proj.spiceNetlist || '';
      const loopRes = await physics.call({
        action: 'auto_fix_loop',
        project: proj,
        netlist: netText,
        enableTimingMs: body.enableTimingMs || null,
        maxIter: 4,
      });

      const pendingIds = new Set((loopRes.pendingDecisions || []).map((p) => p.findingId));
      const actionable = (loopRes.remainingFindings || []).filter(
        (f) =>
          (f.severity === 'CRITICAL' || f.severity === 'WARN' || f.severity === 'FAIL') &&
          f.id !== 'CONSIST-FB-SETPOINT' &&
          !pendingIds.has(f.key)
      );
      let llmStatus = gatewayState.key ? 'skipped' : 'unavailable';
      let combined = { ...loopRes, pendingDecisions: [...(loopRes.pendingDecisions || [])], llmStatus };

      if (gatewayState.key && actionable.length > 0) {
        const ptForLlm = await physics.call({ action: 'power_network', project: proj, netlist: netText }).catch(() => ({}));
        const proposal = await requestFixProposalFromGateway(actionable, ptForLlm?.regulators || []);
        if (!proposal || proposal.length === 0) {
          combined.llmStatus = 'no-proposal';
        } else {
          const resistorProposals = proposal.filter((c) => c?.type === 'resistorValue');
          const timingProposals = proposal.filter((c) => c?.type !== 'resistorValue');
          if (resistorProposals.length > 0) {
            combined.pendingDecisions.push({
              findingId: 'LLM-RESISTOR-PROPOSAL',
              message: `LLM 建议调整分压电阻 (${resistorProposals.map((c) => `${c.des}->${c.to}`).join(', ')})`,
              reason: '电阻值修改涉及实际物料/Vref 核实，默认不自动写入，请人工确认后重算',
              options: [
                {
                  id: 'A',
                  label: `应用 LLM 建议 (${resistorProposals.map((c) => `${c.des}=${c.to}`).join(', ')})`,
                  changes: resistorProposals,
                },
                {
                  id: 'B',
                  label: '忽略该电阻修改建议，保留原图待查',
                  changes: [],
                },
              ],
            });
          }
          if (timingProposals.length > 0) {
            const baseProj = loopRes.patchedProject || proj;
            const vRes = await physics.call({
              action: 'verify_fix_proposal',
              project: baseProj,
              netlist: netText,
              enableTimingMs: loopRes.enableTimingMs || body.enableTimingMs || null,
              changes: timingProposals,
              targetFindingIds: actionable.map((f) => f.key || f.id),
              proposer: 'llm',
              round: (loopRes.iterations?.length || 0) + 1,
            });
            combined.iterations = [
              ...(loopRes.iterations || []),
              {
                round: vRes.round,
                proposer: 'llm',
                verificationKind: vRes.verificationKind || 'transientResim',
                findingId: vRes.findingId,
                change: vRes.change,
                before: vRes.before,
                after: vRes.after,
                accepted: vRes.accepted,
                reason: vRes.reason,
              },
            ];
            if (vRes.accepted) {
              combined.llmStatus = 'verified';
              combined.appliedChanges = [...(loopRes.appliedChanges || []), ...timingProposals];
              if (vRes.patchedProject) combined.patchedProject = vRes.patchedProject;
              combined.enableTimingMs = vRes.enableTimingMs || combined.enableTimingMs;
              combined.remainingFindings = vRes.remainingFindings || combined.remainingFindings;
            } else {
              combined.llmStatus = 'rejected';
            }
          } else {
            combined.llmStatus = 'pending-human';
          }
        }
      }
      sendJson(res, 200, combined);
      return;
    }

    if (pathname === '/api/ai/verify-fix' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required for verify-fix' });
        return;
      }
      const result = await physics.call({
        action: 'verify_fix_proposal',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist || '',
        enableTimingMs: body.enableTimingMs || null,
        changes: body.changes || [],
        targetFindingIds: body.targetFindingIds || [],
        proposer: body.proposer || 'human',
        round: body.round ?? 1,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/ibis-channel' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await physics.call({
        action: 'ibis_channel',
        stackupId: body.stackupId || 'JLC04161H-7628',
        mode: body.mode || 'DIFF_MICROSTRIP',
        traceWidthMm: body.traceWidthMm ?? 0.22,
        traceGapMm: body.traceGapMm ?? 0.15,
        traceLenMm: body.traceLenMm ?? 45.0,
        dataRateMbps: body.dataRateMbps || null,
        ibisPreset: body.ibisPreset || 'MIPI_DPHY_1G5',
        ibisText: body.ibisText || '',
        filename: body.filename || 'custom.ibs',
        ctleBoostDb: body.ctleBoostDb ?? null,
        dfeTap1: body.dfeTap1 ?? null,
        viaTransitions: body.viaTransitions ?? 0,
        stubMm: body.stubMm ?? 0.0,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/ngspice-switching' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'ngspice_switching',
        project: proj || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/pcb-transient-thermal' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'pcb_transient_thermal',
        project: proj || {},
        pcb: body.pcb || proj?.pcb || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        componentPowerW: body.componentPowerW || null,
        ambientC: body.ambientC ?? 25.0,
        convectionH: body.convectionH ?? 12.5,
        copperOz: body.copperOz ?? 1.0,
        durationS: body.durationS ?? 24.0,
        pulseMult: body.pulseMult ?? 1.0,
        pulseStartS: body.pulseStartS ?? 6.0,
        pulseDurS: body.pulseDurS ?? 3.0,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/project/power-tree' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'power_tree',
        project: proj || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        opNodes: body.opNodes || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/regulator-subcircuit' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required for regulator subcircuit extraction' });
        return;
      }
      const result = await physics.call({
        action: 'extract_regulator_subcircuit',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist || '',
        regulatorDes: body.regulatorDes || body.des || '',
        railLoadsW: body.railLoadsW || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/power-network' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'power_network',
        project: proj || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        powerTree: body.powerTree || null,
        railLoadsW: body.railLoadsW || null,
        rootVoltages: body.rootVoltages || null,
        regulatorParams: body.regulatorParams || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/project/import-workload' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await physics.call({
        action: 'parse_workload_profile',
        text: body.text || '',
        boardRails: body.boardRails || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/all-regulators-audit' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required for all-regulators loop audit' });
        return;
      }
      const result = await physics.call({
        action: 'all_regulators_audit',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist || '',
        railLoadsW: body.railLoadsW || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/ai/constrained-eco' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj) {
        sendJson(res, 400, { error: 'Project required for constrained Pareto ECO' });
        return;
      }
      const result = await physics.call({
        action: 'constrained_pareto_eco',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist || '',
        goals: body.goals || null,
        railLoadsW: body.railLoadsW || null,
        pcbEnv: body.pcbEnv || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/power-sequencing' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'power_sequencing',
        project: proj || {},
        netlist: body.netlist || proj?.spiceNetlist || '',
        powerTree: body.powerTree || null,
        enableTimingMs: body.enableTimingMs || null,
        powerNetwork: body.powerNetwork || null,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/simulate/pdn-cavity' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      const result = await physics.call({
        action: 'pdn_cavity',
        project: proj || {},
        pcb: body.pcb || proj?.pcb || {},
        siConfig: body.siConfig || proj?.siConfig || {},
        stackupId: body.stackupId || body.siConfig?.stackupId || proj?.siConfig?.stackupId || 'JLC04161H-7628',
        viaDrillMm: body.viaDrillMm ?? 0.25,
        antipadMm: body.antipadMm ?? 0.65,
        viaLenMm: body.viaLenMm ?? 1.6,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/benchmark/run' && req.method === 'GET') {
      const result = await physics.call({ action: 'benchmark_suite', baselineOnly: urlObj.searchParams.get('baseline') === '1' });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/benchmark/measured' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const id = String(body.id || '').trim();
      const measVal = Number(body.measured);
      if (!/^[A-Za-z0-9_-]{1,60}$/.test(id) || !Number.isFinite(measVal)) {
        sendJson(res, 400, { error: 'Valid id [A-Za-z0-9_-] and numeric measured value required' });
        return;
      }
      const measDir = path.join(ROOT_DIR, 'benchmarks', 'measured');
      fs.mkdirSync(measDir, { recursive: true });
      const rec = {
        id,
        domain: String(body.domain || 'spice'),
        description: String(body.description || `User measurement ${id}`),
        quantity: String(body.quantity || 'opNode:VOUT'),
        measured: measVal,
        unit: String(body.unit || 'V'),
        tolerancePct: Number.isFinite(Number(body.tolerancePct)) ? Number(body.tolerancePct) : 5.0,
        ...(body.projectPresetId ? { projectPresetId: String(body.projectPresetId) } : {}),
        ...(body.projectPath ? { projectPath: String(body.projectPath) } : {}),
        ...(body.netlist ? { netlist: String(body.netlist) } : {}),
      };
      const outPath = path.join(measDir, `${id}.json`);
      fs.writeFileSync(outPath, JSON.stringify(rec, null, 2), 'utf-8');
      sendJson(res, 200, { ok: true, file: outPath, record: rec });
      return;
    }

    if (pathname === '/api/vault/models' && req.method === 'GET') {
      const result = await physics.call({ action: 'vault_list' });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/vault/models' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await physics.call({ action: 'vault_save', model: body });
      sendJson(res, 200, result);
      return;
    }

    if (pathname.startsWith('/api/vault/models/') && req.method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/vault/models/'.length));
      const result = await physics.call({ action: 'vault_delete', id });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/bridge/status' && req.method === 'GET') {
      sendJson(res, 200, {
        connectedClients: bridgeState.clients.size,
        pushEndpoint: `http://127.0.0.1:${PORT}/api/bridge/push`,
        pluginUrl: `http://127.0.0.1:${PORT}/api/bridge/plugin.js`,
        lastEvent: bridgeState.lastEvent,
        historyCount: bridgeState.history.length,
      });
      return;
    }

    if (pathname === '/api/bridge/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      bridgeState.clients.add(res);
      res.write(`data: ${JSON.stringify({ eventType: 'connected', clients: bridgeState.clients.size })}\n\n`);
      req.on('close', () => bridgeState.clients.delete(res));
      return;
    }

    if (pathname === '/api/bridge/push' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const rec = broadcastBridgeEvent(body);
      sendJson(res, 200, { ok: true, event: rec, deliveredTo: bridgeState.clients.size });
      return;
    }

    if (pathname === '/api/bridge/plugin.js' && req.method === 'GET') {
      const script = `// EasySim Live JLCEDA Pro Bridge Script\nexport async function pushDesignDeltaToEasySim(delta) {\n  return fetch('http://127.0.0.1:${PORT}/api/bridge/push', {\n    method: 'POST',\n    headers: { 'Content-Type': 'application/json' },\n    body: JSON.stringify({ source: 'jlceda-pro', eventType: 'eco_patch', payload: delta, summary: 'JLCEDA Pro 实时推图: ' + (delta.note || 'ECO 参数已同步') }),\n  }).then((r) => r.json());\n}\n`;
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Disposition': 'attachment; filename="easysim_jlceda_bridge.js"',
      });
      res.end(script);
      return;
    }

    if (pathname === '/api/ai/verify-action' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proj = body.project || projectStore.get(body.projectId);
      if (!proj || !body.action) {
        sendJson(res, 400, { error: 'Project and action required' });
        return;
      }
      const basePayload = {
        action: 'verify_action',
        project: proj,
        netlist: body.netlist || proj.spiceNetlist,
        ambientC: body.ambientC ?? 25.0,
        convectionH: body.convectionH ?? 12.5,
        copperOz: body.copperOz ?? 1.0,
        siConfig: body.siConfig || proj.siConfig,
        currentSim: body.currentSim || null,
      };
      let vRes = await physics.call({ ...basePayload, proposedAction: body.action });
      let repaired = false;

      if (!vRes.valid && body.action.spiceNetlist && body.autoRepair !== false) {
        const repairedAction = await requestActionRepairFromGateway(body.action, vRes.issues || []);
        if (repairedAction) {
          const vRes2 = await physics.call({ ...basePayload, proposedAction: repairedAction });
          if (vRes2.valid) {
            vRes = vRes2;
            repaired = true;
          }
        }
      }
      sendJson(res, 200, { ...vRes, repaired });
      return;
    }

    if (pathname === '/api/ai/chat' && req.method === 'POST') {
      if (OFFLINE) return sendJson(res, 503, { error: 'AI gateway disabled in offline mode' });
      const body = await readJsonBody(req);
      const sysMsg = { role: 'system', content: buildCopilotSystemPrompt(body.context) };
      const history = Array.isArray(body.messages) ? body.messages.slice(-10) : [];
      if (body.agentTools !== false && body.verifyPayload?.project) {
        await runToolCallingChatWithFallback({
          messages: [sysMsg, ...history],
          requestedModel: body.model || 'auto',
          allowFallback: body.allowFallback !== false,
          verifyPayload: body.verifyPayload,
          res,
        });
      } else {
        await streamGatewayCompletion({
          messages: [sysMsg, ...history],
          requestedModel: body.model || 'auto',
          allowFallback: body.allowFallback !== false,
          res,
        });
      }
      return;
    }

    // Serve built static frontend in production mode
    if (IS_PROD && fs.existsSync(DIST_DIR)) {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      let filePath = path.join(DIST_DIR, rel);
      if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST_DIR, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    sendJson(res, 404, { error: `Route not found: ${pathname}` });
  } catch (err) {
    console.error('[EasySim API Error]', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || 'Internal Server Error' });
    }
  }
});

(async () => {
  await bootstrapProjects();
  refreshGatewayModels();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(
      `[EasySim] Backend ready at http://127.0.0.1:${server.address().port} | Gateway: ${gatewayState.endpoint} | Key: ${
        gatewayState.key ? `Loaded (${gatewayState.source})` : 'MISSING'
      }`
    );
  });
})();
