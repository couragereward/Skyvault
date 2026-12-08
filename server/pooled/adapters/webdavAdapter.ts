import crypto from 'node:crypto';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { AuthType, createClient, type WebDAVClient, type DiskQuota } from 'webdav';
import { assertPublicHostDns, validateRemoteEndpointUrl } from '../credentialVault.ts';
import type {
  AdapterConnectionResult,
  AdapterDownloadResult,
  AdapterUploadResult,
  AdapterUsageResult,
  UnifiedStorageAdapter,
  WebDavCredentials,
} from '../types.ts';

function normalizeBasePath(raw?: string): string {
  const normalized = path.posix.normalize(`/${(raw || '/skyvault').trim()}`);
  if (normalized.includes('..')) {
    throw new Error('Invalid WebDAV base path.');
  }
  return normalized === '/' ? '' : normalized.replace(/\/+$/, '');
}

export class WebDavStorageAdapter implements UnifiedStorageAdapter {
  readonly provider = 'webdav' as const;
  private readonly url: string;
  private readonly username: string;
  private readonly password: string;
  private readonly basePath: string;
  private client: WebDAVClient | null = null;

  constructor(creds: WebDavCredentials) {
    this.url = validateRemoteEndpointUrl(creds.url).toString().replace(/\/+$/, '');
    if (!creds.username?.trim() || !creds.password) {
      throw new Error('WebDAV username and password/app token are required.');
    }
    this.username = creds.username.trim();
    this.password = creds.password;
    this.basePath = normalizeBasePath(creds.basePath);
  }

  private async getClient(): Promise<WebDAVClient> {
    const parsed = new URL(this.url);
    await assertPublicHostDns(parsed.hostname);
    if (!this.client) {
      this.client = createClient(this.url, {
        authType: AuthType.Password,
        username: this.username,
        password: this.password,
      });
    }
    return this.client;
  }

  private resolveRemotePath(key: string): string {
    const cleanKey = key.replace(/^\/+/, '');
    const joined = path.posix.normalize(`${this.basePath}/${cleanKey}`);
    if (this.basePath && !joined.startsWith(`${this.basePath}/`) && joined !== this.basePath) {
      throw new Error('WebDAV path traversal blocked.');
    }
    if (joined.includes('..')) {
      throw new Error('WebDAV path traversal blocked.');
    }
    return joined.startsWith('/') ? joined : `/${joined}`;
  }

  private async ensureParentDir(client: WebDAVClient, remotePath: string): Promise<void> {
    const dir = path.posix.dirname(remotePath);
    if (dir && dir !== '/') {
      await client.createDirectory(dir, { recursive: true }).catch(() => undefined);
    }
  }

  async testConnection(): Promise<AdapterConnectionResult> {
    const client = await this.getClient();
    const probeKey = `.skyvault-probe-${crypto.randomBytes(5).toString('hex')}`;
    const probePath = this.resolveRemotePath(probeKey);
    await this.ensureParentDir(client, probePath);
    await client.putFileContents(probePath, Buffer.from(`skyvault-probe-${Date.now()}`, 'utf8'), {
      overwrite: true,
    });
    await client.deleteFile(probePath).catch(() => undefined);

    const usage = await this.getUsage().catch(() => ({
      usedBytes: null,
      totalBytes: null,
      exact: false,
    }));

    return {
      ok: true,
      message: `Connected & verified read/write access on WebDAV (${new URL(this.url).host}).`,
      detectedUsedBytes: usage.usedBytes ?? 0,
      detectedTotalBytes: usage.totalBytes ?? undefined,
    };
  }

  async upload(
    stream: Readable,
    key: string,
    size: number,
  ): Promise<AdapterUploadResult> {
    const client = await this.getClient();
    const remotePath = this.resolveRemotePath(key);
    await this.ensureParentDir(client, remotePath);

    let bytesWritten = 0;
    await new Promise<void>((resolve, reject) => {
      const writeStream = client.createWriteStream(remotePath, { overwrite: true });
      stream.on('data', (chunk: Buffer) => {
        bytesWritten += chunk.length;
      });
      writeStream.on('error', reject);
      stream.on('error', reject);
      writeStream.on('finish', resolve);
      stream.pipe(writeStream as unknown as NodeJS.WritableStream);
    });

    return {
      remoteKey: key.replace(/^\/+/, ''),
      bytesWritten: bytesWritten || size,
    };
  }

  async download(key: string): Promise<AdapterDownloadResult> {
    const client = await this.getClient();
    const remotePath = this.resolveRemotePath(key);
    const stream = client.createReadStream(remotePath) as unknown as Readable;
    return {
      stream,
      contentType: 'application/octet-stream',
    };
  }

  async delete(key: string): Promise<void> {
    const client = await this.getClient();
    const remotePath = this.resolveRemotePath(key);
    await client.deleteFile(remotePath);
  }

  async exists(key: string): Promise<boolean> {
    const client = await this.getClient();
    const remotePath = this.resolveRemotePath(key);
    return client.exists(remotePath);
  }

  async getUsage(): Promise<AdapterUsageResult> {
    const client = await this.getClient();
    try {
      const quota = (await client.getQuota({ path: this.basePath || '/' })) as DiskQuota | null;
      if (quota && typeof quota.used === 'number') {
        const available = typeof quota.available === 'number' ? quota.available : null;
        return {
          usedBytes: quota.used,
          totalBytes: available !== null ? quota.used + available : null,
          exact: true,
        };
      }
    } catch {
      // Fallback to directory listing sum if server disables RFC4331 quota
    }
    try {
      const dirPath = this.basePath || '/';
      const items = (await client.getDirectoryContents(dirPath)) as Array<{ size?: number; type?: string }>;
      const usedBytes = Array.isArray(items)
        ? items.filter((i) => i.type === 'file').reduce((sum, i) => sum + Number(i.size ?? 0), 0)
        : 0;
      return {
        usedBytes,
        totalBytes: null,
        exact: false,
      };
    } catch {
      return {
        usedBytes: null,
        totalBytes: null,
        exact: false,
      };
    }
  }
}
