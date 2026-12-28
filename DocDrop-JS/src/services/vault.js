/**
 * DocDrop vault client.
 *
 * UI contexts never own or receive a CryptoKey. All cryptographic operations
 * are requested from the Manifest V3 background service worker.
 */
const CHANNEL = 'DOCDROP_VAULT';
const CHUNK_BYTES = 256 * 1024;
async function requestVault(type, payload = {}) {
    return new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ channel: CHANNEL, type, payload }, (response) => {
            const runtimeError = chrome.runtime.lastError;
            if (runtimeError) {
                reject(new Error(runtimeError.message));
                return;
            }
            if (!response?.ok) {
                reject(new Error(response?.error || 'Vault service did not return a valid response'));
                return;
            }
            resolve(response.data);
        });
    });
}
function bytesToBase64(bytes) {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
}
function base64ToBytes(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
}
export async function checkVaultInitialized() {
    const status = await requestVault('GET_STATUS');
    return status.initialized;
}
export async function isVaultUnlocked() {
    const status = await requestVault('GET_STATUS');
    return status.unlocked;
}
export async function initializeVault(password, securityQuestion, securityAnswer) {
    await requestVault('INITIALIZE', {
        password,
        securityQuestion,
        securityAnswer,
    });
}
export async function unlockVault(password) {
    return requestVault('UNLOCK', { password });
}
/**
 * Changes the master password and re-encrypts the vault. If a security
 * question is set, its answer is required so password recovery keeps
 * working with the new password. The vault stays unlocked afterwards.
 */
export async function changeVaultPassword(currentPassword, newPassword, securityAnswer) {
    await requestVault('CHANGE_PASSWORD', {
        currentPassword,
        newPassword,
        securityAnswer,
    });
}
/** Sets or replaces the single security question used for password recovery. */
export async function setSecurityQuestion(currentPassword, securityQuestion, securityAnswer) {
    return requestVault('SET_SECURITY_QUESTION', {
        currentPassword,
        securityQuestion,
        securityAnswer,
    });
}
/** The question to show on the forgot-password screen, or null if none is set. */
export async function getSecurityQuestion() {
    const meta = await getVaultMeta();
    return meta?.securityQuestion ?? null;
}
/**
 * Forgot-password recovery: answering the security question correctly sets a
 * new master password, re-encrypts the vault, and leaves it unlocked.
 */
export async function resetVaultPasswordWithSecurityAnswer(securityAnswer, newPassword) {
    return requestVault('RESET_PASSWORD_WITH_SECURITY_ANSWER', {
        securityAnswer,
        newPassword,
    });
}
export async function lockVault() {
    await requestVault('LOCK');
}
export async function getVaultMeta() {
    return requestVault('GET_META');
}
export async function updateVaultSettings(partial) {
    await requestVault('UPDATE_SETTINGS', { settings: partial });
}
/** Records user activity, which pushes the auto-lock deadline out. */
export function recordActivity() {
    void requestVault('RECORD_ACTIVITY').catch(() => undefined);
}
export async function vaultEncryptData(data) {
    return requestVault('ENCRYPT_DATA', { data });
}
export async function vaultDecryptData(encrypted) {
    return requestVault('DECRYPT_DATA', { encrypted });
}
/**
 * Encrypt a file in bounded chunks. The raw file is never persisted in
 * IndexedDB and the AES key never leaves the background service worker.
 */
export async function vaultStoreFile(fileId, buffer) {
    if (buffer.byteLength === 0)
        throw new Error('Cannot store an empty file');
    const transferId = crypto.randomUUID();
    await requestVault('FILE_ENCRYPT_START', {
        transferId,
        fileId,
        totalBytes: buffer.byteLength,
    });
    try {
        const bytes = new Uint8Array(buffer);
        let index = 0;
        for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
            const chunk = bytes.subarray(offset, Math.min(offset + CHUNK_BYTES, bytes.length));
            await requestVault('FILE_ENCRYPT_CHUNK', {
                transferId,
                index,
                chunk: bytesToBase64(chunk),
            });
            index += 1;
        }
        await requestVault('FILE_ENCRYPT_FINISH', { transferId });
    }
    catch (error) {
        await requestVault('FILE_ENCRYPT_ABORT', { transferId }).catch(() => undefined);
        throw error;
    }
}
/** Decrypt a stored file through the background worker in bounded chunks. */
export async function vaultReadFile(fileId) {
    const started = await requestVault('FILE_DECRYPT_START', { fileId });
    const chunks = [];
    try {
        const count = Math.ceil(started.totalBytes / CHUNK_BYTES);
        for (let index = 0; index < count; index += 1) {
            const encoded = await requestVault('FILE_DECRYPT_CHUNK', {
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
    }
    finally {
        chunks.forEach((chunk) => chunk.fill(0));
        await requestVault('FILE_DECRYPT_FINISH', {
            transferId: started.transferId,
        }).catch(() => undefined);
    }
}
