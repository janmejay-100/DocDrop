/**
 * DocDrop cryptography primitives.
 *
 * These functions are imported by the Manifest V3 background service worker.
 * UI pages must use the typed vault RPC client instead of importing these
 * primitives or handling CryptoKey instances.
 */

export interface EncryptedData {
  ciphertext: string;
  iv: string;
}

const cryptoApi = globalThis.crypto;

export function generateSalt(length = 32): Uint8Array {
  return cryptoApi.getRandomValues(new Uint8Array(length));
}

export function generateIV(): Uint8Array {
  return cryptoApi.getRandomValues(new Uint8Array(12));
}

export function bufferToBase64(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = '';
  // Avoid argument limits for large buffers.
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBuffer(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Derives a non-extractable AES-256-GCM key.
 * The derived key bytes are identical to the previous extractable-key format,
 * so existing ciphertext remains compatible.
 */
export async function deriveKey(
  password: string,
  salt: Uint8Array,
  iterations = 310000
): Promise<CryptoKey> {
  const passwordKey = await cryptoApi.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return cryptoApi.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt.slice().buffer as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    passwordKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptData<T>(
  data: T,
  key: CryptoKey
): Promise<EncryptedData> {
  const serialized = typeof data === 'string' ? data : JSON.stringify(data);
  if (serialized === undefined) {
    throw new Error('Data cannot be serialized for encryption');
  }

  const iv = generateIV();
  const ciphertext = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
    key,
    new TextEncoder().encode(serialized)
  );

  return {
    ciphertext: bufferToBase64(ciphertext),
    iv: bufferToBase64(iv),
  };
}

export async function decryptData<T = unknown>(
  encrypted: EncryptedData,
  key: CryptoKey
): Promise<T> {
  if (!encrypted || typeof encrypted.ciphertext !== 'string' || typeof encrypted.iv !== 'string') {
    throw new Error('Invalid encrypted data format');
  }

  const plaintext = await cryptoApi.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: base64ToBuffer(encrypted.iv).buffer as ArrayBuffer,
    },
    key,
    base64ToBuffer(encrypted.ciphertext).buffer as ArrayBuffer
  );

  const decoded = new TextDecoder().decode(plaintext);
  try {
    return JSON.parse(decoded) as T;
  } catch {
    return decoded as T;
  }
}

export async function encryptBuffer(
  buffer: ArrayBuffer,
  key: CryptoKey
): Promise<{ encryptedBuffer: ArrayBuffer; iv: string }> {
  const iv = generateIV();
  const encryptedBuffer = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
    key,
    buffer
  );
  return { encryptedBuffer, iv: bufferToBase64(iv) };
}

export async function decryptBuffer(
  encryptedBuffer: ArrayBuffer,
  ivBase64: string,
  key: CryptoKey
): Promise<ArrayBuffer> {
  return cryptoApi.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBuffer(ivBase64).buffer as ArrayBuffer },
    key,
    encryptedBuffer
  );
}
