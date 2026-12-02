import React, { useRef, useState } from 'react';
import {
  CheckCircle,
  Lightning,
  PaperPlaneRight,
  Robot,
  Sparkle,
  Trash,
} from '@phosphor-icons/react';

const QUICK_PROMPTS = [
  '全面排雷当前电路与PCB热场隐患，并给出可一键应用的优化方案',
  '优化输出电容或反馈参数，将电源纹波与瞬态过冲降低50%以上',
  '针对嘉立创四层板工艺优化当前高速走线阻抗与眼图裕度',
  '设计一个12V转3.3V低纹波LC滤波供电测试电路并立即仿真',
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

export default function AiCopilotPanel({
  gatewayInfo,
  selectedModel,
  onSelectModel,
  simContext,
  onApplyAiAction,
}) {
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content:
        '你好！我是 **EasySim 智仿 AI 硬件仿真专家**，已连接 `claude.jlcops.com` 网关并实时同步当前工程的原理图网表、SPICE 波形指标、PCB 二维稳态温度场及嘉立创层叠阻抗数据。\n\n你可以点击下方快捷诊断指令，或直接输入自然语言需求，我会基于实测物理场给出分析并生成**可一键写入重算的修改方案**。',
      modelUsed: null,
    },
  ]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [appliedIdx, setAppliedIdx] = useState({});
  const feedRef = useRef(null);

  const sendMessage = async (promptText) => {
    const q = (promptText ?? input).trim();
    if (!q || streaming) return;
    setInput('');

    const userMsg = { role: 'user', content: q };
    const nextHistory = [...messages, userMsg];
    setMessages([...nextHistory, { role: 'assistant', content: '', reasoning: '', modelUsed: '连接网关中...' }]);
    setStreaming(true);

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
  };

  const models = gatewayInfo?.models || ['deepseek-v4.1-flash', 'minimax-m3.1-flash', 'claude-sonnet-5-5'];

  return (
    <aside className="es-copilot">
      <div className="es-panel-header">
        <div className="es-panel-title">
          <Robot size={16} color="#60a5fa" weight="fill" />
          <span>智仿 AI 副驾</span>
          <span className="es-brand-tag">JLC-API-KEY</span>
        </div>
        <div className="es-toolbar-inline">
          <select
            className="es-select"
            style={{ padding: '2px 6px', fontSize: 11, maxWidth: 145 }}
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
          const { text, action } = m.role === 'assistant' ? parseAssistantSegments(m.content) : { text: m.content, action: null };
          return (
            <div key={idx} className={`es-msg ${m.role}`}>
              {m.role === 'assistant' && m.modelUsed && (
                <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 5 }}>
                  引擎路由: {m.modelUsed}
                </div>
              )}
              {m.reasoning && !text && (
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', fontStyle: 'italic', marginBottom: 6 }}>
                  深度推演中: {m.reasoning.slice(-180)}
                </div>
              )}
              <div style={{ whiteSpace: 'pre-wrap' }}>{text || (streaming && idx === messages.length - 1 ? '正在分析物理场与电路拓扑...' : '')}</div>

              {action && (
                <div className="es-action-card">
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#6ee7b7', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Sparkle size={14} weight="fill" /> {action.title || 'AI 推荐工程变更方案'}
                  </div>
                  {action.summary && (
                    <div style={{ fontSize: 11.5, color: '#cbd5e1', marginBottom: 8 }}>{action.summary}</div>
                  )}
                  <button
                    type="button"
                    className="es-btn es-btn-emerald"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => {
                      onApplyAiAction(action);
                      setAppliedIdx((prev) => ({ ...prev, [idx]: true }));
                    }}
                  >
                    {appliedIdx[idx] ? (
                      <>
                        <CheckCircle size={14} weight="fill" /> 已应用并保留调参前波形对比
                      </>
                    ) : (
                      <>
                        <Lightning size={14} weight="fill" /> 一键写入参数并重跑多物理场联仿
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
            <button key={i} type="button" className="es-prompt-pill" onClick={() => sendMessage(qp)} disabled={streaming}>
              {qp.slice(0, 22)}...
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            className="es-input"
            style={{ flex: 1, fontFamily: 'var(--font-sans)' }}
            placeholder="提问电路故障、纹波抑制、嘉立创阻抗或生成新网表..."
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
            disabled={streaming || !input.trim()}
            onClick={() => sendMessage()}
          >
            <PaperPlaneRight size={14} weight="fill" />
          </button>
        </div>
      </div>
    </aside>
  );
}
