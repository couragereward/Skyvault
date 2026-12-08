import { Readable } from 'node:stream';
import type {
  AdapterConnectionResult,
  AdapterDownloadResult,
  AdapterUploadResult,
  AdapterUsageResult,
  PooledProviderType,
  UnifiedStorageAdapter,
} from '../types.ts';

/**
 * In-memory adapter used strictly inside unit/integration tests so overflow,
 * chunking, atomic reservation races, and replication can be tested against
 * exact byte quotas without network dependencies.
 */
export class InMemoryTestStorageAdapter implements UnifiedStorageAdapter {
  readonly provider: PooledProviderType;
  private readonly objects = new Map<string, { data: Buffer; mimeType: string }>();
  private readonly maxBytes: number;
  private failWith429: boolean;

  constructor(options?: {
    provider?: PooledProviderType;
    maxBytes?: number;
    failWith429?: boolean;
  }) {
    this.provider = options?.provider ?? 's3';
    this.maxBytes = options?.maxBytes ?? 1024 * 1024 * 100;
    this.failWith429 = Boolean(options?.failWith429);
  }

  setFailWith429(val: boolean): void {
    this.failWith429 = val;
  }

  private currentUsed(): number {
    let total = 0;
    for (const v of this.objects.values()) {
      total += v.data.byteLength;
    }
    return total;
  }

  async testConnection(): Promise<AdapterConnectionResult> {
    return {
      ok: true,
      message: 'In-memory test adapter verified.',
      detectedUsedBytes: this.currentUsed(),
      detectedTotalBytes: this.maxBytes,
    };
  }

  async upload(
    stream: Readable,
    key: string,
    _size: number,
    mimeType = 'application/octet-stream',
  ): Promise<AdapterUploadResult> {
    if (this.failWith429) {
      const err = new Error('Too Many Requests (429)') as Error & { status?: number };
      err.status = 429;
      throw err;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = Buffer.concat(chunks);
    const existingLen = this.objects.get(key)?.data.byteLength ?? 0;
    if (this.currentUsed() - existingLen + body.byteLength > this.maxBytes) {
      const err = new Error('Quota exceeded on provider') as Error & { status?: number };
      err.status = 507;
      throw err;
    }
    this.objects.set(key, { data: body, mimeType });
    return {
      remoteKey: key,
      bytesWritten: body.byteLength,
    };
  }

  async download(key: string): Promise<AdapterDownloadResult> {
    const obj = this.objects.get(key);
    if (!obj) {
      throw new Error(`Object not found: ${key}`);
    }
    return {
      stream: Readable.from([obj.data]),
      contentLength: obj.data.byteLength,
      contentType: obj.mimeType,
    };
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async exists(key: string): Promise<boolean> {
    return this.objects.has(key);
  }

  async getUsage(): Promise<AdapterUsageResult> {
    return {
      usedBytes: this.currentUsed(),
      totalBytes: this.maxBytes,
      objectCount: this.objects.size,
      exact: true,
    };
  }
}
