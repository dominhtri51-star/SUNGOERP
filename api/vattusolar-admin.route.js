/**
 * SUNGO ERP – Phân Hệ Quản Trị & Cổng API Bảo Mật cho vattusolar.com
 *
 * KIẾN TRÚC BẢO MẬT & CÔ LẬP TUYỆT ĐỐI:
 *  1. Hoàn toàn độc lập với CSDL vận hành cốt lõi của SUNGO ERP:
 *     - Chỉ ĐỌC (READ-ONLY) bảng `products` và `categories` qua bộ lọc Whitelist nghiêm ngặt.
 *     - KHÔNG BAO GIỜ thực hiện INSERT / UPDATE / DELETE vào bảng `products`, `orders`, `customers` của ERP.
 *     - Cấu hình xuất bản và trạng thái hiển thị của từng SKU được lưu riêng biệt trong `system_settings`
 *       (key: `vattusolar_config` và `vattusolar_product_overrides`) và nhật ký tại `portal_audit_log`.
 *  2. Chống lộ bí mật kinh doanh (Zero Cost/Tier Leakage):
 *     - Cổng API `/api/vattusolar-gateway/*` dùng cơ chế Whitelist cứng (`sanitizePublicProduct`).
 *     - TUYỆT ĐỐI KHÔNG BAO GIỜ trả về `import_price`, `cost_price`, `wholesale_price`, `price_2..6`,
 *       `price_vip1..5`, `bin_location`, `accounting_code`, `supplier_stock`, `defective_qty`.
 *  3. Bảo vệ Cổng API (`/api/vattusolar-gateway/*`):
 *     - Yêu cầu API Key (`X-VattuSolar-Key` hoặc `Authorization: Bearer <key>`) khớp với khóa SHA-256
 *       do Admin cấp (hoặc biến môi trường `VATTUSOLAR_API_KEY`) sử dụng `crypto.timingSafeEqual`.
 *     - Có công tắc Khẩn Cấp (Kill-Switch `api_enabled`) để ngắt kết nối ngay lập tức khi cần.
 *     - Giới hạn tần suất (Rate Limiting) theo IP để chống cào dữ liệu hoặc DDoS làm ảnh hưởng ERP.
 */
const express = require('express');
const crypto = require('crypto');
const pool = require('../config/database');

const adminRouter = express.Router();
const gatewayRouter = express.Router();

const ALLOWED_ADMIN_ROLES = [
    'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR',
    'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD'
];

const KEY_MANAGER_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR'];

const DEFAULT_VATTUSOLAR_CONFIG = {
    // 1. Trạng thái & Bảo mật Cổng API
    api_enabled: true,
    require_api_key: true,
    api_key_hash: '',          // SHA-256 của khóa API đang kích hoạt
    api_key_masked: '',        // Ví dụ: vts_live_8f9a...c31b
    api_key_rotated_at: null,
    api_key_rotated_by: '',
    allowed_origins: 'https://vattusolar.vn, https://www.vattusolar.vn, https://vattusolar.com, https://www.vattusolar.com, http://localhost:3000, http://localhost:3008',
    rate_limit_per_minute: 60,

    // 2. Chính sách hiển thị sản phẩm công khai trên vattusolar.com
    sync_mode: 'all_except_hidden', // 'all_except_hidden' | 'selected_only'
    hide_zero_price_products: false,
    hide_out_of_stock: false,
    expose_exact_stock_qty: false,  // Mặc định FALSE: chỉ báo trạng thái IN_STOCK / CONTACT, không lộ số lượng tồn thật
    excluded_categories: [],        // Danh mục ERP không đồng bộ sang vattusolar.com

    // 3. Thông tin quảng cáo & Liên hệ trên vattusolar.com
    site_name: 'VattuSolar.com - Tổng Kho Thiết Bị Điện Mặt Trời Chính Hãng',
    hotline_sales: '0988.762.435',
    hotline_tech: '0988.762.435',
    zalo_phone: '0988762435',
    banner_enabled: true,
    banner_text: '⚡ TỔNG KHO PHÂN PHỐI PIN MẶT TRỜI, BIẾN TẦN HYBRID & PIN LƯU TRỮ CHÍNH HÃNG • CO/CQ ĐẦY ĐỦ • GIAO NHANH TOÀN QUỐC',
    webhook_url: 'https://vattusolar.com/api/sungo/webhook',
    updated_at: null,
    updated_by: ''
};

// Danh sách các trường CẤM TUYỆT ĐỐI không bao giờ được xuất hiện trên API vattusolar.com
const FORBIDDEN_SENSITIVE_FIELDS = Object.freeze([
    'import_price', 'cost_price', 'wholesale_price',
    'price_2', 'price_3', 'price_4', 'price_5', 'price_6',
    'price_vip1', 'price_vip2', 'price_vip3', 'price_vip4', 'price_vip5',
    'bin_location', 'accounting_code', 'accounting_name',
    'supplier_stock', 'defective_qty', 'virtual_stock', 'stocks', 'tenant_id'
]);

// Danh sách trắng (Allowlist) duy nhất được phép trả ra ngoài cho vattusolar.com
const ALLOWED_PUBLIC_PRODUCT_FIELDS = Object.freeze([
    'id', 'sku', 'product_name', 'category', 'brand', 'image_url', 'unit',
    'short_desc', 'description', 'doc_datasheet', 'doc_manual', 'doc_catalog',
    'retail_price', 'price', 'contact_for_price',
    'stock_qty', 'stock_status', 'is_featured', 'custom_badge'
]);

function sha256(str) {
    return crypto.createHash('sha256').update(String(str || '')).digest('hex');
}

function timingSafeCompareHash(hashA, hashB) {
    if (!hashA || !hashB || typeof hashA !== 'string' || typeof hashB !== 'string') return false;
    if (hashA.length !== 64 || hashB.length !== 64) return false;
    try {
        return crypto.timingSafeEqual(Buffer.from(hashA, 'hex'), Buffer.from(hashB, 'hex'));
    } catch (_) {
        return false;
    }
}

function sanitizeImageUrl(url) {
    if (!url || typeof url !== 'string') return '/assets/no-image.svg';
    const trimmed = url.trim();
    if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === '/assets/no-image.png') {
        return '/assets/no-image.svg';
    }
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('/')) {
        return trimmed;
    }
    return '/assets/no-image.svg';
}

/**
 * Hàm lọc Whitelist tuyệt đối cho sản phẩm xuất ra vattusolar.com.
 * Được export để kiểm thử độc lập (Unit Test) chứng minh không rò rỉ giá vốn / giá đại lý.
 */
function sanitizePublicProduct(rawProduct, config = {}, override = {}) {
    const retailPrice = Math.max(0, Number(rawProduct.retail_price) || 0);
    const promotionalPrice = override.promo_retail_price !== undefined && override.promo_retail_price !== null && Number(override.promo_retail_price) > 0
        ? Math.max(0, Number(override.promo_retail_price))
        : retailPrice;

    const rawStockQty = Math.max(0, Number(rawProduct.stock_qty) || 0);
    const inStock = rawStockQty > 0 && override.force_out_of_stock !== true;

    // Nếu không bật expose_exact_stock_qty, chỉ trả về 1 (còn hàng) hoặc 0 (liên hệ) để giữ bí mật quy mô kho ERP
    const safeStockQty = config.expose_exact_stock_qty === true
        ? (inStock ? rawStockQty : 0)
        : (inStock ? 1 : 0);

    const safeItem = {
        id: Number(rawProduct.id) || 0,
        sku: String(rawProduct.sku || '').trim(),
        product_name: String(override.custom_title || rawProduct.product_name || '').trim(),
        category: String(rawProduct.category || 'Vật tư năng lượng mặt trời').trim(),
        brand: String(rawProduct.brand || 'Chính Hãng').trim(),
        image_url: sanitizeImageUrl(override.custom_image_url || rawProduct.image_url),
        unit: String(rawProduct.unit || 'Bộ').trim(),
        short_desc: String(override.custom_short_desc || rawProduct.short_desc || '').trim(),
        description: String(rawProduct.description || '').trim(),
        doc_datasheet: rawProduct.doc_datasheet || null,
        doc_manual: rawProduct.doc_manual || null,
        doc_catalog: rawProduct.doc_catalog || null,
        retail_price: promotionalPrice,
        price: promotionalPrice,
        contact_for_price: promotionalPrice <= 0,
        stock_qty: safeStockQty,
        stock_status: inStock ? 'IN_STOCK' : 'OUT_OF_STOCK',
        is_featured: Boolean(override.is_featured),
        custom_badge: String(override.custom_badge || '').trim()
    };

    // Chốt chặn kép: xóa bất kỳ khóa nào không nằm trong ALLOWED_PUBLIC_PRODUCT_FIELDS
    for (const key of Object.keys(safeItem)) {
        if (!ALLOWED_PUBLIC_PRODUCT_FIELDS.includes(key)) {
            delete safeItem[key];
        }
    }
    return safeItem;
}

// ============================================================================
// BỘ NHỚ ĐỆM (CACHE) CẤU HÌNH & OVERRIDES (ĐỌC NHANH, GIẢM TẢI DB ERP)
// ============================================================================
let cachedConfig = null;
let cachedConfigTime = 0;
let cachedOverrides = null;
let cachedOverridesTime = 0;
const CONFIG_CACHE_TTL_MS = 15 * 1000;

async function getVattuSolarConfig(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cachedConfig && (now - cachedConfigTime < CONFIG_CACHE_TTL_MS)) {
        return cachedConfig;
    }
    try {
        const r = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'vattusolar_config'");
        if (r.rows[0] && r.rows[0].setting_value) {
            let parsed = {};
            try { parsed = JSON.parse(r.rows[0].setting_value); } catch (_) {}
            cachedConfig = { ...DEFAULT_VATTUSOLAR_CONFIG, ...parsed };
        } else {
            cachedConfig = { ...DEFAULT_VATTUSOLAR_CONFIG };
        }
    } catch (e) {
        console.warn('[VattuSolar] Lỗi đọc vattusolar_config:', e.message);
        cachedConfig = { ...DEFAULT_VATTUSOLAR_CONFIG };
    }

    // Nếu môi trường có đặt VATTUSOLAR_API_KEY mà trong DB chưa tạo key, tự động nhận diện
    if (!cachedConfig.api_key_hash && process.env.VATTUSOLAR_API_KEY && process.env.VATTUSOLAR_API_KEY.length >= 24) {
        const envKey = String(process.env.VATTUSOLAR_API_KEY).trim();
        cachedConfig.api_key_hash = sha256(envKey);
        cachedConfig.api_key_masked = envKey.slice(0, 8) + '...' + envKey.slice(-4);
    }

    cachedConfigTime = now;
    return cachedConfig;
}

async function getProductOverrides(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cachedOverrides && (now - cachedOverridesTime < CONFIG_CACHE_TTL_MS)) {
        return cachedOverrides;
    }
    try {
        const r = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'vattusolar_product_overrides'");
        if (r.rows[0] && r.rows[0].setting_value) {
            let parsed = {};
            try { parsed = JSON.parse(r.rows[0].setting_value); } catch (_) {}
            cachedOverrides = parsed && typeof parsed === 'object' ? parsed : {};
        } else {
            cachedOverrides = {};
        }
    } catch (e) {
        cachedOverrides = {};
    }
    cachedOverridesTime = now;
    return cachedOverrides;
}

async function saveVattuSolarConfig(newConfig) {
    const jsonStr = JSON.stringify(newConfig);
    await pool.query(
        `INSERT INTO system_settings (setting_key, setting_value)
         VALUES ('vattusolar_config', $1)
         ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
        [jsonStr]
    );
    cachedConfig = newConfig;
    cachedConfigTime = Date.now();
}

async function saveProductOverrides(overridesMap) {
    const jsonStr = JSON.stringify(overridesMap);
    await pool.query(
        `INSERT INTO system_settings (setting_key, setting_value)
         VALUES ('vattusolar_product_overrides', $1)
         ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
        [jsonStr]
    );
    cachedOverrides = overridesMap;
    cachedOverridesTime = Date.now();
}

async function writeAuditLog(req, action, detail, actorType = 'staff') {
    try {
        const staffName = req.user?.full_name || req.user?.username || (actorType === 'gateway' ? 'VattuSolar-Gateway' : 'System');
        const staffId = req.user?.id || null;
        const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 60);
        await pool.query(
            `INSERT INTO portal_audit_log (actor_type, actor_id, actor_name, action, detail, ip)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [actorType, staffId, staffName, action, detail ? JSON.stringify(detail) : null, ip]
        );
    } catch (_) {
        // Không làm gián đoạn luồng chính nếu bảng audit chưa sẵn sàng
    }
}

/**
 * Kiểm tra sản phẩm có được phép xuất bản lên vattusolar.com hay không
 */
function isProductPublishedForVattuSolar(rawProduct, config = {}, overridesMap = {}) {
    if (!rawProduct || !rawProduct.sku) return false;
    const sku = String(rawProduct.sku).trim().toUpperCase();
    const ov = overridesMap[sku] || {};

    // 1. Nếu bị ẩn tường minh trong overrides
    if (ov.hidden === true) return false;

    // 2. Nếu chế độ chỉ đồng bộ sản phẩm được chọn ('selected_only')
    if (config.sync_mode === 'selected_only' && ov.published !== true) {
        return false;
    }

    // 3. Kiểm tra danh mục bị loại trừ
    if (Array.isArray(config.excluded_categories) && config.excluded_categories.length > 0) {
        const cat = String(rawProduct.category || '').trim().toLowerCase();
        const isExcluded = config.excluded_categories.some(ex => String(ex).trim().toLowerCase() === cat);
        if (isExcluded && ov.published !== true) return false;
    }

    // 4. Kiểm tra ẩn sản phẩm giá 0đ
    const effectivePrice = ov.promo_retail_price > 0 ? Number(ov.promo_retail_price) : (Number(rawProduct.retail_price) || 0);
    if (config.hide_zero_price_products === true && effectivePrice <= 0) {
        return false;
    }

    // 5. Kiểm tra ẩn sản phẩm hết hàng
    const inStock = (Number(rawProduct.stock_qty) || 0) > 0 && ov.force_out_of_stock !== true;
    if (config.hide_out_of_stock === true && !inStock) {
        return false;
    }

    return true;
}

// ============================================================================
// PHẦN 1: API QUẢN TRỊ NỘI BỘ TRONG SUNGO ERP (/api/vattusolar-admin/*)
// Bắt buộc đăng nhập JWT nhân viên có vai trò phù hợp
// ============================================================================
function checkAdminPermission(req, res, next) {
    const u = req.user || {};
    const role = String(u.role || '').toUpperCase().trim();
    if (!u.id || !ALLOWED_ADMIN_ROLES.includes(role)) {
        return res.status(403).json({
            success: false,
            message: 'Bạn không có quyền truy cập phân hệ Quản trị VattuSolar.com. Vui lòng liên hệ Admin / Giám đốc.'
        });
    }
    next();
}

adminRouter.use(checkAdminPermission);

/**
 * GET /api/vattusolar-admin/overview
 * Lấy toàn bộ cấu hình, thống kê số lượng sản phẩm xuất bản, trạng thái khóa bảo mật và nhật ký truy cập API
 */
adminRouter.get('/overview', async (req, res) => {
    try {
        const config = await getVattuSolarConfig(true);
        const overrides = await getProductOverrides(true);

        const prodRes = await pool.query(`
            SELECT id, sku, product_name, category, brand, image_url, unit,
                   retail_price, stock_qty, doc_datasheet, doc_manual
            FROM products
            ORDER BY id DESC
        `);
        const allProducts = prodRes.rows;

        let publishedCount = 0;
        let hiddenCount = 0;
        let featuredCount = 0;
        let withDatasheetCount = 0;
        const categorySet = new Set();

        for (const p of allProducts) {
            if (p.category) categorySet.add(p.category.trim());
            const sku = String(p.sku || '').trim().toUpperCase();
            const ov = overrides[sku] || {};
            if (ov.is_featured) featuredCount++;
            if (p.doc_datasheet) withDatasheetCount++;

            if (isProductPublishedForVattuSolar(p, config, overrides)) {
                publishedCount++;
            } else {
                hiddenCount++;
            }
        }

        // Lấy 20 dòng nhật ký mới nhất liên quan đến vattusolar
        let logs = [];
        try {
            const logRes = await pool.query(`
                SELECT id, actor_type, actor_name, action, detail, ip, created_at
                FROM portal_audit_log
                WHERE action LIKE 'vattusolar_%'
                ORDER BY created_at DESC
                LIMIT 20
            `);
            logs = logRes.rows;
        } catch (_) {}

        // Đếm số lượng đơn hàng Web và khách điền form (Lead) đang chờ xử lý
        let pendingOrdersCount = 0;
        let totalOrdersCount = 0;
        let newLeadsCount = 0;
        let totalLeadsCount = 0;
        try {
            await ensureVattuSolarInboxTables();
            const ordCnt = await pool.query(`
                SELECT COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE UPPER(order_status) = 'PENDING') AS pending
                FROM vattusolar_web_orders
            `);
            if (ordCnt.rows[0]) {
                totalOrdersCount = parseInt(ordCnt.rows[0].total, 10) || 0;
                pendingOrdersCount = parseInt(ordCnt.rows[0].pending, 10) || 0;
            }
            const leadCnt = await pool.query(`
                SELECT COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE UPPER(status) = 'NEW') AS new_leads
                FROM vattusolar_web_leads
            `);
            if (leadCnt.rows[0]) {
                totalLeadsCount = parseInt(leadCnt.rows[0].total, 10) || 0;
                newLeadsCount = parseInt(leadCnt.rows[0].new_leads, 10) || 0;
            }
        } catch (_) {}

        const role = String(req.user?.role || '').toUpperCase().trim();
        const safeConfig = { ...config };
        delete safeConfig.api_key_hash; // Không bao giờ trả hash về phía client

        return res.json({
            success: true,
            can_manage_keys: KEY_MANAGER_ROLES.includes(role),
            config: safeConfig,
            stats: {
                total_erp_products: allProducts.length,
                published_products: publishedCount,
                hidden_products: hiddenCount,
                featured_products: featuredCount,
                with_datasheet: withDatasheetCount,
                pending_orders: pendingOrdersCount,
                total_orders: totalOrdersCount,
                new_leads: newLeadsCount,
                total_leads: totalLeadsCount,
                categories: Array.from(categorySet).sort()
            },
            recent_logs: logs
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi tải tổng quan VattuSolar: ' + err.message });
    }
});

const DANGEROUS_KEYS = new Set(['__PROTO__', 'CONSTRUCTOR', 'PROTOTYPE']);
function sanitizeSafeIdentifier(raw, fallbackPrefix = 'ID') {
    const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_\-\.]/g, '').slice(0, 80);
    if (!cleaned || DANGEROUS_KEYS.has(cleaned.toUpperCase())) {
        return `${fallbackPrefix}-${Date.now().toString(36).toUpperCase()}`;
    }
    return cleaned;
}

/**
 * PUT /api/vattusolar-admin/settings
 * Lưu cấu hình hiển thị, bảo mật và thông tin quảng cáo cho vattusolar.com
 * Lưu ý: Chỉ ADMIN / GIÁM ĐỐC (KEY_MANAGER_ROLES) mới được thay đổi các cờ bảo mật cổng API.
 */
adminRouter.put('/settings', async (req, res) => {
    try {
        const b = req.body || {};
        const current = await getVattuSolarConfig(true);
        const role = String(req.user?.role || '').toUpperCase().trim();
        const canManageSecurity = KEY_MANAGER_ROLES.includes(role);

        const syncMode = ['all_except_hidden', 'selected_only'].includes(b.sync_mode)
            ? b.sync_mode
            : current.sync_mode;

        const rateLimitNum = Math.min(600, Math.max(10, parseInt(b.rate_limit_per_minute, 10) || current.rate_limit_per_minute || 60));

        const excludedCats = Array.isArray(b.excluded_categories)
            ? b.excluded_categories.map(c => String(c).trim()).filter(Boolean)
            : current.excluded_categories;

        const staffName = req.user?.full_name || req.user?.username || ('NV #' + req.user?.id);

        const updated = {
            ...current,
            // Chỉ KEY_MANAGER_ROLES mới được phép thay đổi cấu hình bảo mật Cổng API & Tồn kho
            api_enabled: canManageSecurity && b.api_enabled !== undefined ? Boolean(b.api_enabled) : current.api_enabled,
            require_api_key: canManageSecurity && b.require_api_key !== undefined ? Boolean(b.require_api_key) : current.require_api_key,
            allowed_origins: canManageSecurity && b.allowed_origins !== undefined ? String(b.allowed_origins).trim().slice(0, 500) : current.allowed_origins,
            rate_limit_per_minute: canManageSecurity ? rateLimitNum : current.rate_limit_per_minute,
            expose_exact_stock_qty: canManageSecurity && b.expose_exact_stock_qty !== undefined ? Boolean(b.expose_exact_stock_qty) : current.expose_exact_stock_qty,

            sync_mode: syncMode,
            hide_zero_price_products: b.hide_zero_price_products !== undefined ? Boolean(b.hide_zero_price_products) : current.hide_zero_price_products,
            hide_out_of_stock: b.hide_out_of_stock !== undefined ? Boolean(b.hide_out_of_stock) : current.hide_out_of_stock,
            excluded_categories: excludedCats,

            site_name: b.site_name !== undefined ? String(b.site_name).trim().slice(0, 200) : current.site_name,
            hotline_sales: b.hotline_sales !== undefined ? String(b.hotline_sales).trim().slice(0, 50) : current.hotline_sales,
            hotline_tech: b.hotline_tech !== undefined ? String(b.hotline_tech).trim().slice(0, 50) : current.hotline_tech,
            zalo_phone: b.zalo_phone !== undefined ? String(b.zalo_phone).trim().slice(0, 50) : current.zalo_phone,
            banner_enabled: b.banner_enabled !== undefined ? Boolean(b.banner_enabled) : current.banner_enabled,
            banner_text: b.banner_text !== undefined ? String(b.banner_text).trim().slice(0, 500) : current.banner_text,
            webhook_url: b.webhook_url !== undefined ? String(b.webhook_url).trim().slice(0, 300) : current.webhook_url,

            updated_at: new Date().toISOString(),
            updated_by: staffName
        };

        await saveVattuSolarConfig(updated);
        await writeAuditLog(req, 'vattusolar_update_settings', {
            api_enabled: updated.api_enabled,
            require_api_key: updated.require_api_key,
            sync_mode: updated.sync_mode
        });

        const safeConfig = { ...updated };
        delete safeConfig.api_key_hash;

        return res.json({
            success: true,
            message: 'Đã lưu cấu hình quản trị VattuSolar.com thành công!',
            config: safeConfig
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi lưu cấu hình: ' + err.message });
    }
});

/**
 * POST /api/vattusolar-admin/api-key/rotate
 * Tạo mới hoặc cấp lại Khóa Bảo Mật API (API Key) cho vattusolar.com.
 * Chỉ hiển thị khóa gốc đúng 1 lần duy nhất khi tạo, trong DB chỉ lưu mã băm SHA-256.
 */
adminRouter.post('/api-key/rotate', async (req, res) => {
    try {
        const role = String(req.user?.role || '').toUpperCase().trim();
        if (!KEY_MANAGER_ROLES.includes(role)) {
            return res.status(403).json({
                success: false,
                message: 'Chỉ Admin hoặc Giám Đốc mới có quyền tạo / đổi khóa bảo mật API.'
            });
        }

        const rawKey = 'vts_live_' + crypto.randomBytes(24).toString('hex');
        const keyHash = sha256(rawKey);
        const masked = rawKey.slice(0, 12) + '••••••••••••••••' + rawKey.slice(-6);
        const staffName = req.user?.full_name || req.user?.username || ('NV #' + req.user?.id);
        const now = new Date().toISOString();

        const current = await getVattuSolarConfig(true);
        const updated = {
            ...current,
            api_key_hash: keyHash,
            api_key_masked: masked,
            api_key_rotated_at: now,
            api_key_rotated_by: staffName,
            require_api_key: true
        };

        await saveVattuSolarConfig(updated);
        await writeAuditLog(req, 'vattusolar_rotate_api_key', { masked, rotated_by: staffName });

        return res.json({
            success: true,
            message: 'Đã khởi tạo Khóa API Bảo Mật mới! Hãy sao chép ngay vì khóa này chỉ hiển thị 1 lần duy nhất.',
            api_key: rawKey,
            api_key_masked: masked,
            rotated_at: now,
            rotated_by: staffName
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi tạo khóa API: ' + err.message });
    }
});

/**
 * GET /api/vattusolar-admin/products
 * Danh sách sản phẩm để Admin kiểm duyệt hiển thị trên vattusolar.com (ẩn/hiện, gắn nhãn nổi bật, giá khuyến mãi web)
 * Lưu ý: Mọi điều chỉnh ở đây chỉ lưu vào `vattusolar_product_overrides`, TUYỆT ĐỐI KHÔNG chạm vào bảng `products` của ERP!
 */
adminRouter.get('/products', async (req, res) => {
    try {
        const { search = '', category = 'ALL', status = 'ALL', page = 1, limit = 30 } = req.query;
        const config = await getVattuSolarConfig();
        const overrides = await getProductOverrides();

        const prodRes = await pool.query(`
            SELECT id, sku, product_name, category, brand, image_url, unit,
                   short_desc, description, doc_datasheet, doc_manual,
                   retail_price, stock_qty
            FROM products
            WHERE sku IS NOT NULL AND TRIM(sku) <> ''
            ORDER BY id DESC
        `);

        const q = String(search || '').trim().toLowerCase();
        const catFilter = String(category || 'ALL').trim();
        const statusFilter = String(status || 'ALL').trim();

        const mapped = [];
        for (const p of prodRes.rows) {
            const sku = String(p.sku || '').trim().toUpperCase();
            const ov = Object.prototype.hasOwnProperty.call(overrides, sku) ? overrides[sku] : {};
            const isPublished = isProductPublishedForVattuSolar(p, config, overrides);

            if (catFilter !== 'ALL' && String(p.category || '').trim() !== catFilter) continue;
            if (statusFilter === 'PUBLISHED' && !isPublished) continue;
            if (statusFilter === 'HIDDEN' && isPublished) continue;
            if (statusFilter === 'FEATURED' && !ov.is_featured) continue;

            if (q) {
                const hay = `${p.sku || ''} ${p.product_name || ''} ${p.brand || ''} ${p.category || ''}`.toLowerCase();
                if (!hay.includes(q)) continue;
            }

            mapped.push({
                id: p.id,
                sku: p.sku,
                product_name: p.product_name,
                category: p.category || 'Khác',
                brand: p.brand || '',
                image_url: sanitizeImageUrl(ov.custom_image_url || p.image_url),
                unit: p.unit || 'Bộ',
                erp_retail_price: Number(p.retail_price) || 0,
                web_retail_price: ov.promo_retail_price > 0 ? Number(ov.promo_retail_price) : (Number(p.retail_price) || 0),
                promo_retail_price: ov.promo_retail_price || null,
                erp_stock_qty: Math.max(0, Number(p.stock_qty) || 0),
                has_datasheet: Boolean(p.doc_datasheet),
                is_published: isPublished,
                hidden: Boolean(ov.hidden),
                published_explicit: Boolean(ov.published),
                is_featured: Boolean(ov.is_featured),
                custom_badge: ov.custom_badge || '',
                custom_title: ov.custom_title || ''
            });
        }

        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(100, Math.max(5, parseInt(limit, 10) || 30));
        const total = mapped.length;
        const start = (pageNum - 1) * limitNum;
        const items = mapped.slice(start, start + limitNum);

        return res.json({
            success: true,
            items,
            pagination: {
                total,
                page: pageNum,
                limit: limitNum,
                total_pages: Math.ceil(total / limitNum) || 1
            }
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi tải danh sách sản phẩm VattuSolar: ' + err.message });
    }
});

/**
 * PUT /api/vattusolar-admin/products/:sku
 * Cập nhật cấu hình hiển thị riêng trên vattusolar.com cho 1 SKU (ẩn/hiện, nổi bật, badge, giá web)
 * TUYỆT ĐỐI KHÔNG sửa bảng `products` của SUNGO ERP.
 */
adminRouter.put('/products/:sku', async (req, res) => {
    try {
        const rawSku = String(req.params.sku || '').trim().toUpperCase();
        if (!rawSku || DANGEROUS_KEYS.has(rawSku) || !/^[A-Z0-9_\-\.]{1,80}$/.test(rawSku)) {
            return res.status(400).json({ success: false, message: 'Mã SKU không hợp lệ!' });
        }
        const sku = rawSku;

        const b = req.body || {};
        const overrides = await getProductOverrides(true);
        const currentOv = Object.prototype.hasOwnProperty.call(overrides, sku) ? overrides[sku] : {};

        const updatedOv = {
            ...currentOv,
            hidden: b.hidden !== undefined ? Boolean(b.hidden) : Boolean(currentOv.hidden),
            published: b.published !== undefined ? Boolean(b.published) : Boolean(currentOv.published),
            is_featured: b.is_featured !== undefined ? Boolean(b.is_featured) : Boolean(currentOv.is_featured),
            force_out_of_stock: b.force_out_of_stock !== undefined ? Boolean(b.force_out_of_stock) : Boolean(currentOv.force_out_of_stock),
            custom_badge: b.custom_badge !== undefined ? String(b.custom_badge || '').trim().slice(0, 60) : (currentOv.custom_badge || ''),
            custom_title: b.custom_title !== undefined ? String(b.custom_title || '').trim().slice(0, 200) : (currentOv.custom_title || ''),
            promo_retail_price: b.promo_retail_price !== undefined
                ? (Number(b.promo_retail_price) > 0 ? Math.round(Number(b.promo_retail_price)) : null)
                : (currentOv.promo_retail_price || null),
            updated_at: new Date().toISOString()
        };

        overrides[sku] = updatedOv;
        await saveProductOverrides(overrides);
        await writeAuditLog(req, 'vattusolar_override_product', { sku, ...updatedOv });

        return res.json({
            success: true,
            message: `Đã cập nhật hiển thị web cho mã ${sku} (Không ảnh hưởng dữ liệu gốc ERP).`,
            override: updatedOv
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi cập nhật sản phẩm: ' + err.message });
    }
});

/**
 * POST /api/vattusolar-admin/products/bulk-visibility
 * Bật/tắt hiển thị hàng loạt cho danh sách SKU trên vattusolar.com
 */
adminRouter.post('/products/bulk-visibility', async (req, res) => {
    try {
        const { skus, action } = req.body || {};
        if (!Array.isArray(skus) || skus.length === 0) {
            return res.status(400).json({ success: false, message: 'Vui lòng chọn ít nhất 1 sản phẩm!' });
        }

        const overrides = await getProductOverrides(true);
        const now = new Date().toISOString();
        let count = 0;

        for (const rawSku of skus.slice(0, 500)) {
            const sku = String(rawSku || '').trim().toUpperCase();
            if (!sku || DANGEROUS_KEYS.has(sku) || !/^[A-Z0-9_\-\.]{1,80}$/.test(sku)) continue;
            const cur = Object.prototype.hasOwnProperty.call(overrides, sku) ? overrides[sku] : {};
            if (action === 'hide') {
                overrides[sku] = { ...cur, hidden: true, published: false, updated_at: now };
            } else if (action === 'publish') {
                overrides[sku] = { ...cur, hidden: false, published: true, updated_at: now };
            } else if (action === 'feature') {
                overrides[sku] = { ...cur, is_featured: true, hidden: false, updated_at: now };
            } else if (action === 'unfeature') {
                overrides[sku] = { ...cur, is_featured: false, updated_at: now };
            }
            count++;
        }

        await saveProductOverrides(overrides);
        await writeAuditLog(req, 'vattusolar_bulk_visibility', { action, count });

        return res.json({
            success: true,
            message: `Đã cập nhật trạng thái cho ${count} sản phẩm trên VattuSolar.com!`
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi thao tác hàng loạt: ' + err.message });
    }
});

// ============================================================================
// PHẦN 2: CỔNG API CÔNG KHAI BẢO MẬT CHO VATTUSOLAR.COM (/api/vattusolar-gateway/*)
// Chỉ ĐỌC (GET), bảo vệ bằng API Key + Rate Limit + CORS + Whitelist
// ============================================================================
const gatewayRateMap = new Map();

function checkGatewayRateLimit(ip, maxPerMinute) {
    const now = Date.now();
    const windowMs = 60 * 1000;
    let bucket = gatewayRateMap.get(ip);
    if (!bucket || bucket.resetAt < now) {
        bucket = { count: 0, resetAt: now + windowMs };
        gatewayRateMap.set(ip, bucket);
    }
    bucket.count++;
    if (gatewayRateMap.size > 10000) {
        for (const [k, v] of gatewayRateMap.entries()) {
            if (v.resetAt < now) gatewayRateMap.delete(k);
        }
    }
    return bucket.count <= maxPerMinute;
}

function getClientIp(req) {
    const xff = String(req.headers['x-forwarded-for'] || '');
    if (xff) {
        const parts = xff.split(',').map(s => s.trim()).filter(Boolean);
        if (parts.length > 0) return parts[parts.length - 1];
    }
    return String(req.ip || req.socket?.remoteAddress || 'unknown');
}

function extractApiKeyFromRequest(req) {
    const headerKey = req.headers['x-vattusolar-key'] || req.headers['x-api-key'];
    if (headerKey && typeof headerKey === 'string') return headerKey.trim();

    const auth = req.headers['authorization'] || '';
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
        return auth.slice(7).trim();
    }
    return '';
}

/**
 * Chuẩn hóa mã đơn hàng / mã lead chỉ chấp nhận chuỗi khớp hoàn toàn /^[A-Za-z0-9_\-\.]{3,64}$/
 * Nếu rỗng hoặc chứa bất kỳ ký tự lạ nào (<, >, ', ", ;, khoảng trắng...), lập tức hủy bỏ và cấp mã mới an toàn.
 */
function sanitizeSafeIdentifier(raw, prefix = 'VTS') {
    const trimmed = String(raw || '').trim();
    if (/^[A-Za-z0-9_\-\.]{3,64}$/.test(trimmed)) {
        return trimmed;
    }
    return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

/**
 * Middleware bảo mật cổng API VattuSolar Gateway
 */
async function gatewaySecurityMiddleware(req, res, next) {
    try {
        // Security Headers chuẩn cho API Gateway
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Cache-Control', 'no-store, max-age=0');

        const config = await getVattuSolarConfig();

        // 1. Kiểm tra CORS theo danh sách tên miền cho phép
        const origin = String(req.headers.origin || '').trim();
        if (origin) {
            const allowedList = String(config.allowed_origins || '')
                .split(',')
                .map(s => s.trim().toLowerCase())
                .filter(Boolean);
            if (allowedList.includes('*') || allowedList.includes(origin.toLowerCase())) {
                res.setHeader('Access-Control-Allow-Origin', origin);
                res.setHeader('Vary', 'Origin');
            }
        }

        if (req.method === 'OPTIONS') {
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-VattuSolar-Key, X-API-Key');
            return res.status(204).end();
        }

        const subPath = String(req.path || '').toLowerCase();
        const isAllowedPostInbox = req.method === 'POST' && (subPath === '/orders' || subPath === '/leads');

        if (req.method !== 'GET' && !isAllowedPostInbox) {
            return res.status(405).json({
                success: false,
                error: 'METHOD_NOT_ALLOWED',
                message: 'Cổng dữ liệu sản phẩm VattuSolar Gateway chỉ cho phép truy vấn ĐỌC (GET)!'
            });
        }

        // 2. Kiểm tra công tắc Khẩn Cấp (Kill-Switch)
        if (!config.api_enabled) {
            return res.status(503).json({
                success: false,
                error: 'GATEWAY_DISABLED',
                message: 'Cổng API VattuSolar hiện đang tạm khóa bởi Quản trị viên SUNGO ERP.'
            });
        }

        // 3. Giới hạn tần suất (Rate Limiting) + Giới hạn riêng nghiêm ngặt cho POST Inbox
        const ip = getClientIp(req);
        const maxPerMin = Math.max(10, Number(config.rate_limit_per_minute) || 60);
        if (!checkGatewayRateLimit(ip, maxPerMin)) {
            return res.status(429).json({
                success: false,
                error: 'TOO_MANY_REQUESTS',
                message: 'Vượt quá giới hạn tần suất gọi API. Vui lòng thử lại sau 1 phút.'
            });
        }

        if (isAllowedPostInbox) {
            // Giới hạn tối đa 15 lệnh POST / phút / IP để chống spam đơn hàng / form rác
            if (!checkGatewayRateLimit(`${ip}:post_inbox`, 15)) {
                return res.status(429).json({
                    success: false,
                    error: 'TOO_MANY_POST_REQUESTS',
                    message: 'Gửi dữ liệu quá nhanh. Vui lòng thử lại sau 1 phút.'
                });
            }

            // Kiểm tra kích thước payload tối đa 32KB
            const rawBodySize = Buffer.byteLength(JSON.stringify(req.body || {}), 'utf8');
            if (rawBodySize > 32768) {
                return res.status(413).json({
                    success: false,
                    error: 'PAYLOAD_TOO_LARGE',
                    message: 'Kích thước dữ liệu gửi lên vượt quá giới hạn an toàn (32KB).'
                });
            }
        }

        // 4. Kiểm tra Khóa API Bảo Mật (API Key Authentication)
        // LƯU Ý BẢO MẬT: Các endpoint ghi hộp thư (POST /orders, POST /leads) LUÔN BẮT BUỘC X-VattuSolar-Key
        // bất kể tùy chọn require_api_key của GET /products đang bật hay tắt.
        if (config.require_api_key || isAllowedPostInbox) {
            if (!config.api_key_hash) {
                return res.status(403).json({
                    success: false,
                    error: 'API_KEY_NOT_CONFIGURED',
                    message: 'Quản trị viên SUNGO ERP chưa khởi tạo Khóa API cho VattuSolar.com. Vui lòng vào phân hệ Quản Trị VattuSolar để cấp khóa.'
                });
            }

            const providedKey = extractApiKeyFromRequest(req);
            if (!providedKey) {
                return res.status(401).json({
                    success: false,
                    error: 'MISSING_API_KEY',
                    message: 'Yêu cầu thiếu Khóa Bảo Mật API (Header X-VattuSolar-Key hoặc Authorization: Bearer).'
                });
            }

            const providedHash = sha256(providedKey);
            const isValid = timingSafeCompareHash(providedHash, config.api_key_hash);
            if (!isValid) {
                await writeAuditLog(req, 'vattusolar_gateway_unauthorized', { path: req.originalUrl, method: req.method }, 'gateway');
                return res.status(401).json({
                    success: false,
                    error: 'INVALID_API_KEY',
                    message: 'Khóa API không hợp lệ hoặc đã bị thu hồi.'
                });
            }
        }

        req.vattuSolarConfig = config;
        next();
    } catch (err) {
        return res.status(500).json({
            success: false,
            error: 'INTERNAL_GATEWAY_ERROR',
            message: 'Lỗi kiểm tra bảo mật cổng API.'
        });
    }
}

gatewayRouter.use(gatewaySecurityMiddleware);

/**
 * GET /api/vattusolar-gateway/config
 * Trả về cấu hình hiển thị công khai (Hotline, Zalo, Banner) cho vattusolar.com
 */
gatewayRouter.get('/config', async (req, res) => {
    const cfg = req.vattuSolarConfig || await getVattuSolarConfig();
    return res.json({
        success: true,
        site_config: {
            site_name: cfg.site_name,
            hotline_sales: cfg.hotline_sales,
            hotline_tech: cfg.hotline_tech,
            zalo_phone: cfg.zalo_phone,
            banner_enabled: Boolean(cfg.banner_enabled),
            banner_text: cfg.banner_text
        }
    });
});

/**
 * GET /api/vattusolar-gateway/products
 * Trả về danh sách sản phẩm đã qua kiểm duyệt & lọc Whitelist tuyệt đối cho vattusolar.com
 * Tương thích 100% với cấu trúc đồng bộ của vattusolar.com (page, limit, category, search, brand, in_stock)
 */
gatewayRouter.get('/products', async (req, res) => {
    try {
        const config = req.vattuSolarConfig || await getVattuSolarConfig();
        const overrides = await getProductOverrides();

        const { category, brand, search, in_stock, featured, page = 1, limit = 100 } = req.query;
        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 100));

        // Chỉ SELECT đúng các cột công khai cần thiết từ bảng products (Tối ưu & An toàn từ tầng SQL)
        const queryRes = await pool.query(`
            SELECT id, sku, product_name, category, brand, image_url, unit,
                   short_desc, description, doc_datasheet, doc_manual, doc_catalog,
                   retail_price, stock_qty
            FROM products
            WHERE sku IS NOT NULL AND TRIM(sku) <> '' AND retail_price IS NOT NULL
            ORDER BY id DESC
        `);

        const catFilter = category && category !== 'all' && category !== 'ALL' ? String(category).trim().toLowerCase() : '';
        const brandFilter = brand && brand !== 'all' && brand !== 'ALL' ? String(brand).trim().toLowerCase() : '';
        const searchFilter = search ? String(search).trim().toLowerCase() : '';
        const inStockOnly = in_stock === 'true' || in_stock === '1';
        const featuredOnly = featured === 'true' || featured === '1';

        const safeList = [];
        for (const row of queryRes.rows) {
            if (!isProductPublishedForVattuSolar(row, config, overrides)) continue;

            const skuKey = String(row.sku || '').trim().toUpperCase();
            const ov = overrides[skuKey] || {};
            const sanitized = sanitizePublicProduct(row, config, ov);

            if (catFilter && sanitized.category.toLowerCase() !== catFilter) continue;
            if (brandFilter && sanitized.brand.toLowerCase() !== brandFilter) continue;
            if (inStockOnly && sanitized.stock_status !== 'IN_STOCK') continue;
            if (featuredOnly && !sanitized.is_featured) continue;

            if (searchFilter) {
                const hay = `${sanitized.sku} ${sanitized.product_name} ${sanitized.brand} ${sanitized.category}`.toLowerCase();
                if (!hay.includes(searchFilter)) continue;
            }

            safeList.push(sanitized);
        }

        const total = safeList.length;
        const offset = (pageNum - 1) * limitNum;
        const paginated = safeList.slice(offset, offset + limitNum);

        return res.json({
            success: true,
            products: paginated,
            pagination: {
                total,
                page: pageNum,
                limit: limitNum,
                totalPages: Math.ceil(total / limitNum) || 1
            }
        });
    } catch (err) {
        console.error('[VattuSolar Gateway] Products Error:', err.message);
        return res.status(500).json({
            success: false,
            error: 'SERVER_ERROR',
            message: 'Lỗi truy xuất danh mục sản phẩm.'
        });
    }
});

/**
 * ============================================================================
 * PHẦN 1.B: HỘP THƯ ĐƠN HÀNG WEB & DANH SÁCH KHÁCH ĐIỀN FORM (VÙNG ĐỆM CÔ LẬP)
 * - Lưu trong 2 bảng độc lập `vattusolar_web_orders` & `vattusolar_web_leads`.
 * - TUYỆT ĐỐI KHÔNG GHI VÀO BẢNG `orders` HAY `customers` CỦA SUNGO ERP LÕI.
 * ============================================================================
 */
let inboxTablesInitialized = false;

async function ensureVattuSolarInboxTables() {
    if (inboxTablesInitialized) return;
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS vattusolar_web_orders (
                id SERIAL PRIMARY KEY,
                order_code VARCHAR(80) UNIQUE NOT NULL,
                customer_name VARCHAR(200) NOT NULL,
                customer_phone VARCHAR(40) NOT NULL,
                customer_address TEXT,
                warehouse VARCHAR(150) DEFAULT 'Kho TP.HCM (Thủ Đức)',
                need_vat BOOLEAN DEFAULT FALSE,
                company_vat_name VARCHAR(255),
                vat_tax_id VARCHAR(80),
                shipping_method VARCHAR(150),
                payment_method VARCHAR(60) DEFAULT 'cod',
                payment_status VARCHAR(40) DEFAULT 'unpaid',
                order_status VARCHAR(40) DEFAULT 'PENDING',
                tracking_code VARCHAR(100),
                total_amount NUMERIC(15, 2) DEFAULT 0,
                discount_amount NUMERIC(15, 2) DEFAULT 0,
                items_json TEXT DEFAULT '[]',
                customer_note TEXT,
                admin_note TEXT,
                handled_by VARCHAR(120),
                source_ip VARCHAR(80),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS vattusolar_web_leads (
                id SERIAL PRIMARY KEY,
                lead_code VARCHAR(80) UNIQUE NOT NULL,
                lead_type VARCHAR(60) DEFAULT 'COMBO_QUOTE',
                customer_name VARCHAR(200) NOT NULL,
                customer_phone VARCHAR(40) NOT NULL,
                customer_email VARCHAR(150),
                region VARCHAR(150),
                company_name VARCHAR(255),
                role_title VARCHAR(150),
                monthly_bill NUMERIC(15, 2) DEFAULT 0,
                recommended_kwp NUMERIC(10, 2) DEFAULT 0,
                estimated_cost NUMERIC(15, 2) DEFAULT 0,
                solution_type VARCHAR(120),
                details_json TEXT DEFAULT '{}',
                customer_message TEXT,
                status VARCHAR(40) DEFAULT 'NEW',
                admin_note TEXT,
                handled_by VARCHAR(120),
                source_ip VARCHAR(80),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);
        inboxTablesInitialized = true;
    } catch (err) {
        console.warn('[VattuSolar Inbox] Lỗi khởi tạo bảng vùng đệm:', err.message);
    }
}

/**
 * GET /api/vattusolar-admin/orders
 * Lấy danh sách đơn hàng đặt từ website vattusolar.com (vùng đệm độc lập)
 */
adminRouter.get('/orders', async (req, res) => {
    try {
        await ensureVattuSolarInboxTables();
        const { status = 'ALL', search = '', limit = 100 } = req.query;
        const limitNum = Math.min(200, Math.max(5, parseInt(limit, 10) || 100));

        const r = await pool.query(
            `SELECT * FROM vattusolar_web_orders ORDER BY created_at DESC LIMIT $1`,
            [limitNum]
        );

        const q = String(search || '').trim().toLowerCase();
        const stFilter = String(status || 'ALL').trim().toUpperCase();

        let pendingCount = 0;
        let confirmedCount = 0;
        let completedCount = 0;
        const orders = [];

        for (const row of r.rows) {
            const st = String(row.order_status || 'PENDING').toUpperCase();
            if (st === 'PENDING') pendingCount++;
            else if (st === 'CONFIRMED' || st === 'SHIPPING') confirmedCount++;
            else if (st === 'COMPLETED') completedCount++;

            if (stFilter !== 'ALL' && st !== stFilter) continue;
            if (q) {
                const hay = `${row.order_code || ''} ${row.customer_name || ''} ${row.customer_phone || ''} ${row.customer_address || ''} ${row.tracking_code || ''}`.toLowerCase();
                if (!hay.includes(q)) continue;
            }

            let items = [];
            try { items = JSON.parse(row.items_json || '[]'); } catch (_) {}

            orders.push({
                ...row,
                total_amount: Number(row.total_amount) || 0,
                discount_amount: Number(row.discount_amount) || 0,
                items
            });
        }

        return res.json({
            success: true,
            summary: {
                total: r.rows.length,
                pending: pendingCount,
                processing: confirmedCount,
                completed: completedCount
            },
            orders
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi tải đơn hàng VattuSolar: ' + err.message });
    }
});

/**
 * PUT /api/vattusolar-admin/orders/:orderCode
 * Cập nhật trạng thái xử lý, thanh toán, mã vận đơn hoặc ghi chú cho đơn hàng Web
 */
adminRouter.put('/orders/:orderCode', async (req, res) => {
    try {
        await ensureVattuSolarInboxTables();
        const orderCode = String(req.params.orderCode || '').trim();
        if (!orderCode) return res.status(400).json({ success: false, message: 'Thiếu mã đơn hàng!' });

        const { order_status, payment_status, tracking_code, admin_note } = req.body || {};
        const staffName = req.user?.full_name || req.user?.username || ('NV #' + req.user?.id);

        const validOrderStatuses = ['PENDING', 'CONFIRMED', 'SHIPPING', 'COMPLETED', 'CANCELLED'];
        const cleanStatus = validOrderStatuses.includes(String(order_status || '').toUpperCase())
            ? String(order_status).toUpperCase()
            : 'PENDING';

        const validPayStatuses = ['unpaid', 'paid_vietqr', 'cod'];
        const cleanPay = validPayStatuses.includes(String(payment_status || '').toLowerCase())
            ? String(payment_status).toLowerCase()
            : 'unpaid';

        const r = await pool.query(
            `UPDATE vattusolar_web_orders
             SET order_status = $1,
                 payment_status = $2,
                 tracking_code = COALESCE($3, tracking_code),
                 admin_note = COALESCE($4, admin_note),
                 handled_by = $5,
                 updated_at = CURRENT_TIMESTAMP
             WHERE order_code = $6 OR CAST(id AS TEXT) = $6
             RETURNING *`,
            [
                cleanStatus,
                cleanPay,
                tracking_code !== undefined ? String(tracking_code).trim().slice(0, 100) : null,
                admin_note !== undefined ? String(admin_note).trim().slice(0, 1000) : null,
                staffName,
                orderCode
            ]
        );

        if (r.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng Web!' });
        }

        await writeAuditLog(req, 'vattusolar_update_order', {
            order_code: r.rows[0].order_code,
            order_status: cleanStatus,
            payment_status: cleanPay
        });

        return res.json({
            success: true,
            message: `Đã cập nhật đơn hàng ${r.rows[0].order_code} thành công!`,
            order: r.rows[0]
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi cập nhật đơn hàng: ' + err.message });
    }
});

/**
 * DELETE /api/vattusolar-admin/orders/:orderCode
 * Xóa đơn hàng rác/test trong vùng đệm VattuSolar
 */
adminRouter.delete('/orders/:orderCode', async (req, res) => {
    try {
        await ensureVattuSolarInboxTables();
        const orderCode = String(req.params.orderCode || '').trim();
        await pool.query(
            `DELETE FROM vattusolar_web_orders WHERE order_code = $1 OR CAST(id AS TEXT) = $1`,
            [orderCode]
        );
        await writeAuditLog(req, 'vattusolar_delete_order', { order_code: orderCode });
        return res.json({ success: true, message: 'Đã xóa đơn hàng khỏi hộp thư VattuSolar.' });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi xóa đơn hàng: ' + err.message });
    }
});

/**
 * GET /api/vattusolar-admin/leads
 * Lấy danh sách khách điền form (Tự tính Combo, Liên hệ tư vấn, Đăng ký Đại lý/Thợ B2B)
 */
adminRouter.get('/leads', async (req, res) => {
    try {
        await ensureVattuSolarInboxTables();
        const { type = 'ALL', status = 'ALL', search = '', limit = 100 } = req.query;
        const limitNum = Math.min(200, Math.max(5, parseInt(limit, 10) || 100));

        const r = await pool.query(
            `SELECT * FROM vattusolar_web_leads ORDER BY created_at DESC LIMIT $1`,
            [limitNum]
        );

        const q = String(search || '').trim().toLowerCase();
        const typeFilter = String(type || 'ALL').trim().toUpperCase();
        const stFilter = String(status || 'ALL').trim().toUpperCase();

        let newCount = 0;
        let contactedCount = 0;
        let convertedCount = 0;
        const leads = [];

        for (const row of r.rows) {
            const st = String(row.status || 'NEW').toUpperCase();
            if (st === 'NEW') newCount++;
            else if (st === 'CONTACTED') contactedCount++;
            else if (st === 'CONVERTED') convertedCount++;

            if (typeFilter !== 'ALL' && String(row.lead_type || '').toUpperCase() !== typeFilter) continue;
            if (stFilter !== 'ALL' && st !== stFilter) continue;
            if (q) {
                const hay = `${row.lead_code || ''} ${row.customer_name || ''} ${row.customer_phone || ''} ${row.company_name || ''} ${row.region || ''} ${row.customer_message || ''}`.toLowerCase();
                if (!hay.includes(q)) continue;
            }

            let details = {};
            try { details = JSON.parse(row.details_json || '{}'); } catch (_) {}

            leads.push({
                ...row,
                monthly_bill: Number(row.monthly_bill) || 0,
                recommended_kwp: Number(row.recommended_kwp) || 0,
                estimated_cost: Number(row.estimated_cost) || 0,
                details
            });
        }

        return res.json({
            success: true,
            summary: {
                total: r.rows.length,
                new_leads: newCount,
                contacted: contactedCount,
                converted: convertedCount
            },
            leads
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi tải danh sách khách điền form: ' + err.message });
    }
});

/**
 * PUT /api/vattusolar-admin/leads/:leadCode
 * Cập nhật trạng thái chăm sóc và ghi chú cho khách điền form
 */
adminRouter.put('/leads/:leadCode', async (req, res) => {
    try {
        await ensureVattuSolarInboxTables();
        const leadCode = String(req.params.leadCode || '').trim();
        if (!leadCode) return res.status(400).json({ success: false, message: 'Thiếu mã khách hàng/lead!' });

        const { status, admin_note } = req.body || {};
        const staffName = req.user?.full_name || req.user?.username || ('NV #' + req.user?.id);

        const validStatuses = ['NEW', 'CONTACTED', 'CONVERTED', 'CANCELLED'];
        const cleanStatus = validStatuses.includes(String(status || '').toUpperCase())
            ? String(status).toUpperCase()
            : 'CONTACTED';

        const r = await pool.query(
            `UPDATE vattusolar_web_leads
             SET status = $1,
                 admin_note = COALESCE($2, admin_note),
                 handled_by = $3,
                 updated_at = CURRENT_TIMESTAMP
             WHERE lead_code = $4 OR CAST(id AS TEXT) = $4
             RETURNING *`,
            [
                cleanStatus,
                admin_note !== undefined ? String(admin_note).trim().slice(0, 1000) : null,
                staffName,
                leadCode
            ]
        );

        if (r.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy thông tin khách hàng!' });
        }

        await writeAuditLog(req, 'vattusolar_update_lead', {
            lead_code: r.rows[0].lead_code,
            status: cleanStatus
        });

        return res.json({
            success: true,
            message: `Đã cập nhật trạng thái chăm sóc cho khách ${r.rows[0].customer_name}!`,
            lead: r.rows[0]
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi cập nhật lead: ' + err.message });
    }
});

/**
 * DELETE /api/vattusolar-admin/leads/:leadCode
 */
adminRouter.delete('/leads/:leadCode', async (req, res) => {
    try {
        await ensureVattuSolarInboxTables();
        const leadCode = String(req.params.leadCode || '').trim();
        await pool.query(
            `DELETE FROM vattusolar_web_leads WHERE lead_code = $1 OR CAST(id AS TEXT) = $1`,
            [leadCode]
        );
        await writeAuditLog(req, 'vattusolar_delete_lead', { lead_code: leadCode });
        return res.json({ success: true, message: 'Đã xóa thông tin form khỏi hộp thư.' });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi xóa lead: ' + err.message });
    }
});

/**
 * GET /api/vattusolar-gateway/products/:skuOrId
 * Chi tiết 1 sản phẩm theo mã SKU hoặc ID (Chỉ trả trường Whitelist công khai)
 */
gatewayRouter.get('/products/:skuOrId', async (req, res) => {
    try {
        const config = req.vattuSolarConfig || await getVattuSolarConfig();
        const overrides = await getProductOverrides();
        const param = String(req.params.skuOrId || '').trim();
        if (!param) {
            return res.status(400).json({ success: false, message: 'Thiếu mã sản phẩm!' });
        }

        const isNumericId = /^\d+$/.test(param);
        const queryRes = await pool.query(
            `SELECT id, sku, product_name, category, brand, image_url, unit,
                    short_desc, description, doc_datasheet, doc_manual, doc_catalog,
                    retail_price, stock_qty
             FROM products
             WHERE ${isNumericId ? 'id = $1' : 'UPPER(TRIM(sku)) = UPPER(TRIM($1))'}
             LIMIT 1`,
            [isNumericId ? parseInt(param, 10) : param]
        );

        if (queryRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy sản phẩm!' });
        }

        const row = queryRes.rows[0];
        if (!isProductPublishedForVattuSolar(row, config, overrides)) {
            return res.status(404).json({ success: false, message: 'Sản phẩm hiện không hiển thị công khai!' });
        }

        const skuKey = String(row.sku || '').trim().toUpperCase();
        const ov = overrides[skuKey] || {};
        const product = sanitizePublicProduct(row, config, ov);

        return res.json({
            success: true,
            product
        });
    } catch (err) {
        return res.status(500).json({
            success: false,
            error: 'SERVER_ERROR',
            message: 'Lỗi truy xuất chi tiết sản phẩm.'
        });
    }
});

/**
 * POST /api/vattusolar-gateway/orders
 * Nhận đơn đặt hàng từ website vattusolar.com đẩy vào hộp thư vùng đệm `vattusolar_web_orders`.
 * Bảo mật bằng X-VattuSolar-Key + Rate Limit + Kiểm tra kích thước dữ liệu.
 * TUYỆT ĐỐI KHÔNG GHI VÀO BẢNG `orders` HAY TRỪ KHO `products` CỦA SUNGO ERP.
 */
gatewayRouter.post('/orders', async (req, res) => {
    try {
        await ensureVattuSolarInboxTables();
        const b = req.body || {};
        const customerName = String(b.customer_name || b.customerName || '').trim().slice(0, 200);
        const customerPhone = String(b.customer_phone || b.customerPhone || '').trim().replace(/\s+/g, '').slice(0, 40);

        if (!customerName || !customerPhone) {
            return res.status(400).json({
                success: false,
                message: 'Thiếu họ tên hoặc số điện thoại người đặt hàng!'
            });
        }

        const orderCode = sanitizeSafeIdentifier(b.order_code || b.id, 'VTS');
        const rawItems = Array.isArray(b.items) ? b.items.slice(0, 50) : [];
        const cleanItems = rawItems.map(it => ({
            sku: String(it.sku || it.productId || '').trim().replace(/[^A-Za-z0-9_\-\.]/g, '').slice(0, 60),
            product_name: String(it.product_name || it.productName || '').trim().slice(0, 200),
            unit: String(it.unit || 'Bộ').trim().slice(0, 30),
            quantity: Math.max(1, Math.min(10000, parseInt(it.quantity, 10) || 1)),
            unit_price: Math.max(0, Number(it.unit_price || it.unitPrice) || 0),
            total_price: Math.max(0, Number(it.total_price) || ((Number(it.unit_price || it.unitPrice) || 0) * (parseInt(it.quantity, 10) || 1))),
            is_wholesale: Boolean(it.is_wholesale || it.isWholesale)
        }));

        const totalAmount = Math.max(0, Number(b.total_amount || b.totalPrice) || cleanItems.reduce((s, i) => s + i.total_price, 0));
        const discountAmount = Math.max(0, Number(b.discount_amount || b.totalSavings) || 0);
        const ip = getClientIp(req);

        const r = await pool.query(
            `INSERT INTO vattusolar_web_orders (
                order_code, customer_name, customer_phone, customer_address, warehouse,
                need_vat, company_vat_name, vat_tax_id, shipping_method, payment_method,
                payment_status, order_status, total_amount, discount_amount, items_json,
                customer_note, source_ip
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'PENDING',$12,$13,$14,$15,$16)
             ON CONFLICT (order_code) DO UPDATE SET
                updated_at = CURRENT_TIMESTAMP
             RETURNING id, order_code, created_at`,
            [
                orderCode,
                customerName,
                customerPhone,
                String(b.customer_address || b.customerAddress || '').trim().slice(0, 500),
                String(b.warehouse || 'Kho TP.HCM (Thủ Đức)').trim().slice(0, 150),
                Boolean(b.need_vat || b.needVat),
                String(b.company_vat_name || b.companyVatName || '').trim().slice(0, 250) || null,
                String(b.vat_tax_id || b.vatTaxId || '').trim().slice(0, 60) || null,
                String(b.shipping_method || b.shippingMethod || 'Giao hàng / Chành xe').trim().slice(0, 150),
                String(b.payment_method || b.paymentMethod || 'cod').trim().slice(0, 50),
                String(b.payment_status || b.paymentStatus || 'unpaid').trim().slice(0, 40),
                totalAmount,
                discountAmount,
                JSON.stringify(cleanItems),
                String(b.note || b.customer_note || '').trim().slice(0, 1000) || null,
                ip
            ]
        );

        return res.json({
            success: true,
            message: 'Đã tiếp nhận đơn hàng vào hộp thư Quản Trị VattuSolar trên SUNGO ERP.',
            order_code: r.rows[0].order_code
        });
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: 'Lỗi tiếp nhận đơn hàng VattuSolar: ' + err.message
        });
    }
});

/**
 * POST /api/vattusolar-gateway/leads
 * Nhận thông tin khách điền form (Báo giá Combo, Liên hệ kỹ thuật, Đăng ký Đại lý B2B) từ vattusolar.com
 * Đẩy vào bảng vùng đệm `vattusolar_web_leads` hoàn toàn tách biệt với CRM chính.
 */
gatewayRouter.post('/leads', async (req, res) => {
    try {
        await ensureVattuSolarInboxTables();
        const b = req.body || {};
        const customerName = String(b.customer_name || b.full_name || b.name || 'Khách hàng VattuSolar').trim().slice(0, 200);
        const customerPhone = String(b.customer_phone || b.phone || '').trim().replace(/\s+/g, '').slice(0, 40);

        if (!customerPhone) {
            return res.status(400).json({
                success: false,
                message: 'Thiếu số điện thoại khách hàng!'
            });
        }

        const leadCode = sanitizeSafeIdentifier(b.lead_code || b.id, 'LEAD');
        const allowedLeadTypes = ['COMBO_QUOTE', 'TURNKEY_LEAD', 'EQUIPMENT_LEAD', 'WHOLESALE_REGISTER', 'CONTACT_FORM'];
        const rawType = String(b.lead_type || 'COMBO_QUOTE').toUpperCase().trim();
        const leadType = allowedLeadTypes.includes(rawType) ? rawType : 'COMBO_QUOTE';

        const detailsObj = typeof b.details === 'object' && b.details !== null ? b.details : {};
        const ip = getClientIp(req);

        const r = await pool.query(
            `INSERT INTO vattusolar_web_leads (
                lead_code, lead_type, customer_name, customer_phone, customer_email,
                region, company_name, role_title, monthly_bill, recommended_kwp,
                estimated_cost, solution_type, details_json, customer_message, status, source_ip
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'NEW',$15)
             ON CONFLICT (lead_code) DO UPDATE SET
                updated_at = CURRENT_TIMESTAMP
             RETURNING id, lead_code, created_at`,
            [
                leadCode,
                leadType,
                customerName,
                customerPhone,
                String(b.customer_email || b.email || '').trim().slice(0, 150) || null,
                String(b.region || 'Toàn quốc').trim().slice(0, 150),
                String(b.company_name || b.companyName || '').trim().slice(0, 250) || null,
                String(b.role_title || b.role || '').trim().slice(0, 150) || null,
                Math.max(0, Number(b.monthly_bill) || 0),
                Math.max(0, Number(b.recommended_kwp) || 0),
                Math.max(0, Number(b.estimated_cost) || 0),
                String(b.solution_type || '').trim().slice(0, 120) || null,
                JSON.stringify(detailsObj).slice(0, 8000),
                String(b.customer_message || b.note || b.notes || '').trim().slice(0, 2000) || null,
                ip
            ]
        );

        return res.json({
            success: true,
            message: 'Đã tiếp nhận thông tin khách hàng vào hộp thư VattuSolar.',
            lead_code: r.rows[0].lead_code
        });
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: 'Lỗi tiếp nhận form khách hàng: ' + err.message
        });
    }
});

module.exports = adminRouter;
module.exports.gatewayRouter = gatewayRouter;
module.exports.sanitizePublicProduct = sanitizePublicProduct;
module.exports.isProductPublishedForVattuSolar = isProductPublishedForVattuSolar;
module.exports.sanitizeSafeIdentifier = sanitizeSafeIdentifier;
module.exports.FORBIDDEN_SENSITIVE_FIELDS = FORBIDDEN_SENSITIVE_FIELDS;
module.exports.ALLOWED_PUBLIC_PRODUCT_FIELDS = ALLOWED_PUBLIC_PRODUCT_FIELDS;

