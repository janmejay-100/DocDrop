import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { Shield, Search, FileText, User, X, Copy, Check, ExternalLink } from 'lucide-react';
import { decryptAllItems, DocDropItem, getItemFile } from '@/services/storage';
import { isVaultUnlocked, unlockVault, recordActivity } from '@/services/vault';
import '../styles/globals.css';

function SidebarApp() {
  const [unlocked, setUnlocked] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [items, setItems] = useState<DocDropItem[]>([]);
  const [search, setSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [preparedFiles, setPreparedFiles] = useState<Map<string, File>>(new Map());
  const [preparingId, setPreparingId] = useState<string | null>(null);
  const [dragMessage, setDragMessage] = useState('');

  useEffect(() => {
    const messageListener = (message: { type: string }) => {
      if (message.type === 'VAULT_LOCKED' || message.type === 'VAULT_SESSION_EXPIRED') {
        setUnlocked(false);
        setItems([]);
        setPreparedFiles(new Map());
        setDragMessage('');
        setPassword('');
        setError('');
      } else if (message.type === 'VAULT_UNLOCKED') {
        setUnlocked(true);
        void loadItems();
      }
    };
    chrome.runtime.onMessage.addListener(messageListener);

    void isVaultUnlocked()
      .then((unlocked) => {
        setUnlocked(unlocked);
        if (unlocked) return loadItems();
        setItems([]);
      })
      .catch((error) => {
        console.error('[DocDrop Sidebar] Failed to check vault state', error);
        setUnlocked(false);
        setItems([]);
      });

    return () => chrome.runtime.onMessage.removeListener(messageListener);
  }, []);

  const loadItems = async () => {
    try {
      const decrypted = await decryptAllItems();
      setItems(decrypted);
    } catch (e) {
      console.error('[DocDrop Sidebar]', e);
    }
  };

  
const resolveTransferMime = (
  item: DocDropItem,
  fallback = 'application/octet-stream'
): string => {
  const declared = String(
    item.metadata?.fileType || ''
  ).toLowerCase().trim();

  // Normalize common PDF MIME types.
  if (
    [
      'application/pdf',
      'application/x-pdf',
      'application/acrobat',
      'applications/vnd.pdf',
      'text/pdf'
    ].includes(declared)
  ) {
    return 'application/pdf';
  }

  // Recognize image MIME types.
  if (declared.startsWith('image/')) {
    return declared;
  }

  const name = String(
    item.metadata?.fileName || item.name || ''
  ).toLowerCase().trim();

  // Detect PDF by extension.
  if (name.endsWith('.pdf')) {
    return 'application/pdf';
  }

  if (/\.(jpg|jpeg)$/.test(name)) return 'image/jpeg';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.gif')) return 'image/gif';
  if (name.endsWith('.webp')) return 'image/webp';
  if (name.endsWith('.bmp')) return 'image/bmp';

  // Use the MIME type returned by storage.
  const fallbackMime = fallback.toLowerCase().trim();

  if (
    [
      'application/pdf',
      'application/x-pdf'
    ].includes(fallbackMime)
  ) {
    return 'application/pdf';
  }

  if (fallbackMime.startsWith('image/')) {
    return fallbackMime;
  }

  return 'application/octet-stream';
};


  const isTransferableFile = (item: DocDropItem): boolean => {
  return Boolean(
    item.fileId &&
    (item.type === 'document' || item.type === 'photo')
  );
};

  
const prepareFileForDrag = async (item: DocDropItem) => {
  if (!isTransferableFile(item) || preparedFiles.has(item.id)) return;

  setPreparingId(item.id);
  setDragMessage('');

  try {
    const result = await getItemFile(item);

    if (!result?.buffer || result.buffer.byteLength === 0) {
      throw new Error('Could not retrieve the stored file.');
    }

    const bytes = new Uint8Array(result.buffer);

    // Detect actual PDF file signature.
    const signature = new TextDecoder().decode(
      bytes.subarray(0, 5)
    );

    let mime = resolveTransferMime(
      item,
      result.mimeType || 'application/octet-stream'
    );

    if (signature === '%PDF-') {
      mime = 'application/pdf';
    } else if (
      bytes[0] === 0xFF &&
      bytes[1] === 0xD8 &&
      bytes[2] === 0xFF
    ) {
      mime = 'image/jpeg';
    } else if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4E &&
      bytes[3] === 0x47
    ) {
      mime = 'image/png';
    }

    if (
      mime !== 'application/pdf' &&
      !mime.startsWith('image/')
    ) {
      throw new Error('Unsupported file format.');
    }

    let fileName = String(
      item.metadata?.fileName || item.name || 'document'
    );

    if (
      mime === 'application/pdf' &&
      !fileName.toLowerCase().endsWith('.pdf')
    ) {
      fileName += '.pdf';
    }

    const file = new File(
      [result.buffer],
      fileName,
      {
        type: mime,
        lastModified: Date.now()
      }
    );

    setPreparedFiles(current => {
      const next = new Map(current);
      next.set(item.id, file);
      return next;
    });

    setDragMessage(`${file.name} is ready to upload.`);

  } catch (error) {
    console.error('[DocDrop] File preparation failed:', error);

    setDragMessage(
      error instanceof Error
        ? error.message
        : 'File preparation failed.'
    );
  } finally {
    setPreparingId(null);
  }
};


  const handleFileDragStart = (event: React.DragEvent<HTMLDivElement>, item: DocDropItem) => {
    const file = preparedFiles.get(item.id);
    if (!file) {
      event.preventDefault();
      setDragMessage('Click Prepare to drag first, then drag the card to the website.');
      return;
    }
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.items.add(file);
    event.dataTransfer.setData('application/x-docdrop-file', JSON.stringify({ name: file.name, type: file.type }));
    event.dataTransfer.setData('text/plain', file.name);
    setDragMessage(`Dragging ${file.name}. Drop it on the website upload area.`);
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const ok = await unlockVault(password);
      if (ok) {
        setUnlocked(true);
        setError('');
        loadItems();
      } else {
        setError('Incorrect password');
      }
    } catch (err: any) {
      setError(err.message || 'Unlock failed');
    }
  };

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    recordActivity();
    setTimeout(() => setCopiedId(null), 2000);
  };

  const closeSidebar = () => {
    window.parent.postMessage({ type: 'DOCDROP_CLOSE_SIDEBAR' }, '*');
  };

  const filtered = items.filter(
    (i) =>
      i.name.toLowerCase().includes(search.toLowerCase()) ||
      i.category.toLowerCase().includes(search.toLowerCase())
  );

  if (!unlocked) {
    return (
      <div className="w-[350px] h-screen bg-white shadow-2xl flex flex-col p-6 border-l">
        <div className="flex justify-between items-center mb-6">
          <div className="flex items-center space-x-2">
            <div className="bg-brand-600 text-white p-1.5 rounded-md">
              <Shield size={18} />
            </div>
            <span className="font-bold">DocDrop Sidebar</span>
          </div>
          <button onClick={closeSidebar} className="text-gray-400 hover:text-gray-600">
            <X size={20} />
          </button>
        </div>

        <div className="my-auto">
          <h2 className="text-lg font-bold mb-1">Vault Locked</h2>
          <p className="text-xs text-gray-500 mb-4">Unlock to quickly insert info or access documents.</p>
          <form onSubmit={handleUnlock} className="space-y-3">
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Master password"
              className="w-full px-3 py-2 border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
              required
            />
            {error && <p className="text-red-500 text-xs">{error}</p>}
            <button
              type="submit"
              className="w-full bg-brand-600 text-white py-2 rounded-md text-sm font-medium hover:bg-brand-700"
            >
              Unlock
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="w-[350px] h-screen bg-white shadow-2xl flex flex-col border-l">
      {/* Header */}
      <div className="p-4 border-b flex items-center justify-between bg-gray-50">
        <div className="flex items-center space-x-2">
          <div className="bg-brand-600 text-white p-1.5 rounded-md">
            <Shield size={18} />
          </div>
          <span className="font-bold">DocDrop</span>
        </div>
        <div className="flex items-center space-x-2">
          <button
            onClick={() => chrome.tabs.create({ url: chrome.runtime.getURL('src/dashboard/index.html') })}
            className="text-gray-500 hover:text-brand-600"
            title="Open Dashboard"
          >
            <ExternalLink size={16} />
          </button>
          <button onClick={closeSidebar} className="text-gray-400 hover:text-gray-600">
            <X size={20} />
          </button>
        </div>
      </div>

      {/* Search */}
      <div className="p-4 border-b">
        <div className="relative">
          <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-gray-400">
            <Search size={14} />
          </span>
          <input
            type="text"
            value={search}
            onChange={(e) => { setSearch(e.target.value); recordActivity(); }}
            placeholder="Search vault items..."
            className="w-full pl-9 pr-3 py-1.5 bg-gray-50 border rounded-md text-xs focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>
      </div>

      {dragMessage && (
        <div className="border-b bg-brand-50 px-4 py-2 text-[11px] text-brand-800" role="status">
          {dragMessage}
        </div>
      )}

      {/* Items list */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {filtered.length === 0 ? (
          <p className="text-center text-gray-400 text-xs py-8">No matching items found</p>
        ) : (
          filtered.map((item) => (
          <div
  key={item.id}
  draggable={
    isTransferableFile(item) &&
    preparedFiles.has(item.id)
  }
  onDragStart={(event) =>
    handleFileDragStart(event, item)
  }
  onDragEnd={() => setDragMessage('')}
  title={
    preparedFiles.has(item.id)
      ? 'Drag this card to upload'
      : 'Prepare this file first'
  }
  className={`p-3 border rounded-lg bg-white hover:border-brand-500 transition shadow-sm ${
    preparedFiles.has(item.id)
      ? 'cursor-grab active:cursor-grabbing'
      : ''
  }`}
>
              <div className="flex items-center justify-between mb-1">
                <span className="font-medium text-sm text-gray-900">{item.name}</span>
                <span className="text-[10px] bg-gray-100 text-gray-600 px-2 py-0.5 rounded capitalize">
                  {item.category}
                </span>
              </div>
              {/* Show file indicator for documents/photos */}
              {(item.type === 'document' || item.type === 'photo') && (
                <div className="flex items-center space-x-1 mt-1 text-xs text-gray-500">
                  <FileText size={12} />
                  <span className="truncate">{item.metadata?.fileName || 'File'}</span>
                </div>
              )}
              {isTransferableFile(item) && (
                <div className="mt-2 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => void prepareFileForDrag(item)}
                    disabled={preparingId === item.id || preparedFiles.has(item.id)}
                    className="rounded-md border border-brand-200 px-2 py-1 text-[11px] font-medium text-brand-700 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {preparingId === item.id ? 'Preparing…' : preparedFiles.has(item.id) ? 'Ready to drag' : 'Prepare to drag'}
                  </button>
                 <div
  className={`select-none rounded-md px-2 py-1 text-[11px] ${
    preparedFiles.has(item.id)
      ? 'bg-brand-600 text-white'
      : 'bg-gray-100 text-gray-400'
  }`}
>
  Drag to upload <span aria-hidden="true">⠿</span>
</div>
                </div>
              )}
              {item.type === 'info' && item.metadata && (
                <div className="mt-2 space-y-1 text-xs">
                  {Object.entries(item.metadata).map(([k, v]) => (
                    <div
                      key={k}
                      className="flex justify-between items-center bg-gray-50 px-2 py-1 rounded"
                    >
                      <span className="text-gray-500 truncate max-w-[120px]">{k}:</span>
                      <div className="flex items-center space-x-1">
                        <span className="font-mono text-[11px] truncate max-w-[100px]">
                          {String(v)}
                        </span>
                        <button
                          onClick={() => handleCopy(String(v), item.id + k)}
                          className="text-gray-400 hover:text-brand-600"
                          title="Copy to clipboard"
                        >
                          {copiedId === item.id + k ? (
                            <Check size={12} className="text-green-600" />
                          ) : (
                            <Copy size={12} />
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {/* Show person icon for info */}
              {item.type === 'info' && (
                <div className="flex items-center space-x-1 mt-1 text-xs text-gray-400">
                  <User size={12} />
                  <span>Personal info</span>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('sidebar-root')!).render(
  <React.StrictMode>
    <SidebarApp />
  </React.StrictMode>
);
