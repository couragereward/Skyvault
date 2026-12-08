import crypto from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import { Storage, type MutableFile } from 'megajs';
import type {
  AdapterConnectionResult,
  AdapterDownloadResult,
  AdapterUploadResult,
  AdapterUsageResult,
  MegaCredentials,
  UnifiedStorageAdapter,
} from '../types.ts';

function isMegaRateLimit(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? '').toUpperCase();
  return msg.includes('EAGAIN') || msg.includes('RATELIMIT') || msg.includes('429') || msg.includes('503');
}

async function withMegaRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 1; i <= maxAttempts; i += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i >= maxAttempts || !isMegaRateLimit(err)) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * i));
    }
  }
  throw lastErr;
}

function toSafeRemoteName(key: string): string {
  return key.replace(/^\/+/, '').replace(/\//g, '__');
}

export class MegaStorageAdapter implements UnifiedStorageAdapter {
  readonly provider = 'mega' as const;
  private readonly email: string;
  private readonly password: string;

  constructor(creds: MegaCredentials) {
    if (!creds.email?.trim() || !creds.password) {
      throw new Error('MEGA email and password are required.');
    }
    this.email = creds.email.trim();
    this.password = creds.password;
  }

  private async withSession<T>(fn: (storage: Storage) => Promise<T>): Promise<T> {
    const storage = new Storage({
      email: this.email,
      password: this.password,
      autologin: true,
      autoload: true,
      userAgent: 'SkyVault/2.0',
    });
    try {
      await storage.ready;
      return await fn(storage);
    } finally {
      try {
        await storage.close();
      } catch {
        // ignore close failure
      }
    }
  }

  private findFileNode(storage: Storage, key: string): MutableFile | null {
    const flatName = toSafeRemoteName(key);
    const children = storage.root.children ?? [];
    for (const child of children) {
      if (!child.directory && (child.name === flatName || child.name === key)) {
        return child as MutableFile;
      }
    }
    const allFiles = Object.values(storage.files ?? {});
    for (const node of allFiles) {
      if (!node.directory && (node.name === flatName || node.name === key)) {
        return node as MutableFile;
      }
    }
    return null;
  }

  async testConnection(): Promise<AdapterConnectionResult> {
    return withMegaRetry(() =>
      this.withSession(async (storage) => {
        const info = await storage.getAccountInfo();
        const probeName = `.skyvault-probe-${crypto.randomBytes(5).toString('hex')}`;
        const probeData = Buffer.from(`skyvault-probe-${Date.now()}`, 'utf8');
        const uploaded = await storage.upload({ name: probeName, size: probeData.byteLength }, probeData).complete;
        await uploaded.delete(true).catch(() => undefined);

        return {
          ok: true,
          message: `Connected & verified read/write access on MEGA (${this.email}).`,
          detectedUsedBytes: typeof info.spaceUsed === 'number' ? info.spaceUsed : 0,
          detectedTotalBytes: typeof info.spaceTotal === 'number' ? info.spaceTotal : undefined,
        };
      }),
    );
  }

  async upload(
    stream: Readable,
    key: string,
    size: number,
  ): Promise<AdapterUploadResult> {
    const safeName = toSafeRemoteName(key);
    return withMegaRetry(() =>
      this.withSession(async (storage) => {
        const existing = this.findFileNode(storage, safeName);
        if (existing) {
          await existing.delete(true).catch(() => undefined);
        }
        const uploadHandle = storage.upload({
          name: safeName,
          size: Math.max(0, size),
        });
        const writableTarget = uploadHandle as unknown as Writable;
        stream.on('error', (err) => writableTarget.destroy(err));
        stream.pipe(writableTarget);
        const uploaded = await uploadHandle.complete;
        return {
          remoteKey: uploaded.name || safeName,
          bytesWritten: typeof uploaded.size === 'number' ? uploaded.size : size,
        };
      }),
    );
  }

  async download(key: string): Promise<AdapterDownloadResult> {
    const storage = new Storage({
      email: this.email,
      password: this.password,
      autologin: true,
      autoload: true,
      userAgent: 'SkyVault/2.0',
    });
    await storage.ready;
    const node = this.findFileNode(storage, key);
    if (!node) {
      await storage.close().catch(() => undefined);
      throw new Error('File not found in connected MEGA account.');
    }
    const stream = node.download({});
    const cleanup = () => {
      void storage.close().catch(() => undefined);
    };
    stream.once('end', cleanup);
    stream.once('error', cleanup);
    stream.once('close', cleanup);
    return {
      stream,
      contentLength: typeof node.size === 'number' ? node.size : undefined,
      contentType: 'application/octet-stream',
    };
  }

  async delete(key: string): Promise<void> {
    await withMegaRetry(() =>
      this.withSession(async (storage) => {
        const node = this.findFileNode(storage, key);
        if (node) {
          await node.delete(true);
        }
      }),
    );
  }

  async exists(key: string): Promise<boolean> {
    return withMegaRetry(() =>
      this.withSession(async (storage) => Boolean(this.findFileNode(storage, key))),
    );
  }

  async getUsage(): Promise<AdapterUsageResult> {
    return withMegaRetry(() =>
      this.withSession(async (storage) => {
        const info = await storage.getAccountInfo();
        return {
          usedBytes: typeof info.spaceUsed === 'number' ? info.spaceUsed : null,
          totalBytes: typeof info.spaceTotal === 'number' ? info.spaceTotal : null,
          exact: true,
        };
      }),
    );
  }
}
