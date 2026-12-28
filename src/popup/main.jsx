import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { Lock, Search, FileText, ExternalLink, Plus, FileImage, Eye, X, File, Copy, Check, } from 'lucide-react';
import { checkVaultInitialized, initializeVault, unlockVault, lockVault, isVaultUnlocked, recordActivity, getVaultMeta, getSecurityQuestion, resetVaultPasswordWithSecurityAnswer, } from '@/services/vault';
import { decryptAllItems, getItemFile } from '@/services/storage';
import PasswordInput from '@/components/PasswordInput';
import '../styles/globals.css';
function PopupApp() {
    const [isInitialized, setIsInitialized] = useState(null);
    const [isUnlocked, setIsUnlocked] = useState(false);
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [securityQuestion, setSecurityQuestion] = useState('');
    const [securityAnswer, setSecurityAnswer] = useState('');
    const [confirmSecurityAnswer, setConfirmSecurityAnswer] = useState('');
    const [hasSecurityQuestion, setHasSecurityQuestion] = useState(null);
    const [showForgotPassword, setShowForgotPassword] = useState(false);
    const [forgotQuestion, setForgotQuestion] = useState(null);
    const [forgotAnswer, setForgotAnswer] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmNewPassword, setConfirmNewPassword] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [items, setItems] = useState([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [previewItem, setPreviewItem] = useState(null);
    const [previewUrls, setPreviewUrls] = useState({});
    const [copiedId, setCopiedId] = useState(null);
    const copyText = async (text, id) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedId(id);
            recordActivity();
            setTimeout(() => {
                setCopiedId((current) => current === id ? null : current);
            }, 2000);
        }
        catch (error) {
            console.error('[DocDrop Popup] Copy failed:', error);
            alert('Unable to copy. Please try again.');
        }
    };
    const getPersonalInfo = (item) => {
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
    const getPersonalInfoFields = (information) => {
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
    const checkSecurityQuestion = async () => {
        try {
            const meta = await getVaultMeta();
            setHasSecurityQuestion(Boolean(meta?.securityQuestion));
        }
        catch {
            setHasSecurityQuestion(null);
        }
    };
    useEffect(() => {
        // Register state notifications before requesting the initial status.
        const messageListener = (message) => {
            if (message.type === 'VAULT_LOCKED' || message.type === 'VAULT_SESSION_EXPIRED') {
                setIsUnlocked(false);
                setPassword('');
                setItems([]);
                setPreviewItem(null);
                setError('');
                setShowForgotPassword(false);
            }
            else if (message.type === 'VAULT_UNLOCKED') {
                setIsUnlocked(true);
                loadItems();
                void checkSecurityQuestion();
            }
        };
        chrome.runtime.onMessage.addListener(messageListener);
        Promise.all([checkVaultInitialized(), isVaultUnlocked()]).then(([init, unlocked]) => {
            setIsInitialized(init);
            setIsUnlocked(unlocked);
            if (init)
                void checkSecurityQuestion();
            if (unlocked)
                loadItems();
            else
                setItems([]);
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
        const created = {};
        const loadPreviews = async () => {
            const fileItems = items.filter((item) => item.fileId).slice(0, 10);
            for (const item of fileItems) {
                try {
                    const file = await getItemFile(item);
                    if (!file || cancelled)
                        continue;
                    const blob = new Blob([file.buffer], { type: file.mimeType });
                    created[item.id] = URL.createObjectURL(blob);
                }
                catch (error) {
                    console.warn('[DocDrop Popup] Preview unavailable:', item.name, error);
                }
            }
            if (!cancelled)
                setPreviewUrls(created);
            else
                Object.values(created).forEach((url) => URL.revokeObjectURL(url));
        };
        setPreviewUrls({});
        void loadPreviews();
        return () => {
            cancelled = true;
            Object.values(created).forEach((url) => URL.revokeObjectURL(url));
        };
    }, [items]);
    const handleInit = async (e) => {
        e.preventDefault();
        if (password !== confirmPassword) {
            setError('Passwords do not match');
            return;
        }
        if (password.length < 8) {
            setError('Password must be at least 8 characters');
            return;
        }
        if (!securityQuestion.trim()) {
            setError('Please enter a security question');
            return;
        }
        if (securityAnswer.trim().length < 3) {
            setError('Security answer must be at least 3 characters');
            return;
        }
        if (securityAnswer.trim().toLowerCase() !== confirmSecurityAnswer.trim().toLowerCase()) {
            setError('Security answers do not match');
            return;
        }
        setLoading(true);
        setError('');
        try {
            await initializeVault(password, securityQuestion, securityAnswer);
            setIsInitialized(true);
            setIsUnlocked(true);
            setHasSecurityQuestion(true);
            setSecurityAnswer('');
            setConfirmSecurityAnswer('');
            loadItems();
        }
        catch (err) {
            setError(err.message || 'Initialization failed');
        }
        finally {
            setLoading(false);
        }
    };
    const handleUnlock = async (e) => {
        e.preventDefault();
        setLoading(true);
        setError('');
        try {
            const success = await unlockVault(password);
            if (success) {
                setIsUnlocked(true);
                loadItems();
            }
            else {
                setError('Incorrect master password');
            }
        }
        catch (err) {
            setError(err.message || 'Unlock failed');
        }
        finally {
            setLoading(false);
        }
    };
    const openForgotPassword = async () => {
        setError('');
        setShowForgotPassword(true);
        try {
            setForgotQuestion(await getSecurityQuestion());
        }
        catch (err) {
            setError(err.message || 'Unable to load your security question');
        }
    };
    const handleForgotPassword = async (e) => {
        e.preventDefault();
        if (newPassword.length < 8) {
            setError('New password must be at least 8 characters');
            return;
        }
        if (newPassword !== confirmNewPassword) {
            setError('New passwords do not match');
            return;
        }
        setLoading(true);
        setError('');
        try {
            await resetVaultPasswordWithSecurityAnswer(forgotAnswer, newPassword);
            setShowForgotPassword(false);
            setForgotAnswer('');
            setNewPassword('');
            setConfirmNewPassword('');
            setPassword('');
            setIsUnlocked(true);
            setHasSecurityQuestion(true);
            loadItems();
        }
        catch (err) {
            setError(err.message || 'Password reset failed');
        }
        finally {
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
        }
        catch (err) {
            console.error('[DocDrop Popup]', err);
        }
    };
    const openDashboard = () => {
        chrome.tabs.create({ url: chrome.runtime.getURL('src/dashboard/index.html') });
    };
    if (isInitialized === null) {
        return (<div className="docdrop-auth flex items-center justify-center h-full text-sm font-medium text-brand-800">
        Loading...
      </div>);
    }
    // ── First-time setup ────────────────────────────────────────────────────────
    if (!isInitialized) {
        return (<div className="docdrop-auth p-6 flex flex-col items-center h-full overflow-y-auto">
        <img src="/logo.svg" alt="DocDrop logo" className="w-16 h-16 rounded-[1.35rem] mb-4 docdrop-logo-glow"/>
        <h1 className="text-2xl font-extrabold tracking-tight text-ink mb-1">Welcome to DocDrop</h1>
        <p className="text-sm text-gray-500 text-center mb-6">
          Your secure local personal document vault.
        </p>

        <form onSubmit={handleInit} className="w-full space-y-4">
          <div>
            <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
              Master Password
            </label>
            <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Create strong password (8+ chars)" required/>
          </div>
          <div>
            <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
              Confirm Password
            </label>
            <PasswordInput value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Confirm password" required/>
          </div>
          <div>
            <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
              Security Question
            </label>
            <input type="text" value={securityQuestion} onChange={(e) => setSecurityQuestion(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="e.g. What was the name of your first school?" maxLength={200} required/>
          </div>
          <div>
            <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
              Security Answer
            </label>
            <input type="text" value={securityAnswer} onChange={(e) => setSecurityAnswer(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Answer only you would know" maxLength={200} required/>
            <p className="text-[11px] text-gray-500 mt-1">
              You will need this answer if you forget your master password.
              Capital letters and extra spaces do not matter.
            </p>
          </div>
          <div>
            <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
              Confirm Security Answer
            </label>
            <input type="text" value={confirmSecurityAnswer} onChange={(e) => setConfirmSecurityAnswer(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Confirm answer" maxLength={200} required/>
          </div>
          {error && <p className="text-red-500 text-xs">{error}</p>}
          <button type="submit" disabled={loading} className="docdrop-primary-btn w-full py-2.5 text-sm disabled:opacity-60">
            {loading ? 'Setting up vault...' : 'Create Secure Vault'}
          </button>
        </form>
      </div>);
    }
    // ── Locked state ────────────────────────────────────────────────────────────
    if (!isUnlocked) {
        if (showForgotPassword) {
            return (<div className="docdrop-auth p-6 flex flex-col items-center h-full overflow-y-auto">
          <div className="docdrop-lock-badge p-3.5 rounded-2xl mb-4">
            <Lock size={32}/>
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-ink mb-1">Forgot Password</h1>
          {forgotQuestion ? (<>
              <p className="text-sm text-gray-500 text-center mb-6">
                Answer your security question to set a new master password.
                Your stored items will be re-encrypted with the new password,
                so keep DocDrop open until it finishes.
              </p>
              <form onSubmit={handleForgotPassword} className="w-full space-y-4">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                    {forgotQuestion}
                  </label>
                  <input type="text" value={forgotAnswer} onChange={(e) => setForgotAnswer(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Your security answer" required/>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                    New Master Password
                  </label>
                  <PasswordInput value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Create strong password (8+ chars)" required/>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                    Confirm New Password
                  </label>
                  <PasswordInput value={confirmNewPassword} onChange={(e) => setConfirmNewPassword(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Confirm new password" required/>
                </div>
                {error && <p className="text-red-500 text-xs">{error}</p>}
                <button type="submit" disabled={loading} className="docdrop-primary-btn w-full py-2.5 text-sm disabled:opacity-60">
                  {loading ? 'Resetting password...' : 'Reset Password'}
                </button>
              </form>
            </>) : (<p className="text-sm text-gray-500 text-center mb-6">
              No security question has been set for this vault yet, so the
              password cannot be recovered this way. Unlock with your master
              password, then set a security question in Dashboard &gt;
              Security Settings.
            </p>)}
          {error && !forgotQuestion && <p className="text-red-500 text-xs mb-4">{error}</p>}
          <button type="button" onClick={() => { setShowForgotPassword(false); setError(''); }} className="mt-4 text-sm text-brand-600 font-medium hover:underline">
            Back to unlock
          </button>
        </div>);
        }
        return (<div className="docdrop-auth p-6 flex flex-col items-center justify-center h-full">
        <div className="docdrop-lock-badge p-3.5 rounded-2xl mb-4">
          <Lock size={32}/>
        </div>
        <h1 className="text-2xl font-extrabold tracking-tight text-ink mb-1">Vault Locked</h1>
        <p className="text-sm text-gray-500 text-center mb-6">
          Enter your master password to unlock.
        </p>

        <form onSubmit={handleUnlock} className="w-full space-y-4">
          <div>
            <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Master password" required/>
          </div>
          {error && <p className="text-red-500 text-xs">{error}</p>}
          <button type="submit" disabled={loading} className="docdrop-primary-btn w-full py-2.5 text-sm disabled:opacity-60">
            {loading ? 'Unlocking...' : 'Unlock Vault'}
          </button>
        </form>
        <button type="button" onClick={openForgotPassword} className="mt-4 text-sm text-brand-600 font-medium hover:underline">
          Forgot password?
        </button>
      </div>);
    }
    // ── Unlocked state ──────────────────────────────────────────────────────────
    const filteredItems = items.filter((item) => item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.category.toLowerCase().includes(searchQuery.toLowerCase()));
    // const toggleSidebar = () => {
    //   chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    //     if (tabs[0]?.id) {
    //       chrome.tabs.sendMessage(tabs[0].id, { type: 'TOGGLE_SIDEBAR' });
    //     }
    //   });
    // };
    return (<div className="flex flex-col h-full docdrop-main-bg">
      {/* Header */}
      <div className="docdrop-header-dark px-4 py-3 flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <img src="/logo.svg" alt="DocDrop logo" className="w-9 h-9 rounded-xl docdrop-logo-glow"/>
          <span className="font-extrabold text-base tracking-tight text-slate-900">DocDrop</span>
        </div>
        <div className="flex items-center space-x-2">
          <button onClick={openDashboard} title="Open Full Dashboard" className="docdrop-icon-btn p-2">
            <ExternalLink size={18}/>
          </button>
          <button onClick={handleLock} title="Lock Vault" className="docdrop-icon-btn docdrop-icon-btn-danger p-2">
            <Lock size={18}/>
          </button>
        </div>
      </div>

      {hasSecurityQuestion === false && (<div className="mx-4 mt-3 bg-amber-50/95 border border-amber-200 rounded-2xl p-3 text-xs text-amber-800 shadow-sm">
          <p className="mb-1">
            No security question is set yet. Set one so you can reset your
            master password if you forget it.
          </p>
          <button type="button" onClick={openDashboard} className="font-semibold text-brand-700 hover:underline">
            Open Dashboard &gt; Security Settings
          </button>
        </div>)}

      {/* Search & Content */}
      <div className="p-4 flex-1 flex flex-col overflow-hidden">
        <div className="relative mb-3">
          <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-gray-400">
            <Search size={16}/>
          </span>
          <input type="text" value={searchQuery} onChange={(e) => { setSearchQuery(e.target.value); recordActivity(); }} placeholder="Search documents & info..." className="docdrop-input w-full pl-9 pr-3 py-2.5 text-sm"/>
        </div>

        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-bold uppercase tracking-[0.14em] text-slate-500">Recently Added</span>
          <span className="docdrop-chip px-2.5 py-1 text-[11px]">{items.length} items</span>
        </div>

        <div className="flex-1 overflow-y-auto space-y-2 pr-1">
          {filteredItems.length === 0 ? (<div className="docdrop-empty text-center py-8 px-4 text-slate-500 text-sm">
              No items found. Open dashboard to add documents.
            </div>) : (filteredItems.slice(0, 10).map((item) => (<div key={item.id} className="group docdrop-card docdrop-card-hover p-2.5 flex items-center gap-3">
                <button type="button" onClick={() => setPreviewItem(item)} title={`Preview ${item.name}`} className="w-14 h-14 shrink-0 rounded-xl overflow-hidden bg-slate-50 border border-slate-200 flex items-center justify-center text-brand-700 shadow-inner">
                  {item.metadata?.fileType?.startsWith('image/') && previewUrls[item.id] ? (<img src={previewUrls[item.id]} alt={item.name} className="w-full h-full object-cover"/>) : item.metadata?.fileType === 'application/pdf' ? (<div className="flex flex-col items-center gap-0.5"><FileText size={22}/><span className="text-[9px] font-bold">PDF</span></div>) : item.type === 'photo' ? <FileImage size={22}/> : <File size={22}/>}
                </button>
                <button type="button" onClick={() => setPreviewItem(item)} className="min-w-0 flex-1 text-left">
                  <p className="text-sm font-semibold text-gray-900 truncate">{item.name}</p>
                  <p className="text-xs text-gray-500 capitalize truncate">{item.category} · {item.type}</p>
                  <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-brand-700"><Eye size={12}/> Preview</span>
                </button>
                <span className="docdrop-chip shrink-0 text-[10px] px-2 py-1 capitalize">
                  {item.metadata?.fileType === 'application/pdf' ? 'PDF' : item.metadata?.fileType?.startsWith('image/') ? 'Photo' : item.type}
                </span>
              </div>)))}
        </div>
      </div>

      {previewItem && (<div className="docdrop-modal-backdrop fixed inset-0 z-50 p-3 flex items-center justify-center" role="dialog" aria-modal="true" aria-label={`Preview ${previewItem.name}`}>
          <div className="docdrop-card w-full max-w-[340px] max-h-full overflow-hidden flex flex-col">
            <div className="px-3 py-2.5 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
              <div className="min-w-0"><p className="text-sm font-semibold truncate text-gray-900">{previewItem.name}</p><p className="text-[11px] text-gray-500">
  {previewItem.type === 'info'
                ? 'Secure personal information'
                : 'Local preview · not uploaded'}
        </p></div>
              <button type="button" onClick={() => setPreviewItem(null)} aria-label="Close preview" className="p-1.5 rounded-md hover:bg-gray-100 text-gray-600"><X size={18}/></button>
            </div>
            <div className="min-h-[180px] max-h-[390px] bg-slate-50 overflow-y-auto">
  {previewItem.type === 'info' ? (<div className="p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-800">
          Stored Personal Information
        </h3>

        <button type="button" onClick={() => copyText(getPersonalInfo(previewItem), `${previewItem.id}_all`)} className="flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-800">
          {copiedId === `${previewItem.id}_all` ? (<>
              <Check size={14}/>
              Copied
            </>) : (<>
              <Copy size={14}/>
              Copy All
            </>)}
        </button>
      </div>

      {getPersonalInfoFields(getPersonalInfo(previewItem)).length > 0 ? (getPersonalInfoFields(getPersonalInfo(previewItem)).map((field, index) => {
                    const fieldId = `${previewItem.id}_${index}`;
                    return (<div key={fieldId} className="docdrop-card p-3 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-gray-500">
                  {field.label}
                </p>

                <button type="button" onClick={() => copyText(field.value, fieldId)} className="flex items-center gap-1 text-xs text-brand-700 hover:text-brand-800" title={`Copy ${field.label}`}>
                  {copiedId === fieldId ? (<>
                      <Check size={13}/>
                      Copied
                    </>) : (<>
                      <Copy size={13}/>
                      Copy
                    </>)}
                </button>
              </div>

              <p className="text-sm text-gray-800 whitespace-pre-wrap break-words">
                {field.value || '—'}
              </p>
            </div>);
                })) : (<p className="text-sm text-gray-500 text-center py-8">
          No personal information stored in this item.
        </p>)}
    </div>) : previewUrls[previewItem.id] &&
                previewItem.metadata?.fileType?.startsWith('image/') ? (<div className="h-full flex items-center justify-center p-2">
      <img src={previewUrls[previewItem.id]} alt={previewItem.name} className="max-w-full max-h-[380px] object-contain"/>
    </div>) : previewUrls[previewItem.id] &&
                previewItem.metadata?.fileType === 'application/pdf' ? (<iframe title={`PDF preview: ${previewItem.name}`} src={previewUrls[previewItem.id]} className="w-full h-[380px] bg-white"/>) : (<div className="p-8 text-center text-gray-500">
      <FileText size={36} className="mx-auto mb-2"/>
      <p className="text-sm">Preview is unavailable for this item.</p>
    </div>)}
        </div>
            <div className="p-3 border-t border-slate-200 bg-white flex justify-end"><button type="button" onClick={openDashboard} className="text-xs font-semibold text-brand-700 hover:underline">Open in dashboard</button></div>
          </div>
        </div>)}

      {/* Footer */}
      <div className="bg-white border-t border-slate-200 px-4 py-2.5 flex items-center justify-between text-xs text-slate-500">
        <span>Vault Unlocked</span>
        <button onClick={openDashboard} className="docdrop-chip px-2.5 py-1 hover:bg-brand-100 flex items-center space-x-1">
          <Plus size={14}/>
          <span>Add Item</span>
        </button>
      </div>
    </div>);
}
ReactDOM.createRoot(document.getElementById('root')).render(<React.StrictMode>
    <PopupApp />
  </React.StrictMode>);
