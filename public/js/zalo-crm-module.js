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
            },
            replyTarget: null,
            groupMembers: [],
            _mentionList: [],
            _mentionSelectedIndex: 0,
            shareMsgId: null,
            shareTargetTab: 'zalo',
            shareFilter: 'all',
            shareSearch: '',
            shareSelectedConvIds: new Set(),
            soundEnabled: localStorage.getItem('zcrm_sound_enabled') !== 'false',
            unreadSummary: { total_unread: 0, unread_convs: 0, unreplied_convs: 0, needs_action_convs: 0, unread_groups: 0 },
            _audioCtx: null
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

        /* ==================== ÂM THANH & THÔNG BÁO TIN NHẮN ==================== */
        playNotificationSound() {
            if (!this.state.soundEnabled) return;
            try {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtx) return;
                if (!this.state._audioCtx) {
                    this.state._audioCtx = new AudioCtx();
                }
                if (this.state._audioCtx.state === 'suspended') {
                    this.state._audioCtx.resume().catch(() => {});
                }
                const ctx = this.state._audioCtx;
                const now = ctx.currentTime;

                // Âm thanh thông báo 2 âm sắc trong trẻo, êm dịu (F5 -> A5):
                const osc1 = ctx.createOscillator();
                const gain1 = ctx.createGain();
                osc1.type = 'sine';
                osc1.frequency.setValueAtTime(698.46, now);
                gain1.gain.setValueAtTime(0, now);
                gain1.gain.linearRampToValueAtTime(0.25, now + 0.02);
                gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
                osc1.connect(gain1);
                gain1.connect(ctx.destination);
                osc1.start(now);
                osc1.stop(now + 0.25);

                const osc2 = ctx.createOscillator();
                const gain2 = ctx.createGain();
                osc2.type = 'sine';
                osc2.frequency.setValueAtTime(880.00, now + 0.08);
                gain2.gain.setValueAtTime(0, now + 0.08);
                gain2.gain.linearRampToValueAtTime(0.3, now + 0.1);
                gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
                osc2.connect(gain2);
                gain2.connect(ctx.destination);
                osc2.start(now + 0.08);
                osc2.stop(now + 0.45);
            } catch(err) {
                console.warn('[Zalo Sound Error]:', err);
            }
        },

        toggleSound() {
            this.state.soundEnabled = !this.state.soundEnabled;
            localStorage.setItem('zcrm_sound_enabled', this.state.soundEnabled ? 'true' : 'false');
            this.updateSoundButtonUI();
            if (this.state.soundEnabled) {
                this.playNotificationSound();
                this.toastAuto('Đã BẬT chuông thông báo tin nhắn mới 🔔');
            } else {
                this.toastAuto('Đã TẮT chuông thông báo 🔕');
            }
        },

        updateSoundButtonUI() {
            const btn = document.getElementById('zcrm-sound-btn');
            const icon = document.getElementById('zcrm-sound-icon');
            const text = document.getElementById('zcrm-sound-text');
            if (!btn || !icon) return;
            if (this.state.soundEnabled) {
                icon.className = 'fas fa-volume-high text-blue-600 text-sm';
                if (text) text.innerText = 'Chuông: BẬT';
                btn.classList.remove('bg-rose-50', 'border-rose-200', 'text-rose-700');
                btn.classList.add('bg-slate-50', 'border-slate-200', 'text-slate-700');
                btn.title = 'Chuông thông báo tin nhắn: Đang BẬT (Bấm để tắt)';
            } else {
                icon.className = 'fas fa-volume-xmark text-rose-500 text-sm';
                if (text) text.innerText = 'Chuông: TẮT';
                btn.classList.remove('bg-slate-50', 'border-slate-200', 'text-slate-700');
                btn.classList.add('bg-rose-50', 'border-rose-200', 'text-rose-700');
                btn.title = 'Chuông thông báo tin nhắn: Đang TẮT (Bấm để bật)';
            }
        },

        requestDesktopNotification() {
            if (!('Notification' in window)) {
                this.toastAuto('Trình duyệt của bạn không hỗ trợ thông báo Desktop.');
                return;
            }
            if (Notification.permission === 'granted') {
                this.toastAuto('Thông báo Desktop đã được bật sẵn sàng! 🔔');
                this.showDesktopNotification('Zalo CRM Pro', 'Hệ thống thông báo đẩy đã sẵn sàng!', null, null);
                return;
            }
            Notification.requestPermission().then(permission => {
                if (permission === 'granted') {
                    this.toastAuto('Đã cấp quyền thông báo Desktop thành công! 🔔');
                    this.showDesktopNotification('Zalo CRM Pro', 'Bạn sẽ nhận được thông báo khi có tin nhắn mới.', null, null);
                } else {
                    this.toastAuto('Bạn đã từ chối quyền thông báo trên trình duyệt.');
                }
            });
        },

        showDesktopNotification(title, body, convId, customerId) {
            if (!('Notification' in window) || Notification.permission !== 'granted') return;
            try {
                const notif = new Notification(title, {
                    body: body || 'Bạn có tin nhắn Zalo mới',
                    icon: 'https://app.sungo.vn/favicon.ico',
                    tag: 'zalo-msg-' + (convId || 'general'),
                    renotify: true
                });
                notif.onclick = () => {
                    window.focus();
                    if (convId && window.ZaloCRM) {
                        window.ZaloCRM.switchTab('chat');
                        window.ZaloCRM.selectConversation(convId, customerId);
                    }
                    notif.close();
                };
                setTimeout(() => notif.close(), 6000);
            } catch(e) {}
        },

        async loadConversationsSummary() {
            try {
                const qs = this.state.accountId !== 'all' ? `?zaloAccountId=${this.state.accountId}` : '';
                const summary = await this.api('/conversations/summary' + qs);
                if (summary) {
                    this.state.unreadSummary = summary;
                    this.updateBadgeUI();
                }
            } catch(e) {
                console.warn('loadConversationsSummary error:', e.message);
            }
        },

        updateBadgeUI() {
            const s = this.state.unreadSummary || {};
            const navUnread = document.getElementById('zcrm-nav-unread');
            const unreadPill = document.getElementById('zcrm-unread-pill');
            const needsActionPill = document.getElementById('zcrm-needs-action-pill');
            const groupsPill = document.getElementById('zcrm-groups-unread-pill');

            if (navUnread) {
                const total = Number(s.total_unread || 0);
                if (total > 0) {
                    navUnread.innerText = total > 99 ? '99+' : total;
                    navUnread.classList.remove('hidden');
                } else {
                    navUnread.classList.add('hidden');
                }
            }

            if (needsActionPill) {
                const cnt = Number(s.needs_action_convs || 0);
                if (cnt > 0) {
                    needsActionPill.innerText = cnt > 99 ? '99+' : cnt;
                    needsActionPill.classList.remove('hidden');
                } else {
                    needsActionPill.classList.add('hidden');
                }
            }

            if (unreadPill) {
                const cnt = Number(s.unread_convs || 0);
                if (cnt > 0) {
                    unreadPill.innerText = cnt > 99 ? '99+' : cnt;
                    unreadPill.classList.remove('hidden');
                } else {
                    unreadPill.classList.add('hidden');
                }
            }

            if (groupsPill) {
                const cnt = Number(s.unread_groups || 0);
                if (cnt > 0) {
                    groupsPill.innerText = cnt > 99 ? '99+' : cnt;
                    groupsPill.classList.remove('hidden');
                } else {
                    groupsPill.classList.add('hidden');
                }
            }
        },

        async markCurrentConvUnread() {
            if (!this.state.currentConv?.id) {
                this.toastAuto('Chưa chọn hội thoại');
                return;
            }
            try {
                await this.api(`/conversations/${this.state.currentConv.id}/mark-unread`, { method: 'POST' });
                this.toastAuto('Đã đánh dấu chưa đọc cho hội thoại này ✉️');
                if (window.innerWidth < 768) {
                    this.backToConversationsList();
                }
                await Promise.all([
                    this.loadConversations(false),
                    this.loadConversationsSummary()
                ]);
            } catch(err) {
                this.toastAuto('Lỗi đánh dấu chưa đọc: ' + err.message);
            }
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
                if (res.status === 404 && !json.error) throw new Error('Máy chủ chưa có chức năng này — cần khởi động lại / deploy bản mới nhất.');
                throw new Error(json.error || 'Có lỗi xảy ra khi gọi API Zalo CRM');
            }
            return json.data;
        },

        destroy() {
            this._destroyed = true;
            this.stopQRPoll();
            clearTimeout(this._reloadConvTimer);
            clearTimeout(this._searchTimer);
            clearTimeout(this._erpSearchTimer);
            if (this._liveCallPollTimer) { clearInterval(this._liveCallPollTimer); this._liveCallPollTimer = null; }
            if (this._liveCallDurationTimer) { clearInterval(this._liveCallDurationTimer); this._liveCallDurationTimer = null; }
            if (this._ringtoneTimer) { clearInterval(this._ringtoneTimer); this._ringtoneTimer = null; }
            if (this.state.socket) {
                try {
                    this.state.socket.removeAllListeners();
                    this.state.socket.disconnect();
                } catch (e) {}
                this.state.socket = null;
            }
            if (this._onDocClick) document.removeEventListener('click', this._onDocClick);
            if (this._onWinResize) window.removeEventListener('resize', this._onWinResize);
            if (this._onHashChange) window.removeEventListener('hashchange', this._onHashChange);
            if (this._onPopState) window.removeEventListener('popstate', this._onPopState);
            document.getElementById('zcrm-staff-access-modal')?.remove();
            document.getElementById('zcrm-account-staff-modal')?.remove();
            document.getElementById('zcrm-tag-editor')?.remove();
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

            if (this._destroyed) return;

            // Khởi tạo trạng thái âm thanh & unlock AudioContext khi người dùng chạm/click lần đầu
            const unlockAudio = () => {
                if (!this.state._audioCtx) {
                    try {
                        const AudioCtx = window.AudioContext || window.webkitAudioContext;
                        if (AudioCtx) this.state._audioCtx = new AudioCtx();
                    } catch(e) {}
                }
                if (this.state._audioCtx && this.state._audioCtx.state === 'suspended') {
                    this.state._audioCtx.resume().catch(() => {});
                }
                document.removeEventListener('click', unlockAudio);
                document.removeEventListener('touchstart', unlockAudio);
                document.removeEventListener('keydown', unlockAudio);
            };
            document.addEventListener('click', unlockAudio);
            document.addEventListener('touchstart', unlockAudio);
            document.addEventListener('keydown', unlockAudio);

            this.updateSoundButtonUI();
            this.loadConversationsSummary();

            // Mở tab mặc định
            this.switchTab('chat');

            // Đóng Emoji Picker, Dropdown Mention, và Menu tác vụ khi click bên ngoài
            this._onDocClick = (e) => {
                const picker = document.getElementById('zcrm-emoji-picker');
                const btn = document.getElementById('zcrm-btn-emoji');
                if (picker && !picker.classList.contains('hidden')) {
                    if (!picker.contains(e.target) && !btn?.contains(e.target)) {
                        picker.classList.add('hidden');
                    }
                }

                const mentionDropdown = document.getElementById('zcrm-mention-dropdown');
                const chatInput = document.getElementById('zcrm-chat-input');
                if (mentionDropdown && !mentionDropdown.classList.contains('hidden')) {
                    if (!mentionDropdown.contains(e.target) && !chatInput?.contains(e.target)) {
                        mentionDropdown.classList.add('hidden');
                    }
                }

                const msgMenu = document.getElementById('zcrm-message-context-menu');
                if (msgMenu && !msgMenu.classList.contains('hidden')) {
                    if (!msgMenu.contains(e.target)) {
                        msgMenu.classList.add('hidden');
                    }
                }
            };
            document.addEventListener('click', this._onDocClick);

            // Xử lý responsive tự động khi xoay màn hình hoặc đổi độ phân giải
            this._onWinResize = () => {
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
            };
            window.addEventListener('resize', this._onWinResize);

            // Tự động gỡ zcrm-chat-active khi chuyển module khác hoặc nhấn Back trình duyệt
            this._onHashChange = () => {
                if (!window.location.hash.startsWith('#zalo-crm')) {
                    document.body.classList.remove('zcrm-chat-active');
                }
            };
            window.addEventListener('hashchange', this._onHashChange);

            this._onPopState = () => {
                if (document.body.classList.contains('zcrm-chat-active') && window.innerWidth < 768) {
                    this.backToConversationsList();
                }
            };
            window.addEventListener('popstate', this._onPopState);

            // Tự động cuộn xuống tin nhắn mới nhất khi bàn phím ảo bật lên trên Mobile (nếu người dùng đang ở đáy)
            const chatInput = document.getElementById('zcrm-chat-input');
            if (chatInput) {
                chatInput.addEventListener('focus', () => {
                    setTimeout(() => {
                        const msgBox = document.getElementById('zcrm-messages-list');
                        if (msgBox) {
                            const isNearBottom = (msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight) <= 200;
                            if (isNearBottom) msgBox.scrollTop = msgBox.scrollHeight;
                        }
                    }, 250);
                });
            }

            // Cập nhật trạng thái nút Bật/Tắt Push & Chuông Zalo trên thiết bị này
            if (window.modNotifications && typeof window.modNotifications.syncZaloToggleUI === 'function') {
                window.modNotifications.syncZaloToggleUI();
            }

            // Hỗ trợ mở thẳng hội thoại từ URL hash (#zalo-crm?conv_id=...&customer_id=...) hoặc biến toàn cục
            try {
                const hashQuery = (window.location.hash || '').split('?')[1] || '';
                if (hashQuery) {
                    const hp = new URLSearchParams(hashQuery);
                    if (hp.get('conv_id') && !window.__zcrm_open_conv_id) {
                        window.__zcrm_open_conv_id = hp.get('conv_id');
                    } else if (hp.get('customer_id') && !window.__zcrm_open_customer_id) {
                        window.__zcrm_open_customer_id = hp.get('customer_id');
                    }
                }
            } catch (_) {}

            // Kiểm tra nếu có yêu cầu mở hội thoại từ CRM khác hoặc Workplace
            if (window.__zcrm_open_conv_id) {
                const targetConvId = window.__zcrm_open_conv_id;
                delete window.__zcrm_open_conv_id;
                setTimeout(() => this.selectConversation(targetConvId), 500);
            } else if (window.__zcrm_open_customer_id) {
                const targetId = window.__zcrm_open_customer_id;
                delete window.__zcrm_open_customer_id;
                setTimeout(() => this.selectConversationByCustomerId(targetId), 500);
            }
        },

        initSocket() {
            if (this.state.socket || this._destroyed) return;
            const token = localStorage.getItem('sungo_token') || '';
            try {
                if (typeof io !== 'function') return;
                const socket = io(window.location.origin, {
                    auth: { token }
                });
                this.state.socket = socket;

                socket.on('connect', () => {
                    if (this._destroyed) return;
                    // Kết nối lại sau khi rớt mạng: đồng bộ lại để không sót tin trong lúc mất kết nối
                    if (this._socketWasDown) {
                        this._socketWasDown = false;
                        this.scheduleReloadConversations();
                        const cid = this.state.currentConv?.id;
                        if (cid) this.api(`/conversations/${cid}/messages`).then(ms => {
                            if (!this._destroyed && this.state.currentConv?.id === cid) { this.state.messages = ms || []; this.renderMessages(); }
                        }).catch(() => {});
                    }
                    const badge = document.getElementById('zcrm-live-badge');
                    if (badge) {
                        badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span> Realtime Đã Kết Nối';
                        badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 flex items-center gap-1';
                    }
                });

                socket.on('disconnect', () => {
                    if (this._destroyed) return;
                    this._socketWasDown = true;
                    const badge = document.getElementById('zcrm-live-badge');
                    if (badge) {
                        badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-slate-400"></span> Ngoại Tuyến';
                        badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500 flex items-center gap-1';
                    }
                });

                socket.on('new_message', data => {
                    if (this._destroyed) return;
                    this.onReceiveNewMessage(data);
                });

                socket.on('message_updated', data => {
                    if (this._destroyed) return;
                    if (data?.message && this.state.currentConv && (!data.message.conversation_id || data.message.conversation_id === this.state.currentConv.id) && this.state.messages) {
                        const idx = this.state.messages.findIndex(m => m.id === data.message.id);
                        if (idx !== -1) {
                            this.state.messages[idx] = data.message;
                            this.renderMessages();
                        }
                    }
                });

                socket.on('message_reactions_updated', data => {
                    if (this._destroyed) return;
                    if (this.state.currentConv && this.state.messages && data?.messageId) {
                        const m = this.state.messages.find(x => x.id === data.messageId);
                        if (m) {
                            m.reactions = data.reactions;
                            this.renderMessages();
                        }
                    }
                });

                socket.on('conversation_updated', () => {
                    if (this._destroyed) return;
                    this.scheduleReloadConversations();
                    this.loadConversationsSummary();
                });

                // Tin nhân viên vừa gửi nhưng worker không gửi được → gỡ tin tạm khỏi khung chat và chống race condition
                socket.on('message_failed', data => {
                    if (this._destroyed || !data?.messageId) return;
                    this._failedMsgIds = this._failedMsgIds || new Set();
                    this._failedMsgIds.add(data.messageId);
                    if (this.state.messages) {
                        const before = this.state.messages.length;
                        this.state.messages = this.state.messages.filter(m => m.id !== data.messageId);
                        if (this.state.messages.length !== before) this.renderMessages();
                    }
                });

                // Sự kiện quá lớn nên chỉ báo làm mới
                socket.on('zalo_refresh', () => {
                    if (this._destroyed) return;
                    this.scheduleReloadConversations();
                    this.loadConversationsSummary();
                    const cid = this.state.currentConv?.id;
                    if (cid) this.api(`/conversations/${cid}/messages`).then(ms => {
                        if (!this._destroyed && this.state.currentConv?.id === cid) { this.state.messages = ms || []; this.renderMessages(); }
                    }).catch(() => {});
                });

                socket.on('message_recalled', data => {
                    if (this._destroyed) return;
                    this.onMessageRecalled(data);
                });

                socket.on('staff_chat_collision', data => {
                    if (this._destroyed) return;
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
                    if (this._destroyed) return;
                    this.loadAccounts();
                });

                socket.on('access_changed', async () => {
                    if (this._destroyed) return;
                    await this.loadAccounts();
                    this.loadConversations(false);
                    this.loadConversationsSummary();
                    if (this.state.activeTab === 'staff') this.loadStaff();
                });

                socket.on('system_notification', data => {
                    if (this._destroyed || !data) return;
                    const msgText = `${data.title ? data.title + ': ' : ''}${data.message || ''}`.trim();
                    const toastType = data.type === 'error' ? 'error' : (data.type === 'success' ? 'success' : 'info');
                    if (typeof this.showToast === 'function' && msgText) {
                        this.showToast(msgText, toastType);
                    }
                });

                socket.on('zalo_call_signal', data => {
                    if (this._destroyed) return;
                    this.handleZaloCallSignal(data);
                });
            } catch(e) {
                console.warn('Socket.IO init warning:', e.message);
            }
        },

        switchTab(tabId) {
            this.state.activeTab = tabId;
            document.body.classList.remove('zcrm-chat-active');
            if (window.innerWidth < 768 && tabId === 'chat') {
                const sidebar = document.getElementById('zcrm-conv-sidebar');
                const chatBox = document.getElementById('zcrm-chat-box');
                if (this.state.currentConv && this.state.currentConv.id) {
                    if (sidebar) sidebar.classList.add('hidden');
                    if (chatBox) chatBox.classList.remove('hidden');
                    document.body.classList.add('zcrm-chat-active');
                } else {
                    if (sidebar) sidebar.classList.remove('hidden');
                    if (chatBox) chatBox.classList.add('hidden');
                }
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
                const navEl = activeBtn.parentElement;
                if (navEl && navEl.tagName === 'NAV') {
                    const offset = activeBtn.offsetLeft - (navEl.clientWidth / 2) + (activeBtn.clientWidth / 2);
                    navEl.scrollTo({ left: Math.max(0, offset), behavior: 'smooth' });
                }
            }

            const activeView = document.getElementById(`zcrm-view-${tabId}`);
            if (activeView) activeView.classList.remove('hidden');

            if (tabId === 'chat') {
                this.loadConversations();
            } else if (tabId === 'debts') {
                this.loadDebts();
            } else if (tabId === 'accounts') {
                this.loadAccounts();
            } else if (tabId === 'settings') {
                this.loadSettings();
            } else if (tabId === 'staff') {
                this.loadStaff();
            } else if (tabId === 'audit') {
                this.loadAuditLogs();
            }
        },

        changeAccount(accId) {
            this.state.accountId = accId;
            if (this.state.currentConv && accId !== 'all' && this.state.currentConv.zalo_account_id && this.state.currentConv.zalo_account_id !== accId) {
                this.state.currentConv = null;
                this.state.currentCustomer = null;
                this.state.messages = [];
                document.getElementById('zcrm-chat-panel')?.classList.add('hidden');
                document.getElementById('zcrm-chat-empty')?.classList.remove('hidden');
                this.closeCustomerDrawer();
            }
            if (this.state.activeTab === 'chat') {
                this.loadConversations();
                this.loadConversationsSummary();
            } else if (this.state.activeTab === 'debts') {
                this.loadDebts();
            }
        },

        /* ==================== ACCOUNTS ==================== */
        async loadAccounts() {
            try {
                const accounts = await this.api('/accounts');
                if (this._destroyed) return;
                this.state.accounts = accounts || [];

                const allowedIds = new Set(this.state.accounts.map(a => a.id));
                if (this.state.accounts.length === 0) {
                    this.state.accountId = 'none';
                } else if (this.state.accounts.length === 1) {
                    this.state.accountId = this.state.accounts[0].id;
                } else if (this.state.accountId !== 'all' && !allowedIds.has(this.state.accountId)) {
                    this.state.accountId = 'all';
                }

                // Nếu hội thoại đang mở thuộc Zalo không còn nằm trong quyền của user -> đóng ngay
                if (this.state.currentConv?.zalo_account_id && (!allowedIds.has(this.state.currentConv.zalo_account_id) || (this.state.accountId !== 'all' && this.state.currentConv.zalo_account_id !== this.state.accountId))) {
                    this.state.currentConv = null;
                    this.state.currentCustomer = null;
                    this.state.messages = [];
                    document.getElementById('zcrm-chat-panel')?.classList.add('hidden');
                    document.getElementById('zcrm-chat-empty')?.classList.remove('hidden');
                    this.closeCustomerDrawer();
                }

                const sel = document.getElementById('zcrm-account-select');
                if (sel) {
                    let html = '';
                    if (this.state.accounts.length === 0) {
                        html = '<option value="none">🔒 Chưa được phân quyền Zalo</option>';
                    } else if (this.state.accounts.length === 1) {
                        const a = this.state.accounts[0];
                        const st = a.status === 'connected' ? '🟢' : '⚪';
                        html = `<option value="${a.id}">${st} ${this.esc(a.name)} (${a.phone || 'Chưa có SĐT'})</option>`;
                    } else {
                        html = `<option value="all">🌐 Tất cả Zalo được phân quyền (${this.state.accounts.length})</option>`;
                        this.state.accounts.forEach(a => {
                            const st = a.status === 'connected' ? '🟢' : '⚪';
                            html += `<option value="${a.id}">${st} ${this.esc(a.name)} (${a.phone || 'Chưa có SĐT'})</option>`;
                        });
                    }
                    sel.innerHTML = html;
                    sel.value = this.state.accountId;
                }

                if (this.state.isAdmin) {
                    const manageAccounts = await this.api('/accounts?manage=1').catch(() => null);
                    if (!this._destroyed && Array.isArray(manageAccounts)) {
                        this.state.manageAccounts = manageAccounts;
                    }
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
            const listToRender = (this.state.isAdmin && Array.isArray(this.state.manageAccounts)) ? this.state.manageAccounts : this.state.accounts;
            if (!listToRender.length) {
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
            listToRender.forEach(a => {
                const isOnline = a.status === 'connected';
                const statusBadge = isOnline
                    ? '<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700 shrink-0"><i class="fas fa-circle text-[8px] mr-1"></i>Đang hoạt động</span>'
                    : '<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-500 shrink-0"><i class="fas fa-circle text-[8px] mr-1"></i>Ngắt kết nối</span>';

                const avatarSrc = a.avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(a.name);
                const assignedList = Array.isArray(a.assigned_staff) ? a.assigned_staff : [];
                const assignedText = assignedList.length > 0
                    ? assignedList.map(u => u.name).join(', ')
                    : (a.owner_name || 'Chưa gán nhân viên');

                html += `
                    <div class="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between space-y-4">
                        <div class="flex items-start justify-between gap-3">
                            <div class="flex items-center gap-3 min-w-0">
                                <img src="${avatarSrc}" class="w-12 h-12 rounded-2xl object-cover border border-slate-200 shrink-0" alt="">
                                <div class="min-w-0">
                                    <h4 class="font-black text-slate-900 text-sm truncate">${this.esc(a.name)}</h4>
                                    <p class="text-xs text-slate-500 font-mono">${this.esc(a.phone || 'Chưa cập nhật SĐT')}</p>
                                    <p class="text-[11px] text-blue-600 font-semibold mt-0.5"><i class="fas fa-users text-[10px] mr-1"></i>Nhân viên dùng: ${this.esc(assignedText)}</p>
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

                        <div class="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                            <button onclick="window.ZaloCRM.syncOldData('${a.id}', this)" class="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-500 text-amber-700 hover:text-white text-xs font-bold transition cursor-pointer" title="Kéo danh bạ bạn bè, nhóm chat và lịch sử tin nhắn cũ của Zalo này về CRM">
                                <i class="fas fa-cloud-arrow-down mr-1"></i>Đồng bộ dữ liệu cũ
                            </button>
                            ${this.state.isAdmin ? `
                            <button onclick="window.ZaloCRM.openAccountStaffModal('${a.id}')" class="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white text-xs font-bold transition cursor-pointer">
                                <i class="fas fa-users-cog mr-1"></i>Phân quyền NV (${assignedList.length})
                            </button>` : ''}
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

        async syncOldData(accountId = null, btnEl = null) {
            if (this.state._isSyncingOldData) {
                this.showToast('Đang đồng bộ', 'Hệ thống đang kéo dữ liệu cũ từ Zalo, vui lòng đợi giây lát...', 'info');
                return;
            }
            const targetAccountId = accountId || (this.state.accountId && this.state.accountId !== 'none' ? this.state.accountId : 'all');
            this.state._isSyncingOldData = true;

            const topBtn = btnEl || document.getElementById('zcrm-sync-old-btn');
            const origHtml = topBtn ? topBtn.innerHTML : '';
            if (topBtn) {
                topBtn.disabled = true;
                topBtn.classList.add('opacity-70', 'pointer-events-none');
                topBtn.innerHTML = '<i class="fas fa-spinner fa-spin text-xs mr-1"></i><span>Đang đồng bộ...</span>';
            }

            this.showToast(
                'Đang đồng bộ dữ liệu cũ Zalo...',
                'Hệ thống đang tải Danh bạ bạn bè, Nhóm chat và Lịch sử tin nhắn từ máy chủ Zalo.',
                'info'
            );

            try {
                const res = await this.api('/accounts/sync-history', {
                    method: 'POST',
                    body: { accountId: targetAccountId }
                });

                await Promise.all([
                    this.loadAccounts(),
                    this.loadConversations(),
                    this.loadConversationsSummary()
                ]);

                if (this.state.currentConv?.id) {
                    const msgs = await this.api(`/conversations/${this.state.currentConv.id}/messages`).catch(() => null);
                    if (Array.isArray(msgs)) {
                        this.state.messages = msgs;
                        this.renderMessages(true);
                    }
                }

                if (res?.background) {
                    this.showToast('Đang đồng bộ ngầm', res.message || 'Dữ liệu cũ đang được tải về và cập nhật tự động.', 'success');
                } else {
                    const fCount = res?.totalFriendsSynced || 0;
                    const gCount = res?.totalGroupsSynced || 0;
                    const mCount = res?.totalMessagesSynced || 0;
                    const eCount = res?.totalErpMatched || 0;
                    this.showToast(
                        'Đồng bộ dữ liệu Zalo hoàn tất!',
                        `Đã đồng bộ: +${fCount} khách danh bạ, ${gCount} nhóm chat, +${mCount} tin nhắn lịch sử${eCount > 0 ? `, tự khớp ${eCount} khách ERP` : ''}.`,
                        'success'
                    );
                }
            } catch (e) {
                this.showToast('Lỗi đồng bộ Zalo', e.message || 'Không thể đồng bộ dữ liệu cũ.', 'error');
            } finally {
                this.state._isSyncingOldData = false;
                if (topBtn) {
                    topBtn.disabled = false;
                    topBtn.classList.remove('opacity-70', 'pointer-events-none');
                    topBtn.innerHTML = origHtml;
                }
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
                btn.classList.remove('bg-slate-100', 'text-slate-600', 'font-medium', 'bg-amber-50', 'text-amber-800');
                btn.classList.add('bg-blue-600', 'text-white', 'font-bold', 'active');
            }
            this.loadConversations();
            this.loadConversationsSummary();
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
            if (this._destroyed) return;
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
                if (this._destroyed) return;
                this.state.conversations = data || [];
                if (showLoader) this.state.convRenderLimit = 80;
                this.renderConversationsList();
                this.loadConversationsSummary();
            } catch(e) {
                if (!this._destroyed && listEl) listEl.innerHTML = `<div class="p-6 text-center text-red-500 text-xs font-bold">Lỗi tải hội thoại: ${this.esc(e.message)}</div>`;
            }
        },

        showMoreConversations() {
            this.state.convRenderLimit = (this.state.convRenderLimit || 80) + 100;
            this.renderConversationsList();
        },

        filterConversations() {
            clearTimeout(this._searchTimer);
            this._searchTimer = setTimeout(() => {
                this.state.convRenderLimit = 80;
                this.loadConversations(false);
            }, 300);
        },

        renderConversationsList() {
            const listEl = document.getElementById('zcrm-conv-list');
            const countEl = document.getElementById('zcrm-conv-count');

            if (!listEl) return;
            if (countEl) countEl.innerText = this.state.conversations.length;

            this.updateBadgeUI();

            if (!this.state.accounts || this.state.accounts.length === 0) {
                listEl.innerHTML = `
                    <div class="p-8 text-center text-slate-400 text-xs">
                        <i class="fas fa-user-lock text-3xl mb-2 text-rose-400"></i>
                        <p class="font-bold text-slate-700">Chưa được phân quyền tài khoản Zalo</p>
                        <p class="text-[11px] text-slate-400 mt-1">Tài khoản hệ thống của bạn chưa được gán vào Zalo nào. Vui lòng liên hệ Admin để được cấp quyền trong mục "Phân Quyền Nhân Viên".</p>
                    </div>
                `;
                return;
            }

            if (!this.state.conversations.length) {
                listEl.innerHTML = `
                    <div class="p-8 text-center text-slate-400 text-xs">
                        <i class="fas fa-inbox text-3xl mb-2 text-slate-300"></i>
                        <p class="font-bold text-slate-600">Không tìm thấy hội thoại nào</p>
                        <p class="text-[11px] text-slate-400 mt-1">Khi khách nhắn tin đến Zalo được phân quyền của bạn, hội thoại sẽ lập tức xuất hiện tại đây.</p>
                    </div>
                `;
                return;
            }

            const visibleLimit = this.state.convRenderLimit || 80;
            const visibleConvs = this.state.conversations.slice(0, visibleLimit);

            let html = '';
            visibleConvs.forEach(c => {
                const isActive = this.state.currentConv && this.state.currentConv.id === c.conversation_id;
                const hasUnread = (c.unread_count || 0) > 0;
                const isUnreplied = Number(c.is_replied) === 0 && Boolean(c.last_message && String(c.last_message).trim());

                let activeClass = 'hover:bg-slate-50';
                if (isActive) {
                    activeClass = 'bg-blue-50/90 border-l-4 border-blue-600 shadow-2xs';
                } else if (hasUnread) {
                    activeClass = 'bg-rose-50/50 hover:bg-rose-50/80 border-l-4 border-red-500';
                } else if (isUnreplied) {
                    activeClass = 'bg-amber-50/30 hover:bg-amber-50/60 border-l-4 border-amber-400';
                }

                const avatarSrc = c.customer_avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(c.customer_name);

                let tagsBadges = '';
                if (Array.isArray(c.tags)) {
                    c.tags.slice(0, 2).forEach(t => {
                        tagsBadges += `<span class="px-1.5 py-0.2 rounded text-[9px] font-bold" style="background:${t.bg_color};color:${t.color}">${this.esc(t.name)}</span>`;
                    });
                }

                const showAccountBadge = this.state.accounts.length > 1 && c.zalo_account_name;

                html += `
                    <div data-conv-id="${c.conversation_id}" onclick="window.ZaloCRM.selectConversation('${c.conversation_id}', '${c.customer_id}')" class="p-3 sm:p-3.5 flex items-start gap-3 cursor-pointer transition ${activeClass}">
                        <div class="relative shrink-0">
                            <img src="${avatarSrc}" loading="lazy" decoding="async" class="w-11 h-11 rounded-full object-cover border border-slate-200" alt="">
                            ${hasUnread ? `<span class="w-3 h-3 rounded-full bg-red-500 border-2 border-white absolute -top-0.5 -right-0.5 animate-pulse shadow-sm"></span>` : ''}
                        </div>
                        <div class="flex-1 min-w-0">
                            <div class="flex items-center justify-between gap-1 mb-0.5">
                                <h4 class="text-xs truncate ${hasUnread ? 'font-black text-slate-950' : (isUnreplied ? 'font-bold text-slate-900' : 'font-semibold text-slate-800')}">${c.is_group ? '<i class="fas fa-users text-[10px] text-indigo-500 mr-1" title="Nhóm Zalo"></i>' : ''}${this.esc(c.customer_name)}${c.is_group && c.member_count ? ` <span class="font-medium text-slate-400 text-[10px]">(${Number(c.member_count)})</span>` : ''}</h4>
                                <span class="text-[10px] ${hasUnread ? 'font-bold text-red-600' : 'text-slate-400'} whitespace-nowrap shrink-0">${this.formatTime(c.last_message_time || c.last_message_at)}</span>
                            </div>
                            <p class="text-[11px] truncate ${hasUnread ? 'font-bold text-slate-900' : 'text-slate-500'}">${this.esc(c.last_message || 'Chưa có tin nhắn')}</p>
                            
                            <div class="flex items-center justify-between gap-1 mt-1.5">
                                <div class="flex items-center gap-1 overflow-hidden truncate">
                                    ${showAccountBadge ? `<span class="px-1.5 py-0.2 rounded text-[9px] font-bold bg-blue-50 text-blue-700 border border-blue-200 truncate max-w-[110px]" title="${this.esc(c.zalo_account_name)}">${this.esc(c.zalo_account_name)}</span>` : ''}
                                    ${c.is_group ? `<span class="px-1.5 py-0.2 rounded text-[9px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200"><i class="fas fa-users text-[8px] mr-0.5"></i>Nhóm</span>` : ''}
                                    ${isUnreplied && !hasUnread ? `<span class="px-1.5 py-0.2 rounded text-[9px] font-bold bg-amber-100 text-amber-900 border border-amber-200"><i class="fas fa-clock text-[8px] mr-0.5"></i>Chờ trả lời</span>` : ''}
                                    ${c.erp_customer_code ? `<span class="px-1.5 py-0.2 rounded text-[9px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">ERP: ${this.esc(c.erp_customer_code)}</span>` : ''}
                                    ${tagsBadges}
                                    ${c.active_debts_count > 0 ? `<span class="px-1.5 py-0.2 rounded text-[9px] font-black bg-amber-100 text-amber-800"><i class="fas fa-coins text-[8px] mr-0.5"></i>Nợ: ${this.money(c.total_debt_amount)}</span>` : ''}
                                </div>
                                ${hasUnread ? `<span class="px-2 py-0.5 rounded-full bg-red-600 text-white font-black text-[10px] shrink-0 shadow-xs animate-pulse">${c.unread_count > 99 ? '99+' : c.unread_count}</span>` : ''}
                            </div>
                        </div>
                    </div>
                `;
            });

            if (this.state.conversations.length > visibleLimit) {
                html += `
                    <div class="p-3 text-center">
                        <button type="button" onclick="window.ZaloCRM.showMoreConversations()" class="w-full py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold transition cursor-pointer">
                            <i class="fas fa-angles-down mr-1"></i>Xem thêm hội thoại (${this.state.conversations.length - visibleLimit} còn lại)
                        </button>
                    </div>
                `;
            }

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
            if (!convId || this._destroyed) return;
            const conv = this.state.conversations.find(c => c.conversation_id === convId);
            const resolvedCustomerId = customerId || conv?.customer_id || null;
            this.state.currentConv = conv ? { id: convId, ...conv } : { id: convId, customer_id: resolvedCustomerId };
            // Xóa ngay tin nhắn của hội thoại trước đó và đồng bộ tạm currentCustomer để tuyệt đối không bao giờ bị chồng chéo
            this.state.messages = [];
            this.state.currentCustomer = conv ? {
                id: conv.customer_id,
                name: conv.customer_name,
                phone: conv.customer_phone,
                avatar: conv.customer_avatar,
                is_group: conv.is_group,
                member_count: conv.member_count,
                zalo_account_id: conv.zalo_account_id
            } : null;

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

            // Cập nhật header chat ngay lập tức (kể cả khi conv chưa nằm trong danh sách tạm)
            const nameEl = document.getElementById('zcrm-chat-name');
            const phoneEl = document.getElementById('zcrm-chat-phone');
            const avatarEl = document.getElementById('zcrm-chat-avatar');
            const accTagEl = document.getElementById('zcrm-chat-account-tag');
            if (conv) {
                if (nameEl) nameEl.innerText = conv.customer_name || 'Khách hàng';
                if (phoneEl) phoneEl.innerText = conv.is_group
                    ? ('Nhóm Zalo' + (conv.member_count ? ' · ' + conv.member_count + ' thành viên' : '') + (conv.erp_customer_code ? ' · ' + conv.erp_customer_code : ''))
                    : (conv.customer_phone || 'Chưa có SĐT');
                if (avatarEl) avatarEl.src = conv.customer_avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(conv.customer_name || 'Z');
                if (accTagEl) accTagEl.innerText = conv.zalo_account_name || 'Zalo';
            } else {
                if (nameEl) nameEl.innerText = 'Đang tải hội thoại...';
                if (phoneEl) phoneEl.innerText = '';
                if (accTagEl) accTagEl.innerText = 'Zalo';
            }

            // Ẩn collision banner
            document.getElementById('zcrm-collision-banner')?.classList.add('hidden');

            // Báo cho các nhân viên khác chống dẫm chân
            if (this.state.socket) {
                this.state.socket.emit('staff_active_chat', { conversationId: convId });
            }

            // Tải tin nhắn & hồ sơ chi tiết & danh sách thành viên nếu là nhóm
            this.cancelReply();
            if (conv?.is_group) {
                this.loadGroupMembers(convId);
            } else {
                this.state.groupMembers = [];
            }

            if (conv && conv.unread_count > 0) {
                conv.unread_count = 0;
            }

            this.renderConversationsList();

            await Promise.all([
                this.loadMessages(convId),
                resolvedCustomerId ? this.loadCustomerDetails(resolvedCustomerId, convId) : Promise.resolve()
            ]);

            if (this._destroyed) return;
            this.loadConversationsSummary();
        },

        selectConversationByCustomerId(custId) {
            const found = this.state.conversations.find(c => c.customer_id === custId);
            if (found) {
                this.selectConversation(found.conversation_id, custId);
            }
        },

        async loadGroupMembers(convId) {
            if (!convId) return;
            try {
                const members = await this.api(`/conversations/${convId}/members`);
                if (this._destroyed || this.state.currentConv?.id !== convId) return;
                this.state.groupMembers = members || [];
            } catch (e) {
                console.warn('Lỗi nạp thành viên nhóm:', e.message);
                this.state.groupMembers = [];
            }
        },

        async loadMessages(convId) {
            const msgBox = document.getElementById('zcrm-messages-list');
            if (msgBox) msgBox.innerHTML = '<div class="py-12 text-center text-slate-400 text-xs"><i class="fas fa-spinner fa-spin mr-1"></i>Đang tải tin nhắn...</div>';
            try {
                const messages = await this.api(`/conversations/${convId}/messages`);
                // Người dùng đã chuyển sang hội thoại khác hoặc đóng module trong lúc chờ → bỏ kết quả cũ, tránh ghi đè nhầm
                if (this._destroyed || !this.state.currentConv || this.state.currentConv.id !== convId) return;
                this.state.messages = (messages || []).filter(m => !m.conversation_id || m.conversation_id === convId);
                this.renderMessages(true);
            } catch(e) {
                if (this._destroyed || (this.state.currentConv && this.state.currentConv.id !== convId)) return;
                if (msgBox) msgBox.innerHTML = `<div class="p-4 text-center text-red-500 text-xs">Lỗi: ${this.esc(e.message)}</div>`;
            }
        },

        formatContent(content, isStaff = false) {
            if (!content) return '';
            const escaped = this.esc(content);
            let linked = escaped.replace(/(https?:\/\/[^\s<]+)/g, (url) => {
                const linkClass = isStaff 
                    ? 'underline text-blue-200 hover:text-white font-bold break-all' 
                    : 'underline text-blue-600 hover:text-blue-800 font-bold break-all';
                return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="${linkClass}"><i class="fas fa-arrow-up-right-from-square text-[10px] mr-0.5"></i>${url}</a>`;
            });
            // Định dạng tag tên (@mention hoặc @All)
            const mentionClass = isStaff
                ? 'bg-white/20 text-white font-bold px-1.5 py-0.5 rounded shadow-2xs'
                : 'bg-blue-100 text-blue-700 font-bold px-1.5 py-0.5 rounded shadow-2xs';
            linked = linked.replace(/(@[a-zA-Z0-9_\u00C0-\u1EF9]+(?:\s+[a-zA-Z0-9_\u00C0-\u1EF9]+)?|@All|@all)/g, `<span class="${mentionClass}">$1</span>`);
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

        isOldMsg(m, ms) {
            const t = new Date(m.created_at).getTime();
            return Number.isFinite(t) && Date.now() - t > ms;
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

        renderMessages(forceScrollToBottom = false) {
            const msgBox = document.getElementById('zcrm-messages-list');
            if (!msgBox) return;

            const activeConvId = this.state.currentConv?.id;
            const validMessages = (this.state.messages || []).filter(m => !activeConvId || !m.conversation_id || m.conversation_id === activeConvId);

            // Lưu trạng thái cuộn hiện tại: nếu người dùng đang đọc lịch sử (không ở đáy), không giật về đáy
            const isNearBottom = (msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight) <= 120;
            const shouldScroll = forceScrollToBottom || isNearBottom;
            const prevScrollTop = msgBox.scrollTop;
            const prevScrollHeight = msgBox.scrollHeight;

            if (!validMessages.length) {
                msgBox.innerHTML = '<div class="py-12 text-center text-slate-400 text-xs"><i class="far fa-comments text-2xl mb-1"></i><p>Chưa có tin nhắn trong hội thoại này</p></div>';
                return;
            }

            const isGroup = Boolean(this.state.currentConv?.is_group || this.state.currentCustomer?.is_group);

            let html = '';
            validMessages.forEach(m => {
                const isStaff = m.sender_type === 'staff';
                const isRecall = m.is_recalled === 1;
                const isDebtReminder = m.message_type === 'debt_reminder';
                const isCallLog = m.message_type === 'call_log';
                const isErpDoc = m.message_type === 'erp_doc' || (m.content && m.content.includes('─────────────────────────────'));
                
                const isVideo = m.message_type === 'video' || (m.attachment_url && /\.(mp4|webm|mov|m4v|avi|mkv)(\?.*)?$/i.test(m.attachment_url));
                const isAudio = !isVideo && (m.message_type === 'audio' || m.message_type === 'voice' || (m.attachment_url && /\.(mp3|wav|ogg|m4a|aac)(\?.*)?$/i.test(m.attachment_url)));
                const isImage = !isVideo && !isAudio && (m.message_type === 'image' || (m.attachment_url && /\.(jpg|jpeg|png|webp|gif|bmp)(\?.*)?$/i.test(m.attachment_url)));
                const isPdf = (m.attachment_url && /\.pdf(\?.*)?$/i.test(m.attachment_url)) || (m.attachment_name && /\.pdf$/i.test(m.attachment_name));
                const isFile = !isVideo && !isAudio && !isImage && (m.message_type === 'file' || !!m.attachment_url);

                const isStoredLocally = m.is_synced === 1 || (m.attachment_url && m.attachment_url.startsWith('/uploads/'));
                const hasRemoteMedia = m.attachment_url && /^https?:\/\//i.test(m.attachment_url);

                let bubbleClass = '';
                if (isCallLog) {
                    bubbleClass = 'bg-emerald-50 border border-emerald-200 text-slate-800 shadow-xs';
                } else if (isDebtReminder) {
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
                const storageBadge = ''; // lưu ngầm, không hiển thị trạng thái

                let bodyHtml = '';
                if (isRecall) {
                    bodyHtml = `<span class="block text-[10px] text-red-500 font-bold mb-0.5"><i class="fas fa-undo mr-1"></i>[Tin nhắn đã được thu hồi]</span>`;
                } else if (isCallLog) {
                    const isVideoCallLog = /video/i.test(m.content || '');
                    bodyHtml = `
                        <div class="flex items-center justify-between gap-3">
                            <div class="flex items-center gap-2.5 min-w-0">
                                <div class="w-8 h-8 rounded-full ${isVideoCallLog ? 'bg-blue-600' : 'bg-emerald-600'} text-white flex items-center justify-center text-xs shrink-0 shadow-xs">
                                    <i class="fas ${isVideoCallLog ? 'fa-video' : 'fa-phone-volume'}"></i>
                                </div>
                                <div class="min-w-0">
                                    <div class="text-xs font-bold text-slate-900">${this.esc(m.content || 'Cuộc gọi khách hàng')}</div>
                                    <div class="text-[10px] text-slate-500">Thực hiện bởi: ${this.esc(m.sender_name || 'Nhân viên')}</div>
                                </div>
                            </div>
                            <button type="button" onclick="window.ZaloCRM.openCallModal('${isVideoCallLog ? 'video' : 'audio'}')" class="px-2.5 py-1 rounded-lg bg-white hover:bg-emerald-600 text-emerald-700 hover:text-white border border-emerald-300 font-bold text-[11px] shrink-0 cursor-pointer transition">
                                Gọi lại
                            </button>
                        </div>
                    `;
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

                    const isPlaceholder = m.attachment_url && /^\s*\[(Hình ảnh|Ảnh|Video|Tập tin|Tệp|Tin nhắn thoại|Voice|File)[^\]]*\]/i.test(m.content || '') && (m.content || '').replace(/^\s*\[[^\]]*\]\s*/, '').trim() === '';
                    if (m.content && !isPlaceholder && (!isFile || m.content !== m.attachment_name)) {
                        bodyHtml += `<div class="break-words leading-relaxed">${this.formatContent(m.content, isStaff)}</div>`;
                    }
                }

                // Khung trích dẫn trả lời (Reply quote preview)
                let replyQuoteHtml = '';
                if (m.reply_to_id || m.reply_to_content) {
                    const rSender = this.esc(m.reply_to_sender || 'Tin nhắn');
                    const rContent = this.esc(m.reply_to_content || '');
                    replyQuoteHtml = `
                        <div onclick="window.ZaloCRM.scrollToMessage('${this.esc(m.reply_to_id)}')" class="mb-1.5 p-2 rounded-xl text-xs cursor-pointer border-l-4 transition select-none max-w-full overflow-hidden ${isStaff ? 'bg-black/15 text-white/95 border-white/80 hover:bg-black/25' : 'bg-slate-100 text-slate-800 border-blue-500 hover:bg-slate-200/70'}" title="Bấm để cuộn tới tin nhắn được trả lời">
                            <div class="font-bold flex items-center gap-1 text-[11px] opacity-95 truncate">
                                <i class="fas fa-reply text-[10px] shrink-0"></i> <span class="truncate">${rSender}</span>
                            </div>
                            <div class="truncate text-[11px] opacity-85 mt-0.5">${rContent}</div>
                        </div>
                    `;
                }

                // Huy hiệu reactions (👍 ❤️ 😆 ...)
                let reactionPillsHtml = '';
                let reactions = m.reactions || {};
                if (typeof reactions === 'string') {
                    try { reactions = JSON.parse(reactions); } catch (e) { reactions = {}; }
                }
                const reactEntries = Object.entries(reactions).filter(([k, v]) => Array.isArray(v) && v.length > 0);
                if (reactEntries.length > 0) {
                    reactionPillsHtml = `
                        <div class="flex items-center gap-1 flex-wrap">
                            ${reactEntries.map(([emoji, users]) => `
                                <button type="button" onclick="window.ZaloCRM.toggleReaction('${m.id}', '${emoji}')" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-slate-200 shadow-2xs hover:bg-blue-50 hover:border-blue-300 transition cursor-pointer select-none" title="${this.esc(users.join(', '))}">
                                    <span>${emoji}</span> <span class="text-[10px] text-slate-600 font-bold">${users.length}</span>
                                </button>
                            `).join('')}
                        </div>
                    `;
                }

                // Zalo cho phép thu hồi tin nhắn của nhân viên trong vòng 24 giờ
                const canRecall = isStaff && !isRecall && !isCallLog && !this.isOldMsg(m, 24 * 60 * 60 * 1000);

                // Thanh tác vụ hover Desktop (Reply, Reaction, Share, Thu hồi, Menu ⋯)
                const hoverBarHtml = `
                    <div class="hidden md:flex opacity-0 group-hover:opacity-100 items-center gap-0.5 bg-white/95 border border-slate-200/90 shadow-sm rounded-full px-1.5 py-0.5 transition-all duration-150 text-slate-500 mb-1 backdrop-blur-xs shrink-0 select-none">
                        <button type="button" onclick="window.ZaloCRM.setReplyTarget('${m.id}')" class="hover:text-blue-600 p-1 transition cursor-pointer text-xs" title="Trả lời tin nhắn"><i class="fas fa-reply"></i></button>
                        <button type="button" onclick="window.ZaloCRM.toggleReaction('${m.id}', '👍')" class="hover:text-amber-500 p-1 transition cursor-pointer text-xs" title="Thích">👍</button>
                        <button type="button" onclick="window.ZaloCRM.toggleReaction('${m.id}', '❤️')" class="hover:text-red-500 p-1 transition cursor-pointer text-xs" title="Thả tim">❤️</button>
                        <button type="button" onclick="window.ZaloCRM.toggleReaction('${m.id}', '😆')" class="hover:text-amber-500 p-1 transition cursor-pointer text-xs" title="Haha">😆</button>
                        <button type="button" onclick="window.ZaloCRM.openShareModal('${m.id}')" class="hover:text-indigo-600 p-1 transition cursor-pointer text-xs" title="Chia sẻ qua nhóm Zalo / Workplace"><i class="fas fa-share-nodes"></i></button>
                        ${canRecall ? `<button type="button" onclick="window.ZaloCRM.recallMessage('${m.id}')" class="hover:text-red-600 text-red-500 p-1 transition cursor-pointer text-xs" title="Thu hồi tin nhắn (trong vòng 24h)"><i class="fas fa-rotate-left"></i></button>` : ''}
                        <button type="button" onclick="window.ZaloCRM.openMessageMenu('${m.id}', this, event)" class="hover:text-slate-800 p-1 transition cursor-pointer text-xs font-black" title="Xem thêm tác vụ"><i class="fas fa-ellipsis-h"></i></button>
                    </div>
                `;

                // Chân tin nhắn (Footer) - Nằm DƯỚI BONG BÓNG TIN NHẮN
                const footerHtml = `
                    <div class="flex items-center gap-1.5 mt-0.5 ${isStaff ? 'justify-end mr-1' : 'justify-start ml-1'} text-[10px] text-slate-400 font-semibold select-none flex-wrap">
                        ${reactionPillsHtml}
                        ${m.workplace_shared_at ? `
                            <span class="text-[9px] text-indigo-600 bg-indigo-50 border border-indigo-200 px-1 py-0.2 rounded font-bold flex items-center gap-0.5" title="Đã chia sẻ sang Workplace">
                                <i class="fas fa-share-nodes text-[8px]"></i> Workplace
                            </span>
                        ` : ''}
                        <span>${this.formatTime(m.created_at)}</span>
                        ${isStaff && m.message_type !== 'call_log' && !m.is_recalled ? (
                            m.zalo_msg_id
                                ? `<span class="text-[9px] text-emerald-600 font-bold inline-flex items-center gap-0.5" title="Máy chủ Zalo đã xác nhận gửi thành công"><i class="fas fa-check-double text-[8px]"></i> Đã gửi Zalo</span>`
                                : `<span class="text-[9px] text-amber-600 font-bold inline-flex items-center gap-0.5" title="Đang chuyển qua tiến trình nền Zalo"><i class="fas fa-clock text-[8px]"></i> Đang chuyển Zalo...</span>`
                        ) : ''}
                        ${canRecall ? `
                            <button type="button" onclick="window.ZaloCRM.recallMessage('${m.id}')" class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-red-50/80 hover:bg-red-100 text-red-600 border border-red-200/70 transition text-[10px] font-bold cursor-pointer" title="Thu hồi tin nhắn đã gửi (trong vòng 24h)">
                                <i class="fas fa-rotate-left text-[9px]"></i> Thu hồi
                            </button>
                        ` : ''}
                        <button type="button" onclick="window.ZaloCRM.openShareModal('${m.id}')" class="p-0.5 text-slate-400 hover:text-indigo-600 transition text-[11px] cursor-pointer" title="Chia sẻ tin nhắn">
                            <i class="fas fa-share-nodes"></i>
                        </button>
                        <button type="button" onclick="window.ZaloCRM.openMessageMenu('${m.id}', this, event)" class="p-0.5 text-slate-400 hover:text-slate-700 active:text-blue-600 transition text-[11px] cursor-pointer" title="Tác vụ">
                            <i class="fas fa-ellipsis-h"></i>
                        </button>
                    </div>
                `;

                if (isStaff) {
                    html += `
                        <div id="zcrm-msg-${m.id}" class="flex flex-col items-end group relative w-full space-y-0.5">
                            <div class="flex items-end gap-1.5 max-w-[88%] sm:max-w-md relative min-w-0">
                                ${hoverBarHtml}
                                <div data-zcrm-msg-id="${m.id}" class="p-3 rounded-2xl rounded-tr-xs ${bubbleClass} text-xs sm:text-sm shadow-xs break-words max-w-full">
                                    ${replyQuoteHtml}
                                    ${bodyHtml}
                                </div>
                            </div>
                            ${footerHtml}
                        </div>
                    `;
                } else {
                    html += `
                        <div id="zcrm-msg-${m.id}" class="flex flex-col items-start group relative w-full space-y-0.5">
                            ${isGroup ? `
                                <div class="text-[11px] font-bold text-slate-600 mb-0.5 ml-1 select-none flex items-center gap-1">
                                    <i class="far fa-user text-[10px] text-slate-400"></i> ${this.esc(m.sender_name || 'Khách hàng')}
                                </div>
                            ` : ''}
                            <div class="flex items-end gap-1.5 max-w-[88%] sm:max-w-md relative min-w-0">
                                <div data-zcrm-msg-id="${m.id}" class="p-3 rounded-2xl rounded-tl-xs ${bubbleClass} text-xs sm:text-sm shadow-xs break-words max-w-full">
                                    ${replyQuoteHtml}
                                    ${bodyHtml}
                                </div>
                                ${hoverBarHtml}
                            </div>
                            ${footerHtml}
                        </div>
                    `;
                }
            });

            msgBox.innerHTML = html;
            if (shouldScroll) {
                msgBox.scrollTop = msgBox.scrollHeight;
                setTimeout(() => {
                    if (msgBox) msgBox.scrollTop = msgBox.scrollHeight;
                }, 50);
            } else {
                // Đang xem lại lịch sử tin nhắn: Giữ nguyên vị trí cuộn của người dùng, KHÔNG giật về đáy
                const heightDiff = msgBox.scrollHeight - prevScrollHeight;
                msgBox.scrollTop = prevScrollTop + Math.max(0, heightDiff);
            }
        },

        // Gom nhiều sự kiện dồn dập thành 1 lần tải danh sách
        scheduleReloadConversations() {
            if (this._destroyed) return;
            clearTimeout(this._reloadConvTimer);
            this._reloadConvTimer = setTimeout(() => {
                if (!this._destroyed) this.loadConversations(false);
            }, 900);
        },

        onReceiveNewMessage(data) {
            if (this._destroyed || !data) return;
            const incoming = data.message;
            const msgAccId = data.zaloAccountId || incoming?.zalo_account_id;

            // Kiểm tra phân quyền phía client: chỉ nhận sự kiện của các Zalo account được phép
            if (msgAccId && Array.isArray(this.state.accounts)) {
                const isAllowed = this.state.accounts.some(a => a.id === msgAccId);
                if (!isAllowed) return;
            }

            const isFromOther = incoming && (incoming.sender_type !== 'staff' && incoming.sender_id !== 'zalo-phone');

            // 1. Phát chuông âm thanh nếu có tin nhắn mới từ khách hàng (chỉ khi máy này đang BẬT thông báo Zalo CRM để tránh trùng Zalo gốc)
            const zaloDeviceAllowed = !window.modNotifications || typeof window.modNotifications.isZaloDeviceEnabled !== 'function'
                || window.modNotifications.isZaloDeviceEnabled();
            if (isFromOther && zaloDeviceAllowed) {
                this.playNotificationSound();

                // 2. Hiện thông báo đẩy Desktop nếu tab đang ẩn hoặc đang xem hội thoại khác
                const isViewingThisConv = this.state.currentConv && this.state.currentConv.id === data.conversationId;
                if (document.hidden || !isViewingThisConv) {
                    const senderTitle = incoming.sender_name ? `${incoming.sender_name}` : 'Khách Zalo';
                    const previewText = incoming.content || (incoming.attachment_name ? `[Tệp] ${incoming.attachment_name}` : '[Tin nhắn]');
                    this.showDesktopNotification(
                        `🔔 Zalo: ${senderTitle}`,
                        previewText.slice(0, 100),
                        data.conversationId,
                        data.customerId
                    );
                }
            }

            // Nếu đang xem đúng hội thoại này -> render hoặc cập nhật tin nhắn
            if (this.state.currentConv && this.state.currentConv.id === data.conversationId && incoming && (!incoming.conversation_id || incoming.conversation_id === this.state.currentConv.id)) {
                // Kiểm tra trùng: theo ID, theo zalo_msg_id, hoặc tin staff cùng nội dung/ảnh trong vòng 10 giây
                const idx = this.state.messages.findIndex(m => {
                    if (m.id === incoming.id) return true;
                    if (m.zalo_msg_id && incoming.zalo_msg_id && String(m.zalo_msg_id) === String(incoming.zalo_msg_id)) return true;
                    if (m.sender_type === 'staff' && incoming.sender_type === 'staff') {
                        const tDiff = Math.abs(new Date(m.created_at || Date.now()) - new Date(incoming.created_at || Date.now()));
                        if (tDiff < 10000) {
                            if (m.content && incoming.content && m.content === incoming.content) return true;
                            if (m.message_type === incoming.message_type && (incoming.content === '[Hình ảnh]' || incoming.content === '[Tệp tin]')) return true;
                        }
                    }
                    return false;
                });

                if (idx === -1) {
                    this.state.messages.push(incoming);
                } else {
                    this.state.messages[idx] = {
                        ...this.state.messages[idx],
                        ...incoming,
                        sender_name: this.state.messages[idx].sender_name || incoming.sender_name
                    };
                }
                this.renderMessages(); // Không force scroll, nếu đang xem lịch sử thì giữ nguyên vị trí
            }
            this.scheduleReloadConversations();
            this.loadConversationsSummary();
        },

        onMessageRecalled(data) {
            const found = this.state.messages.find(m => m.id === data.messageId);
            if (found) {
                found.is_recalled = 1;
                this.renderMessages();
            }
        },

        handleInputKeydown(e) {
            // Bộ gõ tiếng Việt đang ghép chữ: để IME chốt chữ trước, không gửi lúc này
            if (e.isComposing || e.keyCode === 229) return;
            const mentionDropdown = document.getElementById('zcrm-mention-dropdown');
            const isMentionOpen = mentionDropdown && !mentionDropdown.classList.contains('hidden');

            if (isMentionOpen) {
                const items = mentionDropdown.querySelectorAll('.zcrm-mention-item');
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    this.state._mentionSelectedIndex = (this.state._mentionSelectedIndex + 1) % items.length;
                    this.updateMentionHighlight();
                    return;
                }
                if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    this.state._mentionSelectedIndex = (this.state._mentionSelectedIndex - 1 + items.length) % items.length;
                    this.updateMentionHighlight();
                    return;
                }
                if (e.key === 'Tab' || e.key === 'Enter') {
                    e.preventDefault();
                    const selected = this.state._mentionList?.[this.state._mentionSelectedIndex];
                    if (selected) {
                        this.selectMention(selected.isAll ? 'All' : selected.name);
                        return;
                    }
                }
                if (e.key === 'Escape') {
                    mentionDropdown.classList.add('hidden');
                    return;
                }
            }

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

        updateMentionHighlight() {
            const dropdown = document.getElementById('zcrm-mention-dropdown');
            if (!dropdown) return;
            const items = dropdown.querySelectorAll('.zcrm-mention-item');
            items.forEach((item, idx) => {
                if (idx === this.state._mentionSelectedIndex) {
                    item.classList.add('bg-blue-50/80');
                    item.scrollIntoView({ block: 'nearest' });
                } else {
                    item.classList.remove('bg-blue-50/80');
                }
            });
        },

        handleChatInput(e) {
            const input = e.target;
            const val = input.value || '';
            const dropdown = document.getElementById('zcrm-shortcut-dropdown');
            const mentionDropdown = document.getElementById('zcrm-mention-dropdown');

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
                    if (mentionDropdown) mentionDropdown.classList.add('hidden');
                    return;
                }
            }
            if (dropdown) dropdown.classList.add('hidden');

            // 3. Hiển thị gợi ý tag tên (@mention) cho hội thoại nhóm
            const cursorPos = input.selectionStart || val.length;
            const textBefore = val.slice(0, cursorPos);
            const mentionMatch = textBefore.match(/(?:^|\s)@([a-zA-Z0-9_\u00C0-\u1EF9\s]*)$/);

            if (mentionMatch && mentionDropdown) {
                const query = mentionMatch[1].trim().toLowerCase();
                const members = this.state.groupMembers || [];
                const candidates = [
                    { id: 'all', name: 'All (Tất cả thành viên)', isAll: true, avatar: '' },
                    ...members.map(m => ({ id: m.id, name: m.name, isAll: false, avatar: m.avatar || '' }))
                ];

                const filtered = candidates.filter(c => !query || c.name.toLowerCase().includes(query) || (c.isAll && 'all'.includes(query)));
                if (filtered.length > 0) {
                    this.state._mentionList = filtered;
                    this.state._mentionSelectedIndex = 0;
                    mentionDropdown.innerHTML = `
                        <div class="px-3 py-1.5 bg-slate-50 border-b border-slate-100 text-[10px] font-bold text-slate-500 flex items-center justify-between">
                            <span><i class="fas fa-at text-blue-500 mr-1"></i> Nhắc tên thành viên</span>
                            <span class="text-[9px] text-slate-400">Dùng ↑ ↓ và Enter/Tab để chọn</span>
                        </div>
                        <div class="max-h-48 overflow-y-auto divide-y divide-slate-50">
                            ${filtered.map((c, idx) => `
                                <div class="zcrm-mention-item px-3 py-2 hover:bg-blue-50 cursor-pointer flex items-center gap-2.5 transition ${idx === 0 ? 'bg-blue-50/80' : ''}" data-idx="${idx}" onclick="window.ZaloCRM.selectMention('${this.esc(c.isAll ? 'All' : c.name)}')">
                                    <div class="w-6 h-6 rounded-full ${c.isAll ? 'bg-blue-600 text-white' : 'bg-slate-200 text-slate-700'} flex items-center justify-center text-[10px] font-bold shrink-0 overflow-hidden shadow-2xs">
                                        ${c.avatar ? `<img src="${this.esc(c.avatar)}" class="w-full h-full object-cover">` : (c.isAll ? '<i class="fas fa-users text-[10px]"></i>' : this.esc(c.name.slice(0, 1).toUpperCase()))}
                                    </div>
                                    <div class="min-w-0 flex-1">
                                        <div class="text-xs font-bold text-slate-800 truncate">${this.esc(c.name)}</div>
                                        ${c.isAll ? '<div class="text-[10px] text-blue-600 font-medium">Thông báo đến toàn thể thành viên trong nhóm</div>' : ''}
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                    `;
                    mentionDropdown.classList.remove('hidden');
                    return;
                }
            }
            if (mentionDropdown) mentionDropdown.classList.add('hidden');
        },

        selectMention(name) {
            const input = document.getElementById('zcrm-chat-input');
            const dropdown = document.getElementById('zcrm-mention-dropdown');
            if (!input) return;
            const val = input.value || '';
            const cursorPos = input.selectionStart || val.length;
            const textBefore = val.slice(0, cursorPos);
            const textAfter = val.slice(cursorPos);
            const match = textBefore.match(/(?:^|\s)@([a-zA-Z0-9_\u00C0-\u1EF9\s]*)$/);
            if (match) {
                const replaceStart = match.index + (match[0].startsWith(' ') ? 1 : 0);
                const inserted = `@${name} `;
                input.value = val.slice(0, replaceStart) + inserted + textAfter;
                const newCursorPos = replaceStart + inserted.length;
                input.setSelectionRange(newCursorPos, newCursorPos);
            } else {
                input.value = (val + ` @${name} `).trim();
            }
            input.focus();
            if (dropdown) dropdown.classList.add('hidden');
        },

        /* ==================== TRÍCH DẪN TRẢ LỜI & PHẢN HỒI ==================== */
        setReplyTarget(messageId) {
            const m = this.state.messages.find(x => x.id === messageId);
            if (!m) return;
            this.state.replyTarget = m;
            const bar = document.getElementById('zcrm-reply-preview-bar');
            const sEl = document.getElementById('zcrm-reply-sender');
            const cEl = document.getElementById('zcrm-reply-content');
            if (bar && sEl && cEl) {
                sEl.innerText = m.sender_name || (m.sender_type === 'staff' ? 'Nhân viên' : 'Khách hàng');
                cEl.innerText = m.content || (m.attachment_name ? ('[Tập tin] ' + m.attachment_name) : '[Đính kèm]');
                bar.classList.remove('hidden');
            }
            const input = document.getElementById('zcrm-chat-input');
            if (input) input.focus();
        },

        cancelReply() {
            this.state.replyTarget = null;
            const bar = document.getElementById('zcrm-reply-preview-bar');
            if (bar) bar.classList.add('hidden');
        },

        scrollToMessage(targetId) {
            if (!targetId) return;
            const el = document.getElementById('zcrm-msg-' + targetId) || document.querySelector(`[data-zcrm-msg-id="${targetId}"]`);
            if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el.classList.add('ring-2', 'ring-blue-500', 'ring-offset-2', 'transition-all');
                setTimeout(() => {
                    el.classList.remove('ring-2', 'ring-blue-500', 'ring-offset-2');
                }, 1500);
            } else {
                this.showToast('Tin nhắn gốc nằm ở trang lịch sử trước đó', 'info');
            }
        },

        async toggleReaction(messageId, emoji) {
            let m = this.state.messages.find(x => x.id === messageId);
            if (m) {
                m.reactions = m.reactions || {};
                if (typeof m.reactions === 'string') {
                    try { reactions = JSON.parse(m.reactions); } catch (e) { m.reactions = {}; }
                }
                let users = Array.isArray(m.reactions[emoji]) ? [...m.reactions[emoji]] : [];
                const staffName = 'Nhân viên';
                const idx = users.indexOf(staffName);
                if (idx !== -1) {
                    users.splice(idx, 1);
                    if (users.length === 0) delete m.reactions[emoji];
                    else m.reactions[emoji] = users;
                } else {
                    users.push(staffName);
                    m.reactions[emoji] = users;
                }
                this.renderMessages();
            }

            try {
                const res = await this.api(`/messages/${messageId}/reactions`, {
                    method: 'POST',
                    body: { emoji }
                });
                if (res && res.reactions && m) {
                    m.reactions = res.reactions;
                    this.renderMessages();
                }
            } catch (e) {
                console.warn('Lỗi gửi reaction:', e.message);
            }
        },

        /* ==================== MENU TÁC VỤ TIN NHẮN (⋯) ==================== */
        openMessageMenu(messageId, triggerEl, event) {
            if (event) {
                event.stopPropagation();
                event.preventDefault();
            }
            const m = this.state.messages.find(x => x.id === messageId);
            if (!m) return;

            const menu = document.getElementById('zcrm-message-context-menu');
            if (!menu) return;

            const isStaff = m.sender_type === 'staff';
            const isRecall = m.is_recalled === 1;
            const isExpiredRecall = this.isOldMsg(m, 24 * 60 * 60 * 1000);

            menu.innerHTML = `
                <div class="px-2.5 py-1 border-b border-slate-100 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Tác vụ tin nhắn</div>
                <button type="button" onclick="window.ZaloCRM.setReplyTarget('${m.id}'); window.ZaloCRM.closeMessageMenu();" class="w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-blue-50 text-slate-700 hover:text-blue-700 flex items-center gap-2 transition cursor-pointer font-semibold">
                    <i class="fas fa-reply text-blue-500 w-4"></i> Trả lời trích dẫn
                </button>
                <button type="button" onclick="window.ZaloCRM.openShareModal('${m.id}'); window.ZaloCRM.closeMessageMenu();" class="w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 flex items-center gap-2 transition cursor-pointer font-semibold">
                    <i class="fas fa-share-nodes text-indigo-500 w-4"></i> Chuyển tiếp / Chia sẻ
                </button>
                ${m.content ? `
                    <button type="button" onclick="window.ZaloCRM.copyMessage('${m.id}'); window.ZaloCRM.closeMessageMenu();" class="w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-slate-100 text-slate-700 flex items-center gap-2 transition cursor-pointer font-semibold">
                        <i class="far fa-copy text-slate-500 w-4"></i> Sao chép nội dung
                    </button>
                ` : ''}
                ${m.attachment_url ? `
                    <a href="${this.esc(m.attachment_url)}" target="_blank" download onclick="window.ZaloCRM.closeMessageMenu();" class="w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-emerald-50 text-slate-700 hover:text-emerald-700 flex items-center gap-2 transition cursor-pointer font-semibold">
                        <i class="fas fa-download text-emerald-500 w-4"></i> Tải xuống tập tin
                    </a>
                ` : ''}
                ${isStaff && !isRecall ? (
                    !isExpiredRecall ? `
                        <div class="border-t border-slate-100 my-0.5"></div>
                        <button type="button" onclick="window.ZaloCRM.recallMessage('${m.id}'); window.ZaloCRM.closeMessageMenu();" class="w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-red-50 text-red-600 flex items-center gap-2 transition cursor-pointer font-semibold">
                            <i class="fas fa-rotate-left text-red-500 w-4"></i> Thu hồi tin nhắn (trong 24h)
                        </button>
                    ` : `
                        <div class="border-t border-slate-100 my-0.5"></div>
                        <div class="w-full text-left px-2.5 py-1.5 rounded-xl text-slate-400 flex items-center gap-2 text-[11px] font-medium select-none" title="Zalo chỉ cho phép thu hồi tin nhắn trong vòng 24 giờ sau khi gửi">
                            <i class="fas fa-rotate-left text-slate-300 w-4"></i> Đã quá 24h thu hồi
                        </div>
                    `
                ) : ''}
            `;

            menu.classList.remove('hidden');
            const rect = triggerEl ? triggerEl.getBoundingClientRect() : { top: 100, left: 100, right: 100, bottom: 100 };
            const menuWidth = 210;
            const menuHeight = menu.offsetHeight || 160;

            let left = rect.left;
            if (left + menuWidth > window.innerWidth - 10) {
                left = window.innerWidth - menuWidth - 10;
            }
            if (left < 10) left = 10;

            let top = rect.bottom + 4;
            if (top + menuHeight > window.innerHeight - 10) {
                top = Math.max(10, rect.top - menuHeight - 4);
            }

            menu.style.top = `${top}px`;
            menu.style.left = `${left}px`;
        },

        closeMessageMenu() {
            const menu = document.getElementById('zcrm-message-context-menu');
            if (menu) menu.classList.add('hidden');
        },

        copyMessage(messageId) {
            const m = this.state.messages.find(x => x.id === messageId);
            if (!m || !m.content) return;
            navigator.clipboard.writeText(m.content).then(() => {
                this.showToast('Đã sao chép nội dung tin nhắn!', 'success');
            }).catch(() => {
                this.showToast('Không thể sao chép vào bộ nhớ đệm', 'error');
            });
        },

        async recallMessage(messageId) {
            if (!confirm('Bạn có chắc chắn muốn thu hồi tin nhắn này trên cả Zalo thật và hệ thống không?')) return;
            try {
                this.showToast('Đang thu hồi tin nhắn...', 'info');
                await this.api(`/messages/${messageId}/recall`, { method: 'POST' });
                const m = this.state.messages.find(x => x.id === messageId);
                if (m) {
                    m.is_recalled = 1;
                    this.renderMessages();
                }
                this.showToast('Đã thu hồi tin nhắn thành công!', 'success');
            } catch (e) {
                this.showToast('Lỗi thu hồi tin nhắn: ' + e.message, 'error');
            }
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
            if (this._isSendingMessage) return;

            const input = document.getElementById('zcrm-chat-input');
            const content = (input?.value || '').trim();
            if (!content) return;
            if (!this.state.currentConv) return;

            // Xóa ngay input và đặt cờ gửi để tránh gửi lặp khi bấm/gõ nhanh
            this._isSendingMessage = true;
            if (input) {
                input.value = '';
                input.style.height = 'auto';
                // Bộ gõ tiếng Việt có thể chèn lại chữ cuối sau khi xóa -> dọn thêm một lần
                const sentText = content;
                const clearLeftover = () => {
                    const v = (input.value || '').trim();
                    if (v && sentText.endsWith(v)) {
                        input.value = '';
                        input.style.height = 'auto';
                    }
                };
                setTimeout(clearLeftover, 0);
                setTimeout(clearLeftover, 60);
                setTimeout(clearLeftover, 150);
            }

            const btn = document.getElementById('zcrm-btn-send');
            if (btn) btn.disabled = true;

            const replyToId = this.state.replyTarget ? this.state.replyTarget.id : null;
            this.cancelReply();

            try {
                const body = {
                    conversationId: this.state.currentConv.id,
                    content: content
                };
                if (replyToId) body.replyToId = replyToId;

                const sent = await this.api('/messages/send', {
                    method: 'POST',
                    body
                });
                // Hiện tin ngay (không chờ sự kiện realtime); sự kiện đến sau sẽ thay thế theo id, không bị trùng
                const sm = sent && (sent.message || sent);
                if (sm && sm.id && !(this._failedMsgIds && this._failedMsgIds.has(sm.id)) && sm.conversation_id === this.state.currentConv.id && !this.state.messages.some(m => m.id === sm.id)) {
                    this.state.messages.push(sm);
                    this.renderMessages(true);
                }
                // Focus lại vào input
                setTimeout(() => input?.focus(), 50);
            } catch(err) {
                // Khôi phục lại nội dung nếu gửi lỗi
                if (input && !input.value) input.value = content;
                this.showToast('Không thể gửi tin nhắn Zalo: ' + err.message, 'error');
            } finally {
                this._isSendingMessage = false;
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

        async loadCustomerDetails(customerId, expectedConvId = null) {
            if (!customerId || this._destroyed) return;
            try {
                const [cust, erpRes] = await Promise.all([
                    this.api(`/customers/${customerId}`),
                    this.api(`/customers/${customerId}/erp`).catch(() => null)
                ]);
                if (this._destroyed) return;
                if (expectedConvId && (!this.state.currentConv || this.state.currentConv.id !== expectedConvId)) return;
                if (!expectedConvId && this.state.currentConv?.customer_id && this.state.currentConv.customer_id !== customerId) return;

                this.state.currentCustomer = cust;
                this.state.currentCustomerErp = erpRes;

                if (cust && this.state.currentConv) {
                    this.state.currentConv.customer_id = cust.id;
                    this.state.currentConv.customer_name = cust.name;
                    this.state.currentConv.is_group = cust.is_group;
                    const nameEl = document.getElementById('zcrm-chat-name');
                    const phoneEl = document.getElementById('zcrm-chat-phone');
                    const avatarEl = document.getElementById('zcrm-chat-avatar');
                    const accTagEl = document.getElementById('zcrm-chat-account-tag');
                    if (nameEl) nameEl.innerText = cust.name || 'Khách hàng';
                    const erpCode = erpRes?.is_linked && erpRes?.erp?.customer?.customer_code ? erpRes.erp.customer.customer_code : (this.state.currentConv.erp_customer_code || '');
                    if (phoneEl) {
                        phoneEl.innerText = cust.is_group
                            ? ('Nhóm Zalo' + (cust.member_count ? ' · ' + cust.member_count + ' thành viên' : '') + (erpCode ? ' · ' + erpCode : ''))
                            : (cust.phone || 'Chưa có SĐT');
                    }
                    if (avatarEl && cust.avatar) {
                        avatarEl.src = cust.avatar;
                    }
                    if (accTagEl) {
                        const acc = (this.state.accounts || []).find(a => a.id === cust.zalo_account_id);
                        if (acc?.name) accTagEl.innerText = acc.name;
                    }
                }

                this.renderCustomerDrawer();
                this.renderMessages(false);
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
                                <span class="font-bold text-slate-800">${this.money(erpCust.debt_limit)}</span>
                            </div>
                        </div>

                        <!-- SỔ NỢ THỰC TẾ TRONG ERP -->
                        <div class="p-2.5 rounded-xl bg-white/90 border border-blue-100 space-y-1">
                            <div class="flex items-center justify-between text-xs">
                                <span class="text-slate-600 font-bold">Sổ nợ ròng ERP:</span>
                                <span class="font-black ${netBalColor}">${netBalPrefix}${this.money(Math.abs(netBal))}</span>
                            </div>
                            ${erpDebt && erpDebt.is_over_limit ? `
                                <div class="text-[10px] text-red-600 font-bold bg-red-50 p-1.5 rounded-lg border border-red-200 flex items-center gap-1">
                                    <i class="fas fa-exclamation-triangle"></i> Cảnh báo: Vượt hạn mức nợ cho phép!
                                </div>
                            ` : ''}
                            <div class="pt-1 flex justify-between items-center text-[10px]">
                                <span class="text-slate-400">Doanh số: ${this.money(erpCust.total_sales)}</span>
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
                                    <p class="text-slate-600 text-[10px]">Hạng: <b>${this.esc(suggestion.tier_name)}</b> | Nợ hiện tại: <b>${this.money(suggestion.current_debt)}</b></p>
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
                                <span class="font-bold text-slate-900">${o.is_tx ? '<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold mr-1">Phiếu nợ</span>' : '#'}${this.esc(o.order_code)}</span>
                                <span class="font-black ${isPaid ? 'text-emerald-600' : 'text-red-600'}">
                                    ${this.money(o.remaining_amount)}
                                </span>
                            </div>
                            ${o.notes ? `<div class="text-[10px] text-slate-500 italic truncate" title="${this.esc(o.notes)}">${this.esc(o.notes)}</div>` : ''}
                            <div class="flex items-center justify-between text-[11px] text-slate-500">
                                <span>Tổng: ${this.money(o.total_amount)}</span>
                                <span>Ngày: ${this.formatDate(o.created_at)}</span>
                            </div>
                            ${(o.offset_amount > 0 || o.is_partial) && !isPaid ? `<div class="text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-1.5 py-0.5 inline-block">Đã gạch nợ ${this.money(o.paid_amount)} từ tiền khách chuyển</div>` : ''}

                            <!-- TUỔI NỢ (công ty không bán nợ: >3 ngày là quá hạn) -->
                            ${!isPaid ? `<div class="pt-0.5">
                                <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${o.days_overdue > 3 ? 'bg-red-50 text-red-700 border-red-200' : 'bg-amber-50 text-amber-800 border-amber-200'}">
                                    <i class="far fa-clock text-[9px]"></i> Nợ ${o.days_overdue} ngày • ${o.days_overdue > 3 ? 'Quá hạn' : 'Sắp đến hạn'}
                                </span>
                            </div>` : ''}

                            <div class="pt-1 flex items-center justify-between border-t border-slate-200/60 text-[11px]">
                                ${!isPaid ? `
                                    <button onclick="window.ZaloCRM.promptSendOrderReminder('${this.esc(o.id)}', '${this.esc(o.order_code)}', ${!!o.is_tx})" class="text-blue-600 hover:text-blue-800 font-bold flex items-center gap-1 cursor-pointer">
                                        <i class="fas fa-bell text-[10px]"></i> Nhắc nợ Zalo
                                    </button>
                                    ${!o.is_tx ? `
                                    <button onclick="window.ZaloCRM.openPayErpModal(${o.raw_id || o.id}, '${this.esc(o.order_code)}', ${o.total_amount}, ${o.remaining_amount})" class="text-emerald-600 hover:text-emerald-800 font-bold flex items-center gap-1 cursor-pointer">
                                        <i class="fas fa-hand-holding-usd text-[10px]"></i> Thu tiền
                                    </button>` : ''}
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
                ordersHtml = '<p class="text-xs text-slate-400 italic">Khách hàng chưa có đơn hàng hoặc phiếu nợ nào trong ERP.</p>';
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

            const recvList = isLinked && erpData && Array.isArray(erpData.transactions) ? erpData.transactions.filter(t => t.type === 'RECEIVE').slice(0, 5) : [];
            const receiptsHtml = recvList.length ? `
                    <div class="mt-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-2 space-y-1">
                        <div class="text-[11px] font-black text-emerald-800"><i class="fas fa-hand-holding-dollar mr-1"></i>Tiền khách đã chuyển (tự gạch vào đơn cũ nhất)</div>
                        ${recvList.map(t => `<div class="flex items-start justify-between gap-2 text-[11px]"><span class="text-slate-500 shrink-0 font-mono">${this.formatDate(t.created_at)}</span><span class="flex-1 min-w-0 truncate text-slate-600" title="${this.esc(t.notes || '')}">${this.esc(t.notes || t.code || '')}</span><b class="text-emerald-700 whitespace-nowrap">${this.money(t.amount)}</b></div>`).join('')}
                    </div>` : '';
            const unpaidCount = isLinked && erpData && Array.isArray(erpData.orders) ? erpData.orders.filter(o => !o.is_paid).length : (Array.isArray(cust.debts) ? cust.debts.filter(d => d.status !== 'paid' && d.remaining_amount > 0).length : 0);
            body.innerHTML = `
                <!-- NÚT GỌI ĐIỆN & VIDEO CALL NHANH TRONG HỒ SƠ KHÁCH HÀNG -->
                <div class="grid grid-cols-2 gap-2">
                    <button type="button" onclick="window.ZaloCRM.openCallModal('audio')" class="py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-1.5 cursor-pointer transition active:scale-95">
                        <i class="fas fa-phone-volume"></i> Gọi Điện
                    </button>
                    <button type="button" onclick="window.ZaloCRM.openCallModal('video')" class="py-2 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-1.5 cursor-pointer transition active:scale-95">
                        <i class="fas fa-video"></i> Video Call
                    </button>
                </div>

                <!-- KHỐI ĐỒNG BỘ ERP CRM -->
                ${erpHtml}

                ${isLinked ? `<button type="button" onclick="window.ZaloCRM.sendDebtStatement()" class="w-full py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white font-black text-xs shadow-sm transition active:scale-95 cursor-pointer flex items-center justify-center gap-2"><i class="fas fa-scale-balanced"></i> Gửi đối chiếu công nợ gần nhất</button>` : ''}

                <!-- KHỐI NHẬT KÝ CHĂM SÓC (đồng bộ CRM) -->
                <div class="space-y-2 pt-2 border-t border-slate-100">
                    <div class="flex items-center justify-between">
                        <span class="text-xs font-bold text-slate-800 flex items-center gap-1.5"><i class="fas fa-clipboard-list text-indigo-500"></i> Nhật ký chăm sóc <span id="zcrm-carelog-open" class="hidden px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-black"></span></span>
                        <span class="text-[10px] text-slate-400">đồng bộ CRM</span>
                    </div>
                    <div id="zcrm-carelog-box">${isLinked ? '<div class="text-[11px] text-slate-400 py-2"><i class="fas fa-spinner fa-spin mr-1"></i>Đang tải...</div>' : '<p class="text-[11px] text-slate-400 italic">Liên kết khách với ERP để ghi và xem nhật ký chăm sóc.</p>'}</div>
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

                <!-- KHỐI ĐƠN HÀNG & TUỔI NỢ (thu gọn mặc định) -->
                <details class="pt-2 border-t border-slate-100 group" ${this.state.ordersOpen ? 'open' : ''} ontoggle="window.ZaloCRM.state.ordersOpen = this.open">
                    <summary class="flex items-center justify-between cursor-pointer list-none select-none py-1">
                        <span class="text-xs font-bold text-slate-800"><i class="fas fa-chevron-right text-[9px] text-slate-400 mr-1.5 group-open:rotate-90 transition-transform"></i>Đơn hàng & Tuổi nợ${unpaidCount ? ` <span class="ml-1 px-1.5 py-0.5 rounded-full bg-red-100 text-red-700 text-[10px] font-black">${unpaidCount} chưa thu</span>` : ''}</span>
                        ${!isLinked ? `<button type="button" onclick="event.preventDefault();window.ZaloCRM.openNewDebtModal('${cust.id}')" class="text-[11px] text-blue-600 font-bold hover:underline">+ Thêm nợ</button>` : ''}
                    </summary>
                    ${receiptsHtml}
                    <div class="space-y-2 max-h-80 overflow-y-auto pr-0.5 mt-2">
                        ${ordersHtml}
                    </div>
                </details>
            `;
            if (isLinked) this.loadCareLogs();
        },

        /* ==================== NHẬT KÝ CHĂM SÓC KHÁCH HÀNG ==================== */
        CARE_ST: {
            PENDING:    { label: 'Chưa xử lý', cls: 'bg-rose-50 text-rose-700 border-rose-200', dot: 'bg-rose-500' },
            PROCESSING: { label: 'Đang xử lý', cls: 'bg-amber-50 text-amber-800 border-amber-200', dot: 'bg-amber-500' },
            RESOLVED:   { label: 'Đã xong', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
            NOTE:       { label: 'Ghi chú', cls: 'bg-slate-50 text-slate-600 border-slate-200', dot: 'bg-slate-400' }
        },

        async loadCareLogs() {
            const cust = this.state.currentCustomer;
            const box = document.getElementById('zcrm-carelog-box');
            if (!cust || !box) return;
            const cid = cust.id;
            try {
                const r = await this.api(`/customers/${cid}/care-logs`);
                if (!this.state.currentCustomer || this.state.currentCustomer.id !== cid) return;
                this.state.careLogs = r;
                this.renderCareLogs();
            } catch (e) {
                box.innerHTML = `<p class="text-[11px] text-red-500">Không tải được nhật ký: ${this.esc(e.message)}</p>`;
            }
        },

        renderCareLogs() {
            const box = document.getElementById('zcrm-carelog-box');
            const r = this.state.careLogs;
            if (!box || !r) return;
            const badge = document.getElementById('zcrm-carelog-open');
            if (badge) { badge.textContent = r.open ? `${r.open} chưa xong` : ''; badge.classList.toggle('hidden', !r.open); }
            const ST = this.CARE_ST;
            const form = `
                <div class="rounded-xl border border-slate-200 bg-white p-2 space-y-1.5">
                    <textarea id="zcrm-carelog-note" rows="2" maxlength="2000" placeholder="Ghi vấn đề / yêu cầu của khách (VD: báo lỗi inverter, cần xuất VAT...)" class="w-full text-xs bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 outline-none focus:border-indigo-400 resize-none"></textarea>
                    <div class="flex items-center gap-1.5">
                        <select id="zcrm-carelog-status" class="flex-1 min-w-0 text-[11px] font-bold bg-slate-50 border border-slate-200 rounded-lg px-1.5 py-1.5 outline-none">
                            <option value="PENDING">🔴 Chưa xử lý</option>
                            <option value="PROCESSING">🟡 Đang xử lý</option>
                            <option value="RESOLVED">🟢 Đã xong</option>
                            <option value="NOTE">📝 Ghi chú thường</option>
                        </select>
                        <button type="button" onclick="window.ZaloCRM.addCareLog(this)" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black cursor-pointer shrink-0"><i class="fas fa-plus mr-1"></i>Ghi</button>
                    </div>
                </div>`;
            const items = (r.items || []).map(l => {
                const st = ST[l.status] || ST.NOTE;
                const open = l.status === 'PENDING' || l.status === 'PROCESSING';
                const dt = l.created_at ? new Date(l.created_at).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
                const act = open
                    ? `${l.status === 'PENDING' ? `<button type="button" onclick="window.ZaloCRM.setCareStatus(${Number(l.id)}, 'PROCESSING')" class="text-amber-700 hover:underline font-bold cursor-pointer">Đang xử lý</button>` : ''}<button type="button" onclick="window.ZaloCRM.setCareStatus(${Number(l.id)}, 'RESOLVED')" class="text-emerald-700 hover:underline font-bold cursor-pointer"><i class="fas fa-check mr-0.5"></i>Đã xong</button>`
                    : (l.status === 'RESOLVED' ? `<button type="button" onclick="window.ZaloCRM.setCareStatus(${Number(l.id)}, 'PENDING')" class="text-slate-400 hover:text-rose-600 hover:underline cursor-pointer">Mở lại</button>` : '');
                return `
                <div class="rounded-xl border ${open ? 'border-' + (l.status === 'PENDING' ? 'rose' : 'amber') + '-200 bg-white' : 'border-slate-200 bg-slate-50/60'} p-2 text-xs space-y-1">
                    <div class="flex items-center justify-between gap-2">
                        <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-black ${st.cls}"><span class="w-1.5 h-1.5 rounded-full ${st.dot}"></span>${st.label}</span>
                        <span class="text-[10px] text-slate-400 font-mono">${dt}</span>
                    </div>
                    <p class="text-slate-800 leading-relaxed whitespace-pre-wrap break-words ${open ? '' : 'opacity-70'}">${this.esc(l.note)}</p>
                    <div class="flex items-center justify-between gap-2 text-[10px]">
                        <span class="text-slate-400 truncate">${l.handler ? this.esc(l.handler) : ''}</span>
                        <span class="flex items-center gap-2 shrink-0">${act}</span>
                    </div>
                </div>`;
            }).join('');
            box.innerHTML = form + `<div class="space-y-1.5 mt-2 max-h-[55vh] overflow-y-auto pr-0.5">${items || '<p class="text-[11px] text-slate-400 italic text-center py-2">Chưa có nhật ký nào.</p>'}</div>`;
        },

        async addCareLog(btn) {
            const cust = this.state.currentCustomer;
            const note = (document.getElementById('zcrm-carelog-note')?.value || '').trim();
            const status = document.getElementById('zcrm-carelog-status')?.value || 'NOTE';
            if (!cust) return;
            if (!note) return this.toastAuto('Nhập nội dung nhật ký trước khi ghi.');
            if (btn) btn.disabled = true;
            try {
                await this.api(`/customers/${cust.id}/care-logs`, { method: 'POST', body: { note, status } });
                await this.loadCareLogs();
            } catch (e) {
                this.toastAuto('Không ghi được nhật ký: ' + e.message);
                if (btn) btn.disabled = false;
            }
        },

        async setCareStatus(logId, status) {
            const cust = this.state.currentCustomer;
            if (!cust) return;
            try {
                await this.api(`/customers/${cust.id}/care-logs/${logId}/status`, { method: 'PUT', body: { status } });
                await this.loadCareLogs();
            } catch (e) {
                this.toastAuto('Không cập nhật được: ' + e.message);
            }
        },

        async saveNotes(customerId, notes) {
            try {
                await this.api(`/customers/${customerId}/notes`, {
                    method: 'POST',
                    body: { notes }
                });
            } catch(e) {}
        },

        /** Bảng gắn nhãn: bấm nhãn để gắn/bỏ ngay, tạo nhãn mới tại chỗ */
        TAG_COLORS: [
            ['#4f46e5', '#e0e7ff'], ['#059669', '#d1fae5'], ['#d97706', '#fef3c7'], ['#dc2626', '#fee2e2'],
            ['#0284c7', '#e0f2fe'], ['#9333ea', '#f3e8ff'], ['#db2777', '#fce7f3'], ['#475569', '#e2e8f0']
        ],

        openTagEditorModal(customerId) {
            this.closeTagEditor();
            this._tagCust = customerId;
            this._tagColor = 0;
            const wrap = document.createElement('div');
            wrap.id = 'zcrm-tag-editor';
            wrap.className = 'fixed inset-0 z-[120] bg-slate-900/50 flex items-end sm:items-center justify-center p-0 sm:p-4';
            wrap.onclick = e => { if (e.target === wrap) this.closeTagEditor(); };
            wrap.innerHTML = `
                <div class="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl max-h-[85vh] flex flex-col overflow-hidden">
                    <div class="px-4 py-3 flex items-center justify-between border-b border-slate-100">
                        <h3 class="font-black text-sm text-slate-800"><i class="fas fa-tags text-indigo-500 mr-1.5"></i>Gắn nhãn khách hàng</h3>
                        <button type="button" onclick="window.ZaloCRM.closeTagEditor()" class="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 cursor-pointer"><i class="fas fa-times"></i></button>
                    </div>
                    <div class="p-4 overflow-y-auto space-y-3">
                        <p class="text-[11px] text-slate-500">Bấm vào nhãn để <b>gắn / bỏ</b> — lưu ngay.</p>
                        <div id="zcrm-tag-list" class="flex flex-wrap gap-2"></div>
                        <div class="pt-3 border-t border-slate-100 space-y-2">
                            <div class="text-[11px] font-bold text-slate-600">Tạo nhãn mới</div>
                            <div class="flex items-center gap-2">
                                <input id="zcrm-tag-new" maxlength="30" placeholder="Tên nhãn (VD: Đại lý, Khách VIP, Nợ xấu...)" class="flex-1 min-w-0 text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 outline-none focus:border-indigo-400" onkeydown="if(event.key==='Enter'){window.ZaloCRM.createTagInline();}">
                                <button type="button" onclick="window.ZaloCRM.createTagInline()" class="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer shrink-0">Tạo</button>
                            </div>
                            <div id="zcrm-tag-colors" class="flex gap-2"></div>
                        </div>
                    </div>
                    <div class="px-4 py-3 border-t border-slate-100 text-right"><button type="button" onclick="window.ZaloCRM.closeTagEditor()" class="px-5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-black cursor-pointer">Xong</button></div>
                </div>`;
            document.body.appendChild(wrap);
            this.renderTagEditor();
        },

        closeTagEditor() {
            document.getElementById('zcrm-tag-editor')?.remove();
        },

        renderTagEditor() {
            const list = document.getElementById('zcrm-tag-list');
            if (!list) return;
            const mine = new Set(((this.state.currentCustomer || {}).tags || []).map(t => t.id));
            list.innerHTML = (this.state.tags || []).map(t => {
                const on = mine.has(t.id);
                return `<button type="button" data-tid="${this.esc(t.id)}" onclick="window.ZaloCRM.toggleTag(this.dataset.tid)" class="px-3 py-1.5 rounded-full text-xs font-bold cursor-pointer transition border-2" style="background:${on ? this.esc(t.bg_color) : '#fff'};color:${this.esc(t.color)};border-color:${on ? this.esc(t.color) : '#e2e8f0'}">${on ? '<i class="fas fa-check mr-1"></i>' : ''}${this.esc(t.name)}</button>`;
            }).join('') || '<span class="text-xs text-slate-400 italic">Chưa có nhãn nào — tạo nhãn đầu tiên bên dưới.</span>';
            const colors = document.getElementById('zcrm-tag-colors');
            if (colors) colors.innerHTML = this.TAG_COLORS.map((c, i) => `<button type="button" onclick="window.ZaloCRM._tagColor=${i};window.ZaloCRM.renderTagEditor()" class="w-7 h-7 rounded-full cursor-pointer border-2" style="background:${c[1]};border-color:${i === this._tagColor ? c[0] : 'transparent'};box-shadow:inset 0 0 0 4px ${c[1]}, inset 0 0 0 9px ${c[0]}"></button>`).join('');
        },

        async toggleTag(tagId) {
            const cust = this.state.currentCustomer;
            if (!cust) return;
            const cur = new Set((cust.tags || []).map(t => t.id));
            if (cur.has(tagId)) cur.delete(tagId); else cur.add(tagId);
            try {
                const updated = await this.api(`/customers/${cust.id}/tags`, { method: 'POST', body: { tagIds: [...cur] } });
                cust.tags = updated.tags || (this.state.tags || []).filter(t => cur.has(t.id));
                this.renderTagEditor();
                this.renderCustomerDrawer();
                this.loadConversations(false);
            } catch (e) { this.toastAuto('Không gắn được nhãn: ' + e.message); }
        },

        async createTagInline() {
            const inp = document.getElementById('zcrm-tag-new');
            const name = (inp?.value || '').trim();
            if (!name) return this.toastAuto('Nhập tên nhãn.');
            if ((this.state.tags || []).some(t => t.name.toLowerCase() === name.toLowerCase())) return this.toastAuto('Nhãn này đã tồn tại — bấm vào nhãn để gắn.');
            const [color, bg_color] = this.TAG_COLORS[this._tagColor || 0];
            try {
                const tag = await this.api('/tags', { method: 'POST', body: { name, color, bg_color } });
                this.state.tags = (this.state.tags || []).concat(tag);
                if (inp) inp.value = '';
                await this.toggleTag(tag.id); // tạo xong gắn luôn cho khách đang mở
            } catch (e) { this.toastAuto('Không tạo được nhãn: ' + e.message); }
        },

        /* ==================== DEBTS ==================== */
        /** Chuyển tab Tổng công nợ / Quá hạn / Sắp đến hạn */
        filterDebts(filter) {
            this.state.debtFilter = ['overdue', 'due_soon'].includes(filter) ? filter : 'all';
            this.renderDebtKPIs();
            this.renderDebtsTable();
        },

        async loadDebts() {
            try {
                const qs = new URLSearchParams({ zaloAccountId: this.state.accountId });
                this.state.erpBook = await this.api('/debts/erp-book?' + qs.toString());
                this.renderDebtKPIs();
                this.renderDebtsTable();
            } catch (e) {
                console.error('loadDebts error:', e);
                const tb = document.getElementById('zcrm-debts-tbody');
                if (tb) tb.innerHTML = `<tr><td colspan="6" class="p-8 text-center text-red-500">${this.esc(e.message)}</td></tr>`;
            }
        },

        renderDebtKPIs() {
            const box = document.getElementById('zcrm-debt-kpis');
            const book = this.state.erpBook;
            if (!box || !book) return;
            const sm = book.summary || {};
            const cur = this.state.debtFilter || 'all';

            const badge = document.getElementById('zcrm-nav-overdue');
            if (badge) {
                const n = (sm.overdue_count || 0);
                badge.innerText = n; badge.classList.toggle('hidden', n <= 0);
            }

            const card = (key, label, amount, count, sub, color, icon) => {
                const on = cur === key;
                return `
                <button type="button" onclick="window.ZaloCRM.filterDebts('${key}')" class="text-left p-4 rounded-2xl border-2 shadow-xs flex items-center justify-between cursor-pointer transition ${on ? `bg-${color}-50 border-${color}-400 ring-2 ring-${color}-200` : `bg-white border-slate-200 hover:border-${color}-300`}">
                    <div class="min-w-0">
                        <p class="text-xs font-bold uppercase text-${color}-600">${label}</p>
                        <h3 class="text-lg sm:text-xl font-black text-slate-900 mt-1">${this.money(amount)}</h3>
                        <p class="text-[11px] text-slate-500 mt-0.5">${count} khách · ${sub}</p>
                    </div>
                    <div class="w-10 h-10 rounded-xl bg-${color}-100 text-${color}-600 flex items-center justify-center text-lg shrink-0"><i class="fas ${icon}"></i></div>
                </button>`;
            };
            box.innerHTML =
                card('all', 'Tổng công nợ', sm.total || 0, sm.total_count || 0, 'phải thu từ khách', 'blue', 'fa-coins') +
                card('overdue', 'Quá hạn', sm.overdue || 0, sm.overdue_count || 0, 'cần thu gấp', 'red', 'fa-triangle-exclamation') +
                card('due_soon', 'Sắp đến hạn', sm.due_soon || 0, sm.due_soon_count || 0, 'cần nhắc sớm', 'amber', 'fa-clock');
        },

        renderDebtsTable() {
            const tbody = document.getElementById('zcrm-debts-tbody');
            const book = this.state.erpBook;
            if (!tbody || !book) return;
            const cur = this.state.debtFilter || 'all';
            const q = (document.getElementById('zcrm-debt-search')?.value || '').toLowerCase().trim();
            const rules = book.rules || {};

            const titles = { all: 'Tổng công nợ khách hàng', overdue: 'Khách nợ quá hạn', due_soon: 'Khách nợ sắp đến hạn' };
            const t = document.getElementById('zcrm-debt-title');
            if (t) t.textContent = titles[cur];
            const r = document.getElementById('zcrm-debt-rules');
            if (r) r.innerHTML = `<i class="fas fa-circle-info mr-1"></i>Phân loại theo <b>tuổi nợ</b> (từ đơn còn nợ cũ nhất): <b>Sắp đến hạn</b> khi nợ ≤${rules.due_days || 3} ngày · <b>Quá hạn</b> khi nợ quá ${rules.due_days || 3} ngày — cần đòi gấp.`;

            let list = (book.items || []).filter(i => cur === 'all' || i.bucket === cur);
            if (q) list = list.filter(i => `${i.name} ${i.code} ${i.phone}`.toLowerCase().includes(q));
            if (!list.length) {
                tbody.innerHTML = `<tr><td colspan="6" class="p-10 text-center text-slate-400">${cur === 'all' ? 'Không có khách nào đang nợ.' : 'Không có khách nào trong nhóm này. 👍'}</td></tr>`;
                return;
            }
            const bk = {
                overdue: ['bg-red-100 text-red-700 border-red-200', 'fa-triangle-exclamation', 'Quá hạn'],
                due_soon: ['bg-amber-100 text-amber-800 border-amber-200', 'fa-clock', 'Sắp đến hạn'],
                ok: ['bg-emerald-50 text-emerald-700 border-emerald-200', 'fa-check', 'Trong hạn']
            };
            tbody.innerHTML = list.map(i => {
                const b = bk[i.bucket] || bk.ok;
                const linked = !!(i.zalo_customer_id && i.conversation_id);
                return `
                <tr class="hover:bg-slate-50 transition">
                    <td class="p-3.5">
                        <p class="font-bold text-slate-900">${this.esc(i.name)}</p>
                        <p class="text-[10px] text-slate-400 font-mono">${this.esc(i.code)}${i.phone ? ' · ' + this.esc(i.phone) : ''}</p>
                    </td>
                    <td class="p-3.5 text-slate-500 hidden md:table-cell">${linked ? this.esc(i.zalo_account_name || 'Zalo') : '<span class="text-slate-300">Chưa liên kết</span>'}</td>
                    <td class="p-3.5 text-right font-black text-red-600 whitespace-nowrap">${this.money(i.net)}</td>
                    <td class="p-3.5 text-center hidden sm:table-cell font-bold">${i.unpaid_orders || '-'}</td>
                    <td class="p-3.5 text-center"><span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-black ${b[0]}" title="${this.esc(i.reason)}"><i class="fas ${b[1]} text-[9px]"></i>${b[2]}</span><div class="text-[10px] text-slate-400 mt-0.5">${this.esc(i.reason)}</div></td>
                    <td class="p-3.5 text-right whitespace-nowrap space-x-1">
                        ${linked ? `
                            <button type="button" onclick="window.ZaloCRM.openChatFromDebt('${this.esc(i.conversation_id)}', '${this.esc(i.zalo_customer_id)}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer" title="Mở chat với khách"><i class="fas fa-comment-dots"></i></button>
                            <button type="button" onclick="window.ZaloCRM.sendDebtStatement('${this.esc(i.zalo_customer_id)}', '${this.esc(i.conversation_id)}')" class="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-900 font-bold text-xs cursor-pointer" title="Gửi bảng đối chiếu công nợ qua Zalo"><i class="fas fa-scale-balanced mr-1"></i>Đối chiếu</button>
                        ` : '<span class="text-[10px] text-slate-300">—</span>'}
                    </td>
                </tr>`;
            }).join('');
        },

        async openChatFromDebt(convId, customerId) {
            this.switchTab('chat');
            await this.selectConversation(convId, customerId);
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

        /** Dựng các trang bảng đối chiếu (cùng mẫu bảng in bên Sổ nợ ERP, chỉ gồm đơn chưa thu) */
        buildDebtStatementPages(data, sys, opts = {}) {
            const e = v => this.esc(v);
            const storeName = sys.delivery_store_name || sys.store_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO';
            const storePhone = sys.delivery_store_phone || sys.store_phone || '';
            const storeAddress = sys.delivery_store_address || sys.store_address || '';
            const logo = (!opts.noImages && sys.store_logo) ? `<img src="${e(sys.store_logo)}" crossorigin="anonymous" style="max-height:44px;">` : `<b style="font-size:20px;color:#f59e0b;letter-spacing:2px;">SUNGO<span style="color:#0f172a">ERP</span></b>`;
            const m = n => `${this.money(n)}`;
            const fd = d => { const x = new Date(d); return isNaN(x) ? '' : `${x.getDate()}/${x.getMonth() + 1}/${x.getFullYear()}`; };
            const today = new Date();
            const td = 'border:1px solid #1e293b;padding:4px 5px;';
            const thead = `<tr style="background:#f1f5f9;font-size:10px;text-transform:uppercase;">
                <th style="${td}width:4%">STT</th><th style="${td}width:11%">Ngày</th><th style="${td}text-align:left">Tên hàng / diễn giải</th>
                <th style="${td}width:5%">ĐVT</th><th style="${td}width:4%">SL</th><th style="${td}width:10%;text-align:right">Đơn giá</th>
                <th style="${td}width:11%;text-align:right">Thành tiền</th><th style="${td}width:11%;text-align:right;color:#be123c">Tổng đơn</th>
                <th style="${td}width:11%;text-align:right;color:#047857">Đã gạch nợ</th><th style="${td}width:11%;text-align:right;color:#be123c">Còn lại</th></tr>`;

            // Chia trang theo số dòng hàng (mỗi đơn giữ nguyên trong một trang)
            const MAXROWS = 24;
            const pages = [[]]; let used = 0;
            for (const o of data.orders) {
                const n = Math.max(1, o.items.length);
                if (used + n > MAXROWS && used > 0) { pages.push([]); used = 0; }
                pages[pages.length - 1].push(o); used += n;
            }
            let stt = 1;
            const rowsOf = o => {
                const items = o.items.length ? o.items : [{ product_name: `Đơn hàng ${o.order_code}`, unit: 'Đơn', quantity: 1, price: o.total_amount, total: o.total_amount }];
                return items.map((it, i) => `<tr style="font-size:10.5px;">
                    <td style="${td}text-align:center;color:#475569">${stt++}</td>
                    ${i === 0 ? `<td rowspan="${items.length}" style="${td}text-align:center;font-family:monospace;"><b>${fd(o.created_at)}</b><br><span style="color:#2563eb;font-size:9px;">${e(o.order_code)}</span></td>` : ''}
                    <td style="${td}font-weight:700">${e(it.product_name)}</td>
                    <td style="${td}text-align:center;color:#475569">${e(it.unit || 'Bộ')}</td>
                    <td style="${td}text-align:center;font-weight:700">${Number(it.quantity) || 1}</td>
                    <td style="${td}text-align:right;font-family:monospace;white-space:nowrap">${m(it.price)}</td>
                    <td style="${td}text-align:right;font-family:monospace;font-weight:700;white-space:nowrap">${m(it.total)}</td>
                    ${i === 0 ? `<td rowspan="${items.length}" style="${td}text-align:right;font-family:monospace;font-weight:800;color:#be123c;white-space:nowrap">${m(o.total_amount)}</td>
                    <td rowspan="${items.length}" style="${td}text-align:right;font-family:monospace;font-weight:800;color:#047857;white-space:nowrap">${o.paid_amount > 0 ? m(o.paid_amount) : '-'}</td>
                    <td rowspan="${items.length}" style="${td}text-align:right;font-family:monospace;font-weight:800;color:#be123c;white-space:nowrap">${m(o.remaining_amount)}</td>` : ''}
                </tr>`).join('');
            };

            return pages.map((list, pi) => {
                const first = pi === 0, last = pi === pages.length - 1;
                return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
                    *{box-sizing:border-box} body{margin:0;background:#fff;font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#0f172a}
                    #sheet{width:900px;padding:26px 30px;background:#fff} table{width:100%;border-collapse:collapse;table-layout:fixed}
                </style></head><body><div id="sheet">
                    ${first ? `<div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #1e293b;padding-bottom:10px;">
                        <div>${logo}</div>
                        <div style="text-align:right;font-size:11px;line-height:1.5;color:#475569"><b style="font-size:13px;color:#0f172a">${e(storeName)}</b>${storeAddress ? `<br>${e(storeAddress)}` : ''}${storePhone ? `<br>Điện thoại: <b>${e(storePhone)}</b>` : ''}</div>
                    </div>
                    <div style="text-align:center;margin:14px 0 10px;">
                        <div style="font-size:17px;font-weight:900;text-transform:uppercase;">Bảng đối chiếu công nợ - ${e(data.customer.name)}</div>
                        <div style="font-size:11px;color:#64748b;font-style:italic;margin-top:2px;">Ngày lập: ${fd(today)} · Các đơn hàng chưa thanh toán đủ (đã trừ các khoản khách đã chuyển)</div>
                    </div>` : `<div style="font-size:11px;color:#64748b;margin-bottom:8px;">Bảng đối chiếu công nợ - ${e(data.customer.name)} · trang ${pi + 1}/${pages.length}</div>`}
                    <table><thead>${thead}</thead><tbody>${list.map(rowsOf).join('')}</tbody>
                    ${last ? `<tfoot><tr style="background:#fef3c7;font-weight:900;font-size:12px;">
                        <td colspan="7" style="${td}text-align:right;text-transform:uppercase">Còn lại / phải thu (${data.orders.length} đơn)</td>
                        <td style="${td}"></td><td style="${td}"></td>
                        <td style="${td}text-align:right;color:#be123c;font-family:monospace;white-space:nowrap;font-size:11px;padding-right:10px">${m(data.total_remaining)}</td></tr></tfoot>` : ''}
                    </table>
                    ${last ? `<div style="display:flex;justify-content:space-around;margin-top:26px;text-align:center;font-size:12px;">
                        <div><b style="text-transform:uppercase">Đại diện khách hàng / đại lý</b><div style="font-style:italic;color:#64748b;font-size:11px;">(Ký, ghi rõ họ tên và đóng dấu)</div><div style="height:70px"></div><b>${e(data.customer.name)}</b></div>
                        <div><b style="text-transform:uppercase">Đại diện ${e(storeName)}</b><div style="font-style:italic;color:#64748b;font-size:11px;">(Người lập bảng &amp; Kế toán trưởng)</div><div style="height:70px"></div><b>Bộ phận Kế toán Tài chính</b></div>
                    </div>` : ''}
                </div></body></html>`;
            });
        },

        async renderHtmlToBlob(html, rootId, width, quality = 0.82) {
            const h2c = await this.ensureHtml2Canvas();
            const iframe = document.createElement('iframe');
            iframe.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:1400px;border:0;opacity:0;pointer-events:none;`;
            document.body.appendChild(iframe);
            try {
                const doc = iframe.contentWindow.document;
                doc.open(); doc.write(html); doc.close();
                await Promise.all(Array.from(doc.images).map(im => im.complete ? null : new Promise(r => { im.onload = im.onerror = r; })));
                await new Promise(r => setTimeout(r, 120));
                const canvas = await h2c(doc.getElementById(rootId), { scale: 1.6, useCORS: true, backgroundColor: '#ffffff', windowWidth: width });
                const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', quality));
                if (!blob) throw new Error('Không tạo được ảnh');
                return blob;
            } finally { iframe.remove(); }
        },

        /** Gửi ảnh bảng đối chiếu công nợ (chỉ đơn chưa thu) cho khách qua Zalo — cùng mẫu bảng in của Sổ nợ ERP */
        async sendDebtStatement(custId, convId) {
            const cust = custId ? { id: custId } : this.state.currentCustomer;
            const conv = convId ? { id: convId } : this.state.currentConv;
            if (!cust || !conv) return;
            const btn = (typeof event !== 'undefined' && event && event.currentTarget && event.currentTarget.tagName === 'BUTTON') ? event.currentTarget : null;
            const orig = btn ? btn.innerHTML : '';
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang lập bảng...'; }
            try {
                const data = await this.api(`/customers/${cust.id}/debt-statement-data`);
                const sys = await this.getStoreSettings();
                const render = async noImages => {
                    const pages = this.buildDebtStatementPages(data, sys, { noImages });
                    const blobs = [];
                    for (const html of pages) blobs.push(await this.renderHtmlToBlob(html, 'sheet', 900));
                    return blobs;
                };
                let blobs;
                try { blobs = await render(false); } catch (err) { blobs = await render(true); }
                const kb = Math.round(blobs.reduce((t, b) => t + b.size, 0) / 1024);
                if (!confirm(`Gửi bảng đối chiếu công nợ cho khách qua Zalo?\n\n• ${data.orders.length} đơn chưa thu\n• Tổng còn nợ: ${this.money(data.total_remaining)}\n• ${blobs.length} ảnh (~${kb} KB)`)) return;
                for (let i = 0; i < blobs.length; i++) {
                    const file = new File([blobs[i]], `Doi_chieu_cong_no_${i + 1}.jpg`, { type: 'image/jpeg' });
                    await this.uploadAndSendFile(file, i === 0 ? `📋 Bảng đối chiếu công nợ - còn lại ${this.money(data.total_remaining)}` : '', conv.id);
                }
                this.showToast('Đã gửi bảng đối chiếu công nợ cho khách', 'success');
                if (this.state.currentConv && this.state.currentConv.id === conv.id) this.loadMessages(conv.id);
            } catch (e) {
                this.toastAuto('Không gửi được: ' + e.message);
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = orig; }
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
                const setAccount = document.getElementById('zcrm-set-account-id');
                const tplBefore = document.getElementById('zcrm-set-tpl-before');
                const tplDue = document.getElementById('zcrm-set-tpl-due');
                const tplOverdue = document.getElementById('zcrm-set-tpl-overdue');

                // Nạp danh sách tài khoản Zalo vào bộ chọn nick chuyên trách nhắc nợ
                if (setAccount) {
                    let accHtml = '<option value="">🔄 Tự động (Gửi theo nick Zalo đang phụ trách khách hàng)</option>';
                    (this.state.accounts || []).forEach(a => {
                        const statusTag = a.status === 'connected' ? ' (Đang kết nối)' : ' (Ngoại tuyến)';
                        accHtml += `<option value="${a.id}">💼 ${this.esc(a.name || a.phone || a.id)}${statusTag}</option>`;
                    });
                    setAccount.innerHTML = accHtml;
                    setAccount.value = s.reminder_zalo_account_id || '';
                }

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
                const setAccount = document.getElementById('zcrm-set-account-id');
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
                        template_overdue: document.getElementById('zcrm-set-tpl-overdue').value.trim(),
                        reminder_zalo_account_id: setAccount ? (setAccount.value || null) : null
                    }
                });
                window.ZaloCRM.toastAuto('✅ Đã lưu cấu hình nhắc nợ tự động và chỉ định nick Zalo thành công!');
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
            const mobileList = document.getElementById('zcrm-staff-mobile-list');
            const zaloCards = document.getElementById('zcrm-staff-zalo-cards');
            if (!tbody && !mobileList) return;
            try {
                const [staff, manageAccounts] = await Promise.all([
                    this.api('/staff'),
                    this.state.isAdmin ? this.api('/accounts?manage=1').catch(() => []) : Promise.resolve(this.state.accounts || [])
                ]);
                this.state.staffList = staff || [];
                if (this.state.isAdmin && Array.isArray(manageAccounts)) {
                    this.state.manageAccounts = manageAccounts;
                }

                // 1. Render Khối Gán Nhiều Nhân Viên Dùng Chung Theo Từng Zalo
                if (zaloCards) {
                    const accs = (this.state.isAdmin && Array.isArray(this.state.manageAccounts)) ? this.state.manageAccounts : (this.state.accounts || []);
                    if (accs.length === 0) {
                        zaloCards.innerHTML = `<div class="col-span-full p-4 rounded-2xl bg-white border border-slate-200 text-xs text-slate-400 text-center">Chưa có tài khoản Zalo nào được kết nối.</div>`;
                    } else {
                        zaloCards.innerHTML = accs.map(a => {
                            const isOnline = a.status === 'connected';
                            const assigned = Array.isArray(a.assigned_staff) ? a.assigned_staff : [];
                            const staffBadges = assigned.length > 0
                                ? assigned.map(u => {
                                    const icon = u.level === 'owner' ? '👑' : (u.level === 'chat' ? '💬' : '👁️');
                                    const badgeCls = u.level === 'owner'
                                        ? 'bg-blue-50 text-blue-700 border-blue-200'
                                        : (u.level === 'chat' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200');
                                    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-bold ${badgeCls}">${icon} ${this.esc(u.name)}</span>`;
                                }).join('')
                                : `<span class="text-[11px] text-rose-500 italic font-semibold"><i class="fas fa-exclamation-circle mr-1"></i>Chưa có nhân viên nào được gán</span>`;

                            return `
                                <div class="bg-white rounded-2xl p-3.5 sm:p-4 border border-slate-200 shadow-2xs flex flex-col justify-between gap-3">
                                    <div class="space-y-2">
                                        <div class="flex items-center justify-between gap-2">
                                            <div class="flex items-center gap-2 min-w-0">
                                                <span class="w-2.5 h-2.5 rounded-full ${isOnline ? 'bg-emerald-500' : 'bg-slate-400'} shrink-0"></span>
                                                <div class="min-w-0">
                                                    <p class="font-black text-slate-900 text-xs sm:text-sm truncate">${this.esc(a.name)}</p>
                                                    <p class="text-[11px] text-slate-500 font-mono">${this.esc(a.phone || 'Chưa cập nhật SĐT')}</p>
                                                </div>
                                            </div>
                                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 shrink-0">${assigned.length} nhân viên</span>
                                        </div>
                                        <div class="pt-1 border-t border-slate-100">
                                            <p class="text-[10px] font-bold uppercase text-slate-400 mb-1.5">Nhân viên đang dùng chung Zalo này:</p>
                                            <div class="flex flex-wrap gap-1.5">${staffBadges}</div>
                                        </div>
                                    </div>
                                    <button onclick="window.ZaloCRM.openAccountStaffModal('${this.esc(a.id)}')" class="w-full py-2 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer border border-emerald-200">
                                        <i class="fas fa-users-cog"></i> Chọn Nhân Viên Dùng Chung Zalo Này
                                    </button>
                                </div>
                            `;
                        }).join('');
                    }
                }

                // 2. Render Danh Sách Nhân Viên (Bảng Desktop + Thẻ Mobile)
                let html = '';
                let mobileHtml = '';
                this.state.staffList.forEach(s => {
                    const avatarSrc = s.avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(s.name);
                    const roleBadge = s.role === 'admin' 
                        ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200">Admin</span>'
                        : (s.role === 'accountant'
                            ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">Kế Toán</span>'
                            : '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">Kinh Doanh</span>');

                    const accessList = Array.isArray(s.access_list) ? s.access_list : (s.owned_zalo_name ? [{ account_name: s.owned_zalo_name, level: 'owner' }] : []);
                    let accessBadgesHtml = '';
                    if (accessList.length > 0) {
                        accessBadgesHtml = `<div class="flex flex-wrap gap-1.5">` + accessList.map(acc => {
                            const sharedArr = Array.isArray(acc.shared_with) ? acc.shared_with : [];
                            const sharedNote = sharedArr.length > 0
                                ? ` <span class="text-[10px] font-normal opacity-85">(+ ${this.esc(sharedArr.join(', '))})</span>`
                                : '';
                            if (acc.level === 'owner') {
                                return `<span class="inline-flex items-center gap-1 text-blue-700 bg-blue-50 px-2 py-0.5 rounded-lg border border-blue-200 text-[11px] font-bold" title="Toàn quyền (Chủ TK)"><i class="fas fa-crown text-[10px] text-amber-500"></i> ${this.esc(acc.account_name)}${sharedNote}</span>`;
                            }
                            if (acc.level === 'chat') {
                                return `<span class="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-lg border border-emerald-200 text-[11px] font-bold" title="Được phép xem & nhắn tin"><i class="fas fa-comments text-[10px]"></i> ${this.esc(acc.account_name)}${sharedNote}</span>`;
                            }
                            return `<span class="inline-flex items-center gap-1 text-amber-800 bg-amber-50 px-2 py-0.5 rounded-lg border border-amber-200 text-[11px] font-bold" title="Chỉ được xem tin nhắn"><i class="fas fa-eye text-[10px]"></i> ${this.esc(acc.account_name)}${sharedNote}</span>`;
                        }).join('') + `</div>`;
                    } else {
                        accessBadgesHtml = '<span class="text-rose-500 italic text-[11px] font-semibold"><i class="fas fa-lock text-[10px] mr-1"></i>Chưa gán Zalo (Không xem được tin nhắn)</span>';
                    }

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
                                ${accessBadgesHtml}
                            </td>
                            <td class="p-3.5">
                                <span class="inline-flex items-center gap-1 text-emerald-600 font-bold text-[11px]">
                                    <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Hoạt động
                                </span>
                            </td>
                            <td class="p-3.5 text-right">
                                <button onclick="window.ZaloCRM.openStaffZaloModal('${s.id}')" class="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-600 text-blue-600 hover:text-white font-bold text-xs transition flex items-center gap-1.5 ml-auto cursor-pointer shadow-2xs whitespace-nowrap">
                                    <i class="fas fa-sliders text-[11px]"></i> Phân quyền Zalo
                                </button>
                            </td>
                        </tr>
                    `;

                    mobileHtml += `
                        <div class="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-2xs space-y-2.5">
                            <div class="flex items-center justify-between gap-2">
                                <div class="flex items-center gap-2.5 min-w-0">
                                    <img src="${avatarSrc}" class="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0" alt="">
                                    <div class="min-w-0">
                                        <p class="font-black text-slate-900 text-sm truncate">${this.esc(s.name)}</p>
                                        <div class="flex items-center gap-1.5 text-[11px] text-slate-500 font-mono">
                                            <span>@${this.esc(s.username)}</span>
                                            <span>•</span>
                                            <span class="font-sans">${this.esc(s.position || 'Nhân viên')}</span>
                                        </div>
                                    </div>
                                </div>
                                <div class="shrink-0 flex flex-col items-end gap-1">
                                    ${roleBadge}
                                </div>
                            </div>
                            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                                <p class="text-[10px] font-bold uppercase text-slate-400">Zalo được phép truy cập:</p>
                                ${accessBadgesHtml}
                            </div>
                            <button onclick="window.ZaloCRM.openStaffZaloModal('${s.id}')" class="w-full py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-98 text-white font-bold text-xs shadow-xs transition flex items-center justify-center gap-1.5 cursor-pointer">
                                <i class="fas fa-sliders"></i> Phân Quyền Zalo Cho ${this.esc(s.name)}
                            </button>
                        </div>
                    `;
                });
                if (tbody) tbody.innerHTML = html;
                if (mobileList) mobileList.innerHTML = mobileHtml;
            } catch(e) {
                if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="p-4 text-center text-red-500">Lỗi: ${this.esc(e.message)}</td></tr>`;
                if (mobileList) mobileList.innerHTML = `<div class="p-4 text-center text-red-500 text-xs bg-white rounded-xl border border-red-200">Lỗi: ${this.esc(e.message)}</div>`;
            }
        },

        closeStaffZaloModal() {
            document.getElementById('zcrm-staff-access-modal')?.remove();
        },

        async openStaffZaloModal(staffId) {
            try {
                const data = await this.api(`/staff/${staffId}/zalo-access`);
                const accounts = data.accounts || [];
                const staff = data.staff || {};
                this.closeStaffZaloModal();

                const wrap = document.createElement('div');
                wrap.id = 'zcrm-staff-access-modal';
                wrap.className = 'fixed inset-0 z-[9999] bg-slate-900/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4';
                wrap.style.zIndex = '9999';
                wrap.onclick = e => { if (e.target === wrap) this.closeStaffZaloModal(); };

                const rowsHtml = accounts.map(a => {
                    const lv = a.level || '';
                    const isOnline = a.status === 'connected';
                    const sharedUsers = Array.isArray(a.shared_users) ? a.shared_users : [];
                    const sharedHtml = sharedUsers.length > 0
                        ? `<p class="text-[11px] text-emerald-700 font-semibold mt-1"><i class="fas fa-users text-[10px] mr-1"></i>Đang dùng chung với: ${sharedUsers.map(u => `${this.esc(u.name)} (${u.level === 'owner' ? 'Chủ TK' : (u.level === 'chat' ? 'Nhắn tin' : 'Chỉ xem')})`).join(', ')}</p>`
                        : `<p class="text-[10px] text-slate-400 mt-0.5">Chưa có nhân viên khác dùng Zalo này</p>`;

                    return `
                        <div class="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                            <div class="flex items-start gap-2.5 min-w-0">
                                <span class="w-2.5 h-2.5 rounded-full ${isOnline ? 'bg-emerald-500' : 'bg-slate-400'} shrink-0 mt-1"></span>
                                <div class="min-w-0">
                                    <p class="font-bold text-slate-900 text-xs sm:text-sm truncate">${this.esc(a.name)}</p>
                                    <p class="text-[11px] text-slate-500 font-mono">${this.esc(a.phone || 'Chưa cập nhật SĐT')}</p>
                                    ${sharedHtml}
                                </div>
                            </div>
                            <select data-zalo-acc-id="${this.esc(a.id)}" onchange="window.ZaloCRM.onStaffAccessLevelChange(this)" class="zcrm-staff-acc-select w-full sm:w-auto text-xs font-bold rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-slate-800 outline-none focus:border-blue-500 cursor-pointer shrink-0">
                                <option value="" ${!lv ? 'selected' : ''}>🔒 Không được xem (Ẩn hoàn toàn)</option>
                                <option value="owner" ${lv === 'owner' ? 'selected' : ''}>👑 Toàn quyền (Chủ TK / Dùng chung)</option>
                                <option value="chat" ${lv === 'chat' ? 'selected' : ''}>💬 Được xem & Nhắn tin (Dùng chung)</option>
                                <option value="view" ${lv === 'view' ? 'selected' : ''}>👁️ Chỉ xem tin nhắn (Không được nhắn)</option>
                            </select>
                        </div>
                    `;
                }).join('');

                wrap.innerHTML = `
                    <div class="bg-white w-full sm:max-w-xl rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh] sm:max-h-[88vh]">
                        <div class="px-4 sm:px-5 py-3.5 sm:py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
                            <div class="min-w-0 pr-2">
                                <h3 class="font-black text-sm sm:text-base flex items-center gap-2 truncate">
                                    <i class="fas fa-user-shield text-blue-400"></i> Phân Quyền Tài Khoản Zalo
                                </h3>
                                <p class="text-[11px] text-slate-300 mt-0.5 truncate">Nhân viên: <b class="text-white">${this.esc(staff.name)}</b> (@${this.esc(staff.username || '')})</p>
                            </div>
                            <button type="button" onclick="window.ZaloCRM.closeStaffZaloModal()" class="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white cursor-pointer flex items-center justify-center shrink-0">
                                <i class="fas fa-times"></i>
                            </button>
                        </div>
                        <div class="p-4 sm:p-5 overflow-y-auto space-y-3 flex-1">
                            <div class="p-3 rounded-xl bg-blue-50 border border-blue-200 text-blue-900 text-xs leading-relaxed">
                                <i class="fas fa-circle-info text-blue-600 mr-1"></i>
                                <b>Hỗ trợ dùng chung Zalo:</b> Nhiều nhân viên có thể cùng được cấp quyền <b>Toàn quyền</b> hoặc <b>Xem & Nhắn tin</b> trên cùng 1 Zalo mà không làm mất quyền của nhau. Các Zalo chọn <i>"Không được xem"</i> sẽ bị ẩn tuyệt đối với nhân viên này.
                            </div>
                            <div class="space-y-2.5">
                                ${rowsHtml || '<p class="text-xs text-slate-400 text-center py-6">Chưa có tài khoản Zalo nào trên hệ thống.</p>'}
                            </div>
                        </div>
                        <div class="px-4 sm:px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5 shrink-0" style="padding-bottom: max(0.875rem, env(safe-area-inset-bottom, 0.875rem));">
                            <button type="button" onclick="window.ZaloCRM.closeStaffZaloModal()" class="px-4 py-2.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-bold cursor-pointer">
                                Hủy
                            </button>
                            <button type="button" onclick="window.ZaloCRM.saveStaffZaloModal('${this.esc(staffId)}', this)" class="flex-1 sm:flex-initial justify-center px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black shadow-sm cursor-pointer flex items-center gap-1.5">
                                <i class="fas fa-check"></i> Lưu Phân Quyền
                            </button>
                        </div>
                    </div>
                `;
                document.body.appendChild(wrap);
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi: ' + e.message);
            }
        },

        onStaffAccessLevelChange(_changedSelect) {
            // Cho phép nhân viên làm Chủ TK / Dùng chung trên 1 hoặc nhiều Zalo tùy ý
        },

        async saveStaffZaloModal(staffId, btn) {
            const selects = document.querySelectorAll('#zcrm-staff-access-modal .zcrm-staff-acc-select');
            const accounts = [];
            selects.forEach(sel => {
                const accId = sel.getAttribute('data-zalo-acc-id');
                const val = sel.value;
                if (accId && (val === 'owner' || val === 'chat' || val === 'view')) {
                    accounts.push({ accountId: accId, level: val });
                }
            });

            if (btn) btn.disabled = true;
            try {
                await this.api(`/staff/${staffId}/zalo-access`, {
                    method: 'PUT',
                    body: { accounts }
                });
                this.closeStaffZaloModal();
                window.ZaloCRM.toastAuto('✅ Đã lưu phân quyền Zalo thành công!');
                await Promise.all([
                    this.loadStaff(),
                    this.loadAccounts()
                ]);
                this.loadConversations(false);
                this.loadConversationsSummary();
            } catch (e) {
                if (btn) btn.disabled = false;
                window.ZaloCRM.toastAuto('Lỗi lưu phân quyền: ' + e.message);
            }
        },

        closeAccountStaffModal() {
            document.getElementById('zcrm-account-staff-modal')?.remove();
        },

        async openAccountStaffModal(accountId) {
            try {
                const data = await this.api(`/accounts/${accountId}/staff-access`);
                const acc = data.account || {};
                const staffList = data.staff || [];
                this.closeAccountStaffModal();

                const wrap = document.createElement('div');
                wrap.id = 'zcrm-account-staff-modal';
                wrap.className = 'fixed inset-0 z-[9999] bg-slate-900/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4';
                wrap.style.zIndex = '9999';
                wrap.onclick = e => { if (e.target === wrap) this.closeAccountStaffModal(); };

                const rowsHtml = staffList.map(s => {
                    const lv = s.level || '';
                    const avatarSrc = s.avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(s.name);
                    return `
                        <div class="p-3 rounded-2xl border ${lv ? 'border-emerald-300 bg-emerald-50/40' : 'border-slate-200 bg-slate-50/70'} flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                            <div class="flex items-center gap-2.5 min-w-0">
                                <img src="${avatarSrc}" class="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0" alt="">
                                <div class="min-w-0">
                                    <p class="font-bold text-slate-900 text-xs sm:text-sm truncate">${this.esc(s.name)}</p>
                                    <p class="text-[11px] text-slate-500 font-mono">@${this.esc(s.username)} • <span class="font-sans">${this.esc(s.position || 'Nhân viên')}</span></p>
                                </div>
                            </div>
                            <select data-staff-id="${this.esc(s.id)}" class="zcrm-acc-staff-select w-full sm:w-auto text-xs font-bold rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-slate-800 outline-none focus:border-emerald-500 cursor-pointer shrink-0">
                                <option value="" ${!lv ? 'selected' : ''}>🔒 Không dùng Zalo này</option>
                                <option value="owner" ${lv === 'owner' ? 'selected' : ''}>👑 Dùng chung - Toàn quyền (Chủ TK)</option>
                                <option value="chat" ${lv === 'chat' ? 'selected' : ''}>💬 Dùng chung - Xem & Nhắn tin</option>
                                <option value="view" ${lv === 'view' ? 'selected' : ''}>👁️ Dùng chung - Chỉ xem tin nhắn</option>
                            </select>
                        </div>
                    `;
                }).join('');

                wrap.innerHTML = `
                    <div class="bg-white w-full sm:max-w-xl rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh] sm:max-h-[88vh]">
                        <div class="px-4 sm:px-5 py-3.5 sm:py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
                            <div class="min-w-0 pr-2">
                                <h3 class="font-black text-sm sm:text-base flex items-center gap-2 truncate">
                                    <i class="fas fa-users-cog text-emerald-400"></i> Chọn Nhân Viên Dùng Chung Zalo
                                </h3>
                                <p class="text-[11px] text-slate-300 mt-0.5 truncate">Tài khoản Zalo: <b class="text-amber-300">${this.esc(acc.name)}</b> (${this.esc(acc.phone || 'Chưa có SĐT')})</p>
                            </div>
                            <button type="button" onclick="window.ZaloCRM.closeAccountStaffModal()" class="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white cursor-pointer flex items-center justify-center shrink-0">
                                <i class="fas fa-times"></i>
                            </button>
                        </div>
                        <div class="p-4 sm:p-5 overflow-y-auto space-y-3 flex-1">
                            <div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs leading-relaxed">
                                <i class="fas fa-check-circle text-emerald-600 mr-1"></i>
                                Chọn 1, 2 hoặc nhiều nhân viên bên dưới để cho phép họ <b>cùng sử dụng chung</b> tài khoản Zalo <b>${this.esc(acc.name)}</b>. Những nhân viên chọn <i>"Không dùng Zalo này"</i> sẽ không thể nhìn thấy tin nhắn của Zalo này.
                            </div>
                            <div class="space-y-2.5">
                                ${rowsHtml || '<p class="text-xs text-slate-400 text-center py-6">Chưa có nhân viên nào.</p>'}
                            </div>
                        </div>
                        <div class="px-4 sm:px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5 shrink-0" style="padding-bottom: max(0.875rem, env(safe-area-inset-bottom, 0.875rem));">
                            <button type="button" onclick="window.ZaloCRM.closeAccountStaffModal()" class="px-4 py-2.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-bold cursor-pointer">
                                Hủy
                            </button>
                            <button type="button" onclick="window.ZaloCRM.saveAccountStaffModal('${this.esc(accountId)}', this)" class="flex-1 sm:flex-initial justify-center px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm cursor-pointer flex items-center gap-1.5">
                                <i class="fas fa-check"></i> Lưu Nhân Viên Dùng Chung
                            </button>
                        </div>
                    </div>
                `;
                document.body.appendChild(wrap);
            } catch (e) {
                window.ZaloCRM.toastAuto('Lỗi: ' + e.message);
            }
        },

        async saveAccountStaffModal(accountId, btn) {
            const selects = document.querySelectorAll('#zcrm-account-staff-modal .zcrm-acc-staff-select');
            const staff = [];
            selects.forEach(sel => {
                const uid = sel.getAttribute('data-staff-id');
                const val = sel.value;
                if (uid && (val === 'owner' || val === 'chat' || val === 'view')) {
                    staff.push({ userId: uid, level: val });
                }
            });

            if (btn) btn.disabled = true;
            try {
                await this.api(`/accounts/${accountId}/staff-access`, {
                    method: 'PUT',
                    body: { staff }
                });
                this.closeAccountStaffModal();
                window.ZaloCRM.toastAuto('✅ Đã cập nhật danh sách nhân viên dùng chung Zalo!');
                await Promise.all([
                    this.loadAccounts(),
                    this.loadStaff()
                ]);
                this.loadConversations(false);
                this.loadConversationsSummary();
            } catch (e) {
                if (btn) btn.disabled = false;
                window.ZaloCRM.toastAuto('Lỗi lưu phân quyền: ' + e.message);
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
                                    <span>• Nợ: <b class="${r.current_debt > 0 ? 'text-red-600' : 'text-slate-700'}">${this.money(r.current_debt)}</b></span>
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
            document.getElementById('zcrm-payerp-total').innerText = this.money(totalAmount);
            document.getElementById('zcrm-payerp-remaining').innerText = this.money(remainingAmount);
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
                window.ZaloCRM.toastAuto(`✅ Đã thu ${this.money(amount)} cho đơn #${res.order_code} và đồng bộ Sổ Nợ thành công!`);
                if (cust) {
                    this.loadCustomerDetails(cust.id);
                }
            } catch(e) {
                window.ZaloCRM.toastAuto('Lỗi thu tiền: ' + e.message);
            }
        },

        /* NHẮC NỢ ZALO THEO ĐƠN HÀNG / PHIẾU NỢ ERP */
        async promptSendOrderReminder(orderId, orderCode, isTx = false) {
            const cust = this.state.currentCustomer;
            const conv = this.state.currentConv;
            if (!cust || !conv) {
                window.ZaloCRM.toastAuto('Vui lòng mở hội thoại Zalo của khách hàng trước.');
                return;
            }

            const erpData = this.state.currentCustomerErp?.erp;
            const order = erpData?.orders?.find(o => String(o.id) === String(orderId) || String(o.item_key) === String(orderId) || String(o.raw_id) === String(orderId));
            const erpCust = erpData?.customer;
            const bank = this.state.settings?.bank_info || 'MB Bank - STK: 123456789 - CTK: SUNGO SOLAR';

            const remaining = order ? this.money(order.remaining_amount) : '';
            const total = order ? this.money(order.total_amount) : '';
            const days = order?.days_overdue || 0;
            const name = erpCust?.name || cust.name || 'Quý khách';
            const isDebtTx = isTx || !!order?.is_tx;
            const itemLabel = isDebtTx ? `khoản nợ / phiếu #${orderCode}` : `đơn hàng #${orderCode}`;
            const totalLabel = isDebtTx ? 'Tổng tiền ghi nợ' : 'Tổng tiền đơn';

            const reminderText = `Dạ em chào anh/chị ${name} ạ,\nSUNGO xin phép gửi thông tin đối soát ${itemLabel}:\n- ${totalLabel}: ${total}\n- Số tiền còn lại: ${remaining} (Tuổi nợ: ${days} ngày)\n\nThông tin chuyển khoản:\n${bank}\nNội dung CK: ${orderCode} thanh toan\n\nNhờ anh/chị thu xếp thanh toán sớm giúp bên em nhé. Em xin cảm ơn ạ!`;

            const input = document.getElementById('zcrm-chat-input');
            if (input) {
                input.value = reminderText;
                input.focus();
                input.style.height = 'auto';
                input.style.height = Math.min(input.scrollHeight, 120) + 'px';
            }

            if (confirm(`Đã soạn sẵn nội dung nhắc nợ ${itemLabel} vào khung chat.\n\nBấm "OK" để GỬI NGAY tin nhắn này qua Zalo cho khách hàng, hoặc "Hủy" để tự chỉnh sửa lại nội dung trước khi gửi.`)) {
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

        async uploadAndSendFile(file, caption = '', targetConvId = null) {
            if (!file || !(targetConvId || this.state.currentConv)) {
                throw new Error('Chưa chọn cuộc hội thoại Zalo nào.');
            }
            const convId = targetConvId || this.state.currentConv.id;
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
            if (data.data && this.state.currentConv && String(this.state.currentConv.id) === String(convId)) {
                if (!this.state.messages.some(m => m.id === data.data.id)) {
                    this.state.messages.push(data.data);
                }
                this.renderMessages(true);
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

        /* ==================== BỘ CHỌN ĐƠN HÀNG & PHIẾU IN (Đồng bộ 100% với Quản Lý Đơn Hàng) ==================== */
        SLIP_KINDS: {
            card:     { label: 'Gửi Thẻ Đơn Hàng', short: 'Thẻ đơn hàng', icon: 'fa-boxes-packing' },
            delivery: { label: 'Xuất Kho',         short: 'Phiếu xuất kho', icon: 'fa-file-export', color: 'text-indigo-500',  hover: 'hover:bg-indigo-50 hover:border-indigo-300' },
            label:    { label: 'Phiếu Gửi',        short: 'Phiếu gửi hàng', icon: 'fa-box-open',    color: 'text-amber-500',   hover: 'hover:bg-amber-50 hover:border-amber-300' },
            sale:     { label: 'Báo Giá',          short: 'Phiếu báo giá',  icon: 'fa-print',       color: 'text-blue-500',    hover: 'hover:bg-blue-50 hover:border-blue-300' }
        },

        slipChipsHtml(o, kinds = ['delivery', 'label', 'sale']) {
            const id = Number(o?.id);
            if (!id) return '';
            const K = this.SLIP_KINDS;
            return `<div class="flex flex-wrap items-center gap-1.5">${kinds.map(k => K[k] ? `<button type="button" onclick="window.ZaloCRM.sendSlipImage(${id}, '${k}', this)" class="px-2 py-1 rounded-lg bg-slate-100 ${K[k].hover} text-slate-700 font-bold text-[11px] border border-transparent flex items-center gap-1 transition cursor-pointer"><i class="fas ${K[k].icon} ${K[k].color}"></i> ${K[k].label}</button>` : '').join('')}</div>`;
        },

        orderStatusInfo(status) {
            const st = String(status || 'PENDING').toUpperCase();
            if (st === 'APPROVED') return { label: 'Chờ xuất kho', cls: 'bg-blue-100 text-blue-800 border-blue-300' };
            if (['DISPATCHED', 'COMPLETED', 'SHIPPED'].includes(st)) return { label: 'Đã xuất kho', cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' };
            if (st === 'CANCELLED') return { label: 'Đã hủy', cls: 'bg-red-100 text-red-800 border-red-300' };
            return { label: 'Chờ duyệt', cls: 'bg-amber-100 text-amber-800 border-amber-300' };
        },

        orderMatchesStatus(o, f) {
            if (!f || f === 'ALL') return true;
            const st = String(o.status || 'PENDING').toUpperCase();
            if (f === 'DISPATCHED') return ['DISPATCHED', 'COMPLETED', 'SHIPPED'].includes(st);
            return st === f;
        },

        syncDocsFilterUi() {
            const qd = this.state.quickDocs || {};
            const show = qd.tab === 'orders' || qd.tab === 'deliveries';
            const bar = document.getElementById('zcrm-qdocs-filters');
            if (bar) bar.classList.toggle('hidden', !show);
            document.querySelectorAll('.zcrm-qdocs-chip').forEach(b => {
                const on = (b.dataset.st || 'ALL') === (qd.status || 'ALL');
                b.className = 'zcrm-qdocs-chip px-2.5 py-1 rounded-lg font-bold shrink-0 cursor-pointer border ' + (on
                    ? 'text-amber-800 bg-amber-100 border-amber-300'
                    : 'text-slate-600 bg-white border-slate-200 hover:bg-slate-50');
            });
        },

        setDocsStatus(st) {
            this.state.quickDocs.status = st;
            this.syncDocsFilterUi();
            this.refreshOrderPicker();
        },

        /** Tìm đơn trên toàn hệ thống (máy chủ ERP) khi bật "Tất cả đơn hệ thống", hoặc lọc tại chỗ với đơn của khách */
        refreshOrderPicker(debounce = false) {
            const qd = this.state.quickDocs;
            if (qd.scope !== 'system') return this.renderDocsList();
            clearTimeout(this._sysOrderTimer);
            this._sysOrderTimer = setTimeout(() => this.loadSystemOrders(), debounce ? 350 : 0);
        },

        async loadSystemOrders() {
            const qd = this.state.quickDocs;
            const container = document.getElementById('zcrm-qdocs-content');
            const token = ++this._sysOrderSeq || (this._sysOrderSeq = 1);
            if (container) container.innerHTML = '<div class="py-12 text-center text-slate-400 text-xs"><i class="fas fa-circle-notch fa-spin text-2xl text-amber-500 mb-2"></i><p>Đang nạp danh sách đơn hàng...</p></div>';
            try {
                let url = `/api/orders?limit=25&t=${Date.now()}`;
                if (qd.search) url += `&search=${encodeURIComponent(qd.search)}`;
                if (qd.status && qd.status !== 'ALL') url += `&status=${encodeURIComponent(qd.status)}`;
                const res = await fetch(url, { headers: { 'Authorization': 'Bearer ' + (localStorage.getItem('sungo_token') || '') } });
                const json = await res.json();
                if (token !== this._sysOrderSeq) return; // đã có yêu cầu mới hơn
                qd.sysOrders = Array.isArray(json) ? json : (json.data || json.orders || []);
                this.renderDocsList();
            } catch (err) {
                if (container) container.innerHTML = `<div class="py-8 text-center text-red-500 text-xs font-bold"><i class="fas fa-exclamation-triangle mr-1"></i> Không thể nạp danh sách đơn hàng: ${this.esc(err.message)}</div>`;
            }
        },

        orderPickerList() {
            const qd = this.state.quickDocs || {};
            const data = qd.data || {};
            let list;
            if (qd.scope === 'system') {
                list = qd.sysOrders || [];
            } else {
                list = (data.orders || []).filter(o => this.orderMatchesStatus(o, qd.status));
                if (qd.search) list = list.filter(o => JSON.stringify(o).toLowerCase().includes(qd.search));
            }
            return list;
        },

        renderOrderPicker(container) {
            const list = this.orderPickerList();
            if (!list.length) {
                container.innerHTML = `
                    <div class="py-12 text-center text-slate-400">
                        <div class="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 mx-auto mb-2 text-xl"><i class="fas fa-box-open"></i></div>
                        <p class="text-xs font-bold text-slate-600">Không tìm thấy đơn hàng nào</p>
                        <p class="text-[11px] text-slate-400 mt-0.5">Thử từ khóa khác, chọn trạng thái <b>Tất cả</b> hoặc tích <b>"Tất cả đơn hệ thống"</b> ở góc trên.</p>
                    </div>`;
                return;
            }
            const K = this.SLIP_KINDS;
            container.innerHTML = list.map(o => {
                const id = Number(o.id);
                const info = this.orderStatusInfo(o.status);
                const phone = o.customer_phone || o.recipient_phone || '';
                const slipBtn = k => `<button type="button" onclick="window.ZaloCRM.sendSlipImage(${id}, '${k}', this)" class="px-2 py-1.5 rounded-xl bg-slate-100 ${K[k].hover} text-slate-700 font-bold text-[11px] border border-transparent flex items-center gap-1 transition active:scale-95 cursor-pointer" title="Tạo ảnh ${K[k].short.toLowerCase()} (chuẩn Quản Lý Đơn Hàng) và gửi Zalo ngay"><i class="fas ${K[k].icon} ${K[k].color}"></i> ${K[k].label}</button>`;
                return `
                <div class="p-3 bg-white border border-slate-200 hover:border-amber-400 rounded-2xl shadow-xs transition hover:shadow-md">
                    <div class="flex items-start justify-between gap-2 mb-1.5">
                        <div class="min-w-0">
                            <div class="flex items-center gap-1.5 flex-wrap">
                                <span class="font-black text-xs sm:text-sm text-slate-900 font-mono tracking-wide">${this.esc(o.order_code || ('DH-' + o.id))}</span>
                                <span class="px-2 py-0.5 rounded-full text-[10px] font-black border uppercase tracking-wider ${info.cls}">${info.label}</span>
                            </div>
                            <div class="font-bold text-xs sm:text-sm text-slate-800 mt-0.5 truncate">${this.esc(o.customer_name || 'Khách Lẻ')}</div>
                        </div>
                        <div class="text-right shrink-0">
                            <div class="font-mono text-emerald-600 font-black text-xs sm:text-sm">${this.money(o.total_amount)}</div>
                            <div class="text-[10px] text-slate-400">${this.formatDate(o.created_at)}</div>
                        </div>
                    </div>
                    <div class="text-[11px] text-slate-500 mb-2.5 flex items-center gap-3 flex-wrap">
                        ${phone ? `<span><i class="fas fa-phone-alt text-slate-400 mr-1"></i>${this.esc(phone)}</span>` : ''}
                        ${o.salesperson_name ? `<span><i class="fas fa-user-tie text-slate-400 mr-1"></i>Sale: ${this.esc(o.salesperson_name)}</span>` : ''}
                    </div>
                    <div class="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-1.5">
                        <button type="button" onclick="window.ZaloCRM.sendSlipImage(${id}, 'card', this)" class="px-2.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-black text-[11px] sm:text-xs flex items-center gap-1.5 shadow-sm transition active:scale-95 cursor-pointer"><i class="fas fa-boxes-packing"></i> Gửi Thẻ Đơn Hàng</button>
                        ${slipBtn('delivery')}${slipBtn('label')}${slipBtn('sale')}
                        ${this.photoBtn(o)}
                        <button type="button" onclick="window.ZaloCRM.previewSlipImage(${id}, 'sale', this)" class="px-2 py-1.5 rounded-xl bg-white hover:bg-slate-100 text-slate-500 hover:text-slate-800 font-bold text-[11px] border border-slate-200 ml-auto transition cursor-pointer" title="Xem trước ảnh phiếu báo giá (chuẩn Quản Lý Đơn Hàng)"><i class="fas fa-eye"></i></button>
                    </div>
                </div>`;
            }).join('');
        },

        /** Số ảnh giao hàng kho đã tải lên (null = chưa biết, vì danh sách hệ thống không kèm trường này) */
        proofCount(o) {
            let p = o && o.delivery_proofs;
            if (p === undefined) return null;
            if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = []; } }
            return Array.isArray(p) ? p.filter(x => x && (typeof x === 'string' || x.url)).length : 0;
        },

        photoBtn(o) {
            const n = this.proofCount(o);
            if (n === 0) return '';
            const id = Number(o.id);
            return `<button type="button" onclick="window.ZaloCRM.sendDeliveryPhotos(${id}, this)" class="px-2 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-700 font-bold text-[11px] border border-sky-200 flex items-center gap-1 cursor-pointer" title="Gửi ảnh giao hàng kho đã chụp (đã nén nhẹ)"><i class="fas fa-camera"></i> Ảnh giao${n ? ` <span class="px-1 rounded bg-sky-600 text-white text-[10px]">${n}</span>` : ''}</button>`;
        },

        async sendDeliveryPhotos(orderId, btn) {
            const cust = this.state.currentCustomer, conv = this.state.currentConv;
            if (!cust || !conv) return this.toastAuto('Vui lòng chọn một hội thoại khách hàng trước.');
            const orig = btn ? btn.innerHTML : '';
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin text-[10px]"></i> Đang gửi...'; }
            try {
                const r = await this.api(`/customers/${cust.id}/send-delivery-photos`, { method: 'POST', body: { conversationId: conv.id, orderId } });
                this.showToast(`Đã gửi ${r.sent} ảnh giao hàng cho khách`, 'success');
            } catch (e) {
                this.toastAuto('Không gửi được ảnh giao hàng: ' + e.message);
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = orig; }
            }
        },

        findQuickDocOrder(orderId) {
            const qd = this.state.quickDocs || {};
            const all = [...((qd.data || {}).orders || []), ...(qd.sysOrders || [])];
            return all.find(o => Number(o.id) === Number(orderId));
        },

        /** Lấy chi tiết đơn trực tiếp từ Quản Lý Đơn Hàng (/api/orders/:id) để dựng đúng 100% phiếu chuẩn */
        async resolveOrderForSlip(orderId) {
            const base = this.findQuickDocOrder(orderId) || {};
            const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}?t=${Date.now()}`, { headers: { 'Authorization': 'Bearer ' + (localStorage.getItem('sungo_token') || '') } });
            const json = await res.json();
            if (!res.ok || !json.success || !json.data) throw new Error(json.error || 'Không tải được chi tiết đơn hàng');
            const d = json.data;
            return Object.assign({}, base, d, {
                customer_name: d.customer_name || d.customer_name_joined || base.customer_name,
                customer_phone: d.customer_phone || base.customer_phone,
                customer_address: d.customer_address || base.customer_address,
                salesperson_name: d.salesperson_name || base.salesperson_name
            });
        },

        async getStoreSettings() {
            let sys = {};
            try {
                const r = await fetch('/api/settings?t=' + Date.now(), { headers: { 'Authorization': 'Bearer ' + (localStorage.getItem('sungo_token') || '') } });
                const j = await r.json();
                sys = j.data || {};
            } catch (e) { /* dùng mặc định */ }
            this.state.storeSettings = sys;
            return sys;
        },

        async ensureHtml2Canvas() {
            if (window.html2canvas) return window.html2canvas;
            await new Promise((resolve, reject) => {
                const sc = document.createElement('script');
                sc.src = '/js/html2canvas.min.js';
                sc.onload = resolve;
                sc.onerror = () => reject(new Error('Không tải được thư viện tạo ảnh'));
                document.head.appendChild(sc);
            });
            return window.html2canvas;
        },

        /** Dựng HTML phiếu in dùng ĐÚNG 100% mẫu chuẩn của Quản Lý Đơn Hàng (order-history.html) */
        buildSlipHtml(kind, o, sys, opts = {}) {
            const e = v => this.esc(v);
            const fmt = v => new Intl.NumberFormat('vi-VN').format(Math.round(Number(v) || 0));
            const items = Array.isArray(o.items) ? o.items : [];
            const total = Number(o.total_amount) || 0;
            const paid = Number(o.paid_amount) || 0;
            const remaining = Math.max(0, total - paid);

            if (kind === 'card') {
                const storeName = sys.delivery_store_name || sys.store_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO';
                const storePhone = sys.delivery_store_phone || sys.store_phone || '';
                const info = this.orderStatusInfo(o.status);
                const top = items.slice(0, 5).map(it => `<div style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px dashed #e2e8f0;"><span>${Number(it.quantity) || 0}× ${e(it.product_name)}</span><b style="white-space:nowrap">${this.money(it.total != null ? it.total : (Number(it.price) || 0) * (Number(it.quantity) || 0))}</b></div>`).join('');
                const stColor = info.label === 'Đã xuất kho' ? '#047857' : (info.label === 'Chờ xuất kho' ? '#1d4ed8' : (info.label === 'Đã hủy' ? '#b91c1c' : '#92400e'));
                return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
                    * { box-sizing: border-box; }
                    body { margin:0; background:#fff; font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif; color:#0f172a; }
                    #slip-sheet { width:640px; background:#fff; padding:20px; }
                </style></head><body><div id="slip-sheet" class="desktop-document-sheet">
                    <div style="border-radius:20px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 2px 10px rgba(0,0,0,.06);">
                        <div style="background:linear-gradient(90deg,#f59e0b,#ea580c);color:#fff;padding:16px 20px;">
                            <div style="font-size:12px;font-weight:700;opacity:.9;letter-spacing:.08em;">${e(storeName)}</div>
                            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;">
                                <div style="font-size:24px;font-weight:900;letter-spacing:.02em;">📦 ${e(o.order_code)}</div>
                                <div style="background:#fff;color:${stColor};font-size:12px;font-weight:900;padding:5px 12px;border-radius:999px;text-transform:uppercase;">${info.label}</div>
                            </div>
                        </div>
                        <div style="padding:16px 20px;font-size:14px;line-height:1.6;">
                            <div style="font-size:18px;font-weight:800;">${e(o.customer_name || 'Khách lẻ')}</div>
                            <div style="color:#475569;font-size:13px;">
                                ${(o.customer_phone || o.recipient_phone) ? '☎ ' + e(o.customer_phone || o.recipient_phone) + ' &nbsp;·&nbsp; ' : ''}${o.salesperson_name ? '👤 Sale: ' + e(o.salesperson_name) + ' &nbsp;·&nbsp; ' : ''}📅 ${this.formatDate(o.created_at)}
                            </div>
                            <div style="margin-top:12px;font-size:13px;">${top}${items.length > 5 ? `<div style="padding-top:6px;color:#64748b;font-style:italic;">… và ${items.length - 5} mặt hàng khác</div>` : ''}</div>
                            <div style="margin-top:14px;background:#f8fafc;border-radius:14px;padding:12px 14px;font-size:14px;line-height:2;">
                                <div style="display:flex;justify-content:space-between;"><span>Tổng giá trị</span><b>${this.money(total)}</b></div>
                                <div style="display:flex;justify-content:space-between;"><span>Đã thanh toán</span><b style="color:#15803d;">${this.money(paid)}</b></div>
                                <div style="display:flex;justify-content:space-between;border-top:1px solid #e2e8f0;font-size:16px;"><span style="font-weight:800;">Còn lại</span><b style="color:#b45309;font-size:18px;">${this.money(remaining)}</b></div>
                            </div>
                            ${storePhone ? `<div style="text-align:center;margin-top:12px;font-size:12px;color:#64748b;">Hotline hỗ trợ: <b>${e(storePhone)}</b></div>` : ''}
                        </div>
                    </div>
                </div></body></html>`;
            }

            // 1. PHIẾU BÁO GIÁ (Lấy nguyên bản từ printQuotation trong Quản Lý Đơn Hàng)
            if (kind === 'sale') {
                let subtotalVal = 0;
                items.forEach(i => {
                    const q = parseFloat(i.quantity) || 1;
                    const p = parseFloat(i.price) || 0;
                    subtotalVal += q * p;
                });

                const discVal = (parseFloat(o.discount_amount) || 0) + (parseFloat(o.points_discount) || 0);
                const isCustomerPay = (o.fee_payer === 'CUSTOMER');
                const shipFee = parseFloat(o.shipping_fee) || 0;
                const stnFee = parseFloat(o.station_fee) || 0;
                const packFee = parseFloat(o.packaging_fee) || 0;
                const handFee = parseFloat(o.handling_fee) || 0;
                const othFee = parseFloat(o.other_fee) || 0;
                const othNote = (o.other_fee_note || '').trim();

                const feeItems = [
                    { label: 'Phí vận chuyển / Cước xe:', amount: shipFee },
                    { label: 'Phí gửi ra chành xe:', amount: stnFee },
                    { label: 'Phí đóng gói (Pallet/Kiện):', amount: packFee },
                    { label: 'Phí bốc xếp / Nâng hạ:', amount: handFee },
                    { label: othNote ? `Chi phí khác (${e(othNote)}):` : 'Chi phí phát sinh khác:', amount: othFee }
                ];

                const activeFees = feeItems.filter(f => f.amount > 0);
                let totalActiveFees = 0;
                activeFees.forEach(f => totalActiveFees += f.amount);

                let feeRowsHtml = '';
                if (activeFees.length > 0) {
                    if (isCustomerPay) {
                        activeFees.forEach(f => {
                            feeRowsHtml += `<tr><td style="color:#0f172a; padding:3.5px 0;">${f.label}</td><td style="color:#0f172a; font-weight:bold; text-align:right;">+${fmt(f.amount)} đ</td></tr>`;
                        });
                    } else {
                        activeFees.forEach(f => {
                            feeRowsHtml += `<tr><td style="color:#64748b; padding:3.5px 0;">${f.label}</td><td style="text-align:right;"><del style="color:#94a3b8; font-size:11px; margin-right:4px;">${fmt(f.amount)} đ</del> <strong style="color:#059669; font-size:12px;">Shop hỗ trợ (0 đ)</strong></td></tr>`;
                        });
                    }
                }

                const feeAddition = isCustomerPay ? totalActiveFees : 0;
                const currentTotal = parseFloat(o.total_amount) || Math.max(0, subtotalVal - discVal + feeAddition);
                const currentPaid = parseFloat(o.paid_amount) || 0;
                const currentDebt = Math.max(0, currentTotal - currentPaid);

                const d = new Date();
                const dateString = 'Ngày ' + d.getDate().toString().padStart(2, '0') + ' tháng ' + (d.getMonth() + 1).toString().padStart(2, '0') + ' năm ' + d.getFullYear();

                const storeName = sys.quote_store_name || sys.store_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO';
                const storeTax = sys.quote_store_tax || sys.store_tax || '0315614349';
                const storePhone = sys.quote_store_phone || sys.store_phone || '0855.959.656';
                const storeAddr = sys.quote_store_address || sys.store_address || 'Tp. Hồ Chí Minh, Việt Nam';
                const storeLogo = sys.quote_store_logo || sys.store_logo || '';

                const quoteTitle = sys.quote_title || 'HÓA ĐƠN BÁN HÀNG KIÊM PHIẾU BẢO HÀNH';
                const primaryColor = sys.quote_primary_color || '#f59e0b';

                const bankBoxTitle = sys.quote_bank_title || 'Thanh toán tiền mặt hoặc chuyển khoản:';
                const bankName = sys.quote_bank_name || sys.bank_name || 'Techcombank';
                const bankCode = sys.quote_bank_code || 'TCB';
                const bankAcc = sys.quote_bank_account_number || sys.bank_account_number || '';
                const bankHolder = sys.quote_bank_account_holder || sys.bank_account_holder || storeName;
                const showQr = sys.quote_show_qr !== false;

                const finalCustomerName = (o.customer_name ? o.customer_name.trim() : 'Khach Le');
                const transferContent = 'TT ' + o.order_code;

                let qrImgHtml = '';
                if (!opts.noImages && showQr && bankAcc) {
                    const qrAmount = currentDebt > 0 ? currentDebt : currentTotal;
                    const qrUrl = `https://img.vietqr.io/image/${bankCode}-${bankAcc}-compact2.png?amount=${qrAmount}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(bankHolder)}`;
                    qrImgHtml = `
                    <div style="text-align:center; padding-left:15px; border-left:1px dashed #cbd5e1; margin-left:15px;" class="qr-block">
                        <img src="${qrUrl}" crossorigin="anonymous" style="width:110px; height:110px; object-fit:contain; border-radius:8px; border:1px solid #e2e8f0; background:#fff;" alt="Mã VietQR NAPAS247">
                        <span style="font-size:10px; font-weight:bold; color:#059669; display:block; margin-top:4px;">Quét VietQR NAPAS 24/7</span>
                    </div>`;
                }

                const quoteNotes = (o.quote_notes_snapshot && String(o.quote_notes_snapshot).trim())
                    ? String(o.quote_notes_snapshot).trim()
                    : (sys.quote_notes || 'Cảm ơn Quý khách đã tin tưởng và sử dụng sản phẩm của chúng tôi!');
                const leftSign = sys.quote_left_sign_title || 'KHÁCH HÀNG';
                const rightSign = sys.quote_right_sign_title || 'NGƯỜI BÁN';

                const logoHtml = (!opts.noImages && storeLogo)
                    ? `<img src="${e(storeLogo)}" crossorigin="anonymous" alt="Logo" style="max-height:65px; max-width:200px; object-fit:contain; margin-bottom:8px;">`
                    : `<h1 style="color:${primaryColor}; font-size:24px; margin:0; font-weight:900;">${e(storeName)}</h1>`;

                const getCleanUnit = (unit, name) => {
                    if (unit && isNaN(unit) && String(unit).trim().length > 0) return String(unit).trim();
                    if (name && /tấm|pin/i.test(name)) return 'Tấm';
                    return 'Bộ';
                };

                const tableHeader = '<tr><th style="width:35px; text-align:center;">STT</th><th style="text-align:left;">Sản Phẩm / Thiết Bị</th><th style="width:50px; text-align:center;">ĐVT</th><th style="width:45px; text-align:center;">SL</th><th style="width:130px; text-align:right;">Đơn Giá</th><th style="width:140px; text-align:right;">Thành Tiền</th></tr>';

                let totalGross = 0;
                const itemsRows = items.map((i, idx) => {
                    const q = parseFloat(i.quantity) || 1;
                    const pGross = parseFloat(i.price) || 0;
                    const lineGross = q * pGross;
                    totalGross += lineGross;

                    const isNoWar = (i.warranty_type === 'NO_WARRANTY');
                    const warBadge = isNoWar ? '<span style="display:inline-block; background:#fee2e2; color:#b91c1c; border:1px solid #f87171; border-radius:3px; padding:0 4px; font-size:10px; font-weight:800; margin-left:4px; vertical-align:middle;">[GIÁ SỈ KHÔNG BẢO HÀNH]</span>' : '';
                    const unitStr = getCleanUnit(i.unit, i.product_name);
                    const serialText = (i.serial_number && i.serial_number.trim()) ? `<br><small style="color:#64748b; font-family:monospace; font-size:11px;">Mã Serial: ${e(i.serial_number.trim())}</small>` : '';
                    const noteVal = i.note ? String(i.note).trim() : '';
                    const noteText = noteVal ? `<br><small style="color:#d97706; font-style:italic; font-size:11px;">Ghi chú: ${e(noteVal)}</small>` : '';

                    return `<tr>
                        <td style="text-align:center; padding:6px 6px;">${idx + 1}</td>
                        <td style="padding:6px 8px;"><strong>${e(i.product_name || 'Sản phẩm')}</strong>${warBadge}<br><small style="color:#64748b;">SKU: ${e(i.sku || 'N/A')}</small>${serialText}${noteText}</td>
                        <td style="text-align:center; padding:6px 6px;">${e(unitStr)}</td>
                        <td style="text-align:center; font-weight:bold; font-size:13px; padding:6px 6px;">${q}</td>
                        <td style="text-align:right; font-weight:600; padding:6px 8px;">${fmt(pGross)} đ</td>
                        <td style="text-align:right; font-weight:bold; padding:6px 8px;">${fmt(lineGross)} đ</td>
                    </tr>`;
                }).join('');

                const hasNoWar = items.some(i => i.warranty_type === 'NO_WARRANTY');
                const noWarClause = hasNoWar
                    ? `<div style="margin-top:6px; padding:5px 8px; background:#fff7ed; border-left:3.5px solid #ea580c; color:#9a3412; font-size:10.5px; line-height:1.4; text-align:left;"><strong>⚠️ Cam kết đơn hàng Giá Sỉ Không Bảo Hành:</strong> Các thiết bị có ký hiệu <strong>[GIÁ SỈ KHÔNG BẢO HÀNH]</strong> được áp dụng mức giá chiết khấu đặc biệt để Quý Đại lý / Khách hàng tự chịu toàn bộ trách nhiệm kỹ thuật và bảo hành với người sử dụng cuối. Hệ thống SUNGO đã lưu vết số Serial vào cơ sở dữ liệu và <strong>TỪ CHỐI BẢO HÀNH MIỄN PHÍ</strong>. SUNGO chỉ cung cấp linh kiện hoặc dịch vụ sửa chữa có tính phí nếu Quý khách có yêu cầu.</div>`
                    : '';
                const notesBlockHtml = (!quoteNotes && !noWarClause)
                    ? ''
                    : `<div class="notes-block"><strong>Điều khoản & Ghi chú:</strong><br>${quoteNotes ? quoteNotes.replace(/\n/g, '<br>') : ''}${noWarClause}</div>`;

                let currentUser = {};
                try { currentUser = JSON.parse(localStorage.getItem('sungo_user') || '{}'); } catch(err) {}
                const activeSalesSig = o.sales_signature || (currentUser && currentUser.signature_url);
                const activeSalesName = o.sales_signed_name || o.salesperson_name || (currentUser && (currentUser.name || currentUser.fullname)) || 'Đại diện bán hàng';
                const activeSalesDate = o.sales_signed_at ? (window.formatVietnamDateTime ? window.formatVietnamDateTime(o.sales_signed_at) : e(o.sales_signed_at || '')) : '';

                return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
                    * { box-sizing: border-box; }
                    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #0f172a; margin: 0; padding: 0; font-size: 13px; line-height: 1.5; background: #ffffff; }
                    .desktop-document-sheet { width: 820px !important; min-width: 820px !important; max-width: 820px !important; background: #ffffff; padding: 30px; margin: 0 auto; box-sizing: border-box; }
                    .header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 12px; border-bottom: 2px solid ${primaryColor}; padding-bottom: 8px; }
                    .company-info { text-align: right; font-size: 11.5px; line-height: 1.4; max-width: 58%; color: #334155; }
                    .company-info strong { color: #0f172a; font-size: 13.5px; text-transform: uppercase; }
                    .title-box { text-align: center; margin: 10px 0; }
                    .title-box h2 { margin: 0; font-size: 19px; text-transform: uppercase; letter-spacing: 0.8px; font-weight: 900; color: #0f172a; }
                    .customer-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 12px; margin-bottom: 12px; font-size: 12.5px; line-height: 1.45; }
                    table { width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 12px; }
                    th { background: #f1f5f9; color: #0f172a; border-top: 1.5px solid #cbd5e1; border-bottom: 1.5px solid #cbd5e1; padding: 6px 8px; font-size: 11.5px; text-transform: uppercase; font-weight: 800; }
                    td { border-bottom: 1px solid #e2e8f0; padding: 6px 8px; }
                    .summary-container { display: flex; justify-content: space-between; align-items: stretch; margin-top: 12px; gap: 12px; }
                    .payment-info { flex: 1; padding: 10px 12px; border: 1px dashed #cbd5e1; background: #f8fafc; border-radius: 8px; font-size: 12px; line-height: 1.45; display: flex; justify-content: space-between; align-items: center; }
                    .totals-table { width: 310px; border-collapse: collapse; font-size: 12.5px; }
                    .totals-table td { border: none !important; padding: 3.5px 0; }
                    .totals-table td:last-child { text-align: right; font-weight: bold; }
                    .grand-total { font-size: 15px; color: #dc2626; border-top: 2px solid #0f172a !important; padding-top: 6px !important; font-weight: 900; }
                    .notes-block { font-size: 11px; color: #475569; border-top: 1px dashed #cbd5e1; padding-top: 8px; margin-top: 10px; font-style: italic; }
                    .signatures { display: flex; justify-content: space-around; text-align: center; margin-top: 20px; font-weight: bold; font-size: 12.5px; }
                    .signatures small { font-size: 10.5px; font-weight: normal; color: #64748b; }
                </style></head><body>
                <div id="slip-sheet" class="desktop-document-sheet">
                    <div class="header">
                        <div class="logo-area">${logoHtml}</div>
                        <div class="company-info">
                            <strong>${e(storeName)}</strong><br>
                            MST: ${e(storeTax)}<br>
                            Địa chỉ: ${e(storeAddr)}<br>
                            SĐT: <strong>${e(storePhone)}</strong>
                        </div>
                    </div>

                    <div class="title-box">
                        <h2>${e(quoteTitle)}</h2>
                        <p style="margin:4px 0 0 0; color:#64748b; font-size:12px;">Mã Đơn: <strong>${e(o.order_code)}</strong> - ${dateString}</p>
                    </div>

                    <div class="customer-box">
                        <div style="display:flex; justify-content:space-between;">
                            <div><strong>Khách hàng:</strong> ${e(finalCustomerName)}</div>
                            <div><strong>SĐT:</strong> ${e(o.customer_phone || o.phone || '---')}</div>
                        </div>
                        <div style="margin-top:3px;"><strong>Địa chỉ:</strong> ${e(o.customer_address || o.address || '---')}</div>
                    </div>

                    <table>
                        <thead>${tableHeader}</thead>
                        <tbody>${itemsRows}</tbody>
                    </table>

                    <div class="summary-container">
                        <div class="payment-info">
                            <div>
                                <strong style="color:#0f172a; font-size:13px;">${e(bankBoxTitle)}</strong><br>
                                <span>Ngân hàng: <strong>${e(bankName)}</strong></span><br>
                                ${bankAcc ? `<span>Số TK: <strong style="color:#2563eb; font-family:monospace; font-size:14px;">${e(bankAcc)}</strong></span><br>` : ''}
                                <span>Chủ TK: <strong>${e(bankHolder)}</strong></span><br>
                                <span style="color:#dc2626; font-size:12px;">Nội dung: <em><strong>${e(transferContent)}</strong></em></span>
                            </div>
                            ${qrImgHtml}
                        </div>

                        <table class="totals-table">
                            <tr><td style="padding:4px 0;">Tổng tiền hàng:</td><td style="text-align:right;">${fmt(totalGross || currentTotal)} đ</td></tr>
                            ${discVal > 0 ? `<tr><td style="color:#dc2626; padding:4px 0;">Giảm giá / Chiết khấu:</td><td style="color:#dc2626; text-align:right;">-${fmt(discVal)} đ</td></tr>` : ''}
                            ${feeRowsHtml}
                            <tr><td style="padding:6px 0; border-top:1.5px solid #cbd5e1 !important;"><strong>Tổng thanh toán:</strong></td><td style="padding:6px 0; border-top:1.5px solid #cbd5e1 !important; text-align:right;"><strong>${fmt(currentTotal)} đ</strong></td></tr>
                            <tr><td style="padding:4px 0;">Đã thanh toán:</td><td style="text-align:right;">${fmt(currentPaid)} đ</td></tr>
                            <tr><td class="grand-total">CÒN PHẢI THU:</td><td class="grand-total">${fmt(currentDebt)} đ</td></tr>
                        </table>
                    </div>

                    ${notesBlockHtml}

                    <div class="signatures">
                        <div>
                            ${e(leftSign)}<br>
                            <small style="${o.customer_signature ? 'color:#059669; font-weight:bold;' : ''}">
                                ${o.customer_signature ? '(Đã ký điện tử)' : '(Ký và ghi rõ họ tên)'}
                            </small><br>
                            ${o.customer_signature
                                ? `<img src="${o.customer_signature}" style="max-height:60px; max-width:160px; object-fit:contain; margin:4px auto; display:block;"><strong style="font-size:12px; text-transform:uppercase;">${e(o.customer_signed_name || o.customer_name || '')}</strong><br><small style="color:#64748b; font-size:10px;">${window.formatVietnamDateTime ? window.formatVietnamDateTime(o.customer_signed_at) : e(o.customer_signed_at || '')}</small>`
                                : '<br><br><br><br>'
                            }
                        </div>
                        <div>
                            ${e(rightSign)}<br>
                            <small style="${activeSalesSig ? 'color:#2563eb; font-weight:bold;' : ''}">
                                ${activeSalesSig ? '(Đại diện SUNGO)' : '(Ký và ghi rõ họ tên)'}
                            </small><br>
                            ${activeSalesSig
                                ? `<img src="${activeSalesSig}" style="max-height:60px; max-width:160px; object-fit:contain; margin:4px auto; display:block;"><strong style="font-size:12px; text-transform:uppercase;">${e(activeSalesName)}</strong>${activeSalesDate ? `<br><small style="color:#64748b; font-size:10px;">${activeSalesDate}</small>` : ''}`
                                : '<br><br><br><br>'
                            }
                        </div>
                    </div>
                </div></body></html>`;
            }

            // 2. PHIẾU XUẤT KHO (Lấy nguyên bản từ printDeliveryNote trong Quản Lý Đơn Hàng)
            if (kind === 'delivery') {
                const carrierAddress = (o.carrier_address || '').trim();
                const showSerial = sys.delivery_show_serial !== false;
                const showUnit = sys.delivery_show_unit !== false;
                const showNoteCol = sys.delivery_show_note_col !== false;

                const itemsRows = items.map((i, index) => {
                    const qty = parseFloat(i.quantity) || 0;
                    const serial = (i.serial_number || '').trim();
                    const noteVal = i.note ? String(i.note).trim() : '';
                    const notePrintHtml = noteVal ? (`<br><small style="color:#d97706; font-style:italic;">Ghi chú: ${e(noteVal)}</small>`) : '';
                    const unitVal = (i.unit && isNaN(i.unit) ? i.unit : (i.product_name && /tấm|pin/i.test(i.product_name) ? 'Tấm' : 'Bộ'));

                    return '<tr>' +
                        '<td style="padding: 8px; border-bottom: 1px solid #ccc; text-align: center;">' + (index + 1) + '</td>' +
                        '<td style="padding: 8px; border-bottom: 1px solid #ccc;"><strong style="font-size: 13px;">' + e(i.product_name) + '</strong><br><small style="color:#555">SKU: ' + e(i.sku || '') + '</small>' + notePrintHtml + '</td>' +
                        (showSerial ? '<td style="padding: 8px; border-bottom: 1px solid #ccc; text-align: center; font-size: 12px; text-transform: uppercase;">' + e(serial) + '</td>' : '') +
                        '<td style="padding: 8px; border-bottom: 1px solid #ccc; text-align: center; font-size: 14px; font-weight: bold;">' + qty + '</td>' +
                        (showUnit ? '<td style="padding: 8px; border-bottom: 1px solid #ccc; text-align: center;">' + e(unitVal) + '</td>' : '') +
                        (showNoteCol ? '<td style="padding: 8px; border-bottom: 1px solid #ccc; font-size: 11px; color: #555;">' + e(noteVal || 'Mới 100%') + '</td>' : '') +
                        '</tr>';
                }).join('');

                const d = new Date();
                const dateString = 'Ngày ' + d.getDate() + ' tháng ' + (d.getMonth() + 1) + ' năm ' + d.getFullYear();

                const title = sys.delivery_title || 'PHIẾU XUẤT KHO KIÊM BIÊN BẢN GIAO HÀNG';
                const storeName = sys.delivery_store_name || sys.store_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO';
                const storePhone = sys.delivery_store_phone || sys.store_phone || '';
                const storeAddress = sys.delivery_store_address || sys.store_address || '';
                const notes = sys.delivery_notes || '';

                let currentUser = {};
                try { currentUser = JSON.parse(localStorage.getItem('sungo_user') || '{}'); } catch(err) {}
                const signDeliverer = sys.delivery_sign_deliverer || 'BÊN GIAO / NGƯỜI GIAO HÀNG';
                const signReceiver = sys.delivery_sign_receiver || 'BÊN NHẬN / NGƯỜI NHẬN HÀNG';
                const activeWhSig = o.warehouse_signature || (currentUser && currentUser.signature_url);
                const activeWhName = o.warehouse_signed_name || (currentUser && (currentUser.name || currentUser.fullname)) || 'Thủ Kho Xuất';
                const activeWhDate = o.warehouse_signed_at ? (window.formatVietnamDateTime ? window.formatVietnamDateTime(o.warehouse_signed_at) : e(o.warehouse_signed_at || '')) : '';

                const logoHtml = (!opts.noImages && sys.store_logo) ? '<img src="' + e(sys.store_logo) + '" crossorigin="anonymous" style="max-height:50px; display:inline-block;"/>' : '';

                return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' +
                    '* { box-sizing: border-box; }' +
                    'body { font-family: "Times New Roman", serif; margin: 0; padding: 0; color: #000; background: #fff; }' +
                    '.desktop-document-sheet { width: 820px !important; min-width: 820px !important; max-width: 820px !important; background: #fff; padding: 30px; margin: 0 auto; }' +
                    '.header { text-align: center; margin-bottom: 20px; }' +
                    'h1 { margin: 0; font-size: 20px; text-transform: uppercase; }' +
                    '.info-box { border: 1px solid #000; padding: 12px; margin-bottom: 15px; line-height: 1.5; border-radius: 6px; font-size: 13px; }' +
                    'table { width: 100%; border-collapse: collapse; margin-bottom: 25px; border: 1px solid #000; font-size: 13px; }' +
                    'th { background: #f1f5f9; border-bottom: 2px solid #000; padding: 8px; font-size: 13px; text-align: center; }' +
                    '.footer { display: flex; justify-content: space-around; text-align: center; margin-top: 30px; font-size: 13px; gap: 20px; }' +
                    '</style></head><body>' +
                    '<div id="slip-sheet" class="desktop-document-sheet">' +
                    '<div style="text-align:center; margin-bottom:8px;">' + logoHtml + '</div>' +
                    '<div class="header"><h1>' + e(title) + '</h1>' +
                    '<p style="font-size: 12px; margin: 3px 0 0 0; color: #334155;">Đơn vị: <strong>' + e(storeName) + '</strong>' + (storePhone ? ' • Hotline: <strong>' + e(storePhone) + '</strong>' : '') + (storeAddress ? '<br>Địa chỉ: ' + e(storeAddress) : '') + '</p>' +
                    '<p style="font-size: 13px; margin: 5px 0 0 0;">Mã Đơn: <strong>' + e(o.order_code) + '</strong> | ' + dateString + '</p></div>' +
                    '<div class="info-box">' +
                    '<strong>Khách hàng:</strong> ' + e(o.customer_name || 'Khách Lẻ') + '<br>' +
                    '<strong>Số điện thoại:</strong> ' + e(o.customer_phone || o.phone || '') + '<br>' +
                    '<strong>Địa chỉ:</strong> ' + e(o.customer_address || o.address || '') + '<br>' +
                    '<strong>Vận chuyển:</strong> ' + e(o.delivery_company || 'Tự vận chuyển') + (carrierAddress ? ' (Đ/C Chành: ' + e(carrierAddress) + ')' : '') + ' - TX: ' + e(o.driver_name || '___') + ' - BS: ' + e(o.license_plate || '___') + '<br>' +
                    '<strong>Ghi chú đơn:</strong> ' + e(o.notes || 'Không có') +
                    '</div>' +
                    '<table><thead><tr>' +
                    '<th width="6%">STT</th>' +
                    '<th width="38%" style="text-align: left;">Tên Thiết Bị / Sản Phẩm</th>' +
                    (showSerial ? '<th width="20%">Mã Serial / IMEI</th>' : '') +
                    '<th width="10%">Số Lượng</th>' +
                    (showUnit ? '<th width="10%">ĐVT</th>' : '') +
                    (showNoteCol ? '<th width="16%">Ghi chú / Tình trạng</th>' : '') +
                    '</tr></thead>' +
                    '<tbody>' + itemsRows + '</tbody></table>' +
                    (notes ? '<div style="font-size:11px;color:#475569;margin-bottom:20px;font-style:italic;border-top:1px dashed #cbd5e1;padding-top:6px;">* ' + notes.replace(/\n/g, '<br>* ') + '</div>' : '') +
                    '<div class="footer">' +
                    '<div style="flex:1; max-width:45%; text-align:center;">' +
                        '<strong>' + e(signDeliverer) + '</strong><br>' +
                        '<small style="' + (activeWhSig ? 'color:#2563eb; font-weight:bold;' : 'color:#64748b;') + '">' +
                            (activeWhSig ? '(Đã ký xác nhận xuất kho)' : '(Ký và ghi rõ họ tên)') +
                        '</small><br>' +
                        (activeWhSig 
                            ? `<img src="${activeWhSig}" style="max-height:65px; max-width:170px; object-fit:contain; margin:6px auto; display:block;"><strong style="font-size:12.5px; text-transform:uppercase;">${e(activeWhName)}</strong>` + (activeWhDate ? `<br><small style="color:#64748b; font-size:10px;">${activeWhDate}</small>` : '')
                            : '<br><br><br><br>'
                        ) +
                    '</div>' +
                    '<div style="flex:1; max-width:45%; text-align:center;">' +
                        '<strong>' + e(signReceiver) + '</strong><br>' +
                        '<small style="' + ((o.delivery_customer_signature || o.customer_signature) ? 'color:#059669; font-weight:bold;' : 'color:#64748b;') + '">' +
                            ((o.delivery_customer_signature || o.customer_signature) ? '(Đã ký nhận hàng)' : '(Ký và ghi rõ họ tên)') +
                        '</small><br>' +
                        ((o.delivery_customer_signature || o.customer_signature) 
                            ? `<img src="${o.delivery_customer_signature || o.customer_signature}" style="max-height:65px; max-width:170px; object-fit:contain; margin:6px auto; display:block;"><strong style="font-size:12.5px; text-transform:uppercase;">${e(o.delivery_customer_signed_name || o.customer_signed_name || o.customer_name || 'Khách Hàng')}</strong>` + ((o.delivery_customer_signed_at || o.customer_signed_at) ? `<br><small style="color:#64748b; font-size:10px;">${window.formatVietnamDateTime ? window.formatVietnamDateTime(o.delivery_customer_signed_at || o.customer_signed_at) : e(o.delivery_customer_signed_at || o.customer_signed_at || '')}</small>` : '')
                            : '<br><br><br><br>'
                        ) +
                    '</div>' +
                    '</div>' +
                    '</div></body></html>';
            }

            // 3. PHIẾU GỬI HÀNG CHÀNH XE (Lấy nguyên bản từ printShippingLabel trong Quản Lý Đơn Hàng)
            const deliveryName = (o.delivery_company || '........................................').trim();
            const carrierAddress = (o.carrier_address || '').trim();
            const deliveryPhone = (o.driver_name || '....................').trim();
            const shippingNote = (o.carrier_notes || o.notes || '').trim();

            const finalRecipient = (o.recipient_name || o.customer_name || 'Khách Lẻ').trim();
            const finalPhone = (o.recipient_phone || o.customer_phone || o.phone || '').trim();
            const finalAddress = (o.license_plate || o.customer_address || o.address || '').trim();

            const title = sys.shipping_title || 'PHIẾU GỬI HÀNG CHÀNH XE';
            const warning = shippingNote || sys.shipping_warning_text || '⚠️ HÀNG ĐIỆN TỬ - DỄ VỠ XIN NHẸ TAY • KHÔNG ĐÈ NẶNG';
            const storeName = sys.shipping_sender_name || sys.store_name || 'CÔNG TY ĐIỆN MẶT TRỜI SUNGO';
            const storePhone = sys.shipping_sender_phone || sys.store_phone || '0937.039.889';
            const storeAddress = sys.shipping_sender_address || sys.store_address || '';
            const carrierNote = sys.shipping_carrier_note ? '<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:6px;padding:6px 10px;font-size:12px;color:#92400e;margin-bottom:12px;"><b>Lưu ý:</b> ' + e(sys.shipping_carrier_note) + '</div>' : '';
            const footerText = sys.shipping_footer_text || 'Ký nhận của chành xe: ........................';

            return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' +
                '* { box-sizing: border-box; }' +
                'body { font-family: Arial, sans-serif; margin: 0; padding: 0; color: #000; background: #fff; }' +
                '.desktop-document-sheet { width: 500px !important; min-width: 500px !important; max-width: 500px !important; background: #fff; border: 2px dashed #000; border-radius: 10px; padding: 20px; margin: 0 auto; }' +
                'h1 { text-align: center; font-size: 24px; margin: 0 0 8px 0; text-transform: uppercase; font-weight: 900; }' +
                '.warning { text-align: center; font-weight: bold; font-size: 14px; margin-bottom: 16px; line-height: 1.4; text-transform: uppercase; color: #dc2626; }' +
                '.box { border: 2px solid #000; padding: 12px; margin-bottom: 14px; border-radius: 8px; font-size: 14px; line-height: 1.5; background: #fff; }' +
                '.highlight { font-size: 18px; font-weight: 900; text-transform: uppercase; }' +
                '</style></head><body>' +
                '<div id="slip-sheet" class="desktop-document-sheet">' +
                '<h1>' + e(title) + '</h1>' +
                '<div class="warning">' + e(warning) + '</div>' +
                '<div class="box" style="text-align:center; font-size: 20px; font-weight: 900; background: #f8fafc;">' +
                e(deliveryName) + ' ' + e(deliveryPhone) +
                (carrierAddress ? '<div style="font-size: 14px; font-weight: normal; margin-top: 6px; color: #1e293b;">📍 <b>Đ/C Chành:</b> ' + e(carrierAddress) + '</div>' : '') +
                '</div>' +
                '<div class="box">' +
                '<strong style="font-size: 12px; color: #475569;">Người gửi:</strong><br>' +
                '<span class="highlight">' + e(storeName) + '</span><br>' +
                '<strong>SĐT:</strong> ' + e(storePhone) +
                (storeAddress ? '<br><span>' + e(storeAddress) + '</span>' : '') +
                '</div>' +
                '<div class="box" style="background: #eff6ff;">' +
                '<strong style="font-size: 12px; color: #1e40af;">Người nhận:</strong><br>' +
                '<span class="highlight" style="color: #1e3a8a;">' + e(finalRecipient) + '</span><br>' +
                '<strong>Số điện thoại:</strong> ' + e(finalPhone) + '<br>' +
                '<strong>Địa chỉ:</strong> ' + e(finalAddress) +
                '</div>' +
                carrierNote +
                '<div style="margin-top: 15px; border-top: 1px dashed #ccc; padding-top: 8px; font-size: 11px; text-align: center;">' +
                'Mã đơn: ' + e(o.order_code) + ' - ' + e(footerText) +
                '</div>' +
                '</div></body></html>';
        },

        async renderSlipBlob(kind, order) {
            const sys = await this.getStoreSettings();
            const h2c = await this.ensureHtml2Canvas();
            const winW = kind === 'label' ? 540 : 860;

            const attempt = async noImages => {
                const iframe = document.createElement('iframe');
                iframe.style.cssText = `position:fixed;left:-10000px;top:0;width:${winW}px;height:1600px;border:0;opacity:0;pointer-events:none;`;
                document.body.appendChild(iframe);
                try {
                    const doc = iframe.contentWindow.document;
                    doc.open(); doc.write(this.buildSlipHtml(kind, order, sys, { noImages })); doc.close();
                    await Promise.all(Array.from(doc.images).map(im => im.complete ? null : new Promise(r => { im.onload = im.onerror = r; })));
                    if (doc.fonts && doc.fonts.ready) { try { await doc.fonts.ready; } catch (e) { /* ignore */ } }
                    await new Promise(r => setTimeout(r, 140));
                    const el = doc.querySelector('.desktop-document-sheet') || doc.getElementById('slip-sheet');
                    const canvas = await h2c(el, { scale: 2, useCORS: true, backgroundColor: '#ffffff', windowWidth: winW });
                    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.93));
                    if (!blob) throw new Error('Không tạo được ảnh');
                    return blob;
                } finally {
                    iframe.remove();
                }
            };
            try {
                return await attempt(false);
            } catch (err) {
                // Logo từ nguồn khác có thể làm "ô nhiễm" canvas → thử lại không kèm logo
                return await attempt(true);
            }
        },

        async sendSlipImage(orderId, kind, btn) {
            if (!this.state.currentConv) return this.toastAuto('Vui lòng chọn một hội thoại khách hàng trước.');
            const cfg = this.SLIP_KINDS[kind];
            const orig = btn ? btn.innerHTML : '';
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin text-[10px]"></i> Đang gửi...'; }
            try {
                const order = await this.resolveOrderForSlip(orderId);
                const blob = await this.renderSlipBlob(kind, order);
                const file = new File([blob], `${order.order_code}_${kind}.jpg`, { type: 'image/jpeg' });
                await this.uploadAndSendFile(file, `${cfg.short} #${order.order_code}`);
                this.showToast(`Đã gửi ảnh ${cfg.short.toLowerCase()} #${order.order_code} cho khách`, 'success');
            } catch (err) {
                this.toastAuto('Không thể gửi ảnh phiếu: ' + err.message);
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = orig; }
            }
        },

        async previewSlipImage(orderId, kind, btn) {
            const orig = btn ? btn.innerHTML : '';
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin text-[10px]"></i>'; }
            try {
                const order = await this.resolveOrderForSlip(orderId);
                const blob = await this.renderSlipBlob(kind, order);
                this.openImageLightbox(URL.createObjectURL(blob));
            } catch (err) {
                this.toastAuto('Không thể tạo ảnh phiếu: ' + err.message);
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = orig; }
            }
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
            this.state.quickDocs.status = 'ALL';
            this.state.quickDocs.sysOrders = [];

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
            this.syncDocsFilterUi();
            if (render) this.refreshOrderOrRender();
        },

        refreshOrderOrRender() {
            const t = this.state.quickDocs.tab;
            if ((t === 'orders' || t === 'deliveries') && this.state.quickDocs.scope === 'system') this.refreshOrderPicker();
            else this.renderDocsList();
        },

        toggleDocsScope(isAll) {
            this.state.quickDocs.scope = isAll ? 'system' : 'customer';
            this.refreshOrderOrRender();
        },

        filterDocsList(query) {
            this.state.quickDocs.search = (query || '').toLowerCase().trim();
            const t = this.state.quickDocs.tab;
            if ((t === 'orders' || t === 'deliveries') && this.state.quickDocs.scope === 'system') this.refreshOrderPicker(true);
            else this.renderDocsList();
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

            // Đơn hàng & Giao hàng: dùng bộ chọn đơn kèm phiếu in dạng ảnh
            if (tab === 'orders' || tab === 'deliveries') return this.renderOrderPicker(container);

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
                                    <div class="w-full pt-1">${this.slipChipsHtml(item, ['delivery', 'label', 'sale'])}</div>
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
                                    <div class="w-full pt-1">${this.slipChipsHtml(item, ['sale', 'delivery', 'label'])}</div>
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
            return; // Đã bỏ tính năng "Mẫu chat" khỏi giao diện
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
        /* KHO TÀI LIỆU HÃNG/DANH MỤC (BẢNG GIÁ, WIFI, HDSD) & SẢN PHẨM    */
        /* ============================================================== */
        openTechnicalDocsModal() {
            const modal = document.getElementById('zcrm-modal-tech-docs');
            if (!modal) return;
            modal.classList.remove('hidden');
            this.state.currentTechCategory = 'all';
            this.state.currentTechDocGroup = 'ALL';
            this.state.techMediaFolderFilter = 'ALL';
            this.state.crmStagedCatDocUrls = [];
            this.closeProductGalleryDrawer();
            this.toggleAddCategoryDocPanel(false);
            const q = document.getElementById('zcrm-tech-search');
            if (q) { q.value = ''; setTimeout(() => q.focus(), 80); }
            const only = document.getElementById('zcrm-tech-onlydocs');
            if (only) only.checked = true;
            this.updateDocGroupPillsUI();
            this.loadTechCategories();
            this.loadTechDocs('', 'all');
        },

        closeTechnicalDocsModal() {
            const modal = document.getElementById('zcrm-modal-tech-docs');
            if (modal) modal.classList.add('hidden');
            this.closeProductGalleryDrawer();
        },

        toggleAddCategoryDocPanel(force = null) {
            const panel = document.getElementById('zcrm-add-cat-doc-panel');
            if (!panel) return;
            const show = force !== null ? force : panel.classList.contains('hidden');
            if (show) {
                panel.classList.remove('hidden');
                const catInput = document.getElementById('zcrm-cd-category');
                if (catInput && this.state.currentTechCategory && this.state.currentTechCategory !== 'all') {
                    catInput.value = this.state.currentTechCategory;
                }
                const dl = document.getElementById('zcrm-cd-cat-datalist');
                if (dl) {
                    const cats = ['Tất cả / Dùng chung', ...(this.state.techCategories || []).map(c => c.category)];
                    dl.innerHTML = Array.from(new Set(cats)).map(c => `<option value="${this.esc(c)}"></option>`).join('');
                }
            } else {
                panel.classList.add('hidden');
            }
        },

        async uploadCategoryDocInCrm(input) {
            if (!input.files || !input.files.length) return;
            const formData = new FormData();
            Array.from(input.files).forEach(f => formData.append('files', f));
            formData.append('subfolder', 'category_docs');
            const txt = document.getElementById('zcrm-cd-upload-txt');
            const orig = txt ? txt.innerText : 'Tải File/Ảnh';
            if (txt) txt.innerText = 'Đang tải...';
            try {
                const resp = await fetch('/api/upload/multiple', { method: 'POST', body: formData });
                const data = await resp.json();
                if (data.success && Array.isArray(data.files)) {
                    this.state.crmStagedCatDocUrls = (this.state.crmStagedCatDocUrls || []).concat(data.files.map(f => f.url).filter(Boolean));
                    const urlInp = document.getElementById('zcrm-cd-url');
                    if (urlInp && this.state.crmStagedCatDocUrls[0]) urlInp.value = this.state.crmStagedCatDocUrls[0];
                    const titleInp = document.getElementById('zcrm-cd-title');
                    if (titleInp && !titleInp.value.trim() && input.files[0]) {
                        titleInp.value = input.files[0].name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ');
                    }
                    const info = document.getElementById('zcrm-cd-staged-info');
                    if (info) {
                        info.classList.remove('hidden');
                        info.innerText = `✅ Đã tải lên ${this.state.crmStagedCatDocUrls.length} tệp sẵn sàng lưu vào Kho Danh Mục!`;
                    }
                    this.showToast(`Đã tải lên ${data.files.length} tệp thành công`, 'success');
                } else {
                    window.ZaloCRM.toastAuto('Lỗi tải tệp: ' + (data.error || 'Thử lại'));
                }
            } catch (e) {
                window.ZaloCRM.toastAuto('Lỗi kết nối khi tải tệp: ' + e.message);
            } finally {
                if (txt) txt.innerText = orig;
                input.value = '';
            }
        },

        async saveCategoryDocInCrm() {
            const title = (document.getElementById('zcrm-cd-title')?.value || '').trim();
            const category = (document.getElementById('zcrm-cd-category')?.value || 'Tất cả / Dùng chung').trim();
            const extraRaw = (document.getElementById('zcrm-cd-extra-cats')?.value || '').trim();
            const extra_categories = extraRaw ? extraRaw.split(',').map(s => s.trim()).filter(Boolean) : [];
            const doc_group = document.getElementById('zcrm-cd-group')?.value || 'PRICE_LIST';
            const manualUrl = (document.getElementById('zcrm-cd-url')?.value || '').trim();

            let media_urls = [...(this.state.crmStagedCatDocUrls || [])];
            if (manualUrl && !media_urls.includes(manualUrl)) media_urls.unshift(manualUrl);

            if (!title) return window.ZaloCRM.toastAuto('Vui lòng nhập Tên tài liệu (VD: Bảng giá Biến tần bơm 2026)!');
            if (!media_urls.length) return window.ZaloCRM.toastAuto('Vui lòng tải file/ảnh lên hoặc dán link tài liệu!');

            try {
                await this.api('/products/category-docs', {
                    method: 'POST',
                    body: {
                        title,
                        category,
                        extra_categories,
                        doc_group,
                        file_url: media_urls[0],
                        media_urls,
                        is_pinned: true
                    }
                });
                this.showToast('Đã lưu tài liệu vào Kho Hãng/Danh Mục!', 'success');
                document.getElementById('zcrm-cd-title').value = '';
                document.getElementById('zcrm-cd-url').value = '';
                document.getElementById('zcrm-cd-extra-cats').value = '';
                const info = document.getElementById('zcrm-cd-staged-info');
                if (info) info.classList.add('hidden');
                this.state.crmStagedCatDocUrls = [];
                this.toggleAddCategoryDocPanel(false);
                this.state.techCategories = null;
                this.loadTechCategories();
                const search = (document.getElementById('zcrm-tech-search')?.value || '').trim();
                this.loadTechDocs(search, this.state.currentTechCategory || 'all');
            } catch (e) {
                window.ZaloCRM.toastAuto('Lỗi lưu tài liệu: ' + e.message);
            }
        },

        async deleteCategoryDocInCrm(docId) {
            if (!confirm('Xóa tài liệu dùng chung này khỏi kho?')) return;
            try {
                await this.api(`/products/category-docs/${docId}`, { method: 'DELETE' });
                this.showToast('Đã xóa tài liệu danh mục', 'success');
                const search = (document.getElementById('zcrm-tech-search')?.value || '').trim();
                this.loadTechDocs(search, this.state.currentTechCategory || 'all');
            } catch (e) {
                window.ZaloCRM.toastAuto('Lỗi xóa: ' + e.message);
            }
        },

        filterTechDocGroup(grp) {
            this.state.currentTechDocGroup = grp || 'ALL';
            this.updateDocGroupPillsUI();
            this.renderCategoryDocsSection();
            this.renderMediaVideosSection();
            this.renderTechDocsList();
        },

        updateDocGroupPillsUI() {
            const cur = this.state.currentTechDocGroup || 'ALL';
            document.querySelectorAll('#zcrm-tech-docgroup-bar .zcrm-docgrp-pill').forEach(btn => {
                const g = btn.getAttribute('data-grp');
                if (g === cur) {
                    btn.className = 'zcrm-docgrp-pill px-2.5 py-1 rounded-lg font-black bg-teal-600 text-white shadow-xs shrink-0 cursor-pointer';
                } else {
                    btn.className = 'zcrm-docgrp-pill px-2.5 py-1 rounded-lg font-bold bg-slate-100 text-slate-700 hover:bg-slate-200 shrink-0 cursor-pointer';
                }
            });
        },

        /** Danh mục lấy thật từ ERP (không còn cứng), ưu tiên danh mục có nhiều tài liệu */
        async loadTechCategories() {
            const box = document.getElementById('zcrm-tech-cats');
            if (!box) return;
            try {
                if (!this.state.techCategories) this.state.techCategories = await this.api('/products/technical-docs/categories');
                this.renderTechCategories();
            } catch (e) { console.warn('[Kho tài liệu] categories:', e.message); this.state.techCategories = []; this.renderTechCategories(); }
        },

        renderTechCategories() {
            const box = document.getElementById('zcrm-tech-cats');
            if (!box) return;
            const cur = this.state.currentTechCategory || 'all';
            const chip = (cat, label, extra = '') => {
                const on = cat === cur;
                return `<button type="button" data-cat="${this.esc(cat)}" onclick="window.ZaloCRM.filterTechDocsCategory(this.dataset.cat)" class="zcrm-tech-cat-btn px-2.5 py-1.5 rounded-xl shrink-0 whitespace-nowrap cursor-pointer ${on ? 'bg-teal-600 text-white font-bold shadow-2xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}">${this.esc(label)}${extra}</button>`;
            };
            box.innerHTML = chip('all', 'Tất cả') + (this.state.techCategories || []).map(c => chip(c.category, c.category, c.with_docs ? ` <span class="opacity-70 font-normal">${c.with_docs}</span>` : '')).join('');
        },

        async loadTechDocs(search = '', category = 'all', append = false) {
            const box = document.getElementById('zcrm-tech-docs-list');
            const seq = this._techSeq = (this._techSeq || 0) + 1;
            if (!append) {
                this.state.techOffset = 0;
                if (box) box.innerHTML = '<div class="py-12 text-center text-slate-400 text-xs"><i class="fas fa-spinner fa-spin mr-1"></i>Đang tải kho tài liệu hãng & sản phẩm...</div>';
            }
            try {
                const params = new URLSearchParams();
                if (search) params.append('search', search);
                if (category && category !== 'all') params.append('category', category);
                if (document.getElementById('zcrm-tech-onlydocs')?.checked) params.append('onlyDocs', '1');
                if (append) params.append('offset', String(this.state.techOffset || 0));

                const catParams = new URLSearchParams();
                if (search) catParams.append('search', search);
                if (category && category !== 'all') catParams.append('category', category);

                const mediaParams = new URLSearchParams();
                mediaParams.append('media_type', 'VIDEO');
                mediaParams.append('public_only', '1');
                mediaParams.append('limit', '60');
                if (search) mediaParams.append('q', search);

                const [res, catDocs, mediaRes] = await Promise.all([
                    this.api(`/products/technical-docs?${params.toString()}`),
                    !append ? this.api(`/products/category-docs?${catParams.toString()}`).catch(() => []) : Promise.resolve(this.state.techCategoryDocs || []),
                    !append ? fetch(`/api/media-library/list?${mediaParams.toString()}`).then(r => r.json()).catch(() => null) : Promise.resolve(null)
                ]);
                if (seq !== this._techSeq) return; // đã có yêu cầu mới hơn

                if (!append) {
                    this.state.techCategoryDocs = Array.isArray(catDocs) ? catDocs : [];
                    if (mediaRes && mediaRes.success) {
                        this.state.techMediaVideos = Array.isArray(mediaRes.items) ? mediaRes.items : [];
                        this.state.techMediaFolders = Array.isArray(mediaRes.folders) ? mediaRes.folders : [];
                    } else if (!this.state.techMediaVideos) {
                        this.state.techMediaVideos = [];
                    }
                }

                const items = res.items || [];
                const onlyEl = document.getElementById('zcrm-tech-onlydocs');
                if (!append && !items.length && onlyEl && onlyEl.checked) {
                    onlyEl.checked = false;
                    this.state.techAutoRelaxed = true;
                    return this.loadTechDocs(search, category, false);
                }
                this.state.techDocs = append ? (this.state.techDocs || []).concat(items) : items;
                this.state.techOffset = this.state.techDocs.length;
                this.state.techHasMore = !!res.hasMore;
                this.renderCategoryDocsSection();
                this.renderMediaVideosSection();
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
            this.renderTechCategories();
            const search = (document.getElementById('zcrm-tech-search')?.value || '').trim();
            this.loadTechDocs(search, cat);
        },

        loadMoreTechDocs() {
            const search = (document.getElementById('zcrm-tech-search')?.value || '').trim();
            this.loadTechDocs(search, this.state.currentTechCategory || 'all', true);
        },

        renderCategoryDocsSection() {
            const sec = document.getElementById('zcrm-cat-docs-section');
            if (!sec) return;
            const grp = this.state.currentTechDocGroup || 'ALL';
            if (grp === 'PRODUCTS_ONLY' || grp === 'MEDIA_VIDEOS') {
                sec.classList.add('hidden');
                sec.innerHTML = '';
                return;
            }
            let list = this.state.techCategoryDocs || [];
            if (grp !== 'ALL') {
                list = list.filter(d => d.doc_group === grp);
            }
            if (!list.length) {
                if (grp !== 'ALL') {
                    sec.classList.remove('hidden');
                    sec.innerHTML = `
                    <div class="p-4 rounded-2xl bg-amber-50/70 border border-dashed border-amber-300 text-center space-y-1.5">
                        <p class="text-xs font-bold text-amber-900">Chưa có tài liệu chung nào trong mục này cho danh mục đang chọn.</p>
                        <button type="button" onclick="window.ZaloCRM.toggleAddCategoryDocPanel(true)" class="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs cursor-pointer">+ Tải lên tài liệu ngay</button>
                    </div>`;
                } else {
                    sec.classList.add('hidden');
                    sec.innerHTML = '';
                }
                return;
            }

            const BADGE_STYLE = {
                PRICE_LIST:       { icon: '💰', label: 'Bảng giá', cls: 'bg-amber-100 text-amber-900 border-amber-300' },
                WIFI_APP:         { icon: '📶', label: 'Wifi & App', cls: 'bg-blue-100 text-blue-900 border-blue-300' },
                USER_MANUAL:      { icon: '📖', label: 'HDSD chung', cls: 'bg-emerald-100 text-emerald-900 border-emerald-300' },
                CATALOG_BROCHURE: { icon: '📘', label: 'Catalog hãng', cls: 'bg-purple-100 text-purple-900 border-purple-300' },
                WARRANTY_CERT:    { icon: '🛡️', label: 'Bảo hành', cls: 'bg-teal-100 text-teal-900 border-teal-300' },
                PROJECT_MEDIA:    { icon: '🏗️', label: 'Ảnh công trình', cls: 'bg-orange-100 text-orange-900 border-orange-300' }
            };

            sec.classList.remove('hidden');
            sec.innerHTML = `
                <div class="rounded-2xl bg-gradient-to-br from-amber-50/90 via-orange-50/50 to-amber-50/80 border border-amber-200/90 p-3 space-y-2 shadow-2xs">
                    <div class="flex items-center justify-between gap-2">
                        <div class="flex items-center gap-1.5">
                            <span class="text-sm">📚</span>
                            <h4 class="font-black text-xs text-amber-950 uppercase tracking-tight">Tài Liệu Chung Theo Hãng / Danh Mục (${list.length})</h4>
                        </div>
                        <button type="button" onclick="window.ZaloCRM.toggleAddCategoryDocPanel(true)" class="text-[11px] font-bold text-amber-800 hover:text-amber-950 underline cursor-pointer">+ Thêm bảng giá / Wifi</button>
                    </div>
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                        ${list.map(d => {
                            const b = BADGE_STYLE[d.doc_group] || BADGE_STYLE.PRICE_LIST;
                            const mediaCount = Array.isArray(d.media_list) ? d.media_list.length : 1;
                            const primaryUrl = d.file_url || (d.media_list && d.media_list[0]?.url) || '';
                            const isImg = /\.(jpg|jpeg|png|webp|gif|heic)$/i.test(primaryUrl.split('?')[0]);
                            return `
                            <div class="bg-white rounded-xl border border-amber-200/90 hover:border-amber-400 p-2.5 flex items-center justify-between gap-2.5 shadow-2xs transition">
                                <div class="min-w-0 flex-1">
                                    <div class="flex items-center gap-1 flex-wrap">
                                        <span class="px-1.5 py-0.2 rounded text-[10px] font-black border ${b.cls}">${b.icon} ${b.label}</span>
                                        <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-slate-800 text-amber-300">${this.esc(d.category)}</span>
                                        ${mediaCount > 1 ? `<span class="text-[10px] font-bold text-slate-500">(${mediaCount} tệp)</span>` : ''}
                                    </div>
                                    <p class="font-extrabold text-xs text-slate-900 truncate mt-1" title="${this.esc(d.title)}">${this.esc(d.title)}</p>
                                    ${d.description ? `<p class="text-[10px] text-slate-500 truncate">${this.esc(d.description)}</p>` : ''}
                                </div>
                                <div class="flex items-center gap-1 shrink-0">
                                    <button type="button" onclick="window.ZaloCRM.sendCategoryDoc(${Number(d.id)}, this)" class="px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white font-black text-[11px] flex items-center gap-1 shadow-xs transition active:scale-95 cursor-pointer" title="Gửi ngay cho khách qua Zalo">
                                        <i class="fas fa-paper-plane"></i> Gửi
                                    </button>
                                    ${primaryUrl ? `
                                    <button type="button" data-url="${this.esc(primaryUrl)}" data-name="${this.esc(d.title)}" onclick="${isImg ? `window.ZaloCRM.openImageLightbox('${this.esc(primaryUrl)}')` : `window.ZaloCRM.handleOpenPdf(this)`}" class="px-2 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] cursor-pointer" title="Xem trước">
                                        <i class="fas fa-eye"></i>
                                    </button>` : ''}
                                    <button type="button" onclick="window.ZaloCRM.deleteCategoryDocInCrm(${Number(d.id)})" class="px-1.5 py-1.5 rounded-xl text-slate-400 hover:text-red-600 text-[11px] cursor-pointer" title="Xóa">
                                        <i class="fas fa-trash-alt"></i>
                                    </button>
                                </div>
                            </div>`;
                        }).join('')}
                    </div>
                </div>
            `;
        },

        renderMediaVideosSection() {
            const sec = document.getElementById('zcrm-media-videos-section');
            if (!sec) return;
            const grp = this.state.currentTechDocGroup || 'ALL';
            if (grp !== 'ALL' && grp !== 'MEDIA_VIDEOS') {
                sec.classList.add('hidden');
                sec.innerHTML = '';
                return;
            }
            const allVideos = Array.isArray(this.state.techMediaVideos) ? this.state.techMediaVideos : [];
            const activeFolder = this.state.techMediaFolderFilter || 'ALL';
            const videos = (grp === 'MEDIA_VIDEOS' && activeFolder !== 'ALL')
                ? allVideos.filter(v => String(v.folder_id || '') === String(activeFolder) || String(v.category || '') === String(activeFolder))
                : allVideos;

            if (!allVideos.length) {
                if (grp === 'MEDIA_VIDEOS') {
                    sec.classList.remove('hidden');
                    sec.innerHTML = `
                    <div class="p-6 rounded-2xl bg-rose-50/70 border border-dashed border-rose-300 text-center space-y-2">
                        <p class="text-xs font-bold text-rose-900">Chưa có video nào khớp từ khóa trong Kho Media & Video.</p>
                        <button type="button" onclick="window.ZaloCRM.closeTechnicalDocsModal(); if (typeof loadModule === 'function') loadModule('media-library');" class="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs cursor-pointer">🎬 Mở Kho Media để tải video lên</button>
                    </div>`;
                } else {
                    sec.classList.add('hidden');
                    sec.innerHTML = '';
                }
                return;
            }

            const fmtDur = (secVal) => {
                const s = Math.max(0, Math.round(Number(secVal || 0)));
                if (!s) return '';
                const m = Math.floor(s / 60), r = s % 60;
                return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
            };
            const fmtSize = (b) => {
                const n = Number(b || 0);
                if (n <= 0) return '';
                return n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : (n / 1048576).toFixed(1) + ' MB';
            };
            const CAT_LBL = {
                CLIP_QUANG_CAO: '🎬 Clip QC',
                VIDEO_SAN_PHAM: '☀️ Video SP',
                CONG_TRINH: '🏗️ Công trình',
                TAI_LIEU_MKT: '🎨 MKT',
                KHAC: '📁 Khác'
            };

            const isExpanded = grp === 'MEDIA_VIDEOS';
            const shown = isExpanded ? videos : videos.slice(0, 4);
            const folders = Array.isArray(this.state.techMediaFolders) ? this.state.techMediaFolders : [];
            const folderChips = isExpanded && folders.length ? `
                <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                    <button type="button" onclick="window.ZaloCRM.filterTechMediaFolder('ALL')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 cursor-pointer ${activeFolder === 'ALL' ? 'bg-rose-600 text-white' : 'bg-white text-slate-600 border border-rose-200 hover:bg-rose-50'}">Tất cả (${allVideos.length})</button>
                    ${folders.filter(f => Number(f.file_count || 0) > 0).map(f => `
                        <button type="button" onclick="window.ZaloCRM.filterTechMediaFolder('${f.id}')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 cursor-pointer ${String(activeFolder) === String(f.id) ? 'bg-rose-600 text-white' : 'bg-white text-slate-700 border border-rose-200 hover:bg-rose-50'}">📁 ${this.esc(f.name)}</button>
                    `).join('')}
                </div>` : '';

            sec.classList.remove('hidden');
            sec.innerHTML = `
                <div class="rounded-2xl bg-gradient-to-br from-rose-50/90 via-pink-50/40 to-orange-50/70 border border-rose-200/90 p-3 space-y-2.5 shadow-2xs">
                    <div class="flex items-center justify-between gap-2">
                        <div class="flex items-center gap-1.5">
                            <span class="text-sm">🎬</span>
                            <h4 class="font-black text-xs text-rose-950 uppercase tracking-tight">Kho Video Gửi Nhanh Cho Khách (${videos.length})</h4>
                            <span class="hidden sm:inline-block px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-extrabold">Link xem mượt HD</span>
                        </div>
                        <div class="flex items-center gap-2">
                            ${!isExpanded && videos.length > 4 ? `<button type="button" onclick="window.ZaloCRM.filterTechDocGroup('MEDIA_VIDEOS')" class="text-[11px] font-extrabold text-rose-700 hover:text-rose-900 underline cursor-pointer">Xem tất cả ${videos.length} video →</button>` : ''}
                            <button type="button" onclick="window.ZaloCRM.closeTechnicalDocsModal(); if (typeof loadModule === 'function') loadModule('media-library');" class="text-[11px] font-bold text-slate-600 hover:text-rose-700 underline cursor-pointer">+ Quản lý kho</button>
                        </div>
                    </div>
                    ${folderChips}
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                        ${shown.map(v => {
                            const dur = fmtDur(v.duration_seconds);
                            const sz = fmtSize(v.file_size);
                            const isHls = Boolean(v.hls_url && v.transcode_status === 'READY');
                            const watchUrl = `${window.location.origin}/v/${v.id}`;
                            return `
                            <div class="bg-white rounded-xl border border-rose-200/80 hover:border-rose-400 p-2 flex items-center gap-2.5 shadow-2xs transition">
                                <a href="${this.esc(watchUrl)}" target="_blank" rel="noopener" class="relative w-20 h-14 rounded-lg bg-slate-900 overflow-hidden shrink-0 flex items-center justify-center group" title="Mở xem thử video">
                                    ${v.thumbnail_url ? `<img src="${this.esc(v.thumbnail_url)}" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition" alt="">` : '<i class="fas fa-film text-rose-300 text-lg"></i>'}
                                    <span class="absolute inset-0 bg-black/25 flex items-center justify-center"><i class="fas fa-play-circle text-white/90 text-lg drop-shadow"></i></span>
                                    ${dur ? `<span class="absolute bottom-0.5 right-0.5 px-1 py-0.2 rounded bg-black/75 text-white text-[9px] font-bold">${dur}</span>` : ''}
                                </a>
                                <div class="min-w-0 flex-1">
                                    <div class="flex items-center gap-1 flex-wrap">
                                        <span class="px-1.5 py-0.2 rounded text-[9px] font-black bg-rose-100 text-rose-800">${CAT_LBL[v.category] || '🎬 Video'}</span>
                                        ${isHls ? '<span class="px-1.5 py-0.2 rounded text-[9px] font-extrabold bg-emerald-100 text-emerald-800">⚡ HD mượt</span>' : ''}
                                        ${sz ? `<span class="text-[9px] font-semibold text-slate-400">${sz}</span>` : ''}
                                    </div>
                                    <p class="font-extrabold text-xs text-slate-900 truncate mt-0.5" title="${this.esc(v.title)}">${this.esc(v.title)}</p>
                                    <p class="text-[10px] text-slate-500 truncate">${v.product_sku ? `SKU: ${this.esc(v.product_sku)} • ` : ''}${this.esc(v.folder_name || v.original_name || '')}</p>
                                </div>
                                <div class="flex flex-col gap-1 shrink-0">
                                    <button type="button" onclick="window.ZaloCRM.sendMediaVideoLink(${Number(v.id)}, this)" class="px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-rose-600 to-orange-500 hover:brightness-110 text-white font-black text-[11px] flex items-center justify-center gap-1 shadow-xs transition active:scale-95 cursor-pointer" title="Gửi ngay link xem video mượt cho khách qua Zalo">
                                        <i class="fas fa-paper-plane"></i> Gửi link
                                    </button>
                                    <div class="flex items-center justify-end gap-1">
                                        <button type="button" onclick="window.ZaloCRM.copyMediaVideoLink(${Number(v.id)})" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-bold cursor-pointer" title="Copy link xem video">
                                            <i class="fas fa-link"></i>
                                        </button>
                                        <a href="${this.esc(watchUrl)}" target="_blank" rel="noopener" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-bold" title="Xem trước">
                                            <i class="fas fa-eye"></i>
                                        </a>
                                    </div>
                                </div>
                            </div>`;
                        }).join('')}
                    </div>
                </div>
            `;
        },

        filterTechMediaFolder(folderKey) {
            this.state.techMediaFolderFilter = folderKey || 'ALL';
            this.renderMediaVideosSection();
        },

        copyMediaVideoLink(videoId) {
            const url = `${window.location.origin}/v/${Number(videoId)}`;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(url).then(() => {
                    this.showToast('Đã sao chép link xem video cho khách!', 'success');
                }).catch(() => prompt('Link xem video:', url));
            } else {
                prompt('Link xem video:', url);
            }
        },

        async sendMediaVideoLink(videoId, btn) {
            const conv = this.state.currentConv;
            if (!conv) return window.ZaloCRM.toastAuto('Vui lòng chọn một hội thoại khách hàng trước khi gửi link video!');
            const v = (this.state.techMediaVideos || []).find(x => Number(x.id) === Number(videoId));
            if (!v) return;
            const watchUrl = `${window.location.origin}/v/${Number(v.id)}`;
            const lines = [
                `🎬 Video: ${v.title || v.original_name || 'Video SUNGO'}`,
                v.product_sku ? `📦 Mã SP: ${v.product_sku}` : '',
                `👉 Bấm xem trực tiếp (mượt HD, không cần tải):`,
                watchUrl
            ].filter(Boolean);
            const content = lines.join('\n');

            const orig = btn ? btn.innerHTML : '';
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang gửi...'; }
            try {
                const sent = await this.api('/messages/send', {
                    method: 'POST',
                    body: { conversationId: conv.id, content }
                });
                const sm = sent && (sent.message || sent);
                if (sm && sm.id && sm.conversation_id === conv.id && !this.state.messages.some(m => m.id === sm.id)) {
                    this.state.messages.push(sm);
                    this.renderMessages(true);
                }
                this.showToast(`Đã gửi link video "${v.title}" cho khách qua Zalo!`, 'success');
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi gửi link video: ' + err.message);
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = orig; }
            }
        },

        renderTechDocsList() {
            const box = document.getElementById('zcrm-tech-docs-list');
            if (!box) return;
            const grp = this.state.currentTechDocGroup || 'ALL';
            // Nếu nhân viên đang lọc riêng Bảng giá chung, Kết nối Wifi, hoặc Kho Video thì chỉ hiện phần tương ứng ở trên cho gọn
            if (['MEDIA_VIDEOS', 'PRICE_LIST', 'WIFI_APP', 'USER_MANUAL', 'CATALOG_BROCHURE', 'PROJECT_MEDIA'].includes(grp)) {
                box.innerHTML = `<div class="text-center py-2"><button type="button" onclick="window.ZaloCRM.filterTechDocGroup('ALL')" class="text-xs font-bold text-teal-700 hover:underline cursor-pointer">↓ Hiển thị thêm danh sách từng Sản phẩm bên dưới</button></div>`;
                return;
            }

            if (!this.state.techDocs.length) {
                const only = document.getElementById('zcrm-tech-onlydocs')?.checked;
                box.innerHTML = `<div class="py-12 text-center text-slate-400 text-xs space-y-1">
                    <i class="fas fa-folder-open text-3xl text-slate-300"></i>
                    <p class="font-bold text-slate-600">Không tìm thấy sản phẩm phù hợp</p>
                    ${only ? '<p>Thử bỏ tích <b>"Chỉ SP có tài liệu"</b> để xem cả sản phẩm chưa cập nhật tài liệu.</p>' : ''}
                </div>`;
                return;
            }

            const docBtn = (p, type, filesKey, label, icon, color, fallbackUrl) => {
                const list = Array.isArray(p[filesKey]) && p[filesKey].length > 0
                    ? p[filesKey]
                    : (fallbackUrl ? [{ url: fallbackUrl }] : []);
                const fCount = list.length;
                if (fCount === 0) {
                    return `
                    <button type="button" onclick="window.ZaloCRM.openProductGalleryDrawer(${Number(p.id)}, '${filesKey}')" class="px-2 py-1 rounded-xl bg-slate-50 hover:bg-slate-100 text-slate-500 border border-dashed border-slate-300 text-[10px] font-semibold flex items-center gap-1 cursor-pointer" title="Tải bổ sung ${label} (hỗ trợ nhiều file) cho sản phẩm này">
                        <i class="fas fa-plus text-[9px]"></i> <span>${label}</span>
                    </button>`;
                }
                const firstUrl = list[0]?.url || list[0] || fallbackUrl || '';
                return `
                <div class="inline-flex items-center rounded-xl bg-${color}-50 border border-${color}-200 overflow-hidden shadow-2xs">
                    <button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${Number(p.id)}, '${type}', this)" class="px-2.5 py-1.5 text-[11px] font-bold text-${color}-800 hover:bg-${color}-100 transition flex items-center gap-1 cursor-pointer" title="Gửi ${fCount} file ${label} cho khách qua Zalo">
                        <i class="fas ${icon} text-${color}-600"></i> <span>${label}${fCount > 1 ? ` (${fCount})` : ''}</span>
                    </button>
                    <button type="button" data-url="${this.esc(firstUrl)}" data-name="${this.esc(label + ' - ' + p.product_name)}" onclick="window.ZaloCRM.handleOpenPdf(this)" class="px-1.5 py-1.5 border-l border-${color}-200 hover:bg-${color}-100 text-${color}-700 text-[11px] cursor-pointer" title="Xem nhanh file đầu tiên"><i class="fas fa-eye"></i></button>
                    <button type="button" onclick="window.ZaloCRM.openProductGalleryDrawer(${Number(p.id)}, '${filesKey}')" class="px-1.5 py-1.5 border-l border-${color}-200 hover:bg-${color}-100 text-${color}-700 text-[11px] cursor-pointer" title="Quản lý / Chọn gửi từng file hoặc tải thêm nhiều file ${label}"><i class="fas fa-folder-plus"></i></button>
                </div>`;
            };

            const galleryBtn = (p, type, emoji, label, count, colorCls) => count > 0 ? `
                <div class="inline-flex items-center rounded-xl ${colorCls} overflow-hidden shadow-2xs">
                    <button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${Number(p.id)}, '${type}', this)" class="px-2.5 py-1.5 text-[11px] font-bold hover:opacity-90 transition flex items-center gap-1 cursor-pointer" title="Gửi ngay trọn bộ ${count} ${label} qua Zalo">
                        <span>${emoji}</span> <span>${label} (${count})</span>
                    </button>
                    <button type="button" onclick="window.ZaloCRM.openProductGalleryDrawer(${Number(p.id)}, '${type}')" class="px-2 py-1.5 border-l border-current/15 hover:bg-black/5 text-[11px] cursor-pointer" title="Xem chọn từng ảnh hoặc tải thêm nhiều ảnh">
                        <i class="fas fa-images"></i>
                    </button>
                </div>` : `
                <button type="button" onclick="window.ZaloCRM.openProductGalleryDrawer(${Number(p.id)}, '${type}')" class="px-2 py-1 rounded-xl bg-slate-50 hover:bg-slate-100 text-slate-500 border border-dashed border-slate-300 text-[10px] font-semibold flex items-center gap-1 cursor-pointer" title="Tải bổ sung ${label} cho sản phẩm này">
                    <span>+${emoji}</span> <span>${label}</span>
                </button>`;

            box.innerHTML = this.state.techDocs.map(p => {
                const dsLen = Array.isArray(p.datasheet_files) ? p.datasheet_files.length : (p.doc_datasheet ? 1 : 0);
                const cocqLen = Array.isArray(p.cocq_files) ? p.cocq_files.length : (p.doc_cocq ? 1 : 0);
                const manLen = Array.isArray(p.manual_files) ? p.manual_files.length : (p.doc_manual ? 1 : 0);
                const catLen = Array.isArray(p.catalog_files) ? p.catalog_files.length : (p.doc_catalog ? 1 : 0);
                const count = dsLen + cocqLen + manLen + catLen;
                const descLen = Array.isArray(p.desc_images) ? p.desc_images.length : 0;
                const guideLen = Array.isArray(p.guide_images) ? p.guide_images.length : 0;
                const projLen = Array.isArray(p.project_images) ? p.project_images.length : 0;
                const totalMedia = count + descLen + guideLen + projLen;

                return `
                <div class="p-3 rounded-2xl border border-slate-200 bg-white hover:border-teal-400 hover:shadow-md transition">
                    <div class="flex items-start gap-3">
                        <button type="button" ${p.image_url ? `onclick="window.ZaloCRM.openImageLightbox('${this.esc(p.image_url)}')"` : 'disabled'} class="w-14 h-14 rounded-xl bg-slate-100 border border-slate-200 shrink-0 overflow-hidden flex items-center justify-center cursor-zoom-in">
                            ${p.image_url ? `<img src="${this.esc(p.image_url)}" loading="lazy" class="w-full h-full object-cover" alt="" onerror="this.style.display='none'">` : '<i class="fas fa-solar-panel text-slate-400 text-xl"></i>'}
                        </button>
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-1.5 flex-wrap">
                                <span class="px-2 py-0.5 rounded text-[10px] font-bold font-mono bg-teal-50 text-teal-700 border border-teal-200/60">${this.esc(p.sku || 'N/A')}</span>
                                ${p.category ? `<span class="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600">${this.esc(p.category)}</span>` : ''}
                                <span class="text-[10px] ${totalMedia ? 'text-emerald-600' : 'text-slate-400'} font-bold">${totalMedia ? `${count} file hồ sơ • ${descLen + guideLen + projLen} ảnh thực tế` : 'Chưa có tài liệu'}</span>
                            </div>
                            <h4 class="font-bold text-xs sm:text-sm text-slate-800 leading-snug mt-1">${this.esc(p.product_name)}</h4>
                        </div>
                    </div>
                    <div class="flex items-center gap-1.5 flex-wrap pt-2.5 mt-2.5 border-t border-slate-100">
                        ${count >= 2 ? `<button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${Number(p.id)}, 'bundle', this)" class="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-black text-[11px] flex items-center gap-1.5 shadow-sm transition active:scale-95 cursor-pointer"><i class="fas fa-paper-plane"></i> Gửi trọn bộ (${count})</button>` : ''}
                        ${docBtn(p, 'datasheet', 'datasheet_files', 'Datasheet', 'fa-file-pdf', 'emerald', p.doc_datasheet)}
                        ${docBtn(p, 'cocq', 'cocq_files', 'CO/CQ', 'fa-certificate', 'blue', p.doc_cocq)}
                        ${docBtn(p, 'manual', 'manual_files', 'HDSD', 'fa-book-open', 'purple', p.doc_manual)}
                        ${docBtn(p, 'catalog', 'catalog_files', 'Catalog', 'fa-book', 'amber', p.doc_catalog)}
                        ${p.has_image ? `<button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${Number(p.id)}, 'image', this)" class="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-teal-50 text-slate-700 border border-slate-200 font-bold text-[11px] flex items-center gap-1 transition cursor-pointer"><i class="fas fa-image text-teal-600"></i> Ảnh đại diện</button>` : ''}
                        ${galleryBtn(p, 'desc_images', '📸', 'Ảnh mô tả', descLen, 'bg-sky-50 text-sky-900 border border-sky-200')}
                        ${galleryBtn(p, 'guide_images', '📐', 'Ảnh hướng dẫn', guideLen, 'bg-indigo-50 text-indigo-900 border border-indigo-200')}
                        ${galleryBtn(p, 'project_images', '🏗️', 'Ảnh công trình', projLen, 'bg-orange-50 text-orange-900 border border-orange-200')}
                    </div>
                </div>`;
            }).join('') + (this.state.techHasMore ? `<div class="py-2 text-center"><button type="button" onclick="window.ZaloCRM.loadMoreTechDocs()" class="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer">Xem thêm sản phẩm</button></div>` : '');
        },

        openProductGalleryDrawer(productId, galleryType) {
            const p = (this.state.techDocs || []).find(x => Number(x.id) === Number(productId));
            if (!p) return;
            const LABELS = {
                datasheet_files: '📄 Bản Thông Số Datasheet (Hỗ trợ nhiều file)',
                cocq_files: '📜 Chứng Chỉ CO / CQ (Hỗ trợ nhiều file)',
                manual_files: '🛠️ Hướng Dẫn Kỹ Thuật / Manual (Hỗ trợ nhiều file)',
                catalog_files: '📚 Tài Liệu Catalog (Hỗ trợ nhiều file)',
                desc_images: '📸 Hình ảnh Mô tả chi tiết sản phẩm',
                guide_images: '📐 Hình ảnh Hướng dẫn lắp đặt & Đấu nối',
                project_images: '🏗️ Hình ảnh Công trình thực tế đã lắp đặt'
            };
            const SEND_TYPE_MAP = {
                datasheet_files: 'datasheet',
                cocq_files: 'cocq',
                manual_files: 'manual',
                catalog_files: 'catalog',
                desc_images: 'desc_images',
                guide_images: 'guide_images',
                project_images: 'project_images'
            };
            this.state.activeGalleryDrawer = {
                productId: Number(productId),
                galleryType,
                sendType: SEND_TYPE_MAP[galleryType] || galleryType,
                selectedUrls: new Set((p[galleryType] || []).map(m => m.url || m).filter(Boolean))
            };
            const drawer = document.getElementById('zcrm-prod-gallery-drawer');
            if (!drawer) return;
            drawer.classList.remove('hidden');
            const titleEl = document.getElementById('zcrm-pgd-title');
            if (titleEl) titleEl.innerText = `${LABELS[galleryType] || 'Thư viện tài liệu & ảnh'} — ${p.product_name}`;
            this.renderProductGalleryDrawerGrid();
        },

        closeProductGalleryDrawer() {
            const drawer = document.getElementById('zcrm-prod-gallery-drawer');
            if (drawer) drawer.classList.add('hidden');
            this.state.activeGalleryDrawer = null;
        },

        renderProductGalleryDrawerGrid() {
            const st = this.state.activeGalleryDrawer;
            if (!st) return;
            const p = (this.state.techDocs || []).find(x => Number(x.id) === Number(st.productId));
            const grid = document.getElementById('zcrm-pgd-grid');
            const cnt = document.getElementById('zcrm-pgd-count');
            if (!grid || !p) return;
            const list = (p[st.galleryType] || []).map(m => typeof m === 'string' ? { url: m } : m).filter(m => m && m.url);
            if (cnt) cnt.innerText = `Đã chọn ${st.selectedUrls.size} / ${list.length} tệp`;
            if (!list.length) {
                grid.innerHTML = `<div class="col-span-full py-4 text-center text-slate-400 text-xs italic">Chưa có tệp/ảnh nào trong mục này. Bấm nút <b>"+ Tải thêm file/ảnh vào mục này"</b> góc phải để chọn nhiều file tải lên ngay!</div>`;
                return;
            }
            grid.innerHTML = list.map((item, idx) => {
                const checked = st.selectedUrls.has(item.url);
                const lower = String(item.url || '').toLowerCase().split('?')[0];
                const isImg = /\.(jpg|jpeg|png|webp|gif|bmp|svg)$/.test(lower);
                const rawName = decodeURIComponent(String(item.url || '').split('?')[0].split('/').pop() || `File #${idx + 1}`).replace(/^\d{10,14}-[a-z0-9]+[-_]/i, '');
                return `
                <div onclick="window.ZaloCRM.toggleSelectDrawerImage('${this.esc(item.url)}')" class="relative aspect-square rounded-xl overflow-hidden border-2 cursor-pointer transition ${checked ? 'border-teal-400 ring-2 ring-teal-400/50' : 'border-slate-700 opacity-60'} bg-slate-800">
                    ${isImg
                        ? `<img src="${this.esc(item.url)}" class="w-full h-full object-cover" alt="">`
                        : `<div class="w-full h-full flex flex-col items-center justify-center p-1.5 text-center bg-slate-800 text-slate-200">
                               <i class="fas ${lower.endsWith('.pdf') ? 'fa-file-pdf text-red-400' : 'fa-file-alt text-blue-400'} text-xl mb-1"></i>
                               <span class="text-[9px] font-bold leading-tight line-clamp-2 break-all">${this.esc(rawName)}</span>
                           </div>`
                    }
                    <div class="absolute top-1 left-1 w-5 h-5 rounded-md flex items-center justify-center text-[10px] font-black ${checked ? 'bg-teal-500 text-slate-950' : 'bg-slate-900/70 text-white'}">
                        ${checked ? '✓' : (idx + 1)}
                    </div>
                    <button type="button" onclick="event.stopPropagation(); ${isImg ? `window.ZaloCRM.openImageLightbox('${this.esc(item.url)}')` : `window.open('${this.esc(item.url)}', '_blank')`}" class="absolute bottom-1 right-1 w-5 h-5 rounded-md bg-slate-900/80 text-white text-[10px] flex items-center justify-center hover:bg-black" title="Mở xem tệp">
                        <i class="fas ${isImg ? 'fa-expand' : 'fa-external-link-alt'}"></i>
                    </button>
                </div>`;
            }).join('');
        },

        toggleSelectDrawerImage(url) {
            const st = this.state.activeGalleryDrawer;
            if (!st) return;
            if (st.selectedUrls.has(url)) st.selectedUrls.delete(url);
            else st.selectedUrls.add(url);
            this.renderProductGalleryDrawerGrid();
        },

        async uploadToProductGalleryInCrm(input) {
            const st = this.state.activeGalleryDrawer;
            if (!st || !input.files || !input.files.length) return;
            const formData = new FormData();
            Array.from(input.files).forEach(f => formData.append('files', f));
            const isDocType = ['datasheet_files', 'cocq_files', 'manual_files', 'catalog_files'].includes(st.galleryType);
            formData.append('subfolder', isDocType ? 'products_docs' : 'products_gallery');
            const txt = document.getElementById('zcrm-pgd-upload-txt');
            const orig = txt ? txt.innerText : '+ Tải thêm file/ảnh vào mục này';
            if (txt) txt.innerText = `Đang tải ${input.files.length} tệp...`;
            try {
                const upRes = await fetch('/api/upload/multiple', { method: 'POST', body: formData });
                const upData = await upRes.json();
                if (!upData.success || !Array.isArray(upData.files)) {
                    throw new Error(upData.error || 'Lỗi tải tệp');
                }
                const newUrls = upData.files.map(f => f.url).filter(Boolean);
                const bodyPayload = {};
                bodyPayload[`append_${st.galleryType}`] = newUrls;
                await this.api(`/products/${st.productId}/media-docs`, {
                    method: 'POST',
                    body: bodyPayload
                });
                const p = (this.state.techDocs || []).find(x => Number(x.id) === Number(st.productId));
                if (p) {
                    p[st.galleryType] = (p[st.galleryType] || []).concat(newUrls.map(u => ({ url: u })));
                    if (st.galleryType === 'datasheet_files') { p.has_datasheet = true; p.doc_datasheet = p.doc_datasheet || newUrls[0]; }
                    if (st.galleryType === 'cocq_files') { p.has_cocq = true; p.doc_cocq = p.doc_cocq || newUrls[0]; }
                    if (st.galleryType === 'manual_files') { p.has_manual = true; p.doc_manual = p.doc_manual || newUrls[0]; }
                    if (st.galleryType === 'catalog_files') { p.has_catalog = true; p.doc_catalog = p.doc_catalog || newUrls[0]; }
                    newUrls.forEach(u => st.selectedUrls.add(u));
                }
                this.renderProductGalleryDrawerGrid();
                this.renderTechDocsList();
                this.showToast(`Đã thêm ${newUrls.length} tệp/ảnh vào sản phẩm!`, 'success');
            } catch (e) {
                window.ZaloCRM.toastAuto('Lỗi tải tệp sản phẩm: ' + e.message);
            } finally {
                if (txt) txt.innerText = orig;
                input.value = '';
            }
        },

        async sendSelectedGalleryImages(btn) {
            const st = this.state.activeGalleryDrawer;
            if (!st) return;
            const urls = Array.from(st.selectedUrls);
            if (!urls.length) return window.ZaloCRM.toastAuto('Vui lòng tích chọn ít nhất 1 tệp/ảnh để gửi!');
            await this.sendTechnicalDoc(st.productId, st.sendType || st.galleryType, btn, urls);
        },

        async sendCategoryDoc(categoryDocId, btn) {
            const conv = this.state.currentConv;
            if (!conv) return window.ZaloCRM.toastAuto('Vui lòng chọn một hội thoại khách hàng trước khi gửi tài liệu!');
            const cust = this.state.currentCustomer || {};
            const orig = btn ? btn.innerHTML : '';
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang gửi...'; }
            try {
                await this.api(`/customers/${cust.id}/send-technical-doc`, {
                    method: 'POST',
                    body: { conversationId: conv.id, categoryDocId }
                });
                this.showToast('Đã gửi tài liệu danh mục/hãng cho khách qua Zalo!', 'success');
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi gửi tài liệu: ' + err.message);
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = orig; }
            }
        },

        async sendTechnicalDoc(productId, docType, btn, selectedUrls = null) {
            const conv = this.state.currentConv;
            if (!conv) return window.ZaloCRM.toastAuto('Vui lòng chọn một hội thoại khách hàng trước khi gửi tài liệu!');
            const cust = this.state.currentCustomer || {};
            const orig = btn ? btn.innerHTML : '';
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang gửi...'; }
            try {
                await this.api(`/customers/${cust.id}/send-technical-doc`, {
                    method: 'POST',
                    body: { conversationId: conv.id, productId, docType, selectedUrls }
                });
                // Giữ modal mở để gửi tiếp nhiều tài liệu cho khách
                this.showToast(docType === 'bundle' ? 'Đã gửi trọn bộ hồ sơ sản phẩm cho khách' : 'Đã gửi tài liệu / hình ảnh cho khách', 'success');
            } catch (err) {
                window.ZaloCRM.toastAuto('Lỗi gửi tài liệu: ' + err.message);
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = orig; }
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
        async openShareModal(messageId, defaultTab = 'zalo') {
            const m = this.state.messages.find(x => x.id === messageId);
            if (!m) return this.showToast('Không tìm thấy tin nhắn cần chia sẻ!', 'error');

            this.state.shareMsgId = messageId;
            this.state.shareTargetTab = defaultTab;
            this.state.shareSelectedConvIds = new Set();
            this.state.shareSearch = '';
            this.state.shareFilter = 'all';

            const modal = document.getElementById('zcrm-modal-share-workplace');
            const inpId = document.getElementById('zcrm-share-msg-id');
            const previewBox = document.getElementById('zcrm-share-preview-box');
            const noteEl = document.getElementById('zcrm-share-note');
            const zaloNoteEl = document.getElementById('zcrm-share-zalo-note');
            const searchInp = document.getElementById('zcrm-share-search-input');

            if (!modal) return;
            inpId.value = messageId;
            if (noteEl) noteEl.value = '';
            if (zaloNoteEl) zaloNoteEl.value = '';
            if (searchInp) searchInp.value = '';

            const cust = this.state.currentCustomer || {};
            let attachThumb = '';
            if (m.attachment_url) {
                if (/\.(jpg|jpeg|png|webp|gif)(\?.*)?$/i.test(m.attachment_url)) {
                    attachThumb = `<div class="mt-1 rounded-lg overflow-hidden max-w-[120px]"><img src="${this.esc(m.attachment_url)}" class="w-full h-auto"></div>`;
                } else {
                    attachThumb = `<div class="mt-1 text-[11px] font-bold text-blue-600 flex items-center gap-1"><i class="fas fa-paperclip"></i> ${this.esc(m.attachment_name || 'Tập tin đính kèm')}</div>`;
                }
            }

            previewBox.innerHTML = `
                <div class="font-bold text-slate-800 text-[11px] flex items-center gap-1">
                    <i class="fab fa-weixin text-blue-600"></i> ${this.esc(m.sender_name || cust.name || 'Khách')} · <span class="font-normal text-slate-400">${this.formatTime(m.created_at)}</span>
                </div>
                <div class="text-xs text-slate-600 bg-white p-2 rounded-xl border border-slate-200 mt-1 whitespace-pre-wrap">${this.esc(m.content || '[Tập tin đính kèm]')}</div>
                ${attachThumb}
            `;

            this.switchShareTab(defaultTab);
            modal.classList.remove('hidden');

            // Nạp song song cả kênh Workplace và danh sách nhóm/khách Zalo
            await Promise.all([
                this.loadWorkplaceChannels(),
                this.loadShareTargets()
            ]);
        },

        closeShareModal() {
            const modal = document.getElementById('zcrm-modal-share-workplace');
            if (modal) modal.classList.add('hidden');
            this.state.shareMsgId = null;
            this.state.shareSelectedConvIds.clear();
        },

        openShareToWorkplaceModal(messageId) {
            this.openShareModal(messageId, 'workplace');
        },

        closeShareToWorkplaceModal() {
            this.closeShareModal();
        },

        switchShareTab(tab) {
            this.state.shareTargetTab = tab;
            const btnZalo = document.getElementById('zcrm-share-tab-btn-zalo');
            const btnWp = document.getElementById('zcrm-share-tab-btn-wp');
            const panelZalo = document.getElementById('zcrm-share-panel-zalo');
            const panelWp = document.getElementById('zcrm-share-panel-workplace');
            const btnConfirmZalo = document.getElementById('zcrm-btn-confirm-forward-zalo');
            const btnConfirmWp = document.getElementById('zcrm-btn-confirm-share-wp');
            const countSpan = document.getElementById('zcrm-share-selected-count');

            if (tab === 'zalo') {
                btnZalo?.classList.add('bg-white', 'text-blue-600', 'shadow-xs');
                btnZalo?.classList.remove('text-slate-600');
                btnWp?.classList.remove('bg-white', 'text-blue-600', 'shadow-xs');
                btnWp?.classList.add('text-slate-600');

                panelZalo?.classList.remove('hidden');
                panelWp?.classList.add('hidden');
                btnConfirmZalo?.classList.remove('hidden');
                btnConfirmWp?.classList.add('hidden');
                if (countSpan) countSpan.style.visibility = 'visible';
            } else {
                btnWp?.classList.add('bg-white', 'text-blue-600', 'shadow-xs');
                btnWp?.classList.remove('text-slate-600');
                btnZalo?.classList.remove('bg-white', 'text-blue-600', 'shadow-xs');
                btnZalo?.classList.add('text-slate-600');

                panelWp?.classList.remove('hidden');
                panelZalo?.classList.add('hidden');
                btnConfirmWp?.classList.remove('hidden');
                btnConfirmZalo?.classList.add('hidden');
                if (countSpan) countSpan.style.visibility = 'hidden';
            }
        },

        async loadShareTargets() {
            try {
                const convs = await this.api('/conversations?filter=all');
                this.state.shareConversations = convs || [];
                this.renderShareTargetsList();
            } catch (e) {
                console.warn('Lỗi nạp danh sách chia sẻ Zalo:', e.message);
            }
        },

        filterShareTargets(filter) {
            this.state.shareFilter = filter;
            document.querySelectorAll('.zcrm-share-filter').forEach(btn => {
                if (btn.getAttribute('data-filter') === filter) {
                    btn.className = 'zcrm-share-filter px-2 py-0.5 rounded-lg bg-blue-100 text-blue-700 transition font-bold';
                } else {
                    btn.className = 'zcrm-share-filter px-2 py-0.5 rounded-lg text-slate-500 hover:bg-slate-100 transition';
                }
            });
            this.renderShareTargetsList();
        },

        searchShareTargets(q) {
            this.state.shareSearch = (q || '').trim().toLowerCase();
            this.renderShareTargetsList();
        },

        renderShareTargetsList() {
            const listEl = document.getElementById('zcrm-share-targets-list');
            if (!listEl) return;

            let items = this.state.shareConversations || [];
            const filter = this.state.shareFilter || 'all';
            const q = this.state.shareSearch || '';

            if (filter === 'groups') {
                items = items.filter(c => c.is_group);
            } else if (filter === 'direct') {
                items = items.filter(c => !c.is_group);
            }

            if (q) {
                items = items.filter(c => (c.customer_name || '').toLowerCase().includes(q) || (c.customer_phone || '').includes(q));
            }

            if (!items.length) {
                listEl.innerHTML = '<div class="p-6 text-center text-slate-400 text-xs">Không tìm thấy nhóm hoặc khách hàng Zalo nào phù hợp</div>';
                return;
            }

            listEl.innerHTML = items.slice(0, 100).map(c => {
                const isChecked = this.state.shareSelectedConvIds.has(c.conversation_id);
                return `
                    <div onclick="window.ZaloCRM.toggleShareTarget('${c.conversation_id}')" class="p-2 rounded-xl border ${isChecked ? 'border-blue-500 bg-blue-50/70' : 'border-slate-100 bg-white hover:bg-slate-50'} flex items-center justify-between transition cursor-pointer select-none">
                        <div class="flex items-center gap-2.5 min-w-0 flex-1 mr-2">
                            <div class="relative shrink-0">
                                <img src="${c.customer_avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(c.customer_name)}" loading="lazy" decoding="async" class="w-8 h-8 rounded-full object-cover border border-slate-200">
                                ${c.is_group ? '<span class="absolute -bottom-1 -right-1 bg-amber-500 text-white text-[8px] px-1 rounded-full"><i class="fas fa-users"></i></span>' : ''}
                            </div>
                            <div class="min-w-0 flex-1">
                                <div class="font-bold text-xs text-slate-800 truncate flex items-center gap-1.5">
                                    <span class="truncate">${this.esc(c.customer_name)}</span>
                                    ${c.is_group ? '<span class="px-1.5 py-0.2 rounded text-[9px] font-bold bg-amber-100 text-amber-800 shrink-0">Nhóm</span>' : ''}
                                </div>
                                <div class="text-[10px] text-slate-400 truncate">${c.is_group ? ('Thành viên: ' + (c.member_count || 'Nhiều người')) : (c.customer_phone || 'Khách hàng')}</div>
                            </div>
                        </div>
                        <input type="checkbox" ${isChecked ? 'checked' : ''} class="w-4 h-4 text-blue-600 rounded pointer-events-none">
                    </div>
                `;
            }).join('');

            this.updateShareSelectedCount();
        },

        toggleShareTarget(convId) {
            if (this.state.shareSelectedConvIds.has(convId)) {
                this.state.shareSelectedConvIds.delete(convId);
            } else {
                this.state.shareSelectedConvIds.add(convId);
            }
            this.renderShareTargetsList();
        },

        updateShareSelectedCount() {
            const valEl = document.getElementById('zcrm-share-count-val');
            if (valEl) valEl.innerText = this.state.shareSelectedConvIds.size;
        },

        async submitForwardToZalo() {
            const msgId = this.state.shareMsgId;
            const selectedIds = Array.from(this.state.shareSelectedConvIds);
            const note = (document.getElementById('zcrm-share-zalo-note')?.value || '').trim();

            if (!msgId) return this.showToast('Không xác định được tin nhắn cần chuyển tiếp', 'error');
            if (!selectedIds.length) return this.showToast('Vui lòng chọn ít nhất một nhóm Zalo hoặc khách hàng nhận tin!', 'warning');

            try {
                this.showToast(`Đang chuyển tiếp tin nhắn đến ${selectedIds.length} hội thoại...`, 'info');
                const res = await this.api(`/messages/${msgId}/forward-to-zalo`, {
                    method: 'POST',
                    body: {
                        targetConversationIds: selectedIds,
                        note
                    }
                });
                this.closeShareModal();
                this.showToast(`Đã chuyển tiếp thành công đến ${res.successCount || selectedIds.length} hội thoại Zalo!`, 'success');
                this.scheduleReloadConversations();
            } catch (e) {
                this.showToast('Lỗi chuyển tiếp tin nhắn: ' + e.message, 'error');
            }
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
                this.closeShareModal();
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

            // Thanh tìm kiếm + lọc "chỉ bài có tệp/ảnh" (tạo một lần)
            const msgBox = document.getElementById('zcrm-wp-inbound-messages');
            if (msgBox && !document.getElementById('zcrm-wp-inbound-tools')) {
                const tools = document.createElement('div');
                tools.id = 'zcrm-wp-inbound-tools';
                tools.className = 'flex items-center gap-2 px-1 pb-2 text-xs';
                tools.innerHTML = `
                    <input id="zcrm-wp-inbound-q" type="search" placeholder="Tìm theo nội dung, người đăng, tên tệp..." class="flex-1 min-w-0 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs focus:outline-none focus:border-indigo-400">
                    <label class="flex items-center gap-1 text-slate-600 font-semibold shrink-0 cursor-pointer"><input id="zcrm-wp-inbound-file" type="checkbox" class="accent-indigo-600"> Có tệp/ảnh</label>`;
                msgBox.parentNode.insertBefore(tools, msgBox);
                const reload = () => { clearTimeout(this._wpTimer); this._wpTimer = setTimeout(() => this.loadWorkplaceInboundMessages(this.state.wpInboundChannel || ''), 300); };
                tools.querySelector('#zcrm-wp-inbound-q').addEventListener('input', reload);
                tools.querySelector('#zcrm-wp-inbound-file').addEventListener('change', reload);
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
                this.state.wpInboundChannel = channelId;
                const qs = new URLSearchParams();
                if (channelId) qs.set('channelId', channelId);
                const q = (document.getElementById('zcrm-wp-inbound-q')?.value || '').trim();
                if (q) qs.set('q', q);
                if (document.getElementById('zcrm-wp-inbound-file')?.checked) qs.set('hasFile', '1');
                const items = await this.api('/workplace-messages' + (qs.toString() ? '?' + qs.toString() : ''));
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
                                    ${atts.filter(a => a && a.type !== 'order_card' && a.type !== 'print_slip').map(a => {
                                        const isImg = /^image\//i.test(a.type || '') || /\.(jpg|jpeg|png|webp|gif|bmp)(\?.*)?$/i.test(a.name || a.url || '');
                                        return isImg && /^(https?:)?\//i.test(a.url || '')
                                            ? `<img src="${this.esc(a.url)}" loading="lazy" class="h-16 w-16 object-cover rounded-lg border border-slate-200 shrink-0" alt="">`
                                            : `<div class="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-blue-50 text-blue-800 text-[11px] font-semibold border border-blue-200/60 shrink-0">
                                                <i class="fas fa-paperclip text-blue-600"></i> <span class="truncate max-w-[140px]">${this.esc(a.name || 'Tài liệu')}</span>
                                            </div>`;
                                    }).join('')}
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
        },

        /* ============================================================================
         * GỌI ĐIỆN THOẠI & VIDEO CALL KHÁCH HÀNG ZALO (WEBRTC LIVE + ZALO APP + TEL)
         * ============================================================================ */
        getIceServers() {
            return [
                { urls: 'stun:stun.l.google.com:19302' },
                { urls: 'stun:stun1.l.google.com:19302' },
                { urls: 'stun:stun2.l.google.com:19302' },
                { urls: 'stun:stun.cloudflare.com:3478' }
            ];
        },

        async openCallModal(mode = 'audio') {
            const conv = this.state.currentConv;
            if (!conv || !conv.id) {
                return this.showToast('Vui lòng chọn một khách hàng hoặc hội thoại trước khi gọi!', 'error');
            }

            // Nếu đang có cuộc gọi trực tuyến đang diễn ra thì mở lại màn hình gọi đó
            if (this.state.activeLiveCall) {
                this.maximizeLiveCall();
                return;
            }

            this.state.callModalMode = mode === 'video' ? 'video' : 'audio';
            const modal = document.getElementById('zcrm-modal-call-center');
            if (!modal) return;

            const cust = this.state.currentCustomer || {};
            const name = conv.customer_name || cust.name || 'Khách hàng';
            const avatar = conv.customer_avatar || cust.avatar || ('https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(name));

            const nameEl = document.getElementById('zcrm-call-cust-name');
            const avatarEl = document.getElementById('zcrm-call-cust-avatar');
            if (nameEl) nameEl.innerText = name;
            if (avatarEl) avatarEl.src = avatar;

            this.switchCallModalMode(this.state.callModalMode);
            modal.classList.remove('hidden');

            // Tải thông tin SĐT thực tế để quay số / mở Zalo
            const customerId = conv.customer_id || cust.id;
            if (customerId) {
                try {
                    const info = await this.api(`/customers/${customerId}/call-info`);
                    this.state.currentCallInfo = info;
                    const badge = document.getElementById('zcrm-call-phone-badge');
                    const input = document.getElementById('zcrm-call-phone-input');
                    if (info && info.dial_phone) {
                        if (badge) {
                            badge.innerText = info.dial_phone;
                            badge.className = 'font-mono font-bold text-xs text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-lg border border-emerald-200';
                        }
                        if (input) input.value = info.dial_phone;
                    } else {
                        if (badge) {
                            badge.innerText = info?.is_group ? 'Hội thoại Nhóm Zalo' : 'Chưa cập nhật SĐT';
                            badge.className = 'font-bold text-[11px] text-amber-700 bg-amber-50 px-2.5 py-0.5 rounded-lg border border-amber-200';
                        }
                        if (input) input.value = '';
                    }
                } catch (e) {
                    console.warn('call-info warning:', e.message);
                }
            }
        },

        closeCallModal() {
            document.getElementById('zcrm-modal-call-center')?.classList.add('hidden');
        },

        switchCallModalMode(mode) {
            this.state.callModalMode = mode === 'video' ? 'video' : 'audio';
            const isVideo = this.state.callModalMode === 'video';

            const header = document.getElementById('zcrm-call-modal-header');
            const badgeIcon = document.getElementById('zcrm-call-header-badge-icon');
            const tabAudio = document.getElementById('zcrm-call-tab-audio');
            const tabVideo = document.getElementById('zcrm-call-tab-video');
            const webrtcTitle = document.getElementById('zcrm-webrtc-title');
            const btnStart = document.getElementById('zcrm-btn-start-webrtc');
            const btnIcon = document.getElementById('zcrm-btn-start-webrtc-icon');
            const btnText = document.getElementById('zcrm-btn-start-webrtc-text');

            if (isVideo) {
                if (header) header.className = 'bg-gradient-to-r from-blue-600 to-indigo-700 px-4 sm:px-6 py-4 flex items-center justify-between text-white shrink-0';
                if (badgeIcon) {
                    badgeIcon.className = 'w-5 h-5 rounded-full bg-blue-500 border-2 border-white flex items-center justify-center text-[10px] absolute -bottom-0.5 -right-0.5';
                    badgeIcon.innerHTML = '<i class="fas fa-video"></i>';
                }
                if (tabVideo) tabVideo.className = 'flex-1 py-2 rounded-xl bg-white text-blue-700 shadow-xs flex items-center justify-center gap-1.5 transition cursor-pointer';
                if (tabAudio) tabAudio.className = 'flex-1 py-2 rounded-xl text-slate-600 hover:text-slate-900 flex items-center justify-center gap-1.5 transition cursor-pointer';
                if (webrtcTitle) webrtcTitle.innerHTML = '<i class="fas fa-video text-blue-600"></i> Gọi Video Call Trực Tuyến Ngay Trên Web CRM';
                if (btnStart) btnStart.className = 'w-full py-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-black text-xs sm:text-sm shadow-lg shadow-blue-600/20 flex items-center justify-center gap-2 cursor-pointer transition active:scale-98';
                if (btnIcon) btnIcon.className = 'fas fa-video';
                if (btnText) btnText.innerText = 'Bắt Đầu Video Call Ngay (Tự Gửi Link Zalo)';
            } else {
                if (header) header.className = 'bg-gradient-to-r from-emerald-600 to-teal-600 px-4 sm:px-6 py-4 flex items-center justify-between text-white shrink-0';
                if (badgeIcon) {
                    badgeIcon.className = 'w-5 h-5 rounded-full bg-emerald-500 border-2 border-white flex items-center justify-center text-[10px] absolute -bottom-0.5 -right-0.5';
                    badgeIcon.innerHTML = '<i class="fas fa-phone-volume"></i>';
                }
                if (tabAudio) tabAudio.className = 'flex-1 py-2 rounded-xl bg-white text-emerald-700 shadow-xs flex items-center justify-center gap-1.5 transition cursor-pointer';
                if (tabVideo) tabVideo.className = 'flex-1 py-2 rounded-xl text-slate-600 hover:text-slate-900 flex items-center justify-center gap-1.5 transition cursor-pointer';
                if (webrtcTitle) webrtcTitle.innerHTML = '<i class="fas fa-headset text-emerald-600"></i> Gọi Điện Thoại Trực Tuyến Ngay Trên Web CRM';
                if (btnStart) btnStart.className = 'w-full py-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white font-black text-xs sm:text-sm shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2 cursor-pointer transition active:scale-98';
                if (btnIcon) btnIcon.className = 'fas fa-phone-volume';
                if (btnText) btnText.innerText = 'Bắt Đầu Gọi Thoại Ngay (Tự Gửi Link Zalo)';
            }
        },

        async saveCustomerPhoneFromCallModal() {
            const conv = this.state.currentConv;
            const custId = conv?.customer_id || this.state.currentCustomer?.id;
            const input = document.getElementById('zcrm-call-phone-input');
            const phone = (input?.value || '').trim();
            if (!custId) return;
            if (!phone) return this.showToast('Vui lòng nhập số điện thoại của khách hàng!', 'error');

            try {
                const res = await this.api(`/customers/${custId}/phone`, {
                    method: 'POST',
                    body: { phone }
                });
                this.state.currentCallInfo = { ...(this.state.currentCallInfo || {}), ...res, has_phone: true };
                const badge = document.getElementById('zcrm-call-phone-badge');
                if (badge && res.dial_phone) {
                    badge.innerText = res.dial_phone;
                    badge.className = 'font-mono font-bold text-xs text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-lg border border-emerald-200';
                }
                const headerPhone = document.getElementById('zcrm-chat-phone');
                if (headerPhone && !conv?.is_group) headerPhone.innerText = res.dial_phone;
                this.showToast('Đã lưu số điện thoại khách hàng thành công!', 'success');
            } catch (e) {
                this.showToast('Lỗi lưu SĐT: ' + e.message, 'error');
            }
        },

        triggerNativeZaloCall() {
            const inputPhone = (document.getElementById('zcrm-call-phone-input')?.value || '').replace(/\D/g, '');
            const dialPhone = inputPhone || this.state.currentCallInfo?.dial_phone || '';
            if (dialPhone) {
                window.open(`https://zalo.me/${dialPhone}`, '_blank');
                this.showToast(`Đang chuyển sang ứng dụng Zalo (${dialPhone})...`, 'info');
            } else {
                window.open('https://chat.zalo.me/', '_blank');
                this.showToast('Khách chưa có SĐT trong hồ sơ. Bạn có thể nhập SĐT ở ô bên trên hoặc dùng "Bắt Đầu Gọi Trực Tuyến Ngay"!', 'info');
            }
        },

        triggerNativeTelCall() {
            const inputPhone = (document.getElementById('zcrm-call-phone-input')?.value || '').replace(/\D/g, '');
            const dialPhone = inputPhone || this.state.currentCallInfo?.dial_phone || '';
            if (!dialPhone) {
                document.getElementById('zcrm-call-phone-input')?.focus();
                return this.showToast('Vui lòng nhập số điện thoại của khách vào ô SĐT trước khi quay số!', 'error');
            }
            window.location.href = `tel:${dialPhone}`;
        },

        async logManualCallResult(note) {
            const conv = this.state.currentConv;
            if (!conv || !conv.id) return;
            try {
                const res = await this.api('/calls/log-manual', {
                    method: 'POST',
                    body: {
                        conversationId: conv.id,
                        callType: this.state.callModalMode || 'audio',
                        method: 'zalo',
                        note
                    }
                });
                if (res && res.message && !this.state.messages.some(m => m.id === res.message.id)) {
                    this.state.messages.push(res.message);
                    this.renderMessages(true);
                }
                this.showToast('Đã lưu nhật ký cuộc gọi vào hội thoại!', 'success');
                this.closeCallModal();
            } catch (e) {
                this.showToast('Lỗi lưu nhật ký: ' + e.message, 'error');
            }
        },

        async startLiveWebRTCCall() {
            const conv = this.state.currentConv;
            if (!conv || !conv.id) return;

            const callType = this.state.callModalMode === 'video' ? 'video' : 'audio';
            const customNote = (document.getElementById('zcrm-webrtc-custom-note')?.value || '').trim();
            const btnStart = document.getElementById('zcrm-btn-start-webrtc');
            if (btnStart) btnStart.disabled = true;

            // 1. Xin quyền Micro (và Camera nếu gọi Video)
            let localStream = null;
            let camFallbackToAudio = false;
            try {
                try {
                    localStream = await navigator.mediaDevices.getUserMedia({
                        audio: { echoCancellation: true, noiseSuppression: true },
                        video: callType === 'video' ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false
                    });
                } catch (camErr) {
                    if (callType === 'video') {
                        localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
                        camFallbackToAudio = true;
                    } else {
                        throw camErr;
                    }
                }
            } catch (micErr) {
                if (btnStart) btnStart.disabled = false;
                return this.showToast('Vui lòng cấp quyền truy cập Microphone trên trình duyệt để thực hiện cuộc gọi!', 'error');
            }

            try {
                // 2. Tạo phòng gọi trên Server & tự động bắn link mời nghe máy vào Zalo khách
                const res = await this.api('/calls/initiate', {
                    method: 'POST',
                    body: {
                        conversationId: conv.id,
                        callType,
                        sendZaloInvite: true,
                        customNote
                    }
                });

                if (res.inviteMessage && !this.state.messages.some(m => m.id === res.inviteMessage.id)) {
                    this.state.messages.push(res.inviteMessage);
                    this.renderMessages(true);
                }

                this.closeCallModal();
                if (camFallbackToAudio) {
                    this.showToast('Máy chưa có Camera, đã tự động bật chế độ âm thanh & chờ nhận hình từ khách!', 'info');
                }

                const custName = res.customerName || conv.customer_name || 'Khách hàng';
                const custAvatar = res.customerAvatar || conv.customer_avatar || ('https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(custName));

                this.state.activeLiveCall = {
                    callId: res.callId,
                    callType,
                    callUrl: res.callUrl,
                    conversationId: conv.id,
                    customerName: custName,
                    customerAvatar: custAvatar,
                    status: 'RINGING',
                    localStream,
                    pc: null,
                    isMicMuted: false,
                    isCamOff: localStream.getVideoTracks().length === 0,
                    isScreenSharing: false,
                    durationSeconds: 0,
                    addedCalleeCandidates: 0
                };

                this.openLiveCallScreenUI();
                this.startOutgoingRingtone();

                // 3. Khởi tạo RTCPeerConnection
                const pc = new RTCPeerConnection({ iceServers: this.getIceServers() });
                this.state.activeLiveCall.pc = pc;

                localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
                if (localStream.getVideoTracks().length === 0) {
                    try { pc.addTransceiver('video', { direction: 'recvonly' }); } catch (e) {}
                }

                pc.onicecandidate = (e) => {
                    if (e.candidate && this.state.activeLiveCall) {
                        fetch(`/api/zalo/call-room/${encodeURIComponent(res.callId)}/signal`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ role: 'caller', candidate: e.candidate })
                        }).catch(() => {});
                    }
                };

                pc.ontrack = (e) => {
                    const stream = (e.streams && e.streams[0]) ? e.streams[0] : new MediaStream([e.track]);
                    if (e.track.kind === 'video') {
                        const rVid = document.getElementById('zcrm-remote-video');
                        if (rVid) {
                            rVid.srcObject = stream;
                            rVid.classList.remove('hidden');
                            rVid.play().catch(() => {});
                        }
                        document.getElementById('zcrm-live-call-center')?.classList.add('opacity-0', 'pointer-events-none');
                    } else if (e.track.kind === 'audio') {
                        const rAud = document.getElementById('zcrm-remote-audio');
                        if (rAud) {
                            rAud.srcObject = stream;
                            rAud.play().catch(() => {});
                        }
                    }
                };

                pc.onconnectionstatechange = () => {
                    if (!this.state.activeLiveCall || !pc) return;
                    if (pc.connectionState === 'connected') {
                        this.onLiveCallConnected();
                    }
                };

                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);

                await fetch(`/api/zalo/call-room/${encodeURIComponent(res.callId)}/signal`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        role: 'caller',
                        offer: { type: offer.type, sdp: offer.sdp }
                    })
                });

                this.startLiveCallPolling();
            } catch (err) {
                localStream.getTracks().forEach(t => t.stop());
                this.showToast('Lỗi khởi tạo cuộc gọi: ' + err.message, 'error');
            } finally {
                if (btnStart) btnStart.disabled = false;
            }
        },

        openLiveCallScreenUI() {
            const call = this.state.activeLiveCall;
            if (!call) return;

            const modal = document.getElementById('zcrm-modal-live-call');
            const floatBar = document.getElementById('zcrm-floating-call-bar');
            if (modal) modal.classList.remove('hidden');
            if (floatBar) floatBar.classList.add('hidden');

            document.getElementById('zcrm-live-call-name').innerText = call.customerName;
            document.getElementById('zcrm-live-call-avatar').src = call.customerAvatar;
            document.getElementById('zcrm-float-call-name').innerText = call.customerName;
            document.getElementById('zcrm-float-call-avatar').src = call.customerAvatar;

            const typeLabel = document.getElementById('zcrm-live-call-type-label');
            if (typeLabel) typeLabel.innerText = call.callType === 'video' ? '📹 Video Call Trực Tuyến' : '📞 Cuộc Gọi Thoại Trực Tuyến';

            const statusEl = document.getElementById('zcrm-live-call-status');
            if (statusEl) {
                statusEl.innerText = call.status === 'CONNECTED'
                    ? '🟢 Đang đàm thoại trực tiếp với khách hàng'
                    : 'Đang đổ chuông... Đã gửi link cuộc gọi vào Zalo, chờ khách bấm nghe máy!';
            }

            const centerBox = document.getElementById('zcrm-live-call-center');
            if (centerBox) centerBox.classList.remove('opacity-0', 'pointer-events-none');

            const tips = document.getElementById('zcrm-live-call-waiting-tips');
            if (tips) {
                if (call.status === 'CONNECTED') tips.classList.add('hidden');
                else tips.classList.remove('hidden');
            }

            // Hiển thị video local nếu có
            const localVid = document.getElementById('zcrm-local-video');
            const localWrap = document.getElementById('zcrm-local-video-wrap');
            if (call.localStream && call.localStream.getVideoTracks().length > 0 && !call.isCamOff) {
                if (localVid) localVid.srcObject = call.localStream;
                if (localWrap) localWrap.classList.remove('hidden');
            } else {
                if (localWrap) localWrap.classList.add('hidden');
            }

            this.updateLiveCallButtonsUI();
        },

        async handleZaloCallSignal(signal) {
            const call = this.state.activeLiveCall;
            if (!call || !signal || signal.callId !== call.callId) return;

            if (signal.status === 'REJECTED') {
                this.cleanupLiveCall('Khách hàng đã từ chối cuộc gọi.');
                return;
            }
            if (signal.status === 'ENDED') {
                this.cleanupLiveCall('Cuộc gọi đã kết thúc.');
                return;
            }

            if (signal.room) {
                await this.applyRemoteAnswerAndCandidates(signal.room);
            }
        },

        startLiveCallPolling() {
            if (this._liveCallPollTimer) clearInterval(this._liveCallPollTimer);
            this._liveCallPollTimer = setInterval(async () => {
                const call = this.state.activeLiveCall;
                if (!call) {
                    clearInterval(this._liveCallPollTimer);
                    return;
                }
                try {
                    const res = await fetch(`/api/zalo/call-room/${encodeURIComponent(call.callId)}`);
                    const json = await res.json();
                    if (!json.success || !json.data) return;
                    const room = json.data;

                    if (room.status === 'REJECTED') {
                        this.cleanupLiveCall('Khách hàng đã báo bận / từ chối cuộc gọi.');
                        return;
                    }
                    if (room.status === 'ENDED') {
                        this.cleanupLiveCall('Cuộc gọi đã kết thúc.');
                        return;
                    }

                    await this.applyRemoteAnswerAndCandidates(room);
                } catch (e) {}
            }, 1200);
        },

        async applyRemoteAnswerAndCandidates(room) {
            const call = this.state.activeLiveCall;
            if (!call || !call.pc) return;

            if (room.answer_sdp && !call.pc.remoteDescription) {
                try {
                    const ans = typeof room.answer_sdp === 'string' ? JSON.parse(room.answer_sdp) : room.answer_sdp;
                    await call.pc.setRemoteDescription(new RTCSessionDescription(ans));
                    this.onLiveCallConnected();
                } catch (e) {
                    console.warn('setRemoteDescription answer warning:', e);
                }
            }

            if (call.pc.remoteDescription && Array.isArray(room.callee_candidates)) {
                for (let i = call.addedCalleeCandidates; i < room.callee_candidates.length; i++) {
                    try {
                        await call.pc.addIceCandidate(new RTCIceCandidate(room.callee_candidates[i]));
                    } catch (e) {}
                }
                call.addedCalleeCandidates = room.callee_candidates.length;
            }

            if (room.status === 'CONNECTED' && call.status !== 'CONNECTED') {
                this.onLiveCallConnected();
            }
        },

        onLiveCallConnected() {
            const call = this.state.activeLiveCall;
            if (!call || call.status === 'CONNECTED') return;
            call.status = 'CONNECTED';
            this.stopOutgoingRingtone();

            const statusEl = document.getElementById('zcrm-live-call-status');
            if (statusEl) statusEl.innerText = '🟢 Đang đàm thoại trực tiếp với khách hàng';
            const floatStatus = document.getElementById('zcrm-float-call-status');
            if (floatStatus) floatStatus.innerText = 'Đang gọi';

            document.getElementById('zcrm-live-call-waiting-tips')?.classList.add('hidden');
            document.getElementById('zcrm-live-call-timer')?.classList.remove('hidden');

            if (this._liveCallDurationTimer) clearInterval(this._liveCallDurationTimer);
            call.durationSeconds = 0;
            this._liveCallDurationTimer = setInterval(() => {
                if (!this.state.activeLiveCall) return;
                this.state.activeLiveCall.durationSeconds++;
                const d = this.state.activeLiveCall.durationSeconds;
                const tStr = `${String(Math.floor(d / 60)).padStart(2, '0')}:${String(d % 60).padStart(2, '0')}`;
                const t1 = document.getElementById('zcrm-live-call-timer');
                const t2 = document.getElementById('zcrm-float-call-timer');
                if (t1) t1.innerText = tStr;
                if (t2) t2.innerText = tStr;
            }, 1000);
        },

        toggleLiveMic() {
            const call = this.state.activeLiveCall;
            if (!call || !call.localStream) return;
            call.isMicMuted = !call.isMicMuted;
            call.localStream.getAudioTracks().forEach(t => { t.enabled = !call.isMicMuted; });
            this.updateLiveCallButtonsUI();
        },

        async toggleLiveCamera() {
            const call = this.state.activeLiveCall;
            if (!call || !call.localStream) return;
            const vTracks = call.localStream.getVideoTracks();
            if (vTracks.length > 0) {
                call.isCamOff = !call.isCamOff;
                vTracks.forEach(t => { t.enabled = !call.isCamOff; });
                const localWrap = document.getElementById('zcrm-local-video-wrap');
                if (localWrap) {
                    if (call.isCamOff) localWrap.classList.add('hidden');
                    else localWrap.classList.remove('hidden');
                }
                this.updateLiveCallButtonsUI();
            } else {
                try {
                    const vStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } } });
                    const vTrack = vStream.getVideoTracks()[0];
                    if (vTrack) {
                        call.localStream.addTrack(vTrack);
                        const localVid = document.getElementById('zcrm-local-video');
                        if (localVid) localVid.srcObject = call.localStream;
                        document.getElementById('zcrm-local-video-wrap')?.classList.remove('hidden');
                        if (call.pc) {
                            const sender = call.pc.getSenders().find(s => s.track && s.track.kind === 'video');
                            if (sender) await sender.replaceTrack(vTrack);
                            else call.pc.addTrack(vTrack, call.localStream);
                        }
                        call.isCamOff = false;
                        this.updateLiveCallButtonsUI();
                    }
                } catch (e) {
                    this.showToast('Không tìm thấy thiết bị Camera trên máy của bạn!', 'error');
                }
            }
        },

        async toggleLiveScreenShare() {
            const call = this.state.activeLiveCall;
            if (!call || !call.pc) return;

            if (call.isScreenSharing) {
                // Dừng chia sẻ màn hình, quay về camera nếu có
                if (call.screenTrack) {
                    call.screenTrack.stop();
                    call.screenTrack = null;
                }
                call.isScreenSharing = false;
                const camTrack = call.localStream ? call.localStream.getVideoTracks()[0] : null;
                const sender = call.pc.getSenders().find(s => s.track && s.track.kind === 'video');
                if (sender && camTrack) await sender.replaceTrack(camTrack);
                const localVid = document.getElementById('zcrm-local-video');
                if (localVid && call.localStream) localVid.srcObject = call.localStream;
                this.updateLiveCallButtonsUI();
                return;
            }

            try {
                const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
                const screenTrack = screenStream.getVideoTracks()[0];
                if (!screenTrack) return;

                call.screenTrack = screenTrack;
                call.isScreenSharing = true;

                const sender = call.pc.getSenders().find(s => s.track && s.track.kind === 'video');
                if (sender) {
                    await sender.replaceTrack(screenTrack);
                } else {
                    call.pc.addTrack(screenTrack, screenStream);
                }

                const localVid = document.getElementById('zcrm-local-video');
                if (localVid) localVid.srcObject = screenStream;
                document.getElementById('zcrm-local-video-wrap')?.classList.remove('hidden');

                screenTrack.onended = () => {
                    if (this.state.activeLiveCall && this.state.activeLiveCall.isScreenSharing) {
                        this.toggleLiveScreenShare();
                    }
                };

                this.updateLiveCallButtonsUI();
                this.showToast('Đang trình chiếu màn hình của bạn cho khách hàng xem!', 'success');
            } catch (e) {
                console.warn('Screen share cancelled:', e.message);
            }
        },

        updateLiveCallButtonsUI() {
            const call = this.state.activeLiveCall;
            if (!call) return;

            const micWrap = document.getElementById('zcrm-live-icon-wrap-mic');
            const micIcon = document.getElementById('zcrm-live-icon-mic');
            const micLabel = document.getElementById('zcrm-live-label-mic');
            const floatMic = document.getElementById('zcrm-float-icon-mic');

            if (call.isMicMuted) {
                if (micWrap) micWrap.className = 'w-12 h-12 sm:w-13 sm:h-13 rounded-full bg-rose-600 text-white flex items-center justify-center text-base sm:text-lg transition';
                if (micIcon) micIcon.className = 'fas fa-microphone-slash';
                if (micLabel) micLabel.innerText = 'Đã tắt mic';
                if (floatMic) floatMic.className = 'fas fa-microphone-slash text-rose-400';
            } else {
                if (micWrap) micWrap.className = 'w-12 h-12 sm:w-13 sm:h-13 rounded-full bg-white/15 group-hover:bg-white/25 text-white flex items-center justify-center text-base sm:text-lg transition';
                if (micIcon) micIcon.className = 'fas fa-microphone';
                if (micLabel) micLabel.innerText = 'Micro';
                if (floatMic) floatMic.className = 'fas fa-microphone';
            }

            const camWrap = document.getElementById('zcrm-live-icon-wrap-cam');
            const camIcon = document.getElementById('zcrm-live-icon-cam');
            const camLabel = document.getElementById('zcrm-live-label-cam');
            if (call.isCamOff) {
                if (camWrap) camWrap.className = 'w-12 h-12 sm:w-13 sm:h-13 rounded-full bg-rose-600/80 text-white flex items-center justify-center text-base sm:text-lg transition';
                if (camIcon) camIcon.className = 'fas fa-video-slash';
                if (camLabel) camLabel.innerText = 'Tắt Cam';
            } else {
                if (camWrap) camWrap.className = 'w-12 h-12 sm:w-13 sm:h-13 rounded-full bg-white/15 group-hover:bg-white/25 text-white flex items-center justify-center text-base sm:text-lg transition';
                if (camIcon) camIcon.className = 'fas fa-video';
                if (camLabel) camLabel.innerText = 'Camera';
            }

            const scrWrap = document.getElementById('zcrm-live-icon-wrap-screen');
            const scrLabel = document.getElementById('zcrm-live-label-screen');
            if (call.isScreenSharing) {
                if (scrWrap) scrWrap.className = 'w-12 h-12 sm:w-13 sm:h-13 rounded-full bg-blue-600 text-white flex items-center justify-center text-base sm:text-lg transition';
                if (scrLabel) scrLabel.innerText = 'Đang chiếu';
            } else {
                if (scrWrap) scrWrap.className = 'w-12 h-12 sm:w-13 sm:h-13 rounded-full bg-white/15 group-hover:bg-white/25 text-white flex items-center justify-center text-base sm:text-lg transition';
                if (scrLabel) scrLabel.innerText = 'Chia sẻ màn hình';
            }
        },

        minimizeLiveCall() {
            if (!this.state.activeLiveCall) return;
            document.getElementById('zcrm-modal-live-call')?.classList.add('hidden');
            document.getElementById('zcrm-floating-call-bar')?.classList.remove('hidden');
        },

        maximizeLiveCall() {
            if (!this.state.activeLiveCall) return;
            document.getElementById('zcrm-floating-call-bar')?.classList.add('hidden');
            document.getElementById('zcrm-modal-live-call')?.classList.remove('hidden');
        },

        copyActiveCallLink() {
            const call = this.state.activeLiveCall;
            if (!call || !call.callUrl) return;
            navigator.clipboard.writeText(call.callUrl).then(() => {
                this.showToast('Đã sao chép đường link phòng gọi!', 'success');
            }).catch(() => {});
        },

        async resendCallLinkToZalo() {
            const call = this.state.activeLiveCall;
            if (!call || !call.conversationId || !call.callUrl) return;
            try {
                const sent = await this.api('/messages/send', {
                    method: 'POST',
                    body: {
                        conversationId: call.conversationId,
                        content: `🔔 Em đang chờ trên phòng gọi trực tuyến, anh/chị bấm vào link này để nghe máy ngay nhé:\n${call.callUrl}`
                    }
                });
                const sm = sent && (sent.message || sent);
                if (sm && sm.id && !this.state.messages.some(m => m.id === sm.id)) {
                    this.state.messages.push(sm);
                    this.renderMessages(true);
                }
                this.showToast('Đã gửi nhắc lại link cuộc gọi vào Zalo của khách!', 'success');
            } catch (e) {
                this.showToast('Lỗi gửi nhắc lại: ' + e.message, 'error');
            }
        },

        async endLiveCall() {
            const call = this.state.activeLiveCall;
            if (!call) return;
            const callId = call.callId;
            const duration = call.durationSeconds || 0;
            this.cleanupLiveCall('Đã kết thúc cuộc gọi.');
            try {
                await fetch(`/api/zalo/call-room/${encodeURIComponent(callId)}/signal`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ role: 'caller', action: 'END', durationSeconds: duration })
                });
            } catch (e) {}
        },

        cleanupLiveCall(reasonMsg) {
            this.stopOutgoingRingtone();
            if (this._liveCallPollTimer) {
                clearInterval(this._liveCallPollTimer);
                this._liveCallPollTimer = null;
            }
            if (this._liveCallDurationTimer) {
                clearInterval(this._liveCallDurationTimer);
                this._liveCallDurationTimer = null;
            }

            const call = this.state.activeLiveCall;
            if (call) {
                if (call.localStream) {
                    call.localStream.getTracks().forEach(t => t.stop());
                }
                if (call.screenTrack) {
                    try { call.screenTrack.stop(); } catch (e) {}
                }
                if (call.pc) {
                    try { call.pc.close(); } catch (e) {}
                }
            }
            this.state.activeLiveCall = null;

            const rVid = document.getElementById('zcrm-remote-video');
            if (rVid) {
                rVid.srcObject = null;
                rVid.classList.add('hidden');
            }
            const rAud = document.getElementById('zcrm-remote-audio');
            if (rAud) rAud.srcObject = null;
            const lVid = document.getElementById('zcrm-local-video');
            if (lVid) lVid.srcObject = null;

            document.getElementById('zcrm-modal-live-call')?.classList.add('hidden');
            document.getElementById('zcrm-floating-call-bar')?.classList.add('hidden');

            if (reasonMsg) {
                this.showToast(reasonMsg, 'info');
            }
        },

        startOutgoingRingtone() {
            this.stopOutgoingRingtone();
            const playTone = () => {
                if (!this.state.activeLiveCall || this.state.activeLiveCall.status !== 'RINGING') return;
                try {
                    const Ctx = window.AudioContext || window.webkitAudioContext;
                    if (!Ctx) return;
                    const ctx = new Ctx();
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'sine';
                    osc.frequency.setValueAtTime(440, ctx.currentTime);
                    gain.gain.setValueAtTime(0.08, ctx.currentTime);
                    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.8);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start();
                    osc.stop(ctx.currentTime + 0.8);
                    setTimeout(() => { try { ctx.close(); } catch (e) {} }, 900);
                } catch (e) {}
            };
            playTone();
            this._ringtoneTimer = setInterval(playTone, 2800);
        },

        stopOutgoingRingtone() {
            if (this._ringtoneTimer) {
                clearInterval(this._ringtoneTimer);
                this._ringtoneTimer = null;
            }
        }
    };

    if (window.ZaloCRM && typeof window.ZaloCRM.destroy === 'function') {
        try { window.ZaloCRM.destroy(); } catch (e) {}
    }
    window.ZaloCRM = ZaloCRM;
    // Tự động kích hoạt khi module được tải vào main-content
    ZaloCRM.init();
})();
