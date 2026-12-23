const express = require('express');
const router = express.Router();

function getCustomModules(req) {
    if (!req.user || !req.user.custom_modules) return [];
    if (Array.isArray(req.user.custom_modules)) return req.user.custom_modules.map(m => String(m).trim());
    if (typeof req.user.custom_modules === 'string') {
        try {
            const parsed = JSON.parse(req.user.custom_modules);
            if (Array.isArray(parsed)) return parsed.map(m => String(m).trim());
        } catch (e) {}
    }
    return [];
}

function isAuthorizedAdmin(req) {
    if (req.user && req.user.role) {
        const userRole = String(req.user.role).toUpperCase().trim();
        const adminRoles = ["ADMIN", "SUPER_ADMIN", "GIAM_DOC", "TONG_GIAM_DOC", "DIRECTOR", "KE_TOAN", "KE_TOAN_TRUONG"];
        if (adminRoles.includes(userRole)) return true;
        const customMods = getCustomModules(req);
        if (customMods.some(m => ["*", "*:EDIT", "all", "settings", "settings:EDIT"].includes(m))) {
            return true;
        }
    }
    return false;
}

function canManageWarehouses(req) {
    if (isAuthorizedAdmin(req)) return true;
    if (req.user && req.user.role) {
        const userRole = String(req.user.role).toUpperCase().trim();
        if (["THU_MUA", "QUAN_LY_KHO", "SALE_ADMIN"].includes(userRole)) return true;
        const customMods = getCustomModules(req);
        if (customMods.some(m => [
            "procurement-inventory", "procurement-inventory:EDIT",
            "inventory-dash:EDIT", "admin-products:EDIT"
        ].includes(m))) {
            return true;
        }
    }
    return false;
}

function sanitizeWarehousesList(rawList) {
    let arr = rawList;
    if (typeof arr === 'string') {
        try { arr = JSON.parse(arr); } catch (e) { arr = []; }
    }
    if (!Array.isArray(arr)) return [];
    const seenIds = new Set();
    const cleaned = [];
    arr.forEach((w, idx) => {
        if (!w || typeof w !== 'object') return;
        let code = String(w.code || '').trim().toUpperCase();
        let name = String(w.name || '').trim();
        if (!code && !name) return;
        if (!name) name = code;
        if (!code) {
            code = name
                .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
                .replace(/đ/gi, 'd')
                .replace(/[^a-zA-Z0-9\s]/g, ' ')
                .trim()
                .split(/\s+/)
                .map(part => part[0] || '')
                .join('')
                .toUpperCase() || `KHO_${idx + 1}`;
        }
        let id = String(w.id || '').trim();
        if (!id || seenIds.has(id)) {
            id = `W_${Date.now()}_${idx}`;
        }
        seenIds.add(id);
        cleaned.push({
            id,
            code,
            name,
            address: String(w.address || '').trim(),
            manager: String(w.manager || '').trim()
        });
    });
    return cleaned;
}
const pool = require('../config/database');

const fs = require('fs');
const path = require('path');

const settingsFile = path.join(__dirname, '../data/settings.json');

const DEFAULT_ROLE_PERMISSIONS = {
    'ADMIN': { '*': 'EDIT' },
    'SUPER_ADMIN': { '*': 'EDIT' },
    'GIAM_DOC': { '*': 'EDIT' },
    'SALE_ADMIN': {
        'admin-products': 'EDIT',
        'cost-price': 'EDIT',
        'sale-crm': 'EDIT',
        'sale-orders': 'EDIT',
        'order-history': 'EDIT',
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
        'project-contractors': 'EDIT',
        'warranty-hub': 'EDIT'
    },
    'SALE': {
        'admin-products': 'VIEW', // Nhân viên kinh doanh: Chỉ Xem sản phẩm (không sửa/xóa được)
        'cost-price': 'NONE',     // Mặc định không xem giá vốn, trừ khi được Admin phân quyền riêng
        'sale-crm': 'EDIT',
        'sale-orders': 'EDIT',
        'order-history': 'EDIT',
        'return-orders': 'EDIT',
        'sales-commissions': 'VIEW',
        'sale-boq': 'EDIT',
        'sale-boq-hybrid': 'EDIT',
        'sale-boq-ongrid': 'EDIT',
        'sale-boq-offgrid': 'EDIT',
        'sale-boq-pump': 'EDIT',
        'boq-list': 'EDIT',
        'marketplace': 'EDIT'
    },
    'THU_MUA': {
        'admin-products': 'EDIT',
        'cost-price': 'EDIT',
        'suppliers': 'EDIT',
        'import-orders': 'EDIT',
        'purchases': 'EDIT',
        'procurement-inventory': 'EDIT',
        'marketplace': 'EDIT',
        'warranty-hub': 'VIEW'
    },
    'NHAN_VIEN_KHO': {
        'admin-products': 'VIEW',
        'cost-price': 'VIEW',
        'inventory-dash': 'EDIT',
        'warehouse-in': 'EDIT',
        'warehouse-out': 'EDIT',
        'return-orders': 'EDIT',
        'warranty-hub': 'EDIT'
    },
    'KE_TOAN': {
        'admin-products': 'VIEW',
        'cost-price': 'EDIT',
        'accounting-vault': 'EDIT',
        'accounting-cashbook': 'EDIT',
        'accounting-cash': 'EDIT',
        'accounting-payments': 'EDIT',
        'contract-billing': 'EDIT',
        'accounting-vat': 'EDIT',
        'accounting-input-vat': 'EDIT',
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
        'warranty-hub': 'EDIT',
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

const DEFAULT_QUOTE_TEMPLATES = {
    hybrid: {
        title: "BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI HYBRID ATS BACKUP",
        tech_solution: "HYBRID ATS BACKUP",
        tech_desc: "Tự động chuyển nguồn 10ms",
        primary_color: "#f59e0b",
        notes: "1. Bảo hành tấm pin mặt trời 12 năm vật lý, 30 năm hiệu suất trên 80%.\n2. Bảo hành biến tần Inverter Hybrid Cergy 05 năm chính hãng (1 đổi 1 trong 12 tháng đầu).\n3. Bảo hành Pin lưu trữ Lithium Apess 05 năm (6.000 chu kỳ nạp xả).\n4. Bảo hành toàn bộ hệ thống tủ điện ATS & cơ điện 02 năm trọn gói.",
        left_sign: "ĐẠI DIỆN KHÁCH HÀNG",
        right_sign: "ĐẠI DIỆN SUNGO SOLAR"
    },
    ongrid: {
        title: "BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI HÒA LƯỚI BÁM TẢI (ZERO-EXPORT)",
        tech_solution: "HÒA LƯỚI BÁM TẢI (ZERO-EXPORT)",
        tech_desc: "Chống phát ngược lưới 100%",
        primary_color: "#ea580c",
        notes: "1. Bảo hành tấm pin mặt trời 12 năm vật lý, 30 năm hiệu suất trên 80%.\n2. Bảo hành biến tần Inverter On-Grid 05 năm chính hãng.\n3. Bảo hành đồng hồ đo Smart Meter bám tải 02 năm.\n4. Bảo hành hệ thống kết cấu nhôm và an toàn điện 02 năm.",
        left_sign: "ĐẠI DIỆN KHÁCH HÀNG",
        right_sign: "ĐẠI DIỆN SUNGO SOLAR"
    },
    offgrid: {
        title: "BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI ĐỘC LẬP (OFF-GRID)",
        tech_solution: "ĐỘC LẬP CHUYÊN DỤNG (OFF-GRID)",
        tech_desc: "Tự chủ 100% nguồn điện 24/7",
        primary_color: "#059669",
        notes: "1. Bảo hành tấm pin mặt trời 12 năm vật lý, 30 năm hiệu suất trên 80%.\n2. Bảo hành biến tần Inverter Off-Grid 03 - 05 năm chính hãng.\n3. Bảo hành Pin lưu trữ Lithium 05 năm (BMS bảo vệ quá tải/quá nhiệt).\n4. Bảo hành hệ thống vận hành 02 năm trọn gói.",
        left_sign: "ĐẠI DIỆN KHÁCH HÀNG",
        right_sign: "ĐẠI DIỆN SUNGO SOLAR"
    },
    pump: {
        title: "BẢNG BÁO GIÁ HỆ THỐNG BƠM NƯỚC NĂNG LƯỢNG MẶT TRỜI (SOLAR PUMP)",
        tech_solution: "BƠM NĂNG LƯỢNG MẶT TRỜI (SOLAR PUMP)",
        tech_desc: "Tự động bơm theo cường độ nắng",
        primary_color: "#0284c7",
        notes: "1. Bảo hành tấm pin năng lượng mặt trời 12 năm vật lý, 30 năm hiệu suất.\n2. Bảo hành biến tần bơm Solar Pump Inverter 02 - 03 năm chính hãng.\n3. Bảo hành cảm biến mực nước, phao điện chống cạn và chống sét 02 năm.\n4. Miễn phí hướng dẫn vận hành & hỗ trợ kỹ thuật trọn đời.",
        left_sign: "ĐẠI DIỆN KHÁCH HÀNG",
        right_sign: "ĐẠI DIỆN SUNGO SOLAR"
    }
};

// Khởi tạo bảng Cài đặt hệ thống
const initTable = async () => {
    try {
        const dataDir = path.join(__dirname, '../data');
        if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

        if (pool && typeof pool.query === 'function') {
            await pool.query(`
                CREATE TABLE IF NOT EXISTS system_settings (
                    setting_key VARCHAR(100) PRIMARY KEY,
                    setting_value TEXT
                );
                CREATE UNIQUE INDEX IF NOT EXISTS uq_system_settings_setting_key ON system_settings (setting_key);
            `);
            
            const defaults = [
                ['store_name', 'CÔNG TY TNHH NĂNG LƯỢNG MẶT TRỜI SUNGO'],
                ['store_phone', '0937.039.889'],
                ['company_hotline', '0937.039.889'],
                ['company_email', 'contact@sungo.vn'],
                ['company_website', 'www.sungo.vn'],
                ['store_address', '419/13 Song Hành Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM'],
                ['store_tax', '0315614349'],
                ['store_logo', 'https://sungo.vn/wp-content/uploads/2023/11/logo-sungo.png'],
                ['quote_title', 'HÓA ĐƠN BÁN HÀNG KIÊM PHIẾU BẢO HÀNH'],
                ['quote_primary_color', '#f59e0b'],
                ['quote_bank_title', 'Thanh toán tiền mặt hoặc chuyển khoản:'],
                ['quote_bank_name', 'Techcombank'],
                ['quote_bank_code', 'TCB'],
                ['quote_bank_account_number', '19134128005010'],
                ['quote_bank_account_holder', 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO'],
                ['quote_show_qr', 'true'],
                ['quote_notes', 'Cảm ơn Quý khách đã tin tưởng và sử dụng sản phẩm & giải pháp của SUNGO SOLAR!'],
                ['quote_left_sign_title', 'KHÁCH HÀNG'],
                ['quote_right_sign_title', 'NGƯỜI BÁN'],
                ['quote_store_name', 'CÔNG TY TNHH NĂNG LƯỢNG MẶT TRỜI SUNGO'],
                ['quote_store_tax', '0315614349'],
                ['quote_store_phone', '0937.039.889'],
                ['quote_store_address', '419/13 Song Hành Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM'],
                ['quote_store_logo', 'https://sungo.vn/wp-content/uploads/2023/11/logo-sungo.png'],
                ['delivery_notes', 'Hàng hóa đã xuất kho vui lòng kiểm tra kỹ. Không nhận đổi trả nếu không phải lỗi từ Nhà sản xuất.'],
                ['quote_templates', JSON.stringify(DEFAULT_QUOTE_TEMPLATES)],
                ['role_permissions', JSON.stringify(DEFAULT_ROLE_PERMISSIONS)],
                ['supplier_statement_config', JSON.stringify({
                    company_name: 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
                    tax_code: '0315614349',
                    address: '419/13 Song hành xa lộ Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM',
                    phone: '0855.959.656',
                    email: 'contact@sungo.vn',
                    brand_name: 'SUNGO ERP',
                    logo_url: 'https://w.ladicdn.com/59c7c20ca47ab2ec0ae66b42/logo-slogan-sungo-20240730095349-sow7b.png',
                    show_logo: true,
                    sign_title_a: 'ĐẠI DIỆN CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
                    sign_sub_a: '(Người lập bảng & Kế toán trưởng)',
                    sign_dept_a: 'Bộ Phận Kế Toán Tài Chính',
                    sign_title_b: 'ĐẠI DIỆN NHÀ CUNG CẤP',
                    sign_sub_b: '(Ký, ghi rõ họ tên và đóng dấu)',
                    footer_note: '* Bảng đối chiếu công nợ này là cơ sở để hai bên đối chiếu và xác nhận số liệu thanh toán tiền hàng.'
                })]
            ];

            for (const [k, v] of defaults) {
                await pool.query(
                    'INSERT INTO system_settings (setting_key, setting_value) VALUES ($1, $2) ON CONFLICT (setting_key) DO NOTHING',
                    [k, v]
                );
            }
        }
    } catch(e) { console.error("Lỗi tạo bảng system_settings:", e.message); }
};
initTable();

// ========================================================
// BỘ NHỚ ĐỆM RAM SERVER CHO CẤU HÌNH HỆ THỐNG (TÁCH THEO TỪNG CÔNG TY / SHOP)
// ========================================================
const settingsCacheByCompany = new Map(); // companyCode -> { data, ts }
const SETTINGS_CACHE_TTL_MS = 120 * 1000; // 120 giây (2 phút)

function getSettingsCacheKey() {
    const ctx = pool && typeof pool.getCompanyContext === 'function' ? pool.getCompanyContext() : null;
    return (ctx && ctx.code) ? String(ctx.code).toUpperCase() : 'HQ';
}

function invalidateSettingsCache(companyCode) {
    if (companyCode === '*') {
        settingsCacheByCompany.clear();
    } else if (companyCode) {
        settingsCacheByCompany.delete(String(companyCode).toUpperCase());
    } else {
        settingsCacheByCompany.delete(getSettingsCacheKey());
    }
}

// Lấy danh sách cấu hình
router.get('/', async (req, res) => {
    const now = Date.now();
    const cacheKey = getSettingsCacheKey();
    const cached = settingsCacheByCompany.get(cacheKey);
    if (cached && (now - cached.ts < SETTINGS_CACHE_TTL_MS)) {
        return res.json({ success: true, data: cached.data });
    }

    let data = {};
    try {
        if (pool && typeof pool.query === 'function') {
            const { rows } = await pool.query('SELECT * FROM system_settings');
            rows.forEach(r => { 
                try {
                    data[r.setting_key] = JSON.parse(r.setting_value);
                } catch (err) {
                    data[r.setting_key] = r.setting_value; 
                }
            });
        }
    } catch(e) {
        console.warn("DB settings fallback:", e.message);
    }
    
    // Hợp nhất danh sách Kho chung từ HQ để mọi Công ty Con bán chéo kho & dùng Bảng giá thông minh theo từng kho
    if (cacheKey !== 'HQ' && pool && pool.hq) {
        try {
            const hqShared = await pool.hq.query(
                "SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('warehouses', 'role_permissions')"
            );
            for (const row of hqShared.rows || []) {
                let parsedVal = row.setting_value;
                try { parsedVal = JSON.parse(row.setting_value); } catch (_) {}
                if (row.setting_key === 'warehouses' && Array.isArray(parsedVal) && parsedVal.length > 0) {
                    data.warehouses = parsedVal;
                }
                if (row.setting_key === 'role_permissions' && !data.role_permissions && parsedVal && typeof parsedVal === 'object') {
                    data.role_permissions = parsedVal;
                }
            }
        } catch (_) {}
    }

    // Gắn sẵn kho mặc định của đúng Shop/Công ty đang chọn (HQ=Biên Hoà, GIALAI=Gia Lai, BMT=Buôn Mê Thuột...)
    if (req.company && req.company.default_warehouse_id) {
        data.default_warehouse_id = req.company.default_warehouse_id;
    } else if (!data.default_warehouse_id && Array.isArray(data.warehouses) && data.warehouses[0]) {
        data.default_warehouse_id = data.warehouses[0].id;
    }

    // Đảm bảo luôn có role_permissions đầy đủ
    let mergedPerms = { ...DEFAULT_ROLE_PERMISSIONS };
    if (data.role_permissions && typeof data.role_permissions === 'object') {
        for (const [r, perms] of Object.entries(data.role_permissions)) {
            mergedPerms[r] = perms;
        }
    }
    const contractorRoles = ['NHA_THAU_THI_CONG', 'THAU_THI_CONG', 'NHA_THAU_GIAM_SAT', 'GIAM_SAT', 'NHA_CUNG_CAP', 'SUPPLIER'];
    for (const cr of contractorRoles) {
        if (!mergedPerms[cr]) {
            mergedPerms[cr] = {
                'marketplace': 'EDIT',
                'bidding-marketplace': 'EDIT',
                'contractor-portal': 'EDIT',
                'contractor-my-profile': 'EDIT'
            };
        } else if (Array.isArray(mergedPerms[cr])) {
            if (!mergedPerms[cr].includes('marketplace')) mergedPerms[cr].push('marketplace');
            if (!mergedPerms[cr].includes('bidding-marketplace')) mergedPerms[cr].push('bidding-marketplace');
        } else if (typeof mergedPerms[cr] === 'object') {
            mergedPerms[cr]['marketplace'] = 'EDIT';
            mergedPerms[cr]['bidding-marketplace'] = 'EDIT';
            mergedPerms[cr]['contractor-portal'] = 'EDIT';
            mergedPerms[cr]['contractor-my-profile'] = 'EDIT';
        }
    }

    // Đảm bảo các vai trò Kinh doanh, Kế toán, HR luôn có quyền truy cập Hoa Hồng
    const commissionRoles = ['SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN', 'KE_TOAN', 'HR'];
    for (const sr of commissionRoles) {
        const canEdit = ['ADMIN', 'SUPER_ADMIN', 'KE_TOAN', 'TRUONG_PHONG_KD', 'SALE_ADMIN', 'SALE_LEAD'].includes(sr);
        const level = canEdit ? 'EDIT' : 'VIEW';
        if (!mergedPerms[sr]) {
            mergedPerms[sr] = { 'sales-commissions': level };
        } else if (Array.isArray(mergedPerms[sr])) {
            if (!mergedPerms[sr].includes('sales-commissions')) mergedPerms[sr].push('sales-commissions');
        } else if (typeof mergedPerms[sr] === 'object') {
            if (!mergedPerms[sr]['sales-commissions'] || mergedPerms[sr]['sales-commissions'] === 'NONE') {
                mergedPerms[sr]['sales-commissions'] = level;
            }
        }
    }

    // Đảm bảo toàn bộ nhân viên nội bộ luôn có quyền tra cứu Bảng Giá Theo Cấp & Xuất PDF AI (#price-list)
    const priceListRoles = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN', 'KE_TOAN', 'KE_TOAN_TRUONG', 'THU_MUA', 'NHAN_VIEN_KHO', 'WAREHOUSE', 'KY_THUAT', 'TECH', 'BAO_HANH'];
    for (const pr of priceListRoles) {
        if (!mergedPerms[pr]) {
            mergedPerms[pr] = { 'price-list': 'EDIT' };
        } else if (Array.isArray(mergedPerms[pr])) {
            if (!mergedPerms[pr].includes('*') && !mergedPerms[pr].includes('price-list')) {
                mergedPerms[pr].push('price-list');
            }
        } else if (typeof mergedPerms[pr] === 'object') {
            if (mergedPerms[pr]['*'] === undefined && mergedPerms[pr]['price-list'] === undefined) {
                mergedPerms[pr]['price-list'] = 'EDIT';
            }
        }
    }
    // Đảm bảo nhân viên bán hàng, chi nhánh, kho & quản trị có quyền mở module Lên Đơn Chi Nhánh & Quét QR (#branch-pos)
    const branchPosRoles = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN', 'KE_TOAN', 'KE_TOAN_TRUONG', 'NHAN_VIEN_KHO', 'WAREHOUSE'];
    for (const br of branchPosRoles) {
        if (!mergedPerms[br]) {
            mergedPerms[br] = { 'branch-pos': 'EDIT' };
        } else if (Array.isArray(mergedPerms[br])) {
            if (!mergedPerms[br].includes('*') && !mergedPerms[br].includes('branch-pos')) {
                mergedPerms[br].push('branch-pos');
            }
        } else if (typeof mergedPerms[br] === 'object') {
            if (mergedPerms[br]['*'] === undefined && mergedPerms[br]['branch-pos'] === undefined) {
                mergedPerms[br]['branch-pos'] = 'EDIT';
            }
        }
    }
    // Đảm bảo các vai trò Kế toán & Quản trị (hoặc vai trò đã có quyền accounting-vat) luôn có quyền Quản Lý Hóa Đơn Đầu Vào (#accounting-input-vat)
    const inputVatRoles = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'KE_TOAN', 'KE_TOAN_TRUONG'];
    for (const rKey of Object.keys(mergedPerms)) {
        const permObj = mergedPerms[rKey];
        const isDefaultRole = inputVatRoles.includes(rKey);
        if (Array.isArray(permObj)) {
            if (!permObj.includes('*') && !permObj.includes('accounting-input-vat') && (isDefaultRole || permObj.includes('accounting-vat'))) {
                permObj.push('accounting-input-vat');
            }
        } else if (permObj && typeof permObj === 'object') {
            if (permObj['*'] === undefined && permObj['accounting-input-vat'] === undefined) {
                if (permObj['accounting-vat'] && permObj['accounting-vat'] !== 'NONE') {
                    permObj['accounting-input-vat'] = permObj['accounting-vat'];
                } else if (isDefaultRole) {
                    permObj['accounting-input-vat'] = 'EDIT';
                }
            }
        }
    }
    data.role_permissions = mergedPerms;

    // Đảm bảo luôn có quote_templates đầy đủ cho 4 hệ thống (không mutate DEFAULT_QUOTE_TEMPLATES)
    const rawTemplates = (data.quote_templates && typeof data.quote_templates === 'object') ? data.quote_templates : {};
    const mergedTemplates = {};
    for (const sysKey of ['hybrid', 'ongrid', 'offgrid', 'pump']) {
        mergedTemplates[sysKey] = {
            ...(DEFAULT_QUOTE_TEMPLATES[sysKey] || {}),
            ...(rawTemplates[sysKey] && typeof rawTemplates[sysKey] === 'object' ? rawTemplates[sysKey] : {})
        };
    }

    // Chuẩn hóa thông tin mặc định theo đúng Chi nhánh / Công ty con đang chọn (tránh lộ mặc định SUNGO Hội sở)
    const comp = req.company || null;
    if (comp) {
        data._company = {
            code: comp.code || cacheKey,
            name: comp.name || '',
            short_name: comp.short_name || '',
            tax_code: comp.tax_code || '',
            phone: comp.phone || '',
            address: comp.address || '',
            logo_url: comp.logo_url || '',
            domain: comp.domain || '',
            is_hq: Boolean(comp.is_hq || cacheKey === 'HQ')
        };
    }

    if (cacheKey !== 'HQ') {
        const compName = String(data.store_name || data.company_name || (comp && comp.name) || '').trim();
        const compShort = String(data.store_short_name || (comp && comp.short_name) || compName || cacheKey).trim();
        const isSungoNamed = compShort.toUpperCase().includes('SUNGO') || compName.toUpperCase().includes('SUNGO');

        if (!data.store_name && compName) data.store_name = compName;
        if (!data.company_name && compName) data.company_name = compName;
        if (!data.store_short_name && compShort) data.store_short_name = compShort;
        if (!data.store_tax && comp && comp.tax_code) data.store_tax = comp.tax_code;
        if (!data.tax_code && comp && comp.tax_code) data.tax_code = comp.tax_code;
        if (!data.store_phone && comp && comp.phone) data.store_phone = comp.phone;
        if (!data.company_hotline && (data.store_phone || (comp && comp.phone))) data.company_hotline = data.store_phone || comp.phone;
        if (!data.store_address && comp && comp.address) data.store_address = comp.address;
        if (!data.company_address && (data.store_address || (comp && comp.address))) data.company_address = data.store_address || comp.address;

        if (!isSungoNamed) {
            if (String(data.company_website || '').trim().toLowerCase() === 'www.sungo.vn') {
                data.company_website = '';
            }
            if (String(data.store_logo || '').includes('logo-sungo.png')) {
                data.store_logo = (comp && comp.logo_url) ? comp.logo_url : '';
            }
            if (String(data.quote_store_logo || '').includes('logo-sungo.png')) {
                data.quote_store_logo = data.store_logo || '';
            }
        }

        const branchDefaultSign = `ĐẠI DIỆN ${compShort.toUpperCase()}`;
        for (const sysKey of ['hybrid', 'ongrid', 'offgrid', 'pump']) {
            const rs = String(mergedTemplates[sysKey].right_sign || '').trim();
            if (!rs || rs.toUpperCase() === 'ĐẠI DIỆN SUNGO SOLAR') {
                mergedTemplates[sysKey].right_sign = branchDefaultSign;
            }
        }
    }
    data.quote_templates = mergedTemplates;

    settingsCacheByCompany.set(cacheKey, { data, ts: now });

    return res.json({ success: true, data });
});

// Lưu riêng danh sách Kho hàng (Chỉ Admin Hội sở mới được thêm/sửa/xóa danh sách kho hệ thống)
router.put('/warehouses', async (req, res) => {
    if (!Boolean(req.user && req.user.is_holding_admin)) {
        return res.status(403).json({
            success: false,
            error: "⛔ TỪ CHỐI TRUY CẬP: Chỉ Admin Hội sở mới có quyền thêm/sửa/xóa danh sách kho hệ thống!"
        });
    }
    try {
        const rawWarehouses = req.body && req.body.warehouses !== undefined ? req.body.warehouses : req.body;
        if (!Array.isArray(rawWarehouses)) {
            return res.status(400).json({ success: false, error: "Dữ liệu danh sách kho không hợp lệ!" });
        }
        const cleanWarehouses = sanitizeWarehousesList(rawWarehouses);

        // Kiểm tra trùng mã kho
        const seenCodes = new Set();
        for (const w of cleanWarehouses) {
            if (seenCodes.has(w.code)) {
                return res.status(400).json({
                    success: false,
                    error: `Mã kho "${w.code}" bị trùng lặp! Vui lòng đặt mã kho khác nhau.`
                });
            }
            seenCodes.add(w.code);
        }

        const hqDb = pool && pool.hq ? pool.hq : pool;
        if (hqDb && typeof hqDb.query === 'function') {
            await hqDb.query(
                'INSERT INTO system_settings (setting_key, setting_value) VALUES ($1, $2) ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value',
                ['warehouses', JSON.stringify(cleanWarehouses)]
            );
        }

        invalidateSettingsCache('*');

        // Đồng bộ lưu ra file JSON fallback
        try {
            const dataDir = path.join(__dirname, '../data');
            if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
            let current = {};
            if (fs.existsSync(settingsFile)) {
                try { current = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch(e) {}
            }
            current.warehouses = cleanWarehouses;
            fs.writeFileSync(settingsFile, JSON.stringify(current, null, 2), 'utf8');
        } catch (fe) {
            console.warn("Lỗi ghi file settings.json fallback (warehouses):", fe.message);
        }

        return res.json({
            success: true,
            warehouses: cleanWarehouses,
            message: "Đã cập nhật danh sách kho vào hệ thống!"
        });
    } catch (e) {
        console.error("Lỗi API lưu danh sách kho:", e);
        return res.status(500).json({ success: false, error: e.message });
    }
});

// Lưu cấu hình
router.put('/', async (req, res) => {
    if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ success: false, error: "⛔ TỪ CHỐI TRUY CẬP: Chỉ tài khoản Quản trị viên (Admin) hoặc Giám đốc mới có quyền cấu hình hệ thống & mẫu in!" });
    }
    let client;
    try {
        const bodyToSave = { ...(req.body || {}) };
        // Giám đốc chi nhánh chỉ được lưu Thông tin chung / Mẫu in của chi nhánh, KHÔNG được ghi đè danh sách kho tổng hoặc phân quyền RBAC hệ thống
        if (!Boolean(req.user && req.user.is_holding_admin)) {
            delete bodyToSave.warehouses;
            delete bodyToSave.role_permissions;
        }
        if (bodyToSave.warehouses !== undefined) {
            bodyToSave.warehouses = sanitizeWarehousesList(bodyToSave.warehouses);
        }

        if (pool && typeof pool.connect === 'function') {
            client = await pool.connect();
            await client.query('BEGIN');
            
            for (const [key, value] of Object.entries(bodyToSave)) {
                const strValue = typeof value === 'object' ? JSON.stringify(value) : String(value);
                await client.query(
                    'INSERT INTO system_settings (setting_key, setting_value) VALUES ($1, $2) ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value',
                    [key, strValue]
                );
            }
            
            await client.query('COMMIT');
        }

        invalidateSettingsCache();

        // Đồng bộ lưu ra file JSON fallback
        try {
            const dataDir = path.join(__dirname, '../data');
            if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
            let current = {};
            if (fs.existsSync(settingsFile)) {
                try { current = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch(e) {}
            }
            current = { ...current, ...bodyToSave };
            fs.writeFileSync(settingsFile, JSON.stringify(current, null, 2), 'utf8');
        } catch(fe) {
            console.warn("Lỗi ghi file settings.json fallback:", fe.message);
        }

        res.json({ success: true });
    } catch(e) {
        if (client) await client.query('ROLLBACK');
        console.error("Lỗi API lưu cấu hình:", e);
        res.status(500).json({ success: false, error: e.message });
    } finally { 
        if (client) client.release(); 
    }
});

router.invalidateSettingsCache = invalidateSettingsCache;
module.exports = router;