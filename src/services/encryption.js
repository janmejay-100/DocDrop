/**
 * DocDrop cryptography primitives.
 *
 * These functions are imported by the Manifest V3 background service worker.
 * UI pages must use the typed vault RPC client instead of importing these
 * primitives or handling CryptoKey instances.
 */
const cryptoApi = globalThis.crypto;
export function generateSalt(length = 32) {
    return cryptoApi.getRandomValues(new Uint8Array(length));
}
export function generateIV() {
    return cryptoApi.getRandomValues(new Uint8Array(12));
}
export function bufferToBase64(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    let binary = '';
    // Avoid argument limits for large buffers.
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
}
export function base64ToBuffer(base64) {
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
export async function deriveKey(password, salt, iterations = 310000) {
    const passwordKey = await cryptoApi.subtle.importKey('raw', new TextEncoder().encode(password), { name: 'PBKDF2' }, false, ['deriveKey']);
    return cryptoApi.subtle.deriveKey({
        name: 'PBKDF2',
        salt: salt.slice().buffer,
        iterations,
        hash: 'SHA-256',
    }, passwordKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function encryptData(data, key) {
    const serialized = typeof data === 'string' ? data : JSON.stringify(data);
    if (serialized === undefined) {
        throw new Error('Data cannot be serialized for encryption');
    }
    const iv = generateIV();
    const ciphertext = await cryptoApi.subtle.encrypt({ name: 'AES-GCM', iv: iv.buffer }, key, new TextEncoder().encode(serialized));
    return {
        ciphertext: bufferToBase64(ciphertext),
        iv: bufferToBase64(iv),
    };
}
export async function decryptData(encrypted, key) {
    if (!encrypted || typeof encrypted.ciphertext !== 'string' || typeof encrypted.iv !== 'string') {
        throw new Error('Invalid encrypted data format');
    }
    const plaintext = await cryptoApi.subtle.decrypt({
        name: 'AES-GCM',
        iv: base64ToBuffer(encrypted.iv).buffer,
    }, key, base64ToBuffer(encrypted.ciphertext).buffer);
    const decoded = new TextDecoder().decode(plaintext);
    try {
        return JSON.parse(decoded);
    }
    catch {
        return decoded;
    }
}
export async function encryptBuffer(buffer, key) {
    const iv = generateIV();
    const encryptedBuffer = await cryptoApi.subtle.encrypt({ name: 'AES-GCM', iv: iv.buffer }, key, buffer);
    return { encryptedBuffer, iv: bufferToBase64(iv) };
}
export async function decryptBuffer(encryptedBuffer, ivBase64, key) {
    return cryptoApi.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBuffer(ivBase64).buffer }, key, encryptedBuffer);
}
