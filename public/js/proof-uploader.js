// =========================================================================
// SUNGO ERP — SHARED TRANSACTION PROOF UPLOADER & LIGHTBOX VIEWER
// Hỗ trợ chụp ảnh trực tiếp (mobile), chọn nhiều ảnh / PDF / Excel / Word,
// nén ảnh thông minh trước khi tải lên /api/upload/multiple, xem phóng to
// ngay trong ứng dụng và tương thích ngược 100% với attachment_url cũ.
// =========================================================================
(function () {
    if (window.SungoProofUploader) return;

    const IMAGE_EXT_RE = /\.(jpg|jpeg|png|webp|gif|bmp|heic|heif|avif|jfif)(\?.*)?$/i;
    const PDF_EXT_RE = /\.pdf(\?.*)?$/i;
    const EXCEL_EXT_RE = /\.(xlsx|xls|csv)(\?.*)?$/i;
    const WORD_EXT_RE = /\.(doc|docx)(\?.*)?$/i;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function inferType(url, name, mime) {
        const m = String(mime || '').toLowerCase();
        const u = String(url || '');
        const n = String(name || '');
        if (m.startsWith('image/') || IMAGE_EXT_RE.test(u) || IMAGE_EXT_RE.test(n)) return 'image';
        if (m === 'application/pdf' || PDF_EXT_RE.test(u) || PDF_EXT_RE.test(n)) return 'pdf';
        if (EXCEL_EXT_RE.test(u) || EXCEL_EXT_RE.test(n) || m.includes('spreadsheet') || m.includes('excel')) return 'excel';
        if (WORD_EXT_RE.test(u) || WORD_EXT_RE.test(n) || m.includes('word')) return 'word';
        return 'file';
    }

    function extractFilename(url, fallback) {
        if (fallback && String(fallback).trim()) return String(fallback).trim();
        try {
            const clean = String(url || '').split('?')[0];
            const seg = decodeURIComponent(clean.split('/').pop() || '');
            return seg.replace(/^\d+[_-]/, '') || 'Chung-tu';
        } catch (_) {
            return 'Chung-tu';
        }
    }

    function parse(raw) {
        if (!raw) return [];
        if (Array.isArray(raw)) {
            return raw.map(item => {
                if (!item) return null;
                if (typeof item === 'string') {
                    const s = item.trim();
                    if (!s) return null;
                    return { url: s, name: extractFilename(s), type: inferType(s) };
                }
                if (item.url) {
                    return {
                        url: String(item.url).trim(),
                        name: extractFilename(item.url, item.name),
                        type: item.type || inferType(item.url, item.name)
                    };
                }
                if (item.text) return { text: String(item.text), type: 'text' };
                return null;
            }).filter(Boolean);
        }

        const str = String(raw).trim();
        if (!str) return [];

        if (str.startsWith('[') || str.startsWith('{')) {
            try {
                const parsed = JSON.parse(str);
                return parse(Array.isArray(parsed) ? parsed : [parsed]);
            } catch (_) {}
        }

        if (/^https?:\/\//i.test(str) || str.startsWith('/')) {
            return [{ url: str, name: extractFilename(str), type: inferType(str) }];
        }

        return [{ text: str, type: 'text' }];
    }

    function serialize(items) {
        const clean = (items || []).filter(it => it && (it.url || it.text));
        if (clean.length === 0) return '';
        if (clean.length === 1) {
            if (clean[0].text && !clean[0].url) return clean[0].text;
            // Giữ URL thuần khi chỉ có 1 chứng từ để tương thích tuyệt đối với xuất Excel / báo cáo cũ
            return clean[0].url;
        }
        return JSON.stringify(clean.map(it => it.url
            ? { url: it.url, name: it.name || extractFilename(it.url), type: it.type || inferType(it.url, it.name) }
            : { text: it.text, type: 'text' }
        ));
    }

    async function compressImageIfNeeded(file) {
        if (!file || !file.type || !file.type.startsWith('image/')) return file;
        if (file.type === 'image/gif' || file.size <= 900 * 1024) return file;
        // HEIC/HEIF trên iOS Safari thường tự convert hoặc server xử lý trực tiếp nếu canvas không decode được
        try {
            const bitmap = await new Promise((resolve, reject) => {
                const img = new Image();
                const objUrl = URL.createObjectURL(file);
                img.onload = () => { URL.revokeObjectURL(objUrl); resolve(img); };
                img.onerror = (e) => { URL.revokeObjectURL(objUrl); reject(e); };
                img.src = objUrl;
            });
            const maxDim = 1920;
            let w = bitmap.naturalWidth || bitmap.width;
            let h = bitmap.naturalHeight || bitmap.height;
            if (w > maxDim || h > maxDim) {
                const ratio = Math.min(maxDim / w, maxDim / h);
                w = Math.round(w * ratio);
                h = Math.round(h * ratio);
            }
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(bitmap, 0, 0, w, h);
            const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.82));
            if (!blob || blob.size >= file.size) return file;
            const baseName = (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg';
            return new File([blob], baseName, { type: 'image/jpeg' });
        } catch (_) {
            return file;
        }
    }

    async function uploadFiles(fileList, subfolder = 'finance-proofs') {
        const rawFiles = Array.from(fileList || []).filter(Boolean);
        if (rawFiles.length === 0) return [];

        const prepared = [];
        for (const f of rawFiles) {
            prepared.push(await compressImageIfNeeded(f));
        }

        const fd = new FormData();
        fd.append('subfolder', subfolder);
        prepared.forEach(f => fd.append('files', f, f.name || 'proof.jpg'));

        const token = localStorage.getItem('token') || localStorage.getItem('sungo_token') || '';
        const headers = {};
        if (token) headers['Authorization'] = `Bearer ${token}`;

        const res = await fetch('/api/upload/multiple', {
            method: 'POST',
            headers,
            body: fd
        });
        const data = await res.json();
        if (!res.ok || !data || !data.success) {
            throw new Error((data && data.error) || 'Không thể tải tệp lên máy chủ');
        }
        const files = Array.isArray(data.files) ? data.files : [];
        return files.map((rf, idx) => {
            const orig = prepared[idx];
            const url = rf.url || rf.directUrl || rf.webViewLink || '';
            const name = rf.originalname || rf.name || (orig && orig.name) || extractFilename(url);
            const mime = rf.mimetype || (orig && orig.type) || '';
            return {
                url,
                name,
                type: inferType(url, name, mime)
            };
        }).filter(x => x.url);
    }

    const instances = {};

    function fileIconMeta(type) {
        if (type === 'pdf') return { icon: 'fa-file-pdf', cls: 'text-rose-600 bg-rose-50 border-rose-200', tag: 'PDF' };
        if (type === 'excel') return { icon: 'fa-file-excel', cls: 'text-emerald-600 bg-emerald-50 border-emerald-200', tag: 'XLS' };
        if (type === 'word') return { icon: 'fa-file-word', cls: 'text-blue-600 bg-blue-50 border-blue-200', tag: 'DOC' };
        if (type === 'text') return { icon: 'fa-note-sticky', cls: 'text-amber-600 bg-amber-50 border-amber-200', tag: 'NOTE' };
        return { icon: 'fa-file-lines', cls: 'text-slate-600 bg-slate-50 border-slate-200', tag: 'FILE' };
    }

    function createWidget(containerId, options = {}) {
        const container = document.getElementById(containerId);
        if (!container) return null;

        const accent = options.accent || 'emerald';
        const subfolder = options.subfolder || 'finance-proofs';
        const maxFiles = options.maxFiles || 10;
        const label = options.label || 'Chứng Từ / Ảnh Giao Nhận (Bill, UNC, Tiền Mặt, PDF)';
        const hiddenInputId = options.hiddenInputId || null;

        const accentBtn = accent === 'rose'
            ? 'border-rose-300 bg-rose-50/70 hover:bg-rose-100 text-rose-700'
            : (accent === 'amber'
                ? 'border-amber-300 bg-amber-50/70 hover:bg-amber-100 text-amber-800'
                : 'border-emerald-300 bg-emerald-50/70 hover:bg-emerald-100 text-emerald-700');

        const state = {
            items: [],
            uploading: false,
            showLinkInput: false
        };

        const uid = containerId.replace(/[^a-zA-Z0-9_-]/g, '_');

        function syncHidden() {
            const val = serialize(state.items);
            if (hiddenInputId) {
                const inp = document.getElementById(hiddenInputId);
                if (inp) inp.value = val;
            }
            if (typeof options.onChange === 'function') {
                options.onChange(val, state.items);
            }
        }

        function render() {
            const host = document.getElementById(containerId);
            if (!host) return;

            const previewsHtml = state.items.length > 0 ? `
                <div class="grid grid-cols-3 sm:grid-cols-4 gap-2 mt-2">
                    ${state.items.map((it, idx) => {
                        if (it.type === 'image' && it.url) {
                            return `
                                <div class="relative group rounded-xl overflow-hidden border border-slate-200 bg-slate-100 aspect-square shadow-2xs">
                                    <img src="${esc(it.url)}" alt="${esc(it.name || 'Chứng từ')}" loading="lazy"
                                         onclick="window.SungoProofUploader._openFromInstance('${uid}', ${idx})"
                                         class="w-full h-full object-cover cursor-pointer hover:scale-105 transition">
                                    <button type="button" onclick="window.SungoProofUploader._removeFromInstance('${uid}', ${idx})"
                                            class="absolute top-1 right-1 w-5 h-5 rounded-full bg-slate-900/75 hover:bg-rose-600 text-white text-[10px] flex items-center justify-center shadow cursor-pointer" title="Xóa tệp này">
                                        <i class="fas fa-times"></i>
                                    </button>
                                </div>`;
                        }
                        const meta = fileIconMeta(it.type);
                        const titleText = it.url ? (it.name || 'Tệp đính kèm') : (it.text || 'Ghi chú');
                        return `
                            <div class="relative rounded-xl border ${meta.cls} p-2 flex flex-col justify-between aspect-square shadow-2xs">
                                <div onclick="window.SungoProofUploader._openFromInstance('${uid}', ${idx})" class="flex flex-col items-center justify-center flex-1 cursor-pointer text-center overflow-hidden">
                                    <i class="fas ${meta.icon} text-xl mb-1"></i>
                                    <span class="text-[9px] font-black leading-tight line-clamp-2 break-all">${esc(titleText)}</span>
                                </div>
                                <button type="button" onclick="window.SungoProofUploader._removeFromInstance('${uid}', ${idx})"
                                        class="absolute top-1 right-1 w-5 h-5 rounded-full bg-slate-900/70 hover:bg-rose-600 text-white text-[10px] flex items-center justify-center shadow cursor-pointer" title="Xóa">
                                    <i class="fas fa-times"></i>
                                </button>
                            </div>`;
                    }).join('')}
                </div>
            ` : '';

            const linkBoxHtml = state.showLinkInput ? `
                <div class="flex items-center gap-1.5 mt-2">
                    <input type="text" id="spu-link-inp-${uid}" placeholder="Dán link Google Drive hoặc ghi chú mã biên lai..."
                           class="flex-1 min-w-0 border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs outline-none focus:border-slate-500 bg-white">
                    <button type="button" onclick="window.SungoProofUploader._addLinkFromInstance('${uid}')"
                            class="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-bold shrink-0 cursor-pointer">Thêm</button>
                </div>
            ` : '';

            host.innerHTML = `
                <div class="space-y-1.5">
                    <div class="flex items-center justify-between gap-2">
                        <label class="block font-bold text-slate-700 text-[11px] leading-snug">${esc(label)}${state.items.length > 0 ? ` <span class="text-emerald-700 font-black">(${state.items.length})</span>` : ''}</label>
                        <button type="button" onclick="window.SungoProofUploader._toggleLink('${uid}')" class="text-[10px] font-bold text-slate-500 hover:text-slate-800 underline shrink-0 cursor-pointer">
                            ${state.showLinkInput ? 'Ẩn ô link' : '+ Dán link/mã'}
                        </button>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <button type="button" ${state.uploading ? 'disabled' : ''}
                                onclick="document.getElementById('spu-cam-${uid}')?.click()"
                                class="px-2.5 py-2 rounded-xl border-2 border-dashed ${accentBtn} font-black text-[11px] flex items-center justify-center gap-1.5 transition cursor-pointer ${state.uploading ? 'opacity-50' : ''}">
                            <i class="fas fa-camera text-xs"></i> <span>Chụp Ảnh</span>
                        </button>
                        <button type="button" ${state.uploading ? 'disabled' : ''}
                                onclick="document.getElementById('spu-file-${uid}')?.click()"
                                class="px-2.5 py-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 font-black text-[11px] flex items-center justify-center gap-1.5 transition cursor-pointer ${state.uploading ? 'opacity-50' : ''}">
                            <i class="fas fa-paperclip text-xs"></i> <span>Ảnh / PDF / Tệp</span>
                        </button>
                    </div>
                    <input type="file" id="spu-cam-${uid}" accept="image/*" capture="environment" class="hidden"
                           onchange="window.SungoProofUploader._handleFiles('${uid}', this)">
                    <input type="file" id="spu-file-${uid}" accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv" multiple class="hidden"
                           onchange="window.SungoProofUploader._handleFiles('${uid}', this)">
                    ${state.uploading ? `
                        <div class="flex items-center gap-2 px-3 py-2 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-bold">
                            <i class="fas fa-spinner fa-spin"></i> <span>Đang nén &amp; tải chứng từ lên máy chủ...</span>
                        </div>
                    ` : ''}
                    ${linkBoxHtml}
                    ${previewsHtml}
                </div>
            `;
        }

        const ctrl = {
            id: uid,
            getValue: () => serialize(state.items),
            getItems: () => state.items.slice(),
            isUploading: () => state.uploading,
            setValue: (raw) => {
                state.items = parse(raw);
                state.uploading = false;
                state.showLinkInput = false;
                syncHidden();
                render();
            },
            clear: () => {
                state.items = [];
                state.uploading = false;
                state.showLinkInput = false;
                syncHidden();
                render();
            },
            _handleFiles: async (inputEl) => {
                const files = inputEl && inputEl.files ? Array.from(inputEl.files) : [];
                if (inputEl) inputEl.value = '';
                if (files.length === 0) return;

                const remain = Math.max(0, maxFiles - state.items.length);
                if (remain === 0) {
                    alert(`Tối đa đính kèm ${maxFiles} tệp chứng từ cho mỗi giao dịch.`);
                    return;
                }
                const batch = files.slice(0, remain);
                state.uploading = true;
                render();
                try {
                    const uploaded = await uploadFiles(batch, subfolder);
                    state.items = state.items.concat(uploaded);
                    syncHidden();
                } catch (err) {
                    alert('⚠️ Lỗi tải chứng từ: ' + (err.message || err));
                } finally {
                    state.uploading = false;
                    render();
                }
            },
            _remove: (idx) => {
                state.items.splice(idx, 1);
                syncHidden();
                render();
            },
            _toggleLink: () => {
                state.showLinkInput = !state.showLinkInput;
                render();
                if (state.showLinkInput) {
                    setTimeout(() => document.getElementById(`spu-link-inp-${uid}`)?.focus(), 40);
                }
            },
            _addLink: () => {
                const inp = document.getElementById(`spu-link-inp-${uid}`);
                const val = (inp?.value || '').trim();
                if (!val) return;
                const parsed = parse(val);
                if (parsed.length > 0) {
                    state.items = state.items.concat(parsed);
                    state.showLinkInput = false;
                    syncHidden();
                    render();
                }
            }
        };

        instances[uid] = ctrl;
        render();
        return ctrl;
    }

    function getInstance(containerId) {
        const uid = String(containerId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
        return instances[uid] || null;
    }

    // =========================================================================
    // LIGHTBOX VIEWER (XEM ẢNH PHÓNG TO / PDF / TẢI TỆP TRỰC TIẾP TRONG APP)
    // =========================================================================
    let viewerState = { items: [], index: 0 };

    function ensureViewerModal() {
        let el = document.getElementById('sungo-proof-lightbox');
        if (el) return el;
        el = document.createElement('div');
        el.id = 'sungo-proof-lightbox';
        el.className = 'fixed inset-0 z-[99999] bg-slate-950/90 backdrop-blur-sm hidden flex-col';
        el.onclick = (e) => { if (e.target === el) closeViewer(); };
        document.body.appendChild(el);
        return el;
    }

    function closeViewer() {
        const el = document.getElementById('sungo-proof-lightbox');
        if (el) {
            el.classList.add('hidden');
            el.classList.remove('flex');
            el.innerHTML = '';
        }
    }

    function renderViewer() {
        const el = ensureViewerModal();
        const items = viewerState.items || [];
        if (items.length === 0) return closeViewer();
        const idx = Math.max(0, Math.min(viewerState.index, items.length - 1));
        viewerState.index = idx;
        const cur = items[idx];

        let bodyHtml = '';
        if (cur.type === 'image' && cur.url) {
            bodyHtml = `<img src="${esc(cur.url)}" alt="${esc(cur.name || 'Chứng từ')}" class="max-w-full max-h-[78vh] object-contain rounded-xl shadow-2xl select-none">`;
        } else if (cur.type === 'pdf' && cur.url) {
            bodyHtml = `
                <div class="w-full max-w-4xl h-[76vh] bg-white rounded-2xl overflow-hidden shadow-2xl flex flex-col">
                    <iframe src="${esc(cur.url)}" class="w-full flex-1 border-0"></iframe>
                    <div class="p-2.5 bg-slate-100 border-t border-slate-200 flex items-center justify-between text-xs">
                        <span class="font-bold text-slate-700 truncate pr-2">${esc(cur.name || 'Tệp PDF')}</span>
                        <a href="${esc(cur.url)}" target="_blank" rel="noopener" class="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-bold shrink-0">Mở PDF toàn màn hình</a>
                    </div>
                </div>`;
        } else if (cur.url) {
            const meta = fileIconMeta(cur.type);
            bodyHtml = `
                <div class="bg-white rounded-2xl p-6 max-w-sm w-full text-center space-y-3 shadow-2xl">
                    <div class="w-16 h-16 mx-auto rounded-2xl border ${meta.cls} flex items-center justify-center">
                        <i class="fas ${meta.icon} text-3xl"></i>
                    </div>
                    <p class="font-black text-slate-800 text-sm break-all">${esc(cur.name || 'Tệp chứng từ')}</p>
                    <a href="${esc(cur.url)}" target="_blank" rel="noopener" download class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black text-xs shadow">
                        <i class="fas fa-download"></i> Tải / Mở Tệp Chứng Từ
                    </a>
                </div>`;
        } else {
            bodyHtml = `
                <div class="bg-white rounded-2xl p-6 max-w-md w-full text-center space-y-2 shadow-2xl">
                    <i class="fas fa-note-sticky text-3xl text-amber-500"></i>
                    <p class="font-bold text-slate-800 text-sm whitespace-pre-wrap break-words">${esc(cur.text || '')}</p>
                </div>`;
        }

        el.innerHTML = `
            <div class="flex items-center justify-between px-4 py-3 text-white bg-slate-950/70 shrink-0">
                <div class="min-w-0 pr-2">
                    <div class="text-xs font-black truncate">${esc(cur.name || cur.text || 'Chứng từ giao dịch')}</div>
                    <div class="text-[10px] text-slate-400">${idx + 1} / ${items.length} chứng từ</div>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    ${cur.url ? `<a href="${esc(cur.url)}" target="_blank" rel="noopener" download class="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5"><i class="fas fa-download"></i><span class="hidden sm:inline">Tải về</span></a>` : ''}
                    <button type="button" onclick="window.SungoProofUploader.closeViewer()" class="w-9 h-9 rounded-full bg-white/15 hover:bg-rose-600 text-white flex items-center justify-center cursor-pointer"><i class="fas fa-times"></i></button>
                </div>
            </div>
            <div class="flex-1 flex items-center justify-center p-3 sm:p-6 relative overflow-hidden" onclick="if(event.target===this) window.SungoProofUploader.closeViewer()">
                ${items.length > 1 ? `
                    <button type="button" onclick="window.SungoProofUploader._stepViewer(-1)" class="absolute left-2 sm:left-4 z-10 w-10 h-10 rounded-full bg-slate-900/75 hover:bg-white hover:text-slate-900 text-white flex items-center justify-center shadow-lg cursor-pointer"><i class="fas fa-chevron-left"></i></button>
                ` : ''}
                ${bodyHtml}
                ${items.length > 1 ? `
                    <button type="button" onclick="window.SungoProofUploader._stepViewer(1)" class="absolute right-2 sm:right-4 z-10 w-10 h-10 rounded-full bg-slate-900/75 hover:bg-white hover:text-slate-900 text-white flex items-center justify-center shadow-lg cursor-pointer"><i class="fas fa-chevron-right"></i></button>
                ` : ''}
            </div>
            ${items.length > 1 ? `
                <div class="flex items-center justify-center gap-2 p-2.5 bg-slate-950/75 overflow-x-auto shrink-0">
                    ${items.map((it, i) => `
                        <button type="button" onclick="window.SungoProofUploader._jumpViewer(${i})"
                                class="w-12 h-12 rounded-lg overflow-hidden border-2 ${i === idx ? 'border-amber-400 scale-105' : 'border-white/20 opacity-60 hover:opacity-100'} shrink-0 bg-slate-800 flex items-center justify-center cursor-pointer transition">
                            ${it.type === 'image' && it.url
                                ? `<img src="${esc(it.url)}" class="w-full h-full object-cover">`
                                : `<i class="fas ${fileIconMeta(it.type).icon} text-white text-sm"></i>`}
                        </button>
                    `).join('')}
                </div>
            ` : ''}
        `;

        el.classList.remove('hidden');
        el.classList.add('flex');
    }

    function openViewer(raw, startIndex = 0) {
        const items = parse(raw);
        if (items.length === 0) return;
        viewerState = { items, index: Number(startIndex) || 0 };
        renderViewer();
    }

    // Encode payload an toàn vào inline onclick attribute
    function renderBadges(raw, opts = {}) {
        const items = parse(raw);
        if (items.length === 0) return '';
        const payloadJson = encodeURIComponent(JSON.stringify(items));
        const maxThumbs = opts.maxThumbs || 3;

        if (items.length === 1 && items[0].type === 'text') {
            return `<span class="inline-flex items-center gap-1 text-[10px] text-slate-500 mt-1"><i class="fas fa-paperclip text-slate-400"></i> ${esc(items[0].text)}</span>`;
        }

        const thumbs = items.slice(0, maxThumbs).map((it, idx) => {
            if (it.type === 'image' && it.url) {
                return `<button type="button" onclick="event.stopPropagation(); window.SungoProofUploader._openEncoded('${payloadJson}', ${idx})" class="w-7 h-7 rounded-md overflow-hidden border border-slate-300 hover:border-blue-500 bg-slate-100 shrink-0 cursor-pointer shadow-2xs" title="Xem ảnh chứng từ"><img src="${esc(it.url)}" loading="lazy" class="w-full h-full object-cover"></button>`;
            }
            const meta = fileIconMeta(it.type);
            return `<button type="button" onclick="event.stopPropagation(); window.SungoProofUploader._openEncoded('${payloadJson}', ${idx})" class="px-1.5 h-7 rounded-md border ${meta.cls} text-[10px] font-black inline-flex items-center gap-1 shrink-0 cursor-pointer" title="${esc(it.name || 'Xem chứng từ')}"><i class="fas ${meta.icon}"></i><span>${meta.tag}</span></button>`;
        }).join('');

        const more = items.length > maxThumbs
            ? `<button type="button" onclick="event.stopPropagation(); window.SungoProofUploader._openEncoded('${payloadJson}', ${maxThumbs})" class="px-1.5 h-7 rounded-md bg-slate-800 text-white text-[10px] font-black shrink-0 cursor-pointer">+${items.length - maxThumbs}</button>`
            : '';

        const countBtn = `<button type="button" onclick="event.stopPropagation(); window.SungoProofUploader._openEncoded('${payloadJson}', 0)" class="text-[10px] font-bold text-blue-600 hover:underline cursor-pointer whitespace-nowrap"><i class="fas fa-paperclip mr-0.5"></i>${items.length} chứng từ</button>`;

        return `<div class="flex items-center flex-wrap gap-1.5 mt-1">${thumbs}${more}${countBtn}</div>`;
    }

    window.SungoProofUploader = {
        parse,
        serialize,
        createWidget,
        getInstance,
        openViewer,
        closeViewer,
        renderBadges,
        _handleFiles: (uid, inputEl) => instances[uid] && instances[uid]._handleFiles(inputEl),
        _removeFromInstance: (uid, idx) => instances[uid] && instances[uid]._remove(idx),
        _toggleLink: (uid) => instances[uid] && instances[uid]._toggleLink(),
        _addLinkFromInstance: (uid) => instances[uid] && instances[uid]._addLink(),
        _openFromInstance: (uid, idx) => {
            if (!instances[uid]) return;
            openViewer(instances[uid].getItems(), idx);
        },
        _openEncoded: (encoded, idx) => {
            try {
                const items = JSON.parse(decodeURIComponent(encoded));
                openViewer(items, idx);
            } catch (_) {}
        },
        _stepViewer: (delta) => {
            const len = (viewerState.items || []).length;
            if (len <= 1) return;
            viewerState.index = (viewerState.index + delta + len) % len;
            renderViewer();
        },
        _jumpViewer: (i) => {
            viewerState.index = i;
            renderViewer();
        }
    };
})();
