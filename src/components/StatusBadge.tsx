import { AlertTriangle, CheckCircle2, Clock, XCircle } from 'lucide-react';

export type SemanticTone = 'success' | 'warning' | 'error';

interface StatusBadgeProps {
  tone: SemanticTone;
  label: string;
  compact?: boolean;
}

export function StatusBadge({ tone, label, compact = false }: StatusBadgeProps) {
  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'warning'
        ? label.toLowerCase().includes('wi-fi') || label.toLowerCase().includes('waiting')
          ? Clock
          : AlertTriangle
        : XCircle;

  const toneClasses =
    tone === 'success'
      ? 'text-[var(--sv-success)] bg-[var(--sv-success-bg)] border-[var(--sv-success-fill)]/30'
      : tone === 'warning'
        ? 'text-[var(--sv-warning)] bg-[var(--sv-warning-bg)] border-[var(--sv-warning-fill)]/30'
        : 'text-[var(--sv-error)] bg-[var(--sv-error-bg)] border-[var(--sv-error-fill)]/30';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border font-medium whitespace-nowrap shrink-0 ${
        compact ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-xs'
      } ${toneClasses}`}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
