import type {
  CloudProvider,
  DrawerSlug,
  FileLocationProvider,
  PooledProviderId,
  PooledS3PresetId,
  ProviderCategory,
} from '../types/skyvault';

export const APP_NAME = 'Sky Vault';

export const PROVIDER_LABELS: Record<CloudProvider | FileLocationProvider, string> = {
  cloudflare_r2: 'Cloudflare R2',
  backblaze_b2: 'Backblaze B2',
  storj: 'Storj DCS',
  tigris: 'Tigris Data',
  mega: 'MEGA',
  webdav: 'WebDAV (Nextcloud / ownCloud / NAS)',
  sftp: 'SFTP Server',
  sky_vault: 'My Sky Vault Storage',
  skyvault_paid: 'Sky Vault Paid S3 Storage',
  starter: 'Sky Vault Starter Bucket',
};

export function resolvePooledDisplayName(
  provider: PooledProviderId,
  preset: PooledS3PresetId | null,
): string {
  if (provider === 'starter') return 'Sky Vault Starter Bucket';
  if (provider === 's3') {
    if (preset === 'cloudflare_r2') return 'Cloudflare R2';
    if (preset === 'backblaze_b2') return 'Backblaze B2';
    if (preset === 'storj') return 'Storj DCS';
    if (preset === 'tigris') return 'Tigris Data';
    return 'S3-Compatible Storage';
  }
  if (provider === 'mega') return 'MEGA';
  if (provider === 'webdav') return 'WebDAV';
  if (provider === 'sftp') return 'SFTP';
  return 'Sky Vault Paid S3';
}

export const CATEGORY_LABELS: Record<ProviderCategory, string> = {
  consumer: 'Cloud Drive',
  enterprise: 'Self-Hosted & NAS',
  object_storage: 'S3 Object Storage',
  privacy: 'Zero-Knowledge Encrypted',
};

export const DRAWER_LABELS: Record<DrawerSlug, string> = {
  photos: 'Photos',
  videos: 'Videos',
  music: 'Music',
  documents: 'Documents',
  other: 'Other',
};

export const CAPABILITY_LABELS: Record<string, string> = {
  list_files: 'File Listing',
  upload_files: 'File Upload',
  download_files: 'File Download',
  delete_files: 'File Deletion',
  create_folders: 'Folder Creation',
  move_files: 'Move & Rename',
  share_links: 'Link Sharing',
  search: 'Search',
  sync: 'Quota Sync',
  storage_quota: 'Quota Tracking',
  multi_account: 'Pooled Overflow',
};

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatNaira(amount: number): string {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}
