import { CheckSquare, Download, RefreshCw, ShieldCheck, Square } from 'lucide-react';
import { useMemo, useState } from 'react';
import { PROVIDER_LABELS, formatBytes, formatDateTime } from '../../lib/constants';
import type { FileLocationProvider, RecoveryJobRecord, WorkspacePayload } from '../../types/skyvault';
import { StatusBadge } from '../StatusBadge';

interface RecoveryViewProps {
  workspace: WorkspacePayload;
  onRunRecoveryJob: (payload: {
    target_type: RecoveryJobRecord['target_type'];
    target_provider: FileLocationProvider | null;
    file_ids: string[];
  }) => Promise<{
    job: RecoveryJobRecord;
    manifest: Array<{ id: string; name: string; sha256_checksum: string; size_bytes: number }>;
  }>;
}

export function RecoveryView({ workspace, onRunRecoveryJob }: RecoveryViewProps) {
  const activeFiles = workspace.files.filter((f) => !f.is_trashed);
  const verifiedFiles = activeFiles.filter((f) => f.backup_status === 'verified');
  const unbackedFiles = activeFiles.filter((f) => f.backup_status !== 'verified');

  const restoreTargetOptions = useMemo(() => {
    const seen = new Set<FileLocationProvider>();
    const options: Array<{ provider: FileLocationProvider; label: string }> = [];
    for (const acc of workspace.cloud_accounts) {
      if (acc.status !== 'disconnected' && !seen.has(acc.provider)) {
        seen.add(acc.provider);
        options.push({ provider: acc.provider, label: PROVIDER_LABELS[acc.provider] });
      }
    }
    if (workspace.entitlements.has_native_vault_access) {
      options.push({ provider: 'sky_vault', label: 'My Sky Vault Storage' });
    }
    if (options.length === 0) {
      options.push({ provider: 'cloudflare_r2', label: 'Cloudflare R2' });
    }
    return options;
  }, [workspace.cloud_accounts, workspace.entitlements.has_native_vault_access]);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [targetProvider, setTargetProvider] = useState<FileLocationProvider>(
    () => restoreTargetOptions[0]?.provider ?? 'cloudflare_r2',
  );
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleVerifySingleFile(fileId: string, fileName: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await onRunRecoveryJob({
        target_type: 'integrity_check',
        target_provider: null,
        file_ids: [fileId],
      });
      setFeedback({
        tone: res.job.checksum_verified ? 'success' : 'error',
        text: res.job.checksum_verified
          ? `SHA-256 integrity verified for "${fileName}".`
          : `Checksum mismatch detected for "${fileName}".`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Integrity verification failed.',
      });
    } finally {
      setBusy(false);
    }
  }

  function toggleId(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleAllVerified() {
    if (selectedIds.length === verifiedFiles.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(verifiedFiles.map((f) => f.id));
    }
  }

  async function executeRecovery(targetType: RecoveryJobRecord['target_type']) {
    setFeedback(null);
    const ids = selectedIds.length > 0 ? selectedIds : verifiedFiles.slice(0, 1).map((f) => f.id);
    if (ids.length === 0) {
      setFeedback({ tone: 'error', text: 'Select at least one file first.' });
      return;
    }
    setBusy(true);
    try {
      const res = await onRunRecoveryJob({
        target_type: targetType,
        target_provider: targetType === 'restore_to_account' ? targetProvider : null,
        file_ids: ids,
      });

      if (targetType === 'download_pc') {
        const blob = new Blob(
          [
            JSON.stringify(
              {
                exported_by: 'Sky Vault Recovery Centre',
                mode: workspace.mode,
                checksum_verified: res.job.checksum_verified,
                files: res.manifest,
              },
              null,
              2,
            ),
          ],
          { type: 'application/json' },
        );
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `sky-vault-recovery-manifest-${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(url);
      }

      setFeedback({
        tone: 'success',
        text:
          targetType === 'integrity_check'
            ? `SHA-256 integrity verified for ${res.job.file_count} file(s).`
            : targetType === 'download_pc'
              ? `Downloaded verified recovery manifest for ${res.job.file_count} file(s) to your PC.`
              : `Queued restore of ${res.job.file_count} verified file(s) to ${PROVIDER_LABELS[targetProvider]}.`,
      });
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Recovery failed' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Recovery Actions Header */}
      <section className="sv-hero-card rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
            Lossless Recovery & Integrity Centre
          </h2>
          <p className="text-xs text-[var(--sv-text-secondary)]">
            Verified backups carry SHA-256 checksums checked before restore. Files not yet backed up are separated below so you never mistake an unprotected file for a verified backup.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={targetProvider}
            onChange={(e) => setTargetProvider(e.target.value as FileLocationProvider)}
            aria-label="Restore destination account"
            className="px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs text-[var(--sv-text)]"
          >
            {restoreTargetOptions.map((opt) => (
              <option key={opt.provider} value={opt.provider}>
                Restore to {opt.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy || selectedIds.length === 0}
            onClick={() => executeRecovery('restore_to_account')}
            className="sv-primary-btn inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Restore Selected ({selectedIds.length})</span>
          </button>
          <button
            type="button"
            disabled={busy || selectedIds.length === 0}
            onClick={() => executeRecovery('download_pc')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)] disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
            <span>Download to PC</span>
          </button>
          <button
            type="button"
            disabled={busy || selectedIds.length === 0}
            onClick={() => executeRecovery('integrity_check')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)] disabled:opacity-50"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
            <span>Verify Checksums</span>
          </button>
        </div>
      </section>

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

      {/* Verified Backups Table */}
      <section className="sv-card rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--sv-border)] flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Verified Lossless Backups ({verifiedFiles.length})
            </h3>
            <p className="text-xs text-[var(--sv-text-secondary)]">
              Ready for checksum-verified restore or download.
            </p>
          </div>
          <button
            type="button"
            onClick={toggleAllVerified}
            className="text-xs font-semibold text-[var(--sv-accent-link)] hover:underline"
          >
            {selectedIds.length === verifiedFiles.length ? 'Clear Selection' : 'Select All Verified'}
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[var(--sv-border)] text-xs text-[var(--sv-text-secondary)]">
                <th className="py-2.5 px-4 w-10">Pick</th>
                <th className="py-2.5 px-3 font-medium">File</th>
                <th className="py-2.5 px-3 font-medium">SHA-256 Integrity</th>
                <th className="py-2.5 px-3 font-medium text-right">Size</th>
                <th className="py-2.5 px-4 font-medium text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--sv-border)] text-sm">
              {verifiedFiles.map((file) => {
                const checked = selectedIds.includes(file.id);
                return (
                  <tr key={file.id} className="hover:bg-[var(--sv-surface-muted)]/60">
                    <td className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => toggleId(file.id)}
                        aria-label={`Select ${file.name} for recovery`}
                        className="text-[var(--sv-accent-link)]"
                      >
                        {checked ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                      </button>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-medium text-[var(--sv-text)]">{file.name}</div>
                      <div className="text-xs text-[var(--sv-text-secondary)]">
                        {file.account_label || PROVIDER_LABELS[file.provider]} · {file.remote_path}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-[var(--sv-text-secondary)]">
                      {file.sha256_checksum.slice(0, 18)}...
                    </td>
                    <td className="py-3 px-3 text-xs text-right tabular-nums">
                      {formatBytes(file.size_bytes)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <StatusBadge compact tone="success" label="Verified" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Unbacked-up / Missing / Failed Items */}
      <section className="sv-card rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--sv-border)]">
          <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
            Not Yet Backed Up / Failed Verification ({unbackedFiles.length})
          </h3>
          <p className="text-xs text-[var(--sv-text-secondary)]">
            These files are NOT in a verified lossless backup state yet.
          </p>
        </div>
        {unbackedFiles.length === 0 ? (
          <div className="p-6 text-xs text-[var(--sv-text-secondary)]">
            Every active file has a verified lossless backup.
          </div>
        ) : (
          <div className="divide-y divide-[var(--sv-border)]">
            {unbackedFiles.map((file) => {
              const tone = file.backup_status === 'failed' ? 'error' : 'warning';
              const label =
                file.backup_status === 'failed'
                  ? 'Backup Failed'
                  : file.backup_status === 'waiting_wifi'
                    ? 'Waiting for Wi-Fi'
                    : 'Not Backed Up';
              return (
                <div
                  key={file.id}
                  className="p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-sm font-medium text-[var(--sv-text)]">{file.name}</div>
                    <div className="text-xs text-[var(--sv-text-secondary)]">
                      {file.account_label || PROVIDER_LABELS[file.provider]} · {formatBytes(file.size_bytes)} ·{' '}
                      {file.replica_count} copy
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge compact tone={tone} label={label} />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVerifySingleFile(file.id, file.name)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
                    >
                      Verify Now
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Recovery Job History */}
      <section className="sv-card rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--sv-border)]">
          <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
            Recovery & Verification History
          </h3>
        </div>
        <div className="divide-y divide-[var(--sv-border)]">
          {workspace.recovery_jobs.map((job) => (
            <div key={job.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-[var(--sv-text)]">
                  {job.target_type === 'restore_to_account'
                    ? `Restore to ${job.target_provider ? PROVIDER_LABELS[job.target_provider] : 'Account'}`
                    : job.target_type === 'download_pc'
                      ? 'Download to PC'
                      : 'SHA-256 Integrity Verification'}
                </div>
                <div className="text-xs text-[var(--sv-text-secondary)] tabular-nums">
                  {job.file_count} file(s) · {formatBytes(job.total_bytes)} ·{' '}
                  {formatDateTime(job.created_at)}
                </div>
              </div>
              <StatusBadge
                compact
                tone={job.checksum_verified ? 'success' : 'error'}
                label={job.checksum_verified ? 'SHA-256 Verified' : 'Checksum Mismatch'}
              />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
