const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const pool = require('../config/database');

// Danh mục Sản phẩm dùng chung toàn Tập đoàn (pool.hq): Chi nhánh chỉ được XEM (GET), không được thêm/sửa/xóa sản phẩm gốc
router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const u = req.user || {};
    const activeCode = String(u.active_company_code || (req.company && req.company.code) || 'HQ').toUpperCase().trim();
    if (Boolean(u.is_holding_admin) || activeCode === 'HQ') return next();
    return res.status(403).json({
        success: false,
        error: 'Danh mục sản phẩm dùng chung toàn Tập đoàn — chỉ Hội sở mới có quyền thêm/sửa/xóa sản phẩm gốc!'
    });
});
const { recalculateOrdersByProduct } = require('../services/orderProfit.service');
const trashBin = require('../services/trashBin.service');
const warehousePricing = require('../services/warehousePricing.service');
const productAccountingInfer = require('../services/productAccountingInfer.service');

const STRICT_ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'GIÁM ĐỐC', 'QUẢN TRỊ VIÊN'];
function isStrictAdminRole(role) {
    return STRICT_ADMIN_ROLES.includes(String(role || '').toUpperCase().trim());
}

// Đảm bảo Unique Index, cột mở rộng hình ảnh/tài liệu và bảng Kho Tài Liệu Danh Mục (product_category_docs)
(async () => {
    try {
        await pool.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS idx_products_upper_sku ON products (UPPER(TRIM(sku)));
            CREATE UNIQUE INDEX IF NOT EXISTS idx_products_sku ON products (sku);
            ALTER TABLE products ALTER COLUMN wholesale_price SET DEFAULT 0;
            ALTER TABLE products ALTER COLUMN wholesale_price DROP NOT NULL;
            ALTER TABLE products ALTER COLUMN unit SET DEFAULT 'Bộ';
            ALTER TABLE products ALTER COLUMN category SET DEFAULT 'Khác';
            ALTER TABLE products ALTER COLUMN retail_price SET DEFAULT 0;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS desc_images JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS guide_images JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS project_images JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS extra_docs JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS cocq_files JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS datasheet_files JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS catalog_files JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS manual_files JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS supplier_stocks JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS warehouse_prices JSONB DEFAULT '{}'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS accounting_names JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS import_sources JSONB DEFAULT '[]'::jsonb;

            UPDATE products SET cocq_files = jsonb_build_array(doc_cocq)
            WHERE (cocq_files IS NULL OR jsonb_array_length(cocq_files) = 0) AND COALESCE(TRIM(doc_cocq), '') <> '';
            UPDATE products SET datasheet_files = jsonb_build_array(doc_datasheet)
            WHERE (datasheet_files IS NULL OR jsonb_array_length(datasheet_files) = 0) AND COALESCE(TRIM(doc_datasheet), '') <> '';
            UPDATE products SET catalog_files = jsonb_build_array(doc_catalog)
            WHERE (catalog_files IS NULL OR jsonb_array_length(catalog_files) = 0) AND COALESCE(TRIM(doc_catalog), '') <> '';
            UPDATE products SET manual_files = jsonb_build_array(doc_manual)
            WHERE (manual_files IS NULL OR jsonb_array_length(manual_files) = 0) AND COALESCE(TRIM(doc_manual), '') <> '';

            CREATE TABLE IF NOT EXISTS product_category_docs (
                id SERIAL PRIMARY KEY,
                title VARCHAR(255) NOT NULL,
                category VARCHAR(255) NOT NULL DEFAULT 'Tất cả / Dùng chung',
                extra_categories JSONB DEFAULT '[]'::jsonb,
                doc_group VARCHAR(64) NOT NULL DEFAULT 'PRICE_LIST',
                file_url TEXT NOT NULL DEFAULT '',
                media_urls JSONB DEFAULT '[]'::jsonb,
                file_name VARCHAR(255) DEFAULT '',
                description TEXT DEFAULT '',
                is_pinned BOOLEAN DEFAULT FALSE,
                sort_order INT DEFAULT 0,
                created_by VARCHAR(100) DEFAULT '',
                created_at TIMESTAMPTZ DEFAULT NOW(),
                updated_at TIMESTAMPTZ DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_product_category_docs_cat ON product_category_docs (category);
            CREATE INDEX IF NOT EXISTS idx_product_category_docs_group ON product_category_docs (doc_group);
        `);

        // Seed Bảng giá Biến tần bơm NLMT 2026 nếu chưa có trong kho tài liệu danh mục
        const seedUrl = 'https://storage.googleapis.com/sungo-erp-uploads/category_docs/1792132493993_Bang_Gia_Bien_Tan_Bom_Nang_Luong_Mat_Troi_SUNGO_2026.pdf';
        const existSeed = await pool.query('SELECT id FROM product_category_docs WHERE file_url = $1 LIMIT 1', [seedUrl]);
        if (existSeed.rows.length === 0) {
            await pool.query(
                `INSERT INTO product_category_docs (title, category, extra_categories, doc_group, file_url, media_urls, file_name, description, is_pinned, created_by)
                 VALUES ($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7, $8, true, 'Admin')`,
                [
                    'Bảng Giá Biến Tần Bơm Năng Lượng Mặt Trời SUNGO 2026 (Voltique & Solpump)',
                    'Biến Tần Bơm Năng Lượng',
                    JSON.stringify(['Voltique', 'Bơm Hỏa Tiễn Năng Lượng', 'Bơm Năng Lượng DC', 'Động Cơ & Thiết Bị Bơm']),
                    'PRICE_LIST',
                    seedUrl,
                    JSON.stringify([seedUrl]),
                    'Bang_Gia_Bien_Tan_Bom_Nang_Luong_Mat_Troi_SUNGO_2026.pdf',
                    'Bảng giá vật tư biến tần bơm năng lượng mặt trời 1 pha / 3 pha Voltique & Solpump 2026 (Đã bao gồm VAT).'
                ]
            );
        }
    } catch (e) {
        console.warn('Init products & category_docs schema warning:', e.message);
    }
})();

function normalizeJsonArray(val) {
    if (!val) return [];
    if (Array.isArray(val)) return val;
    if (typeof val === 'string') {
        try {
            const parsed = JSON.parse(val);
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            return [];
        }
    }
    return [];
}

function normalizeUrlList(arrInput, singleFallback = '') {
    const rawArr = normalizeJsonArray(arrInput);
    const out = [];
    for (const item of rawArr) {
        const u = typeof item === 'string' ? item.trim() : (item && item.url ? String(item.url).trim() : '');
        if (u && !out.includes(u)) out.push(u);
    }
    if (out.length === 0 && singleFallback) {
        const s = String(singleFallback).trim();
        if (s) out.push(s);
    }
    return out;
}

function normalizeSupplierStocks(rawInput, { canEditCost = false, prevEntries = [] } = {}) {
    const rawArr = normalizeJsonArray(rawInput);
    const prevArr = normalizeJsonArray(prevEntries);
    const prevById = new Map();
    const prevByName = new Map();
    for (const pe of prevArr) {
        if (!pe || typeof pe !== 'object') continue;
        const pid = pe.supplier_id !== undefined && pe.supplier_id !== null && String(pe.supplier_id).trim() !== ''
            ? parseInt(pe.supplier_id, 10)
            : null;
        const pName = String(pe.supplier_name || '').trim().toLowerCase();
        if (pid && !isNaN(pid) && !prevById.has(pid)) prevById.set(pid, pe);
        if (pName && !prevByName.has(pName)) prevByName.set(pName, pe);
    }

    const nowIso = new Date().toISOString();
    const out = [];
    for (const item of rawArr) {
        if (!item || typeof item !== 'object') continue;
        const rawSid = item.supplier_id;
        const parsedSid = (rawSid !== undefined && rawSid !== null && String(rawSid).trim() !== '')
            ? parseInt(rawSid, 10)
            : null;
        const supplier_id = (parsedSid && !isNaN(parsedSid) && parsedSid > 0) ? parsedSid : null;
        const supplier_name = String(item.supplier_name || '').trim();
        const location = String(item.location || '').trim();
        const note = String(item.note || '').trim();
        const rawQty = parseFloat(item.qty);
        const qty = isNaN(rawQty) ? 0 : Math.max(0, Number(rawQty.toFixed(4)));

        // Bỏ qua các dòng rỗng hoàn toàn
        if (!supplier_name && !location && qty <= 0) continue;

        let import_price = null;
        if (canEditCost) {
            if (item.import_price !== undefined && item.import_price !== null && String(item.import_price).trim() !== '') {
                const parsedPrice = parseFloat(String(item.import_price).replace(/[^0-9.]/g, ''));
                if (!isNaN(parsedPrice) && parsedPrice >= 0) {
                    import_price = Math.round(parsedPrice);
                }
            }
        } else {
            // Bảo toàn giá nhập NCC cũ nếu user không có quyền sửa giá vốn
            const matchedPrev = (supplier_id && prevById.get(supplier_id)) || prevByName.get(supplier_name.toLowerCase());
            if (matchedPrev && matchedPrev.import_price !== undefined && matchedPrev.import_price !== null) {
                import_price = matchedPrev.import_price;
            }
        }

        const rawPriceDelta = item.price_delta !== undefined && item.price_delta !== null && String(item.price_delta).trim() !== ''
            ? parseFloat(String(item.price_delta).replace(/[^0-9.-]/g, ''))
            : null;
        const price_delta = (rawPriceDelta !== null && !isNaN(rawPriceDelta) && Math.round(rawPriceDelta) !== 0)
            ? Math.round(rawPriceDelta)
            : null;

        const supTierPrices = {};
        for (const col of ['retail_price', 'price_2', 'price_3', 'price_4', 'price_5', 'price_6']) {
            if (item[col] !== undefined && item[col] !== null && String(item[col]).trim() !== '') {
                const pv = parseFloat(String(item[col]).replace(/[^0-9.]/g, ''));
                if (!isNaN(pv) && pv > 0) supTierPrices[col] = Math.round(pv);
            }
        }

        out.push({
            supplier_id,
            supplier_name: supplier_name || (location ? `Kho NCC ${location}` : 'Nhà cung cấp'),
            location,
            qty,
            import_price,
            ...(price_delta !== null ? { price_delta } : {}),
            ...supTierPrices,
            note,
            updated_at: item.updated_at || nowIso
        });
    }
    return out;
}

function sumSupplierStocksQty(entries) {
    return Number(
        (Array.isArray(entries) ? entries : []).reduce((sum, e) => sum + (Math.max(0, parseFloat(e?.qty) || 0)), 0).toFixed(4)
    );
}

function stripSupplierStocksCost(rawEntries) {
    const arr = normalizeJsonArray(rawEntries);
    return arr.map(e => {
        if (!e || typeof e !== 'object') return e;
        const copy = { ...e };
        delete copy.import_price;
        return copy;
    });
}

// ========================================================
// BỘ NHỚ ĐỆM RAM SERVER (IN-MEMORY CACHE) CHO PRODUCTS
// Tiết kiệm ~440 MB Egress Supabase / tuần & tăng tốc mở trang gấp 10 lần
// ========================================================
const productsCacheByCompany = new Map(); // companyCode -> { rows, ts }
const PRODUCTS_CACHE_TTL_MS = 60 * 1000; // 60 giây

function getProductsCacheKey() {
    const ctx = pool && typeof pool.getCompanyContext === 'function' ? pool.getCompanyContext() : null;
    return (ctx && ctx.code) ? String(ctx.code).toUpperCase() : 'HQ';
}

function invalidateProductCache(companyCode) {
    if (companyCode === '*') {
        productsCacheByCompany.clear();
    } else if (companyCode) {
        productsCacheByCompany.delete(String(companyCode).toUpperCase());
    } else {
        productsCacheByCompany.delete(getProductsCacheKey());
    }
}

// Các vai trò mặc định có toàn quyền xem và sửa giá vốn nhập hàng
const FULL_COST_ROLES = [
    'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'GIÁM ĐỐC', 'QUẢN TRỊ VIÊN',
    'KE_TOAN', 'KE_TOAN_TRUONG',
    'THU_MUA',
    'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD',
    'KHO', 'THU_KHO', 'NHAN_VIEN_KHO', 'WAREHOUSE'
];

async function checkUserCostPermission(req) {
    if (!req.user) return { canViewCost: false, canEditCost: false };
    const role = String(req.user.role || '').toUpperCase().trim();
    if (FULL_COST_ROLES.includes(role)) {
        return { canViewCost: true, canEditCost: true };
    }

    let customMods = req.user.custom_modules;
    if (!customMods && req.user.id && pool && typeof pool.query === 'function') {
        try {
            const uRes = await pool.query("SELECT custom_modules FROM users WHERE id = $1", [req.user.id]);
            if (uRes.rows.length > 0) {
                const raw = uRes.rows[0].custom_modules;
                customMods = Array.isArray(raw) ? raw : (typeof raw === 'string' ? JSON.parse(raw) : []);
            }
        } catch (e) {
            customMods = [];
        }
    }
    if (!Array.isArray(customMods)) customMods = [];

    // Khóa cấm tường minh
    if (customMods.includes('cost-price:NONE') || customMods.includes('admin-products:NONE')) {
        return { canViewCost: false, canEditCost: false };
    }

    // Phân quyền sửa giá vốn
    const hasEditPerm = customMods.some(m => 
        ['admin-products:EDIT', 'admin-products', 'cost-price:EDIT', 'cost-price', 'product-cost:EDIT', 'product-cost', 'admin-products:COST', 'admin-products:COST_EDIT', 'sua-gia-von'].includes(m)
    );
    if (hasEditPerm) {
        return { canViewCost: true, canEditCost: true };
    }

    // Phân quyền chỉ xem giá vốn
    const hasViewPerm = customMods.some(m => 
        ['cost-price:VIEW', 'product-cost:VIEW', 'admin-products:COST_VIEW', 'xem-gia-von'].includes(m)
    );
    if (hasViewPerm) {
        return { canViewCost: true, canEditCost: false };
    }

    return { canViewCost: false, canEditCost: false };
}

const DEFAULT_PRODUCT_EDIT_ROLES = [
    'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'GIÁM ĐỐC', 'TONG_GIAM_DOC', 'DIRECTOR', 'QUẢN TRỊ VIÊN',
    'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'THU_MUA'
];

async function checkUserProductEditPermission(req) {
    if (!req.user) return false;
    const role = String(req.user.role || '').toUpperCase().trim();
    if (isStrictAdminRole(role)) return true;

    let customMods = req.user.custom_modules;
    if (!customMods && req.user.id && pool && typeof pool.query === 'function') {
        try {
            const uRes = await pool.query('SELECT custom_modules FROM users WHERE id = $1', [req.user.id]);
            if (uRes.rows.length > 0) {
                const raw = uRes.rows[0].custom_modules;
                customMods = Array.isArray(raw) ? raw : (typeof raw === 'string' ? JSON.parse(raw) : []);
            }
        } catch (e) {
            customMods = [];
        }
    }
    if (!Array.isArray(customMods)) customMods = [];

    if (customMods.includes('admin-products:NONE') || customMods.includes('admin-products:VIEW')) {
        return false;
    }
    if (customMods.includes('admin-products:EDIT') || customMods.includes('admin-products')) {
        return true;
    }
    if (DEFAULT_PRODUCT_EDIT_ROLES.includes(role)) {
        return true;
    }

    // Kiểm tra thêm cấu hình role_permissions động trong system_settings (nếu Admin cấp quyền sửa cho vai trò này)
    try {
        const sRes = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'role_permissions' LIMIT 1");
        if (sRes.rows.length > 0 && sRes.rows[0].setting_value) {
            const rp = typeof sRes.rows[0].setting_value === 'string'
                ? JSON.parse(sRes.rows[0].setting_value)
                : sRes.rows[0].setting_value;
            const rolePerms = rp && rp[role];
            if (rolePerms && (rolePerms['*'] === 'EDIT' || rolePerms['admin-products'] === 'EDIT')) {
                return true;
            }
        }
    } catch (_) {}

    return false;
}

router.get('/', async (req, res) => {
    try {
        const isPos = req.query.pos === '1' || req.query.compact === '1';
        const activeCompanyCode = String((req.user && req.user.active_company_code) || (req.company && req.company.code) || 'HQ').toUpperCase().trim();
        const isBranchNonHqAdmin = !Boolean(req.user && req.user.is_holding_admin) && activeCompanyCode !== 'HQ';
        const { canViewCost: rawCanViewCost } = await checkUserCostPermission(req);
        // Chi nhánh (kể cả Giám đốc chi nhánh) tuyệt đối không được xem Giá Vốn gốc nhập hàng của Hội sở
        const canViewCost = isBranchNonHqAdmin ? false : rawCanViewCost;

        const now = Date.now();
        const pCacheKey = getProductsCacheKey();
        const pCached = productsCacheByCompany.get(pCacheKey);
        let allRows = pCached ? pCached.rows : null;

        // Nếu cache chưa có hoặc đã quá 60s thì truy vấn CSDL của Shop đang chọn
        if (!allRows || (now - pCached.ts > PRODUCTS_CACHE_TTL_MS)) {
            const result = await pool.query('SELECT * FROM products ORDER BY id DESC');
            allRows = result.rows;
            productsCacheByCompany.set(pCacheKey, { rows: allRows, ts: now });
        }

        let rows;
        if (!req.user) {
            // =========================================================================
            // BẢO MẬT: TRUY CẬP CÔNG KHAI / TRA CỨU BẢO HÀNH (KHÔNG CÓ TOKEN NHÂN VIÊN)
            // =========================================================================
            // Chỉ trả danh sách trắng (whitelist) tối thiểu phục vụ gợi ý tra cứu:
            // id, sku, product_name, category, unit, image_url.
            // TUYỆT ĐỐI KHÔNG LỘ BẤT KỲ CỘT GIÁ NÀO (retail_price, wholesale_price, price_2..6, import_price, price_vip*)
            // VÀ KHÔNG LỘ THÔNG TIN NỘI BỘ (bin_location, accounting_code/name, stocks, suppliers, tenant...)
            rows = allRows.map(p => ({
                id: p.id,
                sku: p.sku || '',
                product_name: p.product_name || '',
                category: p.category || '',
                unit: p.unit || 'Bộ',
                image_url: p.image_url || ''
            }));
            return res.json({ success: true, data: rows });
        }

        if (isPos) {
            rows = allRows.map(p => ({
                id: p.id,
                sku: p.sku,
                product_name: p.product_name,
                category: p.category,
                category_id: p.category_id,
                category_ids: p.category_ids || [],
                retail_price: p.retail_price,
                price_2: p.price_2,
                price_3: p.price_3,
                price_4: p.price_4,
                price_5: p.price_5,
                price_6: p.price_6,
                stock_qty: p.stock_qty,
                virtual_stock: p.virtual_stock,
                stocks: p.stocks || {},
                supplier_stocks: normalizeJsonArray(p.supplier_stocks),
                warehouse_prices: warehousePricing.parseJsonObj(p.warehouse_prices),
                unit: p.unit,
                image_url: p.image_url,
                description: p.description
            }));
        } else {
            rows = allRows.map(p => {
                const r = {
                    ...p,
                    supplier_stocks: normalizeJsonArray(p.supplier_stocks),
                    warehouse_prices: warehousePricing.parseJsonObj(p.warehouse_prices),
                    accounting_names: productAccountingInfer.normalizeAccountingNamesArray(p.accounting_names),
                    import_sources: productAccountingInfer.normalizeImportSourcesArray(p.import_sources)
                };
                // Dọn sạch các cột rác cũ price_vip1..price_vip5 không còn sử dụng
                delete r.price_vip1;
                delete r.price_vip2;
                delete r.price_vip3;
                delete r.price_vip4;
                delete r.price_vip5;
                return r;
            });
        }

        // Khi đang làm việc ở Chi nhánh / Công ty con (kể cả Admin Hội sở chuyển sang chi nhánh):
        // luôn gắn sẵn branch_cost_tier & branch_cost_price đúng cấp giá Hội sở cấp cho chi nhánh đó
        // để báo giá BOQ / tính lợi nhuận của chi nhánh luôn phản ánh đúng giá gốc của chi nhánh.
        const isActiveBranchWorkspace = Boolean(req.company && !req.company.is_hq);
        const activeBranchCostTier = isActiveBranchWorkspace
            ? ((Number(req.company && req.company.cost_price_tier) >= 2 && Number(req.company && req.company.cost_price_tier) <= 6)
                ? Number(req.company.cost_price_tier)
                : 6)
            : null;
        if (activeBranchCostTier) {
            const tierKey = `price_${activeBranchCostTier}`;
            rows.forEach(r => {
                r.branch_cost_tier = activeBranchCostTier;
                r.branch_cost_price = Math.max(0, Math.round(parseFloat(r[tierKey]) || 0));
            });
        }

        // Bảo vệ bí mật kinh doanh: Chỉ cho phép Admin/Kế toán/Thu mua Hội sở xem giá vốn nhập hàng gốc
        if (!canViewCost) {
            const branchCostTier = isBranchNonHqAdmin ? activeBranchCostTier : null;
            rows.forEach(r => {
                if (branchCostTier) {
                    const tierKey = `price_${branchCostTier}`;
                    r.branch_cost_tier = branchCostTier;
                    r.branch_cost_price = Math.max(0, Math.round(parseFloat(r[tierKey]) || 0));
                    // Ẩn các cấp giá thấp hơn (rẻ hơn) cấp Hội sở cấp cho chi nhánh
                    for (let t = branchCostTier + 1; t <= 6; t++) {
                        delete r[`price_${t}`];
                    }
                }
                delete r.import_price;
                delete r.cost_price;
                if (isBranchNonHqAdmin) delete r.wholesale_price;
                if (Array.isArray(r.supplier_stocks)) {
                    r.supplier_stocks = stripSupplierStocksCost(r.supplier_stocks);
                }
                if (r.warehouse_prices && typeof r.warehouse_prices === 'object') {
                    r.warehouse_prices = warehousePricing.stripWarehousePricesCost(r.warehouse_prices);
                }
                if (Array.isArray(r.accounting_names)) {
                    r.accounting_names = productAccountingInfer.stripCostFromAccountingNames(r.accounting_names);
                }
                if (Array.isArray(r.import_sources)) {
                    r.import_sources = productAccountingInfer.stripCostFromImportSources(r.import_sources);
                }
            });
        }
        res.json({ success: true, data: rows });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Endpoint BATCH / BULK IMPORT SIÊU TỐC CHO EXCEL & QUICK UPLOAD
router.post('/bulk', async (req, res) => {
    const client = await pool.connect();
    try {
        const { items, allowOverwrite } = req.body;
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, error: 'Danh sách sản phẩm trống!' });
        }

        // Kiểm tra trùng mã SKU ngay trong nội bộ file Excel tải lên
        const seenInFile = new Map();
        const fileInternalDups = [];
        for (let i = 0; i < items.length; i++) {
            const s = String(items[i]?.sku || '').trim().toUpperCase();
            const nm = String(items[i]?.product_name || '').trim();
            if (!s || !nm) continue;
            if (seenInFile.has(s)) {
                fileInternalDups.push(`"${s}" ("${seenInFile.get(s)}" và "${nm}")`);
            } else {
                seenInFile.set(s, nm);
            }
        }
        if (fileInternalDups.length > 0) {
            return res.status(400).json({
                success: false,
                isDuplicateError: true,
                error: `⚠️ Phát hiện ${fileInternalDups.length} mã SKU bị trùng lặp ngay trong file tải lên: ${fileInternalDups.slice(0, 5).join('; ')}. Vui lòng kiểm tra lại mã SKU trước khi nạp!`
            });
        }

        // Kiểm tra trùng mã SKU hoặc ID với sản phẩm đã có trong CSDL (chặn ghi đè sản phẩm khác tên nếu chưa xác nhận)
        const incomingSkus = Array.from(seenInFile.keys());
        if (incomingSkus.length > 0 && !allowOverwrite) {
            const existingRes = await client.query(
                `SELECT id, UPPER(TRIM(sku)) AS clean_sku, sku, product_name FROM products WHERE UPPER(TRIM(sku)) = ANY($1)`,
                [incomingSkus]
            );
            if (existingRes.rows.length > 0) {
                const conflicts = existingRes.rows.map(r => {
                    const newName = seenInFile.get(r.clean_sku) || '';
                    return `• SKU "${r.sku}" (ID #${r.id}): Đang là "${r.product_name}" ↔ File mới là "${newName}"`;
                });
                return res.status(409).json({
                    success: false,
                    isDuplicateError: true,
                    duplicatesCount: existingRes.rows.length,
                    duplicates: existingRes.rows,
                    error: `⚠️ Cảnh báo trùng ${existingRes.rows.length} mã SKU đã tồn tại trên hệ thống:\n${conflicts.slice(0, 8).join('\n')}${conflicts.length > 8 ? `\n...và ${conflicts.length - 8} mã khác.` : ''}\n\nHệ thống đã chặn tự động thay thế để bảo vệ dữ liệu đơn hàng & báo cáo!`
                });
            }
        }

        await client.query('BEGIN');

        let insertedCount = 0;
        let updatedCount = 0;

        const { canEditCost } = await checkUserCostPermission(req);

        for (const item of items) {
            const sku = String(item.sku || '').trim().toUpperCase();
            const productName = String(item.product_name || '').trim();
            if (!sku || !productName) continue;

            const category = item.category || 'Khác';
            const categoryId = item.category_id ? parseInt(item.category_id) : null;
            const description = item.description || '';
            const binLocation = item.bin_location || '';
            const stocks = typeof item.stocks === 'object' ? JSON.stringify(item.stocks) : (item.stocks || '{}');
            const imageUrl = item.image_url || '';
            const docCocq = item.doc_cocq || '';
            const docDatasheet = item.doc_datasheet || '';
            const docCatalog = item.doc_catalog || '';
            const docManual = item.doc_manual || '';
            const importPrice = canEditCost ? (parseFloat(item.import_price) || 0) : 0;
            const retailPrice = parseFloat(item.retail_price) || 0;
            const price2 = parseFloat(item.price_2) || 0;
            const price3 = parseFloat(item.price_3) || 0;
            const price4 = parseFloat(item.price_4) || 0;
            const price5 = parseFloat(item.price_5) || 0;
            const price6 = parseFloat(item.price_6) || 0;
            const stockQty = parseInt(item.stock_qty) || 0;
            const virtualStock = parseInt(item.virtual_stock) || 0;
            const unit = item.unit || 'Bộ';
            const accountingCode = item.accounting_code || sku;
            const accountingName = item.accounting_name || productName;
            const vatRate = item.vat_rate !== undefined && item.vat_rate !== null ? parseFloat(item.vat_rate) : 10;

            const upsertQuery = `
                INSERT INTO products (
                    sku, product_name, category, category_id, description, bin_location, 
                    stocks, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual, 
                    import_price, retail_price, price_2, price_3, price_4, price_5, price_6, 
                    stock_qty, virtual_stock, unit, accounting_code, accounting_name, vat_rate
                ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25
                )
                ON CONFLICT (sku) DO UPDATE SET
                    product_name = EXCLUDED.product_name,
                    category = CASE WHEN EXCLUDED.category <> 'Khác' THEN EXCLUDED.category ELSE products.category END,
                    category_id = COALESCE(EXCLUDED.category_id, products.category_id),
                    description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE products.description END,
                    bin_location = CASE WHEN EXCLUDED.bin_location <> '' THEN EXCLUDED.bin_location ELSE products.bin_location END,
                    stocks = CASE WHEN EXCLUDED.stocks <> '{}'::jsonb THEN EXCLUDED.stocks ELSE products.stocks END,
                    image_url = CASE WHEN EXCLUDED.image_url <> '' THEN EXCLUDED.image_url ELSE products.image_url END,
                    doc_cocq = CASE WHEN EXCLUDED.doc_cocq <> '' THEN EXCLUDED.doc_cocq ELSE products.doc_cocq END,
                    doc_datasheet = CASE WHEN EXCLUDED.doc_datasheet <> '' THEN EXCLUDED.doc_datasheet ELSE products.doc_datasheet END,
                    doc_catalog = CASE WHEN EXCLUDED.doc_catalog <> '' THEN EXCLUDED.doc_catalog ELSE products.doc_catalog END,
                    doc_manual = CASE WHEN EXCLUDED.doc_manual <> '' THEN EXCLUDED.doc_manual ELSE products.doc_manual END,
                    import_price = CASE WHEN EXCLUDED.import_price > 0 THEN EXCLUDED.import_price ELSE products.import_price END,
                    retail_price = CASE WHEN EXCLUDED.retail_price > 0 THEN EXCLUDED.retail_price ELSE products.retail_price END,
                    price_2 = CASE WHEN EXCLUDED.price_2 > 0 THEN EXCLUDED.price_2 ELSE products.price_2 END,
                    price_3 = CASE WHEN EXCLUDED.price_3 > 0 THEN EXCLUDED.price_3 ELSE products.price_3 END,
                    price_4 = CASE WHEN EXCLUDED.price_4 > 0 THEN EXCLUDED.price_4 ELSE products.price_4 END,
                    price_5 = CASE WHEN EXCLUDED.price_5 > 0 THEN EXCLUDED.price_5 ELSE products.price_5 END,
                    price_6 = CASE WHEN EXCLUDED.price_6 > 0 THEN EXCLUDED.price_6 ELSE products.price_6 END,
                    stock_qty = EXCLUDED.stock_qty,
                    virtual_stock = EXCLUDED.virtual_stock,
                    unit = COALESCE(EXCLUDED.unit, products.unit),
                    accounting_code = COALESCE(EXCLUDED.accounting_code, products.accounting_code),
                    accounting_name = COALESCE(EXCLUDED.accounting_name, products.accounting_name),
                    vat_rate = COALESCE(EXCLUDED.vat_rate, products.vat_rate)
                RETURNING (xmax = 0) AS is_inserted;
            `;

            const queryRes = await client.query(upsertQuery, [
                sku, productName, category, categoryId, description, binLocation,
                stocks, imageUrl, docCocq, docDatasheet, docCatalog, docManual,
                importPrice, retailPrice, price2, price3, price4, price5, price6,
                stockQty, virtualStock, unit, accountingCode, accountingName, vatRate
            ]);

            if (queryRes.rows[0]?.is_inserted) {
                insertedCount++;
            } else {
                updatedCount++;
            }
        }

        await client.query('COMMIT');
        invalidateProductCache();
        res.json({
            success: true,
            total: insertedCount + updatedCount,
            inserted: insertedCount,
            updated: updatedCount,
            message: `Đã xử lý thành công ${insertedCount + updatedCount} thiết bị (Thêm mới: ${insertedCount}, Cập nhật: ${updatedCount})!`
        });
    } catch (err) {
        await client.query('ROLLBACK');
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// ========================================================
// KHO TÀI LIỆU DÙNG CHUNG THEO DANH MỤC / THƯƠNG HIỆU (product_category_docs)
// ========================================================
router.get('/category-docs', async (req, res) => {
    try {
        const { category, doc_group } = req.query;
        let sql = `SELECT * FROM product_category_docs WHERE 1=1`;
        const params = [];
        if (category && category !== 'ALL') {
            params.push(String(category).trim());
            sql += ` AND (LOWER(category) = LOWER($${params.length}) OR category = 'Tất cả / Dùng chung' OR extra_categories @> to_jsonb($${params.length}::text))`;
        }
        if (doc_group && doc_group !== 'ALL') {
            params.push(String(doc_group).trim());
            sql += ` AND doc_group = $${params.length}`;
        }
        sql += ` ORDER BY is_pinned DESC, sort_order ASC, id DESC`;
        const result = await pool.query(sql, params);
        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/category-docs', async (req, res) => {
    try {
        const { title, category, extra_categories, doc_group, file_url, media_urls, file_name, description, is_pinned } = req.body || {};
        const cleanTitle = String(title || '').trim();
        const cleanUrl = String(file_url || '').trim();
        const cleanMedia = normalizeJsonArray(media_urls);
        if (!cleanTitle) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập Tên tài liệu!' });
        }
        const primaryUrl = cleanUrl || (cleanMedia[0] && (typeof cleanMedia[0] === 'string' ? cleanMedia[0] : cleanMedia[0].url)) || '';
        if (!primaryUrl && cleanMedia.length === 0) {
            return res.status(400).json({ success: false, error: 'Vui lòng tải file/ảnh hoặc dán đường dẫn tài liệu!' });
        }
        const finalMedia = cleanMedia.length > 0 ? cleanMedia : [primaryUrl];
        const cleanExtraCats = normalizeJsonArray(extra_categories);
        const createdBy = req.user?.full_name || req.user?.username || 'Nhân viên';

        const result = await pool.query(
            `INSERT INTO product_category_docs (
                title, category, extra_categories, doc_group, file_url, media_urls, file_name, description, is_pinned, created_by
            ) VALUES ($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7, $8, $9, $10)
            RETURNING *`,
            [
                cleanTitle,
                String(category || 'Tất cả / Dùng chung').trim(),
                JSON.stringify(cleanExtraCats),
                String(doc_group || 'PRICE_LIST').trim(),
                primaryUrl,
                JSON.stringify(finalMedia),
                String(file_name || '').trim(),
                String(description || '').trim(),
                Boolean(is_pinned),
                createdBy
            ]
        );
        res.json({ success: true, data: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put('/category-docs/:id', async (req, res) => {
    try {
        const { title, category, extra_categories, doc_group, file_url, media_urls, file_name, description, is_pinned } = req.body || {};
        const cleanTitle = String(title || '').trim();
        if (!cleanTitle) {
            return res.status(400).json({ success: false, error: 'Tên tài liệu không được để trống!' });
        }
        const cleanMedia = normalizeJsonArray(media_urls);
        const cleanUrl = String(file_url || '').trim() || (cleanMedia[0] && (typeof cleanMedia[0] === 'string' ? cleanMedia[0] : cleanMedia[0].url)) || '';
        const finalMedia = cleanMedia.length > 0 ? cleanMedia : (cleanUrl ? [cleanUrl] : []);
        const cleanExtraCats = normalizeJsonArray(extra_categories);

        const result = await pool.query(
            `UPDATE product_category_docs SET
                title = $1,
                category = $2,
                extra_categories = $3::jsonb,
                doc_group = $4,
                file_url = $5,
                media_urls = $6::jsonb,
                file_name = $7,
                description = $8,
                is_pinned = $9,
                updated_at = NOW()
             WHERE id = $10
             RETURNING *`,
            [
                cleanTitle,
                String(category || 'Tất cả / Dùng chung').trim(),
                JSON.stringify(cleanExtraCats),
                String(doc_group || 'PRICE_LIST').trim(),
                cleanUrl,
                JSON.stringify(finalMedia),
                String(file_name || '').trim(),
                String(description || '').trim(),
                Boolean(is_pinned),
                req.params.id
            ]
        );
        if (!result.rows.length) {
            return res.status(404).json({ success: false, error: 'Tài liệu không tồn tại!' });
        }
        res.json({ success: true, data: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.delete('/category-docs/:id', async (req, res) => {
    try {
        const docRes = await pool.query('SELECT * FROM product_category_docs WHERE id = $1', [req.params.id]);
        if (docRes.rows.length > 0) {
            const doc = docRes.rows[0];
            await trashBin.moveToTrash(pool, {
                entity_type: 'PROJECT_DOC',
                entity_label: 'Hồ sơ dự án / Tài liệu kỹ thuật',
                original_id: doc.id,
                item_code: doc.doc_type || 'DOC',
                item_title: doc.title || doc.file_name || ('Tài liệu #' + doc.id),
                item_subtitle: `Danh mục: ${doc.category_name || doc.category_id || 'Chung'}`,
                amount: 0,
                source_module: 'admin-products',
                req,
                payload: { sub_type: 'PRODUCT_CATEGORY_DOC', doc }
            });
        }
        await pool.query('DELETE FROM product_category_docs WHERE id = $1', [req.params.id]);
        res.json({ success: true, trashed: true, message: '🗑️ Đã chuyển tài liệu vào Thùng Rác chờ Giám đốc duyệt!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/', async (req, res) => {
    try {
        const { sku, product_name, category, category_id, category_ids: rawCatIds, description, bin_location, stocks, supplier_stocks: rawSupplierStocks, warehouse_prices: rawWarehousePrices, accounting_names: rawAccountingNames, import_sources: rawImportSources, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual, cocq_files, datasheet_files, catalog_files, manual_files, desc_images, guide_images, project_images, extra_docs, import_price, retail_price, price_2, price_3, price_4, price_5, price_6, stock_qty, virtual_stock, unit, accounting_code, accounting_name, vat_rate } = req.body;
        
        const cleanSku = String(sku || '').trim().toUpperCase();
        const cleanName = String(product_name || '').trim();
        if (!cleanSku || !cleanName) {
            return res.status(400).json({ success: false, error: 'Mã SKU và Tên thiết bị không được để trống!' });
        }

        // 1. Chặn tuyệt đối nếu truyền ID trùng với thiết bị đã có
        if (req.body.id !== undefined && req.body.id !== null && String(req.body.id).trim() !== '') {
            const reqIdNum = parseInt(req.body.id, 10);
            if (!isNaN(reqIdNum)) {
                const idCheck = await pool.query(
                    'SELECT id, sku, product_name FROM products WHERE id = $1 LIMIT 1',
                    [reqIdNum]
                );
                if (idCheck.rows.length > 0) {
                    return res.status(400).json({
                        success: false,
                        isDuplicateError: true,
                        error: `⚠️ Trùng ID thiết bị! ID #${reqIdNum} đã tồn tại trên sản phẩm "${idCheck.rows[0].product_name}" (SKU: ${idCheck.rows[0].sku}). Hệ thống không cho phép ghi đè sản phẩm cũ!`
                    });
                }
            }
        }

        // 2. Chặn tuyệt đối nếu mã SKU đã tồn tại (không phân biệt hoa/thường, khoảng trắng)
        const dupSkuCheck = await pool.query(
            'SELECT id, sku, product_name FROM products WHERE UPPER(TRIM(sku)) = $1 LIMIT 1',
            [cleanSku]
        );
        if (dupSkuCheck.rows.length > 0) {
            const ex = dupSkuCheck.rows[0];
            return res.status(400).json({
                success: false,
                isDuplicateError: true,
                error: `⚠️ Trùng mã SKU! Mã "${cleanSku}" đã tồn tại trên sản phẩm "${ex.product_name}" (ID: #${ex.id}). Hệ thống đã chặn không cho thay thế sản phẩm cũ — vui lòng đặt mã SKU khác!`
            });
        }

        let category_ids = [];
        if (Array.isArray(rawCatIds)) {
            category_ids = rawCatIds.map(x => parseInt(x, 10)).filter(n => !isNaN(n));
        }
        let primaryCatId = category_id ? parseInt(category_id, 10) : null;
        if (isNaN(primaryCatId)) primaryCatId = null;

        if (primaryCatId && !category_ids.includes(primaryCatId)) {
            category_ids.unshift(primaryCatId);
        } else if (!primaryCatId && category_ids.length > 0) {
            primaryCatId = category_ids[0];
        }

        const { canEditCost } = await checkUserCostPermission(req);
        const finalImportPrice = canEditCost && import_price !== undefined ? (parseFloat(import_price) || 0) : 0;

        const cleanSupplierStocks = rawSupplierStocks !== undefined
            ? normalizeSupplierStocks(rawSupplierStocks, { canEditCost })
            : [];
        const cleanWarehousePrices = rawWarehousePrices !== undefined
            ? warehousePricing.normalizeWarehousePrices(rawWarehousePrices, { canEditCost })
            : {};
        const finalVirtualStock = cleanSupplierStocks.length > 0
            ? sumSupplierStocksQty(cleanSupplierStocks)
            : (parseFloat(virtual_stock) || 0);
        const finalStockQty = Number((parseFloat(stock_qty) || 0).toFixed(4));

        const cleanDescImages = JSON.stringify(normalizeJsonArray(desc_images));
        const cleanGuideImages = JSON.stringify(normalizeJsonArray(guide_images));
        const cleanProjectImages = JSON.stringify(normalizeJsonArray(project_images));
        const cleanExtraDocs = JSON.stringify(normalizeJsonArray(extra_docs));

        const arrCocq = normalizeUrlList(cocq_files, doc_cocq);
        const arrDatasheet = normalizeUrlList(datasheet_files, doc_datasheet);
        const arrCatalog = normalizeUrlList(catalog_files, doc_catalog);
        const arrManual = normalizeUrlList(manual_files, doc_manual);

        const primaryCocq = arrCocq[0] || String(doc_cocq || '').trim();
        const primaryDatasheet = arrDatasheet[0] || String(doc_datasheet || '').trim();
        const primaryCatalog = arrCatalog[0] || String(doc_catalog || '').trim();
        const primaryManual = arrManual[0] || String(doc_manual || '').trim();

        const cleanAccountingNames = productAccountingInfer.normalizeAccountingNamesArray(rawAccountingNames);
        const cleanImportSources = productAccountingInfer.normalizeImportSourcesArray(rawImportSources);

        const result = await pool.query(
            `INSERT INTO products (
                sku, product_name, category, category_id, category_ids, description, bin_location, 
                stocks, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual, 
                import_price, retail_price, price_2, price_3, price_4, price_5, price_6, 
                stock_qty, virtual_stock, unit, accounting_code, accounting_name, vat_rate,
                desc_images, guide_images, project_images, extra_docs,
                cocq_files, datasheet_files, catalog_files, manual_files, supplier_stocks, warehouse_prices,
                accounting_names, import_sources
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26,
                $27::jsonb, $28::jsonb, $29::jsonb, $30::jsonb,
                $31::jsonb, $32::jsonb, $33::jsonb, $34::jsonb, $35::jsonb, $36::jsonb,
                $37::jsonb, $38::jsonb
            )
            RETURNING *;`, 
            [
                cleanSku, 
                cleanName, 
                category || 'Khác', 
                primaryCatId, 
                category_ids,
                description || '', 
                bin_location || '', 
                typeof stocks === 'object' ? JSON.stringify(stocks) : (stocks || '{}'), 
                image_url || '', 
                primaryCocq, 
                primaryDatasheet, 
                primaryCatalog, 
                primaryManual, 
                finalImportPrice, 
                parseFloat(retail_price) || 0, 
                parseFloat(price_2) || 0, 
                parseFloat(price_3) || 0, 
                parseFloat(price_4) || 0, 
                parseFloat(price_5) || 0, 
                parseFloat(price_6) || 0, 
                finalStockQty, 
                finalVirtualStock, 
                unit || 'Bộ', 
                accounting_code || cleanSku, 
                accounting_name || cleanName, 
                vat_rate !== undefined && vat_rate !== null ? parseFloat(vat_rate) : 10,
                cleanDescImages,
                cleanGuideImages,
                cleanProjectImages,
                cleanExtraDocs,
                JSON.stringify(arrCocq),
                JSON.stringify(arrDatasheet),
                JSON.stringify(arrCatalog),
                JSON.stringify(arrManual),
                JSON.stringify(cleanSupplierStocks),
                JSON.stringify(cleanWarehousePrices),
                JSON.stringify(cleanAccountingNames),
                JSON.stringify(cleanImportSources)
            ]
        );
        invalidateProductCache('*');
        if (result.rows[0]) {
            try { require('../services/companyContext.service').mirrorSingleProductMetadata(result.rows[0]).catch(() => {}); } catch (_) {}
        }
        res.json({ success: true, data: result.rows[0] });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(400).json({
                success: false,
                isDuplicateError: true,
                error: '⚠️ Mã SKU hoặc ID sản phẩm đã tồn tại trên hệ thống! Vui lòng chọn mã SKU khác để không ghi đè sản phẩm cũ.'
            });
        }
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put('/:id', async (req, res) => {
    try {
        const { sku, product_name, category, category_id, category_ids: rawCatIds, description, bin_location, stocks, supplier_stocks: rawSupplierStocks, warehouse_prices: rawWarehousePrices, accounting_names: rawAccountingNames, import_sources: rawImportSources, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual, cocq_files, datasheet_files, catalog_files, manual_files, desc_images, guide_images, project_images, extra_docs, import_price, retail_price, price_2, price_3, price_4, price_5, price_6, stock_qty, virtual_stock, unit, accounting_code, accounting_name, vat_rate } = req.body;
        
        const cleanSku = String(sku || '').trim().toUpperCase();
        const cleanName = String(product_name || '').trim();

        if (!cleanSku || !cleanName) {
            return res.status(400).json({ success: false, error: 'Mã SKU và Tên thiết bị không được để trống!' });
        }

        let category_ids = [];
        if (Array.isArray(rawCatIds)) {
            category_ids = rawCatIds.map(x => parseInt(x, 10)).filter(n => !isNaN(n));
        }
        let primaryCatId = category_id ? parseInt(category_id, 10) : null;
        if (isNaN(primaryCatId)) primaryCatId = null;

        if (primaryCatId && !category_ids.includes(primaryCatId)) {
            category_ids.unshift(primaryCatId);
        } else if (!primaryCatId && category_ids.length > 0) {
            primaryCatId = category_ids[0];
        }

        // Kiểm tra xem có sản phẩm khác đang dùng SKU này không (không phân biệt hoa thường)
        const dupCheck = await pool.query(
            "SELECT id, product_name FROM products WHERE UPPER(TRIM(sku)) = $1 AND id != $2",
            [cleanSku, req.params.id]
        );
        if (dupCheck.rows.length > 0) {
            return res.status(400).json({
                success: false,
                error: `Mã SKU "${cleanSku}" đã được sử dụng bởi thiết bị "${dupCheck.rows[0].product_name}" (ID: ${dupCheck.rows[0].id}). Vui lòng chọn mã SKU khác!`
            });
        }

        const { canEditCost } = await checkUserCostPermission(req);
        let finalImportPrice = null;
        if (canEditCost && import_price !== undefined && import_price !== null && String(import_price).trim() !== '') {
            finalImportPrice = parseFloat(import_price) || 0;
        }

        const hasSupplierStocks = rawSupplierStocks !== undefined;
        const hasWarehousePrices = rawWarehousePrices !== undefined;
        let cleanSupplierStocks = [];
        let cleanWarehousePrices = {};
        let finalVirtualStock = parseFloat(virtual_stock) || 0;
        if (hasSupplierStocks || hasWarehousePrices) {
            let prevRow = {};
            try {
                const prevRes = await pool.query('SELECT supplier_stocks, warehouse_prices FROM products WHERE id = $1 LIMIT 1', [req.params.id]);
                prevRow = prevRes.rows[0] || {};
            } catch (_) {}
            if (hasSupplierStocks) {
                cleanSupplierStocks = normalizeSupplierStocks(rawSupplierStocks, { canEditCost, prevEntries: prevRow.supplier_stocks || [] });
                if (cleanSupplierStocks.length > 0) {
                    finalVirtualStock = sumSupplierStocksQty(cleanSupplierStocks);
                }
            }
            if (hasWarehousePrices) {
                cleanWarehousePrices = warehousePricing.normalizeWarehousePrices(rawWarehousePrices, { canEditCost, prevMap: prevRow.warehouse_prices || {} });
            }
        }
        const finalStockQty = Number((parseFloat(stock_qty) || 0).toFixed(4));

        const hasDescImages = desc_images !== undefined;
        const hasGuideImages = guide_images !== undefined;
        const hasProjectImages = project_images !== undefined;
        const hasExtraDocs = extra_docs !== undefined;
        const hasCocqFiles = cocq_files !== undefined || doc_cocq !== undefined;
        const hasDatasheetFiles = datasheet_files !== undefined || doc_datasheet !== undefined;
        const hasCatalogFiles = catalog_files !== undefined || doc_catalog !== undefined;
        const hasManualFiles = manual_files !== undefined || doc_manual !== undefined;

        const arrCocq = cocq_files !== undefined ? normalizeUrlList(cocq_files) : normalizeUrlList(null, doc_cocq);
        const arrDatasheet = datasheet_files !== undefined ? normalizeUrlList(datasheet_files) : normalizeUrlList(null, doc_datasheet);
        const arrCatalog = catalog_files !== undefined ? normalizeUrlList(catalog_files) : normalizeUrlList(null, doc_catalog);
        const arrManual = manual_files !== undefined ? normalizeUrlList(manual_files) : normalizeUrlList(null, doc_manual);

        const primaryCocq = cocq_files !== undefined ? (arrCocq[0] || '') : (doc_cocq || '');
        const primaryDatasheet = datasheet_files !== undefined ? (arrDatasheet[0] || '') : (doc_datasheet || '');
        const primaryCatalog = catalog_files !== undefined ? (arrCatalog[0] || '') : (doc_catalog || '');
        const primaryManual = manual_files !== undefined ? (arrManual[0] || '') : (doc_manual || '');

        const hasAccountingNames = rawAccountingNames !== undefined;
        const cleanAccountingNames = hasAccountingNames ? productAccountingInfer.normalizeAccountingNamesArray(rawAccountingNames) : [];
        const hasImportSources = rawImportSources !== undefined;
        const cleanImportSources = hasImportSources ? productAccountingInfer.normalizeImportSourcesArray(rawImportSources) : [];

        await pool.query(
            `UPDATE products SET 
                sku=$1, product_name=$2, category=$3, category_id=$4, category_ids=$5, description=$6, bin_location=$7, stocks=$8, 
                image_url=$9, doc_cocq=$10, doc_datasheet=$11, doc_catalog=$12, doc_manual=$13, 
                import_price = (CASE WHEN $14::numeric IS NOT NULL THEN $14::numeric ELSE products.import_price END), 
                retail_price=$15, price_2=$16, price_3=$17, price_4=$18, price_5=$19, price_6=$20, 
                stock_qty=$21, virtual_stock=$22, unit=$23, accounting_code=$24, accounting_name=$25, vat_rate=$26,
                desc_images = (CASE WHEN $27::boolean THEN $28::jsonb ELSE COALESCE(products.desc_images, '[]'::jsonb) END),
                guide_images = (CASE WHEN $29::boolean THEN $30::jsonb ELSE COALESCE(products.guide_images, '[]'::jsonb) END),
                project_images = (CASE WHEN $31::boolean THEN $32::jsonb ELSE COALESCE(products.project_images, '[]'::jsonb) END),
                extra_docs = (CASE WHEN $33::boolean THEN $34::jsonb ELSE COALESCE(products.extra_docs, '[]'::jsonb) END),
                cocq_files = (CASE WHEN $35::boolean THEN $36::jsonb ELSE COALESCE(products.cocq_files, '[]'::jsonb) END),
                datasheet_files = (CASE WHEN $37::boolean THEN $38::jsonb ELSE COALESCE(products.datasheet_files, '[]'::jsonb) END),
                catalog_files = (CASE WHEN $39::boolean THEN $40::jsonb ELSE COALESCE(products.catalog_files, '[]'::jsonb) END),
                manual_files = (CASE WHEN $41::boolean THEN $42::jsonb ELSE COALESCE(products.manual_files, '[]'::jsonb) END),
                supplier_stocks = (CASE WHEN $43::boolean THEN $44::jsonb ELSE COALESCE(products.supplier_stocks, '[]'::jsonb) END),
                warehouse_prices = (CASE WHEN $45::boolean THEN $46::jsonb ELSE COALESCE(products.warehouse_prices, '{}'::jsonb) END),
                accounting_names = (CASE WHEN $47::boolean THEN $48::jsonb ELSE COALESCE(products.accounting_names, '[]'::jsonb) END),
                import_sources = (CASE WHEN $49::boolean THEN $50::jsonb ELSE COALESCE(products.import_sources, '[]'::jsonb) END)
             WHERE id=$51`, 
            [
                cleanSku, 
                cleanName, 
                category || 'Khác', 
                primaryCatId, 
                category_ids, 
                description || '', 
                bin_location || '', 
                typeof stocks === 'object' ? JSON.stringify(stocks) : (stocks || '{}'), 
                image_url || '', 
                primaryCocq, 
                primaryDatasheet, 
                primaryCatalog, 
                primaryManual, 
                finalImportPrice !== null ? finalImportPrice : null, 
                parseFloat(retail_price) || 0, 
                parseFloat(price_2) || 0, 
                parseFloat(price_3) || 0, 
                parseFloat(price_4) || 0, 
                parseFloat(price_5) || 0, 
                parseFloat(price_6) || 0, 
                finalStockQty, 
                finalVirtualStock, 
                unit || 'Bộ', 
                accounting_code || cleanSku, 
                accounting_name || cleanName, 
                vat_rate !== undefined ? parseFloat(vat_rate) : 10,
                hasDescImages, JSON.stringify(normalizeJsonArray(desc_images)),
                hasGuideImages, JSON.stringify(normalizeJsonArray(guide_images)),
                hasProjectImages, JSON.stringify(normalizeJsonArray(project_images)),
                hasExtraDocs, JSON.stringify(normalizeJsonArray(extra_docs)),
                hasCocqFiles, JSON.stringify(arrCocq),
                hasDatasheetFiles, JSON.stringify(arrDatasheet),
                hasCatalogFiles, JSON.stringify(arrCatalog),
                hasManualFiles, JSON.stringify(arrManual),
                hasSupplierStocks, JSON.stringify(cleanSupplierStocks),
                hasWarehousePrices, JSON.stringify(cleanWarehousePrices),
                hasAccountingNames, JSON.stringify(cleanAccountingNames),
                hasImportSources, JSON.stringify(cleanImportSources),
                req.params.id
            ]
        );

        // NGUYÊN TẮC KẾ TOÁN: Thay đổi giá vốn trong danh mục sản phẩm CHỈ áp dụng cho đơn hàng mới phát sinh từ bây giờ trở đi.
        // Tuyệt đối KHÔNG tính lại / ghi đè giá vốn và lợi nhuận của các đơn hàng lịch sử đã tạo trước đó.

        invalidateProductCache('*');
        try {
            pool.query('SELECT * FROM products WHERE id = $1 LIMIT 1', [req.params.id])
                .then(r => r.rows[0] && require('../services/companyContext.service').mirrorSingleProductMetadata(r.rows[0]))
                .catch(() => {});
        } catch (_) {}
        res.json({ success: true });
    } catch (err) { 
        if (err.code === '23505') {
            return res.status(400).json({ 
                success: false, 
                error: `Mã SKU đã tồn tại trên một thiết bị khác trong hệ thống!` 
            });
        }
        res.status(500).json({ success: false, error: err.message }); 
    }
});

// Endpoint cập nhật nhanh hình ảnh mô tả, hướng dẫn, công trình & tài liệu của 1 sản phẩm
router.put('/:id/media-docs', async (req, res) => {
    try {
        const prodId = req.params.id;
        const pRes = await pool.query('SELECT * FROM products WHERE id = $1', [prodId]);
        if (!pRes.rows.length) {
            return res.status(404).json({ success: false, error: 'Sản phẩm không tồn tại!' });
        }
        const cur = pRes.rows[0];
        const body = req.body || {};

        // Hỗ trợ cả ghi đè (desc_images, ...) hoặc nối thêm (append_desc_images, ...)
        let descImages = body.desc_images !== undefined ? normalizeJsonArray(body.desc_images) : normalizeJsonArray(cur.desc_images);
        if (body.append_desc_images) {
            descImages = [...descImages, ...normalizeJsonArray(body.append_desc_images)];
        }

        let guideImages = body.guide_images !== undefined ? normalizeJsonArray(body.guide_images) : normalizeJsonArray(cur.guide_images);
        if (body.append_guide_images) {
            guideImages = [...guideImages, ...normalizeJsonArray(body.append_guide_images)];
        }

        let projectImages = body.project_images !== undefined ? normalizeJsonArray(body.project_images) : normalizeJsonArray(cur.project_images);
        if (body.append_project_images) {
            projectImages = [...projectImages, ...normalizeJsonArray(body.append_project_images)];
        }

        let extraDocs = body.extra_docs !== undefined ? normalizeJsonArray(body.extra_docs) : normalizeJsonArray(cur.extra_docs);
        if (body.append_extra_docs) {
            extraDocs = [...extraDocs, ...normalizeJsonArray(body.append_extra_docs)];
        }

        let cocqFiles = body.cocq_files !== undefined ? normalizeUrlList(body.cocq_files) : normalizeUrlList(cur.cocq_files, cur.doc_cocq);
        if (body.append_cocq_files) cocqFiles = normalizeUrlList([...cocqFiles, ...normalizeUrlList(body.append_cocq_files)]);

        let datasheetFiles = body.datasheet_files !== undefined ? normalizeUrlList(body.datasheet_files) : normalizeUrlList(cur.datasheet_files, cur.doc_datasheet);
        if (body.append_datasheet_files) datasheetFiles = normalizeUrlList([...datasheetFiles, ...normalizeUrlList(body.append_datasheet_files)]);

        let catalogFiles = body.catalog_files !== undefined ? normalizeUrlList(body.catalog_files) : normalizeUrlList(cur.catalog_files, cur.doc_catalog);
        if (body.append_catalog_files) catalogFiles = normalizeUrlList([...catalogFiles, ...normalizeUrlList(body.append_catalog_files)]);

        let manualFiles = body.manual_files !== undefined ? normalizeUrlList(body.manual_files) : normalizeUrlList(cur.manual_files, cur.doc_manual);
        if (body.append_manual_files) manualFiles = normalizeUrlList([...manualFiles, ...normalizeUrlList(body.append_manual_files)]);

        const docCocq = body.doc_cocq !== undefined ? String(body.doc_cocq).trim() : (cocqFiles[0] || '');
        const docDatasheet = body.doc_datasheet !== undefined ? String(body.doc_datasheet).trim() : (datasheetFiles[0] || '');
        const docCatalog = body.doc_catalog !== undefined ? String(body.doc_catalog).trim() : (catalogFiles[0] || '');
        const docManual = body.doc_manual !== undefined ? String(body.doc_manual).trim() : (manualFiles[0] || '');
        const imageUrl = body.image_url !== undefined ? String(body.image_url).trim() : (cur.image_url || '');

        const upd = await pool.query(
            `UPDATE products SET
                desc_images = $1::jsonb,
                guide_images = $2::jsonb,
                project_images = $3::jsonb,
                extra_docs = $4::jsonb,
                doc_cocq = $5,
                doc_datasheet = $6,
                doc_catalog = $7,
                doc_manual = $8,
                image_url = $9,
                cocq_files = $10::jsonb,
                datasheet_files = $11::jsonb,
                catalog_files = $12::jsonb,
                manual_files = $13::jsonb
             WHERE id = $14
             RETURNING *`,
            [
                JSON.stringify(descImages),
                JSON.stringify(guideImages),
                JSON.stringify(projectImages),
                JSON.stringify(extraDocs),
                docCocq,
                docDatasheet,
                docCatalog,
                docManual,
                imageUrl,
                JSON.stringify(cocqFiles),
                JSON.stringify(datasheetFiles),
                JSON.stringify(catalogFiles),
                JSON.stringify(manualFiles),
                prodId
            ]
        );
        invalidateProductCache();
        res.json({ success: true, data: upd.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Endpoint cập nhật nhanh thông tin kế toán (Dành cho Kế toán map mã hàng & đa tên kế toán / nguồn nhập)
router.put('/:id/accounting', async (req, res) => {
    try {
        const { accounting_code, accounting_name, unit, vat_rate, accounting_names, import_sources } = req.body;
        const hasAccNames = accounting_names !== undefined;
        const hasImpSources = import_sources !== undefined;
        const cleanAccNames = hasAccNames ? productAccountingInfer.normalizeAccountingNamesArray(accounting_names) : [];
        const cleanImpSources = hasImpSources ? productAccountingInfer.normalizeImportSourcesArray(import_sources) : [];
        await pool.query(
            `UPDATE products SET 
                accounting_code = COALESCE($1, accounting_code),
                accounting_name = COALESCE($2, accounting_name),
                unit = COALESCE($3, unit),
                vat_rate = COALESCE($4, vat_rate),
                accounting_names = (CASE WHEN $5::boolean THEN $6::jsonb ELSE COALESCE(products.accounting_names, '[]'::jsonb) END),
                import_sources = (CASE WHEN $7::boolean THEN $8::jsonb ELSE COALESCE(products.import_sources, '[]'::jsonb) END)
             WHERE id = $9`,
            [accounting_code, accounting_name, unit, vat_rate, hasAccNames, JSON.stringify(cleanAccNames), hasImpSources, JSON.stringify(cleanImpSources), req.params.id]
        );
        invalidateProductCache('*');
        res.json({ success: true, message: 'Đã cập nhật thông tin kế toán của sản phẩm' });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.put('/:id/stock', async (req, res) => {
    try {
        const { stock_qty, virtual_stock, stocks: bodyStocks, supplier_stocks: rawSupplierStocks } = req.body;
        const prodId = req.params.id;
        let sq = Number((parseFloat(stock_qty) || 0).toFixed(4));
        let vq = Number((parseFloat(virtual_stock) || 0).toFixed(4));

        const pRes = await pool.query("SELECT stocks, supplier_stocks FROM products WHERE id = $1", [prodId]);
        const curRow = pRes.rows[0] || {};
        let stocks = {};
        if (bodyStocks && typeof bodyStocks === 'object' && !Array.isArray(bodyStocks)) {
            for (const [k, v] of Object.entries(bodyStocks)) {
                stocks[k] = Number((parseFloat(v) || 0).toFixed(4));
            }
            sq = Number(Object.values(stocks).reduce((sum, v) => sum + (parseFloat(v) || 0), 0).toFixed(4));
        } else {
            stocks = (curRow.stocks && typeof curRow.stocks === 'object') ? { ...curRow.stocks } : {};
            const primaryWh = stocks['W_1787251173853'] !== undefined ? 'W_1787251173853' : (Object.keys(stocks)[0] || 'W_1787251173853');
            if (stocks[primaryWh] === undefined) stocks[primaryWh] = 0;

            const otherWh = Object.entries(stocks).reduce((sum, [k, v]) => (
                k === primaryWh ? sum : sum + (parseFloat(v) || 0)
            ), 0);
            stocks[primaryWh] = Number((sq - otherWh).toFixed(4));
        }

        if (rawSupplierStocks !== undefined) {
            const { canEditCost } = await checkUserCostPermission(req);
            const cleanSup = normalizeSupplierStocks(rawSupplierStocks, { canEditCost, prevEntries: curRow.supplier_stocks });
            vq = sumSupplierStocksQty(cleanSup);
            await pool.query(
                'UPDATE products SET stock_qty=$1, stocks=$2, virtual_stock=$3, supplier_stocks=$4::jsonb WHERE id=$5',
                [sq, JSON.stringify(stocks), vq, JSON.stringify(cleanSup), prodId]
            );
        } else {
            await pool.query('UPDATE products SET stock_qty=$1, stocks=$2, virtual_stock=$3 WHERE id=$4', [sq, JSON.stringify(stocks), vq, prodId]);
        }
        invalidateProductCache('*');
        try {
            pool.query('SELECT * FROM products WHERE id = $1 LIMIT 1', [req.params.id])
                .then(r => r.rows[0] && require('../services/companyContext.service').mirrorSingleProductMetadata(r.rows[0]))
                .catch(() => {});
        } catch (_) {}
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// =========================================================================
// ENDPOINT CẬP NHẬT NHANH INLINE NGOÀI BẢNG SẢN PHẨM (PATCH / PUT /:id/quick-update)
// Chỉ cập nhật đúng các trường được gửi lên (Tên, SKU, Danh mục, Kho Thực đa kho, Kho NCC chi tiết từng NCC, Giá 6 cấp, Giá Vốn)
// Bảo toàn 100% ảnh, tài liệu, mô tả, thông tin kế toán & kiểm soát phân quyền nghiêm ngặt
// =========================================================================
async function handleQuickUpdateProduct(req, res) {
    try {
        const prodId = parseInt(req.params.id, 10);
        if (!prodId || isNaN(prodId)) {
            return res.status(400).json({ success: false, error: 'ID sản phẩm không hợp lệ!' });
        }

        const body = req.body || {};
        const generalFields = [
            'product_name', 'sku', 'category_id', 'category', 'bin_location', 'description',
            'stock_qty', 'stocks', 'virtual_stock', 'supplier_stocks', 'warehouse_prices',
            'retail_price', 'price_2', 'price_3', 'price_4', 'price_5', 'price_6'
        ];
        const hasGeneralUpdate = generalFields.some(f => body[f] !== undefined);
        const hasCostUpdate = body.import_price !== undefined;

        if (!hasGeneralUpdate && !hasCostUpdate) {
            return res.status(400).json({ success: false, error: 'Không có thông số nào cần cập nhật!' });
        }

        const [canEditProd, costPerm] = await Promise.all([
            checkUserProductEditPermission(req),
            checkUserCostPermission(req)
        ]);

        if (hasGeneralUpdate && !canEditProd) {
            return res.status(403).json({
                success: false,
                error: '⛔ Tài khoản của bạn không có quyền chỉnh sửa thông số sản phẩm!'
            });
        }
        if (hasCostUpdate && !costPerm.canEditCost) {
            return res.status(403).json({
                success: false,
                error: '⛔ Tài khoản của bạn không có quyền chỉnh sửa Giá Vốn nhập hàng!'
            });
        }

        const curRes = await pool.query('SELECT * FROM products WHERE id = $1', [prodId]);
        if (curRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy sản phẩm!' });
        }
        const cur = curRes.rows[0];

        const setClauses = [];
        const params = [];
        const pushSet = (col, val, cast = '') => {
            params.push(val);
            setClauses.push(`${col} = $${params.length}${cast}`);
        };

        // 1. Tên sản phẩm
        if (body.product_name !== undefined) {
            const cleanName = String(body.product_name || '').trim();
            if (!cleanName) {
                return res.status(400).json({ success: false, error: 'Tên sản phẩm không được để trống!' });
            }
            pushSet('product_name', cleanName);
        }

        // 2. Mã SKU (Kiểm tra trùng SKU toàn hệ thống)
        if (body.sku !== undefined) {
            const cleanSku = String(body.sku || '').trim().toUpperCase();
            if (!cleanSku) {
                return res.status(400).json({ success: false, error: 'Mã SKU không được để trống!' });
            }
            const dupCheck = await pool.query(
                'SELECT id, product_name FROM products WHERE UPPER(TRIM(sku)) = $1 AND id != $2 LIMIT 1',
                [cleanSku, prodId]
            );
            if (dupCheck.rows.length > 0) {
                return res.status(400).json({
                    success: false,
                    error: `Mã SKU "${cleanSku}" đã được dùng bởi "${dupCheck.rows[0].product_name}" (ID #${dupCheck.rows[0].id})!`
                });
            }
            pushSet('sku', cleanSku);
        }

        // 3. Danh mục (đồng bộ category_id, category và category_ids)
        if (body.category_id !== undefined || body.category !== undefined) {
            const rawCatId = body.category_id;
            const isOther = rawCatId === null || rawCatId === '' || String(rawCatId).toUpperCase() === 'OTHER';
            if (isOther) {
                pushSet('category_id', null);
                pushSet('category', 'Khác');
                pushSet('category_ids', []);
            } else {
                const newCatId = parseInt(rawCatId, 10);
                if (isNaN(newCatId) || newCatId <= 0) {
                    return res.status(400).json({ success: false, error: 'Danh mục không hợp lệ!' });
                }
                let catName = body.category ? String(body.category).trim() : '';
                if (!catName) {
                    const cRes = await pool.query('SELECT name FROM categories WHERE id = $1 LIMIT 1', [newCatId]);
                    catName = cRes.rows[0]?.name || 'Khác';
                }
                // Giữ lại các danh mục phụ cũ (nếu có), thay danh mục chính cũ bằng newCatId ở vị trí đầu
                const oldCatIds = Array.isArray(cur.category_ids)
                    ? cur.category_ids.map(x => parseInt(x, 10)).filter(n => !isNaN(n))
                    : [];
                const oldPrimary = cur.category_id ? parseInt(cur.category_id, 10) : null;
                const remaining = oldCatIds.filter(cid => cid !== oldPrimary && cid !== newCatId);
                const nextCatIds = [newCatId, ...remaining];

                pushSet('category_id', newCatId);
                pushSet('category', catName);
                pushSet('category_ids', nextCatIds);
            }
        }

        // 4. Vị trí kho & Mô tả nhanh
        if (body.bin_location !== undefined) {
            pushSet('bin_location', String(body.bin_location || '').trim());
        }
        if (body.description !== undefined) {
            pushSet('description', String(body.description || '').trim());
        }

        // 5. Kho Thực đa chi nhánh (cho phép số âm chính xác trên từng kho!)
        if (body.stocks && typeof body.stocks === 'object' && !Array.isArray(body.stocks)) {
            let curStocks = {};
            if (cur.stocks && typeof cur.stocks === 'object' && !Array.isArray(cur.stocks)) {
                curStocks = { ...cur.stocks };
            } else if (typeof cur.stocks === 'string' && cur.stocks.trim()) {
                try { curStocks = JSON.parse(cur.stocks); } catch (_) { curStocks = {}; }
            }
            const nextStocks = { ...curStocks };
            for (const [whId, val] of Object.entries(body.stocks)) {
                if (!whId) continue;
                const num = parseFloat(val);
                nextStocks[whId] = isNaN(num) ? 0 : Number(num.toFixed(4));
            }
            const sq = Number(Object.values(nextStocks).reduce((sum, v) => sum + (parseFloat(v) || 0), 0).toFixed(4));
            pushSet('stock_qty', sq);
            pushSet('stocks', JSON.stringify(nextStocks));
        } else if (body.stock_qty !== undefined) {
            const parsedSq = parseFloat(body.stock_qty);
            if (isNaN(parsedSq)) {
                return res.status(400).json({ success: false, error: 'Số lượng Kho Thực không hợp lệ!' });
            }
            const sq = Number(parsedSq.toFixed(4));
            let stocks = {};
            if (cur.stocks && typeof cur.stocks === 'object' && !Array.isArray(cur.stocks)) {
                stocks = { ...cur.stocks };
            } else if (typeof cur.stocks === 'string' && cur.stocks.trim()) {
                try { stocks = JSON.parse(cur.stocks); } catch (_) { stocks = {}; }
            }
            const primaryWh = stocks['W_1787251173853'] !== undefined ? 'W_1787251173853' : (Object.keys(stocks)[0] || 'W_1787251173853');
            if (stocks[primaryWh] === undefined) stocks[primaryWh] = 0;

            const otherWh = Object.entries(stocks).reduce((sum, [k, v]) => (
                k === primaryWh ? sum : sum + (parseFloat(v) || 0)
            ), 0);
            // Điều chỉnh phần chênh lệch trực tiếp trên kho chính, KHÔNG lấy của các kho khác
            stocks[primaryWh] = Number((sq - otherWh).toFixed(4));
            pushSet('stock_qty', sq);
            pushSet('stocks', JSON.stringify(stocks));
        }

        // 6. Kho Nhà Cung Cấp chi tiết theo từng NCC (supplier_stocks -> tự đồng bộ virtual_stock = Tổng SL các NCC)
        if (body.supplier_stocks !== undefined) {
            const cleanSup = normalizeSupplierStocks(body.supplier_stocks, {
                canEditCost: costPerm.canEditCost,
                prevEntries: cur.supplier_stocks
            });
            const sumNcc = sumSupplierStocksQty(cleanSup);
            pushSet('supplier_stocks', JSON.stringify(cleanSup), '::jsonb');
            pushSet('virtual_stock', sumNcc);
        } else if (body.virtual_stock !== undefined) {
            const vq = parseFloat(body.virtual_stock);
            if (isNaN(vq)) {
                return res.status(400).json({ success: false, error: 'Tồn NCC không hợp lệ!' });
            }
            pushSet('virtual_stock', Number(vq.toFixed(4)));
        }

        // 6b. Bảng giá & Giá vốn riêng theo từng Kho chi nhánh (warehouse_prices)
        if (body.warehouse_prices !== undefined) {
            const cleanWp = warehousePricing.normalizeWarehousePrices(body.warehouse_prices, {
                canEditCost: costPerm.canEditCost,
                prevMap: cur.warehouse_prices
            });
            pushSet('warehouse_prices', JSON.stringify(cleanWp), '::jsonb');
        }

        // 7. Bảng giá 6 cấp
        const priceCols = ['retail_price', 'price_2', 'price_3', 'price_4', 'price_5', 'price_6'];
        for (const col of priceCols) {
            if (body[col] !== undefined) {
                const pv = Math.max(0, Math.round(parseFloat(body[col]) || 0));
                pushSet(col, pv);
            }
        }

        // 8. Giá vốn (chỉ khi canEditCost đã pass)
        let costChanged = false;
        if (hasCostUpdate) {
            const cv = Math.max(0, Math.round(parseFloat(body.import_price) || 0));
            if (cv !== Math.round(parseFloat(cur.import_price) || 0)) {
                costChanged = true;
            }
            pushSet('import_price', cv);
        }

        if (setClauses.length === 0) {
            return res.json({ success: true, data: cur });
        }

        params.push(prodId);
        const updRes = await pool.query(
            `UPDATE products SET ${setClauses.join(', ')} WHERE id = $${params.length} RETURNING *`,
            params
        );

        invalidateProductCache('*');
        if (updRes.rows[0]) {
            try { require('../services/companyContext.service').mirrorSingleProductMetadata(updRes.rows[0]).catch(() => {}); } catch (_) {}
        }

        // NGUYÊN TẮC KẾ TOÁN: Thay đổi giá vốn trong danh mục CHỈ áp dụng cho các đơn hàng mới phát sinh sau thời điểm này.
        // Tuyệt đối KHÔNG ghi đè giá vốn / lợi nhuận lịch sử của các đơn hàng đã chốt trước đó.

        const outRow = {
            ...updRes.rows[0],
            supplier_stocks: normalizeJsonArray(updRes.rows[0].supplier_stocks),
            warehouse_prices: warehousePricing.parseJsonObj(updRes.rows[0].warehouse_prices)
        };
        delete outRow.price_vip1;
        delete outRow.price_vip2;
        delete outRow.price_vip3;
        delete outRow.price_vip4;
        delete outRow.price_vip5;
        if (!costPerm.canViewCost) {
            delete outRow.import_price;
            outRow.supplier_stocks = stripSupplierStocksCost(outRow.supplier_stocks);
            outRow.warehouse_prices = warehousePricing.stripWarehousePricesCost(outRow.warehouse_prices);
        }

        res.json({
            success: true,
            data: outRow,
            recalculating_orders: false
        });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(400).json({ success: false, error: 'Mã SKU đã tồn tại trên sản phẩm khác!' });
        }
        res.status(500).json({ success: false, error: err.message });
    }
}

router.patch('/:id/quick-update', handleQuickUpdateProduct);
router.put('/:id/quick-update', handleQuickUpdateProduct);

// Endpoint cập nhật nhanh giá vốn (Hỗ trợ Dashboard & Kế toán sửa nhanh khi phát hiện giá vốn = 0 hoặc sai sót)
router.put('/:id/cost', async (req, res) => {
    try {
        const { import_price, sku, product_name } = req.body;
        if (import_price === undefined || isNaN(import_price)) {
            return res.status(400).json({ success: false, error: 'Giá vốn không hợp lệ' });
        }
        const numPrice = Math.max(0, parseFloat(import_price) || 0);
        const reqId = parseInt(req.params.id, 10);
        let actualProdId = !isNaN(reqId) && reqId > 0 ? reqId : null;

        // 1. Kiểm tra xem sản phẩm đã tồn tại theo ID chưa
        let pFound = null;
        if (actualProdId) {
            const pRes = await pool.query('SELECT id, sku, product_name FROM products WHERE id = $1', [actualProdId]);
            if (pRes.rows.length > 0) pFound = pRes.rows[0];
        }

        // 2. Nếu không tìm thấy theo ID, tìm theo SKU hoặc Tên sản phẩm
        if (!pFound && (sku || product_name)) {
            const cleanSku = String(sku || '').trim();
            const cleanName = String(product_name || '').trim();
            const matchRes = await pool.query(`
                SELECT id, sku, product_name 
                FROM products 
                WHERE (sku IS NOT NULL AND sku != '' AND sku != '--' AND UPPER(sku) = UPPER($1))
                   OR (product_name IS NOT NULL AND product_name = $2)
                LIMIT 1
            `, [cleanSku, cleanName]);
            if (matchRes.rows.length > 0) {
                pFound = matchRes.rows[0];
                actualProdId = pFound.id;
            }
        }

        // 3. Nếu vẫn chưa có sản phẩm trong DB (sản phẩm cũ từ đơn hàng hoặc bị xóa)
        if (!pFound) {
            const cleanSku = String(sku || ('SP' + (actualProdId || Date.now().toString().slice(-4)))).trim();
            const cleanName = String(product_name || 'Thiết bị chưa phân loại').trim();
            
            if (actualProdId) {
                const insRes = await pool.query(`
                    INSERT INTO products (id, sku, product_name, import_price, retail_price, category)
                    VALUES ($1, $2, $3, $4, 0, 'Khác')
                    ON CONFLICT (id) DO UPDATE SET import_price = $4
                    RETURNING id
                `, [actualProdId, cleanSku, cleanName, numPrice]);
                actualProdId = insRes.rows[0].id;
                // Đồng bộ sequence
                await pool.query("SELECT setval('products_id_seq', (SELECT GREATEST(MAX(id), 1000) FROM products))");
            } else {
                const insRes = await pool.query(`
                    INSERT INTO products (sku, product_name, import_price, retail_price, category)
                    VALUES ($1, $2, $3, 0, 'Khác')
                    RETURNING id
                `, [cleanSku, cleanName, numPrice]);
                actualProdId = insRes.rows[0].id;
            }
        } else {
            // Cập nhật giá vốn cho sản phẩm đã tìm thấy
            await pool.query('UPDATE products SET import_price = $1 WHERE id = $2', [numPrice, actualProdId]);
        }

        // 4. Đồng bộ lại product_id cho các order_items chưa được gán hoặc bị lệch
        if (actualProdId) {
            if (req.params.id && req.params.id !== String(actualProdId)) {
                await pool.query('UPDATE order_items SET product_id = $1 WHERE product_id = $2', [actualProdId, req.params.id]);
            }
            if (sku && sku !== '--') {
                await pool.query('UPDATE order_items SET product_id = $1 WHERE product_id IS NULL AND UPPER(sku) = UPPER($2)', [actualProdId, sku]);
            }
            if (product_name) {
                await pool.query('UPDATE order_items SET product_id = $1 WHERE product_id IS NULL AND product_name = $2', [actualProdId, product_name]);
            }
        }
        
        // 5. CHỈ bổ sung giá vốn lần đầu cho các đơn cũ bị thiếu giá vốn (= 0đ); KHÔNG ghi đè các đơn đã chốt giá vốn lịch sử
        let updatedOrders = [];
        try {
            if (actualProdId) {
                updatedOrders = await recalculateOrdersByProduct(actualProdId);
            }
        } catch (recalcErr) {
            console.warn('Cảnh báo bổ sung giá vốn cho đơn chưa có giá vốn:', recalcErr.message);
        }

        invalidateProductCache();
        res.json({ 
            success: true, 
            message: updatedOrders.length > 0
                ? `Đã cập nhật giá vốn mới (chỉ bổ sung ${updatedOrders.length} đơn cũ chưa có giá vốn = 0đ; giữ nguyên giá vốn lịch sử các đơn đã chốt)!`
                : 'Đã cập nhật giá vốn mới cho danh mục (áp dụng cho đơn mới từ bây giờ; giữ nguyên lợi nhuận lịch sử các đơn cũ)!', 
            import_price: numPrice,
            product_id: actualProdId,
            updated_orders_count: updatedOrders.length
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.delete('/:id', async (req, res) => {
    try {
        const prodRes = await pool.query('SELECT * FROM products WHERE id = $1', [req.params.id]);
        if (prodRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Không tìm thấy sản phẩm cần xóa (hoặc đã được chuyển vào Thùng Rác trước đó)!'
            });
        }
        const prod = prodRes.rows[0];

        // Nếu yêu cầu xóa vĩnh viễn ngay (Lớp 2 trực tiếp) -> Bắt buộc quyền Giám đốc/Admin + Mật khẩu
        const isForcePermanent = Boolean((req.body && req.body.force_permanent) || req.query.force_permanent === '1');
        if (isForcePermanent) {
            const rawPass = String((req.body && req.body.password) || req.headers['x-admin-password'] || '').trim();
            const authCheck = await trashBin.verifyDirectorPassword(pool, req.user, rawPass);
            if (!authCheck.ok) {
                return res.status(authCheck.status || 403).json({ success: false, error: authCheck.error });
            }
            await pool.query('DELETE FROM products WHERE id = $1', [req.params.id]);
            invalidateProductCache();
            return res.json({
                success: true,
                purged: true,
                message: `🔥 Đã xác thực mật khẩu Giám đốc và xóa vĩnh viễn sản phẩm ${prod.sku} thành công!`
            });
        }

        // MẶC ĐỊNH LỚP 1: Chuyển sản phẩm vào Thùng Rác chờ Giám đốc duyệt xóa một lượt
        const trashEntry = await trashBin.moveToTrash(pool, {
            entity_type: 'PRODUCT',
            entity_label: 'Sản phẩm',
            original_id: prod.id,
            item_code: prod.sku || ('SP-' + prod.id),
            item_title: prod.product_name || ('Sản phẩm #' + prod.id),
            item_subtitle: `Danh mục: ${prod.category || 'Khác'} • Tồn kho: ${Number(prod.stock_quantity || 0)} ${prod.unit || 'Bộ'}`,
            amount: parseFloat(prod.retail_price || prod.wholesale_price || prod.import_price || 0),
            source_module: 'admin-products',
            req,
            delete_reason: (req.body && req.body.delete_reason) || '',
            payload: {
                product: prod
            }
        });

        await pool.query('DELETE FROM products WHERE id = $1', [req.params.id]);
        invalidateProductCache();

        res.json({
            success: true,
            trashed: true,
            trash_id: trashEntry.id,
            message: `🗑️ Đã chuyển sản phẩm "${prod.product_name}" (${prod.sku}) vào Thùng Rác (Lớp 1)! Khi nào rảnh Giám đốc sẽ duyệt xóa vĩnh viễn hoặc khôi phục lại.`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.invalidateProductCache = invalidateProductCache;
router.invalidateProductsCache = invalidateProductCache;
module.exports = router;

