import crypto from 'node:crypto';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import SftpClient from 'ssh2-sftp-client';
import { assertPublicHostDns, validateSftpHost } from '../credentialVault.ts';
import type {
  AdapterConnectionResult,
  AdapterDownloadResult,
  AdapterUploadResult,
  AdapterUsageResult,
  SftpCredentials,
  UnifiedStorageAdapter,
} from '../types.ts';

function normalizeSftpBasePath(raw?: string): string {
  const trimmed = (raw || '/skyvault').trim();
  const normalized = path.posix.normalize(trimmed.startsWith('/') ? trimmed : `/${trimmed}`);
  if (normalized.includes('..')) {
    throw new Error('Invalid SFTP base directory.');
  }
  return normalized === '/' ? '' : normalized.replace(/\/+$/, '');
}

export class SftpStorageAdapter implements UnifiedStorageAdapter {
  readonly provider = 'sftp' as const;
  private readonly host: string;
  private readonly port: number;
  private readonly username: string;
  private readonly password?: string;
  private readonly privateKey?: string;
  private readonly basePath: string;

  constructor(creds: SftpCredentials) {
    this.host = validateSftpHost(creds.host);
    this.port = Number.isFinite(creds.port) && creds.port >= 1 && creds.port <= 65535 ? creds.port : 22;
    if (!creds.username?.trim()) {
      throw new Error('SFTP username is required.');
    }
    if (!creds.password && !creds.privateKey) {
      throw new Error('Provide either an SFTP password or PEM private key.');
    }
    this.username = creds.username.trim();
    this.password = creds.password;
    this.privateKey = creds.privateKey;
    this.basePath = normalizeSftpBasePath(creds.basePath);
  }

  private async withClient<T>(fn: (sftp: SftpClient) => Promise<T>): Promise<T> {
    await assertPublicHostDns(this.host);
    const sftp = new SftpClient('skyvault');
    try {
      await sftp.connect({
        host: this.host,
        port: this.port,
        username: this.username,
        password: this.password,
        privateKey: this.privateKey,
        readyTimeout: 12_000,
      });
      return await fn(sftp);
    } finally {
      await sftp.end().catch(() => undefined);
    }
  }

  private resolveRemotePath(key: string): string {
    const cleanKey = key.replace(/^\/+/, '');
    const joined = path.posix.normalize(`${this.basePath}/${cleanKey}`);
    if (this.basePath && !joined.startsWith(`${this.basePath}/`) && joined !== this.basePath) {
      throw new Error('SFTP path traversal blocked.');
    }
    if (joined.includes('..')) {
      throw new Error('SFTP path traversal blocked.');
    }
    return joined.startsWith('/') ? joined : `/${joined}`;
  }

  async testConnection(): Promise<AdapterConnectionResult> {
    return this.withClient(async (sftp) => {
      const targetDir = this.basePath || '.';
      await sftp.mkdir(targetDir, true).catch(() => undefined);
      const probeKey = `.skyvault-probe-${crypto.randomBytes(5).toString('hex')}`;
      const probePath = this.resolveRemotePath(probeKey);
      await sftp.put(Buffer.from(`skyvault-probe-${Date.now()}`, 'utf8'), probePath);
      await sftp.delete(probePath, true).catch(() => undefined);

      const list = await sftp.list(targetDir).catch(() => []);
      const usedBytes = list
        .filter((entry) => entry.type === '-')
        .reduce((sum, entry) => sum + Number(entry.size ?? 0), 0);

      return {
        ok: true,
        message: `Connected & verified read/write access on SFTP (${this.host}:${this.port}).`,
        detectedUsedBytes: usedBytes,
      };
    });
  }

  async upload(
    stream: Readable,
    key: string,
    size: number,
  ): Promise<AdapterUploadResult> {
    const remotePath = this.resolveRemotePath(key);
    let bytesWritten = 0;
    stream.on('data', (chunk: Buffer) => {
      bytesWritten += chunk.length;
    });

    await this.withClient(async (sftp) => {
      const parentDir = path.posix.dirname(remotePath);
      if (parentDir && parentDir !== '/') {
        await sftp.mkdir(parentDir, true).catch(() => undefined);
      }
      await sftp.put(stream, remotePath);
    });

    return {
      remoteKey: key.replace(/^\/+/, ''),
      bytesWritten: bytesWritten || size,
    };
  }

  async download(key: string): Promise<AdapterDownloadResult> {
    await assertPublicHostDns(this.host);
    const remotePath = this.resolveRemotePath(key);
    const sftp = new SftpClient('skyvault-dl');
    await sftp.connect({
      host: this.host,
      port: this.port,
      username: this.username,
      password: this.password,
      privateKey: this.privateKey,
      readyTimeout: 12_000,
    });
    const stat = await sftp.stat(remotePath).catch(() => null);
    const pass = new PassThrough();
    sftp
      .get(remotePath, pass)
      .then(() => sftp.end().catch(() => undefined))
      .catch((err) => {
        pass.destroy(err instanceof Error ? err : new Error('SFTP download failed'));
        void sftp.end().catch(() => undefined);
      });

    return {
      stream: pass,
      contentLength: stat ? Number(stat.size) : undefined,
      contentType: 'application/octet-stream',
    };
  }

  async delete(key: string): Promise<void> {
    const remotePath = this.resolveRemotePath(key);
    await this.withClient(async (sftp) => {
      await sftp.delete(remotePath, true);
    });
  }

  async exists(key: string): Promise<boolean> {
    const remotePath = this.resolveRemotePath(key);
    return this.withClient(async (sftp) => Boolean(await sftp.exists(remotePath)));
  }

  async getUsage(): Promise<AdapterUsageResult> {
    return this.withClient(async (sftp) => {
      const targetDir = this.basePath || '.';
      const list = await sftp.list(targetDir).catch(() => []);
      const files = list.filter((entry) => entry.type === '-');
      const usedBytes = files.reduce((sum, entry) => sum + Number(entry.size ?? 0), 0);
      return {
        usedBytes,
        totalBytes: null,
        objectCount: files.length,
        exact: false,
      };
    });
  }
}
