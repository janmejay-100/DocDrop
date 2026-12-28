import React, { useEffect, useState, useCallback } from 'react';
import ReactDOM from 'react-dom/client';
import { Shield, Lock, Search, FileText, User, Image, Tag as TagIcon, Settings, Plus, Download, Trash2, Eye, EyeOff, Copy, Check, Folder, AlertCircle } from 'lucide-react';
import { checkVaultInitialized, unlockVault, lockVault, getVaultMeta, updateVaultSettings, isVaultUnlocked, recordActivity, changeVaultPassword, setSecurityQuestion, getSecurityQuestion, resetVaultPasswordWithSecurityAnswer, } from '@/services/vault';
import { decryptAllItems, saveItem, removeItem, getItemFile, saveItemFile } from '@/services/storage';
import PasswordInput from '@/components/PasswordInput';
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
    const [activeTab, setActiveTab] = useState('overview');
    const [items, setItems] = useState([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedCategory, setSelectedCategory] = useState('All');
    const [autoLockMinutes, setAutoLockMinutes] = useState(5);
    // Forgot-password (locked screen) state
    const [showForgotPassword, setShowForgotPassword] = useState(false);
    const [forgotQuestion, setForgotQuestion] = useState(null);
    const [forgotAnswer, setForgotAnswer] = useState('');
    const [forgotNewPassword, setForgotNewPassword] = useState('');
    const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
    // Security Settings: change password + security question state
    const [existingSecurityQuestion, setExistingSecurityQuestion] = useState(null);
    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmNewPassword, setConfirmNewPassword] = useState('');
    const [changePasswordAnswer, setChangePasswordAnswer] = useState('');
    const [questionCurrentPassword, setQuestionCurrentPassword] = useState('');
    const [newSecurityQuestion, setNewSecurityQuestion] = useState('');
    const [newSecurityAnswer, setNewSecurityAnswer] = useState('');
    const [confirmSecurityAnswer, setConfirmSecurityAnswer] = useState('');
    const [settingsBusy, setSettingsBusy] = useState(false);
    const [settingsError, setSettingsError] = useState('');
    const [settingsMessage, setSettingsMessage] = useState('');
    // Modal states
    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [addItemType, setAddItemType] = useState('document');
    const [newItemName, setNewItemName] = useState('');
    const [newItemCategory, setNewItemCategory] = useState('Identity');
    const [newItemTags, setNewItemTags] = useState('');
    const [newItemDescription, setNewItemDescription] = useState('');
    const [newItemFile, setNewItemFile] = useState(null);
    const [fileError, setFileError] = useState('');
    // Reveal sensitive info states
    const [revealedIds, setRevealedIds] = useState({});
    const [copiedId, setCopiedId] = useState(null);
    // Preview modal — tracks the object URL so we can revoke it on close/lock
    const [previewItem, setPreviewItem] = useState(null);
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
        const messageListener = (message) => {
            if (message.type === 'VAULT_LOCKED' ||
                message.type === 'VAULT_SESSION_EXPIRED') {
                if (previewItem?.url)
                    URL.revokeObjectURL(previewItem.url);
                setPreviewItem(null);
                setIsUnlocked(false);
                setPassword('');
                setItems([]);
                setError('');
                setShowForgotPassword(false);
                setRevealedIds({});
            }
            else if (message.type === 'VAULT_UNLOCKED') {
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
            }
            else if (unlocked) {
                setIsUnlocked(true);
                loadData();
                loadSettings();
            }
            else {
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
        if (meta) {
            setAutoLockMinutes(meta.settings.autoLockMinutes);
            setExistingSecurityQuestion(meta.securityQuestion ?? null);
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
        if (forgotNewPassword.length < 8) {
            setError('New password must be at least 8 characters');
            return;
        }
        if (forgotNewPassword !== forgotConfirmPassword) {
            setError('New passwords do not match');
            return;
        }
        setLoading(true);
        setError('');
        try {
            await resetVaultPasswordWithSecurityAnswer(forgotAnswer, forgotNewPassword);
            setShowForgotPassword(false);
            setForgotAnswer('');
            setForgotNewPassword('');
            setForgotConfirmPassword('');
            setPassword('');
            setIsUnlocked(true);
            loadData();
            loadSettings();
        }
        catch (err) {
            setError(err.message || 'Password reset failed');
        }
        finally {
            setLoading(false);
        }
    };
    const handleChangePassword = async (e) => {
        e.preventDefault();
        setSettingsError('');
        setSettingsMessage('');
        if (newPassword.length < 8) {
            setSettingsError('New password must be at least 8 characters');
            return;
        }
        if (newPassword !== confirmNewPassword) {
            setSettingsError('New passwords do not match');
            return;
        }
        if (existingSecurityQuestion && !changePasswordAnswer.trim()) {
            setSettingsError('Please enter your security answer so password recovery keeps working');
            return;
        }
        setSettingsBusy(true);
        try {
            await changeVaultPassword(currentPassword, newPassword, existingSecurityQuestion ? changePasswordAnswer : undefined);
            setCurrentPassword('');
            setNewPassword('');
            setConfirmNewPassword('');
            setChangePasswordAnswer('');
            setSettingsMessage('Master password changed. Use the new password next time you unlock.');
            loadData();
        }
        catch (err) {
            setSettingsError(err.message || 'Password change failed');
        }
        finally {
            setSettingsBusy(false);
        }
    };
    const handleSetSecurityQuestion = async (e) => {
        e.preventDefault();
        setSettingsError('');
        setSettingsMessage('');
        if (!newSecurityQuestion.trim()) {
            setSettingsError('Please enter a security question');
            return;
        }
        if (newSecurityAnswer.trim().length < 3) {
            setSettingsError('Security answer must be at least 3 characters');
            return;
        }
        if (newSecurityAnswer.trim().toLowerCase() !== confirmSecurityAnswer.trim().toLowerCase()) {
            setSettingsError('Security answers do not match');
            return;
        }
        setSettingsBusy(true);
        try {
            const meta = await setSecurityQuestion(questionCurrentPassword, newSecurityQuestion, newSecurityAnswer);
            setExistingSecurityQuestion(meta?.securityQuestion ?? newSecurityQuestion.trim());
            setQuestionCurrentPassword('');
            setNewSecurityQuestion('');
            setNewSecurityAnswer('');
            setConfirmSecurityAnswer('');
            setSettingsMessage('Security question saved. You can now reset your master password with this answer if you forget it.');
        }
        catch (err) {
            setSettingsError(err.message || 'Unable to save security question');
        }
        finally {
            setSettingsBusy(false);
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
                loadData();
                loadSettings();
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
        }
        catch (err) {
            console.error('[DocDrop Dashboard]', err);
        }
    };
    // ── File validation ──────────────────────────────────────────────────────────
    const handleFileChange = (file) => {
        setFileError('');
        if (!file) {
            setNewItemFile(null);
            return;
        }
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
    const handleAddItem = async (e) => {
        e.preventDefault();
        try {
            let fileId;
            if ((addItemType === 'document' || addItemType === 'photo') && newItemFile) {
                fileId = 'file_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
                const buffer = await newItemFile.arrayBuffer();
                await saveItemFile(fileId, buffer);
            }
            const newItem = {
                id: 'item_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
                name: newItemName.trim(),
                type: addItemType,
                category: newItemCategory,
                tags: newItemTags.split(',').map((t) => t.trim()).filter(Boolean),
                metadata: addItemType === 'info'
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
        }
        catch (err) {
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
    const handleDeleteItem = async (id) => {
        if (!confirm('Are you sure you want to permanently delete this item?'))
            return;
        try {
            await removeItem(id);
            loadData();
        }
        catch (err) {
            alert('Failed to delete item: ' + (err.message || err));
        }
    };
    // ── Preview ──────────────────────────────────────────────────────────────────
    const handlePreview = async (item) => {
        if (!item.fileId)
            return;
        try {
            const result = await getItemFile(item);
            if (!result) {
                alert('File not found in storage');
                return;
            }
            const blob = new Blob([result.buffer], { type: result.mimeType });
            const url = URL.createObjectURL(blob);
            // Revoke previous URL before opening new one
            if (previewItem?.url)
                URL.revokeObjectURL(previewItem.url);
            setPreviewItem({ item, url });
            recordActivity();
        }
        catch {
            alert('Failed to decrypt file. The vault key may have changed.');
        }
    };
    // ── Download ─────────────────────────────────────────────────────────────────
    const handleDownload = async (item) => {
        if (!item.fileId)
            return;
        try {
            const result = await getItemFile(item);
            if (!result) {
                alert('File not found in storage');
                return;
            }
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
        }
        catch {
            alert('Failed to decrypt and download file.');
        }
    };
    const toggleReveal = (id) => {
        setRevealedIds((prev) => ({ ...prev, [id]: !prev[id] }));
        recordActivity();
    };
    const copyToClipboard = (text, id) => {
        navigator.clipboard.writeText(text);
        setCopiedId(id);
        recordActivity();
        setTimeout(() => setCopiedId(null), 2000);
    };
    // ── Locked / loading state ───────────────────────────────────────────────────
    if (!initChecked) {
        return (<div className="docdrop-auth flex items-center justify-center min-h-screen text-brand-800 font-medium">
        Loading...
      </div>);
    }
    if (!isUnlocked) {
        return (<div className="docdrop-auth flex items-center justify-center min-h-screen p-4">
        <div className="docdrop-card p-8 w-full max-w-md">
          <div className="flex justify-center mb-4">
            <div className="docdrop-shield-badge p-3.5 rounded-2xl">
              <Shield size={36}/>
            </div>
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight text-ink text-center mb-1">DocDrop Dashboard</h1>
          <p className="text-sm text-gray-500 text-center mb-6">
            Unlock your vault to access all your documents and data.
          </p>

          {error && (<div className="flex items-start space-x-2 bg-red-50 border border-red-200 p-3 rounded-lg mb-4 text-sm text-red-700">
              <AlertCircle size={16} className="mt-0.5 shrink-0"/>
              <span>{error}</span>
            </div>)}

          {showForgotPassword ? (forgotQuestion ? (<form onSubmit={handleForgotPassword} className="space-y-4">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                    {forgotQuestion}
                  </label>
                  <input type="text" value={forgotAnswer} onChange={(e) => setForgotAnswer(e.target.value)} className="docdrop-input w-full px-4 py-2.5 text-sm" placeholder="Your security answer" required/>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                    New Master Password
                  </label>
                  <PasswordInput value={forgotNewPassword} onChange={(e) => setForgotNewPassword(e.target.value)} className="docdrop-input w-full px-4 py-2.5 text-sm" placeholder="Create strong password (8+ chars)" required/>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                    Confirm New Password
                  </label>
                  <PasswordInput value={forgotConfirmPassword} onChange={(e) => setForgotConfirmPassword(e.target.value)} className="docdrop-input w-full px-4 py-2.5 text-sm" placeholder="Confirm new password" required/>
                </div>
                <p className="text-xs text-gray-500">
                  Your stored items will be re-encrypted with the new password,
                  so keep DocDrop open until it finishes.
                </p>
                <button type="submit" disabled={loading} className="docdrop-primary-btn w-full py-3 text-sm disabled:opacity-60">
                  {loading ? 'Resetting Password...' : 'Reset Password'}
                </button>
              </form>) : (<p className="text-sm text-gray-500 text-center">
                No security question has been set for this vault yet, so the
                password cannot be recovered this way. Unlock with your master
                password, then set a security question in Security Settings.
              </p>)) : (<form onSubmit={handleUnlock} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                  Master Password
                </label>
                <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} className="docdrop-input w-full px-4 py-2.5 text-sm" placeholder="Enter master password" required/>
              </div>
              <button type="submit" disabled={loading} className="docdrop-primary-btn w-full py-3 text-sm disabled:opacity-60">
                {loading ? 'Unlocking Vault...' : 'Unlock Vault'}
              </button>
            </form>)}
          <div className="text-center mt-4">
            <button type="button" onClick={() => {
                if (showForgotPassword) {
                    setShowForgotPassword(false);
                    setError('');
                }
                else {
                    void openForgotPassword();
                }
            }} className="text-sm text-brand-600 font-medium hover:underline">
              {showForgotPassword ? 'Back to unlock' : 'Forgot password?'}
            </button>
          </div>
        </div>
      </div>);
    }
    // ── Unlocked — filter items ──────────────────────────────────────────────────
    const filteredItems = items.filter((item) => {
        const matchesSearch = item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
            item.tags.some((t) => t.toLowerCase().includes(searchQuery.toLowerCase()));
        const matchesCategory = selectedCategory === 'All' || item.category === selectedCategory;
        const matchesTab = activeTab === 'overview' ||
            (activeTab === 'documents' && item.type === 'document') ||
            (activeTab === 'personal' && item.type === 'info') ||
            (activeTab === 'photos' && item.type === 'photo');
        return matchesSearch && matchesCategory && matchesTab;
    });
    return (<div className="flex h-screen docdrop-main-bg overflow-hidden">
      {/* Sidebar Navigation */}
      <div className="w-64 docdrop-sidebar flex flex-col justify-between">
        <div>
          <div className="p-5 border-b border-slate-200 flex items-center space-x-3">
            <div className="bg-emerald-600 text-white p-2.5 rounded-xl">
              <Shield size={22}/>
            </div>
            <div>
              <h1 className="font-extrabold text-lg tracking-tight text-slate-900">DocDrop</h1>
              <p className="text-xs text-slate-500">Secure Vault</p>
            </div>
          </div>

          <nav className="p-4 space-y-1">
            {[
            { id: 'overview', label: 'Overview', Icon: Folder },
            { id: 'documents', label: 'Documents', Icon: FileText },
            { id: 'personal', label: 'Personal Info', Icon: User },
            { id: 'photos', label: 'Photos', Icon: Image },
            { id: 'categories', label: 'Categories', Icon: TagIcon },
            { id: 'settings', label: 'Security Settings', Icon: Settings },
        ].map(({ id, label, Icon }) => (<button key={id} onClick={() => setActiveTab(id)} className={`w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl text-sm font-semibold transition ${activeTab === id
                ? 'docdrop-nav-active'
                : 'docdrop-nav-idle'}`}>
                <Icon size={18}/>
                <span>{label}</span>
              </button>))}
          </nav>
        </div>

        <div className="p-4 border-t border-slate-200">
          <button onClick={handleLock} className="w-full flex items-center justify-center space-x-2 px-4 py-2.5 bg-red-50 text-red-600 border border-red-100 rounded-xl text-sm font-semibold hover:bg-red-100 transition">
            <Lock size={16}/>
            <span>Lock Vault</span>
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Top Header */}
        <header className="docdrop-glass-header px-8 py-4 flex items-center justify-between">
          <div className="flex items-center space-x-4 flex-1 max-w-xl">
            <div className="relative w-full">
              <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-gray-400">
                <Search size={18}/>
              </span>
              <input type="text" value={searchQuery} onChange={(e) => { setSearchQuery(e.target.value); recordActivity(); }} placeholder="Search documents, identity, cards, tags..." className="docdrop-input w-full pl-10 pr-4 py-2.5 text-sm"/>
            </div>
          </div>

          <div className="flex items-center space-x-4">
            <button onClick={() => setIsAddModalOpen(true)} className="docdrop-primary-btn flex items-center space-x-2 px-4 py-2.5 text-sm">
              <Plus size={18}/>
              <span>Add Item</span>
            </button>
          </div>
        </header>

        {/* Content View */}
        <main className="flex-1 overflow-y-auto p-8">
          {activeTab === 'settings' ? (<div className="docdrop-card max-w-2xl p-6">
              <h2 className="text-2xl font-extrabold tracking-tight text-ink mb-4">Security &amp; Vault Settings</h2>
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-gray-700 mb-1">Auto-Lock Inactivity Timeout</h3>
                  <p className="text-xs text-gray-500 mb-2">Automatically lock vault when inactive.</p>
                  <select className="docdrop-input px-3.5 py-2.5 text-sm w-full max-w-xs" value={autoLockMinutes} onChange={async (e) => {
                const minutes = parseInt(e.target.value);
                setAutoLockMinutes(minutes);
                await updateVaultSettings({ autoLockMinutes: minutes });
            }}>
                    <option value={1}>1 minute</option>
                    <option value={5}>5 minutes (Default)</option>
                    <option value={15}>15 minutes</option>
                    <option value={30}>30 minutes</option>
                    <option value={0}>Never (Not Recommended)</option>
                  </select>
                </div>
                {settingsError && (<div className="flex items-start space-x-2 bg-red-50 border border-red-200 p-3 rounded-lg text-sm text-red-700">
                    <AlertCircle size={16} className="mt-0.5 shrink-0"/>
                    <span>{settingsError}</span>
                  </div>)}
                {settingsMessage && (<div className="bg-green-50 border border-green-200 p-3 rounded-lg text-sm text-green-700">
                    {settingsMessage}
                  </div>)}

                <div className="pt-4 border-t">
                  <h3 className="text-sm font-semibold text-gray-700 mb-1">Change Master Password</h3>
                  <p className="text-xs text-gray-500 mb-3">
                    Your stored items and files will be re-encrypted with the new
                    password. Keep DocDrop open until it finishes — large files
                    can take a while.
                  </p>
                  <form onSubmit={handleChangePassword} className="space-y-3 max-w-md">
                    <PasswordInput value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Current master password" required/>
                    <PasswordInput value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="New master password (8+ chars)" required/>
                    <PasswordInput value={confirmNewPassword} onChange={(e) => setConfirmNewPassword(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Confirm new password" required/>
                    {existingSecurityQuestion && (<>
                        <label className="block text-xs font-semibold text-gray-600">
                          {existingSecurityQuestion}
                        </label>
                        <input type="text" value={changePasswordAnswer} onChange={(e) => setChangePasswordAnswer(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Security answer (keeps password recovery working)" required/>
                      </>)}
                    <button type="submit" disabled={settingsBusy} className="docdrop-primary-btn px-4 py-2.5 text-sm disabled:opacity-60">
                      {settingsBusy ? 'Working...' : 'Change Password'}
                    </button>
                  </form>
                </div>

                <div className="pt-4 border-t">
                  <h3 className="text-sm font-semibold text-gray-700 mb-1">
                    {existingSecurityQuestion ? 'Security Question' : 'Set a Security Question'}
                  </h3>
                  {existingSecurityQuestion ? (<p className="text-xs text-gray-500 mb-3">
                      Current question: <span className="font-medium text-gray-700">{existingSecurityQuestion}</span>.
                      Use the form below to replace it. Anyone who knows the answer
                      can reset your master password, so choose an answer other
                      people cannot easily guess.
                    </p>) : (<p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3 mb-3">
                      No security question is set yet. Set one now so you can reset
                      your master password if you forget it. Without it, a forgotten
                      password cannot be recovered and your stored items cannot be
                      decrypted.
                    </p>)}
                  <form onSubmit={handleSetSecurityQuestion} className="space-y-3 max-w-md">
                    <PasswordInput value={questionCurrentPassword} onChange={(e) => setQuestionCurrentPassword(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Current master password" required/>
                    <input type="text" value={newSecurityQuestion} onChange={(e) => setNewSecurityQuestion(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="e.g. What was the name of your first school?" maxLength={200} required/>
                    <input type="text" value={newSecurityAnswer} onChange={(e) => setNewSecurityAnswer(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Answer only you would know" maxLength={200} required/>
                    <input type="text" value={confirmSecurityAnswer} onChange={(e) => setConfirmSecurityAnswer(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Confirm answer" maxLength={200} required/>
                    <p className="text-xs text-gray-500">
                      Capital letters and extra spaces do not matter when you
                      answer later.
                    </p>
                    <button type="submit" disabled={settingsBusy} className="docdrop-primary-btn px-4 py-2.5 text-sm disabled:opacity-60">
                      {settingsBusy ? 'Working...' : existingSecurityQuestion ? 'Update Security Question' : 'Save Security Question'}
                    </button>
                  </form>
                </div>

                <div className="pt-4 border-t">
                  <h3 className="text-sm font-semibold text-gray-700 mb-1">Local Encryption Status</h3>
                  <p className="text-xs text-gray-500 mb-2">
                    All data is encrypted locally using AES-256-GCM and PBKDF2-SHA256 (310,000 iterations).
                  </p>
                  <span className="inline-flex items-center space-x-1 bg-green-50 text-green-700 px-3 py-1 rounded-full text-xs font-medium">
                    <Shield size={14}/>
                    <span>Secure &amp; Encrypted</span>
                  </span>
                </div>
              </div>
            </div>) : activeTab === 'categories' ? (<div>
              <h2 className="text-2xl font-extrabold tracking-tight text-ink mb-4">Categories &amp; Tags</h2>
              <div className="grid grid-cols-3 gap-4">
                {DEFAULT_CATEGORIES.map((cat) => (<div key={cat} className="docdrop-card docdrop-card-hover p-5 flex items-center justify-between">
                    <div>
                      <h3 className="font-semibold">{cat}</h3>
                      <p className="text-xs text-gray-500">
                        {items.filter((i) => i.category === cat).length} items
                      </p>
                    </div>
                    <Folder className="text-brand-600" size={24}/>
                  </div>))}
              </div>
            </div>) : (<div>
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-3xl font-extrabold tracking-tight text-ink capitalize">{activeTab}</h2>
                  <p className="text-sm text-gray-500">Manage your encrypted {activeTab}</p>
                </div>

                {/* Category Filter */}
                <div className="flex items-center space-x-2">
                  <span className="text-xs font-medium text-gray-500">Category:</span>
                  <select value={selectedCategory} onChange={(e) => setSelectedCategory(e.target.value)} className="docdrop-input px-3 py-2 text-sm">
                    <option value="All">All Categories</option>
                    {DEFAULT_CATEGORIES.map((c) => (<option key={c} value={c}>{c}</option>))}
                  </select>
                </div>
              </div>

              {/* Items Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {filteredItems.length === 0 ? (<div className="docdrop-empty col-span-full text-center py-12 px-6">
                    <FileText className="mx-auto text-gray-400 mb-2" size={36}/>
                    <p className="text-gray-500 font-medium">No items found</p>
                    <p className="text-xs text-gray-400 mt-1">
                      Click &apos;Add Item&apos; to store documents or information securely.
                    </p>
                  </div>) : (filteredItems.map((item) => (<div key={item.id} className="docdrop-card docdrop-card-hover p-5 flex flex-col justify-between">
                      <div>
                        <div className="flex items-start justify-between mb-3">
                          <div className="flex items-center space-x-3">
                            <div className="docdrop-icon-tile p-2.5">
                              {item.type === 'document' ? (<FileText size={20}/>) : item.type === 'photo' ? (<Image size={20}/>) : (<User size={20}/>)}
                            </div>
                            <div>
                              <h3 className="font-semibold text-gray-900">{item.name}</h3>
                              <span className="docdrop-chip text-xs px-2.5 py-1 capitalize">
                                {item.category}
                              </span>
                            </div>
                          </div>
                          <button onClick={() => handleDeleteItem(item.id)} className="text-gray-400 hover:text-red-600 transition" title="Delete item">
                            <Trash2 size={16}/>
                          </button>
                        </div>

                        {/* Metadata / Fields */}
                        {item.type === 'info' ? (<div className="my-3 text-sm bg-slate-50 border border-slate-200 p-3.5 rounded-2xl space-y-3">

    {(() => {
                        // Support both new information and previously saved items.
                        const infoText = typeof item.metadata?.information === 'string'
                            ? item.metadata.information
                            : Object.entries(item.metadata || {})
                                .map(([key, value]) => `${key}: ${String(value)}`)
                                .join('\n');
                        return (<>
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase text-gray-600">
              Stored Information
            </span>

            <button onClick={() => copyToClipboard(infoText, item.id + '_all')} className="flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700" title="Copy all information">
              {copiedId === item.id + '_all' ? (<>
                  <Check size={14} className="text-green-600"/>
                  Copied
                </>) : (<>
                  <Copy size={14}/>
                  Copy All
                </>)}
            </button>
          </div>

          <div className="whitespace-pre-wrap break-words text-gray-700 text-sm">
            {revealedIds[item.id]
                                ? infoText
                                : '••••••••••••••••••••'}
          </div>

          <button onClick={() => toggleReveal(item.id)} className="flex items-center gap-1 text-xs text-gray-500 hover:text-brand-600">
            {revealedIds[item.id] ? (<>
                <EyeOff size={14}/>
                Hide Information
              </>) : (<>
                <Eye size={14}/>
                Reveal Information
              </>)}
          </button>
        </>);
                    })()}

  </div>) : (<div className="my-3 text-xs text-gray-600 space-y-1">
                            <p className="truncate">
                              File: {item.metadata?.fileName || 'Unknown'}
                            </p>
                            <p>
                              Size: {Math.round((item.metadata?.fileSize || 0) / 1024)} KB
                            </p>
                            {item.metadata?.description && (<p className="text-gray-500 italic mt-1">{item.metadata.description}</p>)}
                          </div>)}

                        {/* Tags */}
                        {item.tags.length > 0 && (<div className="flex flex-wrap gap-1 mt-3">
                            {item.tags.map((tag) => (<span key={tag} className="docdrop-tag text-xs px-2.5 py-1">
                                #{tag}
                              </span>))}
                          </div>)}
                      </div>

                      {/* File actions: Preview + Download */}
                      {item.fileId && (<div className="mt-4 pt-3 border-t flex justify-end space-x-2">
                          <button onClick={() => handlePreview(item)} className="docdrop-secondary-btn flex items-center space-x-1 px-3 py-1.5 text-xs" title="Preview file">
                            <Eye size={14}/>
                            <span>Preview</span>
                          </button>
                          <button onClick={() => handleDownload(item)} className="docdrop-primary-btn flex items-center space-x-1 px-3 py-1.5 text-xs" title="Download decrypted file">
                            <Download size={14}/>
                            <span>Download</span>
                          </button>
                        </div>)}
                    </div>)))}
              </div>
            </div>)}
        </main>
      </div>

      {/* Add Item Modal */}
      {isAddModalOpen && (<div className="docdrop-modal-backdrop fixed inset-0 flex items-center justify-center z-50 p-4">
          <div className="docdrop-card max-w-lg w-full p-6 max-h-[92vh] overflow-y-auto">
            <h2 className="text-2xl font-extrabold tracking-tight text-ink mb-4">Add Secure Item</h2>

            <div className="flex space-x-2 mb-4">
              {['document', 'info', 'photo'].map((t) => (<button key={t} type="button" onClick={() => setAddItemType(t)} className={`flex-1 py-2.5 rounded-xl text-sm font-semibold border transition ${addItemType === t
                    ? 'docdrop-primary-btn border-transparent'
                    : 'bg-white/80 text-slate-600 border-brand-100 hover:bg-brand-50'}`}>
                  {t === 'document' ? 'Document / File' : t === 'info' ? 'Personal Info' : 'Photo'}
                </button>))}
            </div>

            <form onSubmit={handleAddItem} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                  Item Name
                </label>
                <input type="text" value={newItemName} onChange={(e) => setNewItemName(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="e.g. Passport Scan, Bank Details" required/>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                  Category
                </label>
                <select value={newItemCategory} onChange={(e) => setNewItemCategory(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm">
                  {DEFAULT_CATEGORIES.map((c) => (<option key={c} value={c}>{c}</option>))}
                </select>
              </div>

              {addItemType === 'info' ? (<div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
    <h3 className="text-xs font-bold uppercase text-gray-600">
      Personal Information
    </h3>

    <label className="block text-xs font-semibold text-gray-600 mb-1">
      Information to Store
    </label>

    <textarea value={newItemDescription} onChange={(e) => setNewItemDescription(e.target.value)} className="docdrop-input w-full px-3.5 py-3 text-sm" placeholder={`Write any information you want to securely store...

You can write anything here.`} rows={8} required/>

    <p className="text-xs text-gray-500">
      Your information is encrypted and stored securely in your vault.
    </p>
  </div>) : (<div>
                  <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                    Upload File (PDF, Image, TXT — max 50 MB)
                  </label>
                  <input type="file" accept=".pdf,.jpg,.jpeg,.png,.gif,.webp,.txt,.csv,.json" onChange={(e) => handleFileChange(e.target.files?.[0] || null)} className="w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-sm file:font-semibold file:bg-brand-100 file:text-brand-700 hover:file:bg-brand-200" required/>
                  {fileError && (<p className="text-red-500 text-xs mt-1">{fileError}</p>)}
                  <div className="mt-2">
                    <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                      Description
                    </label>
                    <textarea value={newItemDescription} onChange={(e) => setNewItemDescription(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="Optional notes or description" rows={2}/>
                  </div>
                </div>)}

              <div>
                <label className="block text-xs font-bold uppercase tracking-[0.12em] text-slate-600 mb-1.5">
                  Tags (comma separated)
                </label>
                <input type="text" value={newItemTags} onChange={(e) => setNewItemTags(e.target.value)} className="docdrop-input w-full px-3.5 py-2.5 text-sm" placeholder="e.g. urgent, 2026, taxes"/>
              </div>

              <div className="flex justify-end space-x-3 pt-4 border-t">
                <button type="button" onClick={() => { setIsAddModalOpen(false); resetAddForm(); }} className="docdrop-secondary-btn px-4 py-2.5 text-sm">
                  Cancel
                </button>
                <button type="submit" disabled={addItemType !== 'info' && (!newItemFile || !!fileError)} className="docdrop-primary-btn px-4 py-2.5 text-sm disabled:opacity-60">
                  Save Item
                </button>
              </div>
            </form>
          </div>
        </div>)}

      {/* Preview Modal */}
      {previewItem && (<div className="docdrop-modal-backdrop fixed inset-0 flex items-center justify-center z-50 p-6">
          <div className="docdrop-card max-w-4xl w-full h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-white">
              <h3 className="font-bold">{previewItem.item.name}</h3>
              <div className="flex items-center space-x-3">
                <button onClick={() => handleDownload(previewItem.item)} className="docdrop-primary-btn flex items-center space-x-1 px-3 py-1.5 text-xs">
                  <Download size={14}/>
                  <span>Download</span>
                </button>
                <button onClick={closePreview} className="docdrop-secondary-btn px-3 py-1.5 text-xs">
                  ✕ Close
                </button>
              </div>
            </div>
            <div className="flex-1 bg-gray-900 flex items-center justify-center overflow-auto p-4">
              {previewItem.item.metadata?.fileType?.startsWith('image/') ? (<img src={previewItem.url} alt={previewItem.item.name} className="max-h-full max-w-full object-contain"/>) : (<iframe src={previewItem.url} className="w-full h-full rounded-lg bg-white" title="Preview"/>)}
            </div>
          </div>
        </div>)}
    </div>);
}
ReactDOM.createRoot(document.getElementById('root')).render(<React.StrictMode>
    <DashboardApp />
  </React.StrictMode>);
