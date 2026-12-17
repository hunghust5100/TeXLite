import { useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  Bot,
  CheckCircle2,
  Download,
  Loader2,
  LogOut,
  PanelLeft,
  Play,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { ConnectionStatus } from '../collab-client';
import type { ThemeMode } from '../theme';
import type {
  AuthRole,
  CompileState,
  CompilerEngine,
  PresenceUser,
  ProjectSummary,
} from '../types';
import { ThemeToggle } from './ThemeToggle';

interface TopBarProps {
  project: ProjectSummary;
  role: AuthRole;
  wsStatus: ConnectionStatus;
  compileState: CompileState;
  users: PresenceUser[];
  showSidebar: boolean;
  themeMode: ThemeMode;
  onCycleTheme: () => void;
  onToggleSidebar: () => void;
  onCompile: () => void;
  onChangeCompiler: (compiler: CompilerEngine) => void;
  onToggleLogs: () => void;
  onDownloadPdf: () => void;
  onDownloadZip: () => void;
  onOpenAgent: () => void;
  onBackToAdmin?: () => void;
  onLogout: () => void;
}

export function TopBar({
  project,
  role,
  wsStatus,
  compileState,
  users,
  showSidebar,
  themeMode,
  onCycleTheme,
  onToggleSidebar,
  onCompile,
  onChangeCompiler,
  onToggleLogs,
  onDownloadPdf,
  onDownloadZip,
  onOpenAgent,
  onBackToAdmin,
  onLogout,
}: TopBarProps) {
  const [showPresence, setShowPresence] = useState(false);
  const canEdit = role === 'edit' || role === 'admin';
  const isBusy =
    compileState.status === 'compiling' || compileState.status === 'queued';
  const errorCount = compileState.diagnostics.filter(
    (d) => d.severity === 'error',
  ).length;

  return (
    <header className="topbar">
      <div className="topbar-group">
        <button
          className="btn btn-ghost btn-icon"
          onClick={onToggleSidebar}
          title={showSidebar ? 'Ẩn cây thư mục' : 'Hiện cây thư mục'}
        >
          <PanelLeft size={16} />
        </button>

        {role === 'admin' && onBackToAdmin && (
          <button
            className="btn btn-ghost btn-sm"
            onClick={onBackToAdmin}
            title="Quay lại danh sách đồ án"
          >
            <ArrowLeft size={14} /> Admin
          </button>
        )}

        <span className="topbar-title" title={project.name}>
          {project.name}
        </span>

        <span
          className={`badge ${
            role === 'admin'
              ? 'badge-admin'
              : role === 'edit'
                ? 'badge-edit'
                : 'badge-view'
          }`}
        >
          {role === 'admin' ? 'Admin' : role === 'edit' ? 'Edit' : 'Chỉ xem'}
        </span>
      </div>

      <div className="topbar-group">
        {canEdit && (
          <button
            className="btn btn-success btn-sm"
            onClick={onCompile}
            disabled={isBusy}
            title="Biên dịch PDF (Ctrl+S)"
          >
            {isBusy ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <Play size={13} fill="currentColor" />
            )}
            Biên dịch
          </button>
        )}

        <button
          className={`status-pill ${
            isBusy
              ? 'compiling'
              : compileState.status === 'error'
                ? 'error'
                : compileState.status === 'success'
                  ? 'success'
                  : ''
          }`}
          onClick={onToggleLogs}
          title="Log"
        >
          {isBusy ? (
            <>
              <Loader2 size={13} className="spin" />
              {compileState.status === 'queued' ? 'Chờ...' : 'Đang chạy...'}
            </>
          ) : compileState.status === 'error' ? (
            <>
              <AlertCircle size={13} />
              {errorCount > 0 ? `${errorCount} lỗi` : 'Lỗi'}
            </>
          ) : compileState.status === 'success' ? (
            <>
              <CheckCircle2 size={13} />
              {compileState.durationMs
                ? `${(compileState.durationMs / 1000).toFixed(1)}s`
                : 'OK'}
            </>
          ) : (
            <span>Log</span>
          )}
        </button>

        {canEdit && (
          <select
            className="select select-sm"
            value={project.compiler}
            onChange={(e) => onChangeCompiler(e.target.value as CompilerEngine)}
            title="Chọn trình biên dịch LaTeX"
          >
            <option value="xelatex">XeLaTeX</option>
            <option value="pdflatex">pdfLaTeX</option>
            <option value="lualatex">LuaLaTeX</option>
          </select>
        )}
      </div>

      <div className="topbar-group">
        <span
          title={wsStatus === 'connected' ? 'Đã kết nối' : 'Mất kết nối'}
          style={{
            display: 'inline-flex',
            color: wsStatus === 'connected' ? '#059669' : '#dc2626',
            padding: '0 4px',
          }}
        >
          {wsStatus === 'connected' ? <Wifi size={14} /> : <WifiOff size={14} />}
        </span>

        <div className="presence-wrap">
          <button
            className="btn btn-sm"
            onClick={() => setShowPresence((s) => !s)}
            title="Online"
          >
            <Users size={13} />
            {users.length}/{project.maxClients}
          </button>

          {showPresence && (
            <div
              className="presence-popover"
              onMouseLeave={() => setShowPresence(false)}
            >
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  color: 'var(--text-secondary)',
                  marginBottom: 6,
                }}
              >
                Online ({users.length}/{project.maxClients})
              </div>
              {users.length === 0 ? (
                <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                  Không có ai online
                </div>
              ) : (
                users.map((u) => (
                  <div key={u.clientId} className="presence-item">
                    <span
                      className="presence-dot"
                      style={{ background: u.color }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontWeight: 600,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {u.name}{' '}
                        <span
                          style={{
                            fontWeight: 400,
                            fontSize: 10.5,
                            color: 'var(--text-muted)',
                          }}
                        >
                          ({u.role})
                        </span>
                      </div>
                      {u.activeFile && (
                        <div
                          style={{
                            fontSize: 11,
                            color: 'var(--text-secondary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {u.activeFile}
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <button
          className="btn btn-sm"
          onClick={onDownloadPdf}
          title="Xuất file PDF"
        >
          <Download size={13} /> PDF
        </button>

        {canEdit && (
          <button
            className="btn btn-sm"
            onClick={onDownloadZip}
            title="Tải mã nguồn (.zip)"
          >
            <Archive size={13} /> ZIP
          </button>
        )}

        <button
          className="btn btn-ghost btn-icon"
          onClick={onOpenAgent}
          title="Coding Agent (MCP / CLI)"
        >
          <Bot size={15} />
        </button>

        <ThemeToggle mode={themeMode} onCycle={onCycleTheme} />

        <button
          className="btn btn-ghost btn-icon"
          onClick={onLogout}
          title="Đổi Key / Thoát"
        >
          <LogOut size={15} />
        </button>
      </div>
    </header>
  );
}
