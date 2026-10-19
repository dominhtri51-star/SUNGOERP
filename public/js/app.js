// ==========================================
// BẢO MẬT: TỰ ĐỘNG ĐÍNH KÈM JWT TOKEN CHO MỌI API CALL
// ==========================================
(function() {
    const originalFetch = window.fetch;
    window.fetch = function(url, options = {}) {
        options = options || {};
        let token = localStorage.getItem('sungo_token');
        if (!token) {
            try {
                const u = JSON.parse(localStorage.getItem('sungo_user') || '{}');
                token = u.token || '';
            } catch(e) {}
        }

        if (token && typeof url === 'string' && url.startsWith('/api/')) {
            options.headers = options.headers || {};
            if (options.headers instanceof Headers) {
                if (!options.headers.has('Authorization')) {
                    options.headers.set('Authorization', 'Bearer ' + token);
                }
            } else if (Array.isArray(options.headers)) {
                const hasAuth = options.headers.some(([k]) => k.toLowerCase() === 'authorization');
                if (!hasAuth) {
                    options.headers.push(['Authorization', 'Bearer ' + token]);
                }
            } else {
                if (!options.headers['Authorization'] && !options.headers['authorization']) {
                    options.headers['Authorization'] = 'Bearer ' + token;
                }
            }
        }
        return originalFetch(url, options).then(res => {
            if (res.status === 401 && !url.includes('/api/users/login')) {
                console.warn('🔒 [Security] Phiên đăng nhập cần làm mới, chuyển hướng về trang đăng nhập...');
                localStorage.removeItem('sungo_user');
                localStorage.removeItem('sungo_token');
                if (!window.location.pathname.endsWith('index.html') && !window.location.pathname.endsWith('/')) {
                    window.location.href = '/index.html';
                }
            }
            return res;
        });
    };
})();

// Hàm khử khuẩn chuỗi an toàn chống XSS
window.escapeHtml = function(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
};

// ==========================================
// CÔNG CỤ TÌM KIẾM THÔNG MINH TIẾNG VIỆT (SMART SEARCH)
// Bỏ dấu tiếng Việt, tìm không phân biệt hoa thường, tách từ đa từ khóa (token-based)
// ==========================================
window.removeVietnameseTones = function(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .replace(/[ơƠớỚờỜởỞỡỠợỢ]/g, 'o')
        .replace(/[ưƯứỨừỪửỬữỮựỰ]/g, 'u')
        .toLowerCase()
        .trim();
};

window.smartSearchMatch = function(targets, query) {
    if (!query) return true;
    if (!targets) return false;

    let combinedRaw = '';
    if (Array.isArray(targets)) {
        combinedRaw = targets.filter(v => v !== null && v !== undefined).map(String).join(' ').toLowerCase();
    } else {
        combinedRaw = String(targets).toLowerCase();
    }
    const combinedClean = window.removeVietnameseTones(combinedRaw);

    const rawQuery = String(query).toLowerCase().trim();
    const cleanQuery = window.removeVietnameseTones(rawQuery);
    if (!cleanQuery) return true;

    // 1. Khớp nguyên cụm trực tiếp (cả có dấu lẫn không dấu)
    if (combinedRaw.includes(rawQuery) || combinedClean.includes(cleanQuery)) {
        return true;
    }

    // 2. Khớp đa từ (token-based):
    // Phân biệt có dấu hay không dấu: nếu người dùng gõ có dấu (ví dụ: 'tủ điện'),
    // thì phải so khớp theo chuỗi gốc có dấu để tránh 'tủ' khớp nhầm với 'từ' hay 'tự'.
    const isAccented = rawQuery !== cleanQuery;
    const tokens = (isAccented ? rawQuery : cleanQuery).split(/\s+/).filter(Boolean);
    const targetText = isAccented ? combinedRaw : combinedClean;

    // Mỗi token phải khớp ở đầu từ (word boundary) trong chuỗi đích, tránh khớp lung tung giữa các từ
    return tokens.every(tok => {
        const escaped = tok.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const re = new RegExp('(^|[^a-z0-9àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ])' + escaped, 'i');
        return re.test(targetText);
    });
};

// ==========================================
// CHUẨN HÓA MÚI GIỜ VIỆT NAM (ASIA/HO_CHI_MINH - GMT+7) TOÀN HỆ THỐNG
// Tuân thủ 100% Nguyên Tắc Vàng: An toàn dữ liệu, không can thiệp CSDL.
// ==========================================
window.parseVietnamDate = function(timestamp) {
    if (!timestamp) return new Date();
    if (timestamp instanceof Date) return timestamp;
    let s = String(timestamp).trim();
    if (!s) return new Date();
    // Nếu là dạng 'YYYY-MM-DD HH:mm:ss' từ CSDL Postgres (múi giờ Asia/Ho_Chi_Minh +07:00), chuyển thành ISO +07:00
    if (s.includes(' ') && !s.includes('T')) {
        s = s.replace(' ', 'T');
    }
    if (!s.endsWith('Z') && !/[+-]\d{2}(:?\d{2})?$/.test(s)) {
        s += '+07:00';
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? new Date(timestamp) : d;
};

window.formatVietnamDateTime = function(timestamp, options = {}) {
    if (!timestamp) return '---';
    const d = window.parseVietnamDate(timestamp);
    if (isNaN(d.getTime())) return String(timestamp);
    const defaults = {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    };
    return new Intl.DateTimeFormat('vi-VN', { ...defaults, ...options }).format(d);
};

window.formatVietnamDate = function(timestamp) {
    if (!timestamp) return '---';
    const d = window.parseVietnamDate(timestamp);
    if (isNaN(d.getTime())) return String(timestamp);
    return new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(d);
};

window.formatVietnamTime = function(timestamp) {
    if (!timestamp) return '--:--';
    const d = window.parseVietnamDate(timestamp);
    if (isNaN(d.getTime())) return '--:--';
    return new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).format(d);
};

const ALL_SYSTEM_GROUPS = [
    { 
        group: 'Trí Tuệ Nhân Tạo & Điều Hành', 
        roles: ['*'], 
        items: [ 
            { id: 'ai-assistant', icon: 'fa-robot text-amber-400', title: 'Trợ Lý AI Thông Minh', desc: 'Đối thoại 2 chiều, tạo đơn, báo cáo CFO & tra cứu ERP' } 
        ] 
    },
    { 
        group: 'Truyền Thông & Workplace Nội Bộ', 
        roles: ['*'], 
        items: [ 
            { id: 'workplace', icon: 'fa-comments', title: 'Workplace & Trao Đổi', desc: 'Kênh phòng ban, nhóm phối hợp & chat 1-1' } 
        ] 
    },
    { 
        group: 'Tổng Quan & Hệ Thống', 
        roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'], 
        items: [ 
            { id: 'admin-dash', icon: 'fa-chart-pie', title: 'Báo Cáo Doanh Thu', desc: 'KPI doanh thu, tăng trưởng & thống kê' }, 
            { id: 'business-health', icon: 'fa-heartbeat', title: 'Sức Khoẻ Doanh Nghiệp', desc: 'Báo cáo CFO, dòng tiền & tài chính' }, 
            { id: 'admin-products', icon: 'fa-solar-panel', title: 'Danh Mục Sản Phẩm', desc: 'Bảng giá, tấm pin & inverter' }, 
            { id: 'cost-price', icon: 'fa-lock-open text-red-500', title: 'Giá Vốn Sản Phẩm', desc: 'Quyền xem và chỉnh sửa giá vốn nhập hàng thiết bị (#admin-products)', noMenu: true }, 
            { id: 'admin-approve', icon: 'fa-check-double', title: 'Duyệt Báo Giá', desc: 'Phê duyệt giá bán & chiết khấu sale' }, 
            { id: 'vattusolar-admin', icon: 'fa-globe text-emerald-400', title: 'Quản Trị VattuSolar.com', desc: 'Quản lý danh mục sản phẩm & cổng API bảo mật cho web quảng cáo vattusolar.com' },
            { id: 'settings', icon: 'fa-cogs', title: 'Cài Đặt Hệ Thống', desc: 'Cấu hình công ty, kho & phân quyền' }, 
            { id: 'admin-users', icon: 'fa-user-shield', title: 'Quản Lý Tài Khoản (RBAC)', desc: 'Tài khoản nhân viên, mật khẩu & quyền' }, 
            { id: 'security-center', icon: 'fa-shield-halved', title: 'Trung Tâm Bảo Mật', desc: 'Nhật ký đăng nhập, IP lạ & cảnh báo tấn công' } 
        ] 
    },
    { 
        group: 'Bán Hàng & CRM', 
        roles: ['ADMIN', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN', 'KE_TOAN', 'KE_TOAN_TRUONG'], 
        items: [ 
            { id: 'zalo-crm', icon: 'fa-comments text-amber-400', title: 'Zalo Bán Hàng & CSKH', desc: 'Quản lý đa Zalo cá nhân, chat khách hàng & nhắc nợ tự động' },
            { id: 'fb-fanpage', icon: 'fa-brands fa-facebook-f text-sky-400', title: 'Facebook Fanpage & CSKH', desc: 'Gộp Inbox & Bình luận đa Fanpage, ẩn SĐT chống cướp khách & tự đẩy CRM' },
            { id: 'sale-crm', icon: 'fa-users', title: 'Khách Hàng (CRM)', desc: 'Quản lý thông tin & lịch sử khách hàng' }, 
            { id: 'portal-accounts', icon: 'fa-user-check', title: 'Duyệt Tài Khoản Portal', desc: 'Duyệt khách đăng ký cổng giá sỉ & gắn hồ sơ CRM' }, 
            { id: 'portal-settings', icon: 'fa-sliders', title: 'Cấu Hình Cổng Khách Hàng', desc: 'Hotline, chân trang footer, VietQR & banner shop' },
            { id: 'vattusolar-admin', icon: 'fa-globe text-emerald-400', title: 'Quản Trị VattuSolar.com', desc: 'Quản lý danh mục sản phẩm & cổng API bảo mật cho web quảng cáo vattusolar.com' },
            { id: 'sale-orders', icon: 'fa-shopping-cart', title: 'Tạo Đơn Hàng', desc: 'Lập đơn bán buôn & bán sỉ' }, 
            { id: 'order-history', icon: 'fa-receipt', title: 'Quản Lý Đơn Hàng', desc: 'Theo dõi tiến độ đơn hàng' }, 
            { id: 'return-orders', icon: 'fa-boxes', title: 'Kho QC & Trả Hàng', desc: 'Quản lý hàng lỗi & đổi trả' }, 
            { id: 'sale-boq', icon: 'fa-file-invoice-dollar', title: 'Báo Giá Dự Án (BOQ)', desc: 'Công cụ tính toán công suất & giá BOQ' }, 
            { id: 'boq-list', icon: 'fa-history', title: 'Danh Sách BOQ', desc: 'Lưu trữ & tra cứu hồ sơ BOQ' } 
        ] 
    },
    { 
        group: 'Thu Mua & Vật Tư', 
        roles: ['ADMIN', 'THU_MUA'], 
        items: [ 
            { id: 'suppliers', icon: 'fa-building', title: 'Quản Lý Nhà Cung Cấp', desc: 'Danh bạ NCC & điều khoản nhập' }, 
            { id: 'import-orders', icon: 'fa-ship', title: 'Đơn Nhập Khẩu', desc: 'Tiến độ tàu hàng, container quốc tế' }, 
            { id: 'purchases', icon: 'fa-shopping-cart', title: 'Mua Hàng', desc: 'Phiếu yêu cầu & mua hàng nội địa' }, 
            { id: 'procurement-inventory', icon: 'fa-warehouse', title: 'Tồn Kho & Giá Vốn', desc: 'Lượng tồn kho & giá vốn nhập' } 
        ] 
    },
    { 
        group: 'Kho Vận & Đóng Gói (WMS)', 
        roles: ['ADMIN', 'NHAN_VIEN_KHO', 'WAREHOUSE'], 
        items: [ 
            { id: 'inventory-dash', icon: 'fa-boxes', title: 'Sơ Đồ Tồn Kho', desc: 'Sơ đồ vị trí kệ hàng & tồn kho' }, 
            { id: 'warehouse-in', icon: 'fa-box-open', title: 'Lệnh Nhập Kho', desc: 'Tạo & xác nhận phiếu nhập kho' }, 
            { id: 'warehouse-out', icon: 'fa-dolly', title: 'Lệnh Xuất & Đóng Gói', desc: 'Tạo lệnh xuất kho giao hàng' } 
        ] 
    },
    { 
        group: 'Kỹ Thuật & Thi Công', 
        roles: ['ADMIN', 'BAO_HANH', 'KY_THUAT', 'TECH'], 
        items: [ 
            { id: 'project-list', icon: 'fa-folder-open', title: 'Lưu Trữ Hồ Sơ Dự Án', desc: 'Hồ sơ kỹ thuật, bản vẽ CAD' }, 
            { id: 'om-schedule', icon: 'fa-tools', title: 'Lịch Bảo Trì O&M', desc: 'Lập lịch bảo dưỡng định kỳ solar' }, 
            { id: 'warranty-list', icon: 'fa-barcode', title: 'Quản Lý Mã Serial', desc: 'Tra cứu serial pin & inverter' } 
        ] 
    },
    { 
        group: 'Quản Lý Dự Án & Nhà Thầu', 
        roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN'], 
        items: [ 
            { id: 'project-contractors', icon: 'fa-project-diagram', title: 'Dự Án & Chỉ Định Thầu', desc: 'Quản lý tổng thầu & giao việc' }, 
            { id: 'contractor-teams', icon: 'fa-user-shield', title: 'Hồ Sơ Danh Bạ Nhà Thầu', desc: 'Danh bạ đội thi công, giám sát' }, 
            { id: 'marketplace', icon: 'fa-gavel', title: 'Sàn Đấu Thầu (Marketplace)', desc: 'Đăng tin công trình, mời thầu' } 
        ] 
    },
    { 
        group: 'Nhân Sự & Tiền Lương', 
        roles: ['ADMIN', 'KE_TOAN', 'HR', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN'], 
        items: [ 
            { id: 'my-hub', icon: 'fa-user-astronaut', title: 'Trang Cá Nhân Của Tôi', desc: 'Lương, hoa hồng, chấm công, phép & đơn từ của tôi' }, 
            { id: 'hr-employees', icon: 'fa-id-badge', title: 'Hồ Sơ Nhân Sự', desc: 'Hồ sơ nhân viên & hợp đồng' }, 
            { id: 'attendance-manager', icon: 'fa-fingerprint', title: 'Chấm Công & Thưởng Phạt', desc: 'Quét vân tay, đi trễ, chuyên cần' }, 
            { id: 'sales-commissions', icon: 'fa-hand-holding-usd', title: 'Hoa Hồng & Doanh Số', desc: 'Chốt hoa hồng theo kỳ lương & đẩy chi trả' }, 
            { id: 'debt-kpi', icon: 'fa-medal', title: 'KPI Thu Nợ & Thưởng Phạt', desc: 'Đánh giá KPI thu hồi công nợ' }, 
            { id: 'payroll-manager', icon: 'fa-file-invoice-dollar', title: 'Bảng Lương & Chi Trả', desc: 'Bảng lương tháng & bảo hiểm' } 
        ] 
    },
    { 
        group: 'Vốn & Khoản Vay (CFO)', 
        roles: ['ADMIN', 'KE_TOAN'], 
        items: [ 
            { id: 'finance-loans', icon: 'fa-university', title: 'Vay & Lãi Vay Ngân Hàng', desc: 'Khế ước vay, lịch trả nợ' }, 
            { id: 'finance-capital', icon: 'fa-chart-pie', title: 'Cơ Cấu Nguồn Vốn & Cổ Đông', desc: 'Vốn điều lệ, cổ phần cổ đông' } 
        ] 
    },
    { 
        group: 'Kế Toán & Tài Chính', 
        roles: ['ADMIN', 'KE_TOAN'], 
        items: [ 
            { id: 'accounting-vault', icon: 'fa-vault', title: 'Két Sắt Hồ Sơ & Thuế', desc: 'Kho tài liệu quyết toán thuế' }, 
            { id: 'accounting-cashbook', icon: 'fa-book-journal-whills', title: 'Sổ Quỹ (Thu & Chi)', desc: 'Lưu lại các giao dịch thu và chi tiền mặt / NH' }, 
            { id: 'expense-book', icon: 'fa-receipt', title: 'Sổ Chi (Chi Phí Công Ty)', desc: 'Ghi nhận chi phí, tính toán chi phí công ty & OPEX' }, 
            { id: 'debt-book', icon: 'fa-book-bookmark', title: 'Sổ Nợ (Giao Dịch Nhanh)', desc: 'Ghi nhận cọc, thu chi nhanh, nợ khách hàng' },
            { id: 'accounting-cash', icon: 'fa-wallet', title: 'Công Nợ Phải Thu (131)', desc: 'Theo dõi nợ khách hàng' }, 
            { id: 'accounting-payments', icon: 'fa-file-invoice-dollar', title: 'Phải Trả NCC & UNC (331)', desc: 'Lệnh chi tiền & UNC nhà cung cấp' }, 
            { id: 'contract-billing', icon: 'fa-file-contract', title: 'Hợp Đồng & Thanh Toán', desc: 'Soạn thảo & ký hợp đồng online' }, 
            { id: 'accounting-vat', icon: 'fa-file-invoice', title: 'Quản Lý Hóa Đơn VAT', desc: 'Hóa đơn điện tử VAT e-Invoice' }, 
            { id: 'accounting-tax', icon: 'fa-file-excel', title: 'Báo Cáo Thuế (HTKK)', desc: 'Kết xuất dữ liệu thuế HTKK' } 
        ] 
    },
    {
        group: 'Cổng Đối Tác & Nhà Thầu EPC',
        roles: ['NHA_THAU_THI_CONG', 'THAU_THI_CONG', 'NHA_THAU_GIAM_SAT', 'GIAM_SAT', 'NHA_CUNG_CAP', 'SUPPLIER'],
        items: [
            { id: 'marketplace', icon: 'fa-gavel', title: 'Sàn Đấu Thầu (Marketplace)', desc: 'Xem dự án mở thầu & nộp báo giá' },
            { id: 'contractor-portal', icon: 'fa-clipboard-check', title: 'Dự Án Nhận & Nghiệm Thu', desc: 'Gửi báo cáo tiến độ, hình ảnh thi công' },
            { id: 'contractor-my-profile', icon: 'fa-id-card', title: 'Hồ Sơ Năng Lực', desc: 'Hồ sơ năng lực nhà thầu' }
        ]
    }
];

const DEFAULT_ROLE_PERMISSIONS = {
    'ADMIN': { '*': 'EDIT' },
    'SUPER_ADMIN': { '*': 'EDIT' },
    'GIAM_DOC': { '*': 'EDIT' },
    'SALE_ADMIN': {
        'admin-products': 'EDIT',
        'cost-price': 'EDIT',
        'zalo-crm': 'EDIT',
        'fb-fanpage': 'EDIT',
        'sale-crm': 'EDIT',
        'portal-accounts': 'EDIT',
        'portal-settings': 'EDIT',
        'vattusolar-admin': 'EDIT',
        'sale-orders': 'EDIT',
        'order-history': 'EDIT',
        'debt-book': 'EDIT',
        'expense-book': 'VIEW',
        'return-orders': 'EDIT',
        'sales-commissions': 'EDIT',
        'sale-boq': 'EDIT',
        'sale-boq-hybrid': 'EDIT',
        'sale-boq-ongrid': 'EDIT',
        'sale-boq-offgrid': 'EDIT',
        'sale-boq-pump': 'EDIT',
        'boq-list': 'EDIT',
        'admin-approve': 'EDIT',
        'inventory-dash': 'VIEW',
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'project-contractors': 'EDIT'
    },
    'SALE': {
        'admin-products': 'VIEW', // Nhân viên kinh doanh: Chỉ Xem sản phẩm (không sửa/xóa được)
        'cost-price': 'NONE',     // Mặc định không xem giá vốn, trừ khi được Admin phân quyền riêng
        'zalo-crm': 'EDIT',
        'fb-fanpage': 'EDIT',
        'sale-crm': 'EDIT',
        'sale-orders': 'EDIT',
        'order-history': 'EDIT',
        'debt-book': 'EDIT',
        'return-orders': 'EDIT',
        'sales-commissions': 'VIEW',
        'sale-boq': 'EDIT',
        'sale-boq-hybrid': 'EDIT',
        'sale-boq-ongrid': 'EDIT',
        'sale-boq-offgrid': 'EDIT',
        'sale-boq-pump': 'EDIT',
        'boq-list': 'EDIT',
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT'
    },
    'SALES': {
        'admin-products': 'VIEW',
        'cost-price': 'NONE',
        'zalo-crm': 'EDIT',
        'fb-fanpage': 'EDIT',
        'sale-crm': 'EDIT',
        'sale-orders': 'EDIT',
        'order-history': 'EDIT',
        'debt-book': 'EDIT',
        'return-orders': 'EDIT',
        'sales-commissions': 'VIEW',
        'sale-boq': 'EDIT',
        'sale-boq-hybrid': 'EDIT',
        'sale-boq-ongrid': 'EDIT',
        'sale-boq-offgrid': 'EDIT',
        'sale-boq-pump': 'EDIT',
        'boq-list': 'EDIT',
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT'
    },
    'THU_MUA': {
        'admin-products': 'EDIT',
        'cost-price': 'EDIT',
        'suppliers': 'EDIT',
        'import-orders': 'EDIT',
        'purchases': 'EDIT',
        'procurement-inventory': 'EDIT',
        'marketplace': 'EDIT'
    },
    'NHAN_VIEN_KHO': {
        'admin-products': 'VIEW',
        'cost-price': 'VIEW',
        'inventory-dash': 'EDIT',
        'warehouse-in': 'EDIT',
        'warehouse-out': 'EDIT',
        'return-orders': 'EDIT'
    },
    'WAREHOUSE': {
        'admin-products': 'VIEW',
        'cost-price': 'VIEW',
        'inventory-dash': 'EDIT',
        'warehouse-in': 'EDIT',
        'warehouse-out': 'EDIT',
        'return-orders': 'EDIT'
    },
    'KE_TOAN_TRUONG': {
        'admin-products': 'VIEW',
        'cost-price': 'EDIT',
        'zalo-crm': 'EDIT',
        'fb-fanpage': 'EDIT',
        'accounting-vault': 'EDIT',
        'accounting-cashbook': 'EDIT',
        'expense-book': 'EDIT',
        'debt-book': 'EDIT',
        'accounting-cash': 'EDIT',
        'accounting-payments': 'EDIT',
        'contract-billing': 'EDIT',
        'accounting-vat': 'EDIT',
        'accounting-tax': 'EDIT',
        'business-health': 'EDIT',
        'hr-employees': 'EDIT',
        'attendance-manager': 'EDIT',
        'sales-commissions': 'EDIT',
        'debt-kpi': 'EDIT',
        'payroll-manager': 'EDIT',
        'finance-loans': 'EDIT',
        'finance-capital': 'EDIT'
    },
    'KE_TOAN': {
        'admin-products': 'VIEW',
        'zalo-crm': 'EDIT',
        'fb-fanpage': 'EDIT',
        'accounting-vault': 'EDIT',
        'accounting-cashbook': 'EDIT',
        'expense-book': 'EDIT',
        'debt-book': 'EDIT',
        'accounting-cash': 'EDIT',
        'accounting-payments': 'EDIT',
        'contract-billing': 'EDIT',
        'accounting-vat': 'EDIT',
        'accounting-tax': 'EDIT',
        'business-health': 'EDIT',
        'hr-employees': 'EDIT',
        'attendance-manager': 'EDIT',
        'sales-commissions': 'EDIT',
        'debt-kpi': 'EDIT',
        'payroll-manager': 'EDIT',
        'finance-loans': 'EDIT',
        'finance-capital': 'EDIT'
    },
    'KY_THUAT': {
        'admin-products': 'VIEW',
        'project-list': 'EDIT',
        'om-schedule': 'EDIT',
        'warranty-list': 'EDIT'
    },
    'TECH': {
        'admin-products': 'VIEW',
        'project-list': 'EDIT',
        'om-schedule': 'EDIT',
        'warranty-list': 'EDIT'
    },
    'BAO_HANH': {
        'admin-products': 'VIEW',
        'project-list': 'EDIT',
        'om-schedule': 'EDIT',
        'warranty-list': 'EDIT'
    },
    'HR': {
        'hr-employees': 'EDIT',
        'attendance-manager': 'EDIT',
        'payroll-manager': 'EDIT',
        'debt-kpi': 'EDIT',
        'sales-commissions': 'VIEW'
    },
    'NHA_THAU_THI_CONG': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    },
    'THAU_THI_CONG': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    },
    'NHA_THAU_GIAM_SAT': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    },
    'GIAM_SAT': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    },
    'NHA_CUNG_CAP': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    },
    'SUPPLIER': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    }
};

window.ALL_SYSTEM_GROUPS = ALL_SYSTEM_GROUPS;
window.DEFAULT_ROLE_PERMISSIONS = DEFAULT_ROLE_PERMISSIONS;
const baseMenus = ALL_SYSTEM_GROUPS;

// Cấu hình phím tắt thanh điều hướng Mobile Bottom Tab Bar theo từng Vai Trò
// NGUYÊN TẮC VÀNG: Workplace LUÔN LUÔN đứng đầu tiên (Index 0) cho tất cả tài khoản vì tác tác liên tục
const roleBottomNavs = {
    'ADMIN': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'admin-dash', icon: 'fa-chart-pie', label: 'Báo Cáo' },
        { id: 'sale-orders', icon: 'fa-cart-plus', label: 'Bán Hàng' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Tồn Kho' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'SUPER_ADMIN': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'admin-dash', icon: 'fa-chart-pie', label: 'Báo Cáo' },
        { id: 'sale-orders', icon: 'fa-cart-plus', label: 'Bán Hàng' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Tồn Kho' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'GIAM_DOC': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'admin-dash', icon: 'fa-chart-pie', label: 'Báo Cáo' },
        { id: 'sale-orders', icon: 'fa-cart-plus', label: 'Bán Hàng' },
        { id: 'business-health', icon: 'fa-heartbeat', label: 'Tài Chính' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'SALE': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'sale-orders', icon: 'fa-cart-plus', label: 'Tạo Đơn' },
        { id: 'sale-crm', icon: 'fa-users', label: 'Khách CRM' },
        { id: 'sale-boq', icon: 'fa-file-invoice-dollar', label: 'Báo Giá' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'SALES': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'sale-orders', icon: 'fa-cart-plus', label: 'Tạo Đơn' },
        { id: 'sale-crm', icon: 'fa-users', label: 'Khách CRM' },
        { id: 'sale-boq', icon: 'fa-file-invoice-dollar', label: 'Báo Giá' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'TRUONG_PHONG_KD': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'sale-crm', icon: 'fa-users', label: 'Khách CRM' },
        { id: 'sales-commissions', icon: 'fa-hand-holding-usd', label: 'Hoa Hồng Đội' },
        { id: 'sale-boq', icon: 'fa-file-invoice-dollar', label: 'Báo Giá' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'SALE_LEAD': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'sale-crm', icon: 'fa-users', label: 'Khách CRM' },
        { id: 'sales-commissions', icon: 'fa-hand-holding-usd', label: 'Hoa Hồng Đội' },
        { id: 'sale-boq', icon: 'fa-file-invoice-dollar', label: 'Báo Giá' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'SALE_ADMIN': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'sale-crm', icon: 'fa-users', label: 'Khách CRM' },
        { id: 'admin-approve', icon: 'fa-check-double', label: 'Duyệt Giá' },
        { id: 'order-history', icon: 'fa-receipt', label: 'Đơn Hàng' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'NHA_THAU_THI_CONG': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'THAU_THI_CONG': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'NHA_THAU_GIAM_SAT': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'GIAM_SAT': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'NHA_CUNG_CAP': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'SUPPLIER': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'THU_MUA': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'suppliers', icon: 'fa-building', label: 'Nhà Cung Cấp' },
        { id: 'procurement-inventory', icon: 'fa-warehouse', label: 'Tồn Kho' },
        { id: 'purchases', icon: 'fa-shopping-cart', label: 'Mua Hàng' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'NHAN_VIEN_KHO': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Sơ Đồ Kho' },
        { id: 'warehouse-in', icon: 'fa-box-open', label: 'Lệnh Nhập' },
        { id: 'warehouse-out', icon: 'fa-dolly', label: 'Lệnh Xuất' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'WAREHOUSE': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Sơ Đồ Kho' },
        { id: 'warehouse-in', icon: 'fa-box-open', label: 'Lệnh Nhập' },
        { id: 'warehouse-out', icon: 'fa-dolly', label: 'Lệnh Xuất' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'THU_KHO': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Sơ Đồ Kho' },
        { id: 'warehouse-in', icon: 'fa-box-open', label: 'Lệnh Nhập' },
        { id: 'warehouse-out', icon: 'fa-dolly', label: 'Lệnh Xuất' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'KHO': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Sơ Đồ Kho' },
        { id: 'warehouse-in', icon: 'fa-box-open', label: 'Lệnh Nhập' },
        { id: 'warehouse-out', icon: 'fa-dolly', label: 'Lệnh Xuất' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'QUAN_LY_KHO': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Sơ Đồ Kho' },
        { id: 'warehouse-in', icon: 'fa-box-open', label: 'Lệnh Nhập' },
        { id: 'warehouse-out', icon: 'fa-dolly', label: 'Lệnh Xuất' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'KE_TOAN_TRUONG': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'contract-billing', icon: 'fa-file-signature', label: 'Hợp Đồng' },
        { id: 'accounting-cashbook', icon: 'fa-book-journal-whills', label: 'Sổ Quỹ' },
        { id: 'debt-book', icon: 'fa-book-bookmark', label: 'Sổ Nợ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'KE_TOAN': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'accounting-cashbook', icon: 'fa-book-journal-whills', label: 'Sổ Quỹ' },
        { id: 'debt-book', icon: 'fa-book-bookmark', label: 'Sổ Nợ' },
        { id: 'accounting-cash', icon: 'fa-wallet', label: 'Công Nợ 131' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'KY_THUAT': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'project-list', icon: 'fa-folder-open', label: 'Hồ Sơ DA' },
        { id: 'om-schedule', icon: 'fa-tools', label: 'Lịch O&M' },
        { id: 'warranty-list', icon: 'fa-barcode', label: 'Mã Serial' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'TECH': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'project-list', icon: 'fa-folder-open', label: 'Hồ Sơ DA' },
        { id: 'om-schedule', icon: 'fa-tools', label: 'Lịch O&M' },
        { id: 'warranty-list', icon: 'fa-barcode', label: 'Mã Serial' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'BAO_HANH': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'project-list', icon: 'fa-folder-open', label: 'Hồ Sơ DA' },
        { id: 'om-schedule', icon: 'fa-tools', label: 'Lịch O&M' },
        { id: 'warranty-list', icon: 'fa-barcode', label: 'Mã Serial' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ]
};

// Bản đồ liên kết phân hệ con và phân hệ cha (Sub-module to Parent mapping)
const SUB_MODULE_MAP = {
    // 1. Phân hệ Báo Giá BOQ & các loại báo giá chi tiết
    'sale-boq-hybrid': 'sale-boq',
    'sale-boq-ongrid': 'sale-boq',
    'sale-boq-offgrid': 'sale-boq',
    'sale-boq-pump': 'sale-boq',
    
    // 2. Bán hàng & Đơn hàng
    'pos': 'sale-orders',
    'admin-orders': 'sale-orders',
    'orders': 'order-history',
    'order-management': 'order-history',
    'order-history-backup': 'order-history',
    'sale-history': 'order-history',
    
    // 3. CRM & Khách hàng
    'admin-crm': 'sale-crm',
    'customer-crm.module': 'sale-crm',
    'customer-profile.module': 'sale-crm',
    
    // 4. Quản lý dự án, nhà thầu & thi công
    'contractor-active': 'project-contractors',
    'contractor-bidding': 'project-contractors',
    'contractor-eval': 'project-contractors',
    'contractor-handover': 'project-contractors',
    'contractor-payout': 'project-contractors',
    'contractor-progress': 'project-contractors',
    'construction-management': 'project-contractors',
    
    // 5. Cổng nghiệm thu nhà thầu
    'supervisor-evaluation': 'contractor-portal',
    
    // 6. Thu mua & Nhà cung cấp
    'supplier-bom-requests': 'suppliers',
    'supplier-products': 'suppliers',
    'supplier-quotes': 'suppliers'
};
window.SUB_MODULE_MAP = SUB_MODULE_MAP;

function getModulePermission(moduleId, user = null) {
    if (!user) {
        try {
            const uStr = localStorage.getItem('sungo_user');
            user = uStr ? JSON.parse(uStr) : null;
        } catch(e) {}
    }
    if (!user) return 'NONE';
    const role = String(user.role || 'GUEST').toUpperCase().trim();
    if (['SUPER_ADMIN', 'ADMIN', 'GIAM_DOC', 'GIÁM ĐỐC', 'QUẢN TRỊ VIÊN'].includes(role)) return 'EDIT';
    if (moduleId === 'workplace' || moduleId === 'ai-assistant' || moduleId === 'my-hub') return 'EDIT'; // Trang cá nhân: nhân viên nào cũng xem được dữ liệu của chính mình

    const parentModuleId = SUB_MODULE_MAP[moduleId] || null;

    // 1. Kiểm tra quyền ghi đè riêng cho nhân viên (custom_modules hoặc custom_permissions)
    const customMods = user.custom_modules || user.custom_permissions;
    if (customMods) {
        if (typeof customMods === 'object' && !Array.isArray(customMods)) {
            if (customMods[moduleId]) return customMods[moduleId];
            if (parentModuleId && customMods[parentModuleId]) return customMods[parentModuleId];
        } else if (Array.isArray(customMods)) {
            for (let m of customMods) {
                if (m === `${moduleId}:NONE` || (parentModuleId && m === `${parentModuleId}:NONE`)) return 'NONE';
                if (m === `${moduleId}:EDIT` || m === moduleId || (parentModuleId && (m === `${parentModuleId}:EDIT` || m === parentModuleId))) return 'EDIT';
                if (m === `${moduleId}:VIEW` || (parentModuleId && m === `${parentModuleId}:VIEW`)) return 'VIEW';
            }
        }
    }

    // 2. Kiểm tra quyền theo Vai trò (Role permissions)
    const permsMap = window.__rolePermissions || {};
    let rolePerms = permsMap[role] || permsMap[user.role];
    if (!rolePerms) {
        const uRole = (role === 'KY_THUAT' || role === 'TECH' || role === 'BAO_HANH') ? 'KY_THUAT' : role;
        rolePerms = DEFAULT_ROLE_PERMISSIONS[uRole] || DEFAULT_ROLE_PERMISSIONS[user.role] || {};
    }

    if (Array.isArray(rolePerms)) {
        if (rolePerms.includes('*') || rolePerms.includes('all')) return 'EDIT';
        for (let m of rolePerms) {
            if (m === `${moduleId}:EDIT` || m === moduleId || (parentModuleId && (m === `${parentModuleId}:EDIT` || m === parentModuleId))) return 'EDIT';
            if (m === `${moduleId}:VIEW` || (parentModuleId && m === `${parentModuleId}:VIEW`)) return 'VIEW';
        }
    } else if (typeof rolePerms === 'object') {
        if (rolePerms['*'] === 'EDIT' || rolePerms['*'] === 'VIEW') return rolePerms['*'];
        if (rolePerms['*']) return 'EDIT';
        if (rolePerms[moduleId]) return rolePerms[moduleId];
        if (parentModuleId && rolePerms[parentModuleId]) return rolePerms[parentModuleId];
    }

    return 'NONE';
}
window.getModulePermission = getModulePermission;

function canEditModule(moduleId, user = null) {
    return getModulePermission(moduleId, user) === 'EDIT';
}
window.canEditModule = canEditModule;

function canViewModule(moduleId, user = null) {
    return getModulePermission(moduleId, user) !== 'NONE';
}
window.canViewModule = canViewModule;

function isModuleAllowed(moduleId, user = null) {
    return canViewModule(moduleId, user);
}
window.isModuleAllowed = isModuleAllowed;

function getMenuForRole(role, customModules = [], dynamicRolePerms = null) { 
    const isAdmin = role === 'SUPER_ADMIN' || role === 'ADMIN' || role === 'GIAM_DOC';
    if (isAdmin) {
        return ALL_SYSTEM_GROUPS.map(group => ({
            ...group,
            items: group.items.filter(item => !item.noMenu)
        })).filter(g => g.items.length > 0);
    }
    
    const dummyUser = { role: role, custom_modules: customModules };

    // Lọc các nhóm menu theo danh sách được phép
    const visibleGroups = [];
    ALL_SYSTEM_GROUPS.forEach(group => {
        const allowedItems = group.items.filter(item => !item.noMenu && isModuleAllowed(item.id, dummyUser));
        if (allowedItems.length > 0) {
            visibleGroups.push({
                group: group.group,
                roles: group.roles,
                items: allowedItems
            });
        }
    });

    return visibleGroups;
}
window.getMenuForRole = getMenuForRole;

// --- PHÂN QUYỀN XEM & SỬA GIÁ VỐN THIẾT BỊ (#admin-products) ---
window.canViewCostPrice = function(user = null) {
    if (!user) {
        try {
            const uStr = localStorage.getItem('sungo_user');
            user = uStr ? JSON.parse(uStr) : null;
        } catch(e) {}
    }
    if (!user) return false;
    const role = String(user.role || '').toUpperCase().trim();
    const FULL_ROLES = [
        'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'GIÁM ĐỐC', 'QUẢN TRỊ VIÊN',
        'KE_TOAN', 'KE_TOAN_TRUONG',
        'THU_MUA',
        'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD',
        'KHO', 'THU_KHO', 'NHAN_VIEN_KHO', 'WAREHOUSE'
    ];
    if (FULL_ROLES.includes(role)) return true;

    const customMods = user.custom_modules || user.custom_permissions || [];
    if (customMods.includes('cost-price:NONE') || customMods.includes('admin-products:NONE')) return false;
    if (typeof window.canEditModule === 'function' && window.canEditModule('admin-products', user)) return true;
    if (typeof window.canEditModule === 'function' && window.canEditModule('cost-price', user)) return true;
    if (typeof window.canViewModule === 'function' && window.canViewModule('cost-price', user)) return true;

    return customMods.some(m => 
        ['admin-products:EDIT', 'admin-products', 'cost-price:EDIT', 'cost-price', 'cost-price:VIEW', 'product-cost', 'product-cost:EDIT', 'product-cost:VIEW', 'xem-gia-von', 'sua-gia-von'].includes(m)
    );
};

window.canEditCostPrice = function(user = null) {
    if (!user) {
        try {
            const uStr = localStorage.getItem('sungo_user');
            user = uStr ? JSON.parse(uStr) : null;
        } catch(e) {}
    }
    if (!user) return false;
    const role = String(user.role || '').toUpperCase().trim();
    const FULL_ROLES = [
        'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'GIÁM ĐỐC', 'QUẢN TRỊ VIÊN',
        'KE_TOAN', 'KE_TOAN_TRUONG',
        'THU_MUA',
        'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD',
        'KHO', 'THU_KHO', 'NHAN_VIEN_KHO', 'WAREHOUSE'
    ];
    if (FULL_ROLES.includes(role)) return true;

    const customMods = user.custom_modules || user.custom_permissions || [];
    if (customMods.includes('cost-price:NONE') || customMods.includes('admin-products:NONE') || customMods.includes('cost-price:VIEW')) return false;
    if (typeof window.canEditModule === 'function' && window.canEditModule('admin-products', user)) return true;
    if (typeof window.canEditModule === 'function' && window.canEditModule('cost-price', user)) return true;

    return customMods.some(m => 
        ['admin-products:EDIT', 'admin-products', 'cost-price:EDIT', 'cost-price', 'product-cost:EDIT', 'product-cost', 'sua-gia-von'].includes(m)
    );
};

function logout() { 
    localStorage.removeItem('sungo_user'); 
    localStorage.removeItem('sungo_token'); 
    window.location.href = '/index.html'; 
}
window.logout = logout;

// --- HÀM MỚI: Lấy mã nhân viên để phục vụ API và tính KPI ---
window.getCurrentEmployeeId = function() {
    const userDataStr = localStorage.getItem('sungo_user');
    if (userDataStr) {
        return JSON.parse(userDataStr).empId || 'UNKNOWN';
    }
    return 'UNKNOWN';
};

// ==========================================
// CÁC HÀM XỬ LÝ GIAO DIỆN MOBILE & DRAWER
// ==========================================

window.openMobileSidebar = function() {
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    if (!sidebar || !backdrop) return;
    
    sidebar.classList.remove('translate-x-full');
    backdrop.classList.remove('hidden');
    setTimeout(() => {
        backdrop.classList.add('opacity-100');
        backdrop.classList.remove('opacity-0');
    }, 10);
};

window.closeMobileSidebar = function() {
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    if (!sidebar || !backdrop) return;
    
    sidebar.classList.add('translate-x-full');
    backdrop.classList.remove('opacity-100');
    backdrop.classList.add('opacity-0');
    setTimeout(() => {
        backdrop.classList.add('hidden');
    }, 300);
};

window.toggleMobileSidebar = function(force) {
    const sidebar = document.getElementById('app-sidebar');
    if (!sidebar) return;
    const isClosed = sidebar.classList.contains('translate-x-full');
    if (force === true || (force === undefined && isClosed)) {
        window.openMobileSidebar();
    } else {
        window.closeMobileSidebar();
    }
};

// ==========================================
// CÁC HÀM XỬ LÝ GIAO DIỆN DESKTOP SIDEBAR (COLLAPSIBLE RIGHT MENU)
// ==========================================

window.toggleDesktopSidebar = function(forceCollapse) {
    const sidebar = document.getElementById('app-sidebar');
    const toggleBtn = document.getElementById('desktop-sidebar-toggle');
    const toggleIcon = document.getElementById('desktop-sidebar-toggle-icon');
    const toggleText = document.getElementById('desktop-sidebar-toggle-text');
    const floatingBtn = document.getElementById('desktop-floating-toggle');
    if (!sidebar) return;

    const isCollapsed = sidebar.classList.contains('desktop-collapsed');
    const shouldCollapse = (forceCollapse !== undefined) ? forceCollapse : !isCollapsed;

    if (shouldCollapse) {
        sidebar.classList.add('desktop-collapsed');
        localStorage.setItem('sungo_desktop_sidebar_collapsed', 'true');
        
        if (toggleBtn) toggleBtn.setAttribute('title', 'Mở Menu bên phải (Ctrl + B)');
        if (toggleIcon) {
            toggleIcon.className = 'fas fa-indent';
        }
        if (toggleText) toggleText.innerText = 'Hiện Menu';
        if (floatingBtn) {
            floatingBtn.classList.remove('hidden');
            floatingBtn.classList.add('md:flex');
        }
    } else {
        sidebar.classList.remove('desktop-collapsed');
        localStorage.setItem('sungo_desktop_sidebar_collapsed', 'false');
        
        if (toggleBtn) toggleBtn.setAttribute('title', 'Thu gọn Menu bên phải (Ctrl + B)');
        if (toggleIcon) {
            toggleIcon.className = 'fas fa-outdent';
        }
        if (toggleText) toggleText.innerText = 'Thu Gọn';
        if (floatingBtn) {
            floatingBtn.classList.add('hidden');
            floatingBtn.classList.remove('md:flex');
        }
    }
};

window.initDesktopSidebar = function() {
    const savedState = localStorage.getItem('sungo_desktop_sidebar_collapsed');
    if (savedState === 'true') {
        window.toggleDesktopSidebar(true);
    } else {
        window.toggleDesktopSidebar(false);
    }
    
    // Lắng nghe phím tắt Ctrl + B hoặc Cmd + B để Ẩn / Hiện Menu nhanh
    if (!window.__sidebarShortcutBound) {
        window.__sidebarShortcutBound = true;
        document.addEventListener('keydown', function(e) {
            if ((e.ctrlKey || e.metaKey) && (e.key === 'b' || e.key === 'B')) {
                const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
                if (tag === 'input' || tag === 'textarea') return;
                e.preventDefault();
                window.toggleDesktopSidebar();
            }
        });
    }
};

window.toggleMobileProfileSheet = function(show) {
    const sheet = document.getElementById('mobile-profile-sheet');
    const backdrop = document.getElementById('profile-sheet-backdrop');
    if (!sheet || !backdrop) return;
    
    const isClosed = sheet.classList.contains('translate-y-full');
    const shouldOpen = show !== undefined ? show : isClosed;
    
    if (shouldOpen) {
        backdrop.classList.remove('hidden');
        sheet.classList.remove('translate-y-full');
        setTimeout(() => {
            backdrop.classList.add('opacity-100');
            backdrop.classList.remove('opacity-0');
        }, 10);
    } else {
        sheet.classList.add('translate-y-full');
        backdrop.classList.remove('opacity-100');
        backdrop.classList.add('opacity-0');
        setTimeout(() => {
            backdrop.classList.add('hidden');
        }, 300);
    }
};

// Render thanh Mobile Bottom Navigation Bar (Thanh điều hướng duy nhất trên mobile)
window.renderMobileBottomNav = function(role, activeModuleId) {
    const nav = document.getElementById('mobile-bottom-nav');
    if (!nav) return;
    
    const rawRole = (role || 'ADMIN').toUpperCase();
    const userRole = (rawRole === 'KY_THUAT' || rawRole === 'TECH') ? 'BAO_HANH' : rawRole;
    let navItems = [...(roleBottomNavs[userRole] || roleBottomNavs[role] || roleBottomNavs['ADMIN'] || [])];
    
    // NGUYÊN TẮC BẮT BUỘC: Workplace LUÔN LUÔN nằm ở thanh menu phía dưới ĐẦU TIÊN (Index 0) cho toàn bộ user
    if (!navItems.some(i => i.id === 'workplace')) {
        navItems.unshift({ id: 'workplace', icon: 'fa-comments', label: 'Workplace' });
    } else if (navItems[0].id !== 'workplace') {
        navItems = navItems.filter(i => i.id !== 'workplace');
        navItems.unshift({ id: 'workplace', icon: 'fa-comments', label: 'Workplace' });
    }
    // Giữ tối đa 5 items để vừa vặn màn hình điện thoại
    if (navItems.length > 5) {
        const moreItem = navItems.find(i => i.id === '__more__') || { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' };
        const coreItems = navItems.filter(i => i.id !== '__more__').slice(0, 4);
        navItems = [...coreItems, moreItem];
    }
    
    const hasActiveItem = navItems.some(i => i.id === activeModuleId);
    
    let html = '';
    navItems.forEach(item => {
        if (item.id === '__more__') {
            const hasLauncher = !!window.SungoLauncher;
            const isMoreActive = activeModuleId === '__home__' || !hasActiveItem;
            if (hasLauncher) item = { ...item, icon: 'fa-grip', label: 'Ứng Dụng' };
            const activeColor = isMoreActive ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200';
            const activeBg = isMoreActive ? 'bg-amber-500/20 text-amber-400 ring-1 ring-amber-400/40 shadow-xs' : 'text-slate-400';
            
            html += `
            <button onclick="${hasLauncher ? 'window.SungoLauncher.show()' : 'toggleMobileSidebar()'}" class="flex-1 flex flex-col items-center justify-center py-1 ${activeColor} transition active:scale-90 cursor-pointer group">
                <div class="w-8 h-8 rounded-xl flex items-center justify-center transition ${activeBg}">
                    <i class="fas ${item.icon} text-sm"></i>
                </div>
                <span class="text-[10px] ${isMoreActive ? 'font-black' : 'font-bold'} mt-0.5 tracking-tight">${item.label}</span>
            </button>`;
        } else {
            const isActive = item.id === activeModuleId;
            const activeColor = isActive ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200';
            const activeBg = isActive ? 'bg-amber-500/20 text-amber-400 ring-1 ring-amber-400/40 shadow-xs' : 'text-slate-400';
            
            const isWp = item.id === 'workplace';
            const unreadCount = window.__wpUnreadCount || 0;
            const badgeVisible = isWp && unreadCount > 0;
            const badgeText = unreadCount > 99 ? '99+' : unreadCount;

            html += `
            <button id="bottom-tab-${item.id}" onclick="loadModule('${item.id}', '${item.label}')" class="flex-1 flex flex-col items-center justify-center py-1 ${activeColor} transition active:scale-90 cursor-pointer group relative">
                <div class="w-8 h-8 rounded-xl flex items-center justify-center transition ${activeBg} relative">
                    <i class="fas ${item.icon} text-sm"></i>
                    ${isWp ? `<span id="bottom-tab-badge-workplace" class="${badgeVisible ? '' : 'hidden'} absolute -top-1 -right-1 bg-red-500 text-white text-[9px] font-black min-w-4 h-4 px-1 rounded-full flex items-center justify-center border-2 border-slate-900 animate-pulse z-10 shadow-xs">${badgeText}</span>` : ''}
                </div>
                <span class="text-[10px] ${isActive ? 'font-black' : 'font-semibold'} mt-0.5 tracking-tight truncate max-w-[64px] text-center">${item.label}</span>
            </button>`;
        }
    });
    
    nav.innerHTML = html;
};

// Cập nhật số lượng tin nhắn chưa đọc trên tab Workplace Mobile Bottom Nav
window.updateWorkplaceBottomBadge = function(unreadCount) {
    window.__wpUnreadCount = parseInt(unreadCount, 10) || 0;
    const badge = document.getElementById('bottom-tab-badge-workplace');
    if (!badge) return;
    if (window.__wpUnreadCount > 0) {
        badge.innerText = window.__wpUnreadCount > 99 ? '99+' : window.__wpUnreadCount;
        badge.classList.remove('hidden');
    } else {
        badge.classList.add('hidden');
    }
};

// Cập nhật số lượng hội thoại chưa đọc trên mục Facebook Fanpage & CSKH ở Sidebar
window.updateFbFanpageSidebarBadge = function(unreadCount) {
    window.__fbfpUnreadCount = parseInt(unreadCount, 10) || 0;
    const badge = document.getElementById('sidebar-badge-fb-fanpage');
    if (!badge) return;
    if (window.__fbfpUnreadCount > 0) {
        badge.innerText = window.__fbfpUnreadCount > 99 ? '99+' : window.__fbfpUnreadCount;
        badge.classList.remove('hidden');
    } else {
        badge.classList.add('hidden');
    }
};

// Cập nhật avatar toàn cục của người dùng hiện tại
window.updateCurrentUserAvatar = function(newAvatarUrl) {
    const userDataStr = localStorage.getItem('sungo_user');
    if (!userDataStr) return;
    const currentUser = JSON.parse(userDataStr);
    currentUser.avatar_url = newAvatarUrl || null;
    localStorage.setItem('sungo_user', JSON.stringify(currentUser));

    const roleInitials = (currentUser.name || currentUser.username || currentUser.role || 'AD').substring(0, 2).toUpperCase();
    const avatarBadgeEl = document.getElementById('user-avatar-badge');
    if (avatarBadgeEl) {
        avatarBadgeEl.innerHTML = newAvatarUrl ? `<img src="${newAvatarUrl}" class="w-full h-full object-cover rounded-full">` : roleInitials;
    }
    const mobileAvatar = document.getElementById('mobile-user-avatar');
    if (mobileAvatar) {
        mobileAvatar.innerHTML = newAvatarUrl ? `<img src="${newAvatarUrl}" class="w-full h-full object-cover rounded-full">` : roleInitials;
    }
    const sheetAvatar = document.getElementById('sheet-user-avatar');
    if (sheetAvatar) {
        sheetAvatar.innerHTML = newAvatarUrl ? `<img src="${newAvatarUrl}" class="w-full h-full object-cover rounded-2xl">` : roleInitials;
    }
    const wpTopbarAvatar = document.getElementById('wp-topbar-my-avatar');
    if (wpTopbarAvatar) {
        wpTopbarAvatar.innerHTML = newAvatarUrl ? `<img src="${newAvatarUrl}" class="w-full h-full object-cover">` : roleInitials;
    }
};

// ==========================================
// QUẢN LÝ HỒ SƠ & CHỮ KÝ ĐIỆN TỬ CÁ NHÂN TOÀN CỤC
// ==========================================
window.__globalSignatureInk = '#1e3a8a';
window.__globalSignatureCanvas = null;
window.__globalSignatureCtx = null;
window.__globalSignatureDrawing = false;
window.__globalSignatureHasDrawn = false;
window.__selectedAvatarUrl = null;
window.__selectedAvatarFile = null;

window.switchGlobalProfileTab = function(tab) {
    const avatarPane = document.getElementById('global-tab-pane-avatar');
    const signPane = document.getElementById('global-tab-pane-signature');
    const btnAvatar = document.getElementById('global-tab-btn-avatar');
    const btnSign = document.getElementById('global-tab-btn-signature');

    if (tab === 'signature') {
        if (avatarPane) avatarPane.classList.add('hidden');
        if (signPane) signPane.classList.remove('hidden');

        if (btnAvatar) {
            btnAvatar.className = 'px-4 py-2.5 text-xs font-bold border-b-2 border-transparent text-slate-500 hover:text-slate-800 flex items-center gap-2 cursor-pointer transition';
        }
        if (btnSign) {
            btnSign.className = 'px-4 py-2.5 text-xs font-bold border-b-2 border-indigo-600 text-indigo-600 flex items-center gap-2 cursor-pointer transition relative';
        }

        setTimeout(() => {
            window.initGlobalSignatureCanvas();
        }, 60);
    } else {
        if (avatarPane) avatarPane.classList.remove('hidden');
        if (signPane) signPane.classList.add('hidden');

        if (btnAvatar) {
            btnAvatar.className = 'px-4 py-2.5 text-xs font-bold border-b-2 border-amber-500 text-amber-600 flex items-center gap-2 cursor-pointer transition';
        }
        if (btnSign) {
            btnSign.className = 'px-4 py-2.5 text-xs font-bold border-b-2 border-transparent text-slate-500 hover:text-slate-800 flex items-center gap-2 cursor-pointer transition relative';
        }
    }
};

window.openChangeAvatarModal = function(defaultTab = 'avatar') {
    let modal = document.getElementById('global-modal-change-avatar');
    if (!modal) {
        if (window.modWorkplace && typeof window.modWorkplace.openAvatarModal === 'function') {
            return window.modWorkplace.openAvatarModal();
        }
        return;
    }
    const userDataStr = localStorage.getItem('sungo_user');
    const u = userDataStr ? JSON.parse(userDataStr) : {};
    const initials = (u.name || u.username || 'AD').substring(0, 2).toUpperCase();

    window.__selectedAvatarUrl = u.avatar_url || null;
    window.__selectedAvatarFile = null;

    const previewBox = document.getElementById('global-avatar-preview-box');
    if (previewBox) {
        if (u.avatar_url) {
            previewBox.innerHTML = `<img src="${u.avatar_url}" class="w-full h-full object-cover">`;
        } else {
            previewBox.innerHTML = `<span id="global-avatar-preview-text">${initials}</span>`;
        }
    }

    const presetsGrid = document.getElementById('global-avatar-presets-grid');
    if (presetsGrid) {
        const presets = [
            { title: 'Tổng Giám Đốc', url: 'https://images.unsplash.com/photo-1560250097-0b93528c311a?w=150&auto=format&fit=crop&q=80' },
            { title: 'Quản Lý Nữ', url: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=150&auto=format&fit=crop&q=80' },
            { title: 'Kỹ Sư Trưởng', url: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80' },
            { title: 'Kế Toán Trưởng', url: 'https://images.unsplash.com/photo-1580489944761-15a19d654956?w=150&auto=format&fit=crop&q=80' },
            { title: 'Thủ Kho Vận', url: 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=150&auto=format&fit=crop&q=80' },
            { title: 'Chuyên Viên Sale', url: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80' },
            { title: 'Chuyên Viên Kỹ Thuật', url: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150&auto=format&fit=crop&q=80' },
            { title: 'Chăm Sóc KH', url: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=150&auto=format&fit=crop&q=80' }
        ];
        presetsGrid.innerHTML = presets.map(p => `
            <div onclick="window.selectGlobalAvatarPreset('${p.url}')" class="group flex flex-col items-center p-1.5 rounded-xl border border-slate-200 hover:border-amber-400 hover:bg-amber-50/60 cursor-pointer transition text-center active:scale-95">
                <img src="${p.url}" class="w-11 h-11 sm:w-12 sm:h-12 rounded-full object-cover shadow-2xs border border-slate-200 group-hover:scale-105 transition">
                <span class="text-[10px] font-bold text-slate-600 mt-1 truncate max-w-full">${p.title}</span>
            </div>
        `).join('');
    }

    // Cập nhật chữ ký hiện tại
    const sigWrap = document.getElementById('global-current-signature-wrap');
    const sigImg = document.getElementById('global-current-signature-img');
    const sigBadge = document.getElementById('global-tab-signature-badge');

    if (u.signature_url) {
        if (sigWrap) sigWrap.classList.remove('hidden');
        if (sigImg) sigImg.src = u.signature_url;
        if (sigBadge) sigBadge.classList.remove('hidden');
    } else {
        if (sigWrap) sigWrap.classList.add('hidden');
        if (sigBadge) sigBadge.classList.add('hidden');
    }

    modal.classList.remove('hidden');
    window.switchGlobalProfileTab(defaultTab);
};

window.closeChangeAvatarModal = function() {
    const modal = document.getElementById('global-modal-change-avatar');
    if (modal) modal.classList.add('hidden');
};

window.selectGlobalAvatarPreset = function(url) {
    window.__selectedAvatarUrl = url;
    window.__selectedAvatarFile = null;
    const previewBox = document.getElementById('global-avatar-preview-box');
    if (previewBox) {
        previewBox.innerHTML = `<img src="${url}" class="w-full h-full object-cover">`;
    }
};

window.handleGlobalAvatarFileSelect = function(input) {
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    window.__selectedAvatarFile = file;
    window.__selectedAvatarUrl = null;

    const reader = new FileReader();
    reader.onload = (e) => {
        const previewBox = document.getElementById('global-avatar-preview-box');
        if (previewBox) {
            previewBox.innerHTML = `<img src="${e.target.result}" class="w-full h-full object-cover">`;
        }
    };
    reader.readAsDataURL(file);
};

window.saveGlobalAvatar = async function() {
    const btnSave = document.getElementById('global-btn-save-avatar');
    if (btnSave) {
        btnSave.disabled = true;
        btnSave.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang lưu...';
    }

    try {
        let res;
        if (window.__selectedAvatarFile) {
            const formData = new FormData();
            formData.append('avatar', window.__selectedAvatarFile);
            res = await fetch('/api/users/me/avatar', {
                method: 'POST',
                body: formData
            });
        } else if (window.__selectedAvatarUrl) {
            res = await fetch('/api/users/me/avatar', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ avatar_url: window.__selectedAvatarUrl })
            });
        } else {
            alert('Vui lòng chọn hoặc tải lên ảnh đại diện!');
            if (btnSave) { btnSave.disabled = false; btnSave.innerHTML = '<i class="fas fa-check"></i> Lưu Ảnh Đại Diện'; }
            return;
        }

        const json = await res.json();
        if (json.success && json.avatar_url) {
            window.updateCurrentUserAvatar(json.avatar_url);
            window.closeChangeAvatarModal();
            alert('✅ Đã cập nhật ảnh đại diện thành công!');
            if (window.modWorkplace && typeof window.modWorkplace.updateMyAvatarTopbar === 'function') {
                window.modWorkplace.updateMyAvatarTopbar();
            }
        } else {
            alert('❌ Lỗi: ' + (json.error || 'Không thể lưu avatar'));
        }
    } catch(e) {
        alert('Lỗi cập nhật ảnh đại diện: ' + e.message);
    } finally {
        if (btnSave) {
            btnSave.disabled = false;
            btnSave.innerHTML = '<i class="fas fa-check"></i> Lưu Ảnh Đại Diện';
        }
    }
};

// ==========================================
// BẢNG VẼ CHỮ KÝ ĐIỆN TỬ CÁ NHÂN (SIGNATURE PAD)
// ==========================================
window.initGlobalSignatureCanvas = function() {
    const canvas = document.getElementById('global-signature-canvas');
    if (!canvas) return;

    window.__globalSignatureCanvas = canvas;
    const ctx = canvas.getContext('2d');
    window.__globalSignatureCtx = ctx;

    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 2;
    canvas.width = (rect.width || 360) * ratio;
    canvas.height = (rect.height || 144) * ratio;
    ctx.scale(ratio, ratio);

    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = window.__globalSignatureInk || '#1e3a8a';

    function getPos(e) {
        const r = canvas.getBoundingClientRect();
        const clientX = e.touches ? e.touches[0].clientX : e.clientX;
        const clientY = e.touches ? e.touches[0].clientY : e.clientY;
        return { x: clientX - r.left, y: clientY - r.top };
    }

    function startDraw(e) {
        window.__globalSignatureDrawing = true;
        window.__globalSignatureHasDrawn = true;
        const p = getPos(e);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        const ph = document.getElementById('global-canvas-placeholder');
        if (ph) ph.classList.add('hidden');
        if (e.cancelable) e.preventDefault();
    }

    function draw(e) {
        if (!window.__globalSignatureDrawing) return;
        const p = getPos(e);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        if (e.cancelable) e.preventDefault();
    }

    function stopDraw() {
        window.__globalSignatureDrawing = false;
    }

    canvas.onmousedown = startDraw;
    canvas.onmousemove = draw;
    canvas.onmouseup = stopDraw;
    canvas.onmouseleave = stopDraw;

    canvas.ontouchstart = startDraw;
    canvas.ontouchmove = draw;
    canvas.ontouchend = stopDraw;
};

window.clearGlobalSignatureCanvas = function() {
    const canvas = window.__globalSignatureCanvas;
    const ctx = window.__globalSignatureCtx;
    if (canvas && ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const ph = document.getElementById('global-canvas-placeholder');
        if (ph) ph.classList.remove('hidden');
    }
    window.__globalSignatureHasDrawn = false;
};

window.setGlobalSignatureInk = function(color) {
    window.__globalSignatureInk = color;
    if (window.__globalSignatureCtx) {
        window.__globalSignatureCtx.strokeStyle = color;
    }
};

window.handleGlobalSignatureFileSelect = function(input) {
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    const reader = new FileReader();
    reader.onload = function(e) {
        const img = new Image();
        img.onload = function() {
            const canvas = window.__globalSignatureCanvas;
            const ctx = window.__globalSignatureCtx;
            if (!canvas || !ctx) return;

            window.clearGlobalSignatureCanvas();
            const ph = document.getElementById('global-canvas-placeholder');
            if (ph) ph.classList.add('hidden');

            const rect = canvas.getBoundingClientRect();
            const w = rect.width || 360;
            const h = rect.height || 144;
            const scale = Math.min((w - 20) / img.width, (h - 20) / img.height, 1);
            const drawW = img.width * scale;
            const drawH = img.height * scale;
            const drawX = (w - drawW) / 2;
            const drawY = (h - drawH) / 2;

            ctx.drawImage(img, drawX, drawY, drawW, drawH);
            window.__globalSignatureHasDrawn = true;
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
};

window.saveGlobalSignature = async function() {
    const canvas = window.__globalSignatureCanvas;
    if (!canvas || !window.__globalSignatureHasDrawn) {
        return alert("⚠️ Vui lòng ký tay vào khung vẽ hoặc tải ảnh chữ ký từ máy lên trước khi lưu!");
    }

    const btnSave = document.getElementById('global-btn-save-signature');
    if (btnSave) {
        btnSave.disabled = true;
        btnSave.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang lưu...';
    }

    try {
        const base64Data = canvas.toDataURL('image/png');
        const res = await fetch('/api/users/me/signature', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ signature_base64: base64Data })
        });

        const json = await res.json();
        if (json.success && json.signature_url) {
            // Cập nhật localStorage
            try {
                const u = JSON.parse(localStorage.getItem('sungo_user') || '{}');
                u.signature_url = json.signature_url;
                localStorage.setItem('sungo_user', JSON.stringify(u));
            } catch(e) {}

            // Cập nhật giao diện modal
            const sigWrap = document.getElementById('global-current-signature-wrap');
            const sigImg = document.getElementById('global-current-signature-img');
            const sigBadge = document.getElementById('global-tab-signature-badge');

            if (sigWrap) sigWrap.classList.remove('hidden');
            if (sigImg) sigImg.src = json.signature_url;
            if (sigBadge) sigBadge.classList.remove('hidden');

            alert('✅ Đã lưu chữ ký điện tử cá nhân thành công!\nTừ giờ Báo Giá và Phiếu Xuất Kho sẽ tự động chèn chữ ký của bạn.');
        } else {
            alert('❌ Lỗi: ' + (json.error || 'Không thể lưu chữ ký'));
        }
    } catch(e) {
        alert('Lỗi lưu chữ ký: ' + e.message);
    } finally {
        if (btnSave) {
            btnSave.disabled = false;
            btnSave.innerHTML = '<i class="fas fa-save"></i> Lưu Chữ Ký Cá Nhân';
        }
    }
};

window.deleteGlobalSignature = async function() {
    if (!confirm('Bạn có chắc chắn muốn xóa chữ ký điện tử cá nhân đang lưu?')) return;

    try {
        const res = await fetch('/api/users/me/signature', { method: 'DELETE' });
        const json = await res.json();
        if (json.success) {
            try {
                const u = JSON.parse(localStorage.getItem('sungo_user') || '{}');
                delete u.signature_url;
                localStorage.setItem('sungo_user', JSON.stringify(u));
            } catch(e) {}

            const sigWrap = document.getElementById('global-current-signature-wrap');
            const sigBadge = document.getElementById('global-tab-signature-badge');
            if (sigWrap) sigWrap.classList.add('hidden');
            if (sigBadge) sigBadge.classList.add('hidden');

            window.clearGlobalSignatureCanvas();
            alert('Đã xóa chữ ký điện tử cá nhân!');
        } else {
            alert('Lỗi: ' + (json.error || 'Không thể xóa'));
        }
    } catch(e) {
        alert('Lỗi xóa chữ ký: ' + e.message);
    }
};

window.__appInitialized = false;

window.reloadAppMenu = function() {
    const userDataStr = localStorage.getItem('sungo_user');
    if (!userDataStr) return;
    const currentUser = JSON.parse(userDataStr);
    
    const userGroups = getMenuForRole(currentUser.role, currentUser.custom_modules, window.__rolePermissions);
    let menuHtml = '';
    
    userGroups.forEach(group => {
        menuHtml += `<div class="px-5 py-2 mt-3 border-t border-slate-800/80 pt-3 first:border-0 first:mt-0 first:pt-1"><p class="text-[10px] font-black text-slate-500 uppercase tracking-widest">${group.group}</p></div>`;
        group.items.forEach(m => {
            const fbBadge = m.id === 'fb-fanpage'
                ? `<span id="sidebar-badge-fb-fanpage" class="${(window.__fbfpUnreadCount || 0) > 0 ? '' : 'hidden'} ml-auto bg-rose-500 text-white text-[10px] font-black min-w-4 h-4 px-1.5 rounded-full flex items-center justify-center shadow-xs animate-pulse">${(window.__fbfpUnreadCount || 0) > 99 ? '99+' : (window.__fbfpUnreadCount || 0)}</span>`
                : '';
            menuHtml += `<a href="javascript:void(0)" id="menu-btn-${m.id}" onclick="loadModule('${m.id}', '${m.title}'); return false;" class="menu-item flex items-center px-5 py-2.5 text-xs md:text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-amber-400 cursor-pointer transition rounded-xl mx-2 my-0.5"><i class="fas ${m.icon} w-5 text-center"></i><span class="ml-3 truncate flex-1">${m.title}</span>${fbBadge}</a>`;
        });
    });
    
    const sidebarEl = document.getElementById('sidebar-menu');
    if (sidebarEl) sidebarEl.innerHTML = menuHtml;
};

async function initApp() {
    if (window.__appInitialized) return;
    window.__appInitialized = true;

    const userDataStr = localStorage.getItem('sungo_user');
    if (!userDataStr) return window.location.href = '/index.html';
    
    const currentUser = JSON.parse(userDataStr);
    const roleInitials = (currentUser.name || currentUser.username || currentUser.role || 'AD').substring(0, 2).toUpperCase();
    
    // Tải cấu hình phân quyền động từ settings
    try {
        const setRes = await fetch('/api/settings?t=' + Date.now());
        const setJson = await setRes.json();
        if (setJson.success && setJson.data && setJson.data.role_permissions) {
            window.__rolePermissions = setJson.data.role_permissions;
        }
    } catch(e) {
        console.warn("Không tải được role_permissions động, dùng mặc định");
    }

    // Tự động đồng bộ tài khoản và avatar mới nhất từ CSDL máy chủ
    fetch('/api/users/me')
        .then(r => r.json())
        .then(res => {
            if (res.success && res.data) {
                const u = res.data;
                const localStr = localStorage.getItem('sungo_user');
                if (localStr) {
                    const localUser = JSON.parse(localStr);
                    let changed = false;
                    if (localUser.avatar_url !== (u.avatar_url || null)) {
                        localUser.avatar_url = u.avatar_url || null;
                        changed = true;
                    }
                    if (localUser.signature_url !== (u.signature_url || null)) {
                        localUser.signature_url = u.signature_url || null;
                        changed = true;
                    }
                    if (u.full_name && localUser.name !== u.full_name) {
                        localUser.name = u.full_name;
                        changed = true;
                    }
                    if (u.role && localUser.role !== u.role) {
                        localUser.role = u.role;
                        changed = true;
                    }
                    if (changed) {
                        localStorage.setItem('sungo_user', JSON.stringify(localUser));
                        if (typeof window.updateCurrentUserAvatar === 'function') {
                            window.updateCurrentUserAvatar(localUser.avatar_url);
                        }
                        const uName = document.getElementById('user-name');
                        if (uName && localUser.name) uName.innerText = localUser.name;
                        const sName = document.getElementById('sheet-user-name');
                        if (sName && localUser.name) sName.innerText = localUser.name;
                    }
                }
            }
        })
        .catch(err => console.warn('Không thể đồng bộ /api/users/me:', err));

    // Cập nhật tên và role trên Desktop
    const userNameEl = document.getElementById('user-name');
    if (userNameEl) userNameEl.innerText = currentUser.name;
    
    const userRoleEl = document.getElementById('user-role');
    if (userRoleEl) userRoleEl.innerText = currentUser.role;
    
    const avatarBadgeEl = document.getElementById('user-avatar-badge');
    if (avatarBadgeEl) {
        if (currentUser.avatar_url) {
            avatarBadgeEl.innerHTML = `<img src="${currentUser.avatar_url}" class="w-full h-full object-cover rounded-full">`;
        } else {
            avatarBadgeEl.innerText = roleInitials;
        }
    }

    // Cập nhật tên và avatar trên Mobile Header & Mobile Sheet
    const mobileAvatar = document.getElementById('mobile-user-avatar');
    if (mobileAvatar) {
        if (currentUser.avatar_url) {
            mobileAvatar.innerHTML = `<img src="${currentUser.avatar_url}" class="w-full h-full object-cover rounded-full">`;
        } else {
            mobileAvatar.innerText = roleInitials;
        }
    }

    const sheetAvatar = document.getElementById('sheet-user-avatar');
    if (sheetAvatar) {
        if (currentUser.avatar_url) {
            sheetAvatar.innerHTML = `<img src="${currentUser.avatar_url}" class="w-full h-full object-cover rounded-2xl">`;
        } else {
            sheetAvatar.innerText = roleInitials;
        }
    }

    const sheetName = document.getElementById('sheet-user-name');
    if (sheetName) sheetName.innerText = currentUser.name;

    const sheetRole = document.getElementById('sheet-user-role');
    if (sheetRole) sheetRole.innerText = currentUser.role;
    
    const userGroups = getMenuForRole(currentUser.role, currentUser.custom_modules, window.__rolePermissions);
    if (userGroups.length === 0) return logout();
    
    let menuHtml = ''; 
    let firstMenu = null;
    let targetMenu = null;
    const rawHash = window.location.hash ? window.location.hash.replace('#', '') : null;
    const hashModule = rawHash ? rawHash.split('?')[0].split('&')[0] : null;
    
    userGroups.forEach(group => {
        menuHtml += `<div class="px-5 py-2 mt-3 border-t border-slate-800/80 pt-3 first:border-0 first:mt-0 first:pt-1"><p class="text-[10px] font-black text-slate-500 uppercase tracking-widest">${group.group}</p></div>`;
        group.items.forEach(m => {
            if (!firstMenu && m.id !== 'ai-assistant') firstMenu = m;
            if (hashModule && m.id === hashModule) targetMenu = m;
            const fbBadge = m.id === 'fb-fanpage'
                ? `<span id="sidebar-badge-fb-fanpage" class="${(window.__fbfpUnreadCount || 0) > 0 ? '' : 'hidden'} ml-auto bg-rose-500 text-white text-[10px] font-black min-w-4 h-4 px-1.5 rounded-full flex items-center justify-center shadow-xs animate-pulse">${(window.__fbfpUnreadCount || 0) > 99 ? '99+' : (window.__fbfpUnreadCount || 0)}</span>`
                : '';
            menuHtml += `<a href="javascript:void(0)" id="menu-btn-${m.id}" onclick="loadModule('${m.id}', '${m.title}'); return false;" class="menu-item flex items-center px-5 py-2.5 text-xs md:text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-amber-400 cursor-pointer transition rounded-xl mx-2 my-0.5"><i class="fas ${m.icon} w-5 text-center"></i><span class="ml-3 truncate flex-1">${m.title}</span>${fbBadge}</a>`;
        });
    });
    
    const sidebarEl = document.getElementById('sidebar-menu');
    if (sidebarEl) sidebarEl.innerHTML = menuHtml;

    // Nạp nhanh số hội thoại chưa đọc của Facebook Fanpage cho Sidebar Badge
    fetch('/api/fb-fanpage/overview?page_ids=ALL')
        .then(r => r.json())
        .then(d => {
            if (d && d.success && d.stats && typeof window.updateFbFanpageSidebarBadge === 'function') {
                window.updateFbFanpageSidebarBadge(d.stats.unread_conversations || 0);
            }
        })
        .catch(() => {});
    
    // Khởi tạo trạng thái thu gọn/mở rộng thanh Menu Desktop
    if (typeof window.initDesktopSidebar === 'function') {
        window.initDesktopSidebar();
    }
    
    // Vào app: có #module thì mở thẳng phân hệ đó, không có thì hiện màn hình Ứng Dụng (Launchpad)
    if (targetMenu) {
        loadModule(targetMenu.id, targetMenu.title);
    } else if (window.SungoLauncher) {
        history.replaceState(null, '', '#home');
        window.SungoLauncher.show({ noHash: true });
    } else if (firstMenu) {
        loadModule(firstMenu.id, firstMenu.title);
    }
}

const moduleCache = {};

async function loadModule(moduleId, title) {
    if (moduleId === 'ai-assistant') {
        if (typeof window.closeMobileSidebar === 'function') window.closeMobileSidebar();
        if (window.SungoAI) window.SungoAI.toggle(true);
        return;
    }
    if (window.SungoLauncher && window.SungoLauncher.isOpen()) window.SungoLauncher.hide();
    window.__currentModuleId = moduleId;
    document.body.setAttribute('data-module', moduleId);

    // Loại bỏ toàn bộ nút nổi (AI Assistant, Chuông thông báo) ở tất cả các hạng mục để không che khuất thành phần khác (đã có ở Launcher & Header)
    const aiFabEl = document.getElementById('sungo-ai-fab');
    const notifFabEl = document.getElementById('btn-notif-mobile');
    if (aiFabEl) {
        aiFabEl.classList.add('hidden');
        aiFabEl.style.display = 'none';
    }
    if (notifFabEl) {
        notifFabEl.classList.add('hidden');
        notifFabEl.style.display = 'none';
    }

    if (!window.location.hash || !window.location.hash.replace('#', '').startsWith(moduleId)) {
        window.location.hash = moduleId;
    }
    
    // Cập nhật tiêu đề trang trên Desktop và Mobile Header
    const pageTitleEl = document.getElementById('page-title');
    if (pageTitleEl) pageTitleEl.innerText = title;

    const mobilePageTitleEl = document.getElementById('mobile-page-title');
    if (mobilePageTitleEl) mobilePageTitleEl.innerText = title;
    
    // Đóng mobile sidebar drawer nếu đang mở
    window.closeMobileSidebar();
    
    // Cập nhật active class cho Sidebar Menu
    document.querySelectorAll('.menu-item').forEach(el => { 
        el.classList.remove('text-amber-400', 'bg-slate-800', 'font-bold', 'shadow-xs'); 
        el.classList.add('text-slate-400'); 
    });
    
    const activeBtn = document.getElementById(`menu-btn-${moduleId}`);
    if (activeBtn) { 
        activeBtn.classList.remove('text-slate-400'); 
        activeBtn.classList.add('text-amber-400', 'bg-slate-800', 'font-bold', 'shadow-xs'); 
    }
    
    // Cập nhật active class cho Mobile Bottom Tab Bar
    const userDataStr = localStorage.getItem('sungo_user');
    const currentUser = userDataStr ? JSON.parse(userDataStr) : null;
    if (currentUser) {
        window.renderMobileBottomNav(currentUser.role, moduleId);
    }
    
    const contentDiv = document.getElementById('main-content');
    if (!contentDiv) return;
    
    // Cuộn mượt lên đầu trang
    contentDiv.scrollTo({ top: 0, behavior: 'smooth' });

    // Dừng polling của Workplace nếu chuyển sang module khác
    if (window.modWorkplace && typeof window.modWorkplace.stopPolling === 'function' && moduleId !== 'workplace') {
        window.modWorkplace.stopPolling();
    }
    
    // KIỂM TRA QUYỀN TRUY CẬP (RBAC FIREWALL)
    if (currentUser && !isModuleAllowed(moduleId, currentUser)) {
        const allowedGroups = getMenuForRole(currentUser.role, currentUser.custom_modules, window.__rolePermissions);
        const firstAllowed = (allowedGroups[0] && allowedGroups[0].items[0]) ? allowedGroups[0].items[0] : null;

        contentDiv.innerHTML = `
            <div class="max-w-xl mx-auto my-12 bg-white rounded-3xl p-8 border border-red-200 shadow-xl text-center space-y-4">
                <div class="w-16 h-16 rounded-2xl bg-red-50 text-red-500 border border-red-100 flex items-center justify-center mx-auto text-2xl shadow-inner">
                    <i class="fas fa-lock"></i>
                </div>
                <div>
                    <h3 class="text-xl font-black text-slate-800">Không Có Quyền Truy Cập</h3>
                    <p class="text-xs text-slate-500 mt-1">Phân hệ: <span class="font-bold text-red-600">${title || moduleId}</span></p>
                </div>
                <div class="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-slate-700 text-left space-y-1">
                    <p class="font-bold text-amber-800 flex items-center gap-1.5"><i class="fas fa-info-circle"></i> Thông tin tài khoản:</p>
                    <p>• Họ tên: <b>${currentUser.name || 'N/A'}</b> (Mã NV: <b>${currentUser.empId || 'N/A'}</b>)</p>
                    <p>• Vai trò: <b>${currentUser.role}</b></p>
                    <p class="text-slate-500 text-[11px] pt-1">Vai trò hoặc tài khoản này chưa được cấu hình quyền xem phân hệ <b>${moduleId}</b>. Vui lòng liên hệ Quản trị viên để được phân quyền.</p>
                </div>
                ${firstAllowed ? `
                <button onclick="loadModule('${firstAllowed.id}', '${firstAllowed.title}')" class="bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold px-6 py-3 rounded-xl text-xs transition uppercase tracking-wider shadow-md">
                    <i class="fas fa-arrow-left mr-1.5"></i> Về Phân Hệ Cho Phép (${firstAllowed.title})
                </button>
                ` : ''}
            </div>
        `;
        return;
    }

    try {
        // Dọn dẹp các modal đã được đưa ra document.body từ module trước
        document.querySelectorAll('.teleported-module-modal').forEach(el => el.remove());
        document.getElementById('mobile-bottom-nav')?.classList.remove('hidden');

        let targetFile = moduleId;
        if (targetFile === 'bidding-marketplace') targetFile = 'marketplace';
        if (targetFile === 'accounting-expenses') targetFile = 'expense-book';
        const res = await fetch(`/modules/${targetFile}.html?v=` + Date.now());
        if (!res.ok) throw new Error("Chưa có file");
        const html = await res.text();
        contentDiv.innerHTML = html;
        
        const scripts = contentDiv.querySelectorAll('script');
        scripts.forEach(oldScript => {
            const newScript = document.createElement('script');
            Array.from(oldScript.attributes).forEach(attr => newScript.setAttribute(attr.name, attr.value));
            
            if (oldScript.src) {
                newScript.src = oldScript.src;
            } else {
                newScript.appendChild(document.createTextNode(oldScript.innerHTML));
            }
            oldScript.parentNode.replaceChild(newScript, oldScript);
        });
        
    } catch (err) { 
        contentDiv.innerHTML = `<div class="flex flex-col items-center justify-center h-64 text-slate-400"><i class="fas fa-solar-panel text-4xl mb-3 text-amber-500"></i><p class="font-bold text-sm">Phân hệ đang được hoàn thiện.</p><p class="text-xs text-slate-400 mt-1">Vui lòng quay lại sau.</p></div>`; 
    }
}
window.loadModule = loadModule;

// ====================================================================
// TIỆN ÍCH TOAST & SAO CHÉP CLIPBOARD TOÀN HỆ THỐNG
// ====================================================================
window.showToast = function(msg, type = 'success') {
    let container = document.getElementById('global-toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'global-toast-container';
        container.className = 'fixed bottom-5 right-5 z-[99999] flex flex-col gap-2 pointer-events-none max-w-sm w-auto';
        document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    const isSuccess = type === 'success';
    toast.className = `pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-2xl shadow-2xl text-xs sm:text-sm font-bold border transition-all duration-300 transform translate-y-4 opacity-0 ${
        isSuccess 
            ? 'bg-slate-900/95 text-white border-slate-700 shadow-slate-900/50 backdrop-blur-md' 
            : 'bg-rose-900/95 text-rose-100 border-rose-700 shadow-rose-900/50 backdrop-blur-md'
    }`;

    const icon = isSuccess ? '<i class="fas fa-check-circle text-emerald-400 text-base shrink-0"></i>' : '<i class="fas fa-exclamation-circle text-rose-400 text-base shrink-0"></i>';
    toast.innerHTML = `${icon} <span class="truncate">${msg}</span>`;
    container.appendChild(toast);

    requestAnimationFrame(() => {
        toast.classList.remove('translate-y-4', 'opacity-0');
    });

    setTimeout(() => {
        toast.classList.add('translate-y-4', 'opacity-0');
        setTimeout(() => toast.remove(), 300);
    }, 2500);
};

window.copyToClipboard = async function(text, label = 'nội dung') {
    if (text === undefined || text === null) return;
    const cleanText = String(text).trim();
    if (!cleanText) return;

    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(cleanText);
        } else {
            const textArea = document.createElement('textarea');
            textArea.value = cleanText;
            textArea.style.position = 'fixed';
            textArea.style.left = '-999999px';
            textArea.style.top = '-999999px';
            document.body.appendChild(textArea);
            textArea.focus();
            textArea.select();
            document.execCommand('copy');
            textArea.remove();
        }
        window.showToast(`📋 Đã sao chép ${label}: "${cleanText}"`, 'success');
    } catch(err) {
        console.error('Lỗi sao chép:', err);
        window.prompt('Nhấn Ctrl+C / Cmd+C để sao chép:', cleanText);
    }
};

window.openZaloChatForCustomer = async function(phone, name) {
    if (!phone) {
        alert('Khách hàng này chưa có số điện thoại!');
        return;
    }
    try {
        const res = await fetch('/api/zalo-crm/lookup-by-phone?phone=' + encodeURIComponent(phone));
        const json = await res.json();
        if (json.success && json.data && json.data.customer_id) {
            window.__zcrm_open_customer_id = json.data.customer_id;
        }
    } catch(e) {}
    loadModule('zalo-crm', 'Zalo Bán Hàng & CSKH');
};

window.addEventListener('hashchange', () => {
    const raw = window.location.hash ? window.location.hash.replace('#', '') : '';
    const modId = raw.split('?')[0].split('&')[0];
    if (!modId) return;
    if (modId === 'home') {
        if (window.SungoLauncher) window.SungoLauncher.show({ noHash: true });
        return;
    }
    if (window.SungoLauncher && window.SungoLauncher.isOpen()) window.SungoLauncher.hide();
    let found = null;
    for (const g of ALL_SYSTEM_GROUPS) {
        const it = g.items.find(x => x.id === modId);
        if (it) { found = it; break; }
    }
    if (found && window.__currentModuleId !== modId) {
        loadModule(found.id, found.title);
    }
});

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}