import { Monitor, Moon, Sun } from 'lucide-react';
import type { ThemeMode } from '../theme';

interface ThemeToggleProps {
  mode: ThemeMode;
  onCycle: () => void;
  className?: string;
}

const LABELS: Record<ThemeMode, string> = {
  system: 'Giao diện: Theo hệ thống (bấm để đổi)',
  light: 'Giao diện: Sáng (bấm để đổi)',
  dark: 'Giao diện: Tối (bấm để đổi)',
};

export function ThemeToggle({ mode, onCycle, className = '' }: ThemeToggleProps) {
  return (
    <button
      type="button"
      className={`btn btn-ghost btn-icon ${className}`.trim()}
      onClick={onCycle}
      title={LABELS[mode]}
      aria-label={LABELS[mode]}
    >
      {mode === 'system' ? (
        <Monitor size={15} />
      ) : mode === 'light' ? (
        <Sun size={15} />
      ) : (
        <Moon size={15} />
      )}
    </button>
  );
}
