/**
 * DocDrop Storage Service.
 *
 * Encrypted metadata remains in chrome.storage.local and encrypted binary
 * records remain in IndexedDB. Encryption/decryption is delegated to the
 * background vault controller; UI pages never receive a CryptoKey.
 */
import { deleteFile } from './indexeddb';
import { vaultEncryptData, vaultDecryptData, vaultStoreFile, vaultReadFile, } from './vault';
const ITEMS_STORAGE_KEY = 'docdrop_items';
export async function saveItem(item) {
    const items = await getRawItems();
    const encryptedItem = await vaultEncryptData(item);
    items[item.id] = encryptedItem;
    await new Promise((resolve, reject) => {
        chrome.storage.local.set({ [ITEMS_STORAGE_KEY]: items }, () => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
            }
            else {
                resolve();
            }
        });
    });
}
async function getRawItems() {
    return new Promise((resolve, reject) => {
        chrome.storage.local.get([ITEMS_STORAGE_KEY], (result) => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
            }
            else {
                resolve(result[ITEMS_STORAGE_KEY] || {});
            }
        });
    });
}
export async function decryptAllItems() {
    const encryptedItems = await getRawItems();
    const decrypted = [];
    for (const [id, encrypted] of Object.entries(encryptedItems)) {
        try {
            const item = await vaultDecryptData(encrypted);
            decrypted.push(item);
        }
        catch (error) {
            // Do not silently treat a locked vault as corrupt data.
            if (error instanceof Error && error.message.toLowerCase().includes('vault is locked')) {
                throw error;
            }
            console.error('[DocDrop] Failed to decrypt item', id, error);
        }
    }
    return decrypted.sort((a, b) => b.createdAt - a.createdAt);
}
export async function removeItem(id) {
    const items = await getRawItems();
    const encryptedEntry = items[id];
    if (!encryptedEntry)
        return;
    // Decryption through the background controller also proves the vault is
    // currently unlocked before metadata is removed.
    const item = await vaultDecryptData(encryptedEntry);
    const updatedItems = { ...items };
    delete updatedItems[id];
    await new Promise((resolve, reject) => {
        chrome.storage.local.set({ [ITEMS_STORAGE_KEY]: updatedItems }, () => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
            }
            else {
                resolve();
            }
        });
    });
    // Recovery/atomic deletion improvements are handled in the later storage
    // reliability step. Keep the correct fileId association here.
    if (item.fileId) {
        await deleteFile(item.fileId);
    }
}
export async function saveItemFile(fileId, buffer) {
    await vaultStoreFile(fileId, buffer);
}
export async function getItemFile(item) {
    if (!item.fileId)
        return null;
    const buffer = await vaultReadFile(item.fileId);
    return {
        buffer,
        mimeType: item.metadata?.fileType || 'application/octet-stream',
    };
}
