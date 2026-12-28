/**
 * DocDrop Manifest V3 background service worker.
 *
 * The background worker is the only context that owns the live CryptoKey.
 * Extension pages call it through the DOCDROP_VAULT message protocol.
 * Raw keys are never written to chrome.storage.session or sent over messages.
 */
import { deriveKey, generateSalt, encryptData, decryptData, encryptBuffer, decryptBuffer, bufferToBase64, base64ToBuffer, } from '../services/encryption';
import { saveFile, getFile, deleteFile, saveSessionCryptoKey, getSessionCryptoKey, deleteSessionCryptoKey, } from '../services/indexeddb';
const VAULT_METADATA_KEY = 'docdrop_vault_meta';
const ITEMS_STORAGE_KEY = 'docdrop_items';
const LEGACY_SESSION_KEY = 'docdrop_active_key';
const SESSION_MARKER_KEY = 'docdrop_vault_session_marker';
const LAST_ACTIVITY_KEY = 'docdrop_vault_last_activity';
const AUTO_LOCK_ALARM = 'docdrop-auto-lock';
const VERIFICATION_TEXT = 'DOCDROP_VAULT_VALID_KEY_CHECK';
const DEFAULT_ITERATIONS = 310000;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const TRANSFER_CHUNK_BYTES = 256 * 1024;
let activeKey = null;
// While a password change/reset re-encrypts the vault, other encrypt/decrypt
// operations are refused so nothing is written under the old key halfway
// through and then overwritten by the commit.
let credentialChangeInProgress = false;
let lastActivityAt = Date.now();
let lastPersistedActivityAt = 0;
// Cached from vault settings; 0 means auto-lock is set to "Never".
let autoLockMinutes = 5;
const uploadTransfers = new Map();
const downloadTransfers = new Map();
let authenticationQueue = Promise.resolve();
function serializeAuthentication(operation) {
    const result = authenticationQueue.then(operation, operation);
    authenticationQueue = result.then(() => undefined, () => undefined);
    return result;
}
function storageGet(key) {
    return new Promise((resolve, reject) => {
        chrome.storage.local.get([key], (result) => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
                return;
            }
            resolve(result[key] ?? null);
        });
    });
}
function storageSet(key, value) {
    return new Promise((resolve, reject) => {
        chrome.storage.local.set({ [key]: value }, () => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
            }
            else {
                resolve();
            }
        });
    });
}
function storageSetMany(values) {
    return new Promise((resolve, reject) => {
        chrome.storage.local.set(values, () => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
            }
            else {
                resolve();
            }
        });
    });
}
async function getStoredMeta() {
    return storageGet(VAULT_METADATA_KEY);
}
async function saveStoredMeta(meta) {
    await storageSet(VAULT_METADATA_KEY, meta);
}
function publicMeta(meta) {
    if (!meta)
        return null;
    return {
        isInitialized: meta.isInitialized,
        version: meta.version,
        settings: { ...meta.settings },
        securityQuestion: meta.securityQuestion?.question,
    };
}
async function notifyAll(type) {
    try {
        await chrome.runtime.sendMessage({ type });
    }
    catch {
        // No extension page may currently be open.
    }
}
async function closeSidebarsInTabs() {
    try {
        const tabs = await chrome.tabs.query({});
        await Promise.all(tabs
            .filter((tab) => typeof tab.id === 'number')
            .map((tab) => chrome.tabs.sendMessage(tab.id, { type: 'CLOSE_SIDEBAR' }).catch(() => undefined)));
    }
    catch {
        // The tabs permission or an eligible tab may be unavailable.
    }
}
function clearTransferBuffers() {
    uploadTransfers.clear();
    downloadTransfers.clear();
}
function requireActiveKey() {
    if (credentialChangeInProgress) {
        throw new Error('A password change is in progress. Please wait a moment and try again.');
    }
    if (!activeKey) {
        throw new Error('Vault is locked. Unlock DocDrop and try again.');
    }
    return activeKey;
}
async function persistSessionKey(key) {
    await saveSessionCryptoKey(key);
    try {
        await chrome.storage.session.set({ [SESSION_MARKER_KEY]: crypto.randomUUID() });
    }
    catch (error) {
        await deleteSessionCryptoKey().catch(() => undefined);
        throw error;
    }
}
async function clearPersistedSession() {
    lastPersistedActivityAt = 0;
    try {
        await chrome.alarms.clear(AUTO_LOCK_ALARM);
    }
    catch {
        // Alarms may be unavailable; expiry is also checked on every request.
    }
    await chrome.storage.session.remove([
        SESSION_MARKER_KEY,
        LEGACY_SESSION_KEY,
        LAST_ACTIVITY_KEY,
    ]);
    await deleteSessionCryptoKey().catch(() => undefined);
}
function autoLockDeadline() {
    return autoLockMinutes > 0 ? lastActivityAt + autoLockMinutes * 60 * 1000 : null;
}
/**
 * Arms a Chrome alarm for the auto-lock deadline so the vault locks (and
 * sidebars close) even if no DocDrop page is open and this worker is asleep.
 * The alarm handler re-checks the deadline, because activity may have moved
 * it since the alarm was set.
 */
async function scheduleAutoLock() {
    const deadline = autoLockDeadline();
    try {
        if (!activeKey || deadline === null) {
            await chrome.alarms.clear(AUTO_LOCK_ALARM);
            return;
        }
        await chrome.alarms.create(AUTO_LOCK_ALARM, {
            when: Math.max(deadline, Date.now() + 1000),
        });
    }
    catch (error) {
        console.error('[DocDrop] Could not schedule auto-lock alarm.', error);
    }
}
/**
 * Records vault activity and pushes the auto-lock deadline out. The time is
 * persisted (throttled) in session storage so a service-worker restart does
 * not reset the inactivity clock.
 */
async function noteActivity(force = false) {
    lastActivityAt = Date.now();
    if (!force && lastActivityAt - lastPersistedActivityAt < 5000)
        return;
    lastPersistedActivityAt = lastActivityAt;
    try {
        await chrome.storage.session.set({ [LAST_ACTIVITY_KEY]: lastActivityAt });
    }
    catch {
        // In-memory activity and the alarm still apply for this worker's life.
    }
    await scheduleAutoLock();
}
async function lockVaultInternal() {
    activeKey = null;
    clearTransferBuffers();
    await clearPersistedSession();
    await notifyAll('VAULT_LOCKED');
    await closeSidebarsInTabs();
}
/** Locks the vault if the auto-lock inactivity deadline has passed. */
async function lockIfAutoLockExpired() {
    if (!activeKey || credentialChangeInProgress)
        return false;
    const deadline = autoLockDeadline();
    if (deadline === null || Date.now() < deadline)
        return false;
    await lockVaultInternal();
    return true;
}
/**
 * Rehydrate the non-extractable CryptoKey after a routine service-worker
 * suspension. chrome.storage.session contains only a random marker, so a
 * browser restart/extension reload invalidates the persisted IndexedDB key.
 */
async function restoreSessionKey() {
    try {
        const session = await chrome.storage.session.get([
            SESSION_MARKER_KEY,
            LAST_ACTIVITY_KEY,
        ]);
        const marker = session[SESSION_MARKER_KEY];
        if (typeof marker === 'string' && marker.length > 0) {
            const restoredKey = await getSessionCryptoKey();
            if (restoredKey) {
                // Verify the restored key still matches the vault. After a password
                // change the persisted session key could be the old one if the worker
                // stopped at the wrong moment; fail locked instead of "unlocked"
                // with a key that cannot decrypt anything.
                const meta = await getStoredMeta();
                let verified = false;
                if (meta?.isInitialized) {
                    try {
                        verified =
                            (await decryptData(meta.verifier, restoredKey)) ===
                                VERIFICATION_TEXT;
                    }
                    catch {
                        verified = false;
                    }
                }
                if (verified && meta) {
                    autoLockMinutes = meta.settings.autoLockMinutes;
                    // Use the persisted activity time, not now, so a worker restart
                    // does not restart the auto-lock inactivity clock.
                    const persistedActivity = session[LAST_ACTIVITY_KEY];
                    lastActivityAt =
                        typeof persistedActivity === 'number' ? persistedActivity : Date.now();
                    lastPersistedActivityAt = lastActivityAt;
                    activeKey = restoredKey;
                    if (await lockIfAutoLockExpired())
                        return;
                    await scheduleAutoLock();
                    return;
                }
            }
        }
        activeKey = null;
        await clearPersistedSession();
        await notifyAll('VAULT_SESSION_EXPIRED');
    }
    catch (error) {
        activeKey = null;
        await clearPersistedSession().catch(() => undefined);
        await notifyAll('VAULT_SESSION_EXPIRED');
        console.error('[DocDrop] Could not restore vault session; vault remains locked.', error);
    }
}
function isEncryptedData(value) {
    if (!value || typeof value !== 'object')
        return false;
    const candidate = value;
    return typeof candidate.ciphertext === 'string' && typeof candidate.iv === 'string';
}
function decodeBase64Chunk(value) {
    if (typeof value !== 'string' || value.length > 400000) {
        throw new Error('Invalid or oversized file chunk');
    }
    return base64ToBuffer(value);
}
function encodeBytes(bytes) {
    return bufferToBase64(bytes);
}
/** Case and extra spaces do not matter when answering the security question. */
function normalizeSecurityAnswer(answer) {
    return answer.trim().toLowerCase().replace(/\s+/g, ' ');
}
function validateSecurityQuestion(question) {
    if (typeof question !== 'string' || question.trim().length === 0) {
        throw new Error('Please enter a security question.');
    }
    if (question.trim().length > 200) {
        throw new Error('Security question must be 200 characters or less.');
    }
    return question.trim();
}
/** Returns the normalized answer, which is what the recovery key derives from. */
function validateSecurityAnswer(answer) {
    if (typeof answer !== 'string') {
        throw new Error('Please enter the answer to your security question.');
    }
    const normalized = normalizeSecurityAnswer(answer);
    if (normalized.length < 3) {
        throw new Error('Security answer must contain at least 3 characters.');
    }
    if (normalized.length > 200) {
        throw new Error('Security answer must be 200 characters or less.');
    }
    return normalized;
}
async function createSecurityQuestionRecord(question, normalizedAnswer, masterPassword) {
    const salt = generateSalt(32);
    const recoveryKey = await deriveKey(normalizedAnswer, salt, DEFAULT_ITERATIONS);
    return {
        question,
        salt: bufferToBase64(salt),
        iterations: DEFAULT_ITERATIONS,
        // Stored as an object so a numeric-looking password is not parsed back
        // as a number by decryptData's JSON handling.
        encryptedPassword: await encryptData({ password: masterPassword }, recoveryKey),
        failedAttempts: 0,
    };
}
/** Returns the recovered master password, or null if the answer is wrong. */
async function decryptRecoveredPassword(record, normalizedAnswer) {
    try {
        const recoveryKey = await deriveKey(normalizedAnswer, base64ToBuffer(record.salt), record.iterations);
        const recovered = await decryptData(record.encryptedPassword, recoveryKey);
        return typeof recovered?.password === 'string' ? recovered.password : null;
    }
    catch {
        return null;
    }
}
/** Returns the derived key if the password matches the vault, otherwise null. */
async function verifyMasterPassword(meta, password) {
    const key = await deriveKey(password, base64ToBuffer(meta.salt), meta.iterations);
    try {
        const result = await decryptData(meta.verifier, key);
        return result === VERIFICATION_TEXT ? key : null;
    }
    catch {
        return null;
    }
}
/**
 * Changes the master password by re-encrypting the whole vault.
 *
 * Items and files are encrypted with a key derived from the master password,
 * so changing the password means decrypting everything with the old key and
 * encrypting it again with the new one. To avoid a half-converted vault if
 * anything fails or the worker stops midway:
 *  - every item/file is decrypted and re-encrypted before anything is
 *    committed, and any failure aborts with the old password still in effect;
 *  - re-encrypted files are staged under new file IDs, leaving the original
 *    files untouched until the commit;
 *  - the new metadata and new items are written in a single storage write,
 *    which is the commit point; old files are deleted only after it.
 *
 * If a security question is set, `recoveryAnswer` (already normalized and
 * verified by the caller) is used to re-encrypt the new password for future
 * recovery. Without it the recovery record would point at the old password.
 */
async function changeVaultPassword(meta, oldPassword, newPassword, recoveryAnswer) {
    if (newPassword.length < 8) {
        throw new Error('Master password must contain at least 8 characters.');
    }
    if (newPassword === oldPassword) {
        throw new Error('New password must be different from the current password.');
    }
    credentialChangeInProgress = true;
    const stagedFileIds = [];
    try {
        const oldKey = await verifyMasterPassword(meta, oldPassword);
        if (!oldKey) {
            throw new Error('Current master password is incorrect.');
        }
        const newSalt = generateSalt(32);
        const newKey = await deriveKey(newPassword, newSalt, DEFAULT_ITERATIONS);
        const newVerifier = await encryptData(VERIFICATION_TEXT, newKey);
        const rawItems = (await storageGet(ITEMS_STORAGE_KEY)) ?? {};
        const newItems = {};
        const fileIdMap = new Map();
        try {
            for (const [id, encrypted] of Object.entries(rawItems)) {
                if (!isEncryptedData(encrypted)) {
                    throw new Error(`Stored item ${id} is damaged and cannot be re-encrypted.`);
                }
                const item = await decryptData(encrypted, oldKey);
                if (item && typeof item === 'object' && typeof item.fileId === 'string') {
                    const oldFileId = item.fileId;
                    let newFileId = fileIdMap.get(oldFileId);
                    if (!newFileId) {
                        const file = await getFile(oldFileId);
                        if (file) {
                            const plaintext = await decryptBuffer(file.encryptedData, file.iv, oldKey);
                            try {
                                const reEncrypted = await encryptBuffer(plaintext, newKey);
                                newFileId =
                                    'file_' + Date.now() + '_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
                                await saveFile(newFileId, reEncrypted.encryptedBuffer, reEncrypted.iv);
                                stagedFileIds.push(newFileId);
                            }
                            finally {
                                new Uint8Array(plaintext).fill(0);
                            }
                        }
                        else {
                            // The file is already missing; keep the item pointing at the
                            // same ID rather than blocking the password change forever.
                            newFileId = oldFileId;
                        }
                        fileIdMap.set(oldFileId, newFileId);
                    }
                    item.fileId = newFileId;
                }
                newItems[id] = await encryptData(item, newKey);
            }
        }
        catch (error) {
            // Nothing has been committed yet: remove the staged copies and leave
            // the vault exactly as it was, under the old password.
            await Promise.all(stagedFileIds.map((fileId) => deleteFile(fileId).catch(() => undefined)));
            const detail = error instanceof Error ? error.message : 'unknown error';
            throw new Error(`Password was not changed, so your vault is unchanged. ${detail}`);
        }
        const settings = { ...meta.settings, failedAttempts: 0 };
        delete settings.lockoutUntil;
        const newMeta = {
            ...meta,
            salt: bufferToBase64(newSalt),
            iterations: DEFAULT_ITERATIONS,
            verifier: newVerifier,
            settings,
            securityQuestion: meta.securityQuestion && recoveryAnswer
                ? await createSecurityQuestionRecord(meta.securityQuestion.question, recoveryAnswer, newPassword)
                : meta.securityQuestion,
        };
        try {
            // Commit point: metadata and items switch to the new password together.
            await storageSetMany({
                [VAULT_METADATA_KEY]: newMeta,
                [ITEMS_STORAGE_KEY]: newItems,
            });
        }
        catch (error) {
            await Promise.all(stagedFileIds.map((fileId) => deleteFile(fileId).catch(() => undefined)));
            throw error;
        }
        // The password has changed from here on; failures below must not be
        // reported as if it had not.
        activeKey = newKey;
        autoLockMinutes = meta.settings.autoLockMinutes;
        clearTransferBuffers();
        await persistSessionKey(newKey).catch((error) => {
            // Session restore verifies the key against the verifier, so a stale
            // persisted key simply leaves the vault locked after a restart.
            console.error('[DocDrop] Could not persist session key after password change.', error);
        });
        await noteActivity(true);
        await Promise.all([...fileIdMap.entries()]
            .filter(([oldFileId, newFileId]) => oldFileId !== newFileId)
            .map(([oldFileId]) => deleteFile(oldFileId).catch(() => undefined)));
        credentialChangeInProgress = false;
        await notifyAll('VAULT_UNLOCKED');
    }
    finally {
        credentialChangeInProgress = false;
    }
}
async function handleRequest(message) {
    const payload = message.payload ?? {};
    // If the auto-lock deadline passed while this worker was asleep (or the
    // alarm was delayed), lock before doing anything else. Activity after the
    // deadline does not revive an expired session.
    await lockIfAutoLockExpired();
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
                const question = validateSecurityQuestion(payload.securityQuestion);
                const normalizedAnswer = validateSecurityAnswer(payload.securityAnswer);
                if (await getStoredMeta()) {
                    throw new Error('A vault already exists. Initialization cannot overwrite it.');
                }
                const salt = generateSalt(32);
                const key = await deriveKey(password, salt, DEFAULT_ITERATIONS);
                const verifier = await encryptData(VERIFICATION_TEXT, key);
                const meta = {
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
                    securityQuestion: await createSecurityQuestionRecord(question, normalizedAnswer, password),
                };
                await saveStoredMeta(meta);
                await persistSessionKey(key);
                activeKey = key;
                autoLockMinutes = meta.settings.autoLockMinutes;
                await noteActivity(true);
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
                if (!meta?.isInitialized)
                    throw new Error('Vault not initialized');
                if (meta.settings.lockoutUntil && Date.now() < meta.settings.lockoutUntil) {
                    const seconds = Math.ceil((meta.settings.lockoutUntil - Date.now()) / 1000);
                    throw new Error(`Too many failed attempts. Try again in ${seconds}s.`);
                }
                const key = await deriveKey(password, base64ToBuffer(meta.salt), meta.iterations);
                let verified = false;
                try {
                    const result = await decryptData(meta.verifier, key);
                    verified = result === VERIFICATION_TEXT;
                }
                catch {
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
                autoLockMinutes = meta.settings.autoLockMinutes;
                await noteActivity(true);
                await notifyAll('VAULT_UNLOCKED');
                return true;
            });
        }
        case 'LOCK': {
            return serializeAuthentication(async () => {
                await lockVaultInternal();
                return true;
            });
        }
        case 'CHANGE_PASSWORD': {
            return serializeAuthentication(async () => {
                requireActiveKey();
                const currentPassword = payload.currentPassword;
                const newPassword = payload.newPassword;
                if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
                    throw new Error('Current and new master passwords are required.');
                }
                const meta = await getStoredMeta();
                if (!meta?.isInitialized)
                    throw new Error('Vault not initialized');
                // If a security question is set, its answer is needed to keep
                // forgot-password recovery working with the new password.
                let recoveryAnswer = null;
                if (meta.securityQuestion) {
                    recoveryAnswer = validateSecurityAnswer(payload.securityAnswer);
                    const recovered = await decryptRecoveredPassword(meta.securityQuestion, recoveryAnswer);
                    if (recovered !== currentPassword) {
                        throw new Error('Security answer is incorrect. It is needed to keep password recovery working after the change. If you have forgotten it, set a new security question first.');
                    }
                }
                await changeVaultPassword(meta, currentPassword, newPassword, recoveryAnswer);
                return true;
            });
        }
        case 'SET_SECURITY_QUESTION': {
            return serializeAuthentication(async () => {
                requireActiveKey();
                const currentPassword = payload.currentPassword;
                if (typeof currentPassword !== 'string') {
                    throw new Error('Your current master password is required.');
                }
                const question = validateSecurityQuestion(payload.securityQuestion);
                const normalizedAnswer = validateSecurityAnswer(payload.securityAnswer);
                const meta = await getStoredMeta();
                if (!meta?.isInitialized)
                    throw new Error('Vault not initialized');
                if (!(await verifyMasterPassword(meta, currentPassword))) {
                    throw new Error('Current master password is incorrect.');
                }
                meta.securityQuestion = await createSecurityQuestionRecord(question, normalizedAnswer, currentPassword);
                await saveStoredMeta(meta);
                await noteActivity(true);
                return publicMeta(meta);
            });
        }
        case 'RESET_PASSWORD_WITH_SECURITY_ANSWER': {
            return serializeAuthentication(async () => {
                const newPassword = payload.newPassword;
                if (typeof newPassword !== 'string') {
                    throw new Error('A new master password is required.');
                }
                const normalizedAnswer = validateSecurityAnswer(payload.securityAnswer);
                const meta = await getStoredMeta();
                if (!meta?.isInitialized)
                    throw new Error('Vault not initialized');
                if (!meta.securityQuestion) {
                    throw new Error('No security question has been set for this vault yet, so the password cannot be recovered this way. Unlock with your master password, then set a security question in Dashboard > Security Settings.');
                }
                const record = meta.securityQuestion;
                if (record.lockoutUntil && Date.now() < record.lockoutUntil) {
                    const seconds = Math.ceil((record.lockoutUntil - Date.now()) / 1000);
                    throw new Error(`Too many failed attempts. Try again in ${seconds}s.`);
                }
                const recoveredPassword = await decryptRecoveredPassword(record, normalizedAnswer);
                if (!recoveredPassword) {
                    record.failedAttempts = (record.failedAttempts || 0) + 1;
                    if (record.failedAttempts >= 5) {
                        record.lockoutUntil = Date.now() + 5 * 60 * 1000;
                        record.failedAttempts = 0;
                    }
                    await saveStoredMeta(meta);
                    throw new Error('Security answer is incorrect.');
                }
                // Re-encrypts the vault from the recovered password to the new one
                // and refreshes the recovery record for the new password.
                await changeVaultPassword(meta, recoveredPassword, newPassword, normalizedAnswer);
                return true;
            });
        }
        case 'RECORD_ACTIVITY': {
            if (activeKey)
                await noteActivity();
            return true;
        }
        case 'ENCRYPT_DATA': {
            const key = requireActiveKey();
            const encrypted = await encryptData(payload.data, key);
            if (activeKey !== key)
                throw new Error('Vault locked during operation');
            void noteActivity();
            return encrypted;
        }
        case 'DECRYPT_DATA': {
            const key = requireActiveKey();
            if (!isEncryptedData(payload.encrypted))
                throw new Error('Invalid encrypted record');
            const data = await decryptData(payload.encrypted, key);
            if (activeKey !== key)
                throw new Error('Vault locked during operation');
            void noteActivity();
            return data;
        }
        case 'UPDATE_SETTINGS': {
            requireActiveKey();
            const meta = await getStoredMeta();
            if (!meta)
                throw new Error('Vault not initialized');
            const settings = payload.settings;
            if (!settings || typeof settings !== 'object') {
                throw new Error('Invalid settings payload');
            }
            const next = settings;
            if ('autoLockMinutes' in next) {
                const minutes = next.autoLockMinutes;
                if (typeof minutes !== 'number' ||
                    !Number.isInteger(minutes) ||
                    ![0, 1, 5, 15, 30].includes(minutes)) {
                    throw new Error('Invalid auto-lock setting');
                }
                meta.settings.autoLockMinutes = minutes;
                autoLockMinutes = minutes;
            }
            await saveStoredMeta(meta);
            await noteActivity(true);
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
            if (typeof transferId !== 'string' ||
                typeof fileId !== 'string' ||
                typeof totalBytes !== 'number' ||
                !Number.isInteger(totalBytes) ||
                totalBytes <= 0 ||
                totalBytes > MAX_FILE_BYTES) {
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
            if (typeof transferId !== 'string')
                throw new Error('Invalid transfer ID');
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
                if (activeKey !== key)
                    throw new Error('Vault locked during file encryption');
                await saveFile(transfer.fileId, encrypted.encryptedBuffer, encrypted.iv);
                void noteActivity();
                return true;
            }
            finally {
                plaintext.fill(0);
                transfer.chunks.forEach((chunk) => chunk.fill(0));
                uploadTransfers.delete(transferId);
            }
        }
        case 'FILE_ENCRYPT_ABORT': {
            const transferId = payload.transferId;
            if (typeof transferId === 'string')
                uploadTransfers.delete(transferId);
            return true;
        }
        case 'FILE_DECRYPT_START': {
            const key = requireActiveKey();
            const fileId = payload.fileId;
            if (typeof fileId !== 'string')
                throw new Error('Invalid file ID');
            const file = await getFile(fileId);
            if (!file)
                throw new Error('File not found');
            const plaintext = await decryptBuffer(file.encryptedData, file.iv, key);
            if (activeKey !== key)
                throw new Error('Vault locked during file decryption');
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
            void noteActivity();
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
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.channel !== 'DOCDROP_VAULT')
        return false;
    const extensionPrefix = `chrome-extension://${chrome.runtime.id}/`;
    if (sender.id !== chrome.runtime.id ||
        typeof sender.url !== 'string' ||
        !sender.url.startsWith(extensionPrefix)) {
        sendResponse({ ok: false, error: 'Unauthorized vault message sender' });
        return false;
    }
    void sessionReady
        .then(() => handleRequest(message))
        .then((data) => sendResponse({ ok: true, data }))
        .catch((error) => {
        const messageText = error instanceof Error ? error.message : 'Vault operation failed';
        sendResponse({ ok: false, error: messageText });
    });
    return true;
});
// Auto-lock: the alarm wakes this worker at the inactivity deadline. If
// activity moved the deadline since the alarm was set, re-arm instead.
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== AUTO_LOCK_ALARM)
        return;
    void sessionReady.then(() => serializeAuthentication(async () => {
        if (await lockIfAutoLockExpired())
            return;
        await scheduleAutoLock();
    }));
});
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
