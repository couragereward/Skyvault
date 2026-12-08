import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import type { DrawerSlug, EntitlementSummary, PooledAccountView, PooledFileView } from '../../src/types/skyvault.ts';
import { createStorageAdapter } from './adapters/factory.ts';
import { pooledStore } from './pooledStore.ts';
import {
  getDefaultStarterQuotaBytes,
  isSkyVaultS3Configured,
  isStarterS3Configured,
  isStarterStorageEnabled,
  type LinkedAccountRecord,
  type PooledFileChunkRef,
  type PooledFileRecord,
  type PooledUploadSession,
} from './types.ts';

export class PoolFullError extends Error {
  readonly code = 'POOL_FULL';
  constructor(message = 'All linked storage accounts are full. Add another provider or upgrade your plan.') {
    super(message);
    this.name = 'PoolFullError';
  }
}

export class SkyVaultPaidAccessError extends Error {
  readonly code = 'SKYVAULT_PAID_REQUIRED';
  constructor(message = 'SkyVault Paid S3 Storage requires an active paid subscription.') {
    super(message);
    this.name = 'SkyVaultPaidAccessError';
  }
}

export type SubscriptionEligibility = Pick<
  EntitlementSummary,
  'subscription_status' | 'has_native_vault_access'
>;

function sanitizeFileName(name: string): string {
  const base = path.basename(name || 'file.bin').replace(/[^\w.\-()+ ]+/g, '_');
  return base.slice(0, 140) || 'file.bin';
}

function buildRemoteKey(fileName: string, suffix?: string): string {
  const safeName = sanitizeFileName(fileName);
  const stamp = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  return suffix ? `skyvault/${stamp}-${suffix}-${safeName}` : `skyvault/${stamp}-${safeName}`;
}

export function inferDrawerFromFileName(name: string, mimeType: string): DrawerSlug {
  const lower = `${name} ${mimeType}`.toLowerCase();
  if (mimeType.startsWith('image/') || /\.(png|jpe?g|gif|webp|dng|raw|svg|bmp)$/.test(lower)) {
    return 'photos';
  }
  if (mimeType.startsWith('video/') || /\.(mp4|mov|mkv|avi|webm)$/.test(lower)) {
    return 'videos';
  }
  if (mimeType.startsWith('audio/') || /\.(mp3|flac|wav|m4a|ogg|aac)$/.test(lower)) {
    return 'music';
  }
  if (
    mimeType.includes('pdf') ||
    mimeType.includes('document') ||
    mimeType.includes('spreadsheet') ||
    mimeType.includes('presentation') ||
    mimeType.startsWith('text/') ||
    /\.(pdf|docx?|xlsx?|pptx?|txt|md|csv)$/.test(lower)
  ) {
    return 'documents';
  }
  return 'other';
}

function isQuotaError(err: unknown): boolean {
  const status = (err as { status?: number; $metadata?: { httpStatusCode?: number } })?.status
    ?? (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
  if (status === 507) return true;
  const msg = String((err as Error)?.message ?? '').toLowerCase();
  return msg.includes('quota') || msg.includes('insufficient storage') || msg.includes('space');
}

function isRateLimitError(err: unknown): boolean {
  const status = (err as { status?: number; $metadata?: { httpStatusCode?: number } })?.status
    ?? (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
  if (status === 429 || status === 503) return true;
  const msg = String((err as Error)?.message ?? '').toLowerCase();
  return msg.includes('429') || msg.includes('rate limit') || msg.includes('eagain');
}

function canUseAccountForUpload(
  account: LinkedAccountRecord,
  eligibility?: SubscriptionEligibility,
): boolean {
  if (
    account.disabled ||
    !account.encryptedCreds ||
    account.status === 'awaiting_credentials' ||
    account.status === 'error' ||
    account.status === 'disabled'
  ) {
    return false;
  }
  if (account.provider === 'starter') {
    return isStarterStorageEnabled() && isStarterS3Configured();
  }
  if (account.provider === 'skyvault_paid') {
    if (!isSkyVaultS3Configured()) return false;
    if (!eligibility || !eligibility.has_native_vault_access || eligibility.subscription_status !== 'active') {
      return false;
    }
  }
  return true;
}

function getOrderedCandidates(
  userId: string,
  eligibility?: SubscriptionEligibility,
  excludeAccountIds: Set<string> = new Set(),
): LinkedAccountRecord[] {
  const accounts = pooledStore
    .listAccountsForUser(userId)
    .filter((a) => !excludeAccountIds.has(a.id) && canUseAccountForUpload(a, eligibility));

  // Order: Starter bucket (priority 0) -> User external accounts -> Optional SkyVault Paid S3
  const starter = accounts.filter((a) => a.provider === 'starter');
  const external = accounts.filter(
    (a) => a.provider !== 'starter' && a.provider !== 'skyvault_paid',
  );
  const paid = accounts.filter((a) => a.provider === 'skyvault_paid');
  const settings = pooledStore.getUserSettings(userId);
  if (paid.length > 0 && settings.skyvaultOverflowEnabled) {
    return [...starter, ...external, ...paid];
  }
  return [...starter, ...external];
}

export function ensureStarterAccountIfEnabled(
  userId: string,
  starterQuotaBytes = getDefaultStarterQuotaBytes(),
): PooledAccountView | null {
  if (!isStarterStorageEnabled() || !isStarterS3Configured()) {
    pooledStore.removeManagedStarterBucketIfEmpty(userId);
    return null;
  }
  const existing = pooledStore
    .listAccountsForUser(userId)
    .find((a) => a.provider === 'starter');
  if (existing) {
    if (existing.quotaBytes !== starterQuotaBytes || existing.disabled) {
      pooledStore.updateAccountState(existing.id, userId, {
        quotaBytes: starterQuotaBytes,
        disabled: false,
        status:
          starterQuotaBytes > 0 && existing.usedBytes >= starterQuotaBytes ? 'full' : 'active',
        statusMessage: 'Sky Vault Starter Bucket (priority 0)',
      });
    }
    return pooledStore.listPublicAccountsForUser(userId).find((a) => a.id === existing.id) ?? null;
  }

  const { account } = pooledStore.addLinkedAccount({
    userId,
    provider: 'starter',
    preset: null,
    label: 'Sky Vault Starter Bucket',
    quotaBytes: starterQuotaBytes,
    usedBytes: 0,
    credentials: {
      kind: 'starter',
      namespaceUserId: userId,
    },
    priority: 0,
  });
  return account;
}

/**
 * Ensures paid SkyVault S3 storage account record exists or can be used when
 * the user toggles SkyVault Paid Overflow on an active paid plan.
 */
export function ensureSkyVaultPaidAccountIfEligible(
  userId: string,
  eligibility: SubscriptionEligibility,
  quotaBytes: number,
): PooledAccountView | null {
  if (!isSkyVaultS3Configured()) return null;
  if (!eligibility.has_native_vault_access || eligibility.subscription_status !== 'active') {
    throw new SkyVaultPaidAccessError();
  }
  const existing = pooledStore
    .listAccountsForUser(userId)
    .find((a) => a.provider === 'skyvault_paid');
  if (existing) {
    if (existing.quotaBytes !== quotaBytes) {
      pooledStore.updateAccountState(existing.id, userId, { quotaBytes });
    }
    return pooledStore.listPublicAccountsForUser(userId).find((a) => a.id === existing.id) ?? null;
  }
  const { account } = pooledStore.addLinkedAccount({
    userId,
    provider: 'skyvault_paid',
    preset: null,
    label: 'SkyVault Paid S3 Storage',
    quotaBytes,
    usedBytes: 0,
    credentials: {
      kind: 'skyvault_paid',
      namespaceUserId: userId,
    },
    priority: 999,
  });
  return account;
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

async function uploadFromFileToAccount(
  userId: string,
  account: LinkedAccountRecord,
  remoteKey: string,
  filePath: string,
  size: number,
  mimeType: string,
): Promise<{ remoteKey: string; bytesWritten: number }> {
  const creds = pooledStore.getDecryptedCredentials(account.id, userId);
  const adapter = createStorageAdapter(creds, account.id);
  const rs = fs.createReadStream(filePath);
  return adapter.upload(rs, remoteKey, size, mimeType);
}

async function uploadBufferSliceToAccount(
  userId: string,
  account: LinkedAccountRecord,
  remoteKey: string,
  sliceBuffer: Buffer,
  mimeType: string,
): Promise<{ remoteKey: string; bytesWritten: number }> {
  const creds = pooledStore.getDecryptedCredentials(account.id, userId);
  const adapter = createStorageAdapter(creds, account.id);
  return adapter.upload(Readable.from([sliceBuffer]), remoteKey, sliceBuffer.byteLength, mimeType);
}

async function uploadReadableBufferFallback(
  userId: string,
  filePath: string,
  fileName: string,
  size: number,
  mimeType: string,
  drawerSlug: DrawerSlug,
  eligibility?: SubscriptionEligibility,
  excludeAccountIds: Set<string> = new Set(),
): Promise<PooledFileRecord> {
  const candidates = getOrderedCandidates(userId, eligibility, excludeAccountIds);
  if (candidates.length === 0) {
    throw new PoolFullError(
      'No active linked storage accounts are available. Connect a storage provider first.',
    );
  }

  const checksumSha256 = await computeFileSha256(filePath);

  // 1. Try single-account placement in priority order
  const singleFitCandidates = candidates.filter(
    (acc) => acc.quotaBytes - acc.usedBytes - acc.reservedBytes >= size,
  );

  for (const acc of singleFitCandidates) {
    if (!pooledStore.reserveSpace(acc.id, userId, size)) {
      continue;
    }
    const remoteKey = buildRemoteKey(fileName);
    try {
      const uploaded = await uploadFromFileToAccount(userId, acc, remoteKey, filePath, size, mimeType);
      const written = uploaded.bytesWritten > 0 ? uploaded.bytesWritten : size;
      pooledStore.commitReservedUpload(acc.id, userId, size, written);
      pooledStore.updateAccountState(acc.id, userId, {
        statusMessage: null,
        lastSyncedAt: new Date().toISOString(),
      });

      // Optional cross-provider replica backup
      let replicaAccountId: string | null = null;
      let replicaKey: string | null = null;
      const settings = pooledStore.getUserSettings(userId);
      if (settings.replicationEnabled) {
        const replicaCandidates = getOrderedCandidates(
          userId,
          eligibility,
          new Set([...excludeAccountIds, acc.id]),
        ).filter((r) => r.quotaBytes - r.usedBytes - r.reservedBytes >= size);

        for (const replicaAcc of replicaCandidates) {
          if (!pooledStore.reserveSpace(replicaAcc.id, userId, size)) {
            continue;
          }
          const rKey = buildRemoteKey(fileName, 'replica');
          try {
            const repUp = await uploadFromFileToAccount(
              userId,
              replicaAcc,
              rKey,
              filePath,
              size,
              mimeType,
            );
            pooledStore.commitReservedUpload(
              replicaAcc.id,
              userId,
              size,
              repUp.bytesWritten > 0 ? repUp.bytesWritten : size,
            );
            replicaAccountId = replicaAcc.id;
            replicaKey = repUp.remoteKey;
            break;
          } catch {
            pooledStore.releaseReservation(replicaAcc.id, userId, size);
          }
        }
      }

      return pooledStore.insertPooledFile({
        userId,
        name: fileName,
        size: written,
        mimeType,
        drawerSlug,
        accountId: acc.id,
        remoteKey: uploaded.remoteKey,
        replicaAccountId,
        replicaKey,
        checksumSha256,
      });
    } catch (err) {
      pooledStore.releaseReservation(acc.id, userId, size);
      if (isQuotaError(err)) {
        pooledStore.updateAccountState(acc.id, userId, {
          status: 'full',
          statusMessage: 'Provider rejected write due to storage quota.',
        });
      } else if (isRateLimitError(err)) {
        pooledStore.updateAccountState(acc.id, userId, {
          statusMessage: 'Provider temporarily rate-limited; overflowed to next account.',
        });
      } else {
        pooledStore.updateAccountState(acc.id, userId, {
          statusMessage: err instanceof Error ? err.message : 'Upload failed on account',
        });
      }
    }
  }

  // 2. Multi-account chunked splitting when combined free space >= size
  const refreshedCandidates = getOrderedCandidates(userId, eligibility, excludeAccountIds)
    .map((acc) => ({
      acc,
      freeBytes: Math.max(0, acc.quotaBytes - acc.usedBytes - acc.reservedBytes),
    }))
    .filter((item) => item.freeBytes > 0);

  const totalCombinedFree = refreshedCandidates.reduce((sum, item) => sum + item.freeBytes, 0);
  if (totalCombinedFree < size || refreshedCandidates.length === 0) {
    throw new PoolFullError();
  }

  const uploadedChunks: Array<{
    ref: PooledFileChunkRef;
    account: LinkedAccountRecord;
    reserved: number;
  }> = [];

  let offset = 0;
  let partIdx = 0;
  const fd = fs.openSync(filePath, 'r');

  try {
    for (const candidate of refreshedCandidates) {
      if (offset >= size) break;
      const availableNow =
        candidate.acc.quotaBytes - candidate.acc.usedBytes - candidate.acc.reservedBytes;
      const chunkLen = Math.min(size - offset, Math.max(0, availableNow));
      if (chunkLen <= 0) continue;

      if (!pooledStore.reserveSpace(candidate.acc.id, userId, chunkLen)) {
        continue;
      }

      const buf = Buffer.allocUnsafe(chunkLen);
      let bytesReadTotal = 0;
      while (bytesReadTotal < chunkLen) {
        const readNow = fs.readSync(
          fd,
          buf,
          bytesReadTotal,
          chunkLen - bytesReadTotal,
          offset + bytesReadTotal,
        );
        if (readNow <= 0) break;
        bytesReadTotal += readNow;
      }
      const slice = bytesReadTotal === chunkLen ? buf : buf.subarray(0, bytesReadTotal);
      const chunkHash = crypto.createHash('sha256').update(slice).digest('hex');
      const chunkKey = buildRemoteKey(fileName, `chunk-${partIdx}`);

      try {
        const res = await uploadBufferSliceToAccount(
          userId,
          candidate.acc,
          chunkKey,
          slice,
          'application/octet-stream',
        );
        pooledStore.commitReservedUpload(
          candidate.acc.id,
          userId,
          chunkLen,
          res.bytesWritten > 0 ? res.bytesWritten : slice.byteLength,
        );
        uploadedChunks.push({
          ref: {
            index: partIdx,
            accountId: candidate.acc.id,
            remoteKey: res.remoteKey,
            size: slice.byteLength,
            sha256: chunkHash,
          },
          account: candidate.acc,
          reserved: slice.byteLength,
        });
        offset += slice.byteLength;
        partIdx += 1;
      } catch (err) {
        pooledStore.releaseReservation(candidate.acc.id, userId, chunkLen);
        if (isQuotaError(err)) {
          pooledStore.updateAccountState(candidate.acc.id, userId, { status: 'full' });
        }
      }
    }

    if (offset < size) {
      // Roll back uploaded chunks since combined upload didn't complete
      for (const chunk of uploadedChunks) {
        try {
          const creds = pooledStore.getDecryptedCredentials(chunk.account.id, userId);
          const adapter = createStorageAdapter(creds, chunk.account.id);
          await adapter.delete(chunk.ref.remoteKey).catch(() => undefined);
          pooledStore.adjustUsedBytes(chunk.account.id, userId, -chunk.ref.size);
        } catch {
          // ignore cleanup failures
        }
      }
      throw new PoolFullError();
    }

    const firstChunk = uploadedChunks[0];
    return pooledStore.insertPooledFile({
      userId,
      name: fileName,
      size,
      mimeType,
      drawerSlug,
      accountId: firstChunk.ref.accountId,
      remoteKey: firstChunk.ref.remoteKey,
      isChunked: true,
      chunks: uploadedChunks.map((c) => c.ref),
      checksumSha256,
    });
  } finally {
    fs.closeSync(fd);
  }
}

export async function uploadPooledFileBuffer(input: {
  userId: string;
  fileName: string;
  mimeType: string;
  drawerSlug?: DrawerSlug;
  buffer: Buffer;
  eligibility?: SubscriptionEligibility;
  excludeAccountIds?: Set<string>;
}): Promise<PooledFileRecord> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyvault-buf-'));
  const tempPath = path.join(tempDir, 'payload.bin');
  try {
    fs.writeFileSync(tempPath, input.buffer);
    return await uploadReadableBufferFallback(
      input.userId,
      tempPath,
      input.fileName,
      input.buffer.byteLength,
      input.mimeType,
      input.drawerSlug ?? inferDrawerFromFileName(input.fileName, input.mimeType),
      input.eligibility,
      input.excludeAccountIds,
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/* ==========================================================================
   CHUNKED RESUMABLE UPLOAD SESSIONS (8 MB PARTS)
   ========================================================================== */
export function initResumableUpload(input: {
  userId: string;
  fileName: string;
  mimeType: string;
  drawerSlug?: DrawerSlug;
  totalSize: number;
  chunkSize?: number;
  eligibility?: SubscriptionEligibility;
}): PooledUploadSession {
  const candidates = getOrderedCandidates(input.userId, input.eligibility);
  const totalFree = candidates.reduce(
    (sum, acc) => sum + Math.max(0, acc.quotaBytes - acc.usedBytes - acc.reservedBytes),
    0,
  );
  if (candidates.length === 0 || totalFree < input.totalSize) {
    throw new PoolFullError();
  }
  const chunkSize = input.chunkSize && input.chunkSize >= 1024 * 1024
    ? input.chunkSize
    : 8 * 1024 * 1024;
  return pooledStore.createUploadSession({
    userId: input.userId,
    fileName: input.fileName,
    mimeType: input.mimeType || 'application/octet-stream',
    drawerSlug: input.drawerSlug ?? inferDrawerFromFileName(input.fileName, input.mimeType || ''),
    totalSize: input.totalSize,
    chunkSize,
  });
}

export function saveResumableUploadPart(
  userId: string,
  uploadId: string,
  partIndex: number,
  data: Buffer,
): PooledUploadSession {
  const session = pooledStore.getUploadSession(uploadId, userId);
  if (!session) {
    throw new Error('Upload session not found or expired.');
  }
  if (!Number.isInteger(partIndex) || partIndex < 0) {
    throw new Error('Invalid chunk part index.');
  }
  const partPath = path.join(session.tempDir, `part_${partIndex}.bin`);
  fs.writeFileSync(partPath, data, { mode: 0o600 });
  const checksum = crypto.createHash('sha256').update(data).digest('hex');
  return pooledStore.recordUploadPart(uploadId, userId, partIndex, checksum);
}

export async function completeResumableUpload(
  userId: string,
  uploadId: string,
  eligibility?: SubscriptionEligibility,
): Promise<PooledFileRecord> {
  const session = pooledStore.getUploadSession(uploadId, userId);
  if (!session) {
    throw new Error('Upload session not found or expired.');
  }
  const expectedParts = session.totalSize === 0
    ? 1
    : Math.ceil(session.totalSize / session.chunkSize);

  for (let i = 0; i < expectedParts; i += 1) {
    const partPath = path.join(session.tempDir, `part_${i}.bin`);
    if (!fs.existsSync(partPath)) {
      throw new Error(`Missing upload chunk part ${i}. Retry uploading missing part.`);
    }
  }

  const assembledPath = path.join(session.tempDir, 'assembled.bin');
  try {
    const ws = fs.createWriteStream(assembledPath, { mode: 0o600 });
    for (let i = 0; i < expectedParts; i += 1) {
      const partPath = path.join(session.tempDir, `part_${i}.bin`);
      await new Promise<void>((resolve, reject) => {
        const rs = fs.createReadStream(partPath);
        rs.on('error', reject);
        ws.on('error', reject);
        rs.on('end', resolve);
        rs.pipe(ws, { end: false });
      });
    }
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject);
      ws.end(resolve);
    });

    const stat = fs.statSync(assembledPath);
    return await uploadReadableBufferFallback(
      userId,
      assembledPath,
      session.fileName,
      stat.size,
      session.mimeType,
      session.drawerSlug,
      eligibility,
    );
  } finally {
    pooledStore.deleteUploadSession(uploadId, userId);
  }
}

/* ==========================================================================
   DOWNLOAD (SINGLE, REPLICA FALLBACK, & ORDERED MULTI-ACCOUNT CHUNKS)
   ========================================================================== */
export async function downloadPooledFile(
  userId: string,
  fileId: string,
): Promise<{
  stream: Readable;
  fileName: string;
  mimeType: string;
  size: number;
}> {
  const file = pooledStore.getFileForUser(fileId, userId);
  if (!file) {
    throw new Error('Pooled file not found.');
  }

  if (file.isChunked && Array.isArray(file.chunks) && file.chunks.length > 0) {
    const orderedChunks = [...file.chunks].sort((a, b) => a.index - b.index);
    for (const chunk of orderedChunks) {
      const acc = pooledStore.getAccountForUser(chunk.accountId, userId);
      if (!acc) {
        throw new Error(`Chunk ${chunk.index} account is disconnected or missing.`);
      }
    }

    const pass = new PassThrough();
    (async () => {
      try {
        const wholeFileHash = crypto.createHash('sha256');
        for (const chunk of orderedChunks) {
          const creds = pooledStore.getDecryptedCredentials(chunk.accountId, userId);
          const adapter = createStorageAdapter(creds, chunk.accountId);
          const dl = await adapter.download(chunk.remoteKey);
          const chunkHash = crypto.createHash('sha256');
          for await (const data of dl.stream) {
            const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
            chunkHash.update(buf);
            wholeFileHash.update(buf);
            if (!pass.write(buf)) {
              await new Promise<void>((resolve) => pass.once('drain', resolve));
            }
          }
          const actualChunkDigest = chunkHash.digest('hex');
          if (chunk.sha256 && actualChunkDigest !== chunk.sha256) {
            throw new Error(`Checksum mismatch on chunk ${chunk.index}.`);
          }
        }
        const actualWholeDigest = wholeFileHash.digest('hex');
        if (file.checksumSha256 && actualWholeDigest !== file.checksumSha256) {
          throw new Error('Combined file SHA-256 verification failed.');
        }
        pass.end();
      } catch (err) {
        pass.destroy(err instanceof Error ? err : new Error('Chunked download failed'));
      }
    })();

    return {
      stream: pass,
      fileName: file.name,
      mimeType: file.mimeType,
      size: file.size,
    };
  }

  const tryAccount = async (accountId: string, remoteKey: string) => {
    const creds = pooledStore.getDecryptedCredentials(accountId, userId);
    const adapter = createStorageAdapter(creds, accountId);
    return adapter.download(remoteKey);
  };

  try {
    const res = await tryAccount(file.accountId, file.remoteKey);
    return {
      stream: res.stream,
      fileName: file.name,
      mimeType: file.mimeType || res.contentType || 'application/octet-stream',
      size: res.contentLength ?? file.size,
    };
  } catch (primaryErr) {
    if (file.replicaAccountId && file.replicaKey) {
      const rep = await tryAccount(file.replicaAccountId, file.replicaKey);
      return {
        stream: rep.stream,
        fileName: file.name,
        mimeType: file.mimeType || rep.contentType || 'application/octet-stream',
        size: rep.contentLength ?? file.size,
      };
    }
    throw primaryErr;
  }
}

export async function deletePooledFile(userId: string, fileId: string): Promise<void> {
  const file = pooledStore.getFileForUser(fileId, userId);
  if (!file) {
    throw new Error('Pooled file not found.');
  }

  if (file.isChunked && Array.isArray(file.chunks)) {
    for (const chunk of file.chunks) {
      try {
        const creds = pooledStore.getDecryptedCredentials(chunk.accountId, userId);
        const adapter = createStorageAdapter(creds, chunk.accountId);
        await adapter.delete(chunk.remoteKey);
        pooledStore.adjustUsedBytes(chunk.accountId, userId, -chunk.size);
      } catch {
        // Best-effort remote deletion; still clean index
      }
    }
    pooledStore.deleteFileRecord(fileId, userId);
    return;
  }

  try {
    const creds = pooledStore.getDecryptedCredentials(file.accountId, userId);
    const adapter = createStorageAdapter(creds, file.accountId);
    await adapter.delete(file.remoteKey);
    pooledStore.adjustUsedBytes(file.accountId, userId, -file.size);
  } catch {
    // Ignore missing remote object or offline account during deletion
  }

  if (file.replicaAccountId && file.replicaKey) {
    try {
      const creds = pooledStore.getDecryptedCredentials(file.replicaAccountId, userId);
      const adapter = createStorageAdapter(creds, file.replicaAccountId);
      await adapter.delete(file.replicaKey);
      pooledStore.adjustUsedBytes(file.replicaAccountId, userId, -file.size);
    } catch {
      // Ignore replica cleanup error
    }
  }

  pooledStore.deleteFileRecord(fileId, userId);
}

/* ==========================================================================
   MIGRATE FILES FROM ONE ACCOUNT TO OTHER LINKED ACCOUNTS
   ========================================================================== */
export async function migrateAccountFiles(
  userId: string,
  sourceAccountId: string,
  eligibility?: SubscriptionEligibility,
): Promise<{ migratedCount: number; failedCount: number }> {
  const files = pooledStore.listFilesOnAccount(sourceAccountId, userId);
  let migratedCount = 0;
  let failedCount = 0;

  for (const file of files) {
    try {
      const dl = await downloadPooledFile(userId, file.id);
      const chunks: Buffer[] = [];
      for await (const c of dl.stream) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      }
      const buf = Buffer.concat(chunks);
      const newRecord = await uploadPooledFileBuffer({
        userId,
        fileName: file.name,
        mimeType: file.mimeType,
        drawerSlug: file.drawerSlug,
        buffer: buf,
        eligibility,
        excludeAccountIds: new Set([sourceAccountId]),
      });

      // Delete old source remote objects safely without double-removing newRecord
      if (file.isChunked && Array.isArray(file.chunks)) {
        for (const chunk of file.chunks) {
          try {
            const creds = pooledStore.getDecryptedCredentials(chunk.accountId, userId);
            await createStorageAdapter(creds, chunk.accountId).delete(chunk.remoteKey);
            pooledStore.adjustUsedBytes(chunk.accountId, userId, -chunk.size);
          } catch {
            // ignore
          }
        }
      } else {
        try {
          const creds = pooledStore.getDecryptedCredentials(file.accountId, userId);
          await createStorageAdapter(creds, file.accountId).delete(file.remoteKey);
          pooledStore.adjustUsedBytes(file.accountId, userId, -file.size);
        } catch {
          // ignore
        }
      }
      pooledStore.deleteFileRecord(file.id, userId);
      void newRecord;
      migratedCount += 1;
    } catch {
      failedCount += 1;
    }
  }

  return { migratedCount, failedCount };
}

/* ==========================================================================
   SYNC ACCOUNT QUOTAS & BACKGROUND SCHEDULER
   ========================================================================== */
export async function syncPooledAccountUsage(
  userId: string,
  accountId: string,
): Promise<PooledAccountView> {
  const account = pooledStore.getAccountForUser(accountId, userId);
  if (!account) {
    throw new Error('Linked storage account not found.');
  }
  if (account.status === 'awaiting_credentials' || !account.encryptedCreds) {
    return pooledStore.listPublicAccountsForUser(userId).find((a) => a.id === accountId)!;
  }

  const now = new Date().toISOString();
  try {
    const creds = pooledStore.getDecryptedCredentials(accountId, userId);
    const adapter = createStorageAdapter(creds, accountId);
    const usage = await adapter.getUsage();

    const nextUsed = typeof usage.usedBytes === 'number' ? usage.usedBytes : account.usedBytes;
    const nextQuota =
      typeof usage.totalBytes === 'number' && usage.totalBytes > 0 && account.provider === 'mega'
        ? usage.totalBytes
        : account.quotaBytes;

    pooledStore.updateAccountState(accountId, userId, {
      usedBytes: nextUsed,
      quotaBytes: nextQuota,
      status: account.disabled
        ? 'disabled'
        : nextQuota > 0 && nextUsed >= nextQuota
          ? 'full'
          : 'active',
      statusMessage: null,
      lastSyncedAt: now,
      lastCheckedAt: now,
    });
  } catch (err) {
    pooledStore.updateAccountState(accountId, userId, {
      status: account.disabled ? 'disabled' : 'error',
      statusMessage: err instanceof Error ? err.message : 'Unable to sync account usage',
      lastSyncedAt: now,
      lastCheckedAt: now,
    });
  }

  return pooledStore.listPublicAccountsForUser(userId).find((a) => a.id === accountId)!;
}

export async function syncAllPooledAccountsForUser(
  userId: string,
): Promise<PooledAccountView[]> {
  const accounts = pooledStore.listAccountsForUser(userId);
  for (const acc of accounts) {
    if (acc.disabled || acc.status === 'awaiting_credentials' || !acc.encryptedCreds) continue;
    await syncPooledAccountUsage(userId, acc.id).catch(() => undefined);
  }
  return pooledStore.listPublicAccountsForUser(userId);
}

export function startPooledSyncScheduler(
  intervalMs = 1000 * 60 * 15,
): { stop: () => void } {
  const timer = setInterval(() => {
    void (async () => {
      try {
        pooledStore.pruneExpiredUploadSessions();
        const userIds = pooledStore.listAllUserIdsWithAccounts();
        for (const uid of userIds) {
          await syncAllPooledAccountsForUser(uid).catch(() => undefined);
        }
      } catch {
        // Never crash the server from background sync
      }
    })();
  }, intervalMs);

  timer.unref();
  return {
    stop: () => clearInterval(timer),
  };
}

export type PooledFileListItem = PooledFileView;
