const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const pool = require('../config/database');
const warehousePricing = require('../services/warehousePricing.service');
const holdingWp = require('../services/holdingWorkplace.service');
const companyContext = require('../services/companyContext.service');
const holdingAnalytics = require('../services/holdingAnalytics.service');

// =========================================================================
// SUNGO HOLDING — QUẢN LÝ CÔNG TY CON & ĐỒNG BỘ SẢN PHẨM 1 CHIỀU (HQ -> CON)
// - Mỗi Công ty Con chạy 1 DB PostgreSQL độc lập 100% (độc lập Đơn hàng,
//   Kế toán, Sổ quỹ, Công nợ, Khách hàng, VAT, Nhân sự).
// - Đồng bộ 1 chiều Danh mục + Sản phẩm từ Công ty Tổng -> Công ty Con:
//   * Giá vốn (import_price) Công ty Con = Giá Mức 4 (Giá Sỉ VIP) của Tổng.
//   * TUYỆT ĐỐI KHÔNG gửi Giá vốn gốc (container) hay Mức 5/6 của Tổng!
//   * KHÔNG đụng vào tồn kho thực (stocks / stock_qty) của Công ty Con!
// =========================================================================

function getHoldingApiKey() {
    if (process.env.HOLDING_API_KEY && process.env.HOLDING_API_KEY.length >= 16) {
        return process.env.HOLDING_API_KEY;
    }
    // Khóa dẫn xuất ổn định từ BACKUP_SECRET_KEY / JWT gốc nếu chưa cấu hình riêng
    const seed = process.env.BACKUP_SECRET_KEY || process.env.GOOGLE_CLIENT_SECRET || 'sungo-holding-internal-bridge';
    return crypto.createHash('sha256').update(`sungo-holding/v1:${seed}`).digest('hex');
}

function verifyHoldingKey(req, res, next) {
    const provided = String(req.headers['x-holding-key'] || '').trim();
    const expected = getHoldingApiKey();
    if (!provided || provided.length !== expected.length) {
        return res.status(403).json({ success: false, error: '⛔ Từ chối xác thực cầu nối Tập đoàn (HOLDING_KEY không hợp lệ).' });
    }
    const ok = crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
    if (!ok) {
        return res.status(403).json({ success: false, error: '⛔ Từ chối xác thực cầu nối Tập đoàn.' });
    }
    return next();
}

function isStrictHoldingAdmin(req) {
    if (req.user && req.user.is_holding_admin) return true;
    const role = String(req.user?.hq_role || req.user?.role || '').toUpperCase().trim();
    return ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR'].includes(role);
}

function isSubsidiaryInstance() {
    const code = String(process.env.COMPANY_CODE || 'HQ').toUpperCase().trim();
    return String(process.env.IS_SUBSIDIARY || '').toLowerCase() === 'true' || code !== 'HQ';
}

function safeNum(v) {
    if (v === null || v === undefined || v === '') return 0;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : 0;
}

// Tự động tạo bảng holding_subsidiaries trên Công ty Tổng (HQ)
async function ensureHoldingTable() {
    if (isSubsidiaryInstance()) return;
    await pool.query(`
        CREATE TABLE IF NOT EXISTS holding_subsidiaries (
            id SERIAL PRIMARY KEY,
            code VARCHAR(40) UNIQUE NOT NULL,
            name VARCHAR(255) NOT NULL,
            short_name VARCHAR(100) NOT NULL,
            domain VARCHAR(255) NOT NULL,
            internal_url VARCHAR(255) NOT NULL,
            db_name VARCHAR(120) DEFAULT '',
            color VARCHAR(30) DEFAULT '#059669',
            pricing_source_warehouse_id VARCHAR(80) DEFAULT 'DEFAULT',
            notes TEXT DEFAULT '',
            is_active BOOLEAN DEFAULT TRUE,
            last_sync_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ DEFAULT NOW()
        );
    `);

    // Đăng ký mặc định 2 công ty con: SUNGO Gia Lai & SUNGO BMT (idempotent)
    await pool.query(`
        INSERT INTO holding_subsidiaries (code, name, short_name, domain, internal_url, db_name, color, pricing_source_warehouse_id, notes)
        VALUES
            ('GIALAI', 'CÔNG TY TNHH SUNGO GIA LAI', 'SUNGO Gia Lai', 'gialai.sungo.vn', 'http://127.0.0.1:3011', 'sungo_gialai', '#059669', 'W_1793366963070', 'Công ty thành viên khu vực Gia Lai — Độc lập Đơn hàng, Kế toán, Công nợ & Khách hàng'),
            ('BMT', 'CÔNG TY TNHH SUNGO BMT', 'SUNGO BMT', 'bmt.sungo.vn', 'http://127.0.0.1:3012', 'sungo_bmt', '#d97706', 'DEFAULT', 'Công ty thành viên khu vực Buôn Ma Thuột (Đắk Lắk) — Độc lập Đơn hàng, Kế toán, Công nợ & Khách hàng')
        ON CONFLICT (code) DO NOTHING;
    `);
}

ensureHoldingTable().catch(err => console.warn('[Holding] Init table warning:', err.message));

// =========================================================================
// Helper: Truy vấn KPI trực tiếp của chính DB hiện tại (dùng cho cả HQ lẫn Công ty Con)
// =========================================================================
async function queryCurrentInstanceSummary() {
    const code = String(process.env.COMPANY_CODE || 'HQ').toUpperCase().trim();
    const fallbackName = process.env.COMPANY_NAME || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO';
    const shortName = process.env.COMPANY_SHORT || (code === 'HQ' ? 'SUNGO Tổng (HQ)' : `SUNGO ${code}`);

    const [
        setRes,
        ordRes,
        custRes,
        prodRes,
        empRes,
        cashRes
    ] = await Promise.all([
        pool.query(`SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('quote_store_name', 'quote_store_tax', 'quote_bank_name', 'quote_bank_account_number', 'company_hotline', 'warehouses')`).catch(() => ({ rows: [] })),
        pool.query(`
            SELECT
                COUNT(*) FILTER (WHERE DATE(created_at) = CURRENT_DATE AND UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY'))::int AS orders_today,
                COALESCE(SUM(CASE WHEN DATE(created_at) = CURRENT_DATE AND UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY') THEN COALESCE(total_amount,0) ELSE 0 END), 0) AS revenue_today,
                COUNT(*) FILTER (WHERE DATE_TRUNC('month', created_at) = DATE_TRUNC('month', CURRENT_DATE) AND UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY'))::int AS orders_month,
                COALESCE(SUM(CASE WHEN DATE_TRUNC('month', created_at) = DATE_TRUNC('month', CURRENT_DATE) AND UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY') THEN COALESCE(total_amount,0) ELSE 0 END), 0) AS revenue_month,
                COALESCE(SUM(CASE WHEN DATE_TRUNC('month', created_at) = DATE_TRUNC('month', CURRENT_DATE) AND UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY') THEN COALESCE(NULLIF(net_profit::text,'')::numeric, 0) ELSE 0 END), 0) AS profit_month,
                COUNT(*) FILTER (WHERE UPPER(COALESCE(status,'')) = 'PENDING')::int AS pending_orders,
                COUNT(*) FILTER (WHERE UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY'))::int AS total_orders
            FROM orders
        `).catch(() => ({ rows: [{}] })),
        pool.query(`
            SELECT
                COUNT(*)::int AS total_customers,
                COALESCE(SUM(GREATEST(0, COALESCE(current_debt, 0))), 0) AS total_receivable_debt
            FROM customers
        `).catch(() => ({ rows: [{}] })),
        pool.query(`
            SELECT
                COUNT(*)::int AS total_products,
                COALESCE(SUM(COALESCE(stock_qty, 0)), 0) AS total_stock_qty
            FROM products
        `).catch(() => ({ rows: [{}] })),
        pool.query(`SELECT COUNT(*)::int AS total_employees FROM employees`).catch(() => ({ rows: [{ total_employees: 0 }] })),
        pool.query(`
            SELECT
                COALESCE(SUM(CASE WHEN UPPER(COALESCE(type,'')) = 'THU' THEN COALESCE(amount,0) ELSE 0 END), 0) -
                COALESCE(SUM(CASE WHEN UPPER(COALESCE(type,'')) = 'CHI' THEN COALESCE(amount,0) ELSE 0 END), 0) AS cash_balance
            FROM cash_transactions
        `).catch(() => ({ rows: [{ cash_balance: 0 }] }))
    ]);

    const settingsMap = {};
    for (const r of setRes.rows || []) settingsMap[r.setting_key] = r.setting_value;

    const o = ordRes.rows[0] || {};
    const c = custRes.rows[0] || {};
    const p = prodRes.rows[0] || {};
    const e = empRes.rows[0] || {};
    const ca = cashRes.rows[0] || {};

    return {
        code,
        company_name: settingsMap.quote_store_name || fallbackName,
        short_name: shortName,
        tax_code: settingsMap.quote_store_tax || '',
        bank_name: settingsMap.quote_bank_name || '',
        bank_account: settingsMap.quote_bank_account_number || '',
        hotline: settingsMap.company_hotline || '',
        domain: process.env.COMPANY_DOMAIN || 'app.sungo.vn',
        online: true,
        metrics: {
            orders_today: parseInt(o.orders_today, 10) || 0,
            revenue_today: Math.round(safeNum(o.revenue_today)),
            orders_month: parseInt(o.orders_month, 10) || 0,
            revenue_month: Math.round(safeNum(o.revenue_month)),
            profit_month: Math.round(safeNum(o.profit_month)),
            pending_orders: parseInt(o.pending_orders, 10) || 0,
            total_orders: parseInt(o.total_orders, 10) || 0,
            total_customers: parseInt(c.total_customers, 10) || 0,
            total_receivable_debt: Math.round(safeNum(c.total_receivable_debt)),
            total_products: parseInt(p.total_products, 10) || 0,
            total_stock_qty: Number(safeNum(p.total_stock_qty).toFixed(2)),
            total_employees: parseInt(e.total_employees, 10) || 0,
            cash_balance: Math.round(safeNum(ca.cash_balance))
        }
    };
}

// =========================================================================
// A. INTERNAL ENDPOINTS (CHẠY TRÊN CÔNG TY CON, XÁC THỰC BẰNG X-HOLDING-KEY)
// =========================================================================

// GET /api/holding/internal/summary — Trả chỉ số tổng hợp của công ty con về cho HQ
router.get('/internal/summary', verifyHoldingKey, async (req, res) => {
    try {
        const data = await queryCurrentInstanceSummary();
        res.json({ success: true, data });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/holding/internal/sync-catalog — Nhận danh mục & sản phẩm 1 chiều từ Công ty Tổng
router.post('/internal/sync-catalog', verifyHoldingKey, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const categories = Array.isArray(req.body?.categories) ? req.body.categories : [];
        const products = Array.isArray(req.body?.products) ? req.body.products : [];
        const overwriteExistingPrices = req.body?.overwrite_existing_prices !== false;

        // 1. Đồng bộ Danh mục (giữ nguyên ID & parent_id chuẩn để cây danh mục khớp 100%)
        let catSynced = 0;
        for (const cat of categories) {
            if (!cat || !cat.id || !cat.name) continue;
            const cid = parseInt(cat.id, 10);
            const cExist = await client.query('SELECT 1 FROM categories WHERE id = $1 LIMIT 1', [cid]);
            if (cExist.rows.length > 0) {
                await client.query(`
                    UPDATE categories
                    SET name = $2,
                        parent_id = $3,
                        sort_order = $4,
                        description = COALESCE(NULLIF($5, ''), description)
                    WHERE id = $1
                `, [cid, String(cat.name).trim(), cat.parent_id ? parseInt(cat.parent_id, 10) : null, parseInt(cat.sort_order, 10) || 0, String(cat.description || '')]);
            } else {
                await client.query(`
                    INSERT INTO categories (id, name, parent_id, sort_order, description)
                    VALUES ($1, $2, $3, $4, $5)
                `, [cid, String(cat.name).trim(), cat.parent_id ? parseInt(cat.parent_id, 10) : null, parseInt(cat.sort_order, 10) || 0, String(cat.description || '')]);
            }
            catSynced++;
        }
        if (catSynced > 0) {
            await client.query(`SELECT setval(pg_get_serial_sequence('categories', 'id'), COALESCE((SELECT MAX(id) FROM categories), 1), true)`).catch(() => {});
        }

        // 2. Đồng bộ Sản phẩm (KHÔNG ĐỤNG TỒN KHO THỰC CỦA CÔNG TY CON, KHÔNG CHỨA GIÁ VỐN GỐC CỦA TỔNG)
        let insertedCount = 0;
        let updatedCount = 0;

        for (const p of products) {
            if (!p || !p.id || !p.product_name) continue;
            const pid = parseInt(p.id, 10);
            const sku = String(p.sku || '').trim();
            const transferCost = Math.max(0, Math.round(safeNum(p.transfer_cost)));
            const p1 = Math.max(0, Math.round(safeNum(p.retail_price)));
            const p2 = Math.max(0, Math.round(safeNum(p.price_2)));
            const p3 = Math.max(0, Math.round(safeNum(p.price_3)));
            const p4 = Math.max(0, Math.round(safeNum(p.price_4)));
            // Mức 5 & 6 trên Công ty Con khởi tạo bằng Mức 4 (công ty con không thấy mức 5/6 của Tổng)
            const p5 = p4;
            const p6 = p4;

            // Kiểm tra sản phẩm đã tồn tại theo ID hoặc SKU chưa
            let existId = null;
            const byId = await client.query('SELECT id FROM products WHERE id = $1 LIMIT 1', [pid]);
            if (byId.rows.length > 0) {
                existId = byId.rows[0].id;
            } else if (sku) {
                const bySku = await client.query(`SELECT id FROM products WHERE UPPER(TRIM(COALESCE(sku,''))) = UPPER($1) LIMIT 1`, [sku]);
                if (bySku.rows.length > 0) existId = bySku.rows[0].id;
            }

            const catIdsArr = Array.isArray(p.category_ids) ? p.category_ids.map(x => parseInt(x, 10)).filter(n => !isNaN(n)) : null;

            if (existId) {
                if (overwriteExistingPrices) {
                    await client.query(`
                        UPDATE products
                        SET sku = COALESCE(NULLIF($2, ''), sku),
                            product_name = $3,
                            category = $4,
                            category_id = $5,
                            category_ids = $6,
                            unit = $7,
                            vat_rate = $8,
                            brand = $9,
                            short_desc = COALESCE(NULLIF($10, ''), short_desc),
                            description = COALESCE(NULLIF($11, ''), description),
                            image_url = COALESCE(NULLIF($12, ''), image_url),
                            doc_cocq = COALESCE(NULLIF($13, ''), doc_cocq),
                            doc_datasheet = COALESCE(NULLIF($14, ''), doc_datasheet),
                            doc_catalog = COALESCE(NULLIF($15, ''), doc_catalog),
                            doc_manual = COALESCE(NULLIF($16, ''), doc_manual),
                            import_price = $17,
                            retail_price = $18,
                            price_2 = $19,
                            price_3 = $20,
                            price_4 = $21,
                            price_5 = $22,
                            price_6 = $23,
                            wholesale_price = $24
                        WHERE id = $1
                    `, [
                        existId, sku, p.product_name, p.category || 'Khác', p.category_id || null, catIdsArr,
                        p.unit || 'Bộ', safeNum(p.vat_rate), p.brand || '', p.short_desc || '', p.description || '',
                        p.image_url || '', p.doc_cocq || '', p.doc_datasheet || '', p.doc_catalog || '', p.doc_manual || '',
                        transferCost, p1, p2, p3, p4, p5, p6, String(p4)
                    ]);
                } else {
                    // Chỉ cập nhật thông tin mô tả/ảnh/danh mục & giá vốn nhập từ Tổng, giữ nguyên giá bán công ty con đã tự sửa
                    await client.query(`
                        UPDATE products
                        SET product_name = $2,
                            category = $3,
                            category_id = $4,
                            category_ids = $5,
                            unit = $6,
                            brand = $7,
                            short_desc = COALESCE(NULLIF($8, ''), short_desc),
                            description = COALESCE(NULLIF($9, ''), description),
                            image_url = COALESCE(NULLIF($10, ''), image_url),
                            doc_cocq = COALESCE(NULLIF($11, ''), doc_cocq),
                            doc_datasheet = COALESCE(NULLIF($12, ''), doc_datasheet),
                            doc_catalog = COALESCE(NULLIF($13, ''), doc_catalog),
                            doc_manual = COALESCE(NULLIF($14, ''), doc_manual),
                            import_price = $15
                        WHERE id = $1
                    `, [
                        existId, p.product_name, p.category || 'Khác', p.category_id || null, catIdsArr,
                        p.unit || 'Bộ', p.brand || '', p.short_desc || '', p.description || '',
                        p.image_url || '', p.doc_cocq || '', p.doc_datasheet || '', p.doc_catalog || '', p.doc_manual || '',
                        transferCost
                    ]);
                }
                updatedCount++;
            } else {
                // Thêm mới với TỒN KHO = 0 (độc lập tuyệt đối tồn kho với Tổng!) và GIỮ NGUYÊN ID để mã QR SUNGO:P:<id> khớp 100%!
                await client.query(`
                    INSERT INTO products (
                        id, sku, product_name, category, category_id, category_ids, unit, vat_rate, brand,
                        short_desc, description, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual,
                        import_price, retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price,
                        stock_qty, virtual_stock, stocks, supplier_stocks, warehouse_prices, created_at
                    ) VALUES (
                        $1, $2, $3, $4, $5, $6, $7, $8, $9,
                        $10, $11, $12, $13, $14, $15, $16,
                        $17, $18, $19, $20, $21, $22, $23, $24,
                        0, 0, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, NOW()
                    )
                `, [
                    pid, sku, p.product_name, p.category || 'Khác', p.category_id || null, catIdsArr,
                    p.unit || 'Bộ', safeNum(p.vat_rate), p.brand || '',
                    p.short_desc || '', p.description || '', p.image_url || '',
                    p.doc_cocq || '', p.doc_datasheet || '', p.doc_catalog || '', p.doc_manual || '',
                    transferCost, p1, p2, p3, p4, p5, p6, String(p4)
                ]);
                insertedCount++;
            }
        }

        if (insertedCount > 0) {
            await client.query(`SELECT setval(pg_get_serial_sequence('products', 'id'), COALESCE((SELECT MAX(id) FROM products), 1), true)`).catch(() => {});
        }

        await client.query('COMMIT');

        // Xóa cache sản phẩm trên Công ty Con để hiển thị tức thì
        try {
            const pr = require('./products.route');
            if (pr && typeof pr.invalidateProductCache === 'function') pr.invalidateProductCache();
        } catch (_) {}

        res.json({
            success: true,
            categories_synced: catSynced,
            products_inserted: insertedCount,
            products_updated: updatedCount,
            total_processed: insertedCount + updatedCount
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('[Holding sync-catalog] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// =========================================================================
// B. HQ HOLDING MANAGEMENT ENDPOINTS (CHỈ ADMIN / GIÁM ĐỐC TẠI CÔNG TY TỔNG)
// =========================================================================

// GET /api/holding/overview — Tổng hợp trực tiếp toàn Tập đoàn (HQ + tất cả Công ty Con)
router.get('/overview', async (req, res) => {
    if (!isStrictHoldingAdmin(req)) {
        return res.status(403).json({ success: false, error: '⛔ Chỉ Giám Đốc / Admin mới được xem Báo cáo Tập đoàn!' });
    }
    if (isSubsidiaryInstance()) {
        return res.status(403).json({ success: false, error: '⛔ Chức năng Quản lý Tập đoàn chỉ khả dụng tại Công ty Tổng (app.sungo.vn)!' });
    }
    try {
        await ensureHoldingTable();
        const hqMeta = await companyContext.getCompanyByCode('HQ');
        const hqSummary = hqMeta
            ? await companyContext.queryCompanySummaryDirect(hqMeta)
            : await queryCurrentInstanceSummary();
        hqSummary.is_hq = true;
        hqSummary.color = '#f59e0b';

        const includeInactive = String(req.query.include_inactive || '') === '1';
        const subRes = await pool.hq.query(
            includeInactive
                ? 'SELECT * FROM holding_subsidiaries ORDER BY is_active DESC, id ASC'
                : 'SELECT * FROM holding_subsidiaries WHERE is_active = TRUE ORDER BY id ASC'
        );
        const inactiveRes = await pool.hq.query('SELECT COUNT(*)::int AS cnt FROM holding_subsidiaries WHERE is_active = FALSE').catch(() => ({ rows: [{ cnt: 0 }] }));
        const inactiveCount = inactiveRes.rows[0]?.cnt || 0;

        // Đếm số nhân sự đang có quyền truy cập từng công ty
        const [memCountRes, adminCntRes, totalUsersRes] = await Promise.all([
            pool.hq.query('SELECT UPPER(company_code) AS code, COUNT(*) FILTER (WHERE is_active = TRUE)::int AS active_cnt, COUNT(*) FILTER (WHERE is_active = FALSE)::int AS disabled_cnt FROM user_company_memberships GROUP BY UPPER(company_code)').catch(() => ({ rows: [] })),
            pool.hq.query("SELECT COUNT(*)::int AS cnt FROM users WHERE UPPER(COALESCE(role,'')) IN ('ADMIN','SUPER_ADMIN','GIAM_DOC') AND COALESCE(is_active,TRUE)=TRUE AND UPPER(COALESCE(status,'ACTIVE')) NOT IN ('DELETED','DISABLED','TERMINATED')").catch(() => ({ rows: [{ cnt: 1 }] })),
            pool.hq.query("SELECT COUNT(*)::int AS cnt FROM users WHERE COALESCE(is_active,TRUE)=TRUE AND UPPER(COALESCE(status,'ACTIVE')) NOT IN ('DELETED','DISABLED','TERMINATED')").catch(() => ({ rows: [{ cnt: 1 }] }))
        ]);
        const memStats = new Map((memCountRes.rows || []).map(r => [r.code, r]));
        const adminCnt = adminCntRes.rows[0]?.cnt || 1;
        const totalUsers = totalUsersRes.rows[0]?.cnt || 1;

        hqSummary.member_count = Math.max(adminCnt, totalUsers - (memStats.get('HQ')?.disabled_cnt || 0));

        // Đọc KPI trực tiếp từ PostgreSQL của từng Công ty thành viên (siêu nhanh ~5ms, hoạt động kể cả khi tắt PM2 clone)
        const subsidiaries = await Promise.all(subRes.rows.map(async (sub) => {
            const subCode = String(sub.code || '').toUpperCase().trim();
            const subMemCount = adminCnt + (memStats.get(subCode)?.active_cnt || 0);
            if (sub.db_name) {
                const direct = await companyContext.queryCompanySummaryDirect({
                    ...sub,
                    code: subCode,
                    is_hq: false
                });
                if (direct && direct.online) {
                    return {
                        ...sub,
                        online: true,
                        live_company_name: direct.company_name || sub.name,
                        tax_code: direct.tax_code || sub.tax_code || '',
                        address: direct.address || sub.address || '',
                        logo_url: direct.logo_url || sub.logo_url || '',
                        bank_code: direct.bank_code || '',
                        bank_name: direct.bank_name || '',
                        bank_account: direct.bank_account || '',
                        hotline: direct.hotline || sub.phone || '',
                        setup_status: direct.setup_status || null,
                        member_count: subMemCount,
                        warehouses: direct.warehouses || [],
                        metrics: direct.metrics
                    };
                }
            }
            if (!sub.internal_url) {
                return { ...sub, online: false, error: 'Không kết nối được CSDL', metrics: null };
            }
            const holdingKey = getHoldingApiKey();
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 4500);
            try {
                const resp = await fetch(`${sub.internal_url.replace(/\/+$/, '')}/api/holding/internal/summary`, {
                    headers: { 'x-holding-key': holdingKey },
                    signal: controller.signal
                });
                const json = await resp.json();
                if (resp.ok && json.success && json.data) {
                    return {
                        ...sub,
                        online: true,
                        live_company_name: json.data.company_name || sub.name,
                        tax_code: json.data.tax_code || '',
                        bank_name: json.data.bank_name || '',
                        bank_account: json.data.bank_account || '',
                        hotline: json.data.hotline || '',
                        metrics: json.data.metrics
                    };
                }
                return { ...sub, online: false, error: json.error || `HTTP ${resp.status}`, metrics: null };
            } catch (e) {
                return { ...sub, online: false, error: 'Đang khởi động hoặc tạm offline', metrics: null };
            } finally {
                clearTimeout(timer);
            }
        }));

        // Cộng gộp KPI toàn Tập đoàn (chỉ tính các công ty đang hoạt động)
        const activeSubs = subsidiaries.filter(s => s.is_active !== false);
        const allItems = [hqSummary, ...activeSubs.filter(s => s.online && s.metrics)];
        const consolidated = {
            companies_total: 1 + activeSubs.length,
            companies_online: allItems.length,
            companies_inactive: inactiveCount,
            orders_today: allItems.reduce((s, x) => s + (x.metrics?.orders_today || 0), 0),
            revenue_today: allItems.reduce((s, x) => s + (x.metrics?.revenue_today || 0), 0),
            orders_month: allItems.reduce((s, x) => s + (x.metrics?.orders_month || 0), 0),
            revenue_month: allItems.reduce((s, x) => s + (x.metrics?.revenue_month || 0), 0),
            profit_month: allItems.reduce((s, x) => s + (x.metrics?.profit_month || 0), 0),
            total_customers: allItems.reduce((s, x) => s + (x.metrics?.total_customers || 0), 0),
            total_receivable_debt: allItems.reduce((s, x) => s + (x.metrics?.total_receivable_debt || 0), 0),
            cash_balance: allItems.reduce((s, x) => s + (x.metrics?.cash_balance || 0), 0),
            total_stock_qty: Number(allItems.reduce((s, x) => s + (x.metrics?.total_stock_qty || 0), 0).toFixed(2))
        };

        res.json({
            success: true,
            consolidated,
            hq: hqSummary,
            subsidiaries
        });
    } catch (err) {
        console.error('[Holding overview] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/holding/sync-catalog/:code — Đẩy danh mục & sản phẩm 1 chiều từ HQ -> 1 hoặc tất cả Công ty Con
router.post('/sync-catalog/:code', async (req, res) => {
    if (!isStrictHoldingAdmin(req)) {
        return res.status(403).json({ success: false, error: '⛔ Chỉ Giám Đốc / Admin mới được đồng bộ sản phẩm Tập đoàn!' });
    }
    if (isSubsidiaryInstance()) {
        return res.status(403).json({ success: false, error: '⛔ Chỉ thực hiện đồng bộ từ Công ty Tổng (app.sungo.vn)!' });
    }
    try {
        await ensureHoldingTable();
        const targetCode = String(req.params.code || '').toUpperCase().trim();
        const overwriteExistingPrices = req.body?.overwrite_existing_prices !== false;

        const subQuery = targetCode === 'ALL'
            ? await pool.query('SELECT * FROM holding_subsidiaries WHERE is_active = TRUE ORDER BY id ASC')
            : await pool.query('SELECT * FROM holding_subsidiaries WHERE UPPER(code) = $1 LIMIT 1', [targetCode]);

        if (subQuery.rows.length === 0) {
            return res.status(404).json({ success: false, error: `Không tìm thấy công ty con "${targetCode}"!` });
        }

        const [catRes, prodRes] = await Promise.all([
            pool.query('SELECT id, name, parent_id, sort_order, description FROM categories ORDER BY parent_id NULLS FIRST, id ASC'),
            pool.query(`
                SELECT id, sku, product_name, category, category_id, category_ids, unit, vat_rate, brand,
                       short_desc, description, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual,
                       retail_price, price_2, price_3, price_4, wholesale_price, warehouse_prices
                FROM products
                ORDER BY id ASC
            `)
        ]);

        const holdingKey = getHoldingApiKey();
        const results = [];

        for (const sub of subQuery.rows) {
            const whId = (sub.pricing_source_warehouse_id && sub.pricing_source_warehouse_id !== 'DEFAULT')
                ? sub.pricing_source_warehouse_id
                : null;

            // Chuẩn hóa giá cho từng Công ty Con:
            // - Giá vốn nhập của Công ty Con = Giá Mức 4 (Giá Sỉ VIP) theo kho định giá tương ứng
            // - TUYỆT ĐỐI KHÔNG gửi import_price gốc (container) hay price_5 / price_6 của HQ!
            const sanitizedProducts = prodRes.rows.map(p => {
                const eff = warehousePricing.resolveProductEffectivePricing(p, {
                    warehouseId: whId,
                    sourceType: 'WAREHOUSE'
                });
                const p1 = Math.max(0, Math.round(safeNum(eff.retail_price)));
                const p2 = Math.max(0, Math.round(safeNum(eff.price_2))) || p1;
                const p3 = Math.max(0, Math.round(safeNum(eff.price_3))) || p2;
                const p4 = Math.max(0, Math.round(safeNum(eff.price_4))) || p3;

                return {
                    id: p.id,
                    sku: p.sku || '',
                    product_name: p.product_name || '',
                    category: p.category || 'Khác',
                    category_id: p.category_id || null,
                    category_ids: p.category_ids || null,
                    unit: p.unit || 'Bộ',
                    vat_rate: safeNum(p.vat_rate),
                    brand: p.brand || '',
                    short_desc: p.short_desc || '',
                    description: p.description || '',
                    image_url: p.image_url || '',
                    doc_cocq: p.doc_cocq || '',
                    doc_datasheet: p.doc_datasheet || '',
                    doc_catalog: p.doc_catalog || '',
                    doc_manual: p.doc_manual || '',
                    transfer_cost: p4, // Giá vốn Công ty Con = Mức 4 của Tổng!
                    retail_price: p1,
                    price_2: p2,
                    price_3: p3,
                    price_4: p4
                };
            });

            try {
                // Ưu tiên đồng bộ trực tiếp vào DB Công ty Con (nhanh & không phụ thuộc process PM2 phụ)
                if (sub.db_name) {
                    const syncRes = await companyContext.syncCatalogToCompanyDirect(
                        { ...sub, code: String(sub.code || '').toUpperCase().trim(), is_hq: false },
                        { overwriteExistingPrices }
                    );
                    try {
                        const pr = require('./products.route');
                        if (pr && typeof pr.invalidateProductCache === 'function') {
                            pr.invalidateProductCache(String(sub.code || '').toUpperCase().trim());
                        }
                    } catch (_) {}
                    results.push({ code: sub.code, name: sub.short_name, success: true, ...syncRes });
                } else {
                    const resp = await fetch(`${sub.internal_url.replace(/\/+$/, '')}/api/holding/internal/sync-catalog`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'x-holding-key': holdingKey
                        },
                        body: JSON.stringify({
                            categories: catRes.rows,
                            products: sanitizedProducts,
                            overwrite_existing_prices: overwriteExistingPrices
                        })
                    });
                    const json = await resp.json();
                    if (resp.ok && json.success) {
                        await pool.hq.query('UPDATE holding_subsidiaries SET last_sync_at = NOW() WHERE id = $1', [sub.id]);
                        results.push({ code: sub.code, name: sub.short_name, success: true, ...json });
                    } else {
                        results.push({ code: sub.code, name: sub.short_name, success: false, error: json.error || `HTTP ${resp.status}` });
                    }
                }
            } catch (e) {
                results.push({ code: sub.code, name: sub.short_name, success: false, error: e.message });
            }
        }

        res.json({
            success: results.every(r => r.success),
            message: results.map(r => r.success
                ? `✅ ${r.name}: +${r.products_inserted} mới, cập nhật ${r.products_updated} SP`
                : `❌ ${r.name}: ${r.error}`
            ).join(' | '),
            results
        });
    } catch (err) {
        console.error('[Holding sync-catalog HQ] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// C. CẦU NỐI WORKPLACE LIÊN CÔNG TY (HQ <-> CÔNG TY CON, XÁC THỰC X-HOLDING-KEY)
// =========================================================================

function wpNormalizeCreatedAt(val) {
    if (!val) return val;
    if (val instanceof Date) return val.toISOString();
    let s = String(val).trim();
    if (!s) return s;
    if (s.includes(' ') && !s.includes('T')) s = s.replace(' ', 'T');
    if (!s.endsWith('Z') && !/[+-]\d{2}(:?\d{2})?$/.test(s)) s += '+07:00';
    return s;
}

function wpNormalizeMessage(m) {
    if (!m) return m;
    if (m.created_at) m.created_at = wpNormalizeCreatedAt(m.created_at);
    if (m.updated_at) m.updated_at = wpNormalizeCreatedAt(m.updated_at);
    return m;
}

function wpDeterministicVersion(messages) {
    if (!messages || messages.length === 0) return 'v0';
    const latest = messages[messages.length - 1];
    const first = messages[0];
    const latestUpd = latest.updated_at || latest.created_at || '';
    return `${first.id}_${latest.id}_${messages.length}_${latestUpd}`;
}

async function assertSubChannelAccessOnHq(hqChannelId, companyCode, userId, isAdmin) {
    const co = String(companyCode || '').toUpperCase().trim();
    const uid = parseInt(userId, 10) || 0;
    const cid = parseInt(hqChannelId, 10) || 0;
    if (!cid || !co || !uid) return { ok: false, status: 400, error: 'Thiếu thông tin xác thực thành viên liên công ty!' };

    const chanRes = await pool.query(`SELECT id, name, slug, description, icon, type, is_announcement_only, is_cross_company FROM workplace_channels WHERE id = $1`, [cid]);
    if (chanRes.rows.length === 0) return { ok: false, status: 404, error: 'Nhóm liên công ty không tồn tại!' };
    const channel = chanRes.rows[0];
    if (!channel.is_cross_company) {
        return { ok: false, status: 403, error: 'Kênh này không phải nhóm liên công ty!' };
    }

    const directMem = await pool.query(
        `SELECT 1 FROM workplace_cross_company_members WHERE channel_id = $1 AND UPPER(company_code) = $2 AND user_id = $3 LIMIT 1`,
        [cid, co, uid]
    );
    if (directMem.rows.length > 0) return { ok: true, channel };

    if (isAdmin) {
        const anyFromBranch = await pool.query(
            `SELECT 1 FROM workplace_cross_company_members WHERE channel_id = $1 AND UPPER(company_code) = $2 LIMIT 1`,
            [cid, co]
        );
        if (anyFromBranch.rows.length > 0) return { ok: true, channel };
    }

    return { ok: false, status: 403, error: 'Bạn không nằm trong danh sách thành viên nhóm liên công ty này!' };
}

// 1. GET /api/holding/internal/workplace/users — Trả danh sách nhân sự đang hoạt động của công ty hiện tại
router.get('/internal/workplace/users', verifyHoldingKey, async (req, res) => {
    try {
        const meta = holdingWp.getCurrentCompanyMeta();
        const usersRes = await pool.query(`
            SELECT u.id, u.username, u.full_name, u.role, u.emp_id, u.avatar_url,
                   COALESCE(e.position, u.role) AS position,
                   COALESCE(e.department_role, '') AS department,
                   COALESCE(e.phone, '') AS phone
            FROM users u
            LEFT JOIN employees e ON UPPER(e.emp_code) = UPPER(u.emp_id)
            WHERE COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
              AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED', 'BLOCKED', 'DELETED', 'NGHI_VIEC')
            ORDER BY u.full_name ASC, u.id ASC
        `);

        const users = (usersRes.rows || []).map(u => ({
            id: u.id,
            username: u.username,
            full_name: u.full_name || u.username,
            role: u.role || 'SALE',
            position: u.position || u.role || '',
            department: u.department || '',
            phone: u.phone || '',
            avatar_url: holdingWp.absolutizeMediaUrl(u.avatar_url || '', meta.domain),
            company_code: meta.code,
            company_name: meta.short_name,
            company_color: meta.color
        }));

        res.json({ success: true, company: meta, users });
    } catch (err) {
        console.error('[HoldingWorkplace] GET users error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2. POST /api/holding/internal/workplace/notify — Công ty Con nhận tín hiệu tin nhắn/nhóm mới từ HQ để bắn SSE + Chuông + Web Push tức thì
router.post('/internal/workplace/notify', verifyHoldingKey, async (req, res) => {
    try {
        const { event_type = 'MESSAGE', hq_channel_id, channel_name, target_user_ids = [], message = null, notice_text = '', hq_domain = 'app.sungo.vn' } = req.body || {};
        const subChanId = holdingWp.toSubChannelId(hq_channel_id);
        const userIds = Array.isArray(target_user_ids) ? target_user_ids.map(x => parseInt(x, 10)).filter(n => n > 0) : [];
        if (!subChanId || userIds.length === 0) {
            return res.json({ success: true, delivered: 0 });
        }

        const notificationService = require('../services/notification.service');

        if (event_type === 'CHANNEL_CREATED' || event_type === 'MEMBERS_UPDATED') {
            const title = `🌐 Nhóm Liên Công Ty: ${channel_name || 'Nhóm mới'}`;
            const body = notice_text || `Ban Giám Đốc vừa thêm bạn vào nhóm liên công ty "${channel_name}".`;
            notificationService.createNotification({
                type: 'MESSAGE',
                title,
                body,
                link: `#workplace?channel_id=${subChanId}`,
                sender_id: null,
                sender_name: 'Ban Giám Đốc SUNGO',
                recipient_id: null,
                target_user_ids: userIds,
                target_roles: [],
                data: { channel_id: subChanId, is_cross_company: true, refresh_channels: true }
            }).catch(() => {});

            notificationService.broadcastToUsers(userIds, 'workplace_channels_refresh', {
                channel_id: subChanId,
                channel_name
            });
            return res.json({ success: true, delivered: userIds.length });
        }

        if (message) {
            const subMsg = holdingWp.offsetMessageForSub(message, hq_domain);
            const senderLabel = subMsg.sender_company_name
                ? `${subMsg.sender_name} (${subMsg.sender_company_name})`
                : (subMsg.sender_name || 'Đồng nghiệp');
            const notifTitle = `🌐 [${channel_name || 'Liên Công Ty'}] ${senderLabel}`;
            let notifBody = String(subMsg.content || '').trim();
            if (subMsg.message_type === 'AUDIO') notifBody = '🎙️ [Tin nhắn thoại ghi âm]';
            else if (!notifBody && Array.isArray(subMsg.attachments) && subMsg.attachments.length > 0) {
                notifBody = `[Đã gửi ${subMsg.attachments.length} tệp đính kèm / hình ảnh]`;
            } else if (notifBody.length > 90) {
                notifBody = notifBody.slice(0, 90) + '...';
            }

            notificationService.createNotification({
                type: 'MESSAGE',
                title: notifTitle,
                body: notifBody,
                link: `#workplace?channel_id=${subChanId}`,
                sender_id: null,
                sender_name: senderLabel,
                recipient_id: null,
                target_user_ids: userIds,
                target_roles: [],
                data: {
                    message_id: subMsg.id,
                    channel_id: subChanId,
                    direct_user_id: null,
                    is_cross_company: true
                }
            }).catch(() => {});

            notificationService.broadcastToUsers(userIds, 'workplace_message', {
                message: subMsg,
                channel_id: subChanId,
                direct_user_id: null,
                sender_id: subMsg.sender_external_user_id || subMsg.sender_id || null,
                sender_company_code: subMsg.sender_company_code || 'HQ',
                sender_name: subMsg.sender_name
            });

            try {
                const pushService = require('../services/push.service');
                pushService.sendPushToUsers(userIds, {
                    title: notifTitle,
                    body: notifBody,
                    url: `/dashboard.html#workplace?channel_id=${subChanId}`,
                    tag: `wp-chan-${subChanId}`
                }, null).catch(() => {});
            } catch (pushErr) {}
        }

        res.json({ success: true, delivered: userIds.length });
    } catch (err) {
        console.error('[HoldingWorkplace] POST notify error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3. GET /api/holding/internal/workplace/order-preview/:orderId — Trả phiếu đơn hàng ĐÃ LỌC SẠCH GIÁ VỐN để in liên công ty
router.get('/internal/workplace/order-preview/:orderId', verifyHoldingKey, async (req, res) => {
    try {
        const orderId = parseInt(req.params.orderId, 10);
        if (!orderId || isNaN(orderId)) {
            return res.status(400).json({ success: false, error: 'Mã đơn hàng không hợp lệ!' });
        }

        // Nếu HQ nhận yêu cầu chuyển tiếp sang 1 Công ty Con khác (VD: Gia Lai xem phiếu đơn của BMT)
        const targetCompany = String(req.query.target_company || '').toUpperCase().trim();
        if (!isSubsidiaryInstance() && targetCompany && targetCompany !== 'HQ') {
            const subRes = await pool.query(`SELECT internal_url FROM holding_subsidiaries WHERE UPPER(code) = $1 AND is_active = TRUE LIMIT 1`, [targetCompany]);
            if (!subRes.rows.length) {
                return res.status(404).json({ success: false, error: `Không tìm thấy công ty con [${targetCompany}]!` });
            }
            const fwd = await holdingWp.fetchInternal(subRes.rows[0].internal_url, `/api/holding/internal/workplace/order-preview/${orderId}`);
            return res.status(fwd.ok ? 200 : fwd.status).json(fwd.data || { success: false, error: 'Không tải được phiếu đơn hàng!' });
        }

        const [orderRes, itemsRes, settingsRes] = await Promise.all([
            pool.query(`
                SELECT o.*,
                       c.full_name AS customer_name_joined,
                       c.phone AS customer_phone,
                       c.address AS customer_address,
                       e.full_name AS salesperson_name
                FROM orders o
                LEFT JOIN customers c ON o.customer_id = c.id
                LEFT JOIN employees e ON o.employee_id = e.id
                WHERE o.id = $1
            `, [orderId]),
            pool.query(`
                SELECT oi.id, oi.order_id, oi.product_id, oi.quantity, oi.price, oi.total,
                       oi.serial_number, oi.note, oi.warehouse_id, oi.warehouse_name,
                       oi.warranty_type, oi.warranty_months,
                       COALESCE(oi.product_name, p.product_name, 'Thiết bị') AS product_name,
                       COALESCE(oi.sku, p.sku, 'N/A') AS sku,
                       COALESCE(p.unit, 'Bộ') AS unit,
                       COALESCE(p.vat_rate, 10)::numeric AS vat_rate
                FROM order_items oi
                LEFT JOIN products p ON oi.product_id = p.id
                WHERE oi.order_id = $1
                ORDER BY oi.id ASC
            `, [orderId]),
            pool.query(`SELECT setting_key, setting_value FROM system_settings`).catch(() => ({ rows: [] }))
        ]);

        if (orderRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng!' });
        }

        const ord = {
            ...orderRes.rows[0],
            customer_name: orderRes.rows[0].customer_name || orderRes.rows[0].customer_name_joined || 'Khách hàng',
            items: itemsRes.rows || []
        };
        const safeOrder = holdingWp.sanitizeOrderForCrossCompany(ord);

        const settings = {};
        for (const row of settingsRes.rows || []) {
            if (!String(row.setting_key || '').toLowerCase().includes('secret') && !String(row.setting_key || '').toLowerCase().includes('token') && !String(row.setting_key || '').toLowerCase().includes('password')) {
                settings[row.setting_key] = row.setting_value;
            }
        }

        res.json({
            success: true,
            company: holdingWp.getCurrentCompanyMeta(),
            order: safeOrder,
            settings
        });
    } catch (err) {
        console.error('[HoldingWorkplace] order-preview error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 4. GET /api/holding/internal/workplace/channels — Chạy trên HQ: Trả danh sách nhóm Liên Công Ty cho 1 nhân viên Công ty Con
router.get('/internal/workplace/channels', verifyHoldingKey, async (req, res) => {
    try {
        if (isSubsidiaryInstance()) {
            return res.status(400).json({ success: false, error: 'Endpoint chỉ phục vụ trên máy chủ Hội Sở (HQ)!' });
        }
        await holdingWp.ensureCrossCompanyTables(pool);

        const co = String(req.query.company_code || '').toUpperCase().trim();
        const uid = parseInt(req.query.user_id, 10) || 0;
        const isAdmin = String(req.query.is_admin || '').toLowerCase() === 'true';

        if (!co || !uid) {
            return res.status(400).json({ success: false, error: 'Thiếu company_code hoặc user_id!' });
        }

        const channelsRes = await pool.query(`
            SELECT c.*,
                   (SELECT COUNT(*)::int FROM workplace_messages m WHERE m.channel_id = c.id) AS total_messages,
                   lm.content AS last_message,
                   lm.sender_name AS last_sender_name,
                   lm.sender_company_name AS last_sender_company_name,
                   lm.message_type AS last_message_type,
                   lm.created_at AS last_activity,
                   COALESCE(mc.cnt, 0)::int AS member_count,
                   COALESCE(pc.companies, '[]'::jsonb) AS participating_companies,
                   TRUE AS is_member,
                   (
                       SELECT COUNT(*)::int
                       FROM workplace_messages m
                       WHERE m.channel_id = c.id
                         AND NOT (UPPER(COALESCE(m.sender_company_code, 'HQ')) = $1 AND COALESCE(m.sender_external_user_id, m.sender_id, -1) = $2)
                         AND m.id > COALESCE(rr.last_read_message_id, 0)
                   ) AS unread_count
            FROM workplace_channels c
            LEFT JOIN LATERAL (
                SELECT m.content, m.sender_name, m.sender_company_name, m.message_type, m.created_at
                FROM workplace_messages m WHERE m.channel_id = c.id ORDER BY m.id DESC LIMIT 1
            ) lm ON TRUE
            LEFT JOIN LATERAL (
                SELECT COUNT(*)::int AS cnt FROM workplace_cross_company_members cm WHERE cm.channel_id = c.id
            ) mc ON TRUE
            LEFT JOIN LATERAL (
                SELECT jsonb_agg(DISTINCT jsonb_build_object(
                    'code', cm.company_code,
                    'name', COALESCE(NULLIF(cm.company_name, ''), cm.company_code),
                    'color', COALESCE(NULLIF(cm.company_color, ''), '#f59e0b')
                )) AS companies
                FROM workplace_cross_company_members cm
                WHERE cm.channel_id = c.id
            ) pc ON TRUE
            LEFT JOIN workplace_cross_read_receipts rr
                   ON UPPER(rr.company_code) = $1 AND rr.user_id = $2 AND rr.channel_id = c.id
            WHERE c.is_cross_company = TRUE
              AND (
                  EXISTS (
                      SELECT 1 FROM workplace_cross_company_members cm
                      WHERE cm.channel_id = c.id AND UPPER(cm.company_code) = $1 AND cm.user_id = $2
                  )
                  OR (
                      $3 = TRUE AND EXISTS (
                          SELECT 1 FROM workplace_cross_company_members cm
                          WHERE cm.channel_id = c.id AND UPPER(cm.company_code) = $1
                      )
                  )
              )
            ORDER BY COALESCE(lm.created_at, c.created_at) DESC, c.id DESC
        `, [co, uid, isAdmin]);

        const hqMeta = holdingWp.getCurrentCompanyMeta();
        const channels = (channelsRes.rows || []).map(c => ({
            ...c,
            last_activity: c.last_activity ? wpNormalizeCreatedAt(c.last_activity) : null,
            unread_count: parseInt(c.unread_count, 10) || 0,
            member_count: parseInt(c.member_count, 10) || 0,
            is_cross_company: true,
            hq_domain: hqMeta.domain
        }));

        res.json({ success: true, hq_domain: hqMeta.domain, channels });
    } catch (err) {
        console.error('[HoldingWorkplace] GET channels error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5. GET /api/holding/internal/workplace/channels/:hqChannelId/members — Danh sách thành viên nhóm liên công ty (chế độ xem cho Công ty Con)
router.get('/internal/workplace/channels/:hqChannelId/members', verifyHoldingKey, async (req, res) => {
    try {
        await holdingWp.ensureCrossCompanyTables(pool);
        const hqChannelId = parseInt(req.params.hqChannelId, 10);
        const co = String(req.query.company_code || '').toUpperCase().trim();
        const uid = parseInt(req.query.user_id, 10) || 0;
        const isAdmin = String(req.query.is_admin || '').toLowerCase() === 'true';

        const check = await assertSubChannelAccessOnHq(hqChannelId, co, uid, isAdmin);
        if (!check.ok) return res.status(check.status).json({ success: false, error: check.error });

        const memRes = await pool.query(`
            SELECT m.company_code, m.company_name, m.company_color, m.user_id, m.username, m.full_name, m.role, m.position, m.avatar_url,
                   u.avatar_url AS hq_avatar_url
            FROM workplace_cross_company_members m
            LEFT JOIN users u ON UPPER(m.company_code) = 'HQ' AND u.id = m.user_id
            WHERE m.channel_id = $1
            ORDER BY CASE WHEN UPPER(m.company_code) = 'HQ' THEN 0 ELSE 1 END, m.company_code ASC, m.full_name ASC
        `, [hqChannelId]);

        const hqMeta = holdingWp.getCurrentCompanyMeta();
        const members = (memRes.rows || []).map(r => ({
            company_code: r.company_code,
            company_name: r.company_name || r.company_code,
            company_color: r.company_color || '#f59e0b',
            user_id: r.user_id,
            username: r.username,
            full_name: r.full_name || r.username,
            role: r.role || 'SALE',
            position: r.position || r.role || '',
            avatar_url: holdingWp.absolutizeMediaUrl(r.hq_avatar_url || r.avatar_url || '', hqMeta.domain)
        }));

        res.json({ success: true, channel: check.channel, members });
    } catch (err) {
        console.error('[HoldingWorkplace] GET channel members error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 6. GET /api/holding/internal/workplace/messages — Chạy trên HQ: Công ty Con tải lịch sử tin nhắn của nhóm Liên Công Ty
router.get('/internal/workplace/messages', verifyHoldingKey, async (req, res) => {
    try {
        await holdingWp.ensureCrossCompanyTables(pool);
        const hqChannelId = parseInt(req.query.channel_id, 10);
        const co = String(req.query.company_code || '').toUpperCase().trim();
        const uid = parseInt(req.query.user_id, 10) || 0;
        const isAdmin = String(req.query.is_admin || '').toLowerCase() === 'true';
        const beforeId = req.query.before_id ? parseInt(req.query.before_id, 10) : null;
        const queryLimit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
        const v = req.query.v ? String(req.query.v) : null;

        const check = await assertSubChannelAccessOnHq(hqChannelId, co, uid, isAdmin);
        if (!check.ok) return res.status(check.status).json({ success: false, error: check.error });

        let sql = `
            SELECT m.*,
                   COALESCE(u.username, '') AS sender_username,
                   COALESCE(u.full_name, m.sender_name) AS sender_full_name,
                   COALESCE(NULLIF(u.avatar_url, ''), m.sender_avatar_override) AS sender_avatar_url
            FROM workplace_messages m
            LEFT JOIN users u ON m.sender_id = u.id
            WHERE m.channel_id = $1
        `;
        const params = [hqChannelId];
        if (beforeId) {
            params.push(beforeId);
            sql += ` AND m.id < $${params.length}`;
        }
        params.push(queryLimit);
        sql += ` ORDER BY m.id DESC LIMIT $${params.length}`;

        const [msgRes, pinRes] = await Promise.all([
            pool.query(sql, params),
            pool.query(`
                SELECT m.*, COALESCE(u.full_name, m.sender_name) AS sender_full_name,
                       COALESCE(NULLIF(u.avatar_url, ''), m.sender_avatar_override) AS sender_avatar_url
                FROM workplace_messages m
                LEFT JOIN users u ON m.sender_id = u.id
                WHERE m.channel_id = $1 AND m.is_pinned = TRUE
                ORDER BY m.id DESC LIMIT 1
            `, [hqChannelId])
        ]);

        const messages = (msgRes.rows || []).map(wpNormalizeMessage).reverse();
        const pinned = pinRes.rows.length > 0 ? wpNormalizeMessage(pinRes.rows[0]) : null;
        const computedVersion = wpDeterministicVersion(messages);

        if (v && v === computedVersion && !beforeId) {
            return res.json({ success: true, unchanged: true, v: computedVersion });
        }

        const hqMeta = holdingWp.getCurrentCompanyMeta();
        res.json({
            success: true,
            v: computedVersion,
            hq_domain: hqMeta.domain,
            data: { messages, pinned }
        });
    } catch (err) {
        console.error('[HoldingWorkplace] GET messages error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7. POST /api/holding/internal/workplace/messages — Chạy trên HQ: Nhận tin nhắn từ nhân viên Công ty Con, lưu tại HQ & phát SSE/Push tới HQ + các Công ty Con khác
router.post('/internal/workplace/messages', verifyHoldingKey, async (req, res) => {
    try {
        await holdingWp.ensureCrossCompanyTables(pool);
        const {
            channel_id,
            company_code,
            company_name,
            company_color,
            company_domain,
            user_id,
            username,
            full_name,
            role = 'SALE',
            avatar_url = '',
            is_admin = false,
            content = '',
            attachments = [],
            priority = 'NORMAL',
            is_pinned = false,
            reply_to_id = null,
            reply_to_sender = null,
            reply_to_content = null,
            message_type = 'TEXT'
        } = req.body || {};

        const hqChannelId = parseInt(channel_id, 10);
        const co = String(company_code || '').toUpperCase().trim();
        const uid = parseInt(user_id, 10) || 0;
        const check = await assertSubChannelAccessOnHq(hqChannelId, co, uid, Boolean(is_admin));
        if (!check.ok) return res.status(check.status).json({ success: false, error: check.error });

        if (check.channel.is_announcement_only && !is_admin) {
            return res.status(403).json({ success: false, error: 'Chỉ Ban Giám Đốc mới có quyền đăng tin vào kênh thông báo này!' });
        }

        const cleanContent = String(content || '').trim();
        const safeAttachments = holdingWp.absolutizeAttachments(Array.isArray(attachments) ? attachments : [], company_domain || 'app.sungo.vn');
        if (!cleanContent && safeAttachments.length === 0) {
            return res.status(400).json({ success: false, error: 'Nội dung tin nhắn hoặc tài liệu đính kèm không được để trống!' });
        }

        const cleanMsgType = ['TEXT', 'AUDIO', 'FILE', 'IMAGE', 'ORDER_CARD', 'PRINT_SLIP'].includes(message_type) ? message_type : 'TEXT';
        const senderName = String(full_name || username || 'Nhân viên').trim();
        const safeAvatar = holdingWp.absolutizeMediaUrl(avatar_url || '', company_domain || 'app.sungo.vn');
        const finalReplyId = reply_to_id ? parseInt(reply_to_id, 10) : null;
        let finalReplySender = reply_to_sender || null;
        let finalReplyContent = reply_to_content || null;

        if (finalReplyId && (!finalReplySender || !finalReplyContent)) {
            const pr = await pool.query("SELECT sender_name, content FROM workplace_messages WHERE id = $1", [finalReplyId]).catch(() => ({ rows: [] }));
            if (pr.rows.length > 0) {
                finalReplySender = finalReplySender || pr.rows[0].sender_name;
                finalReplyContent = finalReplyContent || pr.rows[0].content;
            }
        }

        // Chống gửi lặp trong 2.5 giây
        const dupRes = await pool.query(`
            SELECT * FROM workplace_messages
            WHERE channel_id = $1
              AND UPPER(COALESCE(sender_company_code, 'HQ')) = $2
              AND sender_external_user_id = $3
              AND content = $4
              AND created_at >= NOW() - INTERVAL '2.5 seconds'
            ORDER BY id DESC LIMIT 1
        `, [hqChannelId, co, uid, cleanContent]);
        if (dupRes.rows.length > 0) {
            const dupMsg = wpNormalizeMessage(dupRes.rows[0]);
            dupMsg.sender_avatar_url = dupMsg.sender_avatar_override || safeAvatar || null;
            return res.json({ success: true, data: dupMsg });
        }

        const insertRes = await pool.query(`
            INSERT INTO workplace_messages (
                channel_id, sender_id, sender_name, sender_role,
                recipient_id, content, attachments, priority, is_pinned,
                reply_to_id, reply_to_sender, reply_to_content, message_type,
                sender_company_code, sender_company_name, sender_company_color,
                sender_external_user_id, sender_avatar_override
            )
            VALUES ($1, NULL, $2, $3, NULL, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            RETURNING *
        `, [
            hqChannelId,
            senderName,
            String(role || 'SALE'),
            cleanContent,
            JSON.stringify(safeAttachments),
            priority,
            Boolean(is_pinned && is_admin),
            finalReplyId,
            finalReplySender,
            finalReplyContent,
            cleanMsgType,
            co,
            String(company_name || `SUNGO ${co}`),
            String(company_color || '#059669'),
            uid,
            safeAvatar || null
        ]);

        const newMsg = wpNormalizeMessage(insertRes.rows[0]);
        newMsg.sender_avatar_url = safeAvatar || null;

        // Làm mới RAM cache trên HQ ngay lập tức
        try { require('./workplace.route').bumpConversationVersion(hqChannelId, null, null); } catch (e) {}

        // Phát thông báo & SSE tới tất cả thành viên HQ trong nhóm
        try {
            const notificationService = require('../services/notification.service');
            const hqMemRes = await pool.query(`
                SELECT DISTINCT uid AS user_id FROM (
                    SELECT cm.user_id AS uid FROM workplace_channel_members cm WHERE cm.channel_id = $1
                    UNION
                    SELECT x.user_id AS uid FROM workplace_cross_company_members x WHERE x.channel_id = $1 AND UPPER(x.company_code) = 'HQ'
                ) t
                JOIN users u ON u.id = t.uid
                WHERE COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
                  AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED')
                  AND COALESCE(u.custom_modules::text, '') NOT LIKE '%"workplace:NONE"%'
            `, [hqChannelId]);

            const hqTargetIds = hqMemRes.rows.map(r => r.user_id).filter(Boolean);
            const senderDisplay = `${senderName} (${company_name || co})`;
            const notifTitle = `🌐 [${check.channel.name}] ${senderDisplay}`;
            let notifBody = cleanContent.length > 80 ? (cleanContent.slice(0, 80) + '...') : cleanContent;
            if (cleanMsgType === 'AUDIO') notifBody = '🎙️ [Tin nhắn thoại ghi âm]';
            else if (!notifBody && safeAttachments.length > 0) notifBody = `[Đã gửi ${safeAttachments.length} tệp đính kèm / hình ảnh]`;

            if (hqTargetIds.length > 0) {
                notificationService.createNotification({
                    type: 'MESSAGE',
                    title: notifTitle,
                    body: notifBody,
                    link: `#workplace?channel_id=${hqChannelId}`,
                    sender_id: null,
                    sender_name: senderDisplay,
                    recipient_id: null,
                    target_user_ids: hqTargetIds,
                    target_roles: [],
                    data: { message_id: newMsg.id, channel_id: hqChannelId, is_cross_company: true }
                }).catch(() => {});

                notificationService.broadcastToUsers(hqTargetIds, 'workplace_message', {
                    message: newMsg,
                    channel_id: hqChannelId,
                    direct_user_id: null,
                    sender_id: uid,
                    sender_company_code: co,
                    sender_name: senderName
                });

                try {
                    const pushService = require('../services/push.service');
                    pushService.sendPushToUsers(hqTargetIds, {
                        title: notifTitle,
                        body: notifBody,
                        url: `/dashboard.html#workplace?channel_id=${hqChannelId}`,
                        tag: `wp-chan-${hqChannelId}`
                    }, null).catch(() => {});
                } catch (e) {}
            }
        } catch (hqNotifErr) {
            console.warn('[HoldingWorkplace] HQ broadcast warning:', hqNotifErr.message);
        }

        // Phát thông báo & SSE tới các thành viên Công ty Con khác (trừ chính người gửi)
        holdingWp.notifySubsidiaryMembers(pool, {
            hqChannelId,
            channelName: check.channel.name,
            message: newMsg,
            excludeCompanyCode: co,
            excludeUserId: uid,
            eventType: 'MESSAGE'
        }).catch(() => {});

        res.json({ success: true, data: newMsg, message: 'Gửi tin nhắn liên công ty thành công!' });
    } catch (err) {
        console.error('[HoldingWorkplace] POST messages error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8. POST /api/holding/internal/workplace/read — Đánh dấu đã đọc của thành viên Công ty Con trên HQ
router.post('/internal/workplace/read', verifyHoldingKey, async (req, res) => {
    try {
        await holdingWp.ensureCrossCompanyTables(pool);
        const { channel_id, company_code, user_id, message_id = 0 } = req.body || {};
        const hqChannelId = parseInt(channel_id, 10);
        const co = String(company_code || '').toUpperCase().trim();
        const uid = parseInt(user_id, 10) || 0;
        if (!hqChannelId || !co || !uid) return res.status(400).json({ success: false, error: 'Thiếu tham số!' });

        let maxMsgId = parseInt(message_id, 10) || 0;
        if (!maxMsgId) {
            const mRes = await pool.query("SELECT COALESCE(MAX(id), 0) AS max_id FROM workplace_messages WHERE channel_id = $1", [hqChannelId]);
            maxMsgId = parseInt(mRes.rows[0]?.max_id, 10) || 0;
        }
        if (maxMsgId > 0) {
            await pool.query(`
                INSERT INTO workplace_cross_read_receipts (company_code, user_id, channel_id, last_read_message_id, read_at)
                VALUES ($1, $2, $3, $4, NOW())
                ON CONFLICT (company_code, user_id, channel_id)
                DO UPDATE SET
                    last_read_message_id = GREATEST(workplace_cross_read_receipts.last_read_message_id, EXCLUDED.last_read_message_id),
                    read_at = NOW()
            `, [co, uid, hqChannelId, maxMsgId]);
        }
        res.json({ success: true, last_read_message_id: maxMsgId });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 9. POST /api/holding/internal/workplace/messages/:msgId/reactions — Thả cảm xúc từ Công ty Con
router.post('/internal/workplace/messages/:msgId/reactions', verifyHoldingKey, async (req, res) => {
    try {
        await holdingWp.ensureCrossCompanyTables(pool);
        const msgId = parseInt(req.params.msgId, 10);
        const { emoji, company_code, user_id, full_name, is_admin = false } = req.body || {};
        const co = String(company_code || '').toUpperCase().trim();
        const uid = parseInt(user_id, 10) || 0;
        if (!msgId || !emoji || !co || !uid) return res.status(400).json({ success: false, error: 'Thiếu dữ liệu cảm xúc!' });

        const msgRes = await pool.query("SELECT reactions, channel_id FROM workplace_messages WHERE id = $1", [msgId]);
        if (!msgRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn!' });

        const check = await assertSubChannelAccessOnHq(msgRes.rows[0].channel_id, co, uid, Boolean(is_admin));
        if (!check.ok) return res.status(check.status).json({ success: false, error: check.error });

        let reactions = msgRes.rows[0].reactions || {};
        if (typeof reactions === 'string') {
            try { reactions = JSON.parse(reactions); } catch (e) { reactions = {}; }
        }
        const userList = Array.isArray(reactions[emoji]) ? [...reactions[emoji]] : [];
        const existingIdx = userList.findIndex(u => {
            if (typeof u === 'object' && u !== null) {
                return String(u.company_code || 'HQ').toUpperCase() === co && Number(u.id) === uid;
            }
            return co === 'HQ' && Number(u) === uid;
        });
        if (existingIdx !== -1) {
            userList.splice(existingIdx, 1);
            if (userList.length === 0) delete reactions[emoji];
            else reactions[emoji] = userList;
        } else {
            userList.push({ id: uid, company_code: co, name: full_name || 'Đồng nghiệp' });
            reactions[emoji] = userList;
        }

        await pool.query("UPDATE workplace_messages SET reactions = $1, updated_at = NOW() WHERE id = $2", [JSON.stringify(reactions), msgId]);
        try { require('./workplace.route').bumpConversationVersion(msgRes.rows[0].channel_id, null, null); } catch (e) {}
        res.json({ success: true, reactions });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 10. PUT /api/holding/internal/workplace/messages/:msgId — Sửa tin nhắn của thành viên Công ty Con (trong 15 phút)
router.put('/internal/workplace/messages/:msgId', verifyHoldingKey, async (req, res) => {
    try {
        await holdingWp.ensureCrossCompanyTables(pool);
        const msgId = parseInt(req.params.msgId, 10);
        const { content, company_code, user_id, is_admin = false } = req.body || {};
        const co = String(company_code || '').toUpperCase().trim();
        const uid = parseInt(user_id, 10) || 0;
        if (!content || !String(content).trim()) return res.status(400).json({ success: false, error: 'Nội dung tin nhắn không được để trống!' });

        const msgRes = await pool.query("SELECT id, channel_id, sender_id, sender_external_user_id, sender_company_code, created_at, is_recalled FROM workplace_messages WHERE id = $1", [msgId]);
        if (!msgRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn!' });
        const msg = msgRes.rows[0];
        if (msg.is_recalled) return res.status(400).json({ success: false, error: 'Không thể sửa tin nhắn đã thu hồi!' });

        const check = await assertSubChannelAccessOnHq(msg.channel_id, co, uid, Boolean(is_admin));
        if (!check.ok) return res.status(check.status).json({ success: false, error: check.error });

        const isOwner = String(msg.sender_company_code || 'HQ').toUpperCase() === co && Number(msg.sender_external_user_id || msg.sender_id) === uid;
        if (!isOwner && !is_admin) return res.status(403).json({ success: false, error: 'Bạn chỉ có thể sửa tin nhắn của chính mình!' });
        if (!is_admin) {
            const elapsed = (Date.now() - new Date(wpNormalizeCreatedAt(msg.created_at)).getTime()) / 60000;
            if (elapsed > 15) return res.status(403).json({ success: false, error: '⛔ Đã quá 15 phút kể từ lúc gửi!' });
        }

        const upRes = await pool.query("UPDATE workplace_messages SET content = $1, is_edited = TRUE, updated_at = NOW() WHERE id = $2 RETURNING *", [String(content).trim(), msgId]);
        try { require('./workplace.route').bumpConversationVersion(msg.channel_id, null, null); } catch (e) {}
        res.json({ success: true, data: wpNormalizeMessage(upRes.rows[0]), message: 'Đã chỉnh sửa tin nhắn!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 11. DELETE /api/holding/internal/workplace/messages/:msgId — Thu hồi tin nhắn của thành viên Công ty Con
router.delete('/internal/workplace/messages/:msgId', verifyHoldingKey, async (req, res) => {
    try {
        await holdingWp.ensureCrossCompanyTables(pool);
        const msgId = parseInt(req.params.msgId, 10);
        const { company_code, user_id, is_admin = false } = req.body || {};
        const co = String(company_code || '').toUpperCase().trim();
        const uid = parseInt(user_id, 10) || 0;

        const msgRes = await pool.query("SELECT id, channel_id, sender_id, sender_external_user_id, sender_company_code, created_at FROM workplace_messages WHERE id = $1", [msgId]);
        if (!msgRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn!' });
        const msg = msgRes.rows[0];

        const check = await assertSubChannelAccessOnHq(msg.channel_id, co, uid, Boolean(is_admin));
        if (!check.ok) return res.status(check.status).json({ success: false, error: check.error });

        const isOwner = String(msg.sender_company_code || 'HQ').toUpperCase() === co && Number(msg.sender_external_user_id || msg.sender_id) === uid;
        if (!isOwner && !is_admin) return res.status(403).json({ success: false, error: 'Bạn chỉ có thể thu hồi tin nhắn của chính mình!' });
        if (!is_admin) {
            const elapsed = (Date.now() - new Date(wpNormalizeCreatedAt(msg.created_at)).getTime()) / 60000;
            if (elapsed > 15) return res.status(403).json({ success: false, error: '⛔ Đã quá 15 phút kể từ lúc gửi!' });
        }

        await pool.query("UPDATE workplace_messages SET is_recalled = TRUE, content = 'Tin nhắn đã được thu hồi', attachments = '[]'::jsonb, updated_at = NOW() WHERE id = $1", [msgId]);
        try { require('./workplace.route').bumpConversationVersion(msg.channel_id, null, null); } catch (e) {}
        res.json({ success: true, message: 'Đã thu hồi tin nhắn!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 12. PUT /api/holding/internal/workplace/messages/:msgId/pin — Ghim / Bỏ ghim tin nhắn từ Admin Công ty Con
router.put('/internal/workplace/messages/:msgId/pin', verifyHoldingKey, async (req, res) => {
    try {
        await holdingWp.ensureCrossCompanyTables(pool);
        const msgId = parseInt(req.params.msgId, 10);
        const { company_code, user_id, is_admin = false } = req.body || {};
        if (!is_admin) return res.status(403).json({ success: false, error: 'Chỉ Ban Giám Đốc / Admin mới có quyền ghim thông báo!' });

        const msgRes = await pool.query("SELECT channel_id, is_pinned FROM workplace_messages WHERE id = $1", [msgId]);
        if (!msgRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn!' });

        const check = await assertSubChannelAccessOnHq(msgRes.rows[0].channel_id, company_code, user_id, true);
        if (!check.ok) return res.status(check.status).json({ success: false, error: check.error });

        const newPinned = !msgRes.rows[0].is_pinned;
        if (newPinned && msgRes.rows[0].channel_id) {
            await pool.query("UPDATE workplace_messages SET is_pinned = FALSE WHERE channel_id = $1", [msgRes.rows[0].channel_id]);
        }
        await pool.query("UPDATE workplace_messages SET is_pinned = $1 WHERE id = $2", [newPinned, msgId]);
        try { require('./workplace.route').bumpConversationVersion(msgRes.rows[0].channel_id, null, null); } catch (e) {}
        res.json({ success: true, is_pinned: newPinned, message: newPinned ? 'Đã ghim thông báo!' : 'Đã gỡ ghim thông báo!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// E. HOLDING ANALYTICS, INTER-COMPANY SETTLEMENT, CONSOLIDATED SALES KPI,
//    P&L COMPARISON, AUDIT LOGS & QUARTERLY TAX VAULT ZIP
// =========================================================================
function requireHoldingAdminOrAccounting(req, res, next) {
    if (isStrictHoldingAdmin(req)) return next();
    const role = String(req.user?.hq_role || req.user?.role || '').toUpperCase().trim();
    if (['KE_TOAN_TRUONG', 'KTT', 'KE_TOAN'].includes(role)) return next();
    return res.status(403).json({
        success: false,
        error: '⛔ Chỉ Ban Giám Đốc / Quản trị Tập đoàn / Kế toán trưởng mới có quyền truy cập báo cáo Tập đoàn!'
    });
}

// 1. Đối soát & Công nợ Chéo Kho Liên Pháp Nhân
router.get('/intercompany-settlement', requireHoldingAdminOrAccounting, async (req, res) => {
    try {
        const data = await holdingAnalytics.getIntercompanySettlement({ period: req.query.period || '' });
        res.json({ success: true, ...data });
    } catch (err) {
        console.error('[Holding /intercompany-settlement] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/intercompany-settlement', requireHoldingAdminOrAccounting, async (req, res) => {
    try {
        const record = await holdingAnalytics.saveIntercompanySettlement(req.body || {}, req.user);
        res.json({ success: true, record, message: '✅ Đã lưu đối soát công nợ chéo kho liên công ty!' });
    } catch (err) {
        console.error('[Holding POST /intercompany-settlement] Error:', err);
        res.status(400).json({ success: false, error: err.message });
    }
});

router.get('/intercompany-settlement/export', requireHoldingAdminOrAccounting, async (req, res) => {
    try {
        const data = await holdingAnalytics.getIntercompanySettlement({ period: req.query.period || '' });
        const buf = holdingAnalytics.buildIntercompanyExcelBuffer(data);
        const fname = `DoiSoatCheoKho_${data.period?.period_key || 'all'}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
        res.send(buf);
    } catch (err) {
        console.error('[Holding /intercompany-settlement/export] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2. Tổng hợp Doanh số & Hoa hồng Sales xuyên toàn bộ Chi nhánh
router.get('/consolidated-sales-kpi', requireHoldingAdminOrAccounting, async (req, res) => {
    try {
        const data = await holdingAnalytics.getConsolidatedSalesKpi({ period: req.query.period || '' });
        res.json({ success: true, ...data });
    } catch (err) {
        console.error('[Holding /consolidated-sales-kpi] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/consolidated-sales-kpi/export', requireHoldingAdminOrAccounting, async (req, res) => {
    try {
        const data = await holdingAnalytics.getConsolidatedSalesKpi({ period: req.query.period || '' });
        const buf = holdingAnalytics.buildConsolidatedSalesExcelBuffer(data);
        const fname = `HoaHongTapDoan_${data.period?.period_key || 'all'}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
        res.send(buf);
    } catch (err) {
        console.error('[Holding /consolidated-sales-kpi/export] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3. Báo cáo P&L (Lãi/Lỗ) & Dòng tiền So sánh Chi nhánh + Xu hướng 6 tháng
router.get('/pnl-comparison', requireHoldingAdminOrAccounting, async (req, res) => {
    try {
        const data = await holdingAnalytics.getPnlComparison({
            period_type: req.query.period_type || 'month',
            period: req.query.period || ''
        });
        res.json({ success: true, ...data });
    } catch (err) {
        console.error('[Holding /pnl-comparison] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/pnl-comparison/export', requireHoldingAdminOrAccounting, async (req, res) => {
    try {
        const data = await holdingAnalytics.getPnlComparison({
            period_type: req.query.period_type || 'month',
            period: req.query.period || ''
        });
        const buf = holdingAnalytics.buildPnlExcelBuffer(data);
        const fname = `BaoCao_PnL_TapDoan_${data.period?.period_key || 'all'}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
        res.send(buf);
    } catch (err) {
        console.error('[Holding /pnl-comparison/export] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 4. Nhật ký kiểm toán thay đổi cấu hình Tập đoàn (Audit Logs)
router.get('/audit-logs', requireHoldingAdminOrAccounting, async (req, res) => {
    try {
        const logs = await holdingAnalytics.getHoldingAuditLogs({
            company_code: req.query.company_code || 'ALL',
            action: req.query.action || 'ALL',
            limit: req.query.limit || 80
        });
        res.json({ success: true, logs });
    } catch (err) {
        console.error('[Holding /audit-logs] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5. Đóng gói & Tải Hồ Sơ Thuế theo Quý / Tháng / Năm (.ZIP) cho từng công ty
router.get('/tax-vault/:code', requireHoldingAdminOrAccounting, async (req, res) => {
    try {
        const result = await holdingAnalytics.buildTaxVaultZip({
            companyCode: req.params.code,
            period_type: req.query.period_type || 'quarter',
            period: req.query.period || ''
        });
        await holdingAnalytics.logHoldingAudit({
            company_code: result.meta.company_code,
            action: 'EXPORT_TAX_VAULT',
            summary: `Xuất gói hồ sơ thuế ZIP kỳ ${result.meta.period.label} (${result.meta.counts.orders} đơn, ${result.meta.counts.vat_invoices} HĐ VAT, ${result.meta.counts.cash_transactions} phiếu thu chi)`,
            diff: result.meta.counts,
            actor: req.user
        });
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
        res.setHeader('Content-Length', result.buffer.length);
        res.send(result.buffer);
    } catch (err) {
        console.error('[Holding /tax-vault/:code] Error:', err);
        res.status(400).json({ success: false, error: err.message });
    }
});

module.exports = router;
