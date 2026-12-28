/**
 * DocDrop content integration
 * No floating bubble. Sidebar is opened through the extension popup.
 * Supports PDF and image drag-and-drop on compatible websites.
 */
const HOST_ID = 'docdrop-sidebar-host';
const HIGHLIGHT_CLASS = 'docdrop-upload-highlight';
const DROPZONE_SELECTORS = [
    '[data-testid*="upload" i]',
    '[data-testid*="drop" i]',
    '[class*="dropzone" i]',
    '[class*="drop-zone" i]',
    '[class*="upload-area" i]',
    '[class*="uploadzone" i]',
    '[class*="file-upload" i]',
    '[aria-label*="upload" i]',
    '[aria-label*="drop" i]',
    '[role="button"][aria-label*="upload" i]'
].join(',');
if (!document.getElementById(HOST_ID) && document.body) {
    const host = document.createElement('div');
    host.id = HOST_ID;
    document.body.appendChild(host);
    const shadowRoot = host.attachShadow({ mode: 'closed' });
    const iframe = document.createElement('iframe');
    iframe.title = 'DocDrop secure document sidebar';
    iframe.src = chrome.runtime.getURL('src/sidebar/index.html');
    iframe.style.cssText = `
    position: fixed;
    top: 0;
    right: 0;
    width: 380px;
    height: 100vh;
    max-width: 100vw;
    border: 0;
    z-index: 2147483647;
    transform: translateX(100%);
    transition: transform .30s cubic-bezier(.22,1,.36,1);
    border-radius: 16px 0 0 16px;
    box-shadow: -8px 0 28px rgba(15,23,42,.18);
    background: #ffffff;
  `;
    shadowRoot.appendChild(iframe);
    let isOpen = false;
    function showSidebar() {
        isOpen = true;
        iframe.style.transform = 'translateX(0)';
    }
    function hideSidebar() {
        isOpen = false;
        iframe.style.transform = 'translateX(100%)';
        clearHighlights();
    }
    function toggleSidebar() {
        isOpen ? hideSidebar() : showSidebar();
    }
    // Open/close sidebar from the Chrome extension popup.
    chrome.runtime.onMessage.addListener((message) => {
        if (message?.type === 'TOGGLE_SIDEBAR') {
            toggleSidebar();
        }
        if (message?.type === 'CLOSE_SIDEBAR') {
            hideSidebar();
        }
    });
    // Accept close requests only from the extension iframe.
    window.addEventListener('message', (event) => {
        if (event.source !== iframe.contentWindow)
            return;
        const extensionOrigin = new URL(chrome.runtime.getURL('/')).origin;
        if (event.origin !== extensionOrigin)
            return;
        if (event.data?.type === 'DOCDROP_CLOSE_SIDEBAR') {
            hideSidebar();
        }
    });
    // ---------------------------------------
    // Upload area highlighting
    // ---------------------------------------
    const style = document.createElement('style');
    style.textContent = `
    .${HIGHLIGHT_CLASS} {
      outline: 3px solid #059669 !important;
      outline-offset: 3px !important;
      box-shadow: 0 0 0 4px rgba(5,150,105,.16) !important;
      border-radius: 14px !important;
    }
  `;
    document.documentElement.appendChild(style);
    const highlighted = new Set();
    function clearHighlights() {
        highlighted.forEach((element) => {
            element.classList.remove(HIGHLIGHT_CLASS);
        });
        highlighted.clear();
    }
    function findUploadTargets() {
        const selectors = [
            'input[type="file"]',
            'label[for]',
            DROPZONE_SELECTORS
        ].join(',');
        const found = new Set();
        document.querySelectorAll(selectors)
            .forEach((element) => {
            if (!element.getClientRects().length)
                return;
            if (element instanceof HTMLLabelElement &&
                !element.htmlFor &&
                !element.querySelector('input[type="file"]')) {
                return;
            }
            found.add(element);
        });
        return Array.from(found);
    }
    function highlightUploadTargets() {
        clearHighlights();
        findUploadTargets().forEach((element) => {
            element.classList.add(HIGHLIGHT_CLASS);
            highlighted.add(element);
        });
    }
    // ---------------------------------------
    // Find associated file input
    // ---------------------------------------
    function findFileInput(target, event) {
        const path = event.composedPath();
        for (const node of path) {
            if (!(node instanceof Element))
                continue;
            if (node instanceof HTMLInputElement &&
                node.type === 'file') {
                return node;
            }
            const label = node.closest('label');
            if (label) {
                const id = label.htmlFor;
                if (id) {
                    const linked = document.getElementById(id);
                    if (linked instanceof HTMLInputElement &&
                        linked.type === 'file') {
                        return linked;
                    }
                }
                const nested = label.querySelector('input[type="file"]');
                if (nested instanceof HTMLInputElement) {
                    return nested;
                }
            }
            const zone = node.closest(DROPZONE_SELECTORS);
            if (zone) {
                const nested = zone.querySelector('input[type="file"]');
                if (nested instanceof HTMLInputElement) {
                    return nested;
                }
                const form = zone.closest('form');
                if (form) {
                    const inputs = form.querySelectorAll('input[type="file"]');
                    if (inputs.length === 1)
                        return inputs[0];
                }
            }
        }
        if (target instanceof Element) {
            const form = target.closest('form');
            if (form) {
                const inputs = form.querySelectorAll('input[type="file"]');
                if (inputs.length === 1)
                    return inputs[0];
            }
        }
        return null;
    }
    function isUploadZone(target) {
        return (target instanceof Element &&
            Boolean(target.closest(DROPZONE_SELECTORS)));
    }
    // ---------------------------------------
    // File validation
    // ---------------------------------------
    function isAllowedFile(file) {
        const name = file.name.toLowerCase();
        return (file.type === 'application/pdf' ||
            file.type.startsWith('image/') ||
            /\.(pdf|png|jpe?g|gif|webp|bmp)$/.test(name));
    }
    function matchesAccept(file, accept) {
        if (!accept.trim())
            return true;
        const name = file.name.toLowerCase();
        const mime = file.type.toLowerCase();
        return accept.split(',').some((rawRule) => {
            const rule = rawRule.trim().toLowerCase();
            if (rule.startsWith('.')) {
                return name.endsWith(rule);
            }
            if (rule.endsWith('/*')) {
                return mime.startsWith(rule.slice(0, -1));
            }
            if (rule === 'application/pdf' && name.endsWith('.pdf')) {
                return true;
            }
            return mime === rule;
        });
    }
    // ---------------------------------------
    // Detect DocDrop file drag
    // ---------------------------------------
    function isDocDropFileDrag(event) {
        const types = Array.from(event.dataTransfer?.types ?? []);
        return (types.includes('Files') ||
            types.includes('application/x-docdrop-file'));
    }
    // ---------------------------------------
    // Drag enter
    // ---------------------------------------
    document.addEventListener('dragenter', (event) => {
        if (!isDocDropFileDrag(event))
            return;
        highlightUploadTargets();
    }, true);
    // ---------------------------------------
    // IMPORTANT:
    // Allow both standard inputs AND custom dropzones.
    // Without preventDefault here, many websites reject
    // the drop event entirely.
    // ---------------------------------------
    document.addEventListener('dragover', (event) => {
        if (!isDocDropFileDrag(event))
            return;
        const input = findFileInput(event.target, event);
        const customZone = isUploadZone(event.target);
        if (input || customZone) {
            event.preventDefault();
            if (event.dataTransfer) {
                event.dataTransfer.dropEffect = 'copy';
            }
        }
    }, true);
    // ---------------------------------------
    // Drop and attach file
    // ---------------------------------------
    document.addEventListener('drop', (event) => {
        if (!isDocDropFileDrag(event))
            return;
        const files = Array.from(event.dataTransfer?.files ?? []).filter(isAllowedFile);
        const input = findFileInput(event.target, event);
        const customZone = isUploadZone(event.target);
        if (input || customZone) {
            // Prevent browser navigation/opening the dropped PDF.
            // Do NOT stop propagation: website handlers still run.
            event.preventDefault();
        }
        if (!files.length) {
            clearHighlights();
            return;
        }
        if (input) {
            const accepted = files.filter((file) => matchesAccept(file, input.accept));
            if (!input.multiple && accepted.length > 1) {
                accepted.splice(1);
            }
            if (accepted.length) {
                try {
                    const transfer = new DataTransfer();
                    accepted.forEach((file) => {
                        transfer.items.add(file);
                    });
                    input.files = transfer.files;
                    input.dispatchEvent(new Event('input', {
                        bubbles: true,
                        composed: true
                    }));
                    input.dispatchEvent(new Event('change', {
                        bubbles: true,
                        composed: true
                    }));
                }
                catch (error) {
                    console.error('[DocDrop] Could not attach file:', error);
                }
            }
        }
        // Custom dropzones receive the original drop event
        // and can read event.dataTransfer.files themselves.
        clearHighlights();
    }, true);
    // ---------------------------------------
    // Clear highlight when drag leaves page
    // ---------------------------------------
    document.addEventListener('dragleave', (event) => {
        if (!isDocDropFileDrag(event))
            return;
        if (event.relatedTarget === null) {
            clearHighlights();
        }
    }, true);
    document.addEventListener('dragend', clearHighlights, true);
}
