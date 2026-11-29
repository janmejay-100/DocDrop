import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import {
  Shield,
  Lock,
  Search,
  FileText,
  ExternalLink,
  Plus,
    FileImage,
  Eye,
  X,
  File,
  Copy,
  Check,
} from 'lucide-react';
import {
  checkVaultInitialized,
  initializeVault,
  unlockVault,
  lockVault,
  isVaultUnlocked,
  recordActivity,
} from '@/services/vault';
import { decryptAllItems, DocDropItem, getItemFile } from '@/services/storage';
import '../styles/globals.css';

function PopupApp() {
  const [isInitialized, setIsInitialized] = useState<boolean | null>(null);
  const [isUnlocked, setIsUnlocked] = useState<boolean>(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<DocDropItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [previewItem, setPreviewItem] = useState<DocDropItem | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

const copyText = async (text: string, id: string) => {
  try {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    recordActivity();

    setTimeout(() => {
      setCopiedId((current) => current === id ? null : current);
    }, 2000);
  } catch (error) {
    console.error('[DocDrop Popup] Copy failed:', error);
    alert('Unable to copy. Please try again.');
  }
};

const getPersonalInfo = (item: DocDropItem) => {
  const information = item.metadata?.information;

  if (typeof information === 'string') {
    return information;
  }

  // Backward compatibility with previously saved Personal Info.
  return Object.entries(item.metadata || {})
    .filter(([key]) => !['fileName', 'fileSize', 'fileType', 'description'].includes(key))
    .map(([key, value]) => `${key}: ${String(value ?? '')}`)
    .join('\n');
};

const getPersonalInfoFields = (information: string) => {
  return information
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separator = line.indexOf(':');

      if (separator > 0) {
        return {
          label: line.slice(0, separator).trim(),
          value: line.slice(separator + 1).trim(),
        };
      }

      return {
        label: 'Information',
        value: line,
      };
    });
};

  useEffect(() => {
    // Register state notifications before requesting the initial status.
    const messageListener = (message: { type: string }) => {
      if (message.type === 'VAULT_LOCKED' || message.type === 'VAULT_SESSION_EXPIRED') {
        setIsUnlocked(false);
        setPassword('');
        setItems([]);
        setPreviewItem(null);
        setError('');
      } else if (message.type === 'VAULT_UNLOCKED') {
        setIsUnlocked(true);
        loadItems();
      }
    };
    chrome.runtime.onMessage.addListener(messageListener);

    Promise.all([checkVaultInitialized(), isVaultUnlocked()]).then(
      ([init, unlocked]) => {
        setIsInitialized(init);
        setIsUnlocked(unlocked);
        if (unlocked) loadItems();
        else setItems([]);
      }).catch((err) => {
        setError(err instanceof Error ? err.message : 'Unable to check vault status');
        setIsInitialized(false);
      });

    return () => chrome.runtime.onMessage.removeListener(messageListener);
  }, []);

  // Load short-lived local preview URLs for the latest files. URLs are revoked
  // whenever the list changes or the popup unmounts.
  useEffect(() => {
    let cancelled = false;
    const created: Record<string, string> = {};
    const loadPreviews = async () => {
      const fileItems = items.filter((item) => item.fileId).slice(0, 10);
      for (const item of fileItems) {
        try {
          const file = await getItemFile(item);
          if (!file || cancelled) continue;
          const blob = new Blob([file.buffer], { type: file.mimeType });
          created[item.id] = URL.createObjectURL(blob);
        } catch (error) {
          console.warn('[DocDrop Popup] Preview unavailable:', item.name, error);
        }
      }
      if (!cancelled) setPreviewUrls(created);
      else Object.values(created).forEach((url) => URL.revokeObjectURL(url));
    };
    setPreviewUrls({});
    void loadPreviews();
    return () => {
      cancelled = true;
      Object.values(created).forEach((url) => URL.revokeObjectURL(url));
    };
  }, [items]);

  const handleInit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    setLoading(true);
    setError('');
    try {
      await initializeVault(password);
      setIsInitialized(true);
      setIsUnlocked(true);
      loadItems();
    } catch (err: any) {
      setError(err.message || 'Initialization failed');
    } finally {
      setLoading(false);
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const success = await unlockVault(password);
      if (success) {
        setIsUnlocked(true);
        loadItems();
      } else {
        setError('Incorrect master password');
      }
    } catch (err: any) {
      setError(err.message || 'Unlock failed');
    } finally {
      setLoading(false);
    }
  };

  const handleLock = async () => {
    await lockVault();
    setIsUnlocked(false);
    setPassword('');
    setItems([]);
    setPreviewItem(null);
  };

  const loadItems = async () => {
    try {
      const decrypted = await decryptAllItems();
      setItems(decrypted);
    } catch (err) {
      console.error('[DocDrop Popup]', err);
    }
  };

  const openDashboard = () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/dashboard/index.html') });
  };

  if (isInitialized === null) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-gray-500">
        Loading...
      </div>
    );
  }

  // ── First-time setup ────────────────────────────────────────────────────────
  if (!isInitialized) {
    return (
      <div className="p-6 flex flex-col items-center justify-center h-full">
        <img src="/logo.svg" alt="DocDrop logo" className="w-14 h-14 rounded-2xl mb-4 shadow-sm" />
        <h1 className="text-xl font-bold mb-1">Welcome to DocDrop</h1>
        <p className="text-sm text-gray-500 text-center mb-6">
          Your secure local personal document vault.
        </p>

        <form onSubmit={handleInit} className="w-full space-y-4">
          <div>
            <label className="block text-xs font-semibold uppercase text-gray-600 mb-1">
              Master Password
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
              placeholder="Create strong password (8+ chars)"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase text-gray-600 mb-1">
              Confirm Password
            </label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full px-3 py-2 border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
              placeholder="Confirm password"
              required
            />
          </div>
          {error && <p className="text-red-500 text-xs">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="w-full bg-brand-600 text-white py-2 rounded-md font-medium text-sm hover:bg-brand-700 transition disabled:opacity-60"
          >
            {loading ? 'Setting up vault...' : 'Create Secure Vault'}
          </button>
        </form>
      </div>
    );
  }

  // ── Locked state ────────────────────────────────────────────────────────────
  if (!isUnlocked) {
    return (
      <div className="p-6 flex flex-col items-center justify-center h-full">
        <div className="bg-amber-100 p-3 rounded-full mb-4 text-amber-700">
          <Lock size={32} />
        </div>
        <h1 className="text-xl font-bold mb-1">Vault Locked</h1>
        <p className="text-sm text-gray-500 text-center mb-6">
          Enter your master password to unlock.
        </p>

        <form onSubmit={handleUnlock} className="w-full space-y-4">
          <div>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
              placeholder="Master password"
              required
            />
          </div>
          {error && <p className="text-red-500 text-xs">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="w-full bg-brand-600 text-white py-2 rounded-md font-medium text-sm hover:bg-brand-700 transition disabled:opacity-60"
          >
            {loading ? 'Unlocking...' : 'Unlock Vault'}
          </button>
        </form>
      </div>
    );
  }

  // ── Unlocked state ──────────────────────────────────────────────────────────
  const filteredItems = items.filter(
    (item) =>
      item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.category.toLowerCase().includes(searchQuery.toLowerCase())
  );

  // const toggleSidebar = () => {
  //   chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  //     if (tabs[0]?.id) {
  //       chrome.tabs.sendMessage(tabs[0].id, { type: 'TOGGLE_SIDEBAR' });
  //     }
  //   });
  // };

  return (
    <div className="flex flex-col h-full bg-gray-50">
      {/* Header */}
      <div className="bg-white border-b px-4 py-3 flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <img src="/logo.svg" alt="DocDrop logo" className="w-8 h-8 rounded-lg" />
          <span className="font-bold text-base tracking-tight">DocDrop</span>
        </div>
        <div className="flex items-center space-x-2">
          <button
            onClick={openDashboard}
            title="Open Full Dashboard"
            className="p-1.5 text-gray-600 hover:text-brand-600 hover:bg-gray-100 rounded-md transition"
          >
            <ExternalLink size={18} />
          </button>
          <button
            onClick={handleLock}
            title="Lock Vault"
            className="p-1.5 text-gray-600 hover:text-red-600 hover:bg-gray-100 rounded-md transition"
          >
            <Lock size={18} />
          </button>
        </div>
      </div>

      {/* Search & Content */}
      <div className="p-4 flex-1 flex flex-col overflow-hidden">
        <div className="relative mb-3">
          <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-gray-400">
            <Search size={16} />
          </span>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => { setSearchQuery(e.target.value); recordActivity(); }}
            placeholder="Search documents & info..."
            className="w-full pl-9 pr-3 py-2 bg-white border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>

        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold uppercase text-gray-500">Recently Added</span>
          <span className="text-xs text-brand-600 font-medium">{items.length} items</span>
        </div>

        <div className="flex-1 overflow-y-auto space-y-2 pr-1">
          {filteredItems.length === 0 ? (
            <div className="text-center py-8 text-gray-400 text-sm">
              No items found. Open dashboard to add documents.
            </div>
          ) : (
            filteredItems.slice(0, 10).map((item) => (
              <div
                key={item.id}
                className="group bg-white p-2.5 rounded-lg border border-gray-200 hover:border-brand-500 hover:shadow-sm transition flex items-center gap-3"
              >
                <button
                  type="button"
                  onClick={() => setPreviewItem(item)}
                  title={`Preview ${item.name}`}
                  className="w-14 h-14 shrink-0 rounded-md overflow-hidden bg-gray-100 border border-gray-200 flex items-center justify-center text-brand-700"
                >
                  {item.metadata?.fileType?.startsWith('image/') && previewUrls[item.id] ? (
                    <img src={previewUrls[item.id]} alt={item.name} className="w-full h-full object-cover" />
                  ) : item.metadata?.fileType === 'application/pdf' ? (
                    <div className="flex flex-col items-center gap-0.5"><FileText size={22} /><span className="text-[9px] font-bold">PDF</span></div>
                  ) : item.type === 'photo' ? <FileImage size={22} /> : <File size={22} />}
                </button>
                <button type="button" onClick={() => setPreviewItem(item)} className="min-w-0 flex-1 text-left">
                  <p className="text-sm font-semibold text-gray-900 truncate">{item.name}</p>
                  <p className="text-xs text-gray-500 capitalize truncate">{item.category} · {item.type}</p>
                  <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-brand-700"><Eye size={12}/> Preview</span>
                </button>
                <span className="shrink-0 text-[10px] bg-gray-100 text-gray-600 px-2 py-1 rounded capitalize">
                  {item.metadata?.fileType === 'application/pdf' ? 'PDF' : item.metadata?.fileType?.startsWith('image/') ? 'Photo' : item.type}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {previewItem && (
        <div className="fixed inset-0 z-50 bg-black/70 p-3 flex items-center justify-center" role="dialog" aria-modal="true" aria-label={`Preview ${previewItem.name}`}>
          <div className="w-full max-w-[340px] max-h-full bg-white rounded-xl shadow-2xl overflow-hidden flex flex-col">
            <div className="px-3 py-2.5 border-b flex items-center justify-between gap-2">
              <div className="min-w-0"><p className="text-sm font-semibold truncate text-gray-900">{previewItem.name}</p><p className="text-[11px] text-gray-500">
  {previewItem.type === 'info'
    ? 'Secure personal information'
    : 'Local preview · not uploaded'}
</p></div>
              <button type="button" onClick={() => setPreviewItem(null)} aria-label="Close preview" className="p-1.5 rounded-md hover:bg-gray-100 text-gray-600"><X size={18}/></button>
            </div>
            <div className="min-h-[180px] max-h-[390px] bg-gray-100 overflow-y-auto">
  {previewItem.type === 'info' ? (
    <div className="p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-800">
          Stored Personal Information
        </h3>

        <button
          type="button"
          onClick={() =>
            copyText(
              getPersonalInfo(previewItem),
              `${previewItem.id}_all`
            )
          }
          className="flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-800"
        >
          {copiedId === `${previewItem.id}_all` ? (
            <>
              <Check size={14} />
              Copied
            </>
          ) : (
            <>
              <Copy size={14} />
              Copy All
            </>
          )}
        </button>
      </div>

      {getPersonalInfoFields(getPersonalInfo(previewItem)).length > 0 ? (
        getPersonalInfoFields(getPersonalInfo(previewItem)).map((field, index) => {
          const fieldId = `${previewItem.id}_${index}`;

          return (
            <div
              key={fieldId}
              className="bg-white border rounded-lg p-3 space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-gray-500">
                  {field.label}
                </p>

                <button
                  type="button"
                  onClick={() => copyText(field.value, fieldId)}
                  className="flex items-center gap-1 text-xs text-brand-700 hover:text-brand-800"
                  title={`Copy ${field.label}`}
                >
                  {copiedId === fieldId ? (
                    <>
                      <Check size={13} />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy size={13} />
                      Copy
                    </>
                  )}
                </button>
              </div>

              <p className="text-sm text-gray-800 whitespace-pre-wrap break-words">
                {field.value || '—'}
              </p>
            </div>
          );
        })
      ) : (
        <p className="text-sm text-gray-500 text-center py-8">
          No personal information stored in this item.
        </p>
      )}
    </div>
  ) : previewUrls[previewItem.id] &&
    previewItem.metadata?.fileType?.startsWith('image/') ? (
    <div className="h-full flex items-center justify-center p-2">
      <img
        src={previewUrls[previewItem.id]}
        alt={previewItem.name}
        className="max-w-full max-h-[380px] object-contain"
      />
    </div>
  ) : previewUrls[previewItem.id] &&
    previewItem.metadata?.fileType === 'application/pdf' ? (
    <iframe
      title={`PDF preview: ${previewItem.name}`}
      src={previewUrls[previewItem.id]}
      className="w-full h-[380px] bg-white"
    />
  ) : (
    <div className="p-8 text-center text-gray-500">
      <FileText size={36} className="mx-auto mb-2" />
      <p className="text-sm">Preview is unavailable for this item.</p>
    </div>
  )}
</div>
            <div className="p-3 border-t flex justify-end"><button type="button" onClick={openDashboard} className="text-xs font-semibold text-brand-700 hover:underline">Open in dashboard</button></div>
          </div>
        </div>
      )}

      {/* Footer */}
      <div className="bg-white border-t px-4 py-2.5 flex items-center justify-between text-xs text-gray-500">
        <span>Vault Unlocked</span>
        <button
          onClick={openDashboard}
          className="text-brand-600 font-medium hover:underline flex items-center space-x-1"
        >
          <Plus size={14} />
          <span>Add Item</span>
        </button>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <PopupApp />
  </React.StrictMode>
);
