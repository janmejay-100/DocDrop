# DocDrop – Step 1 implementation notes

## What changed

This update implements centralized vault session management for the existing Manifest V3 Chrome extension.

### Architecture

- `src/background/service-worker.ts` is now the only runtime context that owns the active AES-GCM `CryptoKey`.
- Popup, dashboard and sidebar call the background controller through the `DOCDROP_VAULT` message channel.
- UI contexts never receive or store a `CryptoKey`.
- The previous `docdrop_active_key` raw-key entry in `chrome.storage.session` is removed when the new worker starts and is never read.
- The non-extractable `CryptoKey` is stored as a structured-cloned CryptoKey record in a dedicated IndexedDB object store. The background service worker is the only application code that reads it.
- `chrome.storage.session` stores only a random session marker, never the raw key. The marker survives routine service-worker suspension but is cleared when the browser restarts, or the extension is reloaded/updated. If the marker is absent, the worker deletes the stored CryptoKey and fails closed.
- The worker sets both `chrome.storage.local` and `chrome.storage.session` access to `TRUSTED_CONTEXTS`, preventing content scripts from reading those storage areas.
- A routine service-worker restart restores the non-extractable key from IndexedDB when the session marker is still present. A browser restart or extension update requires the Master Password again.
- File bytes are transferred in bounded 256 KiB base64 chunks. The background worker encrypts/decrypts files and stores encrypted file records in IndexedDB. Plaintext file bytes are not written to IndexedDB by the new upload path.
- Existing vault metadata, PBKDF2 parameters, AES-GCM ciphertext format, document metadata keys and IndexedDB file record format are preserved.

### Files changed

- `public/manifest.json` (minimum Chrome version set to 102 for `storage.session`)
- `src/background/service-worker.ts`
- `src/services/encryption.ts`
- `src/services/vault.ts`
- `src/services/storage.ts`
- `src/dashboard/main.tsx`
- `src/popup/main.tsx`
- `src/sidebar/index.tsx`
- `package.json`
- `.gitignore`

## Compatibility

The PBKDF2 parameters and derived key material are unchanged. The new `CryptoKey` is non-extractable and stored via IndexedDB structured cloning. Extractability does not change the derived AES key bytes. IndexedDB schema version 2 adds a separate vault-session object store and preserves the existing `files` object store.

A local Web Crypto compatibility check encrypted data using the old extractable key and decrypted it using the new non-extractable key successfully.

The old raw session key is discarded. Existing encrypted documents remain in place and are decrypted from the master password-derived key after the user unlocks.

## Build and test

Run on Windows from the project directory:

```bash
npm ci
npm run typecheck
npm run build
```

Then load the generated `dist` directory through `chrome://extensions` with Developer mode enabled.

The source TypeScript check passed in the review environment. A Vite production build could not be completed in the Linux review container because the uploaded `node_modules` contained Windows Rollup native binaries but not the Linux optional binary. The clean archive intentionally excludes `node_modules` and `dist`; `npm ci` on the target Windows machine should install the correct platform-specific optional dependency.

## Manual verification checklist

1. Create a new vault.
2. Close and reopen the popup; verify status is read from the background controller.
3. Open dashboard and sidebar; verify both show the same lock state.
4. Save a small document and a 1–5 MB document.
5. Preview and download both files.
6. Lock from one extension interface; verify other interfaces clear their decrypted item lists.
7. Unlock from another interface; verify other interfaces refresh.
8. Open `chrome.storage.session` in extension DevTools and confirm `docdrop_active_key` is absent.
9. Stop/restart the service worker from `chrome://extensions`; verify the vault session is restored while the browser session marker remains present.
10. Restart Chrome; verify the session marker is cleared and the vault requires reauthentication.
11. Verify previously saved documents still decrypt.

## Deliberately not included in Step 1

- Automatic inactivity locking and `chrome.alarms` scheduling (Step 2).
- Cross-context activity aggregation and timeout enforcement (Step 2).
- Deletion recovery / atomic metadata and file deletion.
- Sidebar sensitive-field masking.
- Drag-and-drop and autofill.
- Manifest host-permission reduction.

Do not treat this step as a security certification. It establishes a better key-ownership boundary, but the complete application still needs the remaining security, storage and browser-integration work.
