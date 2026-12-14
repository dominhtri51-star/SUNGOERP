/**
 * =========================================================================
 * SUNGO ERP — MULTI-WORKSPACE / SHOP SWITCHER (CHUẨN SỔ BÁN HÀNG & APP STORE)
 * - 1 tài khoản đăng nhập duy nhất trên 1 App duy nhất (app.sungo.vn / App Store)
 * - Thanh chuyển Shop/Công ty bên trái Drawer + Header Desktop + Launchpad Mobile
 * - Tự động đính kèm header X-Company-Code & đổi vai trò/quyền hiệu lực theo từng Shop
 * - Hỗ trợ Giám đốc bấm "+ Thêm" tạo Công ty / Chi nhánh mới ngay trên giao diện
 * =========================================================================
 */
(function () {
    'use strict';

    const STORAGE_KEY = 'sungo_active_company';
    const COOKIE_NAME = 'sungo_company';

    const ROLE_LABELS = {
        SUPER_ADMIN: 'Tổng Giám Đốc',
        ADMIN: 'Giám Đốc',
        GIAM_DOC: 'Giám Đốc',
        KE_TOAN_TRUONG: 'Kế Toán Trưởng',
        KE_TOAN: 'Kế Toán',
        SALE_ADMIN: 'TP Kinh Doanh',
        TRUONG_PHONG_KD: 'TP Kinh Doanh',
        SALE_LEAD: 'Trưởng Nhóm Sale',
        SALE: 'Kinh Doanh',
        SALES: 'Kinh Doanh',
        THU_MUA: 'Thu Mua',
        NHAN_VIEN_KHO: 'Thủ Kho',
        THU_KHO: 'Thủ Kho',
        KHO: 'Thủ Kho',
        WAREHOUSE: 'Thủ Kho',
        KY_THUAT: 'Kỹ Thuật',
        HR: 'Nhân Sự',
        NHA_THAU_THI_CONG: 'Nhà Thầu',
        NHA_THAU_GIAM_SAT: 'Giám Sát',
        NHA_CUNG_CAP: 'Nhà Cung Cấp'
    };

    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));

    function getRoleLabel(role) {
        const r = String(role || '').toUpperCase().trim();
        return ROLE_LABELS[r] || r || 'Nhân viên';
    }

    function setCompanyCookie(code) {
        try {
            if (code) {
                document.cookie = `${COOKIE_NAME}=${encodeURIComponent(code)}; path=/; SameSite=Lax; max-age=2592000`;
            } else {
                document.cookie = `${COOKIE_NAME}=; path=/; max-age=0`;
            }
        } catch (_) {}
    }

    function detectInitialCompanyCode() {
        try {
            const urlParams = new URLSearchParams(window.location.search || '');
            const qShop = (urlParams.get('shop') || urlParams.get('company') || '').toUpperCase().trim();
            if (qShop) return qShop;
        } catch (_) {}

        try {
            const saved = (localStorage.getItem(STORAGE_KEY) || '').toUpperCase().trim();
            if (saved) return saved;
        } catch (_) {}

        // Gợi ý theo subdomain nếu mở qua gialai.sungo.vn / bmt.sungo.vn
        const host = String(window.location.hostname || '').toLowerCase();
        if (host.startsWith('gialai.')) return 'GIALAI';
        if (host.startsWith('bmt.')) return 'BMT';
        return 'HQ';
    }

    function getShortInitials(comp) {
        const code = String(comp?.code || '').toUpperCase().trim();
        if (code === 'HQ') return 'SG';
        if (code.length <= 3) return code;
        const words = String(comp?.short_name || comp?.name || code).replace(/^SUNGO\s*/i, '').trim().split(/\s+/).filter(Boolean);
        if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
        return code.slice(0, 2);
    }

    function getRailCaption(comp) {
        if (!comp) return '';
        if (comp.is_hq || comp.code === 'HQ') return 'Hội Sở';
        return String(comp.short_name || comp.code).replace(/^SUNGO\s+/i, '').trim() || comp.code;
    }

    const WS = {
        companies: [],
        activeCompany: null,
        activeCode: detectInitialCompanyCode(),
        isHoldingAdmin: false,
        hqRole: '',
        loaded: false,
        switching: false,
        dropdownOpen: false,

        getActiveCode: function () {
            const saved = (localStorage.getItem(STORAGE_KEY) || this.activeCode || '').toUpperCase().trim();
            return saved || 'HQ';
        },

        setActiveCodeLocal: function (code) {
            const clean = String(code || 'HQ').toUpperCase().trim();
            this.activeCode = clean;
            try { localStorage.setItem(STORAGE_KEY, clean); } catch (_) {}
            setCompanyCookie(clean);
            return clean;
        },

        getRoleLabel,

        init: async function () {
            const code = this.getActiveCode();
            setCompanyCookie(code);
            return this.refreshList();
        },

        refreshList: async function () {
            try {
                const res = await fetch('/api/workspaces/my?t=' + Date.now());
                const json = await res.json();
                if (!json || !json.success) return null;

                this.companies = Array.isArray(json.companies) ? json.companies : [];
                this.isHoldingAdmin = Boolean(json.is_holding_admin);
                this.hqRole = json.hq_role || '';
                this.loaded = true;

                const serverActive = json.active_company || this.companies[0] || null;
                if (serverActive) {
                    this.activeCompany = serverActive;
                    this.setActiveCodeLocal(serverActive.code);
                    window.__sungoCompany = serverActive;
                }

                this.renderAll();
                return json;
            } catch (err) {
                console.warn('[SungoWorkspace] refreshList warning:', err);
                return null;
            }
        },

        renderAll: function () {
            const active = this.activeCompany || this.companies.find(c => c.code === this.getActiveCode()) || this.companies[0] || null;
            this.activeCompany = active;
            if (active) {
                window.__sungoCompany = active;
            }

            this.updateChromeBranding(active);
            this.renderSidebarRail();
            this.renderDesktopHeaderPill();
            this.renderLaunchpadShopControls();
            this.renderMobileSheetShopCard();
        },

        updateChromeBranding: function (comp) {
            if (!comp) return;
            const isSub = !comp.is_hq && comp.code !== 'HQ';
            const accent = comp.color || (isSub ? '#059669' : '#f59e0b');
            document.title = isSub
                ? `${comp.short_name} — SUNGO ERP`
                : 'SUNGO ERP — Hệ Thống Quản Trị Tổng Thể';

            const pill = document.getElementById('sidebar-company-pill');
            if (pill) {
                pill.textContent = comp.short_name || comp.code;
                pill.style.background = accent;
                pill.classList.remove('hidden');
            }

            const roleTag = document.getElementById('sidebar-shop-role-pill');
            if (roleTag) {
                roleTag.textContent = getRoleLabel(comp.my_role);
                roleTag.classList.remove('hidden');
            }

            const barAccent = document.getElementById('desktop-header-accent');
            if (barAccent) {
                barAccent.style.background = accent;
            }

            // Ẩn menu Quản Lý Tập Đoàn khi đang ở Shop con (giữ gọn gàng, vẫn có nút mở nhanh ở Shop Switcher)
            document.querySelectorAll('#menu-btn-holding-hub, [data-module="holding-hub"]').forEach(el => {
                el.style.display = isSub ? 'none' : '';
            });
        },

        renderSidebarRail: function () {
            const rail = document.getElementById('ws-sidebar-rail');
            const sidebar = document.getElementById('app-sidebar');
            if (!rail) return;

            const showRail = this.companies.length > 1 || this.isHoldingAdmin;
            rail.classList.toggle('hidden', !showRail);
            if (sidebar) {
                // Mở rộng nhẹ sidebar khi hiện rail bên trái kiểu Sổ Bán Hàng
                sidebar.classList.toggle('ws-has-rail', showRail);
            }
            if (!showRail) return;

            const activeCode = this.activeCompany ? this.activeCompany.code : this.getActiveCode();
            const itemsHtml = this.companies.map(c => {
                const isAct = c.code === activeCode;
                const color = c.color || (c.is_hq ? '#f59e0b' : '#059669');
                const caption = getRailCaption(c);
                const avatarInner = c.logo_url
                    ? `<img src="${esc(c.logo_url)}" alt="${esc(c.short_name)}" class="w-full h-full object-cover" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"><span style="display:none;background:${esc(color)};" class="w-full h-full items-center justify-center font-black text-xs text-white">${esc(getShortInitials(c))}</span>`
                    : `<span style="background:${esc(color)};" class="w-full h-full flex items-center justify-center font-black text-xs text-white">${esc(getShortInitials(c))}</span>`;

                return `
                    <button type="button"
                        onclick="window.SungoWorkspace.switchCompany('${esc(c.code)}')"
                        title="${esc(c.name)} (${esc(getRoleLabel(c.my_role))})"
                        class="group relative w-full flex flex-col items-center gap-1 py-1.5 px-1 rounded-xl transition cursor-pointer ${isAct ? 'bg-slate-800/90' : 'hover:bg-slate-800/50'}">
                        ${isAct ? `<span class="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-7 rounded-r-full" style="background:${esc(color)};"></span>` : ''}
                        <div class="relative w-10 h-10 rounded-full overflow-hidden shadow-md transition ${isAct ? 'ring-2 ring-offset-2 ring-offset-slate-950 scale-105' : 'opacity-80 group-hover:opacity-100'}" style="${isAct ? `box-shadow:0 0 0 2px ${esc(color)};` : ''}">
                            ${avatarInner}
                            ${isAct ? `<span class="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-emerald-500 text-white flex items-center justify-center text-[8px] border-2 border-slate-950 shadow"><i class="fas fa-check"></i></span>` : ''}
                        </div>
                        <span class="text-[9.5px] leading-tight text-center font-bold w-full truncate ${isAct ? 'text-white' : 'text-slate-400 group-hover:text-slate-200'}">${esc(caption)}</span>
                    </button>
                `;
            }).join('');

            const addBtn = this.isHoldingAdmin ? `
                <button type="button"
                    onclick="window.SungoWorkspace.openAddCompanyModal()"
                    title="Tạo Công Ty / Chi Nhánh Mới"
                    class="w-full flex flex-col items-center gap-1 py-1.5 px-1 rounded-xl hover:bg-slate-800/70 transition cursor-pointer mt-1">
                    <div class="w-10 h-10 rounded-full border-2 border-dashed border-emerald-500/70 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 flex items-center justify-center transition">
                        <i class="fas fa-plus text-sm"></i>
                    </div>
                    <span class="text-[9.5px] font-bold text-emerald-400">Thêm</span>
                </button>
                <button type="button"
                    onclick="window.SungoWorkspace.openCompanyPermissions()"
                    title="Chia Sẻ & Phân Quyền Nhân Sự Theo Shop"
                    class="w-full flex flex-col items-center gap-1 py-1.5 px-1 rounded-xl hover:bg-slate-800/70 transition cursor-pointer">
                    <div class="w-9 h-9 rounded-full bg-slate-800 hover:bg-amber-500/20 text-amber-400 flex items-center justify-center transition border border-slate-700">
                        <i class="fas fa-user-shield text-xs"></i>
                    </div>
                    <span class="text-[9px] font-bold text-slate-400">Phân quyền</span>
                </button>
            ` : '';

            rail.innerHTML = itemsHtml + addBtn;
        },

        renderDesktopHeaderPill: function () {
            const wrap = document.getElementById('desktop-company-switcher-wrap');
            if (!wrap) return;
            const active = this.activeCompany;
            if (!active) {
                wrap.classList.add('hidden');
                return;
            }
            wrap.classList.remove('hidden');
            const color = active.color || (active.is_hq ? '#f59e0b' : '#059669');
            const canSwitch = this.companies.length > 1 || this.isHoldingAdmin;

            const btn = document.getElementById('desktop-ws-btn');
            if (btn) {
                btn.innerHTML = `
                    <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${esc(color)};"></span>
                    <span class="font-black text-slate-900 truncate max-w-[160px]">${esc(active.short_name || active.code)}</span>
                    <span class="px-1.5 py-0.5 rounded-md text-[10px] font-extrabold bg-slate-100 text-slate-600 border border-slate-200">${esc(getRoleLabel(active.my_role))}</span>
                    ${canSwitch ? '<i class="fas fa-chevron-down text-[10px] text-slate-400 ml-0.5"></i>' : ''}
                `;
                btn.style.borderColor = color;
            }

            const menu = document.getElementById('desktop-ws-dropdown-list');
            if (menu) {
                menu.innerHTML = this.companies.map(c => {
                    const isAct = c.code === active.code;
                    const cColor = c.color || (c.is_hq ? '#f59e0b' : '#059669');
                    return `
                        <button type="button" onclick="window.SungoWorkspace.switchCompany('${esc(c.code)}')"
                            class="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-left transition cursor-pointer ${isAct ? 'bg-amber-50 border border-amber-200' : 'hover:bg-slate-50 border border-transparent'}">
                            <div class="w-9 h-9 rounded-full overflow-hidden shrink-0 flex items-center justify-center font-black text-xs text-white shadow-xs" style="background:${esc(cColor)};">
                                ${c.logo_url ? `<img src="${esc(c.logo_url)}" class="w-full h-full object-cover" onerror="this.remove()">` : esc(getShortInitials(c))}
                            </div>
                            <div class="flex-1 min-w-0">
                                <div class="text-xs font-black text-slate-900 truncate flex items-center gap-1.5">
                                    <span>${esc(c.short_name || c.name)}</span>
                                    ${c.is_hq ? '<span class="px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 text-[9px] font-black">HQ</span>' : ''}
                                </div>
                                <div class="text-[10.5px] text-slate-500 font-semibold truncate">
                                    Vai trò: <b class="text-slate-700">${esc(getRoleLabel(c.my_role))}</b>${c.tax_code ? ` · MST ${esc(c.tax_code)}` : ''}
                                </div>
                            </div>
                            ${isAct ? '<i class="fas fa-check-circle text-emerald-600 text-sm shrink-0"></i>' : '<i class="fas fa-arrow-right text-slate-300 text-xs shrink-0"></i>'}
                        </button>
                    `;
                }).join('');
            }

            const adminFooter = document.getElementById('desktop-ws-dropdown-admin');
            if (adminFooter) {
                adminFooter.classList.toggle('hidden', !this.isHoldingAdmin);
            }
        },

        toggleDesktopDropdown: function (forceState) {
            const dd = document.getElementById('desktop-ws-dropdown');
            if (!dd) return;
            const canSwitch = this.companies.length > 1 || this.isHoldingAdmin;
            if (!canSwitch) return;
            const next = typeof forceState === 'boolean' ? forceState : dd.classList.contains('hidden');
            dd.classList.toggle('hidden', !next);
            this.dropdownOpen = next;
        },

        renderLaunchpadShopControls: function () {
            const active = this.activeCompany;
            const topPill = document.getElementById('sl-ws-top-pill');
            if (topPill && active) {
                const color = active.color || (active.is_hq ? '#f59e0b' : '#059669');
                const canSwitch = this.companies.length > 1 || this.isHoldingAdmin;
                topPill.innerHTML = `
                    <span style="width:8px;height:8px;border-radius:999px;background:${esc(color)};display:inline-block;flex-shrink:0;box-shadow:0 0 8px ${esc(color)};"></span>
                    <span style="max-width:135px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(active.short_name || active.code)}</span>
                    ${canSwitch ? '<i class="fas fa-chevron-down" style="font-size:10px;opacity:.75;"></i>' : ''}
                `;
                topPill.style.display = 'inline-flex';
                topPill.style.borderColor = color;
            }
        },

        renderMobileSheetShopCard: function () {
            const btn = document.getElementById('mobile-sheet-switch-shop-btn');
            const label = document.getElementById('mobile-sheet-shop-label');
            if (!btn || !label) return;
            const active = this.activeCompany;
            if (!active || (this.companies.length <= 1 && !this.isHoldingAdmin)) {
                btn.classList.add('hidden');
                return;
            }
            btn.classList.remove('hidden');
            label.textContent = `${active.short_name || active.code} · ${getRoleLabel(active.my_role)}`;
        },

        openMobileShopSheet: function () {
            const modal = document.getElementById('global-modal-shop-sheet');
            const list = document.getElementById('global-shop-sheet-list');
            const adminWrap = document.getElementById('global-shop-sheet-admin');
            if (!modal || !list) return;

            const activeCode = this.activeCompany ? this.activeCompany.code : this.getActiveCode();
            list.innerHTML = this.companies.map(c => {
                const isAct = c.code === activeCode;
                const color = c.color || (c.is_hq ? '#f59e0b' : '#059669');
                return `
                    <button type="button" onclick="window.SungoWorkspace.switchCompany('${esc(c.code)}')"
                        class="w-full flex items-center gap-3 p-3 rounded-2xl border text-left transition cursor-pointer ${isAct ? 'bg-amber-500/15 border-amber-400/60' : 'bg-slate-800/80 border-slate-700/80 hover:bg-slate-800'}">
                        <div class="w-11 h-11 rounded-full overflow-hidden shrink-0 flex items-center justify-center font-black text-sm text-white shadow" style="background:${esc(color)};">
                            ${c.logo_url ? `<img src="${esc(c.logo_url)}" class="w-full h-full object-cover" onerror="this.remove()">` : esc(getShortInitials(c))}
                        </div>
                        <div class="flex-1 min-w-0">
                            <div class="text-sm font-black text-white truncate flex items-center gap-1.5">
                                <span>${esc(c.short_name || c.name)}</span>
                                ${c.is_hq ? '<span class="px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-300 text-[9px] font-black">HỘI SỞ</span>' : ''}
                            </div>
                            <div class="text-xs text-slate-300 mt-0.5 truncate">
                                Vai trò: <b class="text-amber-300">${esc(getRoleLabel(c.my_role))}</b>${c.tax_code ? ` · MST: ${esc(c.tax_code)}` : ''}
                            </div>
                        </div>
                        ${isAct ? '<span class="w-7 h-7 rounded-full bg-emerald-500 text-white flex items-center justify-center text-xs shrink-0"><i class="fas fa-check"></i></span>' : '<i class="fas fa-chevron-right text-slate-500 text-xs shrink-0"></i>'}
                    </button>
                `;
            }).join('');

            if (adminWrap) {
                adminWrap.classList.toggle('hidden', !this.isHoldingAdmin);
            }
            modal.classList.remove('hidden');
            modal.classList.add('flex');
        },

        closeMobileShopSheet: function () {
            const modal = document.getElementById('global-modal-shop-sheet');
            if (!modal) return;
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        },

        /**
         * Chuyển đổi Công ty / Chi nhánh (1 chạm, không cần đăng xuất, giữ nguyên app)
         */
        switchCompany: async function (targetCode, opts = {}) {
            const code = String(targetCode || '').toUpperCase().trim();
            if (!code || this.switching) return;

            this.toggleDesktopDropdown(false);
            this.closeMobileShopSheet();

            const prevCode = this.getActiveCode();
            if (code === prevCode && !opts.forceReload && !opts.openModule) {
                if (typeof window.closeMobileSidebar === 'function') window.closeMobileSidebar();
                return;
            }

            this.switching = true;
            try {
                this.setActiveCodeLocal(code);

                const [meRes, setRes] = await Promise.all([
                    fetch('/api/users/me?t=' + Date.now()).then(r => r.json()).catch(() => null),
                    fetch('/api/settings?t=' + Date.now()).then(r => r.json()).catch(() => null)
                ]);

                if (!meRes || !meRes.success || !meRes.data) {
                    this.setActiveCodeLocal(prevCode);
                    if (window.showToast) window.showToast('Không thể chuyển công ty lúc này, vui lòng thử lại!', 'error');
                    return;
                }

                const u = meRes.data;
                if (setRes && setRes.success && setRes.data && setRes.data.role_permissions) {
                    window.__rolePermissions = setRes.data.role_permissions;
                }

                if (Array.isArray(u.companies)) this.companies = u.companies;
                this.isHoldingAdmin = Boolean(u.is_holding_admin);
                this.hqRole = u.hq_role || u.role;
                if (u.active_company) {
                    this.activeCompany = u.active_company;
                    this.setActiveCodeLocal(u.active_company.code);
                }

                // Cập nhật hồ sơ người dùng theo đúng vai trò hiệu lực tại Shop mới
                try {
                    const localUser = JSON.parse(localStorage.getItem('sungo_user') || '{}');
                    localUser.role = u.role;
                    localUser.hq_role = u.hq_role || u.role;
                    localUser.is_holding_admin = Boolean(u.is_holding_admin);
                    localUser.custom_modules = Array.isArray(u.custom_modules) ? u.custom_modules : [];
                    localUser.primary_warehouse_id = u.primary_warehouse_id || null;
                    localUser.allowed_warehouses = Array.isArray(u.allowed_warehouses) ? u.allowed_warehouses : [];
                    localUser.active_company_code = this.activeCompany ? this.activeCompany.code : code;
                    localStorage.setItem('sungo_user', JSON.stringify(localUser));

                    const roleText = `${getRoleLabel(u.role)}`;
                    const urEl = document.getElementById('user-role');
                    if (urEl) urEl.innerText = roleText;
                    const srEl = document.getElementById('sheet-user-role');
                    if (srEl) srEl.innerText = roleText;
                } catch (_) {}

                // Cập nhật lại toàn bộ giao diện menu & launcher theo phân quyền Shop mới
                if (typeof window.reloadAppMenu === 'function') window.reloadAppMenu();
                this.renderAll();

                // Nạp lại module hiện tại (hoặc mở module chỉ định / về Launchpad nếu module cũ không thuộc Shop mới)
                const rawHash = window.location.hash ? window.location.hash.replace('#', '') : '';
                const curModuleId = rawHash ? rawHash.split('?')[0].split('&')[0] : '';
                const targetMod = opts.openModule || curModuleId;

                if (typeof window.closeMobileSidebar === 'function') window.closeMobileSidebar();

                const isLauncherVisible = document.body.classList.contains('sungo-launcher-open') || !targetMod || targetMod === 'home';
                const isHoldingOnSub = targetMod === 'holding-hub' && this.activeCompany && !this.activeCompany.is_hq;

                if (opts.openModule && typeof window.loadModule === 'function') {
                    if (window.SungoLauncher && typeof window.SungoLauncher.hide === 'function') window.SungoLauncher.hide();
                    if (opts.queryString) {
                        window.location.hash = `${opts.openModule}?${opts.queryString}`;
                    }
                    window.loadModule(opts.openModule, opts.openTitle || '');
                } else if (isLauncherVisible || isHoldingOnSub) {
                    if (window.SungoLauncher && typeof window.SungoLauncher.show === 'function') {
                        window.SungoLauncher.show({ noHash: false });
                        if (typeof window.SungoLauncher.refresh === 'function') window.SungoLauncher.refresh();
                    }
                } else if (targetMod && typeof window.loadModule === 'function') {
                    const curUserObj = JSON.parse(localStorage.getItem('sungo_user') || '{}');
                    const allowed = typeof window.isModuleAllowed === 'function' ? window.isModuleAllowed(targetMod, curUserObj) : true;
                    if (allowed) {
                        window.loadModule(targetMod, document.getElementById('page-title')?.innerText || '');
                    } else if (window.SungoLauncher && typeof window.SungoLauncher.show === 'function') {
                        window.SungoLauncher.show();
                    }
                }

                if (window.SungoLauncher && typeof window.SungoLauncher.refresh === 'function') {
                    window.SungoLauncher.refresh();
                }

                const shopName = this.activeCompany ? (this.activeCompany.short_name || this.activeCompany.code) : code;
                if (window.showToast) {
                    window.showToast(`🏢 Đã chuyển sang ${shopName} (${getRoleLabel(u.role)})`, 'success');
                }
            } catch (err) {
                console.error('[SungoWorkspace] switchCompany error:', err);
                this.setActiveCodeLocal(prevCode);
                if (window.showToast) window.showToast('Lỗi chuyển đổi công ty: ' + err.message, 'error');
            } finally {
                this.switching = false;
            }
        },

        openCompanyPermissions: function () {
            this.toggleDesktopDropdown(false);
            this.closeMobileShopSheet();
            if (this.getActiveCode() !== 'HQ') {
                this.switchCompany('HQ', { openModule: 'holding-hub', openTitle: 'Quản Lý Tập Đoàn & Phân Quyền Shop', queryString: 'tab=permissions' });
            } else {
                if (window.SungoLauncher && typeof window.SungoLauncher.hide === 'function') window.SungoLauncher.hide();
                window.location.hash = 'holding-hub?tab=permissions';
                if (typeof window.loadModule === 'function') {
                    window.loadModule('holding-hub', 'Quản Lý Tập Đoàn & Công Ty Con');
                }
                if (typeof window.closeMobileSidebar === 'function') window.closeMobileSidebar();
            }
        },

        openAddCompanyModal: function () {
            this.toggleDesktopDropdown(false);
            this.closeMobileShopSheet();
            if (typeof window.closeMobileSidebar === 'function') window.closeMobileSidebar();
            const modal = document.getElementById('global-modal-add-company');
            if (!modal) return;
            ['ws-new-code', 'ws-new-name', 'ws-new-short', 'ws-new-tax', 'ws-new-address', 'ws-new-phone', 'ws-new-wh-name'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.value = '';
            });
            const colorEl = document.getElementById('ws-new-color');
            if (colorEl) colorEl.value = '#059669';
            const errEl = document.getElementById('ws-new-error');
            if (errEl) errEl.classList.add('hidden');
            modal.classList.remove('hidden');
            modal.classList.add('flex');
        },

        closeAddCompanyModal: function () {
            const modal = document.getElementById('global-modal-add-company');
            if (!modal) return;
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        },

        submitCreateCompany: async function () {
            const btn = document.getElementById('ws-btn-create-company');
            const errEl = document.getElementById('ws-new-error');
            const code = (document.getElementById('ws-new-code')?.value || '').toUpperCase().replace(/[^A-Z0-9_]/g, '').trim();
            const name = (document.getElementById('ws-new-name')?.value || '').trim();
            const short_name = (document.getElementById('ws-new-short')?.value || '').trim() || `SUNGO ${code}`;
            const tax_code = (document.getElementById('ws-new-tax')?.value || '').trim();
            const address = (document.getElementById('ws-new-address')?.value || '').trim();
            const phone = (document.getElementById('ws-new-phone')?.value || '').trim();
            const color = (document.getElementById('ws-new-color')?.value || '#059669').trim();
            const warehouse_name = (document.getElementById('ws-new-wh-name')?.value || '').trim() || `Kho ${short_name}`;

            const showErr = (m) => {
                if (errEl) { errEl.textContent = m; errEl.classList.remove('hidden'); }
            };
            if (!code || code.length < 2) return showErr('Vui lòng nhập Mã công ty viết liền không dấu (VD: CANTHO, DANANG, BMT).');
            if (!name) return showErr('Vui lòng nhập Tên đầy đủ pháp nhân / công ty.');

            if (errEl) errEl.classList.add('hidden');
            const oldHtml = btn ? btn.innerHTML : '';
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1.5"></i> Đang khởi tạo CSDL & đồng bộ SP...';
            }

            try {
                const res = await fetch('/api/workspaces/companies', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ code, name, short_name, tax_code, address, phone, color, warehouse_name })
                });
                const json = await res.json();
                if (!res.ok || !json.success) {
                    return showErr(json.error || 'Khởi tạo công ty thất bại!');
                }

                this.closeAddCompanyModal();
                await this.refreshList();
                if (window.modHoldingHub && typeof window.modHoldingHub.loadOverview === 'function') {
                    window.modHoldingHub.loadOverview();
                }
                if (window.modHoldingHub && typeof window.modHoldingHub.loadMatrix === 'function') {
                    window.modHoldingHub.loadMatrix();
                }
                if (window.showToast) window.showToast(json.message || `Đã tạo công ty ${short_name}!`, 'success');
            } catch (e) {
                showErr('Lỗi kết nối máy chủ: ' + e.message);
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = oldHtml;
                }
            }
        }
    };

    // Đóng dropdown khi bấm ra ngoài
    document.addEventListener('click', (e) => {
        if (!WS.dropdownOpen) return;
        const wrap = document.getElementById('desktop-company-switcher-wrap');
        if (wrap && !wrap.contains(e.target)) {
            WS.toggleDesktopDropdown(false);
        }
    });

    window.SungoWorkspace = WS;
})();
