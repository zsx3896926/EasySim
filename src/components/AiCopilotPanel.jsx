import React, { useRef, useState } from 'react';
import {
  ArrowElbowDownLeft,
  Check,
  Lightning,
  ShieldCheck,
  Trash,
  Warning,
} from '@phosphor-icons/react';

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
            borderRadius: 2,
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      {lines.map((raw, idx) => {
        const line = raw.trimEnd();
        if (!line.trim()) return <div key={idx} style={{ height: 3 }} />;
        if (line.startsWith('### ') || line.startsWith('## ')) {
          const clean = line.replace(/^#{2,3}\s+/, '');
          return (
            <div key={idx} style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-primary)', marginTop: 3 }}>
              {renderInlineMarkdown(clean)}
            </div>
          );
        }
        if (line.startsWith('- ') || line.startsWith('* ')) {
          return (
            <div key={idx} style={{ paddingLeft: 8, display: 'flex', gap: 5, color: 'var(--text-secondary)' }}>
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
        '已接入 `claude.jlcops.com` 工程网关，实时同步网表、SPICE 指标与热场约束。\n点击「物理预演优化」执行本地确定性方案校验，或输入需求生成 ECO 变更单。',
      modelUsed: null,
    },
  ]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [optBusy, setOptBusy] = useState(false);
  const [paretoBusy, setParetoBusy] = useState(false);
  const [dvtBusy, setDvtBusy] = useState(false);
  const [agentBusy, setAgentBusy] = useState(false);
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
            modelUsed: '物理预演引擎',
            content: '当前工程各节点电压、结温与层叠阻抗均处于安全裕量内，暂无需强干预修改。',
          },
        ]);
      } else {
        const newMsgs = cards.map((c) => ({
          role: 'assistant',
          modelUsed: '物理预演校验',
          content: `- ${c.action.summary}`,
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

  const handleParetoOptimize = async () => {
    if (!verifyPayload?.project || paretoBusy || optBusy || streaming) return;
    setParetoBusy(true);
    try {
      const resp = await fetch('/api/optimize/pareto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(verifyPayload),
      });
      const data = await resp.json();
      const frontier = data.frontier || [];
      if (!resp.ok) throw new Error(data.error || 'Pareto optimize failed');
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          modelUsed: `Pareto 多目标寻优 (${data.evaluatedCount || 0} 组)`,
          content:
            frontier.length > 0
              ? `已自动并行求解 ${data.evaluatedCount || 0} 组参数组合，筛选出 ${frontier.length} 个帕累托最优解 (耗时 ${data.elapsedMs || 0} ms)：`
              : '未发现优于当前基线的帕累托候选方案。',
          paretoFrontier: frontier,
        },
      ]);
      setTimeout(() => {
        if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
      }, 40);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          modelUsed: 'ERROR',
          content: `帕累托寻优失败: ${err.message}`,
        },
      ]);
    } finally {
      setParetoBusy(false);
    }
  };

  const handleRunDvt = async () => {
    if (!verifyPayload?.project || dvtBusy || paretoBusy || optBusy || streaming) return;
    setDvtBusy(true);
    try {
      const resp = await fetch('/api/simulate/dvt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(verifyPayload),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'DVT failed');
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          modelUsed: `自主 DVT 压测 (${data.corners?.length || 4} 角点 + 负载阶跃 + MC)`,
          content: (data.rootCauses || []).join('；'),
          dvtReport: data,
        },
      ]);
      setTimeout(() => {
        if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
      }, 40);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          modelUsed: 'ERROR',
          content: `DVT 多工况压测失败: ${err.message}`,
        },
      ]);
    } finally {
      setDvtBusy(false);
    }
  };

  const handleZeroViolationAgent = async () => {
    if (!verifyPayload?.project || agentBusy || dvtBusy || paretoBusy || optBusy || streaming) return;
    setAgentBusy(true);
    try {
      const resp = await fetch('/api/ai/autonomous-fix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(verifyPayload),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Zero-violation agent failed');
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          modelUsed: `多轮清零 Agent (${data.steps?.length || 0} 轮闭环)`,
          content: data.finalAction?.summary || '已完成热、PDN、叠层与 EMI 多轮协同寻优。',
          agentReport: data,
        },
      ]);
      setTimeout(() => {
        if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
      }, 40);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          modelUsed: 'ERROR',
          content: `自主清零失败: ${err.message}`,
        },
      ]);
    } finally {
      setAgentBusy(false);
    }
  };

  const sendMessage = async (promptText) => {
    const q = (promptText ?? input).trim();
    if (!q || streaming) return;
    setInput('');

    const userMsg = { role: 'user', content: q };
    const nextHistory = [...messages, userMsg];
    const targetMsgIdx = nextHistory.length;
    setMessages([...nextHistory, { role: 'assistant', content: '', reasoning: '', modelUsed: '请求网关中...' }]);
    setStreaming(true);

    let finalContent = '';
    try {
      const resp = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: selectedModel,
          context: simContext,
          verifyPayload,
          agentTools: true,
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
      let accTools = [];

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
            } else if (evt.type === 'tool_call') {
              accTools = [...accTools, { name: evt.name, args: evt.args, summary: '调用本地求解器中...' }];
            } else if (evt.type === 'tool_result') {
              const lastIdx = accTools.length - 1;
              if (lastIdx >= 0 && accTools[lastIdx].name === evt.name) {
                accTools = accTools.map((t, ti) => (ti === lastIdx ? { ...t, summary: evt.summary } : t));
              } else {
                accTools = [...accTools, { name: evt.name, summary: evt.summary }];
              }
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
                toolCalls: accTools,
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
    <div className="es-ai-wrap">
      <div className="es-ai-toolbar" style={{ flexWrap: 'wrap', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="es-tbtn es-tbtn-outline"
            disabled={optBusy || paretoBusy || dvtBusy || streaming || !verifyPayload?.project}
            onClick={handleInstantOptimize}
            title="使用本地求解器预演并生成经过物理校验的修改方案"
          >
            <Lightning size={12} color="var(--warn)" weight="fill" /> {optBusy ? '预演' : '预演'}
          </button>
          <button
            type="button"
            className="es-tbtn es-tbtn-outline"
            disabled={paretoBusy || optBusy || dvtBusy || streaming || !verifyPayload?.project}
            onClick={handleParetoOptimize}
            title="在成本 / 基础库占比 / 结温 / 纹波间自主搜索帕累托前沿"
          >
            <ShieldCheck size={12} color="var(--pass)" weight="fill" /> {paretoBusy ? '寻优...' : '帕累托'}
          </button>
          <button
            type="button"
            className="es-tbtn es-tbtn-outline"
            disabled={dvtBusy || paretoBusy || optBusy || agentBusy || streaming || !verifyPayload?.project}
            onClick={handleRunDvt}
            title="自动执行 -40C/25C/85C 高低温角点、+/-10% 输入偏置、负载阶跃与蒙特卡洛良率验证"
          >
            {dvtBusy ? '压测中...' : 'DVT 压测'}
          </button>
          <button
            type="button"
            className="es-tbtn es-tbtn-primary"
            disabled={agentBusy || dvtBusy || paretoBusy || optBusy || streaming || !verifyPayload?.project}
            onClick={handleZeroViolationAgent}
            title="多轮自动调用 SPICE、热场、PDN 去耦阵列、叠层与 EMI 工具直至全指标清零"
          >
            {agentBusy ? '寻优中...' : '一键清零'}
          </button>
        </div>

        <div className="es-toolbar-inline">
          <select
            className="es-select"
            style={{ height: 23, padding: '0 4px', fontSize: 10.5, maxWidth: 84 }}
            value={selectedModel}
            onChange={(e) => onSelectModel(e.target.value)}
            title="模型路由"
          >
            <option value="auto">Auto</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="es-icon-flat"
            title="清空诊断记录"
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
          const boxState = vState === 'failed' ? 'fail' : vState === 'verifying' ? 'warn' : '';

          return (
            <div key={idx} className={`es-msg ${m.role}`}>
              {m.role === 'assistant' && m.modelUsed && (
                <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', marginBottom: 3 }}>
                  {m.modelUsed}
                </div>
              )}
              {Array.isArray(m.toolCalls) && m.toolCalls.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginBottom: 5 }}>
                  {m.toolCalls.map((tc, tIdx) => (
                    <div
                      key={tIdx}
                      className="mono"
                      style={{
                        fontSize: 9.5,
                        padding: '3px 6px',
                        borderRadius: 3,
                        background: 'rgba(13, 148, 136, 0.08)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <strong style={{ color: 'var(--accent)' }}>[工具调用] {tc.name}</strong>: {tc.summary}
                    </div>
                  ))}
                </div>
              )}
              {m.reasoning && !text && (
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 4 }}>
                  推演中: {m.reasoning.slice(-140)}
                </div>
              )}
              {text ? (
                <RichMarkdown text={text} />
              ) : (
                streaming && idx === messages.length - 1 && <span style={{ color: 'var(--text-muted)' }}>正在分析物理场与电路拓扑...</span>
              )}

              {activeAction && (
                <div className={`es-eco-box ${boxState}`}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                      ECO: {activeAction.title || '工程参数变更'}
                    </span>
                    {vState === 'verifying' && <span className="es-badge WARN">校验中</span>}
                    {vState === 'verified' && <span className="es-badge PASS">已校验</span>}
                    {vState === 'repaired' && <span className="es-badge PASS">已自修复</span>}
                    {vState === 'failed' && <span className="es-badge FAIL">告警</span>}
                  </div>

                  {vStats && (
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginBottom: 6 }}>
                      <ShieldCheck size={11} color="var(--pass)" style={{ verticalAlign: '-1.5px', marginRight: 4 }} />
                      {vStats.railName}={vStats.railVoltageV}V | 结温 {vStats.beforeMaxTjC}°C -&gt; {vStats.afterMaxTjC}°C | {vStats.afterZOhm}Ω
                    </div>
                  )}

                  {vState === 'failed' && m.verifyIssues?.length > 0 && (
                    <div style={{ fontSize: 10.5, color: 'var(--crit)', marginBottom: 6 }}>
                      <Warning size={11} style={{ verticalAlign: '-1.5px', marginRight: 4 }} />
                      {m.verifyIssues.join('; ')}
                    </div>
                  )}

                  <button
                    type="button"
                    className={appliedIdx[idx] ? 'es-tbtn es-tbtn-outline' : 'es-tbtn es-tbtn-primary'}
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => {
                      onApplyAiAction(activeAction);
                      setAppliedIdx((prev) => ({ ...prev, [idx]: true }));
                    }}
                  >
                    {appliedIdx[idx] ? (
                      <>
                        <Check size={12} weight="bold" /> 已应用变更并留存对比波形
                      </>
                    ) : (
                      <>
                        应用变更并重算
                      </>
                    )}
                  </button>
                </div>
              )}

              {Array.isArray(m.paretoFrontier) && m.paretoFrontier.length > 0 && (
                <div className="es-eco-box" style={{ padding: 6 }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, marginBottom: 4, color: 'var(--text-primary)' }}>
                    帕累托权衡方案表 (BOM / 热 / 电多目标)
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table className="es-table" style={{ fontSize: 10 }}>
                      <thead>
                        <tr>
                          <th>策略</th>
                          <th>BOM¥/基础</th>
                          <th>Tj / 纹波</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {m.paretoFrontier.map((cand, cIdx) => {
                          const key = `${idx}-${cIdx}`;
                          return (
                            <tr key={key}>
                              <td>
                                <div style={{ fontWeight: 600 }}>{cand.strategyTag || cand.title}</div>
                                <div className="mono" style={{ color: 'var(--text-muted)', fontSize: 9 }}>
                                  {cand.railName}={cand.railVoltageV}V
                                </div>
                              </td>
                              <td className="mono">
                                ¥{Number(cand.bomCostCny || 0).toFixed(2)}
                                <div style={{ color: 'var(--text-muted)', fontSize: 9 }}>
                                  {Number(cand.basicRatioPct || 0).toFixed(0)}% 基础
                                </div>
                              </td>
                              <td className="mono">
                                <span style={{ color: cand.maxTjC <= 85 ? 'var(--pass)' : cand.maxTjC <= 105 ? 'var(--warn)' : 'var(--crit)' }}>
                                  {cand.maxTjC}°C
                                </span>
                                <div style={{ color: 'var(--text-muted)', fontSize: 9 }}>
                                  {cand.rippleMv}mV
                                </div>
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className={appliedIdx[key] ? 'es-tbtn es-tbtn-outline' : 'es-tbtn es-tbtn-primary'}
                                  style={{ height: 20, padding: '0 6px', fontSize: 10 }}
                                  onClick={() => {
                                    onApplyAiAction(cand.action);
                                    setAppliedIdx((prev) => ({ ...prev, [key]: true }));
                                  }}
                                >
                                  {appliedIdx[key] ? '已用' : '应用'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {m.dvtReport && (
                <div className="es-eco-box" style={{ padding: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                      DVT 多工况角点签核表 ({m.dvtReport.railName})
                    </span>
                    <span className={`es-badge ${m.dvtReport.verdict === 'PASS' ? 'PASS' : m.dvtReport.verdict === 'CONDITIONAL' ? 'WARN' : 'CRITICAL'}`}>
                      {m.dvtReport.verdict}
                    </span>
                  </div>
                  <table className="es-table" style={{ fontSize: 10, marginBottom: 5 }}>
                    <thead>
                      <tr>
                        <th>角点</th>
                        <th>主轨</th>
                        <th>Tj</th>
                        <th>结论</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(m.dvtReport.corners || []).map((c, ci) => (
                        <tr key={ci}>
                          <td>{c.corner}</td>
                          <td className="mono">{c.railVoltageV}V</td>
                          <td className="mono">{c.maxTjC}°C</td>
                          <td><span className={`es-badge ${c.status}`}>{c.status}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mono" style={{ fontSize: 9.8, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    <div>阶跃({m.dvtReport.loadStep?.stepCurrentA}A): 跌落 {m.dvtReport.loadStep?.droopMv}mV | 恢复 {m.dvtReport.loadStep?.recoveryUs}us</div>
                    <div>蒙特卡洛良率 ({m.dvtReport.monteCarloYield?.runs}次): {m.dvtReport.monteCarloYield?.yieldPct}% (极差 {m.dvtReport.monteCarloYield?.spreadMv}mV)</div>
                  </div>
                </div>
              )}

              {m.agentReport && (
                <div className="es-eco-box" style={{ padding: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, gap: 4, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                      多轮工具清零轨迹 ({m.agentReport.elapsedMs}ms)
                    </span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <span className={`es-badge ${m.agentReport.remainingViolations?.length === 0 ? 'PASS' : 'WARN'}`}>
                        余 {m.agentReport.remainingViolations?.length || 0} 告警
                      </span>
                      {m.agentReport.afterSummary?.dvtVerdict && (
                        <span className={`es-badge ${m.agentReport.afterSummary.dvtVerdict === 'PASS' ? 'PASS' : 'WARN'}`}>
                          DVT {m.agentReport.afterSummary.dvtVerdict}
                        </span>
                      )}
                      {m.agentReport.afterSummary?.esdStatus && (
                        <span className={`es-badge ${m.agentReport.afterSummary.esdStatus === 'PASS' ? 'PASS' : 'WARN'}`}>
                          ESD {m.agentReport.afterSummary.esdStatus}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="mono" style={{ fontSize: 9.8, color: 'var(--text-secondary)', lineHeight: 1.45, marginBottom: 6 }}>
                    {(m.agentReport.steps || []).map((st) => (
                      <div key={st.round}>R{st.round} [{st.tool}]: {st.detail}</div>
                    ))}
                  </div>
                  {m.agentReport.finalAction && (
                    <button
                      type="button"
                      className={appliedIdx[`ag-${idx}`] ? 'es-tbtn es-tbtn-outline' : 'es-tbtn es-tbtn-primary'}
                      style={{ width: '100%', justifyContent: 'center' }}
                      onClick={() => {
                        onApplyAiAction(m.agentReport.finalAction);
                        setAppliedIdx((prev) => ({ ...prev, [`ag-${idx}`]: true }));
                      }}
                    >
                      {appliedIdx[`ag-${idx}`] ? '已全量应用并重算' : '应用全量清零方案'}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="es-chat-composer">
        <input
          type="text"
          className="es-input"
          style={{ flex: 1, fontFamily: 'var(--font-sans)', height: 26 }}
          placeholder="输入电路约束或优化目标，Enter 提交..."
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
          className="es-tbtn es-tbtn-primary"
          style={{ height: 26 }}
          disabled={streaming || !input.trim()}
          onClick={() => sendMessage()}
          title="发送指令"
        >
          <ArrowElbowDownLeft size={12} />
        </button>
      </div>
    </div>
  );
}
