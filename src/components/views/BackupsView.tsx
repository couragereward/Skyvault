import { Plus, RefreshCw, ShieldCheck, Smartphone, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { formatBytes, formatDateTime } from '../../lib/constants';
import type { WorkspacePayload } from '../../types/skyvault';
import { StatusBadge } from '../StatusBadge';

interface BackupsViewProps {
  workspace: WorkspacePayload;
  onRetryBackup: (runId: string) => Promise<unknown>;
  onAddExclusion: (payload: { folder_path: string; reason: string }) => Promise<unknown>;
  onRemoveExclusion: (id: string) => Promise<unknown>;
}

export function BackupsView({
  workspace,
  onRetryBackup,
  onAddExclusion,
  onRemoveExclusion,
}: BackupsViewProps) {
  const [folderPath, setFolderPath] = useState('');
  const [reason, setReason] = useState('');
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const lastVerifiedRun = workspace.backup_runs.find((r) => r.status === 'verified');
  const failedRuns = workspace.backup_runs.filter((r) => r.status === 'failed');
  const waitingRuns = workspace.backup_runs.filter((r) => r.status === 'waiting_wifi');

  async function handleRetry(runId: string) {
    setRetryingId(runId);
    setFeedback(null);
    try {
      await onRetryBackup(runId);
      setFeedback({ tone: 'success', text: 'Backup retry completed with SHA-256 verification.' });
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Retry failed' });
    } finally {
      setRetryingId(null);
    }
  }

  async function handleAddExclusion(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await onAddExclusion({ folder_path: folderPath, reason });
      setFolderPath('');
      setReason('');
      setFeedback({ tone: 'success', text: 'Added folder exclusion rule.' });
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Invalid path' });
    }
  }

  return (
    <div className="space-y-6">
      {/* Architecture Boundary Notice */}
      <div className="sv-hero-card rounded-xl p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3 max-w-3xl">
          <div className="w-10 h-10 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] flex items-center justify-center shrink-0">
            <Smartphone className="w-5 h-5 text-[var(--sv-accent-link)]" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Lossless Backup Monitor & Schedule
            </h2>
            <p className="text-xs text-[var(--sv-text-secondary)]">
              All backups are byte-for-byte identical with SHA-256 checksums verified on restore. Background device uploads run on the native Android Kotlin app during two flexible daily windows (~08:00 AM and ~08:00 PM depending on device availability and Wi-Fi). This web console displays, verifies, retries, and manages your backup rules.
            </p>
          </div>
        </div>
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--sv-success)]">
          <ShieldCheck className="w-4 h-4" aria-hidden="true" />
          <span>100% Lossless · Zero Re-encoding</span>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs font-medium ${
            feedback.tone === 'success'
              ? 'border-[var(--sv-success-fill)]/30 bg-[var(--sv-success-bg)] text-[var(--sv-success)]'
              : 'border-[var(--sv-error-fill)]/30 bg-[var(--sv-error-bg)] text-[var(--sv-error)]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Status Summary Row */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="sv-card rounded-xl p-4 space-y-1.5">
          <span className="text-xs text-[var(--sv-text-secondary)]">Automatic Backup Status</span>
          <div>
            <StatusBadge
              tone={failedRuns.length > 0 ? 'error' : waitingRuns.length > 0 ? 'warning' : 'success'}
              label={
                failedRuns.length > 0
                  ? `${failedRuns.length} Failed Backup Alert`
                  : waitingRuns.length > 0
                    ? 'Waiting for Wi-Fi'
                    : 'Backed up & verified'
              }
            />
          </div>
          <p className="text-xs text-[var(--sv-text-secondary)]">
            Windows: ~08:00 AM & ~08:00 PM daily
          </p>
        </div>

        <div className="sv-card rounded-xl p-4 space-y-1">
          <span className="text-xs text-[var(--sv-text-secondary)]">Last Successful Run</span>
          <div className="text-base font-semibold font-display tabular-nums text-[var(--sv-heading)]">
            {lastVerifiedRun ? formatDateTime(lastVerifiedRun.completed_at) : 'None yet'}
          </div>
          <p className="text-xs text-[var(--sv-text-secondary)] tabular-nums">
            {lastVerifiedRun
              ? `${lastVerifiedRun.files_processed} files · ${formatBytes(lastVerifiedRun.bytes_saved_dedup)} saved by dedup`
              : 'No verified run recorded'}
          </p>
        </div>

        <div className="sv-card rounded-xl p-4 space-y-1">
          <span className="text-xs text-[var(--sv-text-secondary)]">Next Scheduled Window</span>
          <div className="text-base font-semibold font-display tabular-nums text-[var(--sv-heading)]">
            Today · ~08:00 PM
          </div>
          <p className="text-xs text-[var(--sv-text-secondary)]">
            Flexible based on Android Wi-Fi & charging state
          </p>
        </div>
      </section>

      {/* Failed Backup Alerts */}
      {failedRuns.length > 0 && (
        <section className="sv-card rounded-xl border-[var(--sv-error)]/40 p-5 space-y-3">
          <h3 className="text-sm font-semibold font-display text-[var(--sv-error)]">
            Failed Backup Alerts
          </h3>
          {failedRuns.map((run) => (
            <div
              key={run.id}
              className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--sv-border)] first:border-t-0 first:pt-0"
            >
              <div className="space-y-1">
                <div className="text-sm font-medium text-[var(--sv-text)]">
                  {run.device_name} · {run.window_label}
                </div>
                <p className="text-xs text-[var(--sv-error)]">{run.error_message}</p>
              </div>
              <button
                type="button"
                disabled={retryingId === run.id}
                onClick={() => handleRetry(run.id)}
                className="sv-primary-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold disabled:opacity-60"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{retryingId === run.id ? 'Retrying...' : 'Retry Verification'}</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {/* Backup History & Excluded Folders */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 sv-card rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--sv-border)]">
            <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Backup Run History
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--sv-border)] text-xs text-[var(--sv-text-secondary)]">
                  <th className="py-2.5 px-4 font-medium">Device & Window</th>
                  <th className="py-2.5 px-3 font-medium text-right">Files</th>
                  <th className="py-2.5 px-3 font-medium text-right">Transferred</th>
                  <th className="py-2.5 px-4 font-medium text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--sv-border)] text-sm">
                {workspace.backup_runs.map((run) => {
                  const tone =
                    run.status === 'verified'
                      ? 'success'
                      : run.status === 'failed'
                        ? 'error'
                        : 'warning';
                  const label =
                    run.status === 'verified'
                      ? 'Verified'
                      : run.status === 'waiting_wifi'
                        ? 'Waiting for Wi-Fi'
                        : run.status === 'failed'
                          ? 'Failed'
                          : 'Running';
                  return (
                    <tr key={run.id} className="hover:bg-[var(--sv-surface-muted)]/60">
                      <td className="py-3 px-4">
                        <div className="font-medium text-[var(--sv-text)]">{run.device_name}</div>
                        <div className="text-xs text-[var(--sv-text-secondary)] tabular-nums">
                          {run.window_label} · {formatDateTime(run.started_at)}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-xs text-right tabular-nums">{run.files_processed}</td>
                      <td className="py-3 px-3 text-xs text-right tabular-nums">
                        {formatBytes(run.bytes_transferred)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <StatusBadge compact tone={tone} label={label} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-5 sv-card rounded-xl p-5 space-y-4">
          <div>
            <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Excluded Folders
            </h3>
            <p className="text-xs text-[var(--sv-text-secondary)] mt-0.5">
              Folders skipped during Android companion backup windows.
            </p>
          </div>

          <form onSubmit={handleAddExclusion} className="space-y-2.5">
            <input
              type="text"
              value={folderPath}
              onChange={(e) => setFolderPath(e.target.value)}
              placeholder="/Android/Media/WhatsApp Stickers"
              aria-label="Folder path to exclude"
              className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs font-mono text-[var(--sv-text)]"
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason (optional)"
                aria-label="Exclusion reason"
                className="flex-1 px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs text-[var(--sv-text)]"
              />
              <button
                type="submit"
                className="sv-primary-btn inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Exclude</span>
              </button>
            </div>
          </form>

          <div className="divide-y divide-[var(--sv-border)] border-t border-[var(--sv-border)]">
            {workspace.backup_exclusions.map((excl) => (
              <div key={excl.id} className="py-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-mono text-[var(--sv-text)] truncate">
                    {excl.folder_path}
                  </div>
                  <div className="text-[11px] text-[var(--sv-text-secondary)]">{excl.reason}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onRemoveExclusion(excl.id)}
                  aria-label={`Remove exclusion ${excl.folder_path}`}
                  className="p-1.5 rounded-md text-[var(--sv-error)] hover:bg-[var(--sv-error-bg)]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
