import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ExternalLink,
  KeyRound,
  Link2,
  Lock,
  Search,
  ShieldCheck,
  Sparkles,
  UserPlus,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type {
  PooledCredentialInput,
  PooledPresetsPayload,
  PooledProviderPresetInfo,
  PooledStatePayload,
} from '../../hooks/useWorkspace';
import { CAPABILITY_LABELS, CATEGORY_LABELS, formatBytes } from '../../lib/constants';
import type {
  ActiveCloudProvider,
  CloudProvider,
  PooledS3PresetId,
  ProviderCategory,
  StorageProviderDefinition,
  WorkspacePayload,
} from '../../types/skyvault';
import type { NavSection } from '../AppShell';
import { ProviderLogo } from '../ProviderLogo';
import { StatusBadge } from '../StatusBadge';

const RECENT_PROVIDERS_KEY = 'skyvault.recent_providers';
const GB = 1024 * 1024 * 1024;

const SEARCH_SUGGESTIONS = [
  'Cloudflare R2',
  'Backblaze B2',
  'Storj DCS',
  'Tigris Data',
  'MEGA',
  'WebDAV',
  'SFTP',
];

interface DiscoverStorageViewProps {
  workspace: WorkspacePayload;
  pooledState: PooledStatePayload | null;
  pooledPresets: PooledPresetsPayload | null;
  focusedProviderId?: CloudProvider | null;
  onConsumeFocusedProvider?: () => void;
  onNavigate: (section: NavSection) => void;
  onTestPooledConnection: (credentials: PooledCredentialInput) => Promise<{
    ok: boolean;
    message: string;
    detectedUsedBytes?: number;
    detectedTotalBytes?: number;
  }>;
  onConnectPooledAccount: (payload: {
    label: string;
    quotaBytes: number;
    credentials: PooledCredentialInput;
  }) => Promise<{
    warning: string | null;
    probeMessage: string;
  }>;
}

export function DiscoverStorageView({
  workspace,
  pooledState,
  pooledPresets,
  focusedProviderId,
  onConsumeFocusedProvider,
  onNavigate,
  onTestPooledConnection,
  onConnectPooledAccount,
}: DiscoverStorageViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | ProviderCategory>('all');
  const [recentIds, setRecentIds] = useState<ActiveCloudProvider[]>(() => {
    try {
      const raw = window.localStorage.getItem(RECENT_PROVIDERS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.slice(0, 6);
      }
    } catch {
      // Ignore storage access restrictions
    }
    return [];
  });

  const [detailProvider, setDetailProvider] = useState<StorageProviderDefinition | null>(null);
  const [detailTab, setDetailTab] = useState<'overview' | 'connect' | 'create'>('overview');

  // Credential connect form state
  const [accountLabel, setAccountLabel] = useState('');
  const [quotaGb, setQuotaGb] = useState('10');
  const [endpoint, setEndpoint] = useState('');
  const [region, setRegion] = useState('auto');
  const [bucket, setBucket] = useState('');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [webdavUrl, setWebdavUrl] = useState('');
  const [username, setUsername] = useState('');
  const [basePath, setBasePath] = useState('/skyvault');
  const [sftpHost, setSftpHost] = useState('');
  const [sftpPort, setSftpPort] = useState('22');
  const [privateKey, setPrivateKey] = useState('');

  const [probeBusy, setProbeBusy] = useState(false);
  const [connectBusy, setConnectBusy] = useState(false);
  const [bannerFeedback, setBannerFeedback] = useState<{
    tone: 'success' | 'error' | 'warning';
    text: string;
  } | null>(null);

  const { entitlements, providers } = workspace;
  const pooledAccounts = useMemo(() => pooledState?.accounts ?? [], [pooledState?.accounts]);
  const maxFreePerProvider =
    pooledPresets?.maxFreeAccountsPerProvider ??
    pooledState?.summary.maxFreeAccountsPerProvider ??
    1;
  const atAccountLimit = entitlements.connected_accounts_count >= entitlements.max_cloud_accounts;

  const presetById = useMemo(() => {
    const map = new Map<string, PooledProviderPresetInfo>();
    for (const p of pooledPresets?.presets ?? []) {
      map.set(p.id, p);
    }
    return map;
  }, [pooledPresets]);

  function recordRecentView(providerId: ActiveCloudProvider) {
    setRecentIds((prev) => {
      const next = [providerId, ...prev.filter((id) => id !== providerId)].slice(0, 5);
      try {
        window.localStorage.setItem(RECENT_PROVIDERS_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

  function openProviderModal(
    provider: StorageProviderDefinition,
    initialTab: 'overview' | 'connect' | 'create' = 'overview',
  ) {
    recordRecentView(provider.id);
    setDetailProvider(provider);
    setDetailTab(initialTab);

    const presetInfo = presetById.get(provider.id);
    const defaultGb = Math.max(
      1,
      Math.round((presetInfo?.typicalFreeQuotaBytes ?? provider.typical_free_quota_bytes) / GB),
    );
    setAccountLabel(provider.name);
    setQuotaGb(String(defaultGb));
    setEndpoint(
      provider.id === 'backblaze_b2'
        ? 'https://s3.us-west-004.backblazeb2.com'
        : provider.id === 'storj'
          ? 'https://gateway.storjshare.io'
          : provider.id === 'tigris'
            ? 'https://fly.storage.tigris.dev'
            : '',
    );
    setRegion(provider.default_region ?? 'auto');
    setBucket('');
    setAccessKeyId('');
    setSecretAccessKey('');
    setEmail('');
    setPassword('');
    setWebdavUrl('');
    setUsername('');
    setBasePath('/skyvault');
    setSftpHost('');
    setSftpPort('22');
    setPrivateKey('');
    setBannerFeedback(null);
  }

  useEffect(() => {
    if (focusedProviderId) {
      const found = providers.find((p) => p.id === focusedProviderId);
      if (found) {
        openProviderModal(found, 'connect');
      }
      onConsumeFocusedProvider?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedProviderId]);

  const connectedCountByProvider = useMemo(() => {
    const map = new Map<ActiveCloudProvider, number>();
    for (const acc of pooledAccounts) {
      if (acc.provider === 'skyvault_paid') continue;
      const key = (acc.preset ?? acc.provider) as ActiveCloudProvider;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [pooledAccounts]);

  const filteredProviders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return providers
      .filter((p) => categoryFilter === 'all' || p.category === categoryFilter)
      .filter((p) => {
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.short_name.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          CATEGORY_LABELS[p.category].toLowerCase().includes(q) ||
          p.id.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.default_order - b.default_order);
  }, [providers, searchQuery, categoryFilter]);

  const recentlyViewedDefs = useMemo(
    () =>
      recentIds
        .map((id) => providers.find((p) => p.id === id))
        .filter((p): p is StorageProviderDefinition => Boolean(p)),
    [recentIds, providers],
  );

  function buildCredentialPayload(provider: StorageProviderDefinition): PooledCredentialInput {
    if (provider.auth_method === 's3_keys') {
      return {
        kind: 's3',
        preset: provider.id as PooledS3PresetId,
        endpoint: endpoint.trim(),
        region: region.trim() || provider.default_region || 'auto',
        bucket: bucket.trim(),
        accessKeyId: accessKeyId.trim(),
        secretAccessKey: secretAccessKey.trim(),
        forcePathStyle: true,
      };
    }
    if (provider.auth_method === 'email_password') {
      return {
        kind: 'mega',
        email: email.trim(),
        password,
      };
    }
    if (provider.auth_method === 'webdav_auth') {
      return {
        kind: 'webdav',
        url: webdavUrl.trim(),
        username: username.trim(),
        password,
        basePath: basePath.trim() || '/skyvault',
      };
    }
    return {
      kind: 'sftp',
      host: sftpHost.trim(),
      port: Number.parseInt(sftpPort, 10) || 22,
      username: username.trim(),
      password: password || undefined,
      privateKey: privateKey.trim() || undefined,
      basePath: basePath.trim() || '/skyvault',
    };
  }

  async function handleTestConnection() {
    if (!detailProvider) return;
    setProbeBusy(true);
    setBannerFeedback(null);
    try {
      const creds = buildCredentialPayload(detailProvider);
      const res = await onTestPooledConnection(creds);
      if (res.ok) {
        if (typeof res.detectedTotalBytes === 'number' && res.detectedTotalBytes > 0) {
          setQuotaGb(String(Math.max(1, Math.round(res.detectedTotalBytes / GB))));
        }
        setBannerFeedback({
          tone: 'success',
          text: res.message,
        });
      } else {
        setBannerFeedback({
          tone: 'error',
          text: res.message || 'Live connection probe failed.',
        });
      }
    } catch (err) {
      setBannerFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Live connection test failed.',
      });
    } finally {
      setProbeBusy(false);
    }
  }

  async function handleConnectSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!detailProvider) return;
    setConnectBusy(true);
    setBannerFeedback(null);
    try {
      const creds = buildCredentialPayload(detailProvider);
      const parsedGb = Math.max(0.1, Number.parseFloat(quotaGb) || 10);
      const quotaBytes = Math.round(parsedGb * GB);
      const result = await onConnectPooledAccount({
        label: accountLabel.trim() || detailProvider.name,
        quotaBytes,
        credentials: creds,
      });

      setBannerFeedback({
        tone: result.warning ? 'warning' : 'success',
        text: result.warning
          ? `${result.probeMessage} ${result.warning}`
          : `${result.probeMessage} Added to your unified storage pool.`,
      });
      setSecretAccessKey('');
      setPassword('');
      setPrivateKey('');
    } catch (err) {
      setBannerFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to link storage account.',
      });
    } finally {
      setConnectBusy(false);
    }
  }

  function renderProviderCard(provider: StorageProviderDefinition) {
    const connectedCount = connectedCountByProvider.get(provider.id) ?? 0;

    return (
      <div
        key={provider.id}
        className="sv-card rounded-xl p-5 flex flex-col justify-between gap-4"
      >
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <ProviderLogo provider={provider.id} size="md" />
              <div className="min-w-0">
                <h3 className="text-sm font-semibold font-display text-[var(--sv-heading)] truncate">
                  {provider.name}
                </h3>
                <p className="text-[11px] text-[var(--sv-text-secondary)]">
                  {CATEGORY_LABELS[provider.category]}
                  {connectedCount > 0 ? ` · ${connectedCount} linked` : ''}
                </p>
              </div>
            </div>
            <StatusBadge
              compact
              tone="success"
              label={connectedCount > 0 ? `${connectedCount} Linked` : provider.status_label}
            />
          </div>

          <p className="text-xs text-[var(--sv-text-secondary)] leading-relaxed">
            {provider.description}
          </p>

          <div className="text-[11px] text-[var(--sv-text-secondary)] space-y-1 pt-1 border-t border-[var(--sv-border)]">
            <div>
              <span className="font-medium text-[var(--sv-text)]">Capabilities:</span>{' '}
              {[
                provider.capabilities.upload_files && 'Upload',
                provider.capabilities.download_files && 'Download',
                provider.capabilities.delete_files && 'Delete',
                provider.capabilities.multi_account && 'Pooled Overflow',
                provider.capabilities.storage_quota && 'Quota',
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
            <div>
              <span className="font-medium text-[var(--sv-text)]">Free Quota Hint:</span>{' '}
              {provider.typical_free_quota_hint}
            </div>
            <div>
              <span className="font-medium text-[var(--sv-text)]">Credentials:</span>{' '}
              {provider.auth_method === 's3_keys'
                ? 'S3 Endpoint, Bucket & Access Keys'
                : provider.auth_method === 'email_password'
                  ? 'Account Email & Password (AES-256-GCM)'
                  : provider.auth_method === 'webdav_auth'
                    ? 'HTTPS WebDAV URL & App Password'
                    : 'SFTP Host, Port, Username & Password/Key'}
            </div>
          </div>
        </div>

        <div className="pt-3 border-t border-[var(--sv-border)] flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openProviderModal(provider, 'connect')}
            className="sv-primary-btn flex-1 min-w-[120px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors"
          >
            <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{connectedCount > 0 ? 'Add Another' : 'Connect'}</span>
          </button>

          {provider.supports_create_account && (
            <button
              type="button"
              onClick={() => openProviderModal(provider, 'create')}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)]"
            >
              <UserPlus className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
              <span>Create Account</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => openProviderModal(provider, 'overview')}
            className="px-3 py-2 rounded-lg text-xs font-medium text-[var(--sv-accent-link)] hover:bg-[var(--sv-surface-muted)]"
          >
            View Details
          </button>
        </div>
      </div>
    );
  }

  const existingSameProviderCount = detailProvider
    ? (connectedCountByProvider.get(detailProvider.id) ?? 0)
    : 0;

  return (
    <div className="space-y-6">
      {/* Account Limit & Security Hero Header */}
      <section className="sv-hero-card rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
            <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Discover Storage — Connect Credential-Based Providers
            </h2>
          </div>
          <p className="text-xs text-[var(--sv-text-secondary)]">
            Link S3-compatible buckets (Cloudflare R2, Backblaze B2, Storj, Tigris), MEGA, WebDAV, or SFTP servers directly with your own credentials—no OAuth app registration required. Linked accounts pool into one unified drive with automatic overflow.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] px-3.5 py-2 text-xs">
            <span className="text-[var(--sv-text-secondary)]">Connected Accounts: </span>
            <strong className="font-mono tabular-nums text-[var(--sv-heading)]">
              {entitlements.connected_accounts_count} / {entitlements.max_cloud_accounts}
            </strong>
            <span className="ml-2 text-[var(--sv-accent-link)] font-semibold">
              ({entitlements.plan_name})
            </span>
          </div>

          {atAccountLimit && (
            <button
              type="button"
              onClick={() => onNavigate('plans')}
              className="sv-primary-btn inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold"
            >
              <span>Upgrade for More Slots</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </section>

      {atAccountLimit && (
        <div
          role="status"
          className="rounded-xl border border-[var(--sv-warning-fill)]/40 bg-[var(--sv-warning-bg)] px-4 py-3 text-xs text-[var(--sv-warning)] flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              You have reached your {entitlements.plan_name} limit of{' '}
              <strong>{entitlements.max_cloud_accounts}</strong> connected storage accounts. Upgrade to Premium to connect more accounts and unlock native Sky Vault Storage overflow.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('plans')}
            className="font-semibold underline whitespace-nowrap"
          >
            View Plans
          </button>
        </div>
      )}

      {/* Search, Suggestions & Category Filters */}
      <section className="sv-card rounded-xl p-4 space-y-3">
        <div className="flex flex-col md:flex-row gap-3">
          <div className="flex-1 relative">
            <Search
              className="w-4 h-4 text-[var(--sv-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search providers (e.g. Cloudflare R2, Backblaze B2, Storj, Tigris, MEGA, WebDAV, SFTP)..."
              aria-label="Search cloud storage providers"
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm text-[var(--sv-text)] placeholder:text-[var(--sv-text-secondary)]"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'object_storage', label: 'S3 Object Storage' },
                { id: 'privacy', label: 'Encrypted Drive' },
                { id: 'enterprise', label: 'WebDAV / SFTP' },
              ] as const
            ).map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategoryFilter(cat.id)}
                className={`px-3 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                  categoryFilter === cat.id
                    ? 'border-[var(--sv-accent)] bg-[var(--sv-selected-bg)] text-[var(--sv-heading)] font-semibold'
                    : 'border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text-secondary)] hover:text-[var(--sv-text)]'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[var(--sv-text-secondary)]">Suggestions:</span>
          {SEARCH_SUGGESTIONS.map((term) => (
            <button
              key={term}
              type="button"
              onClick={() => setSearchQuery(term)}
              className="px-2.5 py-1 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)] transition-colors"
            >
              {term}
            </button>
          ))}
          {(searchQuery || categoryFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setCategoryFilter('all');
              }}
              className="text-[var(--sv-accent-link)] font-semibold hover:underline ml-auto"
            >
              Reset Filters
            </button>
          )}
        </div>
      </section>

      {/* Recently Viewed Strip */}
      {recentlyViewedDefs.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--sv-text-secondary)]">
            Recently Viewed Providers
          </h3>
          <div className="flex flex-wrap gap-2">
            {recentlyViewedDefs.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => openProviderModal(p, 'overview')}
                className="sv-card px-3 py-2 rounded-lg inline-flex items-center gap-2 text-xs font-medium text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)] transition-colors"
              >
                <ProviderLogo provider={p.id} size="sm" />
                <span>{p.name}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Provider Cards Grid */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Supported Credential-Based Providers ({filteredProviders.length})
            </h2>
            <p className="text-xs text-[var(--sv-text-secondary)]">
              Every connector supports live upload, download, delete, quota checks, and automatic overflow pooling.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs text-[var(--sv-text-secondary)]">
            <Lock className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
            <span>AES-256-GCM encrypted server vault</span>
          </span>
        </div>

        {filteredProviders.length === 0 ? (
          <div className="sv-card rounded-xl p-8 text-center space-y-2">
            <p className="text-sm font-semibold text-[var(--sv-heading)]">
              No matching storage providers found
            </p>
            <p className="text-xs text-[var(--sv-text-secondary)]">
              Try searching for Cloudflare R2, Backblaze B2, Storj DCS, Tigris Data, MEGA, WebDAV, or SFTP.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredProviders.map(renderProviderCard)}
          </div>
        )}
      </section>

      {/* Provider Details / Connect / Create Account Modal */}
      {detailProvider && (
        <div
          className="fixed inset-0 z-50 backdrop-blur-[2px] flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--sv-backdrop)' }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="provider-modal-title"
        >
          <div className="sv-card w-full max-w-2xl rounded-2xl p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <ProviderLogo provider={detailProvider.id} size="lg" />
                <div className="min-w-0">
                  <h2
                    id="provider-modal-title"
                    className="text-lg font-bold font-display text-[var(--sv-heading)] truncate"
                  >
                    {detailProvider.name}
                  </h2>
                  <p className="text-xs text-[var(--sv-text-secondary)]">
                    {CATEGORY_LABELS[detailProvider.category]} · {detailProvider.typical_free_quota_hint}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setDetailProvider(null)}
                aria-label="Close provider details"
                className="p-1.5 rounded-lg text-[var(--sv-text-secondary)] hover:bg-[var(--sv-surface-muted)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Tabs */}
            <div className="flex flex-wrap gap-1.5 p-1 rounded-lg bg-[var(--sv-input-bg)] border border-[var(--sv-border)]">
              {(
                [
                  { id: 'overview', label: 'Capabilities & Permissions' },
                  { id: 'connect', label: 'Connect Account' },
                  ...(detailProvider.supports_create_account
                    ? [{ id: 'create', label: 'Create Free Account' } as const]
                    : []),
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setDetailTab(tab.id);
                    setBannerFeedback(null);
                  }}
                  className={`flex-1 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    detailTab === tab.id
                      ? 'bg-[var(--sv-accent)] text-[var(--sv-accent-text)] font-semibold'
                      : 'text-[var(--sv-text-secondary)] hover:text-[var(--sv-text)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {bannerFeedback && (
              <div
                role="status"
                className={`rounded-lg border px-4 py-3 text-xs font-medium ${
                  bannerFeedback.tone === 'success'
                    ? 'border-[var(--sv-success-fill)]/30 bg-[var(--sv-success-bg)] text-[var(--sv-success)]'
                    : bannerFeedback.tone === 'warning'
                      ? 'border-[var(--sv-warning-fill)]/30 bg-[var(--sv-warning-bg)] text-[var(--sv-warning)]'
                      : 'border-[var(--sv-error-fill)]/30 bg-[var(--sv-error-bg)] text-[var(--sv-error)]'
                }`}
              >
                {bannerFeedback.text}
              </div>
            )}

            {detailTab === 'overview' && (
              <div className="space-y-4">
                <p className="text-xs text-[var(--sv-text)] leading-relaxed">
                  {detailProvider.description}
                </p>

                <div className="rounded-xl border border-[var(--sv-border)] bg-[var(--sv-input-bg)] p-4 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--sv-heading)]">
                    <ShieldCheck className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
                    <span>Encryption & Security Summary</span>
                  </div>
                  <p className="text-xs text-[var(--sv-text-secondary)]">
                    {detailProvider.permission_summary}
                  </p>
                  <div className="text-[11px] text-[var(--sv-text-secondary)]">
                    Typical Free Allocation:{' '}
                    <strong className="text-[var(--sv-text)]">
                      {formatBytes(detailProvider.typical_free_quota_bytes)}
                    </strong>{' '}
                    ({detailProvider.typical_free_quota_hint})
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[var(--sv-heading)]">
                    Supported Capabilities
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {Object.entries(detailProvider.capabilities).map(([key, supported]) => (
                      <div
                        key={key}
                        className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
                          supported
                            ? 'border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)]'
                            : 'border-[var(--sv-border)]/60 bg-[var(--sv-bg)] text-[var(--sv-text-secondary)] opacity-70'
                        }`}
                      >
                        {supported ? (
                          <Check className="w-3.5 h-3.5 text-[var(--sv-success)] shrink-0" aria-hidden="true" />
                        ) : (
                          <X className="w-3.5 h-3.5 text-[var(--sv-text-secondary)] shrink-0" aria-hidden="true" />
                        )}
                        <span className="truncate">{CAPABILITY_LABELS[key] ?? key}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {detailTab === 'connect' && (
              <form onSubmit={handleConnectSubmit} className="space-y-3">
                {existingSameProviderCount >= maxFreePerProvider && (
                  <div className="rounded-xl border border-[var(--sv-warning-fill)]/40 bg-[var(--sv-warning-bg)] p-3 text-xs text-[var(--sv-warning)] flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      You already have <strong>{existingSameProviderCount}</strong> account(s) linked for{' '}
                      {detailProvider.name} (default policy limit: {maxFreePerProvider} per provider). Linking additional free-tier accounts on the same provider may conflict with provider terms of service.
                    </span>
                  </div>
                )}

                <div className="rounded-xl border border-[var(--sv-border)] bg-[var(--sv-input-bg)] p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--sv-heading)]">
                    <KeyRound className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
                    <span>Live Probe & AES-256-GCM Encrypted Credential Vault</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                        Account Label
                      </label>
                      <input
                        type="text"
                        required
                        value={accountLabel}
                        onChange={(e) => setAccountLabel(e.target.value)}
                        placeholder={`e.g. ${detailProvider.short_name} Vault #1`}
                        className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm text-[var(--sv-text)]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                        Usable Storage Quota (GB, editable)
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min="0.1"
                        required
                        value={quotaGb}
                        onChange={(e) => setQuotaGb(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                      />
                    </div>

                    {detailProvider.auth_method === 's3_keys' && (
                      <>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            S3 Endpoint URL (HTTPS)
                          </label>
                          <input
                            type="url"
                            required
                            value={endpoint}
                            onChange={(e) => setEndpoint(e.target.value)}
                            placeholder={
                              detailProvider.default_endpoint_hint ||
                              'https://<account-id>.r2.cloudflarestorage.com'
                            }
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            Bucket Name
                          </label>
                          <input
                            type="text"
                            required
                            value={bucket}
                            onChange={(e) => setBucket(e.target.value)}
                            placeholder="my-skyvault-bucket"
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            Region
                          </label>
                          <input
                            type="text"
                            value={region}
                            onChange={(e) => setRegion(e.target.value)}
                            placeholder={detailProvider.default_region || 'auto'}
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            Access Key ID
                          </label>
                          <input
                            type="text"
                            required
                            value={accessKeyId}
                            onChange={(e) => setAccessKeyId(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            Secret Access Key
                          </label>
                          <input
                            type="password"
                            required
                            value={secretAccessKey}
                            onChange={(e) => setSecretAccessKey(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>
                      </>
                    )}

                    {detailProvider.auth_method === 'email_password' && (
                      <>
                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            MEGA Account Email
                          </label>
                          <input
                            type="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="you@example.com"
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm text-[var(--sv-text)]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            MEGA Password
                          </label>
                          <input
                            type="password"
                            required
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm text-[var(--sv-text)]"
                          />
                        </div>
                      </>
                    )}

                    {detailProvider.auth_method === 'webdav_auth' && (
                      <>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            WebDAV Endpoint URL (HTTPS)
                          </label>
                          <input
                            type="url"
                            required
                            value={webdavUrl}
                            onChange={(e) => setWebdavUrl(e.target.value)}
                            placeholder="https://cloud.example.com/remote.php/dav/files/username"
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            Username
                          </label>
                          <input
                            type="text"
                            required
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            App Password / Token
                          </label>
                          <input
                            type="password"
                            required
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            Remote Base Directory
                          </label>
                          <input
                            type="text"
                            value={basePath}
                            onChange={(e) => setBasePath(e.target.value)}
                            placeholder="/skyvault"
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>
                      </>
                    )}

                    {detailProvider.auth_method === 'sftp_auth' && (
                      <>
                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            SFTP Hostname
                          </label>
                          <input
                            type="text"
                            required
                            value={sftpHost}
                            onChange={(e) => setSftpHost(e.target.value)}
                            placeholder="sftp.example.com"
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            Port
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={65535}
                            required
                            value={sftpPort}
                            onChange={(e) => setSftpPort(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            Username
                          </label>
                          <input
                            type="text"
                            required
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            Password (or leave blank if using Private Key)
                          </label>
                          <input
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            PEM Private Key (optional)
                          </label>
                          <textarea
                            rows={2}
                            value={privateKey}
                            onChange={(e) => setPrivateKey(e.target.value)}
                            placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-xs font-mono text-[var(--sv-text)]"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                            Remote Base Directory
                          </label>
                          <input
                            type="text"
                            value={basePath}
                            onChange={(e) => setBasePath(e.target.value)}
                            placeholder="/skyvault"
                            className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-sm font-mono text-[var(--sv-text)]"
                          />
                        </div>
                      </>
                    )}
                  </div>

                  <p className="text-[11px] text-[var(--sv-text-secondary)]">
                    Free tier quotas and terms are set by each external provider and may change at any time. Adjust the quota field above to match your actual provider allocation.
                  </p>

                  <div className="pt-2 flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={probeBusy || connectBusy}
                      onClick={() => void handleTestConnection()}
                      className="px-4 py-2 rounded-lg text-xs font-semibold border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)] disabled:opacity-60"
                    >
                      {probeBusy ? 'Testing Write Probe...' : 'Test Connection'}
                    </button>
                    <button
                      type="submit"
                      disabled={connectBusy || probeBusy || atAccountLimit}
                      className="sv-primary-btn px-4 py-2 rounded-lg text-xs font-semibold disabled:opacity-60"
                    >
                      {connectBusy ? 'Verifying & Linking...' : `Verify & Connect ${detailProvider.short_name}`}
                    </button>
                  </div>
                </div>
              </form>
            )}

            {detailTab === 'create' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-[var(--sv-border)] bg-[var(--sv-input-bg)] p-4 space-y-3">
                  <div className="text-sm font-semibold font-display text-[var(--sv-heading)]">
                    Create a Free {detailProvider.name} Account
                  </div>
                  <p className="text-xs text-[var(--sv-text-secondary)]">
                    For security and compliance, sign up directly on {detailProvider.name}'s official website, generate your API credentials, and paste them into the Connect Account tab.
                  </p>
                  <ol className="space-y-2 text-xs text-[var(--sv-text)] list-decimal list-inside">
                    {detailProvider.registration_steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>

                  <div className="pt-2 flex flex-wrap items-center gap-2.5">
                    <a
                      href={detailProvider.registration_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="sv-primary-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold"
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Open Official {detailProvider.name} Signup</span>
                    </a>

                    <button
                      type="button"
                      onClick={() => setDetailTab('connect')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-[var(--sv-accent-link)] hover:bg-[var(--sv-surface-muted)]"
                    >
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>I Have My Credentials — Connect Now</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
