import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import type { ThemeMode } from '../theme';
import { ThemeToggle } from './ThemeToggle';

interface KeyGateProps {
  initialName: string;
  initialError?: string | null;
  loading: boolean;
  themeMode: ThemeMode;
  onCycleTheme: () => void;
  onSubmit: (key: string, displayName: string) => void;
}

export function KeyGate({
  initialName,
  initialError,
  loading,
  themeMode,
  onCycleTheme,
  onSubmit,
}: KeyGateProps) {
  const [key, setKey] = useState('');
  const [displayName, setDisplayName] = useState(initialName);
  const [showKey, setShowKey] = useState(false);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!key.trim() || loading) return;
    onSubmit(key.trim(), displayName.trim());
  };

  return (
    <div className="gate-page">
      <div className="gate-theme-btn">
        <ThemeToggle mode={themeMode} onCycle={onCycleTheme} />
      </div>

      <form className="gate-card" onSubmit={handleSubmit}>
        <div className="gate-brand">
          <div className="gate-logo">TeX</div>
          <h1 className="gate-title">TeXLite</h1>
        </div>

        {initialError && <div className="alert-error">{initialError}</div>}

        <div className="field">
          <label htmlFor="access-key-input">Key</label>
          <div className="input-group">
            <input
              id="access-key-input"
              className="input"
              type={showKey ? 'text' : 'password'}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="Nhập key..."
              autoFocus
              autoComplete="off"
              required
            />
            <button
              type="button"
              className="input-group-btn"
              onClick={() => setShowKey((s) => !s)}
              title={showKey ? 'Ẩn' : 'Hiện'}
            >
              {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </div>

        <div className="field">
          <label htmlFor="display-name-input">Tên</label>
          <input
            id="display-name-input"
            className="input"
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Tên hiển thị (tùy chọn)"
            maxLength={32}
          />
        </div>

        <button
          type="submit"
          className="btn btn-primary"
          style={{
            width: '100%',
            justifyContent: 'center',
            padding: '8px 12px',
            marginTop: 4,
          }}
          disabled={loading || !key.trim()}
        >
          {loading ? (
            <Loader2 size={15} className="spin" />
          ) : (
            <>
              <KeyRound size={15} /> Vào
            </>
          )}
        </button>
      </form>
    </div>
  );
}
