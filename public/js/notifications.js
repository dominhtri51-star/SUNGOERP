/**
 * =========================================================================
 * SUNGO ERP - REAL-TIME NOTIFICATIONS & GLOBAL ZALO-STYLE CALL ENGINE (VPS 24/7)
 * Hỗ trợ:
 *  - Kết nối SSE 24/7 không tự ngắt (Dedicated VPS Mode, tự khôi phục tức thì)
 *  - Màn hình Đổ Chuông Cuộc Gọi Đến Toàn Cục (hiện ở MỌI màn hình ERP như Zalo)
 *  - Tích hợp FCM Android Native / APNs iOS / Browser Web Push
 *  - Nút Bật/Tắt Thông Báo & Chuông Zalo CRM riêng trên từng máy (chống trùng Zalo gốc)
 * =========================================================================
 */

window.__sungoGlobalCallSignals = window.__sungoGlobalCallSignals || {};

window.modNotifications = {
    notifications: [],
    unreadCount: 0,
    isMuted: false,
    activeFilter: 'ALL',
    eventSource: null,
    sseReconnectAttempts: 0,
    sseReconnectTimer: null,
    lastSseActivityAt: 0,
    sseWatchdogTimer: null,
    pollingTimer: null,
    isPanelOpen: false,
    audioCtx: null,
    audioEl: null,
    isAudioUnlocked: false,
    globalIncomingCall: null,
    globalRingTimer: null,
    globalRingTimeout: null,

    isCallBusy: function() {
        const m = window.modWorkplace;
        return !!(this.globalIncomingCall || (m && (m.activeCall || m.incomingCall)));
    },

    // =====================================================================
    // CỜ BẬT / TẮT THÔNG BÁO & CHUÔNG ZALO CRM TRÊN THIẾT BỊ NÀY
    // (Tránh xung đột khi máy nhân viên đã đăng nhập trùng App Zalo gốc)
    // =====================================================================
    isZaloDeviceEnabled: function() {
        try {
            const v = localStorage.getItem('sungo_zalo_device_push');
            if (v === 'false') return false;
            if (v === 'true') return true;
        } catch (e) {}
        return true;
    },

    toggleZaloDevicePush: async function(forceState) {
        const nextVal = typeof forceState === 'boolean' ? forceState : !this.isZaloDeviceEnabled();
        try {
            localStorage.setItem('sungo_zalo_device_push', nextVal ? 'true' : 'false');
        } catch (e) {}

        // Đồng bộ xuống tầng Native Android ngay lập tức (chặn/mở thông báo Zalo ở cả màn hình khóa)
        try {
            if (window.SungoAndroidHost && typeof window.SungoAndroidHost.setZaloPushEnabled === 'function') {
                window.SungoAndroidHost.setZaloPushEnabled(nextVal);
            }
        } catch (e) {}

        // Nếu đang reo chuông cuộc gọi Zalo mà người dùng bấm TẮT -> tắt chuông ngay
        if (!nextVal && this.globalIncomingCall && this.globalIncomingCall.source === 'zalo_crm') {
            this.dismissGlobalIncomingCall();
        }

        this.syncZaloToggleUI();
        await this.syncZaloPreferenceToServer(nextVal);

        const msg = nextVal
            ? '📱 Đã BẬT thông báo & chuông Zalo CRM trên máy này.'
            : '📵 Đã TẮT thông báo & chuông Zalo CRM trên máy này (Tránh trùng App Zalo gốc).';
        if (window.ZaloCRM && typeof window.ZaloCRM.showToast === 'function' && document.getElementById('zalo-crm-container')) {
            window.ZaloCRM.showToast(msg, nextVal ? 'success' : 'info');
        } else {
            this.showQuickBanner(msg, nextVal);
        }
        return nextVal;
    },

    showQuickBanner: function(message, isPositive) {
        const container = document.getElementById('notif-toast-container');
        if (!container) return;
        const id = 'quick-zalo-pref-' + Date.now();
        const el = document.createElement('div');
        el.id = id;
        el.className = 'w-full max-w-sm bg-slate-900/95 backdrop-blur-md text-white rounded-2xl px-4 py-3 shadow-2xl border ' +
            (isPositive ? 'border-blue-500/50' : 'border-amber-500/40') +
            ' flex items-center gap-3 text-xs font-bold pointer-events-auto';
        el.innerHTML = `<i class="fas ${isPositive ? 'fa-bell text-blue-400' : 'fa-bell-slash text-amber-400'} text-sm"></i><span class="flex-1">${message}</span>`;
        container.appendChild(el);
        setTimeout(() => this.dismissToast(id), 3800);
    },

    getNativeFcmToken: function() {
        try {
            if (window.SungoAndroidHost && typeof window.SungoAndroidHost.getFcmToken === 'function') {
                const t = window.SungoAndroidHost.getFcmToken();
                if (t && String(t).trim().length > 20) return String(t).trim();
            }
        } catch (e) {}
        return '';
    },

    syncNativePushToken: async function(overrideToken) {
        try {
            const fcmToken = overrideToken || this.getNativeFcmToken();
            if (!fcmToken) return;
            await fetch('/api/notifications/fcm-register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    token: fcmToken,
                    platform: 'android',
                    device_name: navigator.userAgent.includes('Android') ? 'SUNGO Android App' : 'Android Device',
                    zalo_push_enabled: this.isZaloDeviceEnabled()
                })
            });
        } catch (e) {}
    },

    detectClientPlatform: function() {
        if (window.SungoAndroidHost || (window.SungoIOS && window.SungoIOS.platform === 'android') || /Android/i.test(navigator.userAgent || '')) {
            return 'android';
        }
        if ((window.SungoIOS && (window.SungoIOS.isNative || window.SungoIOS.supportsNativeVoIP)) || /iPhone|iPad|iPod/i.test(navigator.userAgent || '')) {
            return 'ios';
        }
        return 'web';
    },

    syncZaloPreferenceToServer: async function(enabled) {
        try {
            const fcmToken = this.getNativeFcmToken();
            const platform = this.detectClientPlatform();
            let endpoint = '';
            try {
                if ('serviceWorker' in navigator) {
                    const reg = await navigator.serviceWorker.getRegistration();
                    const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
                    if (sub && sub.endpoint) endpoint = sub.endpoint;
                }
            } catch (_) {}

            await fetch('/api/notifications/zalo-preference', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    enabled: Boolean(enabled),
                    platform,
                    fcm_token: fcmToken || undefined,
                    endpoint: endpoint || undefined
                })
            });
        } catch (e) {}
    },

    injectZaloDrawerToggleIfNeeded: function() {
        if (document.getElementById('notif-zalo-device-row')) return;
        const drawer = document.getElementById('notif-drawer');
        if (!drawer) return;
        const permBtn = document.getElementById('btn-notif-push-perm');
        const anchorBar = permBtn ? permBtn.parentElement : drawer.children[1];
        if (!anchorBar || !anchorBar.parentElement) return;

        const row = document.createElement('div');
        row.id = 'notif-zalo-device-row';
        row.className = 'px-3.5 py-2.5 bg-slate-900/90 border-b border-slate-800/80 flex items-center justify-between gap-2.5';
        row.innerHTML = `
            <div class="min-w-0">
                <div class="text-[11px] font-extrabold text-white flex items-center gap-1.5">
                    <i class="fas fa-comments text-sky-400"></i>
                    <span>Chuông & Push Zalo CRM trên máy này</span>
                </div>
                <p class="text-[10px] text-slate-400 truncate">Tắt nút này nếu máy đang đăng nhập trùng App Zalo gốc</p>
            </div>
            <button id="notif-drawer-zalo-btn" type="button" onclick="window.modNotifications.toggleZaloDevicePush()" class="px-2.5 py-1.5 rounded-xl text-[11px] font-black transition shrink-0 cursor-pointer active:scale-95"></button>
        `;
        anchorBar.insertAdjacentElement('afterend', row);
    },

    syncZaloToggleUI: function() {
        this.injectZaloDrawerToggleIfNeeded();
        const enabled = this.isZaloDeviceEnabled();

        // 1. Nút trên Topbar phân hệ Zalo CRM
        const zBtn = document.getElementById('zcrm-device-push-btn');
        const zIcon = document.getElementById('zcrm-device-push-icon');
        const zText = document.getElementById('zcrm-device-push-text');
        if (zBtn) {
            if (enabled) {
                zBtn.className = 'px-2.5 py-1.5 sm:py-2 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-700 font-bold text-xs shadow-2xs transition flex items-center gap-1.5 active:scale-95 cursor-pointer shrink-0';
                if (zIcon) zIcon.className = 'fas fa-bell text-blue-600 text-sm';
                if (zText) zText.innerText = 'Push Zalo: BẬT';
            } else {
                zBtn.className = 'px-2.5 py-1.5 sm:py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-800 font-bold text-xs shadow-2xs transition flex items-center gap-1.5 active:scale-95 cursor-pointer shrink-0';
                if (zIcon) zIcon.className = 'fas fa-bell-slash text-amber-600 text-sm';
                if (zText) zText.innerText = 'Push Zalo: TẮT (Tránh trùng)';
            }
        }

        // 2. Nút trong Khay Chuông Thông Báo Hệ Thống
        const dBtn = document.getElementById('notif-drawer-zalo-btn');
        if (dBtn) {
            if (enabled) {
                dBtn.className = 'px-3 py-1.5 rounded-xl text-[11px] font-black bg-sky-500/20 text-sky-300 border border-sky-400/40 hover:bg-sky-500/30 transition shrink-0 cursor-pointer';
                dBtn.innerHTML = '<i class="fas fa-check-circle mr-1"></i> ĐANG BẬT';
            } else {
                dBtn.className = 'px-3 py-1.5 rounded-xl text-[11px] font-black bg-slate-800 text-amber-300 border border-amber-500/30 hover:bg-slate-700 transition shrink-0 cursor-pointer';
                dBtn.innerHTML = '<i class="fas fa-power-off mr-1"></i> ĐÃ TẮT';
            }
        }
    },

    // =====================================================================
    // 1. KHỞI TẠO HỆ THỐNG THÔNG BÁO & CUỘC GỌI 24/7 (VPS MODE)
    // =====================================================================
    init: async function() {
        if (window.__notifInitialized) return;
        let hasSession = !!(localStorage.getItem('sungo_token') || localStorage.getItem('sungo_user'));
        if (!hasSession && typeof window.__sungoRehydrateSession === 'function') {
            // WebView vừa bị xoá bộ nhớ: khôi phục phiên từ cookie native trước khi bật SSE/cuộc gọi
            try { hasSession = !!(await window.__sungoRehydrateSession()); } catch (_) {}
        }
        if (!hasSession || window.__notifInitialized) return;
        window.__notifInitialized = true;

        try {
            if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
                navigator.serviceWorker.controller.postMessage({ type: 'SET_AUTH_STATE', loggedIn: true });
            }
        } catch (e) {}

        try {
            this.isMuted = localStorage.getItem('sungo_notif_muted') === 'true';
        } catch (e) {
            this.isMuted = false;
        }

        try {
            this.audioEl = new Audio('/audio/chime.wav');
            this.audioEl.preload = 'auto';
        } catch (e) {}

        // Đồng bộ trạng thái nút Bật/Tắt Zalo trên máy & đăng ký FCM Native nếu đang chạy trong App Android
        try {
            if (window.SungoAndroidHost && typeof window.SungoAndroidHost.setZaloPushEnabled === 'function') {
                window.SungoAndroidHost.setZaloPushEnabled(this.isZaloDeviceEnabled());
            }
        } catch (_) {}

        window.addEventListener('sungo:native-fcm-token', (ev) => {
            const tok = ev && ev.detail && ev.detail.token;
            if (tok) this.syncNativePushToken(tok);
        });
        window.addEventListener('sungo:native-open-call', (ev) => {
            if (ev && ev.detail) {
                this.openIncomingCallFromNative(ev.detail);
            }
        });

        this.updateSoundToggleUI();
        this.syncZaloToggleUI();
        this.syncNativePushToken();
        // Đồng bộ ngay cờ TẮT Zalo đã lưu trong máy lên server (fix các máy iOS/Android đã bấm tắt từ bản cũ nhưng DB chưa cập nhật)
        if (!this.isZaloDeviceEnabled()) {
            this.syncZaloPreferenceToServer(false);
        }

        // Kết nối SSE 24/7 không ngắt
        this.connectSSE();
        this.startSseWatchdog();

        await this.fetchNotifications();
        this.startPolling();

        // Mở khóa Web Audio trên mọi tương tác đầu tiên
        const unlockAudio = async () => {
            try {
                const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
                if (AudioCtxClass) {
                    if (!this.audioCtx) this.audioCtx = new AudioCtxClass();
                    if (this.audioCtx.state === 'suspended') await this.audioCtx.resume();
                    if (this.audioCtx.state === 'running') this.isAudioUnlocked = true;
                }
            } catch (e) {}
            try {
                if (this.audioEl && !this.isAudioUnlocked) {
                    this.audioEl.volume = 0.001;
                    const p = this.audioEl.play();
                    if (p && typeof p.then === 'function') {
                        p.then(() => {
                            this.audioEl.pause();
                            this.audioEl.currentTime = 0;
                            this.audioEl.volume = 1.0;
                            this.isAudioUnlocked = true;
                        }).catch(() => {});
                    }
                }
            } catch (e) {}
        };

        ['click', 'touchstart', 'touchend', 'pointerdown', 'keydown'].forEach(evt => {
            window.addEventListener(evt, unlockAudio, { passive: true });
        });

        // Khi mở khóa máy / chuyển lại app / có mạng lại -> kiểm tra & nối lại SSE tức thì (0ms delay)
        const ensureLiveConnection = () => {
            if (this.audioCtx && this.audioCtx.state === 'suspended') {
                try { this.audioCtx.resume(); } catch (_) {}
            }
            if (!this.eventSource || this.eventSource.readyState === 2) {
                this.sseReconnectAttempts = 0;
                this.connectSSE();
                this.fetchUnreadCount();
            }
        };

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') ensureLiveConnection();
        });
        window.addEventListener('online', ensureLiveConnection);
        window.addEventListener('focus', ensureLiveConnection);

        // Kiểm tra nếu mở từ Màn hình khóa cuộc gọi đến (?incoming_call_id=... hoặc #workplace?incoming_call_id=...)
        this.checkStartupCallDeepLink();

        console.log('🔔 [Notifications VPS 24/7] Hệ thống thông báo & cuộc gọi toàn cục đã sẵn sàng!');
    },

    // =====================================================================
    // 2. KẾT NỐI SERVER-SENT EVENTS (SSE) LIÊN TỤC 24/7 TRÊN VPS
    // =====================================================================
    connectSSE: function() {
        if (this.sseReconnectTimer) {
            clearTimeout(this.sseReconnectTimer);
            this.sseReconnectTimer = null;
        }
        if (this.eventSource) {
            try { this.eventSource.close(); } catch (e) {}
            this.eventSource = null;
        }

        let token = localStorage.getItem('sungo_token');
        if (!token) {
            try {
                const u = JSON.parse(localStorage.getItem('sungo_user') || '{}');
                token = u.token || '';
            } catch (e) {}
        }
        if (!token) return;

        const sseUrl = '/api/notifications/stream?token=' + encodeURIComponent(token);
        try {
            this.eventSource = new EventSource(sseUrl);
            this.lastSseActivityAt = Date.now();

            this.eventSource.onopen = () => {
                this.sseReconnectAttempts = 0;
                this.lastSseActivityAt = Date.now();
            };

            this.eventSource.addEventListener('notification', (e) => {
                this.lastSseActivityAt = Date.now();
                try {
                    const notif = JSON.parse(e.data);
                    this.onNotificationReceived(notif);
                } catch (parseErr) {
                    console.error('[Notifications] Lỗi parse SSE:', parseErr);
                }
            });

            // Lắng nghe tín hiệu cuộc gọi toàn cục (Nội bộ Workplace & Khách gọi Zalo CRM)
            this.eventSource.addEventListener('call_signal', (e) => {
                this.lastSseActivityAt = Date.now();
                try {
                    const signal = JSON.parse(e.data);
                    window.dispatchEvent(new CustomEvent('sungo:call-signal', { detail: signal }));
                    this.handleGlobalCallSignal(signal);
                } catch (parseErr) {
                    console.error('[Notifications] Lỗi parse call_signal:', parseErr);
                }
            });

            // Lắng nghe tin nhắn Zalo CRM thời gian thực ở mọi màn hình
            this.eventSource.addEventListener('zalo_crm_message', (e) => {
                this.lastSseActivityAt = Date.now();
                try {
                    const zMsg = JSON.parse(e.data);
                    this.onZaloCrmRealtimeMessage(zMsg);
                } catch (parseErr) {}
            });

            this.eventSource.addEventListener('workplace_message', (e) => {
                this.lastSseActivityAt = Date.now();
                try {
                    const wpMsg = JSON.parse(e.data);
                    window.dispatchEvent(new CustomEvent('sungo:workplace-realtime-msg', { detail: wpMsg }));
                    if (window.modWorkplace && typeof window.modWorkplace.handleRealtimeWorkplaceMessage === 'function') {
                        window.modWorkplace.handleRealtimeWorkplaceMessage(wpMsg);
                    }
                } catch (parseErr) {}
            });

            this.eventSource.addEventListener('workplace_channels_refresh', () => {
                this.lastSseActivityAt = Date.now();
                try {
                    if (window.modWorkplace && typeof window.modWorkplace.loadChannels === 'function') {
                        window.modWorkplace.loadChannels();
                    }
                } catch (_) {}
            });

            this.eventSource.addEventListener('fb_fanpage_event', (e) => {
                this.lastSseActivityAt = Date.now();
                try {
                    const fbEvt = JSON.parse(e.data);
                    window.dispatchEvent(new CustomEvent('sungo:fb-fanpage-event', { detail: fbEvt }));
                    if (typeof window.updateFbFanpageSidebarBadge === 'function' && typeof fbEvt.unread_conversations === 'number') {
                        window.updateFbFanpageSidebarBadge(fbEvt.unread_conversations);
                    }
                    if (window.fbfpApp && typeof window.fbfpApp.handleRealtimeIncomingEvent === 'function') {
                        window.fbfpApp.handleRealtimeIncomingEvent(fbEvt);
                    }
                } catch (_) {}
            });

            this.eventSource.addEventListener('user_avatar_updated', (e) => {
                this.lastSseActivityAt = Date.now();
                try {
                    const data = JSON.parse(e.data);
                    window.dispatchEvent(new CustomEvent('sungo:user-avatar-updated', { detail: data }));
                    if (window.modWorkplace && typeof window.modWorkplace.handleAvatarUpdated === 'function') {
                        window.modWorkplace.handleAvatarUpdated(data);
                    }
                    const sungoUserStr = localStorage.getItem('sungo_user') || localStorage.getItem('currentUser');
                    if (sungoUserStr) {
                        const currentUser = JSON.parse(sungoUserStr);
                        if (currentUser && String(currentUser.id) === String(data.user_id)) {
                            currentUser.avatar_url = data.avatar_url;
                            localStorage.setItem('sungo_user', JSON.stringify(currentUser));
                            if (typeof window.updateCurrentUserAvatar === 'function') {
                                window.updateCurrentUserAvatar(data.avatar_url);
                            }
                        }
                    }
                } catch (_) {}
            });

            this.eventSource.onerror = () => {
                if (this.eventSource) {
                    try { this.eventSource.close(); } catch (e) {}
                    this.eventSource = null;
                }
                const delay = Math.min(5000, 1000 * Math.pow(1.6, Math.min(this.sseReconnectAttempts++, 4)));
                this.sseReconnectTimer = setTimeout(() => this.connectSSE(), delay);
            };
        } catch (e) {
            console.warn('[Notifications] Không mở được EventSource:', e.message);
        }
    },

    startSseWatchdog: function() {
        if (this.sseWatchdogTimer) clearInterval(this.sseWatchdogTimer);
        this.sseWatchdogTimer = setInterval(() => {
            if (!localStorage.getItem('sungo_token') && !localStorage.getItem('sungo_user')) return;
            if (!this.eventSource || this.eventSource.readyState === 2) {
                this.connectSSE();
            }
        }, 15000);
    },

    startPolling: function() {
        if (this.pollingTimer) clearInterval(this.pollingTimer);
        this.pollingTimer = setInterval(() => {
            this.fetchUnreadCount();
        }, 45000);
    },

    // =====================================================================
    // 3. MÀN HÌNH ĐỔ CHUÔNG CUỘC GỌI ĐẾN TOÀN CỤC (KIỂU ZALO LIQUID GLASS)
    // =====================================================================
    handleGlobalCallSignal: function(signal) {
        if (!signal) return;

        // A. Lưu bộ đệm WebRTC SDP Offer & ICE Candidates ngay cả khi modWorkplace chưa nạp
        if (signal.signal_type === 'WEBRTC_SIGNAL' && signal.call_id && signal.signal) {
            if (!window.__sungoGlobalCallSignals[signal.call_id]) {
                window.__sungoGlobalCallSignals[signal.call_id] = { offer: null, candidates: [] };
            }
            if (signal.signal.type === 'OFFER' && signal.signal.sdp) {
                window.__sungoGlobalCallSignals[signal.call_id].offer = signal.signal.sdp;
            } else if (signal.signal.candidate) {
                window.__sungoGlobalCallSignals[signal.call_id].candidates.push(signal.signal.candidate);
            }
            if (window.modWorkplace && typeof window.modWorkplace.handleCallSignal === 'function') {
                window.modWorkplace.handleCallSignal(signal);
            }
            return;
        }

        // B. Cuộc gọi từ khách hàng Zalo CRM -> Kiểm tra cờ chống xung đột App Zalo gốc trên máy này
        if (signal.signal_type === 'ZALO_INCOMING_CALL' || signal.source === 'zalo_crm') {
            if (!this.isZaloDeviceEnabled()) return;
            this.showGlobalIncomingCall(signal);
            return;
        }

        // C. Cuộc gọi kết thúc hoặc đã được trả lời/từ chối ở máy khác -> Tắt ngay màn hình chuông toàn cục
        if (signal.signal_type === 'CALL_ENDED' || signal.signal_type === 'CALL_RESPONDED') {
            if (this.globalIncomingCall && this.globalIncomingCall.call_id === signal.call_id) {
                this.dismissGlobalIncomingCall();
            }
            if (window.modWorkplace && typeof window.modWorkplace.handleCallSignal === 'function') {
                window.modWorkplace.handleCallSignal(signal);
            }
            return;
        }

        // D. Cuộc gọi nội bộ SUNGO Workplace (1-1 hoặc Nhóm)
        if (signal.signal_type === 'INCOMING_CALL') {
            // Trên iOS App Native (v1.2+), Apple CallKit + Native WebRTC tự xử lý toàn bộ cuộc gọi đến.
            // Không hiện overlay HTML của WebView đè lên CallKit để tránh xung đột AVAudioSession gây mất tiếng.
            if (window.SungoIOS && window.SungoIOS.supportsNativeVoIP) {
                return;
            }
            const onWorkplaceScreen = document.body && document.body.getAttribute('data-module') === 'workplace';
            const wpModalExists = !!document.getElementById('wp-incoming-call-modal');
            if (onWorkplaceScreen && wpModalExists && window.modWorkplace && typeof window.modWorkplace.handleCallSignal === 'function') {
                window.modWorkplace.handleCallSignal(signal);
                return;
            }
            // Đang đứng ở bất kỳ màn hình nào khác -> Bung màn hình cuộc gọi đến toàn cục kiểu Zalo!
            this.showGlobalIncomingCall(signal);
            return;
        }

        if (window.modWorkplace && typeof window.modWorkplace.handleCallSignal === 'function') {
            window.modWorkplace.handleCallSignal(signal);
        }
    },

    ensureGlobalCallOverlayDOM: function() {
        let overlay = document.getElementById('sungo-global-incoming-call');
        if (overlay) return overlay;

        overlay = document.createElement('div');
        overlay.id = 'sungo-global-incoming-call';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;display:none;align-items:center;justify-content:center;background:radial-gradient(circle at 50% 25%, rgba(15,35,66,0.96) 0%, rgba(5,10,20,0.98) 100%);backdrop-filter:blur(22px);-webkit-backdrop-filter:blur(22px);padding:20px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;user-select:none;';
        overlay.innerHTML = `
            <style>
                @keyframes sungoCallPulse {
                    0% { transform: scale(0.92); opacity: 0.85; }
                    75% { transform: scale(1.55); opacity: 0; }
                    100% { transform: scale(1.55); opacity: 0; }
                }
                .sungo-call-ring-1, .sungo-call-ring-2 {
                    position: absolute; inset: -14px; border-radius: 9999px;
                    border: 2px solid rgba(52, 211, 153, 0.55);
                    animation: sungoCallPulse 2s infinite cubic-bezier(0.215, 0.61, 0.355, 1);
                }
                .sungo-call-ring-2 { animation-delay: 0.95s; }
            </style>
            <div style="width:100%;max-width:380px;border-radius:32px;background:linear-gradient(160deg,rgba(255,255,255,0.11),rgba(255,255,255,0.03));border:1px solid rgba(255,255,255,0.18);box-shadow:0 30px 70px rgba(0,0,0,0.65);padding:34px 26px 30px;text-align:center;color:#fff;position:relative;overflow:hidden;">
                <div id="sgc-source-pill" style="display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:0.6px;text-transform:uppercase;background:rgba(16,185,129,0.18);border:1px solid rgba(52,211,153,0.4);color:#6ee7b7;margin-bottom:26px;">
                    <span style="width:7px;height:7px;border-radius:99px;background:#34d399;display:inline-block;"></span>
                    <span id="sgc-source-text">CUỘC GỌI ĐẾN NỘI BỘ</span>
                </div>

                <div style="position:relative;width:108px;height:108px;margin:0 auto 22px;">
                    <div id="sgc-ring-1" class="sungo-call-ring-1"></div>
                    <div id="sgc-ring-2" class="sungo-call-ring-2"></div>
                    <div id="sgc-avatar-box" style="position:relative;width:108px;height:108px;border-radius:9999px;background:linear-gradient(135deg,#0ea5e9,#10b981);display:flex;align-items:center;justify-content:center;font-size:34px;font-weight:900;color:#fff;box-shadow:0 14px 35px rgba(16,185,129,0.35);border:3px solid rgba(255,255,255,0.28);overflow:hidden;">
                        SG
                    </div>
                </div>

                <h2 id="sgc-caller-name" style="font-size:23px;font-weight:900;margin:0 0 6px;letter-spacing:-0.3px;line-height:1.25;">Đồng nghiệp SUNGO</h2>
                <p id="sgc-caller-sub" style="font-size:13px;color:#cbd5e1;margin:0 0 8px;font-weight:600;">Đang gọi thoại cho bạn...</p>
                <p id="sgc-call-desc" style="font-size:12px;color:#94a3b8;margin:0 0 32px;">Bấm Trả lời để kết nối âm thanh trực tiếp</p>

                <div style="display:flex;align-items:center;justify-content:space-around;gap:20px;padding:0 12px;">
                    <div style="display:flex;flex-direction:column;align-items:center;gap:9px;">
                        <button id="sgc-btn-reject" type="button" onclick="window.modNotifications.rejectGlobalIncomingCall()" style="width:68px;height:68px;border-radius:9999px;border:none;background:linear-gradient(135deg,#ef4444,#dc2626);color:#fff;font-size:22px;display:flex;align-items:center;justify-content:center;box-shadow:0 12px 28px rgba(239,68,68,0.45);cursor:pointer;">
                            <i class="fas fa-phone-slash"></i>
                        </button>
                        <span id="sgc-reject-label" style="font-size:12px;font-weight:700;color:#fca5a5;">Từ chối</span>
                    </div>

                    <div style="display:flex;flex-direction:column;align-items:center;gap:9px;">
                        <button id="sgc-btn-accept" type="button" onclick="window.modNotifications.answerGlobalIncomingCall()" style="width:74px;height:74px;border-radius:9999px;border:none;background:linear-gradient(135deg,#10b981,#059669);color:#fff;font-size:24px;display:flex;align-items:center;justify-content:center;box-shadow:0 14px 32px rgba(16,185,129,0.5);cursor:pointer;">
                            <i class="fas fa-phone-volume"></i>
                        </button>
                        <span id="sgc-accept-label" style="font-size:12px;font-weight:800;color:#6ee7b7;">Trả lời ngay</span>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        return overlay;
    },

    showGlobalIncomingCall: function(signal) {
        if (!signal) return;
        const isZalo = signal.source === 'zalo_crm' || signal.signal_type === 'ZALO_INCOMING_CALL';

        // Nếu đang có cuộc gọi nội bộ khác thì báo BUSY cho người gọi thứ 2
        if (!isZalo && ((this.globalIncomingCall && this.globalIncomingCall.call_id !== signal.call_id) || (window.modWorkplace && window.modWorkplace.activeCall))) {
            if (signal.caller && signal.caller.id) {
                fetch('/api/workplace/calls/respond', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ call_id: signal.call_id, action: 'BUSY', caller_id: signal.caller.id })
                }).catch(() => {});
            }
            return;
        }

        this.globalIncomingCall = signal;
        const overlay = this.ensureGlobalCallOverlayDOM();

        const callerName = (signal.caller && (signal.caller.full_name || signal.caller.username)) || signal.caller_name || 'Đồng nghiệp';
        const callerSub = isZalo
            ? ((signal.caller && signal.caller.role) || 'Khách gọi qua Zalo CRM')
            : (signal.channel_name ? `Nhóm: ${signal.channel_name}` : ((signal.caller && signal.caller.role) || 'Đồng nghiệp SUNGO'));
        const initials = String(callerName).trim().split(/\s+/).slice(-2).map(w => w[0] || '').join('').toUpperCase() || 'SG';

        const pill = document.getElementById('sgc-source-pill');
        const pillText = document.getElementById('sgc-source-text');
        const avatarBox = document.getElementById('sgc-avatar-box');
        const nameEl = document.getElementById('sgc-caller-name');
        const subEl = document.getElementById('sgc-caller-sub');
        const descEl = document.getElementById('sgc-call-desc');
        const acceptLabel = document.getElementById('sgc-accept-label');
        const rejectLabel = document.getElementById('sgc-reject-label');

        if (isZalo) {
            if (pill) pill.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:0.6px;text-transform:uppercase;background:rgba(14,165,233,0.22);border:1px solid rgba(56,189,248,0.5);color:#7dd3fc;margin-bottom:26px;';
            if (pillText) pillText.innerText = 'KHÁCH GỌI ZALO CRM';
            if (avatarBox) avatarBox.style.background = 'linear-gradient(135deg,#0284c7,#2563eb)';
            if (descEl) descEl.innerText = signal.body || 'Khách hàng đang gọi vào Zalo kết nối CRM';
            if (acceptLabel) acceptLabel.innerText = 'Mở Chat Zalo';
            if (rejectLabel) rejectLabel.innerText = 'Tắt chuông';
        } else {
            if (pill) pill.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:0.6px;text-transform:uppercase;background:rgba(16,185,129,0.18);border:1px solid rgba(52,211,153,0.4);color:#6ee7b7;margin-bottom:26px;';
            if (pillText) pillText.innerText = signal.call_type === 'GROUP' ? 'CUỘC GỌI NHÓM SUNGO' : 'CUỘC GỌI THOẠI NỘI BỘ';
            if (avatarBox) avatarBox.style.background = 'linear-gradient(135deg,#0ea5e9,#10b981)';
            if (descEl) descEl.innerText = 'Đang đổ chuông... Bấm Trả lời để đàm thoại ngay';
            if (acceptLabel) acceptLabel.innerText = 'Trả lời ngay';
            if (rejectLabel) rejectLabel.innerText = 'Từ chối';
        }

        if (nameEl) nameEl.innerText = callerName;
        if (subEl) subEl.innerText = callerSub;
        if (avatarBox) {
            const avatarUrl = signal.caller && signal.caller.avatar_url;
            if (avatarUrl && /^https?:\/\/|^\//.test(avatarUrl)) {
                avatarBox.innerHTML = `<img src="${avatarUrl}" style="width:100%;height:100%;object-fit:cover;" onerror="this.parentNode.innerText='${initials}'">`;
            } else {
                avatarBox.innerText = initials;
            }
        }

        overlay.style.display = 'flex';
        this.startGlobalRingtone();

        // Hiển thị thêm thông báo OS nếu cửa sổ đang thu nhỏ trên máy tính
        if (document.hidden) {
            this.showBrowserNotification({
                id: signal.call_id,
                title: `📞 ${callerName} đang gọi cho bạn`,
                body: callerSub,
                link: isZalo ? `#zalo-crm?conv_id=${encodeURIComponent(signal.conversation_id || '')}` : `#workplace?incoming_call_id=${encodeURIComponent(signal.call_id)}`
            });
        }

        if (this.globalRingTimeout) clearTimeout(this.globalRingTimeout);
        this.globalRingTimeout = setTimeout(() => {
            if (this.globalIncomingCall && this.globalIncomingCall.call_id === signal.call_id) {
                this.dismissGlobalIncomingCall();
            }
        }, 45000);
    },

    startGlobalRingtone: function() {
        this.stopGlobalRingtone();

        const playBurst = async () => {
            if (!this.globalIncomingCall) return;
            if (typeof navigator !== 'undefined' && navigator.vibrate) {
                try { navigator.vibrate([500, 200, 500]); } catch (_) {}
            }
            if (this.isMuted) return;
            try {
                const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtxClass) return;
                if (!this.audioCtx) this.audioCtx = new AudioCtxClass();
                if (this.audioCtx.state === 'suspended') await this.audioCtx.resume();
                if (this.audioCtx.state !== 'running') return;

                const ctx = this.audioCtx;
                const now = ctx.currentTime;
                // Giai điệu chuông điện thoại trong trẻo kiểu Zalo / Modern VoIP
                const notes = [
                    [587.33, 0.00, 0.16],
                    [739.99, 0.16, 0.16],
                    [880.00, 0.32, 0.22],
                    [1174.66, 0.56, 0.36]
                ];
                notes.forEach(([freq, offset, dur]) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'sine';
                    osc.frequency.setValueAtTime(freq, now + offset);
                    gain.gain.setValueAtTime(0.001, now + offset);
                    gain.gain.exponentialRampToValueAtTime(0.42, now + offset + 0.025);
                    gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(now + offset);
                    osc.stop(now + offset + dur);
                });
            } catch (_) {}
        };

        playBurst();
        this.globalRingTimer = setInterval(playBurst, 2200);
    },

    stopGlobalRingtone: function() {
        if (this.globalRingTimer) {
            clearInterval(this.globalRingTimer);
            this.globalRingTimer = null;
        }
        if (this.globalRingTimeout) {
            clearTimeout(this.globalRingTimeout);
            this.globalRingTimeout = null;
        }
        if (typeof navigator !== 'undefined' && navigator.vibrate) {
            try { navigator.vibrate(0); } catch (_) {}
        }
    },

    dismissGlobalIncomingCall: function() {
        this.stopGlobalRingtone();
        this.globalIncomingCall = null;
        const overlay = document.getElementById('sungo-global-incoming-call');
        if (overlay) overlay.style.display = 'none';
    },

    rejectGlobalIncomingCall: function() {
        const call = this.globalIncomingCall;
        this.dismissGlobalIncomingCall();
        if (!call) return;

        const isZalo = call.source === 'zalo_crm' || call.signal_type === 'ZALO_INCOMING_CALL';
        if (!isZalo && call.call_id) {
            fetch('/api/workplace/calls/respond', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    call_id: call.call_id,
                    action: 'REJECT',
                    caller_id: call.caller ? call.caller.id : null
                })
            }).catch(() => {});
        }
    },

    answerGlobalIncomingCall: async function() {
        const call = this.globalIncomingCall;
        this.dismissGlobalIncomingCall();
        if (!call) return;

        const isZalo = call.source === 'zalo_crm' || call.signal_type === 'ZALO_INCOMING_CALL';
        if (isZalo) {
            await this.openZaloConversationDeepLink(call.conversation_id, call.customer_id);
            return;
        }

        await this.connectWorkplaceCallById(call.call_id, true, call);
    },

    openZaloConversationDeepLink: async function(convId, customerId) {
        if (convId) window.__zcrm_open_conv_id = convId;
        if (customerId) window.__zcrm_open_customer_id = customerId;

        if (window.ZaloCRM && !window.ZaloCRM._destroyed && document.getElementById('zalo-crm-container')) {
            if (convId && typeof window.ZaloCRM.selectConversation === 'function') {
                window.ZaloCRM.selectConversation(convId, customerId);
                return;
            }
        }
        const targetHash = `#zalo-crm${convId ? '?conv_id=' + encodeURIComponent(convId) : ''}`;
        window.location.hash = targetHash;
        if (typeof window.loadModule === 'function') {
            await window.loadModule('zalo-crm');
        }
    },

    connectWorkplaceCallById: async function(callId, autoAnswer = true, cachedSignal = null) {
        if (!callId) return;

        if (!window.modWorkplace || document.body.getAttribute('data-module') !== 'workplace' || !document.getElementById('wp-incoming-call-modal')) {
            window.location.hash = '#workplace';
            if (typeof window.loadModule === 'function') {
                try { await window.loadModule('workplace'); } catch (_) {}
            }
        }

        // Đợi modWorkplace sẵn sàng trong tối đa 4 giây
        for (let i = 0; i < 40; i++) {
            if (window.modWorkplace && typeof window.modWorkplace.handleCallFromNotification === 'function') {
                break;
            }
            await new Promise(r => setTimeout(r, 100));
        }

        if (!window.modWorkplace) return;

        // Bơm SDP Offer & ICE Candidates đã lưu đệm toàn cục sang modWorkplace
        const buffered = window.__sungoGlobalCallSignals[callId];
        if (buffered) {
            if (buffered.offer && !window.modWorkplace._pendingOffer) {
                window.modWorkplace._pendingOffer = buffered.offer;
            }
            if (Array.isArray(buffered.candidates) && buffered.candidates.length > 0) {
                window.modWorkplace._pendingCandidates = (window.modWorkplace._pendingCandidates || []).concat(buffered.candidates);
            }
        }

        if (cachedSignal && autoAnswer && typeof window.modWorkplace.respondToCall === 'function') {
            window.modWorkplace.incomingCall = cachedSignal;
            await window.modWorkplace.respondToCall('ACCEPT');
        } else if (typeof window.modWorkplace.handleCallFromNotification === 'function') {
            await window.modWorkplace.handleCallFromNotification(callId, autoAnswer);
        }
    },

    openIncomingCallFromNative: async function(detail) {
        if (!detail) return;
        const { call_id, auto_answer, source, conversation_id, customer_id } = detail;
        if (source === 'zalo_crm') {
            if (!this.isZaloDeviceEnabled()) return;
            await this.openZaloConversationDeepLink(conversation_id, customer_id);
            return;
        }
        if (call_id) {
            await this.connectWorkplaceCallById(call_id, auto_answer !== false && auto_answer !== '0');
        }
    },

    checkStartupCallDeepLink: function() {
        try {
            const searchParams = new URLSearchParams(window.location.search || '');
            const hashStr = window.location.hash || '';
            const hashQuery = hashStr.includes('?') ? hashStr.split('?')[1] : '';
            const hashParams = new URLSearchParams(hashQuery);

            const callId = searchParams.get('incoming_call_id') || hashParams.get('incoming_call_id');
            const autoAns = (searchParams.get('auto_answer') || hashParams.get('auto_answer')) === '1';
            const source = searchParams.get('source') || hashParams.get('source') || 'workplace';
            const convId = searchParams.get('conv_id') || hashParams.get('conv_id');

            if (source === 'zalo_crm' && convId) {
                setTimeout(() => this.openZaloConversationDeepLink(convId), 400);
                return;
            }
            if (callId) {
                if (window.history && window.history.replaceState) {
                    const cleanHash = hashStr.split('?')[0] || '#workplace';
                    window.history.replaceState(null, '', window.location.pathname + cleanHash);
                }
                setTimeout(() => this.connectWorkplaceCallById(callId, autoAns), 400);
            }
        } catch (_) {}
    },

    // =====================================================================
    // 4. TIN NHẮN ZALO CRM THỜI GIAN THỰC TOÀN CỤC (CÓ KIỂM TRA CỜ BẬT/TẮT)
    // =====================================================================
    onZaloCrmRealtimeMessage: function(zMsg) {
        if (!zMsg || !this.isZaloDeviceEnabled()) return;
        if (typeof window.canViewModule === 'function' && !window.canViewModule('zalo-crm')) return;

        // Nếu đang đứng ngay trong tab Zalo CRM thì module ZaloCRM đã tự hiển thị tin nhắn rồi
        const onZaloTab = document.body && document.body.getAttribute('data-module') === 'zalo-crm' && !document.hidden;
        if (onZaloTab) return;

        const pseudoNotif = {
            id: 'zcrm-' + (zMsg.id || Date.now()),
            type: 'ZALO_CRM',
            title: zMsg.title || '💬 Tin nhắn Zalo mới',
            body: zMsg.body || '',
            link: zMsg.link || '#zalo-crm',
            data: { module: 'zalo-crm', conversation_id: zMsg.conversation_id, customer_id: zMsg.customer_id },
            created_at: zMsg.created_at || new Date().toISOString()
        };

        this.playChime();
        this.showToast(pseudoNotif);
        this.showBrowserNotification(pseudoNotif);
    },

    // 5. Xử lý khi nhận được thông báo hệ thống mới
    onNotificationReceived: function(notif) {
        if (!notif || !notif.id) return;
        if (!localStorage.getItem('sungo_token') && !localStorage.getItem('sungo_user')) return;

        const isFanpageNotif = (notif.data && notif.data.module === 'fb-fanpage') || String(notif.link || '').startsWith('#fb-fanpage');
        const isZaloNotif = (notif.data && notif.data.module === 'zalo-crm') || String(notif.link || '').startsWith('#zalo-crm');
        if (isZaloNotif && !this.isZaloDeviceEnabled()) return;

        if (typeof window.canViewModule === 'function') {
            if (notif.link && String(notif.link).startsWith('#')) {
                const targetMod = String(notif.link).replace(/^#/, '').split('?')[0].trim();
                if (targetMod && !window.canViewModule(targetMod)) return;
            }
            if (isFanpageNotif && !window.canViewModule('fb-fanpage')) return;
            if (notif.type === 'MESSAGE' && !isFanpageNotif && !isZaloNotif && !window.canViewModule('workplace')) return;
            if (notif.type === 'ORDER' && !window.canViewModule('order-history') && !window.canViewModule('sale-orders')) return;
            if (notif.type === 'QUOTATION' && !window.canViewModule('boq-list') && !window.canViewModule('sale-boq')) return;
        }
        if (isFanpageNotif) {
            try {
                window.dispatchEvent(new CustomEvent('sungo:fb-fanpage-notification', { detail: notif }));
                if (typeof window.updateFbFanpageSidebarBadge === 'function' && notif.data && typeof notif.data.unread_conversations === 'number') {
                    window.updateFbFanpageSidebarBadge(notif.data.unread_conversations);
                }
                if (window.fbfpApp && typeof window.fbfpApp.handleRealtimeIncomingEvent === 'function' && notif.data) {
                    window.fbfpApp.handleRealtimeIncomingEvent(notif.data);
                }
            } catch (e) {}
        }

        if (notif.type === 'MESSAGE' && !isFanpageNotif && !isZaloNotif) {
            try {
                window.dispatchEvent(new CustomEvent('sungo:workplace-message', { detail: notif }));
            } catch (e) {}
            if (window.modWorkplace && typeof window.modWorkplace.handleIncomingMessageNotification === 'function') {
                try {
                    window.modWorkplace.handleIncomingMessageNotification(notif);
                } catch (e) {}
            }
        }

        const exists = this.notifications.some(n => n.id === notif.id);
        if (!exists) {
            this.notifications.unshift(notif);
            this.unreadCount = (this.unreadCount || 0) + 1;
            this.updateBadgeUI();
            this.renderNotificationList();
        }

        this.playChime();
        this.showToast(notif);
        this.showBrowserNotification(notif);
    },

    fetchNotifications: async function() {
        try {
            const res = await fetch('/api/notifications?limit=50&t=' + Date.now());
            const json = await res.json();
            if (json.success && Array.isArray(json.data)) {
                this.notifications = json.data;
                this.unreadCount = typeof json.unread_count === 'number' ? json.unread_count : 0;
                this.updateBadgeUI();
                this.renderNotificationList();
            }
        } catch (e) {
            console.warn('[Notifications] Không thể tải danh sách thông báo:', e.message);
        }
    },

    fetchUnreadCount: async function() {
        try {
            const res = await fetch('/api/notifications/unread-count?t=' + Date.now());
            const json = await res.json();
            if (json.success && typeof json.unread_count === 'number') {
                const oldCount = this.unreadCount;
                this.unreadCount = json.unread_count;
                this.updateBadgeUI();
                if (json.unread_count > oldCount) {
                    this.fetchNotifications();
                }
            }
        } catch (e) {}
    },

    playChime: async function() {
        if (this.isMuted) return false;

        if (typeof navigator !== 'undefined' && navigator.vibrate) {
            try { navigator.vibrate([160, 80, 160]); } catch (e) {}
        }

        let audioPlayed = false;

        if (this.audioEl) {
            try {
                this.audioEl.currentTime = 0;
                this.audioEl.volume = 1.0;
                const p = this.audioEl.play();
                if (p && typeof p.then === 'function') {
                    await p;
                    audioPlayed = true;
                } else {
                    audioPlayed = true;
                }
            } catch (e) {
                audioPlayed = false;
            }
        }

        try {
            const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
            if (AudioCtxClass) {
                if (!this.audioCtx) this.audioCtx = new AudioCtxClass();
                if (this.audioCtx.state === 'suspended') {
                    await this.audioCtx.resume();
                }
                if (this.audioCtx.state === 'running') {
                    this.synthesizeBellChime(this.audioCtx);
                    audioPlayed = true;
                }
            }
        } catch (e) {}

        return audioPlayed;
    },

    synthesizeBellChime: function(ctx) {
        if (!ctx) return;
        const now = ctx.currentTime;

        const playTone = (freq, startTime, duration, peakGain) => {
            try {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(freq, startTime);
                gain.gain.setValueAtTime(0.001, startTime);
                gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.02);
                gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(startTime);
                osc.stop(startTime + duration);
            } catch (err) {}
        };

        playTone(739.99, now, 0.45, 0.45);
        playTone(987.77, now + 0.12, 0.55, 0.60);
        playTone(1318.51, now + 0.24, 0.70, 0.70);
    },

    testSound: async function() {
        if (this.isMuted) {
            this.toggleMute();
        }
        await this.playChime();
        if (window.showToast) {
            window.showToast('success', '🔔 Đang phát thử chuông thông báo!');
        } else {
            alert('🔔 Đang phát thử chuông thông báo!');
        }
    },

    toggleMute: function() {
        this.isMuted = !this.isMuted;
        try {
            localStorage.setItem('sungo_notif_muted', String(this.isMuted));
        } catch (e) {}
        this.updateSoundToggleUI();
        if (!this.isMuted) {
            this.playChime();
        }
    },

    updateSoundToggleUI: function() {
        const btn = document.getElementById('btn-toggle-notif-sound');
        if (btn) {
            if (this.isMuted) {
                btn.innerHTML = '<i class="fas fa-volume-mute text-red-400"></i> <span class="hidden sm:inline">Âm: Tắt</span>';
                btn.title = 'Đang tắt chuông thông báo (Bấm để Bật)';
                btn.classList.add('bg-red-500/10', 'text-red-400', 'border', 'border-red-500/30');
                btn.classList.remove('bg-slate-800', 'text-slate-300');
            } else {
                btn.innerHTML = '<i class="fas fa-volume-up text-emerald-400"></i> <span class="hidden sm:inline">Âm: Bật</span>';
                btn.title = 'Đang bật chuông thông báo (Bấm để Tắt)';
                btn.classList.remove('bg-red-500/10', 'text-red-400', 'border', 'border-red-500/30');
                btn.classList.add('bg-slate-800', 'text-slate-300');
            }
        }
    },

    requestBrowserPermission: async function() {
        if (!('Notification' in window)) {
            alert('Thiết bị này sử dụng thông báo gốc của ứng dụng!');
            return;
        }
        try {
            const perm = await Notification.requestPermission();
            this.updateBrowserPermUI();
            if (perm === 'granted') {
                new Notification('🔔 SUNGO ERP', {
                    body: 'Đã kích hoạt thông báo đẩy trình duyệt thành công!',
                    icon: '/icons/icon-192.png'
                });
            }
        } catch (e) {}
    },

    updateBrowserPermUI: function() {
        const btn = document.getElementById('btn-notif-push-perm');
        if (!btn) return;
        if (!('Notification' in window) || window.SungoAndroidHost) {
            btn.classList.add('hidden');
            return;
        }
        if (Notification.permission === 'granted') {
            btn.classList.add('hidden');
        } else {
            btn.classList.remove('hidden');
        }
    },

    showBrowserNotification: function(notif) {
        if (!('Notification' in window) || Notification.permission !== 'granted') return;
        if (!document.hidden) return;
        try {
            const sysNotif = new Notification(notif.title || 'Thông báo mới từ SUNGO ERP', {
                body: notif.body || '',
                icon: '/icons/icon-192.png',
                badge: '/icons/icon-192.png',
                silent: false,
                tag: 'sungo-notif-' + notif.id
            });
            sysNotif.onclick = () => {
                window.focus();
                sysNotif.close();
                if (notif.link) {
                    this.navigate(notif.id, notif.link);
                }
            };
        } catch (e) {}
    },

    showToast: function(notif) {
        const container = document.getElementById('notif-toast-container');
        if (!container) return;

        let iconBg = 'bg-blue-500 text-white';
        let iconClass = 'fas fa-comments';
        let badgeText = 'Tin Nhắn';

        const isFanpage = (notif.data && notif.data.module === 'fb-fanpage') || String(notif.link || '').startsWith('#fb-fanpage');
        const isZalo = notif.type === 'ZALO_CRM' || (notif.data && notif.data.module === 'zalo-crm') || String(notif.link || '').startsWith('#zalo-crm');
        if (isZalo) {
            iconBg = 'bg-sky-500 text-white';
            iconClass = 'fas fa-comment-dots';
            badgeText = '💬 Zalo CRM';
        } else if (isFanpage) {
            iconBg = 'bg-[#1877f2] text-white';
            iconClass = 'fa-brands fa-facebook-f';
            badgeText = (notif.data && notif.data.conv_type === 'COMMENT') ? '💭 Bình Luận Fanpage' : '💬 Tin Nhắn Fanpage';
        } else if (notif.type === 'ORDER') {
            iconBg = 'bg-emerald-500 text-white';
            iconClass = 'fas fa-boxes-packing';
            badgeText = 'Đơn Hàng Mới';
        } else if (notif.type === 'QUOTATION') {
            iconBg = 'bg-amber-500 text-slate-900';
            iconClass = 'fas fa-file-invoice-dollar';
            badgeText = 'Báo Giá Mới';
        } else if (notif.type === 'SYSTEM') {
            iconBg = 'bg-purple-500 text-white';
            iconClass = 'fas fa-bell';
            badgeText = 'Hệ Thống';
        }

        const toastId = 'toast-' + notif.id + '-' + Date.now();
        const toastEl = document.createElement('div');
        toastEl.id = toastId;
        toastEl.className = 'w-full max-w-sm sm:max-w-md bg-slate-900/95 backdrop-blur-md text-white rounded-2xl p-3.5 sm:p-4 shadow-2xl border border-slate-700/80 flex items-start gap-3.5 transform transition-all duration-300 ease-out translate-y-[-20px] opacity-0 pointer-events-auto cursor-pointer group hover:border-amber-400/50';

        const safeTitle = window.escapeHtml ? window.escapeHtml(notif.title) : notif.title;
        const safeBody = window.escapeHtml ? window.escapeHtml(notif.body) : notif.body;
        const linkTarget = String(notif.link || '').replace(/'/g, "\\'");
        const safeIdArg = typeof notif.id === 'number' ? notif.id : `'${String(notif.id).replace(/'/g, "\\'")}'`;

        toastEl.innerHTML = `
            <div class="w-10 h-10 rounded-xl ${iconBg} flex items-center justify-center shrink-0 shadow-md">
                <i class="${iconClass} text-sm"></i>
            </div>
            <div class="flex-1 min-w-0" onclick="window.modNotifications.navigate(${safeIdArg}, '${linkTarget}'); window.modNotifications.dismissToast('${toastId}')">
                <div class="flex items-center gap-2 mb-0.5">
                    <span class="text-[10px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-slate-800 text-amber-400 border border-slate-700">${badgeText}</span>
                    <span class="text-[10px] text-slate-400 font-medium">Vừa xong</span>
                </div>
                <h4 class="text-xs sm:text-sm font-bold text-white tracking-tight leading-snug group-hover:text-amber-400 transition truncate">${safeTitle}</h4>
                <p class="text-[11px] sm:text-xs text-slate-300 mt-0.5 line-clamp-2 leading-relaxed">${safeBody}</p>
                <div class="mt-2 flex items-center gap-2">
                    <span class="text-[11px] font-bold text-amber-400 flex items-center gap-1 group-hover:translate-x-0.5 transition">
                        <span>Xem ngay</span> <i class="fas fa-arrow-right text-[10px]"></i>
                    </span>
                </div>
            </div>
            <button onclick="event.stopPropagation(); window.modNotifications.dismissToast('${toastId}')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition shrink-0" title="Đóng">
                <i class="fas fa-times text-xs"></i>
            </button>
        `;

        container.appendChild(toastEl);
        requestAnimationFrame(() => {
            toastEl.classList.remove('translate-y-[-20px]', 'opacity-0');
            toastEl.classList.add('translate-y-0', 'opacity-100');
        });

        setTimeout(() => {
            this.dismissToast(toastId);
        }, 6500);
    },

    dismissToast: function(toastId) {
        const el = document.getElementById(toastId);
        if (!el) return;
        el.classList.add('opacity-0', 'scale-95');
        setTimeout(() => {
            if (el.parentNode) el.parentNode.removeChild(el);
        }, 300);
    },

    updateBadgeUI: function() {
        const deskBadge = document.getElementById('notif-badge-desktop');
        const mobBadge = document.getElementById('notif-badge-mobile');
        const countText = this.unreadCount > 99 ? '99+' : (this.unreadCount || '');

        [deskBadge, mobBadge].forEach(b => {
            if (!b) return;
            if (this.unreadCount > 0) {
                b.innerText = countText;
                b.classList.remove('hidden');
            } else {
                b.classList.add('hidden');
            }
        });
    },

    togglePanel: function(forceState) {
        const panel = document.getElementById('notif-drawer');
        const backdrop = document.getElementById('notif-backdrop');
        if (!panel) return;

        if (typeof forceState === 'boolean') {
            this.isPanelOpen = forceState;
        } else {
            this.isPanelOpen = !this.isPanelOpen;
        }

        if (this.isPanelOpen) {
            const toastContainer = document.getElementById('notif-toast-container');
            if (toastContainer) toastContainer.innerHTML = '';

            panel.classList.remove('translate-x-full');
            panel.classList.add('translate-x-0');
            if (backdrop) {
                backdrop.classList.remove('hidden');
                setTimeout(() => backdrop.classList.remove('opacity-0'), 10);
            }
            this.updateBrowserPermUI();
            this.syncZaloToggleUI();
            this.renderNotificationList();
        } else {
            panel.classList.add('translate-x-full');
            panel.classList.remove('translate-x-0');
            if (backdrop) {
                backdrop.classList.add('opacity-0');
                setTimeout(() => backdrop.classList.add('hidden'), 300);
            }
        }
    },

    setFilter: function(filter) {
        this.activeFilter = filter || 'ALL';
        const tabs = ['ALL', 'FANPAGE', 'MESSAGE', 'ORDER', 'QUOTATION'];
        tabs.forEach(t => {
            const btn = document.getElementById(`notif-filter-${t.toLowerCase()}`);
            if (!btn) return;
            if (t === this.activeFilter) {
                btn.className = 'px-3 py-1.5 rounded-xl bg-amber-500 text-slate-900 font-bold text-xs shadow-xs transition shrink-0 cursor-pointer';
            } else {
                btn.className = 'px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-medium text-xs transition shrink-0 cursor-pointer';
            }
        });
        this.renderNotificationList();
    },

    renderNotificationList: function() {
        const listEl = document.getElementById('notif-items-list');
        const emptyEl = document.getElementById('notif-empty-state');
        if (!listEl) return;

        let filtered = this.notifications || [];
        if (this.activeFilter === 'FANPAGE') {
            filtered = filtered.filter(n => (n.data && n.data.module === 'fb-fanpage') || String(n.link || '').startsWith('#fb-fanpage'));
        } else if (this.activeFilter !== 'ALL') {
            filtered = filtered.filter(n => n.type === this.activeFilter);
        }

        if (filtered.length === 0) {
            listEl.innerHTML = '';
            if (emptyEl) emptyEl.classList.remove('hidden');
            return;
        }
        if (emptyEl) emptyEl.classList.add('hidden');

        let html = '';
        filtered.forEach(notif => {
            const isRead = Boolean(notif.is_read);
            const isFanpage = (notif.data && notif.data.module === 'fb-fanpage') || String(notif.link || '').startsWith('#fb-fanpage');
            let iconBg = 'bg-blue-500/20 text-blue-400 border border-blue-500/30';
            let iconClass = 'fas fa-comments';
            let typeLabel = 'Tin Nhắn';

            if (isFanpage) {
                iconBg = 'bg-[#1877f2]/20 text-sky-400 border border-[#1877f2]/40';
                iconClass = 'fa-brands fa-facebook-f';
                typeLabel = (notif.data && notif.data.conv_type === 'COMMENT') ? '💭 Bình Luận Fanpage' : '💬 Tin Nhắn Fanpage';
            } else if (notif.type === 'ORDER') {
                iconBg = 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30';
                iconClass = 'fas fa-boxes-packing';
                typeLabel = 'Đơn Hàng Mới';
            } else if (notif.type === 'QUOTATION') {
                iconBg = 'bg-amber-500/20 text-amber-400 border border-amber-500/30';
                iconClass = 'fas fa-file-invoice-dollar';
                typeLabel = 'Báo Giá Mới';
            } else if (notif.type === 'SYSTEM') {
                iconBg = 'bg-purple-500/20 text-purple-400 border border-purple-500/30';
                iconClass = 'fas fa-bell';
                typeLabel = 'Hệ Thống';
            }

            const timeStr = this.formatRelativeTime(notif.created_at);
            const safeTitle = window.escapeHtml ? window.escapeHtml(notif.title) : notif.title;
            const safeBody = window.escapeHtml ? window.escapeHtml(notif.body) : notif.body;
            const linkTarget = String(notif.link || '').replace(/'/g, "\\'");

            html += `
                <div onclick="window.modNotifications.navigate(${notif.id}, '${linkTarget}')" class="p-3.5 sm:p-4 rounded-2xl transition cursor-pointer flex items-start gap-3.5 border ${isRead ? 'bg-slate-900/40 hover:bg-slate-800/60 border-slate-800/80 text-slate-400' : 'bg-slate-800 hover:bg-slate-750 border-slate-700 text-white shadow-xs group'}">
                    <div class="w-10 h-10 rounded-xl ${iconBg} flex items-center justify-center shrink-0">
                        <i class="${iconClass} text-sm"></i>
                    </div>
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center justify-between gap-2 mb-1">
                            <span class="text-[10px] font-black uppercase tracking-wider ${isRead ? 'text-slate-500' : 'text-amber-400'}">${typeLabel}</span>
                            <span class="text-[10px] text-slate-500">${timeStr}</span>
                        </div>
                        <h4 class="text-xs sm:text-sm font-bold ${isRead ? 'text-slate-300' : 'text-white group-hover:text-amber-400'} transition leading-snug line-clamp-1">${safeTitle}</h4>
                        <p class="text-[11px] sm:text-xs text-slate-400 mt-0.5 line-clamp-2 leading-relaxed">${safeBody}</p>
                    </div>
                    ${!isRead ? '<span class="w-2.5 h-2.5 rounded-full bg-amber-400 shrink-0 mt-1 shadow-xs animate-pulse"></span>' : ''}
                </div>
            `;
        });

        listEl.innerHTML = html;
    },

    markAllAsRead: async function() {
        try {
            this.notifications.forEach(n => n.is_read = true);
            this.unreadCount = 0;
            this.updateBadgeUI();
            this.renderNotificationList();
            await fetch('/api/notifications/read-all', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            });
        } catch (e) {}
    },

    navigate: async function(id, link) {
        if (typeof id === 'number') {
            const found = this.notifications.find(n => n.id === id);
            if (found && !found.is_read) {
                found.is_read = true;
                this.unreadCount = Math.max(0, (this.unreadCount || 1) - 1);
                this.updateBadgeUI();
                this.renderNotificationList();
                fetch(`/api/notifications/${id}/read`, { method: 'POST' }).catch(() => {});
            }
        }

        this.togglePanel(false);
        if (!link) return;

        try {
            const parts = link.replace(/^#/, '').split('?');
            const moduleId = parts[0];
            const queryString = parts[1] || '';

            if (moduleId === 'zalo-crm' && queryString) {
                const params = new URLSearchParams(queryString);
                await this.openZaloConversationDeepLink(params.get('conv_id'), params.get('customer_id'));
                return;
            }

            if (moduleId === 'fb-fanpage' && queryString) {
                const params = new URLSearchParams(queryString);
                const convId = params.get('conv_id');
                if (convId) window.__fbfp_pending_conv_id = Number(convId) || convId;
            }

            if (moduleId === 'fb-fanpage' && window.__currentModuleId === 'fb-fanpage' && window.fbfpApp && typeof window.fbfpApp.openConversationFromNotification === 'function') {
                window.location.hash = link;
                window.fbfpApp.openConversationFromNotification(window.__fbfp_pending_conv_id);
                return;
            }

            const found = typeof id === 'number' ? this.notifications.find(n => n.id === id) : null;
            const notifComp = found && found.data && found.data.company_code
                ? String(found.data.company_code).toUpperCase().trim()
                : '';
            if (notifComp && moduleId !== 'workplace' && window.SungoWorkspace && typeof window.SungoWorkspace.switchCompany === 'function' && window.SungoWorkspace.getActiveCode() !== notifComp) {
                await window.SungoWorkspace.switchCompany(notifComp, { openModule: moduleId, queryString });
                return;
            }

            if (typeof window.loadModule === 'function' && moduleId) {
                window.location.hash = link;
                await window.loadModule(moduleId);
            } else {
                window.location.hash = link;
            }
        } catch (e) {
            window.location.hash = link;
        }
    },

    nativeIosCallState: null,
    nativeIosCallTimer: null,

    initNativeIosCallHudBridge: function() {
        if (this._nativeIosCallHudBound) return;
        this._nativeIosCallHudBound = true;

        window.addEventListener('sungo:native-call-state', (e) => {
            this.syncNativeIosCallHud(e && e.detail ? e.detail : null);
        });

        const refreshFromNative = () => {
            if (window.SungoIOS && window.SungoIOS.supportsNativeVoIP && typeof window.SungoIOS.getNativeCallState === 'function') {
                window.SungoIOS.getNativeCallState().then((st) => {
                    this.syncNativeIosCallHud(st || null);
                }).catch(() => {});
            } else if (window.__SUNGO_NATIVE_CALL_STATE__) {
                this.syncNativeIosCallHud(window.__SUNGO_NATIVE_CALL_STATE__);
            }
        };

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') refreshFromNative();
        });
        setTimeout(refreshFromNative, 400);
    },

    ensureNativeIosCallHudDOM: function() {
        let hud = document.getElementById('sungo-ios-native-call-hud');
        if (hud) return hud;
        hud = document.createElement('div');
        hud.id = 'sungo-ios-native-call-hud';
        hud.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top, 0px) + 10px);left:12px;right:12px;z-index:99998;display:none;max-width:440px;margin:0 auto;border-radius:20px;background:rgba(15,23,42,0.94);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border:1px solid rgba(52,211,153,0.42);box-shadow:0 16px 40px rgba(0,0,0,0.45);padding:10px 12px;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;';
        hud.innerHTML = `
            <div style="display:flex;align-items:center;gap:10px;">
                <div style="width:38px;height:38px;border-radius:999px;background:linear-gradient(135deg,#10b981,#0ea5e9);display:flex;align-items:center;justify-content:center;font-size:15px;flex-shrink:0;">
                    <i class="fas fa-phone-volume"></i>
                </div>
                <div style="flex:1;min-width:0;">
                    <div id="sich-name" style="font-size:13px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Cuộc gọi SUNGO</div>
                    <div id="sich-status" style="font-size:11px;font-weight:700;color:#6ee7b7;">Đang kết nối...</div>
                </div>
                <button id="sich-btn-speaker" type="button" onclick="window.modNotifications.toggleNativeIosSpeaker()" title="Loa ngoài" style="width:36px;height:36px;border-radius:999px;border:none;background:rgba(255,255,255,0.14);color:#fff;font-size:14px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
                    <i class="fas fa-volume-up"></i>
                </button>
                <button id="sich-btn-mute" type="button" onclick="window.modNotifications.toggleNativeIosMute()" title="Tắt/Bật mic" style="width:36px;height:36px;border-radius:999px;border:none;background:rgba(255,255,255,0.14);color:#fff;font-size:14px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
                    <i class="fas fa-microphone"></i>
                </button>
                <button id="sich-btn-end" type="button" onclick="window.modNotifications.endNativeIosCall()" title="Kết thúc" style="width:36px;height:36px;border-radius:999px;border:none;background:#ef4444;color:#fff;font-size:14px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
                    <i class="fas fa-phone-slash"></i>
                </button>
            </div>
        `;
        document.body.appendChild(hud);
        return hud;
    },

    syncNativeIosCallHud: function(state) {
        if (!state || !state.active) {
            this.nativeIosCallState = null;
            if (this.nativeIosCallTimer) {
                clearInterval(this.nativeIosCallTimer);
                this.nativeIosCallTimer = null;
            }
            const hud = document.getElementById('sungo-ios-native-call-hud');
            if (hud) hud.style.display = 'none';
            return;
        }
        this.nativeIosCallState = state;
        const hud = this.ensureNativeIosCallHudDOM();
        hud.style.display = 'block';

        const nameEl = document.getElementById('sich-name');
        const statusEl = document.getElementById('sich-status');
        const muteBtn = document.getElementById('sich-btn-mute');
        const spkBtn = document.getElementById('sich-btn-speaker');

        if (nameEl) nameEl.innerText = state.partner_name || 'Đồng nghiệp SUNGO';
        if (muteBtn) {
            muteBtn.style.background = state.is_muted ? '#e11d48' : 'rgba(255,255,255,0.14)';
            muteBtn.innerHTML = state.is_muted ? '<i class="fas fa-microphone-slash"></i>' : '<i class="fas fa-microphone"></i>';
        }
        if (spkBtn) {
            spkBtn.style.background = state.is_speaker ? '#0284c7' : 'rgba(255,255,255,0.14)';
        }

        const updateLabel = () => {
            const st = this.nativeIosCallState;
            if (!st || !statusEl) return;
            const upper = String(st.status || '').toUpperCase();
            if (upper === 'CONNECTED' && st.connected_at_ms) {
                const sec = Math.max(Math.floor((Date.now() - Number(st.connected_at_ms)) / 1000), 0);
                const mm = String(Math.floor(sec / 60)).padStart(2, '0');
                const ss = String(sec % 60).padStart(2, '0');
                statusEl.innerText = `Đang đàm thoại • ${mm}:${ss}`;
            } else if (upper === 'RINGING') {
                statusEl.innerText = 'Đang đổ chuông...';
            } else {
                statusEl.innerText = 'Đang kết nối âm thanh...';
            }
        };
        updateLabel();
        if (!this.nativeIosCallTimer) {
            this.nativeIosCallTimer = setInterval(updateLabel, 1000);
        }
    },

    toggleNativeIosMute: function() {
        const nextMuted = !(this.nativeIosCallState && this.nativeIosCallState.is_muted);
        if (window.SungoIOS && typeof window.SungoIOS.setNativeCallMuted === 'function') {
            window.SungoIOS.setNativeCallMuted(nextMuted).catch(() => {});
        }
    },

    toggleNativeIosSpeaker: function() {
        const nextSpk = !(this.nativeIosCallState && this.nativeIosCallState.is_speaker);
        if (window.SungoIOS && typeof window.SungoIOS.setNativeCallSpeaker === 'function') {
            window.SungoIOS.setNativeCallSpeaker(nextSpk).catch(() => {});
        }
    },

    endNativeIosCall: function() {
        if (window.SungoIOS && typeof window.SungoIOS.endNativeCall === 'function') {
            window.SungoIOS.endNativeCall().catch(() => {});
        }
    },

    formatRelativeTime: function(dateStr) {
        if (!dateStr) return '';
        try {
            const parseFn = window.parseVietnamDate || function(s) {
                if (!s) return new Date();
                let str = String(s).trim();
                if (str.includes(' ') && !str.includes('T')) str = str.replace(' ', 'T');
                if (!str.endsWith('Z') && !/[+-]\d{2}(:?\d{2})?$/.test(str)) str += '+07:00';
                return new Date(str);
            };
            const d = parseFn(dateStr);
            const diff = Math.floor((Date.now() - d.getTime()) / 1000);
            if (diff < 30) return 'Vừa xong';
            if (diff < 60) return `${diff} giây trước`;
            if (diff < 3600) return `${Math.floor(diff / 60)} phút trước`;
            if (diff < 86400) return `${Math.floor(diff / 3600)} giờ trước`;
            if (diff < 604800) return `${Math.floor(diff / 86400)} ngày trước`;
            return window.formatVietnamDate ? window.formatVietnamDate(dateStr) : d.toLocaleDateString('vi-VN');
        } catch (e) {
            return '';
        }
    },

    sendTest: async function(type = 'ORDER') {
        try {
            let title = '📦 Đơn hàng thử nghiệm: DH-' + Math.floor(1000 + Math.random() * 9000);
            let body = 'Khách hàng: Công Ty Năng Lượng Xanh • Tổng: 45.000.000 đ';
            let link = '#order-history';
            if (type === 'MESSAGE') {
                title = '💬 [Phòng Kinh Doanh] Giám Đốc Minh Trí';
                body = 'Chào cả đội ngũ, hôm nay chúng ta có 3 dự án điện mặt trời mái nhà cần chốt sớm!';
                link = '#workplace';
            } else if (type === 'QUOTATION') {
                title = '📑 Báo giá mới: BG-HYB-' + Math.floor(1000 + Math.random() * 9000);
                body = 'Biệt Thự Thảo Điền • Hệ thống Hybrid 15kWp • 235.000.000 đ';
                link = '#boq-list';
            }
            await fetch('/api/notifications/test', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ type, title, body, link })
            });
        } catch (e) {
            alert('Lỗi gửi thông báo test: ' + e.message);
        }
    }
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        window.modNotifications.init();
        window.modNotifications.initNativeIosCallHudBridge();
    });
} else {
    window.modNotifications.init();
    window.modNotifications.initNativeIosCallHudBridge();
}
