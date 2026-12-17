import { useState } from 'react';
import { AlertCircle, AlertTriangle, X } from 'lucide-react';
import type { CompileDiagnostic, CompileState } from '../types';

interface CompileLogPanelProps {
  compileState: CompileState;
  onJumpToDiagnostic: (diag: CompileDiagnostic) => void;
  onClose: () => void;
}

export function CompileLogPanel({
  compileState,
  onJumpToDiagnostic,
  onClose,
}: CompileLogPanelProps) {
  const [tab, setTab] = useState<'parsed' | 'raw'>('parsed');
  const errors = compileState.diagnostics.filter((d) => d.severity === 'error');
  const warnings = compileState.diagnostics.filter(
    (d) => d.severity === 'warning',
  );

  return (
    <div className="log-panel">
      <div className="log-header">
        <div className="log-tabs">
          <button
            className={`log-tab ${tab === 'parsed' ? 'active' : ''}`}
            onClick={() => setTab('parsed')}
          >
            Lỗi ({errors.length}) & Cảnh báo ({warnings.length})
          </button>
          <button
            className={`log-tab ${tab === 'raw' ? 'active' : ''}`}
            onClick={() => setTab('raw')}
          >
            Raw Log
          </button>
        </div>

        <button className="btn btn-ghost btn-icon" onClick={onClose} title="Đóng log">
          <X size={14} />
        </button>
      </div>

      <div className="log-body">
        {tab === 'parsed' ? (
          compileState.diagnostics.length === 0 ? (
            <div style={{ padding: 10, color: 'var(--text-muted)', fontSize: 12 }}>
              Không có lỗi.
            </div>
          ) : (
            compileState.diagnostics.map((d, idx) => (
              <button
                key={idx}
                className="diag-item"
                onClick={() => onJumpToDiagnostic(d)}
                title={d.line ? 'Nhảy tới dòng lỗi' : undefined}
              >
                {d.severity === 'error' ? (
                  <AlertCircle
                    size={14}
                    color="#dc2626"
                    style={{ flexShrink: 0, marginTop: 2 }}
                  />
                ) : (
                  <AlertTriangle
                    size={14}
                    color="#d97706"
                    style={{ flexShrink: 0, marginTop: 2 }}
                  />
                )}
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {(d.file || d.line) && (
                      <span className="diag-loc">
                        {d.file || 'main.tex'}
                        {d.line ? `:${d.line}` : ''}
                      </span>
                    )}
                    <span
                      style={{
                        color:
                          d.severity === 'error'
                            ? 'var(--danger-fg)'
                            : 'var(--text-primary)',
                      }}
                    >
                      {d.message}
                    </span>
                  </div>
                </div>
              </button>
            ))
          )
        ) : (
          <pre className="raw-log">{compileState.rawLog || '(Trống)'}</pre>
        )}
      </div>
    </div>
  );
}
