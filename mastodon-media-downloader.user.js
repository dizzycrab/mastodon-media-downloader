// ==UserScript==
// @name         Mastodon Media Downloader
// @namespace    https://github.com/dizzycrab
// @version      1.6.0
// @description  Download button on Mastodon posts. Grabs original quality media, zips multi-image posts, remembers what you already saved. Works on any instance.
// @author       dizzycrab
// @homepageURL  https://github.com/dizzycrab/mastodon-media-downloader
// @supportURL   https://github.com/dizzycrab/mastodon-media-downloader/issues
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        GM_download
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      *
// @require      https://cdn.jsdelivr.net/npm/fflate@0.8.2/umd/index.js
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==

// Matches every site because Mastodon has no fixed domain -- bails out
// immediately unless the page is actually the Mastodon web UI.
// You can swap the @match for your own instance(s) if you prefer.

(function () {
    'use strict';

    const BTN_CLASS = 'mmd-download-btn';
    const STORE_KEY = 'mmd_downloaded_v1';
    const STORE_LIMIT = 5000;

    const ICON =
        '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">' +
        '<path d="M12 3a1 1 0 0 1 1 1v9.586l3.293-3.293a1 1 0 1 1 1.414 1.414l-5 5a1 1 0 0 1-1.414 0l-5-5a1 1 0 1 1 1.414-1.414L11 13.586V4a1 1 0 0 1 1-1z"/>' +
        '<path d="M5 19a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H6a1 1 0 0 1-1-1z"/></svg>';

    function isMastodon() {
        return !!(
            document.getElementById('mastodon') ||
            document.querySelector('body.app-body') ||
            document.querySelector('script#initial-state[type="application/json"]')
        );
    }

    let initialState = null;
    function getAccessToken() {
        if (!initialState) {
            try {
                const el = document.getElementById('initial-state');
                if (el) initialState = JSON.parse(el.textContent);
            } catch (e) {}
        }
        return initialState?.meta?.access_token || null;
    }

    // ---- download history ----

    let history = null;

    function loadHistory() {
        if (history) return history;
        let raw = '{}';
        try {
            raw = typeof GM_getValue !== 'undefined'
                ? GM_getValue(STORE_KEY, '{}')
                : localStorage.getItem(STORE_KEY) || '{}';
        } catch (e) {}
        try {
            history = new Map(Object.entries(JSON.parse(raw)));
        } catch (e) {
            history = new Map();
        }
        return history;
    }

    function saveHistory() {
        let map = loadHistory();
        if (map.size > STORE_LIMIT) {
            history = map = new Map(
                [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, STORE_LIMIT)
            );
        }
        const raw = JSON.stringify(Object.fromEntries(map));
        try {
            if (typeof GM_setValue !== 'undefined') GM_setValue(STORE_KEY, raw);
            else localStorage.setItem(STORE_KEY, raw);
        } catch (e) {}
    }

    const isDownloaded = (id) => loadHistory().has(String(id));

    function markDownloaded(...ids) {
        const map = loadHistory();
        for (const id of ids) if (id) map.set(String(id), Date.now());
        saveHistory();
    }

    // ---- fetching / saving ----

    function cleanName(s) {
        return String(s)
            .replace(/:\w+:/g, '')            // custom emoji shortcodes
            .replace(/[\\/:*?"<>|[\]]+/g, '') // fs-illegal chars
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 60);
    }

    function extOf(url) {
        try {
            const m = new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i);
            if (m) return m[1].toLowerCase();
        } catch (e) {}
        return 'bin';
    }

    // GM xhr so we can hit the media CDN cross-origin. ArrayBuffer on purpose:
    // blobs handed across the sandbox boundary caused zipping to hang.
    function fetchBinary(url, onProgress) {
        return new Promise((resolve, reject) => {
            const xhr = typeof GM_xmlhttpRequest !== 'undefined'
                ? GM_xmlhttpRequest
                : typeof GM !== 'undefined' && GM.xmlHttpRequest;
            if (!xhr) {
                fetch(url).then(r => {
                    if (!r.ok) throw new Error('HTTP ' + r.status);
                    return r.arrayBuffer();
                }).then(resolve, reject);
                return;
            }
            xhr({
                method: 'GET',
                url,
                responseType: 'arraybuffer',
                onprogress: (e) => {
                    if (onProgress && e.lengthComputable) onProgress(e.loaded / e.total);
                },
                onload: (res) => {
                    if (res.status >= 200 && res.status < 300) resolve(res.response);
                    else reject(new Error('HTTP ' + res.status + ' for ' + url));
                },
                onerror: () => reject(new Error('network error for ' + url)),
                ontimeout: () => reject(new Error('timeout for ' + url)),
            });
        });
    }

    function saveBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const cleanup = () => setTimeout(() => URL.revokeObjectURL(url), 30000);

        const anchorSave = () => {
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            cleanup();
        };

        // GM_download still works long after the click; a synthetic <a> click
        // can get ignored once we've spent a few seconds fetching + zipping
        if (typeof GM_download !== 'undefined') {
            try {
                GM_download({ url, name: filename, onload: cleanup, onerror: anchorSave });
                return;
            } catch (e) {}
        }
        anchorSave();
    }

    // ---- status lookup ----

    function findStatusId(statusEl) {
        const withId = statusEl.closest('[data-id]');
        if (withId) {
            const id = withId.getAttribute('data-id').replace(/^f-/, '');
            if (/^\d+$/.test(id)) return id;
        }
        const link = statusEl.querySelector(
            'a.status__relative-time, a.detailed-status__datetime, a.status__timestamp'
        );
        if (link) {
            const m = (link.getAttribute('href') || '').match(/\/(\d+)(?:[/?#]|$)/);
            if (m) return m[1];
        }
        const pm = location.pathname.match(/\/(\d+)(?:[/?#]|$)/);
        if (pm && statusEl.matches('.detailed-status, .detailed-status *')) return pm[1];
        return null;
    }

    function fetchStatus(id) {
        const headers = { Accept: 'application/json' };
        const token = getAccessToken();
        if (token) headers.Authorization = 'Bearer ' + token;
        return fetch(location.origin + '/api/v1/statuses/' + id, { headers })
            .then(r => {
                if (!r.ok) throw new Error('API returned HTTP ' + r.status);
                return r.json();
            });
    }

    // ---- download flow ----

    // [Display Name (@user)] postid
    function baseName(status) {
        const acct = cleanName(status.account.acct || status.account.username);
        const display = cleanName(status.account.display_name) ||
            cleanName(status.account.username);
        return '[' + display + ' (@' + acct + ')] ' + status.id;
    }

    async function downloadFromStatus(status, btn) {
        const target = status.reblog || status; // boosts: media is on the original
        const media = (target.media_attachments || []).filter(a => a.url || a.remote_url);

        if (!media.length) {
            flashBtn(btn, 'none');
            return;
        }

        const name = baseName(target);
        setBtnState(btn, 'busy', '0%');

        const files = [];
        for (let i = 0; i < media.length; i++) {
            const url = media[i].url || media[i].remote_url;
            const buf = await fetchBinary(url, p => {
                setBtnState(btn, 'busy', Math.round(((i + p) / media.length) * 100) + '%');
            });
            const suffix = media.length > 1 ? '_' + (i + 1) : '';
            files.push({ filename: name + suffix + '.' + extOf(url), buf });
        }

        if (files.length === 1) {
            saveBlob(new Blob([files[0].buf]), files[0].filename);
        } else if (typeof fflate !== 'undefined') {
            setBtnState(btn, 'busy', 'zip…');
            try {
                const entries = {};
                for (const f of files) entries[f.filename] = new Uint8Array(f.buf);
                // store only -- media is already compressed
                const zipped = fflate.zipSync(entries, { level: 0 });
                saveBlob(new Blob([zipped], { type: 'application/zip' }), name + '.zip');
            } catch (e) {
                console.error('[mmd] zip failed, saving files individually', e);
                for (const f of files) {
                    saveBlob(new Blob([f.buf]), f.filename);
                    await new Promise(r => setTimeout(r, 500));
                }
            }
        } else {
            // fflate didn't load for some reason
            for (const f of files) {
                saveBlob(new Blob([f.buf]), f.filename);
                await new Promise(r => setTimeout(r, 500));
            }
        }

        markDownloaded(status.id, target.id);
        setBtnState(btn, 'done', '✓');
    }

    // ---- buttons ----

    // action bar is a sibling of .detailed-status on post pages,
    // so closest() from the button doesn't work there
    const btnStatus = new WeakMap();

    function makeButton() {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'status__action-bar__button icon-button ' + BTN_CLASS;
        btn.title = 'Download media (original quality)';
        btn.setAttribute('aria-label', 'Download media');
        btn.innerHTML = ICON + '<span class="mmd-label"></span>';
        return btn;
    }

    function setBtnState(btn, state, label) {
        btn.dataset.state = state;
        btn.querySelector('.mmd-label').textContent = label || '';
        btn.disabled = state === 'busy';
    }

    function flashBtn(btn, kind) {
        setBtnState(btn, kind, kind === 'none' ? 'no media' : '✕');
        setTimeout(() => setBtnState(btn, 'idle', ''), 2500);
    }

    function startDownload(btn, id) {
        setBtnState(btn, 'busy', '…');
        fetchStatus(id)
            .then(status => downloadFromStatus(status, btn))
            .catch(err => {
                console.error('[mmd]', err);
                flashBtn(btn, 'err');
            });
    }

    function onButtonClick(ev) {
        ev.preventDefault();
        ev.stopPropagation();
        const btn = ev.currentTarget;
        const statusEl = btnStatus.get(btn) || btn.closest('.status, .detailed-status');
        const id = statusEl && findStatusId(statusEl);
        if (!id) { flashBtn(btn, 'err'); return; }
        startDownload(btn, id);
    }

    const MEDIA_SELECTOR = [
        '.media-gallery',
        '[class*="media-gallery"]',
        '.video-player',
        '.audio-player',
        '.attachment-list',
        '.gifv',
        '.picture-in-picture-placeholder',
    ].join(', ');

    function findActionBar(statusEl) {
        let bar = statusEl.querySelector(
            '.status__action-bar, .detailed-status__action-bar, [class*="action-bar"]'
        );
        if (bar) return bar;
        const scope = statusEl.closest('.detailed-status__wrapper') || statusEl.parentElement;
        return scope
            ? scope.querySelector('.detailed-status__action-bar, [class*="action-bar"]')
            : null;
    }

    function markIfDownloaded(btn, id) {
        if (id && isDownloaded(id)) {
            setBtnState(btn, 'done', '✓');
            btn.title = 'Already downloaded — click to download again';
        }
    }

    // no "processed" flag here -- react re-renders eat the button sometimes,
    // so every pass just checks whether it's still there
    function injectButton(statusEl) {
        const bar = findActionBar(statusEl);
        if (!bar || bar.querySelector('.' + BTN_CLASS)) return;
        if (!statusEl.querySelector(MEDIA_SELECTOR)) return;

        const btn = makeButton();
        btnStatus.set(btn, statusEl);
        btn.addEventListener('click', onButtonClick);
        markIfDownloaded(btn, findStatusId(statusEl));
        bar.appendChild(btn);
    }

    // profile media grid has no action bar, so overlay a corner button
    const GALLERY_SELECTOR =
        '.account-gallery__item, [class*="account-gallery"] .media-gallery__item';

    function injectGalleryButton(item) {
        if (item.querySelector('.' + BTN_CLASS)) return;
        const a = item.matches('a[href]') ? item : item.querySelector('a[href]');
        const m = a && (a.getAttribute('href') || '').match(/\/(\d+)(?:[/?#]|$)/);
        if (!m) return;
        const id = m[1];

        const btn = makeButton();
        btn.classList.add('mmd-overlay');
        markIfDownloaded(btn, id);
        btn.addEventListener('click', (ev) => {
            ev.preventDefault(); // don't open the post underneath
            ev.stopPropagation();
            startDownload(btn, id);
        });

        item.classList.add('mmd-gallery-item');
        item.appendChild(btn);
    }

    function scan(root) {
        root = root || document;
        if (root.nodeType === 1 && root.matches) {
            if (root.matches('.status, .detailed-status')) injectButton(root);
            if (root.matches(GALLERY_SELECTOR)) injectGalleryButton(root);
        }
        if (root.querySelectorAll) {
            root.querySelectorAll('.status, .detailed-status').forEach(injectButton);
            root.querySelectorAll(GALLERY_SELECTOR).forEach(injectGalleryButton);
        }
    }

    function addStyles() {
        const css = document.createElement('style');
        css.textContent = `
            .${BTN_CLASS} {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                background: transparent;
                border: 0;
                cursor: pointer;
                color: var(--action-button-color, #606984);
                padding: 0 6px;
            }
            .${BTN_CLASS}:hover { color: var(--on-surface-color, #1f232b); }
            .${BTN_CLASS}[data-state="busy"] { opacity: .6; cursor: progress; }
            .${BTN_CLASS}[data-state="done"] { color: #2e7d32; }
            .${BTN_CLASS}[data-state="err"], .${BTN_CLASS}[data-state="none"] { color: #c62828; }
            .${BTN_CLASS} .mmd-label { font-size: 12px; }

            .mmd-gallery-item { position: relative; }
            .${BTN_CLASS}.mmd-overlay {
                position: absolute;
                top: 6px;
                left: 6px;
                z-index: 10;
                padding: 5px 7px;
                border-radius: 8px;
                background: rgba(0, 0, 0, .55);
                color: #fff;
                opacity: .85;
            }
            .${BTN_CLASS}.mmd-overlay:hover {
                background: rgba(0, 0, 0, .85);
                color: #fff;
                opacity: 1;
            }
            .${BTN_CLASS}.mmd-overlay[data-state="done"] { color: #7ee287; }
            .${BTN_CLASS}.mmd-overlay[data-state="err"],
            .${BTN_CLASS}.mmd-overlay[data-state="none"] { color: #ff8a80; }
        `;
        document.head.appendChild(css);
    }

    function start() {
        addStyles();
        scan(document);
        new MutationObserver((mutations) => {
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node.nodeType === 1) scan(node);
                }
            }
        }).observe(document.body, { childList: true, subtree: true });

        // catch anything react rebuilt behind the observer's back
        setInterval(() => scan(document), 1500);
    }

    let tries = 0;
    (function boot() {
        if (isMastodon()) start();
        else if (++tries < 10) setTimeout(boot, 500);
    })();
})();
