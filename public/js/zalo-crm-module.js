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
            document.addEventListener('click', (e) => {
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

                socket.on('message_reactions_updated', data => {
                    if (this.state.currentConv && this.state.messages && data?.messageId) {
                        const m = this.state.messages.find(x => x.id === data.messageId);
                        if (m) {
                            m.reactions = data.reactions;
                            this.renderMessages();
                        }
                    }
                });

                socket.on('conversation_updated', () => {
                    this.scheduleReloadConversations();
                    this.loadConversationsSummary();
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
                    this.loadConversationsSummary();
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
                this.loadConversationsSummary();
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

            if (!listEl) return;
            if (countEl) countEl.innerText = this.state.conversations.length;

            this.updateBadgeUI();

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
                const isUnreplied = Number(c.is_replied) === 0;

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

                html += `
                    <div onclick="window.ZaloCRM.selectConversation('${c.conversation_id}', '${c.customer_id}')" class="p-3 sm:p-3.5 flex items-start gap-3 cursor-pointer transition ${activeClass}">
                        <div class="relative shrink-0">
                            <img src="${avatarSrc}" class="w-11 h-11 rounded-full object-cover border border-slate-200" alt="">
                            ${hasUnread ? `<span class="w-3 h-3 rounded-full bg-red-500 border-2 border-white absolute -top-0.5 -right-0.5 animate-pulse shadow-sm"></span>` : ''}
                        </div>
                        <div class="flex-1 min-w-0">
                            <div class="flex items-center justify-between gap-1 mb-0.5">
                                <h4 class="text-xs truncate ${hasUnread ? 'font-black text-slate-950' : (isUnreplied ? 'font-bold text-slate-900' : 'font-semibold text-slate-800')}">${c.is_group ? '<i class="fas fa-users text-[10px] text-indigo-500 mr-1" title="Nhóm Zalo"></i>' : ''}${this.esc(c.customer_name)}${c.is_group && c.member_count ? ` <span class="font-medium text-slate-400 text-[10px]">(${Number(c.member_count)})</span>` : ''}</h4>
                                <span class="text-[10px] ${hasUnread ? 'font-bold text-red-600' : 'text-slate-400'} whitespace-nowrap shrink-0">${this.formatTime(c.last_message_time)}</span>
                            </div>
                            <p class="text-[11px] truncate ${hasUnread ? 'font-bold text-slate-900' : 'text-slate-500'}">${this.esc(c.last_message || 'Chưa có tin nhắn')}</p>
                            
                            <div class="flex items-center justify-between gap-1 mt-1.5">
                                <div class="flex items-center gap-1 overflow-hidden truncate">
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
                document.getElementById('zcrm-chat-phone').innerText = conv.is_group ? ('Nhóm Zalo' + (conv.member_count ? ' · ' + conv.member_count + ' thành viên' : '') + (conv.erp_customer_code ? ' · ' + conv.erp_customer_code : '')) : (conv.customer_phone || 'Chưa có SĐT');
                document.getElementById('zcrm-chat-avatar').src = conv.customer_avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(conv.customer_name);
                document.getElementById('zcrm-chat-account-tag').innerText = conv.zalo_account_name || 'Zalo';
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

            await Promise.all([
                this.loadMessages(convId),
                this.loadCustomerDetails(customerId)
            ]);

            this.renderConversationsList();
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
                // Người dùng đã chuyển sang hội thoại khác trong lúc chờ → bỏ kết quả cũ, tránh ghi đè nhầm
                if (this.state.currentConv && this.state.currentConv.id !== convId) return;
                this.state.messages = messages || [];
                this.renderMessages(true);
            } catch(e) {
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

            // Lưu trạng thái cuộn hiện tại: nếu người dùng đang đọc lịch sử (không ở đáy), không giật về đáy
            const isNearBottom = (msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight) <= 120;
            const shouldScroll = forceScrollToBottom || isNearBottom;
            const prevScrollTop = msgBox.scrollTop;
            const prevScrollHeight = msgBox.scrollHeight;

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
                const storageBadge = ''; // lưu ngầm, không hiển thị trạng thái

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

                // Thanh tác vụ hover Desktop (Reply, Reaction, Share, Menu ⋯)
                const hoverBarHtml = `
                    <div class="hidden md:flex opacity-0 group-hover:opacity-100 items-center gap-0.5 bg-white/95 border border-slate-200/90 shadow-sm rounded-full px-1.5 py-0.5 transition-all duration-150 text-slate-500 mb-1 backdrop-blur-xs shrink-0 select-none">
                        <button type="button" onclick="window.ZaloCRM.setReplyTarget('${m.id}')" class="hover:text-blue-600 p-1 transition cursor-pointer text-xs" title="Trả lời tin nhắn"><i class="fas fa-reply"></i></button>
                        <button type="button" onclick="window.ZaloCRM.toggleReaction('${m.id}', '👍')" class="hover:text-amber-500 p-1 transition cursor-pointer text-xs" title="Thích">👍</button>
                        <button type="button" onclick="window.ZaloCRM.toggleReaction('${m.id}', '❤️')" class="hover:text-red-500 p-1 transition cursor-pointer text-xs" title="Thả tim">❤️</button>
                        <button type="button" onclick="window.ZaloCRM.toggleReaction('${m.id}', '😆')" class="hover:text-amber-500 p-1 transition cursor-pointer text-xs" title="Haha">😆</button>
                        <button type="button" onclick="window.ZaloCRM.openShareModal('${m.id}')" class="hover:text-indigo-600 p-1 transition cursor-pointer text-xs" title="Chia sẻ qua nhóm Zalo / Workplace"><i class="fas fa-share-nodes"></i></button>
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
                        <button type="button" onclick="window.ZaloCRM.openShareModal('${m.id}')" class="p-0.5 text-slate-400 hover:text-indigo-600 transition text-[11px] cursor-pointer" title="Chia sẻ tin nhắn">
                            <i class="fas fa-share-nodes"></i>
                        </button>
                        <button type="button" onclick="window.ZaloCRM.openMessageMenu('${m.id}', this, event)" class="md:hidden p-0.5 text-slate-400 hover:text-slate-700 active:text-blue-600 transition text-[11px] cursor-pointer" title="Tác vụ">
                            <i class="fas fa-ellipsis-h"></i>
                        </button>
                    </div>
                `;

                const isGroup = this.state.currentCustomer?.is_group;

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
            clearTimeout(this._reloadConvTimer);
            this._reloadConvTimer = setTimeout(() => this.loadConversations(false), 400);
        },

        onReceiveNewMessage(data) {
            const incoming = data.message;
            const isFromOther = incoming && (incoming.sender_type !== 'staff' && incoming.sender_id !== 'zalo-phone');

            // 1. Phát chuông âm thanh nếu có tin nhắn mới từ khách hàng hoặc thành viên nhóm
            if (isFromOther) {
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
            if (this.state.currentConv && this.state.currentConv.id === data.conversationId && incoming) {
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
                ${isStaff && !isRecall ? `
                    <div class="border-t border-slate-100 my-0.5"></div>
                    <button type="button" onclick="window.ZaloCRM.recallMessage('${m.id}'); window.ZaloCRM.closeMessageMenu();" class="w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-red-50 text-red-600 flex items-center gap-2 transition cursor-pointer font-semibold">
                        <i class="fas fa-undo text-red-500 w-4"></i> Thu hồi tin nhắn
                    </button>
                ` : ''}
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
                if (sm && sm.id && sm.conversation_id === this.state.currentConv.id && !this.state.messages.some(m => m.id === sm.id)) {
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

        /* ==================== BỘ CHỌN ĐƠN HÀNG & PHIẾU IN (kiểu "Gửi nhanh" của Workplace) ==================== */
        SLIP_KINDS: {
            card:     { label: 'Gửi Thẻ Đơn Hàng', short: 'Thẻ đơn hàng', icon: 'fa-boxes-packing' },
            sale:     { label: 'Báo Giá',          short: 'Phiếu báo giá', icon: 'fa-file-invoice',  color: 'text-amber-500',   hover: 'hover:bg-amber-50 hover:border-amber-300' },
            delivery: { label: 'Xuất Kho',         short: 'Phiếu xuất kho', icon: 'fa-truck-loading', color: 'text-indigo-500',  hover: 'hover:bg-indigo-50 hover:border-indigo-300' },
            label:    { label: 'Tem Thùng',        short: 'Tem gửi hàng',  icon: 'fa-tag',           color: 'text-emerald-500', hover: 'hover:bg-emerald-50 hover:border-emerald-300' }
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
                const slipBtn = k => `<button type="button" onclick="window.ZaloCRM.sendSlipImage(${id}, '${k}', this)" class="px-2 py-1.5 rounded-xl bg-slate-100 ${K[k].hover} text-slate-700 font-bold text-[11px] border border-transparent flex items-center gap-1 transition active:scale-95 cursor-pointer" title="Tạo ảnh ${K[k].short.toLowerCase()} và gửi Zalo ngay"><i class="fas ${K[k].icon} ${K[k].color}"></i> ${K[k].label}</button>`;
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
                        ${slipBtn('sale')}${slipBtn('delivery')}${slipBtn('label')}
                        ${this.photoBtn(o)}
                        <button type="button" onclick="window.ZaloCRM.previewSlipImage(${id}, 'sale', this)" class="px-2 py-1.5 rounded-xl bg-white hover:bg-slate-100 text-slate-500 hover:text-slate-800 font-bold text-[11px] border border-slate-200 ml-auto transition cursor-pointer" title="Xem trước ảnh phiếu báo giá"><i class="fas fa-eye"></i></button>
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

        /** Lấy chi tiết đơn (đủ dòng hàng, ĐVT, serial) từ ERP để dựng phiếu in */
        async resolveOrderForSlip(orderId) {
            this.state.orderDetailCache = this.state.orderDetailCache || new Map();
            if (this.state.orderDetailCache.has(orderId)) return this.state.orderDetailCache.get(orderId);
            const base = this.findQuickDocOrder(orderId) || {};
            const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}?t=${Date.now()}`, { headers: { 'Authorization': 'Bearer ' + (localStorage.getItem('sungo_token') || '') } });
            const json = await res.json();
            if (!res.ok || !json.success || !json.data) throw new Error(json.error || 'Không tải được chi tiết đơn hàng');
            const d = json.data;
            const merged = Object.assign({}, base, d, {
                customer_name: base.customer_name || d.customer_name_joined || d.customer_name,
                customer_phone: base.customer_phone || d.customer_phone,
                salesperson_name: d.salesperson_name || base.salesperson_name
            });
            this.state.orderDetailCache.set(orderId, merged);
            if (this.state.orderDetailCache.size > 40) this.state.orderDetailCache.delete(this.state.orderDetailCache.keys().next().value);
            return merged;
        },

        async getStoreSettings() {
            if (this.state.storeSettings) return this.state.storeSettings;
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

        buildSlipHtml(kind, o, sys, opts = {}) {
            const e = v => this.esc(v);
            const storeName = sys.delivery_store_name || sys.store_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO';
            const storePhone = sys.delivery_store_phone || sys.store_phone || '';
            const storeAddress = sys.delivery_store_address || sys.store_address || '';
            const logo = (!opts.noImages && sys.store_logo) ? `<img src="${e(sys.store_logo)}" crossorigin="anonymous" style="max-height:52px;display:inline-block;">` : '';
            const d = new Date(o.created_at || Date.now());
            const dateStr = `Ngày ${d.getDate()} tháng ${d.getMonth() + 1} năm ${d.getFullYear()}`;
            const items = Array.isArray(o.items) ? o.items : [];
            const total = Number(o.total_amount) || 0;
            const paid = Number(o.paid_amount) || 0;
            const remaining = Math.max(0, total - paid);
            const receiver = o.recipient_name || o.customer_name || 'Khách hàng';
            const receiverPhone = o.recipient_phone || o.customer_phone || '';
            const plate = o.license_plate || o.vehicle_plate || '';
            const unitOf = it => (it.unit && isNaN(it.unit) ? it.unit : (/tấm|pin/i.test(it.product_name || '') ? 'Tấm' : 'Bộ'));

            const head = `
                <div style="text-align:center;margin-bottom:6px;">${logo}</div>
                <div style="text-align:center;font-size:12px;color:#334155;margin-bottom:10px;">
                    <b style="font-size:14px;color:#0f172a;">${e(storeName)}</b>
                    ${storePhone ? `<br>Hotline: <b>${e(storePhone)}</b>` : ''}${storeAddress ? `<br>${e(storeAddress)}` : ''}
                </div>`;

            if (kind === 'card') {
                const info = this.orderStatusInfo(o.status);
                const top = items.slice(0, 5).map(it => `<div style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px dashed #e2e8f0;"><span>${Number(it.quantity) || 0}× ${e(it.product_name)}</span><b style="white-space:nowrap">${this.money(it.total != null ? it.total : (Number(it.price) || 0) * (Number(it.quantity) || 0))}</b></div>`).join('');
                const stColor = info.label === 'Đã xuất kho' ? '#047857' : (info.label === 'Chờ xuất kho' ? '#1d4ed8' : (info.label === 'Đã hủy' ? '#b91c1c' : '#92400e'));
                return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
                    * { box-sizing: border-box; }
                    body { margin:0; background:#fff; font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif; color:#0f172a; }
                    #slip-sheet { width:640px; background:#fff; padding:20px; }
                </style></head><body><div id="slip-sheet">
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

            let title = '', body = '';
            if (kind === 'sale') {
                title = 'PHIẾU BÁO GIÁ';
                const rows = items.map((it, i) => `
                    <tr>
                        <td style="padding:8px;border-bottom:1px solid #d1d5db;text-align:center;">${i + 1}</td>
                        <td style="padding:8px;border-bottom:1px solid #d1d5db;"><b>${e(it.product_name)}</b>${it.sku ? `<br><small style="color:#64748b">SKU: ${e(it.sku)}</small>` : ''}</td>
                        <td style="padding:8px;border-bottom:1px solid #d1d5db;text-align:center;font-weight:bold;">${Number(it.quantity) || 0}</td>
                        <td style="padding:8px;border-bottom:1px solid #d1d5db;text-align:right;">${this.money(it.price)}</td>
                        <td style="padding:8px;border-bottom:1px solid #d1d5db;text-align:right;font-weight:bold;">${this.money(it.total != null ? it.total : (Number(it.price) || 0) * (Number(it.quantity) || 0))}</td>
                    </tr>`).join('');
                body = `
                    <div style="border:1px solid #111;border-radius:6px;padding:12px;margin-bottom:14px;line-height:1.6;font-size:13px;">
                        <b>Khách hàng:</b> ${e(o.customer_name || 'Khách lẻ')}<br>
                        ${o.customer_phone ? `<b>Điện thoại:</b> ${e(o.customer_phone)}<br>` : ''}
                        ${o.customer_address ? `<b>Địa chỉ:</b> ${e(o.customer_address)}` : ''}
                    </div>
                    <table style="width:100%;border-collapse:collapse;border:1px solid #111;font-size:13px;margin-bottom:12px;">
                        <thead><tr style="background:#f1f5f9;">
                            <th style="padding:8px;border-bottom:2px solid #111;width:6%">STT</th>
                            <th style="padding:8px;border-bottom:2px solid #111;text-align:left;">Sản phẩm / Thiết bị</th>
                            <th style="padding:8px;border-bottom:2px solid #111;width:9%">SL</th>
                            <th style="padding:8px;border-bottom:2px solid #111;width:18%;text-align:right;">Đơn giá</th>
                            <th style="padding:8px;border-bottom:2px solid #111;width:20%;text-align:right;">Thành tiền</th>
                        </tr></thead><tbody>${rows}</tbody>
                    </table>
                    <div style="margin-left:auto;width:60%;font-size:13px;line-height:2;">
                        <div style="display:flex;justify-content:space-between;"><span>Tổng cộng:</span><b>${this.money(total)}</b></div>
                        <div style="display:flex;justify-content:space-between;"><span>Đã thanh toán:</span><b style="color:#15803d;">${this.money(paid)}</b></div>
                        <div style="display:flex;justify-content:space-between;border-top:2px solid #111;font-size:15px;"><span>CÒN LẠI:</span><b style="color:#b45309;">${this.money(remaining)}</b></div>
                    </div>
                    <div style="text-align:center;margin-top:18px;font-size:12px;color:#475569;font-style:italic;">Cảm ơn Quý khách đã tin tưởng và lựa chọn ${e(storeName)}!</div>`;
            } else if (kind === 'delivery') {
                title = sys.delivery_title || 'PHIẾU XUẤT KHO KIÊM BIÊN BẢN GIAO HÀNG';
                const showUnit = sys.delivery_show_unit !== false;
                const showSerial = sys.delivery_show_serial !== false && items.some(it => it.serial_number);
                const rows = items.map((it, i) => `
                    <tr>
                        <td style="padding:8px;border-bottom:1px solid #ccc;text-align:center;">${i + 1}</td>
                        <td style="padding:8px;border-bottom:1px solid #ccc;"><b style="font-size:13px;">${e(it.product_name)}</b>${it.sku ? `<br><small style="color:#555">SKU: ${e(it.sku)}</small>` : ''}</td>
                        ${showSerial ? `<td style="padding:8px;border-bottom:1px solid #ccc;text-align:center;font-size:11px;text-transform:uppercase;">${e(it.serial_number || '')}</td>` : ''}
                        <td style="padding:8px;border-bottom:1px solid #ccc;text-align:center;font-size:14px;font-weight:bold;">${Number(it.quantity) || 0}</td>
                        ${showUnit ? `<td style="padding:8px;border-bottom:1px solid #ccc;text-align:center;">${unitOf(it)}</td>` : ''}
                        <td style="padding:8px;border-bottom:1px solid #ccc;font-size:11px;color:#555;">${e(it.note || 'Mới 100%')}</td>
                    </tr>`).join('');
                const sign = [sys.delivery_sign_receiver || 'NGƯỜI NHẬN HÀNG', sys.delivery_sign_deliverer || 'NGƯỜI GIAO HÀNG', sys.delivery_sign_warehouse || 'THỦ KHO XUẤT', sys.delivery_sign_accountant || 'KẾ TOÁN DUYỆT'];
                body = `
                    <div style="border:1px solid #000;border-radius:6px;padding:12px;margin-bottom:14px;line-height:1.55;font-size:13px;">
                        <b>Khách hàng:</b> ${e(o.customer_name || 'Khách lẻ')}<br>
                        <b>Người nhận:</b> ${e(receiver)}${receiverPhone ? ' · ' + e(receiverPhone) : ''}<br>
                        ${o.customer_address ? `<b>Địa chỉ:</b> ${e(o.customer_address)}<br>` : ''}
                        <b>Vận chuyển:</b> ${e(o.delivery_company || 'Tự vận chuyển')} - TX: ${e(o.driver_name || '___')} - BS: ${e(plate || '___')}
                        ${o.shipping_note ? `<br><b>Ghi chú:</b> ${e(o.shipping_note)}` : ''}
                    </div>
                    <table style="width:100%;border-collapse:collapse;border:1px solid #000;font-size:13px;margin-bottom:20px;">
                        <thead><tr style="background:#f1f5f9;">
                            <th style="padding:8px;border-bottom:2px solid #000;width:7%">STT</th>
                            <th style="padding:8px;border-bottom:2px solid #000;text-align:left;">Tên thiết bị / Sản phẩm</th>
                            ${showSerial ? '<th style="padding:8px;border-bottom:2px solid #000;width:18%">Serial / IMEI</th>' : ''}
                            <th style="padding:8px;border-bottom:2px solid #000;width:12%">Số lượng</th>
                            ${showUnit ? '<th style="padding:8px;border-bottom:2px solid #000;width:10%">ĐVT</th>' : ''}
                            <th style="padding:8px;border-bottom:2px solid #000;width:18%">Tình trạng</th>
                        </tr></thead><tbody>${rows}</tbody>
                    </table>
                    <div style="display:grid;grid-template-columns:repeat(4,1fr);text-align:center;font-size:12px;gap:8px;margin-top:24px;">
                        ${sign.map(s => `<div><b>${e(s)}</b><br><small>(Ký và ghi rõ họ tên)</small><br><br><br><br></div>`).join('')}
                    </div>`;
            } else { // label
                title = 'PHIẾU GỬI HÀNG';
                const summary = items.slice(0, 6).map(it => `${Number(it.quantity) || 0}x ${e(it.product_name)}`).join('<br>') + (items.length > 6 ? `<br>… và ${items.length - 6} mặt hàng khác` : '');
                body = `
                    <div style="border:2px solid #111;border-radius:8px;padding:14px;margin-bottom:12px;font-size:13px;line-height:1.7;">
                        <div style="font-size:11px;font-weight:bold;color:#64748b;letter-spacing:.06em;">NGƯỜI NHẬN</div>
                        <div style="font-size:20px;font-weight:900;">${e(receiver)}</div>
                        ${receiverPhone ? `<div style="font-size:18px;font-weight:bold;">☎ ${e(receiverPhone)}</div>` : ''}
                        ${o.customer_address ? `<div style="font-size:15px;">📍 ${e(o.customer_address)}</div>` : ''}
                    </div>
                    <div style="border:1px solid #111;border-radius:8px;padding:12px;margin-bottom:12px;font-size:13px;line-height:1.7;">
                        <div style="font-size:11px;font-weight:bold;color:#64748b;letter-spacing:.06em;">HÀNG HÓA</div>
                        ${summary}
                    </div>
                    <div style="display:flex;gap:12px;margin-bottom:12px;">
                        <div style="flex:1;border:1px solid #111;border-radius:8px;padding:12px;font-size:13px;line-height:1.7;">
                            <div style="font-size:11px;font-weight:bold;color:#64748b;letter-spacing:.06em;">VẬN CHUYỂN</div>
                            ${e(o.delivery_company || 'Xe công ty')}<br>Tài xế: ${e(o.driver_name || '___')}<br>Biển số: ${e(plate || '___')}
                        </div>
                        <div style="flex:1;border:2px solid #b45309;background:#fffbeb;border-radius:8px;padding:12px;text-align:center;">
                            <div style="font-size:11px;font-weight:bold;color:#b45309;letter-spacing:.06em;">THU HỘ (COD)</div>
                            <div style="font-size:26px;font-weight:900;color:#b45309;margin-top:6px;">${this.money(remaining)}</div>
                        </div>
                    </div>
                    ${o.shipping_note ? `<div style="font-size:12px;color:#475569;font-style:italic;">Ghi chú: ${e(o.shipping_note)}</div>` : ''}`;
            }

            return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
                * { box-sizing: border-box; }
                body { margin:0; background:#fff; font-family:"Times New Roman", serif; color:#000; }
                #slip-sheet { width:820px; padding:30px; background:#fff; }
            </style></head><body><div id="slip-sheet">
                ${head}
                <div style="text-align:center;margin-bottom:14px;">
                    <div style="font-size:21px;font-weight:bold;text-transform:uppercase;">${e(title)}</div>
                    <div style="font-size:13px;margin-top:4px;">Mã đơn: <b>${e(o.order_code)}</b> | ${dateStr}</div>
                </div>
                ${body}
            </div></body></html>`;
        },

        async renderSlipBlob(kind, order) {
            const sys = await this.getStoreSettings();
            const h2c = await this.ensureHtml2Canvas();

            const attempt = async noImages => {
                const iframe = document.createElement('iframe');
                iframe.style.cssText = 'position:fixed;left:-10000px;top:0;width:880px;height:1400px;border:0;opacity:0;pointer-events:none;';
                document.body.appendChild(iframe);
                try {
                    const doc = iframe.contentWindow.document;
                    doc.open(); doc.write(this.buildSlipHtml(kind, order, sys, { noImages })); doc.close();
                    await Promise.all(Array.from(doc.images).map(im => im.complete ? null : new Promise(r => { im.onload = im.onerror = r; })));
                    if (doc.fonts && doc.fonts.ready) { try { await doc.fonts.ready; } catch (e) { /* ignore */ } }
                    await new Promise(r => setTimeout(r, 120));
                    const el = doc.getElementById('slip-sheet');
                    const canvas = await h2c(el, { scale: 2, useCORS: true, backgroundColor: '#ffffff', windowWidth: 880 });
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
        /* KHO TÀI LIỆU KỸ THUẬT & CATALOG SẢN PHẨM                       */
        /* ============================================================== */
        openTechnicalDocsModal() {
            const modal = document.getElementById('zcrm-modal-tech-docs');
            if (!modal) return;
            modal.classList.remove('hidden');
            this.state.currentTechCategory = 'all';
            const q = document.getElementById('zcrm-tech-search');
            if (q) { q.value = ''; setTimeout(() => q.focus(), 80); }
            const only = document.getElementById('zcrm-tech-onlydocs');
            if (only) only.checked = true;
            this.loadTechCategories();
            this.loadTechDocs('', 'all');
        },

        closeTechnicalDocsModal() {
            const modal = document.getElementById('zcrm-modal-tech-docs');
            if (modal) modal.classList.add('hidden');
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
                return `<button type="button" data-cat="${this.esc(cat)}" onclick="window.ZaloCRM.filterTechDocsCategory(this.dataset.cat)" class="zcrm-tech-cat-btn px-2.5 py-1.5 rounded-xl shrink-0 whitespace-nowrap ${on ? 'bg-teal-600 text-white font-bold' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}">${this.esc(label)}${extra}</button>`;
            };
            box.innerHTML = chip('all', 'Tất cả') + (this.state.techCategories || []).map(c => chip(c.category, c.category, c.with_docs ? ` <span class="opacity-70 font-normal">${c.with_docs}</span>` : '')).join('');
        },

        async loadTechDocs(search = '', category = 'all', append = false) {
            const box = document.getElementById('zcrm-tech-docs-list');
            const seq = this._techSeq = (this._techSeq || 0) + 1;
            if (!append) {
                this.state.techOffset = 0;
                if (box) box.innerHTML = '<div class="py-16 text-center text-slate-400 text-xs"><i class="fas fa-spinner fa-spin mr-1"></i>Đang tải danh mục tài liệu & sản phẩm...</div>';
            }
            try {
                const params = new URLSearchParams();
                if (search) params.append('search', search);
                if (category && category !== 'all') params.append('category', category);
                if (document.getElementById('zcrm-tech-onlydocs')?.checked) params.append('onlyDocs', '1');
                if (append) params.append('offset', String(this.state.techOffset || 0));
                const res = await this.api(`/products/technical-docs?${params.toString()}`);
                if (seq !== this._techSeq) return; // đã có yêu cầu mới hơn
                const items = res.items || [];
                // Chưa có sản phẩm nào đính kèm tài liệu khớp → tự bỏ lọc "Chỉ SP có tài liệu" để vẫn thấy sản phẩm
                const onlyEl = document.getElementById('zcrm-tech-onlydocs');
                if (!append && !items.length && onlyEl && onlyEl.checked) {
                    onlyEl.checked = false;
                    this.state.techAutoRelaxed = true;
                    return this.loadTechDocs(search, category, false);
                }
                this.state.techDocs = append ? (this.state.techDocs || []).concat(items) : items;
                this.state.techOffset = this.state.techDocs.length;
                this.state.techHasMore = !!res.hasMore;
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

        renderTechDocsList() {
            const box = document.getElementById('zcrm-tech-docs-list');
            if (!box) return;
            if (!this.state.techDocs.length) {
                const only = document.getElementById('zcrm-tech-onlydocs')?.checked;
                box.innerHTML = `<div class="py-16 text-center text-slate-400 text-xs space-y-1">
                    <i class="fas fa-folder-open text-3xl text-slate-300"></i>
                    <p class="font-bold text-slate-600">Không tìm thấy sản phẩm phù hợp</p>
                    ${only ? '<p>Thử bỏ tích <b>"Chỉ SP có tài liệu"</b> để xem cả sản phẩm chưa cập nhật tài liệu.</p>' : ''}
                </div>`;
                return;
            }

            const docBtn = (p, type, label, icon, color, url) => `
                <div class="inline-flex items-center rounded-xl bg-${color}-50 border border-${color}-200 overflow-hidden">
                    <button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${Number(p.id)}, '${type}', this)" class="px-2.5 py-1.5 text-[11px] font-bold text-${color}-800 hover:bg-${color}-100 transition flex items-center gap-1 cursor-pointer" title="Gửi ${label} cho khách qua Zalo"><i class="fas ${icon} text-${color}-600"></i> ${label}</button>
                    <button type="button" data-url="${this.esc(url)}" data-name="${this.esc(label + ' - ' + p.product_name)}" onclick="window.ZaloCRM.handleOpenPdf(this)" class="px-2 py-1.5 border-l border-${color}-200 hover:bg-${color}-100 text-${color}-700 text-[11px] cursor-pointer" title="Xem trước"><i class="fas fa-eye"></i></button>
                </div>`;

            box.innerHTML = this.state.techDocs.map(p => {
                const count = [p.has_datasheet, p.has_cocq, p.has_manual, p.has_catalog].filter(Boolean).length;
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
                                <span class="text-[10px] ${count ? 'text-emerald-600' : 'text-slate-400'} font-bold">${count ? count + ' tài liệu' : 'Chưa có tài liệu'}</span>
                            </div>
                            <h4 class="font-bold text-xs sm:text-sm text-slate-800 leading-snug mt-1">${this.esc(p.product_name)}</h4>
                        </div>
                    </div>
                    <div class="flex items-center gap-1.5 flex-wrap pt-2.5 mt-2.5 border-t border-slate-100">
                        ${count >= 2 ? `<button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${Number(p.id)}, 'bundle', this)" class="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-black text-[11px] flex items-center gap-1.5 shadow-sm transition active:scale-95 cursor-pointer"><i class="fas fa-paper-plane"></i> Gửi trọn bộ (${count})</button>` : ''}
                        ${p.has_datasheet ? docBtn(p, 'datasheet', 'Datasheet', 'fa-file-pdf', 'emerald', p.doc_datasheet) : ''}
                        ${p.has_cocq ? docBtn(p, 'cocq', 'CO/CQ', 'fa-certificate', 'blue', p.doc_cocq) : ''}
                        ${p.has_manual ? docBtn(p, 'manual', 'HDSD', 'fa-book-open', 'purple', p.doc_manual) : ''}
                        ${p.has_catalog ? docBtn(p, 'catalog', 'Catalog', 'fa-book', 'amber', p.doc_catalog) : ''}
                        ${p.has_image ? `<button type="button" onclick="window.ZaloCRM.sendTechnicalDoc(${Number(p.id)}, 'image', this)" class="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-teal-50 text-slate-700 border border-slate-200 font-bold text-[11px] flex items-center gap-1 transition cursor-pointer"><i class="fas fa-image text-teal-600"></i> Ảnh SP</button>` : ''}
                        ${!count && !p.has_image ? '<span class="text-[11px] text-slate-400 italic">Chưa có tài liệu &mdash; bổ sung tại Quản lý sản phẩm</span>' : ''}
                    </div>
                </div>`;
            }).join('') + (this.state.techHasMore ? `<div class="py-2 text-center"><button type="button" onclick="window.ZaloCRM.loadMoreTechDocs()" class="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer">Xem thêm sản phẩm</button></div>` : '');
        },

        async sendTechnicalDoc(productId, docType, btn) {
            const conv = this.state.currentConv;
            if (!conv) return window.ZaloCRM.toastAuto('Vui lòng chọn một hội thoại khách hàng trước khi gửi tài liệu!');
            const cust = this.state.currentCustomer || {};
            const orig = btn ? btn.innerHTML : '';
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang gửi...'; }
            try {
                await this.api(`/customers/${cust.id}/send-technical-doc`, {
                    method: 'POST',
                    body: { conversationId: conv.id, productId, docType }
                });
                // Giữ modal mở để gửi tiếp nhiều tài liệu cho khách
                this.showToast(docType === 'bundle' ? 'Đã gửi trọn bộ hồ sơ sản phẩm cho khách' : 'Đã gửi tài liệu cho khách', 'success');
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

            listEl.innerHTML = items.map(c => {
                const isChecked = this.state.shareSelectedConvIds.has(c.conversation_id);
                return `
                    <div onclick="window.ZaloCRM.toggleShareTarget('${c.conversation_id}')" class="p-2 rounded-xl border ${isChecked ? 'border-blue-500 bg-blue-50/70' : 'border-slate-100 bg-white hover:bg-slate-50'} flex items-center justify-between transition cursor-pointer select-none">
                        <div class="flex items-center gap-2.5 min-w-0 flex-1 mr-2">
                            <div class="relative shrink-0">
                                <img src="${c.customer_avatar || 'https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(c.customer_name)}" class="w-8 h-8 rounded-full object-cover border border-slate-200">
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
        }
    };

    window.ZaloCRM = ZaloCRM;
    // Tự động kích hoạt khi module được tải vào main-content
    ZaloCRM.init();
})();
