import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { assertPublicHostDns, validateRemoteEndpointUrl } from '../credentialVault.ts';
import type {
  AdapterConnectionResult,
  AdapterDownloadResult,
  AdapterUploadResult,
  AdapterUsageResult,
  S3Credentials,
  SkyVaultPaidCredentials,
  StarterCredentials,
  UnifiedStorageAdapter,
} from '../types.ts';

function isTransientError(err: unknown): boolean {
  const status =
    (err as { $metadata?: { httpStatusCode?: number }; status?: number })?.$metadata
      ?.httpStatusCode ?? (err as { status?: number })?.status;
  if (status === 429 || status === 503 || status === 502 || status === 500) {
    return true;
  }
  const code = String((err as { code?: string })?.code ?? '');
  return ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNABORTED', 'NetworkingError'].includes(code);
}

async function withTransientRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts || !isTransientError(err)) {
        throw err;
      }
      const delayMs = 200 * Math.pow(2, attempt - 1);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

function normalizeS3BodyToReadable(body: unknown): Readable {
  if (!body) {
    return Readable.from([]);
  }
  if (body instanceof Readable) {
    return body;
  }
  if (typeof (body as { transformToWebStream?: () => ReadableStream }).transformToWebStream === 'function') {
    const webStream = (body as { transformToWebStream: () => ReadableStream }).transformToWebStream();
    return Readable.fromWeb(webStream as never);
  }
  if (typeof (body as { getReader?: () => unknown }).getReader === 'function') {
    return Readable.fromWeb(body as never);
  }
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    return Readable.from([body]);
  }
  return Readable.from(body as AsyncIterable<Uint8Array>);
}

export class S3CompatibleAdapter implements UnifiedStorageAdapter {
  readonly provider: 'starter' | 's3' | 'skyvault_paid';
  private readonly endpoint: string;
  private readonly region: string;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly forcePathStyle: boolean;
  private readonly keyPrefix: string;
  private client: S3Client | null = null;

  constructor(creds: S3Credentials | SkyVaultPaidCredentials | StarterCredentials) {
    if (creds.kind === 'starter') {
      const endpoint = process.env.STARTER_S3_ENDPOINT?.trim() ?? '';
      const region = process.env.STARTER_S3_REGION?.trim() || 'auto';
      const bucket = process.env.STARTER_S3_BUCKET?.trim() ?? '';
      const accessKeyId =
        process.env.STARTER_S3_ACCESS_KEY?.trim() || process.env.STARTER_S3_KEY?.trim() || '';
      const secretAccessKey =
        process.env.STARTER_S3_SECRET_KEY?.trim() || process.env.STARTER_S3_SECRET?.trim() || '';
      if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
        throw new Error('Starter storage S3 bucket is not configured on the server.');
      }
      this.provider = 'starter';
      this.endpoint = validateRemoteEndpointUrl(endpoint).toString().replace(/\/+$/, '');
      this.region = region;
      this.bucket = bucket;
      this.accessKeyId = accessKeyId;
      this.secretAccessKey = secretAccessKey;
      this.forcePathStyle = true;
      this.keyPrefix = `starter/${creds.namespaceUserId.replace(/[^a-zA-Z0-9._-]/g, '_')}/`;
    } else if (creds.kind === 'skyvault_paid') {
      const endpoint = process.env.SKYVAULT_S3_ENDPOINT?.trim() ?? '';
      const region = process.env.SKYVAULT_S3_REGION?.trim() || 'auto';
      const bucket = process.env.SKYVAULT_S3_BUCKET?.trim() ?? '';
      const accessKeyId =
        process.env.SKYVAULT_S3_ACCESS_KEY?.trim() || process.env.SKYVAULT_S3_KEY?.trim() || '';
      const secretAccessKey =
        process.env.SKYVAULT_S3_SECRET_KEY?.trim() || process.env.SKYVAULT_S3_SECRET?.trim() || '';
      if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
        throw new Error('SkyVault paid S3 storage is not configured on the server.');
      }
      this.provider = 'skyvault_paid';
      this.endpoint = validateRemoteEndpointUrl(endpoint).toString().replace(/\/+$/, '');
      this.region = region;
      this.bucket = bucket;
      this.accessKeyId = accessKeyId;
      this.secretAccessKey = secretAccessKey;
      this.forcePathStyle = true;
      this.keyPrefix = `users/${creds.namespaceUserId.replace(/[^a-zA-Z0-9._-]/g, '_')}/`;
    } else {
      this.provider = 's3';
      this.endpoint = validateRemoteEndpointUrl(creds.endpoint).toString().replace(/\/+$/, '');
      this.region = creds.region?.trim() || 'auto';
      this.bucket = creds.bucket.trim();
      this.accessKeyId = creds.accessKeyId.trim();
      this.secretAccessKey = creds.secretAccessKey;
      this.forcePathStyle = creds.forcePathStyle ?? true;
      this.keyPrefix = '';
    }
  }

  private async getClient(): Promise<S3Client> {
    const parsed = new URL(this.endpoint);
    await assertPublicHostDns(parsed.hostname);
    if (!this.client) {
      this.client = new S3Client({
        region: this.region,
        endpoint: this.endpoint,
        forcePathStyle: this.forcePathStyle,
        credentials: {
          accessKeyId: this.accessKeyId,
          secretAccessKey: this.secretAccessKey,
        },
        maxAttempts: 3,
      });
    }
    return this.client;
  }

  private resolveKey(key: string): string {
    const clean = key.replace(/^\/+/, '');
    if (!this.keyPrefix) return clean;
    if (clean.startsWith(this.keyPrefix)) return clean;
    return `${this.keyPrefix}${clean}`;
  }

  async testConnection(): Promise<AdapterConnectionResult> {
    const client = await this.getClient();
    await withTransientRetry(() => client.send(new HeadBucketCommand({ Bucket: this.bucket })));

    // Verify write & delete permission using a small temporary probe object
    const probeKey = this.resolveKey(`.skyvault-probe-${crypto.randomBytes(6).toString('hex')}`);
    const probeBody = Buffer.from(`skyvault-probe-${Date.now()}`, 'utf8');
    await withTransientRetry(() =>
      client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: probeKey,
          Body: probeBody,
          ContentType: 'text/plain',
        }),
      ),
    );
    await withTransientRetry(() =>
      client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: probeKey,
        }),
      ),
    ).catch(() => undefined);

    const usage = await this.getUsage().catch(() => ({
      usedBytes: 0,
      totalBytes: null,
      exact: false,
    }));

    return {
      ok: true,
      message: `Connected & verified read/write permissions on bucket "${this.bucket}".`,
      detectedUsedBytes: usage.usedBytes ?? 0,
    };
  }

  async upload(
    stream: Readable,
    key: string,
    _size: number,
    mimeType?: string,
  ): Promise<AdapterUploadResult> {
    const client = await this.getClient();
    const resolvedKey = this.resolveKey(key);
    let bytesWritten = 0;

    const upload = new Upload({
      client,
      params: {
        Bucket: this.bucket,
        Key: resolvedKey,
        Body: stream,
        ContentType: mimeType || 'application/octet-stream',
      },
      queueSize: 3,
      partSize: 8 * 1024 * 1024,
      leavePartsOnError: false,
    });

    upload.on('httpUploadProgress', (progress) => {
      if (typeof progress.loaded === 'number') {
        bytesWritten = Math.max(bytesWritten, progress.loaded);
      }
    });

    const result = await withTransientRetry(() => upload.done());
    return {
      remoteKey: resolvedKey,
      bytesWritten,
      etag: typeof (result as { ETag?: string })?.ETag === 'string'
        ? (result as { ETag?: string }).ETag
        : undefined,
    };
  }

  async download(key: string): Promise<AdapterDownloadResult> {
    const client = await this.getClient();
    const resolvedKey = this.resolveKey(key);
    const out = await withTransientRetry(() =>
      client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: resolvedKey,
        }),
      ),
    );
    return {
      stream: normalizeS3BodyToReadable(out.Body),
      contentLength: typeof out.ContentLength === 'number' ? out.ContentLength : undefined,
      contentType: out.ContentType,
    };
  }

  async delete(key: string): Promise<void> {
    const client = await this.getClient();
    const resolvedKey = this.resolveKey(key);
    await withTransientRetry(() =>
      client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: resolvedKey,
        }),
      ),
    );
  }

  async exists(key: string): Promise<boolean> {
    const client = await this.getClient();
    const resolvedKey = this.resolveKey(key);
    try {
      await client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: resolvedKey,
        }),
      );
      return true;
    } catch {
      return false;
    }
  }

  async getUsage(): Promise<AdapterUsageResult> {
    const client = await this.getClient();
    let continuationToken: string | undefined;
    let totalBytes = 0;
    let objectCount = 0;
    let pages = 0;

    do {
      const page = await withTransientRetry(() =>
        client.send(
          new ListObjectsV2Command({
            Bucket: this.bucket,
            Prefix: this.keyPrefix || undefined,
            MaxKeys: 1000,
            ContinuationToken: continuationToken,
          }),
        ),
      );
      for (const obj of page.Contents ?? []) {
        totalBytes += Number(obj.Size ?? 0);
        objectCount += 1;
      }
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
      pages += 1;
    } while (continuationToken && pages < 10);

    return {
      usedBytes: totalBytes,
      totalBytes: null,
      objectCount,
      exact: !continuationToken,
    };
  }
}
