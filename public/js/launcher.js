/**
 * SUNGO ERP – Màn hình chính kiểu Launchpad (lưới icon ứng dụng)
 *
 * - Hiện ngay sau khi đăng nhập (dashboard.html không có #module) và khi bấm "Ứng Dụng".
 * - Chỉ hiện các phân hệ mà tài khoản được phép (dùng chung getMenuForRole với sidebar).
 * - Bấm icon → mở phân hệ. Địa chỉ #home để nút Back của trình duyệt / điện thoại quay về đây.
 * - Nhân viên tự sắp xếp: giữ lâu 1 icon (hoặc bấm nút Sắp xếp) → icon rung → kéo thả đổi chỗ,
 *   bấm "–" để ẩn app ít dùng → Xong. Lưu theo từng nhân viên: máy này (localStorage) + server
 *   (/api/ui-prefs/launcher) để điện thoại và máy tính dùng chung một thứ tự.
 * - Không đổi phân quyền: ẩn / sắp xếp chỉ là giao diện, app không có quyền thì vẫn không hiện.
 */
(function () {
    'use strict';

    // Tên ngắn hiển thị dưới icon (giống tên app trên Launchpad)
    const SHORT = {
        'ai-assistant': 'Trợ Lý AI', 'workplace': 'Workplace', 'my-hub': 'Cá Nhân', 'holding-hub': 'Công Ty Con',
        'admin-dash': 'Doanh Thu', 'business-health': 'Sức Khoẻ DN', 'admin-products': 'Sản Phẩm',
        'cost-price': 'Giá Vốn', 'admin-approve': 'Duyệt Báo Giá', 'settings': 'Cài Đặt', 'admin-users': 'Tài Khoản', 'security-center': 'Bảo Mật', 'trash-bin': 'Thùng Rác',
        'zalo-crm': 'Zalo CRM', 'fb-fanpage': 'FB Fanpage', 'branch-pos': 'Đơn Chi Nhánh', 'price-list': 'Bảng Giá PDF', 'sale-crm': 'Khách Hàng', 'portal-accounts': 'Duyệt Portal', 'portal-settings': 'Cổng Khách', 'vattusolar-admin': 'VattuSolar',
        'sale-orders': 'Tạo Đơn', 'order-history': 'Đơn Hàng', 'return-orders': 'Trả Hàng',
        'sales-commissions': 'Hoa Hồng', 'sale-boq': 'Báo Giá BOQ', 'boq-list': 'DS BOQ', 'admin-boq-combos': 'Mẫu Combo BOQ',
        'suppliers': 'Nhà Cung Cấp', 'import-orders': 'Nhập Khẩu', 'purchases': 'Mua Hàng', 'procurement-inventory': 'Giá Vốn Kho',
        'inventory-dash': 'Tồn Kho', 'warehouse-in': 'Nhập Kho', 'warehouse-out': 'Xuất Kho',
        'project-list': 'Hồ Sơ Dự Án', 'om-schedule': 'Bảo Trì O&M', 'warranty-list': 'Mã Serial',
        'project-contractors': 'Chỉ Định Thầu', 'contractor-teams': 'Nhà Thầu', 'marketplace': 'Sàn Đấu Thầu',
        'hr-employees': 'Nhân Sự', 'attendance-manager': 'Chấm Công', 'debt-kpi': 'KPI Thu Nợ', 'payroll-manager': 'Bảng Lương',
        'finance-loans': 'Khoản Vay', 'finance-capital': 'Nguồn Vốn',
        'accounting-vault': 'Két Hồ Sơ', 'accounting-cashbook': 'Sổ Quỹ', 'accounting-bank-recon': 'So Khớp NH', 'expense-book': 'Sổ Chi', 'debt-book': 'Sổ Nợ',
        'accounting-cash': 'Phải Thu 131', 'accounting-payments': 'Phải Trả 331', 'contract-billing': 'Hợp Đồng',
        'accounting-vat': 'HĐĐT Bán Hàng', 'accounting-input-vat': 'HĐ Đầu Vào', 'accounting-tax': 'Báo Cáo Thuế',
        'contractor-portal': 'Nghiệm Thu', 'contractor-my-profile': 'Năng Lực'
    };

    // Màu kính mờ Liquid Glass (rgba tint + viền phản quang ánh sáng iOS 26)
    const C = {
        blue: ['rgba(56, 189, 248, 0.42)', 'rgba(29, 114, 243, 0.58)', 'rgba(125, 211, 252, 0.62)'],
        green: ['rgba(74, 222, 128, 0.40)', 'rgba(22, 163, 74, 0.58)', 'rgba(134, 239, 172, 0.62)'],
        teal: ['rgba(45, 212, 191, 0.40)', 'rgba(13, 148, 136, 0.58)', 'rgba(153, 246, 228, 0.60)'],
        indigo: ['rgba(129, 140, 248, 0.42)', 'rgba(79, 70, 229, 0.58)', 'rgba(199, 210, 254, 0.60)'],
        purple: ['rgba(192, 132, 252, 0.42)', 'rgba(147, 51, 234, 0.58)', 'rgba(233, 213, 255, 0.62)'],
        pink: ['rgba(244, 114, 182, 0.42)', 'rgba(219, 39, 119, 0.58)', 'rgba(251, 207, 232, 0.60)'],
        red: ['rgba(248, 113, 113, 0.42)', 'rgba(220, 38, 38, 0.58)', 'rgba(254, 202, 202, 0.60)'],
        orange: ['rgba(251, 146, 60, 0.44)', 'rgba(234, 88, 12, 0.60)', 'rgba(254, 215, 170, 0.62)'],
        amber: ['rgba(251, 191, 36, 0.46)', 'rgba(217, 119, 6, 0.60)', 'rgba(254, 240, 138, 0.66)'],
        yellow: ['rgba(253, 224, 71, 0.48)', 'rgba(202, 138, 4, 0.62)', 'rgba(254, 249, 195, 0.68)'],
        brown: ['rgba(194, 150, 104, 0.42)', 'rgba(146, 98, 52, 0.58)', 'rgba(231, 205, 178, 0.58)'],
        slate: ['rgba(148, 163, 184, 0.34)', 'rgba(71, 85, 105, 0.54)', 'rgba(226, 232, 240, 0.52)'],
        dark: ['rgba(100, 116, 139, 0.32)', 'rgba(15, 23, 42, 0.66)', 'rgba(203, 213, 225, 0.48)'],
        cyan: ['rgba(34, 211, 238, 0.42)', 'rgba(8, 145, 178, 0.58)', 'rgba(165, 243, 252, 0.62)'],
        lime: ['rgba(163, 230, 53, 0.40)', 'rgba(101, 163, 13, 0.58)', 'rgba(217, 249, 157, 0.60)'],
        rose: ['rgba(251, 113, 133, 0.42)', 'rgba(225, 29, 72, 0.58)', 'rgba(254, 205, 211, 0.62)'],
        sky: ['rgba(56, 189, 248, 0.42)', 'rgba(2, 132, 199, 0.58)', 'rgba(186, 230, 253, 0.62)'],
        white: ['rgba(255, 255, 255, 0.50)', 'rgba(226, 232, 240, 0.62)', 'rgba(255, 255, 255, 0.75)']
    };
    const COLOR = {
        'ai-assistant': 'purple', 'workplace': 'green', 'my-hub': 'teal', 'holding-hub': 'amber',
        'admin-dash': 'orange', 'business-health': 'rose', 'admin-products': 'amber', 'cost-price': 'red',
        'admin-approve': 'teal', 'settings': 'slate', 'admin-users': 'dark', 'security-center': 'red', 'trash-bin': 'rose',
        'zalo-crm': 'blue', 'fb-fanpage': 'indigo', 'branch-pos': 'green', 'price-list': 'amber', 'sale-crm': 'brown', 'portal-accounts': 'lime', 'portal-settings': 'cyan', 'vattusolar-admin': 'green', 'sale-orders': 'blue',
        'order-history': 'indigo', 'return-orders': 'orange', 'sales-commissions': 'green',
        'sale-boq': 'yellow', 'boq-list': 'amber', 'admin-boq-combos': 'orange',
        'suppliers': 'sky', 'import-orders': 'blue', 'purchases': 'pink', 'procurement-inventory': 'brown',
        'inventory-dash': 'teal', 'warehouse-in': 'green', 'warehouse-out': 'orange',
        'project-list': 'sky', 'om-schedule': 'slate', 'warranty-list': 'dark',
        'project-contractors': 'indigo', 'contractor-teams': 'purple', 'marketplace': 'red',
        'hr-employees': 'cyan', 'attendance-manager': 'indigo', 'debt-kpi': 'amber', 'payroll-manager': 'green',
        'finance-loans': 'blue', 'finance-capital': 'purple',
        'accounting-vault': 'dark', 'accounting-cashbook': 'green', 'accounting-bank-recon': 'blue', 'expense-book': 'rose', 'debt-book': 'orange', 'accounting-cash': 'teal',
        'accounting-payments': 'rose', 'contract-billing': 'indigo', 'accounting-vat': 'sky', 'accounting-input-vat': 'indigo', 'accounting-tax': 'lime',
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
        const isSubCompany = window.__sungoCompany && (window.__sungoCompany.is_subsidiary || (window.__sungoCompany.code && window.__sungoCompany.code !== 'HQ'));
        groups.forEach(g => (g.items || []).forEach(it => {
            if (seen.has(it.id)) return;
            if (isSubCompany && it.id === 'holding-hub') return;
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
#sungo-launcher{position:fixed;inset:0;z-index:38;display:none;flex-direction:column;color:#f8fafc;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text",ui-sans-serif,system-ui,'Segoe UI',Roboto,sans-serif;
  background-color:#060a14;
  background-image:
    radial-gradient(circle at 18% 12%, rgba(251,191,36,.24) 0%, transparent 45%),
    radial-gradient(circle at 84% 18%, rgba(56,189,248,.24) 0%, transparent 48%),
    radial-gradient(circle at 50% 82%, rgba(99,102,241,.20) 0%, transparent 52%),
    linear-gradient(180deg,#0b1326 0%,#091224 46%,#050811 100%);
  -webkit-user-select:none;user-select:none;overscroll-behavior:contain}
#sungo-launcher.is-open{display:flex;animation:sl-in .22s cubic-bezier(.22,1,.36,1)}
#sungo-launcher.is-closing{animation:sl-out .16s ease-in forwards}
@keyframes sl-in{from{opacity:0;transform:scale(1.03)}to{opacity:1;transform:none}}
@keyframes sl-out{from{opacity:1}to{opacity:0;transform:scale(1.02)}}
#sungo-launcher .sl-top{padding:max(14px,calc(env(safe-area-inset-top,0px) + 10px)) 16px 8px;display:flex;align-items:center;gap:10px}
#sungo-launcher .sl-brand{display:flex;align-items:center;gap:9px;font-weight:900;letter-spacing:.06em;text-shadow:0 2px 12px rgba(0,0,0,.35)}
#sungo-launcher .sl-brand i{width:32px;height:32px;border-radius:10px;
  background:linear-gradient(145deg,rgba(255,255,255,.32),rgba(251,191,36,.32));
  border:1px solid rgba(254,240,138,.55);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.55),0 6px 16px rgba(245,158,11,.25);
  -webkit-backdrop-filter:blur(18px) saturate(190%);backdrop-filter:blur(18px) saturate(190%);
  color:#fde047;display:flex;align-items:center;justify-content:center;font-size:14px}
#sungo-launcher .sl-btn{width:38px;height:38px;border-radius:13px;
  background:linear-gradient(145deg,rgba(255,255,255,.16),rgba(255,255,255,.05));
  border:1px solid rgba(255,255,255,.22);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.34),0 8px 20px rgba(0,0,0,.28);
  -webkit-backdrop-filter:blur(24px) saturate(190%);backdrop-filter:blur(24px) saturate(190%);
  display:flex;align-items:center;justify-content:center;color:#fff;cursor:pointer;position:relative;transition:transform .14s ease,background .15s}
#sungo-launcher .sl-btn:hover{background:linear-gradient(145deg,rgba(255,255,255,.24),rgba(255,255,255,.10))}
#sungo-launcher .sl-btn:active{transform:scale(.93)}
#sungo-launcher .sl-btn .sl-dot{position:absolute;top:-4px;right:-4px;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:#ef4444;
  font-size:10px;font-weight:900;display:flex;align-items:center;justify-content:center;border:1.5px solid rgba(255,255,255,.65);box-shadow:0 2px 8px rgba(239,68,68,.5)}
#sungo-launcher .sl-avatar{width:38px;height:38px;border-radius:50%;overflow:hidden;
  background:linear-gradient(145deg,rgba(254,240,138,.95),rgba(217,119,6,.92));
  box-shadow:inset 0 1px 1px rgba(255,255,255,.65),0 6px 16px rgba(245,158,11,.28);
  color:#090e1a;font-weight:900;font-size:13px;display:flex;align-items:center;justify-content:center;cursor:pointer;border:1.5px solid rgba(255,255,255,.48)}
#sungo-launcher .sl-avatar img{width:100%;height:100%;object-fit:cover}
#sungo-launcher .sl-head{text-align:center;padding:6px 16px 4px}
#sungo-launcher .sl-head h2{font-size:21px;font-weight:800;letter-spacing:-.01em;text-shadow:0 2px 10px rgba(0,0,0,.4)}
#sungo-launcher .sl-head p{font-size:12px;color:#cbd5e1;opacity:.85;margin-top:2px}
#sungo-launcher .sl-search{max-width:410px;margin:12px auto 4px;padding:0 16px;display:flex;gap:8px;align-items:center}
#sungo-launcher .sl-search-box{position:relative;flex:1;min-width:0}
#sungo-launcher .sl-search input{width:100%;height:38px;border-radius:14px;
  border:1px solid rgba(255,255,255,.22);
  background:linear-gradient(145deg,rgba(255,255,255,.15),rgba(255,255,255,.05));
  box-shadow:inset 0 1px 0 rgba(255,255,255,.28),0 8px 22px rgba(0,0,0,.25);
  color:#fff;padding:0 12px 0 36px;font-size:14px;font-weight:500;outline:none;
  -webkit-backdrop-filter:blur(26px) saturate(190%);backdrop-filter:blur(26px) saturate(190%);transition:border-color .18s,background .18s}
#sungo-launcher .sl-search input::placeholder{color:rgba(226,232,240,.68)}
#sungo-launcher .sl-search input:focus{border-color:rgba(251,191,36,.65);background:rgba(15,23,42,.55)}
#sungo-launcher .sl-search-box i{position:absolute;left:13px;top:12px;font-size:13px;color:rgba(255,255,255,.78)}
#sungo-launcher .sl-edit-btn{width:38px;height:38px;border-radius:13px;flex-shrink:0}
#sungo-launcher .sl-scroll{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:18px 12px calc(104px + env(safe-area-inset-bottom,0px))}
#sungo-launcher .sl-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:22px 6px;max-width:1100px;margin:0 auto}
@media(min-width:480px){#sungo-launcher .sl-grid{grid-template-columns:repeat(5,minmax(0,1fr))}}
@media(min-width:768px){#sungo-launcher .sl-grid{grid-template-columns:repeat(6,minmax(0,1fr));gap:34px 12px}
  #sungo-launcher .sl-scroll{padding-bottom:44px}}
@media(min-width:1100px){#sungo-launcher .sl-grid{grid-template-columns:repeat(7,minmax(0,1fr))}}
#sungo-launcher .sl-app{display:flex;flex-direction:column;align-items:center;gap:7px;background:none;border:0;color:inherit;cursor:pointer;
  padding:4px 0;border-radius:18px;outline:none;-webkit-tap-highlight-color:transparent}
#sungo-launcher .sl-app:focus-visible .sl-ico{box-shadow:0 0 0 3px #fff,0 10px 24px rgba(0,0,0,.4)}
/* Apple iOS 26 Liquid Glass App Tile */
#sungo-launcher .sl-ico{width:64px;height:64px;border-radius:17px;display:flex;align-items:center;justify-content:center;position:relative;
  font-size:25px;color:#fff;
  -webkit-backdrop-filter:blur(22px) saturate(195%);backdrop-filter:blur(22px) saturate(195%);
  box-shadow:
    inset 0 1.5px .5px rgba(255,255,255,.55),
    inset 0 -2px 6px rgba(0,0,0,.22),
    0 12px 26px rgba(0,0,0,.38);
  transition:transform .16s cubic-bezier(.22,1,.36,1),box-shadow .16s ease}
#sungo-launcher .sl-ico::after{content:"";position:absolute;inset:0;border-radius:inherit;
  background:linear-gradient(145deg,rgba(255,255,255,.32) 0%,rgba(255,255,255,.06) 44%,rgba(255,255,255,0) 65%);pointer-events:none}
#sungo-launcher .sl-ico i{filter:drop-shadow(0 2px 5px rgba(0,0,0,.32));position:relative;z-index:1}
#sungo-launcher .sl-ico.is-light{color:#fef9c3}
@media(min-width:768px){#sungo-launcher .sl-ico{width:84px;height:84px;border-radius:22px;font-size:33px}}
#sungo-launcher .sl-app:hover .sl-ico{transform:translateY(-3px) scale(1.045)}
#sungo-launcher .sl-app:active .sl-ico{transform:scale(.92);filter:brightness(.92)}
#sungo-launcher .sl-label{font-size:11.5px;font-weight:600;line-height:1.22;text-align:center;max-width:94px;color:#f1f5f9;
  text-shadow:0 1px 4px rgba(0,0,0,.65);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
@media(min-width:768px){#sungo-launcher .sl-label{font-size:13px;max-width:120px}}
#sungo-launcher .sl-badge{position:absolute;top:-6px;right:-6px;z-index:2;min-width:22px;height:22px;padding:0 6px;border-radius:11px;background:#ef4444;
  border:1.5px solid rgba(255,255,255,.72);color:#fff;font-size:11px;font-weight:900;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,.4)}
#sungo-launcher .sl-empty{text-align:center;opacity:.82;font-size:14px;padding:40px 0}
#sungo-launcher .sl-menu{position:absolute;right:16px;top:calc(max(14px,calc(env(safe-area-inset-top,0px) + 10px)) + 48px);width:258px;
  background-color:rgba(13,20,38,.72);
  background-image:linear-gradient(145deg,rgba(255,255,255,.16) 0%,rgba(255,255,255,.04) 55%,rgba(56,189,248,.06) 100%);
  -webkit-backdrop-filter:blur(36px) saturate(195%);backdrop-filter:blur(36px) saturate(195%);
  border:1px solid rgba(255,255,255,.22);border-radius:22px;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.35),0 24px 56px rgba(0,0,0,.55);
  padding:9px;display:none;z-index:3}
#sungo-launcher .sl-menu.is-open{display:block}
#sungo-launcher .sl-menu .sl-who{padding:8px 11px 10px;border-bottom:1px solid rgba(255,255,255,.12);margin-bottom:6px}
#sungo-launcher .sl-menu .sl-who b{display:block;font-size:14px;color:#fff}
#sungo-launcher .sl-menu .sl-who span{font-size:11px;color:#fde047;font-weight:700}
#sungo-launcher .sl-menu button{width:100%;text-align:left;padding:10px 11px;border-radius:12px;font-size:13px;font-weight:600;color:#f1f5f9;background:none;border:0;
  cursor:pointer;display:flex;align-items:center;gap:10px;transition:background .14s}
#sungo-launcher .sl-menu button:hover{background:rgba(255,255,255,.12)}
#sungo-launcher .sl-menu button.sl-danger{color:#fda4af}
/* ---- chế độ sắp xếp ---- */
#sungo-launcher .sl-editbar{display:none;max-width:560px;margin:12px auto 4px;padding:0 16px;align-items:center;gap:8px}
#sungo-launcher.is-editing .sl-editbar{display:flex}
#sungo-launcher.is-editing .sl-search{display:none}
#sungo-launcher .sl-editbar .sl-hint{flex:1;min-width:0;font-size:12px;font-weight:600;opacity:.92;line-height:1.3}
#sungo-launcher .sl-pill{height:35px;padding:0 15px;border-radius:18px;border:1px solid rgba(255,255,255,.24);
  background:linear-gradient(145deg,rgba(255,255,255,.18),rgba(255,255,255,.06));
  box-shadow:inset 0 1px 0 rgba(255,255,255,.32);
  -webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);
  color:#fff;font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap}
#sungo-launcher .sl-pill:hover{background:rgba(255,255,255,.24)}
#sungo-launcher .sl-pill.is-primary{background:linear-gradient(180deg,#fde047,#f59e0b);border-color:rgba(254,240,138,.65);color:#090e1a}
#sungo-launcher .sl-pill.is-primary:hover{filter:brightness(1.05)}
#sungo-launcher .sl-app{-webkit-touch-callout:none}
#sungo-launcher.is-editing .sl-app{touch-action:none;cursor:grab}
#sungo-launcher.is-editing .sl-app:hover .sl-ico{transform:none}
#sungo-launcher.is-editing .sl-grid .sl-ico{animation:sl-jiggle .28s ease-in-out infinite alternate}
#sungo-launcher.is-editing .sl-grid .sl-app:nth-child(2n) .sl-ico{animation-delay:-.14s;animation-duration:.32s}
#sungo-launcher.is-editing .sl-grid .sl-app:nth-child(3n) .sl-ico{animation-delay:-.07s}
@keyframes sl-jiggle{from{transform:rotate(-1.6deg)}to{transform:rotate(1.6deg)}}
@media (prefers-reduced-motion:reduce){#sungo-launcher.is-editing .sl-grid .sl-ico{animation:none}}
#sungo-launcher .sl-x{position:absolute;top:-7px;left:-7px;z-index:3;width:24px;height:24px;border-radius:50%;background:rgba(15,23,42,.82);
  -webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);
  border:1.5px solid rgba(255,255,255,.78);color:#fff;font-size:15px;font-weight:900;line-height:1;display:none;align-items:center;justify-content:center;
  box-shadow:0 3px 8px rgba(0,0,0,.45);cursor:pointer}
#sungo-launcher .sl-x.is-add{background:rgba(22,163,74,.9)}
#sungo-launcher.is-editing .sl-x{display:flex}
#sungo-launcher .sl-app.sl-placeholder{opacity:.25}
#sungo-launcher .sl-ghost{position:fixed;z-index:10;pointer-events:none;margin:0;transform:scale(1.12);transition:transform .12s ease;
  filter:drop-shadow(0 16px 26px rgba(0,0,0,.5))}
#sungo-launcher .sl-ghost .sl-ico{animation:none!important}
#sungo-launcher .sl-ghost .sl-x{display:none!important}
#sungo-launcher .sl-tray{max-width:1100px;margin:30px auto 0;padding:14px 10px 6px;border-top:1px dashed rgba(255,255,255,.26);display:none}
#sungo-launcher.is-editing .sl-tray.has-items{display:block}
#sungo-launcher .sl-tray h3{font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;opacity:.82;margin:0 0 14px 4px}
#sungo-launcher .sl-tray .sl-grid .sl-ico{animation:none;filter:grayscale(.55) brightness(.9)}
body.sungo-launcher-open{overflow:hidden}
body.sungo-launcher-open #btn-notif-mobile,body.sungo-launcher-open #sungo-ai-fab{display:none!important}
#sl-ws-top-pill{display:none;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;
  background:linear-gradient(135deg,rgba(255,255,255,.16),rgba(251,191,36,.16));
  border:1px solid rgba(254,240,138,.52);box-shadow:inset 0 1px 0 rgba(255,255,255,.32),0 6px 18px rgba(0,0,0,.28);
  color:#fff;font-size:12px;font-weight:800;cursor:pointer;backdrop-filter:blur(22px) saturate(185%);-webkit-backdrop-filter:blur(22px) saturate(185%);transition:transform .12s ease,background .15s ease}
#sl-ws-top-pill:active{transform:scale(.95)}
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
                <button type="button" id="sl-ws-top-pill" onclick="window.SungoWorkspace && window.SungoWorkspace.openMobileShopSheet()" title="Chuyển Công Ty / Chi Nhánh"></button>
                <div style="flex:1"></div>
                <button type="button" class="sl-btn" id="sl-btn-ai" title="Trợ Lý AI" aria-label="Trợ Lý AI"><i class="fas fa-robot"></i></button>
                <button type="button" class="sl-btn" id="sl-btn-bell" title="Thông báo" aria-label="Thông báo"><i class="fas fa-bell"></i><span class="sl-dot" id="sl-bell-dot" style="display:none">0</span></button>
                <div class="sl-avatar" id="sl-avatar" title="Tài khoản" role="button" tabindex="0" aria-label="Tài khoản">AD</div>
                <div class="sl-menu" id="sl-menu">
                    <div class="sl-who"><b id="sl-menu-name"></b><span id="sl-menu-role"></span></div>
                    <button type="button" data-act="arrange"><i class="fas fa-up-down-left-right"></i> Sắp xếp ứng dụng</button>
                    <button type="button" data-act="avatar"><i class="fas fa-camera"></i> Hồ sơ &amp; Ảnh đại diện</button>
                    <button type="button" data-act="privacy"><i class="fas fa-user-shield"></i> Tài khoản &amp; Quyền riêng tư</button>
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
                <div class="sl-search-box">
                    <i class="fas fa-magnifying-glass"></i>
                    <input type="search" id="sl-q" placeholder="Tìm kiếm ứng dụng" autocomplete="off" aria-label="Tìm kiếm ứng dụng">
                </div>
                <button type="button" class="sl-btn sl-edit-btn" id="sl-edit-btn" title="Sắp xếp ứng dụng" aria-label="Sắp xếp ứng dụng"><i class="fas fa-up-down-left-right"></i></button>
            </div>
            <div class="sl-editbar">
                <span class="sl-hint">Kéo thả để đổi chỗ · Bấm <b>–</b> để ẩn</span>
                <button type="button" class="sl-pill" id="sl-reset">Mặc định</button>
                <button type="button" class="sl-pill is-primary" id="sl-done">Xong</button>
            </div>
            <div class="sl-scroll" id="sl-scroll">
                <div class="sl-grid" id="sl-grid" role="list"></div>
                <div class="sl-tray" id="sl-tray">
                    <h3>Ứng dụng đã ẩn · bấm + để hiện lại</h3>
                    <div class="sl-grid" id="sl-tray-grid" role="list"></div>
                </div>
            </div>`;
        document.body.appendChild(root);

        root.querySelector('#sl-q').addEventListener('input', () => renderGrid());
        root.querySelector('#sl-q').addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                const first = root.querySelector('.sl-app');
                if (first) first.click();
            }
        });
        root.querySelector('#sl-grid').addEventListener('click', e => {
            if (suppressClick) { suppressClick = false; e.preventDefault(); return; }
            const x = e.target.closest('.sl-x');
            const btn = e.target.closest('.sl-app');
            if (!btn) return;
            if (editing) { if (x) hideApp(btn.dataset.id); return; }
            openApp(btn.dataset.id, btn.dataset.title);
        });
        root.querySelector('#sl-tray-grid').addEventListener('click', e => {
            const btn = e.target.closest('.sl-app');
            if (btn && editing) unhideApp(btn.dataset.id);
        });
        root.querySelector('#sl-edit-btn').addEventListener('click', () => enterEdit());
        root.querySelector('#sl-done').addEventListener('click', () => exitEdit());
        root.querySelector('#sl-reset').addEventListener('click', () => {
            commitLayout({ order: [], hidden: [] });
            renderGrid();
            if (window.showToast) window.showToast('Đã đưa các icon về thứ tự mặc định', 'success');
        });
        const g = root.querySelector('#sl-grid');
        g.addEventListener('pointerdown', onPointerDown);
        g.addEventListener('keydown', onGridKey);
        g.addEventListener('contextmenu', e => { if (e.target.closest('.sl-app') && (editing || pressTimer)) e.preventDefault(); });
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
            if (act === 'arrange') enterEdit();
            if (act === 'avatar') window.openChangeAvatarModal && window.openChangeAvatarModal('avatar');
            if (act === 'privacy') {
                if (window.openChangeAvatarModal) {
                    window.openChangeAvatarModal('avatar');
                    if (window.switchGlobalProfileTab) window.switchGlobalProfileTab('privacy');
                }
            }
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

    function appHtml(a, i, opts = {}) {
        const [c1, c2, rim] = colorOf(a.id, i);
        const light = COLOR[a.id] === 'white' || COLOR[a.id] === 'yellow';
        const wp = window.__wpUnreadCount || 0;
        const badge = !opts.tray && a.id === 'workplace' && wp > 0 ? `<span class="sl-badge" id="sl-badge-workplace">${wp > 99 ? '99+' : wp}</span>` : '';
        const x = opts.tray
            ? `<span class="sl-x is-add" aria-hidden="true">+</span>`
            : `<span class="sl-x" role="button" aria-label="Ẩn ${esc(a.label)}" title="Ẩn khỏi màn hình">–</span>`;
        const borderRim = rim || 'rgba(255,255,255,.32)';
        return `<button type="button" class="sl-app" role="listitem" data-id="${esc(a.id)}" data-title="${esc(a.title)}" title="${esc(a.title)}${a.desc ? ' — ' + esc(a.desc) : ''}">
            <span class="sl-ico${light ? ' is-light' : ''}" style="background:linear-gradient(145deg,${c1} 0%,${c2} 100%);border:1px solid ${borderRim}">${x}${badge}<i class="fas ${esc(a.icon)}"></i></span>
            <span class="sl-label">${esc(a.label)}</span>
        </button>`;
    }

    function renderGrid() {
        const grid = document.getElementById('sl-grid');
        if (!grid) return;
        const qEl = document.getElementById('sl-q');
        const q = editing ? '' : fold(qEl.value.trim());
        const all = orderedApps(allowedApps());
        const hidden = hiddenSet();
        const tray = document.getElementById('sl-tray');
        const trayGrid = document.getElementById('sl-tray-grid');
        const colorIdx = new Map(allowedApps().map((a, i) => [a.id, i])); // màu cố định theo vị trí mặc định

        let apps;
        if (q) apps = all.filter(a => fold(a.label + ' ' + a.title + ' ' + a.desc + ' ' + a.group).includes(q)); // tìm cả app đã ẩn
        else apps = all.filter(a => !hidden.has(a.id));

        if (!apps.length) {
            const msg = q ? 'Không tìm thấy ứng dụng phù hợp'
                : (all.length ? 'Bạn đã ẩn tất cả ứng dụng — bấm nút Sắp xếp để hiện lại' : 'Tài khoản chưa được cấp quyền phân hệ nào');
            grid.innerHTML = `<div class="sl-empty" style="grid-column:1/-1">${msg}</div>`;
        } else {
            grid.innerHTML = apps.map(a => appHtml(a, colorIdx.get(a.id) || 0)).join('');
        }

        const hiddenApps = all.filter(a => hidden.has(a.id));
        trayGrid.innerHTML = hiddenApps.map(a => appHtml(a, colorIdx.get(a.id) || 0, { tray: true })).join('');
        tray.classList.toggle('has-items', hiddenApps.length > 0);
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

    // ------------------------------------------------------------------ thứ tự & ẩn (theo nhân viên)
    let layout = null;          // { order: [id...], hidden: [id...], updatedAt }
    let editing = false;
    let drag = null;            // trạng thái kéo thả
    let pending = null;         // đã nhấn, chưa kéo đủ xa
    let pressTimer = null;      // giữ lâu để vào chế độ sắp xếp
    let suppressClick = false;
    let serverSynced = false;
    let pushTimer = null;

    const layoutKey = () => 'sungo_launcher_layout_' + ((currentUser() || {}).id || 'guest');
    function loadLocal() {
        try { return JSON.parse(localStorage.getItem(layoutKey()) || 'null'); } catch (e) { return null; }
    }
    function saveLocal(l) {
        try { localStorage.setItem(layoutKey(), JSON.stringify(l)); } catch (e) { /* bộ nhớ trình duyệt bị chặn */ }
    }
    function pushServer(l) {
        clearTimeout(pushTimer);
        pushTimer = setTimeout(() => {
            fetch('/api/ui-prefs/launcher', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ layout: l })
            }).catch(() => {});
        }, 600);
    }
    async function syncFromServer() {
        if (serverSynced) return;
        serverSynced = true;
        try {
            const r = await fetch('/api/ui-prefs/launcher');
            const d = await r.json();
            if (!d || !d.success) return;
            const srv = d.layout;
            const loc = layout || loadLocal();
            if (srv && (!loc || (srv.updatedAt || 0) > (loc.updatedAt || 0))) {
                layout = srv;
                saveLocal(srv);
                if (isOpen && !drag) renderGrid();
            } else if (loc && (!srv || (loc.updatedAt || 0) > (srv.updatedAt || 0))) {
                pushServer(loc);
            }
        } catch (e) { serverSynced = false; }
    }
    function commitLayout(l) {
        layout = { order: l.order || [], hidden: l.hidden || [], updatedAt: Date.now() };
        saveLocal(layout);
        pushServer(layout);
    }
    function hiddenSet() { return new Set((layout && layout.hidden) || []); }
    function orderedApps(apps) {
        const order = (layout && layout.order) || [];
        const pos = new Map(order.map((id, i) => [id, i]));
        const def = new Map(apps.map((a, i) => [a.id, i]));
        return apps.slice().sort((a, b) => {
            const pa = pos.has(a.id) ? pos.get(a.id) : null;
            const pb = pos.has(b.id) ? pos.get(b.id) : null;
            if (pa !== null && pb !== null) return pa - pb;
            if (pa !== null) return -1;   // app đã xếp đứng trước
            if (pb !== null) return 1;    // app mới được cấp quyền thêm vào cuối
            return def.get(a.id) - def.get(b.id);
        });
    }
    function currentOrderFromDom() {
        const grid = document.getElementById('sl-grid');
        const visible = [...grid.querySelectorAll('.sl-app')].map(n => n.dataset.id);
        const hidden = hiddenSet();
        const rest = orderedApps(allowedApps()).map(a => a.id).filter(id => hidden.has(id) && !visible.includes(id));
        return visible.concat(rest);
    }
    function hideApp(id) {
        const hidden = hiddenSet();
        hidden.add(id);
        commitLayout({ order: currentOrderFromDom(), hidden: [...hidden] });
        renderGrid();
    }
    function unhideApp(id) {
        const hidden = hiddenSet();
        hidden.delete(id);
        const order = currentOrderFromDom().filter(x => x !== id);
        order.push(id); // hiện lại ở cuối
        commitLayout({ order, hidden: [...hidden] });
        renderGrid();
    }

    function enterEdit() {
        const root = ensureRoot();
        if (!isOpen) show();
        editing = true;
        const q = document.getElementById('sl-q');
        if (q) q.value = '';
        document.getElementById('sl-menu')?.classList.remove('is-open');
        root.classList.add('is-editing');
        renderGrid();
    }
    function exitEdit() {
        const root = document.getElementById('sungo-launcher');
        cancelDrag();
        editing = false;
        if (root) root.classList.remove('is-editing');
        renderGrid();
    }

    // ---- kéo thả bằng Pointer Events (chuột + cảm ứng) ----
    function onPointerDown(e) {
        const app = e.target.closest('.sl-app');
        if (!app || (e.pointerType === 'mouse' && e.button !== 0)) return;
        if (e.target.closest('.sl-x')) return;
        const pt = { x: e.clientX, y: e.clientY };

        if (!editing) {
            // Giữ lâu 0,5 giây (không di chuyển) → vào chế độ sắp xếp
            clearTimeout(pressTimer);
            const startPt = pt;
            const onMove = ev => { if (Math.hypot(ev.clientX - startPt.x, ev.clientY - startPt.y) > 8) clear(); };
            const clear = () => {
                clearTimeout(pressTimer); pressTimer = null;
                document.removeEventListener('pointermove', onMove);
                document.removeEventListener('pointerup', clear);
                document.removeEventListener('pointercancel', clear);
            };
            document.addEventListener('pointermove', onMove);
            document.addEventListener('pointerup', clear);
            document.addEventListener('pointercancel', clear);
            pressTimer = setTimeout(() => {
                clear();
                suppressClick = true;
                if (navigator.vibrate) { try { navigator.vibrate(12); } catch (_) {} }
                enterEdit();
                setTimeout(() => { suppressClick = false; }, 700);
            }, 500);
            return;
        }

        e.preventDefault();
        pending = { el: app, start: pt, id: e.pointerId };
        document.addEventListener('pointermove', onPointerMove, { passive: false });
        document.addEventListener('pointerup', onPointerUp);
        document.addEventListener('pointercancel', onPointerUp);
    }

    function onPointerMove(e) {
        if (pending && !drag) {
            if (Math.hypot(e.clientX - pending.start.x, e.clientY - pending.start.y) < 6) return;
            beginDrag(pending.el, pending.start);
            pending = null;
        }
        if (!drag) return;
        e.preventDefault();
        drag.x = e.clientX; drag.y = e.clientY;
        drag.ghost.style.left = (drag.x - drag.dx) + 'px';
        drag.ghost.style.top = (drag.y - drag.dy) + 'px';
        reorderAt(drag.x, drag.y);
    }

    function beginDrag(el, pt) {
        const r = el.getBoundingClientRect();
        const ghost = el.cloneNode(true);
        ghost.classList.add('sl-ghost');
        ghost.style.width = r.width + 'px';
        ghost.style.height = r.height + 'px';
        ghost.style.left = r.left + 'px';
        ghost.style.top = r.top + 'px';
        document.getElementById('sungo-launcher').appendChild(ghost);
        el.classList.add('sl-placeholder');
        drag = { el, ghost, dx: pt.x - r.left, dy: pt.y - r.top, x: pt.x, y: pt.y, raf: 0, moved: false };
        const loop = () => { if (!drag) return; autoScroll(); drag.raf = requestAnimationFrame(loop); };
        drag.raf = requestAnimationFrame(loop);
    }

    function autoScroll() {
        const sc = document.getElementById('sl-scroll');
        const r = sc.getBoundingClientRect();
        const edge = 70;
        if (drag.y < r.top + edge) sc.scrollTop -= Math.ceil((r.top + edge - drag.y) / 6);
        else if (drag.y > r.bottom - edge) sc.scrollTop += Math.ceil((drag.y - (r.bottom - edge)) / 6);
        else return;
        reorderAt(drag.x, drag.y);
    }

    function flip(mutate) {
        const grid = document.getElementById('sl-grid');
        const items = [...grid.querySelectorAll('.sl-app')];
        const first = new Map(items.map(n => [n, n.getBoundingClientRect()]));
        mutate();
        items.forEach(n => {
            const a = first.get(n), b = n.getBoundingClientRect();
            const dx = a.left - b.left, dy = a.top - b.top;
            if (!dx && !dy) return;
            n.style.transition = 'none';
            n.style.translate = `${dx}px ${dy}px`;
            requestAnimationFrame(() => {
                n.style.transition = 'translate .2s ease';
                n.style.translate = '0px 0px';
            });
        });
    }

    function reorderAt(x, y) {
        const grid = document.getElementById('sl-grid');
        const ph = drag.el;
        drag.ghost.style.visibility = 'hidden';
        const under = document.elementFromPoint(x, y);
        drag.ghost.style.visibility = '';
        const target = under && under.closest('#sl-grid .sl-app');
        // Bỏ qua icon đang trượt về chỗ mới (tránh giật qua lại)
        if (target && target.getAnimations && target.getAnimations().length) return;
        if (performance.now() < (drag.lockUntil || 0)) return;
        if (target && target !== ph) {
            const items = [...grid.querySelectorAll('.sl-app')];
            const from = items.indexOf(ph), to = items.indexOf(target);
            flip(() => grid.insertBefore(ph, from < to ? target.nextSibling : target));
            drag.moved = true;
            drag.lockUntil = performance.now() + 120;
            return;
        }
        // Kéo ra sau icon cuối cùng → đưa về cuối
        const items = [...grid.querySelectorAll('.sl-app')];
        const last = items[items.length - 1];
        if (last && last !== ph) {
            const lr = last.getBoundingClientRect();
            if (y > lr.bottom || (y > lr.top && x > lr.right)) {
                flip(() => grid.appendChild(ph));
                drag.moved = true;
            }
        }
    }

    function onPointerUp() {
        document.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('pointerup', onPointerUp);
        document.removeEventListener('pointercancel', onPointerUp);
        pending = null;
        if (!drag) return;
        const d = drag;
        drag = null;
        cancelAnimationFrame(d.raf);
        const r = d.el.getBoundingClientRect();
        d.ghost.style.transition = 'left .15s ease, top .15s ease, transform .15s ease';
        d.ghost.style.left = r.left + 'px';
        d.ghost.style.top = r.top + 'px';
        d.ghost.style.transform = 'scale(1)';
        setTimeout(() => { d.ghost.remove(); d.el.classList.remove('sl-placeholder'); }, 150);
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 50);
        if (d.moved) commitLayout({ order: currentOrderFromDom(), hidden: [...hiddenSet()] });
    }

    function cancelDrag() {
        if (drag) {
            cancelAnimationFrame(drag.raf);
            drag.ghost.remove();
            drag.el.classList.remove('sl-placeholder');
            drag = null;
        }
        pending = null;
        document.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('pointerup', onPointerUp);
        document.removeEventListener('pointercancel', onPointerUp);
    }

    // Bàn phím trong chế độ sắp xếp: mũi tên trái/phải di chuyển icon đang chọn, Delete để ẩn
    function onGridKey(e) {
        if (!editing) return;
        const app = e.target.closest('.sl-app');
        if (!app) return;
        const grid = document.getElementById('sl-grid');
        const items = [...grid.querySelectorAll('.sl-app')];
        const i = items.indexOf(app);
        let j = null;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = i - 1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = i + 1;
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); hideApp(app.dataset.id); return; }
        if (j === null || j < 0 || j >= items.length) return;
        e.preventDefault();
        flip(() => grid.insertBefore(app, j > i ? items[j].nextSibling : items[j]));
        app.focus();
        commitLayout({ order: currentOrderFromDom(), hidden: [...hiddenSet()] });
    }

    // ------------------------------------------------------------------ mở / đóng
    let isOpen = false;

    function show(opts = {}) {
        const root = ensureRoot();
        if (!layout) layout = loadLocal();
        syncFromServer();
        renderHeader();
        if (window.SungoWorkspace && typeof window.SungoWorkspace.renderLaunchpadShopControls === 'function') {
            window.SungoWorkspace.renderLaunchpadShopControls();
        }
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
        if (editing) exitEdit();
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
        if (e.key === 'Escape' && isOpen && editing) { if (!drag) exitEdit(); return; }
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
            if (isOpen && !drag) renderGrid();
        };
    }
    setInterval(() => { if (isOpen) syncBadges(); }, 3000);

    window.SungoLauncher = {
        show, hide, toggle: () => (isOpen ? hide() : show()),
        isOpen: () => isOpen,
        refresh: () => {
            if (isOpen) {
                renderHeader();
                renderGrid();
            }
            if (window.SungoWorkspace && typeof window.SungoWorkspace.renderLaunchpadShopControls === 'function') {
                window.SungoWorkspace.renderLaunchpadShopControls();
            }
        },
        arrange: () => enterEdit(),
        isEditing: () => editing
    };
})();
