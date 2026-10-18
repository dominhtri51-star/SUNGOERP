const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { recalculateOrdersByProduct } = require('../services/orderProfit.service');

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

// ========================================================
// BỘ NHỚ ĐỆM RAM SERVER (IN-MEMORY CACHE) CHO PRODUCTS
// Tiết kiệm ~440 MB Egress Supabase / tuần & tăng tốc mở trang gấp 10 lần
// ========================================================
let cachedAllProducts = null;
let cachedProductsTimestamp = 0;
const PRODUCTS_CACHE_TTL_MS = 60 * 1000; // 60 giây

function invalidateProductCache() {
    cachedAllProducts = null;
    cachedProductsTimestamp = 0;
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

router.get('/', async (req, res) => {
    try {
        const isPos = req.query.pos === '1' || req.query.compact === '1';
        const { canViewCost } = await checkUserCostPermission(req);

        const now = Date.now();
        let allRows = cachedAllProducts;

        // Nếu cache chưa có hoặc đã quá 60s thì truy vấn Supabase
        if (!allRows || (now - cachedProductsTimestamp > PRODUCTS_CACHE_TTL_MS)) {
            const result = await pool.query('SELECT * FROM products ORDER BY id DESC');
            allRows = result.rows;
            cachedAllProducts = allRows;
            cachedProductsTimestamp = now;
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
                unit: p.unit,
                image_url: p.image_url,
                description: p.description
            }));
        } else {
            rows = allRows.map(p => {
                const r = { ...p };
                // Dọn sạch các cột rác cũ price_vip1..price_vip5 không còn sử dụng
                delete r.price_vip1;
                delete r.price_vip2;
                delete r.price_vip3;
                delete r.price_vip4;
                delete r.price_vip5;
                return r;
            });
        }

        // Bảo vệ bí mật kinh doanh: Chỉ cho phép Admin/Kế toán/Thu mua xem giá vốn nhập hàng
        if (!canViewCost) {
            rows.forEach(r => {
                delete r.import_price;
            });
        }
        res.json({ success: true, data: rows });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Endpoint BATCH / BULK IMPORT SIÊU TỐC CHO EXCEL & QUICK UPLOAD
router.post('/bulk', async (req, res) => {
    const client = await pool.connect();
    try {
        const { items } = req.body;
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, error: 'Danh sách sản phẩm trống!' });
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
            const vatRate = item.vat_rate !== undefined && item.vat_rate !== null ? parseFloat(item.vat_rate) : 8;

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
        await pool.query('DELETE FROM product_category_docs WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/', async (req, res) => {
    try {
        const { sku, product_name, category, category_id, category_ids: rawCatIds, description, bin_location, stocks, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual, cocq_files, datasheet_files, catalog_files, manual_files, desc_images, guide_images, project_images, extra_docs, import_price, retail_price, price_2, price_3, price_4, price_5, price_6, stock_qty, virtual_stock, unit, accounting_code, accounting_name, vat_rate } = req.body;
        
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

        const { canEditCost } = await checkUserCostPermission(req);
        const finalImportPrice = canEditCost && import_price !== undefined ? (parseFloat(import_price) || 0) : 0;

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

        const result = await pool.query(
            `INSERT INTO products (
                sku, product_name, category, category_id, category_ids, description, bin_location, 
                stocks, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual, 
                import_price, retail_price, price_2, price_3, price_4, price_5, price_6, 
                stock_qty, virtual_stock, unit, accounting_code, accounting_name, vat_rate,
                desc_images, guide_images, project_images, extra_docs,
                cocq_files, datasheet_files, catalog_files, manual_files
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26,
                $27::jsonb, $28::jsonb, $29::jsonb, $30::jsonb,
                $31::jsonb, $32::jsonb, $33::jsonb, $34::jsonb
            )
            ON CONFLICT (sku) DO UPDATE SET
                product_name = EXCLUDED.product_name,
                category = EXCLUDED.category,
                category_id = EXCLUDED.category_id,
                category_ids = EXCLUDED.category_ids,
                description = EXCLUDED.description,
                bin_location = EXCLUDED.bin_location,
                stocks = EXCLUDED.stocks,
                image_url = CASE WHEN EXCLUDED.image_url <> '' THEN EXCLUDED.image_url ELSE products.image_url END,
                doc_cocq = CASE WHEN EXCLUDED.doc_cocq <> '' THEN EXCLUDED.doc_cocq ELSE products.doc_cocq END,
                doc_datasheet = CASE WHEN EXCLUDED.doc_datasheet <> '' THEN EXCLUDED.doc_datasheet ELSE products.doc_datasheet END,
                doc_catalog = CASE WHEN EXCLUDED.doc_catalog <> '' THEN EXCLUDED.doc_catalog ELSE products.doc_catalog END,
                doc_manual = CASE WHEN EXCLUDED.doc_manual <> '' THEN EXCLUDED.doc_manual ELSE products.doc_manual END,
                import_price = (CASE WHEN ${canEditCost ? 'TRUE' : 'FALSE'} THEN EXCLUDED.import_price ELSE products.import_price END),
                retail_price = EXCLUDED.retail_price,
                price_2 = EXCLUDED.price_2,
                price_3 = EXCLUDED.price_3,
                price_4 = EXCLUDED.price_4,
                price_5 = EXCLUDED.price_5,
                price_6 = EXCLUDED.price_6,
                stock_qty = EXCLUDED.stock_qty,
                virtual_stock = EXCLUDED.virtual_stock,
                unit = EXCLUDED.unit,
                accounting_code = EXCLUDED.accounting_code,
                accounting_name = EXCLUDED.accounting_name,
                vat_rate = EXCLUDED.vat_rate,
                desc_images = EXCLUDED.desc_images,
                guide_images = EXCLUDED.guide_images,
                project_images = EXCLUDED.project_images,
                extra_docs = EXCLUDED.extra_docs,
                cocq_files = EXCLUDED.cocq_files,
                datasheet_files = EXCLUDED.datasheet_files,
                catalog_files = EXCLUDED.catalog_files,
                manual_files = EXCLUDED.manual_files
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
                parseInt(stock_qty) || 0, 
                parseInt(virtual_stock) || 0, 
                unit || 'Bộ', 
                accounting_code || cleanSku, 
                accounting_name || cleanName, 
                vat_rate !== undefined && vat_rate !== null ? parseFloat(vat_rate) : 8,
                cleanDescImages,
                cleanGuideImages,
                cleanProjectImages,
                cleanExtraDocs,
                JSON.stringify(arrCocq),
                JSON.stringify(arrDatasheet),
                JSON.stringify(arrCatalog),
                JSON.stringify(arrManual)
            ]
        );
        invalidateProductCache();
        res.json({ success: true, data: result.rows[0] });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.put('/:id', async (req, res) => {
    try {
        const { sku, product_name, category, category_id, category_ids: rawCatIds, description, bin_location, stocks, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual, cocq_files, datasheet_files, catalog_files, manual_files, desc_images, guide_images, project_images, extra_docs, import_price, retail_price, price_2, price_3, price_4, price_5, price_6, stock_qty, virtual_stock, unit, accounting_code, accounting_name, vat_rate } = req.body;
        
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
                manual_files = (CASE WHEN $41::boolean THEN $42::jsonb ELSE COALESCE(products.manual_files, '[]'::jsonb) END)
             WHERE id=$43`, 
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
                parseInt(stock_qty) || 0, 
                parseInt(virtual_stock) || 0, 
                unit || 'Bộ', 
                accounting_code || cleanSku, 
                accounting_name || cleanName, 
                vat_rate !== undefined ? parseFloat(vat_rate) : 8,
                hasDescImages, JSON.stringify(normalizeJsonArray(desc_images)),
                hasGuideImages, JSON.stringify(normalizeJsonArray(guide_images)),
                hasProjectImages, JSON.stringify(normalizeJsonArray(project_images)),
                hasExtraDocs, JSON.stringify(normalizeJsonArray(extra_docs)),
                hasCocqFiles, JSON.stringify(arrCocq),
                hasDatasheetFiles, JSON.stringify(arrDatasheet),
                hasCatalogFiles, JSON.stringify(arrCatalog),
                hasManualFiles, JSON.stringify(arrManual),
                req.params.id
            ]
        );

        // Tự động cập nhật lại lợi nhuận của toàn bộ đơn hàng có chứa sản phẩm này (chỉ khi có sửa giá vốn)
        if (finalImportPrice !== null) {
            try {
                await recalculateOrdersByProduct(req.params.id);
            } catch (recalcErr) {
                console.warn('Cảnh báo tự động tính lại lợi nhuận đơn hàng:', recalcErr.message);
            }
        }

        invalidateProductCache();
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

// Endpoint cập nhật nhanh thông tin kế toán (Dành cho Kế toán map mã hàng)
router.put('/:id/accounting', async (req, res) => {
    try {
        const { accounting_code, accounting_name, unit, vat_rate } = req.body;
        await pool.query(
            `UPDATE products SET 
                accounting_code = COALESCE($1, accounting_code),
                accounting_name = COALESCE($2, accounting_name),
                unit = COALESCE($3, unit),
                vat_rate = COALESCE($4, vat_rate)
             WHERE id = $5`,
            [accounting_code, accounting_name, unit, vat_rate, req.params.id]
        );
        invalidateProductCache();
        res.json({ success: true, message: 'Đã cập nhật thông tin kế toán của sản phẩm' });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.put('/:id/stock', async (req, res) => {
    try {
        const { stock_qty, virtual_stock } = req.body;
        const prodId = req.params.id;
        const sq = parseInt(stock_qty) || 0;
        const vq = parseInt(virtual_stock) || 0;

        const pRes = await pool.query("SELECT stocks FROM products WHERE id = $1", [prodId]);
        let stocks = (pRes.rows[0] && typeof pRes.rows[0].stocks === 'object') ? { ...pRes.rows[0].stocks } : {};
        const otherWh = (parseFloat(stocks['W_1787251173853']) || 0) + (parseFloat(stocks['W_1787299591212']) || 0);
        stocks['W_1787251248452'] = Math.max(0, sq - otherWh);
        stocks['W_1787251173853'] = stocks['W_1787251173853'] || 0;
        stocks['W_1787299591212'] = stocks['W_1787299591212'] || 0;

        await pool.query('UPDATE products SET stock_qty=$1, stocks=$2, virtual_stock=$3 WHERE id=$4', [sq, JSON.stringify(stocks), vq, prodId]);
        invalidateProductCache();
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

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
        
        // 5. Tự động cập nhật lại Giá vốn & Lợi nhuận chuẩn xác cho toàn bộ đơn hàng có chứa thiết bị này
        let updatedOrders = [];
        try {
            if (actualProdId) {
                updatedOrders = await recalculateOrdersByProduct(actualProdId);
            }
        } catch (recalcErr) {
            console.warn('Cảnh báo tự động tính lại lợi nhuận sau khi sửa giá vốn:', recalcErr.message);
        }

        invalidateProductCache();
        res.json({ 
            success: true, 
            message: 'Đã cập nhật giá vốn và chuẩn hóa lại lợi nhuận các đơn hàng thành công!', 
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
        await pool.query('DELETE FROM products WHERE id = $1', [req.params.id]);
        invalidateProductCache();
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

module.exports = router;

