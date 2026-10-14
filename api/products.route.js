const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { recalculateOrdersByProduct } = require('../services/orderProfit.service');

// Đảm bảo Unique Index và Defaults trên bảng products để hỗ trợ Bulk Upsert siêu tốc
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
        `);
    } catch (e) {
        console.warn('Init products unique index warning:', e.message);
    }
})();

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
            rows = allRows.map(p => ({ ...p }));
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

router.post('/', async (req, res) => {
    try {
        const { sku, product_name, category, category_id, category_ids: rawCatIds, description, bin_location, stocks, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual, import_price, retail_price, price_2, price_3, price_4, price_5, price_6, stock_qty, virtual_stock, unit, accounting_code, accounting_name, vat_rate } = req.body;
        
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

        const result = await pool.query(
            `INSERT INTO products (
                sku, product_name, category, category_id, category_ids, description, bin_location, 
                stocks, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual, 
                import_price, retail_price, price_2, price_3, price_4, price_5, price_6, 
                stock_qty, virtual_stock, unit, accounting_code, accounting_name, vat_rate
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26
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
                vat_rate = EXCLUDED.vat_rate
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
                doc_cocq || '', 
                doc_datasheet || '', 
                doc_catalog || '', 
                doc_manual || '', 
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
                vat_rate !== undefined && vat_rate !== null ? parseFloat(vat_rate) : 8
            ]
        );
        invalidateProductCache();
        res.json({ success: true, data: result.rows[0] });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.put('/:id', async (req, res) => {
    try {
        const { sku, product_name, category, category_id, category_ids: rawCatIds, description, bin_location, stocks, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual, import_price, retail_price, price_2, price_3, price_4, price_5, price_6, stock_qty, virtual_stock, unit, accounting_code, accounting_name, vat_rate } = req.body;
        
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

        await pool.query(
            `UPDATE products SET 
                sku=$1, product_name=$2, category=$3, category_id=$4, category_ids=$5, description=$6, bin_location=$7, stocks=$8, 
                image_url=$9, doc_cocq=$10, doc_datasheet=$11, doc_catalog=$12, doc_manual=$13, 
                import_price = (CASE WHEN $14::numeric IS NOT NULL THEN $14::numeric ELSE products.import_price END), 
                retail_price=$15, price_2=$16, price_3=$17, price_4=$18, price_5=$19, price_6=$20, 
                stock_qty=$21, virtual_stock=$22, unit=$23, accounting_code=$24, accounting_name=$25, vat_rate=$26 
             WHERE id=$27`, 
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
                doc_cocq || '', 
                doc_datasheet || '', 
                doc_catalog || '', 
                doc_manual || '', 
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

