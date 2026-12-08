import { Monitor, Moon, Sun } from 'lucide-react';
import type { ThemePreference } from '../types/skyvault';

interface ThemeSelectorProps {
  value: ThemePreference;
  onChange: (theme: ThemePreference) => void;
  surface?: 'panel' | 'nav';
  className?: string;
}

const THEME_MODES: Array<{
  id: ThemePreference;
  label: string;
  icon: typeof Sun;
}> = [
  { id: 'light', label: 'Light Mode — Emerald Bloom', icon: Sun },
  { id: 'dark', label: 'Dark Mode — Emerald Noir', icon: Moon },
  { id: 'system', label: 'System Default — Emerald Aura', icon: Monitor },
];

export function ThemeSelector({
  value,
  onChange,
  surface = 'panel',
  className = '',
}: ThemeSelectorProps) {
  const isNav = surface === 'nav';

  return (
    <div
      role="group"
      aria-label="Theme selection"
      className={`inline-flex items-center gap-0.5 p-1 rounded-lg border transition-colors shrink-0 ${
        isNav
          ? 'bg-[var(--sv-nav-hover)]/65 border-[var(--sv-nav-border)]'
          : 'bg-[var(--sv-input-bg)] border-[var(--sv-border)]'
      } ${className}`}
    >
      {THEME_MODES.map((mode) => {
        const Icon = mode.icon;
        const selected = value === mode.id;
        return (
          <button
            key={mode.id}
            type="button"
            onClick={() => onChange(mode.id)}
            aria-label={mode.label}
            aria-pressed={selected}
            title={mode.label}
            className={`relative inline-flex items-center justify-center w-8 h-8 rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 ${
              selected
                ? 'bg-[var(--sv-accent)] text-[var(--sv-accent-text)] shadow-sm ring-1 ring-[var(--sv-highlight)]/55'
                : isNav
                  ? 'text-[var(--sv-nav-text)]/80 hover:text-[var(--sv-nav-text)] hover:bg-[var(--sv-nav-bg)]/70'
                  : 'text-[var(--sv-text-secondary)] hover:text-[var(--sv-heading)] hover:bg-[var(--sv-surface-muted)]/60'
            }`}
          >
            <Icon className="w-4 h-4" strokeWidth={1.85} aria-hidden="true" />
            <span className="sr-only">{mode.label}</span>
          </button>
        );
      })}
    </div>
  );
}
