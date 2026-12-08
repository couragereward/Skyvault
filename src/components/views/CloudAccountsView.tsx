import {
  AlertTriangle,
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Compass,
  HardDrive,
  Lock,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Unplug,
} from 'lucide-react';
import { useState } from 'react';
import type { PooledPresetsPayload, PooledStatePayload } from '../../hooks/useWorkspace';
import {
  PROVIDER_LABELS,
  formatBytes,
  formatDateTime,
  resolvePooledDisplayName,
} from '../../lib/constants';
import type { PooledAccountView, PooledUserSettings, WorkspacePayload } from '../../types/skyvault';
import type { NavSection } from '../AppShell';
import { ProviderLogo } from '../ProviderLogo';
import { StatusBadge } from '../StatusBadge';

const GB = 1024 * 1024 * 1024;

interface CloudAccountsViewProps {
  workspace: WorkspacePayload;
  pooledState: PooledStatePayload | null;
  pooledPresets: PooledPresetsPayload | null;
  onNavigate: (section: NavSection) => void;
  onUpdatePooledAccount: (payload: {
    accountId: string;
    label?: string;
    quotaBytes?: number;
    priority?: number;
    disabled?: boolean;
    move?: 'up' | 'down';
  }) => Promise<unknown>;
  onTestPooledAccount: (accountId: string) => Promise<{
    result: { ok: boolean; message: string };
  }>;
  onSyncPooledAccount: (accountId: string) => Promise<unknown>;
  onMigratePooledAccount: (accountId: string) => Promise<{
    migratedCount: number;
    failedCount: number;
  }>;
  onDisconnectPooledAccount: (accountId: string) => Promise<{
    filesRemovedFromIndex: number;
  }>;
  onSyncAllPooled: () => Promise<unknown>;
  onUpdatePooledSettings: (payload: Partial<PooledUserSettings>) => Promise<unknown>;
}

export function CloudAccountsView({
  workspace,
  pooledState,
  pooledPresets,
  onNavigate,
  onUpdatePooledAccount,
  onTestPooledAccount,
  onSyncPooledAccount,
  onMigratePooledAccount,
  onDisconnectPooledAccount,
  onSyncAllPooled,
  onUpdatePooledSettings,
}: CloudAccountsViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncAllBusy, setSyncAllBusy] = useState(false);
  const [editingQuotaId, setEditingQuotaId] = useState<string | null>(null);
  const [quotaInputGb, setQuotaInputGb] = useState('10');
  const [confirmDisconnect, setConfirmDisconnect] = useState<PooledAccountView | null>(null);
  const [showLegacyAccounts, setShowLegacyAccounts] = useState(false);
  const [message, setMessage] = useState<{
    tone: 'success' | 'error' | 'warning';
    text: string;
  } | null>(null);

  const { entitlements, feature_flags } = workspace;
  const pooledAccounts = pooledState?.accounts ?? [];
  const summary = pooledState?.summary;
  const legacyAccounts = workspace.cloud_accounts.filter(
    (a) => a.is_legacy || a.status === 'legacy',
  );
  const maxFreePerProvider =
    pooledPresets?.maxFreeAccountsPerProvider ?? summary?.maxFreeAccountsPerProvider ?? 1;
  const skyvaultS3Ready =
    pooledPresets?.skyvaultS3Configured ??
    summary?.skyvaultS3Configured ??
    feature_flags.skyvault_s3_configured;
  const hasPaidPlan =
    entitlements.has_native_vault_access &&
    (entitlements.subscription_status === 'active' ||
      entitlements.subscription_status === 'grace_period');

  async function handleTest(acc: PooledAccountView) {
    setBusyId(acc.id);
    setMessage(null);
    try {
      const res = await onTestPooledAccount(acc.id);
      setMessage({
        tone: res.result.ok ? 'success' : 'error',
        text: res.result.message,
      });
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Probe failed',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleSync(acc: PooledAccountView) {
    setBusyId(acc.id);
    setMessage(null);
    try {
      await onSyncPooledAccount(acc.id);
      setMessage({
        tone: 'success',
        text: `Synced usage for ${acc.label}.`,
      });
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Sync failed',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveQuota(acc: PooledAccountView) {
    const gb = Number.parseFloat(quotaInputGb);
    if (!Number.isFinite(gb) || gb <= 0) {
      setMessage({ tone: 'error', text: 'Enter a positive quota in GB.' });
      return;
    }
    setBusyId(acc.id);
    setMessage(null);
    try {
      await onUpdatePooledAccount({
        accountId: acc.id,
        quotaBytes: Math.round(gb * GB),
      });
      setEditingQuotaId(null);
      setMessage({
        tone: 'success',
        text: `Updated usable quota for ${acc.label} to ${gb} GB.`,
      });
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to update quota',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleMigrateAndDisconnect(acc: PooledAccountView) {
    setBusyId(acc.id);
    setMessage(null);
    try {
      const mig = await onMigratePooledAccount(acc.id);
      if (mig.failedCount > 0) {
        setMessage({
          tone: 'warning',
          text: `Migrated ${mig.migratedCount} file(s), but ${mig.failedCount} file(s) could not migrate (other accounts may be full). Account kept connected so files remain safe.`,
        });
        return;
      }
      await onDisconnectPooledAccount(acc.id);
      setMessage({
        tone: 'success',
        text: `Migrated ${mig.migratedCount} file(s) to remaining pool accounts and disconnected ${acc.label}.`,
      });
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Migration failed',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmDisconnect(acc: PooledAccountView) {
    setBusyId(acc.id);
    setMessage(null);
    try {
      const res = await onDisconnectPooledAccount(acc.id);
      setConfirmDisconnect(null);
      setMessage({
        tone: 'success',
        text: `Disconnected ${acc.label} (${res.filesRemovedFromIndex} index entries removed). Your files inside the external provider account remain untouched.`,
      });
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Disconnect failed',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleSyncAll() {
    setSyncAllBusy(true);
    setMessage(null);
    try {
      await onSyncAllPooled();
      setMessage({
        tone: 'success',
        text: 'Completed quota sync across all linked storage accounts.',
      });
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Sync all failed',
      });
    } finally {
      setSyncAllBusy(false);
    }
  }

  async function handleToggleSetting(key: keyof PooledUserSettings, value: boolean) {
    setMessage(null);
    try {
      await onUpdatePooledSettings({ [key]: value });
      setMessage({
        tone: 'success',
        text:
          key === 'replicationEnabled'
            ? `Cross-provider file replication ${value ? 'enabled' : 'disabled'}.`
            : `Sky Vault Paid S3 overflow ${value ? 'enabled' : 'disabled'}.`,
      });
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to update pool settings',
      });
    }
  }

  return (
    <div className="space-y-6">
      {/* Unified Pool Header */}
      <div className="sv-hero-card rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
            Pooled Cloud Storage Accounts ({entitlements.connected_accounts_count} /{' '}
            {entitlements.max_cloud_accounts})
          </h2>
          <p className="text-xs text-[var(--sv-text-secondary)]">
            Files upload to the highest-priority account with enough free space and automatically overflow down the list. Free-tier account limits are enforced per provider (default {maxFreePerProvider} per provider) and by your{' '}
            <strong className="text-[var(--sv-text)]">{entitlements.plan_name}</strong> plan ({entitlements.max_cloud_accounts} total slots).
          </p>
          {summary && (
            <div className="pt-1 text-xs font-medium text-[var(--sv-heading)] tabular-nums">
              Combined Pool: {formatBytes(summary.totalFreeBytes)} free ·{' '}
              {formatBytes(summary.totalUsedBytes)} used of {formatBytes(summary.totalQuotaBytes)}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center gap-1.5 text-xs text-[var(--sv-text)] font-medium">
            <Lock className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
            <span>AES-256-GCM Encrypted</span>
          </div>
          {pooledAccounts.length > 0 && (
            <button
              type="button"
              disabled={syncAllBusy}
              onClick={() => void handleSyncAll()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)] disabled:opacity-60"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
              <span>{syncAllBusy ? 'Syncing...' : 'Sync All Quotas'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('discover')}
            className="sv-primary-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold"
          >
            <Compass className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Discover & Connect More</span>
          </button>
        </div>
      </div>

      {/* Pool Replication & Paid Overflow Controls */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="sv-card rounded-xl p-4 flex items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--sv-heading)]">
              <Sliders className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
              <span>Optional Cross-Provider Replication</span>
            </div>
            <p className="text-xs text-[var(--sv-text-secondary)]">
              When enabled and another linked account has space, uploads store an automatic secondary replica copy so downloads survive single-provider outages.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              void handleToggleSetting(
                'replicationEnabled',
                !(summary?.settings.replicationEnabled ?? false),
              )
            }
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap ${
              summary?.settings.replicationEnabled
                ? 'sv-primary-btn'
                : 'border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)]'
            }`}
          >
            {summary?.settings.replicationEnabled ? 'Enabled' : 'Disabled'}
          </button>
        </div>

        <div className="sv-card rounded-xl p-4 flex items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--sv-heading)]">
              <HardDrive className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
              <span>SkyVault Paid S3 Overflow</span>
            </div>
            <p className="text-xs text-[var(--sv-text-secondary)]">
              {!skyvaultS3Ready
                ? 'Admin configuration needed (SKYVAULT_S3_ENDPOINT / BUCKET / ACCESS_KEY / SECRET_KEY) before SkyVault Paid S3 overflow is available.'
                : !hasPaidPlan
                  ? 'Available only to active Premium or Premium Plus subscribers after free linked accounts fill up.'
                  : 'Use your paid Sky Vault S3 allocation automatically after external free accounts fill up.'}
            </p>
          </div>
          {skyvaultS3Ready && hasPaidPlan ? (
            <button
              type="button"
              onClick={() =>
                void handleToggleSetting(
                  'skyvaultOverflowEnabled',
                  !(summary?.settings.skyvaultOverflowEnabled ?? false),
                )
              }
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap ${
                summary?.settings.skyvaultOverflowEnabled
                  ? 'sv-primary-btn'
                  : 'border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)]'
              }`}
            >
              {summary?.settings.skyvaultOverflowEnabled ? 'Active' : 'Enable'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('plans')}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-accent-link)] whitespace-nowrap"
            >
              {hasPaidPlan ? 'Setup Info' : 'Upgrade Plan'}
            </button>
          )}
        </div>
      </section>

      {entitlements.limit_exceeded && (
        <div
          role="status"
          className="rounded-xl border border-[var(--sv-warning-fill)]/40 bg-[var(--sv-warning-bg)] p-4 text-xs text-[var(--sv-warning)] flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2 max-w-2xl">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              You have <strong>{entitlements.connected_accounts_count}</strong> connected accounts while your{' '}
              {entitlements.plan_name} tier allows <strong>{entitlements.max_cloud_accounts}</strong>. Existing accounts remain accessible, and new connections are paused until you upgrade or disconnect {entitlements.excess_account_count} account(s).
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('plans')}
            className="sv-primary-btn px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap"
          >
            Upgrade Plan
          </button>
        </div>
      )}

      {message && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs font-medium ${
            message.tone === 'success'
              ? 'border-[var(--sv-success-fill)]/30 bg-[var(--sv-success-bg)] text-[var(--sv-success)]'
              : message.tone === 'warning'
                ? 'border-[var(--sv-warning-fill)]/30 bg-[var(--sv-warning-bg)] text-[var(--sv-warning)]'
                : 'border-[var(--sv-error-fill)]/30 bg-[var(--sv-error-bg)] text-[var(--sv-error)]'
          }`}
        >
          {message.text}
        </div>
      )}

      {/* Pooled Accounts Priority Grid */}
      {pooledAccounts.length === 0 ? (
        <div className="sv-card rounded-xl p-8 text-center space-y-3">
          <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
            No pooled storage accounts linked yet
          </h3>
          <p className="text-xs text-[var(--sv-text-secondary)] max-w-lg mx-auto">
            Connect free storage accounts from Cloudflare R2, Backblaze B2, Storj, Tigris, MEGA, WebDAV, or SFTP using your own credentials. Sky Vault automatically routes uploads across them as one combined drive.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('discover')}
            className="sv-primary-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold"
          >
            <Compass className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Connect First Storage Account</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {pooledAccounts.map((acc, idx) => {
            const pct =
              acc.quotaBytes > 0
                ? Math.min(100, Math.round(((acc.usedBytes + acc.reservedBytes) / acc.quotaBytes) * 100))
                : 0;
            const tone =
              acc.status === 'active'
                ? 'success'
                : acc.status === 'full' || acc.status === 'disabled'
                  ? 'warning'
                  : 'error';
            const statusLabel =
              acc.status === 'active'
                ? 'Active'
                : acc.status === 'full'
                  ? 'Full'
                  : acc.status === 'disabled'
                    ? 'Paused'
                    : acc.status === 'unavailable'
                      ? 'Unavailable'
                      : 'Error';
            const displayProvider = resolvePooledDisplayName(acc.provider, acc.preset);
            const logoKey = acc.preset ?? acc.provider;
            const hintParts = Object.entries(acc.credentialHints)
              .map(([k, v]) => `${k}: ${v}`)
              .join(' · ');

            return (
              <div key={acc.id} className="sv-card rounded-xl p-5 flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <ProviderLogo provider={logoKey} size="md" />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[var(--sv-heading)] truncate">
                          #{acc.priority} · {acc.label}
                        </div>
                        <div className="text-xs text-[var(--sv-text-secondary)] truncate">
                          {displayProvider}
                          {hintParts ? ` · ${hintParts}` : ''}
                        </div>
                      </div>
                    </div>
                    <StatusBadge compact tone={tone} label={statusLabel} />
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
                    <div className="flex flex-wrap justify-between gap-2 text-xs text-[var(--sv-text-secondary)] tabular-nums">
                      <span>Used: {formatBytes(acc.usedBytes)}</span>
                      <span>Free: {formatBytes(acc.freeBytes)}</span>
                      <span>Quota: {formatBytes(acc.quotaBytes)}</span>
                    </div>
                  </div>

                  {editingQuotaId === acc.id && (
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="number"
                        step="0.5"
                        min="0.1"
                        value={quotaInputGb}
                        onChange={(e) => setQuotaInputGb(e.target.value)}
                        aria-label="Quota in GB"
                        className="w-28 px-2.5 py-1 rounded border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs font-mono"
                      />
                      <span className="text-xs text-[var(--sv-text-secondary)]">GB</span>
                      <button
                        type="button"
                        disabled={busyId === acc.id}
                        onClick={() => void handleSaveQuota(acc)}
                        className="sv-primary-btn px-3 py-1 rounded text-xs font-semibold"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingQuotaId(null)}
                        className="px-2.5 py-1 rounded text-xs border border-[var(--sv-border)] bg-[var(--sv-input-bg)]"
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {acc.statusMessage && (
                    <div className="text-xs text-[var(--sv-error)]">{acc.statusMessage}</div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--sv-text-secondary)] tabular-nums">
                    <span>
                      <span className="font-medium text-[var(--sv-text)]">Last Sync:</span>{' '}
                      {formatDateTime(acc.lastSyncedAt)}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] font-mono">
                      <ShieldCheck className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
                      Priority #{acc.priority}
                    </span>
                  </div>
                </div>

                <div className="pt-3 border-t border-[var(--sv-border)] flex flex-wrap items-center gap-2">
                  {acc.provider !== 'skyvault_paid' && (
                    <>
                      <button
                        type="button"
                        disabled={busyId === acc.id || idx === 0}
                        onClick={() =>
                          void onUpdatePooledAccount({ accountId: acc.id, move: 'up' })
                        }
                        title="Move priority up"
                        aria-label={`Move ${acc.label} priority up`}
                        className="p-1.5 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)] disabled:opacity-40"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busyId === acc.id || idx === pooledAccounts.length - 1}
                        onClick={() =>
                          void onUpdatePooledAccount({ accountId: acc.id, move: 'down' })
                        }
                        title="Move priority down"
                        aria-label={`Move ${acc.label} priority down`}
                        className="p-1.5 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)] disabled:opacity-40"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    disabled={busyId === acc.id}
                    onClick={() => void handleTest(acc)}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
                  >
                    Test
                  </button>

                  <button
                    type="button"
                    disabled={busyId === acc.id}
                    onClick={() => void handleSync(acc)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
                  >
                    <RefreshCw className="w-3 h-3 text-[var(--sv-accent-link)]" aria-hidden="true" />
                    <span>Sync</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setEditingQuotaId(acc.id);
                      setQuotaInputGb(String(Math.max(1, Math.round(acc.quotaBytes / GB))));
                    }}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
                  >
                    Edit Quota
                  </button>

                  <button
                    type="button"
                    disabled={busyId === acc.id}
                    onClick={() =>
                      void onUpdatePooledAccount({ accountId: acc.id, disabled: !acc.disabled })
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
                  >
                    {acc.disabled ? (
                      <>
                        <PlayCircle className="w-3.5 h-3.5 text-[var(--sv-success)]" aria-hidden="true" />
                        <span>Enable</span>
                      </>
                    ) : (
                      <>
                        <PauseCircle className="w-3.5 h-3.5 text-[var(--sv-warning)]" aria-hidden="true" />
                        <span>Disable</span>
                      </>
                    )}
                  </button>

                  {acc.provider !== 'skyvault_paid' && pooledAccounts.length > 1 && (
                    <button
                      type="button"
                      disabled={busyId === acc.id}
                      onClick={() => void handleMigrateAndDisconnect(acc)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
                    >
                      <ArrowRightLeft className="w-3 h-3 text-[var(--sv-accent-link)]" aria-hidden="true" />
                      <span>Migrate & Disconnect</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={busyId === acc.id}
                    onClick={() => setConfirmDisconnect(acc)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[var(--sv-error)] border border-[var(--sv-error)]/30 hover:bg-[var(--sv-error-bg)] ml-auto"
                  >
                    <Unplug className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Disconnect</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Read-Only Legacy Migrated OAuth Accounts Section */}
      {legacyAccounts.length > 0 && (
        <section className="sv-card rounded-xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowLegacyAccounts((v) => !v)}
            className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--sv-surface-muted)]/50"
          >
            <div>
              <h3 className="text-sm font-semibold font-display text-[var(--sv-heading)]">
                Legacy OAuth Connections ({legacyAccounts.length}) — Read-Only Notice
              </h3>
              <p className="text-xs text-[var(--sv-text-secondary)]">
                Previously linked OAuth provider records whose tokens were cleared during migration. Your files remain in your provider accounts.
              </p>
            </div>
            {showLegacyAccounts ? (
              <ChevronUp className="w-4 h-4 text-[var(--sv-text-secondary)]" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[var(--sv-text-secondary)]" />
            )}
          </button>

          {showLegacyAccounts && (
            <div className="divide-y divide-[var(--sv-border)] border-t border-[var(--sv-border)]">
              {legacyAccounts.map((acc) => (
                <div key={acc.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <ProviderLogo provider={acc.provider} size="sm" />
                    <div>
                      <div className="text-xs font-semibold text-[var(--sv-heading)]">
                        {acc.account_label} ({PROVIDER_LABELS[acc.provider]})
                      </div>
                      <div className="text-[11px] text-[var(--sv-text-secondary)]">
                        {acc.health_note}
                      </div>
                    </div>
                  </div>
                  <StatusBadge compact tone="warning" label="Legacy (Read-Only)" />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Disconnect Confirmation Modal */}
      {confirmDisconnect && (
        <div
          className="fixed inset-0 z-50 backdrop-blur-[2px] flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--sv-backdrop)' }}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="disconnect-modal-title"
        >
          <div className="sv-card w-full max-w-md rounded-2xl p-6 space-y-4">
            <h3
              id="disconnect-modal-title"
              className="text-base font-bold font-display text-[var(--sv-heading)]"
            >
              Disconnect {confirmDisconnect.label}?
            </h3>
            <p className="text-xs text-[var(--sv-text-secondary)] leading-relaxed">
              This removes Sky Vault's stored credentials and removes this account's entries from your unified file index.{' '}
              <strong className="text-[var(--sv-text)]">
                Your files inside {resolvePooledDisplayName(confirmDisconnect.provider, confirmDisconnect.preset)} itself are never deleted.
              </strong>
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmDisconnect(null)}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)]"
              >
                Keep Connected
              </button>
              <button
                type="button"
                disabled={busyId === confirmDisconnect.id}
                onClick={() => void handleConfirmDisconnect(confirmDisconnect)}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--sv-error-fill)] text-white"
              >
                {busyId === confirmDisconnect.id ? 'Disconnecting...' : 'Confirm Disconnect'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
