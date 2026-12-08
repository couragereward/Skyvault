import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const STORAGE_ROOT = path.resolve(process.cwd(), '.skyvault-native-storage');

function assertConfinedUserDir(userId: string): string {
  const safeUser = userId.replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!safeUser) {
    throw new Error('Invalid user storage identifier');
  }
  const dir = path.resolve(STORAGE_ROOT, safeUser);
  if (!dir.startsWith(STORAGE_ROOT + path.sep)) {
    throw new Error('Storage confinement check failed');
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeNativeFileBytes(
  userId: string,
  storageKey: string,
  bytes: Buffer,
): { sha256_checksum: string; size_bytes: number } {
  const userDir = assertConfinedUserDir(userId);
  const safeKey = path.basename(storageKey).replace(/[^a-zA-Z0-9._-]/g, '_');
  const fullPath = path.resolve(userDir, safeKey);
  if (!fullPath.startsWith(userDir + path.sep)) {
    throw new Error('Invalid file path');
  }
  fs.writeFileSync(fullPath, bytes);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return {
    sha256_checksum: sha256,
    size_bytes: bytes.byteLength,
  };
}

export function readNativeFileBytes(userId: string, storageKey: string): Buffer | null {
  const userDir = assertConfinedUserDir(userId);
  const safeKey = path.basename(storageKey).replace(/[^a-zA-Z0-9._-]/g, '_');
  const fullPath = path.resolve(userDir, safeKey);
  if (!fullPath.startsWith(userDir + path.sep) || !fs.existsSync(fullPath)) {
    return null;
  }
  return fs.readFileSync(fullPath);
}

export function deleteNativeFileBytes(userId: string, storageKey: string): void {
  const userDir = assertConfinedUserDir(userId);
  const safeKey = path.basename(storageKey).replace(/[^a-zA-Z0-9._-]/g, '_');
  const fullPath = path.resolve(userDir, safeKey);
  if (fullPath.startsWith(userDir + path.sep) && fs.existsSync(fullPath)) {
    fs.unlinkSync(fullPath);
  }
}
