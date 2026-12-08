import type { ActiveCloudProvider, CloudProvider } from '../../src/types/skyvault.ts';
import { createStorageAdapter } from '../pooled/adapters/factory.ts';
import type { PooledProviderCredentials } from '../pooled/types.ts';
import type { StoredProviderCredentials } from '../security/tokenVault.ts';

export interface ProviderIdentityQuota {
  external_account_id: string;
  account_email: string;
  account_label?: string;
  quota_total_bytes: number | null;
  quota_used_bytes: number;
}

export interface StorageProviderAdapter {
  provider: CloudProvider;
  verifyAndFetchIdentity(creds: StoredProviderCredentials): Promise<ProviderIdentityQuota>;
}

function toPooledCreds(creds: StoredProviderCredentials): PooledProviderCredentials {
  if (
    creds.provider === 'cloudflare_r2' ||
    creds.provider === 'backblaze_b2' ||
    creds.provider === 'storj' ||
    creds.provider === 'tigris'
  ) {
    return {
      kind: 's3',
      preset: creds.provider,
      endpoint: creds.endpoint_url ?? '',
      region: creds.region || 'auto',
      bucket: creds.bucket ?? '',
      accessKeyId: creds.key_id ?? '',
      secretAccessKey: creds.secret_key ?? '',
      forcePathStyle: true,
    };
  }
  if (creds.provider === 'mega') {
    return {
      kind: 'mega',
      email: creds.username ?? '',
      password: creds.secret_key ?? '',
    };
  }
  if (creds.provider === 'webdav') {
    return {
      kind: 'webdav',
      url: creds.instance_url ?? creds.endpoint_url ?? '',
      username: creds.username ?? '',
      password: creds.secret_key ?? '',
    };
  }
  if (creds.provider === 'sftp') {
    return {
      kind: 'sftp',
      host: creds.endpoint_url ?? '',
      port: 22,
      username: creds.username ?? '',
      password: creds.secret_key,
    };
  }
  throw new Error('Unsupported storage provider.');
}

export function getProviderAdapter(provider: CloudProvider): StorageProviderAdapter {
  const activeProviders: ActiveCloudProvider[] = [
    'cloudflare_r2',
    'backblaze_b2',
    'storj',
    'tigris',
    'mega',
    'webdav',
    'sftp',
  ];
  if (!activeProviders.includes(provider as ActiveCloudProvider)) {
    return {
      provider,
      async verifyAndFetchIdentity() {
        throw new Error('Unsupported storage provider.');
      },
    };
  }

  return {
    provider,
    async verifyAndFetchIdentity(creds) {
      const adapter = createStorageAdapter(toPooledCreds(creds));
      const res = await adapter.testConnection();
      return {
        external_account_id: `${creds.provider}:${creds.bucket || creds.username || creds.account_id}`,
        account_email: creds.bucket || creds.username || creds.provider,
        account_label: `${creds.provider}`,
        quota_total_bytes: res.detectedTotalBytes ?? null,
        quota_used_bytes: res.detectedUsedBytes ?? 0,
      };
    },
  };
}
