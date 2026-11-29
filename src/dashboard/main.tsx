import React, { useEffect, useState, useCallback } from 'react';
import ReactDOM from 'react-dom/client';
import {
  Shield, Lock, Search, FileText, User, Image, Tag as TagIcon,
  Settings, Plus, Download, Trash2, Eye, EyeOff, Copy, Check,
  Folder, AlertCircle
} from 'lucide-react';
import {
  checkVaultInitialized,
  unlockVault,
  lockVault,
  getVaultMeta,
  updateVaultSettings,
  isVaultUnlocked,
  recordActivity,
} from '@/services/vault';
import { decryptAllItems, saveItem, removeItem, getItemFile, saveItemFile, DocDropItem } from '@/services/storage';
import '../styles/globals.css';

const DEFAULT_CATEGORIES = ['Identity', 'Finance', 'Personal', 'Education', 'Work', 'Photos', 'Other'];

// File size limit: 50 MB
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const ALLOWED_TYPES = [
  'application/pdf',
  'image/jpeg', 'image/png', 'image/gif', 'image/webp',
  'text/plain', 'text/csv',
  'application/json',
];

function DashboardApp() {
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [initChecked, setInitChecked] = useState(false);

  const [activeTab, setActiveTab] = useState<'overview' | 'documents' | 'personal' | 'photos' | 'categories' | 'settings'>('overview');
  const [items, setItems] = useState<DocDropItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [autoLockMinutes, setAutoLockMinutes] = useState(5);

  // Modal states
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addItemType, setAddItemType] = useState<'document' | 'info' | 'photo'>('document');
  const [newItemName, setNewItemName] = useState('');
  const [newItemCategory, setNewItemCategory] = useState('Identity');
  const [newItemTags, setNewItemTags] = useState('');
  const [newItemDescription, setNewItemDescription] = useState('');
  const [newItemFile, setNewItemFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');

  

  // Reveal sensitive info states
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Preview modal — tracks the object URL so we can revoke it on close/lock
  const [previewItem, setPreviewItem] = useState<{ item: DocDropItem; url: string } | null>(null);

  // ── Cleanup helper ───────────────────────────────────────────────────────────
  const closePreview = useCallback(() => {
    if (previewItem?.url) {
      URL.revokeObjectURL(previewItem.url);
    }
    setPreviewItem(null);
  }, [previewItem]);

  // ── On mount: check init and re-hydrate if already unlocked ─────────────────
  useEffect(() => {
    // Subscribe first so a worker restart cannot leave stale decrypted UI state.
    const messageListener = (message: { type: string }) => {
      if (
        message.type === 'VAULT_LOCKED' ||
        message.type === 'VAULT_SESSION_EXPIRED'
      ) {
        if (previewItem?.url) URL.revokeObjectURL(previewItem.url);
        setPreviewItem(null);
        setIsUnlocked(false);
        setPassword('');
        setItems([]);
        setError('');
        setRevealedIds({});
      } else if (message.type === 'VAULT_UNLOCKED') {
        setIsUnlocked(true);
        loadData();
        loadSettings();
      }
    };
    chrome.runtime.onMessage.addListener(messageListener);

    Promise.all([checkVaultInitialized(), isVaultUnlocked()])
      .then(([init, unlocked]) => {
        setInitChecked(true);
        if (!init) {
          setError('Vault not initialized. Please set up your password in the extension popup first.');
        } else if (unlocked) {
          setIsUnlocked(true);
          loadData();
          loadSettings();
        } else {
          setIsUnlocked(false);
          setItems([]);
        }
      })
      .catch((err) => {
        setInitChecked(true);
        setError(err instanceof Error ? err.message : 'Unable to check vault status');
      });

    return () => chrome.runtime.onMessage.removeListener(messageListener);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const loadSettings = async () => {
    const meta = await getVaultMeta();
    if (meta) setAutoLockMinutes(meta.settings.autoLockMinutes);
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const success = await unlockVault(password);
      if (success) {
        setIsUnlocked(true);
        loadData();
        loadSettings();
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
    closePreview();
    await lockVault();
    setIsUnlocked(false);
    setPassword('');
    setItems([]);
    setRevealedIds({});
  };

  const loadData = async () => {
    try {
      const decrypted = await decryptAllItems();
      setItems(decrypted);
    } catch (err) {
      console.error('[DocDrop Dashboard]', err);
    }
  };

  // ── File validation ──────────────────────────────────────────────────────────
  const handleFileChange = (file: File | null) => {
    setFileError('');
    if (!file) { setNewItemFile(null); return; }
    if (file.size > MAX_FILE_SIZE) {
      setFileError(`File too large. Maximum size is ${MAX_FILE_SIZE / 1024 / 1024} MB.`);
      setNewItemFile(null);
      return;
    }
    if (!ALLOWED_TYPES.includes(file.type)) {
      setFileError(`Unsupported file type: ${file.type || 'unknown'}. Allowed: PDF, images, text.`);
      setNewItemFile(null);
      return;
    }
    setNewItemFile(file);
  };

  // ── Add item ─────────────────────────────────────────────────────────────────
  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      let fileId: string | undefined;
      if ((addItemType === 'document' || addItemType === 'photo') && newItemFile) {
        fileId = 'file_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
        const buffer = await newItemFile.arrayBuffer();
        await saveItemFile(fileId, buffer);
      }

      const newItem: DocDropItem = {
        id: 'item_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        name: newItemName.trim(),
        type: addItemType,
        category: newItemCategory,
        tags: newItemTags.split(',').map((t) => t.trim()).filter(Boolean),
        metadata:
  addItemType === 'info'
    ? { information: newItemDescription.trim() }
    : {
        description: newItemDescription,
        fileName: newItemFile?.name,
        fileSize: newItemFile?.size,
        fileType: newItemFile?.type,
      },
        fileId,
        createdAt: Date.now(),
      };

      await saveItem(newItem);
      setIsAddModalOpen(false);
      resetAddForm();
      loadData();
    } catch (err: any) {
      alert('Failed to save item: ' + (err.message || err));
    }
  };

  const resetAddForm = () => {
    setNewItemName('');
    setNewItemDescription('');
    setNewItemFile(null);
    setNewItemTags('');
    setFileError('');
  };

  // ── Delete ───────────────────────────────────────────────────────────────────
  const handleDeleteItem = async (id: string) => {
    if (!confirm('Are you sure you want to permanently delete this item?')) return;
    try {
      await removeItem(id);
      loadData();
    } catch (err: any) {
      alert('Failed to delete item: ' + (err.message || err));
    }
  };

  // ── Preview ──────────────────────────────────────────────────────────────────
  const handlePreview = async (item: DocDropItem) => {
    if (!item.fileId) return;
    try {
      const result = await getItemFile(item);
      if (!result) { alert('File not found in storage'); return; }
      const blob = new Blob([result.buffer], { type: result.mimeType });
      const url = URL.createObjectURL(blob);
      // Revoke previous URL before opening new one
      if (previewItem?.url) URL.revokeObjectURL(previewItem.url);
      setPreviewItem({ item, url });
      recordActivity();
    } catch {
      alert('Failed to decrypt file. The vault key may have changed.');
    }
  };

  // ── Download ─────────────────────────────────────────────────────────────────
  const handleDownload = async (item: DocDropItem) => {
    if (!item.fileId) return;
    try {
      const result = await getItemFile(item);
      if (!result) { alert('File not found in storage'); return; }
      const blob = new Blob([result.buffer], { type: result.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = item.metadata?.fileName || item.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      // Small delay before revoking so the browser can initiate download
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      recordActivity();
    } catch {
      alert('Failed to decrypt and download file.');
    }
  };

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => ({ ...prev, [id]: !prev[id] }));
    recordActivity();
  };

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    recordActivity();
    setTimeout(() => setCopiedId(null), 2000);
  };

  // ── Locked / loading state ───────────────────────────────────────────────────
  if (!initChecked) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gray-100 text-gray-500">
        Loading...
      </div>
    );
  }

  if (!isUnlocked) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gray-100">
        <div className="bg-white p-8 rounded-xl shadow-lg w-full max-w-md border">
          <div className="flex justify-center mb-4">
            <div className="bg-brand-100 text-brand-700 p-3 rounded-full">
              <Shield size={36} />
            </div>
          </div>
          <h1 className="text-2xl font-bold text-center mb-1">DocDrop Dashboard</h1>
          <p className="text-sm text-gray-500 text-center mb-6">
            Unlock your vault to access all your documents and data.
          </p>

          {error && (
            <div className="flex items-start space-x-2 bg-red-50 border border-red-200 p-3 rounded-lg mb-4 text-sm text-red-700">
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleUnlock} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold uppercase text-gray-600 mb-1">
                Master Password
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-4 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                placeholder="Enter master password"
                required
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full bg-brand-600 text-white py-2.5 rounded-lg font-medium text-sm hover:bg-brand-700 transition disabled:opacity-60"
            >
              {loading ? 'Unlocking Vault...' : 'Unlock Vault'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ── Unlocked — filter items ──────────────────────────────────────────────────
  const filteredItems = items.filter((item) => {
    const matchesSearch =
      item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.tags.some((t: string) => t.toLowerCase().includes(searchQuery.toLowerCase()));
    const matchesCategory = selectedCategory === 'All' || item.category === selectedCategory;
    const matchesTab =
      activeTab === 'overview' ||
      (activeTab === 'documents' && item.type === 'document') ||
      (activeTab === 'personal' && item.type === 'info') ||
      (activeTab === 'photos' && item.type === 'photo');
    return matchesSearch && matchesCategory && matchesTab;
  });

  return (
    <div className="flex h-screen bg-gray-50 overflow-hidden">
      {/* Sidebar Navigation */}
      <div className="w-64 bg-white border-r flex flex-col justify-between">
        <div>
          <div className="p-5 border-b flex items-center space-x-3">
            <div className="bg-brand-600 text-white p-2 rounded-lg">
              <Shield size={22} />
            </div>
            <div>
              <h1 className="font-bold text-lg">DocDrop</h1>
              <p className="text-xs text-gray-500">Secure Vault</p>
            </div>
          </div>

          <nav className="p-4 space-y-1">
            {(
              [
                { id: 'overview', label: 'Overview', Icon: Folder },
                { id: 'documents', label: 'Documents', Icon: FileText },
                { id: 'personal', label: 'Personal Info', Icon: User },
                { id: 'photos', label: 'Photos', Icon: Image },
                { id: 'categories', label: 'Categories', Icon: TagIcon },
                { id: 'settings', label: 'Security Settings', Icon: Settings },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                onClick={() => setActiveTab(id)}
                className={`w-full flex items-center space-x-3 px-3 py-2.5 rounded-lg text-sm font-medium transition ${
                  activeTab === id
                    ? 'bg-brand-50 text-brand-700'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                <Icon size={18} />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="p-4 border-t">
          <button
            onClick={handleLock}
            className="w-full flex items-center justify-center space-x-2 px-4 py-2 bg-red-50 text-red-600 rounded-lg text-sm font-medium hover:bg-red-100 transition"
          >
            <Lock size={16} />
            <span>Lock Vault</span>
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Top Header */}
        <header className="bg-white border-b px-8 py-4 flex items-center justify-between">
          <div className="flex items-center space-x-4 flex-1 max-w-xl">
            <div className="relative w-full">
              <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-gray-400">
                <Search size={18} />
              </span>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); recordActivity(); }}
                placeholder="Search documents, identity, cards, tags..."
                className="w-full pl-10 pr-4 py-2 bg-gray-50 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
            </div>
          </div>

          <div className="flex items-center space-x-4">
            <button
              onClick={() => setIsAddModalOpen(true)}
              className="flex items-center space-x-2 bg-brand-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-brand-700 transition shadow-sm"
            >
              <Plus size={18} />
              <span>Add Item</span>
            </button>
          </div>
        </header>

        {/* Content View */}
        <main className="flex-1 overflow-y-auto p-8">
          {activeTab === 'settings' ? (
            <div className="max-w-2xl bg-white p-6 rounded-xl border shadow-sm">
              <h2 className="text-xl font-bold mb-4">Security &amp; Vault Settings</h2>
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-gray-700 mb-1">Auto-Lock Inactivity Timeout</h3>
                  <p className="text-xs text-gray-500 mb-2">Automatically lock vault when inactive.</p>
                  <select
                    className="border rounded-lg px-3 py-2 text-sm w-full max-w-xs"
                    value={autoLockMinutes}
                    onChange={async (e) => {
                      const minutes = parseInt(e.target.value);
                      setAutoLockMinutes(minutes);
                      await updateVaultSettings({ autoLockMinutes: minutes });
                    }}
                  >
                    <option value={1}>1 minute</option>
                    <option value={5}>5 minutes (Default)</option>
                    <option value={15}>15 minutes</option>
                    <option value={30}>30 minutes</option>
                    <option value={0}>Never (Not Recommended)</option>
                  </select>
                </div>
                <div className="pt-4 border-t">
                  <h3 className="text-sm font-semibold text-gray-700 mb-1">Local Encryption Status</h3>
                  <p className="text-xs text-gray-500 mb-2">
                    All data is encrypted locally using AES-256-GCM and PBKDF2-SHA256 (310,000 iterations).
                  </p>
                  <span className="inline-flex items-center space-x-1 bg-green-50 text-green-700 px-3 py-1 rounded-full text-xs font-medium">
                    <Shield size={14} />
                    <span>Secure &amp; Encrypted</span>
                  </span>
                </div>
              </div>
            </div>
          ) : activeTab === 'categories' ? (
            <div>
              <h2 className="text-xl font-bold mb-4">Categories &amp; Tags</h2>
              <div className="grid grid-cols-3 gap-4">
                {DEFAULT_CATEGORIES.map((cat) => (
                  <div
                    key={cat}
                    className="bg-white p-5 rounded-xl border shadow-sm flex items-center justify-between"
                  >
                    <div>
                      <h3 className="font-semibold">{cat}</h3>
                      <p className="text-xs text-gray-500">
                        {items.filter((i) => i.category === cat).length} items
                      </p>
                    </div>
                    <Folder className="text-brand-600" size={24} />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div>
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-2xl font-bold capitalize">{activeTab}</h2>
                  <p className="text-sm text-gray-500">Manage your encrypted {activeTab}</p>
                </div>

                {/* Category Filter */}
                <div className="flex items-center space-x-2">
                  <span className="text-xs font-medium text-gray-500">Category:</span>
                  <select
                    value={selectedCategory}
                    onChange={(e) => setSelectedCategory(e.target.value)}
                    className="border rounded-lg px-3 py-1.5 text-sm bg-white"
                  >
                    <option value="All">All Categories</option>
                    {DEFAULT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Items Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {filteredItems.length === 0 ? (
                  <div className="col-span-full text-center py-12 bg-white rounded-xl border border-dashed">
                    <FileText className="mx-auto text-gray-400 mb-2" size={36} />
                    <p className="text-gray-500 font-medium">No items found</p>
                    <p className="text-xs text-gray-400 mt-1">
                      Click &apos;Add Item&apos; to store documents or information securely.
                    </p>
                  </div>
                ) : (
                  filteredItems.map((item) => (
                    <div
                      key={item.id}
                      className="bg-white rounded-xl border p-5 shadow-sm hover:shadow-md transition flex flex-col justify-between"
                    >
                      <div>
                        <div className="flex items-start justify-between mb-3">
                          <div className="flex items-center space-x-3">
                            <div className="p-2.5 bg-brand-50 text-brand-600 rounded-lg">
                              {item.type === 'document' ? (
                                <FileText size={20} />
                              ) : item.type === 'photo' ? (
                                <Image size={20} />
                              ) : (
                                <User size={20} />
                              )}
                            </div>
                            <div>
                              <h3 className="font-semibold text-gray-900">{item.name}</h3>
                              <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded capitalize">
                                {item.category}
                              </span>
                            </div>
                          </div>
                          <button
                            onClick={() => handleDeleteItem(item.id)}
                            className="text-gray-400 hover:text-red-600 transition"
                            title="Delete item"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>

                        {/* Metadata / Fields */}
                        {item.type === 'info' ? (
  <div className="my-3 text-sm bg-gray-50 p-3 rounded-lg space-y-3">

    {(() => {
      // Support both new information and previously saved items.
      const infoText =
        typeof item.metadata?.information === 'string'
          ? item.metadata.information
          : Object.entries(item.metadata || {})
              .map(([key, value]) => `${key}: ${String(value)}`)
              .join('\n');

      return (
        <>
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase text-gray-600">
              Stored Information
            </span>

            <button
              onClick={() =>
                copyToClipboard(infoText, item.id + '_all')
              }
              className="flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700"
              title="Copy all information"
            >
              {copiedId === item.id + '_all' ? (
                <>
                  <Check size={14} className="text-green-600" />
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

          <div className="whitespace-pre-wrap break-words text-gray-700 text-sm">
            {revealedIds[item.id]
              ? infoText
              : '••••••••••••••••••••'}
          </div>

          <button
            onClick={() => toggleReveal(item.id)}
            className="flex items-center gap-1 text-xs text-gray-500 hover:text-brand-600"
          >
            {revealedIds[item.id] ? (
              <>
                <EyeOff size={14} />
                Hide Information
              </>
            ) : (
              <>
                <Eye size={14} />
                Reveal Information
              </>
            )}
          </button>
        </>
      );
    })()}

  </div>
) : (
                          <div className="my-3 text-xs text-gray-600 space-y-1">
                            <p className="truncate">
                              File: {item.metadata?.fileName || 'Unknown'}
                            </p>
                            <p>
                              Size: {Math.round((item.metadata?.fileSize || 0) / 1024)} KB
                            </p>
                            {item.metadata?.description && (
                              <p className="text-gray-500 italic mt-1">{item.metadata.description}</p>
                            )}
                          </div>
                        )}

                        {/* Tags */}
                        {item.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-3">
                            {item.tags.map((tag: string) => (
                              <span
                                key={tag}
                                className="text-xs bg-brand-50 text-brand-700 px-2 py-0.5 rounded-md"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* File actions: Preview + Download */}
                      {item.fileId && (
                        <div className="mt-4 pt-3 border-t flex justify-end space-x-2">
                          <button
                            onClick={() => handlePreview(item)}
                            className="flex items-center space-x-1 px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg text-xs font-medium transition"
                            title="Preview file"
                          >
                            <Eye size={14} />
                            <span>Preview</span>
                          </button>
                          <button
                            onClick={() => handleDownload(item)}
                            className="flex items-center space-x-1 px-3 py-1.5 bg-brand-50 hover:bg-brand-100 text-brand-700 rounded-lg text-xs font-medium transition"
                            title="Download decrypted file"
                          >
                            <Download size={14} />
                            <span>Download</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Add Item Modal */}
      {isAddModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-lg w-full p-6 border">
            <h2 className="text-xl font-bold mb-4">Add Secure Item</h2>

            <div className="flex space-x-2 mb-4">
              {(['document', 'info', 'photo'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setAddItemType(t)}
                  className={`flex-1 py-2 rounded-lg text-sm font-medium border ${
                    addItemType === t
                      ? 'bg-brand-600 text-white border-brand-600'
                      : 'bg-gray-50 text-gray-700'
                  }`}
                >
                  {t === 'document' ? 'Document / File' : t === 'info' ? 'Personal Info' : 'Photo'}
                </button>
              ))}
            </div>

            <form onSubmit={handleAddItem} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase text-gray-600 mb-1">
                  Item Name
                </label>
                <input
                  type="text"
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  placeholder="e.g. Passport Scan, Bank Details"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase text-gray-600 mb-1">
                  Category
                </label>
                <select
                  value={newItemCategory}
                  onChange={(e) => setNewItemCategory(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg text-sm bg-white"
                >
                  {DEFAULT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>

              {addItemType === 'info' ? (
  <div className="space-y-3 bg-gray-50 p-4 rounded-lg border">
    <h3 className="text-xs font-bold uppercase text-gray-600">
      Personal Information
    </h3>

    <label className="block text-xs font-semibold text-gray-600 mb-1">
      Information to Store
    </label>

    <textarea
      value={newItemDescription}
      onChange={(e) => setNewItemDescription(e.target.value)}
      className="w-full px-3 py-3 border rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
      placeholder={`Write any information you want to securely store...

You can write anything here.`}
      rows={8}
      required
    />

    <p className="text-xs text-gray-500">
      Your information is encrypted and stored securely in your vault.
    </p>
  </div>
) : (
                <div>
                  <label className="block text-xs font-semibold uppercase text-gray-600 mb-1">
                    Upload File (PDF, Image, TXT — max 50 MB)
                  </label>
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,.gif,.webp,.txt,.csv,.json"
                    onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                    className="w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-semibold file:bg-brand-50 file:text-brand-700 hover:file:bg-brand-100"
                    required
                  />
                  {fileError && (
                    <p className="text-red-500 text-xs mt-1">{fileError}</p>
                  )}
                  <div className="mt-2">
                    <label className="block text-xs font-semibold uppercase text-gray-600 mb-1">
                      Description
                    </label>
                    <textarea
                      value={newItemDescription}
                      onChange={(e) => setNewItemDescription(e.target.value)}
                      className="w-full px-3 py-2 border rounded-lg text-sm"
                      placeholder="Optional notes or description"
                      rows={2}
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold uppercase text-gray-600 mb-1">
                  Tags (comma separated)
                </label>
                <input
                  type="text"
                  value={newItemTags}
                  onChange={(e) => setNewItemTags(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg text-sm"
                  placeholder="e.g. urgent, 2026, taxes"
                />
              </div>

              <div className="flex justify-end space-x-3 pt-4 border-t">
                <button
                  type="button"
                  onClick={() => { setIsAddModalOpen(false); resetAddForm(); }}
                  className="px-4 py-2 border rounded-lg text-sm font-medium hover:bg-gray-100 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    addItemType !== 'info' && (!newItemFile || !!fileError)
                  }
                  className="px-4 py-2 bg-brand-600 text-white rounded-lg text-sm font-medium hover:bg-brand-700 transition disabled:opacity-60"
                >
                  Save Item
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Preview Modal */}
      {previewItem && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-6">
          <div className="bg-white rounded-xl shadow-2xl max-w-4xl w-full h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b flex items-center justify-between bg-gray-50">
              <h3 className="font-bold">{previewItem.item.name}</h3>
              <div className="flex items-center space-x-3">
                <button
                  onClick={() => handleDownload(previewItem.item)}
                  className="flex items-center space-x-1 px-3 py-1.5 bg-brand-50 hover:bg-brand-100 text-brand-700 rounded-lg text-xs font-medium transition"
                >
                  <Download size={14} />
                  <span>Download</span>
                </button>
                <button
                  onClick={closePreview}
                  className="text-gray-500 hover:text-gray-700 font-bold"
                >
                  ✕ Close
                </button>
              </div>
            </div>
            <div className="flex-1 bg-gray-900 flex items-center justify-center overflow-auto p-4">
              {previewItem.item.metadata?.fileType?.startsWith('image/') ? (
                <img
                  src={previewItem.url}
                  alt={previewItem.item.name}
                  className="max-h-full max-w-full object-contain"
                />
              ) : (
                <iframe
                  src={previewItem.url}
                  className="w-full h-full rounded-lg bg-white"
                  title="Preview"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <DashboardApp />
  </React.StrictMode>
);
