import React, { useState } from 'react';
import { FolderOpen, Key, UploadSimple, X } from '@phosphor-icons/react';

export function ImportModal({ open, onClose, localCandidates, onImportFile, onImportPath, busy }) {
  const [customPath, setCustomPath] = useState('');

  if (!open) return null;

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) onImportFile(file);
  };

  return (
    <div className="es-modal-backdrop" onClick={onClose}>
      <div className="es-modal" onClick={(e) => e.stopPropagation()}>
        <div className="es-panel-header">
          <div className="es-panel-title">
            <UploadSimple size={15} color="#38bdf8" weight="bold" />
            <span>导入嘉立创EDA专业版工程 (.epro2 / .eprj3 / .esch2 / .epcb2 / .cir)</span>
          </div>
          <button type="button" className="es-chip" onClick={onClose}>
            <X size={13} />
          </button>
        </div>

        <div style={{ padding: 16, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <label
            style={{
              border: '1.5px dashed var(--border-strong)',
              borderRadius: 8,
              padding: '22px 16px',
              textAlign: 'center',
              background: 'var(--bg-elevated)',
              cursor: 'pointer',
            }}
          >
            <UploadSimple size={26} color="#60a5fa" style={{ marginBottom: 6 }} />
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
              {busy ? '正在零 GUI 解析矢量符号、焊盘网络与多物理场模型...' : '点击选择或拖拽上传 .epro2 / .zip / .esch2 / .epcb2 / .cir 文件'}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              原生直读 SYMBOL / FOOTPRINT / PAD_NET / 立创 C 编号，自动合成可运行 SPICE 激励网表
            </div>
            <input
              type="file"
              accept=".epro2,.zip,.esch2,.epcb2,.cir,.sp,.net,.txt"
              style={{ display: 'none' }}
              onChange={handleFileChange}
              disabled={busy}
            />
          </label>

          <div>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>按本机绝对路径直读 (.epro2 文件或 .eprj3 目录)</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                className="es-input"
                style={{ flex: 1 }}
                placeholder="例如 C:\...\MyBoard.epro2 或包含 .eprj3 的工程文件夹路径"
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
              />
              <button
                type="button"
                className="es-btn es-btn-primary"
                disabled={busy || !customPath.trim()}
                onClick={() => onImportPath(customPath.trim())}
              >
                <FolderOpen size={14} /> 解析载入
              </button>
            </div>
          </div>

          {localCandidates?.length > 0 && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
                工作区发现的嘉立创本地工程 ({localCandidates.length} 个一键载入)
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                {localCandidates.map((cand, idx) => (
                  <div
                    key={idx}
                    className="es-param-card"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
                        {cand.name}{' '}
                        <span className="es-brand-tag" style={{ marginLeft: 6 }}>
                          {cand.tag}
                        </span>
                      </div>
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {cand.path}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="es-btn"
                      disabled={busy}
                      onClick={() => onImportPath(cand.path)}
                    >
                      直读仿真
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function GatewayModal({ open, onClose, gatewayInfo, onSaveGateway }) {
  const [endpoint, setEndpoint] = useState(
    gatewayInfo?.endpoint || 'https://claude.jlcops.com/openai/v1/chat/completions'
  );
  const [apiKey, setApiKey] = useState('');

  if (!open) return null;

  return (
    <div className="es-modal-backdrop" onClick={onClose}>
      <div className="es-modal" style={{ width: 500 }} onClick={(e) => e.stopPropagation()}>
        <div className="es-panel-header">
          <div className="es-panel-title">
            <Key size={15} color="#60a5fa" weight="bold" />
            <span>嘉立创 AI 中转网关状态与配置</span>
          </div>
          <button type="button" className="es-chip" onClick={onClose}>
            <X size={13} />
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
          <div className="es-param-card mono" style={{ lineHeight: 1.7 }}>
            <div>密钥状态: <strong style={{ color: gatewayInfo?.configured ? '#34d399' : '#f87171' }}>{gatewayInfo?.configured ? `已就绪 (${gatewayInfo.keyPreview}, ${gatewayInfo.keyLength} chars)` : '未检测到'}</strong></div>
            <div>加载来源: <strong>{gatewayInfo?.source || '--'}</strong></div>
            <div>已发现模型: <strong>{(gatewayInfo?.models || []).length} 个</strong></div>
          </div>

          <div>
            <div style={{ marginBottom: 4, color: 'var(--text-secondary)' }}>OpenAI 兼容接口地址</div>
            <input
              type="text"
              className="es-input"
              style={{ width: '100%' }}
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
            />
          </div>

          <div>
            <div style={{ marginBottom: 4, color: 'var(--text-secondary)' }}>
              临时覆盖 JLC-API-KEY (留空则继续使用系统环境变量)
            </div>
            <input
              type="password"
              className="es-input"
              style={{ width: '100%' }}
              placeholder="默认自动读取环境变量 JLC-API-KEY"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button type="button" className="es-btn" onClick={onClose}>
              关闭
            </button>
            <button
              type="button"
              className="es-btn es-btn-primary"
              onClick={() => {
                onSaveGateway({ endpoint, apiKey });
                onClose();
              }}
            >
              保存网关设置
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
