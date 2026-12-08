import type { Readable } from 'node:stream';
import type { DrawerSlug } from '../../src/types/skyvault.ts';

export type PooledProviderType = 'starter' | 's3' | 'mega' | 'skyvault_paid' | 'webdav' | 'sftp';

export type PooledS3Preset =
  | 'cloudflare_r2'
  | 'backblaze_b2'
  | 'storj'
  | 'tigris'
  | 's3_custom';

export type PooledAccountStatus =
  | 'awaiting_credentials'
  | 'active'
  | 'full'
  | 'error'
  | 'disabled';

export type PooledFileStatus = 'active' | 'unavailable' | 'uploading';

export interface S3Credentials {
  kind: 's3';
  preset: PooledS3Preset;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

export interface MegaCredentials {
  kind: 'mega';
  email: string;
  password: string;
}

export interface WebDavCredentials {
  kind: 'webdav';
  url: string;
  username: string;
  password: string;
  basePath?: string;
}

export interface SftpCredentials {
  kind: 'sftp';
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  basePath?: string;
}

export interface SkyVaultPaidCredentials {
  kind: 'skyvault_paid';
  namespaceUserId: string;
}

export interface StarterCredentials {
  kind: 'starter';
  namespaceUserId: string;
}

export type PooledProviderCredentials =
  | S3Credentials
  | MegaCredentials
  | WebDavCredentials
  | SftpCredentials
  | SkyVaultPaidCredentials
  | StarterCredentials;

export interface EncryptedCredentialEnvelope {
  v: 1;
  alg: 'aes-256-gcm';
  keyVersion: string;
  iv: string;
  tag: string;
  data: string;
}

export interface LinkedAccountRecord {
  id: string;
  userId: string;
  provider: PooledProviderType;
  preset: PooledS3Preset | null;
  label: string;
  priority: number;
  quotaBytes: number;
  usedBytes: number;
  reservedBytes: number;
  disabled: boolean;
  status: PooledAccountStatus;
  statusMessage: string | null;
  isDefaultSlot?: boolean;
  suggestedQuotaBytes?: number;
  suggestedQuotaHint?: string;
  encryptedCreds: EncryptedCredentialEnvelope | null;
  credentialHints: Record<string, string>;
  lastSyncedAt: string | null;
  lastCheckedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PooledFileChunkRef {
  index: number;
  accountId: string;
  remoteKey: string;
  size: number;
  sha256: string;
}

export interface PooledFileRecord {
  id: string;
  userId: string;
  name: string;
  size: number;
  mimeType: string;
  drawerSlug: DrawerSlug;
  accountId: string;
  remoteKey: string;
  replicaAccountId: string | null;
  replicaKey: string | null;
  isChunked?: boolean;
  chunks?: PooledFileChunkRef[];
  status: PooledFileStatus;
  checksumSha256: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PooledUploadSession {
  uploadId: string;
  userId: string;
  fileName: string;
  mimeType: string;
  drawerSlug: DrawerSlug;
  totalSize: number;
  chunkSize: number;
  status: 'uploading' | 'completing' | 'aborted';
  partsReceived: number[];
  partChecksums: Record<number, string>;
  tempDir: string;
  createdAt: string;
  expiresAt: string;
}

export interface PooledUserSettingsRecord {
  userId: string;
  replicationEnabled: boolean;
  skyvaultOverflowEnabled: boolean;
  updatedAt: string;
}

export interface AdapterConnectionResult {
  ok: boolean;
  message: string;
  detectedUsedBytes?: number;
  detectedTotalBytes?: number;
}

export interface AdapterUploadResult {
  remoteKey: string;
  bytesWritten: number;
  etag?: string;
}

export interface AdapterDownloadResult {
  stream: Readable;
  contentLength?: number;
  contentType?: string;
}

export interface AdapterUsageResult {
  usedBytes: number | null;
  totalBytes: number | null;
  objectCount?: number;
  exact: boolean;
}

export interface UnifiedStorageAdapter {
  readonly provider: PooledProviderType;
  testConnection(): Promise<AdapterConnectionResult>;
  upload(
    stream: Readable,
    key: string,
    size: number,
    mimeType?: string,
  ): Promise<AdapterUploadResult>;
  download(key: string): Promise<AdapterDownloadResult>;
  delete(key: string): Promise<void>;
  getUsage(): Promise<AdapterUsageResult>;
  exists(key: string): Promise<boolean>;
}

export interface PooledProviderPresetInfo {
  id: string;
  provider: PooledProviderType;
  preset: PooledS3Preset | null;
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

export function getMaxFreeAccountsPerProvider(): number {
  const parsed = Number.parseInt(process.env.MAX_FREE_ACCOUNTS_PER_PROVIDER ?? '1', 10);
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 50) {
    return parsed;
  }
  return 1;
}

export function isSkyVaultS3Configured(): boolean {
  const accessKey =
    process.env.SKYVAULT_S3_ACCESS_KEY?.trim() || process.env.SKYVAULT_S3_KEY?.trim();
  const secretKey =
    process.env.SKYVAULT_S3_SECRET_KEY?.trim() || process.env.SKYVAULT_S3_SECRET?.trim();
  return Boolean(
    process.env.SKYVAULT_S3_ENDPOINT?.trim() &&
      process.env.SKYVAULT_S3_BUCKET?.trim() &&
      accessKey &&
      secretKey,
  );
}

export function isStarterStorageEnabled(): boolean {
  return process.env.STARTER_STORAGE_ENABLED?.trim().toLowerCase() === 'true';
}

export function isStarterS3Configured(): boolean {
  const accessKey =
    process.env.STARTER_S3_ACCESS_KEY?.trim() || process.env.STARTER_S3_KEY?.trim();
  const secretKey =
    process.env.STARTER_S3_SECRET_KEY?.trim() || process.env.STARTER_S3_SECRET?.trim();
  return Boolean(
    process.env.STARTER_S3_ENDPOINT?.trim() &&
      process.env.STARTER_S3_BUCKET?.trim() &&
      accessKey &&
      secretKey,
  );
}

export function getDefaultStarterQuotaBytes(): number {
  const parsed = Number.parseInt(process.env.STARTER_DEFAULT_QUOTA_BYTES ?? '', 10);
  if (Number.isFinite(parsed) && parsed >= 1024) {
    return parsed;
  }
  return 1024 * 1024 * 1024; // 1 GB default Starter quota
}

export const POOLED_FREE_TIER_DISCLAIMER =
  "Free tiers are set by each provider and may change. Going over your provider's free limit may incur charges on your own account with them.";

export const POOLED_S3_PRESETS: PooledProviderPresetInfo[] = [
  {
    id: 'cloudflare_r2',
    provider: 's3',
    preset: 'cloudflare_r2',
    name: 'Cloudflare R2',
    typicalFreeQuotaBytes: 10 * 1024 * 1024 * 1024,
    typicalFreeQuotaHint: '10 GB typical free tier (editable)',
    defaultEndpointHint: 'https://<account-id>.r2.cloudflarestorage.com',
    defaultRegion: 'auto',
    credentialFields: [
      {
        key: 'endpoint',
        label: 'S3 Endpoint URL',
        type: 'url',
        placeholder: 'https://<account-id>.r2.cloudflarestorage.com',
        required: true,
      },
      {
        key: 'bucket',
        label: 'Bucket Name',
        type: 'text',
        placeholder: 'my-skyvault-bucket',
        required: true,
      },
      {
        key: 'accessKeyId',
        label: 'Access Key ID',
        type: 'text',
        placeholder: 'R2 API Access Key ID',
        required: true,
      },
      {
        key: 'secretAccessKey',
        label: 'Secret Access Key',
        type: 'password',
        placeholder: 'R2 Secret Access Key',
        required: true,
      },
      {
        key: 'region',
        label: 'Region',
        type: 'text',
        placeholder: 'auto',
        required: false,
      },
    ],
    disclaimer: POOLED_FREE_TIER_DISCLAIMER,
    enabled: true,
  },
  {
    id: 'backblaze_b2',
    provider: 's3',
    preset: 'backblaze_b2',
    name: 'Backblaze B2',
    typicalFreeQuotaBytes: 10 * 1024 * 1024 * 1024,
    typicalFreeQuotaHint: '10 GB typical free tier (editable)',
    defaultEndpointHint: 'https://s3.us-west-004.backblazeb2.com',
    defaultRegion: 'us-west-004',
    credentialFields: [
      {
        key: 'endpoint',
        label: 'B2 S3 Endpoint URL',
        type: 'url',
        placeholder: 'https://s3.us-west-004.backblazeb2.com',
        required: true,
      },
      {
        key: 'bucket',
        label: 'Bucket Name',
        type: 'text',
        placeholder: 'my-b2-bucket',
        required: true,
      },
      {
        key: 'accessKeyId',
        label: 'keyID (Application Key ID)',
        type: 'text',
        placeholder: '004a1b2c3d4e5f0000000001',
        required: true,
      },
      {
        key: 'secretAccessKey',
        label: 'applicationKey (Secret)',
        type: 'password',
        placeholder: 'K004...',
        required: true,
      },
      {
        key: 'region',
        label: 'Region',
        type: 'text',
        placeholder: 'us-west-004',
        required: false,
      },
    ],
    disclaimer: POOLED_FREE_TIER_DISCLAIMER,
    enabled: true,
  },
  {
    id: 'storj',
    provider: 's3',
    preset: 'storj',
    name: 'Storj DCS',
    typicalFreeQuotaBytes: 25 * 1024 * 1024 * 1024,
    typicalFreeQuotaHint: '25 GB typical free tier (editable)',
    defaultEndpointHint: 'https://gateway.storjshare.io',
    defaultRegion: 'us-east-1',
    credentialFields: [
      {
        key: 'endpoint',
        label: 'Storj S3 Gateway Endpoint',
        type: 'url',
        placeholder: 'https://gateway.storjshare.io',
        required: true,
      },
      {
        key: 'bucket',
        label: 'Bucket Name',
        type: 'text',
        placeholder: 'my-storj-bucket',
        required: true,
      },
      {
        key: 'accessKeyId',
        label: 'S3 Access Key',
        type: 'text',
        placeholder: 'ju2...',
        required: true,
      },
      {
        key: 'secretAccessKey',
        label: 'S3 Secret Key',
        type: 'password',
        placeholder: 'jz2...',
        required: true,
      },
      {
        key: 'region',
        label: 'Region',
        type: 'text',
        placeholder: 'us-east-1',
        required: false,
      },
    ],
    disclaimer: POOLED_FREE_TIER_DISCLAIMER,
    enabled: true,
  },
  {
    id: 'tigris',
    provider: 's3',
    preset: 'tigris',
    name: 'Tigris Data',
    typicalFreeQuotaBytes: 5 * 1024 * 1024 * 1024,
    typicalFreeQuotaHint: '5 GB typical free tier (editable)',
    defaultEndpointHint: 'https://fly.storage.tigris.dev',
    defaultRegion: 'auto',
    credentialFields: [
      {
        key: 'endpoint',
        label: 'Tigris S3 Endpoint URL',
        type: 'url',
        placeholder: 'https://fly.storage.tigris.dev',
        required: true,
      },
      {
        key: 'bucket',
        label: 'Bucket Name',
        type: 'text',
        placeholder: 'my-tigris-bucket',
        required: true,
      },
      {
        key: 'accessKeyId',
        label: 'Access Key ID',
        type: 'text',
        placeholder: 'tid_...',
        required: true,
      },
      {
        key: 'secretAccessKey',
        label: 'Secret Access Key',
        type: 'password',
        placeholder: 'tsec_...',
        required: true,
      },
      {
        key: 'region',
        label: 'Region',
        type: 'text',
        placeholder: 'auto',
        required: false,
      },
    ],
    disclaimer: POOLED_FREE_TIER_DISCLAIMER,
    enabled: true,
  },
];

export const POOLED_ALL_PROVIDER_PRESETS: PooledProviderPresetInfo[] = [
  ...POOLED_S3_PRESETS,
  {
    id: 'mega',
    provider: 'mega',
    preset: null,
    name: 'MEGA',
    typicalFreeQuotaBytes: 20 * 1024 * 1024 * 1024,
    typicalFreeQuotaHint: '20 GB typical free tier (editable)',
    defaultEndpointHint: 'https://mega.nz',
    defaultRegion: 'global',
    credentialFields: [
      {
        key: 'email',
        label: 'MEGA Account Email',
        type: 'text',
        placeholder: 'you@example.com',
        required: true,
      },
      {
        key: 'password',
        label: 'MEGA Password',
        type: 'password',
        placeholder: 'Your MEGA password',
        required: true,
      },
    ],
    disclaimer: POOLED_FREE_TIER_DISCLAIMER,
    enabled: true,
  },
  {
    id: 'webdav',
    provider: 'webdav',
    preset: null,
    name: 'WebDAV (Nextcloud / ownCloud / NAS)',
    typicalFreeQuotaBytes: 8 * 1024 * 1024 * 1024,
    typicalFreeQuotaHint: '2–10 GB free managed tiers or custom NAS capacity (editable)',
    defaultEndpointHint: 'https://cloud.example.com/remote.php/dav/files/username',
    defaultRegion: 'custom',
    credentialFields: [
      {
        key: 'url',
        label: 'WebDAV Endpoint URL',
        type: 'url',
        placeholder: 'https://cloud.example.com/remote.php/dav/files/user',
        required: true,
      },
      {
        key: 'username',
        label: 'Username',
        type: 'text',
        placeholder: 'webdav-user',
        required: true,
      },
      {
        key: 'password',
        label: 'App Password / Token',
        type: 'password',
        placeholder: 'App token or password',
        required: true,
      },
      {
        key: 'basePath',
        label: 'Base Folder Path',
        type: 'text',
        placeholder: '/skyvault',
        required: false,
      },
    ],
    disclaimer: POOLED_FREE_TIER_DISCLAIMER,
    enabled: true,
  },
  {
    id: 'sftp',
    provider: 'sftp',
    preset: null,
    name: 'SFTP Server',
    typicalFreeQuotaBytes: 10 * 1024 * 1024 * 1024,
    typicalFreeQuotaHint: 'Host-defined capacity (editable)',
    defaultEndpointHint: 'sftp.example.com',
    defaultRegion: 'custom',
    credentialFields: [
      {
        key: 'host',
        label: 'SFTP Hostname',
        type: 'text',
        placeholder: 'sftp.example.com',
        required: true,
      },
      {
        key: 'port',
        label: 'Port',
        type: 'number',
        placeholder: '22',
        required: true,
      },
      {
        key: 'username',
        label: 'Username',
        type: 'text',
        placeholder: 'storage-user',
        required: true,
      },
      {
        key: 'password',
        label: 'Password (or use Private Key below)',
        type: 'password',
        placeholder: 'Optional if private key provided',
        required: false,
      },
      {
        key: 'privateKey',
        label: 'PEM Private Key (optional)',
        type: 'password',
        placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----',
        required: false,
      },
      {
        key: 'basePath',
        label: 'Remote Base Directory',
        type: 'text',
        placeholder: '/home/storage-user/skyvault',
        required: false,
      },
    ],
    disclaimer: POOLED_FREE_TIER_DISCLAIMER,
    enabled: true,
  },
];
