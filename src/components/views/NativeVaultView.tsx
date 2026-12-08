import {
  AlertTriangle,
  ArrowUpRight,
  Download,
  FolderPlus,
  HardDrive,
  Lock,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatBytes, formatDateTime } from '../../lib/constants';
import type { WorkspacePayload } from '../../types/skyvault';
import type { NavSection } from '../AppShell';
import { ProviderLogo } from '../ProviderLogo';
import { StatusBadge } from '../StatusBadge';

interface NativeVaultViewProps {
  workspace: WorkspacePayload;
  onNavigate: (section: NavSection) => void;
  onCreateFolder: (payload: { name: string; parent_path: string }) => Promise<unknown>;
  onUploadNativeFile: (payload: {
    name: string;
    folder_path: string;
    mime_type: string;
    content_base64?: string;
  }) => Promise<unknown>;
  onDeleteNativeFile: (fileId: string) => Promise<unknown>;
  onDownloadFile: (url: string, fallbackFileName: string) => Promise<void>;
}

export function NativeVaultView({
  workspace,
  onNavigate,
  onCreateFolder,
  onUploadNativeFile,
  onDeleteNativeFile,
  onDownloadFile,
}: NativeVaultViewProps) {
  const { entitlements, native_storage } = workspace;
  const [activeFolder, setActiveFolder] = useState('/');
  const [newFolderName, setNewFolderName] = useState('');
  const [uploadName, setUploadName] = useState('');
  const [uploadFileObj, setUploadFileObj] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const visibleFiles = useMemo(
    () =>
      native_storage.files.filter(
        (f) => activeFolder === '/' || f.folder_path === activeFolder,
      ),
    [native_storage.files, activeFolder],
  );

  async function handleFolderCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      await onCreateFolder({ name: newFolderName.trim(), parent_path: activeFolder });
      setFeedback({ tone: 'success', text: `Created folder "${newFolderName.trim()}" in My Sky Vault Storage.` });
      setNewFolderName('');
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Unable to create folder' });
    } finally {
      setBusy(false);
    }
  }

  async function handleNativeUpload(e: React.FormEvent) {
    e.preventDefault();
    const finalName = uploadName.trim() || uploadFileObj?.name || '';
    if (!finalName) {
      setFeedback({ tone: 'error', text: 'Select a file or provide a filename to upload.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      let contentBase64: string | undefined;
      if (uploadFileObj) {
        const buf = await uploadFileObj.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        contentBase64 = btoa(binary);
      }
      await onUploadNativeFile({
        name: finalName,
        folder_path: activeFolder,
        mime_type: uploadFileObj?.type || 'application/octet-stream',
        content_base64: contentBase64,
      });
      setUploadName('');
      setUploadFileObj(null);
      setFeedback({
        tone: 'success',
        text: `Stored "${finalName}" inside My Sky Vault Storage with SHA-256 verification.`,
      });
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Upload failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(fileId: string, name: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await onDeleteNativeFile(fileId);
      setFeedback({ tone: 'success', text: `Removed "${name}" from My Sky Vault Storage.` });
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Delete failed' });
    } finally {
      setBusy(false);
    }
  }

  const statusTone =
    native_storage.subscription_status === 'active'
      ? 'success'
      : native_storage.subscription_status === 'grace_period'
        ? 'warning'
        : native_storage.subscription_status === 'free'
          ? 'warning'
          : 'error';

  const statusLabel =
    native_storage.subscription_status === 'active'
      ? 'Active Paid Allocation'
      : native_storage.subscription_status === 'grace_period'
        ? 'Grace Period Active'
        : native_storage.subscription_status === 'expired'
          ? 'Expired (Read-Only Retention)'
          : native_storage.subscription_status === 'cancelled'
            ? 'Cancelled (Read-Only Retention)'
            : 'Free Tier (0 GB Native)';

  return (
    <div className="space-y-6">
      {/* Native Storage Hero Summary */}
      <section className="sv-hero-card rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4">
            <ProviderLogo provider="sky_vault" size="lg" />
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold font-display text-[var(--sv-heading)]">
                  My Sky Vault Storage
                </h2>
                <StatusBadge compact tone={statusTone} label={statusLabel} />
              </div>
              <p className="text-xs text-[var(--sv-text-secondary)] max-w-2xl">
                Sky Vault's native lossless storage compartment — completely separate from your{' '}
                <strong className="text-[var(--sv-text)]">
                  {entitlements.connected_accounts_count} connected external cloud accounts
                </strong>
                . Every file is checksum-verified on disk.
              </p>
            </div>
          </div>

          <div className="text-right tabular-nums">
            <div className="text-2xl font-bold font-display text-[var(--sv-heading)]">
              {native_storage.total_quota_bytes > 0
                ? `${formatBytes(native_storage.used_bytes)} / ${formatBytes(native_storage.total_quota_bytes)}`
                : entitlements.has_native_vault_access
                  ? formatBytes(native_storage.used_bytes)
                  : '0 GB Included'}
            </div>
            <div className="text-xs text-[var(--sv-text-secondary)]">
              {native_storage.total_quota_bytes > 0
                ? `${formatBytes(native_storage.remaining_bytes)} remaining (${native_storage.usage_percent}% used)`
                : 'Upgrade to Premium (100 GB) or Premium Plus (500 GB)'}
            </div>
          </div>
        </div>

        {native_storage.total_quota_bytes > 0 && (
          <div className="space-y-1">
            <div className="h-2.5 w-full rounded-full bg-[var(--sv-input-bg)] overflow-hidden">
              <div
                className={`h-full ${
                  native_storage.over_quota ? 'bg-[var(--sv-error-fill)]' : 'bg-[var(--sv-accent)]'
                }`}
                style={{ width: `${Math.min(100, Math.max(2, native_storage.usage_percent))}%` }}
              />
            </div>
          </div>
        )}

        {(native_storage.over_quota ||
          native_storage.subscription_status === 'grace_period' ||
          native_storage.subscription_status === 'expired' ||
          native_storage.subscription_status === 'cancelled') && (
          <div className="rounded-xl border border-[var(--sv-warning-fill)]/40 bg-[var(--sv-warning-bg)] p-4 text-xs text-[var(--sv-warning)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2 max-w-2xl">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <div className="font-semibold">Preservation & Grace Policy Active</div>
                <p>
                  {entitlements.retention_policy_summary} Your existing native files remain downloadable below; new uploads are paused until your paid allocation is active.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('plans')}
              className="sv-primary-btn px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap"
            >
              Renew / Manage Plan
            </button>
          </div>
        )}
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

      {/* Upgrade Gate when Free plan and no preserved files */}
      {!entitlements.has_native_vault_access && native_storage.files.length === 0 ? (
        <section className="sv-card rounded-xl p-6 grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
          <div className="md:col-span-8 space-y-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--sv-accent-link)]">
              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Dedicated Native Sky Vault Storage</span>
            </div>
            <h3 className="text-base font-bold font-display text-[var(--sv-heading)]">
              Free accounts manage up to {entitlements.max_cloud_accounts} external clouds — Paid plans unlock native Sky Vault Storage
            </h3>
            <p className="text-xs text-[var(--sv-text-secondary)]">
              Premium includes 100 GB of dedicated lossless Sky Vault storage plus {workspace.plans.find((p) => p.id === 'premium')?.max_cloud_accounts ?? 15} connected external accounts. Premium Plus expands to 500 GB and {workspace.plans.find((p) => p.id === 'premium_plus')?.max_cloud_accounts ?? 30} connected accounts.
            </p>
          </div>
          <div className="md:col-span-4 flex md:justify-end">
            <button
              type="button"
              onClick={() => onNavigate('plans')}
              className="sv-primary-btn inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs font-semibold"
            >
              <span>Unlock Sky Vault Storage</span>
              <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </section>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Folders & Upload Controls */}
          <div className="lg:col-span-4 space-y-4">
            <div className="sv-card rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold font-display text-[var(--sv-heading)]">
                <HardDrive className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
                <span>Vault Folders</span>
              </div>

              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => setActiveFolder('/')}
                  className={`w-full text-left px-3 py-2 rounded-lg text-xs font-mono transition-colors ${
                    activeFolder === '/'
                      ? 'bg-[var(--sv-selected-bg)] text-[var(--sv-heading)] font-semibold border border-[var(--sv-accent)]'
                      : 'border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)]'
                  }`}
                >
                  / (All Native Files · {native_storage.files.length})
                </button>
                {native_storage.folders.map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    onClick={() => setActiveFolder(folder.path)}
                    className={`w-full text-left px-3 py-2 rounded-lg text-xs font-mono transition-colors ${
                      activeFolder === folder.path
                        ? 'bg-[var(--sv-selected-bg)] text-[var(--sv-heading)] font-semibold border border-[var(--sv-accent)]'
                        : 'border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)]'
                    }`}
                  >
                    {folder.path}
                  </button>
                ))}
              </div>

              {entitlements.has_native_vault_access && (
                <form onSubmit={handleFolderCreate} className="pt-2 border-t border-[var(--sv-border)] flex gap-2">
                  <input
                    type="text"
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    placeholder="New folder name..."
                    aria-label="New folder name"
                    className="flex-1 px-3 py-1.5 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs text-[var(--sv-text)]"
                  />
                  <button
                    type="submit"
                    disabled={busy || !newFolderName.trim()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)] disabled:opacity-50"
                  >
                    <FolderPlus className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
                    <span>Add</span>
                  </button>
                </form>
              )}
            </div>

            {entitlements.has_native_vault_access && (
              <form onSubmit={handleNativeUpload} className="sv-card rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold font-display text-[var(--sv-heading)]">
                  <Upload className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
                  <span>Upload to {activeFolder}</span>
                </div>
                <input
                  type="file"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setUploadFileObj(f);
                    if (f && !uploadName) setUploadName(f.name);
                  }}
                  className="w-full text-xs text-[var(--sv-text-secondary)] file:mr-2 file:py-1.5 file:px-3 file:rounded-md file:border file:border-[var(--sv-border)] file:bg-[var(--sv-input-bg)] file:text-[var(--sv-text)]"
                />
                <input
                  type="text"
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  placeholder="Filename (e.g. Vault_Archive.pdf)"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs text-[var(--sv-text)]"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full sv-primary-btn py-2.5 px-4 rounded-lg text-xs font-semibold disabled:opacity-60"
                >
                  {busy ? 'Storing & Hashing...' : 'Store in Sky Vault'}
                </button>
              </form>
            )}
          </div>

          {/* Native Files Table & Recent Activity */}
          <div className="lg:col-span-8 space-y-4">
            <div className="sv-card rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--sv-border)] flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
                    Native Vault Files ({visibleFiles.length})
                  </h3>
                  <p className="text-xs text-[var(--sv-text-secondary)]">
                    Folder: <code className="font-mono">{activeFolder}</code> · Real SHA-256 disk storage
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-xs text-[var(--sv-success)] font-medium">
                  <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                  <span>Lossless Synced</span>
                </span>
              </div>

              {visibleFiles.length === 0 ? (
                <div className="p-8 text-center space-y-1 text-xs text-[var(--sv-text-secondary)]">
                  <p className="font-semibold text-[var(--sv-heading)]">No files in {activeFolder} yet</p>
                  <p>Upload a file on the left to store it directly inside your dedicated Sky Vault allocation.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--sv-border)] text-xs text-[var(--sv-text-secondary)]">
                        <th className="py-2.5 px-4 font-medium">File</th>
                        <th className="py-2.5 px-3 font-medium">Folder & Checksum</th>
                        <th className="py-2.5 px-3 font-medium text-right">Size</th>
                        <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--sv-border)] text-sm">
                      {visibleFiles.map((file) => (
                        <tr key={file.id} className="hover:bg-[var(--sv-surface-muted)]/60">
                          <td className="py-3 px-4">
                            <div className="font-medium text-[var(--sv-text)]">{file.name}</div>
                            <div className="text-[11px] text-[var(--sv-text-secondary)]">
                              {file.mime_type} · {formatDateTime(file.modified_at)}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-xs">
                            <div className="font-mono text-[var(--sv-text)]">{file.folder_path}</div>
                            <div className="font-mono text-[11px] text-[var(--sv-text-secondary)]">
                              {file.sha256_checksum.slice(0, 18)}...
                            </div>
                          </td>
                          <td className="py-3 px-3 text-xs text-right tabular-nums">
                            {formatBytes(file.size_bytes)}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={async () => {
                                  setFeedback(null);
                                  try {
                                    await onDownloadFile(
                                      `/api/native-storage/files/${encodeURIComponent(file.id)}/download`,
                                      file.name,
                                    );
                                  } catch (err) {
                                    setFeedback({
                                      tone: 'error',
                                      text: err instanceof Error ? err.message : 'Download failed',
                                    });
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs font-medium text-[var(--sv-accent-link)] hover:bg-[var(--sv-surface-muted)] disabled:opacity-60"
                              >
                                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Download</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDelete(file.id, file.name)}
                                aria-label={`Delete ${file.name}`}
                                className="p-1.5 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-error)] hover:bg-[var(--sv-error-bg)]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {native_storage.recent_activity.length > 0 && (
              <div className="sv-card rounded-xl p-5 space-y-3">
                <h3 className="text-sm font-semibold font-display text-[var(--sv-heading)]">
                  Recent Native Vault Activity
                </h3>
                <div className="divide-y divide-[var(--sv-border)] text-xs">
                  {native_storage.recent_activity.slice(0, 6).map((act) => (
                    <div key={act.id} className="py-2 flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--sv-text)]">{act.action}</span>
                      <span className="text-[var(--sv-text-secondary)] tabular-nums">
                        {formatDateTime(act.created_at)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
