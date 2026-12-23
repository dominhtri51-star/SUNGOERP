/**
 * SUNGO ERP – Màn hình chính kiểu Launchpad (lưới icon ứng dụng + Nhóm thư mục kiểu iOS)
 *
 * - Hiện ngay sau khi đăng nhập (dashboard.html không có #module) và khi bấm "Ứng Dụng".
 * - Chỉ hiện các phân hệ mà tài khoản được phép (dùng chung getMenuForRole với sidebar).
 * - Bấm icon → mở phân hệ. Bấm nhóm thư mục → mở popup kính mờ kiểu iOS.
 * - Nhân viên tự sắp xếp & tạo nhóm:
 *     + Giữ lâu 1 icon (hoặc bấm nút Sắp xếp ✛) → icon rung → kéo thả đổi chỗ,
 *       kéo 1 app đè vào tâm app khác (hoặc vào 1 nhóm) để GOM NHÓM kiểu iPhone,
 *       hoặc bấm nút "+ Tạo nhóm" để chọn nhanh nhiều app cùng lúc!
 *     + Bấm "–" để ẩn app ít dùng, hoặc "×" để giải tán nhóm (đưa các app ra ngoài, không mất app).
 * - Lưu theo từng nhân viên: localStorage + server (/api/ui-prefs/launcher) để điện thoại và máy tính đồng bộ.
 * - Không đổi phân quyền: ẩn / nhóm / sắp xếp chỉ là giao diện, app không có quyền vẫn không hiện.
 */
(function () {
    'use strict';

    // Tên ngắn hiển thị dưới icon (giống tên app trên Launchpad)
    const SHORT = {
        'ai-assistant': 'Trợ Lý AI', 'workplace': 'Workplace', 'media-library': 'Kho Media', 'my-hub': 'Cá Nhân', 'holding-hub': 'Công Ty Con',
        'admin-dash': 'Doanh Thu', 'business-health': 'Sức Khoẻ DN', 'admin-products': 'Sản Phẩm',
        'cost-price': 'Giá Vốn', 'admin-approve': 'Duyệt Báo Giá', 'settings': 'Cài Đặt', 'admin-users': 'Tài Khoản', 'security-center': 'Bảo Mật', 'trash-bin': 'Thùng Rác',
        'zalo-crm': 'Zalo CRM', 'fb-fanpage': 'FB Fanpage', 'branch-pos': 'Đơn Chi Nhánh', 'price-list': 'Bảng Giá PDF', 'sale-crm': 'Khách Hàng', 'portal-accounts': 'Duyệt Portal', 'portal-settings': 'Cổng Khách', 'vattusolar-admin': 'VattuSolar',
        'sale-orders': 'Tạo Đơn', 'order-history': 'Đơn Hàng', 'return-orders': 'Trả Hàng',
        'sales-commissions': 'Hoa Hồng', 'sale-boq': 'Báo Giá BOQ', 'boq-list': 'DS BOQ', 'admin-boq-combos': 'Mẫu Combo BOQ',
        'suppliers': 'Nhà Cung Cấp', 'import-orders': 'Nhập Khẩu', 'purchases': 'Mua Hàng', 'procurement-inventory': 'Giá Vốn Kho',
        'inventory-dash': 'Tồn Kho', 'warehouse-in': 'Nhập Kho', 'warehouse-out': 'Xuất Kho',
        'project-list': 'Hồ Sơ Dự Án', 'om-schedule': 'Bảo Trì O&M', 'warranty-hub': 'Xử Lý BH', 'warranty-list': 'Mã Serial',
        'project-contractors': 'Quản Lý Dự Án', 'contractor-teams': 'Nhà Thầu', 'marketplace': 'Sàn Đấu Thầu',
        'hr-employees': 'Nhân Sự', 'attendance-manager': 'Chấm Công', 'debt-kpi': 'KPI Thu Nợ', 'payroll-manager': 'Bảng Lương',
        'finance-loans': 'Khoản Vay', 'finance-capital': 'Nguồn Vốn',
        'accounting-vault': 'Két Hồ Sơ', 'accounting-cashbook': 'Sổ Quỹ', 'accounting-bank-recon': 'So Khớp NH', 'accounting-inventory-156': 'Kho Sổ 1561', 'expense-book': 'Sổ Chi', 'debt-book': 'Sổ Nợ',
        'accounting-cash': 'Phải Thu 131', 'accounting-payments': 'Phải Trả 331', 'contract-billing': 'Hợp Đồng',
        'accounting-vat': 'HĐĐT Bán Hàng', 'accounting-input-vat': 'HĐ Đầu Vào', 'accounting-tax': 'Báo Cáo Thuế',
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
        'ai-assistant': 'purple', 'workplace': 'green', 'media-library': 'rose', 'my-hub': 'teal', 'holding-hub': 'amber',
        'admin-dash': 'orange', 'business-health': 'rose', 'admin-products': 'amber', 'cost-price': 'red',
        'admin-approve': 'teal', 'settings': 'slate', 'admin-users': 'dark', 'security-center': 'red', 'trash-bin': 'rose',
        'zalo-crm': 'blue', 'fb-fanpage': 'indigo', 'branch-pos': 'green', 'price-list': 'amber', 'sale-crm': 'brown', 'portal-accounts': 'lime', 'portal-settings': 'cyan', 'vattusolar-admin': 'green', 'sale-orders': 'blue',
        'order-history': 'indigo', 'return-orders': 'orange', 'sales-commissions': 'green',
        'sale-boq': 'yellow', 'boq-list': 'amber', 'admin-boq-combos': 'orange',
        'suppliers': 'sky', 'import-orders': 'blue', 'purchases': 'pink', 'procurement-inventory': 'brown',
        'inventory-dash': 'teal', 'warehouse-in': 'green', 'warehouse-out': 'orange',
        'project-list': 'sky', 'om-schedule': 'slate', 'warranty-hub': 'orange', 'warranty-list': 'dark',
        'project-contractors': 'indigo', 'contractor-teams': 'purple', 'marketplace': 'red',
        'hr-employees': 'cyan', 'attendance-manager': 'indigo', 'debt-kpi': 'amber', 'payroll-manager': 'green',
        'finance-loans': 'blue', 'finance-capital': 'purple',
        'accounting-vault': 'dark', 'accounting-cashbook': 'green', 'accounting-bank-recon': 'blue', 'accounting-inventory-156': 'amber', 'expense-book': 'rose', 'debt-book': 'orange', 'accounting-cash': 'teal',
        'accounting-payments': 'rose', 'contract-billing': 'indigo', 'accounting-vat': 'sky', 'accounting-input-vat': 'indigo', 'accounting-tax': 'lime',
        'contractor-portal': 'teal', 'contractor-my-profile': 'brown'
    };
    const FALLBACK = ['blue', 'green', 'orange', 'purple', 'teal', 'pink', 'indigo', 'amber'];
    const QUICK_FOLDER_NAMES = ['Bán Hàng', 'Kế Toán', 'Kho & Mua', 'Dự Án', 'Nhân Sự', 'CSKH & Zalo', 'Quản Trị'];

    const isFolderId = id => /^fld_[a-z0-9_-]{1,40}$/i.test(String(id || ''));
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fold = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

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
            if (typeof window.isModuleHiddenForActiveCompany === 'function' && window.isModuleHiddenForActiveCompany(it.id)) return;
            seen.add(it.id);
            apps.push({
                id: it.id,
                title: it.title,
                desc: it.desc || '',
                group: g.group || '',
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

    function suggestFolderName(appA, appB) {
        const gA = String(appA && appA.group || '').trim();
        const gB = String(appB && appB.group || '').trim();
        const raw = gA || gB || 'Nhóm mới';
        const cleaned = raw.replace(/^[^\p{L}\p{N}]+/u, '').trim();
        if (!cleaned) return 'Nhóm mới';
        if (cleaned.length <= 20) return cleaned;
        return cleaned.split(/[&–-]/)[0].trim().slice(0, 20) || 'Nhóm mới';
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
#sungo-launcher .sl-top{padding:max(14px,calc(env(safe-area-inset-top,0px) + 10px)) 12px 8px;display:flex;align-items:center;gap:6px;min-width:0;width:100%;box-sizing:border-box}
#sungo-launcher .sl-brand{display:flex;align-items:center;gap:6px;font-weight:900;font-size:13px;letter-spacing:.03em;flex-shrink:0}
#sungo-launcher .sl-brand i{width:28px;height:28px;flex-shrink:0;border-radius:8px;background:#f59e0b;color:#0f172a;display:flex;align-items:center;justify-content:center;font-size:13px}
#sungo-launcher #sl-ws-top-pill{flex:0 1 auto;min-width:0;max-width:42vw;overflow:hidden;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;padding:5px 10px}
#sungo-launcher #sl-ws-top-pill > span:not(:first-child),
#sungo-launcher #sl-ws-top-pill .ws-pill-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 auto;text-align:left}
#sungo-launcher .sl-btn{width:34px;height:34px;min-width:34px;min-height:34px;flex-shrink:0;border-radius:11px;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.14);
  display:flex;align-items:center;justify-content:center;color:#fff;cursor:pointer;position:relative;transition:background .15s}
#sungo-launcher .sl-btn:hover{background:rgba(255,255,255,.22)}
#sungo-launcher .sl-btn .sl-dot{position:absolute;top:-4px;right:-4px;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:#ef4444;
  font-size:10px;font-weight:900;display:flex;align-items:center;justify-content:center;border:2px solid #1e3a5f}
#sungo-launcher .sl-avatar{width:34px;height:34px;min-width:34px;min-height:34px;aspect-ratio:1/1;flex-shrink:0;border-radius:50%;overflow:hidden;background:linear-gradient(135deg,#f59e0b,#d97706);
  color:#0f172a;font-weight:900;font-size:13px;display:flex;align-items:center;justify-content:center;cursor:pointer;border:2px solid rgba(255,255,255,.35)}
#sungo-launcher .sl-avatar img{width:100%;height:100%;object-fit:cover}
#sungo-launcher .sl-head{text-align:center;padding:6px 16px 4px}
#sungo-launcher .sl-head h2{font-size:20px;font-weight:800;text-shadow:0 1px 3px rgba(0,0,0,.35)}
#sungo-launcher .sl-head p{font-size:12px;opacity:.75;margin-top:2px}
#sungo-launcher .sl-search{max-width:420px;margin:12px auto 4px;padding:0 16px;display:flex;gap:8px;align-items:center}
#sungo-launcher .sl-search-box{position:relative;flex:1;min-width:0}
#sungo-launcher .sl-search input{width:100%;height:36px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.14);
  color:#fff;padding:0 12px 0 34px;font-size:14px;outline:none;-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)}
#sungo-launcher .sl-search input::placeholder{color:rgba(255,255,255,.65)}
#sungo-launcher .sl-search input:focus{border-color:rgba(255,255,255,.45);background:rgba(255,255,255,.2)}
#sungo-launcher .sl-search-box i{position:absolute;left:12px;top:11px;font-size:13px;opacity:.7}
#sungo-launcher .sl-edit-btn{width:36px;height:36px;border-radius:10px;flex-shrink:0}
#sungo-launcher .sl-scroll{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:18px 12px calc(96px + env(safe-area-inset-bottom,0px))}
#sungo-launcher .sl-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:22px 6px;max-width:1100px;margin:0 auto}
@media(min-width:480px){#sungo-launcher .sl-grid{grid-template-columns:repeat(5,minmax(0,1fr))}}
@media(min-width:768px){#sungo-launcher .sl-grid{grid-template-columns:repeat(6,minmax(0,1fr));gap:34px 12px}
  #sungo-launcher .sl-scroll{padding-bottom:40px}}
@media(min-width:1100px){#sungo-launcher .sl-grid{grid-template-columns:repeat(7,minmax(0,1fr))}}
#sungo-launcher .sl-app{display:flex;flex-direction:column;align-items:center;gap:7px;background:none;border:0;color:inherit;cursor:pointer;
  padding:4px 0;border-radius:16px;outline:none;-webkit-tap-highlight-color:transparent;position:relative}
#sungo-launcher .sl-app:focus-visible .sl-ico{box-shadow:0 0 0 3px #fff,0 8px 18px rgba(0,0,0,.35)}
#sungo-launcher .sl-ico{width:62px;height:62px;border-radius:15px;display:flex;align-items:center;justify-content:center;position:relative;
  font-size:26px;color:#fff;box-shadow:0 6px 14px rgba(0,0,0,.28),inset 0 1px 0 rgba(255,255,255,.45),inset 0 -2px 6px rgba(0,0,0,.12);
  transition:transform .15s ease,box-shadow .15s ease}
#sungo-launcher .sl-ico::after{content:"";position:absolute;inset:0;border-radius:inherit;background:linear-gradient(180deg,rgba(255,255,255,.28),rgba(255,255,255,0) 48%);pointer-events:none}
#sungo-launcher .sl-ico i{filter:drop-shadow(0 1px 1px rgba(0,0,0,.25));position:relative;z-index:1}
#sungo-launcher .sl-ico.is-light{color:#1e293b}
@media(min-width:768px){#sungo-launcher .sl-ico{width:84px;height:84px;border-radius:20px;font-size:34px}}
#sungo-launcher .sl-app:hover .sl-ico{transform:translateY(-2px) scale(1.04)}
#sungo-launcher .sl-app:active .sl-ico{transform:scale(.92);filter:brightness(.85)}
#sungo-launcher .sl-label{font-size:11.5px;font-weight:600;line-height:1.2;text-align:center;max-width:92px;text-shadow:0 1px 3px rgba(0,0,0,.5);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
@media(min-width:768px){#sungo-launcher .sl-label{font-size:13px;max-width:120px}}
#sungo-launcher .sl-badge{position:absolute;top:-6px;right:-6px;z-index:3;min-width:22px;height:22px;padding:0 6px;border-radius:11px;background:#ef4444;
  color:#fff;font-size:11px;font-weight:900;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,.35)}
#sungo-launcher .sl-empty{text-align:center;opacity:.8;font-size:14px;padding:40px 0}

/* ---- iOS FROSTED GLASS FOLDER TILE ---- */
#sungo-launcher .sl-ico.sl-folder-ico{
  background:rgba(255,255,255,.24)!important;
  -webkit-backdrop-filter:blur(18px) saturate(165%);
  backdrop-filter:blur(18px) saturate(165%);
  border:1px solid rgba(255,255,255,.36);
  box-shadow:0 8px 20px rgba(0,0,0,.26),inset 0 1px 0 rgba(255,255,255,.48);
  padding:6px;box-sizing:border-box;
}
#sungo-launcher .sl-ico.sl-folder-ico::after{background:linear-gradient(180deg,rgba(255,255,255,.18),rgba(255,255,255,0) 55%)}
@media(min-width:768px){#sungo-launcher .sl-ico.sl-folder-ico{padding:8px}}
#sungo-launcher .sl-mini-grid{
  width:100%;height:100%;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);
  gap:3px;position:relative;z-index:1;align-content:start;
}
@media(min-width:768px){#sungo-launcher .sl-mini-grid{gap:4px}}
#sungo-launcher .sl-mini-ico{
  width:100%;height:100%;border-radius:4px;display:flex;align-items:center;justify-content:center;
  font-size:8px;color:#fff;box-shadow:0 1px 2px rgba(0,0,0,.22);overflow:hidden;
}
#sungo-launcher .sl-mini-ico.is-light{color:#1e293b}
@media(min-width:768px){#sungo-launcher .sl-mini-ico{border-radius:5px;font-size:10px}}
#sungo-launcher .sl-mini-ico i{filter:none}

/* ---- DRAG-TO-MERGE TARGET GLOW ---- */
#sungo-launcher .sl-app.is-drop-merge .sl-ico{
  transform:scale(1.16)!important;
  animation:none!important;
  box-shadow:0 0 0 3px rgba(255,255,255,.95),0 0 28px rgba(251,191,36,.72),0 10px 24px rgba(0,0,0,.4)!important;
}
#sungo-launcher .sl-app.is-drop-merge::before{
  content:"Gom nhóm";position:absolute;top:-22px;left:50%;transform:translateX(-50%);
  background:#f59e0b;color:#0f172a;font-size:10px;font-weight:900;padding:2px 7px;border-radius:999px;
  white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.35);z-index:5;pointer-events:none;
}

/* ---- iOS FOLDER OPEN OVERLAY ---- */
#sungo-launcher .sl-folder-overlay{
  position:fixed;inset:0;z-index:45;display:none;flex-direction:column;align-items:center;justify-content:center;
  padding:20px 16px calc(24px + env(safe-area-inset-bottom,0px));
  background:rgba(15,23,42,.56);-webkit-backdrop-filter:blur(22px) saturate(150%);backdrop-filter:blur(22px) saturate(150%);
  animation:sl-fade .18s ease-out;
}
#sungo-launcher .sl-folder-overlay.is-open{display:flex}
@keyframes sl-fade{from{opacity:0}to{opacity:1}}
#sungo-launcher .sl-folder-title-wrap{
  display:flex;align-items:center;justify-content:center;gap:8px;margin-bottom:16px;max-width:340px;width:100%;
}
#sungo-launcher .sl-folder-title-input{
  background:transparent;border:0;border-bottom:2px solid transparent;color:#fff;font-size:24px;font-weight:800;
  text-align:center;outline:none;padding:4px 10px;border-radius:12px;width:100%;max-width:300px;
  text-shadow:0 2px 8px rgba(0,0,0,.35);transition:background .15s,border-color .15s;
}
#sungo-launcher .sl-folder-title-input:focus{background:rgba(255,255,255,.16);border-bottom-color:#fbbf24}
#sungo-launcher .sl-folder-card{
  width:min(92vw,360px);max-height:66vh;overflow-y:auto;-webkit-overflow-scrolling:touch;
  background:rgba(255,255,255,.22);border:1px solid rgba(255,255,255,.36);border-radius:30px;
  padding:22px 16px;box-shadow:0 24px 60px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.45);
  animation:sl-pop .2s cubic-bezier(.2,.9,.3,1.08);
}
@media(min-width:768px){#sungo-launcher .sl-folder-card{width:min(86vw,500px);padding:26px 22px}}
@keyframes sl-pop{from{opacity:0;transform:scale(.82)}to{opacity:1;transform:scale(1)}}
#sungo-launcher .sl-folder-grid{
  display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px 8px;
}
@media(min-width:768px){#sungo-launcher .sl-folder-grid{grid-template-columns:repeat(4,minmax(0,1fr));gap:22px 12px}}
#sungo-launcher .sl-folder-grid .sl-ico{width:60px;height:60px;border-radius:15px;font-size:24px}
@media(min-width:768px){#sungo-launcher .sl-folder-grid .sl-ico{width:70px;height:70px;border-radius:17px;font-size:28px}}
#sungo-launcher .sl-folder-out{
  position:absolute;top:-7px;right:-7px;z-index:4;width:24px;height:24px;border-radius:50%;
  background:rgba(239,68,68,.92);border:1.5px solid #fff;color:#fff;font-size:11px;font-weight:900;
  display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,.35);cursor:pointer;
}
#sungo-launcher .sl-folder-actions{
  display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;margin-top:16px;
}

/* ---- MODAL TẠO / CHỈNH SỬA NHÓM NHANH ---- */
#sungo-launcher .sl-picker-overlay{
  position:fixed;inset:0;z-index:48;display:none;align-items:center;justify-content:center;padding:14px;
  background:rgba(15,23,42,.72);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);
}
#sungo-launcher .sl-picker-overlay.is-open{display:flex}
#sungo-launcher .sl-picker-box{
  width:min(96vw,520px);max-height:86vh;display:flex;flex-direction:column;
  background:#0f172a;border:1px solid rgba(255,255,255,.16);border-radius:24px;overflow:hidden;
  box-shadow:0 24px 60px rgba(0,0,0,.55);color:#fff;
}
#sungo-launcher .sl-picker-head{padding:14px 16px;border-bottom:1px solid rgba(255,255,255,.1);display:flex;align-items:center;justify-content:space-between;gap:8px}
#sungo-launcher .sl-picker-head h3{font-size:15px;font-weight:900;margin:0}
#sungo-launcher .sl-picker-body{padding:14px 16px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:12px}
#sungo-launcher .sl-picker-input{
  width:100%;height:40px;border-radius:12px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.08);
  color:#fff;padding:0 12px;font-size:14px;font-weight:700;outline:none;box-sizing:border-box;
}
#sungo-launcher .sl-picker-input:focus{border-color:#fbbf24;background:rgba(255,255,255,.14)}
#sungo-launcher .sl-chips{display:flex;flex-wrap:wrap;gap:6px}
#sungo-launcher .sl-chip{
  padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;background:rgba(255,255,255,.1);
  border:1px solid rgba(255,255,255,.16);color:#e2e8f0;cursor:pointer;
}
#sungo-launcher .sl-chip:hover{background:rgba(251,191,36,.22);border-color:#fbbf24;color:#fef3c7}
#sungo-launcher .sl-picker-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
@media(min-width:480px){#sungo-launcher .sl-picker-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}
#sungo-launcher .sl-pick-item{
  display:flex;flex-direction:column;align-items:center;gap:5px;padding:8px 4px;border-radius:14px;
  background:rgba(255,255,255,.05);border:1.5px solid transparent;cursor:pointer;position:relative;color:#fff;
  transition:background .12s,border-color .12s;
}
#sungo-launcher .sl-pick-item.is-picked{background:rgba(16,185,129,.22);border-color:#34d399}
#sungo-launcher .sl-pick-item.is-other{opacity:.62}
#sungo-launcher .sl-pick-ico{width:40px;height:40px;border-radius:11px;display:flex;align-items:center;justify-content:center;font-size:17px;color:#fff}
#sungo-launcher .sl-pick-ico.is-light{color:#1e293b}
#sungo-launcher .sl-pick-lbl{font-size:10.5px;font-weight:700;text-align:center;line-height:1.15;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#sungo-launcher .sl-pick-tag{font-size:9px;color:#fbbf24;font-weight:700;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#sungo-launcher .sl-pick-chk{
  position:absolute;top:5px;right:5px;width:18px;height:18px;border-radius:50%;background:#10b981;color:#fff;
  font-size:10px;font-weight:900;display:none;align-items:center;justify-content:center;
}
#sungo-launcher .sl-pick-item.is-picked .sl-pick-chk{display:flex}
#sungo-launcher .sl-picker-foot{padding:12px 16px;border-top:1px solid rgba(255,255,255,.1);display:flex;align-items:center;justify-content:space-between;gap:8px}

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

/* ---- chế độ sắp xếp ---- */
#sungo-launcher .sl-editbar{display:none;max-width:640px;margin:10px auto 4px;padding:0 12px;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center}
#sungo-launcher.is-editing .sl-editbar{display:flex}
#sungo-launcher.is-editing .sl-search{display:none}
#sungo-launcher .sl-editbar .sl-hint{width:100%;text-align:center;font-size:11.5px;font-weight:600;opacity:.9;line-height:1.3;margin-bottom:2px}
#sungo-launcher .sl-pill{height:33px;padding:0 12px;border-radius:17px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.14);
  color:#fff;font-size:12.5px;font-weight:700;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:5px}
#sungo-launcher .sl-pill:hover{background:rgba(255,255,255,.24)}
#sungo-launcher .sl-pill.is-primary{background:#f59e0b;border-color:#f59e0b;color:#0f172a}
#sungo-launcher .sl-pill.is-primary:hover{background:#fbbf24}
#sungo-launcher .sl-pill.is-green{background:rgba(16,185,129,.88);border-color:#34d399;color:#fff}
#sungo-launcher .sl-pill.is-green:hover{background:#10b981}
#sungo-launcher .sl-pill.is-danger{background:rgba(239,68,68,.24);border-color:rgba(248,113,113,.55);color:#fecaca}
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
#sungo-launcher .sl-x.is-ungroup{background:rgba(239,68,68,.9);font-size:12px}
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
                <button type="button" class="sl-btn" id="sl-btn-ai" style="display:none" title="Trợ Lý AI" aria-label="Trợ Lý AI"><i class="fas fa-robot"></i></button>
                <button type="button" class="sl-btn" id="sl-btn-bell" title="Thông báo" aria-label="Thông báo"><i class="fas fa-bell"></i><span class="sl-dot" id="sl-bell-dot" style="display:none">0</span></button>
                <div class="sl-avatar" id="sl-avatar" title="Tài khoản" role="button" tabindex="0" aria-label="Tài khoản">AD</div>
                <div class="sl-menu" id="sl-menu">
                    <div class="sl-who"><b id="sl-menu-name"></b><span id="sl-menu-role"></span></div>
                    <button type="button" data-act="new-folder"><i class="fas fa-folder-plus"></i> Tạo nhóm ứng dụng</button>
                    <button type="button" data-act="arrange"><i class="fas fa-up-down-left-right"></i> Sắp xếp &amp; gom nhóm</button>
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
                <button type="button" class="sl-btn sl-edit-btn" id="sl-new-folder-btn" title="Tạo nhóm ứng dụng" aria-label="Tạo nhóm ứng dụng"><i class="fas fa-folder-plus"></i></button>
                <button type="button" class="sl-btn sl-edit-btn" id="sl-edit-btn" title="Sắp xếp & gom nhóm ứng dụng" aria-label="Sắp xếp ứng dụng"><i class="fas fa-up-down-left-right"></i></button>
            </div>
            <div class="sl-editbar">
                <span class="sl-hint">Kéo đè lên nhau để <b>Gom nhóm</b> · Kéo sang bên để <b>Đổi chỗ</b> · Bấm <b>–</b> để ẩn</span>
                <button type="button" class="sl-pill is-green" id="sl-edit-new-folder"><i class="fas fa-folder-plus"></i> Tạo nhóm</button>
                <button type="button" class="sl-pill" id="sl-reset">Mặc định</button>
                <button type="button" class="sl-pill is-primary" id="sl-done">Xong</button>
            </div>
            <div class="sl-scroll" id="sl-scroll">
                <div class="sl-grid" id="sl-grid" role="list"></div>
                <div class="sl-tray" id="sl-tray">
                    <h3>Ứng dụng đã ẩn · bấm + để hiện lại</h3>
                    <div class="sl-grid" id="sl-tray-grid" role="list"></div>
                </div>
            </div>

            <!-- iOS FOLDER OVERLAY -->
            <div class="sl-folder-overlay" id="sl-folder-overlay" role="dialog" aria-label="Nhóm ứng dụng">
                <div class="sl-folder-title-wrap">
                    <input type="text" class="sl-folder-title-input" id="sl-folder-title-input" maxlength="40" aria-label="Tên nhóm ứng dụng">
                </div>
                <div class="sl-folder-card" id="sl-folder-card">
                    <div class="sl-folder-grid" id="sl-folder-grid"></div>
                </div>
                <div class="sl-folder-actions" id="sl-folder-actions">
                    <button type="button" class="sl-pill is-green" id="sl-folder-edit-apps"><i class="fas fa-plus"></i> Thêm / Bớt app</button>
                    <button type="button" class="sl-pill is-danger" id="sl-folder-ungroup"><i class="fas fa-folder-minus"></i> Giải tán nhóm</button>
                    <button type="button" class="sl-pill" id="sl-folder-close">Đóng</button>
                </div>
            </div>

            <!-- QUICK CREATE / EDIT FOLDER MODAL -->
            <div class="sl-picker-overlay" id="sl-picker-overlay" role="dialog" aria-label="Tạo hoặc chỉnh sửa nhóm">
                <div class="sl-picker-box">
                    <div class="sl-picker-head">
                        <h3 id="sl-picker-title"><i class="fas fa-folder-plus" style="color:#fbbf24;margin-right:6px"></i> Tạo Nhóm Ứng Dụng</h3>
                        <button type="button" class="sl-btn" id="sl-picker-x" aria-label="Đóng">&times;</button>
                    </div>
                    <div class="sl-picker-body">
                        <div>
                            <div style="font-size:11.5px;font-weight:700;color:#cbd5e1;margin-bottom:6px">Tên nhóm (VD: Kế Toán, Bán Hàng, Kho...)</div>
                            <input type="text" id="sl-picker-name" class="sl-picker-input" maxlength="40" placeholder="Nhập tên nhóm...">
                            <div class="sl-chips" id="sl-picker-chips" style="margin-top:8px"></div>
                        </div>
                        <div>
                            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                                <span style="font-size:11.5px;font-weight:700;color:#cbd5e1">Chọn các ứng dụng đưa vào nhóm</span>
                                <span id="sl-picker-count" style="font-size:11.5px;font-weight:800;color:#34d399">Đã chọn: 0</span>
                            </div>
                            <div class="sl-picker-grid" id="sl-picker-grid"></div>
                        </div>
                    </div>
                    <div class="sl-picker-foot">
                        <button type="button" class="sl-pill" id="sl-picker-cancel">Hủy</button>
                        <button type="button" class="sl-pill is-primary" id="sl-picker-save"><i class="fas fa-check"></i> Lưu Nhóm</button>
                    </div>
                </div>
            </div>`;
        document.body.appendChild(root);

        root.querySelector('#sl-q').addEventListener('input', () => renderGrid());
        root.querySelector('#sl-q').addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                const first = root.querySelector('#sl-grid .sl-app');
                if (first) first.click();
            }
        });
        root.querySelector('#sl-grid').addEventListener('click', e => {
            if (suppressClick) { suppressClick = false; e.preventDefault(); return; }
            const x = e.target.closest('.sl-x');
            const btn = e.target.closest('.sl-app');
            if (!btn) return;
            const id = btn.dataset.id;
            if (btn.dataset.kind === 'folder') {
                if (editing) {
                    if (x) { ungroupFolder(id); return; }
                    openFolderOverlay(id);
                    return;
                }
                openFolderOverlay(id);
                return;
            }
            if (editing) { if (x) hideApp(id); return; }
            openApp(id, btn.dataset.title);
        });
        root.querySelector('#sl-tray-grid').addEventListener('click', e => {
            const btn = e.target.closest('.sl-app');
            if (btn && editing) unhideApp(btn.dataset.id);
        });
        root.querySelector('#sl-edit-btn').addEventListener('click', () => enterEdit());
        root.querySelector('#sl-new-folder-btn').addEventListener('click', () => openFolderPicker(null));
        root.querySelector('#sl-edit-new-folder').addEventListener('click', () => openFolderPicker(null));
        root.querySelector('#sl-done').addEventListener('click', () => exitEdit());
        root.querySelector('#sl-reset').addEventListener('click', () => {
            if (getFolders().length && !confirm('Đưa toàn bộ icon về mặc định và giải tán các nhóm hiện tại?')) return;
            closeFolderOverlay();
            commitLayout({ order: [], hidden: [], folders: [] });
            renderGrid();
            if (window.showToast) window.showToast('Đã đưa các icon về mặc định', 'success');
        });

        // Folder overlay events
        const fOverlay = root.querySelector('#sl-folder-overlay');
        fOverlay.addEventListener('click', e => {
            if (e.target === fOverlay) closeFolderOverlay();
        });
        root.querySelector('#sl-folder-close').addEventListener('click', () => closeFolderOverlay());
        root.querySelector('#sl-folder-title-input').addEventListener('change', e => {
            if (openFolderId) renameFolder(openFolderId, e.target.value);
        });
        root.querySelector('#sl-folder-title-input').addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
        });
        root.querySelector('#sl-folder-edit-apps').addEventListener('click', () => {
            if (openFolderId) openFolderPicker(openFolderId);
        });
        root.querySelector('#sl-folder-ungroup').addEventListener('click', () => {
            if (openFolderId) ungroupFolder(openFolderId);
        });
        root.querySelector('#sl-folder-grid').addEventListener('click', e => {
            const outBtn = e.target.closest('.sl-folder-out');
            const btn = e.target.closest('.sl-app');
            if (!btn) return;
            if (outBtn) {
                e.stopPropagation();
                removeAppFromFolder(openFolderId, btn.dataset.id);
                return;
            }
            if (editing) return;
            const id = btn.dataset.id;
            const title = btn.dataset.title;
            closeFolderOverlay();
            openApp(id, title);
        });

        // Folder picker events
        const pOverlay = root.querySelector('#sl-picker-overlay');
        pOverlay.addEventListener('click', e => { if (e.target === pOverlay) closeFolderPicker(); });
        root.querySelector('#sl-picker-x').addEventListener('click', () => closeFolderPicker());
        root.querySelector('#sl-picker-cancel').addEventListener('click', () => closeFolderPicker());
        root.querySelector('#sl-picker-save').addEventListener('click', () => saveFolderPicker());
        root.querySelector('#sl-picker-chips').addEventListener('click', e => {
            const ch = e.target.closest('.sl-chip');
            if (!ch) return;
            const inp = document.getElementById('sl-picker-name');
            if (inp) { inp.value = ch.dataset.name || ''; inp.focus(); }
        });
        root.querySelector('#sl-picker-grid').addEventListener('click', e => {
            const item = e.target.closest('.sl-pick-item');
            if (!item) return;
            const aid = item.dataset.id;
            if (pickerSelected.has(aid)) pickerSelected.delete(aid);
            else pickerSelected.add(aid);
            item.classList.toggle('is-picked', pickerSelected.has(aid));
            const cnt = document.getElementById('sl-picker-count');
            if (cnt) cnt.textContent = 'Đã chọn: ' + pickerSelected.size;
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
            if (act === 'new-folder') openFolderPicker(null);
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

    function badgeCountForApp(appId) {
        if (appId === 'workplace') return Number(window.__wpUnreadCount) || 0;
        return 0;
    }

    function appHtml(a, i, opts = {}) {
        const [c1, c2] = colorOf(a.id, i);
        const light = COLOR[a.id] === 'white' || COLOR[a.id] === 'yellow';
        const bc = !opts.tray ? badgeCountForApp(a.id) : 0;
        const badge = bc > 0 ? `<span class="sl-badge" ${a.id === 'workplace' ? 'id="sl-badge-workplace"' : ''}>${bc > 99 ? '99+' : bc}</span>` : '';
        let ctrl = '';
        if (opts.inFolder) {
            ctrl = editing ? `<span class="sl-folder-out" role="button" title="Đưa ra màn hình chính"><i class="fas fa-arrow-up-right-from-square"></i></span>` : '';
        } else if (opts.tray) {
            ctrl = `<span class="sl-x is-add" aria-hidden="true">+</span>`;
        } else {
            ctrl = `<span class="sl-x" role="button" aria-label="Ẩn ${esc(a.label)}" title="Ẩn khỏi màn hình">–</span>`;
        }
        return `<button type="button" class="sl-app" role="listitem" data-kind="app" data-id="${esc(a.id)}" data-title="${esc(a.title)}" title="${esc(a.title)}${a.desc ? ' — ' + esc(a.desc) : ''}">
            <span class="sl-ico${light ? ' is-light' : ''}" style="background:linear-gradient(180deg,${c1},${c2})">${ctrl}${badge}<i class="fas ${esc(a.icon)}"></i></span>
            <span class="sl-label">${esc(a.label)}</span>
        </button>`;
    }

    function folderHtml(folder, appMap, colorIdx) {
        const visibleApps = (folder.items || []).map(id => appMap.get(id)).filter(Boolean);
        const totalBadge = visibleApps.reduce((s, a) => s + badgeCountForApp(a.id), 0);
        const badge = totalBadge > 0 ? `<span class="sl-badge">${totalBadge > 99 ? '99+' : totalBadge}</span>` : '';
        const minis = visibleApps.slice(0, 9).map(a => {
            const [c1, c2] = colorOf(a.id, colorIdx.get(a.id) || 0);
            const light = COLOR[a.id] === 'white' || COLOR[a.id] === 'yellow';
            return `<span class="sl-mini-ico${light ? ' is-light' : ''}" style="background:linear-gradient(180deg,${c1},${c2})"><i class="fas ${esc(a.icon)}"></i></span>`;
        }).join('');
        const x = `<span class="sl-x is-ungroup" role="button" aria-label="Giải tán nhóm ${esc(folder.name)}" title="Giải tán nhóm (đưa app ra ngoài)">×</span>`;
        return `<button type="button" class="sl-app sl-folder" role="listitem" data-kind="folder" data-id="${esc(folder.id)}" data-title="${esc(folder.name)}" title="Nhóm ${esc(folder.name)} (${visibleApps.length} ứng dụng)">
            <span class="sl-ico sl-folder-ico">${x}${badge}<span class="sl-mini-grid">${minis}</span></span>
            <span class="sl-label">${esc(folder.name)}</span>
        </button>`;
    }

    // ------------------------------------------------------------------ trạng thái layout & thư mục
    let layout = null;          // { v: 2, order: [id|fld_id...], hidden: [id...], folders: [{id,name,items}], updatedAt }
    let editing = false;
    let drag = null;
    let pending = null;
    let pressTimer = null;
    let suppressClick = false;
    let serverSynced = false;
    let pushTimer = null;
    let openFolderId = null;
    let pickerFolderId = null;
    let pickerSelected = new Set();

    const layoutKey = () => 'sungo_launcher_layout_' + ((currentUser() || {}).id || 'guest');
    function loadLocal() {
        try { return JSON.parse(localStorage.getItem(layoutKey()) || 'null'); } catch (e) { return null; }
    }
    function saveLocal(l) {
        try { localStorage.setItem(layoutKey(), JSON.stringify(l)); } catch (e) {}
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
                if (isOpen && !drag) {
                    renderGrid();
                    if (openFolderId) renderFolderOverlay();
                }
            } else if (loc && (!srv || (loc.updatedAt || 0) > (srv.updatedAt || 0))) {
                pushServer(loc);
            }
        } catch (e) { serverSynced = false; }
    }
    function getFolders() {
        return Array.isArray(layout && layout.folders) ? layout.folders.map(f => ({
            id: f.id,
            name: f.name || 'Nhóm mới',
            items: Array.isArray(f.items) ? [...f.items] : []
        })) : [];
    }
    function hiddenSet() { return new Set((layout && layout.hidden) || []); }
    function folderAppSet(folders) {
        const s = new Set();
        (folders || getFolders()).forEach(f => (f.items || []).forEach(id => s.add(id)));
        return s;
    }
    function commitLayout(l) {
        const cleanFolders = Array.isArray(l.folders) ? l.folders : getFolders();
        layout = {
            v: 2,
            order: Array.isArray(l.order) ? l.order : ((layout && layout.order) || []),
            hidden: Array.isArray(l.hidden) ? l.hidden : [...hiddenSet()],
            folders: cleanFolders,
            updatedAt: Date.now()
        };
        saveLocal(layout);
        pushServer(layout);
    }

    function buildTopEntries(apps) {
        const appMap = new Map(apps.map(a => [a.id, a]));
        const hidden = hiddenSet();
        const folders = getFolders();
        const inFolder = folderAppSet(folders);
        const entries = [];

        folders.forEach(f => {
            const validItems = f.items.filter(id => appMap.has(id));
            if (validItems.length > 0 || editing) {
                entries.push({ kind: 'folder', id: f.id, folder: f });
            }
        });
        apps.forEach((a, idx) => {
            if (!hidden.has(a.id) && !inFolder.has(a.id)) {
                entries.push({ kind: 'app', id: a.id, app: a, defIdx: idx });
            }
        });

        const order = (layout && layout.order) || [];
        const pos = new Map(order.map((id, i) => [id, i]));
        entries.sort((a, b) => {
            const pa = pos.has(a.id) ? pos.get(a.id) : null;
            const pb = pos.has(b.id) ? pos.get(b.id) : null;
            if (pa !== null && pb !== null) return pa - pb;
            if (pa !== null) return -1;
            if (pb !== null) return 1;
            if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
            return (a.defIdx || 0) - (b.defIdx || 0);
        });
        return entries;
    }

    function currentOrderFromDom() {
        const grid = document.getElementById('sl-grid');
        const visible = grid ? [...grid.querySelectorAll(':scope > .sl-app')].map(n => n.dataset.id) : [];
        const old = (layout && layout.order) || [];
        const rest = old.filter(id => !visible.includes(id));
        return visible.concat(rest);
    }

    function renderGrid() {
        const grid = document.getElementById('sl-grid');
        if (!grid) return;
        const qEl = document.getElementById('sl-q');
        const q = editing ? '' : fold(qEl.value.trim());
        const apps = allowedApps();
        const appMap = new Map(apps.map(a => [a.id, a]));
        const colorIdx = new Map(apps.map((a, i) => [a.id, i]));
        const hidden = hiddenSet();
        const inFolder = folderAppSet();
        const tray = document.getElementById('sl-tray');
        const trayGrid = document.getElementById('sl-tray-grid');

        if (q) {
            // Tìm kiếm quét cả app trong nhóm và app đã ẩn!
            const matched = apps.filter(a => fold(a.label + ' ' + a.title + ' ' + a.desc + ' ' + a.group).includes(q));
            if (!matched.length) {
                grid.innerHTML = `<div class="sl-empty" style="grid-column:1/-1">Không tìm thấy ứng dụng phù hợp</div>`;
            } else {
                grid.innerHTML = matched.map(a => appHtml(a, colorIdx.get(a.id) || 0)).join('');
            }
        } else {
            const entries = buildTopEntries(apps);
            if (!entries.length) {
                const msg = apps.length
                    ? 'Bạn đã ẩn tất cả ứng dụng — bấm nút Sắp xếp để hiện lại'
                    : 'Tài khoản chưa được cấp quyền phân hệ nào';
                grid.innerHTML = `<div class="sl-empty" style="grid-column:1/-1">${msg}</div>`;
            } else {
                grid.innerHTML = entries.map(en =>
                    en.kind === 'folder'
                        ? folderHtml(en.folder, appMap, colorIdx)
                        : appHtml(en.app, colorIdx.get(en.app.id) || 0)
                ).join('');
            }
        }

        const hiddenApps = apps.filter(a => hidden.has(a.id) && !inFolder.has(a.id));
        trayGrid.innerHTML = hiddenApps.map(a => appHtml(a, colorIdx.get(a.id) || 0, { tray: true })).join('');
        tray.classList.toggle('has-items', hiddenApps.length > 0);
    }

    // ------------------------------------------------------------------ thao tác nhóm thư mục
    function createFolderFromApps(appIds, name, insertAtId = null) {
        const unique = [...new Set(appIds.filter(id => id && !isFolderId(id)))];
        if (!unique.length) return null;
        const folders = getFolders().map(f => ({
            ...f,
            items: f.items.filter(id => !unique.includes(id))
        })).filter(f => f.items.length > 0);

        const fid = 'fld_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        folders.push({ id: fid, name: String(name || 'Nhóm mới').trim().slice(0, 40) || 'Nhóm mới', items: unique });

        const hidden = hiddenSet();
        unique.forEach(id => hidden.delete(id));

        let order = currentOrderFromDom();
        if (insertAtId && order.includes(insertAtId)) {
            const pos = order.indexOf(insertAtId);
            order = order.filter(id => !unique.includes(id));
            order.splice(Math.min(pos, order.length), 0, fid);
        } else {
            order = order.filter(id => !unique.includes(id));
            order.unshift(fid);
        }
        commitLayout({ order, hidden: [...hidden], folders });
        renderGrid();
        return fid;
    }

    function addAppToFolder(folderId, appId) {
        if (!folderId || !appId || isFolderId(appId)) return;
        const folders = getFolders().map(f => ({
            ...f,
            items: f.items.filter(id => id !== appId)
        }));
        const target = folders.find(f => f.id === folderId);
        if (!target) return;
        target.items.push(appId);
        const hidden = hiddenSet();
        hidden.delete(appId);
        const order = currentOrderFromDom().filter(id => id !== appId);
        commitLayout({ order, hidden: [...hidden], folders: folders.filter(f => f.items.length > 0) });
        renderGrid();
        if (window.showToast) window.showToast(`Đã thêm vào nhóm "${target.name}"`, 'success');
    }

    function removeAppFromFolder(folderId, appId) {
        const folders = getFolders();
        const f = folders.find(x => x.id === folderId);
        if (!f) return;
        f.items = f.items.filter(id => id !== appId);
        let order = currentOrderFromDom();
        const fPos = order.indexOf(folderId);
        order = order.filter(id => id !== appId);
        if (fPos !== -1) order.splice(fPos + 1, 0, appId);
        else order.push(appId);

        const nextFolders = folders.filter(x => x.items.length > 0);
        if (!nextFolders.some(x => x.id === folderId)) {
            order = order.filter(id => id !== folderId);
            closeFolderOverlay();
        }
        commitLayout({ order, hidden: [...hiddenSet()], folders: nextFolders });
        renderGrid();
        if (openFolderId === folderId) renderFolderOverlay();
    }

    function renameFolder(folderId, newName) {
        const folders = getFolders();
        const f = folders.find(x => x.id === folderId);
        if (!f) return;
        f.name = String(newName || 'Nhóm mới').trim().slice(0, 40) || 'Nhóm mới';
        commitLayout({ order: currentOrderFromDom(), hidden: [...hiddenSet()], folders });
        renderGrid();
    }

    function ungroupFolder(folderId) {
        const folders = getFolders();
        const f = folders.find(x => x.id === folderId);
        if (!f) return;
        let order = currentOrderFromDom();
        const idx = order.indexOf(folderId);
        order = order.filter(id => id !== folderId && !f.items.includes(id));
        if (idx !== -1) order.splice(idx, 0, ...f.items);
        else order.push(...f.items);
        const nextFolders = folders.filter(x => x.id !== folderId);
        if (openFolderId === folderId) closeFolderOverlay();
        commitLayout({ order, hidden: [...hiddenSet()], folders: nextFolders });
        renderGrid();
        if (window.showToast) window.showToast(`Đã giải tán nhóm "${f.name}"`, 'success');
    }

    function openFolderOverlay(folderId) {
        const f = getFolders().find(x => x.id === folderId);
        if (!f) return;
        openFolderId = folderId;
        renderFolderOverlay();
        document.getElementById('sl-folder-overlay')?.classList.add('is-open');
    }

    function renderFolderOverlay() {
        const f = getFolders().find(x => x.id === openFolderId);
        if (!f) { closeFolderOverlay(); return; }
        const apps = allowedApps();
        const appMap = new Map(apps.map(a => [a.id, a]));
        const colorIdx = new Map(apps.map((a, i) => [a.id, i]));
        const titleInp = document.getElementById('sl-folder-title-input');
        if (titleInp && document.activeElement !== titleInp) titleInp.value = f.name;
        const grid = document.getElementById('sl-folder-grid');
        if (!grid) return;
        const visible = f.items.map(id => appMap.get(id)).filter(Boolean);
        grid.innerHTML = visible.length
            ? visible.map(a => appHtml(a, colorIdx.get(a.id) || 0, { inFolder: true })).join('')
            : `<div class="sl-empty" style="grid-column:1/-1;padding:20px 0">Nhóm đang trống · bấm <b>Thêm / Bớt app</b> bên dưới</div>`;
    }

    function closeFolderOverlay() {
        openFolderId = null;
        document.getElementById('sl-folder-overlay')?.classList.remove('is-open');
    }

    function openFolderPicker(folderId) {
        pickerFolderId = folderId || null;
        const folders = getFolders();
        const curFolder = pickerFolderId ? folders.find(f => f.id === pickerFolderId) : null;
        pickerSelected = new Set(curFolder ? curFolder.items : []);

        const apps = allowedApps();
        const colorIdx = new Map(apps.map((a, i) => [a.id, i]));
        const appToFolder = new Map();
        folders.forEach(f => {
            if (f.id === pickerFolderId) return;
            f.items.forEach(aid => appToFolder.set(aid, f.name));
        });

        document.getElementById('sl-picker-title').innerHTML = curFolder
            ? `<i class="fas fa-folder-open" style="color:#fbbf24;margin-right:6px"></i> Sửa Nhóm: ${esc(curFolder.name)}`
            : `<i class="fas fa-folder-plus" style="color:#fbbf24;margin-right:6px"></i> Tạo Nhóm Ứng Dụng Mới`;
        const nameInp = document.getElementById('sl-picker-name');
        nameInp.value = curFolder ? curFolder.name : '';
        document.getElementById('sl-picker-chips').innerHTML = QUICK_FOLDER_NAMES
            .map(n => `<button type="button" class="sl-chip" data-name="${esc(n)}">${esc(n)}</button>`).join('');
        document.getElementById('sl-picker-count').textContent = 'Đã chọn: ' + pickerSelected.size;
        document.getElementById('sl-picker-grid').innerHTML = apps.map(a => {
            const [c1, c2] = colorOf(a.id, colorIdx.get(a.id) || 0);
            const light = COLOR[a.id] === 'white' || COLOR[a.id] === 'yellow';
            const picked = pickerSelected.has(a.id);
            const otherName = appToFolder.get(a.id) || '';
            return `<button type="button" class="sl-pick-item${picked ? ' is-picked' : ''}${otherName && !picked ? ' is-other' : ''}" data-id="${esc(a.id)}">
                <span class="sl-pick-chk"><i class="fas fa-check"></i></span>
                <span class="sl-pick-ico${light ? ' is-light' : ''}" style="background:linear-gradient(180deg,${c1},${c2})"><i class="fas ${esc(a.icon)}"></i></span>
                <span class="sl-pick-lbl">${esc(a.label)}</span>
                ${otherName ? `<span class="sl-pick-tag">📁 ${esc(otherName)}</span>` : ''}
            </button>`;
        }).join('');

        document.getElementById('sl-picker-overlay')?.classList.add('is-open');
        setTimeout(() => { if (!curFolder) nameInp.focus(); }, 60);
    }

    function closeFolderPicker() {
        pickerFolderId = null;
        document.getElementById('sl-picker-overlay')?.classList.remove('is-open');
    }

    function saveFolderPicker() {
        const name = (document.getElementById('sl-picker-name')?.value || '').trim() || 'Nhóm mới';
        const chosen = [...pickerSelected];
        if (!chosen.length) {
            if (window.showToast) window.showToast('Vui lòng chọn ít nhất 1 ứng dụng cho nhóm', 'error');
            else alert('Vui lòng chọn ít nhất 1 ứng dụng cho nhóm!');
            return;
        }

        if (pickerFolderId) {
            const folders = getFolders();
            const cur = folders.find(f => f.id === pickerFolderId);
            const removed = cur ? cur.items.filter(id => !chosen.includes(id)) : [];
            const nextFolders = folders.map(f => {
                if (f.id === pickerFolderId) return { ...f, name: name.slice(0, 40), items: chosen };
                return { ...f, items: f.items.filter(id => !chosen.includes(id)) };
            }).filter(f => f.items.length > 0);

            const hidden = hiddenSet();
            chosen.forEach(id => hidden.delete(id));
            let order = currentOrderFromDom().filter(id => !chosen.includes(id));
            const fPos = order.indexOf(pickerFolderId);
            if (removed.length) {
                order = order.filter(id => !removed.includes(id));
                if (fPos !== -1) order.splice(fPos + 1, 0, ...removed);
                else order.push(...removed);
            }
            commitLayout({ order, hidden: [...hidden], folders: nextFolders });
            renderGrid();
            if (openFolderId === pickerFolderId) renderFolderOverlay();
            if (window.showToast) window.showToast(`Đã cập nhật nhóm "${name}" (${chosen.length} app)`, 'success');
        } else {
            createFolderFromApps(chosen, name);
            if (window.showToast) window.showToast(`Đã tạo nhóm "${name}" (${chosen.length} app)`, 'success');
        }
        closeFolderPicker();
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

    function hideApp(id) {
        if (isFolderId(id)) { ungroupFolder(id); return; }
        const hidden = hiddenSet();
        hidden.add(id);
        commitLayout({ order: currentOrderFromDom(), hidden: [...hidden], folders: getFolders() });
        renderGrid();
    }
    function unhideApp(id) {
        const hidden = hiddenSet();
        hidden.delete(id);
        const order = currentOrderFromDom().filter(x => x !== id);
        order.push(id);
        commitLayout({ order, hidden: [...hidden], folders: getFolders() });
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
        if (openFolderId) renderFolderOverlay();
    }
    function exitEdit() {
        const root = document.getElementById('sungo-launcher');
        cancelDrag();
        editing = false;
        if (root) root.classList.remove('is-editing');
        renderGrid();
        if (openFolderId) renderFolderOverlay();
    }

    // ---- kéo thả bằng Pointer Events (đổi chỗ + kéo đè vào tâm để gom nhóm kiểu iOS!) ----
    function clearMergeTarget() {
        if (drag && drag.mergeTarget) {
            drag.mergeTarget.classList.remove('is-drop-merge');
            drag.mergeTarget = null;
        }
    }

    function onPointerDown(e) {
        const app = e.target.closest('#sl-grid > .sl-app');
        if (!app || (e.pointerType === 'mouse' && e.button !== 0)) return;
        if (e.target.closest('.sl-x')) return;
        const pt = { x: e.clientX, y: e.clientY };

        if (!editing) {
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
        reorderOrMergeAt(drag.x, drag.y);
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
        drag = {
            el,
            kind: el.dataset.kind || 'app',
            id: el.dataset.id,
            ghost,
            dx: pt.x - r.left,
            dy: pt.y - r.top,
            x: pt.x,
            y: pt.y,
            raf: 0,
            moved: false,
            mergeTarget: null
        };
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
        reorderOrMergeAt(drag.x, drag.y);
    }

    function flip(mutate) {
        const grid = document.getElementById('sl-grid');
        const items = [...grid.querySelectorAll(':scope > .sl-app')];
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

    function reorderOrMergeAt(x, y) {
        const grid = document.getElementById('sl-grid');
        const ph = drag.el;
        drag.ghost.style.visibility = 'hidden';
        const under = document.elementFromPoint(x, y);
        drag.ghost.style.visibility = '';
        const target = under && under.closest('#sl-grid > .sl-app');

        if (target && target !== ph) {
            // Nếu đang kéo 1 APP lẻ và đưa vào VÙNG TÂM của 1 App khác hoặc 1 Nhóm -> bật chế độ GOM NHÓM kiểu iOS!
            if (drag.kind === 'app') {
                const ico = target.querySelector('.sl-ico') || target;
                const ir = ico.getBoundingClientRect();
                const cx = ir.left + ir.width / 2;
                const cy = ir.top + ir.height / 2;
                const inCenterZone = Math.abs(x - cx) <= ir.width * 0.34 && Math.abs(y - cy) <= ir.height * 0.38;
                if (inCenterZone) {
                    if (drag.mergeTarget !== target) {
                        clearMergeTarget();
                        drag.mergeTarget = target;
                        target.classList.add('is-drop-merge');
                        if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
                    }
                    return;
                }
            }

            clearMergeTarget();
            if (target.getAnimations && target.getAnimations().length) return;
            if (performance.now() < (drag.lockUntil || 0)) return;
            const items = [...grid.querySelectorAll(':scope > .sl-app')];
            const from = items.indexOf(ph), to = items.indexOf(target);
            flip(() => grid.insertBefore(ph, from < to ? target.nextSibling : target));
            drag.moved = true;
            drag.lockUntil = performance.now() + 130;
            return;
        }

        clearMergeTarget();
        const items = [...grid.querySelectorAll(':scope > .sl-app')];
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
        const mergeTarget = d.mergeTarget;
        clearMergeTarget();
        drag = null;
        cancelAnimationFrame(d.raf);

        // Nếu đang thả vào tâm 1 icon khác / nhóm khác -> GOM NHÓM ngay!
        if (mergeTarget && d.kind === 'app') {
            d.ghost.remove();
            d.el.classList.remove('sl-placeholder');
            suppressClick = true;
            setTimeout(() => { suppressClick = false; }, 120);

            const targetKind = mergeTarget.dataset.kind || 'app';
            const targetId = mergeTarget.dataset.id;
            if (targetKind === 'folder') {
                addAppToFolder(targetId, d.id);
            } else if (targetId && targetId !== d.id) {
                const apps = allowedApps();
                const a1 = apps.find(x => x.id === targetId);
                const a2 = apps.find(x => x.id === d.id);
                const suggested = suggestFolderName(a1, a2);
                const newFid = createFolderFromApps([targetId, d.id], suggested, targetId);
                if (newFid) {
                    if (window.showToast) window.showToast(`Đã tạo nhóm "${suggested}" — bấm tên nhóm để đổi tên`, 'success');
                    openFolderOverlay(newFid);
                }
            }
            return;
        }

        const r = d.el.getBoundingClientRect();
        d.ghost.style.transition = 'left .15s ease, top .15s ease, transform .15s ease';
        d.ghost.style.left = r.left + 'px';
        d.ghost.style.top = r.top + 'px';
        d.ghost.style.transform = 'scale(1)';
        setTimeout(() => { d.ghost.remove(); d.el.classList.remove('sl-placeholder'); }, 150);
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 50);
        if (d.moved) commitLayout({ order: currentOrderFromDom(), hidden: [...hiddenSet()], folders: getFolders() });
    }

    function cancelDrag() {
        if (drag) {
            clearMergeTarget();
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

    function onGridKey(e) {
        if (!editing) return;
        const app = e.target.closest('#sl-grid > .sl-app');
        if (!app) return;
        const grid = document.getElementById('sl-grid');
        const items = [...grid.querySelectorAll(':scope > .sl-app')];
        const i = items.indexOf(app);
        let j = null;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = i - 1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = i + 1;
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); hideApp(app.dataset.id); return; }
        if (j === null || j < 0 || j >= items.length) return;
        e.preventDefault();
        flip(() => grid.insertBefore(app, j > i ? items[j].nextSibling : items[j]));
        app.focus();
        commitLayout({ order: currentOrderFromDom(), hidden: [...hiddenSet()], folders: getFolders() });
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
        closeFolderPicker();
        closeFolderOverlay();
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

    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && isOpen) {
            if (document.getElementById('sl-picker-overlay')?.classList.contains('is-open')) { closeFolderPicker(); return; }
            if (openFolderId) { closeFolderOverlay(); return; }
            if (editing) { if (!drag) exitEdit(); return; }
            const menu = document.getElementById('sl-menu');
            if (menu && menu.classList.contains('is-open')) { menu.classList.remove('is-open'); return; }
            if (window.__currentModuleId) history.back();
        }
    });

    const origWp = window.updateWorkplaceBottomBadge;
    if (typeof origWp === 'function') {
        window.updateWorkplaceBottomBadge = function (n) {
            origWp.apply(this, arguments);
            if (isOpen && !drag) {
                renderGrid();
                if (openFolderId) renderFolderOverlay();
            }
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
                if (openFolderId) renderFolderOverlay();
            }
            if (window.SungoWorkspace && typeof window.SungoWorkspace.renderLaunchpadShopControls === 'function') {
                window.SungoWorkspace.renderLaunchpadShopControls();
            }
        },
        arrange: () => enterEdit(),
        createFolder: () => openFolderPicker(null),
        isEditing: () => editing
    };
})();
