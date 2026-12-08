import { MegaStorageAdapter } from './megaAdapter.ts';
import { S3CompatibleAdapter } from './s3Adapter.ts';
import { SftpStorageAdapter } from './sftpAdapter.ts';
import { WebDavStorageAdapter } from './webdavAdapter.ts';
import type { PooledProviderCredentials, UnifiedStorageAdapter } from '../types.ts';

type CustomAdapterResolver = (
  accountId: string,
  creds: PooledProviderCredentials,
) => UnifiedStorageAdapter | null;

let testAdapterResolver: CustomAdapterResolver | null = null;

export function setTestAdapterResolver(resolver: CustomAdapterResolver | null): void {
  testAdapterResolver = resolver;
}

export function createStorageAdapter(
  creds: PooledProviderCredentials,
  accountId?: string,
): UnifiedStorageAdapter {
  if (testAdapterResolver && accountId) {
    const custom = testAdapterResolver(accountId, creds);
    if (custom) return custom;
  }

  if (creds.kind === 's3' || creds.kind === 'skyvault_paid' || creds.kind === 'starter') {
    return new S3CompatibleAdapter(creds);
  }
  if (creds.kind === 'mega') {
    return new MegaStorageAdapter(creds);
  }
  if (creds.kind === 'webdav') {
    return new WebDavStorageAdapter(creds);
  }
  if (creds.kind === 'sftp') {
    return new SftpStorageAdapter(creds);
  }
  throw new Error('Unsupported pooled storage provider.');
}
