/**
 * SUNGO ERP - Zalo CRM Module Controller
 * Quản trị đa tài khoản Zalo cá nhân, chat trực tuyến & tự động nhắc nợ
 */
(function() {
    'use strict';

    const ZaloCRM = {
        state: {
            activeTab: 'chat',
            accountId: 'all',
            filter: 'all',
            tagId: '',
            search: '',
            conversations: [],
            currentConv: null,
            currentCustomer: null,
            messages: [],
            accounts: [],
            tags: [],
            debts: [],
            debtFilter: 'all',
            debtSearch: '',
            settings: null,
            staffList: [],
            socket: null,
            qrPollTimer: null,
            activeQrAccountId: null,
            cannedResponses: [],
            currentCannedCategory: 'all',
            techDocs: [],
            techSearchTimeout: null,
            workplaceChannels: [],
            activeEmojiCategory: 'faces',
            emojis: {
                faces: ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😋', '😎', '🥳', '😏', '🤔', '🫡', '🤝', '👍', '👎', '👏', '🙌', '🫶', '🙏', '❤️', '🔥', '✨', '🎉', '💪', '💯'],
                solar: ['☀️', '⚡', '🔋', '💡', '🛠️', '🔧', '📐', '⚙️', '🔌', '🏢', '🏭', '🏗️', '🏡', '🛡️', '🔍', '🚨', '🛰️', '🌡️', '🔆', '🌍', '🌱', '🚚', '🚛', '📦', '🏷️', '📊', '📈', '📋'],
                money: ['💰', '💵', '💳', '🧾', '📑', '📄', '✍️', '📅', '⏰', '🎯', '🚀', '💎', '💸', '🏧', '🏦', '💹', '🪙', '💼', '📌', '🏷️'],
                logistics: ['📦', '🚚', '🚛', '🛵', '📍', '🏢', '🏭', '🛢️', '⚓', '🚢', '✈️', '🛒', '🏷️', '📬', '📮', '⏳', '⌛', '⏱️', '🛎️'],
                symbols: ['✅', '❌', '⚠️', 'ℹ️', '🔔', '📌', '📍', '💯', '⭐', '🌟', '📞', '☎️', '✉️', '📧', '🌐', '🔒', '🔑', '⏳', '➡️', '⬅️', '✔️', '➕', '➖']
            }
        },

        esc(str) {
            if (str === null || str === undefined) return '';
            return String(str)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
        },

        money(n) {
            return new Intl.NumberFormat('vi-VN').format(Math.round(n || 0)) + ' đ';
        },

        formatDate(s) {
            if (!s) return '';
            const d = new Date(s);
            if (isNaN(d.getTime())) return s;
            return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
        },

        formatTime(s) {
            if (!s) return '';
            const d = new Date(s);
            if (isNaN(d.getTime())) return '';
            const today = new Date().toDateString() === d.toDateString();
            const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
            return today ? timeStr : `${d.getDate()}/${d.getMonth() + 1} ${timeStr}`;
        },

        async api(path, opts = {}) {
            const token = localStorage.getItem('sungo_token') || '';
            opts.headers = opts.headers || {};
            opts.headers['Content-Type'] = 'application/json';
            if (token) opts.headers['Authorization'] = 'Bearer ' + token;
            if (opts.body && typeof opts.body === 'object') opts.body = JSON.stringify(opts.body);

            const res = await fetch('/api/zalo-crm' + path, opts);
            let json = {};
            try { json = await res.json(); } catch(e) {}
            if (!res.ok || !json.success) {
                throw new Error(json.error || 'Có lỗi xảy ra khi gọi API Zalo CRM');
            }
            return json.data;
        },

        async init() {
            console.log('🚀 Khởi tạo phân hệ Zalo CRM Pro...');
            const uStr = localStorage.getItem('sungo_user');
            const user = uStr ? JSON.parse(uStr) : {};
            const role = (user.role || '').toUpperCase();
            const isAdmin = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(role);
            this.state.isAdmin = isAdmin;

            // Ẩn tab quản trị nếu không phải admin
            if (!isAdmin) {
                document.querySelectorAll('.zcrm-admin-only').forEach(el => el.classList.add('hidden'));
            }

            // Kết nối Socket.IO
            this.initSocket();

            // Tải dữ liệu ban đầu
            await Promise.all([
                this.loadAccounts(),
                this.loadTags(),
                this.loadSettings(),
                this.loadCannedResponses()
            ]);

            // Mở tab mặc định
            this.switchTab('chat');

            // Đóng Emoji Picker khi click bên ngoài
            document.addEventListener('click', (e) => {
                const picker = document.getElementById('zcrm-emoji-picker');
                const btn = document.getElementById('zcrm-btn-emoji');
                if (picker && !picker.classList.contains('hidden')) {
                    if (!picker.contains(e.target) && !btn?.contains(e.target)) {
                        picker.classList.add('hidden');
                    }
                }
            });

            // Xử lý responsive tự động khi xoay màn hình hoặc đổi độ phân giải
            window.addEventListener('resize', () => {
                const sidebar = document.getElementById('zcrm-conv-sidebar');
                const chatBox = document.getElementById('zcrm-chat-box');
                const backdrop = document.getElementById('zcrm-drawer-backdrop');
                if (window.innerWidth >= 768) {
                    if (sidebar) sidebar.classList.remove('hidden');
                    if (chatBox) chatBox.classList.remove('hidden');
                    document.body.classList.remove('zcrm-chat-active');
                } else {
                    if (this.state.currentConv && this.state.currentConv.id) {
                        if (sidebar) sidebar.classList.add('hidden');
                        if (chatBox) chatBox.classList.remove('hidden');
                        document.body.classList.add('zcrm-chat-active');
                    } else {
                        if (sidebar) sidebar.classList.remove('hidden');
                        if (chatBox) chatBox.classList.add('hidden');
                        document.body.classList.remove('zcrm-chat-active');
                    }
                }
                if (window.innerWidth >= 1280 && backdrop) {
                    backdrop.classList.add('hidden');
                }
            });

            // Tự động gỡ zcrm-chat-active khi chuyển module khác hoặc nhấn Back trình duyệt
            window.addEventListener('hashchange', () => {
                if (!window.location.hash.startsWith('#zalo-crm')) {
                    document.body.classList.remove('zcrm-chat-active');
                }
            });

            window.addEventListener('popstate', () => {
                if (document.body.classList.contains('zcrm-chat-active') && window.innerWidth < 768) {
                    this.backToConversationsList();
                }
            });

            // Tự động cuộn xuống tin nhắn mới nhất khi bàn phím ảo bật lên trên Mobile
            const chatInput = document.getElementById('zcrm-chat-input');
            if (chatInput) {
                chatInput.addEventListener('focus', () => {
                    setTimeout(() => {
                        const msgBox = document.getElementById('zcrm-messages-list');
                        if (msgBox) msgBox.scrollTop = msgBox.scrollHeight;
                    }, 250);
                });
            }

            // Kiểm tra nếu có yêu cầu mở hội thoại từ CRM khác
            if (window.__zcrm_open_customer_id) {
                const targetId = window.__zcrm_open_customer_id;
                delete window.__zcrm_open_customer_id;
                setTimeout(() => this.selectConversationByCustomerId(targetId), 500);
            }
        },

        initSocket() {
            if (this.state.socket) return;
            const token = localStorage.getItem('sungo_token') || '';
            try {
                if (typeof io !== 'function') return;
                const socket = io(window.location.origin, {
                    auth: { token }
                });
                this.state.socket = socket;

                socket.on('connect', () => {
                    // Kết nối lại sau khi rớt mạng: đồng bộ lại để không sót tin trong lúc mất kết nối
                    if (this._socketWasDown) {
                        this._socketWasDown = false;
                        this.scheduleReloadConversations();
                        const cid = this.state.currentConv?.id;
                        if (cid) this.api(`/conversations/${cid}/messages`).then(ms => {
                            if (this.state.currentConv?.id === cid) { this.state.messages = ms || []; this.renderMessages(); }
                        }).catch(() => {});
                    }
                    const badge = document.getElementById('zcrm-live-badge');
                    if (badge) {
                        badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span> Realtime Đã Kết Nối';
                        badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 flex items-center gap-1';
                    }
                });

                socket.on('disconnect', () => {
                    this._socketWasDown = true;
                    const badge = document.getElementById('zcrm-live-badge');
                    if (badge) {
                        badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-slate-400"></span> Ngoại Tuyến';
                        badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500 flex items-center gap-1';
                    }
                });

                socket.on('new_message', data => {
                    this.onReceiveNewMessage(data);
                });

                socket.on('message_updated', data => {
                    if (data?.message && this.state.messages) {
                        const idx = this.state.messages.findIndex(m => m.id === data.message.id);
                        if (idx !== -1) {
                            this.state.messages[idx] = data.message;
                            this.renderMessages();
                        }
                    }
                });

                socket.on('conversation_updated', () => {
                    this.scheduleReloadConversations();
                });

                // Tin nhân viên vừa gửi nhưng worker không gửi được → gỡ tin tạm khỏi khung chat
                socket.on('message_failed', data => {
                    if (!data?.messageId || !this.state.messages) return;
                    const before = this.state.messages.length;
                    this.state.messages = this.state.messages.filter(m => m.id !== data.messageId);
                    if (this.state.messages.length !== before) this.renderMessages();
                });

                // Sự kiện quá lớn nên chỉ báo làm mới
                socket.on('zalo_refresh', () => {
                    this.scheduleReloadConversations();
                    const cid = this.state.currentConv?.id;
                    if (cid) this.api(`/conversations/${cid}/messages`).then(ms => {
                        if (this.state.currentConv?.id === cid) { this.state.messages = ms || []; this.renderMessages(); }
                    }).catch(() => {});
                });

                socket.on('message_recalled', data => {
                    this.onMessageRecalled(data);
                });

                socket.on('staff_chat_collision', data => {
                    if (this.state.currentConv && this.state.currentConv.id === data.conversationId) {
                        const banner = document.getElementById('zcrm-collision-banner');
                        const text = document.getElementById('zcrm-collision-text');
                        if (banner && text) {
                            text.innerText = `${data.staff.name} đang xem và soạn tin nhắn trong hội thoại này!`;
                            banner.classList.remove('hidden');
                        }
                    }
                });

                socket.on('account_updated', () => {
                    this.loadAccounts();
                });

                socket.on('system_notification', data => {
                    if (window.SungoToast) {
                        window.SungoToast(data.title + ': ' + data.message, data.type === 'error' ? 'error' : 'info');
                    }
                });
            } catch(e) {
                console.warn('Socket.IO init warning:', e.message);
            }
        },

        switchTab(tabId) {
            this.state.activeTab = tabId;
            document.body.classList.remove('zcrm-chat-active');
            if (window.innerWidth < 768 && tabId === 'chat' && !this.state.currentConv) {
                const sidebar = document.getElementById('zcrm-conv-sidebar');
                const chatBox = document.getElementById('zcrm-chat-box');
                if (sidebar) sidebar.classList.remove('hidden');
                if (chatBox) chatBox.classList.add('hidden');
            }
            document.querySelectorAll('.zcrm-view').forEach(el => el.classList.add('hidden'));
            document.querySelectorAll('.zcrm-nav-btn').forEach(btn => {
                btn.classList.remove('border-blue-600', 'text-blue-600', 'active');
                btn.classList.add('border-transparent', 'text-slate-500');
            });

            const activeBtn = document.getElementById(`zcrm-tab-${tabId}`);
            if (activeBtn) {
                activeBtn.classList.remove('border-transparent', 'text-slate-500');
                activeBtn.classList.add('border-blue-600', 'text-blue-600', 'active');
                if (typeof activeBtn.scrollIntoView === 'function') {
                    activeBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
                }
            }

            const activeView = document.getElementById(`zcrm-view-${tabId}`);
            if (activeView) activeView.classList.remove('hidden');

            if (tabId === 'chat') {
                this.loadConversations();
            } else if (tabId === 'debts') {
                this.loadDebts();
            } else if (tabId === 'accounts') {
                this.renderAccountsGrid();
            } else if (tabId === 'staff') {
                this.loadStaff();
            } else if (tabId === 'audit') {
                this.loadAuditLogs();
            }
        },

        changeAccount(accId) {
            this.state.accountId = accId;
            if (this.state.activeTab === 'chat') this.loadConversations();
            else if (this.state.activeTab === 'debts') this.loadDebts();
        },

        /* ==================== ACCOUNTS ==================== */
        async loadAccounts() {
            try {
                const accounts = await this.api('/accounts');
                this.state.accounts = accounts || [];

                const sel = document.getElementById('zcrm-account-select');
                if (sel) {
                    let html = '<option value="all">🌐 Tất cả tài khoản Zalo</option>';
                    this.state.accounts.forEach(a => {
                        const st = a.status === 'connected' ? '🟢' : '⚪';
                        html += `<option value="${a.id}">${st} ${this.esc(a.name)} (${a.phone || 'Chưa có SĐT'})</option>`;
                    });
                    sel.innerHTML = html;
                    sel.value = this.state.accountId;
                }

                if (this.state.activeTab === 'accounts') {
                    this.renderAccountsGrid();
                }
            } catch(e) {
                console.error('loadAccounts error:', e.message);
            }
        },

        renderAccountsGrid() {
            const grid = document.getElementById('zcrm-accounts-grid');
            if (!grid) return;
            if (!this.state.accounts.length) {
                grid.innerHTML = `
                    <div class="col-span-full py-16 text-center text-slate-400 bg-white rounded-2xl border border-slate-200">
                        <i class="fas fa-qrcode text-4xl mb-3 text-blue-500"></i>
                        <p class="font-bold text-slate-700">Chưa có tài khoản Zalo nào được kết nối</p>
                        <p class="text-xs text-slate-400 mt-1">Bấm nút "Kết Nối Tài Khoản Mới" để quét mã QR bằng ứng dụng Zalo trên điện thoại.</p>
                    </div>
                `;
                return;
            }

            let html = '';
            this.state.accounts.forEach(a => {
                const isOnline = a.status === 'connected';
                const statusBadge = isOnline
                    ? '<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700"><i class="fas fa-circle text-[8px] mr-1"></i>Đang hoạt động</span>'
                    : '<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-500"><i class="fas fa-circle text-[8px] mr-1"></i>Ngắt kết nối</span>';

                const avatarSrc = a.avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(a.name);

                html += `
                    <div class="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between space-y-4">
                        <div class="flex items-start justify-between gap-3">
                            <div class="flex items-center gap-3">
                                <img src="${avatarSrc}" class="w-12 h-12 rounded-2xl object-cover border border-slate-200" alt="">
                                <div>
                                    <h4 class="font-black text-slate-900 text-sm">${this.esc(a.name)}</h4>
                                    <p class="text-xs text-slate-500 font-mono">${this.esc(a.phone || 'Chưa cập nhật SĐT')}</p>
                                    <p class="text-[10px] text-blue-600 font-semibold mt-0.5"><i class="fas fa-user-shield text-[9px] mr-1"></i>Chủ TK: ${this.esc(a.owner_name || 'Admin')}</p>
                                </div>
                            </div>
                            ${statusBadge}
                        </div>

                        <div class="grid grid-cols-2 gap-2 text-center py-2 bg-slate-50 rounded-xl border border-slate-100 text-xs">
                            <div>
                                <p class="text-[10px] text-slate-400 uppercase font-black">Khách hàng</p>
                                <p class="text-sm font-black text-slate-800">${a.customer_count || 0}</p>
                            </div>
                            <div>
                                <p class="text-[10px] text-slate-400 uppercase font-black">Chưa đọc</p>
                                <p class="text-sm font-black text-red-500">${a.unread_chats || 0}</p>
                            </div>
                        </div>

                        <div class="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                            <button onclick="window.ZaloCRM.renameAccount('${a.id}', '${this.esc(a.name)}')" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold transition cursor-pointer">
                                <i class="fas fa-edit mr-1"></i>Đổi tên
                            </button>
                            <button onclick="window.ZaloCRM.openQRModal('${a.id}')" class="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-600 text-xs font-bold transition cursor-pointer">
                                <i class="fas fa-arrows-rotate mr-1"></i>Kết nối lại
                            </button>
                            <button onclick="window.ZaloCRM.disconnectAccount('${a.id}')" class="px-3 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 text-xs font-bold transition cursor-pointer">
                                <i class="fas fa-power-off mr-1"></i>Ngắt
                            </button>
                        </div>
                    </div>
                `;
            });
            grid.innerHTML = html;
        },

        /* ==================== QR LOGIN ==================== */
        async openQRModal(accountId = null) {
            this.state.activeQrAccountId = accountId;
            const modal = document.getElementById('zcrm-modal-qr');
            const img = document.getElementById('zcrm-qr-image');
            const loading = document.getElementById('zcrm-qr-loading');
            const statusEl = document.getElementById('zcrm-qr-status');

            if (!modal) return;
            modal.classList.remove('hidden');
            img.classList.add('hidden');
            loading.classList.remove('hidden');
            statusEl.innerText = 'Đang khởi tạo mã QR từ Zalo...';

            try {
                const res = await this.api('/accounts/qr', {
                    method: 'POST',
                    body: { accountId }
                });
                const accId = res.accountId;
                this.state.activeQrAccountId = accId;
                this.startQRPoll(accId);
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi tạo mã QR: ' + e.message);
                this.closeQRModal();
            }
        },

        startQRPoll(accountId) {
            this.stopQRPoll();
            const poll = async () => {
                try {
                    const st = await this.api(`/accounts/${accountId}/login-state`);
                    const img = document.getElementById('zcrm-qr-image');
                    const loading = document.getElementById('zcrm-qr-loading');
                    const statusEl = document.getElementById('zcrm-qr-status');

                    if (!document.getElementById('zcrm-modal-qr') || document.getElementById('zcrm-modal-qr').classList.contains('hidden')) {
                        this.stopQRPoll();
                        return;
                    }

                    if (st.qr) {
                        img.src = st.qr;
                        img.classList.remove('hidden');
                        loading.classList.add('hidden');
                        statusEl.innerText = 'Quét mã QR bằng Zalo trên điện thoại';
                        statusEl.className = 'text-xs font-bold text-blue-600 py-1 px-3 rounded-full bg-blue-50 inline-block';
                    }

                    if (st.status === 'scanned') {
                        statusEl.innerText = `Đã quét! Vui lòng bấm "Đăng nhập" trên máy ${st.scannedName || 'của bạn'}`;
                        statusEl.className = 'text-xs font-bold text-amber-700 py-1 px-3 rounded-full bg-amber-50 inline-block animate-pulse';
                    }

                    if (st.status === 'connected') {
                        statusEl.innerText = '🎉 Đăng nhập thành công!';
                        statusEl.className = 'text-xs font-bold text-emerald-700 py-1 px-3 rounded-full bg-emerald-50 inline-block';
                        this.stopQRPoll();
                        setTimeout(() => {
                            this.closeQRModal();
                            this.loadAccounts();
                            window.ZaloCRM.toastAuto('✅ Kết nối tài khoản Zalo thành công!');
                        }, 1200);
                        return;
                    }

                    if (st.status === 'expired' || st.status === 'declined' || st.status === 'failed') {
                        statusEl.innerText = '❌ ' + (st.error || 'Mã QR đã hết hạn.');
                        statusEl.className = 'text-xs font-bold text-red-600 py-1 px-3 rounded-full bg-red-50 inline-block';
                        this.stopQRPoll();
                        return;
                    }

                    this.state.qrPollTimer = setTimeout(poll, 1500);
                } catch(e) {
                    this.state.qrPollTimer = setTimeout(poll, 3000);
                }
            };
            poll();
        },

        stopQRPoll() {
            if (this.state.qrPollTimer) {
                clearTimeout(this.state.qrPollTimer);
                this.state.qrPollTimer = null;
            }
        },

        closeQRModal() {
            this.stopQRPoll();
            const modal = document.getElementById('zcrm-modal-qr');
            if (modal) modal.classList.add('hidden');
        },

        restartQR() {
            this.openQRModal(this.state.activeQrAccountId);
        },

        async renameAccount(accountId, oldName) {
            const name = prompt('Nhập tên gợi nhớ mới cho tài khoản Zalo:', oldName);
            if (!name || name.trim() === oldName) return;
            try {
                await this.api(`/accounts/${accountId}/rename`, {
                    method: 'POST',
                    body: { name: name.trim() }
                });
                this.loadAccounts();
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi: ' + e.message);
            }
        },

        async disconnectAccount(accountId) {
            if (!confirm('Bạn có chắc chắn muốn ngắt kết nối tài khoản Zalo này? Lịch sử tin nhắn và công nợ vẫn được giữ nguyên.')) return;
            try {
                await this.api(`/accounts/${accountId}/disconnect`, { method: 'POST' });
                this.loadAccounts();
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi: ' + e.message);
            }
        },

        /* ==================== CONVERSATIONS & CHAT ==================== */
        setFilter(filter, btn) {
            this.state.filter = filter;
            document.querySelectorAll('.zcrm-chip').forEach(c => {
                c.classList.remove('bg-blue-600', 'text-white', 'font-bold', 'active');
                c.classList.add('bg-slate-100', 'text-slate-600', 'font-medium');
            });
            if (btn) {
                btn.classList.remove('bg-slate-100', 'text-slate-600', 'font-medium');
                btn.classList.add('bg-blue-600', 'text-white', 'font-bold', 'active');
            }
            this.loadConversations();
        },

        async loadTags() {
            try {
                const tags = await this.api('/tags');
                this.state.tags = tags || [];
                const sel = document.getElementById('zcrm-tag-filter');
                if (sel) {
                    let html = '<option value="">-- Lọc theo nhãn khách hàng --</option>';
                    this.state.tags.forEach(t => {
                        html += `<option value="${t.id}">${this.esc(t.name)}</option>`;
                    });
                    sel.innerHTML = html;
                }
            } catch(e) {}
        },

        async loadConversations(showLoader = true) {
            const listEl = document.getElementById('zcrm-conv-list');
            if (showLoader && listEl && !this.state.conversations.length) {
                listEl.innerHTML = '<div class="p-8 text-center text-slate-400 text-xs"><i class="fas fa-spinner fa-spin text-lg mb-2"></i><br>Đang tải hội thoại Zalo...</div>';
            }

            try {
                const tagSel = document.getElementById('zcrm-tag-filter');
                const tagId = tagSel ? tagSel.value : '';
                const search = (document.getElementById('zcrm-chat-search')?.value || '').trim();

                const qs = new URLSearchParams({
                    filter: this.state.filter,
                    zaloAccountId: this.state.accountId,
                    tagId: tagId,
                    search: search
                });

                const data = await this.api('/conversations?' + qs.toString());
                this.state.conversations = data || [];
                this.renderConversationsList();
            } catch(e) {
                if (listEl) listEl.innerHTML = `<div class="p-6 text-center text-red-500 text-xs font-bold">Lỗi tải hội thoại: ${this.esc(e.message)}</div>`;
            }
        },

        filterConversations() {
            clearTimeout(this._searchTimer);
            this._searchTimer = setTimeout(() => this.loadConversations(false), 300);
        },

        renderConversationsList() {
            const listEl = document.getElementById('zcrm-conv-list');
            const countEl = document.getElementById('zcrm-conv-count');
            const unreadPill = document.getElementById('zcrm-unread-pill');
            const navUnread = document.getElementById('zcrm-nav-unread');

            if (!listEl) return;
            if (countEl) countEl.innerText = this.state.conversations.length;

            let totalUnread = 0;
            this.state.conversations.forEach(c => {
                totalUnread += (c.unread_count || 0);
            });

            if (unreadPill) {
                if (totalUnread > 0) {
                    unreadPill.innerText = totalUnread;
                    unreadPill.classList.remove('hidden');
                } else {
                    unreadPill.classList.add('hidden');
                }
            }

            if (navUnread) {
                if (totalUnread > 0) {
                    navUnread.innerText = totalUnread;
                    navUnread.classList.remove('hidden');
                } else {
                    navUnread.classList.add('hidden');
                }
            }

            if (!this.state.conversations.length) {
                listEl.innerHTML = `
                    <div class="p-8 text-center text-slate-400 text-xs">
                        <i class="fas fa-inbox text-3xl mb-2 text-slate-300"></i>
                        <p class="font-bold text-slate-600">Không tìm thấy hội thoại nào</p>
                        <p class="text-[11px] text-slate-400 mt-1">Khi khách nhắn tin đến Zalo, hội thoại sẽ lập tức xuất hiện tại đây.</p>
                    </div>
                `;
                return;
            }

            let html = '';
            this.state.conversations.forEach(c => {
                const isActive = this.state.currentConv && this.state.currentConv.id === c.conversation_id;
                const hasUnread = (c.unread_count || 0) > 0;
                const activeClass = isActive ? 'bg-blue-50/80 border-l-4 border-blue-600' : 'hover:bg-slate-50';
                const avatarSrc = c.customer_avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(c.customer_name);

                let tagsBadges = '';
                if (Array.isArray(c.tags)) {
                    c.tags.slice(0, 2).forEach(t => {
                        tagsBadges += `<span class="px-1.5 py-0.2 rounded text-[9px] font-bold" style="background:${t.bg_color};color:${t.color}">${this.esc(t.name)}</span>`;
                    });
                }

                html += `
                    <div onclick="window.ZaloCRM.selectConversation('${c.conversation_id}', '${c.customer_id}')" class="p-3.5 flex items-start gap-3 cursor-pointer transition ${activeClass}">
                        <div class="relative shrink-0">
                            <img src="${avatarSrc}" class="w-11 h-11 rounded-full object-cover border border-slate-200" alt="">
                            ${hasUnread ? `<span class="w-2.5 h-2.5 rounded-full bg-red-500 border-2 border-white absolute top-0 right-0"></span>` : ''}
                        </div>
                        <div class="flex-1 min-w-0">
                            <div class="flex items-center justify-between gap-1 mb-0.5">
                                <h4 class="font-bold text-xs truncate text-slate-900 ${hasUnread ? 'font-black' : ''}">${this.esc(c.customer_name)}</h4>
                                <span class="text-[10px] text-slate-400 whitespace-nowrap shrink-0">${this.formatTime(c.last_message_time)}</span>
                            </div>
                            <p class="text-[11px] truncate text-slate-500 ${hasUnread ? 'font-bold text-slate-900' : ''}">${this.esc(c.last_message || 'Chưa có tin nhắn')}</p>
                            
                            <div class="flex items-center justify-between gap-1 mt-1.5">
                                <div class="flex items-center gap-1 overflow-hidden truncate">
                                    ${c.erp_customer_code ? `<span class="px-1.5 py-0.2 rounded text-[9px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">ERP: ${this.esc(c.erp_customer_code)}</span>` : ''}
                                    ${tagsBadges}
                                    ${c.active_debts_count > 0 ? `<span class="px-1.5 py-0.2 rounded text-[9px] font-black bg-amber-100 text-amber-800"><i class="fas fa-coins text-[8px] mr-0.5"></i>Nợ: ${this.money(c.total_debt_amount)}</span>` : ''}
                                </div>
                                ${hasUnread ? `<span class="px-1.5 py-0.2 rounded-full bg-red-500 text-white font-black text-[9px] shrink-0">${c.unread_count}</span>` : ''}
                            </div>
                        </div>
                    </div>
                `;
            });
            listEl.innerHTML = html;
        },

        backToConversationsList() {
            this.state.currentConv = null;
            const sidebar = document.getElementById('zcrm-conv-sidebar');
            const chatBox = document.getElementById('zcrm-chat-box');
            if (sidebar) sidebar.classList.remove('hidden');
            if (chatBox) {
                if (window.innerWidth < 768) {
                    chatBox.classList.add('hidden');
                } else {
                    chatBox.classList.remove('hidden');
                }
            }
            this.closeCustomerDrawer();
            document.body.classList.remove('zcrm-chat-active');
        },

        async selectConversation(convId, customerId) {
            const conv = this.state.conversations.find(c => c.conversation_id === convId);
            this.state.currentConv = conv ? { id: convId, ...conv } : { id: convId, customer_id: customerId };

            // Chuyển view sang khung chat trên Mobile
            const sidebar = document.getElementById('zcrm-conv-sidebar');
            const chatBox = document.getElementById('zcrm-chat-box');
            if (window.innerWidth < 768) {
                if (sidebar) sidebar.classList.add('hidden');
                if (chatBox) chatBox.classList.remove('hidden');
                document.body.classList.add('zcrm-chat-active');
                try {
                    window.history.pushState({ zcrmChat: true, convId }, '');
                } catch(e) {}
            } else {
                if (sidebar) sidebar.classList.remove('hidden');
                if (chatBox) chatBox.classList.remove('hidden');
                document.body.classList.remove('zcrm-chat-active');
            }

            // Ẩn panel empty, hiện chat
            document.getElementById('zcrm-chat-empty')?.classList.add('hidden');
            document.getElementById('zcrm-chat-panel')?.classList.remove('hidden');

            // Cập nhật header chat
            if (conv) {
                document.getElementById('zcrm-chat-name').innerText = conv.customer_name;
                document.getElementById('zcrm-chat-phone').innerText = conv.customer_phone || 'Chưa có SĐT';
                document.getElementById('zcrm-chat-avatar').src = conv.customer_avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(conv.customer_name);
                document.getElementById('zcrm-chat-account-tag').innerText = conv.zalo_account_name || 'Zalo';
            }

            // Ẩn collision banner
            document.getElementById('zcrm-collision-banner')?.classList.add('hidden');

            // Báo cho các nhân viên khác chống dẫm chân
            if (this.state.socket) {
                this.state.socket.emit('staff_active_chat', { conversationId: convId });
            }

            // Tải tin nhắn & hồ sơ chi tiết
            await Promise.all([
                this.loadMessages(convId),
                this.loadCustomerDetails(customerId)
            ]);

            this.renderConversationsList();
        },

        selectConversationByCustomerId(custId) {
            const found = this.state.conversations.find(c => c.customer_id === custId);
            if (found) {
                this.selectConversation(found.conversation_id, custId);
            }
        },

        async loadMessages(convId) {
            const msgBox = document.getElementById('zcrm-messages-list');
            if (msgBox) msgBox.innerHTML = '<div class="py-12 text-center text-slate-400 text-xs"><i class="fas fa-spinner fa-spin mr-1"></i>Đang tải tin nhắn...</div>';
            try {
                const messages = await this.api(`/conversations/${convId}/messages`);
                // Người dùng đã chuyển sang hội thoại khác trong lúc chờ → bỏ kết quả cũ, tránh ghi đè nhầm
                if (this.state.currentConv && this.state.currentConv.id !== convId) return;
                this.state.messages = messages || [];
                this.renderMessages();
            } catch(e) {
                if (msgBox) msgBox.innerHTML = `<div class="p-4 text-center text-red-500 text-xs">Lỗi: ${this.esc(e.message)}</div>`;
            }
        },

        formatContent(content, isStaff = false) {
            if (!content) return '';
            const escaped = this.esc(content);
            const linked = escaped.replace(/(https?:\/\/[^\s<]+)/g, (url) => {
                const linkClass = isStaff 
                    ? 'underline text-blue-200 hover:text-white font-bold break-all' 
                    : 'underline text-blue-600 hover:text-blue-800 font-bold break-all';
                return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="${linkClass}"><i class="fas fa-arrow-up-right-from-square text-[10px] mr-0.5"></i>${url}</a>`;
            });
            return linked.replace(/\n/g, '<br>');
        },

        getFileIcon(name) {
            const ext = String(name || '').split('.').pop().toLowerCase();
            if (['pdf'].includes(ext)) return 'fas fa-file-pdf text-red-500';
            if (['xls', 'xlsx', 'csv'].includes(ext)) return 'fas fa-file-excel text-emerald-600';
            if (['doc', 'docx'].includes(ext)) return 'fas fa-file-word text-blue-600';
            if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return 'fas fa-file-zipper text-amber-500';
            if (['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext)) return 'fas fa-file-image text-purple-500';
            return 'fas fa-file-lines text-slate-500';
        },

        formatFileSize(bytes) {
            if (!bytes || isNaN(bytes)) return '';
            const b = Number(bytes);
            if (b < 1024) return b + ' B';
            if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
            return (b / (1024 * 1024)).toFixed(1) + ' MB';
        },

        // Thay thế alert() chặn màn hình bằng thông báo nổi tự tắt; tự nhận loại theo nội dung
        toastAuto(msg) {
            const text = String(msg == null ? '' : msg);
            const type = /^\s*(✅|✓)/.test(text) ? 'success' : (/lỗi|không thể|thất bại|không có quyền|hết hạn/i.test(text) ? 'error' : 'info');
            this.showToast(text.replace(/^\s*(✅|✓)\s*/, ''), type);
        },

        showToast(msg, type = 'info') {
            const toast = document.createElement('div');
            const bg = type === 'success' ? 'bg-emerald-600' : (type === 'error' ? 'bg-red-600' : 'bg-slate-800');
            toast.className = `fixed bottom-5 right-5 z-[9999] px-4 py-2.5 rounded-2xl text-white text-xs font-bold shadow-xl flex items-center gap-2 ${bg} animate-in fade-in slide-in-from-bottom-4 duration-200`;
            const icon = type === 'success' ? 'fa-check-circle' : (type === 'error' ? 'fa-exclamation-circle' : 'fa-info-circle');
            toast.innerHTML = `<i class="fas ${icon}"></i> <span>${this.esc(msg)}</span>`;
            document.body.appendChild(toast);
            setTimeout(() => {
                toast.classList.add('opacity-0', 'transition', 'duration-300');
                setTimeout(() => toast.remove(), 300);
            }, 3000);
        },

        renderMessages() {
            const msgBox = document.getElementById('zcrm-messages-list');
            if (!msgBox) return;
            if (!this.state.messages.length) {
                msgBox.innerHTML = '<div class="py-12 text-center text-slate-400 text-xs"><i class="far fa-comments text-2xl mb-1"></i><p>Chưa có tin nhắn trong hội thoại này</p></div>';
                return;
            }

            let html = '';
            this.state.messages.forEach(m => {
                const isStaff = m.sender_type === 'staff';
                const isRecall = m.is_recalled === 1;
                const isDebtReminder = m.message_type === 'debt_reminder';
                const isErpDoc = m.message_type === 'erp_doc' || (m.content && m.content.includes('─────────────────────────────'));
                
                const isVideo = m.message_type === 'video' || (m.attachment_url && /\.(mp4|webm|mov|m4v|avi|mkv)(\?.*)?$/i.test(m.attachment_url));
                const isAudio = !isVideo && (m.message_type === 'audio' || m.message_type === 'voice' || (m.attachment_url && /\.(mp3|wav|ogg|m4a|aac)(\?.*)?$/i.test(m.attachment_url)));
                const isImage = !isVideo && !isAudio && (m.message_type === 'image' || (m.attachment_url && /\.(jpg|jpeg|png|webp|gif|bmp)(\?.*)?$/i.test(m.attachment_url)));
                const isPdf = (m.attachment_url && /\.pdf(\?.*)?$/i.test(m.attachment_url)) || (m.attachment_name && /\.pdf$/i.test(m.attachment_name));
                const isFile = !isVideo && !isAudio && !isImage && (m.message_type === 'file' || !!m.attachment_url);

                const isStoredLocally = m.is_synced === 1 || (m.attachment_url && m.attachment_url.startsWith('/uploads/'));
                const hasRemoteMedia = m.attachment_url && /^https?:\/\//i.test(m.attachment_url);

                let bubbleClass = '';
                if (isDebtReminder) {
                    bubbleClass = 'bg-amber-50 border border-amber-300 text-amber-950 font-medium';
                } else if (isErpDoc) {
                    bubbleClass = isStaff 
                        ? 'bg-slate-900 border border-slate-700 text-slate-100 shadow-md' 
                        : 'bg-slate-50 border border-slate-300 text-slate-900 shadow-md';
                } else if (isStaff) {
                    bubbleClass = 'bg-blue-600 text-white';
                } else {
                    bubbleClass = 'bg-white border border-slate-200 text-slate-800';
                }

                // Huy hiệu lưu trữ vĩnh viễn
                const storageBadge = m.attachment_url ? `
                    <div class="flex items-center gap-1.5 mt-1 text-[10px]">
                        ${isStoredLocally ? `
                            <span class="inline-flex items-center text-emerald-600 ${isStaff ? 'bg-blue-900/60 text-emerald-300 border border-emerald-400/30' : 'bg-emerald-50 border border-emerald-200'} px-1.5 py-0.5 rounded font-bold" title="Tập tin đã được lưu trữ vĩnh viễn trên máy chủ">
                                <i class="fas fa-database text-[9px] mr-1"></i>Đã lưu hệ thống
                            </span>
                        ` : (hasRemoteMedia ? `
                            <button type="button" onclick="window.ZaloCRM.syncMessageMedia('${m.id}')" class="inline-flex items-center text-blue-600 ${isStaff ? 'bg-white text-blue-700' : 'bg-blue-50 hover:bg-blue-100'} px-1.5 py-0.5 rounded font-bold border border-blue-200 transition cursor-pointer" title="Tải về lưu vĩnh viễn vào bộ nhớ hệ thống">
                                <i class="fas fa-cloud-arrow-down text-[9px] mr-1"></i>Lưu về máy chủ
                            </button>
                        ` : '')}
                        ${m.attachment_size ? `<span class="opacity-75 font-mono text-[9px]">${this.formatFileSize(m.attachment_size)}</span>` : ''}
                    </div>
                ` : '';

                let bodyHtml = '';
                if (isRecall) {
                    bodyHtml = `<span class="block text-[10px] text-red-500 font-bold mb-0.5"><i class="fas fa-undo mr-1"></i>[Tin nhắn đã được thu hồi]</span>`;
                } else {
                    if (isDebtReminder) {
                        bodyHtml += '<div class="flex items-center gap-1 text-amber-700 font-bold mb-1 text-[11px]"><i class="fas fa-bell"></i> THÔNG BÁO NHẮC CÔNG NỢ</div>';
                    }

                    // 1. Render Hình Ảnh
                    if (isImage && m.attachment_url) {
                        bodyHtml += `
                            <div class="space-y-1 mb-1.5">
                                <div class="rounded-xl overflow-hidden cursor-pointer max-w-xs border border-black/10 shadow-xs hover:opacity-95 transition" onclick="window.ZaloCRM.openImageLightbox('${this.esc(m.attachment_url)}')">
                                    <img src="${this.esc(m.attachment_url)}" class="w-full max-h-72 object-cover" loading="lazy" alt="Ảnh Zalo">
                                </div>
                                ${storageBadge}
                            </div>
                        `;
                    }

                    // 2. Render Video trực tiếp
                    if (isVideo && m.attachment_url) {
                        bodyHtml += `
                            <div class="space-y-1 mb-1.5 max-w-xs">
                                <div class="rounded-xl overflow-hidden bg-black border border-black/20 shadow-md">
                                    <video controls playsinline preload="metadata" class="w-full max-h-72 bg-black">
                                        <source src="${this.esc(m.attachment_url)}" type="video/mp4">
                                        Trình duyệt không hỗ trợ xem video.
                                    </video>
                                </div>
                                ${storageBadge}
                            </div>
                        `;
                    }

                    // 3. Render Audio / Tin nhắn thoại
                    if (isAudio && m.attachment_url) {
                        bodyHtml += `
                            <div class="space-y-1 mb-1.5">
                                <div class="flex items-center gap-2 p-2 rounded-xl ${isStaff ? 'bg-blue-700/60' : 'bg-slate-100'} border border-slate-200">
                                    <div class="w-7 h-7 rounded-full bg-white text-blue-600 flex items-center justify-center text-xs shrink-0 shadow-2xs">
                                        <i class="fas fa-microphone"></i>
                                    </div>
                                    <audio controls preload="metadata" class="w-full max-w-[210px] h-8" src="${this.esc(m.attachment_url)}"></audio>
                                </div>
                                ${storageBadge}
                            </div>
                        `;
                    }

                    // 4. Render PDF & Tệp tin
                    if (isFile && m.attachment_url) {
                        bodyHtml += `
                            <div class="space-y-1 mb-1.5">
                                <div class="flex items-center gap-2.5 p-2.5 rounded-xl ${isStaff ? 'bg-blue-700/60 border border-blue-400/30' : 'bg-slate-100 border border-slate-200'}">
                                    <div class="w-9 h-9 rounded-lg bg-white shadow-2xs flex items-center justify-center shrink-0 text-lg">
                                        <i class="${this.getFileIcon(m.attachment_name || m.content)}"></i>
                                    </div>
                                    <div class="min-w-0 flex-1">
                                        <div class="font-bold text-xs truncate" title="${this.esc(m.attachment_name || m.content)}">${this.esc(m.attachment_name || m.content)}</div>
                                        <div class="text-[10px] opacity-75">${this.formatFileSize(m.attachment_size)}</div>
                                    </div>
                                    <div class="flex items-center gap-1 shrink-0">
                                        ${isPdf ? `
                                            <button type="button" data-url="${this.esc(m.attachment_url)}" data-name="${this.esc(m.attachment_name || 'Tài liệu PDF')}" data-size="${this.formatFileSize(m.attachment_size)}" onclick="window.ZaloCRM.handleOpenPdf(this)" class="p-2 rounded-lg bg-white/30 hover:bg-white/50 text-xs transition cursor-pointer font-bold" title="Xem trước PDF trực tiếp">
                                                <i class="fas fa-eye"></i>
                                            </button>
                                        ` : ''}
                                        <a href="${this.esc(m.attachment_url)}" target="_blank" download class="p-2 rounded-lg bg-white/20 hover:bg-white/30 transition text-xs shrink-0" title="Tải xuống tập tin">
                                            <i class="fas fa-download"></i>
                                        </a>
                                    </div>
                                </div>
                                ${storageBadge}
                            </div>
                        `;
                    }

                    if (m.content && (!isFile || m.content !== m.attachment_name)) {
                        bodyHtml += `<div class="break-words leading-relaxed">${this.formatContent(m.content, isStaff)}</div>`;
                    }
                }

                // Thanh hành động & metadata (thời gian, chia sẻ workplace)
                const metaHtml = `
                    <div class="flex items-center gap-1.5 ${isStaff ? 'justify-end mr-1' : 'justify-start ml-1'} text-[10px] text-slate-400 font-semibold flex-wrap">
                        <span>${this.esc(m.sender_name || (isStaff ? 'Nhân viên' : 'Khách hàng'))} · ${this.formatTime(m.created_at)}</span>
                        ${m.workplace_shared_at ? `
                            <span class="text-[9px] text-indigo-600 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded font-bold flex items-center gap-0.5" title="Đã chia sẻ sang Workplace">
                                <i class="fas fa-share-nodes text-[8px]"></i> Đã gửi Workplace
                            </span>
                        ` : ''}
                        <button type="button" onclick="window.ZaloCRM.openShareToWorkplaceModal('${m.id}')" title="Chia sẻ tin nhắn sang Workplace" class="p-1 text-slate-400 hover:text-indigo-600 transition text-[11px] cursor-pointer">
                            <i class="fas fa-share-nodes"></i>
                        </button>
                    </div>
                `;

                if (isStaff) {
                    html += `
                        <div class="flex flex-col items-end space-y-1">
                            ${metaHtml}
                            <div class="max-w-[85%] sm:max-w-md p-3 rounded-2xl rounded-tr-none ${bubbleClass} text-xs sm:text-sm shadow-xs break-words">
                                ${bodyHtml}
                            </div>
                        </div>
                    `;
                } else {
                    html += `
                        <div class="flex flex-col items-start space-y-1">
                            ${metaHtml}
                            <div class="max-w-[85%] sm:max-w-md p-3 rounded-2xl rounded-tl-none ${bubbleClass} text-xs sm:text-sm shadow-xs break-words">
                                ${bodyHtml}
                            </div>
                        </div>
                    `;
                }
            });

            msgBox.innerHTML = html;
            msgBox.scrollTop = msgBox.scrollHeight;
            setTimeout(() => {
                if (msgBox) msgBox.scrollTop = msgBox.scrollHeight;
            }, 60);
        },

        // Gom nhiều sự kiện dồn dập thành 1 lần tải danh sách
        scheduleReloadConversations() {
            clearTimeout(this._reloadConvTimer);
            this._reloadConvTimer = setTimeout(() => this.loadConversations(false), 400);
        },

        onReceiveNewMessage(data) {
            // Nếu đang xem đúng hội thoại này -> render thêm tin nhắn và cuộn xuống
            if (this.state.currentConv && this.state.currentConv.id === data.conversationId && data.message) {
                // Tránh hiện trùng: tin của chính mình đã có sẵn sau khi gửi (cùng id) → thay thế thay vì thêm
                const idx = this.state.messages.findIndex(m => m.id === data.message.id);
                if (idx === -1) this.state.messages.push(data.message);
                else this.state.messages[idx] = data.message;
                this.renderMessages();
            }
            this.scheduleReloadConversations();
        },

        onMessageRecalled(data) {
            const found = this.state.messages.find(m => m.id === data.messageId);
            if (found) {
                found.is_recalled = 1;
                this.renderMessages();
            }
        },

        handleInputKeydown(e) {
            const dropdown = document.getElementById('zcrm-shortcut-dropdown');
            const isDropdownOpen = dropdown && !dropdown.classList.contains('hidden');

            if (isDropdownOpen && (e.key === 'Tab' || e.key === 'Enter')) {
                const firstItem = dropdown.querySelector('.zcrm-shortcut-item');
                if (firstItem) {
                    e.preventDefault();
                    firstItem.click();
                    return;
                }
            }

            if (e.key === 'Escape' && isDropdownOpen) {
                dropdown.classList.add('hidden');
                return;
            }

            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                this.sendMessage(e);
            }
        },

        handleChatInput(e) {
            const input = e.target;
            const val = input.value || '';
            const dropdown = document.getElementById('zcrm-shortcut-dropdown');

            // 1. Tự động mở rộng khi gõ xong phím tắt kèm dấu cách (VD: "/chao ")
            const matchSpace = val.match(/(^|\s)(\/[a-zA-Z0-9_-]+)\s$/);
            if (matchSpace) {
                const shortcut = matchSpace[2].toLowerCase();
                const found = this.state.cannedResponses.find(c => (c.shortcut || '').toLowerCase() === shortcut);
                if (found) {
                    const cust = this.state.currentCustomer || {};
                    let processed = (found.content || '')
                        .replace(/{ten_khach}/g, cust.name || 'anh/chị')
                        .replace(/{sdt}/g, cust.phone || '')
                        .replace(/{stk_ngan_hang}/g, this.state.bankInfo || '');
                    input.value = val.slice(0, matchSpace.index + matchSpace[1].length) + processed;
                    if (dropdown) dropdown.classList.add('hidden');
                    return;
                }
            }

            // 2. Hiển thị gợi ý mẫu tin nhắn khi đang gõ bắt đầu bằng "/"
            const lastWord = val.split(/\s+/).pop();
            if (lastWord && lastWord.startsWith('/')) {
                const q = lastWord.slice(1).toLowerCase();
                const matched = this.state.cannedResponses.filter(c => {
                    const sc = (c.shortcut || '').toLowerCase();
                    const ti = (c.title || '').toLowerCase();
                    const ca = (c.category || '').toLowerCase();
                    return sc.includes(q) || ti.includes(q) || ca.includes(q);
                });

                if (matched.length > 0 && dropdown) {
                    dropdown.innerHTML = matched.slice(0, 6).map((c, idx) => `
                        <div class="zcrm-shortcut-item p-2 rounded-xl hover:bg-blue-50 cursor-pointer flex items-center justify-between transition ${idx === 0 ? 'bg-blue-50/50' : ''}" onclick="window.ZaloCRM.applyShortcutCanned('${c.id}')">
                            <div class="flex items-center gap-2 min-w-0">
                                <span class="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-50 text-amber-700 border border-amber-200 shrink-0">${this.esc(c.shortcut || '/' + c.id)}</span>
                                <span class="text-xs font-bold text-slate-800 truncate">${this.esc(c.title)}</span>
                                <span class="text-[10px] text-slate-400 truncate">(${this.esc(c.category || 'Chung')})</span>
                            </div>
                            <span class="text-[10px] text-blue-600 font-bold shrink-0 ml-2">Dùng [Tab]</span>
                        </div>
                    `).join('');
                    dropdown.classList.remove('hidden');
                    return;
                }
            }

            if (dropdown) dropdown.classList.add('hidden');
        },

        applyShortcutCanned(id) {
            const found = this.state.cannedResponses.find(c => c.id === id);
            if (!found) return;
            const input = document.getElementById('zcrm-chat-input');
            const dropdown = document.getElementById('zcrm-shortcut-dropdown');
            if (input) {
                const cust = this.state.currentCustomer || {};
                let processed = (found.content || '')
                    .replace(/{ten_khach}/g, cust.name || 'anh/chị')
                    .replace(/{sdt}/g, cust.phone || '')
                    .replace(/{stk_ngan_hang}/g, this.state.bankInfo || '');

                const val = input.value;
                const words = val.split(/\s+/);
                if (words.length > 0 && words[words.length - 1].startsWith('/')) {
                    words.pop();
                    input.value = (words.join(' ') + (words.length > 0 ? ' ' : '') + processed).trim();
                } else {
                    input.value = processed;
                }
                input.focus();
            }
            if (dropdown) dropdown.classList.add('hidden');
        },

        handleOpenPdf(el) {
            if (!el) return;
            const url = el.getAttribute('data-url') || '';
            const title = el.getAttribute('data-name') || 'Tài liệu PDF';
            const size = el.getAttribute('data-size') || '';
            this.openPdfViewer(url, title, size);
        },

        async sendMessage(e) {
            if (e && e.preventDefault) e.preventDefault();
            const input = document.getElementById('zcrm-chat-input');
            const content = (input?.value || '').trim();
            if (!content) return;
            if (!this.state.currentConv) return;

            const btn = document.getElementById('zcrm-btn-send');
            if (btn) btn.disabled = true;

            try {
                const sent = await this.api('/messages/send', {
                    method: 'POST',
                    body: {
                        conversationId: this.state.currentConv.id,
                        content: content
                    }
                });
                // Hiện tin ngay (không chờ sự kiện realtime); sự kiện đến sau sẽ thay thế theo id, không bị trùng
                const sm = sent && (sent.message || sent);
                if (sm && sm.id && sm.conversation_id === this.state.currentConv.id && !this.state.messages.some(m => m.id === sm.id)) {
                    this.state.messages.push(sm);
                    this.renderMessages();
                }
                if (input) input.value = '';
                // Focus lại vào input
                setTimeout(() => input?.focus(), 50);
            } catch(err) {
                this.showToast('Không thể gửi tin nhắn Zalo: ' + err.message, 'error');
            } finally {
                if (btn) btn.disabled = false;
            }
        },

        insertCanned(text) {
            const input = document.getElementById('zcrm-chat-input');
            if (input) {
                input.value = text;
                input.focus();
            }
        },

        /* ==================== CUSTOMER DRAWER ==================== */
        toggleCustomerDrawer() {
            const drawer = document.getElementById('zcrm-customer-drawer');
            const backdrop = document.getElementById('zcrm-drawer-backdrop');
            if (!drawer) return;
            const isHidden = drawer.classList.contains('hidden');
            if (isHidden) {
                drawer.classList.remove('hidden');
                if (backdrop && window.innerWidth < 1280) {
                    backdrop.classList.remove('hidden');
                }
            } else {
                drawer.classList.add('hidden');
                if (backdrop) backdrop.classList.add('hidden');
            }
        },

        closeCustomerDrawer() {
            const drawer = document.getElementById('zcrm-customer-drawer');
            const backdrop = document.getElementById('zcrm-drawer-backdrop');
            if (drawer) drawer.classList.add('hidden');
            if (backdrop) backdrop.classList.add('hidden');
        },

        async loadCustomerDetails(customerId) {
            try {
                const [cust, erpRes] = await Promise.all([
                    this.api(`/customers/${customerId}`),
                    this.api(`/customers/${customerId}/erp`).catch(() => null)
                ]);
                this.state.currentCustomer = cust;
                this.state.currentCustomerErp = erpRes;
                this.renderCustomerDrawer();
            } catch(e) {
                console.error('loadCustomerDetails error:', e);
            }
        },

        renderCustomerDrawer() {
            const body = document.getElementById('zcrm-drawer-body');
            const cust = this.state.currentCustomer;
            if (!body || !cust) return;

            const erpRes = this.state.currentCustomerErp;
            const isLinked = !!(erpRes && erpRes.is_linked && erpRes.erp);
            const erpData = isLinked ? erpRes.erp : null;
            const erpCust = erpData ? erpData.customer : null;
            const erpDebt = erpData ? erpData.debt_summary : null;
            const suggestion = erpRes ? erpRes.suggestion : null;

            const avatarSrc = cust.avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(cust.name);

            // 1. Thẻ liên kết SUNGO ERP CRM
            let erpHtml = '';
            if (isLinked && erpCust) {
                const netBal = erpDebt ? erpDebt.net_balance : 0;
                let netBalColor = 'text-slate-700';
                let netBalPrefix = 'Số dư: ';
                if (netBal > 0) {
                    netBalColor = 'text-red-600';
                    netBalPrefix = 'Phải thu: ';
                } else if (netBal < 0) {
                    netBalColor = 'text-emerald-600';
                    netBalPrefix = 'Dư có: ';
                }

                erpHtml = `
                    <div class="p-3.5 rounded-2xl bg-gradient-to-br from-blue-50/90 to-indigo-50/50 border border-blue-200/80 shadow-xs space-y-2.5">
                        <div class="flex items-center justify-between">
                            <div class="flex items-center gap-1.5">
                                <span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                                <span class="text-[11px] font-black uppercase tracking-wider text-blue-900">SUNGO ERP CRM</span>
                            </div>
                            <div class="flex items-center gap-1">
                                <span class="px-2 py-0.5 rounded-md font-mono text-[10px] font-black bg-blue-100 text-blue-800 border border-blue-200">${this.esc(erpCust.customer_code)}</span>
                                <button onclick="window.ZaloCRM.unlinkErpCustomer('${cust.id}')" title="Hủy liên kết ERP" class="text-slate-400 hover:text-red-600 p-1 cursor-pointer transition">
                                    <i class="fas fa-unlink text-xs"></i>
                                </button>
                            </div>
                        </div>

                        <div>
                            <p class="font-black text-slate-900 text-xs">${this.esc(erpCust.name)}</p>
                            ${erpCust.phone ? `<p class="text-[11px] text-slate-500 font-mono">${this.esc(erpCust.phone)}</p>` : ''}
                        </div>

                        <!-- PHÂN LOẠI KHÁCH HÀNG TỪ ERP CRM -->
                        <div class="grid grid-cols-2 gap-2 pt-1 border-t border-blue-100/80 text-[11px]">
                            <div>
                                <span class="text-slate-500 block text-[10px]">Phân loại / Hạng:</span>
                                <span class="inline-block px-2 py-0.5 rounded-md text-[10px] font-bold" style="background:${erpCust.tier_meta.bg};color:${erpCust.tier_meta.color};border:1px solid ${erpCust.tier_meta.color}30">
                                    ⭐ ${this.esc(erpCust.tier_name)}
                                </span>
                            </div>
                            <div>
                                <span class="text-slate-500 block text-[10px]">Hạn mức nợ:</span>
                                <span class="font-bold text-slate-800">${this.money(erpCust.debt_limit)} đ</span>
                            </div>
                        </div>

                        <!-- SỔ NỢ THỰC TẾ TRONG ERP -->
                        <div class="p-2.5 rounded-xl bg-white/90 border border-blue-100 space-y-1">
                            <div class="flex items-center justify-between text-xs">
                                <span class="text-slate-600 font-bold">Sổ nợ ròng ERP:</span>
                                <span class="font-black ${netBalColor}">${netBalPrefix}${this.money(Math.abs(netBal))} đ</span>
                            </div>
                            ${erpDebt && erpDebt.is_over_limit ? `
                                <div class="text-[10px] text-red-600 font-bold bg-red-50 p-1.5 rounded-lg border border-red-200 flex items-center gap-1">
                                    <i class="fas fa-exclamation-triangle"></i> Cảnh báo: Vượt hạn mức nợ cho phép!
                                </div>
                            ` : ''}
                            <div class="pt-1 flex justify-between items-center text-[10px]">
                                <span class="text-slate-400">Doanh số: ${this.money(erpCust.total_sales)} đ</span>
                                <a href="#debt-book" class="text-blue-600 hover:underline font-bold flex items-center gap-0.5">Sổ nợ ERP &rarr;</a>
                            </div>
                        </div>
                    </div>
                `;
            } else {
                erpHtml = `
                    <div class="p-3.5 rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-xs space-y-2.5">
                        <div class="flex items-center justify-between">
                            <span class="font-bold text-slate-700 flex items-center gap-1.5">
                                <i class="fas fa-unlink text-slate-400"></i> Chưa liên kết ERP CRM
                            </span>
                        </div>
                        <p class="text-[11px] text-slate-500">Gán tài khoản Zalo này với khách hàng trong hệ thống SUNGO ERP để tự động lấy phân loại hạng, đơn hàng và theo dõi tuổi nợ.</p>

                        ${suggestion ? `
                            <div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1.5 animate-pulse">
                                <div class="flex items-center gap-1 font-bold text-[11px] text-amber-800">
                                    <i class="fas fa-lightbulb"></i> Tìm thấy khách hàng trùng SĐT:
                                </div>
                                <div class="text-[11px]">
                                    <p class="font-black text-slate-900">${this.esc(suggestion.name)} (${this.esc(suggestion.customer_code)})</p>
                                    <p class="text-slate-600 text-[10px]">Hạng: <b>${this.esc(suggestion.tier_name)}</b> | Nợ hiện tại: <b>${this.money(suggestion.current_debt)} đ</b></p>
                                </div>
                                <button onclick="window.ZaloCRM.quickLinkErpCustomer('${cust.id}', ${suggestion.id})" class="w-full py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-xs transition flex items-center justify-center gap-1 cursor-pointer">
                                    <i class="fas fa-link"></i> Gán với khách này ngay
                                </button>
                            </div>
                        ` : ''}

                        <div class="flex gap-2 pt-1">
                            <button onclick="window.ZaloCRM.openLinkErpModal()" class="flex-1 py-1.5 px-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-[11px] shadow-xs transition flex items-center justify-center gap-1 cursor-pointer">
                                <i class="fas fa-search"></i> Tìm & Gán ERP
                            </button>
                            <button onclick="window.ZaloCRM.openCreateErpModal()" class="py-1.5 px-2.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold text-[11px] transition flex items-center justify-center gap-1 cursor-pointer">
                                <i class="fas fa-user-plus"></i> Tạo mới
                            </button>
                        </div>
                    </div>
                `;
            }

            // 2. Danh sách Đơn hàng & Tuổi nợ (Orders & Debt Aging)
            let ordersHtml = '';
            if (isLinked && erpData && Array.isArray(erpData.orders) && erpData.orders.length > 0) {
                erpData.orders.forEach(o => {
                    const isPaid = o.is_paid;
                    const aging = o.aging;
                    ordersHtml += `
                        <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5 hover:border-blue-300 transition">
                            <div class="flex items-center justify-between">
                                <span class="font-bold text-slate-900">#${this.esc(o.order_code)}</span>
                                <span class="font-black ${isPaid ? 'text-emerald-600' : 'text-red-600'}">
                                    ${this.money(o.remaining_amount)} đ
                                </span>
                            </div>
                            <div class="flex items-center justify-between text-[11px] text-slate-500">
                                <span>Tổng: ${this.money(o.total_amount)} đ</span>
                                <span>Ngày: ${this.formatDate(o.created_at)}</span>
                            </div>

                            <!-- TUỔI NỢ BADGE (DEBT AGING) -->
                            <div class="pt-0.5">
                                <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border" style="background:${aging.badge_bg};color:${aging.badge_text};border-color:${aging.badge_border}">
                                    <i class="far fa-clock text-[9px]"></i> Tuổi nợ: ${o.days_overdue} ngày • ${aging.label}
                                </span>
                            </div>

                            <div class="pt-1 flex items-center justify-between border-t border-slate-200/60 text-[11px]">
                                ${!isPaid ? `
                                    <button onclick="window.ZaloCRM.promptSendOrderReminder(${o.id}, '${o.order_code}')" class="text-blue-600 hover:text-blue-800 font-bold flex items-center gap-1 cursor-pointer">
                                        <i class="fas fa-bell text-[10px]"></i> Nhắc nợ Zalo
                                    </button>
                                    <button onclick="window.ZaloCRM.openPayErpModal(${o.id}, '${o.order_code}', ${o.total_amount}, ${o.remaining_amount})" class="text-emerald-600 hover:text-emerald-800 font-bold flex items-center gap-1 cursor-pointer">
                                        <i class="fas fa-hand-holding-usd text-[10px]"></i> Thu tiền
                                    </button>
                                ` : `
                                    <span class="text-emerald-600 font-bold flex items-center gap-1">
                                        <i class="fas fa-check-circle"></i> Đã thanh toán
                                    </span>
                                `}
                            </div>
                        </div>
                    `;
                });
            } else if (isLinked) {
                ordersHtml = '<p class="text-xs text-slate-400 italic">Khách hàng chưa có đơn hàng nào trong ERP.</p>';
            } else {
                // Nếu chưa liên kết ERP, hiển thị danh sách nợ nhập tay nếu có
                if (Array.isArray(cust.debts) && cust.debts.length > 0) {
                    cust.debts.forEach(d => {
                        const isPaid = d.status === 'paid';
                        ordersHtml += `
                            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                                <div class="flex items-center justify-between">
                                    <span class="font-bold text-slate-800">#${this.esc(d.order_code)}</span>
                                    <span class="font-black ${isPaid ? 'text-emerald-600' : 'text-red-600'}">${this.money(d.remaining_amount)}</span>
                                </div>
                                <div class="flex items-center justify-between text-[11px] text-slate-500">
                                    <span>Hạn: ${this.formatDate(d.due_date)}</span>
                                    ${!isPaid ? `<button onclick="window.ZaloCRM.sendDebtReminder('${d.id}')" class="text-blue-600 hover:underline font-bold"><i class="fas fa-bell mr-0.5"></i>Nhắc nợ</button>` : '<span class="text-emerald-600 font-bold">Đã thanh toán</span>'}
                                </div>
                            </div>
                        `;
                    });
                } else {
                    ordersHtml = '<p class="text-xs text-slate-400 italic">Khách chưa liên kết ERP hoặc chưa có đơn nợ nào.</p>';
                }
            }

            // 3. Nhãn
            let tagsHtml = '';
            if (Array.isArray(cust.tags)) {
                cust.tags.forEach(t => {
                    tagsHtml += `<span class="px-2 py-0.5 rounded-lg text-xs font-bold" style="background:${t.bg_color};color:${t.color}">${this.esc(t.name)}</span>`;
                });
            }

            body.innerHTML = `
                <div class="text-center space-y-1.5 pb-3 border-b border-slate-100">
                    <img src="${avatarSrc}" class="w-16 h-16 rounded-2xl mx-auto object-cover border-2 border-slate-200 shadow-xs" alt="">
                    <h4 class="font-black text-slate-900 text-sm">${this.esc(cust.name)}</h4>
                    <p class="text-xs text-slate-500 font-mono">${this.esc(cust.phone || 'Chưa cập nhật SĐT')}</p>
                    <p class="text-[10px] text-slate-400">Zalo UID: ${this.esc(cust.zalo_user_id || 'N/A')}</p>
                </div>

                <!-- KHỐI ĐỒNG BỘ ERP CRM -->
                ${erpHtml}

                <!-- KHỐI ĐƠN HÀNG & TUỔI NỢ -->
                <div class="space-y-2 pt-1 border-t border-slate-100">
                    <div class="flex items-center justify-between">
                        <span class="text-xs font-bold text-slate-800">Đơn hàng & Tuổi nợ</span>
                        ${!isLinked ? `<button onclick="window.ZaloCRM.openNewDebtModal('${cust.id}')" class="text-[11px] text-blue-600 font-bold hover:underline">+ Thêm nợ</button>` : ''}
                    </div>
                    <div class="space-y-2 max-h-80 overflow-y-auto pr-0.5">
                        ${ordersHtml}
                    </div>
                </div>

                <!-- KHỐI NHÃN PHÂN LOẠI -->
                <div class="space-y-1.5 pt-2 border-t border-slate-100">
                    <div class="flex items-center justify-between">
                        <span class="text-xs font-bold text-slate-700">Nhãn phân loại</span>
                        <button onclick="window.ZaloCRM.openTagEditorModal('${cust.id}')" class="text-[11px] text-blue-600 font-bold hover:underline">Sửa nhãn</button>
                    </div>
                    <div class="flex flex-wrap gap-1.5">
                        ${tagsHtml || '<span class="text-xs text-slate-400 italic">Chưa gắn nhãn</span>'}
                    </div>
                </div>

                <!-- KHỐI GHI CHÚ KHÁCH HÀNG -->
                <div class="space-y-1.5 pt-2 border-t border-slate-100">
                    <span class="text-xs font-bold text-slate-700">Ghi chú khách hàng</span>
                    <textarea id="zcrm-drawer-notes" rows="2" onblur="window.ZaloCRM.saveNotes('${cust.id}', this.value)" placeholder="Nhập ghi chú cho khách..." class="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-slate-800 outline-none focus:border-blue-500">${this.esc(cust.notes || '')}</textarea>
                </div>
            `;
        },

        async saveNotes(customerId, notes) {
            try {
                await this.api(`/customers/${customerId}/notes`, {
                    method: 'POST',
                    body: { notes }
                });
            } catch(e) {}
        },

        openTagEditorModal(customerId) {
            const tagNames = this.state.tags.map(t => t.name).join(', ');
            const chosen = prompt(`Nhập tên nhãn muốn gắn (ngăn cách bởi dấu phẩy):\nDanh sách nhãn có sẵn: ${tagNames}`);
            if (chosen === null) return;
            const names = chosen.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
            const tagIds = [];
            this.state.tags.forEach(t => {
                if (names.includes(t.name.toLowerCase())) tagIds.push(t.id);
            });

            this.api(`/customers/${customerId}/tags`, {
                method: 'POST',
                body: { tagIds }
            }).then(() => {
                this.loadCustomerDetails(customerId);
                this.loadConversations(false);
            }).catch(e => window.ZaloCRM.toastAuto('Lỗi: ' + e.message));
        },

        /* ==================== DEBTS ==================== */
        filterDebts(filter, btn) {
            this.state.debtFilter = filter;
            document.querySelectorAll('.zcrm-debt-chip').forEach(c => {
                c.classList.remove('bg-blue-600', 'text-white', 'font-bold', 'active');
                c.classList.add('bg-slate-100', 'text-slate-700', 'font-semibold');
            });
            if (btn) {
                btn.classList.remove('bg-slate-100', 'text-slate-700', 'font-semibold');
                btn.classList.add('bg-blue-600', 'text-white', 'font-bold', 'active');
            }
            this.loadDebts();
        },

        async loadDebts() {
            try {
                const qs = new URLSearchParams({
                    filter: this.state.debtFilter,
                    zaloAccountId: this.state.accountId
                });

                const [debts, stats] = await Promise.all([
                    this.api('/debts?' + qs.toString()),
                    this.api('/debts/stats?zaloAccountId=' + this.state.accountId)
                ]);

                this.state.debts = debts || [];
                this.renderDebtKPIs(stats);
                this.renderDebtsTable();
            } catch(e) {
                console.error('loadDebts error:', e);
            }
        },

        renderDebtKPIs(stats) {
            const kpiBox = document.getElementById('zcrm-debt-kpis');
            if (!kpiBox || !stats) return;

            const overdueBadge = document.getElementById('zcrm-nav-overdue');
            if (overdueBadge) {
                if (stats.overdue_count > 0) {
                    overdueBadge.innerText = stats.overdue_count;
                    overdueBadge.classList.remove('hidden');
                } else {
                    overdueBadge.classList.add('hidden');
                }
            }

            kpiBox.innerHTML = `
                <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
                    <div>
                        <p class="text-xs text-slate-400 font-bold uppercase">Tổng công nợ</p>
                        <h3 class="text-lg sm:text-xl font-black text-slate-900 mt-1">${this.money(stats.total_remaining_amount)}</h3>
                        <p class="text-[10px] text-slate-500 mt-0.5">${stats.active_debts_count || 0} đơn đang theo dõi</p>
                    </div>
                    <div class="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center text-lg"><i class="fas fa-coins"></i></div>
                </div>

                <div class="bg-white p-4 rounded-2xl border border-red-200 shadow-xs flex items-center justify-between">
                    <div>
                        <p class="text-xs text-red-500 font-bold uppercase">Nợ quá hạn</p>
                        <h3 class="text-lg sm:text-xl font-black text-red-600 mt-1">${this.money(stats.overdue_amount)}</h3>
                        <p class="text-[10px] text-red-500 mt-0.5">${stats.overdue_count || 0} đơn cần thu gấp</p>
                    </div>
                    <div class="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center text-lg"><i class="fas fa-exclamation-triangle"></i></div>
                </div>

                <div class="bg-white p-4 rounded-2xl border border-amber-200 shadow-xs flex items-center justify-between">
                    <div>
                        <p class="text-xs text-amber-600 font-bold uppercase">Sắp đến hạn</p>
                        <h3 class="text-lg sm:text-xl font-black text-amber-700 mt-1">${this.money(stats.due_soon_amount)}</h3>
                        <p class="text-[10px] text-amber-600 mt-0.5">Cần nhắc trước lịch hẹn</p>
                    </div>
                    <div class="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center text-lg"><i class="fas fa-clock"></i></div>
                </div>

                <div class="bg-white p-4 rounded-2xl border border-emerald-200 shadow-xs flex items-center justify-between">
                    <div>
                        <p class="text-xs text-emerald-600 font-bold uppercase">Đã thu hồi</p>
                        <h3 class="text-lg sm:text-xl font-black text-emerald-700 mt-1">${this.money(stats.total_collected_amount)}</h3>
                        <p class="text-[10px] text-emerald-600 mt-0.5">Tiền đã vào tài khoản</p>
                    </div>
                    <div class="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center text-lg"><i class="fas fa-circle-check"></i></div>
                </div>
            `;
        },

        renderDebtsTable() {
            const tbody = document.getElementById('zcrm-debts-tbody');
            if (!tbody) return;

            const search = (document.getElementById('zcrm-debt-search')?.value || '').toLowerCase().trim();
            const list = this.state.debts.filter(d => {
                if (!search) return true;
                return (d.order_code && d.order_code.toLowerCase().includes(search)) ||
                       (d.customer_name && d.customer_name.toLowerCase().includes(search));
            });

            if (!list.length) {
                tbody.innerHTML = `<tr><td colspan="10" class="p-8 text-center text-slate-400">Không có đơn nợ nào phù hợp.</td></tr>`;
                return;
            }

            let html = '';
            list.forEach(d => {
                const isPaid = d.status === 'paid';
                const isOverdue = d.status === 'overdue';

                let statusBadge = '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-600">Đang chờ</span>';
                if (isPaid) statusBadge = '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-700">Đã thu xong</span>';
                else if (isOverdue) statusBadge = '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-700">Quá hạn</span>';

                html += `
                    <tr class="hover:bg-slate-50 transition">
                        <td class="p-3.5 font-bold text-slate-900 font-mono">#${this.esc(d.order_code)}</td>
                        <td class="p-3.5">
                            <p class="font-bold text-slate-900">${this.esc(d.customer_name)}</p>
                            <p class="text-[10px] text-slate-400 font-mono">${this.esc(d.customer_phone || '')}</p>
                        </td>
                        <td class="p-3.5 text-slate-500">${this.esc(d.zalo_account_name || 'Zalo')}</td>
                        <td class="p-3.5 text-right font-semibold">${this.money(d.total_amount)}</td>
                        <td class="p-3.5 text-right text-emerald-600 font-semibold">${this.money(d.paid_amount)}</td>
                        <td class="p-3.5 text-right font-black ${isPaid ? 'text-slate-400' : 'text-red-600'}">${this.money(d.remaining_amount)}</td>
                        <td class="p-3.5 text-center font-mono ${isOverdue ? 'text-red-600 font-bold' : ''}">${this.formatDate(d.due_date)}</td>
                        <td class="p-3.5 text-center">${statusBadge}</td>
                        <td class="p-3.5 text-center font-bold text-slate-700">${d.remind_count || 0}</td>
                        <td class="p-3.5 text-right space-x-1">
                            ${!isPaid ? `
                                <button onclick="window.ZaloCRM.sendDebtReminder('${d.id}')" class="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-900 font-bold text-xs shadow-2xs transition cursor-pointer" title="Gửi tin Zalo nhắc nợ">
                                    <i class="fas fa-bell mr-1"></i>Nhắc nợ
                                </button>
                                <button onclick="window.ZaloCRM.openPayModal('${d.id}', '${this.esc(d.order_code)}', ${d.remaining_amount})" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-2xs transition cursor-pointer" title="Ghi nhận tiền khách trả">
                                    <i class="fas fa-check mr-1"></i>Thu tiền
                                </button>
                            ` : '<span class="text-slate-400 text-xs font-bold">Xong</span>'}
                        </td>
                    </tr>
                `;
            });
            tbody.innerHTML = html;
        },

        quickRemindCurrentDebt() {
            if (!this.state.currentCustomer || !Array.isArray(this.state.currentCustomer.debts)) return;
            const activeDebt = this.state.currentCustomer.debts.find(d => d.remaining_amount > 0);
            if (!activeDebt) {
                window.ZaloCRM.toastAuto('Khách hàng này hiện không có khoản nợ nào chưa thanh toán.');
                return;
            }
            this.sendDebtReminder(activeDebt.id);
        },

        async sendDebtReminder(debtId) {
            if (!confirm('Bạn có chắc muốn gửi tin nhắn Zalo nhắc nợ cho khách này?')) return;
            try {
                const res = await this.api(`/debts/${debtId}/remind`, { method: 'POST' });
                window.ZaloCRM.toastAuto('✅ Đã gửi tin nhắn nhắc nợ thành công qua Zalo!');
                this.loadDebts();
                if (this.state.currentConv) {
                    this.loadMessages(this.state.currentConv.id);
                }
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi gửi nhắc nợ: ' + e.message);
            }
        },

        async triggerCronScan() {
            if (!confirm('Kích hoạt quét toàn bộ hệ thống và tự động gửi tin nhắn Zalo cho các đơn đến hạn & quá hạn?')) return;
            try {
                const res = await this.api('/debts/trigger-cron', { method: 'POST' });
                window.ZaloCRM.toastAuto(`✅ Đã kích hoạt quét tự động! Số tin nhắc đã xếp hàng: ${res.remindedCount || 0}`);
                this.loadDebts();
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi: ' + e.message);
            }
        },

        /* MODAL NEW DEBT */
        async openNewDebtModal(preselectCustId = null) {
            const modal = document.getElementById('zcrm-modal-debt');
            const custSel = document.getElementById('zcrm-newdebt-customer');
            if (!modal || !custSel) return;

            // Nạp danh sách khách hàng Zalo
            try {
                const customers = await this.api('/customers');
                let html = '<option value="">-- Chọn khách hàng Zalo --</option>';
                customers.forEach(c => {
                    html += `<option value="${c.id}">${this.esc(c.name)} (${c.phone || 'Chưa có SĐT'})</option>`;
                });
                custSel.innerHTML = html;
                if (preselectCustId) custSel.value = preselectCustId;
                else if (this.state.currentCustomer) custSel.value = this.state.currentCustomer.id;
            } catch(e) {}

            // Điền ngày hạn mặc định (7 ngày sau)
            const dueInput = document.getElementById('zcrm-newdebt-date');
            if (dueInput) {
                const d = new Date();
                d.setDate(d.getDate() + 7);
                dueInput.value = d.toISOString().slice(0, 10);
            }

            modal.classList.remove('hidden');
        },

        closeNewDebtModal() {
            document.getElementById('zcrm-modal-debt')?.classList.add('hidden');
        },

        async submitNewDebt(e) {
            e.preventDefault();
            const customerId = document.getElementById('zcrm-newdebt-customer').value;
            const orderCode = document.getElementById('zcrm-newdebt-code').value.trim();
            const dueDate = document.getElementById('zcrm-newdebt-date').value;
            const totalAmount = Number(document.getElementById('zcrm-newdebt-total').value);
            const paidAmount = Number(document.getElementById('zcrm-newdebt-paid').value || 0);
            const notes = document.getElementById('zcrm-newdebt-notes').value.trim();

            try {
                await this.api('/debts', {
                    method: 'POST',
                    body: { customerId, orderCode, dueDate, totalAmount, paidAmount, notes }
                });
                this.closeNewDebtModal();
                window.ZaloCRM.toastAuto('✅ Đã ghi nhận đơn nợ thành công!');
                this.loadDebts();
                if (this.state.currentCustomer && this.state.currentCustomer.id === customerId) {
                    this.loadCustomerDetails(customerId);
                }
            } catch(err) {
                window.ZaloCRM.toastAuto('Lỗi tạo đơn nợ: ' + err.message);
            }
        },

        /* MODAL PAYMENT */
        openPayModal(debtId, orderCode, remaining) {
            const modal = document.getElementById('zcrm-modal-pay');
            if (!modal) return;
            document.getElementById('zcrm-pay-debt-id').value = debtId;
            document.getElementById('zcrm-pay-order-code').innerText = '#' + orderCode;
            document.getElementById('zcrm-pay-remaining').innerText = this.money(remaining);
            document.getElementById('zcrm-pay-amount').value = remaining;
            modal.classList.remove('hidden');
        },

        closePayModal() {
            document.getElementById('zcrm-modal-pay')?.classList.add('hidden');
        },

        async submitPayment(e) {
            e.preventDefault();
            const debtId = document.getElementById('zcrm-pay-debt-id').value;
            const amount = Number(document.getElementById('zcrm-pay-amount').value);

            try {
                await this.api(`/debts/${debtId}/pay`, {
                    method: 'POST',
                    body: { amount }
                });
                this.closePayModal();
                window.ZaloCRM.toastAuto('✅ Đã ghi nhận thu nợ thành công!');
                this.loadDebts();
                if (this.state.currentCustomer) {
                    this.loadCustomerDetails(this.state.currentCustomer.id);
                }
            } catch(err) {
                window.ZaloCRM.toastAuto('Lỗi: ' + err.message);
            }
        },

        /* ==================== SETTINGS ==================== */
        async loadSettings() {
            try {
                const s = await this.api('/debts/settings');
                this.state.settings = s;
                if (!s) return;

                const setAuto = document.getElementById('zcrm-set-auto');
                const setTime = document.getElementById('zcrm-set-time');
                const setBefore = document.getElementById('zcrm-set-before');
                const setInterval = document.getElementById('zcrm-set-interval');
                const setBank = document.getElementById('zcrm-set-bank');
                const tplBefore = document.getElementById('zcrm-set-tpl-before');
                const tplDue = document.getElementById('zcrm-set-tpl-due');
                const tplOverdue = document.getElementById('zcrm-set-tpl-overdue');

                if (setAuto) setAuto.checked = s.is_auto_enabled === 1;
                if (setTime) setTime.value = s.remind_time || '09:00';
                if (setBefore) setBefore.value = s.remind_before_days ?? 1;
                if (setInterval) setInterval.value = s.overdue_interval_days ?? 2;
                if (setBank) setBank.value = s.bank_info || '';
                if (tplBefore) tplBefore.value = s.template_before || '';
                if (tplDue) tplDue.value = s.template_due || '';
                if (tplOverdue) tplOverdue.value = s.template_overdue || '';
            } catch(e) {}
        },

        async saveSettings(e) {
            e.preventDefault();
            try {
                await this.api('/debts/settings', {
                    method: 'POST',
                    body: {
                        is_auto_enabled: document.getElementById('zcrm-set-auto').checked ? 1 : 0,
                        remind_time: document.getElementById('zcrm-set-time').value,
                        remind_before_days: Number(document.getElementById('zcrm-set-before').value),
                        overdue_interval_days: Number(document.getElementById('zcrm-set-interval').value),
                        bank_info: document.getElementById('zcrm-set-bank').value.trim(),
                        template_before: document.getElementById('zcrm-set-tpl-before').value.trim(),
                        template_due: document.getElementById('zcrm-set-tpl-due').value.trim(),
                        template_overdue: document.getElementById('zcrm-set-tpl-overdue').value.trim()
                    }
                });
                window.ZaloCRM.toastAuto('✅ Đã lưu cấu hình nhắc nợ tự động và STK thành công!');
            } catch(err) {
                window.ZaloCRM.toastAuto('Lỗi lưu cấu hình: ' + err.message);
            }
        },

        /* ==================== STAFF PERMISSIONS ==================== */
        async syncStaffFromErp() {
            try {
                const res = await this.api('/staff/sync-erp', { method: 'POST' });
                window.ZaloCRM.toastAuto(`✅ Đã đồng bộ thành công ${res.count} tài khoản nhân viên thật từ SUNGO ERP!`);
                this.loadStaff();
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi đồng bộ: ' + e.message);
            }
        },

        async loadStaff() {
            const tbody = document.getElementById('zcrm-staff-tbody');
            if (!tbody) return;
            try {
                const staff = await this.api('/staff');
                this.state.staffList = staff || [];
                let html = '';
                this.state.staffList.forEach(s => {
                    const avatarSrc = s.avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(s.name);
                    const roleBadge = s.role === 'admin' 
                        ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200">Admin</span>'
                        : (s.role === 'accountant'
                            ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">Kế Toán</span>'
                            : '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">Kinh Doanh</span>');

                    html += `
                        <tr class="hover:bg-slate-50/80 transition">
                            <td class="p-3.5">
                                <div class="flex items-center gap-2.5">
                                    <img src="${avatarSrc}" class="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0" alt="">
                                    <div class="min-w-0">
                                        <p class="font-bold text-slate-900 truncate">${this.esc(s.name)}</p>
                                        ${s.emp_code ? `<span class="font-mono text-[9px] font-bold text-slate-500 bg-slate-100 px-1 py-0.2 rounded">${this.esc(s.emp_code)}</span>` : ''}
                                    </div>
                                </div>
                            </td>
                            <td class="p-3.5 font-mono text-slate-600 font-semibold">${this.esc(s.username)}</td>
                            <td class="p-3.5 text-slate-600 text-[11px] font-medium">${this.esc(s.position || 'Nhân viên')}</td>
                            <td class="p-3.5">${roleBadge}</td>
                            <td class="p-3.5 font-bold">
                                ${s.owned_zalo_name ? `<span class="inline-flex items-center gap-1 text-blue-700 bg-blue-50 px-2 py-0.5 rounded-lg border border-blue-200"><i class="fas fa-comment-dots text-xs"></i> ${this.esc(s.owned_zalo_name)}</span>` : '<span class="text-slate-400 italic text-[11px]">(Chưa gán)</span>'}
                            </td>
                            <td class="p-3.5">
                                <span class="inline-flex items-center gap-1 text-emerald-600 font-bold text-[11px]">
                                    <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Hoạt động
                                </span>
                            </td>
                            <td class="p-3.5 text-right">
                                <button onclick="window.ZaloCRM.openStaffZaloModal('${s.id}')" class="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-600 text-blue-600 hover:text-white font-bold text-xs transition flex items-center gap-1.5 ml-auto cursor-pointer shadow-2xs">
                                    <i class="fas fa-sliders text-[11px]"></i> Phân quyền Zalo
                                </button>
                            </td>
                        </tr>
                    `;
                });
                tbody.innerHTML = html;
            } catch(e) {
                tbody.innerHTML = `<tr><td colspan="7" class="p-4 text-center text-red-500">Lỗi: ${this.esc(e.message)}</td></tr>`;
            }
        },

        async openStaffZaloModal(staffId) {
            try {
                const data = await this.api(`/staff/${staffId}/zalo-access`);
                const accounts = data.accounts || [];
                let msg = `Phân quyền Zalo cho nhân viên: ${data.staff.name}\n\n`;
                msg += `Chọn tài khoản Zalo làm Zalo CHÍNH (Owner):\n`;
                accounts.forEach((a, idx) => {
                    msg += `${idx + 1}. ${a.name} (${a.level || 'Chưa cấp quyền'})\n`;
                });
                msg += `\nNhập số thứ tự Zalo chính (hoặc 0 để bỏ chọn):`;
                const ans = prompt(msg);
                if (ans === null) return;
                const num = parseInt(ans, 10);
                const ownerAcc = num > 0 && num <= accounts.length ? accounts[num - 1] : null;

                const extra = [];
                accounts.forEach(a => {
                    if (ownerAcc && a.id === ownerAcc.id) return;
                    if (a.level === 'chat' || a.level === 'view') {
                        extra.push({ accountId: a.id, level: a.level });
                    }
                });

                await this.api(`/staff/${staffId}/zalo-access`, {
                    method: 'PUT',
                    body: {
                        ownerAccountId: ownerAcc ? ownerAcc.id : null,
                        extra
                    }
                });
                window.ZaloCRM.toastAuto('✅ Đã cập nhật phân quyền Zalo cho nhân viên!');
                this.loadStaff();
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi: ' + e.message);
            }
        },

        /* ==================== AUDIT LOGS ==================== */
        async loadAuditLogs() {
            const tbody = document.getElementById('zcrm-audit-tbody');
            if (!tbody) return;
            try {
                const logs = await this.api('/audit-logs?limit=50');
                let html = '';
                (logs || []).forEach(l => {
                    html += `
                        <tr class="hover:bg-slate-50 transition">
                            <td class="p-3 text-slate-400 whitespace-nowrap">${l.created_at}</td>
                            <td class="p-3 font-bold text-slate-800">${this.esc(l.staff_name)}</td>
                            <td class="p-3 font-bold text-blue-600">${this.esc(l.action)}</td>
                            <td class="p-3 text-slate-600">${this.esc(l.target_type || '')}</td>
                            <td class="p-3 text-slate-700">${this.esc(l.details || '')}</td>
                            <td class="p-3 text-slate-400">${this.esc(l.ip_address || '')}</td>
                        </tr>
                    `;
                });
                tbody.innerHTML = html || '<tr><td colspan="6" class="p-6 text-center text-slate-400">Chưa có nhật ký nào.</td></tr>';
            } catch(e) {
                tbody.innerHTML = `<tr><td colspan="6" class="p-4 text-center text-red-500">Lỗi: ${this.esc(e.message)}</td></tr>`;
            }
        },

        /* ==================== SUNGO ERP CRM INTEGRATION ==================== */
        openLinkErpModal() {
            const modal = document.getElementById('zcrm-modal-link-erp');
            if (!modal) return;
            this.switchLinkErpTab('search');
            modal.classList.remove('hidden');

            const cust = this.state.currentCustomer;
            const input = document.getElementById('zcrm-erp-search-input');
            if (input) {
                input.value = cust?.phone || cust?.name || '';
                this.searchErpCustomers(input.value);
                setTimeout(() => input.focus(), 50);
            }
        },

        closeLinkErpModal() {
            document.getElementById('zcrm-modal-link-erp')?.classList.add('hidden');
        },

        switchLinkErpTab(tab) {
            const tabSearch = document.getElementById('zcrm-tab-erp-search');
            const tabCreate = document.getElementById('zcrm-tab-erp-create');
            const viewSearch = document.getElementById('zcrm-view-link-search');
            const viewCreate = document.getElementById('zcrm-view-link-create');

            if (tab === 'search') {
                tabSearch?.classList.add('border-blue-600', 'text-blue-700', 'bg-white');
                tabSearch?.classList.remove('border-transparent', 'text-slate-500');
                tabCreate?.classList.remove('border-blue-600', 'text-blue-700', 'bg-white');
                tabCreate?.classList.add('border-transparent', 'text-slate-500');
                viewSearch?.classList.remove('hidden');
                viewCreate?.classList.add('hidden');
            } else {
                tabCreate?.classList.add('border-blue-600', 'text-blue-700', 'bg-white');
                tabCreate?.classList.remove('border-transparent', 'text-slate-500');
                tabSearch?.classList.remove('border-blue-600', 'text-blue-700', 'bg-white');
                tabSearch?.classList.add('border-transparent', 'text-slate-500');
                viewCreate?.classList.remove('hidden');
                viewSearch?.classList.add('hidden');

                const cust = this.state.currentCustomer;
                if (cust) {
                    const nameEl = document.getElementById('zcrm-create-erp-name');
                    const phoneEl = document.getElementById('zcrm-create-erp-phone');
                    if (nameEl && !nameEl.value) nameEl.value = cust.name || '';
                    if (phoneEl && !phoneEl.value) phoneEl.value = cust.phone || '';
                }
            }
        },

        openCreateErpModal() {
            this.openLinkErpModal();
            this.switchLinkErpTab('create');
        },

        handleErpSearch(e) {
            clearTimeout(this._erpSearchTimer);
            const val = e.target.value;
            this._erpSearchTimer = setTimeout(() => this.searchErpCustomers(val), 300);
        },

        async searchErpCustomers(query) {
            const container = document.getElementById('zcrm-erp-search-results');
            if (!container) return;
            container.innerHTML = '<div class="py-8 text-center text-slate-400"><i class="fas fa-spinner fa-spin mr-1"></i> Đang tìm kiếm khách hàng ERP...</div>';

            try {
                const results = await this.api(`/erp/customers/search?q=${encodeURIComponent(query || '')}`);
                if (!results || !results.length) {
                    container.innerHTML = `
                        <div class="py-8 text-center text-slate-400">
                            <i class="fas fa-user-slash text-2xl mb-1 text-slate-300"></i>
                            <p class="font-bold">Không tìm thấy khách hàng nào</p>
                            <p class="text-[11px] mt-1">Chuyển sang tab "Tạo Mới Khách ERP" để tạo nhanh khách này vào hệ thống.</p>
                        </div>
                    `;
                    return;
                }

                let html = '';
                results.forEach(r => {
                    html += `
                        <div class="p-3 rounded-2xl bg-slate-50 hover:bg-blue-50/60 border border-slate-200 hover:border-blue-300 transition flex items-center justify-between gap-3">
                            <div class="min-w-0 flex-1">
                                <div class="flex items-center gap-1.5 mb-0.5">
                                    <span class="font-mono text-[10px] font-black bg-blue-100 text-blue-800 px-1.5 py-0.2 rounded">${this.esc(r.customer_code)}</span>
                                    <h4 class="font-bold text-slate-900 truncate">${this.esc(r.name)}</h4>
                                    <span class="px-1.5 py-0.2 rounded text-[9px] font-bold shrink-0" style="background:${r.tier_meta.bg};color:${r.tier_meta.color}">${r.tier_name}</span>
                                </div>
                                <div class="flex items-center gap-2 text-[11px] text-slate-500">
                                    <span><i class="fas fa-phone-alt text-[9px] mr-1"></i>${this.esc(r.phone || 'Chưa có SĐT')}</span>
                                    <span>• Nợ: <b class="${r.current_debt > 0 ? 'text-red-600' : 'text-slate-700'}">${this.money(r.current_debt)} đ</b></span>
                                </div>
                            </div>
                            <button onclick="window.ZaloCRM.linkErpCustomer(${r.id})" class="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-xs transition flex items-center gap-1 cursor-pointer shrink-0">
                                <i class="fas fa-link"></i> Chọn
                            </button>
                        </div>
                    `;
                });
                container.innerHTML = html;
            } catch(e) {
                container.innerHTML = `<div class="p-4 text-center text-red-500 font-bold">Lỗi tìm kiếm: ${this.esc(e.message)}</div>`;
            }
        },

        async linkErpCustomer(erpCustomerId) {
            const cust = this.state.currentCustomer;
            if (!cust) return;

            try {
                await this.api(`/customers/${cust.id}/link-erp`, {
                    method: 'POST',
                    body: { erpCustomerId }
                });
                this.closeLinkErpModal();
                window.ZaloCRM.toastAuto('✅ Đã gán khách hàng Zalo với SUNGO ERP CRM thành công!');
                this.loadCustomerDetails(cust.id);
                this.loadConversations(false);
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi liên kết: ' + e.message);
            }
        },

        async quickLinkErpCustomer(zaloCustomerId, erpCustomerId) {
            try {
                await this.api(`/customers/${zaloCustomerId}/link-erp`, {
                    method: 'POST',
                    body: { erpCustomerId }
                });
                window.ZaloCRM.toastAuto('✅ Đã gán khách hàng Zalo với SUNGO ERP CRM thành công!');
                this.loadCustomerDetails(zaloCustomerId);
                this.loadConversations(false);
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi liên kết: ' + e.message);
            }
        },

        async unlinkErpCustomer(zaloCustomerId) {
            if (!confirm('Bạn có chắc chắn muốn hủy liên kết khách hàng Zalo này với SUNGO ERP?')) return;
            try {
                await this.api(`/customers/${zaloCustomerId}/unlink-erp`, { method: 'POST' });
                window.ZaloCRM.toastAuto('Đã hủy liên kết ERP.');
                this.loadCustomerDetails(zaloCustomerId);
                this.loadConversations(false);
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi: ' + e.message);
            }
        },

        async submitCreateErpCustomer(e) {
            e.preventDefault();
            const cust = this.state.currentCustomer;
            if (!cust) return;

            const name = document.getElementById('zcrm-create-erp-name').value.trim();
            const phone = document.getElementById('zcrm-create-erp-phone').value.trim();
            const tier = document.getElementById('zcrm-create-erp-tier').value;
            const limit = document.getElementById('zcrm-create-erp-limit').value;
            const address = document.getElementById('zcrm-create-erp-address').value.trim();

            try {
                await this.api(`/customers/${cust.id}/create-erp-customer`, {
                    method: 'POST',
                    body: {
                        name, phone, tier, debt_limit: limit, address
                    }
                });
                this.closeLinkErpModal();
                window.ZaloCRM.toastAuto('✅ Đã tạo mới khách hàng trong SUNGO ERP và liên kết thành công!');
                this.loadCustomerDetails(cust.id);
                this.loadConversations(false);
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi tạo khách hàng ERP: ' + e.message);
            }
        },

        /* MODAL THU TIỀN ĐƠN HÀNG ERP */
        openPayErpModal(orderId, orderCode, totalAmount, remainingAmount) {
            const modal = document.getElementById('zcrm-modal-pay-erp');
            if (!modal) return;
            document.getElementById('zcrm-payerp-order-id').value = orderId;
            document.getElementById('zcrm-payerp-order-code').innerText = '#' + orderCode;
            document.getElementById('zcrm-payerp-total').innerText = this.money(totalAmount) + ' đ';
            document.getElementById('zcrm-payerp-remaining').innerText = this.money(remainingAmount) + ' đ';
            document.getElementById('zcrm-payerp-amount').value = remainingAmount;
            modal.classList.remove('hidden');
        },

        closePayErpModal() {
            document.getElementById('zcrm-modal-pay-erp')?.classList.add('hidden');
        },

        async submitErpOrderPayment(e) {
            e.preventDefault();
            const orderId = document.getElementById('zcrm-payerp-order-id').value;
            const amount = Number(document.getElementById('zcrm-payerp-amount').value);
            const method = document.getElementById('zcrm-payerp-method').value;
            const fund = document.getElementById('zcrm-payerp-fund').value;
            const notes = document.getElementById('zcrm-payerp-notes').value.trim();
            const cust = this.state.currentCustomer;

            try {
                const res = await this.api(`/orders/${orderId}/record-payment`, {
                    method: 'POST',
                    body: {
                        amount,
                        paymentMethod: method,
                        sourceFund: fund,
                        notes,
                        customerId: cust?.id
                    }
                });
                this.closePayErpModal();
                window.ZaloCRM.toastAuto(`✅ Đã thu ${this.money(amount)} đ cho đơn #${res.order_code} và đồng bộ Sổ Nợ thành công!`);
                if (cust) {
                    this.loadCustomerDetails(cust.id);
                }
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi thu tiền: ' + e.message);
            }
        },

        /* NHẮC NỢ ZALO THEO ĐƠN HÀNG ERP */
        async promptSendOrderReminder(orderId, orderCode) {
            const cust = this.state.currentCustomer;
            const conv = this.state.currentConv;
            if (!cust || !conv) {
                window.ZaloCRM.toastAuto('Vui lòng mở hội thoại Zalo của khách hàng trước.');
                return;
            }

            const erpData = this.state.currentCustomerErp?.erp;
            const order = erpData?.orders?.find(o => o.id === orderId);
            const erpCust = erpData?.customer;
            const bank = this.state.settings?.bank_info || 'MB Bank - STK: 123456789 - CTK: SUNGO SOLAR';

            const remaining = order ? this.money(order.remaining_amount) + ' đ' : '';
            const total = order ? this.money(order.total_amount) + ' đ' : '';
            const days = order?.days_overdue || 0;
            const name = erpCust?.name || cust.name || 'Quý khách';

            const reminderText = `Dạ em chào anh/chị ${name} ạ,\nSUNGO xin phép gửi thông tin đối soát đơn hàng #${orderCode}:\n- Tổng tiền đơn: ${total}\n- Số tiền còn lại: ${remaining} (Tuổi nợ: ${days} ngày)\n\nThông tin chuyển khoản:\n${bank}\nNội dung CK: ${orderCode} thanh toan\n\nNhờ anh/chị thu xếp thanh toán sớm giúp bên em nhé. Em xin cảm ơn ạ!`;

            const input = document.getElementById('zcrm-chat-input');
            if (input) {
                input.value = reminderText;
                input.focus();
                input.style.height = 'auto';
                input.style.height = Math.min(input.scrollHeight, 120) + 'px';
            }

            if (confirm(`Đã soạn sẵn nội dung nhắc nợ đơn #${orderCode} vào khung chat.\n\nBấm "OK" để GỬI NGAY tin nhắn này qua Zalo cho khách hàng, hoặc "Hủy" để tự chỉnh sửa lại nội dung trước khi gửi.`)) {
                try {
                    await this.api('/messages/send', {
                        method: 'POST',
                        body: {
                            conversationId: conv.id,
                            content: reminderText
                        }
                    });
                    if (input) {
                        input.value = '';
                        input.style.height = 'auto';
                    }
                    window.ZaloCRM.toastAuto('✅ Đã gửi tin nhắn nhắc nợ Zalo thành công!');
                } catch(err) {
                    window.ZaloCRM.toastAuto('Không thể gửi tin nhắn: ' + err.message);
                }
            }
        },

        /* ======================== QUẢN LÝ GỬI FILE & ẢNH ======================== */
        handleImageSelected(e) {
            const files = e.target.files;
            if (!files || !files.length) return;
            const file = files[0];
            const reader = new FileReader();
            reader.onload = (evt) => {
                this.state.pendingAttachment = {
                    file: file,
                    type: 'image',
                    previewUrl: evt.target.result
                };
                this.openAttachmentPreviewModal(file, evt.target.result);
            };
            reader.readAsDataURL(file);
            e.target.value = '';
        },

        openAttachmentPreviewModal(file, previewUrl) {
            const modal = document.getElementById('zcrm-modal-attachment-preview');
            const img = document.getElementById('zcrm-attach-preview-img');
            const nameEl = document.getElementById('zcrm-attach-filename');
            const sizeEl = document.getElementById('zcrm-attach-filesize');
            const capEl = document.getElementById('zcrm-attach-caption');

            if (img) img.src = previewUrl;
            if (nameEl) nameEl.innerText = file.name;
            if (sizeEl) sizeEl.innerText = this.formatFileSize(file.size);
            if (capEl) capEl.value = '';
            if (modal) modal.classList.remove('hidden');
        },

        closeAttachmentPreviewModal() {
            const modal = document.getElementById('zcrm-modal-attachment-preview');
            if (modal) modal.classList.add('hidden');
            this.state.pendingAttachment = null;
        },

        async submitSendAttachment() {
            if (!this.state.pendingAttachment || !this.state.pendingAttachment.file) return;
            const file = this.state.pendingAttachment.file;
            const caption = (document.getElementById('zcrm-attach-caption')?.value || '').trim();
            const btn = document.getElementById('zcrm-btn-confirm-send-attach');
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang tải lên Zalo...';
            }

            try {
                await this.uploadAndSendFile(file, caption);
                this.closeAttachmentPreviewModal();
                this.showToast('✅ Đã gửi hình ảnh thành công!', 'success');
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi gửi ảnh qua Zalo: ' + err.message);
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = '<i class="fas fa-paper-plane"></i> Gửi Ảnh Qua Zalo';
                }
            }
        },

        async handleDocSelected(e) {
            const files = e.target.files;
            if (!files || !files.length) return;
            const file = files[0];
            e.target.value = '';

            const confirmMsg = `Bạn có chắc muốn gửi tập tin này qua Zalo cho khách hàng?\n\n• Tên tệp: ${file.name}\n• Dung lượng: ${this.formatFileSize(file.size)}`;
            if (!confirm(confirmMsg)) return;

            try {
                this.showToast(`Đang tải lên và gửi tập tin "${file.name}"...`, 'info');
                await this.uploadAndSendFile(file);
                this.showToast(`✅ Đã gửi tập tin "${file.name}" thành công!`, 'success');
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi gửi tập tin: ' + err.message);
            }
        },

        async uploadAndSendFile(file, caption = '') {
            if (!file || !this.state.currentConv) {
                throw new Error('Chưa chọn cuộc hội thoại Zalo nào.');
            }
            const convId = this.state.currentConv.id;
            const formData = new FormData();
            formData.append('conversationId', convId);
            formData.append('file', file);
            if (caption) formData.append('caption', caption);

            const token = localStorage.getItem('sungo_token') || localStorage.getItem('zcrm_token') || '';
            const res = await fetch('/api/zalo-crm/messages/send-attachment', {
                method: 'POST',
                headers: {
                    ...(token ? { 'Authorization': `Bearer ${token}` } : {})
                },
                body: formData
            });
            const data = await res.json();
            if (!data.success) {
                throw new Error(data.error || 'Lỗi từ máy chủ khi gửi tập tin qua Zalo');
            }
            return data.data;
        },

        openImageLightbox(url) {
            if (!url) return;
            const modal = document.getElementById('zcrm-modal-lightbox');
            const img = document.getElementById('zcrm-lightbox-img');
            const dl = document.getElementById('zcrm-lightbox-download');
            if (img) img.src = url;
            if (dl) dl.href = url;
            if (modal) modal.classList.remove('hidden');
        },

        closeLightbox() {
            const modal = document.getElementById('zcrm-modal-lightbox');
            if (modal) modal.classList.add('hidden');
        },

        /* ==================== KHO CHỨNG TỪ ERP & GỬI NHANH ==================== */
        async openQuickDocsModal(defaultTab = 'quotations') {
            if (!this.state.currentConv || !this.state.currentCustomer) {
                window.ZaloCRM.toastAuto('Vui lòng chọn một cuộc hội thoại khách hàng trước khi mở kho chứng từ ERP.');
                return;
            }

            this.state.quickDocs = this.state.quickDocs || {};
            this.state.quickDocs.tab = defaultTab;
            this.state.quickDocs.scope = 'customer';
            this.state.quickDocs.search = '';

            const tagEl = document.getElementById('zcrm-qdocs-customer-tag');
            if (tagEl) {
                tagEl.innerText = `${this.state.currentCustomer.name || 'Khách hàng'} (${this.state.currentCustomer.phone || 'Chưa có SĐT'})`;
            }

            const searchInput = document.getElementById('zcrm-qdocs-search');
            if (searchInput) searchInput.value = '';

            const scopeAll = document.getElementById('zcrm-qdocs-scope-all');
            if (scopeAll) scopeAll.checked = false;

            const modal = document.getElementById('zcrm-modal-quick-docs');
            if (modal) modal.classList.remove('hidden');

            this.switchDocsTab(defaultTab, false);
            await this.loadCustomerDocs();
        },

        closeQuickDocsModal() {
            const modal = document.getElementById('zcrm-modal-quick-docs');
            if (modal) modal.classList.add('hidden');
        },

        switchDocsTab(tab, render = true) {
            this.state.quickDocs.tab = tab;
            const tabs = ['deliveries', 'orders', 'quotations', 'contracts', 'invoices'];
            tabs.forEach(t => {
                const btn = document.getElementById(`zcrm-tab-btn-${t}`);
                if (!btn) return;
                if (t === tab) {
                    btn.className = 'px-3 py-1.5 rounded-xl font-bold transition flex items-center gap-1.5 cursor-pointer bg-white text-indigo-700 shadow-2xs';
                } else {
                    btn.className = 'px-3 py-1.5 rounded-xl font-bold transition flex items-center gap-1.5 cursor-pointer text-slate-600 hover:text-slate-900';
                }
            });
            if (render) this.renderDocsList();
        },

        toggleDocsScope(isAll) {
            this.state.quickDocs.scope = isAll ? 'system' : 'customer';
            this.renderDocsList();
        },

        filterDocsList(query) {
            this.state.quickDocs.search = (query || '').toLowerCase().trim();
            this.renderDocsList();
        },

        async loadCustomerDocs() {
            const container = document.getElementById('zcrm-qdocs-content');
            if (container) {
                container.innerHTML = '<div class="py-16 text-center text-slate-400 text-xs"><i class="fas fa-spinner fa-spin text-2xl mb-2 text-indigo-500"></i><p>Đang tải danh mục Báo giá, Đơn hàng, Hợp đồng & Hóa đơn VAT...</p></div>';
            }

            try {
                const custId = this.state.currentCustomer.id;
                const data = await this.api(`/customers/${custId}/erp-documents`);
                this.state.quickDocs.data = data;

                // Update badge counts
                const orders = data.orders || [];
                const deliveries = orders.filter(o => o.delivery_company || o.driver_name || o.status === 'SHIPPED' || o.status === 'COMPLETED' || o.dispatched_at);
                const quotations = data.quotations || [];
                const contracts = data.contracts || [];
                const invoices = data.invoices || [];

                const setBadge = (id, count) => {
                    const el = document.getElementById(id);
                    if (el) el.innerText = count;
                };

                setBadge('zcrm-badge-count-deliveries', deliveries.length || orders.length);
                setBadge('zcrm-badge-count-orders', orders.length);
                setBadge('zcrm-badge-count-quotations', quotations.length);
                setBadge('zcrm-badge-count-contracts', contracts.length);
                setBadge('zcrm-badge-count-invoices', invoices.length);

                this.renderDocsList();
            } catch (err) {
                if (container) {
                    container.innerHTML = `<div class="p-6 text-center text-red-500 text-xs">Lỗi tải dữ liệu ERP: ${this.esc(err.message)}</div>`;
                }
            }
        },

        renderDocsList() {
            const container = document.getElementById('zcrm-qdocs-content');
            if (!container) return;

            const qd = this.state.quickDocs || {};
            const data = qd.data || {};
            const tab = qd.tab || 'quotations';
            const scope = qd.scope || 'customer';
            const search = qd.search || '';

            let list = [];
            if (tab === 'deliveries') {
                const orders = data.orders || [];
                list = scope === 'system' ? [...(data.recentOrders || []), ...orders] : orders;
            } else if (tab === 'orders') {
                const orders = data.orders || [];
                list = scope === 'system' ? [...(data.recentOrders || []), ...orders] : orders;
            } else if (tab === 'quotations') {
                const quotes = data.quotations || [];
                list = scope === 'system' ? [...(data.recentQuotes || []), ...quotes] : quotes;
            } else if (tab === 'contracts') {
                list = data.contracts || [];
            } else if (tab === 'invoices') {
                list = data.invoices || [];
            }

            // Remove duplicates by id
            const seen = new Set();
            list = list.filter(item => {
                if (!item || !item.id) return false;
                if (seen.has(item.id)) return false;
                seen.add(item.id);
                return true;
            });

            // Filter by search
            if (search) {
                list = list.filter(item => {
                    const str = JSON.stringify(item).toLowerCase();
                    return str.includes(search);
                });
            }

            if (!list.length) {
                const label = tab === 'deliveries' ? 'phiếu giao hàng' : (tab === 'orders' ? 'đơn hàng' : (tab === 'quotations' ? 'báo giá Solar' : (tab === 'contracts' ? 'hợp đồng' : 'hóa đơn VAT')));
                container.innerHTML = `
                    <div class="py-12 text-center text-slate-400 text-xs space-y-2">
                        <i class="fas fa-folder-open text-3xl text-slate-300"></i>
                        <p class="font-medium text-slate-500">Không tìm thấy ${label} nào ${scope === 'customer' ? 'của khách hàng này' : 'phù hợp'}</p>
                        <p class="text-[11px] text-slate-400">Bạn có thể tích chọn <b>"Tất cả đơn hệ thống"</b> ở góc trên để tìm kiếm chứng từ khác.</p>
                    </div>
                `;
                return;
            }

            let html = '';
            list.forEach(item => {
                if (tab === 'deliveries') {
                    const remaining = (Number(item.total_amount) || 0) - (Number(item.paid_amount) || 0);
                    const items = item.items || [];
                    const itemsPreview = items.slice(0, 3).map(it => `${it.quantity}x ${it.product_name}`).join(', ');

                    html += `
                        <div class="p-3.5 rounded-2xl bg-white border border-sky-100 hover:border-sky-300 shadow-2xs transition space-y-2.5">
                            <div class="flex items-start justify-between gap-2">
                                <div>
                                    <div class="flex items-center gap-2">
                                        <span class="font-black text-sky-700 text-sm font-mono">#${this.esc(item.order_code)}</span>
                                        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-50 text-sky-600 border border-sky-200">${this.esc(item.status || 'Đang giao')}</span>
                                    </div>
                                    <div class="text-[11px] text-slate-500 mt-0.5">
                                        Người nhận: <b>${this.esc(item.recipient_name || item.customer_name)}</b> ${item.recipient_phone ? '· ' + item.recipient_phone : ''}
                                    </div>
                                </div>
                                <div class="text-right">
                                    <div class="text-xs font-black text-slate-900">${this.money(item.total_amount)}</div>
                                    <div class="text-[11px] font-bold ${remaining > 0 ? 'text-amber-600' : 'text-emerald-600'}">COD: ${this.money(remaining)}</div>
                                </div>
                            </div>

                            <div class="text-xs text-slate-600 bg-slate-50 rounded-xl p-2 border border-slate-100 space-y-1">
                                <div class="flex items-center gap-1.5 text-slate-700">
                                    <i class="fas fa-truck text-sky-500 text-xs"></i>
                                    <span>Vận chuyển: <b>${this.esc(item.delivery_company || 'Xe công ty')}</b> · Tài xế: ${this.esc(item.driver_name || 'Đang điều')} ${item.license_plate ? `(${item.license_plate})` : ''}</span>
                                </div>
                                ${itemsPreview ? `<div class="text-[11px] text-slate-500 truncate"><i class="fas fa-boxes-stacked mr-1 text-slate-400"></i>${this.esc(itemsPreview)}${items.length > 3 ? ` ... và ${items.length - 3} thiết bị khác` : ''}</div>` : ''}
                            </div>

                            <div class="flex items-center justify-between pt-1 gap-2 border-t border-slate-100 text-xs flex-wrap">
                                <span class="text-[10px] text-slate-400 font-mono">${this.formatDate(item.created_at)}</span>
                                <div class="flex items-center gap-1.5 flex-wrap">
                                    ${item.quote_sign_token ? `<a href="/sign-quote.html?token=${encodeURIComponent(item.quote_sign_token)}" target="_blank" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition" title="Xem chi tiết phiếu"><i class="fas fa-eye"></i> Xem</a>` : ''}
                                    <button type="button" onclick="window.ZaloCRM.insertDocToInput('delivery', '${item.id || item.order_code}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition" title="Chèn vào ô chat"><i class="fas fa-pen-to-square"></i> Chèn chat</button>
                                    <button type="button" onclick="window.ZaloCRM.sendDocToChat('delivery', '${item.id || item.order_code}')" class="px-3 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-bold transition shadow-xs flex items-center gap-1 cursor-pointer"><i class="fas fa-paper-plane text-[10px]"></i> Gửi Zalo</button>
                                </div>
                            </div>
                        </div>
                    `;
                } else if (tab === 'orders') {
                    const remaining = (Number(item.total_amount) || 0) - (Number(item.paid_amount) || 0);
                    const items = item.items || [];
                    const itemsPreview = items.slice(0, 3).map(it => `${it.quantity}x ${it.product_name}`).join(', ');

                    html += `
                        <div class="p-3.5 rounded-2xl bg-white border border-indigo-100 hover:border-indigo-300 shadow-2xs transition space-y-2.5">
                            <div class="flex items-start justify-between gap-2">
                                <div>
                                    <div class="flex items-center gap-2">
                                        <span class="font-black text-indigo-700 text-sm font-mono">#${this.esc(item.order_code)}</span>
                                        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-600 border border-indigo-200">${this.esc(item.status || 'PROCESSING')}</span>
                                    </div>
                                    <div class="text-[11px] text-slate-500 mt-0.5">Khách hàng: <b>${this.esc(item.customer_name)}</b></div>
                                </div>
                                <div class="text-right">
                                    <div class="text-xs font-black text-slate-900">${this.money(item.total_amount)}</div>
                                    <div class="text-[11px] font-bold ${remaining > 0 ? 'text-amber-600' : 'text-emerald-600'}">Còn lại: ${this.money(remaining)}</div>
                                </div>
                            </div>

                            ${itemsPreview ? `<div class="text-xs text-slate-600 bg-slate-50 rounded-xl p-2 border border-slate-100 truncate"><i class="fas fa-box-open mr-1 text-indigo-500"></i>${this.esc(itemsPreview)}${items.length > 3 ? ` ... và ${items.length - 3} mục khác` : ''}</div>` : ''}

                            <div class="flex items-center justify-between pt-1 gap-2 border-t border-slate-100 text-xs flex-wrap">
                                <span class="text-[10px] text-slate-400 font-mono">${this.formatDate(item.created_at)}</span>
                                <div class="flex items-center gap-1.5 flex-wrap">
                                    ${item.quote_sign_token ? `<a href="/sign-quote.html?token=${encodeURIComponent(item.quote_sign_token)}" target="_blank" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition"><i class="fas fa-eye"></i> Xem</a>` : ''}
                                    <button type="button" onclick="window.ZaloCRM.insertDocToInput('order', '${item.id || item.order_code}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition"><i class="fas fa-pen-to-square"></i> Chèn chat</button>
                                    <button type="button" onclick="window.ZaloCRM.sendDocToChat('order', '${item.id || item.order_code}')" class="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold transition shadow-xs flex items-center gap-1 cursor-pointer"><i class="fas fa-paper-plane text-[10px]"></i> Gửi Zalo</button>
                                </div>
                            </div>
                        </div>
                    `;
                } else if (tab === 'quotations') {
                    let items = [];
                    if (Array.isArray(item.items)) items = item.items;
                    else if (typeof item.items === 'string') {
                        try { items = JSON.parse(item.items); } catch(e) {}
                    }
                    const itemsPreview = items.slice(0, 3).map(it => `${it.quantity || it.qty || 1}x ${it.product_name || it.name}`).join(', ');

                    html += `
                        <div class="p-3.5 rounded-2xl bg-white border border-amber-100 hover:border-amber-300 shadow-2xs transition space-y-2.5">
                            <div class="flex items-start justify-between gap-2">
                                <div>
                                    <div class="flex items-center gap-2">
                                        <span class="font-black text-amber-700 text-sm font-mono">#${this.esc(item.quotation_code || item.id)}</span>
                                        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">${this.esc(item.system_type || 'HYBRID')} ${item.system_kwp ? item.system_kwp + 'kWp' : ''}</span>
                                    </div>
                                    <div class="text-[11px] text-slate-600 mt-0.5">Dự án: <b>${this.esc(item.project_name || 'Hệ thống Solar')}</b> · ${this.esc(item.customer_name)}</div>
                                </div>
                                <div class="text-right">
                                    <div class="text-xs font-black text-amber-600 text-sm">${this.money(item.total_amount)}</div>
                                    <div class="text-[10px] text-slate-400">Trọn gói BOQ</div>
                                </div>
                            </div>

                            ${itemsPreview ? `<div class="text-xs text-slate-600 bg-slate-50 rounded-xl p-2 border border-slate-100 truncate"><i class="fas fa-solar-panel mr-1 text-amber-500"></i>${this.esc(itemsPreview)}${items.length > 3 ? ` ... và ${items.length - 3} thiết bị khác` : ''}</div>` : ''}

                            <div class="flex items-center justify-between pt-1 gap-2 border-t border-slate-100 text-xs flex-wrap">
                                <span class="text-[10px] text-slate-400 font-mono">${this.formatDate(item.created_at)}</span>
                                <div class="flex items-center gap-1.5 flex-wrap">
                                    ${item.quote_sign_token ? `<a href="/sign-quote.html?token=${encodeURIComponent(item.quote_sign_token)}" target="_blank" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition" title="Mở trang ký báo giá"><i class="fas fa-file-contract"></i> Ký online</a>` : ''}
                                    <button type="button" onclick="window.ZaloCRM.insertDocToInput('quotation', '${item.id || item.quotation_code}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition"><i class="fas fa-pen-to-square"></i> Chèn chat</button>
                                    <button type="button" onclick="window.ZaloCRM.sendDocToChat('quotation', '${item.id || item.quotation_code}')" class="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold transition shadow-xs flex items-center gap-1 cursor-pointer"><i class="fas fa-paper-plane text-[10px]"></i> Gửi Zalo</button>
                                </div>
                            </div>
                        </div>
                    `;
                } else if (tab === 'contracts') {
                    html += `
                        <div class="p-3.5 rounded-2xl bg-white border border-purple-100 hover:border-purple-300 shadow-2xs transition space-y-2.5">
                            <div class="flex items-start justify-between gap-2">
                                <div>
                                    <div class="flex items-center gap-2">
                                        <span class="font-black text-purple-700 text-sm font-mono">#${this.esc(item.contract_code)}</span>
                                        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200">${this.esc(item.contract_status || 'DRAFT')}</span>
                                    </div>
                                    <div class="text-[11px] text-slate-600 mt-0.5">Bên mua: <b>${this.esc(item.customer_name)}</b></div>
                                </div>
                                <div class="text-right">
                                    <div class="text-xs font-black text-slate-900">${this.money(item.total_value)}</div>
                                    <div class="text-[10px] text-emerald-600 font-bold">Đã thu: ${this.money(item.paid_amount)}</div>
                                </div>
                            </div>

                            <div class="flex items-center justify-between pt-1 gap-2 border-t border-slate-100 text-xs flex-wrap">
                                <span class="text-[10px] text-slate-400 font-mono">${this.formatDate(item.created_at)}</span>
                                <div class="flex items-center gap-1.5 flex-wrap">
                                    ${item.signing_token ? `<a href="/sign-contract.html?token=${encodeURIComponent(item.signing_token)}" target="_blank" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition"><i class="fas fa-file-signature"></i> Ký online</a>` : ''}
                                    <button type="button" onclick="window.ZaloCRM.insertDocToInput('contract', '${item.id || item.contract_code}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition"><i class="fas fa-pen-to-square"></i> Chèn chat</button>
                                    <button type="button" onclick="window.ZaloCRM.sendDocToChat('contract', '${item.id || item.contract_code}')" class="px-3 py-1 rounded-lg bg-purple-600 hover:bg-purple-700 text-white font-bold transition shadow-xs flex items-center gap-1 cursor-pointer"><i class="fas fa-paper-plane text-[10px]"></i> Gửi Zalo</button>
                                </div>
                            </div>
                        </div>
                    `;
                } else if (tab === 'invoices') {
                    html += `
                        <div class="p-3.5 rounded-2xl bg-white border border-rose-100 hover:border-rose-300 shadow-2xs transition space-y-2.5">
                            <div class="flex items-start justify-between gap-2">
                                <div>
                                    <div class="flex items-center gap-2">
                                        <span class="font-black text-rose-700 text-sm font-mono">${this.esc(item.invoice_no || 'Chờ cấp số')} (${this.esc(item.invoice_symbol || '1C26T')})</span>
                                        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">${this.esc(item.status || 'DRAFT')}</span>
                                    </div>
                                    <div class="text-[11px] text-slate-600 mt-0.5">Đơn vị: <b>${this.esc(item.company_name || item.customer_name)}</b> ${item.tax_code ? '· MST: ' + item.tax_code : ''}</div>
                                </div>
                                <div class="text-right">
                                    <div class="text-xs font-black text-rose-600">${this.money(item.total_amount)}</div>
                                    <div class="text-[10px] text-slate-400">VAT: ${this.money(item.vat_amount)}</div>
                                </div>
                            </div>

                            <div class="flex items-center justify-between pt-1 gap-2 border-t border-slate-100 text-xs flex-wrap">
                                <span class="text-[10px] text-slate-400 font-mono">${this.formatDate(item.issued_at || item.created_at)}</span>
                                <div class="flex items-center gap-1.5 flex-wrap">
                                    ${item.einv_link ? `<a href="${item.einv_link}" target="_blank" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition"><i class="fas fa-file-invoice"></i> Tải hóa đơn</a>` : ''}
                                    <button type="button" onclick="window.ZaloCRM.insertDocToInput('invoice', '${item.id || item.invoice_no}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition"><i class="fas fa-pen-to-square"></i> Chèn chat</button>
                                    <button type="button" onclick="window.ZaloCRM.sendDocToChat('invoice', '${item.id || item.invoice_no}')" class="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold transition shadow-xs flex items-center gap-1 cursor-pointer"><i class="fas fa-paper-plane text-[10px]"></i> Gửi Zalo</button>
                                </div>
                            </div>
                        </div>
                    `;
                }
            });

            container.innerHTML = html;
        },

        async sendDocToChat(docType, docId) {
            if (!this.state.currentConv || !this.state.currentCustomer) return;
            const conv = this.state.currentConv;
            const cust = this.state.currentCustomer;

            const docNames = {
                'delivery': 'Phiếu giao hàng & Lệnh xuất kho',
                'order': 'Thông tin đơn hàng',
                'quotation': 'Bảng báo giá Solar (BOQ)',
                'contract': 'Hợp đồng kinh tế & Ký online',
                'invoice': 'Hóa đơn điện tử VAT'
            };

            const label = docNames[docType] || 'Chứng từ ERP';
            if (!confirm(`Xác nhận gửi ${label} (#${docId}) trực tiếp qua Zalo cho khách hàng "${cust.name}"?`)) {
                return;
            }

            try {
                this.showToast(`Đang gửi ${label} qua Zalo...`, 'info');
                await this.api(`/customers/${cust.id}/send-erp-doc`, {
                    method: 'POST',
                    body: {
                        conversationId: conv.id,
                        docType: docType,
                        docId: docId
                    }
                });
                this.closeQuickDocsModal();
                this.showToast(`✅ Đã gửi ${label} thành công qua Zalo!`, 'success');
            } catch (err) {
                window.ZaloCRM.toastAuto('Không thể gửi chứng từ qua Zalo: ' + err.message);
            }
        },

        async insertDocToInput(docType, docId) {
            if (!this.state.currentCustomer) return;
            const cust = this.state.currentCustomer;
            const input = document.getElementById('zcrm-chat-input');

            try {
                this.showToast('Đang tạo mẫu chứng từ...', 'info');
                const res = await this.api(`/customers/${cust.id}/erp-documents`);
                let text = '';
                const origin = window.location.origin;

                if (docType === 'quotation') {
                    const q = (res.quotations || []).find(x => x.id === Number(docId) || x.quotation_code === String(docId));
                    if (q) {
                        const signLink = q.quote_sign_token ? `${origin}/sign-quote.html?token=${encodeURIComponent(q.quote_sign_token)}` : '';
                        text = `📑 BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI SUNGO\n─────────────────────────────\n📋 Mã báo giá: #${q.quotation_code || q.id}\n👤 Khách hàng: ${q.customer_name || cust.name}\n🏗️ Dự án: ${q.project_name || 'Hệ thống Điện Mặt Trời'}\n⚡ Công suất: ${q.system_kwp || ''} kWp\n💰 Tổng giá trị: ${this.money(q.total_amount)}\n${signLink ? `👉 Xem & Ký duyệt online: ${signLink}\n` : ''}📞 Hotline: 0947.999.888`;
                    }
                } else if (docType === 'delivery') {
                    const o = (res.orders || []).find(x => x.id === Number(docId) || x.order_code === String(docId));
                    if (o) {
                        const rem = (Number(o.total_amount) || 0) - (Number(o.paid_amount) || 0);
                        text = `🚚 PHIẾU GIAO HÀNG & LỆNH XUẤT KHO SUNGO\n─────────────────────────────\n📦 Mã đơn hàng: #${o.order_code}\n👤 Người nhận: ${o.recipient_name || o.customer_name || cust.name}\n📍 Địa chỉ: ${o.customer_address || 'Theo thỏa thuận'}\n🚛 Đơn vị VC: ${o.delivery_company || 'Xe công ty'} · Tài xế: ${o.driver_name || 'Đang điều'}\n💰 Tổng đơn: ${this.money(o.total_amount)}\n👉 COD CẦN THU: ${this.money(rem)}\n📞 Hotline hỗ trợ giao nhận: 0947.999.888`;
                    }
                } else if (docType === 'order') {
                    const o = (res.orders || []).find(x => x.id === Number(docId) || x.order_code === String(docId));
                    if (o) {
                        const rem = (Number(o.total_amount) || 0) - (Number(o.paid_amount) || 0);
                        text = `📋 THÔNG TIN ĐƠN HÀNG SUNGO ERP\n─────────────────────────────\n📦 Mã đơn: #${o.order_code}\n👤 Khách hàng: ${o.customer_name || cust.name}\n💰 Tổng giá trị: ${this.money(o.total_amount)}\n💵 Đã thanh toán: ${this.money(o.paid_amount)}\n👉 Còn lại: ${this.money(rem)}\nCảm ơn Quý khách!`;
                    }
                } else if (docType === 'contract') {
                    const c = (res.contracts || []).find(x => x.id === Number(docId) || x.contract_code === String(docId));
                    if (c) {
                        const signLink = c.signing_token ? `${origin}/sign-contract.html?token=${encodeURIComponent(c.signing_token)}` : '';
                        text = `📜 HỢP ĐỒNG KINH TẾ CUNG CẤP & LẮP ĐẶT SOLAR\n─────────────────────────────\n📄 Số hợp đồng: #${c.contract_code}\n🏢 Bên mua: ${c.customer_name || cust.name}\n💰 Giá trị HĐ: ${this.money(c.total_value)}\n${signLink ? `✍️ Xem và ký điện tử trực tuyến:\n${signLink}\n` : ''}CÔNG TY CP NĂNG LƯỢNG SUNGO`;
                    }
                } else if (docType === 'invoice') {
                    const inv = (res.invoices || []).find(x => x.id === Number(docId) || x.invoice_no === String(docId));
                    if (inv) {
                        text = `🧾 HÓA ĐƠN ĐIỆN TỬ VAT (GTGT) SUNGO\n─────────────────────────────\n📄 Số HĐ: ${inv.invoice_no || '(Chờ cấp số)'} (${inv.invoice_symbol || '1C26T'})\n🏢 Đơn vị mua: ${inv.company_name || inv.customer_name || cust.name}\n📋 MST: ${inv.tax_code || 'Chưa cung cấp'}\n💰 TỔNG TIỀN: ${this.money(inv.total_amount)}\n${inv.einv_link ? `👉 Tra cứu hóa đơn gốc: ${inv.einv_link}\n` : ''}`;
                    }
                }

                if (text && input) {
                    input.value = text;
                    input.focus();
                    input.style.height = 'auto';
                    input.style.height = Math.min(input.scrollHeight, 140) + 'px';
                    this.closeQuickDocsModal();
                    this.showToast('Đã chèn nội dung chứng từ vào khung soạn thảo!', 'success');
                }
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi tạo mẫu chứng từ: ' + err.message);
            }
        },

        /* ============================================================== */
        /* EMOJI / ICON PICKER                                           */
        /* ============================================================== */
        toggleEmojiPicker(e) {
            if (e && e.stopPropagation) e.stopPropagation();
            const picker = document.getElementById('zcrm-emoji-picker');
            if (!picker) return;
            const isHidden = picker.classList.contains('hidden');
            if (isHidden) {
                this.renderEmojis(this.state.activeEmojiCategory || 'faces');
                picker.classList.remove('hidden');
            } else {
                picker.classList.add('hidden');
            }
        },

        switchEmojiCategory(cat) {
            this.state.activeEmojiCategory = cat;
            document.querySelectorAll('.zcrm-emoji-tab').forEach(b => {
                if (b.dataset.cat === cat) {
                    b.className = 'zcrm-emoji-tab px-2 py-0.5 rounded-md bg-blue-50 text-blue-600 font-bold shrink-0';
                } else {
                    b.className = 'zcrm-emoji-tab px-2 py-0.5 rounded-md text-slate-600 hover:bg-slate-100 shrink-0';
                }
            });
            this.renderEmojis(cat);
        },

        renderEmojis(cat) {
            const grid = document.getElementById('zcrm-emoji-grid');
            if (!grid) return;
            const list = this.state.emojis[cat] || this.state.emojis.faces || [];
            grid.innerHTML = list.map(em => `
                <button type="button" onclick="window.ZaloCRM.insertEmoji('${em}')" class="p-1.5 hover:bg-slate-100 rounded-lg cursor-pointer transition text-lg active:scale-125 select-none" title="Chèn ${em}">
                    ${em}
                </button>
            `).join('');
        },

        insertEmoji(emoji) {
            const input = document.getElementById('zcrm-chat-input');
            if (!input) return;
            const start = input.selectionStart || input.value.length;
            const end = input.selectionEnd || input.value.length;
            const text = input.value;
            input.value = text.slice(0, start) + emoji + text.slice(end);
            input.focus();
            const nextPos = start + emoji.length;
            input.setSelectionRange(nextPos, nextPos);
        },

        /* ============================================================== */
        /* QUẢN LÝ MẪU TIN NHẮN NHANH (CANNED RESPONSES)                 */
        /* ============================================================== */
        async loadCannedResponses() {
            try {
                const list = await this.api('/canned-responses');
                this.state.cannedResponses = list || [];
                this.renderCannedChips();
            } catch (err) {
                console.warn('Lỗi tải mẫu tin nhắn nhanh:', err.message);
            }
        },

        renderCannedChips() {
            const box = document.getElementById('zcrm-canned-list');
            if (!box) return;
            if (!this.state.cannedResponses.length) {
                box.innerHTML = '<span class="text-slate-400 text-[11px] italic">Chưa có mẫu nào. Bấm "Mẫu chat" để thêm!</span>';
                return;
            }
            box.innerHTML = this.state.cannedResponses.slice(0, 8).map(c => `
                <button type="button" onclick="window.ZaloCRM.insertCannedById('${c.id}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium whitespace-nowrap cursor-pointer shrink-0 transition text-xs border border-slate-200/60 shadow-2xs" title="${this.esc(c.content)}">
                    ${c.shortcut ? `<span class="text-blue-600 font-bold mr-1">${this.esc(c.shortcut)}</span>` : ''}${this.esc(c.title || c.content.slice(0, 30))}
                </button>
            `).join('');
        },

        insertCanned(text) {
            const input = document.getElementById('zcrm-chat-input');
            if (!input) return;
            const cust = this.state.currentCustomer || {};
            let processed = (text || '')
                .replace(/{ten_khach}/g, cust.name || 'anh/chị')
                .replace(/{sdt}/g, cust.phone || '')
                .replace(/{stk_ngan_hang}/g, this.state.settings?.bank_info || 'ACB: 123456789 - CT CP NĂNG LƯỢNG SUNGO');
            if (input.value && !input.value.endsWith('\n') && !input.value.endsWith(' ')) {
                input.value += ' ' + processed;
            } else {
                input.value += processed;
            }
            input.focus();
            input.style.height = 'auto';
            input.style.height = Math.min(input.scrollHeight, 140) + 'px';
        },

        insertCannedById(id) {
            const found = this.state.cannedResponses.find(c => c.id === id);
            if (found) {
                this.insertCanned(found.content);
            }
        },

        openCannedManagerModal() {
            const modal = document.getElementById('zcrm-modal-canned-mgr');
            if (!modal) return;
            const addBtn = document.getElementById('zcrm-btn-add-canned');
            if (addBtn) {
                addBtn.style.display = this.state.isAdmin ? '' : 'none';
            }
            this.closeCannedFormPanel();
            this.renderCannedCategories();
            this.renderCannedManagerList('all');
            modal.classList.remove('hidden');
        },

        closeCannedManagerModal() {
            const modal = document.getElementById('zcrm-modal-canned-mgr');
            if (modal) modal.classList.add('hidden');
        },

        renderCannedCategories() {
            const box = document.getElementById('zcrm-canned-mgr-cats');
            if (!box) return;
            const cats = Array.from(new Set(this.state.cannedResponses.map(c => c.category || 'Chung'))).filter(Boolean);
            box.innerHTML = `
                <button type="button" onclick="window.ZaloCRM.filterCannedCategory('all')" class="zcrm-canned-filter px-2.5 py-1 rounded-lg bg-blue-600 text-white font-bold shrink-0" data-cat="all">Tất cả</button>
                ${cats.map(cat => `
                    <button type="button" onclick="window.ZaloCRM.filterCannedCategory('${this.esc(cat)}')" class="zcrm-canned-filter px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200 font-semibold shrink-0" data-cat="${this.esc(cat)}">${this.esc(cat)}</button>
                `).join('')}
            `;
        },

        filterCannedCategory(cat) {
            this.state.currentCannedCategory = cat;
            document.querySelectorAll('.zcrm-canned-filter').forEach(b => {
                if (b.dataset.cat === cat) {
                    b.className = 'zcrm-canned-filter px-2.5 py-1 rounded-lg bg-blue-600 text-white font-bold shrink-0';
                } else {
                    b.className = 'zcrm-canned-filter px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200 font-semibold shrink-0';
                }
            });
            this.renderCannedManagerList(cat);
        },

        renderCannedManagerList(cat = 'all') {
            const listEl = document.getElementById('zcrm-canned-mgr-list');
            if (!listEl) return;
            let filtered = this.state.cannedResponses;
            if (cat && cat !== 'all') {
                filtered = filtered.filter(c => (c.category || 'Chung') === cat);
            }
            if (!filtered.length) {
                listEl.innerHTML = '<div class="p-8 text-center text-slate-400 text-xs">Chưa có mẫu nào trong danh mục này.</div>';
                return;
            }
            const isAdmin = !!this.state.isAdmin;
            listEl.innerHTML = filtered.map(c => {
                const canEdit = isAdmin || !c.is_company_wide;
                return `
                <div class="p-3 rounded-2xl border border-slate-200 hover:border-blue-300 bg-white hover:bg-blue-50/20 transition space-y-1.5 shadow-2xs">
                    <div class="flex items-center justify-between gap-2">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700">${this.esc(c.category || 'Chung')}</span>
                            ${c.shortcut ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-50 text-amber-700 border border-amber-200">${this.esc(c.shortcut)}</span>` : ''}
                            ${c.is_company_wide ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-blue-50 text-blue-600 border border-blue-100">Chung</span>` : ''}
                            <span class="font-bold text-xs text-slate-800 truncate">${this.esc(c.title)}</span>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                            <button type="button" onclick="window.ZaloCRM.insertCannedById('${c.id}'); window.ZaloCRM.closeCannedManagerModal();" class="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold text-xs cursor-pointer" title="Chèn vào khung chat">
                                <i class="fas fa-check mr-0.5"></i> Dùng
                            </button>
                            ${canEdit ? `
                            <button type="button" onclick="window.ZaloCRM.openCannedFormModal('${c.id}')" class="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-blue-600 text-xs cursor-pointer" title="Chỉnh sửa mẫu">
                                <i class="fas fa-pen-to-square"></i>
                            </button>
                            <button type="button" onclick="window.ZaloCRM.deleteCannedResponse('${c.id}')" class="p-1.5 rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-600 text-xs cursor-pointer" title="Xóa mẫu">
                                <i class="fas fa-trash"></i>
                            </button>
                            ` : `
                            <span class="text-[10px] text-slate-400 italic px-1"><i class="fas fa-lock mr-0.5"></i> Mẫu công ty</span>
                            `}
                        </div>
                    </div>
                    <p class="text-xs text-slate-600 line-clamp-2 leading-relaxed bg-slate-50 p-2 rounded-xl border border-slate-100">${this.esc(c.content)}</p>
                </div>
            `}).join('');
        },

        openCannedFormModal(id = null) {
            const panel = document.getElementById('zcrm-canned-form-panel');
            if (!panel) return;
            const titleEl = document.getElementById('zcrm-canned-form-title');
            const inpId = document.getElementById('zcrm-canned-id');
            const inpTitle = document.getElementById('zcrm-canned-inp-title');
            const inpShortcut = document.getElementById('zcrm-canned-inp-shortcut');
            const inpCat = document.getElementById('zcrm-canned-inp-cat');
            const inpContent = document.getElementById('zcrm-canned-inp-content');

            if (id) {
                const found = this.state.cannedResponses.find(c => c.id === id);
                if (!found) return;
                if (found.is_company_wide && !this.state.isAdmin) {
                    return window.ZaloCRM.toastAuto('Chỉ Quản trị viên/Ban giám đốc mới có quyền chỉnh sửa mẫu tin nhắn chung của công ty.');
                }
                titleEl.innerHTML = '<i class="fas fa-pen-to-square text-blue-600"></i> Chỉnh Sửa Mẫu Tin Nhắn';
                inpId.value = found.id;
                inpTitle.value = found.title || '';
                if (inpShortcut) inpShortcut.value = found.shortcut || '';
                inpCat.value = found.category || 'Chung';
                inpContent.value = found.content || '';
            } else {
                if (!this.state.isAdmin) {
                    return window.ZaloCRM.toastAuto('Chỉ Quản trị viên/Ban giám đốc mới có quyền tạo mẫu tin nhắn mới.');
                }
                titleEl.innerHTML = '<i class="fas fa-plus text-blue-600"></i> Thêm Mẫu Tin Nhắn Mới';
                inpId.value = '';
                inpTitle.value = '';
                if (inpShortcut) inpShortcut.value = '';
                inpCat.value = this.state.currentCannedCategory !== 'all' ? this.state.currentCannedCategory : 'Chào hỏi';
                inpContent.value = '';
            }
            panel.classList.remove('hidden');
            inpTitle.focus();
        },

        closeCannedFormPanel() {
            const panel = document.getElementById('zcrm-canned-form-panel');
            if (panel) panel.classList.add('hidden');
        },

        async saveCannedResponse() {
            const id = document.getElementById('zcrm-canned-id')?.value;
            const title = (document.getElementById('zcrm-canned-inp-title')?.value || '').trim();
            const shortcut = (document.getElementById('zcrm-canned-inp-shortcut')?.value || '').trim();
            const category = (document.getElementById('zcrm-canned-inp-cat')?.value || 'Chung').trim();
            const content = (document.getElementById('zcrm-canned-inp-content')?.value || '').trim();

            if (!title) return window.ZaloCRM.toastAuto('Vui lòng nhập tiêu đề gợi nhớ cho mẫu tin nhắn!');
            if (!content) return window.ZaloCRM.toastAuto('Vui lòng nhập nội dung tin nhắn!');

            try {
                if (id) {
                    await this.api(`/canned-responses/${id}`, {
                        method: 'PUT',
                        body: { title, shortcut, category, content }
                    });
                    this.showToast('Đã cập nhật mẫu tin nhắn thành công!', 'success');
                } else {
                    await this.api('/canned-responses', {
                        method: 'POST',
                        body: { title, shortcut, category, content }
                    });
                    this.showToast('Đã thêm mẫu tin nhắn mới!', 'success');
                }
                this.closeCannedFormPanel();
                await this.loadCannedResponses();
                this.renderCannedCategories();
                this.renderCannedManagerList(this.state.currentCannedCategory || 'all');
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi lưu mẫu: ' + err.message);
            }
        },

        async deleteCannedResponse(id) {
            const found = this.state.cannedResponses.find(c => c.id === id);
            if (found && found.is_company_wide && !this.state.isAdmin) {
                return window.ZaloCRM.toastAuto('Chỉ Quản trị viên/Ban giám đốc mới có quyền xóa mẫu tin nhắn chung của công ty.');
            }
            if (!confirm('Bạn có chắc chắn muốn xóa mẫu tin nhắn này?')) return;
            try {
                await this.api(`/canned-responses/${id}`, { method: 'DELETE' });
                this.showToast('Đã xóa mẫu tin nhắn!', 'success');
                await this.loadCannedResponses();
                this.renderCannedCategories();
                this.renderCannedManagerList(this.state.currentCannedCategory || 'all');
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi xóa mẫu: ' + err.message);
            }
        },

        /* ============================================================== */
        /* KHO TÀI LIỆU KỸ THUẬT & CATALOG SẢN PHẨM                       */
        /* ============================================================== */
        openTechnicalDocsModal() {
            const modal = document.getElementById('zcrm-modal-tech-docs');
            if (!modal) return;
            modal.classList.remove('hidden');
            this.loadTechDocs('', 'all');
        },

        closeTechnicalDocsModal() {
            const modal = document.getElementById('zcrm-modal-tech-docs');
            if (modal) modal.classList.add('hidden');
        },

        async loadTechDocs(search = '', category = 'all') {
            const box = document.getElementById('zcrm-tech-docs-list');
            if (box) box.innerHTML = '<div class="py-16 text-center text-slate-400 text-xs"><i class="fas fa-spinner fa-spin mr-1"></i>Đang tải danh mục tài liệu & sản phẩm...</div>';
            try {
                const params = new URLSearchParams();
                if (search) params.append('search', search);
                if (category && category !== 'all') params.append('category', category);
                const items = await this.api(`/products/technical-docs?${params.toString()}`);
                this.state.techDocs = items || [];
                this.renderTechDocsList();
            } catch (err) {
                if (box) box.innerHTML = `<div class="p-8 text-center text-red-500 text-xs">Lỗi: ${this.esc(err.message)}</div>`;
            }
        },

        searchTechDocs() {
            clearTimeout(this.state.techSearchTimeout);
            this.state.techSearchTimeout = setTimeout(() => {
                const search = (document.getElementById('zcrm-tech-search')?.value || '').trim();
                this.loadTechDocs(search, this.state.currentTechCategory || 'all');
            }, 300);
        },

        filterTechDocsCategory(cat) {
            this.state.currentTechCategory = cat;
            document.querySelectorAll('.zcrm-tech-cat-btn').forEach(b => {
                if (b.dataset.cat === cat) {
                    b.className = 'zcrm-tech-cat-btn px-2.5 py-1.5 rounded-xl bg-teal-600 text-white shrink-0 font-bold';
                } else {
                    b.className = 'zcrm-tech-cat-btn px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200 shrink-0';
                }
            });
            const search = (document.getElementById('zcrm-tech-search')?.value || '').trim();
            this.loadTechDocs(search, cat);
        },

        renderTechDocsList() {
            const box = document.getElementById('zcrm-tech-docs-list');
            if (!box) return;
            if (!this.state.techDocs.length) {
                box.innerHTML = '<div class="py-16 text-center text-slate-400 text-xs">Không tìm thấy sản phẩm hoặc tài liệu phù hợp.</div>';
                return;
            }

            box.innerHTML = this.state.techDocs.map(p => `
                <div class="p-3.5 rounded-2xl border border-slate-200 bg-white hover:border-teal-300 hover:bg-teal-50/10 transition shadow-2xs space-y-2.5">
                    <div class="flex items-start gap-3">
                        <div class="w-14 h-14 rounded-xl bg-slate-100 border border-slate-200 shrink-0 overflow-hidden flex items-center justify-center">
                            ${p.image_url ? `<img src="${this.esc(p.image_url)}" class="w-full h-full object-cover" alt="" onerror="this.src='/assets/placeholder.png'">` : '<i class="fas fa-solar-panel text-slate-400 text-xl"></i>'}
                        </div>
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-1.5 flex-wrap">
                                <span class="px-2 py-0.5 rounded text-[10px] font-bold font-mono bg-teal-50 text-teal-700 border border-teal-200/60">${this.esc(p.sku || 'N/A')}</span>
                                ${p.category ? `<span class="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600">${this.esc(p.category)}</span>` : ''}
                            </div>
                            <h4 class="font-bold text-xs sm:text-sm text-slate-800 leading-snug mt-1" title="${this.esc(p.product_name)}">${this.esc(p.product_name)}</h4>
                        </div>
                    </div>

                    <!-- Danh sách các nút gửi tài liệu kỹ thuật -->
                    <div class="flex items-center gap-1.5 flex-wrap pt-1 border-t border-slate-100">
                        <!-- 1. Datasheet -->
                        ${p.has_datasheet ? `
                            <div class="inline-flex items-center rounded-xl bg-emerald-50 border border-emerald-200 overflow-hidden shadow-2xs">
                                <button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${p.id}, 'datasheet')" class="px-2.5 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100 transition flex items-center gap-1 cursor-pointer">
                                    <i class="fas fa-file-pdf text-emerald-600"></i> Gửi Datasheet
                                </button>
                                <button type="button" data-url="${this.esc(p.doc_datasheet)}" data-name="Datasheet - ${this.esc(p.product_name)}" onclick="window.ZaloCRM.handleOpenPdf(this)" class="p-1.5 border-l border-emerald-200 hover:bg-emerald-100 text-emerald-700 text-xs cursor-pointer" title="Xem trước PDF">
                                    <i class="fas fa-eye"></i>
                                </button>
                            </div>
                        ` : `<span class="px-2 py-1 rounded-xl bg-slate-50 text-slate-400 border border-slate-100 text-[11px] italic">Chưa có Datasheet</span>`}

                        <!-- 2. CO / CQ -->
                        ${p.has_cocq ? `
                            <div class="inline-flex items-center rounded-xl bg-blue-50 border border-blue-200 overflow-hidden shadow-2xs">
                                <button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${p.id}, 'cocq')" class="px-2.5 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-100 transition flex items-center gap-1 cursor-pointer">
                                    <i class="fas fa-certificate text-blue-600"></i> Gửi CO/CQ
                                </button>
                                <a href="${this.esc(p.doc_cocq)}" target="_blank" rel="noopener noreferrer" class="p-1.5 border-l border-blue-200 hover:bg-blue-100 text-blue-700 text-xs" title="Mở link hồ sơ CO/CQ">
                                    <i class="fas fa-arrow-up-right-from-square"></i>
                                </a>
                            </div>
                        ` : ''}

                        <!-- 3. HDSD / Manual -->
                        ${p.has_manual ? `
                            <div class="inline-flex items-center rounded-xl bg-purple-50 border border-purple-200 overflow-hidden shadow-2xs">
                                <button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${p.id}, 'manual')" class="px-2.5 py-1.5 text-xs font-bold text-purple-800 hover:bg-purple-100 transition flex items-center gap-1 cursor-pointer">
                                    <i class="fas fa-book-open text-purple-600"></i> Gửi HDSD
                                </button>
                                <button type="button" data-url="${this.esc(p.doc_manual)}" data-name="HDSD - ${this.esc(p.product_name)}" onclick="window.ZaloCRM.handleOpenPdf(this)" class="p-1.5 border-l border-purple-200 hover:bg-purple-100 text-purple-700 text-xs cursor-pointer" title="Xem trước HDSD">
                                    <i class="fas fa-eye"></i>
                                </button>
                            </div>
                        ` : ''}

                        <!-- 4. Catalog -->
                        ${p.has_catalog ? `
                            <div class="inline-flex items-center rounded-xl bg-amber-50 border border-amber-200 overflow-hidden shadow-2xs">
                                <button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${p.id}, 'catalog')" class="px-2.5 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-100 transition flex items-center gap-1 cursor-pointer">
                                    <i class="fas fa-book text-amber-600"></i> Gửi Catalog
                                </button>
                                <button type="button" data-url="${this.esc(p.doc_catalog)}" data-name="Catalog - ${this.esc(p.product_name)}" onclick="window.ZaloCRM.handleOpenPdf(this)" class="p-1.5 border-l border-amber-200 hover:bg-amber-100 text-amber-700 text-xs cursor-pointer" title="Xem Catalog">
                                    <i class="fas fa-eye"></i>
                                </button>
                            </div>
                        ` : ''}

                        <!-- 5. Hình Ảnh SP -->
                        ${p.has_image ? `
                            <button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${p.id}, 'image')" class="px-2.5 py-1.5 rounded-xl bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 font-bold text-xs transition flex items-center gap-1 cursor-pointer shadow-2xs">
                                <i class="fas fa-image text-teal-600"></i> Gửi Ảnh SP
                            </button>
                        ` : ''}
                    </div>
                </div>
            `).join('');
        },

        async sendTechnicalDoc(productId, docType) {
            const conv = this.state.currentConv;
            if (!conv) return window.ZaloCRM.toastAuto('Vui lòng chọn một hội thoại khách hàng trước khi gửi tài liệu!');
            const cust = this.state.currentCustomer || {};

            if (!confirm(`Bạn có chắc muốn gửi tài liệu ${docType.toUpperCase()} của sản phẩm này đến khách hàng ${cust.name}?`)) return;

            try {
                this.showToast('Đang gửi tài liệu qua Zalo...', 'info');
                await this.api(`/customers/${cust.id}/send-technical-doc`, {
                    method: 'POST',
                    body: {
                        conversationId: conv.id,
                        productId,
                        docType
                    }
                });
                this.closeTechnicalDocsModal();
                this.showToast('Đã gửi tài liệu kỹ thuật thành công!', 'success');
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi gửi tài liệu: ' + err.message);
            }
        },

        /* ============================================================== */
        /* TRÌNH XEM TRƯỚC TẬP TIN PDF (MODAL PDF VIEWER)                 */
        /* ============================================================== */
        openPdfViewer(url, title = 'Tài liệu PDF', size = '') {
            const modal = document.getElementById('zcrm-modal-pdf-viewer');
            const frame = document.getElementById('zcrm-pdf-frame');
            const titleEl = document.getElementById('zcrm-pdf-title');
            const sizeEl = document.getElementById('zcrm-pdf-size');
            const dlBtn = document.getElementById('zcrm-pdf-download-btn');
            const tabBtn = document.getElementById('zcrm-pdf-tab-btn');

            if (!modal || !frame) return;

            titleEl.innerText = title;
            sizeEl.innerText = size || 'PDF Document';
            dlBtn.href = url;
            tabBtn.href = url;

            let frameUrl = url;
            if (frameUrl && frameUrl.includes('drive.google.com/file/d/')) {
                frameUrl = frameUrl.replace(/\/view(\?.*)?$/, '/preview');
                if (!frameUrl.includes('/preview')) {
                    frameUrl = frameUrl.replace(/\/edit(\?.*)?$/, '/preview');
                }
            }
            frame.src = frameUrl;

            modal.classList.remove('hidden');
        },

        closePdfViewer() {
            const modal = document.getElementById('zcrm-modal-pdf-viewer');
            const frame = document.getElementById('zcrm-pdf-frame');
            if (modal) modal.classList.add('hidden');
            if (frame) frame.src = '';
        },

        /* ============================================================== */
        /* LƯU TRỮ VĨNH VIỄN MEDIA & TẬP TIN (SERVER ARCHIVE)             */
        /* ============================================================== */
        async syncMessageMedia(messageId) {
            try {
                this.showToast('Đang tải và lưu trữ vĩnh viễn vào hệ thống...', 'info');
                const res = await this.api(`/messages/${messageId}/sync-media`, { method: 'POST' });
                this.showToast(res.message || 'Đã lưu trữ thành công!', 'success');
                const m = this.state.messages.find(x => x.id === messageId);
                if (m) {
                    m.is_synced = 1;
                    if (res.attachment_url) m.attachment_url = res.attachment_url;
                    this.renderMessages();
                }
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi lưu trữ media: ' + err.message);
            }
        },

        /* ============================================================== */
        /* TÍCH HỢP NỀN TẢNG WORKPLACE HAI CHIỀU                          */
        /* ============================================================== */
        async openShareToWorkplaceModal(messageId) {
            const m = this.state.messages.find(x => x.id === messageId);
            if (!m) return window.ZaloCRM.toastAuto('Không tìm thấy tin nhắn cần chia sẻ!');

            const modal = document.getElementById('zcrm-modal-share-workplace');
            const inpId = document.getElementById('zcrm-share-msg-id');
            const previewBox = document.getElementById('zcrm-share-preview-box');
            const noteEl = document.getElementById('zcrm-share-note');

            if (!modal) return;
            inpId.value = messageId;
            if (noteEl) noteEl.value = '';

            const cust = this.state.currentCustomer || {};
            let attachThumb = '';
            if (m.attachment_url) {
                if (/\.(jpg|jpeg|png|webp|gif)(\?.*)?$/i.test(m.attachment_url)) {
                    attachThumb = `<div class="mt-1.5 rounded-lg overflow-hidden max-w-[120px]"><img src="${this.esc(m.attachment_url)}" class="w-full h-auto"></div>`;
                } else {
                    attachThumb = `<div class="mt-1 text-[11px] font-bold text-blue-600 flex items-center gap-1"><i class="fas fa-paperclip"></i> ${this.esc(m.attachment_name || 'Tập tin đính kèm')}</div>`;
                }
            }

            previewBox.innerHTML = `
                <div class="font-bold text-slate-800 text-[11px] flex items-center gap-1">
                    <i class="fab fa-weixin text-blue-600"></i> ${this.esc(m.sender_name || cust.name)} · <span class="font-normal text-slate-400">${this.formatTime(m.created_at)}</span>
                </div>
                <div class="text-xs text-slate-600 bg-white p-2 rounded-xl border border-slate-200 mt-1 whitespace-pre-wrap">${this.esc(m.content || '[Tập tin đính kèm]')}</div>
                ${attachThumb}
            `;

            await this.loadWorkplaceChannels();
            modal.classList.remove('hidden');
        },

        closeShareToWorkplaceModal() {
            const modal = document.getElementById('zcrm-modal-share-workplace');
            if (modal) modal.classList.add('hidden');
        },

        async loadWorkplaceChannels() {
            const sel = document.getElementById('zcrm-share-channel-select');
            if (!sel) return;
            try {
                if (!this.state.workplaceChannels.length) {
                    const channels = await this.api('/workplace-channels');
                    this.state.workplaceChannels = channels || [];
                }
                sel.innerHTML = `
                    <option value="">-- Chọn phòng ban / kênh tiếp nhận --</option>
                    ${this.state.workplaceChannels.map(c => `
                        <option value="${c.id}"># ${c.name} (${c.type === 'PUBLIC' ? 'Công khai' : 'Nhóm riêng'})</option>
                    `).join('')}
                `;
            } catch (err) {
                sel.innerHTML = '<option value="">Lỗi nạp danh sách kênh Workplace</option>';
            }
        },

        async submitShareToWorkplace() {
            const msgId = document.getElementById('zcrm-share-msg-id')?.value;
            const channelId = document.getElementById('zcrm-share-channel-select')?.value;
            const note = (document.getElementById('zcrm-share-note')?.value || '').trim();
            const priority = document.querySelector('input[name="zcrm-share-priority"]:checked')?.value || 'NORMAL';

            if (!channelId) return window.ZaloCRM.toastAuto('Vui lòng chọn Kênh / Phòng ban Workplace tiếp nhận!');

            try {
                this.showToast('Đang chia sẻ sang Workplace...', 'info');
                const res = await this.api(`/messages/${msgId}/share-to-workplace`, {
                    method: 'POST',
                    body: { channelId, note, priority }
                });
                this.closeShareToWorkplaceModal();
                this.showToast(`Đã chia sẻ thành công sang kênh "${res.channelName}"!`, 'success');

                const m = this.state.messages.find(x => x.id === msgId);
                if (m) {
                    m.workplace_shared_at = new Date().toISOString();
                    this.renderMessages();
                }
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi chia sẻ Workplace: ' + err.message);
            }
        },

        async openWorkplaceInboundModal() {
            const modal = document.getElementById('zcrm-modal-workplace-inbound');
            if (!modal) return;
            modal.classList.remove('hidden');

            if (!this.state.workplaceChannels.length) {
                await this.loadWorkplaceChannels();
            }

            const chanBar = document.getElementById('zcrm-wp-inbound-channels');
            if (chanBar) {
                chanBar.innerHTML = `
                    <button type="button" onclick="window.ZaloCRM.loadWorkplaceInboundMessages('')" class="zcrm-wp-chan-btn px-2.5 py-1.5 rounded-xl bg-indigo-600 text-white font-bold shrink-0" data-cid="">Tất cả kênh</button>
                    ${this.state.workplaceChannels.map(c => `
                        <button type="button" onclick="window.ZaloCRM.loadWorkplaceInboundMessages(${c.id})" class="zcrm-wp-chan-btn px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200 font-semibold shrink-0" data-cid="${c.id}">
                            <i class="fas ${c.icon || 'fa-hashtag'} mr-1"></i>${this.esc(c.name)}
                        </button>
                    `).join('')}
                `;
            }

            this.loadWorkplaceInboundMessages('');
        },

        closeWorkplaceInboundModal() {
            const modal = document.getElementById('zcrm-modal-workplace-inbound');
            if (modal) modal.classList.add('hidden');
        },

        async loadWorkplaceInboundMessages(channelId = '') {
            const box = document.getElementById('zcrm-wp-inbound-messages');
            if (box) box.innerHTML = '<div class="py-16 text-center text-slate-400 text-xs"><i class="fas fa-spinner fa-spin mr-1"></i>Đang tải dữ liệu từ Workplace...</div>';

            document.querySelectorAll('.zcrm-wp-chan-btn').forEach(b => {
                if (String(b.dataset.cid) === String(channelId)) {
                    b.className = 'zcrm-wp-chan-btn px-2.5 py-1.5 rounded-xl bg-indigo-600 text-white font-bold shrink-0';
                } else {
                    b.className = 'zcrm-wp-chan-btn px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200 font-semibold shrink-0';
                }
            });

            try {
                const url = channelId ? `/workplace-messages?channelId=${channelId}` : '/workplace-messages';
                const items = await this.api(url);
                if (!items || !items.length) {
                    box.innerHTML = '<div class="py-16 text-center text-slate-400 text-xs">Không có bài đăng hoặc tài liệu nào từ kênh này.</div>';
                    return;
                }

                box.innerHTML = items.map(item => {
                    let atts = [];
                    try {
                        atts = Array.isArray(item.attachments) ? item.attachments : (typeof item.attachments === 'string' ? JSON.parse(item.attachments) : []);
                    } catch(e) {}

                    return `
                        <div class="p-3 rounded-2xl border border-slate-200 bg-white hover:border-indigo-300 hover:bg-indigo-50/10 transition shadow-2xs space-y-2">
                            <div class="flex items-center justify-between gap-2">
                                <div class="flex items-center gap-1.5 min-w-0">
                                    <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700"># ${this.esc(item.channel_name)}</span>
                                    <span class="font-bold text-xs text-slate-800 truncate">${this.esc(item.sender_name)}</span>
                                    <span class="text-[10px] text-slate-400 font-normal">· ${this.formatTime(item.created_at)}</span>
                                </div>
                                <button type="button" onclick="window.ZaloCRM.sendWorkplaceMessageToZalo(${item.id})" class="px-2.5 py-1 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center gap-1 shadow-md shadow-indigo-500/20 cursor-pointer shrink-0">
                                    <i class="fas fa-paper-plane text-[10px]"></i> Gửi vào Zalo
                                </button>
                            </div>
                            <div class="text-xs text-slate-700 bg-slate-50 p-2.5 rounded-xl border border-slate-100 leading-relaxed whitespace-pre-wrap">${this.esc(item.content)}</div>
                            ${atts.length > 0 ? `
                                <div class="flex gap-2 overflow-x-auto no-scrollbar pt-1">
                                    ${atts.map(a => `
                                        <div class="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-blue-50 text-blue-800 text-[11px] font-semibold border border-blue-200/60 shrink-0">
                                            <i class="fas fa-paperclip text-blue-600"></i> <span class="truncate max-w-[140px]">${this.esc(a.name || 'Tài liệu')}</span>
                                        </div>
                                    `).join('')}
                                </div>
                            ` : ''}
                        </div>
                    `;
                }).join('');
            } catch (err) {
                if (box) box.innerHTML = `<div class="p-8 text-center text-red-500 text-xs">Lỗi: ${this.esc(err.message)}</div>`;
            }
        },

        async sendWorkplaceMessageToZalo(wpMsgId) {
            const conv = this.state.currentConv;
            if (!conv) return window.ZaloCRM.toastAuto('Vui lòng chọn một hội thoại khách hàng trước khi chuyển tiếp!');
            const cust = this.state.currentCustomer || {};

            if (!confirm(`Bạn có chắc muốn chuyển tiếp nội dung/tài liệu này từ Workplace đến khách hàng ${cust.name}?`)) return;

            try {
                this.showToast('Đang gửi tin nhắn qua Zalo...', 'info');
                await this.api(`/workplace-messages/${wpMsgId}/send-to-zalo`, {
                    method: 'POST',
                    body: { conversationId: conv.id }
                });
                this.closeWorkplaceInboundModal();
                this.showToast('Đã gửi tài liệu Workplace sang Zalo thành công!', 'success');
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi gửi sang Zalo: ' + err.message);
            }
        }
    };

    window.ZaloCRM = ZaloCRM;
    // Tự động kích hoạt khi module được tải vào main-content
    ZaloCRM.init();
})();
