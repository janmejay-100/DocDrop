/**
 * DocDrop Manifest V3 background service worker.
 *
 * The background worker is the only context that owns the live CryptoKey.
 * Extension pages call it through the DOCDROP_VAULT message protocol.
 * Raw keys are never written to chrome.storage.session or sent over messages.
 */

import {
  deriveKey,
  generateSalt,
  encryptData,
  decryptData,
  encryptBuffer,
  decryptBuffer,
  bufferToBase64,
  base64ToBuffer,
  type EncryptedData,
} from '../services/encryption';
import {
  saveFile,
  getFile,
  saveSessionCryptoKey,
  getSessionCryptoKey,
  deleteSessionCryptoKey,
} from '../services/indexeddb';

const VAULT_METADATA_KEY = 'docdrop_vault_meta';
const LEGACY_SESSION_KEY = 'docdrop_active_key';
const SESSION_MARKER_KEY = 'docdrop_vault_session_marker';
const VERIFICATION_TEXT = 'DOCDROP_VAULT_VALID_KEY_CHECK';
const DEFAULT_ITERATIONS = 310000;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const TRANSFER_CHUNK_BYTES = 256 * 1024;

interface VaultSettings {
  autoLockMinutes: number;
  requirePasswordOnRestart: boolean;
  failedAttempts: number;
  lockoutUntil?: number;
}

interface StoredVaultMeta {
  isInitialized: boolean;
  version: number;
  salt: string;
  iterations: number;
  verifier: EncryptedData;
  settings: VaultSettings;
}

interface PublicVaultMeta {
  isInitialized: boolean;
  version: number;
  settings: VaultSettings;
}

interface RequestMessage {
  channel: 'DOCDROP_VAULT';
  type: string;
  payload?: Record<string, unknown>;
}

interface ResponseMessage<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

interface UploadTransfer {
  fileId: string;
  totalBytes: number;
  receivedBytes: number;
  nextIndex: number;
  chunks: Uint8Array[];
}

interface DownloadTransfer {
  bytes: Uint8Array;
  nextIndex: number;
}

let activeKey: CryptoKey | null = null;
let lastActivityAt = Date.now();
const uploadTransfers = new Map<string, UploadTransfer>();
const downloadTransfers = new Map<string, DownloadTransfer>();

let authenticationQueue: Promise<void> = Promise.resolve();

function serializeAuthentication<T>(operation: () => Promise<T>): Promise<T> {
  const result = authenticationQueue.then(operation, operation);
  authenticationQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

function storageGet<T>(key: string): Promise<T | null> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get([key], (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve((result[key] as T | undefined) ?? null);
    });
  });
}

function storageSet(key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set({ [key]: value }, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve();
      }
    });
  });
}

async function getStoredMeta(): Promise<StoredVaultMeta | null> {
  return storageGet<StoredVaultMeta>(VAULT_METADATA_KEY);
}

async function saveStoredMeta(meta: StoredVaultMeta): Promise<void> {
  await storageSet(VAULT_METADATA_KEY, meta);
}

function publicMeta(meta: StoredVaultMeta | null): PublicVaultMeta | null {
  if (!meta) return null;
  return {
    isInitialized: meta.isInitialized,
    version: meta.version,
    settings: { ...meta.settings },
  };
}

async function notifyAll(type: 'VAULT_UNLOCKED' | 'VAULT_LOCKED' | 'VAULT_SESSION_EXPIRED'): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ type });
  } catch {
    // No extension page may currently be open.
  }
}

async function closeSidebarsInTabs(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs
        .filter((tab) => typeof tab.id === 'number')
        .map((tab) =>
          chrome.tabs.sendMessage(tab.id!, { type: 'CLOSE_SIDEBAR' }).catch(() => undefined)
        )
    );
  } catch {
    // The tabs permission or an eligible tab may be unavailable.
  }
}

function clearTransferBuffers(): void {
  uploadTransfers.clear();
  downloadTransfers.clear();
}

function requireActiveKey(): CryptoKey {
  if (!activeKey) {
    throw new Error('Vault is locked. Unlock DocDrop and try again.');
  }
  return activeKey;
}

async function persistSessionKey(key: CryptoKey): Promise<void> {
  await saveSessionCryptoKey(key);
  try {
    await chrome.storage.session.set({ [SESSION_MARKER_KEY]: crypto.randomUUID() });
  } catch (error) {
    await deleteSessionCryptoKey().catch(() => undefined);
    throw error;
  }
}

async function clearPersistedSession(): Promise<void> {
  await chrome.storage.session.remove([SESSION_MARKER_KEY, LEGACY_SESSION_KEY]);
  await deleteSessionCryptoKey().catch(() => undefined);
}

/**
 * Rehydrate the non-extractable CryptoKey after a routine service-worker
 * suspension. chrome.storage.session contains only a random marker, so a
 * browser restart/extension reload invalidates the persisted IndexedDB key.
 */
async function restoreSessionKey(): Promise<void> {
  try {
    const session = await chrome.storage.session.get([SESSION_MARKER_KEY]);
    const marker = session[SESSION_MARKER_KEY];

    if (typeof marker === 'string' && marker.length > 0) {
      const restoredKey = await getSessionCryptoKey();
      if (restoredKey) {
        activeKey = restoredKey;
        lastActivityAt = Date.now();
        return;
      }
    }

    activeKey = null;
    await clearPersistedSession();
    await notifyAll('VAULT_SESSION_EXPIRED');
  } catch (error) {
    activeKey = null;
    await clearPersistedSession().catch(() => undefined);
    await notifyAll('VAULT_SESSION_EXPIRED');
    console.error('[DocDrop] Could not restore vault session; vault remains locked.', error);
  }
}

function isEncryptedData(value: unknown): value is EncryptedData {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<EncryptedData>;
  return typeof candidate.ciphertext === 'string' && typeof candidate.iv === 'string';
}

function decodeBase64Chunk(value: unknown): Uint8Array {
  if (typeof value !== 'string' || value.length > 400000) {
    throw new Error('Invalid or oversized file chunk');
  }
  return base64ToBuffer(value);
}

function encodeBytes(bytes: Uint8Array): string {
  return bufferToBase64(bytes);
}

async function handleRequest(message: RequestMessage): Promise<unknown> {
  const payload = message.payload ?? {};

  switch (message.type) {
    case 'GET_STATUS': {
      const meta = await getStoredMeta();
      return {
        initialized: Boolean(meta?.isInitialized),
        unlocked: Boolean(activeKey),
      };
    }

    case 'GET_META': {
      return publicMeta(await getStoredMeta());
    }

    case 'INITIALIZE': {
      return serializeAuthentication(async () => {
        const password = payload.password;
        if (typeof password !== 'string' || password.length < 8) {
          throw new Error('Master password must contain at least 8 characters.');
        }
  
        if (await getStoredMeta()) {
          throw new Error('A vault already exists. Initialization cannot overwrite it.');
        }
  
        const salt = generateSalt(32);
        const key = await deriveKey(password, salt, DEFAULT_ITERATIONS);
        const verifier = await encryptData(VERIFICATION_TEXT, key);
  
        const meta: StoredVaultMeta = {
          isInitialized: true,
          version: 1,
          salt: bufferToBase64(salt),
          iterations: DEFAULT_ITERATIONS,
          verifier,
          settings: {
            autoLockMinutes: 5,
            requirePasswordOnRestart: true,
            failedAttempts: 0,
          },
        };
  
        await saveStoredMeta(meta);
        await persistSessionKey(key);
        activeKey = key;
        lastActivityAt = Date.now();
        await notifyAll('VAULT_UNLOCKED');
        return true;
      });
    }

    case 'UNLOCK': {
      return serializeAuthentication(async () => {
        const password = payload.password;
        if (typeof password !== 'string') {
          throw new Error('A master password is required.');
        }
  
        const meta = await getStoredMeta();
        if (!meta?.isInitialized) throw new Error('Vault not initialized');
  
        if (meta.settings.lockoutUntil && Date.now() < meta.settings.lockoutUntil) {
          const seconds = Math.ceil((meta.settings.lockoutUntil - Date.now()) / 1000);
          throw new Error(`Too many failed attempts. Try again in ${seconds}s.`);
        }
  
        const key = await deriveKey(password, base64ToBuffer(meta.salt), meta.iterations);
        let verified = false;
  
        try {
          const result = await decryptData<string>(meta.verifier, key);
          verified = result === VERIFICATION_TEXT;
        } catch {
          verified = false;
        }
  
        if (!verified) {
          meta.settings.failedAttempts = (meta.settings.failedAttempts || 0) + 1;
          if (meta.settings.failedAttempts >= 5) {
            meta.settings.lockoutUntil = Date.now() + 5 * 60 * 1000;
            meta.settings.failedAttempts = 0;
          }
          await saveStoredMeta(meta);
          return false;
        }
  
        meta.settings.failedAttempts = 0;
        delete meta.settings.lockoutUntil;
        await saveStoredMeta(meta);
        await persistSessionKey(key);
  
        activeKey = key;
        lastActivityAt = Date.now();
        await notifyAll('VAULT_UNLOCKED');
        return true;
      });
    }

    case 'LOCK': {
      return serializeAuthentication(async () => {
        activeKey = null;
        clearTransferBuffers();
        await clearPersistedSession();
        await notifyAll('VAULT_LOCKED');
        await closeSidebarsInTabs();
        return true;
      });
    }

    case 'RECORD_ACTIVITY': {
      if (activeKey) lastActivityAt = Date.now();
      return true;
    }

    case 'ENCRYPT_DATA': {
      const key = requireActiveKey();
      const encrypted = await encryptData(payload.data, key);
      if (activeKey !== key) throw new Error('Vault locked during operation');
      lastActivityAt = Date.now();
      return encrypted;
    }

    case 'DECRYPT_DATA': {
      const key = requireActiveKey();
      if (!isEncryptedData(payload.encrypted)) throw new Error('Invalid encrypted record');
      const data = await decryptData(payload.encrypted, key);
      if (activeKey !== key) throw new Error('Vault locked during operation');
      lastActivityAt = Date.now();
      return data;
    }

    case 'UPDATE_SETTINGS': {
      requireActiveKey();
      const meta = await getStoredMeta();
      if (!meta) throw new Error('Vault not initialized');

      const settings = payload.settings;
      if (!settings || typeof settings !== 'object') {
        throw new Error('Invalid settings payload');
      }

      const next = settings as Record<string, unknown>;
      if ('autoLockMinutes' in next) {
        const minutes = next.autoLockMinutes;
        if (
          typeof minutes !== 'number' ||
          !Number.isInteger(minutes) ||
          ![0, 1, 5, 15, 30].includes(minutes)
        ) {
          throw new Error('Invalid auto-lock setting');
        }
        meta.settings.autoLockMinutes = minutes;
      }

      await saveStoredMeta(meta);
      return publicMeta(meta);
    }

    // File bytes are moved in bounded base64 chunks because Chrome extension
    // messaging uses JSON-serializable messages. Plaintext remains in the
    // background worker's memory and is never persisted before encryption.
    case 'FILE_ENCRYPT_START': {
      requireActiveKey();
      const transferId = payload.transferId;
      const fileId = payload.fileId;
      const totalBytes = payload.totalBytes;
      if (
        typeof transferId !== 'string' ||
        typeof fileId !== 'string' ||
        typeof totalBytes !== 'number' ||
        !Number.isInteger(totalBytes) ||
        totalBytes <= 0 ||
        totalBytes > MAX_FILE_BYTES
      ) {
        throw new Error('Invalid file transfer request');
      }
      uploadTransfers.set(transferId, {
        fileId,
        totalBytes,
        receivedBytes: 0,
        nextIndex: 0,
        chunks: [],
      });
      return true;
    }

    case 'FILE_ENCRYPT_CHUNK': {
      requireActiveKey();
      const transferId = payload.transferId;
      const index = payload.index;
      if (typeof transferId !== 'string' || typeof index !== 'number') {
        throw new Error('Invalid file chunk request');
      }
      const transfer = uploadTransfers.get(transferId);
      if (!transfer || index !== transfer.nextIndex) {
        throw new Error('File transfer is missing or out of sequence');
      }
      const chunk = decodeBase64Chunk(payload.chunk);
      if (transfer.receivedBytes + chunk.byteLength > transfer.totalBytes) {
        uploadTransfers.delete(transferId);
        throw new Error('File transfer exceeded its declared size');
      }
      transfer.chunks.push(chunk);
      transfer.receivedBytes += chunk.byteLength;
      transfer.nextIndex += 1;
      return true;
    }

    case 'FILE_ENCRYPT_FINISH': {
      const key = requireActiveKey();
      const transferId = payload.transferId;
      if (typeof transferId !== 'string') throw new Error('Invalid transfer ID');
      const transfer = uploadTransfers.get(transferId);
      if (!transfer || transfer.receivedBytes !== transfer.totalBytes) {
        uploadTransfers.delete(transferId);
        throw new Error('File transfer is incomplete');
      }

      const plaintext = new Uint8Array(transfer.totalBytes);
      let offset = 0;
      for (const chunk of transfer.chunks) {
        plaintext.set(chunk, offset);
        offset += chunk.byteLength;
      }

      try {
        const encrypted = await encryptBuffer(plaintext.buffer, key);
        if (activeKey !== key) throw new Error('Vault locked during file encryption');
        await saveFile(transfer.fileId, encrypted.encryptedBuffer, encrypted.iv);
        lastActivityAt = Date.now();
        return true;
      } finally {
        plaintext.fill(0);
        transfer.chunks.forEach((chunk) => chunk.fill(0));
        uploadTransfers.delete(transferId);
      }
    }

    case 'FILE_ENCRYPT_ABORT': {
      const transferId = payload.transferId;
      if (typeof transferId === 'string') uploadTransfers.delete(transferId);
      return true;
    }

    case 'FILE_DECRYPT_START': {
      const key = requireActiveKey();
      const fileId = payload.fileId;
      if (typeof fileId !== 'string') throw new Error('Invalid file ID');
      const file = await getFile(fileId);
      if (!file) throw new Error('File not found');
      const plaintext = await decryptBuffer(file.encryptedData, file.iv, key);
      if (activeKey !== key) throw new Error('Vault locked during file decryption');
      const transferId = crypto.randomUUID();
      downloadTransfers.set(transferId, {
        bytes: new Uint8Array(plaintext),
        nextIndex: 0,
      });
      return { transferId, totalBytes: plaintext.byteLength };
    }

    case 'FILE_DECRYPT_CHUNK': {
      requireActiveKey();
      const transferId = payload.transferId;
      const index = payload.index;
      if (typeof transferId !== 'string' || typeof index !== 'number') {
        throw new Error('Invalid file download request');
      }
      const transfer = downloadTransfers.get(transferId);
      if (!transfer || transfer.nextIndex !== index) {
        throw new Error('File download is missing or out of sequence');
      }
      const start = index * TRANSFER_CHUNK_BYTES;
      const chunk = transfer.bytes.subarray(start, Math.min(start + TRANSFER_CHUNK_BYTES, transfer.bytes.length));
      transfer.nextIndex += 1;
      lastActivityAt = Date.now();
      return encodeBytes(chunk);
    }

    case 'FILE_DECRYPT_FINISH': {
      const transferId = payload.transferId;
      if (typeof transferId === 'string') {
        const transfer = downloadTransfers.get(transferId);
        transfer?.bytes.fill(0);
        downloadTransfers.delete(transferId);
      }
      return true;
    }

    default:
      throw new Error('Unsupported vault operation');
  }
}

// Prevent content scripts from reading extension storage. The session marker is
// available only to trusted extension contexts; it never contains the key.
const storageAccessReady = Promise.all([
  chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
  chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
]);

// Restore the non-extractable CryptoKey after a normal worker suspension.
// If the browser/extension session marker is gone, fail closed.
const sessionReady = storageAccessReady.then(() => restoreSessionKey());

// Register the message listener synchronously at module evaluation time.
chrome.runtime.onMessage.addListener(
  (message: RequestMessage, sender, sendResponse: (response: ResponseMessage) => void) => {
    if (!message || message.channel !== 'DOCDROP_VAULT') return false;

    const extensionPrefix = `chrome-extension://${chrome.runtime.id}/`;
    if (
      sender.id !== chrome.runtime.id ||
      typeof sender.url !== 'string' ||
      !sender.url.startsWith(extensionPrefix)
    ) {
      sendResponse({ ok: false, error: 'Unauthorized vault message sender' });
      return false;
    }

    void sessionReady
      .then(() => handleRequest(message))
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error: unknown) => {
        const messageText = error instanceof Error ? error.message : 'Vault operation failed';
        sendResponse({ ok: false, error: messageText });
      });

    return true;
  }
);

chrome.runtime.onInstalled.addListener((details) => {
  console.info('[DocDrop] Background vault controller ready.');
  if (details.reason === 'update') {
    activeKey = null;
    clearTransferBuffers();
    void clearPersistedSession().then(() => notifyAll('VAULT_SESSION_EXPIRED'));
  }
});

chrome.runtime.onStartup.addListener(() => {
  activeKey = null;
  clearTransferBuffers();
  void clearPersistedSession().then(() => notifyAll('VAULT_SESSION_EXPIRED'));
});
