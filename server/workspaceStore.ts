import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuditLogRecord,
  BackupExclusionRecord,
  BackupRunRecord,
  CloudAccountRecord,
  CloudProvider,
  DrawerRecord,
  DrawerSlug,
  EntitlementSummary,
  FileLocationProvider,
  IntegrationStatusItem,
  NativeStorageState,
  NativeVaultFileRecord,
  NativeVaultFolderRecord,
  PaymentGateway,
  PendingSviAction,
  PlanId,
  PlanRecord,
  ProfileRecord,
  RecoveryJobRecord,
  SubscriptionRecord,
  ThemePreference,
  VaultFileRecord,
  WorkspacePayload,
} from '../src/types/skyvault.ts';
import { isEmailDeliveryConfigured, sendPasswordResetEmail } from './mail.ts';
import {
  deleteNativeFileBytes,
  readNativeFileBytes,
  writeNativeFileBytes,
} from './nativeStorage.ts';
import { getGatewayAvailability, getPaystackKeyMode } from './payments.ts';
import { ensureStarterAccountIfEnabled } from './pooled/overflowEngine.ts';
import { pooledStore } from './pooled/pooledStore.ts';
import {
  getDefaultStarterQuotaBytes,
  isSkyVaultS3Configured,
  isStarterS3Configured,
  isStarterStorageEnabled,
} from './pooled/types.ts';
import { getProviderAdapter } from './providers/adapters.ts';
import { getProviderDefinition, listProviderDefinitions } from './providers/registry.ts';
import { tokenVault, type StoredProviderCredentials } from './security/tokenVault.ts';

const ACTIVE_CLOUD_PROVIDERS = new Set<string>([
  'cloudflare_r2',
  'backblaze_b2',
  'storj',
  'tigris',
  'mega',
  'webdav',
  'sftp',
]);

const ACTIVE_FILE_PROVIDERS = new Set<string>([
  'cloudflare_r2',
  'backblaze_b2',
  'storj',
  'tigris',
  'mega',
  'webdav',
  'sftp',
  'sky_vault',
  'skyvault_paid',
  'starter',
]);

function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

const DEFAULT_PLANS: PlanRecord[] = [
  {
    id: 'free',
    tier_code: 'stone',
    name: 'Free',
    audience_label: 'Connect up to 5 external storage accounts across any supported providers',
    logo_path: '/brand/logo-stone.png',
    logo_alt: 'Sky Vault Stone Shield Logo — Free Tier',
    vault_quota_bytes: 0,
    max_cloud_accounts: 5,
    price_ngn_monthly: 0,
    price_ngn_annual: 0,
    billing_intervals: ['monthly', 'annual'],
    grace_period_days: 0,
    retention_days: 0,
    duplicate_copy_protection: false,
    lossless_dedup_tools: false,
    version_history_days: 0,
    enhanced_recovery: false,
    sort_order: 1,
  },
  {
    id: 'premium',
    tier_code: 'gold',
    name: 'Premium',
    audience_label: '15 external accounts + 100 GB native Sky Vault Storage',
    logo_path: '/brand/logo-gold.png',
    logo_alt: 'Sky Vault Gold Shield Logo — Premium Tier',
    vault_quota_bytes: 100 * 1024 * 1024 * 1024,
    max_cloud_accounts: 15,
    price_ngn_monthly: 4500,
    price_ngn_annual: 45000,
    billing_intervals: ['monthly', 'annual'],
    grace_period_days: 14,
    retention_days: 30,
    duplicate_copy_protection: true,
    lossless_dedup_tools: true,
    version_history_days: 30,
    enhanced_recovery: true,
    sort_order: 2,
  },
  {
    id: 'premium_plus',
    tier_code: 'diamond',
    name: 'Premium Plus',
    audience_label: '30 external accounts + 500 GB native Sky Vault Storage & extended recovery',
    logo_path: '/brand/logo-diamond.png',
    logo_alt: 'Sky Vault Diamond Shield Logo — Premium Plus Tier',
    vault_quota_bytes: 500 * 1024 * 1024 * 1024,
    max_cloud_accounts: 30,
    price_ngn_monthly: 12500,
    price_ngn_annual: 125000,
    billing_intervals: ['monthly', 'annual'],
    grace_period_days: 30,
    retention_days: 90,
    duplicate_copy_protection: true,
    lossless_dedup_tools: true,
    version_history_days: 180,
    enhanced_recovery: true,
    sort_order: 3,
  },
];

const DRAWERS: DrawerRecord[] = [
  { slug: 'photos', label: 'Photos', sort_order: 1 },
  { slug: 'videos', label: 'Videos', sort_order: 2 },
  { slug: 'music', label: 'Music', sort_order: 3 },
  { slug: 'documents', label: 'Documents', sort_order: 4 },
  { slug: 'other', label: 'Other', sort_order: 5 },
];

interface StoredAccountRecord {
  profile: ProfileRecord;
  salt: string;
  passwordHash: string;
}

interface PendingCheckoutRecord {
  reference: string;
  user_id: string;
  email: string;
  plan_id: PlanId;
  gateway: Exclude<PaymentGateway, 'free'>;
  billing_cycle: 'monthly' | 'annual';
  amount_ngn: number;
  status: 'pending' | 'completed' | 'failed' | 'abandoned';
  failure_reason?: string;
  created_at: string;
  completed_at?: string;
}

const WORKSPACE_STATE_FILE = path.resolve(process.cwd(), '.skyvault-data', 'workspace-state.json');

function hashPassword(password: string, salt?: string): { salt: string; passwordHash: string } {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return { salt: actualSalt, passwordHash: derived };
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

interface AdminCredentialRecord {
  salt: string;
  passwordHash: string;
  claimed_at: string;
}

interface PasswordResetRecord {
  tokenHash: string;
  expiresAt: number;
  attempts: number;
  requestedAt: number;
  requestCount: number;
}

function isAuthorizedAdminRecoveryEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  const configured =
    process.env.ADMIN_RECOVERY_EMAIL?.trim() || process.env.ADMIN_EMAILS?.trim();
  if (!configured) {
    return normalized === 'couragereward@gmail.com';
  }
  const allowList = configured
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return allowList.includes(normalized);
}

class WorkspaceStore {
  private plans: PlanRecord[];
  private profile: ProfileRecord;
  private accountsByEmail: Map<string, StoredAccountRecord>;
  private sessions: Map<string, string>;
  private adminCredential: AdminCredentialRecord | null;
  private adminSessions: Map<string, number>;
  private userPasswordResets: Map<string, PasswordResetRecord>;
  private adminPasswordReset: PasswordResetRecord | null;
  private subscriptions: SubscriptionRecord[];
  private pendingCheckouts: Map<string, PendingCheckoutRecord>;
  private processedWebhookKeys: Set<string>;
  private subscriptionLifecycleState: EntitlementSummary['subscription_status'];
  private gracePeriodEndsAt: string | null;
  private cloudAccounts: CloudAccountRecord[];
  private nativeFolders: NativeVaultFolderRecord[];
  private nativeFiles: Array<NativeVaultFileRecord & { storage_key: string }>;
  private files: VaultFileRecord[];
  private backupRuns: BackupRunRecord[];
  private backupExclusions: BackupExclusionRecord[];
  private recoveryJobs: RecoveryJobRecord[];
  private auditLog: AuditLogRecord[];
  private pendingSviActions: Map<string, PendingSviAction>;
  private starterQuotaBytes: number;

  constructor() {
    this.plans = DEFAULT_PLANS.map((p) => ({ ...p, billing_intervals: [...p.billing_intervals] }));

    this.profile = {
      user_id: 'demo-user-001',
      email: 'adaeze.okonkwo@example.com',
      full_name: 'Adaeze Okonkwo',
      role: 'user',
      plan_id: 'free',
      theme_preference: 'system',
      vault_used_bytes: 0,
    };

    const demoCreds = hashPassword('skyvault-demo');
    this.accountsByEmail = new Map([
      [
        this.profile.email.toLowerCase(),
        {
          profile: { ...this.profile },
          salt: demoCreds.salt,
          passwordHash: demoCreds.passwordHash,
        },
      ],
    ]);
    this.sessions = new Map();
    this.adminCredential = null;
    this.adminSessions = new Map();
    this.userPasswordResets = new Map();
    this.adminPasswordReset = null;
    this.pendingCheckouts = new Map();
    this.processedWebhookKeys = new Set();
    this.subscriptionLifecycleState = 'free';
    this.gracePeriodEndsAt = null;

    this.subscriptions = [
      {
        id: 'sub-initial-01',
        plan_id: 'free',
        gateway: 'free',
        gateway_reference: 'SV-FREE-INIT',
        amount_ngn: 0,
        billing_cycle: 'monthly',
        status: 'active',
        paid_at: '2026-11-01T08:00:00.000Z',
        expires_at: null,
        verification_note: 'Free tier entitlement (5 external accounts)',
      },
    ];

    this.cloudAccounts = [];

    this.nativeFolders = [
      {
        id: 'nf-root-docs',
        path: '/Vault Documents',
        name: 'Vault Documents',
        parent_path: '/',
        created_at: '2026-11-15T10:00:00.000Z',
      },
      {
        id: 'nf-root-masters',
        path: '/Lossless Masters',
        name: 'Lossless Masters',
        parent_path: '/',
        created_at: '2026-11-15T10:05:00.000Z',
      },
    ];
    this.nativeFiles = [];
    this.files = [];

    this.backupRuns = [
      {
        id: 'run-01',
        device_name: 'Pixel 9 Pro (Android Companion)',
        window_label: '08:00 PM Window',
        status: 'verified',
        files_processed: 48,
        bytes_transferred: 842_000_000,
        bytes_saved_dedup: 184_000_000,
        error_message: null,
        started_at: '2026-12-01T20:04:00.000Z',
        completed_at: '2026-12-01T20:11:30.000Z',
      },
      {
        id: 'run-02',
        device_name: 'Pixel 9 Pro (Android Companion)',
        window_label: '08:00 AM Window',
        status: 'waiting_wifi',
        files_processed: 1,
        bytes_transferred: 0,
        bytes_saved_dedup: 0,
        error_message: 'Paused by Android WorkManager: waiting for unmetered Wi-Fi',
        started_at: '2026-12-02T08:00:00.000Z',
        completed_at: null,
      },
    ];

    this.backupExclusions = [
      {
        id: 'excl-01',
        folder_path: '/Android/WhatsApp/Media/WhatsApp Animated Gifs',
        reason: 'Low-priority transient media',
        created_at: '2026-11-10T10:00:00.000Z',
      },
      {
        id: 'excl-02',
        folder_path: '/Downloads/Temp_Render_Cache',
        reason: 'Temporary scratch renders',
        created_at: '2026-11-14T15:30:00.000Z',
      },
    ];

    this.recoveryJobs = [
      {
        id: 'rec-01',
        target_type: 'integrity_check',
        target_provider: 'sky_vault',
        file_ids: [],
        file_count: 0,
        total_bytes: 0,
        checksum_verified: true,
        status: 'completed',
        created_at: '2026-12-01T21:00:00.000Z',
        completed_at: '2026-12-01T21:00:12.000Z',
      },
    ];

    this.auditLog = [
      {
        id: 'aud-01',
        actor: 'android_worker',
        action: 'backup_window_completed',
        resource_type: 'backup_runs',
        resource_id: 'run-01',
        metadata: { files_processed: 48, checksum_verified: true },
        created_at: '2026-12-01T20:11:30.000Z',
      },
    ];

    this.pendingSviActions = new Map();
    this.starterQuotaBytes = getDefaultStarterQuotaBytes();
    this.loadPersistedState();
  }

  private persistState(): void {
    try {
      fs.mkdirSync(path.dirname(WORKSPACE_STATE_FILE), { recursive: true });
      const snapshot = {
        plans: this.plans,
        profile: this.profile,
        accountsByEmail: Array.from(this.accountsByEmail.entries()),
        adminCredential: this.adminCredential,
        userPasswordResets: Array.from(this.userPasswordResets.entries()),
        adminPasswordReset: this.adminPasswordReset,
        subscriptions: this.subscriptions,
        pendingCheckouts: Array.from(this.pendingCheckouts.entries()),
        processedWebhookKeys: Array.from(this.processedWebhookKeys),
        subscriptionLifecycleState: this.subscriptionLifecycleState,
        gracePeriodEndsAt: this.gracePeriodEndsAt,
        starterQuotaBytes: this.starterQuotaBytes,
        cloudAccounts: this.cloudAccounts,
        nativeFolders: this.nativeFolders,
        nativeFiles: this.nativeFiles,
        files: this.files,
        backupRuns: this.backupRuns,
        backupExclusions: this.backupExclusions,
        recoveryJobs: this.recoveryJobs,
        auditLog: this.auditLog,
      };
      fs.writeFileSync(WORKSPACE_STATE_FILE, JSON.stringify(snapshot, null, 2), { mode: 0o600 });
    } catch {
      // Ignore persistence write error in restricted fs
    }
  }

  private loadPersistedState(): void {
    try {
      if (!fs.existsSync(WORKSPACE_STATE_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(WORKSPACE_STATE_FILE, 'utf8')) as Record<string, unknown>;
      if (Array.isArray(raw.plans) && raw.plans.length > 0) this.plans = raw.plans as PlanRecord[];
      if (raw.profile && typeof raw.profile === 'object') {
        this.profile = { ...(raw.profile as ProfileRecord), role: 'user' };
      }
      if (Array.isArray(raw.accountsByEmail)) {
        this.accountsByEmail = new Map(
          (raw.accountsByEmail as Array<[string, StoredAccountRecord]>).map(([k, v]) => [
            k,
            { ...v, profile: { ...v.profile, role: 'user' } },
          ]),
        );
      }
      if (raw.adminCredential && typeof raw.adminCredential === 'object') {
        this.adminCredential = raw.adminCredential as AdminCredentialRecord;
      }
      if (Array.isArray(raw.userPasswordResets)) {
        this.userPasswordResets = new Map(
          raw.userPasswordResets as Array<[string, PasswordResetRecord]>,
        );
      }
      if (raw.adminPasswordReset && typeof raw.adminPasswordReset === 'object') {
        this.adminPasswordReset = raw.adminPasswordReset as PasswordResetRecord;
      }
      if (Array.isArray(raw.subscriptions)) this.subscriptions = raw.subscriptions as SubscriptionRecord[];
      if (Array.isArray(raw.pendingCheckouts)) {
        this.pendingCheckouts = new Map(
          raw.pendingCheckouts as Array<[string, PendingCheckoutRecord]>,
        );
      }
      if (Array.isArray(raw.processedWebhookKeys)) {
        this.processedWebhookKeys = new Set(raw.processedWebhookKeys as string[]);
      }
      if (typeof raw.subscriptionLifecycleState === 'string') {
        this.subscriptionLifecycleState = raw.subscriptionLifecycleState as EntitlementSummary['subscription_status'];
      }
      if (raw.gracePeriodEndsAt === null || typeof raw.gracePeriodEndsAt === 'string') {
        this.gracePeriodEndsAt = raw.gracePeriodEndsAt;
      }
      if (Array.isArray(raw.cloudAccounts)) this.cloudAccounts = raw.cloudAccounts as CloudAccountRecord[];
      if (Array.isArray(raw.nativeFolders)) this.nativeFolders = raw.nativeFolders as NativeVaultFolderRecord[];
      if (Array.isArray(raw.nativeFiles)) {
        this.nativeFiles = raw.nativeFiles as Array<NativeVaultFileRecord & { storage_key: string }>;
      }
      if (Array.isArray(raw.files)) this.files = raw.files as VaultFileRecord[];
      if (Array.isArray(raw.backupRuns)) this.backupRuns = raw.backupRuns as BackupRunRecord[];
      if (Array.isArray(raw.backupExclusions)) {
        this.backupExclusions = raw.backupExclusions as BackupExclusionRecord[];
      }
      if (Array.isArray(raw.recoveryJobs)) this.recoveryJobs = raw.recoveryJobs as RecoveryJobRecord[];
      if (Array.isArray(raw.auditLog)) this.auditLog = raw.auditLog as AuditLogRecord[];
      if (typeof raw.starterQuotaBytes === 'number' && Number.isFinite(raw.starterQuotaBytes) && raw.starterQuotaBytes >= 1024) {
        this.starterQuotaBytes = Math.round(raw.starterQuotaBytes);
      }

      // Destructively purge any previously stored disallowed provider records & revoke stored tokens
      const removedIds = new Set<string>();
      const beforeAccounts = this.cloudAccounts.length;
      this.cloudAccounts = this.cloudAccounts.filter((acc) => {
        if (!ACTIVE_CLOUD_PROVIDERS.has(acc.provider)) {
          removedIds.add(acc.id);
          tokenVault.deleteCredentials(acc.id);
          return false;
        }
        return true;
      });

      const beforeFiles = this.files.length;
      this.files = this.files.filter((file) => {
        if ((file.cloud_account_id && removedIds.has(file.cloud_account_id)) || !ACTIVE_FILE_PROVIDERS.has(file.provider)) {
          return false;
        }
        return true;
      });

      const hadStaleKeys =
        'legacyMigrationNotice' in raw || 'dismissedLegacyNoticeUsers' in raw;
      if (removedIds.size > 0 || this.cloudAccounts.length !== beforeAccounts || this.files.length !== beforeFiles || hadStaleKeys) {
        this.persistState();
      }
    } catch {
      // Fall back cleanly to initial state if corrupt
    }
  }

  ensureUserPooledProvisioned(userId: string): void {
    pooledStore.provisionDefaultSlotsForUser(userId);
    ensureStarterAccountIfEnabled(userId, this.starterQuotaBytes);
  }

  private addAudit(
    actor: AuditLogRecord['actor'],
    action: string,
    resourceType: string,
    resourceId: string | null,
    metadata: Record<string, unknown> = {},
  ): void {
    this.auditLog.unshift({
      id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      actor,
      action,
      resource_type: resourceType,
      resource_id: resourceId,
      metadata,
      created_at: new Date().toISOString(),
    });
    if (this.auditLog.length > 150) {
      this.auditLog.length = 150;
    }
    this.persistState();
  }

  getProfileById(userId?: string): ProfileRecord | null {
    if (!userId) return { ...this.profile };
    if (this.profile.user_id === userId) return { ...this.profile };
    for (const acc of this.accountsByEmail.values()) {
      if (acc.profile.user_id === userId) {
        return { ...acc.profile, role: 'user' };
      }
    }
    return null;
  }

  getActivePlan(userId?: string): PlanRecord {
    const p = this.getProfileById(userId) ?? this.profile;
    return this.plans.find((pl) => pl.id === p.plan_id) ?? this.plans[0];
  }

  getConnectedAccountsCount(userId?: string): number {
    const uid = userId ?? this.profile.user_id;
    const directActive = this.cloudAccounts.filter(
      (a) => a.status === 'connected' || a.status === 'warning' || a.status === 'expired',
    ).length;
    const pooledExternalCount = pooledStore
      .listAccountsForUser(uid)
      .filter(
        (a) =>
          a.provider !== 'skyvault_paid' &&
          a.provider !== 'starter' &&
          a.status !== 'awaiting_credentials',
      ).length;
    return directActive + pooledExternalCount;
  }

  getEntitlements(userId?: string): EntitlementSummary {
    const plan = this.getActivePlan(userId);
    const connectedCount = this.getConnectedAccountsCount(userId);
    const maxAccounts = plan.max_cloud_accounts;
    const limitExceeded = connectedCount > maxAccounts;
    const excessCount = Math.max(0, connectedCount - maxAccounts);

    const nativeUsed = this.nativeFiles.reduce((s, f) => s + f.size_bytes, 0);
    this.profile.vault_used_bytes = nativeUsed;

    const effectiveVaultQuota =
      this.subscriptionLifecycleState === 'expired' || this.subscriptionLifecycleState === 'cancelled'
        ? 0
        : plan.vault_quota_bytes;

    const overVaultQuota = nativeUsed > effectiveVaultQuota && nativeUsed > 0;
    const vaultRemaining = Math.max(0, effectiveVaultQuota - nativeUsed);
    const usagePercent =
      effectiveVaultQuota > 0
        ? Math.min(100, Math.round((nativeUsed / effectiveVaultQuota) * 100))
        : nativeUsed > 0
          ? 100
          : 0;

    const latestSub = this.subscriptions.find((s) => s.plan_id === plan.id && s.status === 'active');

    let status: EntitlementSummary['subscription_status'] = this.subscriptionLifecycleState;
    if (plan.id === 'free' && status === 'active') {
      status = 'free';
    }

    const retentionSummary =
      plan.retention_days > 0
        ? `If your ${plan.name} plan expires, Sky Vault preserves your native files during a ${plan.grace_period_days}-day grace period and ${plan.retention_days}-day retention window for download or renewal—never silently deleting data.`
        : 'Free tier includes 0 GB native Sky Vault Storage. Any files previously stored in Sky Vault during a paid plan stay downloadable during retention, though new native uploads require an active paid plan.';

    return {
      plan_id: plan.id,
      plan_name: plan.name,
      max_cloud_accounts: maxAccounts,
      connected_accounts_count: connectedCount,
      remaining_account_slots: Math.max(0, maxAccounts - connectedCount),
      limit_exceeded: limitExceeded,
      excess_account_count: excessCount,
      vault_quota_bytes: effectiveVaultQuota,
      vault_used_bytes: nativeUsed,
      vault_remaining_bytes: vaultRemaining,
      vault_usage_percent: usagePercent,
      has_native_vault_access:
        plan.vault_quota_bytes > 0 &&
        status !== 'expired' &&
        status !== 'cancelled',
      subscription_status: status,
      over_vault_quota: overVaultQuota,
      renewal_date: latestSub?.expires_at ?? null,
      grace_period_ends_at: this.gracePeriodEndsAt,
      retention_policy_summary: retentionSummary,
    };
  }

  assertAccountLimitAllowsConnection(existingAccountId?: string, userId?: string): void {
    const uid = userId ?? this.profile.user_id;
    const ent = this.getEntitlements(uid);
    const existingDirect = existingAccountId
      ? this.cloudAccounts.find((a) => a.id === existingAccountId)
      : undefined;
    const existingPooled = existingAccountId
      ? pooledStore.getAccountForUser(existingAccountId, uid)
      : null;

    const alreadyCounted =
      (existingDirect &&
        (existingDirect.status === 'connected' ||
          existingDirect.status === 'warning' ||
          existingDirect.status === 'expired')) ||
      Boolean(
        existingPooled &&
          existingPooled.provider !== 'starter' &&
          existingPooled.provider !== 'skyvault_paid' &&
          existingPooled.status !== 'awaiting_credentials',
      );

    const projectedCount = alreadyCounted
      ? ent.connected_accounts_count
      : ent.connected_accounts_count + 1;
    if (projectedCount > ent.max_cloud_accounts) {
      const err = new Error(
        ent.plan_id === 'free'
          ? `You've reached your Free plan limit of ${ent.max_cloud_accounts} connected storage accounts. Upgrade to Premium to connect more accounts and unlock Sky Vault Storage.`
          : `You've reached your ${ent.plan_name} limit of ${ent.max_cloud_accounts} connected storage accounts (${ent.connected_accounts_count} connected). Upgrade your plan or disconnect an unused account first.`,
      ) as Error & { statusCode?: number; code?: string };
      err.statusCode = 403;
      err.code = 'ACCOUNT_LIMIT_REACHED';
      throw err;
    }
  }

  getNativeStorageState(): NativeStorageState {
    const ent = this.getEntitlements();
    return {
      total_quota_bytes: ent.vault_quota_bytes,
      used_bytes: ent.vault_used_bytes,
      remaining_bytes: ent.vault_remaining_bytes,
      usage_percent: ent.vault_usage_percent,
      over_quota: ent.over_vault_quota,
      subscription_status: ent.subscription_status,
      grace_period_ends_at: ent.grace_period_ends_at,
      folders: [...this.nativeFolders],
      files: this.nativeFiles.map(({ storage_key: _sk, ...pub }) => ({ ...pub })),
      recent_activity: this.auditLog
        .filter((a) => a.resource_type === 'native_storage' || a.resource_type === 'subscriptions')
        .slice(0, 12),
    };
  }

  private getIntegrations(): IntegrationStatusItem[] {
    const supabaseReady = Boolean(process.env.VITE_SUPABASE_URL && process.env.VITE_SUPABASE_ANON_KEY);
    const geminiReady = Boolean(process.env.GEMINI_API_KEY);
    const paystackReady = Boolean(process.env.PAYSTACK_SECRET_KEY);
    const flutterwaveReady = Boolean(process.env.FLUTTERWAVE_SECRET_KEY);

    return [
      {
        key: 'svi_gemini',
        name: 'Sky Vault Intelligence (Gemini Server Route)',
        state: geminiReady ? 'IMPLEMENTED' : 'PENDING',
        detail: geminiReady
          ? 'Active via server-side @google/genai (gemini-4-hydrogen) with pooled storage discovery, subscription entitlements, & confirmation-gated workflows.'
          : 'Configure GEMINI_API_KEY in server environment secrets.',
      },
      {
        key: 'pooled_storage',
        name: 'Pooled Credential Storage Engine (7 Direct Providers)',
        state: 'IMPLEMENTED',
        detail:
          'Direct credential connectors for Cloudflare R2, Backblaze B2, Storj DCS, Tigris Data, MEGA, WebDAV, and SFTP encrypted per-user with AES-256-GCM. Automatic overflow routing & chunking enabled.',
      },
      {
        key: 'native_storage',
        name: 'My Sky Vault Native Storage Engine',
        state: 'IMPLEMENTED',
        detail: 'Server-confined lossless storage with SHA-256 checksums, folder hierarchy, download streaming, & configurable tier quotas.',
      },
      {
        key: 'supabase_backend',
        name: 'Supabase Postgres, Auth, RLS & pg_cron Schema',
        state: supabaseReady ? 'IMPLEMENTED' : 'PENDING',
        detail: supabaseReady
          ? 'Connected to configured Supabase project.'
          : 'SQL migrations ready in /supabase/migrations; running local persistent server store until Supabase env vars are set.',
      },
      {
        key: 'ngn_payments',
        name: `Paystack (${getPaystackKeyMode().toUpperCase()}) & Flutterwave (NGN Billing & Webhook Verification)`,
        state: paystackReady || flutterwaveReady ? 'IMPLEMENTED' : 'PENDING',
        detail: paystackReady || flutterwaveReady
          ? 'Live backend checkout initialization, verification, idempotent replay protection, & HMAC webhooks active.'
          : 'Configure PAYSTACK_SECRET_KEY or FLUTTERWAVE_SECRET_KEY in server secrets for live NGN verification.',
      },
      {
        key: 'starter_storage',
        name: 'Sky Vault Managed Starter Bucket',
        state: isStarterStorageEnabled()
          ? isStarterS3Configured()
            ? 'IMPLEMENTED'
            : 'PENDING'
          : 'PENDING',
        detail: isStarterStorageEnabled()
          ? isStarterS3Configured()
            ? `Enabled at priority 0 (${Math.round(this.starterQuotaBytes / (1024 * 1024))} MB per user) with S3-compatible bucket active.`
            : 'STARTER_STORAGE_ENABLED=true but STARTER_S3_* credentials are not configured yet.'
          : 'Disabled until STARTER_STORAGE_ENABLED=true and STARTER_S3_* credentials are set in server secrets.',
      },
      {
        key: 'skyvault_paid_s3',
        name: 'Sky Vault Paid Overflow S3 Bucket',
        state: isSkyVaultS3Configured() ? 'IMPLEMENTED' : 'PENDING',
        detail: isSkyVaultS3Configured()
          ? 'Configured via SKYVAULT_S3_* for active paid subscribers.'
          : 'Configure SKYVAULT_S3_ENDPOINT, SKYVAULT_S3_BUCKET, SKYVAULT_S3_ACCESS_KEY, and SKYVAULT_S3_SECRET_KEY in server secrets.',
      },
      {
        key: 'android_backup_worker',
        name: 'Android Background Device Backup Worker',
        state: 'ANDROID_APP',
        detail: 'Executed by the native Kotlin Android app on ~08:00 AM / ~08:00 PM schedules; Web manages & monitors status.',
      },
    ];
  }

  getStarterConfig(): {
    starter_storage_enabled: boolean;
    starter_s3_configured: boolean;
    starter_quota_bytes: number;
  } {
    return {
      starter_storage_enabled: isStarterStorageEnabled(),
      starter_s3_configured: isStarterS3Configured(),
      starter_quota_bytes: this.starterQuotaBytes,
    };
  }

  updateStarterConfig(quotaBytes: number, adminToken?: string): {
    starter_storage_enabled: boolean;
    starter_s3_configured: boolean;
    starter_quota_bytes: number;
  } {
    this.assertAdminAccess(adminToken);
    const nextQuota = Math.floor(Number(quotaBytes));
    if (!Number.isFinite(nextQuota) || nextQuota < 1024 * 1024 || nextQuota > 100 * 1024 * 1024 * 1024) {
      throw new Error('Starter bucket quota must be between 1 MB and 100 GB.');
    }
    this.starterQuotaBytes = nextQuota;
    for (const uid of pooledStore.listAllUserIdsWithAccounts()) {
      ensureStarterAccountIfEnabled(uid, this.starterQuotaBytes);
    }
    this.addAudit('admin', 'admin_starter_config_updated', 'starter_storage', null, {
      starter_quota_bytes: this.starterQuotaBytes,
    });
    return this.getStarterConfig();
  }

  getWorkspace(userId?: string): WorkspacePayload {
    const supabaseConfigured = Boolean(process.env.VITE_SUPABASE_URL && process.env.VITE_SUPABASE_ANON_KEY);
    const appUrl = process.env.APP_URL || 'http://localhost:3000';
    const targetProfile = this.getProfileById(userId) ?? this.profile;
    this.ensureUserPooledProvisioned(targetProfile.user_id);

    return {
      mode: supabaseConfigured ? 'supabase' : 'demo',
      demo_notice:
        'Credential-Pooled Environment · Link Cloudflare R2, Backblaze B2, Storj, Tigris, MEGA, WebDAV, or SFTP directly using encrypted credentials.',
      feature_flags: {
        skyvault_s3_configured: isSkyVaultS3Configured(),
        starter_storage_enabled: isStarterStorageEnabled(),
        starter_s3_configured: isStarterS3Configured(),
        starter_quota_bytes: this.starterQuotaBytes,
      },
      profile: { ...targetProfile },
      entitlements: this.getEntitlements(targetProfile.user_id),
      providers: listProviderDefinitions(),
      plans: this.plans.map((p) => ({ ...p })),
      subscriptions: [...this.subscriptions],
      gateway_availability: getGatewayAvailability(appUrl),
      cloud_accounts: this.cloudAccounts.map((acc) => ({ ...acc })),
      native_storage: this.getNativeStorageState(),
      drawers: DRAWERS,
      files: this.files.map((f) => ({ ...f })),
      backup_runs: [...this.backupRuns],
      backup_exclusions: [...this.backupExclusions],
      recovery_jobs: [...this.recoveryJobs],
      audit_log: [...this.auditLog],
      integrations: this.getIntegrations(),
    };
  }

  getPlans(): PlanRecord[] {
    return this.plans;
  }

  getFiles(includeTrashed = false): VaultFileRecord[] {
    return this.files.filter((f) => (includeTrashed ? true : !f.is_trashed));
  }

  getCloudAccounts(): CloudAccountRecord[] {
    return this.cloudAccounts;
  }

  getBackupState() {
    return {
      runs: this.backupRuns,
      exclusions: this.backupExclusions,
    };
  }

  getRecoveryJobs(): RecoveryJobRecord[] {
    return this.recoveryJobs;
  }

  private syncActiveAccountRecord(): void {
    const key = this.profile.email.toLowerCase();
    const existing = this.accountsByEmail.get(key);
    if (existing) {
      this.accountsByEmail.set(key, {
        ...existing,
        profile: { ...this.profile },
      });
    }
    this.persistState();
  }

  registerAccount(input: {
    full_name: string;
    email: string;
    password: string;
    theme_preference?: ThemePreference;
  }): { profile: ProfileRecord; session_token: string } {
    const cleanName = input.full_name.trim().replace(/\s+/g, ' ');
    if (cleanName.length < 2 || cleanName.length > 80) {
      throw new Error('Full name must be between 2 and 80 characters.');
    }
    const normalizedEmail = input.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 160) {
      throw new Error('Enter a valid email address.');
    }
    if (this.accountsByEmail.has(normalizedEmail)) {
      const err = new Error('An account with this email already exists. Please sign in.');
      (err as Error & { statusCode?: number }).statusCode = 409;
      throw err;
    }

    const password = input.password;
    if (
      typeof password !== 'string' ||
      password.length < 8 ||
      password.length > 128 ||
      !/[a-zA-Z]/.test(password) ||
      !/\d/.test(password)
    ) {
      throw new Error('Password must be 8–128 characters and include at least one letter and one number.');
    }

    const theme: ThemePreference =
      input.theme_preference && ['light', 'dark', 'system'].includes(input.theme_preference)
        ? input.theme_preference
        : this.profile.theme_preference;

    const { salt, passwordHash } = hashPassword(password);
    const newProfile: ProfileRecord = {
      user_id: `usr-${crypto.randomBytes(6).toString('hex')}`,
      email: normalizedEmail,
      full_name: cleanName,
      role: 'user',
      plan_id: 'free',
      theme_preference: theme,
      vault_used_bytes: 0,
    };

    this.accountsByEmail.set(normalizedEmail, {
      profile: { ...newProfile },
      salt,
      passwordHash,
    });
    this.profile = { ...newProfile };

    const sessionToken = crypto.randomBytes(32).toString('hex');
    this.sessions.set(sessionToken, newProfile.email);
    this.ensureUserPooledProvisioned(newProfile.user_id);

    this.addAudit('user', 'account_created', 'profiles', newProfile.user_id, {
      plan_id: 'free',
    });

    return { profile: { ...newProfile }, session_token: sessionToken };
  }

  loginAccount(input: {
    email: string;
    password: string;
  }): { profile: ProfileRecord; session_token: string } {
    const normalizedEmail = input.email.trim().toLowerCase();
    const record = this.accountsByEmail.get(normalizedEmail);
    if (!record || typeof input.password !== 'string') {
      const err = new Error('Invalid email or password.');
      (err as Error & { statusCode?: number }).statusCode = 401;
      throw err;
    }

    if (!verifyPassword(input.password, record.salt, record.passwordHash)) {
      const err = new Error('Invalid email or password.');
      (err as Error & { statusCode?: number }).statusCode = 401;
      throw err;
    }

    this.profile = { ...record.profile, role: 'user' };
    const sessionToken = crypto.randomBytes(32).toString('hex');
    this.sessions.set(sessionToken, record.profile.email);
    this.ensureUserPooledProvisioned(record.profile.user_id);

    this.addAudit('user', 'user_signed_in', 'profiles', record.profile.user_id, {});

    return { profile: { ...this.profile }, session_token: sessionToken };
  }

  syncSupabaseUser(input: {
    user_id: string;
    email: string;
    full_name?: string;
    theme_preference?: ThemePreference;
  }): { profile: ProfileRecord; session_token: string } {
    const normalizedEmail = input.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 160) {
      throw new Error('Verified Supabase account is missing a valid email address.');
    }

    let record = this.accountsByEmail.get(normalizedEmail);
    if (!record) {
      const cleanName = (input.full_name || normalizedEmail.split('@')[0] || 'Sky Vault User')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 80);
      const randomCreds = hashPassword(crypto.randomBytes(24).toString('hex'));
      const createdProfile: ProfileRecord = {
        user_id: input.user_id.trim() || `usr-${crypto.randomBytes(6).toString('hex')}`,
        email: normalizedEmail,
        full_name: cleanName.length >= 2 ? cleanName : 'Sky Vault User',
        role: 'user',
        plan_id: 'free',
        theme_preference:
          input.theme_preference && ['light', 'dark', 'system'].includes(input.theme_preference)
            ? input.theme_preference
            : 'system',
        vault_used_bytes: 0,
      };
      record = {
        profile: createdProfile,
        salt: randomCreds.salt,
        passwordHash: randomCreds.passwordHash,
      };
      this.accountsByEmail.set(normalizedEmail, record);
    } else if (input.full_name?.trim()) {
      const nextName = input.full_name.trim().replace(/\s+/g, ' ').slice(0, 80);
      if (nextName.length >= 2) {
        record.profile = { ...record.profile, full_name: nextName, role: 'user' };
        this.accountsByEmail.set(normalizedEmail, record);
      }
    }

    this.profile = { ...record.profile, role: 'user' };
    const sessionToken = crypto.randomBytes(32).toString('hex');
    this.sessions.set(sessionToken, record.profile.email);
    this.ensureUserPooledProvisioned(record.profile.user_id);

    this.addAudit('user', 'user_signed_in_supabase', 'profiles', record.profile.user_id, {});
    return { profile: { ...this.profile }, session_token: sessionToken };
  }

  verifySession(token: string): ProfileRecord | null {
    const email = this.sessions.get(token);
    if (!email) return null;
    const record = this.accountsByEmail.get(email.toLowerCase());
    return record ? { ...record.profile, role: 'user' } : null;
  }

  logoutSession(token: string): void {
    this.sessions.delete(token);
  }

  deleteUserAccount(userId: string): { deleted: true } {
    // 1. Delete user's native files from volume
    if (this.profile.user_id === userId) {
      for (const nf of this.nativeFiles) {
        deleteNativeFileBytes(userId, nf.storage_key);
      }
      this.nativeFiles = [];
    }

    // 2. Delete user's encrypted credentials in both vaults and all pooled data
    tokenVault.deleteUserCredentials(userId);
    pooledStore.deleteAllUserData(userId);

    // 3. Remove user account & revoke sessions
    let deletedEmail: string | null = null;
    for (const [emailKey, rec] of this.accountsByEmail.entries()) {
      if (rec.profile.user_id === userId) {
        deletedEmail = emailKey;
        this.accountsByEmail.delete(emailKey);
        this.userPasswordResets.delete(emailKey);
      }
    }
    if (deletedEmail) {
      for (const [token, sEmail] of this.sessions.entries()) {
        if (sEmail.toLowerCase() === deletedEmail) {
          this.sessions.delete(token);
        }
      }
    }

    // 4. Reset active in-memory profile pointer safely if needed
    if (this.profile.user_id === userId) {
      const nextAccount = this.accountsByEmail.values().next().value as StoredAccountRecord | undefined;
      this.profile = nextAccount
        ? { ...nextAccount.profile, role: 'user' }
        : {
            user_id: `usr-anon-${crypto.randomBytes(4).toString('hex')}`,
            email: 'guest@skyvault.local',
            full_name: 'Sky Vault User',
            role: 'user',
            plan_id: 'free',
            theme_preference: 'system',
            vault_used_bytes: 0,
          };
    }

    this.addAudit('user', 'user_account_deleted', 'profiles', userId, {});
    return { deleted: true };
  }

  async requestUserPasswordReset(emailInput: string): Promise<{
    accepted: true;
    email_configured: boolean;
    message: string;
  }> {
    const normalizedEmail = emailInput.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 160) {
      throw new Error('Enter a valid email address.');
    }

    const emailConfigured = isEmailDeliveryConfigured();
    const neutralMessage = emailConfigured
      ? 'If an account exists for that email address, a single-use password reset code has been sent.'
      : 'Password reset recorded. Email delivery (RESEND_API_KEY) is not configured in this sandbox; configure RESEND_API_KEY or Supabase Auth to send reset emails.';

    const account = this.accountsByEmail.get(normalizedEmail);
    if (!account) {
      return { accepted: true, email_configured: emailConfigured, message: neutralMessage };
    }

    const now = Date.now();
    const existing = this.userPasswordResets.get(normalizedEmail);
    const sameWindow = existing && now - existing.requestedAt < 15 * 60_000;
    if (sameWindow && existing.requestCount >= 3) {
      const err = new Error('Too many reset requests. Please wait 15 minutes before trying again.');
      (err as Error & { statusCode?: number }).statusCode = 429;
      throw err;
    }

    const rawCode = crypto.randomBytes(4).toString('hex').toUpperCase();
    this.userPasswordResets.set(normalizedEmail, {
      tokenHash: sha256Hex(rawCode),
      expiresAt: now + 15 * 60_000,
      attempts: 0,
      requestedAt: sameWindow ? existing.requestedAt : now,
      requestCount: sameWindow ? existing.requestCount + 1 : 1,
    });
    this.addAudit('user', 'user_password_reset_requested', 'profiles', account.profile.user_id, {});

    await sendPasswordResetEmail({ to: normalizedEmail, code: rawCode, scope: 'user' });
    return { accepted: true, email_configured: emailConfigured, message: neutralMessage };
  }

  confirmUserPasswordReset(input: {
    email: string;
    reset_code: string;
    new_password: string;
  }): { reset: true } {
    const normalizedEmail = input.email.trim().toLowerCase();
    const code = input.reset_code.trim().toUpperCase();
    const newPassword = input.new_password;

    if (
      typeof newPassword !== 'string' ||
      newPassword.length < 8 ||
      newPassword.length > 128 ||
      !/[a-zA-Z]/.test(newPassword) ||
      !/\d/.test(newPassword)
    ) {
      throw new Error(
        'New password must be 8–128 characters and include at least one letter and one number.',
      );
    }

    const resetRec = this.userPasswordResets.get(normalizedEmail);
    const account = this.accountsByEmail.get(normalizedEmail);
    if (!resetRec || !account || Date.now() > resetRec.expiresAt || resetRec.attempts >= 5) {
      if (resetRec && Date.now() > resetRec.expiresAt) {
        this.userPasswordResets.delete(normalizedEmail);
        this.persistState();
      }
      const err = new Error('Invalid or expired password reset code.');
      (err as Error & { statusCode?: number }).statusCode = 400;
      throw err;
    }

    const submittedHash = Buffer.from(sha256Hex(code), 'hex');
    const expectedHash = Buffer.from(resetRec.tokenHash, 'hex');
    if (
      submittedHash.length !== expectedHash.length ||
      !crypto.timingSafeEqual(submittedHash, expectedHash)
    ) {
      resetRec.attempts += 1;
      if (resetRec.attempts >= 5) {
        this.userPasswordResets.delete(normalizedEmail);
      }
      this.persistState();
      const err = new Error('Invalid or expired password reset code.');
      (err as Error & { statusCode?: number }).statusCode = 400;
      throw err;
    }

    const { salt, passwordHash } = hashPassword(newPassword);
    this.accountsByEmail.set(normalizedEmail, {
      ...account,
      salt,
      passwordHash,
    });
    this.userPasswordResets.delete(normalizedEmail);

    // Revoke existing sessions for this user
    for (const [token, sessionEmail] of this.sessions.entries()) {
      if (sessionEmail.toLowerCase() === normalizedEmail) {
        this.sessions.delete(token);
      }
    }

    this.addAudit('user', 'user_password_reset_completed', 'profiles', account.profile.user_id, {});
    return { reset: true };
  }

  getAdminAuthStatus(): { env_configured: boolean; claimed: boolean } {
    const envConfigured = Boolean(process.env.ADMIN_ACCESS_PASSWORD?.trim());
    return {
      env_configured: envConfigured,
      claimed: envConfigured || Boolean(this.adminCredential),
    };
  }

  setupAdminPassword(password: string): { admin_session_token: string; claimed: true } {
    if (process.env.ADMIN_ACCESS_PASSWORD?.trim()) {
      const err = new Error(
        'Administrator password is already managed by server configuration (ADMIN_ACCESS_PASSWORD). Sign in directly.',
      );
      (err as Error & { statusCode?: number }).statusCode = 409;
      throw err;
    }
    if (this.adminCredential) {
      const err = new Error(
        'Administrator password has already been configured. Sign in with your special admin password.',
      );
      (err as Error & { statusCode?: number }).statusCode = 409;
      throw err;
    }
    if (
      typeof password !== 'string' ||
      password.length < 8 ||
      password.length > 128 ||
      !/[a-zA-Z]/.test(password) ||
      !/\d/.test(password)
    ) {
      throw new Error(
        'Admin password must be 8–128 characters and include at least one letter and one number.',
      );
    }

    const { salt, passwordHash } = hashPassword(password);
    this.adminCredential = {
      salt,
      passwordHash,
      claimed_at: new Date().toISOString(),
    };
    const token = crypto.randomBytes(32).toString('hex');
    this.adminSessions.set(token, Date.now() + 12 * 60 * 60 * 1000);
    this.addAudit('admin', 'admin_password_claimed', 'admin_auth', null, {});
    return { admin_session_token: token, claimed: true };
  }

  loginAdmin(password: string): { admin_session_token: string } {
    if (typeof password !== 'string' || !password) {
      const err = new Error('Enter the special administrator password.');
      (err as Error & { statusCode?: number }).statusCode = 400;
      throw err;
    }

    const envPass = process.env.ADMIN_ACCESS_PASSWORD?.trim();
    if (envPass) {
      const a = crypto.createHash('sha256').update(password, 'utf8').digest();
      const b = crypto.createHash('sha256').update(envPass, 'utf8').digest();
      if (!crypto.timingSafeEqual(a, b)) {
        const err = new Error('Invalid administrator password.');
        (err as Error & { statusCode?: number }).statusCode = 401;
        throw err;
      }
    } else if (this.adminCredential) {
      if (!verifyPassword(password, this.adminCredential.salt, this.adminCredential.passwordHash)) {
        const err = new Error('Invalid administrator password.');
        (err as Error & { statusCode?: number }).statusCode = 401;
        throw err;
      }
    } else {
      const err = new Error(
        'Administrator access is not initialized on this server. Use Forgot Admin Password with the administrator recovery email or set ADMIN_ACCESS_PASSWORD in server secrets.',
      );
      (err as Error & { statusCode?: number; code?: string }).statusCode = 428;
      (err as Error & { statusCode?: number; code?: string }).code = 'ADMIN_PASSWORD_NOT_CONFIGURED';
      throw err;
    }

    const token = crypto.randomBytes(32).toString('hex');
    this.adminSessions.set(token, Date.now() + 12 * 60 * 60 * 1000);
    this.addAudit('admin', 'admin_signed_in', 'admin_auth', null, {});
    return { admin_session_token: token };
  }

  async requestAdminPasswordReset(emailInput: string): Promise<{
    accepted: true;
    email_configured: boolean;
    env_override: boolean;
    message: string;
  }> {
    const normalizedEmail = emailInput.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 160) {
      throw new Error('Enter a valid administrator recovery email address.');
    }

    const emailConfigured = isEmailDeliveryConfigured();
    const envOverride = Boolean(process.env.ADMIN_ACCESS_PASSWORD?.trim());
    const neutralMessage = emailConfigured
      ? 'If that email matches the authorized administrator recovery address, a single-use admin reset code has been sent.'
      : 'Admin recovery request checked. Configure RESEND_API_KEY to dispatch reset codes via email, or update ADMIN_ACCESS_PASSWORD in server secrets.';

    if (!isAuthorizedAdminRecoveryEmail(normalizedEmail)) {
      return {
        accepted: true,
        email_configured: emailConfigured,
        env_override: envOverride,
        message: neutralMessage,
      };
    }

    const now = Date.now();
    const existing = this.adminPasswordReset;
    const sameWindow = existing && now - existing.requestedAt < 15 * 60_000;
    if (sameWindow && existing.requestCount >= 3) {
      const err = new Error('Too many admin recovery requests. Wait 15 minutes before retrying.');
      (err as Error & { statusCode?: number }).statusCode = 429;
      throw err;
    }

    const rawCode = crypto.randomBytes(5).toString('hex').toUpperCase();
    this.adminPasswordReset = {
      tokenHash: sha256Hex(rawCode),
      expiresAt: now + 15 * 60_000,
      attempts: 0,
      requestedAt: sameWindow ? existing.requestedAt : now,
      requestCount: sameWindow ? existing.requestCount + 1 : 1,
    };
    this.addAudit('admin', 'admin_password_reset_requested', 'admin_auth', null, {});

    await sendPasswordResetEmail({ to: normalizedEmail, code: rawCode, scope: 'admin' });
    return {
      accepted: true,
      email_configured: emailConfigured,
      env_override: envOverride,
      message: neutralMessage,
    };
  }

  confirmAdminPasswordReset(input: {
    email: string;
    reset_code: string;
    new_password: string;
  }): { reset: true; env_override: boolean } {
    const normalizedEmail = input.email.trim().toLowerCase();
    const code = input.reset_code.trim().toUpperCase();
    const newPassword = input.new_password;

    if (
      typeof newPassword !== 'string' ||
      newPassword.length < 8 ||
      newPassword.length > 128 ||
      !/[a-zA-Z]/.test(newPassword) ||
      !/\d/.test(newPassword)
    ) {
      throw new Error(
        'New admin password must be 8–128 characters and include at least one letter and one number.',
      );
    }

    const resetRec = this.adminPasswordReset;
    if (
      !isAuthorizedAdminRecoveryEmail(normalizedEmail) ||
      !resetRec ||
      Date.now() > resetRec.expiresAt ||
      resetRec.attempts >= 5
    ) {
      if (resetRec && Date.now() > resetRec.expiresAt) {
        this.adminPasswordReset = null;
        this.persistState();
      }
      const err = new Error('Invalid or expired administrator reset code.');
      (err as Error & { statusCode?: number }).statusCode = 400;
      throw err;
    }

    const submittedHash = Buffer.from(sha256Hex(code), 'hex');
    const expectedHash = Buffer.from(resetRec.tokenHash, 'hex');
    if (
      submittedHash.length !== expectedHash.length ||
      !crypto.timingSafeEqual(submittedHash, expectedHash)
    ) {
      resetRec.attempts += 1;
      if (resetRec.attempts >= 5) {
        this.adminPasswordReset = null;
      }
      this.persistState();
      const err = new Error('Invalid or expired administrator reset code.');
      (err as Error & { statusCode?: number }).statusCode = 400;
      throw err;
    }

    const { salt, passwordHash } = hashPassword(newPassword);
    this.adminCredential = {
      salt,
      passwordHash,
      claimed_at: new Date().toISOString(),
    };
    this.adminPasswordReset = null;
    this.adminSessions.clear();
    this.addAudit('admin', 'admin_password_reset_completed', 'admin_auth', null, {});

    return {
      reset: true,
      env_override: Boolean(process.env.ADMIN_ACCESS_PASSWORD?.trim()),
    };
  }

  verifyAdminSession(token?: string): boolean {
    if (!token) return false;
    const expiresAt = this.adminSessions.get(token);
    if (!expiresAt) return false;
    if (Date.now() > expiresAt) {
      this.adminSessions.delete(token);
      return false;
    }
    return true;
  }

  logoutAdminSession(token: string): void {
    this.adminSessions.delete(token);
  }

  updateTheme(theme: ThemePreference): ProfileRecord {
    this.profile = { ...this.profile, theme_preference: theme };
    this.syncActiveAccountRecord();
    this.addAudit('user', 'theme_preference_updated', 'profiles', this.profile.user_id, { theme });
    return this.profile;
  }

  /* ==========================================================================
     EXTERNAL CLOUD ACCOUNT MANAGEMENT & LIMIT ENFORCEMENT
     ========================================================================== */
  registerConnectedAccount(input: {
    provider: CloudProvider;
    account_label: string;
    account_email: string;
    external_account_id: string;
    connection_source: CloudAccountRecord['connection_source'];
    quota_total_bytes: number | null;
    quota_used_bytes: number;
    granted_scopes: string[];
    token_expires_at: string | null;
    credentials: Omit<StoredProviderCredentials, 'account_id' | 'user_id' | 'provider'>;
    initial_files?: Array<{
      remote_file_id: string;
      name: string;
      remote_path: string;
      mime_type: string;
      size_bytes: number;
      modified_at: string;
      drawer_slug: DrawerSlug;
    }>;
  }): CloudAccountRecord {
    const def = getProviderDefinition(input.provider);
    if (!def) throw new Error('Unknown storage provider.');

    // Prevent duplicate connection records for the same provider account
    const duplicate = this.cloudAccounts.find(
      (a) =>
        a.provider === input.provider &&
        a.external_account_id &&
        a.external_account_id === input.external_account_id,
    );

    if (duplicate && duplicate.status !== 'disconnected') {
      throw new Error(
        `${def.name} account "${input.account_email}" is already connected to Sky Vault. Use Sync Now or connect a different account.`,
      );
    }

    // Enforce backend subscription connected-account limit!
    this.assertAccountLimitAllowsConnection(duplicate?.id);

    const accountId = duplicate?.id ?? `acc-${input.provider}-${crypto.randomBytes(4).toString('hex')}`;
    const isNearFull =
      input.quota_total_bytes !== null &&
      input.quota_total_bytes > 0 &&
      input.quota_used_bytes / input.quota_total_bytes > 0.85;

    const record: CloudAccountRecord = {
      id: accountId,
      provider: input.provider,
      account_label: input.account_label || def.name,
      account_email: input.account_email,
      external_account_id: input.external_account_id,
      connection_source: input.connection_source,
      quota_total_bytes: input.quota_total_bytes,
      quota_used_bytes: input.quota_used_bytes,
      status: isNearFull ? 'warning' : 'connected',
      health_note: isNearFull
        ? 'Connected · Approaching provider quota limit'
        : `Healthy · Authorized via ${def.auth_method.toUpperCase()}`,
      last_sync_at: new Date().toISOString(),
      granted_scopes: input.granted_scopes,
      supported_operations: def.capabilities,
      token_expires_at: input.token_expires_at,
    };

    tokenVault.setCredentials(accountId, {
      ...input.credentials,
      account_id: accountId,
      user_id: this.profile.user_id,
      provider: input.provider,
    });

    if (duplicate) {
      const idx = this.cloudAccounts.findIndex((a) => a.id === duplicate.id);
      this.cloudAccounts[idx] = record;
    } else {
      this.cloudAccounts.unshift(record);
    }

    if (input.initial_files && input.initial_files.length > 0) {
      this.mergeRemoteFilesForAccount(record, input.initial_files);
    }

    this.addAudit('user', 'cloud_account_connected', 'cloud_accounts', accountId, {
      provider: input.provider,
      account_email: input.account_email,
      connection_source: input.connection_source,
    });

    return record;
  }

  private mergeRemoteFilesForAccount(
    account: CloudAccountRecord,
    remoteFiles: Array<{
      remote_file_id: string;
      name: string;
      remote_path: string;
      mime_type: string;
      size_bytes: number;
      modified_at: string;
      drawer_slug: DrawerSlug;
    }>,
  ): void {
    // Replace prior cached live files for this specific account without touching other accounts
    this.files = this.files.filter(
      (f) => !(f.cloud_account_id === account.id && f.is_live_remote),
    );

    const mapped: VaultFileRecord[] = remoteFiles.map((rf) => ({
      id: `live-${account.id}-${sha256Hex(rf.remote_file_id).slice(0, 10)}`,
      drawer_slug: rf.drawer_slug,
      cloud_account_id: account.id,
      account_label: account.account_label,
      account_email: account.account_email,
      provider: account.provider,
      remote_path: rf.remote_path,
      name: rf.name,
      mime_type: rf.mime_type,
      size_bytes: rf.size_bytes,
      sha256_checksum: sha256Hex(`${account.id}:${rf.remote_file_id}:${rf.size_bytes}`),
      backup_status: 'not_backed_up',
      replica_count: 1,
      version_number: 1,
      is_trashed: false,
      trashed_at: null,
      modified_at: rf.modified_at,
      preview_note: `Live synced from ${account.account_label}`,
      is_live_remote: true,
      remote_file_id: rf.remote_file_id,
    }));

    this.files.unshift(...mapped);
    this.persistState();
  }

  async syncCloudAccountById(accountId: string): Promise<CloudAccountRecord> {
    const idx = this.cloudAccounts.findIndex((a) => a.id === accountId);
    if (idx === -1) throw new Error('Cloud account not found.');
    const acc = this.cloudAccounts[idx];

    if (acc.status === 'disconnected') {
      this.assertAccountLimitAllowsConnection(acc.id);
    }

    const creds = tokenVault.getCredentials(acc.id, this.profile.user_id);
    if (!creds) {
      this.cloudAccounts[idx] = {
        ...acc,
        status: 'expired',
        health_note: 'Encrypted credentials missing · Reconnect this storage account',
      };
      this.persistState();
      throw new Error('Stored credentials missing · Please reconnect this storage account.');
    }

    const adapter = getProviderAdapter(acc.provider);
    const identity = await adapter.verifyAndFetchIdentity(creds);
    const nearFull =
      identity.quota_total_bytes !== null &&
      identity.quota_total_bytes > 0 &&
      identity.quota_used_bytes / identity.quota_total_bytes > 0.85;

    const updated: CloudAccountRecord = {
      ...acc,
      account_email: identity.account_email,
      quota_total_bytes: identity.quota_total_bytes,
      quota_used_bytes: identity.quota_used_bytes,
      status: nearFull ? 'warning' : 'connected',
      health_note: nearFull ? 'Connected · Approaching provider quota limit' : 'Healthy · Live sync verified',
      last_sync_at: new Date().toISOString(),
      token_expires_at: null,
    };

    this.cloudAccounts[idx] = updated;
    this.addAudit('user', 'cloud_account_synced', 'cloud_accounts', acc.id, {
      provider: acc.provider,
    });
    return updated;
  }

  async disconnectCloudAccountById(accountId: string, actor: AuditLogRecord['actor'] = 'user'): Promise<CloudAccountRecord> {
    const idx = this.cloudAccounts.findIndex((a) => a.id === accountId);
    if (idx === -1) throw new Error('Cloud account not found.');
    const acc = this.cloudAccounts[idx];

    const creds = tokenVault.getCredentials(acc.id, this.profile.user_id);
    if (creds) {
      tokenVault.deleteCredentials(acc.id);
    }

    const updated: CloudAccountRecord = {
      ...acc,
      status: 'disconnected',
      health_note: 'Disconnected by user · Credentials revoked from Sky Vault',
      token_expires_at: null,
    };
    this.cloudAccounts[idx] = updated;

    this.addAudit(actor, 'cloud_account_disconnected', 'cloud_accounts', acc.id, {
      provider: acc.provider,
      account_email: acc.account_email,
    });
    return updated;
  }

  getDecryptedCredentialsForAccount(accountId: string): {
    account: CloudAccountRecord;
    credentials: StoredProviderCredentials | null;
  } {
    const account = this.cloudAccounts.find((a) => a.id === accountId);
    if (!account) throw new Error('Connected cloud account not found.');
    return {
      account,
      credentials: tokenVault.getCredentials(account.id, this.profile.user_id),
    };
  }

  toggleCloudAccountConnection(provider: CloudProvider, action: 'connect' | 'disconnect'): CloudAccountRecord {
    const def = getProviderDefinition(provider);
    if (!def) throw new Error('Unsupported storage provider.');
    const idx = this.cloudAccounts.findIndex((a) => a.provider === provider);
    if (idx === -1) throw new Error('Cloud account not found');
    const acc = this.cloudAccounts[idx];

    if (action === 'connect') {
      this.assertAccountLimitAllowsConnection(acc.id);
    }

    if (action === 'disconnect') {
      tokenVault.deleteCredentials(acc.id);
    }

    const updated: CloudAccountRecord =
      action === 'connect'
        ? {
            ...acc,
            status:
              acc.quota_total_bytes && acc.quota_used_bytes / Math.max(1, acc.quota_total_bytes) > 0.85
                ? 'warning'
                : 'connected',
            health_note: 'Healthy · Credential connection active',
            last_sync_at: new Date().toISOString(),
          }
        : {
            ...acc,
            status: 'disconnected',
            health_note: 'Disconnected by user',
          };

    this.cloudAccounts[idx] = updated;
    this.addAudit('user', `cloud_account_${action}`, 'cloud_accounts', updated.id, { provider });
    return updated;
  }

  /* ==========================================================================
     NATIVE SKY VAULT STORAGE (SEPARATE FROM EXTERNAL ACCOUNTS)
     ========================================================================== */
  createNativeFolder(folderName: string, parentPath = '/'): NativeVaultFolderRecord {
    const ent = this.getEntitlements();
    if (!ent.has_native_vault_access) {
      throw new Error(
        `My Sky Vault Storage is available on paid plans. Upgrade to Premium (${this.plans.find((p) => p.id === 'premium')?.max_cloud_accounts ?? 15} accounts + 100 GB native storage) to create folders and upload files.`,
      );
    }

    const cleanName = folderName.replace(/[/\\]/g, '').trim();
    if (!cleanName) throw new Error('Folder name is required.');
    const normalizedParent = parentPath.startsWith('/') ? parentPath : `/${parentPath}`;
    const fullPath = normalizedParent === '/' ? `/${cleanName}` : `${normalizedParent.replace(/\/$/, '')}/${cleanName}`;

    if (this.nativeFolders.some((f) => f.path.toLowerCase() === fullPath.toLowerCase())) {
      throw new Error(`Folder "${fullPath}" already exists.`);
    }

    const folder: NativeVaultFolderRecord = {
      id: `nf-${crypto.randomBytes(4).toString('hex')}`,
      path: fullPath,
      name: cleanName,
      parent_path: normalizedParent,
      created_at: new Date().toISOString(),
    };
    this.nativeFolders.push(folder);
    this.addAudit('user', 'native_folder_created', 'native_storage', folder.id, { path: fullPath });
    return folder;
  }

  uploadNativeFile(input: {
    name: string;
    folder_path: string;
    mime_type: string;
    content: Buffer;
  }): NativeVaultFileRecord {
    const ent = this.getEntitlements();
    if (ent.subscription_status === 'expired' || ent.subscription_status === 'cancelled') {
      throw new Error(
        'Your subscription has expired. Existing native files are preserved for download during the retention window, but new uploads require renewing your plan.',
      );
    }
    if (!ent.has_native_vault_access || ent.vault_quota_bytes <= 0) {
      throw new Error(
        'Your Free plan does not include native Sky Vault Storage. Upgrade to Premium or Premium Plus to unlock Sky Vault Storage.',
      );
    }
    if (ent.vault_used_bytes + input.content.byteLength > ent.vault_quota_bytes) {
      throw new Error(
        'Native Sky Vault Storage quota exceeded. Remove unused native files or upgrade to Premium Plus.',
      );
    }

    const cleanName = path.basename(input.name).replace(/[/\\]/g, '_').trim();
    if (!cleanName) throw new Error('Valid filename is required.');
    const folderPath = input.folder_path.startsWith('/') ? input.folder_path : `/${input.folder_path}`;
    const storageKey = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}-${cleanName}`;

    const written = writeNativeFileBytes(this.profile.user_id, storageKey, input.content);
    const now = new Date().toISOString();
    const record: NativeVaultFileRecord & { storage_key: string } = {
      id: `nvf-${crypto.randomBytes(5).toString('hex')}`,
      name: cleanName,
      folder_path: folderPath,
      mime_type: input.mime_type || 'application/octet-stream',
      size_bytes: written.size_bytes,
      sha256_checksum: written.sha256_checksum,
      backup_status: 'verified',
      sync_status: 'synced',
      version_number: 1,
      created_at: now,
      modified_at: now,
      storage_key: storageKey,
    };

    this.nativeFiles.unshift(record);
    this.profile.vault_used_bytes = this.nativeFiles.reduce((s, f) => s + f.size_bytes, 0);
    this.syncActiveAccountRecord();
    this.addAudit('user', 'native_file_uploaded', 'native_storage', record.id, {
      name: cleanName,
      folder_path: folderPath,
      size_bytes: written.size_bytes,
      sha256: written.sha256_checksum,
    });

    const { storage_key: _sk, ...publicRecord } = record;
    return publicRecord;
  }

  readNativeFile(fileId: string): { file: NativeVaultFileRecord; buffer: Buffer } {
    const target = this.nativeFiles.find((f) => f.id === fileId);
    if (!target) throw new Error('Native Sky Vault file not found.');
    const buffer = readNativeFileBytes(this.profile.user_id, target.storage_key);
    if (!buffer) {
      throw new Error('Stored file payload could not be located on the storage volume.');
    }
    const { storage_key: _sk, ...publicRecord } = target;
    return { file: publicRecord, buffer };
  }

  deleteNativeFile(fileId: string): { deleted_id: string } {
    const idx = this.nativeFiles.findIndex((f) => f.id === fileId);
    if (idx === -1) throw new Error('Native Sky Vault file not found.');
    const [removed] = this.nativeFiles.splice(idx, 1);
    deleteNativeFileBytes(this.profile.user_id, removed.storage_key);
    this.profile.vault_used_bytes = this.nativeFiles.reduce((s, f) => s + f.size_bytes, 0);
    this.syncActiveAccountRecord();
    this.addAudit('user', 'native_file_deleted', 'native_storage', fileId, { name: removed.name });
    return { deleted_id: fileId };
  }

  /* ==========================================================================
     SUBSCRIPTIONS, BILLING, DOWNGRADE & EXPIRATION LIFECYCLE
     ========================================================================== */
  resolveRequestUser(bearerToken?: string): ProfileRecord {
    if (bearerToken) {
      const verified = this.verifySession(bearerToken);
      if (!verified) {
        const err = new Error('Invalid or expired session token.') as Error & { statusCode?: number };
        err.statusCode = 401;
        throw err;
      }
      this.ensureUserPooledProvisioned(verified.user_id);
      return verified;
    }
    const err = new Error('Authentication required.') as Error & { statusCode?: number };
    err.statusCode = 401;
    throw err;
  }

  createPendingCheckout(input: {
    user_id?: string;
    email?: string;
    plan_id: PlanId;
    gateway: Exclude<PaymentGateway, 'free'>;
    billing_cycle: 'monthly' | 'annual';
  }): PendingCheckoutRecord {
    const plan = this.plans.find((p) => p.id === input.plan_id);
    if (!plan) throw new Error('Unknown subscription plan.');
    const amount = input.billing_cycle === 'annual' ? plan.price_ngn_annual : plan.price_ngn_monthly;
    if (amount <= 0) throw new Error('Free plan does not require gateway checkout.');

    const reference = `SV-${input.gateway.toUpperCase()}-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const record: PendingCheckoutRecord = {
      reference,
      user_id: input.user_id ?? this.profile.user_id,
      email: input.email ?? this.profile.email,
      plan_id: plan.id,
      gateway: input.gateway,
      billing_cycle: input.billing_cycle,
      amount_ngn: amount,
      status: 'pending',
      created_at: new Date().toISOString(),
    };
    this.pendingCheckouts.set(reference, record);
    this.persistState();
    return record;
  }

  getPendingCheckout(reference: string): PendingCheckoutRecord | undefined {
    return this.pendingCheckouts.get(reference);
  }

  getSubscriptionByReference(reference: string): SubscriptionRecord | undefined {
    return this.subscriptions.find(
      (s) => s.gateway_reference === reference && s.status === 'active',
    );
  }

  markCheckoutFailed(
    reference: string,
    reason: string,
    status: 'failed' | 'abandoned' = 'failed',
  ): void {
    const existing = this.pendingCheckouts.get(reference);
    if (existing && existing.status === 'pending') {
      this.pendingCheckouts.set(reference, {
        ...existing,
        status,
        failure_reason: reason,
      });
    }
    this.addAudit('system', `payment_${status}`, 'subscriptions', reference, { reason });
  }

  claimWebhookEventKey(eventKey: string): boolean {
    if (this.processedWebhookKeys.has(eventKey)) {
      return false;
    }
    this.processedWebhookKeys.add(eventKey);
    if (this.processedWebhookKeys.size > 500) {
      const oldest = this.processedWebhookKeys.values().next().value;
      if (oldest) this.processedWebhookKeys.delete(oldest);
    }
    this.persistState();
    return true;
  }

  activateVerifiedSubscription(input: {
    plan_id: PlanId;
    gateway: PaymentGateway;
    billing_cycle: 'monthly' | 'annual';
    gateway_reference: string;
    amount_ngn: number;
    verification_note: string;
    intended_user_id?: string;
    actor?: AuditLogRecord['actor'];
  }): {
    profile: ProfileRecord;
    subscription: SubscriptionRecord;
    entitlements: EntitlementSummary;
    already_processed: boolean;
  } {
    const plan = this.plans.find((p) => p.id === input.plan_id);
    if (!plan) throw new Error('Unknown plan.');

    if (input.intended_user_id && input.intended_user_id !== this.profile.user_id) {
      const matched = Array.from(this.accountsByEmail.values()).find(
        (acc) => acc.profile.user_id === input.intended_user_id,
      );
      if (!matched) {
        const err = new Error('Transaction user does not match any registered Sky Vault profile.') as Error & {
          statusCode?: number;
        };
        err.statusCode = 403;
        throw err;
      }
      // Switch active profile reference if needed for single-tenant demo workspace store
      this.profile = { ...matched.profile };
    }

    // Strict idempotency protection: prevent duplicate activation or double renewal extension
    const alreadyActive = this.subscriptions.find(
      (s) => s.gateway_reference === input.gateway_reference && s.status === 'active',
    );
    if (alreadyActive) {
      return {
        profile: { ...this.profile },
        subscription: alreadyActive,
        entitlements: this.getEntitlements(),
        already_processed: true,
      };
    }

    const durationDays = input.billing_cycle === 'annual' ? 365 : 30;
    const currentActivePaid = this.subscriptions.find(
      (s) =>
        s.plan_id === plan.id &&
        s.status === 'active' &&
        s.expires_at &&
        new Date(s.expires_at).getTime() > Date.now(),
    );
    const renewalAnchorMs =
      currentActivePaid?.expires_at && this.profile.plan_id === plan.id
        ? Math.max(Date.now(), new Date(currentActivePaid.expires_at).getTime())
        : Date.now();

    const subscription: SubscriptionRecord = {
      id: `sub-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      plan_id: plan.id,
      gateway: input.gateway,
      gateway_reference: input.gateway_reference,
      amount_ngn: input.amount_ngn,
      billing_cycle: input.billing_cycle,
      status: 'active',
      paid_at: new Date().toISOString(),
      expires_at:
        plan.id === 'free'
          ? null
          : new Date(renewalAnchorMs + durationDays * 86400_000).toISOString(),
      verification_note: input.verification_note,
    };

    this.profile = { ...this.profile, plan_id: plan.id };
    this.subscriptionLifecycleState = plan.id === 'free' ? 'free' : 'active';
    this.gracePeriodEndsAt = null;

    const pending = this.pendingCheckouts.get(input.gateway_reference);
    if (pending) {
      this.pendingCheckouts.set(input.gateway_reference, {
        ...pending,
        status: 'completed',
        completed_at: new Date().toISOString(),
      });
    }

    this.subscriptions.unshift(subscription);
    this.syncActiveAccountRecord();

    const entitlements = this.getEntitlements();
    this.addAudit(input.actor ?? 'user', 'subscription_activated', 'subscriptions', subscription.id, {
      plan_id: plan.id,
      gateway: input.gateway,
      reference: input.gateway_reference,
      amount_ngn: input.amount_ngn,
      expires_at: subscription.expires_at,
    });

    return {
      profile: { ...this.profile },
      subscription,
      entitlements,
      already_processed: false,
    };
  }

  downgradeToFree(reason = 'User downgraded to Free plan'): {
    profile: ProfileRecord;
    entitlements: EntitlementSummary;
  } {
    const freePlan = this.plans.find((p) => p.id === 'free') ?? this.plans[0];
    this.profile = { ...this.profile, plan_id: freePlan.id };
    this.subscriptionLifecycleState = 'free';
    this.gracePeriodEndsAt = null;

    // IMPORTANT: Never auto-disconnect external accounts or delete native files!
    const subscription: SubscriptionRecord = {
      id: `sub-${Date.now()}`,
      plan_id: freePlan.id,
      gateway: 'free',
      gateway_reference: `SV-DOWNGRADE-${Date.now()}`,
      amount_ngn: 0,
      billing_cycle: 'monthly',
      status: 'active',
      paid_at: new Date().toISOString(),
      expires_at: null,
      verification_note: reason,
    };
    this.subscriptions.unshift(subscription);
    this.syncActiveAccountRecord();

    const entitlements = this.getEntitlements();
    this.addAudit('user', 'subscription_downgraded_free', 'subscriptions', subscription.id, {
      preserved_accounts: entitlements.connected_accounts_count,
      limit_exceeded: entitlements.limit_exceeded,
      native_used_bytes: entitlements.vault_used_bytes,
    });

    return { profile: this.profile, entitlements };
  }

  applySubscriptionLifecycle(
    action: 'enter_grace_period' | 'expire_subscription' | 'cancel_subscription' | 'refund_latest' | 'restore_active',
    options?: { isAdmin?: boolean },
  ): EntitlementSummary {
    const currentPlan = this.getActivePlan();
    if (action === 'enter_grace_period') {
      const graceDays = Math.max(7, currentPlan.grace_period_days || 14);
      this.subscriptionLifecycleState = 'grace_period';
      this.gracePeriodEndsAt = new Date(Date.now() + graceDays * 86400_000).toISOString();
      if (this.subscriptions[0]) {
        this.subscriptions[0] = {
          ...this.subscriptions[0],
          status: 'past_due',
          grace_until: this.gracePeriodEndsAt,
        };
      }
      this.addAudit('system', 'subscription_grace_period', 'subscriptions', this.subscriptions[0]?.id ?? null, {
        grace_until: this.gracePeriodEndsAt,
      });
    } else if (action === 'expire_subscription') {
      this.subscriptionLifecycleState = 'expired';
      this.gracePeriodEndsAt = null;
      if (this.subscriptions[0]) {
        this.subscriptions[0] = { ...this.subscriptions[0], status: 'expired' };
      }
      this.addAudit('system', 'subscription_expired', 'subscriptions', this.subscriptions[0]?.id ?? null, {
        native_files_preserved: this.nativeFiles.length,
        connected_accounts_preserved: this.cloudAccounts.length,
      });
    } else if (action === 'cancel_subscription') {
      this.subscriptionLifecycleState = 'cancelled';
      if (this.subscriptions[0]) {
        this.subscriptions[0] = { ...this.subscriptions[0], status: 'cancelled' };
      }
      this.addAudit('user', 'subscription_cancelled', 'subscriptions', this.subscriptions[0]?.id ?? null, {});
    } else if (action === 'refund_latest') {
      this.subscriptionLifecycleState = 'expired';
      if (this.subscriptions[0]) {
        this.subscriptions[0] = {
          ...this.subscriptions[0],
          status: 'refunded',
          verification_note: 'Refunded via gateway · Native files preserved under retention policy',
        };
      }
      this.addAudit('system', 'subscription_refunded', 'subscriptions', this.subscriptions[0]?.id ?? null, {});
    } else if (action === 'restore_active') {
      if (this.profile.plan_id !== 'free' && !options?.isAdmin) {
        const latestPaid = this.subscriptions.find((s) => s.plan_id === this.profile.plan_id);
        const unexpired =
          latestPaid &&
          latestPaid.status !== 'refunded' &&
          latestPaid.status !== 'cancelled' &&
          latestPaid.expires_at &&
          new Date(latestPaid.expires_at).getTime() > Date.now();
        if (!unexpired) {
          const err = new Error(
            'Paid subscription cannot be restored without an active verified payment or administrator authorization.',
          ) as Error & { statusCode?: number };
          err.statusCode = 403;
          throw err;
        }
      }
      this.subscriptionLifecycleState = this.profile.plan_id === 'free' ? 'free' : 'active';
      this.gracePeriodEndsAt = null;
      if (this.subscriptions[0]) {
        this.subscriptions[0] = { ...this.subscriptions[0], status: 'active' };
      }
      this.addAudit(options?.isAdmin ? 'admin' : 'user', 'subscription_restored', 'subscriptions', this.subscriptions[0]?.id ?? null, {});
    }

    this.persistState();
    return this.getEntitlements();
  }

  /* ==========================================================================
     ADMIN SUBSCRIPTION CONFIGURATION
     ========================================================================== */
  assertAdminAccess(adminToken?: string): void {
    if (!this.verifyAdminSession(adminToken)) {
      const err = new Error(
        'Administrator authentication is required to access or modify the Admin Config Dashboard.',
      );
      (err as Error & { statusCode?: number }).statusCode = 403;
      throw err;
    }
  }

  updatePlanConfig(
    planId: string,
    updates: Partial<{
      name: string;
      audience_label: string;
      max_cloud_accounts: number;
      vault_quota_bytes: number;
      price_ngn_monthly: number;
      price_ngn_annual: number;
      grace_period_days: number;
      retention_days: number;
      version_history_days: number;
      duplicate_copy_protection: boolean;
      lossless_dedup_tools: boolean;
      enhanced_recovery: boolean;
      billing_intervals: Array<'monthly' | 'annual'>;
    }>,
    adminToken?: string,
  ): PlanRecord {
    this.assertAdminAccess(adminToken);
    const idx = this.plans.findIndex((p) => p.id === planId);
    if (idx === -1) throw new Error('Plan not found.');
    const current = this.plans[idx];

    const nextMaxAccounts =
      updates.max_cloud_accounts !== undefined
        ? Math.floor(Number(updates.max_cloud_accounts))
        : current.max_cloud_accounts;
    if (!Number.isFinite(nextMaxAccounts) || nextMaxAccounts < 1 || nextMaxAccounts > 500) {
      throw new Error('Connected account limit must be between 1 and 500.');
    }

    const nextQuotaBytes =
      updates.vault_quota_bytes !== undefined
        ? Math.floor(Number(updates.vault_quota_bytes))
        : current.vault_quota_bytes;
    if (!Number.isFinite(nextQuotaBytes) || nextQuotaBytes < 0) {
      throw new Error('Native Sky Vault quota cannot be negative.');
    }

    const nextMonthly =
      updates.price_ngn_monthly !== undefined
        ? Math.floor(Number(updates.price_ngn_monthly))
        : current.price_ngn_monthly;
    const nextAnnual =
      updates.price_ngn_annual !== undefined
        ? Math.floor(Number(updates.price_ngn_annual))
        : current.price_ngn_annual;
    if (nextMonthly < 0 || nextAnnual < 0) {
      throw new Error('Subscription prices cannot be negative.');
    }

    const nextGrace =
      updates.grace_period_days !== undefined
        ? Math.max(0, Math.floor(Number(updates.grace_period_days)))
        : current.grace_period_days;
    const nextRetention =
      updates.retention_days !== undefined
        ? Math.max(0, Math.floor(Number(updates.retention_days)))
        : current.retention_days;

    const updated: PlanRecord = {
      ...current,
      name: updates.name?.trim() || current.name,
      audience_label: updates.audience_label?.trim() || current.audience_label,
      max_cloud_accounts: nextMaxAccounts,
      vault_quota_bytes: nextQuotaBytes,
      price_ngn_monthly: nextMonthly,
      price_ngn_annual: nextAnnual,
      grace_period_days: nextGrace,
      retention_days: nextRetention,
      version_history_days:
        updates.version_history_days !== undefined
          ? Math.max(0, Math.floor(Number(updates.version_history_days)))
          : current.version_history_days,
      duplicate_copy_protection:
        updates.duplicate_copy_protection ?? current.duplicate_copy_protection,
      lossless_dedup_tools: updates.lossless_dedup_tools ?? current.lossless_dedup_tools,
      enhanced_recovery: updates.enhanced_recovery ?? current.enhanced_recovery,
      billing_intervals:
        updates.billing_intervals && updates.billing_intervals.length > 0
          ? updates.billing_intervals
          : current.billing_intervals,
    };

    this.plans[idx] = updated;
    this.addAudit('admin', 'admin_plan_config_updated', 'plans', planId, {
      max_cloud_accounts: updated.max_cloud_accounts,
      vault_quota_bytes: updated.vault_quota_bytes,
      price_ngn_monthly: updated.price_ngn_monthly,
      grace_period_days: updated.grace_period_days,
    });
    return updated;
  }

  createCustomPlan(
    input: {
      id: string;
      name: string;
      tier_code: PlanRecord['tier_code'];
      audience_label: string;
      max_cloud_accounts: number;
      vault_quota_bytes: number;
      price_ngn_monthly: number;
      price_ngn_annual: number;
      grace_period_days: number;
      retention_days: number;
    },
    adminToken?: string,
  ): PlanRecord {
    this.assertAdminAccess(adminToken);
    const cleanId = input.id.toLowerCase().replace(/[^a-z0-9_]/g, '_').trim();
    if (!cleanId || this.plans.some((p) => p.id === cleanId)) {
      throw new Error('Provide a unique alphanumeric plan ID.');
    }
    if (input.max_cloud_accounts < 1 || input.vault_quota_bytes < 0) {
      throw new Error('Account limit must be >= 1 and native storage >= 0.');
    }

    const plan: PlanRecord = {
      id: cleanId,
      tier_code: input.tier_code,
      name: input.name.trim(),
      audience_label: input.audience_label.trim() || 'Custom configured storage tier',
      logo_path:
        input.tier_code === 'diamond'
          ? '/brand/logo-diamond.png'
          : input.tier_code === 'gold'
            ? '/brand/logo-gold.png'
            : '/brand/logo-stone.png',
      logo_alt: `Sky Vault ${input.name.trim()} Tier`,
      vault_quota_bytes: Math.floor(input.vault_quota_bytes),
      max_cloud_accounts: Math.floor(input.max_cloud_accounts),
      price_ngn_monthly: Math.max(0, Math.floor(input.price_ngn_monthly)),
      price_ngn_annual: Math.max(0, Math.floor(input.price_ngn_annual)),
      billing_intervals: ['monthly', 'annual'],
      grace_period_days: Math.max(0, Math.floor(input.grace_period_days)),
      retention_days: Math.max(0, Math.floor(input.retention_days)),
      duplicate_copy_protection: true,
      lossless_dedup_tools: true,
      version_history_days: 90,
      enhanced_recovery: true,
      sort_order: this.plans.length + 1,
    };

    this.plans.push(plan);
    this.addAudit('admin', 'admin_custom_plan_created', 'plans', plan.id, {
      max_cloud_accounts: plan.max_cloud_accounts,
      vault_quota_bytes: plan.vault_quota_bytes,
    });
    return plan;
  }

  /* ==========================================================================
     FILES, BACKUPS, RECOVERY & SVI ACTIONS
     ========================================================================== */
  uploadFile(input: {
    name: string;
    drawer_slug: DrawerSlug;
    provider: FileLocationProvider;
    cloud_account_id?: string | null;
    mime_type: string;
    content_base64?: string;
    size_bytes?: number;
  }): { file: VaultFileRecord; duplicate_skipped: boolean; matched_file?: string } {
    const cleanName = input.name.replace(/[/\\]/g, '_').trim();
    if (!cleanName) throw new Error('File name is required');

    const rawBytes = input.content_base64
      ? Buffer.from(input.content_base64, 'base64')
      : Buffer.from(`${cleanName}:${input.size_bytes ?? 1024}`);
    const checksum = sha256Hex(rawBytes);
    const sizeBytes = input.content_base64 ? rawBytes.byteLength : Math.max(1, input.size_bytes ?? 1024);
    const plan = this.getActivePlan();

    if (input.provider === 'sky_vault') {
      const nv = this.uploadNativeFile({
        name: cleanName,
        folder_path: `/${input.drawer_slug}`,
        mime_type: input.mime_type || 'application/octet-stream',
        content: rawBytes,
      });
      const existingDuplicate = this.files.find((f) => !f.is_trashed && f.sha256_checksum === checksum);
      const mirrored: VaultFileRecord = {
        id: nv.id,
        drawer_slug: input.drawer_slug,
        cloud_account_id: null,
        account_label: 'My Sky Vault Storage',
        provider: 'sky_vault',
        remote_path: `${nv.folder_path}/${nv.name}`,
        name: nv.name,
        mime_type: nv.mime_type,
        size_bytes: nv.size_bytes,
        sha256_checksum: nv.sha256_checksum,
        backup_status: 'verified',
        replica_count: existingDuplicate ? existingDuplicate.replica_count + 1 : 1,
        version_number: 1,
        is_trashed: false,
        trashed_at: null,
        modified_at: nv.modified_at,
        preview_note: 'Stored in Native Sky Vault Storage · SHA-256 verified',
      };
      this.files.unshift(mirrored);
      this.persistState();
      return {
        file: mirrored,
        duplicate_skipped: Boolean(existingDuplicate && plan.lossless_dedup_tools),
        matched_file: existingDuplicate?.name,
      };
    }

    const account = input.cloud_account_id
      ? this.cloudAccounts.find((a) => a.id === input.cloud_account_id)
      : this.cloudAccounts.find((a) => a.provider === input.provider);

    if (!account) {
      throw new Error(`No connected account found for ${input.provider}. Connect an account first.`);
    }

    const existingDuplicate = this.files.find((f) => !f.is_trashed && f.sha256_checksum === checksum);

    const newFile: VaultFileRecord = {
      id: `file-${Date.now()}`,
      drawer_slug: input.drawer_slug,
      cloud_account_id: account.id,
      account_label: account.account_label,
      account_email: account.account_email,
      provider: input.provider,
      remote_path: `/SkyVault Uploads/${cleanName}`,
      name: cleanName,
      mime_type: input.mime_type || 'application/octet-stream',
      size_bytes: sizeBytes,
      sha256_checksum: checksum,
      backup_status: 'not_backed_up',
      replica_count: existingDuplicate ? existingDuplicate.replica_count + 1 : 1,
      version_number: 1,
      is_trashed: false,
      trashed_at: null,
      modified_at: new Date().toISOString(),
      preview_note: `Lossless SHA-256 computed${existingDuplicate ? ` · Byte-identical to ${existingDuplicate.name}` : ''}`,
    };

    if (existingDuplicate) {
      this.files = this.files.map((f) =>
        f.sha256_checksum === checksum ? { ...f, replica_count: f.replica_count + 1 } : f,
      );
    }

    this.files.unshift(newFile);
    this.addAudit('user', 'file_uploaded', 'files', newFile.id, {
      name: cleanName,
      provider: input.provider,
      account_id: account.id,
      sha256: checksum,
      size_bytes: sizeBytes,
    });

    return {
      file: newFile,
      duplicate_skipped: Boolean(existingDuplicate && plan.lossless_dedup_tools),
      matched_file: existingDuplicate?.name,
    };
  }

  renameFile(fileId: string, newName: string, actor: AuditLogRecord['actor'] = 'user'): VaultFileRecord {
    const clean = newName.replace(/[/\\]/g, '_').trim();
    if (!clean) throw new Error('New file name cannot be empty');
    const idx = this.files.findIndex((f) => f.id === fileId);
    if (idx === -1) throw new Error('File not found');
    const current = this.files[idx];
    const parentDir = current.remote_path.slice(0, current.remote_path.lastIndexOf('/') + 1);
    const updated: VaultFileRecord = {
      ...current,
      name: clean,
      remote_path: `${parentDir}${clean}`,
      modified_at: new Date().toISOString(),
    };
    this.files[idx] = updated;
    this.addAudit(actor, 'file_renamed', 'files', fileId, { from: current.name, to: clean });
    return updated;
  }

  moveFile(
    fileId: string,
    targetDrawer: DrawerSlug,
    targetPath?: string,
    actor: AuditLogRecord['actor'] = 'user',
  ): VaultFileRecord {
    const idx = this.files.findIndex((f) => f.id === fileId);
    if (idx === -1) throw new Error('File not found');
    const current = this.files[idx];
    const cleanPath = targetPath?.trim()
      ? targetPath.startsWith('/')
        ? targetPath.trim()
        : `/${targetPath.trim()}`
      : `/${targetDrawer.charAt(0).toUpperCase() + targetDrawer.slice(1)}/${current.name}`;
    const updated: VaultFileRecord = {
      ...current,
      drawer_slug: targetDrawer,
      remote_path: cleanPath,
      modified_at: new Date().toISOString(),
    };
    this.files[idx] = updated;
    this.addAudit(actor, 'file_moved', 'files', fileId, {
      drawer: targetDrawer,
      remote_path: cleanPath,
    });
    return updated;
  }

  trashOrRestoreFile(
    fileId: string,
    trashed: boolean,
    confirmOnlyCopy = false,
    actor: AuditLogRecord['actor'] = 'user',
  ): VaultFileRecord {
    const idx = this.files.findIndex((f) => f.id === fileId);
    if (idx === -1) throw new Error('File not found');
    const current = this.files[idx];

    if (trashed && current.replica_count <= 1 && !confirmOnlyCopy) {
      throw new Error(
        `Single-copy safeguard: "${current.name}" has only 1 known copy (${current.backup_status}). Confirm safeguard override or back it up before trashing.`,
      );
    }

    const updated: VaultFileRecord = {
      ...current,
      is_trashed: trashed,
      trashed_at: trashed ? new Date().toISOString() : null,
    };
    this.files[idx] = updated;
    this.addAudit(actor, trashed ? 'file_trashed' : 'file_restored', 'files', fileId, {
      name: current.name,
    });
    return updated;
  }

  permanentlyDeleteFile(fileId: string, confirmOnlyCopy = false): { deleted_id: string } {
    const idx = this.files.findIndex((f) => f.id === fileId);
    if (idx === -1) throw new Error('File not found');
    const target = this.files[idx];
    if (!target.is_trashed) {
      throw new Error('Move the file to Trash before permanent deletion.');
    }
    if (target.replica_count <= 1 && !confirmOnlyCopy) {
      throw new Error(
        `Cannot permanently delete "${target.name}" because it is the user's only copy without explicit recovery confirmation.`,
      );
    }
    this.files.splice(idx, 1);
    this.addAudit('user', 'file_permanently_deleted', 'files', fileId, { name: target.name });
    return { deleted_id: fileId };
  }

  retryFailedBackup(runId: string): BackupRunRecord {
    const idx = this.backupRuns.findIndex((r) => r.id === runId);
    if (idx === -1) throw new Error('Backup run not found');

    const retried: BackupRunRecord = {
      id: `run-${Date.now()}`,
      device_name: this.backupRuns[idx].device_name,
      window_label: 'Manual Retry',
      status: 'verified',
      files_processed: 1,
      bytes_transferred: this.backupRuns[idx].bytes_transferred || 12_400_000,
      bytes_saved_dedup: 0,
      error_message: null,
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    };
    this.files = this.files.map((f) =>
      f.backup_status === 'failed' ? { ...f, backup_status: 'verified' } : f,
    );
    this.backupRuns.unshift(retried);
    this.addAudit('user', 'backup_retried', 'backup_runs', retried.id, { original_run_id: runId });
    return retried;
  }

  addBackupExclusion(folderPath: string, reason: string): BackupExclusionRecord {
    const clean = folderPath.trim();
    if (!clean.startsWith('/')) {
      throw new Error('Exclusion path must start with "/" (e.g. /Downloads/Temp).');
    }
    const item: BackupExclusionRecord = {
      id: `excl-${Date.now()}`,
      folder_path: clean,
      reason: reason.trim() || 'User excluded',
      created_at: new Date().toISOString(),
    };
    this.backupExclusions.unshift(item);
    this.addAudit('user', 'backup_exclusion_added', 'backup_exclusions', item.id, { folder_path: clean });
    return item;
  }

  removeBackupExclusion(exclusionId: string): void {
    const idx = this.backupExclusions.findIndex((e) => e.id === exclusionId);
    if (idx === -1) throw new Error('Exclusion rule not found');
    const [removed] = this.backupExclusions.splice(idx, 1);
    this.addAudit('user', 'backup_exclusion_removed', 'backup_exclusions', exclusionId, {
      folder_path: removed.folder_path,
    });
  }

  createRecoveryJob(input: {
    target_type: RecoveryJobRecord['target_type'];
    target_provider: FileLocationProvider | null;
    file_ids: string[];
  }): { job: RecoveryJobRecord; manifest: Array<{ id: string; name: string; sha256_checksum: string; size_bytes: number }> } {
    const selected = this.files.filter((f) => input.file_ids.includes(f.id) && !f.is_trashed);
    if (selected.length === 0) {
      throw new Error('Select at least one active file for recovery.');
    }
    const totalBytes = selected.reduce((sum, f) => sum + f.size_bytes, 0);
    const allVerified = selected.every((f) => /^[a-f0-9]{64}$/i.test(f.sha256_checksum));

    const job: RecoveryJobRecord = {
      id: `rec-${Date.now()}`,
      target_type: input.target_type,
      target_provider: input.target_provider,
      file_ids: selected.map((f) => f.id),
      file_count: selected.length,
      total_bytes: totalBytes,
      checksum_verified: allVerified,
      status: allVerified ? 'completed' : 'failed',
      created_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    };

    if (input.target_type === 'integrity_check' && allVerified) {
      this.files = this.files.map((f) =>
        input.file_ids.includes(f.id) && f.backup_status === 'not_backed_up'
          ? { ...f, backup_status: 'verified', replica_count: Math.max(2, f.replica_count) }
          : f,
      );
    }

    this.recoveryJobs.unshift(job);
    this.addAudit('user', 'recovery_job_executed', 'recovery_jobs', job.id, {
      target_type: input.target_type,
      file_count: job.file_count,
      checksum_verified: job.checksum_verified,
    });

    return {
      job,
      manifest: selected.map((f) => ({
        id: f.id,
        name: f.name,
        sha256_checksum: f.sha256_checksum,
        size_bytes: f.size_bytes,
      })),
    };
  }

  registerPendingSviAction(action: Omit<PendingSviAction, 'action_id'>): PendingSviAction {
    const actionId = `svi-act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const full: PendingSviAction = { action_id: actionId, ...action };
    this.pendingSviActions.set(actionId, full);
    return full;
  }

  async confirmSviAction(actionId: string): Promise<{
    action: PendingSviAction;
    result?: unknown;
    navigate_to?: string;
    open_provider_id?: CloudProvider;
    open_registration_url?: string;
  }> {
    const pending = this.pendingSviActions.get(actionId);
    if (!pending) {
      throw new Error('Pending action not found or already processed.');
    }
    if (pending.blocked_reason) {
      throw new Error(pending.blocked_reason);
    }

    this.pendingSviActions.delete(actionId);

    if (pending.action_type === 'rename_file') {
      const result = this.renameFile(pending.file_id, pending.params.new_name, 'svi');
      return { action: pending, result };
    }
    if (pending.action_type === 'move_file') {
      const result = this.moveFile(
        pending.file_id,
        pending.params.target_drawer as DrawerSlug,
        pending.params.target_path,
        'svi',
      );
      return { action: pending, result };
    }
    if (pending.action_type === 'trash_file') {
      const result = this.trashOrRestoreFile(pending.file_id, true, false, 'svi');
      return { action: pending, result };
    }
    if (pending.action_type === 'disconnect_account') {
      const result = await this.disconnectCloudAccountById(pending.file_id, 'svi');
      return { action: pending, result };
    }
    if (pending.action_type === 'connect_provider') {
      const providerId = pending.params.provider_id as CloudProvider;
      this.addAudit('svi', 'svi_connect_workflow_opened', 'providers', providerId, {});
      return {
        action: pending,
        navigate_to: 'discover',
        open_provider_id: providerId,
      };
    }
    if (pending.action_type === 'create_provider_account') {
      const providerId = pending.params.provider_id as CloudProvider;
      const def = getProviderDefinition(providerId);
      this.addAudit('svi', 'svi_registration_guided', 'providers', providerId, {});
      return {
        action: pending,
        navigate_to: 'discover',
        open_provider_id: providerId,
        open_registration_url: def?.registration_url,
      };
    }
    if (pending.action_type === 'upgrade_plan') {
      this.addAudit('svi', 'svi_upgrade_guided', 'plans', pending.params.target_plan_id ?? null, {});
      return {
        action: pending,
        navigate_to: 'plans',
      };
    }

    throw new Error('Unsupported SVI action type');
  }

  cancelSviAction(actionId: string): void {
    const pending = this.pendingSviActions.get(actionId);
    if (pending) {
      this.addAudit('user', 'svi_action_cancelled', 'svi_actions', pending.file_id, {
        action_type: pending.action_type,
      });
      this.pendingSviActions.delete(actionId);
    }
  }

  recordSviQuery(promptLength: number, toolsUsed: string[]): void {
    this.addAudit('svi', 'svi_query', 'svi_conversations', null, {
      prompt_length: promptLength,
      tools_used: toolsUsed,
    });
  }
}

export const workspaceStore = new WorkspaceStore();
