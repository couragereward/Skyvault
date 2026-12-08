import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CloudProvider,
  DrawerSlug,
  FileLocationProvider,
  PaymentGateway,
  PendingSviAction,
  PlanId,
  PooledAccountView,
  PooledFileView,
  PooledProviderId,
  PooledS3PresetId,
  PooledStorageSummary,
  PooledUserSettings,
  ProfileRecord,
  RecoveryJobRecord,
  ThemePreference,
  TierCode,
  WorkspacePayload,
} from '../types/skyvault';

const THEME_STORAGE_KEY = 'skyvault.theme';

function readStoredTheme(): ThemePreference | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (val === 'light' || val === 'dark' || val === 'system') {
      return val;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return null;
}

function writeStoredTheme(theme: ThemePreference): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage access restrictions
  }
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`) as Error & {
      code?: string;
      status?: number;
      payload?: Record<string, unknown>;
    };
    err.code = data?.code;
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data as T;
}

export interface BootstrapStatus {
  mode: 'demo' | 'supabase';
  supabase_configured: boolean;
}

export interface PooledProviderPresetInfo {
  id: string;
  provider: PooledProviderId;
  preset: PooledS3PresetId | null;
  name: string;
  typicalFreeQuotaBytes: number;
  typicalFreeQuotaHint: string;
  defaultEndpointHint: string;
  defaultRegion: string;
  credentialFields: Array<{
    key: string;
    label: string;
    type: 'text' | 'password' | 'url' | 'number';
    placeholder: string;
    required: boolean;
  }>;
  disclaimer: string;
  enabled: boolean;
}

export interface PooledStatePayload {
  summary: PooledStorageSummary;
  accounts: PooledAccountView[];
  files: PooledFileView[];
}

export interface PooledPresetsPayload {
  presets: PooledProviderPresetInfo[];
  skyvaultS3Configured: boolean;
  maxFreeAccountsPerProvider: number;
}

export type PooledCredentialInput =
  | {
      kind: 's3';
      preset: PooledS3PresetId;
      endpoint: string;
      region?: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      forcePathStyle?: boolean;
    }
  | {
      kind: 'mega';
      email: string;
      password: string;
    }
  | {
      kind: 'webdav';
      url: string;
      username: string;
      password: string;
      basePath?: string;
    }
  | {
      kind: 'sftp';
      host: string;
      port: number;
      username: string;
      password?: string;
      privateKey?: string;
      basePath?: string;
    };

export function useWorkspace() {
  const queryClient = useQueryClient();

  const [localTheme, setLocalTheme] = useState<ThemePreference | null>(() => readStoredTheme());
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [adminSessionToken, setAdminSessionToken] = useState<string | null>(null);

  const activeToken = sessionToken ?? adminSessionToken;

  const authHeaders = useCallback(
    (tokenOverride?: string | null): Record<string, string> => {
      const tok = tokenOverride ?? sessionToken ?? adminSessionToken;
      return tok ? { Authorization: `Bearer ${tok}` } : {};
    },
    [sessionToken, adminSessionToken],
  );

  const bootstrapQuery = useQuery<BootstrapStatus>({
    queryKey: ['auth-bootstrap'],
    queryFn: () => apiJson<BootstrapStatus>('/api/auth/bootstrap'),
    staleTime: 60_000,
  });

  const workspaceQuery = useQuery<WorkspacePayload>({
    queryKey: ['workspace', activeToken],
    queryFn: () =>
      apiJson<WorkspacePayload>('/api/workspace', {
        headers: authHeaders(activeToken),
      }),
    enabled: Boolean(activeToken),
    staleTime: 10_000,
  });

  const pooledStateQuery = useQuery<PooledStatePayload>({
    queryKey: ['pooled-state', sessionToken],
    queryFn: () =>
      apiJson<PooledStatePayload>('/api/pooled/state', {
        headers: authHeaders(sessionToken),
      }),
    enabled: Boolean(sessionToken),
    staleTime: 10_000,
  });

  const pooledPresetsQuery = useQuery<PooledPresetsPayload>({
    queryKey: ['pooled-presets', sessionToken],
    queryFn: () =>
      apiJson<PooledPresetsPayload>('/api/pooled/presets', {
        headers: authHeaders(sessionToken),
      }),
    enabled: Boolean(sessionToken),
    staleTime: 60_000,
  });

  const adminAuthStatusQuery = useQuery<{ env_configured: boolean; claimed: boolean }>({
    queryKey: ['admin-auth-status'],
    queryFn: () => apiJson<{ env_configured: boolean; claimed: boolean }>('/api/admin/auth/status'),
    staleTime: 15_000,
  });

  const themePreference: ThemePreference =
    localTheme ?? workspaceQuery.data?.profile.theme_preference ?? 'system';

  const activeTheme: 'light' | 'dark' | 'aura' =
    themePreference === 'dark' ? 'dark' : themePreference === 'light' ? 'light' : 'aura';

  const resolvedTheme: 'light' | 'dark' = activeTheme === 'dark' ? 'dark' : 'light';

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('dark', 'aura');
    let bgHex = '#F8FAF7';
    if (activeTheme === 'dark') {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
      bgHex = '#071C17';
    } else if (activeTheme === 'aura') {
      root.classList.add('aura');
      root.style.colorScheme = 'light';
      bgHex = '#E5E9DC';
    } else {
      root.style.colorScheme = 'light';
    }
    root.style.backgroundColor = bgHex;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', bgHex);
    }
  }, [activeTheme]);

  // Sync persisted localStorage theme to backend profile when authenticated
  useEffect(() => {
    const serverTheme = workspaceQuery.data?.profile.theme_preference;
    if (!serverTheme || !sessionToken) return;
    if (localTheme === null) {
      setLocalTheme(serverTheme);
      writeStoredTheme(serverTheme);
    } else if (localTheme !== serverTheme) {
      void apiJson('/api/profile/theme', {
        method: 'PATCH',
        headers: authHeaders(sessionToken),
        body: JSON.stringify({ theme_preference: localTheme }),
      })
        .then(() => queryClient.invalidateQueries({ queryKey: ['workspace'] }))
        .catch(() => undefined);
    }
  }, [workspaceQuery.data?.profile.theme_preference, localTheme, sessionToken, authHeaders, queryClient]);

  const invalidateAll = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['workspace'] }),
      queryClient.invalidateQueries({ queryKey: ['pooled-state'] }),
    ]);
  }, [queryClient]);

  const registerAccount = useMutation({
    mutationFn: async (payload: {
      full_name: string;
      email: string;
      password: string;
    }) => {
      const res = await apiJson<{ profile: ProfileRecord; session_token: string }>(
        '/api/auth/register',
        {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            theme_preference: themePreference,
          }),
        },
      );
      setSessionToken(res.session_token);
      return res;
    },
    onSuccess: invalidateAll,
  });

  const loginAccount = useMutation({
    mutationFn: async (payload: { email: string; password: string }) => {
      const res = await apiJson<{ profile: ProfileRecord; session_token: string }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      setSessionToken(res.session_token);
      return res;
    },
    onSuccess: invalidateAll,
  });

  const logoutAccount = useMutation({
    mutationFn: async () => {
      const token = sessionToken;
      setSessionToken(null);
      return apiJson<{ signed_out: boolean }>('/api/auth/logout', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
    },
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ['workspace'] });
      queryClient.removeQueries({ queryKey: ['pooled-state'] });
    },
  });

  const deleteAccount = useMutation({
    mutationFn: async () => {
      const token = sessionToken;
      const res = await apiJson<{ deleted: boolean }>('/api/auth/account', {
        method: 'DELETE',
        headers: authHeaders(token),
      });
      setSessionToken(null);
      return res;
    },
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ['workspace'] });
      queryClient.removeQueries({ queryKey: ['pooled-state'] });
    },
  });

  const setupAdminPassword = useMutation({
    mutationFn: async (password: string) => {
      const res = await apiJson<{ admin_session_token: string; claimed: boolean }>(
        '/api/admin/setup-password',
        {
          method: 'POST',
          body: JSON.stringify({ password }),
        },
      );
      setAdminSessionToken(res.admin_session_token);
      return res;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['admin-auth-status'] });
      await invalidateAll();
    },
  });

  const loginAdmin = useMutation({
    mutationFn: async (password: string) => {
      const res = await apiJson<{ admin_session_token: string }>('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      setAdminSessionToken(res.admin_session_token);
      return res;
    },
    onSuccess: invalidateAll,
  });

  const logoutAdmin = useMutation({
    mutationFn: async () => {
      const token = adminSessionToken;
      setAdminSessionToken(null);
      return apiJson<{ signed_out: boolean }>('/api/admin/logout', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
    },
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ['workspace'] });
    },
  });

  const requestUserForgotPassword = useMutation({
    mutationFn: (email: string) =>
      apiJson<{ accepted: boolean; email_configured: boolean; message: string }>(
        '/api/auth/forgot-password',
        {
          method: 'POST',
          body: JSON.stringify({ email }),
        },
      ),
  });

  const confirmUserResetPassword = useMutation({
    mutationFn: (payload: { email: string; reset_code: string; new_password: string }) =>
      apiJson<{ reset: boolean }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const requestAdminForgotPassword = useMutation({
    mutationFn: (email: string) =>
      apiJson<{
        accepted: boolean;
        email_configured: boolean;
        env_override: boolean;
        message: string;
      }>('/api/admin/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      }),
  });

  const confirmAdminResetPassword = useMutation({
    mutationFn: (payload: { email: string; reset_code: string; new_password: string }) =>
      apiJson<{ reset: boolean; env_override: boolean }>('/api/admin/reset-password', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const updateTheme = useMutation({
    mutationFn: async (theme: ThemePreference) => {
      setLocalTheme(theme);
      writeStoredTheme(theme);
      if (!sessionToken) {
        return { localOnly: true };
      }
      return apiJson('/api/profile/theme', {
        method: 'PATCH',
        headers: authHeaders(sessionToken),
        body: JSON.stringify({ theme_preference: theme }),
      });
    },
    onSuccess: async () => {
      if (sessionToken) {
        await queryClient.invalidateQueries({ queryKey: ['workspace'] });
      }
    },
  });

  const dismissLegacyNotice = useMutation({
    mutationFn: () =>
      apiJson<{ dismissed: boolean }>('/api/workspace/dismiss-legacy-notice', {
        method: 'POST',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  /* ========================================================================
     POOLED CREDENTIAL STORAGE MUTATIONS
     ======================================================================== */
  const testPooledConnection = useMutation({
    mutationFn: (credentials: PooledCredentialInput) =>
      apiJson<{
        ok: boolean;
        message: string;
        detectedUsedBytes?: number;
        detectedTotalBytes?: number;
      }>('/api/pooled/test', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify({ credentials }),
      }),
  });

  const connectPooledAccount = useMutation({
    mutationFn: (payload: {
      label: string;
      quotaBytes: number;
      credentials: PooledCredentialInput;
    }) =>
      apiJson<{
        account: PooledAccountView;
        exceedsFreeProviderLimit: boolean;
        warning: string | null;
        probeMessage: string;
        summary: PooledStorageSummary;
      }>('/api/pooled/accounts', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const updatePooledAccount = useMutation({
    mutationFn: (payload: {
      accountId: string;
      label?: string;
      quotaBytes?: number;
      priority?: number;
      disabled?: boolean;
      move?: 'up' | 'down';
    }) => {
      const { accountId, ...updates } = payload;
      return apiJson<{ accounts: PooledAccountView[]; summary: PooledStorageSummary }>(
        `/api/pooled/accounts/${encodeURIComponent(accountId)}`,
        {
          method: 'PATCH',
          headers: authHeaders(sessionToken),
          body: JSON.stringify(updates),
        },
      );
    },
    onSuccess: invalidateAll,
  });

  const testExistingPooledAccount = useMutation({
    mutationFn: (accountId: string) =>
      apiJson<{
        result: { ok: boolean; message: string };
        accounts: PooledAccountView[];
        summary: PooledStorageSummary;
      }>(`/api/pooled/accounts/${encodeURIComponent(accountId)}/test`, {
        method: 'POST',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const syncPooledAccount = useMutation({
    mutationFn: (accountId: string) =>
      apiJson<{ account: PooledAccountView; summary: PooledStorageSummary }>(
        `/api/pooled/accounts/${encodeURIComponent(accountId)}/sync`,
        {
          method: 'POST',
          headers: authHeaders(sessionToken),
        },
      ),
    onSuccess: invalidateAll,
  });

  const migratePooledAccount = useMutation({
    mutationFn: (accountId: string) =>
      apiJson<{
        migratedCount: number;
        failedCount: number;
        accounts: PooledAccountView[];
        files: PooledFileView[];
        summary: PooledStorageSummary;
      }>(`/api/pooled/accounts/${encodeURIComponent(accountId)}/migrate`, {
        method: 'POST',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const disconnectPooledAccount = useMutation({
    mutationFn: (accountId: string) =>
      apiJson<{
        removedAccountId: string;
        filesRemovedFromIndex: number;
        accounts: PooledAccountView[];
        files: PooledFileView[];
        summary: PooledStorageSummary;
      }>(`/api/pooled/accounts/${encodeURIComponent(accountId)}`, {
        method: 'DELETE',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const syncAllPooledAccounts = useMutation({
    mutationFn: () =>
      apiJson<{ accounts: PooledAccountView[]; summary: PooledStorageSummary }>(
        '/api/pooled/sync-all',
        {
          method: 'POST',
          headers: authHeaders(sessionToken),
        },
      ),
    onSuccess: invalidateAll,
  });

  const updatePooledSettings = useMutation({
    mutationFn: (payload: Partial<PooledUserSettings>) =>
      apiJson<{
        settings: PooledUserSettings;
        accounts: PooledAccountView[];
        summary: PooledStorageSummary;
      }>('/api/pooled/settings', {
        method: 'PATCH',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const deletePooledFile = useMutation({
    mutationFn: (fileId: string) =>
      apiJson<{
        deleted: boolean;
        accounts: PooledAccountView[];
        files: PooledFileView[];
        summary: PooledStorageSummary;
      }>(`/api/pooled/files/${encodeURIComponent(fileId)}`, {
        method: 'DELETE',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const uploadPooledFileChunked = useCallback(
    async (params: {
      file: File | null;
      fallbackName?: string;
      drawerSlug: DrawerSlug;
      onProgress?: (percent: number) => void;
    }) => {
      const headers = authHeaders(sessionToken);
      if (!params.file) {
        const name = (params.fallbackName ?? '').trim();
        if (!name) throw new Error('Select a file or provide a filename to upload.');
        params.onProgress?.(40);
        const res = await apiJson<{
          file: PooledFileView;
          accounts: PooledAccountView[];
          files: PooledFileView[];
          summary: PooledStorageSummary;
        }>('/api/pooled/upload', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name,
            drawerSlug: params.drawerSlug,
            mimeType: 'application/octet-stream',
          }),
        });
        params.onProgress?.(100);
        await invalidateAll();
        return res;
      }

      const file = params.file;
      const initRes = await apiJson<{
        uploadId: string;
        chunkSize: number;
        expiresAt: string;
      }>('/api/pooled/uploads/init', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          drawerSlug: params.drawerSlug,
          totalSize: file.size,
        }),
      });

      const { uploadId, chunkSize } = initRes;
      const totalParts = Math.max(1, Math.ceil(file.size / chunkSize));

      try {
        for (let partIndex = 0; partIndex < totalParts; partIndex++) {
          const start = partIndex * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          const slice = file.slice(start, end);

          let uploaded = false;
          let lastErr: Error | null = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const partRes = await fetch(
                `/api/pooled/uploads/${encodeURIComponent(uploadId)}/part/${partIndex}`,
                {
                  method: 'PUT',
                  headers: {
                    ...headers,
                    'Content-Type': 'application/octet-stream',
                  },
                  body: slice,
                },
              );
              if (!partRes.ok) {
                const errPayload = await partRes.json().catch(() => ({}));
                throw new Error(errPayload?.error || `Chunk upload failed (${partRes.status})`);
              }
              uploaded = true;
              break;
            } catch (err) {
              lastErr = err instanceof Error ? err : new Error('Chunk upload failed');
              await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
            }
          }
          if (!uploaded) {
            throw lastErr ?? new Error('Chunk upload failed after retries');
          }
          params.onProgress?.(Math.min(95, Math.round(((partIndex + 1) / totalParts) * 95)));
        }

        const completeRes = await apiJson<{
          file: PooledFileView;
          accounts: PooledAccountView[];
          files: PooledFileView[];
          summary: PooledStorageSummary;
        }>(`/api/pooled/uploads/${encodeURIComponent(uploadId)}/complete`, {
          method: 'POST',
          headers,
        });
        params.onProgress?.(100);
        await invalidateAll();
        return completeRes;
      } catch (err) {
        await fetch(`/api/pooled/uploads/${encodeURIComponent(uploadId)}`, {
          method: 'DELETE',
          headers,
        }).catch(() => undefined);
        throw err;
      }
    },
    [authHeaders, sessionToken, invalidateAll],
  );

  const downloadAuthenticatedBlob = useCallback(
    async (url: string, fallbackFileName: string) => {
      const res = await fetch(url, {
        headers: authHeaders(sessionToken),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = fallbackFileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
    },
    [authHeaders, sessionToken],
  );

  /* ========================================================================
     LEGACY / VAULT / BILLING / BACKUP / SVI MUTATIONS (BEARER AUTH)
     ======================================================================== */
  const connectKeyAccount = useMutation({
    mutationFn: (payload: {
      provider: CloudProvider;
      account_label: string;
      key_id?: string;
      secret_key?: string;
      bucket?: string;
      region?: string;
      endpoint_url?: string;
      instance_url?: string;
      username?: string;
    }) =>
      apiJson('/api/cloud-accounts/connect-key', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const syncCloudAccount = useMutation({
    mutationFn: (accountId: string) =>
      apiJson(`/api/cloud-accounts/${encodeURIComponent(accountId)}/sync`, {
        method: 'POST',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const disconnectCloudAccount = useMutation({
    mutationFn: (accountId: string) =>
      apiJson(`/api/cloud-accounts/${encodeURIComponent(accountId)}/disconnect`, {
        method: 'POST',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const createNativeFolder = useMutation({
    mutationFn: (payload: { name: string; parent_path: string }) =>
      apiJson('/api/native-storage/folders', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const uploadNativeFile = useMutation({
    mutationFn: (payload: {
      name: string;
      folder_path: string;
      mime_type: string;
      content_base64?: string;
    }) =>
      apiJson('/api/native-storage/upload', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const deleteNativeFile = useMutation({
    mutationFn: (fileId: string) =>
      apiJson(`/api/native-storage/files/${encodeURIComponent(fileId)}`, {
        method: 'DELETE',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const startCheckout = useMutation({
    mutationFn: async (payload: {
      plan_id: PlanId;
      gateway: PaymentGateway;
      billing_cycle: 'monthly' | 'annual';
    }) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...authHeaders(sessionToken),
      };
      const res = await fetch('/api/subscriptions/checkout', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.status === 428 && data?.code === 'PAYMENT_GATEWAY_NOT_CONFIGURED') {
        return {
          status: 'gateway_not_configured' as const,
          error: String(data.error),
          required_env_var: String(data.required_env_var ?? ''),
          webhook_url: String(data.webhook_url ?? ''),
          pending_reference: String(data.pending_reference ?? ''),
        };
      }
      if (!res.ok) {
        throw new Error(data?.error || `Checkout failed (${res.status})`);
      }
      await invalidateAll();
      return data as {
        status: string;
        authorization_url?: string;
        reference?: string;
        access_code?: string;
      };
    },
  });

  const verifyCheckout = useMutation({
    mutationFn: (payload: { reference: string; transaction_id?: string }) =>
      apiJson('/api/subscriptions/verify', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const downgradeToFree = useMutation({
    mutationFn: () =>
      apiJson('/api/subscriptions/downgrade', {
        method: 'POST',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const runSubscriptionLifecycle = useMutation({
    mutationFn: (
      action:
        | 'enter_grace_period'
        | 'expire_subscription'
        | 'cancel_subscription'
        | 'refund_latest'
        | 'restore_active',
    ) =>
      apiJson('/api/subscriptions/lifecycle', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify({ action }),
      }),
    onSuccess: invalidateAll,
  });

  const updateAdminPlanConfig = useMutation({
    mutationFn: (payload: { planId: string; updates: Record<string, unknown> }) =>
      apiJson(`/api/admin/plans/${encodeURIComponent(payload.planId)}`, {
        method: 'PATCH',
        headers: authHeaders(adminSessionToken),
        body: JSON.stringify(payload.updates),
      }),
    onSuccess: invalidateAll,
  });

  const createAdminCustomPlan = useMutation({
    mutationFn: (payload: {
      id: string;
      name: string;
      tier_code: TierCode;
      audience_label: string;
      max_cloud_accounts: number;
      vault_quota_bytes: number;
      price_ngn_monthly: number;
      price_ngn_annual: number;
      grace_period_days: number;
      retention_days: number;
    }) =>
      apiJson('/api/admin/plans', {
        method: 'POST',
        headers: authHeaders(adminSessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const uploadFile = useMutation({
    mutationFn: (payload: {
      name: string;
      drawer_slug: DrawerSlug;
      provider: FileLocationProvider;
      cloud_account_id?: string | null;
      mime_type: string;
      content_base64?: string;
      size_bytes?: number;
    }) =>
      apiJson('/api/files/upload', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const mutateFile = useMutation({
    mutationFn: (payload: {
      id: string;
      action: 'rename' | 'move' | 'trash' | 'restore';
      name?: string;
      drawer_slug?: DrawerSlug;
      remote_path?: string;
      confirm_only_copy?: boolean;
    }) =>
      apiJson(`/api/files/${payload.id}`, {
        method: 'PATCH',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const deleteFilePermanent = useMutation({
    mutationFn: (payload: { id: string; confirm_only_copy: boolean }) =>
      apiJson(`/api/files/${payload.id}?confirm_only_copy=${payload.confirm_only_copy}`, {
        method: 'DELETE',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const retryBackup = useMutation({
    mutationFn: (runId: string) =>
      apiJson(`/api/backups/retry/${runId}`, {
        method: 'POST',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const addExclusion = useMutation({
    mutationFn: (payload: { folder_path: string; reason: string }) =>
      apiJson('/api/backups/exclusions', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const removeExclusion = useMutation({
    mutationFn: (id: string) =>
      apiJson(`/api/backups/exclusions/${id}`, {
        method: 'DELETE',
        headers: authHeaders(sessionToken),
      }),
    onSuccess: invalidateAll,
  });

  const runRecoveryJob = useMutation({
    mutationFn: (payload: {
      target_type: RecoveryJobRecord['target_type'];
      target_provider: FileLocationProvider | null;
      file_ids: string[];
    }) =>
      apiJson<{
        job: RecoveryJobRecord;
        manifest: Array<{ id: string; name: string; sha256_checksum: string; size_bytes: number }>;
      }>('/api/recovery/jobs', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    onSuccess: invalidateAll,
  });

  const sendSviMessage = useCallback(
    (payload: {
      message: string;
      history: Array<{ role: 'user' | 'assistant'; content: string }>;
    }) =>
      apiJson<{
        reply: string;
        tools_used?: string[];
        pending_action?: PendingSviAction | null;
      }>('/api/svi/chat', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      }),
    [authHeaders, sessionToken],
  );

  const confirmSviAction = useCallback(
    async (payload: { action_id: string; decision: 'confirm' | 'cancel' }) => {
      const res = await apiJson<{
        confirmed?: boolean;
        cancelled?: boolean;
        navigate_to?: string;
        open_provider_id?: CloudProvider;
        open_registration_url?: string;
      }>('/api/svi/confirm', {
        method: 'POST',
        headers: authHeaders(sessionToken),
        body: JSON.stringify(payload),
      });
      if (payload.decision === 'confirm') {
        await invalidateAll();
      }
      return res;
    },
    [authHeaders, sessionToken, invalidateAll],
  );

  return {
    bootstrapQuery,
    workspaceQuery,
    pooledStateQuery,
    pooledPresetsQuery,
    adminAuthStatusQuery,
    sessionToken,
    adminSessionToken,
    activeTheme,
    resolvedTheme,
    themePreference,
    registerAccount,
    loginAccount,
    logoutAccount,
    deleteAccount,
    setupAdminPassword,
    loginAdmin,
    logoutAdmin,
    requestUserForgotPassword,
    confirmUserResetPassword,
    requestAdminForgotPassword,
    confirmAdminResetPassword,
    updateTheme,
    dismissLegacyNotice,
    testPooledConnection,
    connectPooledAccount,
    updatePooledAccount,
    testExistingPooledAccount,
    syncPooledAccount,
    migratePooledAccount,
    disconnectPooledAccount,
    syncAllPooledAccounts,
    updatePooledSettings,
    uploadPooledFileChunked,
    deletePooledFile,
    downloadAuthenticatedBlob,
    connectKeyAccount,
    syncCloudAccount,
    disconnectCloudAccount,
    createNativeFolder,
    uploadNativeFile,
    deleteNativeFile,
    startCheckout,
    verifyCheckout,
    downgradeToFree,
    runSubscriptionLifecycle,
    updateAdminPlanConfig,
    createAdminCustomPlan,
    uploadFile,
    mutateFile,
    deleteFilePermanent,
    retryBackup,
    addExclusion,
    removeExclusion,
    runRecoveryJob,
    sendSviMessage,
    confirmSviAction,
    invalidate: invalidateAll,
  };
}
