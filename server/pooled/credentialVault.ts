import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type {
  EncryptedCredentialEnvelope,
  PooledProviderCredentials,
} from './types.ts';

const DATA_DIR = path.resolve(process.cwd(), '.skyvault-data');
const RUNTIME_KEY_FILE = path.join(DATA_DIR, '.pooled-runtime.key');

export function isEncryptionKeyEnvConfigured(): boolean {
  return Boolean(process.env.ENCRYPTION_KEY?.trim() || process.env.TOKEN_ENCRYPTION_KEY?.trim());
}

export function getCurrentKeyVersion(): string {
  return process.env.ENCRYPTION_KEY_VERSION?.trim() || 'v1';
}

function parseRawKeyMaterial(raw: string): Buffer {
  if (/^[0-9a-f]{64}$/i.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  const base64 = Buffer.from(raw, 'base64');
  if (base64.length === 32) {
    return base64;
  }
  return crypto.scryptSync(raw, 'skyvault-pooled-vault-salt-v1', 32);
}

function resolveEncryptionKey(keyVersion?: string): Buffer {
  const version = keyVersion?.trim() || getCurrentKeyVersion();
  const normalizedVersionSuffix = version.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  const versionedEnv =
    process.env[`ENCRYPTION_KEY_${normalizedVersionSuffix}`]?.trim() ||
    process.env[`TOKEN_ENCRYPTION_KEY_${normalizedVersionSuffix}`]?.trim();

  if (versionedEnv) {
    return parseRawKeyMaterial(versionedEnv);
  }

  const configured =
    process.env.ENCRYPTION_KEY?.trim() || process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (configured) {
    return parseRawKeyMaterial(configured);
  }

  // Local dev fallback: generate once in confined .skyvault-data directory with 0600 permissions
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(RUNTIME_KEY_FILE)) {
    const raw = fs.readFileSync(RUNTIME_KEY_FILE, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(RUNTIME_KEY_FILE, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

export function encryptPooledCredentials(
  creds: PooledProviderCredentials,
  userId: string,
): EncryptedCredentialEnvelope {
  const keyVersion = getCurrentKeyVersion();
  const key = resolveEncryptionKey(keyVersion);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const plaintext = Buffer.from(JSON.stringify(creds), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    alg: 'aes-256-gcm',
    keyVersion,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: ciphertext.toString('base64'),
  };
}

export function decryptPooledCredentials(
  envelope: EncryptedCredentialEnvelope,
  userId: string,
): PooledProviderCredentials {
  if (!envelope || envelope.v !== 1 || envelope.alg !== 'aes-256-gcm') {
    throw new Error('Unsupported credential envelope format.');
  }
  const key = resolveEncryptionKey(envelope.keyVersion || 'v1');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.data, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(plaintext) as PooledProviderCredentials;
}

function maskTail(value: string, visibleTail = 4): string {
  const trimmed = value.trim();
  if (!trimmed) return '••••';
  if (trimmed.length <= visibleTail) {
    return `••••${trimmed}`;
  }
  return `••••${trimmed.slice(-visibleTail)}`;
}

function maskEmail(email: string): string {
  const parts = email.trim().split('@');
  if (parts.length !== 2) return maskTail(email, 3);
  const [local, domain] = parts;
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

export function buildMaskedCredentialHints(
  creds: PooledProviderCredentials,
): Record<string, string> {
  if (creds.kind === 's3') {
    let endpointHost = creds.endpoint;
    try {
      endpointHost = new URL(creds.endpoint).host;
    } catch {
      endpointHost = creds.endpoint;
    }
    return {
      endpoint: endpointHost,
      bucket: creds.bucket,
      region: creds.region || 'auto',
      accessKeyMasked: maskTail(creds.accessKeyId, 4),
    };
  }
  if (creds.kind === 'mega') {
    return {
      emailMasked: maskEmail(creds.email),
    };
  }
  if (creds.kind === 'webdav') {
    let host = creds.url;
    try {
      host = new URL(creds.url).host;
    } catch {
      host = creds.url;
    }
    return {
      host,
      usernameMasked: maskTail(creds.username, 3),
    };
  }
  if (creds.kind === 'sftp') {
    return {
      host: `${creds.host}:${creds.port}`,
      usernameMasked: maskTail(creds.username, 3),
    };
  }
  if (creds.kind === 'starter') {
    return {
      namespace: `starter:${maskTail(creds.namespaceUserId, 4)}`,
    };
  }
  return {
    namespace: `user:${maskTail(creds.namespaceUserId, 4)}`,
  };
}

function isPrivateOrLoopbackIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function isPrivateOrLoopbackIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase();
  const ipVersion = net.isIP(clean);
  if (ipVersion === 4) {
    return isPrivateOrLoopbackIpv4(clean);
  }
  if (ipVersion === 6) {
    if (clean === '::1' || clean === '::') return true;
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) {
      return true;
    }
    if (clean.startsWith('::ffff:')) {
      return isPrivateOrLoopbackIpv4(clean.slice(7));
    }
  }
  return false;
}

function assertHostnameNotForbidden(hostname: string): string {
  const lower = hostname.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !lower ||
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal' ||
    isPrivateOrLoopbackIp(lower)
  ) {
    throw new Error('Localhost, private-network, and metadata endpoints are not allowed.');
  }
  return lower;
}

export function validateRemoteEndpointUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Enter a valid endpoint URL (e.g. https://...).');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Endpoint URL must start with https:// or http://.');
  }
  assertHostnameNotForbidden(parsed.hostname);
  return parsed;
}

export function validateSftpHost(rawHost: string): string {
  const trimmed = rawHost.trim();
  if (!trimmed || trimmed.includes('/') || /\s/.test(trimmed)) {
    throw new Error('Enter a valid SFTP hostname or public IP address.');
  }
  return assertHostnameNotForbidden(trimmed);
}

export async function assertPublicHostDns(hostname: string): Promise<void> {
  const clean = assertHostnameNotForbidden(hostname);
  if (net.isIP(clean)) {
    return;
  }
  try {
    const records = await dns.lookup(clean, { all: true });
    for (const rec of records) {
      if (isPrivateOrLoopbackIp(rec.address)) {
        throw new Error('Resolved endpoint IP is inside a private or loopback network.');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('private or loopback')) {
      throw err;
    }
    // Let the storage client surface natural connection errors if DNS lookup fails transiently
  }
}
