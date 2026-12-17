import { useState } from 'react';
import { Copy, X } from 'lucide-react';
import type { AuthRole, ProjectSummary } from '../types';

interface AgentModalProps {
  project: ProjectSummary;
  role: AuthRole;
  accessKey: string;
  onClose: () => void;
  onToast: (msg: string, isError?: boolean) => void;
}

export function AgentModal({
  project,
  role,
  accessKey,
  onClose,
  onToast,
}: AgentModalProps) {
  const [tab, setTab] = useState<'mcp' | 'sync' | 'api'>('mcp');
  const origin = window.location.origin;
  const displayKey = role === 'admin' ? '<EDIT_KEY_CUA_DO_AN>' : accessKey;

  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        texlite: {
          url: `${origin}/api/mcp`,
          headers: {
            'X-Access-Key': displayKey,
          },
        },
      },
    },
    null,
    2,
  );

  const syncCmds = [
    `mkdir latex-local && cd latex-local`,
    `curl -fsSL ${origin}/agent/texlite.mjs -o texlite.mjs`,
    `node texlite.mjs init ${origin} ${displayKey}`,
    `node texlite.mjs watch .`,
  ].join('\n');

  const apiPrompt = [
    `TeXLite server: ${origin}`,
    `Project ID: ${project.id}`,
    `Header: X-Access-Key: ${displayKey}`,
    `Docs: GET ${origin}/api/agent/guide`,
  ].join('\n');

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(`Đã sao chép ${label}`);
    } catch {
      window.prompt(`Sao chép ${label}:`, text);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        style={{ maxWidth: 560 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3>Coding Agent</h3>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="log-tabs" style={{ marginBottom: 12 }}>
          <button
            className={`log-tab ${tab === 'mcp' ? 'active' : ''}`}
            onClick={() => setTab('mcp')}
          >
            MCP
          </button>
          <button
            className={`log-tab ${tab === 'sync' ? 'active' : ''}`}
            onClick={() => setTab('sync')}
          >
            Sync cục bộ (CLI)
          </button>
          <button
            className={`log-tab ${tab === 'api' ? 'active' : ''}`}
            onClick={() => setTab('api')}
          >
            HTTP API
          </button>
        </div>

        {role === 'admin' && (
          <div
            style={{
              fontSize: 12,
              color: 'var(--badge-view-fg)',
              background: 'var(--badge-view-bg)',
              border: '1px solid var(--badge-view-bd)',
              borderRadius: 6,
              padding: '6px 10px',
              marginBottom: 10,
            }}
          >
            Thay <code>&lt;EDIT_KEY_CUA_DO_AN&gt;</code> bằng Edit Key của đồ án (lấy ở trang Admin) để không lộ Admin Key.
          </div>
        )}

        {tab === 'mcp' && (
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
              Dán vào cấu hình MCP của Claude Code, Cursor, Antigravity hoặc Codex:
            </div>
            <pre className="code-block">{mcpConfig}</pre>
            <div className="modal-footer">
              <button
                className="btn btn-primary"
                onClick={() => void copyText(mcpConfig, 'cấu hình MCP')}
              >
                <Copy size={13} /> Copy MCP JSON
              </button>
            </div>
          </div>
        )}

        {tab === 'sync' && (
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
              Đồng bộ 2 chiều ra thư mục máy cá nhân để agent sửa file cục bộ & tự biên dịch PDF:
            </div>
            <pre className="code-block">{syncCmds}</pre>
            <div className="modal-footer">
              <button
                className="btn btn-primary"
                onClick={() => void copyText(syncCmds, 'lệnh Sync')}
              >
                <Copy size={13} /> Copy lệnh
              </button>
            </div>
          </div>
        )}

        {tab === 'api' && (
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
              Endpoint tài liệu tự động cho agent: <code>{origin}/api/agent/guide</code>
            </div>
            <pre className="code-block">{apiPrompt}</pre>
            <div className="modal-footer">
              <button
                className="btn btn-primary"
                onClick={() => void copyText(apiPrompt, 'thông tin API')}
              >
                <Copy size={13} /> Copy
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
