import React, { useRef, useState } from 'react';
import {
  CheckCircle,
  Lightning,
  PaperPlaneRight,
  Robot,
  ShieldCheck,
  Trash,
  Warning,
} from '@phosphor-icons/react';

const QUICK_PROMPTS = [
  { label: '全板热电排雷', prompt: '全面排雷当前电路与PCB热场隐患，并给出可一键应用的优化方案' },
  { label: '降低纹波 50%', prompt: '优化输出电容或反馈参数，将电源纹波与瞬态过冲降低50%以上' },
  { label: '四层板阻抗优化', prompt: '针对嘉立创四层板工艺优化当前高速走线阻抗与眼图裕度' },
  { label: '12V转3.3V滤波', prompt: '设计一个12V转3.3V低纹波LC滤波供电测试电路并立即仿真' },
];

function parseAssistantSegments(content) {
  if (!content) return { text: '', action: null };
  const regex = /```easysim-action\s*([\s\S]*?)```/i;
  const match = content.match(regex);
  if (!match) return { text: content.trim(), action: null };
  const cleanText = content.replace(regex, '').trim();
  let parsedAction = null;
  try {
    parsedAction = JSON.parse(match[1].trim());
  } catch {
    parsedAction = null;
  }
  return { text: cleanText, action: parsedAction };
}

function renderInlineMarkdown(line) {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={i} style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={i}
          className="mono"
          style={{
            background: 'var(--code-bg)',
            border: '1px solid var(--code-border)',
            padding: '0 4px',
            borderRadius: 3,
            fontSize: '0.92em',
            color: 'var(--code-fg)',
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function RichMarkdown({ text }) {
  if (!text) return null;
  const lines = text.split('\n');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {lines.map((raw, idx) => {
        const line = raw.trimEnd();
        if (!line.trim()) return <div key={idx} style={{ height: 3 }} />;
        if (line.startsWith('### ') || line.startsWith('## ')) {
          const clean = line.replace(/^#{2,3}\s+/, '');
          return (
            <div key={idx} style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)', marginTop: 4 }}>
              {renderInlineMarkdown(clean)}
            </div>
          );
        }
        if (line.startsWith('- ') || line.startsWith('* ')) {
          return (
            <div key={idx} style={{ paddingLeft: 8, display: 'flex', gap: 6, color: 'var(--text-secondary)' }}>
              <span style={{ color: 'var(--text-muted)' }}>-</span>
              <span>{renderInlineMarkdown(line.slice(2))}</span>
            </div>
          );
        }
        return <div key={idx} style={{ color: 'var(--text-secondary)' }}>{renderInlineMarkdown(line)}</div>;
      })}
    </div>
  );
}

export default function AiCopilotPanel({
  gatewayInfo,
  selectedModel,
  onSelectModel,
  simContext,
  verifyPayload,
  onApplyAiAction,
}) {
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content:
        '已连接 `claude.jlcops.com` 工程推理网关，实时挂载原理图网表、SPICE 波形、PCB 热场及嘉立创层叠阻抗。\n\n点击 **极速排雷** 可运行本地确定性物理预演（<150ms），或在下方输入需求生成经校验的 ECO 工程变更单。',
      modelUsed: null,
    },
  ]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [optBusy, setOptBusy] = useState(false);
  const [appliedIdx, setAppliedIdx] = useState({});
  const feedRef = useRef(null);

  const runActionVerification = async (msgIdx, rawAction) => {
    if (!rawAction || !verifyPayload?.project) return;
    setMessages((prev) => {
      const copy = [...prev];
      if (copy[msgIdx]) copy[msgIdx] = { ...copy[msgIdx], verifyState: 'verifying' };
      return copy;
    });
    try {
      const resp = await fetch('/api/ai/verify-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...verifyPayload,
          action: rawAction,
          autoRepair: true,
        }),
      });
      const vRes = await resp.json();
      setMessages((prev) => {
        const copy = [...prev];
        if (copy[msgIdx]) {
          copy[msgIdx] = {
            ...copy[msgIdx],
            verifyState: vRes.valid ? (vRes.repaired ? 'repaired' : 'verified') : 'failed',
            verifiedAction: vRes.action || rawAction,
            verifyStats: vRes.summaryStats || null,
            verifyIssues: vRes.issues || [],
          };
        }
        return copy;
      });
    } catch {
      setMessages((prev) => {
        const copy = [...prev];
        if (copy[msgIdx]) copy[msgIdx] = { ...copy[msgIdx], verifyState: 'idle' };
        return copy;
      });
    }
  };

  const handleInstantOptimize = async () => {
    if (!verifyPayload?.project || optBusy || streaming) return;
    setOptBusy(true);
    try {
      const resp = await fetch('/api/optimize/instant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(verifyPayload),
      });
      const data = await resp.json();
      const cards = data.cards || [];
      if (cards.length === 0) {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            modelUsed: 'EasySim 本地物理引擎 (<50ms)',
            content: '当前工程各节点电压、芯片结温与阻抗均处于健康余量区间，暂无需强干预优化。',
          },
        ]);
      } else {
        const newMsgs = cards.map((c) => ({
          role: 'assistant',
          modelUsed: 'EasySim 确定性物理优化器 (已实测)',
          content: `**已通过 SPICE + PCB 热场 + 嘉立创层叠预演校验**：\n- ${c.action.summary}`,
          preverifiedAction: c.action,
          verifyState: 'verified',
          verifyStats: c.verification?.summaryStats || null,
        }));
        setMessages((prev) => [...prev, ...newMsgs]);
      }
      setTimeout(() => {
        if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
      }, 40);
    } finally {
      setOptBusy(false);
    }
  };

  const sendMessage = async (promptText) => {
    const q = (promptText ?? input).trim();
    if (!q || streaming) return;
    setInput('');

    const userMsg = { role: 'user', content: q };
    const nextHistory = [...messages, userMsg];
    const targetMsgIdx = nextHistory.length;
    setMessages([...nextHistory, { role: 'assistant', content: '', reasoning: '', modelUsed: '连接中...' }]);
    setStreaming(true);

    let finalContent = '';
    try {
      const resp = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: selectedModel,
          context: simContext,
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
        }),
      });

      if (!resp.ok || !resp.body) {
        const errJson = await resp.json().catch(() => ({}));
        throw new Error(errJson.error || `HTTP ${resp.status}`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let accContent = '';
      let accReason = '';
      let usedModel = selectedModel;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';

        for (const rawLine of lines) {
          const ln = rawLine.trim();
          if (!ln.startsWith('data:')) continue;
          try {
            const evt = JSON.parse(ln.slice(5).trim());
            if (evt.type === 'meta') {
              usedModel = evt.modelUsed;
            } else if (evt.type === 'reasoning') {
              accReason += evt.text;
            } else if (evt.type === 'delta') {
              accContent += evt.text;
            }
            finalContent = accContent;
            setMessages((prev) => {
              const copy = [...prev];
              copy[copy.length - 1] = {
                role: 'assistant',
                content: accContent,
                reasoning: accReason,
                modelUsed: usedModel,
              };
              return copy;
            });
            if (feedRef.current) {
              feedRef.current.scrollTop = feedRef.current.scrollHeight;
            }
          } catch {
            // Ignore malformed chunk
          }
        }
      }
    } catch (err) {
      setMessages((prev) => {
        const copy = [...prev];
        copy[copy.length - 1] = {
          role: 'assistant',
          content: `网关请求异常: ${err.message}`,
          modelUsed: 'ERROR',
        };
        return copy;
      });
    } finally {
      setStreaming(false);
    }

    const { action } = parseAssistantSegments(finalContent);
    if (action) {
      await runActionVerification(targetMsgIdx, action);
    }
  };

  const models = gatewayInfo?.models || ['deepseek-v4.1-flash', 'minimax-m3.1-flash', 'claude-sonnet-5-5'];

  return (
    <aside className="es-copilot">
      <div className="es-panel-header">
        <div className="es-panel-title">
          <Robot size={14} color="var(--text-secondary)" weight="bold" style={{ flexShrink: 0 }} />
          <span>智仿 AI 副驾</span>
          <button
            type="button"
            className="es-btn es-btn-emerald"
            style={{ height: 22, padding: '0 8px', fontSize: 10.5 }}
            disabled={optBusy || streaming || !verifyPayload?.project}
            onClick={handleInstantOptimize}
            title="本地物理引擎直接生成经过验证的优化修改方案"
          >
            <Lightning size={11} weight="fill" /> {optBusy ? '计算中' : '极速排雷'}
          </button>
        </div>
        <div className="es-toolbar-inline">
          <select
            className="es-select"
            style={{ height: 22, padding: '0 5px', fontSize: 10.5, maxWidth: 112 }}
            value={selectedModel}
            onChange={(e) => onSelectModel(e.target.value)}
            title="选择 claude.jlcops.com 模型路由"
          >
            <option value="auto">智能路由 (Auto)</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="es-chip"
            title="清空对话"
            onClick={() => setMessages(messages.slice(0, 1))}
          >
            <Trash size={12} />
          </button>
        </div>
      </div>

      <div ref={feedRef} className="es-chat-feed">
        {messages.map((m, idx) => {
          const parsed = m.role === 'assistant' ? parseAssistantSegments(m.content) : { text: m.content, action: null };
          const text = parsed.text;
          const activeAction = m.verifiedAction || m.preverifiedAction || parsed.action;
          const vState = m.verifyState;
          const vStats = m.verifyStats;
          const cardStateClass = vState === 'failed' ? 'fail' : vState === 'verifying' ? 'warn' : '';

          return (
            <div key={idx} className={`es-msg ${m.role}`}>
              {m.role === 'assistant' && m.modelUsed && (
                <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>
                  {m.modelUsed}
                </div>
              )}
              {m.reasoning && !text && (
                <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>
                  推演中: {m.reasoning.slice(-140)}
                </div>
              )}
              {text ? (
                <RichMarkdown text={text} />
              ) : (
                streaming && idx === messages.length - 1 && <span style={{ color: 'var(--text-muted)' }}>正在分析物理场与电路拓扑...</span>
              )}

              {activeAction && (
                <div className={`es-action-card ${cardStateClass}`}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                      {activeAction.title || 'ECO 工程变更方案'}
                    </div>
                    {vState === 'verifying' && <span className="es-badge WARN">预演校验中</span>}
                    {vState === 'verified' && <span className="es-badge PASS">物理已校验</span>}
                    {vState === 'repaired' && <span className="es-badge PASS">已自修复校验</span>}
                    {vState === 'failed' && <span className="es-badge FAIL">预演告警</span>}
                  </div>

                  {activeAction.summary && (
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 6 }}>{activeAction.summary}</div>
                  )}

                  {vStats && (
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-primary)', marginBottom: 6 }}>
                      <ShieldCheck size={12} color="var(--pass)" style={{ verticalAlign: '-2px', marginRight: 4 }} />
                      预演实测: {vStats.railName}={vStats.railVoltageV}V | 结温 {vStats.beforeMaxTjC}°C -&gt; {vStats.afterMaxTjC}°C | 阻抗 {vStats.afterZOhm}Ω
                    </div>
                  )}

                  {vState === 'failed' && m.verifyIssues?.length > 0 && (
                    <div style={{ fontSize: 10.5, color: 'var(--crit)', marginBottom: 6 }}>
                      <Warning size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                      {m.verifyIssues.join('; ')}
                    </div>
                  )}

                  <button
                    type="button"
                    className="es-btn es-btn-emerald"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => {
                      onApplyAiAction(activeAction);
                      setAppliedIdx((prev) => ({ ...prev, [idx]: true }));
                    }}
                  >
                    {appliedIdx[idx] ? (
                      <>
                        <CheckCircle size={13} weight="fill" /> 已应用并保留调参前波形对比
                      </>
                    ) : (
                      <>
                        <Lightning size={13} weight="fill" /> 一键写入参数并重跑多物理场联仿
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="es-chat-composer">
        <div className="es-prompt-grid">
          {QUICK_PROMPTS.map((qp, i) => (
            <button key={i} type="button" className="es-prompt-pill" onClick={() => sendMessage(qp.prompt)} disabled={streaming} title={qp.prompt}>
              {qp.label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            className="es-input"
            style={{ flex: 1, fontFamily: 'var(--font-sans)', height: 28 }}
            placeholder="输入电路诊断、纹波抑制、阻抗匹配或重构需求..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
              }
            }}
          />
          <button
            type="button"
            className="es-btn es-btn-primary"
            style={{ height: 28 }}
            disabled={streaming || !input.trim()}
            onClick={() => sendMessage()}
          >
            <PaperPlaneRight size={13} weight="fill" />
          </button>
        </div>
      </div>
    </aside>
  );
}
