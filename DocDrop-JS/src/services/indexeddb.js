/**
 * DocDrop IndexedDB service.
 * Stores encrypted document blobs and a non-extractable CryptoKey session
 * object. The key record is only used by the background service worker.
 */
const DB_NAME = 'DocDropDB';
const DB_VERSION = 2;
const FILE_STORE = 'files';
const SESSION_STORE = 'vaultSession';
const ACTIVE_KEY_ID = 'activeVaultKey';
let db = null;
export async function openDB() {
    if (db)
        return db;
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const database = request.result;
            if (!database.objectStoreNames.contains(FILE_STORE)) {
                database.createObjectStore(FILE_STORE, { keyPath: 'id' });
            }
            if (!database.objectStoreNames.contains(SESSION_STORE)) {
                database.createObjectStore(SESSION_STORE, { keyPath: 'id' });
            }
        };
        request.onsuccess = () => {
            db = request.result;
            db.onversionchange = () => {
                db?.close();
                db = null;
            };
            resolve(db);
        };
        request.onerror = () => reject(request.error || new Error('Unable to open DocDrop database'));
        request.onblocked = () => reject(new Error('DocDrop database upgrade is blocked by another open tab'));
    });
}
export async function saveFile(id, encryptedData, iv) {
    const database = await openDB();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(FILE_STORE, 'readwrite');
        transaction.objectStore(FILE_STORE).put({ id, encryptedData, iv });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error || new Error('Unable to save encrypted file'));
        transaction.onabort = () => reject(transaction.error || new Error('Encrypted file save was aborted'));
    });
}
export async function getFile(id) {
    const database = await openDB();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(FILE_STORE, 'readonly');
        const request = transaction.objectStore(FILE_STORE).get(id);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error('Unable to read encrypted file'));
    });
}
export async function deleteFile(id) {
    const database = await openDB();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(FILE_STORE, 'readwrite');
        transaction.objectStore(FILE_STORE).delete(id);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error || new Error('Unable to delete encrypted file'));
        transaction.onabort = () => reject(transaction.error || new Error('Encrypted file deletion was aborted'));
    });
}
/**
 * Store a non-extractable CryptoKey using IndexedDB structured cloning.
 * Never call this from UI pages; the background controller is the owner.
 */
export async function saveSessionCryptoKey(key) {
    if (key.extractable)
        throw new Error('Refusing to persist an extractable vault key');
    const database = await openDB();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(SESSION_STORE, 'readwrite');
        transaction.objectStore(SESSION_STORE).put({ id: ACTIVE_KEY_ID, key });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error || new Error('Unable to persist vault session key'));
        transaction.onabort = () => reject(transaction.error || new Error('Vault session key save was aborted'));
    });
}
export async function getSessionCryptoKey() {
    const database = await openDB();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(SESSION_STORE, 'readonly');
        const request = transaction.objectStore(SESSION_STORE).get(ACTIVE_KEY_ID);
        request.onsuccess = () => {
            const key = request.result?.key;
            if (key &&
                key.extractable === false &&
                key.algorithm?.name === 'AES-GCM' &&
                key.usages.includes('encrypt') &&
                key.usages.includes('decrypt')) {
                resolve(key);
            }
            else {
                resolve(null);
            }
        };
        request.onerror = () => reject(request.error || new Error('Unable to read vault session key'));
    });
}
export async function deleteSessionCryptoKey() {
    const database = await openDB();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(SESSION_STORE, 'readwrite');
        transaction.objectStore(SESSION_STORE).delete(ACTIVE_KEY_ID);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error || new Error('Unable to clear vault session key'));
        transaction.onabort = () => reject(transaction.error || new Error('Vault session key deletion was aborted'));
    });
}
