/**
 * SUNGO Shop — Cổng Nhà Thầu & Thi Công Toàn Quốc (Tích hợp trực tiếp trong App SUNGO Shop)
 * Tách biệt 100% khỏi SUNGO ERP nội bộ; giao tiếp duy nhất qua /api/portal/contractor/*
 */
(function () {
    const STORAGE_KEY = 'sungo_contractor_token';

    const Hub = {
        state: {
            token: localStorage.getItem(STORAGE_KEY) || null,
            isContractor: false,
            status: 'NONE',
            authMode: null,
            team: null,
            counts: { marketplace_open: 0, my_projects: 0, in_progress: 0 },
            activeTab: 'marketplace',
            marketplace: [],
            myProjects: [],
            totals: { total_agreed: 0, total_paid: 0, total_remaining: 0 },
            selectedProjectId: null,
            selectedDetailTab: 'work',
            searchArea: '',
            sysFilter: 'ALL',
            bidModalProjectId: null,
            activateToken: null
        },

        esc(v) {
            return String(v == null ? '' : v)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        },

        fmt(v) {
            return Math.round(Number(v) || 0).toLocaleString('vi-VN') + ' đ';
        },

        toast(msg, type = 'success') {
            if (typeof window.showToast === 'function') {
                window.showToast(msg, type);
            } else {
                alert(msg);
            }
        },

        getAuthToken() {
            return this.state.token || localStorage.getItem(STORAGE_KEY) || (window.STATE && window.STATE.token) || localStorage.getItem('sungo_portal_token') || null;
        },

        authHeaders(extra = {}) {
            const tk = this.getAuthToken();
            return tk ? { Authorization: 'Bearer ' + tk, ...extra } : { ...extra };
        },

        ensureDom() {
            if (document.getElementById('sungo-contractor-hub-modal')) return;
            const wrap = document.createElement('div');
            wrap.innerHTML = `
              <!-- FULLSCREEN CONTRACTOR HUB MODAL -->
              <div id="sungo-contractor-hub-modal" class="hidden fixed inset-0 z-[70] bg-slate-100 flex flex-col overflow-hidden">
                <header class="bg-gradient-to-r from-slate-900 via-emerald-950 to-teal-900 text-white px-4 py-3.5 shadow-lg shrink-0">
                  <div class="max-w-4xl mx-auto flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2.5 min-w-0">
                      <button type="button" onclick="window.SungoContractorHub.close()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center shrink-0 cursor-pointer" title="Quay lại SUNGO Shop">
                        <i class="fas fa-arrow-left"></i>
                      </button>
                      <div class="min-w-0">
                        <div class="flex items-center gap-1.5">
                          <span class="px-2 py-0.5 rounded-md bg-amber-400 text-slate-950 font-black text-[10px] uppercase">Cổng Nhà Thầu</span>
                          <span id="ch-team-code" class="text-[10px] font-mono text-emerald-300 hidden"></span>
                        </div>
                        <h2 id="ch-header-title" class="text-sm sm:text-base font-black text-white truncate">Đối Tác Thi Công SUNGO</h2>
                      </div>
                    </div>
                    <div id="ch-header-actions" class="flex items-center gap-1.5 shrink-0"></div>
                  </div>
                </header>

                <div id="ch-main-scroll" class="flex-1 overflow-y-auto">
                  <div id="ch-body" class="max-w-4xl mx-auto p-3.5 sm:p-5 pb-16"></div>
                </div>
              </div>

              <!-- MODAL NỘP BÁO GIÁ NHẬN THẦU -->
              <div id="ch-bid-modal" onclick="if(event.target===this) window.SungoContractorHub.closeBidModal()" class="hidden fixed inset-0 z-[80] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
                <div class="bg-white rounded-3xl max-w-md w-full shadow-2xl overflow-hidden" onclick="event.stopPropagation()">
                  <div class="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
                    <h3 id="ch-bid-title" class="text-sm font-black flex items-center gap-2"><i class="fas fa-gavel text-amber-400"></i> Gửi Báo Giá Nhận Thầu</h3>
                    <button type="button" onclick="window.SungoContractorHub.closeBidModal()" class="w-7 h-7 rounded-full bg-white/10 text-white flex items-center justify-center cursor-pointer">&times;</button>
                  </div>
                  <form onsubmit="window.SungoContractorHub.submitBid(event)" class="p-5 space-y-3 text-xs">
                    <p id="ch-bid-sub" class="text-slate-600 bg-slate-50 p-2.5 rounded-xl border border-slate-200"></p>
                    <div>
                      <label class="block font-bold text-slate-700 mb-1">Giá Chào Nhân Công Trọn Gói (VNĐ) *</label>
                      <input type="number" id="ch-bid-price" required min="100000" step="10000" placeholder="VD: 8500000" class="w-full px-3 py-2.5 rounded-xl border-2 border-emerald-300 font-black text-emerald-700 text-base outline-none">
                    </div>
                    <div class="grid grid-cols-3 gap-2">
                      <div>
                        <label class="block font-bold text-slate-700 mb-1">Số thợ</label>
                        <input type="number" id="ch-bid-size" value="4" min="1" class="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold">
                      </div>
                      <div>
                        <label class="block font-bold text-slate-700 mb-1">Số ngày làm</label>
                        <input type="number" id="ch-bid-days" value="2" min="1" class="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold">
                      </div>
                      <div>
                        <label class="block font-bold text-slate-700 mb-1">BH (tháng)</label>
                        <input type="number" id="ch-bid-warr" value="24" min="1" class="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold">
                      </div>
                    </div>
                    <div>
                      <label class="block font-bold text-slate-700 mb-1">Ghi chú &amp; Cam kết thi công</label>
                      <textarea id="ch-bid-note" rows="2" placeholder="VD: Sẵn sàng thi công ngay ngày mai, đủ đồ bảo hộ & đo tiếp địa Fluke..." class="w-full px-3 py-2 rounded-xl border border-slate-300"></textarea>
                    </div>
                    <div class="flex justify-end gap-2 pt-2 border-t">
                      <button type="button" onclick="window.SungoContractorHub.closeBidModal()" class="px-4 py-2 rounded-xl bg-slate-100 font-bold text-slate-700 cursor-pointer">Hủy</button>
                      <button type="submit" id="ch-bid-submit" class="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black cursor-pointer shadow"><i class="fas fa-paper-plane mr-1"></i> Gửi Báo Giá</button>
                    </div>
                  </form>
                </div>
              </div>
            `;
            document.body.appendChild(wrap);
        },

        async init() {
            this.ensureDom();
            await this.checkStatus();

            // Deep-link kích hoạt tài khoản Nhà Thầu từ Zalo: https://shop.sungo.vn/?contractor_activate=<token>
            const params = new URLSearchParams(window.location.search);
            const actToken = params.get('contractor_activate');
            if (actToken) {
                params.delete('contractor_activate');
                const rest = params.toString();
                window.history.replaceState({}, '', window.location.pathname + (rest ? '?' + rest : ''));
                this.state.activateToken = actToken;
                this.open('activate');
            }
        },

        async checkStatus() {
            const tk = this.getAuthToken();
            this._lastCheckedToken = tk || '';
            if (!tk) {
                this.state.isContractor = false;
                this.state.status = 'NONE';
                this.state.team = null;
                this.syncShopBadges();
                return;
            }
            try {
                const res = await fetch('/api/portal/contractor/me', { headers: this.authHeaders() });
                const json = await res.json();
                if (json.success) {
                    this.state.isContractor = Boolean(json.is_contractor);
                    this.state.status = json.status || 'NONE';
                    this.state.authMode = json.auth_mode || null;
                    this.state.team = json.team || null;
                    this.state.counts = json.counts || { marketplace_open: 0, my_projects: 0, in_progress: 0 };
                }
            } catch (_) {}
            this.syncShopBadges();
        },

        syncShopBadges() {
            const curTk = this.getAuthToken() || '';
            if (this._lastCheckedToken !== undefined && this._lastCheckedToken !== curTk) {
                this._lastCheckedToken = curTk;
                this.checkStatus();
                return;
            }
            const btn = document.getElementById('nav-contractor-btn');
            if (btn) {
                const openN = Number(this.state.counts?.marketplace_open || 0);
                const myN = Number(this.state.counts?.in_progress || 0);
                if (this.state.isContractor) {
                    btn.className = 'px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 font-black text-xs border border-amber-300 flex items-center gap-1.5 transition cursor-pointer';
                    btn.innerHTML = `<i class="fas fa-helmet-safety text-amber-600"></i><span class="hidden lg:inline">Thi Công</span>${(openN + myN) > 0 ? `<span class="px-1.5 py-0.2 rounded-full bg-amber-500 text-white text-[10px] font-black">${openN + myN}</span>` : ''}`;
                } else {
                    btn.className = 'px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs border border-slate-200 flex items-center gap-1.5 transition cursor-pointer';
                    btn.innerHTML = `<i class="fas fa-helmet-safety text-emerald-600"></i><span class="hidden lg:inline">Nhà Thầu</span>`;
                }
            }
        },

        async open(initialMode) {
            this.ensureDom();
            document.getElementById('sungo-contractor-hub-modal').classList.remove('hidden');
            document.body.style.overflow = 'hidden';

            if (initialMode === 'activate' && this.state.activateToken) {
                this.renderActivateForm();
                return;
            }

            await this.checkStatus();
            if (this.state.isContractor) {
                if (initialMode === 'my-projects' || initialMode === 'payouts') {
                    this.state.activeTab = initialMode;
                }
                this.state.selectedProjectId = null;
                await this.loadAllContractorData();
                this.renderDashboard();
            } else if (this.state.status === 'PENDING_APPROVAL') {
                this.renderPendingApproval();
            } else {
                this.renderAuthGate(initialMode === 'register' ? 'register' : 'login');
            }
        },

        close() {
            const modal = document.getElementById('sungo-contractor-hub-modal');
            if (modal) modal.classList.add('hidden');
            document.body.style.overflow = '';
        },

        logoutContractor() {
            this.state.token = null;
            localStorage.removeItem(STORAGE_KEY);
            this.state.isContractor = false;
            this.state.status = 'NONE';
            this.state.team = null;
            this.toast('Đã đăng xuất Cổng Nhà Thầu.');
            this.syncShopBadges();
            this.renderAuthGate('login');
        },

        renderActivateForm() {
            document.getElementById('ch-header-title').textContent = 'Kích Hoạt Tài Khoản Nhà Thầu';
            document.getElementById('ch-team-code').classList.add('hidden');
            document.getElementById('ch-header-actions').innerHTML = '';
            document.getElementById('ch-body').innerHTML = `
              <div class="max-w-md mx-auto bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-4">
                <div class="text-center space-y-1.5">
                  <div class="w-14 h-14 mx-auto rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center text-2xl"><i class="fas fa-key"></i></div>
                  <h3 class="text-base font-black text-slate-900">Đặt Mật Khẩu Cổng Nhà Thầu</h3>
                  <p class="text-xs text-slate-500">Thiết lập mật khẩu mới để truy cập Sàn Dự Án &amp; quản lý thi công trên SUNGO Shop.</p>
                </div>
                <form onsubmit="window.SungoContractorHub.submitActivate(event)" class="space-y-3 text-xs">
                  <div>
                    <label class="block font-bold text-slate-700 mb-1">Mật khẩu mới (tối thiểu 6 ký tự)</label>
                    <input type="password" id="ch-act-pw" required minlength="6" placeholder="Nhập mật khẩu..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 outline-none focus:border-emerald-600">
                  </div>
                  <div>
                    <label class="block font-bold text-slate-700 mb-1">Nhập lại mật khẩu</label>
                    <input type="password" id="ch-act-pw2" required minlength="6" placeholder="Xác nhận mật khẩu..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 outline-none focus:border-emerald-600">
                  </div>
                  <p id="ch-act-err" class="hidden text-rose-600 font-bold"></p>
                  <button type="submit" id="ch-act-btn" class="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm shadow cursor-pointer">
                    <i class="fas fa-check-circle mr-1"></i> Kích Hoạt &amp; Vào Sàn Dự Án
                  </button>
                </form>
              </div>
            `;
        },

        async submitActivate(e) {
            e.preventDefault();
            const pw = document.getElementById('ch-act-pw').value;
            const pw2 = document.getElementById('ch-act-pw2').value;
            const err = document.getElementById('ch-act-err');
            if (pw !== pw2) {
                err.textContent = 'Hai lần nhập mật khẩu không khớp.';
                err.classList.remove('hidden');
                return;
            }
            const btn = document.getElementById('ch-act-btn');
            btn.disabled = true;
            try {
                const res = await fetch('/api/portal/contractor/activate', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token: this.state.activateToken, password: pw })
                });
                const json = await res.json();
                if (!json.success) {
                    err.textContent = json.message || 'Không thể kích hoạt.';
                    err.classList.remove('hidden');
                    return;
                }
                this.state.activateToken = null;
                this.state.token = json.token;
                localStorage.setItem(STORAGE_KEY, json.token);
                this.toast(json.message);
                await this.checkStatus();
                await this.loadAllContractorData();
                this.renderDashboard();
            } catch (ex) {
                err.textContent = 'Lỗi kết nối máy chủ.';
                err.classList.remove('hidden');
            } finally {
                btn.disabled = false;
            }
        },

        renderPendingApproval() {
            const t = this.state.team || {};
            document.getElementById('ch-header-title').textContent = t.name || 'Hồ Sơ Đang Chờ Duyệt';
            document.getElementById('ch-team-code').classList.add('hidden');
            document.getElementById('ch-header-actions').innerHTML = '';
            document.getElementById('ch-body').innerHTML = `
              <div class="max-w-lg mx-auto bg-white rounded-3xl border border-amber-300 p-6 shadow-sm text-center space-y-3">
                <div class="w-16 h-16 mx-auto rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center text-3xl"><i class="fas fa-hourglass-half"></i></div>
                <h3 class="text-base font-black text-slate-900">Hồ Sơ Đội Thầu Đang Chờ SUNGO Duyệt</h3>
                <p class="text-xs text-slate-600 leading-relaxed">
                  Đội thầu <strong>${this.esc(t.name)}</strong> (${this.esc(t.phone)}) đã được gửi về Giám đốc SUNGO.<br>
                  Để đảm bảo bảo mật dự án &amp; thông tin khách hàng, Sàn Dự Án sẽ tự động mở khóa ngay sau khi hồ sơ được duyệt.
                </p>
                <div class="flex justify-center gap-2 pt-2">
                  <button type="button" onclick="window.SungoContractorHub.open()" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-bold text-xs cursor-pointer"><i class="fas fa-rotate-right mr-1"></i> Kiểm Tra Lại</button>
                  <button type="button" onclick="window.SungoContractorHub.close()" class="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 font-bold text-xs cursor-pointer">Về Cửa Hàng</button>
                </div>
              </div>
            `;
        },

        renderAuthGate(tab = 'login') {
            document.getElementById('ch-header-title').textContent = 'Cổng Đối Tác & Nhà Thầu SUNGO';
            document.getElementById('ch-team-code').classList.add('hidden');
            document.getElementById('ch-header-actions').innerHTML = '';
            const c = (window.STATE && window.STATE.customer) || null;
            document.getElementById('ch-body').innerHTML = `
              <div class="max-w-lg mx-auto bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
                <div class="bg-gradient-to-br from-emerald-50 via-white to-amber-50 p-5 border-b border-slate-100 text-center space-y-1">
                  <span class="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">Hệ Thống Thi Công Solar Toàn Quốc</span>
                  <h3 class="text-base font-black text-slate-900">Nhận Dự Án &amp; Cập Nhật Nghiệm Thu</h3>
                  <p class="text-xs text-slate-500">Bảo mật độc lập trên SUNGO Shop — nhận kèo thi công, check-in GPS &amp; nộp ảnh hoàn công ngay trên điện thoại.</p>
                </div>

                <div class="grid grid-cols-2 p-2 bg-slate-100 m-4 rounded-2xl text-xs font-black">
                  <button type="button" onclick="window.SungoContractorHub.renderAuthGate('login')" class="py-2 rounded-xl cursor-pointer ${tab === 'login' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-500'}">Đăng Nhập Đội Thầu</button>
                  <button type="button" onclick="window.SungoContractorHub.renderAuthGate('register')" class="py-2 rounded-xl cursor-pointer ${tab === 'register' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-500'}">Đăng Ký Làm Đối Tác</button>
                </div>

                ${tab === 'login' ? `
                  <form onsubmit="window.SungoContractorHub.submitLogin(event)" class="px-5 pb-6 space-y-3.5 text-xs">
                    <div>
                      <label class="block font-bold text-slate-700 mb-1">Số Điện Thoại Đội Trưởng</label>
                      <input type="tel" id="ch-login-phone" required placeholder="09xx xxx xxx" value="${this.esc(c ? c.phone : '')}" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 font-mono font-bold outline-none focus:border-emerald-600">
                    </div>
                    <div>
                      <label class="block font-bold text-slate-700 mb-1">Mật Khẩu Cổng Nhà Thầu</label>
                      <input type="password" id="ch-login-pw" required placeholder="Nhập mật khẩu..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 outline-none focus:border-emerald-600">
                    </div>
                    <p id="ch-auth-err" class="hidden text-rose-600 font-bold"></p>
                    <button type="submit" id="ch-login-btn" class="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm shadow cursor-pointer">
                      <i class="fas fa-right-to-bracket mr-1"></i> Đăng Nhập Sàn Dự Án
                    </button>
                    <p class="text-[11px] text-slate-500 text-center">
                      💡 Nếu SĐT đại lý SUNGO Shop của anh/chị đã được duyệt làm Đội Thầu, hệ thống tự động mở khóa khi đăng nhập SUNGO Shop.
                    </p>
                  </form>
                ` : `
                  <form onsubmit="window.SungoContractorHub.submitRegister(event)" class="px-5 pb-6 space-y-3 text-xs">
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label class="block font-bold text-slate-700 mb-1">Tên Đội / Công Ty Thi Công *</label>
                        <input type="text" id="ch-reg-name" required placeholder="VD: Đội Solar Anh Tuấn" class="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold">
                      </div>
                      <div>
                        <label class="block font-bold text-slate-700 mb-1">Loại Hình</label>
                        <select id="ch-reg-type" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white font-bold">
                          <option value="CONSTRUCTION">Đội Thi Công Lắp Đặt</option>
                          <option value="SUPERVISOR">Đơn Vị Giám Sát</option>
                          <option value="SUPPLIER">Nhà Cung Cấp</option>
                        </select>
                      </div>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label class="block font-bold text-slate-700 mb-1">Họ Tên Đội Trưởng *</label>
                        <input type="text" id="ch-reg-leader" required value="${this.esc(c ? c.full_name : '')}" placeholder="Nguyễn Văn A" class="w-full px-3 py-2 rounded-xl border border-slate-300">
                      </div>
                      <div>
                        <label class="block font-bold text-slate-700 mb-1">Số Điện Thoại (Zalo) *</label>
                        <input type="tel" id="ch-reg-phone" required value="${this.esc(c ? c.phone : '')}" placeholder="0912345678" class="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono font-bold">
                      </div>
                    </div>
                    <div class="grid grid-cols-2 gap-2.5">
                      <div>
                        <label class="block font-bold text-slate-700 mb-1">Khu Vực Nhận Thi Công *</label>
                        <input type="text" id="ch-reg-areas" required placeholder="TP.HCM, Bình Dương, Tây Nguyên..." class="w-full px-3 py-2 rounded-xl border border-slate-300">
                      </div>
                      <div>
                        <label class="block font-bold text-slate-700 mb-1">Số Lượng Thợ</label>
                        <input type="number" id="ch-reg-members" value="4" min="1" class="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold">
                      </div>
                    </div>
                    <div>
                      <label class="block font-bold text-slate-700 mb-1">Thế Mạnh Kỹ Thuật &amp; Kinh Nghiệm</label>
                      <input type="text" id="ch-reg-skills" placeholder="VD: Hybrid Deye/Luxpower, mái ngói, mái tôn xưởng, tiếp địa < 4 Ohm..." class="w-full px-3 py-2 rounded-xl border border-slate-300">
                    </div>
                    <div>
                      <label class="block font-bold text-slate-700 mb-1">Tài Khoản Ngân Hàng Nhận Tiền Công (tuỳ chọn)</label>
                      <input type="text" id="ch-reg-bank" placeholder="Số TK - Ngân hàng - Chủ tài khoản" class="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono">
                    </div>
                    <div>
                      <label class="block font-bold text-slate-700 mb-1">Mật Khẩu Đăng Nhập (tối thiểu 6 ký tự) ${c ? '(tuỳ chọn nếu dùng chung TK Shop)' : '*'}</label>
                      <input type="password" id="ch-reg-pw" ${c ? '' : 'required minlength="6"'} placeholder="Đặt mật khẩu cho đội thầu..." class="w-full px-3 py-2 rounded-xl border border-slate-300">
                    </div>
                    <p id="ch-auth-err" class="hidden text-rose-600 font-bold"></p>
                    <button type="submit" id="ch-reg-btn" class="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm shadow cursor-pointer">
                      <i class="fas fa-paper-plane mr-1"></i> Gửi Hồ Sơ Đăng Ký Đội Thầu
                    </button>
                  </form>
                `}
              </div>
            `;
        },

        async submitLogin(e) {
            e.preventDefault();
            const phone = (document.getElementById('ch-login-phone').value || '').trim();
            const password = document.getElementById('ch-login-pw').value || '';
            const err = document.getElementById('ch-auth-err');
            const btn = document.getElementById('ch-login-btn');
            err.classList.add('hidden');
            btn.disabled = true;
            try {
                const res = await fetch('/api/portal/contractor/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ phone, password })
                });
                const json = await res.json();
                if (!json.success) {
                    err.textContent = json.message || 'Đăng nhập thất bại.';
                    err.classList.remove('hidden');
                    return;
                }
                this.state.token = json.token;
                localStorage.setItem(STORAGE_KEY, json.token);
                this.toast(json.message);
                await this.checkStatus();
                await this.loadAllContractorData();
                this.renderDashboard();
            } catch (ex) {
                err.textContent = 'Lỗi kết nối máy chủ.';
                err.classList.remove('hidden');
            } finally {
                btn.disabled = false;
            }
        },

        async submitRegister(e) {
            e.preventDefault();
            const err = document.getElementById('ch-auth-err');
            const btn = document.getElementById('ch-reg-btn');
            err.classList.add('hidden');
            btn.disabled = true;
            try {
                const res = await fetch('/api/portal/contractor/register', {
                    method: 'POST',
                    headers: this.authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        name: document.getElementById('ch-reg-name').value.trim(),
                        type: document.getElementById('ch-reg-type').value,
                        leader: document.getElementById('ch-reg-leader').value.trim(),
                        phone: document.getElementById('ch-reg-phone').value.trim(),
                        coverage_areas: document.getElementById('ch-reg-areas').value.trim(),
                        member_count: Number(document.getElementById('ch-reg-members').value) || 4,
                        skills: document.getElementById('ch-reg-skills').value.trim(),
                        bank_info: document.getElementById('ch-reg-bank').value.trim(),
                        password: document.getElementById('ch-reg-pw').value || ''
                    })
                });
                const json = await res.json();
                if (!json.success) {
                    err.textContent = json.message || 'Không gửi được hồ sơ.';
                    err.classList.remove('hidden');
                    return;
                }
                this.state.team = json.team;
                this.state.status = 'PENDING_APPROVAL';
                this.toast(json.message);
                this.renderPendingApproval();
            } catch (ex) {
                err.textContent = 'Lỗi kết nối máy chủ.';
                err.classList.remove('hidden');
            } finally {
                btn.disabled = false;
            }
        },

        async loadAllContractorData() {
            try {
                const [mRes, pRes] = await Promise.all([
                    fetch('/api/portal/contractor/marketplace', { headers: this.authHeaders() }).then(r => r.json()),
                    fetch('/api/portal/contractor/my-projects', { headers: this.authHeaders() }).then(r => r.json())
                ]);
                if (mRes.success) this.state.marketplace = mRes.data || [];
                if (pRes.success) {
                    this.state.myProjects = pRes.data || [];
                    this.state.totals = pRes.totals || { total_agreed: 0, total_paid: 0, total_remaining: 0 };
                }
                this.state.counts = {
                    marketplace_open: this.state.marketplace.length,
                    my_projects: this.state.myProjects.length,
                    in_progress: this.state.myProjects.filter(p => String(p.status || '').toUpperCase() !== 'COMPLETED').length
                };
                this.syncShopBadges();
            } catch (e) {
                console.error('[ContractorHub] Load error:', e);
            }
        },

        switchTab(tab) {
            this.state.activeTab = tab;
            this.state.selectedProjectId = null;
            this.renderDashboard();
        },

        renderDashboard() {
            const t = this.state.team || {};
            document.getElementById('ch-header-title').textContent = t.name || 'Nhà Thầu SUNGO';
            const codeEl = document.getElementById('ch-team-code');
            codeEl.textContent = (t.code || '') + ' • ★ ' + Number(t.rating_avg || 5).toFixed(1);
            codeEl.classList.remove('hidden');

            document.getElementById('ch-header-actions').innerHTML = `
              <button type="button" onclick="window.SungoContractorHub.refresh()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer" title="Làm mới"><i class="fas fa-rotate-right"></i></button>
              ${this.state.token ? `<button type="button" onclick="window.SungoContractorHub.logoutContractor()" class="px-2.5 h-9 rounded-xl bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 font-bold text-xs cursor-pointer" title="Đăng xuất Nhà Thầu"><i class="fas fa-right-from-bracket"></i></button>` : ''}
            `;

            if (this.state.selectedProjectId) {
                this.renderMyProjectDetail(this.state.selectedProjectId);
                return;
            }

            const tab = this.state.activeTab;
            const tabCls = (k) => k === tab
                ? 'py-2.5 px-2 rounded-xl font-black bg-emerald-600 text-white shadow-xs cursor-pointer'
                : 'py-2.5 px-2 rounded-xl font-bold text-slate-600 hover:bg-slate-100 cursor-pointer';

            let content = '';
            if (tab === 'marketplace') content = this.buildMarketplaceHtml();
            else if (tab === 'my-projects') content = this.buildMyProjectsHtml();
            else content = this.buildPayoutsHtml();

            document.getElementById('ch-body').innerHTML = `
              <div class="space-y-4">
                <!-- 3 MAIN TABS -->
                <div class="grid grid-cols-3 gap-1.5 bg-white p-1.5 rounded-2xl border border-slate-200 shadow-2xs text-xs">
                  <button type="button" onclick="window.SungoContractorHub.switchTab('marketplace')" class="${tabCls('marketplace')}">
                    🔨 Sàn Dự Án (${this.state.marketplace.length})
                  </button>
                  <button type="button" onclick="window.SungoContractorHub.switchTab('my-projects')" class="${tabCls('my-projects')}">
                    🛠️ Công Trình (${this.state.myProjects.length})
                  </button>
                  <button type="button" onclick="window.SungoContractorHub.switchTab('payouts')" class="${tabCls('payouts')}">
                    💰 Tiền Công
                  </button>
                </div>
                ${content}
              </div>
            `;
        },

        async refresh() {
            await this.loadAllContractorData();
            this.renderDashboard();
            this.toast('Đã cập nhật dữ liệu mới nhất!');
        },

        buildMarketplaceHtml() {
            const q = (this.state.searchArea || '').toLowerCase().trim();
            const sf = this.state.sysFilter || 'ALL';
            const list = (this.state.marketplace || []).filter(p => {
                const matchQ = !q ||
                    (p.area_summary || '').toLowerCase().includes(q) ||
                    (p.project_name || '').toLowerCase().includes(q) ||
                    (p.company_label || '').toLowerCase().includes(q);
                const matchS = sf === 'ALL'
                    || (sf === 'BIDDED' && p.my_bid)
                    || String(p.system_type || '').toLowerCase().includes(sf.toLowerCase());
                return matchQ && matchS;
            });

            const cards = list.length === 0
                ? `<div class="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-1.5">
                     <p class="font-black text-slate-700 text-sm">Hiện chưa có dự án nào đang mở mời thầu phù hợp.</p>
                     <p class="text-xs text-slate-400">Khi SUNGO Hội sở hoặc các Chi nhánh bật mời thầu dự án mới, dự án sẽ hiện ngay tại đây.</p>
                   </div>`
                : list.map(p => `
                  <div class="bg-white rounded-2xl border ${p.my_bid ? 'border-emerald-300 ring-1 ring-emerald-200' : 'border-slate-200'} p-4 shadow-xs space-y-3">
                    <div class="flex flex-wrap items-start justify-between gap-2">
                      <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-1.5 mb-1">
                          <span class="px-2 py-0.5 rounded-md bg-slate-900 text-amber-300 font-mono font-black text-[10px]">${this.esc(p.project_code)}</span>
                          <span class="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-800 font-bold text-[10px]">${this.esc(p.company_label)}</span>
                          <span class="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 font-bold text-[10px]">⚡ ${this.esc(p.system_type)} • ${p.capacity_kwp} kWp</span>
                        </div>
                        <h4 class="font-black text-slate-900 text-sm">${this.esc(p.project_name)}</h4>
                        <p class="text-xs text-slate-600 mt-0.5">📍 Khu vực: <strong>${this.esc(p.area_summary)}</strong> ${p.roof_type ? ('• Mái: ' + this.esc(p.roof_type)) : ''}</p>
                      </div>
                      <div class="text-right shrink-0">
                        <span class="text-[10px] font-bold text-slate-400 uppercase block">Dự toán nhân công</span>
                        <strong class="text-sm font-black text-emerald-700">${p.bidding_budget > 0 ? this.fmt(p.bidding_budget) : 'Thỏa thuận'}</strong>
                      </div>
                    </div>

                    ${(p.bom_items && p.bom_items.length > 0) ? `
                      <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-[11px] text-slate-700 space-y-1">
                        <div class="font-black text-slate-500 uppercase text-[10px]">📦 Thiết bị thi công (${p.bom_items.length} mục)</div>
                        <div class="flex flex-wrap gap-1.5">
                          ${p.bom_items.slice(0, 6).map(b => `<span class="px-2 py-0.5 rounded-lg bg-white border border-slate-200 font-semibold">${this.esc(b.name)} (<strong>${b.qty}</strong> ${this.esc(b.unit)})</span>`).join('')}
                        </div>
                      </div>
                    ` : ''}

                    ${p.bidding_note || p.construction_requirements ? `<p class="text-[11px] text-slate-600 bg-amber-50/70 p-2.5 rounded-xl border border-amber-100">📝 ${this.esc(p.bidding_note || p.construction_requirements)}</p>` : ''}

                    <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
                      <span class="text-[11px] text-slate-400"><i class="fas fa-lock text-amber-500 mr-1"></i>Tên &amp; SĐT khách tự mở khi trúng thầu • ${p.bids_count} đội chào giá</span>
                      ${p.my_bid
                        ? `<div class="flex items-center gap-2">
                             <span class="px-2.5 py-1 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200 font-black text-[11px]">✓ Đã chào: ${this.fmt(p.my_bid.total_bid_amount)}</span>
                             <button type="button" onclick="window.SungoContractorHub.openBidModal(${p.id})" class="px-3 py-1.5 rounded-xl bg-slate-900 text-white font-bold text-xs cursor-pointer">Sửa giá</button>
                           </div>`
                        : `<button type="button" onclick="window.SungoContractorHub.openBidModal(${p.id})" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs shadow cursor-pointer">
                             <i class="fas fa-gavel mr-1"></i> Gửi Báo Giá Nhận Thầu
                           </button>`}
                    </div>
                  </div>
                `).join('');

            return `
              <div class="space-y-3">
                <div class="bg-white p-3 rounded-2xl border border-slate-200 flex flex-wrap items-center gap-2 text-xs">
                  <input type="text" value="${this.esc(this.state.searchArea)}" oninput="window.SungoContractorHub.state.searchArea=this.value;window.SungoContractorHub.renderDashboard()" placeholder="🔍 Tìm theo tỉnh, quận, chi nhánh..." class="flex-1 min-w-[180px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 outline-none focus:border-emerald-600">
                  <div class="flex gap-1">
                    ${[['ALL', 'Tất cả'], ['Hybrid', 'Hybrid'], ['On-grid', 'On-grid'], ['BIDDED', 'Đã chào giá']].map(([k, lb]) =>
                      `<button type="button" onclick="window.SungoContractorHub.state.sysFilter='${k}';window.SungoContractorHub.renderDashboard()" class="px-2.5 py-1.5 rounded-xl font-bold cursor-pointer ${sf === k ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}">${lb}</button>`
                    ).join('')}
                  </div>
                </div>
                <div class="space-y-3">${cards}</div>
              </div>
            `;
        },

        openBidModal(projectId) {
            const p = (this.state.marketplace || []).find(x => Number(x.id) === Number(projectId));
            if (!p) return;
            this.state.bidModalProjectId = projectId;
            document.getElementById('ch-bid-title').innerHTML = `<i class="fas fa-gavel text-amber-400"></i> Chào Giá: ${this.esc(p.project_code)}`;
            document.getElementById('ch-bid-sub').innerHTML = `<strong>${this.esc(p.project_name)}</strong><br>📍 ${this.esc(p.area_summary)} • ${p.capacity_kwp} kWp • Dự toán: <strong class="text-emerald-700">${p.bidding_budget > 0 ? this.fmt(p.bidding_budget) : 'Thỏa thuận'}</strong>`;
            document.getElementById('ch-bid-price').value = p.my_bid ? p.my_bid.total_bid_amount : (p.bidding_budget || '');
            document.getElementById('ch-bid-size').value = p.my_bid ? p.my_bid.team_size : (this.state.team?.member_count || 4);
            document.getElementById('ch-bid-days').value = p.my_bid ? p.my_bid.estimated_days : 2;
            document.getElementById('ch-bid-warr').value = p.my_bid ? p.my_bid.warranty_months : 24;
            document.getElementById('ch-bid-note').value = p.my_bid ? (p.my_bid.notes || '') : '';
            document.getElementById('ch-bid-modal').classList.remove('hidden');
        },

        closeBidModal() {
            document.getElementById('ch-bid-modal').classList.add('hidden');
        },

        async submitBid(e) {
            e.preventDefault();
            const pid = this.state.bidModalProjectId;
            const btn = document.getElementById('ch-bid-submit');
            btn.disabled = true;
            try {
                const res = await fetch('/api/portal/contractor/projects/' + pid + '/bid', {
                    method: 'POST',
                    headers: this.authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        labor_price: Number(document.getElementById('ch-bid-price').value) || 0,
                        team_size: Number(document.getElementById('ch-bid-size').value) || 4,
                        estimated_days: Number(document.getElementById('ch-bid-days').value) || 2,
                        warranty_months: Number(document.getElementById('ch-bid-warr').value) || 24,
                        notes: document.getElementById('ch-bid-note').value.trim()
                    })
                });
                const json = await res.json();
                if (!json.success) throw new Error(json.message);
                this.closeBidModal();
                this.toast(json.message);
                await this.loadAllContractorData();
                this.renderDashboard();
            } catch (err) {
                this.toast(err.message || 'Không gửi được báo giá', 'error');
            } finally {
                btn.disabled = false;
            }
        },

        buildMyProjectsHtml() {
            const list = this.state.myProjects || [];
            if (list.length === 0) {
                return `<div class="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
                  <p class="font-black text-slate-700 text-sm">Đội của bạn chưa có công trình nào được giao.</p>
                  <p class="text-xs text-slate-400">Hãy xem tab <strong>Sàn Dự Án</strong> để gửi báo giá nhận kèo — sau khi Giám đốc duyệt, công trình sẽ mở khóa thông tin khách hàng ngay tại đây.</p>
                </div>`;
            }
            const statusLabels = {
                ASSIGNED: ['bg-blue-100 text-blue-800', 'Đã giao việc'],
                IN_PROGRESS: ['bg-amber-100 text-amber-800', 'Đang thi công'],
                UNDER_INSPECTION: ['bg-purple-100 text-purple-800', 'Chờ nghiệm thu'],
                COMPLETED: ['bg-emerald-100 text-emerald-800', 'Đã hoàn tất']
            };
            return `<div class="space-y-3">${list.map(p => {
                const st = statusLabels[String(p.status || '').toUpperCase()] || ['bg-slate-100 text-slate-700', p.status || 'Đang xử lý'];
                return `
                  <div onclick="window.SungoContractorHub.openMyProjectDetail(${p.id})" class="bg-white rounded-2xl border border-slate-200 hover:border-emerald-400 p-4 shadow-xs cursor-pointer transition space-y-2.5">
                    <div class="flex items-start justify-between gap-2">
                      <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-1.5 mb-1">
                          <span class="px-2 py-0.5 rounded bg-slate-900 text-amber-300 font-mono font-black text-[10px]">${this.esc(p.project_code)}</span>
                          <span class="px-2 py-0.5 rounded font-bold text-[10px] ${st[0]}">${st[1]}</span>
                          <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-bold text-[10px]">${this.esc(p.company_label)}</span>
                        </div>
                        <h4 class="font-black text-slate-900 text-sm">${this.esc(p.project_name)}</h4>
                        <p class="text-xs text-slate-600 mt-0.5">👤 ${this.esc(p.customer_name)} • 📞 <strong class="font-mono text-emerald-700">${this.esc(p.customer_phone)}</strong></p>
                        <p class="text-[11px] text-slate-500">📍 ${this.esc(p.address)}</p>
                      </div>
                      <div class="text-right shrink-0">
                        <span class="text-[10px] font-bold text-slate-400 block">Giá khoán</span>
                        <strong class="text-sm font-black text-emerald-700">${this.fmt(p.agreed_labor_price)}</strong>
                        <span class="text-[10px] font-bold text-indigo-700 block mt-0.5">Tiến độ: ${p.progress || 0}%</span>
                      </div>
                    </div>
                    <div class="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                      <div class="h-full rounded-full bg-emerald-500" style="width:${p.progress || 0}%"></div>
                    </div>
                    <div class="flex items-center justify-between text-[11px] font-bold text-emerald-700">
                      <span>📸 ${(p.survey_photos || []).length} ảnh • ${p.checkin_data ? '✅ Đã Check-in GPS' : '📍 Chưa Check-in'}</span>
                      <span>Mở Thi Công &amp; Nghiệm Thu →</span>
                    </div>
                  </div>
                `;
            }).join('')}</div>`;
        },

        openMyProjectDetail(projectId) {
            this.state.selectedProjectId = Number(projectId);
            this.state.selectedDetailTab = 'work';
            this.renderDashboard();
        },

        renderMyProjectDetail(projectId) {
            const p = (this.state.myProjects || []).find(x => Number(x.id) === Number(projectId));
            if (!p) {
                this.state.selectedProjectId = null;
                this.renderDashboard();
                return;
            }
            const dt = this.state.selectedDetailTab || 'work';
            const photos = Array.isArray(p.survey_photos) ? p.survey_photos : [];
            const checklist = Array.isArray(p.checklist) ? p.checklist : [];
            const am = p.app_monitor || {};
            const stageLabels = { KHAO_SAT: 'Khảo sát', VAT_TU: 'Vật tư', THI_CONG: 'Thi công', NGHIEM_THU: 'Nghiệm thu' };

            const tabBtn = (k, lbl) => `<button type="button" onclick="window.SungoContractorHub.state.selectedDetailTab='${k}';window.SungoContractorHub.renderDashboard()" class="py-2 rounded-xl text-[11px] sm:text-xs cursor-pointer ${dt === k ? 'bg-emerald-600 text-white font-black' : 'text-slate-600 font-bold'}">${lbl}</button>`;

            document.getElementById('ch-body').innerHTML = `
              <div class="space-y-3.5 text-xs">
                <button type="button" onclick="window.SungoContractorHub.state.selectedProjectId=null;window.SungoContractorHub.renderDashboard()" class="px-3 py-1.5 rounded-xl bg-white border border-slate-200 font-bold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer">
                  <i class="fas fa-arrow-left"></i> Danh Sách Công Trình
                </button>

                <!-- Project Info & GPS Check-in -->
                <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3">
                  <div class="flex flex-wrap justify-between items-start gap-2">
                    <div class="space-y-1 min-w-0 flex-1">
                      <div class="flex items-center gap-1.5">
                        <span class="px-2 py-0.5 rounded bg-slate-900 text-amber-300 font-mono font-black text-[10px]">${this.esc(p.project_code)}</span>
                        <span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 font-bold text-[10px]">${this.esc(p.company_label)}</span>
                      </div>
                      <h3 class="text-sm sm:text-base font-black text-slate-900">${this.esc(p.project_name)}</h3>
                      <p class="font-bold text-slate-800">👤 ${this.esc(p.customer_name)} ${p.customer_phone ? ('• ' + this.esc(p.customer_phone)) : ''}</p>
                      <p class="text-slate-600">📍 ${this.esc(p.address)}</p>
                      <p class="text-[11px] text-slate-500">⚡ ${this.esc(p.system_type)} • ${p.capacity_kwp} kWp ${p.battery_kwh ? ('• Pin ' + p.battery_kwh + ' kWh') : ''} ${p.roof_type ? ('• ' + this.esc(p.roof_type)) : ''}</p>
                    </div>
                    <div class="flex gap-1.5 shrink-0">
                      ${p.customer_phone ? `<a href="tel:${this.esc(p.customer_phone.replace(/\s+/g, ''))}" class="px-3 py-2 rounded-xl bg-emerald-600 text-white font-black flex items-center gap-1"><i class="fas fa-phone"></i> Gọi</a>` : ''}
                      <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.gps_location || p.address || '')}" target="_blank" rel="noopener" class="px-3 py-2 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 font-bold flex items-center gap-1"><i class="fas fa-map-location-dot"></i> Map</a>
                    </div>
                  </div>
                  <div class="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100">
                    <div class="text-[11px]">${p.checkin_data ? `<span class="text-emerald-700 font-bold">✅ Check-in: ${new Date(p.checkin_data.timestamp).toLocaleString('vi-VN')}</span>` : '<span class="text-slate-500">Chưa check-in GPS</span>'}</div>
                    <button type="button" id="ch-btn-checkin" onclick="window.SungoContractorHub.doCheckin(${p.id})" class="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black cursor-pointer flex items-center gap-1.5">
                      <i class="fas fa-location-crosshairs"></i> Check-in GPS
                    </button>
                  </div>
                </div>

                <!-- 4 Detail Tabs -->
                <div class="grid grid-cols-4 gap-1 bg-white p-1.5 rounded-2xl border border-slate-200">
                  ${tabBtn('work', '✓ Việc (' + p.progress + '%)')}
                  ${tabBtn('photos', '📸 Ảnh (' + photos.length + ')')}
                  ${tabBtn('handover', '📱 App & Giao')}
                  ${tabBtn('bom', '📦 Vật Tư')}
                </div>

                ${dt === 'work' ? `
                  <div class="bg-white rounded-2xl border border-slate-200 p-4 space-y-2">
                    <h4 class="font-black text-slate-900 uppercase text-[11px] mb-2">Hạng Mục Thi Công (Đồng bộ trực tiếp về ERP)</h4>
                    ${checklist.map((c, idx) => `
                      <label class="flex items-center justify-between gap-2.5 p-2.5 rounded-xl border ${c.done ? 'bg-emerald-50 border-emerald-200' : 'bg-slate-50 border-slate-200'} cursor-pointer">
                        <div class="flex items-center gap-2.5 min-w-0">
                          <input type="checkbox" ${c.done ? 'checked' : ''} onchange="window.SungoContractorHub.toggleChecklist(${p.id}, ${idx}, this.checked)" class="w-4 h-4 accent-emerald-600 shrink-0">
                          <span class="font-bold ${c.done ? 'line-through text-emerald-800' : 'text-slate-800'}">${idx + 1}. ${this.esc(c.title)}</span>
                        </div>
                        ${c.done ? '<span class="text-[10px] font-black text-emerald-700 shrink-0">✓</span>' : ''}
                      </label>
                    `).join('')}
                  </div>
                ` : ''}

                ${dt === 'photos' ? `
                  <div class="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <select id="ch-up-stage" class="px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 font-bold">
                        <option value="KHAO_SAT">📸 Ảnh Khảo Sát</option>
                        <option value="VAT_TU">📦 Ảnh Giao Vật Tư</option>
                        <option value="THI_CONG" selected>🛠️ Ảnh Thi Công</option>
                        <option value="NGHIEM_THU">✅ Ảnh Nghiệm Thu / Hoàn Công</option>
                      </select>
                      <input type="text" id="ch-up-cap" placeholder="Mô tả ảnh (Tấm pin, Inverter, Tủ điện...)" class="px-3 py-2 rounded-xl border border-slate-300 bg-slate-50">
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                      <label class="py-2.5 px-3 rounded-xl bg-emerald-600 text-white font-black text-center cursor-pointer flex items-center justify-center gap-1.5">
                        <i class="fas fa-camera"></i> Chụp Ảnh
                        <input type="file" accept="image/*" capture="environment" onchange="window.SungoContractorHub.uploadPhotos(${p.id}, event)" class="hidden">
                      </label>
                      <label class="py-2.5 px-3 rounded-xl bg-indigo-600 text-white font-black text-center cursor-pointer flex items-center justify-center gap-1.5">
                        <i class="fas fa-images"></i> Chọn Ảnh
                        <input type="file" accept="image/*" multiple onchange="window.SungoContractorHub.uploadPhotos(${p.id}, event)" class="hidden">
                      </label>
                    </div>
                    <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      ${photos.length > 0 ? photos.map(ph => `
                        <a href="${this.esc(ph.url)}" target="_blank" rel="noopener" class="block rounded-xl overflow-hidden border border-slate-200 aspect-square relative bg-slate-100">
                          <img src="${this.esc(ph.url)}" class="w-full h-full object-cover" loading="lazy">
                          <span class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/70 text-white text-[9px] font-bold">${this.esc(stageLabels[ph.stage] || 'Ảnh')}</span>
                          <span class="absolute bottom-1 left-1 right-1 px-1.5 py-0.5 rounded bg-black/65 text-white text-[9.5px] truncate">${this.esc(ph.caption || ph.name || '')}</span>
                        </a>`).join('') : '<div class="col-span-full py-6 text-center text-slate-400 border-2 border-dashed rounded-xl">Chưa có ảnh nào.</div>'}
                    </div>
                  </div>
                ` : ''}

                ${dt === 'handover' ? `
                  <div class="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5">
                    <h4 class="font-black text-slate-900 uppercase text-[11px]">Bàn Giao App Giám Sát Inverter</h4>
                    <input type="text" id="ch-ho-app" value="${this.esc(am.app_name || '')}" placeholder="Tên App (Solarman, Deye Cloud, Solis...)" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 font-bold">
                    <div class="grid grid-cols-2 gap-2">
                      <input type="text" id="ch-ho-acc" value="${this.esc(am.app_account || '')}" placeholder="Tài khoản App" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50">
                      <input type="text" id="ch-ho-pass" value="${this.esc(am.app_password || '')}" placeholder="Mật khẩu App" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 font-mono">
                    </div>
                    <textarea id="ch-ho-note" rows="2" placeholder="Ghi chú bàn giao, chỉ số đo tiếp địa..." class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50"></textarea>
                    <label class="flex items-center gap-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 cursor-pointer">
                      <input type="checkbox" id="ch-ho-insp" class="w-4 h-4 accent-emerald-600">
                      <span class="font-bold text-emerald-900">Gửi yêu cầu SUNGO duyệt nghiệm thu ngay</span>
                    </label>
                    <button type="button" onclick="window.SungoContractorHub.saveHandover(${p.id})" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black cursor-pointer">
                      <i class="fas fa-check-double mr-1"></i> Lưu App &amp; Bàn Giao
                    </button>
                  </div>
                ` : ''}

                ${dt === 'bom' ? `
                  <div class="space-y-3">
                    <div class="bg-white rounded-2xl border border-slate-200 p-4 space-y-2">
                      <h4 class="font-black text-slate-900 uppercase text-[11px]">Vật Tư Thiết Bị Công Trình</h4>
                      ${(p.bom_items || []).length > 0 ? p.bom_items.map((b, i) => `
                        <div class="py-1.5 border-b border-slate-100 last:border-0 flex justify-between gap-2">
                          <span class="font-bold text-slate-800">${i + 1}. ${this.esc(b.name)}</span>
                          <span class="font-black text-slate-700 shrink-0">${b.qty} ${this.esc(b.unit)}</span>
                        </div>`).join('') : '<p class="text-slate-400 italic">Chưa có danh mục vật tư.</p>'}
                    </div>
                    <div class="bg-white rounded-2xl border border-slate-200 p-4 space-y-2">
                      <h4 class="font-black text-slate-900 uppercase text-[11px]">Nhật Ký Công Trình</h4>
                      <div class="flex gap-2">
                        <input type="text" id="ch-log-txt" placeholder="Ghi nhật ký hôm nay..." class="flex-1 px-3 py-2 rounded-xl border border-slate-300 bg-slate-50">
                        <button type="button" onclick="window.SungoContractorHub.addLog(${p.id})" class="px-4 py-2 rounded-xl bg-slate-900 text-white font-bold cursor-pointer">Gửi</button>
                      </div>
                      <div class="space-y-1.5">
                        ${(p.project_logs || []).map(lg => `
                          <div class="p-2 rounded-xl bg-slate-50 border border-slate-100">
                            <div class="flex justify-between text-[10px] text-slate-500"><strong>${this.esc(lg.author)}</strong><span>${lg.created_at ? new Date(lg.created_at).toLocaleString('vi-VN') : ''}</span></div>
                            <p class="text-slate-700 mt-0.5">${this.esc(lg.text)}</p>
                          </div>`).join('')}
                      </div>
                    </div>
                  </div>
                ` : ''}
              </div>
            `;
        },

        replaceProjectInState(updated) {
            if (!updated) return;
            const idx = this.state.myProjects.findIndex(x => Number(x.id) === Number(updated.id));
            if (idx !== -1) this.state.myProjects[idx] = updated;
        },

        async doCheckin(projectId) {
            const btn = document.getElementById('ch-btn-checkin');
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> GPS...'; }
            const send = async (gps) => {
                try {
                    const res = await fetch('/api/portal/contractor/projects/' + projectId + '/checkin', {
                        method: 'POST',
                        headers: this.authHeaders({ 'Content-Type': 'application/json' }),
                        body: JSON.stringify({ gps, note: 'Đội thầu đã check-in có mặt tại hiện trường.' })
                    });
                    const json = await res.json();
                    if (!json.success) throw new Error(json.message);
                    this.replaceProjectInState(json.data);
                    this.toast(json.message);
                    this.renderDashboard();
                } catch (err) {
                    this.toast(err.message || 'Lỗi check-in', 'error');
                }
            };
            if (navigator.geolocation) {
                navigator.geolocation.getCurrentPosition(
                    pos => send(pos.coords.latitude.toFixed(6) + ', ' + pos.coords.longitude.toFixed(6)),
                    () => send('Chưa bật GPS'),
                    { timeout: 6000, enableHighAccuracy: true }
                );
            } else {
                await send('Không hỗ trợ GPS');
            }
        },

        async toggleChecklist(projectId, idx, done) {
            try {
                const res = await fetch('/api/portal/contractor/projects/' + projectId + '/checklist', {
                    method: 'POST',
                    headers: this.authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ index: idx, done })
                });
                const json = await res.json();
                if (!json.success) throw new Error(json.message);
                this.replaceProjectInState(json.data);
                this.renderDashboard();
            } catch (err) {
                this.toast(err.message || 'Không lưu được', 'error');
            }
        },

        async uploadPhotos(projectId, e) {
            const files = Array.from(e.target.files || []);
            if (!files.length) return;
            const stage = document.getElementById('ch-up-stage')?.value || 'THI_CONG';
            const caption = (document.getElementById('ch-up-cap')?.value || '').trim();
            let ok = 0;
            this.toast('Đang tải ' + files.length + ' ảnh lên SUNGO...', 'info');
            for (const f of files) {
                const fd = new FormData();
                fd.append('image', f);
                fd.append('stage', stage);
                if (caption) fd.append('caption', caption);
                try {
                    const res = await fetch('/api/portal/contractor/projects/' + projectId + '/upload-photo', {
                        method: 'POST',
                        headers: this.authHeaders(),
                        body: fd
                    });
                    const json = await res.json();
                    if (json.success) {
                        this.replaceProjectInState(json.data);
                        ok++;
                    }
                } catch (_) {}
            }
            e.target.value = '';
            if (ok > 0) {
                this.toast('📸 Đã tải ' + ok + ' ảnh vào Hồ sơ Dự Án!');
                this.renderDashboard();
            }
        },

        async saveHandover(projectId) {
            try {
                const res = await fetch('/api/portal/contractor/projects/' + projectId + '/handover', {
                    method: 'POST',
                    headers: this.authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        app_name: (document.getElementById('ch-ho-app')?.value || '').trim(),
                        app_account: (document.getElementById('ch-ho-acc')?.value || '').trim(),
                        app_password: (document.getElementById('ch-ho-pass')?.value || '').trim(),
                        note: (document.getElementById('ch-ho-note')?.value || '').trim(),
                        request_inspection: Boolean(document.getElementById('ch-ho-insp')?.checked)
                    })
                });
                const json = await res.json();
                if (!json.success) throw new Error(json.message);
                this.replaceProjectInState(json.data);
                this.toast(json.message);
                this.renderDashboard();
            } catch (err) {
                this.toast(err.message || 'Không lưu được', 'error');
            }
        },

        async addLog(projectId) {
            const inp = document.getElementById('ch-log-txt');
            const text = (inp?.value || '').trim();
            if (!text) return;
            try {
                const res = await fetch('/api/portal/contractor/projects/' + projectId + '/log', {
                    method: 'POST',
                    headers: this.authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ text })
                });
                const json = await res.json();
                if (!json.success) throw new Error(json.message);
                this.replaceProjectInState(json.data);
                this.toast('Đã ghi nhật ký!');
                this.renderDashboard();
            } catch (err) {
                this.toast(err.message || 'Lỗi gửi nhật ký', 'error');
            }
        },

        buildPayoutsHtml() {
            const tot = this.state.totals || {};
            const list = this.state.myProjects || [];
            return `
              <div class="space-y-3.5 text-xs">
                <div class="grid grid-cols-3 gap-2">
                  <div class="bg-white p-3.5 rounded-2xl border border-slate-200">
                    <span class="text-[10px] font-bold text-slate-400 uppercase block">Tổng Giá Khoán</span>
                    <strong class="text-sm font-black text-slate-900">${this.fmt(tot.total_agreed)}</strong>
                  </div>
                  <div class="bg-emerald-50 p-3.5 rounded-2xl border border-emerald-200">
                    <span class="text-[10px] font-bold text-emerald-700 uppercase block">Đã Nhận</span>
                    <strong class="text-sm font-black text-emerald-700">${this.fmt(tot.total_paid)}</strong>
                  </div>
                  <div class="bg-amber-50 p-3.5 rounded-2xl border border-amber-200">
                    <span class="text-[10px] font-bold text-amber-800 uppercase block">Còn Phải Thu</span>
                    <strong class="text-sm font-black text-amber-800">${this.fmt(tot.total_remaining)}</strong>
                  </div>
                </div>

                ${list.length === 0 ? '<div class="bg-white rounded-2xl p-6 text-center text-slate-400 border">Chưa có công trình quyết toán nào.</div>' : list.map(p => `
                  <div class="bg-white rounded-2xl border border-slate-200 p-4 space-y-2">
                    <div class="flex justify-between items-start gap-2">
                      <div>
                        <span class="px-1.5 py-0.5 rounded bg-slate-100 font-mono font-bold text-[10px]">${this.esc(p.project_code)}</span>
                        <h4 class="font-black text-slate-900 mt-0.5">${this.esc(p.project_name)}</h4>
                      </div>
                      <div class="text-right shrink-0">
                        <div class="font-black text-slate-900">${this.fmt(p.agreed_labor_price)}</div>
                        <div class="text-[11px] font-bold ${p.contractor_remaining > 0 ? 'text-amber-700' : 'text-emerald-700'}">
                          ${p.contractor_remaining > 0 ? ('Còn lại: ' + this.fmt(p.contractor_remaining)) : '✓ Đã thanh toán đủ'}
                        </div>
                      </div>
                    </div>
                    ${(p.contractor_payments || []).length > 0 ? `
                      <div class="pt-2 border-t border-slate-100 space-y-1">
                        ${p.contractor_payments.map(pay => `
                          <div class="flex justify-between text-[11px] text-emerald-800 bg-emerald-50/60 px-2.5 py-1 rounded-lg">
                            <span>${this.esc(pay.date)} • ${this.esc(pay.payment_method || 'CK')} ${pay.notes ? ('— ' + this.esc(pay.notes)) : ''}</span>
                            <strong class="font-mono">+${this.fmt(pay.amount)}</strong>
                          </div>`).join('')}
                      </div>
                    ` : '<p class="text-[11px] text-slate-400 italic">Chưa có đợt giải ngân tiền công nào.</p>'}
                  </div>
                `).join('')}
              </div>
            `;
        }
    };

    window.SungoContractorHub = Hub;
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => Hub.init());
    } else {
        Hub.init();
    }
})();
