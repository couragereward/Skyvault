import {
  AlertTriangle,
  ArrowUpRight,
  Compass,
  FolderKanban,
  HardDrive,
  HardDriveDownload,
  History,
  Upload,
} from 'lucide-react';
import type { PooledStatePayload } from '../../hooks/useWorkspace';
import {
  DRAWER_LABELS,
  PROVIDER_LABELS,
  formatBytes,
  formatDateTime,
  resolvePooledDisplayName,
} from '../../lib/constants';
import type { WorkspacePayload } from '../../types/skyvault';
import type { NavSection } from '../AppShell';
import { ProviderLogo } from '../ProviderLogo';
import { StatusBadge } from '../StatusBadge';

interface DashboardViewProps {
  workspace: WorkspacePayload;
  pooledState: PooledStatePayload | null;
  onNavigate: (section: NavSection) => void;
  onQuickUpload: () => void;
}

export function DashboardView({
  workspace,
  pooledState,
  onNavigate,
  onQuickUpload,
}: DashboardViewProps) {
  const { entitlements, native_storage } = workspace;
  const pooledAccounts = pooledState?.accounts ?? [];
  const pooledFiles = pooledState?.files ?? [];
  const pooledSummary = pooledState?.summary;

  const totalPoolQuota = pooledSummary?.totalQuotaBytes ?? 0;
  const totalPoolUsed = pooledSummary?.totalUsedBytes ?? 0;
  const totalPoolFree = pooledSummary?.totalFreeBytes ?? 0;
  const activePooledCount = pooledSummary?.activeAccountCount ?? 0;

  const activeVaultFiles = workspace.files.filter((f) => !f.is_trashed);
  const combinedFileCount = pooledFiles.length + activeVaultFiles.length;
  const verifiedCount =
    pooledFiles.filter((f) => f.status === 'active').length +
    activeVaultFiles.filter((f) => f.backup_status === 'verified').length;

  const warnings = [
    ...(entitlements.limit_exceeded
      ? [
          {
            id: 'limit-exceeded',
            title: `Connected Account Limit Exceeded (${entitlements.connected_accounts_count} / ${entitlements.max_cloud_accounts})`,
            detail: `Your ${entitlements.plan_name} plan permits ${entitlements.max_cloud_accounts} connected accounts. Existing accounts remain accessible, and adding new accounts is paused until you upgrade or disconnect ${entitlements.excess_account_count} account(s).`,
            tone: 'warning' as const,
            actionLabel: 'Manage / Upgrade',
            target: 'plans' as NavSection,
          },
        ]
      : []),
    ...pooledAccounts
      .filter((a) => a.status === 'full' || a.status === 'error' || a.status === 'unavailable')
      .map((a) => ({
        id: a.id,
        title: `${resolvePooledDisplayName(a.provider, a.preset)} (${a.label})`,
        detail:
          a.statusMessage ||
          (a.status === 'full'
            ? 'Account quota reached; new uploads automatically overflow to the next account.'
            : 'Connection check requires attention.'),
        tone: a.status === 'full' ? ('warning' as const) : ('error' as const),
        actionLabel: 'Manage Account',
        target: 'accounts' as NavSection,
      })),
    ...workspace.backup_runs
      .filter((r) => r.status === 'failed')
      .map((r) => ({
        id: r.id,
        title: `Failed Backup · ${r.device_name}`,
        detail: r.error_message || 'Backup verification failed.',
        tone: 'error' as const,
        actionLabel: 'Inspect Backups',
        target: 'backups' as NavSection,
      })),
  ];

  const recentPooled = [...pooledFiles]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 6);

  return (
    <div className="space-y-6">
      {/* Top Separated KPI Cards: Unified Pooled Drive vs My Sky Vault Storage */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 sv-hero-card rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-medium text-[var(--sv-text-secondary)]">
                Unified Pooled Cloud Drive ({entitlements.connected_accounts_count} / {entitlements.max_cloud_accounts} Accounts)
              </p>
              <div className="mt-1 flex flex-wrap items-baseline gap-3">
                <span className="text-2xl sm:text-3xl font-bold font-display tabular-nums text-[var(--sv-heading)]">
                  {formatBytes(totalPoolFree)} free
                </span>
                <span className="text-sm text-[var(--sv-text-secondary)] tabular-nums">
                  {formatBytes(totalPoolUsed)} used of {formatBytes(totalPoolQuota)} across{' '}
                  {activePooledCount} active pooled account(s)
                </span>
              </div>
            </div>
            <StatusBadge
              tone={warnings.some((w) => w.tone === 'error') ? 'warning' : 'success'}
              label={`${verifiedCount} of ${combinedFileCount} files verified`}
            />
          </div>

          <p className="text-xs text-[var(--sv-text-secondary)]">
            Files upload to your highest-priority linked account with space and automatically continue to the next account when full. Connect S3-compatible providers, MEGA, WebDAV, or SFTP using encrypted credentials.
          </p>

          {/* Quick Actions */}
          <div className="flex flex-wrap gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => onNavigate('discover')}
              className="sv-primary-btn inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap"
            >
              <Compass className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Discover & Connect Storage</span>
            </button>
            <button
              type="button"
              onClick={onQuickUpload}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)] transition-colors whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
              <span>Upload File</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('drawers')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)] transition-colors whitespace-nowrap"
            >
              <FolderKanban className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
              <span>Organise Drawers</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('recovery')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)] transition-colors whitespace-nowrap"
            >
              <HardDriveDownload className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
              <span>Restore Files</span>
            </button>
          </div>
        </div>

        {/* Native Sky Vault Storage Card (Strictly Separate) */}
        <div className="lg:col-span-5 sv-card rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ProviderLogo provider="sky_vault" size="sm" />
                <span className="text-xs font-semibold text-[var(--sv-heading)]">
                  My Sky Vault Storage (Native)
                </span>
              </div>
              <span className="text-xs font-semibold text-[var(--sv-accent-link)]">
                {entitlements.plan_name} Plan
              </span>
            </div>

            <div className="text-2xl font-bold font-display tabular-nums text-[var(--sv-heading)]">
              {native_storage.total_quota_bytes > 0
                ? `${formatBytes(native_storage.used_bytes)} / ${formatBytes(native_storage.total_quota_bytes)}`
                : entitlements.has_native_vault_access
                  ? formatBytes(native_storage.used_bytes)
                  : '0 GB Included'}
            </div>

            <p className="text-xs text-[var(--sv-text-secondary)]">
              {entitlements.has_native_vault_access
                ? 'Dedicated native lossless Sky Vault storage compartment — completely independent of your free linked accounts.'
                : `Free plan includes up to ${entitlements.max_cloud_accounts} external connected accounts and 0 GB native storage. Upgrade for 100 GB or 500 GB native Sky Vault storage.`}
            </p>
          </div>

          {native_storage.total_quota_bytes > 0 ? (
            <div className="space-y-2">
              <div className="h-2 w-full rounded-full bg-[var(--sv-input-bg)] overflow-hidden">
                <div
                  className={`h-full ${
                    native_storage.over_quota ? 'bg-[var(--sv-error-fill)]' : 'bg-[var(--sv-accent)]'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(2, native_storage.usage_percent))}%` }}
                />
              </div>
              <div className="flex justify-between text-xs text-[var(--sv-text-secondary)] tabular-nums">
                <span>{formatBytes(native_storage.remaining_bytes)} remaining</span>
                <button
                  type="button"
                  onClick={() => onNavigate('native_vault')}
                  className="text-[var(--sv-accent-link)] font-semibold hover:underline"
                >
                  Open My Sky Vault →
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onNavigate('plans')}
                className="sv-primary-btn inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold"
              >
                <span>Unlock 100 GB & 500 GB Plans</span>
                <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('native_vault')}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)]"
              >
                <HardDrive className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
                <span>Inspect Vault</span>
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Warnings */}
      {warnings.length > 0 && (
        <section
          aria-label="Storage and connection warnings"
          className="sv-card rounded-xl p-5 space-y-3"
        >
          <div className="flex items-center gap-2 text-sm font-semibold font-display text-[var(--sv-heading)]">
            <AlertTriangle className="w-4 h-4 text-[var(--sv-warning)]" aria-hidden="true" />
            <span>Attention Required ({warnings.length})</span>
          </div>
          <div className="divide-y divide-[var(--sv-border)]">
            {warnings.map((w) => (
              <div
                key={w.id}
                className="py-3 first:pt-1 last:pb-0 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-[var(--sv-text)]">{w.title}</span>
                    <StatusBadge
                      compact
                      tone={w.tone}
                      label={w.tone === 'error' ? 'Action Required' : 'Warning'}
                    />
                  </div>
                  <p className="text-xs text-[var(--sv-text-secondary)]">{w.detail}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate(w.target)}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)] transition-colors whitespace-nowrap"
                >
                  {w.actionLabel}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Linked Pooled Accounts Strip */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
            Pooled Storage Accounts ({entitlements.connected_accounts_count} / {entitlements.max_cloud_accounts} Slots Used)
          </h2>
          <div className="flex items-center gap-3 text-xs">
            <button
              type="button"
              onClick={() => onNavigate('discover')}
              className="font-semibold text-[var(--sv-accent-link)] hover:underline"
            >
              + Connect Account
            </button>
            <button
              type="button"
              onClick={() => onNavigate('accounts')}
              className="font-semibold text-[var(--sv-accent-link)] hover:underline"
            >
              Manage Pool
            </button>
          </div>
        </div>

        {pooledAccounts.length === 0 ? (
          <div className="sv-card rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-[var(--sv-heading)]">
                Link your first free cloud storage account
              </div>
              <p className="text-xs text-[var(--sv-text-secondary)]">
                Add Cloudflare R2, Backblaze B2, Storj, Tigris, MEGA, WebDAV, or SFTP to build your combined storage pool.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('discover')}
              className="sv-primary-btn px-4 py-2 rounded-lg text-xs font-semibold"
            >
              Discover Providers
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {pooledAccounts.map((acc) => {
              const pct =
                acc.quotaBytes > 0
                  ? Math.min(100, Math.round((acc.usedBytes / acc.quotaBytes) * 100))
                  : 0;
              const tone =
                acc.status === 'active'
                  ? 'success'
                  : acc.status === 'full' || acc.status === 'disabled'
                    ? 'warning'
                    : 'error';
              const statusText =
                acc.status === 'active'
                  ? 'Active'
                  : acc.status === 'full'
                    ? 'Full'
                    : acc.status === 'disabled'
                      ? 'Paused'
                      : 'Error';
              return (
                <div key={acc.id} className="sv-card rounded-xl p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ProviderLogo provider={acc.preset ?? acc.provider} size="sm" />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[var(--sv-heading)] truncate">
                          #{acc.priority} · {acc.label}
                        </div>
                        <div className="text-xs text-[var(--sv-text-secondary)] truncate">
                          {resolvePooledDisplayName(acc.provider, acc.preset)}
                        </div>
                      </div>
                    </div>
                    <StatusBadge compact tone={tone} label={statusText} />
                  </div>

                  <div className="space-y-1.5">
                    <div className="h-2 w-full rounded-full bg-[var(--sv-input-bg)] overflow-hidden">
                      <div
                        className={`h-full ${
                          tone === 'error'
                            ? 'bg-[var(--sv-error-fill)]'
                            : tone === 'warning'
                              ? 'bg-[var(--sv-warning-fill)]'
                              : 'bg-[var(--sv-success-fill)]'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs text-[var(--sv-text-secondary)] tabular-nums">
                      <span>
                        {formatBytes(acc.usedBytes)} / {formatBytes(acc.quotaBytes)}
                      </span>
                      <span>{formatBytes(acc.freeBytes)} free</span>
                    </div>
                  </div>

                  <div className="text-xs text-[var(--sv-text-secondary)] flex items-center justify-between pt-1 border-t border-[var(--sv-border)]">
                    <span>Last sync</span>
                    <span className="tabular-nums">{formatDateTime(acc.lastSyncedAt)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Recent Files + Recent Backup Activity */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 sv-card rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--sv-border)] flex items-center justify-between">
            <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Recent Pooled & Vault Files
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('drawers')}
              className="text-xs font-semibold text-[var(--sv-accent-link)] hover:underline"
            >
              Open Drawers
            </button>
          </div>
          {recentPooled.length === 0 && activeVaultFiles.length === 0 ? (
            <div className="p-6 text-xs text-[var(--sv-text-secondary)]">
              No files uploaded yet. Use Upload File to store files seamlessly across your connected pool.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--sv-border)] text-xs text-[var(--sv-text-secondary)]">
                    <th className="py-2.5 px-4 font-medium">File</th>
                    <th className="py-2.5 px-3 font-medium">Account</th>
                    <th className="py-2.5 px-3 font-medium text-right">Size</th>
                    <th className="py-2.5 px-4 font-medium text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--sv-border)] text-sm">
                  {recentPooled.map((file) => (
                    <tr key={file.id} className="hover:bg-[var(--sv-surface-muted)]/60">
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-[var(--sv-text)] truncate max-w-[210px]">
                          {file.name}
                        </div>
                        <div className="text-xs text-[var(--sv-text-secondary)]">
                          {DRAWER_LABELS[file.drawerSlug]}
                          {file.isChunked ? ` · ${file.chunkCount} chunks` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-xs text-[var(--sv-text-secondary)]">
                        <div className="text-[var(--sv-text)]">{file.accountLabel}</div>
                        {file.hasReplica && file.replicaAccountLabel && (
                          <div className="text-[11px]">Replica: {file.replicaAccountLabel}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-right tabular-nums text-[var(--sv-text)]">
                        {formatBytes(file.size)}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <StatusBadge
                          compact
                          tone={file.status === 'active' ? 'success' : 'warning'}
                          label={file.status === 'active' ? 'Verified' : 'Unavailable'}
                        />
                      </td>
                    </tr>
                  ))}
                  {recentPooled.length < 6 &&
                    activeVaultFiles.slice(0, 6 - recentPooled.length).map((file) => (
                      <tr key={file.id} className="hover:bg-[var(--sv-surface-muted)]/60">
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-[var(--sv-text)] truncate max-w-[210px]">
                            {file.name}
                          </div>
                          <div className="text-xs text-[var(--sv-text-secondary)]">
                            {DRAWER_LABELS[file.drawer_slug]} · v{file.version_number}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-xs text-[var(--sv-text-secondary)]">
                          <div className="text-[var(--sv-text)]">
                            {file.account_label || PROVIDER_LABELS[file.provider]}
                          </div>
                          <div className="truncate max-w-[160px] font-mono">{file.remote_path}</div>
                        </td>
                        <td className="py-2.5 px-3 text-xs text-right tabular-nums text-[var(--sv-text)]">
                          {formatBytes(file.size_bytes)}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <StatusBadge
                            compact
                            tone={file.backup_status === 'verified' ? 'success' : 'warning'}
                            label={file.backup_status === 'verified' ? 'Verified' : 'Check'}
                          />
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="xl:col-span-5 sv-card rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--sv-border)] flex items-center justify-between">
            <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Recent Backup Activity
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('backups')}
              className="text-xs font-semibold text-[var(--sv-accent-link)] hover:underline inline-flex items-center gap-1"
            >
              <History className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Manage Backups</span>
            </button>
          </div>
          <div className="divide-y divide-[var(--sv-border)]">
            {workspace.backup_runs.slice(0, 4).map((run) => {
              const tone =
                run.status === 'verified'
                  ? 'success'
                  : run.status === 'failed'
                    ? 'error'
                    : 'warning';
              const label =
                run.status === 'verified'
                  ? 'Backed up & verified'
                  : run.status === 'waiting_wifi'
                    ? 'Waiting for Wi-Fi'
                    : run.status === 'failed'
                      ? 'Failed'
                      : 'Running';
              return (
                <div key={run.id} className="p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-[var(--sv-text)] truncate">
                      {run.device_name}
                    </span>
                    <StatusBadge compact tone={tone} label={label} />
                  </div>
                  <div className="text-xs text-[var(--sv-text-secondary)] flex items-center justify-between tabular-nums">
                    <span>
                      {run.window_label} · {run.files_processed} files
                    </span>
                    <span>{formatDateTime(run.started_at)}</span>
                  </div>
                  {run.error_message && (
                    <p className="text-xs text-[var(--sv-error)]">{run.error_message}</p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
