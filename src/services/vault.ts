/**
 * DocDrop vault client.
 *
 * UI contexts never own or receive a CryptoKey. All cryptographic operations
 * are requested from the Manifest V3 background service worker.
 */

import type { EncryptedData } from './encryption';

const CHANNEL = 'DOCDROP_VAULT';
const CHUNK_BYTES = 256 * 1024;

export interface VaultSettings {
  autoLockMinutes: number;
  requirePasswordOnRestart: boolean;
  failedAttempts: number;
  lockoutUntil?: number;
}

export interface VaultMeta {
  isInitialized: boolean;
  version: number;
  settings: VaultSettings;
}

interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
}

interface VaultResponse<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

async function requestVault<T>(
  type: string,
  payload: Record<string, unknown> = {}
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    chrome.runtime.sendMessage(
      { channel: CHANNEL, type, payload },
      (response: VaultResponse<T> | undefined) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError) {
          reject(new Error(runtimeError.message));
          return;
        }
        if (!response?.ok) {
          reject(new Error(response?.error || 'Vault service did not return a valid response'));
          return;
        }
        resolve(response.data as T);
      }
    );
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export async function checkVaultInitialized(): Promise<boolean> {
  const status = await requestVault<VaultStatus>('GET_STATUS');
  return status.initialized;
}

export async function isVaultUnlocked(): Promise<boolean> {
  const status = await requestVault<VaultStatus>('GET_STATUS');
  return status.unlocked;
}

export async function initializeVault(password: string): Promise<void> {
  await requestVault<boolean>('INITIALIZE', { password });
}

export async function unlockVault(password: string): Promise<boolean> {
  return requestVault<boolean>('UNLOCK', { password });
}

export async function lockVault(): Promise<void> {
  await requestVault<boolean>('LOCK');
}

export async function getVaultMeta(): Promise<VaultMeta | null> {
  return requestVault<VaultMeta | null>('GET_META');
}

export async function updateVaultSettings(
  partial: Partial<VaultSettings>
): Promise<void> {
  await requestVault<VaultMeta>('UPDATE_SETTINGS', { settings: partial as Record<string, unknown> });
}

/** Activity is recorded centrally; automatic locking is implemented in Step 2. */
export function recordActivity(): void {
  void requestVault<boolean>('RECORD_ACTIVITY').catch(() => undefined);
}

export async function vaultEncryptData<T>(data: T): Promise<EncryptedData> {
  return requestVault<EncryptedData>('ENCRYPT_DATA', { data });
}

export async function vaultDecryptData<T = unknown>(encrypted: EncryptedData): Promise<T> {
  return requestVault<T>('DECRYPT_DATA', { encrypted });
}

/**
 * Encrypt a file in bounded chunks. The raw file is never persisted in
 * IndexedDB and the AES key never leaves the background service worker.
 */
export async function vaultStoreFile(fileId: string, buffer: ArrayBuffer): Promise<void> {
  if (buffer.byteLength === 0) throw new Error('Cannot store an empty file');
  const transferId = crypto.randomUUID();

  await requestVault<boolean>('FILE_ENCRYPT_START', {
    transferId,
    fileId,
    totalBytes: buffer.byteLength,
  });

  try {
    const bytes = new Uint8Array(buffer);
    let index = 0;
    for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
      const chunk = bytes.subarray(offset, Math.min(offset + CHUNK_BYTES, bytes.length));
      await requestVault<boolean>('FILE_ENCRYPT_CHUNK', {
        transferId,
        index,
        chunk: bytesToBase64(chunk),
      });
      index += 1;
    }

    await requestVault<boolean>('FILE_ENCRYPT_FINISH', { transferId });
  } catch (error) {
    await requestVault<boolean>('FILE_ENCRYPT_ABORT', { transferId }).catch(() => undefined);
    throw error;
  }
}

/** Decrypt a stored file through the background worker in bounded chunks. */
export async function vaultReadFile(fileId: string): Promise<ArrayBuffer> {
  const started = await requestVault<{ transferId: string; totalBytes: number }>(
    'FILE_DECRYPT_START',
    { fileId }
  );

  const chunks: Uint8Array[] = [];
  try {
    const count = Math.ceil(started.totalBytes / CHUNK_BYTES);
    for (let index = 0; index < count; index += 1) {
      const encoded = await requestVault<string>('FILE_DECRYPT_CHUNK', {
        transferId: started.transferId,
        index,
      });
      chunks.push(base64ToBytes(encoded));
    }

    const output = new Uint8Array(started.totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return output.buffer;
  } finally {
    chunks.forEach((chunk) => chunk.fill(0));
    await requestVault<boolean>('FILE_DECRYPT_FINISH', {
      transferId: started.transferId,
    }).catch(() => undefined);
  }
}
