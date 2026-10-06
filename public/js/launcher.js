/**
 * SUNGO ERP – Màn hình chính kiểu Launchpad (lưới icon ứng dụng)
 *
 * - Hiện ngay sau khi đăng nhập (dashboard.html không có #module) và khi bấm "Ứng Dụng".
 * - Chỉ hiện các phân hệ mà tài khoản được phép (dùng chung getMenuForRole với sidebar).
 * - Bấm icon → mở phân hệ. Địa chỉ #home để nút Back của trình duyệt / điện thoại quay về đây.
 * - Không đổi phân quyền, không gọi API mới.
 */
(function () {
    'use strict';

    // Tên ngắn hiển thị dưới icon (giống tên app trên Launchpad)
    const SHORT = {
        'ai-assistant': 'Trợ Lý AI', 'workplace': 'Workplace',
        'admin-dash': 'Doanh Thu', 'business-health': 'Sức Khoẻ DN', 'admin-products': 'Sản Phẩm',
        'cost-price': 'Giá Vốn', 'admin-approve': 'Duyệt Báo Giá', 'settings': 'Cài Đặt', 'admin-users': 'Tài Khoản',
        'sale-crm': 'Khách Hàng', 'portal-accounts': 'Duyệt Portal', 'portal-settings': 'Cổng Khách',
        'sale-orders': 'Tạo Đơn', 'order-history': 'Đơn Hàng', 'return-orders': 'Trả Hàng',
        'sales-commissions': 'Hoa Hồng', 'sale-boq': 'Báo Giá BOQ', 'boq-list': 'DS BOQ',
        'suppliers': 'Nhà Cung Cấp', 'import-orders': 'Nhập Khẩu', 'purchases': 'Mua Hàng', 'procurement-inventory': 'Giá Vốn Kho',
        'inventory-dash': 'Tồn Kho', 'warehouse-in': 'Nhập Kho', 'warehouse-out': 'Xuất Kho',
        'project-list': 'Hồ Sơ Dự Án', 'om-schedule': 'Bảo Trì O&M', 'warranty-list': 'Mã Serial',
        'project-contractors': 'Chỉ Định Thầu', 'contractor-teams': 'Nhà Thầu', 'marketplace': 'Sàn Đấu Thầu',
        'hr-employees': 'Nhân Sự', 'attendance-manager': 'Chấm Công', 'debt-kpi': 'KPI Thu Nợ', 'payroll-manager': 'Bảng Lương',
        'finance-loans': 'Khoản Vay', 'finance-capital': 'Nguồn Vốn',
        'accounting-vault': 'Két Hồ Sơ', 'accounting-cashbook': 'Sổ Quỹ', 'debt-book': 'Sổ Nợ',
        'accounting-cash': 'Phải Thu 131', 'accounting-payments': 'Phải Trả 331', 'contract-billing': 'Hợp Đồng',
        'accounting-vat': 'Hoá Đơn VAT', 'accounting-tax': 'Báo Cáo Thuế',
        'contractor-portal': 'Nghiệm Thu', 'contractor-my-profile': 'Năng Lực'
    };

    // Màu icon (gradient trên → dưới), chọn theo ý nghĩa giống các app hệ thống
    const C = {
        blue: ['#5ac8fa', '#1d72f3'], green: ['#86f07a', '#28b446'], teal: ['#5eead4', '#0d9488'],
        indigo: ['#a5b4fc', '#4f46e5'], purple: ['#d8b4fe', '#9333ea'], pink: ['#f9a8d4', '#db2777'],
        red: ['#fca5a5', '#dc2626'], orange: ['#fdba74', '#ea580c'], amber: ['#fde68a', '#f59e0b'],
        yellow: ['#fef08a', '#eab308'], brown: ['#d6b38a', '#9a6b3c'], slate: ['#cbd5e1', '#475569'],
        dark: ['#475569', '#0f172a'], cyan: ['#a5f3fc', '#0891b2'], lime: ['#d9f99d', '#65a30d'],
        rose: ['#fda4af', '#e11d48'], sky: ['#bae6fd', '#0284c7'], white: ['#ffffff', '#e2e8f0']
    };
    const COLOR = {
        'ai-assistant': 'purple', 'workplace': 'green',
        'admin-dash': 'orange', 'business-health': 'rose', 'admin-products': 'amber', 'cost-price': 'red',
        'admin-approve': 'teal', 'settings': 'slate', 'admin-users': 'dark',
        'sale-crm': 'brown', 'portal-accounts': 'lime', 'portal-settings': 'cyan', 'sale-orders': 'blue',
        'order-history': 'indigo', 'return-orders': 'orange', 'sales-commissions': 'green',
        'sale-boq': 'yellow', 'boq-list': 'amber',
        'suppliers': 'sky', 'import-orders': 'blue', 'purchases': 'pink', 'procurement-inventory': 'brown',
        'inventory-dash': 'teal', 'warehouse-in': 'green', 'warehouse-out': 'orange',
        'project-list': 'sky', 'om-schedule': 'slate', 'warranty-list': 'dark',
        'project-contractors': 'indigo', 'contractor-teams': 'purple', 'marketplace': 'red',
        'hr-employees': 'cyan', 'attendance-manager': 'indigo', 'debt-kpi': 'amber', 'payroll-manager': 'green',
        'finance-loans': 'blue', 'finance-capital': 'purple',
        'accounting-vault': 'dark', 'accounting-cashbook': 'green', 'debt-book': 'orange', 'accounting-cash': 'teal',
        'accounting-payments': 'rose', 'contract-billing': 'indigo', 'accounting-vat': 'sky', 'accounting-tax': 'lime',
        'contractor-portal': 'teal', 'contractor-my-profile': 'brown'
    };
    const FALLBACK = ['blue', 'green', 'orange', 'purple', 'teal', 'pink', 'indigo', 'amber'];

    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

    function currentUser() {
        try { return JSON.parse(localStorage.getItem('sungo_user') || 'null'); } catch (e) { return null; }
    }

    function allowedApps() {
        const u = currentUser();
        if (!u || typeof window.getMenuForRole !== 'function') return [];
        const groups = window.getMenuForRole(u.role, u.custom_modules, window.__rolePermissions) || [];
        const seen = new Set();
        const apps = [];
        groups.forEach(g => (g.items || []).forEach(it => {
            if (seen.has(it.id)) return;
            seen.add(it.id);
            apps.push({
                id: it.id,
                title: it.title,
                desc: it.desc || '',
                group: g.group,
                icon: String(it.icon || 'fa-circle').split(/\s+/).filter(c => c.startsWith('fa-')).join(' '),
                label: SHORT[it.id] || String(it.title).replace(/\s*\(.*?\)\s*/g, ' ').trim()
            });
        }));
        return apps;
    }

    function colorOf(id, i) {
        const key = COLOR[id] || FALLBACK[i % FALLBACK.length];
        return C[key] || C.blue;
    }

    function greeting() {
        const h = new Date().getHours();
        if (h < 11) return 'Chào buổi sáng';
        if (h < 14) return 'Chào buổi trưa';
        if (h < 18) return 'Chào buổi chiều';
        return 'Chào buổi tối';
    }

    // ------------------------------------------------------------------ giao diện
    function injectStyles() {
        if (document.getElementById('sungo-launcher-style')) return;
        const css = `
#sungo-launcher{position:fixed;inset:0;z-index:38;display:none;flex-direction:column;color:#fff;
  font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;
  background:
    radial-gradient(120% 70% at 50% 0%, rgba(15,23,42,.0) 0%, rgba(15,23,42,.0) 40%, transparent 100%),
    linear-gradient(180deg,#0b1220 0%,#1e3a5f 22%,#5b7690 40%,#6b7f8f 52%,#3c4f63 72%,#1e293b 100%);
  -webkit-user-select:none;user-select:none;overscroll-behavior:contain}
#sungo-launcher.is-open{display:flex;animation:sl-in .22s ease-out}
#sungo-launcher.is-closing{animation:sl-out .16s ease-in forwards}
@keyframes sl-in{from{opacity:0;transform:scale(1.04)}to{opacity:1;transform:none}}
@keyframes sl-out{from{opacity:1}to{opacity:0;transform:scale(1.03)}}
#sungo-launcher .sl-top{padding:max(14px,calc(env(safe-area-inset-top,0px) + 10px)) 16px 8px;display:flex;align-items:center;gap:10px}
#sungo-launcher .sl-brand{display:flex;align-items:center;gap:8px;font-weight:900;letter-spacing:.06em}
#sungo-launcher .sl-brand i{width:30px;height:30px;border-radius:9px;background:#f59e0b;color:#0f172a;display:flex;align-items:center;justify-content:center;font-size:14px}
#sungo-launcher .sl-btn{width:38px;height:38px;border-radius:12px;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.14);
  display:flex;align-items:center;justify-content:center;color:#fff;cursor:pointer;position:relative;transition:background .15s}
#sungo-launcher .sl-btn:hover{background:rgba(255,255,255,.22)}
#sungo-launcher .sl-btn .sl-dot{position:absolute;top:-4px;right:-4px;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:#ef4444;
  font-size:10px;font-weight:900;display:flex;align-items:center;justify-content:center;border:2px solid #1e3a5f}
#sungo-launcher .sl-avatar{width:38px;height:38px;border-radius:50%;overflow:hidden;background:linear-gradient(135deg,#f59e0b,#d97706);
  color:#0f172a;font-weight:900;font-size:13px;display:flex;align-items:center;justify-content:center;cursor:pointer;border:2px solid rgba(255,255,255,.35)}
#sungo-launcher .sl-avatar img{width:100%;height:100%;object-fit:cover}
#sungo-launcher .sl-head{text-align:center;padding:6px 16px 4px}
#sungo-launcher .sl-head h2{font-size:20px;font-weight:800;text-shadow:0 1px 3px rgba(0,0,0,.35)}
#sungo-launcher .sl-head p{font-size:12px;opacity:.75;margin-top:2px}
#sungo-launcher .sl-search{max-width:340px;margin:12px auto 4px;position:relative;padding:0 16px}
#sungo-launcher .sl-search input{width:100%;height:36px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.14);
  color:#fff;padding:0 12px 0 34px;font-size:14px;outline:none;-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)}
#sungo-launcher .sl-search input::placeholder{color:rgba(255,255,255,.65)}
#sungo-launcher .sl-search input:focus{border-color:rgba(255,255,255,.45);background:rgba(255,255,255,.2)}
#sungo-launcher .sl-search i{position:absolute;left:28px;top:11px;font-size:13px;opacity:.7}
#sungo-launcher .sl-scroll{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:18px 12px calc(96px + env(safe-area-inset-bottom,0px))}
#sungo-launcher .sl-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:22px 6px;max-width:1100px;margin:0 auto}
@media(min-width:480px){#sungo-launcher .sl-grid{grid-template-columns:repeat(5,minmax(0,1fr))}}
@media(min-width:768px){#sungo-launcher .sl-grid{grid-template-columns:repeat(6,minmax(0,1fr));gap:34px 12px}
  #sungo-launcher .sl-scroll{padding-bottom:40px}}
@media(min-width:1100px){#sungo-launcher .sl-grid{grid-template-columns:repeat(7,minmax(0,1fr))}}
#sungo-launcher .sl-app{display:flex;flex-direction:column;align-items:center;gap:7px;background:none;border:0;color:inherit;cursor:pointer;
  padding:4px 0;border-radius:16px;outline:none;-webkit-tap-highlight-color:transparent}
#sungo-launcher .sl-app:focus-visible .sl-ico{box-shadow:0 0 0 3px #fff,0 8px 18px rgba(0,0,0,.35)}
#sungo-launcher .sl-ico{width:62px;height:62px;border-radius:15px;display:flex;align-items:center;justify-content:center;position:relative;
  font-size:26px;color:#fff;box-shadow:0 6px 14px rgba(0,0,0,.28),inset 0 1px 0 rgba(255,255,255,.45),inset 0 -2px 6px rgba(0,0,0,.12);
  transition:transform .15s ease}
#sungo-launcher .sl-ico::after{content:"";position:absolute;inset:0;border-radius:inherit;background:linear-gradient(180deg,rgba(255,255,255,.28),rgba(255,255,255,0) 48%);pointer-events:none}
#sungo-launcher .sl-ico i{filter:drop-shadow(0 1px 1px rgba(0,0,0,.25));position:relative;z-index:1}
#sungo-launcher .sl-ico.is-light{color:#1e293b}
@media(min-width:768px){#sungo-launcher .sl-ico{width:84px;height:84px;border-radius:20px;font-size:34px}}
#sungo-launcher .sl-app:hover .sl-ico{transform:translateY(-2px) scale(1.04)}
#sungo-launcher .sl-app:active .sl-ico{transform:scale(.92);filter:brightness(.85)}
#sungo-launcher .sl-label{font-size:11.5px;font-weight:600;line-height:1.2;text-align:center;max-width:92px;text-shadow:0 1px 3px rgba(0,0,0,.5);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
@media(min-width:768px){#sungo-launcher .sl-label{font-size:13px;max-width:120px}}
#sungo-launcher .sl-badge{position:absolute;top:-6px;right:-6px;z-index:2;min-width:22px;height:22px;padding:0 6px;border-radius:11px;background:#ef4444;
  color:#fff;font-size:11px;font-weight:900;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,.35)}
#sungo-launcher .sl-empty{text-align:center;opacity:.8;font-size:14px;padding:40px 0}
#sungo-launcher .sl-menu{position:absolute;right:16px;top:calc(max(14px,calc(env(safe-area-inset-top,0px) + 10px)) + 46px);width:240px;
  background:rgba(15,23,42,.92);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);border:1px solid rgba(255,255,255,.12);border-radius:16px;
  padding:8px;display:none;z-index:3;box-shadow:0 20px 40px rgba(0,0,0,.4)}
#sungo-launcher .sl-menu.is-open{display:block}
#sungo-launcher .sl-menu .sl-who{padding:8px 10px 10px;border-bottom:1px solid rgba(255,255,255,.1);margin-bottom:6px}
#sungo-launcher .sl-menu .sl-who b{display:block;font-size:14px}
#sungo-launcher .sl-menu .sl-who span{font-size:11px;color:#fbbf24;font-weight:700}
#sungo-launcher .sl-menu button{width:100%;text-align:left;padding:10px;border-radius:10px;font-size:13px;font-weight:600;color:#e2e8f0;background:none;border:0;
  cursor:pointer;display:flex;align-items:center;gap:10px}
#sungo-launcher .sl-menu button:hover{background:rgba(255,255,255,.08)}
#sungo-launcher .sl-menu button.sl-danger{color:#fca5a5}
body.sungo-launcher-open{overflow:hidden}
body.sungo-launcher-open #btn-notif-mobile,body.sungo-launcher-open #sungo-ai-fab{display:none!important}
`;
        const st = document.createElement('style');
        st.id = 'sungo-launcher-style';
        st.textContent = css;
        document.head.appendChild(st);
    }

    function ensureRoot() {
        let root = document.getElementById('sungo-launcher');
        if (root) return root;
        injectStyles();
        root = document.createElement('div');
        root.id = 'sungo-launcher';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-label', 'Ứng dụng SUNGO ERP');
        root.innerHTML = `
            <div class="sl-top">
                <div class="sl-brand"><i class="fas fa-solar-panel"></i><span><span style="color:#fbbf24">SUNGO</span>ERP</span></div>
                <div style="flex:1"></div>
                <button type="button" class="sl-btn" id="sl-btn-ai" title="Trợ Lý AI" aria-label="Trợ Lý AI"><i class="fas fa-robot"></i></button>
                <button type="button" class="sl-btn" id="sl-btn-bell" title="Thông báo" aria-label="Thông báo"><i class="fas fa-bell"></i><span class="sl-dot" id="sl-bell-dot" style="display:none">0</span></button>
                <div class="sl-avatar" id="sl-avatar" title="Tài khoản" role="button" tabindex="0" aria-label="Tài khoản">AD</div>
                <div class="sl-menu" id="sl-menu">
                    <div class="sl-who"><b id="sl-menu-name"></b><span id="sl-menu-role"></span></div>
                    <button type="button" data-act="avatar"><i class="fas fa-camera"></i> Đổi ảnh đại diện</button>
                    <button type="button" data-act="menu"><i class="fas fa-list"></i> Xem menu dạng danh sách</button>
                    <button type="button" data-act="reload"><i class="fas fa-rotate"></i> Tải lại ứng dụng</button>
                    <button type="button" data-act="logout" class="sl-danger"><i class="fas fa-right-from-bracket"></i> Đăng xuất</button>
                </div>
            </div>
            <div class="sl-head">
                <h2 id="sl-hello"></h2>
                <p id="sl-date"></p>
            </div>
            <div class="sl-search">
                <i class="fas fa-magnifying-glass"></i>
                <input type="search" id="sl-q" placeholder="Tìm kiếm ứng dụng" autocomplete="off" aria-label="Tìm kiếm ứng dụng">
            </div>
            <div class="sl-scroll"><div class="sl-grid" id="sl-grid" role="list"></div></div>`;
        document.body.appendChild(root);

        root.querySelector('#sl-q').addEventListener('input', () => renderGrid());
        root.querySelector('#sl-q').addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                const first = root.querySelector('.sl-app');
                if (first) first.click();
            }
        });
        root.querySelector('#sl-grid').addEventListener('click', e => {
            const btn = e.target.closest('.sl-app');
            if (btn) openApp(btn.dataset.id, btn.dataset.title);
        });
        root.querySelector('#sl-btn-ai').addEventListener('click', () => window.SungoAI && window.SungoAI.toggle(true));
        root.querySelector('#sl-btn-bell').addEventListener('click', () => window.modNotifications && window.modNotifications.togglePanel(true));
        const av = root.querySelector('#sl-avatar');
        const menu = root.querySelector('#sl-menu');
        av.addEventListener('click', e => { e.stopPropagation(); menu.classList.toggle('is-open'); });
        av.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); menu.classList.toggle('is-open'); } });
        root.addEventListener('click', e => { if (!e.target.closest('#sl-menu') && !e.target.closest('#sl-avatar')) menu.classList.remove('is-open'); });
        menu.addEventListener('click', e => {
            const b = e.target.closest('button[data-act]');
            if (!b) return;
            menu.classList.remove('is-open');
            const act = b.dataset.act;
            if (act === 'avatar') window.openChangeAvatarModal && window.openChangeAvatarModal();
            if (act === 'reload') window.location.reload();
            if (act === 'logout') window.logout && window.logout();
            if (act === 'menu') {
                hide();
                if (window.innerWidth < 768) window.openMobileSidebar && window.openMobileSidebar();
                else window.toggleDesktopSidebar && window.toggleDesktopSidebar(false);
            }
        });
        return root;
    }

    function renderHeader() {
        const u = currentUser() || {};
        const name = u.name || u.username || '';
        const first = String(name).trim().split(/\s+/).pop() || '';
        document.getElementById('sl-hello').textContent = `${greeting()}${first ? ', ' + first : ''} 👋`;
        document.getElementById('sl-date').textContent = new Date().toLocaleDateString('vi-VN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
        document.getElementById('sl-menu-name').textContent = name;
        document.getElementById('sl-menu-role').textContent = u.role || '';
        const av = document.getElementById('sl-avatar');
        const initials = String(name || u.role || 'AD').substring(0, 2).toUpperCase();
        if (u.avatar_url) av.innerHTML = `<img src="${esc(u.avatar_url)}" alt="">`;
        else av.textContent = initials;
        syncBadges();
    }

    function renderGrid() {
        const grid = document.getElementById('sl-grid');
        if (!grid) return;
        const q = fold(document.getElementById('sl-q').value.trim());
        let apps = allowedApps();
        if (q) apps = apps.filter(a => fold(a.label + ' ' + a.title + ' ' + a.desc + ' ' + a.group).includes(q));
        if (!apps.length) {
            grid.innerHTML = `<div class="sl-empty" style="grid-column:1/-1">${q ? 'Không tìm thấy ứng dụng phù hợp' : 'Tài khoản chưa được cấp quyền phân hệ nào'}</div>`;
            return;
        }
        const wp = window.__wpUnreadCount || 0;
        grid.innerHTML = apps.map((a, i) => {
            const [c1, c2] = colorOf(a.id, i);
            const light = COLOR[a.id] === 'white' || COLOR[a.id] === 'yellow';
            const badge = a.id === 'workplace' && wp > 0 ? `<span class="sl-badge" id="sl-badge-workplace">${wp > 99 ? '99+' : wp}</span>` : '';
            return `<button type="button" class="sl-app" role="listitem" data-id="${esc(a.id)}" data-title="${esc(a.title)}" title="${esc(a.title)}${a.desc ? ' — ' + esc(a.desc) : ''}">
                <span class="sl-ico${light ? ' is-light' : ''}" style="background:linear-gradient(180deg,${c1},${c2})">${badge}<i class="fas ${esc(a.icon)}"></i></span>
                <span class="sl-label">${esc(a.label)}</span>
            </button>`;
        }).join('');
    }

    function syncBadges() {
        const dot = document.getElementById('sl-bell-dot');
        if (dot) {
            const src = document.getElementById('notif-badge-desktop') || document.getElementById('notif-badge-mobile');
            const n = src && !src.classList.contains('hidden') ? src.textContent.trim() : '';
            dot.style.display = n && n !== '0' ? 'flex' : 'none';
            dot.textContent = n;
        }
    }

    // ------------------------------------------------------------------ mở / đóng
    let isOpen = false;

    function show(opts = {}) {
        const root = ensureRoot();
        renderHeader();
        renderGrid();
        root.classList.remove('is-closing');
        root.classList.add('is-open');
        document.body.classList.add('sungo-launcher-open');
        isOpen = true;
        if (window.closeMobileSidebar) window.closeMobileSidebar();
        if (window.location.hash !== '#home' && !opts.noHash) {
            history.pushState(null, '', '#home');
        }
        const pt = document.getElementById('page-title');
        if (pt) pt.textContent = 'Ứng Dụng';
        refreshBottomNav();
        if (window.innerWidth >= 768) setTimeout(() => document.getElementById('sl-q')?.focus({ preventScroll: true }), 60);
    }

    function hide() {
        const root = document.getElementById('sungo-launcher');
        if (!root || !isOpen) return;
        isOpen = false;
        document.body.classList.remove('sungo-launcher-open');
        root.classList.add('is-closing');
        setTimeout(() => { if (!isOpen) root.classList.remove('is-open', 'is-closing'); }, 160);
        const q = document.getElementById('sl-q');
        if (q) q.value = '';
        document.getElementById('sl-menu')?.classList.remove('is-open');
    }

    function openApp(id, title) {
        if (id === 'ai-assistant') { window.SungoAI && window.SungoAI.toggle(true); return; }
        hide();
        if (typeof window.loadModule === 'function') window.loadModule(id, title);
    }

    function refreshBottomNav() {
        const u = currentUser();
        if (u && typeof window.renderMobileBottomNav === 'function') {
            window.renderMobileBottomNav(u.role, isOpen ? '__home__' : window.__currentModuleId);
        }
    }

    // Esc: quay lại phân hệ đang mở (nếu có)
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && isOpen && window.__currentModuleId) {
            const menu = document.getElementById('sl-menu');
            if (menu && menu.classList.contains('is-open')) { menu.classList.remove('is-open'); return; }
            history.back();
        }
    });

    // Badge Workplace & chuông: cập nhật cả trên màn hình chính
    const origWp = window.updateWorkplaceBottomBadge;
    if (typeof origWp === 'function') {
        window.updateWorkplaceBottomBadge = function (n) {
            origWp.apply(this, arguments);
            if (isOpen) renderGrid();
        };
    }
    setInterval(() => { if (isOpen) syncBadges(); }, 3000);

    window.SungoLauncher = {
        show, hide, toggle: () => (isOpen ? hide() : show()),
        isOpen: () => isOpen,
        refresh: () => { if (isOpen) { renderHeader(); renderGrid(); } }
    };
})();
