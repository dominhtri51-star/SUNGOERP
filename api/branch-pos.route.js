const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const QRCode = require('qrcode');
const pool = require('../config/database');
const warehousePricing = require('../services/warehousePricing.service');
const fifoInventory = require('../services/fifoInventory.service');
const customerDebt = require('../services/customerDebt.service');
const intercompanyOrder = require('../services/intercompanyOrder.service');
const { buildSqlUnaccentSearch, smartFilterAndSort } = require('../services/smartSearch.service');

// =========================================================================
// SUNGO ERP — PHÂN HỆ LÊN ĐƠN CHI NHÁNH & QUÉT MÃ QR SẢN PHẨM
// - Giới hạn cứng tối đa 4 mức giá (1..4); TUYỆT ĐỐI ẩn mức 5 (Super VIP),
//   mức 6 (NPP) và giá vốn (import_price) ở cả tầng API lẫn giao diện.
// - Tự động sinh mã QR định danh thống nhất cho mọi sản phẩm: SUNGO:P:<id>
// - Bảo vệ giá sàn: Không cho phép bán thấp hơn Mức 4 (Giá Sỉ VIP).
// =========================================================================

const ALLOWED_TIERS = [
    { tier: 1, key: 'price_1', col: 'retail_price', name: 'Giá Niêm Yết', short: 'Niêm Yết', hint: 'Giá lẻ chuẩn' },
    { tier: 2, key: 'price_2', col: 'price_2', name: 'Giá Khuyến Mãi', short: 'Khuyến Mãi', hint: 'Giá ưu đãi' },
    { tier: 3, key: 'price_3', col: 'price_3', name: 'Giá Thợ', short: 'Giá Thợ', hint: 'Thợ lắp đặt' },
    { tier: 4, key: 'price_4', col: 'price_4', name: 'Giá Sỉ VIP', short: 'Sỉ VIP', hint: 'Mức sàn thấp nhất' }
];

const TIER_NAME_MAP = {
    1: 'Giá Niêm Yết',
    2: 'Giá Khuyến Mãi',
    3: 'Giá Thợ',
    4: 'Giá Sỉ VIP'
};

const DEFAULT_WAREHOUSES_LIST = [
    { id: 'W_1787251173853', code: 'KBH', name: 'Kho Tổng Biên Hoà', address: '', manager: '' },
    { id: 'W_1787299591212', code: 'KBD', name: 'Kho Bình Dương', address: '', manager: '' }
];

function parseSafeNum(val) {
    if (val === null || val === undefined || val === '') return 0;
    const n = typeof val === 'number' ? val : parseFloat(String(val).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : 0;
}

function fmtMoney(n) {
    return new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ';
}

function getBranchUserScope(req) {
    const u = req.user || {};
    const role = String(u.role || '').toUpperCase().trim();
    const isAdmin = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR'].includes(role);
    const isKeeperOnly = ['NHAN_VIEN_KHO', 'THU_KHO', 'KHO', 'WAREHOUSE'].includes(role);
    const primaryWhId = u.primary_warehouse_id ? String(u.primary_warehouse_id).trim() : null;
    const rawAllowed = Array.isArray(u.allowed_warehouses)
        ? u.allowed_warehouses.map(x => String(x || '').trim()).filter(Boolean)
        : [];
    const allowedWhIds = rawAllowed.length > 0 ? rawAllowed : (primaryWhId ? [primaryWhId] : []);
    return {
        userId: parseInt(u.id, 10) || null,
        empCode: String(u.emp_id || '').trim(),
        fullName: u.full_name || u.username || 'Nhân viên chi nhánh',
        role,
        isAdmin,
        isKeeperOnly,
        primaryWhId,
        allowedWhIds,
        isBranchRestricted: !isAdmin && allowedWhIds.length > 0
    };
}

async function loadWarehousesConfig(clientOrPool) {
    const db = (pool && pool.hq) ? pool.hq : (clientOrPool || pool);
    const activeCtx = pool && typeof pool.getCompanyContext === 'function' ? pool.getCompanyContext() : null;
    let list = DEFAULT_WAREHOUSES_LIST.map(w => ({ ...w }));
    try {
        const res = await db.query("SELECT setting_value FROM system_settings WHERE setting_key = 'warehouses' LIMIT 1");
        if (res.rows.length > 0 && res.rows[0].setting_value) {
            const raw = res.rows[0].setting_value;
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (Array.isArray(parsed) && parsed.length > 0) {
                list = parsed.filter(w => w && w.id).map(w => ({
                    id: String(w.id).trim(),
                    code: String(w.code || '').trim().toUpperCase() || 'CN',
                    name: String(w.name || w.code || w.id).trim(),
                    address: String(w.address || '').trim(),
                    manager: String(w.manager || '').trim()
                }));
            }
        }
    } catch (_) {}

    const byId = new Map();
    for (const w of list) byId.set(w.id, w);
    const shopDefWhId = activeCtx && activeCtx.company && activeCtx.company.default_warehouse_id
        ? String(activeCtx.company.default_warehouse_id).trim()
        : '';
    const defaultWh = (shopDefWhId && byId.get(shopDefWhId)) || list[0] || DEFAULT_WAREHOUSES_LIST[0];
    return { list, byId, defaultWh };
}

function resolveUserWarehouses(whConfig, scope) {
    let available = whConfig.list;
    if (scope.isBranchRestricted) {
        const filtered = whConfig.list.filter(w => scope.allowedWhIds.includes(w.id));
        if (filtered.length > 0) available = filtered;
    }
    let defaultWh = (whConfig.defaultWh && available.find(w => w.id === whConfig.defaultWh.id)) || available[0] || whConfig.defaultWh;
    if (scope.primaryWhId) {
        const found = available.find(w => w.id === scope.primaryWhId);
        if (found) defaultWh = found;
    }
    return { available, defaultWh };
}

function resolveRequestedWarehouse(whConfig, scope, requestedWhId) {
    const { available, defaultWh } = resolveUserWarehouses(whConfig, scope);
    const clean = String(requestedWhId || '').trim();
    if (clean) {
        const found = available.find(w => w.id === clean);
        if (found) return found;
        if (!scope.isBranchRestricted && whConfig.byId.has(clean)) {
            return whConfig.byId.get(clean);
        }
    }
    return defaultWh;
}

/**
 * Chuẩn hóa sản phẩm trả về cho Chi nhánh:
 * - CHỈ trả 4 mức giá (1..4) theo đúng giá kho chi nhánh.
 * - TUYỆT ĐỐI KHÔNG trả price_5, price_6, import_price hay giá vốn kho.
 */
function sanitizeBranchProduct(row, warehouseId) {
    const eff = warehousePricing.resolveProductEffectivePricing(row, {
        warehouseId,
        sourceType: 'WAREHOUSE'
    });

    const p1 = Math.max(0, Math.round(parseSafeNum(eff.retail_price)));
    const p2Raw = Math.max(0, Math.round(parseSafeNum(eff.price_2)));
    const p3Raw = Math.max(0, Math.round(parseSafeNum(eff.price_3)));
    const p4Raw = Math.max(0, Math.round(parseSafeNum(eff.price_4)));

    const price_1 = p1;
    const price_2 = p2Raw > 0 ? p2Raw : p1;
    const price_3 = p3Raw > 0 ? p3Raw : (p2Raw > 0 ? p2Raw : p1);
    const price_4 = p4Raw > 0 ? p4Raw : (p3Raw > 0 ? p3Raw : (p2Raw > 0 ? p2Raw : p1));

    // Giá sàn thấp nhất chi nhánh được phép bán = Mức 4 (Giá Sỉ VIP)
    const min_allowed_price = price_4;

    const stocksObj = warehousePricing.parseJsonObj(row.stocks);
    const branch_stock = warehouseId ? parseSafeNum(stocksObj[warehouseId]) : parseSafeNum(row.stock_qty);
    const total_stock = parseSafeNum(row.stock_qty);

    return {
        id: row.id,
        sku: String(row.sku || '').trim(),
        product_name: String(row.product_name || '').trim(),
        category: String(row.category || 'Khác').trim(),
        category_id: row.category_id || null,
        unit: String(row.unit || 'Cái').trim(),
        vat_rate: parseSafeNum(row.vat_rate),
        image_url: String(row.image_url || '').trim(),
        qr_code: `SUNGO:P:${row.id}`,
        price_1,
        price_2,
        price_3,
        price_4,
        min_allowed_price,
        is_warehouse_price: !!eff.is_override,
        price_source_label: eff.is_override ? (eff.source_label || 'Giá riêng chi nhánh') : 'Giá chuẩn',
        branch_stock,
        total_stock
    };
}

async function generateBranchOrderCode(client, branchCode) {
    await client.query(`
        CREATE TABLE IF NOT EXISTS branch_order_sequences (
            branch_code VARCHAR(20) NOT NULL,
            seq_date VARCHAR(10) NOT NULL,
            last_seq INT NOT NULL DEFAULT 0,
            PRIMARY KEY (branch_code, seq_date)
        )
    `);
    const cleanBranch = String(branchCode || 'CN').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'CN';
    let orderPrefix = 'DH';
    try {
        const prefRes = await client.query(`SELECT setting_value FROM system_settings WHERE setting_key = 'order_prefix' LIMIT 1`);
        const rawP = String(prefRes.rows[0]?.setting_value || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 10);
        if (rawP) orderPrefix = rawP;
    } catch (_) {}
    const vnNow = new Date(Date.now() + 7 * 3600 * 1000);
    const yy = String(vnNow.getUTCFullYear()).slice(-2);
    const mm = String(vnNow.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(vnNow.getUTCDate()).padStart(2, '0');
    const yymmdd = `${yy}${mm}${dd}`;

    for (let attempt = 0; attempt < 20; attempt++) {
        const seqRes = await client.query(`
            INSERT INTO branch_order_sequences (branch_code, seq_date, last_seq)
            VALUES ($1, $2, 1)
            ON CONFLICT (branch_code, seq_date)
            DO UPDATE SET last_seq = branch_order_sequences.last_seq + 1
            RETURNING last_seq
        `, [cleanBranch, yymmdd]);
        const seqNum = parseInt(seqRes.rows[0].last_seq, 10) || 1;
        const candidate = `${orderPrefix}-${cleanBranch}-${yymmdd}-${String(seqNum).padStart(4, '0')}`;
        const dup = await client.query('SELECT 1 FROM orders WHERE order_code = $1 LIMIT 1', [candidate]);
        if (dup.rows.length === 0) return candidate;
    }
    return `${orderPrefix}-${cleanBranch}-${yymmdd}-${Date.now().toString().slice(-5)}`;
}

function normalizePaymentMethod(raw) {
    const s = String(raw || '').toUpperCase().trim();
    if (s === 'CHUYEN_KHOAN' || s === 'CHUYỂN KHOẢN' || s === 'BANK' || s === 'QR') return 'CHUYỂN KHOẢN';
    if (s === 'CONG_NO' || s === 'CÔNG NỢ' || s === 'DEBT') return 'CÔNG NỢ';
    return 'TIỀN MẶT';
}

function resolveWarrantyMonths(productName, requestedMonths, warrantyType) {
    if (warrantyType === 'NO_WARRANTY') return 0;
    const reqM = parseInt(requestedMonths, 10);
    if (!isNaN(reqM) && reqM > 0) return reqM;
    const name = String(productName || '').toLowerCase();
    const yr = name.match(/b[ảa]o\s*h[àa]nh\s*(\d+)\s*n[ăa]m/i) || name.match(/bh\s*(\d+)\s*n[ăa]m/i);
    if (yr) return parseInt(yr[1], 10) * 12;
    const mo = name.match(/b[ảa]o\s*h[àa]nh\s*(\d+)\s*th[áa]ng/i) || name.match(/bh\s*(\d+)\s*t\b/i);
    if (mo) return parseInt(mo[1], 10);
    return 24;
}

// =========================================================================
// 1. GET /api/branch-pos/init — Khởi tạo danh sách Kho Chi Nhánh, 4 Mức Giá & Danh mục
// =========================================================================
router.get('/init', async (req, res) => {
    try {
        const scope = getBranchUserScope(req);
        const whConfig = await loadWarehousesConfig(pool);
        const { available, defaultWh } = resolveUserWarehouses(whConfig, scope);

        const catRes = await (pool.hq || pool).query(`
            SELECT DISTINCT COALESCE(NULLIF(TRIM(category), ''), 'Khác') AS category
            FROM products
            ORDER BY category ASC
        `);

        res.json({
            success: true,
            warehouses: available,
            default_warehouse_id: defaultWh.id,
            locked_single_warehouse: scope.isBranchRestricted && available.length === 1,
            allowed_tiers: ALLOWED_TIERS,
            max_tier: 4,
            categories: catRes.rows.map(r => r.category),
            user: {
                id: scope.userId,
                name: scope.fullName,
                role: scope.role,
                is_admin: scope.isAdmin,
                can_create_order: !scope.isKeeperOnly
            }
        });
    } catch (err) {
        console.error('[branch-pos/init] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 2. GET /api/branch-pos/products — Danh sách SP với ĐÚNG 4 Mức Giá theo Kho Chi Nhánh
// =========================================================================
router.get('/products', async (req, res) => {
    try {
        const scope = getBranchUserScope(req);
        const whConfig = await loadWarehousesConfig(pool);
        const branchWh = resolveRequestedWarehouse(whConfig, scope, req.query.warehouse_id);

        const q = String(req.query.q || '').trim();
        const category = String(req.query.category || '').trim();
        const onlyInStock = String(req.query.only_in_stock || '') === '1';

        const whereParts = [];
        const params = [];

        if (category && category !== 'ALL') {
            params.push(category);
            whereParts.push(`COALESCE(NULLIF(TRIM(category), ''), 'Khác') = $${params.length}`);
        }

        if (q) {
            const search = buildSqlUnaccentSearch(['product_name', 'sku', 'category'], q, params.length + 1);
            if (search.clause && search.clause !== '1=1') {
                whereParts.push(search.clause);
                params.push(...search.params);
            }
        }

        const whereSql = whereParts.length > 0 ? 'WHERE ' + whereParts.join(' AND ') : '';

        // CHÚ Ý BẢO MẬT: Chỉ query các cột cần thiết cho tính giá 1..4 từ Danh mục Hợp nhất HQ (không trả price_5, price_6, import_price)
        const result = await (pool.hq || pool).query(`
            SELECT id, sku, product_name, category, category_id, unit, vat_rate, image_url,
                   retail_price, price_2, price_3, price_4, wholesale_price,
                   stock_qty, stocks, warehouse_prices
            FROM products
            ${whereSql}
            ORDER BY id DESC
        `, params);

        let items = result.rows.map(r => sanitizeBranchProduct(r, branchWh.id));

        if (onlyInStock) {
            items = items.filter(it => it.branch_stock > 0);
        }

        // Ưu tiên sản phẩm có tồn tại kho chi nhánh lên đầu, sau đó tới tồn tổng
        items.sort((a, b) => {
            const aIn = a.branch_stock > 0 ? 1 : 0;
            const bIn = b.branch_stock > 0 ? 1 : 0;
            if (aIn !== bIn) return bIn - aIn;
            if (b.branch_stock !== a.branch_stock) return b.branch_stock - a.branch_stock;
            return (b.total_stock || 0) - (a.total_stock || 0);
        });

        res.json({
            success: true,
            warehouse: branchWh,
            max_tier: 4,
            count: items.length,
            data: items
        });
    } catch (err) {
        console.error('[branch-pos/products] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 3. GET /api/branch-pos/lookup — Quét Mã QR / Mã Vạch / SKU -> Tìm nhanh SP
// =========================================================================
router.get('/lookup', async (req, res) => {
    try {
        const rawCode = String(req.query.code || '').trim();
        if (!rawCode) {
            return res.status(400).json({ success: false, error: 'Chưa có mã QR hoặc mã SKU để tra cứu!' });
        }

        const scope = getBranchUserScope(req);
        const whConfig = await loadWarehousesConfig(pool);
        const branchWh = resolveRequestedWarehouse(whConfig, scope, req.query.warehouse_id);

        const baseSelect = `
            SELECT id, sku, product_name, category, category_id, unit, vat_rate, image_url,
                   retail_price, price_2, price_3, price_4, wholesale_price,
                   stock_qty, stocks, warehouse_prices
            FROM products
        `;

        let foundRow = null;

        // 1. Khớp định dạng QR chuẩn SUNGO: SUNGO:P:<id> hoặc SUNGO:P:<id>:<sku>
        const sungoMatch = rawCode.match(/^SUNGO:P:(\d+)/i)
            || rawCode.match(/(?:[?&](?:qr|pid|product_id)=|\/p\/)(\d+)/i);
        if (sungoMatch) {
            const pid = parseInt(sungoMatch[1], 10);
            if (pid > 0) {
                const r = await (pool.hq || pool).query(`${baseSelect} WHERE id = $1 LIMIT 1`, [pid]);
                if (r.rows.length > 0) foundRow = r.rows[0];
            }
        }

        // 2. Khớp SUNGO:SKU:<sku>
        if (!foundRow) {
            const skuQr = rawCode.match(/^SUNGO:SKU:(.+)$/i);
            const candidateSku = skuQr ? skuQr[1].trim() : rawCode;
            const r = await (pool.hq || pool).query(
                `${baseSelect} WHERE UPPER(TRIM(COALESCE(sku, ''))) = UPPER($1) LIMIT 1`,
                [candidateSku]
            );
            if (r.rows.length > 0) foundRow = r.rows[0];
        }

        // 3. Nếu quét đúng ID thuần số
        if (!foundRow && /^\d+$/.test(rawCode)) {
            const pid = parseInt(rawCode, 10);
            const r = await pool.query(`${baseSelect} WHERE id = $1 LIMIT 1`, [pid]);
            if (r.rows.length > 0) foundRow = r.rows[0];
        }

        if (foundRow) {
            return res.json({
                success: true,
                warehouse: branchWh,
                product: sanitizeBranchProduct(foundRow, branchWh.id)
            });
        }

        // 4. Fallback tìm gần đúng theo SKU hoặc tên sản phẩm
        const search = buildSqlUnaccentSearch(['sku', 'product_name'], rawCode, 1);
        if (search.clause && search.clause !== '1=1') {
            const r = await pool.query(`${baseSelect} WHERE ${search.clause} ORDER BY stock_qty DESC NULLS LAST LIMIT 5`, search.params);
            if (r.rows.length === 1) {
                return res.json({
                    success: true,
                    warehouse: branchWh,
                    product: sanitizeBranchProduct(r.rows[0], branchWh.id)
                });
            }
            if (r.rows.length > 1) {
                return res.json({
                    success: true,
                    warehouse: branchWh,
                    product: null,
                    matches: r.rows.map(x => sanitizeBranchProduct(x, branchWh.id))
                });
            }
        }

        return res.status(404).json({
            success: false,
            error: `Không tìm thấy sản phẩm nào khớp với mã "${rawCode}". Vui lòng kiểm tra lại tem QR!`
        });
    } catch (err) {
        console.error('[branch-pos/lookup] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 4. GET /api/branch-pos/qr/:productId — Sinh ảnh QR SVG/PNG siêu nét cho từng sản phẩm
// =========================================================================
router.get('/qr/:productId', async (req, res) => {
    try {
        const pid = parseInt(req.params.productId, 10);
        if (!pid || isNaN(pid)) {
            return res.status(400).json({ success: false, error: 'Mã sản phẩm không hợp lệ' });
        }

        const pRes = await (pool.hq || pool).query('SELECT id, sku, product_name FROM products WHERE id = $1 LIMIT 1', [pid]);
        if (pRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy sản phẩm' });
        }

        const payload = `SUNGO:P:${pid}`;
        const format = String(req.query.format || 'svg').toLowerCase();
        const size = Math.min(800, Math.max(120, parseInt(req.query.size || '260', 10) || 260));

        res.setHeader('Cache-Control', 'public, max-age=86400');

        if (format === 'png') {
            const buf = await QRCode.toBuffer(payload, {
                type: 'png',
                width: size,
                margin: 2,
                errorCorrectionLevel: 'M',
                color: { dark: '#0f172a', light: '#ffffff' }
            });
            res.setHeader('Content-Type', 'image/png');
            if (String(req.query.download || '') === '1') {
                const safeSku = String(pRes.rows[0].sku || `SP${pid}`).replace(/[^A-Za-z0-9_-]/g, '');
                res.setHeader('Content-Disposition', `attachment; filename="QR-${safeSku}.png"`);
            }
            return res.send(buf);
        }

        const svg = await QRCode.toString(payload, {
            type: 'svg',
            width: size,
            margin: 1,
            errorCorrectionLevel: 'M',
            color: { dark: '#0f172a', light: '#ffffff' }
        });
        res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
        return res.send(svg);
    } catch (err) {
        console.error('[branch-pos/qr] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 5. POST /api/branch-pos/qr-batch — Sinh hàng loạt QR SVG (in tem A4 / tem nhiệt siêu tốc)
// =========================================================================
router.post('/qr-batch', async (req, res) => {
    try {
        const rawIds = Array.isArray(req.body?.product_ids) ? req.body.product_ids : [];
        const ids = [...new Set(rawIds.map(x => parseInt(x, 10)).filter(n => Number.isFinite(n) && n > 0))].slice(0, 400);
        if (ids.length === 0) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn ít nhất 1 sản phẩm để sinh tem QR!' });
        }

        const scope = getBranchUserScope(req);
        const whConfig = await loadWarehousesConfig(pool);
        const branchWh = resolveRequestedWarehouse(whConfig, scope, req.body?.warehouse_id);

        const pRes = await (pool.hq || pool).query(`
            SELECT id, sku, product_name, category, unit, retail_price, price_2, price_3, price_4,
                   wholesale_price, stock_qty, stocks, warehouse_prices
            FROM products
            WHERE id = ANY($1::int[])
        `, [ids]);

        const byId = new Map(pRes.rows.map(r => [r.id, r]));
        const orderedRows = ids.map(id => byId.get(id)).filter(Boolean);

        const items = await Promise.all(orderedRows.map(async (row) => {
            const safe = sanitizeBranchProduct(row, branchWh.id);
            const qr_svg = await QRCode.toString(safe.qr_code, {
                type: 'svg',
                margin: 1,
                errorCorrectionLevel: 'M',
                color: { dark: '#0f172a', light: '#ffffff' }
            });
            return {
                id: safe.id,
                sku: safe.sku,
                product_name: safe.product_name,
                unit: safe.unit,
                price_1: safe.price_1,
                qr_code: safe.qr_code,
                qr_svg
            };
        }));

        res.json({
            success: true,
            warehouse: branchWh,
            count: items.length,
            items
        });
    } catch (err) {
        console.error('[branch-pos/qr-batch] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 6. GET /api/branch-pos/customers — Tìm nhanh khách hàng cho chi nhánh (hạng tối đa 4)
// =========================================================================
router.get('/customers', async (req, res) => {
    try {
        const scope = getBranchUserScope(req);
        const q = String(req.query.q || '').trim();
        const params = [];
        const whereParts = [];

        if (scope.isBranchRestricted && scope.primaryWhId) {
            params.push(scope.primaryWhId, scope.userId || -1);
            whereParts.push(`(branch_warehouse_id = $${params.length - 1} OR created_by_user_id = $${params.length} OR branch_warehouse_id IS NULL)`);
        }

        if (q) {
            const search = buildSqlUnaccentSearch(['name', 'full_name', 'phone', 'customer_code', 'nickname'], q, params.length + 1);
            if (search.clause && search.clause !== '1=1') {
                whereParts.push(search.clause);
                params.push(...search.params);
            }
        }

        const whereSql = whereParts.length > 0 ? 'WHERE ' + whereParts.join(' AND ') : '';
        const r = await pool.query(`
            SELECT id, customer_code,
                   COALESCE(NULLIF(TRIM(name), ''), NULLIF(TRIM(full_name), ''), 'Khách hàng') AS name,
                   nickname, phone, address, COALESCE(tier, vip_level, 1) AS tier,
                   COALESCE(current_debt, 0) AS current_debt
            FROM customers
            ${whereSql}
            ORDER BY id DESC
            LIMIT 80
        `, params);

        let rows = r.rows;
        if (q) {
            rows = smartFilterAndSort(
                rows,
                q,
                c => [c.name, c.phone, c.customer_code, c.nickname],
                { limit: 20 }
            );
        } else {
            rows = rows.slice(0, 20);
        }

        const list = rows.map(c => ({
            id: c.id,
            customer_code: c.customer_code || `KH#${c.id}`,
            name: c.name || 'Khách hàng',
            phone: c.phone || '',
            address: c.address || '',
            current_debt: parseSafeNum(c.current_debt),
            // Giới hạn hạng giá tối đa là 4 tại chi nhánh
            tier: Math.min(4, Math.max(1, parseInt(c.tier, 10) || 1))
        }));

        res.json({ success: true, data: list });
    } catch (err) {
        console.error('[branch-pos/customers] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 6b. POST /api/branch-pos/customers — Tạo nhanh khách hàng mới thẳng vào CRM Chi nhánh
// =========================================================================
router.post('/customers', async (req, res) => {
    try {
        const scope = getBranchUserScope(req);
        const whConfig = await loadWarehousesConfig(pool);
        const branchWh = resolveRequestedWarehouse(whConfig, scope, req.body?.warehouse_id);

        const name = String(req.body?.name || '').trim();
        const rawPhone = String(req.body?.phone || '').trim();
        const digits = rawPhone.replace(/[^\d]/g, '');
        const address = String(req.body?.address || '').trim();
        const safeTier = Math.min(4, Math.max(1, parseInt(req.body?.tier, 10) || 1));

        if (!name) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập Tên khách hàng!' });
        }

        // Nếu đã có khách cùng SĐT trong CRM -> trả lại hồ sơ CRM sẵn có để tránh trùng
        if (digits.length >= 8) {
            const exist = await pool.query(
                `SELECT id, customer_code, COALESCE(NULLIF(TRIM(name), ''), full_name, 'Khách hàng') AS name,
                        phone, address, COALESCE(tier, vip_level, 1) AS tier, COALESCE(current_debt, 0) AS current_debt
                 FROM customers
                 WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = $1
                 LIMIT 1`,
                [digits]
            );
            if (exist.rows.length > 0) {
                const c = exist.rows[0];
                return res.json({
                    success: true,
                    existed: true,
                    message: `Đã tìm thấy khách hàng sẵn có trong CRM (${c.customer_code || ('KH#' + c.id)})!`,
                    customer: {
                        id: c.id,
                        customer_code: c.customer_code || `KH#${c.id}`,
                        name: c.name,
                        phone: c.phone || '',
                        address: c.address || '',
                        current_debt: parseSafeNum(c.current_debt),
                        tier: Math.min(4, Math.max(1, parseInt(c.tier, 10) || 1))
                    }
                });
            }
        }

        const custCode = `KH-${branchWh.code}-${Date.now().toString().slice(-5)}`;
        const ins = await pool.query(`
            INSERT INTO customers
            (customer_code, name, full_name, phone, address, tier, vip_level, branch_warehouse_id, branch_warehouse_name, created_by_user_id, created_at)
            VALUES ($1, $2, $2, $3, $4, $5, $5, $6, $7, $8, NOW())
            RETURNING id, customer_code, name, phone, address, tier
        `, [custCode, name, digits || rawPhone, address, safeTier, branchWh.id, branchWh.name, scope.userId]);

        const c = ins.rows[0];
        res.json({
            success: true,
            existed: false,
            message: `✅ Đã thêm "${c.name}" vào CRM (${c.customer_code})!`,
            customer: {
                id: c.id,
                customer_code: c.customer_code,
                name: c.name,
                phone: c.phone || '',
                address: c.address || '',
                current_debt: 0,
                tier: Math.min(4, Math.max(1, parseInt(c.tier, 10) || 1))
            }
        });
    } catch (err) {
        console.error('[branch-pos/customers POST] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 7. POST /api/branch-pos/orders — Lên đơn Chi nhánh chuẩn ERP (Khóa cứng mức 1..4)
// =========================================================================
router.post('/orders', async (req, res) => {
    await intercompanyOrder.ensureDeliveryModeColumn(pool);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const scope = getBranchUserScope(req);
        if (scope.isKeeperOnly) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false,
                error: '⛔ Tài khoản Kho Vận chỉ được in tem QR, không có quyền tạo đơn bán hàng!'
            });
        }

        const {
            warehouse_id,
            price_tier = 1,
            customer_id = null,
            customer_name = '',
            customer_phone = '',
            customer_address = '',
            delivery_company = '',
            carrier_address = '',
            driver_name = '',
            vehicle_plate = '',
            license_plate = '',
            recipient_name = '',
            recipient_phone = '',
            shipping_note = '',
            intercompany_delivery_mode = 'DIRECT_CUSTOMER',
            shipping_fee = 0,
            paid_amount = 0,
            payment_method = 'TIEN_MAT',
            notes = '',
            items = []
        } = req.body || {};

        // 1. Validate mức giá: CHỈ cho phép mức 1, 2, 3, 4 (tuyệt đối chặn mức 5 và 6)
        const safeTier = parseInt(price_tier, 10);
        if (![1, 2, 3, 4].includes(safeTier)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: '⛔ Chi nhánh chỉ được chọn bảng giá từ Mức 1 đến Mức 4 (Giá Sỉ VIP). Mức 5 và 6 đã bị khóa!'
            });
        }

        if (!Array.isArray(items) || items.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'Giỏ hàng đang trống! Hãy quét mã QR hoặc chọn ít nhất 1 sản phẩm.'
            });
        }

        const whConfig = await loadWarehousesConfig(client);
        const branchWh = resolveRequestedWarehouse(whConfig, scope, warehouse_id);

        // 2. Truy vấn thông tin thật của tất cả sản phẩm từ CSDL để kiểm tra giá sàn & tính giá vốn nội bộ
        const productIds = [...new Set(items.map(it => parseInt(it.product_id, 10)).filter(n => Number.isFinite(n) && n > 0))];
        if (productIds.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Danh sách sản phẩm không hợp lệ!' });
        }

        const prodRes = await (pool.hq || pool).query(`
            SELECT id, sku, product_name, unit,
                   COALESCE(NULLIF(import_price::text, '')::numeric, 0) AS import_price,
                   COALESCE(NULLIF(wholesale_price::text, '')::numeric, 0) AS wholesale_price,
                   COALESCE(NULLIF(retail_price::text, '')::numeric, 0) AS retail_price,
                   price_2, price_3, price_4, price_5, price_6,
                   warehouse_prices, supplier_stocks
            FROM products
            WHERE id = ANY($1::int[])
        `, [productIds]);

        const prodMap = new Map(prodRes.rows.map(r => [r.id, r]));

        let subtotal = 0;
        let cogs = 0;
        const validatedItems = [];

        for (const rawItem of items) {
            const pid = parseInt(rawItem.product_id, 10);
            const prod = prodMap.get(pid);
            if (!prod) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: `Sản phẩm #${pid} không tồn tại trong hệ thống!` });
            }

            const qty = Math.max(1, parseSafeNum(rawItem.quantity) || 1);
            const eff = warehousePricing.resolveProductEffectivePricing(prod, {
                warehouseId: branchWh.id,
                sourceType: 'WAREHOUSE'
            });

            const p1 = Math.max(0, Math.round(parseSafeNum(eff.retail_price)));
            const p2 = Math.max(0, Math.round(parseSafeNum(eff.price_2))) || p1;
            const p3 = Math.max(0, Math.round(parseSafeNum(eff.price_3))) || p2;
            const p4 = Math.max(0, Math.round(parseSafeNum(eff.price_4))) || p3;

            const tierDefaultPrice = { 1: p1, 2: p2, 3: p3, 4: p4 }[safeTier] || p1;
            const floorPrice = p4; // Mức 4 (Giá Sỉ VIP) là mức sàn tối thiểu tuyệt đối

            const requestedPrice = rawItem.price !== undefined && rawItem.price !== null && rawItem.price !== ''
                ? Math.max(0, Math.round(parseSafeNum(rawItem.price)))
                : tierDefaultPrice;

            if (floorPrice > 0 && requestedPrice < floorPrice) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: `⛔ Giá bán "${prod.product_name}" (${fmtMoney(requestedPrice)}) thấp hơn mức 4 tối thiểu (${fmtMoney(floorPrice)}). Chi nhánh chỉ được bán từ Mức 4 (Giá Sỉ VIP) trở lên!`
                });
            }

            let impPrice = parseSafeNum(eff.import_price) || parseSafeNum(prod.import_price) || 0;
            if (impPrice <= 0) {
                if (parseSafeNum(prod.wholesale_price) > 0) impPrice = Math.round(parseSafeNum(prod.wholesale_price) * 0.90);
                else if (requestedPrice > 0) impPrice = Math.round(requestedPrice * 0.88);
            }

            const lineTotal = Math.round(qty * requestedPrice);
            subtotal += lineTotal;
            cogs += Math.round(qty * impPrice);

            validatedItems.push({
                product_id: prod.id,
                sku: prod.sku || '',
                product_name: prod.product_name || 'Sản phẩm SUNGO',
                unit: prod.unit || 'Cái',
                quantity: qty,
                price: requestedPrice,
                total: lineTotal,
                cost_price: Math.round(impPrice),
                note: String(rawItem.note || '').trim(),
                warranty_months: resolveWarrantyMonths(prod.product_name, rawItem.warranty_months, 'STANDARD')
            });
        }

        // 3. Xử lý khách hàng (Siêu đơn giản: chọn từ CRM, nhập SĐT tự tạo CRM, hoặc khách lẻ tại quầy)
        let resolvedCustomerId = customer_id ? parseInt(customer_id, 10) : null;
        let finalCustName = String(customer_name || '').trim();
        let finalCustPhone = String(customer_phone || '').replace(/[^\d+]/g, '').trim();
        let finalCustAddress = String(customer_address || '').trim();

        if (resolvedCustomerId && !isNaN(resolvedCustomerId)) {
            const cRes = await client.query('SELECT id, name, full_name, phone, address FROM customers WHERE id = $1 LIMIT 1', [resolvedCustomerId]);
            if (cRes.rows.length > 0) {
                const c = cRes.rows[0];
                if (!finalCustName) finalCustName = c.name || c.full_name || 'Khách hàng';
                if (!finalCustPhone) finalCustPhone = c.phone || '';
                if (!finalCustAddress) finalCustAddress = c.address || '';
            } else {
                resolvedCustomerId = null;
            }
        } else if (finalCustPhone.replace(/[^\d]/g, '').length >= 8) {
            const digits = finalCustPhone.replace(/[^\d]/g, '');
            const existRes = await client.query(
                `SELECT id, name, full_name, phone, address FROM customers WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = $1 LIMIT 1`,
                [digits]
            );
            if (existRes.rows.length > 0) {
                const c = existRes.rows[0];
                resolvedCustomerId = c.id;
                if (!finalCustName) finalCustName = c.name || c.full_name || 'Khách hàng';
                if (!finalCustAddress) finalCustAddress = c.address || '';
            } else {
                const autoName = finalCustName || `Khách CN (${digits})`;
                const autoCode = `KH-${branchWh.code}-${Date.now().toString().slice(-5)}`;
                const insCust = await client.query(`
                    INSERT INTO customers
                    (customer_code, name, full_name, phone, address, tier, vip_level, branch_warehouse_id, branch_warehouse_name, created_by_user_id, created_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, NOW())
                    RETURNING id
                `, [autoCode, autoName, autoName, digits, finalCustAddress, safeTier, branchWh.id, branchWh.name, scope.userId]);
                resolvedCustomerId = insCust.rows[0].id;
                finalCustName = autoName;
            }
        }

        if (!finalCustName) finalCustName = 'Khách lẻ tại quầy';

        // 4. Tự động phân giải employee_id của nhân viên đang đăng nhập
        let resolvedEmpId = null;
        if (scope.userId) {
            try {
                const empRes = await client.query('SELECT id FROM employees WHERE user_id = $1 LIMIT 1', [scope.userId]);
                if (empRes.rows.length > 0) resolvedEmpId = empRes.rows[0].id;
            } catch (_) {}
        }

        const shipFee = Math.max(0, Math.round(parseSafeNum(shipping_fee)));
        const totalAmount = Math.max(0, subtotal + shipFee);
        const finalPaid = Math.max(0, Math.round(parseSafeNum(paid_amount)));
        const finalPayMethod = normalizePaymentMethod(payment_method);
        const fundSource = finalPayMethod === 'TIỀN MẶT' ? 'TIEN_MAT_QUY' : 'TK_CONG_TY';

        cogs = Math.round(cogs);
        const grossProfit = Math.round(totalAmount - cogs);
        const netProfit = Math.round(subtotal - cogs);

        const orderCode = await generateBranchOrderCode(client, branchWh.code);
        const tierLabel = `${safeTier}. ${TIER_NAME_MAP[safeTier]}`;
        const cleanUserNote = String(notes || '').replace(/^\[Đơn Chi Nhánh QR[^\]]*\]\s*/i, '').trim();
        const finalNotes = `[Đơn Chi Nhánh QR • ${branchWh.name} • Bảng giá: ${tierLabel}] ${cleanUserNote}`.trim();
        const genSignToken = 'qt_' + crypto.randomBytes(16).toString('hex');

        const finalDeliveryCompany = String(delivery_company || '').trim();
        const finalCarrierAddress = String(carrier_address || '').trim();
        const finalDriverName = String(driver_name || '').trim();
        const finalVehiclePlate = String(vehicle_plate || '').trim();
        const finalLicensePlate = String(license_plate || '').trim();
        const finalRecipientName = String(recipient_name || '').trim();
        const finalRecipientPhone = String(recipient_phone || '').trim();
        const finalShippingNote = String(shipping_note || '').trim();
        const finalDeliveryMode = intercompanyOrder.normalizeDeliveryMode(intercompany_delivery_mode);

        // 5. Ghi bảng orders
        const ordIns = await client.query(`
            INSERT INTO orders (
                order_code, customer_id, customer_name, customer_phone, customer_address,
                subtotal_amount, total_amount, paid_amount, payment_method, notes, status,
                employee_id, shipping_fee, fee_payer, cost_of_goods, gross_profit, net_profit,
                cost_fund_source, sync_accounting, quote_sign_token,
                warehouse_id, warehouse_name, created_by_user_id,
                delivery_company, carrier_address, driver_name, vehicle_plate, license_plate,
                recipient_name, recipient_phone, shipping_note, intercompany_delivery_mode, created_at
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9, $10, 'PENDING',
                $11, $12, 'CUSTOMER', $13, $14, $15,
                $16, 'false', $17,
                $18, $19, $20,
                $21, $22, $23, $24, $25,
                $26, $27, $28, $29, NOW()
            ) RETURNING id, created_at
        `, [
            orderCode, resolvedCustomerId, finalCustName, finalCustPhone, finalCustAddress,
            subtotal, totalAmount, finalPaid, finalPayMethod, finalNotes,
            resolvedEmpId, shipFee, cogs, grossProfit, netProfit,
            fundSource, genSignToken,
            branchWh.id, branchWh.name, scope.userId,
            finalDeliveryCompany, finalCarrierAddress, finalDriverName, finalVehiclePlate, finalLicensePlate,
            finalRecipientName, finalRecipientPhone, finalShippingNote, finalDeliveryMode
        ]);
        const orderId = ordIns.rows[0].id;
        const createdAt = ordIns.rows[0].created_at;

        // Tự động gắn chữ ký nhân viên nếu có
        let salesSig = null;
        let salesSignedName = null;
        let salesSignedAt = null;
        if (scope.userId) {
            try {
                const uSig = await client.query('SELECT full_name, username, signature_url FROM users WHERE id = $1', [scope.userId]);
                if (uSig.rows.length > 0 && uSig.rows[0].signature_url) {
                    salesSig = uSig.rows[0].signature_url;
                    salesSignedName = uSig.rows[0].full_name || uSig.rows[0].username || scope.fullName;
                    const sUpd = await client.query(
                        'UPDATE orders SET sales_signature = $1, sales_signed_name = $2, sales_signed_at = NOW() WHERE id = $3 RETURNING sales_signed_at',
                        [salesSig, salesSignedName, orderId]
                    );
                    salesSignedAt = sUpd.rows[0]?.sales_signed_at || null;
                }
            } catch (_) {}
        }

        // 6. Ghi chi tiết order_items & trừ tồn đúng kho chi nhánh (cho phép âm khoa học)
        for (const it of validatedItems) {
            await client.query(`
                INSERT INTO order_items (
                    order_id, product_id, quantity, price, total, serial_number, note,
                    sku, product_name, warehouse_id, warehouse_name,
                    warranty_type, warranty_months, cost_price, source_type
                ) VALUES ($1,$2,$3,$4,$5,'',$6,$7,$8,$9,$10,'STANDARD',$11,$12,'WAREHOUSE')
            `, [
                orderId, it.product_id, it.quantity, it.price, it.total, it.note,
                it.sku, it.product_name, branchWh.id, branchWh.name,
                it.warranty_months, it.cost_price
            ]);

            await fifoInventory.adjustProductStock(client, it.product_id, -it.quantity, branchWh.id);
        }

        // 7. Đồng bộ tiền thu trước vào Sổ Nợ (nếu có) & công nợ CRM
        if (finalPaid > 0) {
            const payLabel = finalPayMethod === 'TIỀN MẶT' ? 'Tiền Mặt' : 'Chuyển Khoản';
            try {
                await client.query(`
                    INSERT INTO debt_transactions
                    (code, customer_id, customer_name, transaction_type, amount, payment_method, source_fund, notes, order_id, order_code, created_by, created_at)
                    VALUES ($1, $2, $3, 'RECEIVE', $4, $5, $6, $7, $8, $9, $10, NOW())
                    ON CONFLICT (code) DO UPDATE
                    SET amount = EXCLUDED.amount,
                        customer_id = EXCLUDED.customer_id,
                        customer_name = EXCLUDED.customer_name,
                        payment_method = EXCLUDED.payment_method,
                        notes = EXCLUDED.notes
                `, [
                    'TT-' + orderCode,
                    resolvedCustomerId,
                    finalCustName,
                    finalPaid,
                    payLabel,
                    fundSource,
                    `Thu tại đơn chi nhánh ${orderCode}`,
                    orderId,
                    orderCode,
                    scope.fullName
                ]);
            } catch (dtErr) {
                console.warn('[branch-pos] Lỗi ghi debt_transactions:', dtErr.message);
            }
        }

        if (resolvedCustomerId) {
            await customerDebt.syncCustomerBalance(client, resolvedCustomerId);
        }

        await client.query('COMMIT');

        // 8. Gửi thông báo ERP thời gian thực
        try {
            const notificationService = require('../services/notification.service');
            notificationService.createNotification({
                type: 'ORDER',
                title: `🏪 Đơn Chi Nhánh mới: ${orderCode}`,
                body: `${branchWh.name} • Khách: ${finalCustName} • Tổng: ${fmtMoney(totalAmount)} • NV: ${scope.fullName}`,
                link: `#order-history?order_id=${orderId}`,
                sender_id: scope.userId,
                sender_name: scope.fullName,
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN', 'TRUONG_PHONG_KD', 'NHAN_VIEN_KHO', 'WAREHOUSE', 'KE_TOAN'],
                data: {
                    order_id: orderId,
                    order_code: orderCode,
                    warehouse_id: branchWh.id,
                    warehouse_name: branchWh.name,
                    customer_name: finalCustName,
                    total_amount: totalAmount
                }
            }).catch(() => {});
        } catch (_) {}

        // CHÚ Ý BẢO MẬT: Phản hồi TUYỆT ĐỐI KHÔNG chứa cost_price, cost_of_goods hay lợi nhuận
        return res.json({
            success: true,
            message: `✅ Đã tạo đơn hàng ${orderCode} thành công!`,
            order: {
                id: orderId,
                order_code: orderCode,
                status: 'PENDING',
                created_at: createdAt,
                warehouse_id: branchWh.id,
                warehouse_name: branchWh.name,
                warehouse_address: branchWh.address || '',
                warehouse_manager: branchWh.manager || '',
                customer_id: resolvedCustomerId,
                customer_name: finalCustName,
                customer_phone: finalCustPhone,
                customer_address: finalCustAddress,
                delivery_company: finalDeliveryCompany,
                carrier_address: finalCarrierAddress,
                driver_name: finalDriverName,
                vehicle_plate: finalVehiclePlate,
                license_plate: finalLicensePlate,
                recipient_name: finalRecipientName,
                recipient_phone: finalRecipientPhone,
                shipping_note: finalShippingNote,
                price_tier: safeTier,
                price_tier_name: TIER_NAME_MAP[safeTier],
                subtotal_amount: subtotal,
                discount_amount: 0,
                points_discount: 0,
                shipping_fee: shipFee,
                station_fee: 0,
                packaging_fee: 0,
                handling_fee: 0,
                other_fee: 0,
                other_fee_note: '',
                fee_payer: 'CUSTOMER',
                total_amount: totalAmount,
                paid_amount: finalPaid,
                remaining_debt: Math.max(0, totalAmount - finalPaid),
                payment_method: finalPayMethod,
                notes: finalNotes,
                staff_name: scope.fullName,
                salesperson_name: scope.fullName,
                sales_signature: salesSig,
                sales_signed_name: salesSignedName,
                sales_signed_at: salesSignedAt,
                items: validatedItems.map(({ cost_price, ...publicItem }) => publicItem)
            }
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('[branch-pos/orders] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// =========================================================================
// Helper chung: Trả thông tin đơn hàng an toàn (KHÔNG lộ giá vốn / lợi nhuận)
// =========================================================================
function detectPriceTierFromNotes(notes) {
    const m = String(notes || '').match(/Bảng giá:\s*([1-4])\./i);
    return m ? parseInt(m[1], 10) : 1;
}

function buildPublicOrderDto(o, items, whInfo) {
    const tier = detectPriceTierFromNotes(o.notes);
    const totalAmount = parseSafeNum(o.total_amount);
    const paidAmount = parseSafeNum(o.paid_amount);
    return {
        id: o.id,
        order_code: o.order_code,
        status: o.status || 'PENDING',
        created_at: o.created_at,
        warehouse_id: o.warehouse_id || whInfo?.id || '',
        warehouse_name: o.warehouse_name || whInfo?.name || '',
        warehouse_address: whInfo?.address || '',
        warehouse_manager: whInfo?.manager || '',
        customer_id: o.customer_id || null,
        customer_code: o.customer_code || (o.customer_id ? `KH#${o.customer_id}` : ''),
        customer_name: o.customer_name || o.customer_name_joined || 'Khách lẻ tại quầy',
        customer_phone: o.customer_phone || o.cust_phone_joined || '',
        customer_address: o.customer_address || o.cust_address_joined || '',
        delivery_company: o.delivery_company || '',
        carrier_address: o.carrier_address || '',
        driver_name: o.driver_name || '',
        vehicle_plate: o.vehicle_plate || '',
        license_plate: o.license_plate || '',
        recipient_name: o.recipient_name || '',
        recipient_phone: o.recipient_phone || '',
        shipping_note: o.shipping_note || '',
        intercompany_delivery_mode: intercompanyOrder.normalizeDeliveryMode(o.intercompany_delivery_mode),
        price_tier: tier,
        price_tier_name: TIER_NAME_MAP[tier] || TIER_NAME_MAP[1],
        subtotal_amount: parseSafeNum(o.subtotal_amount),
        discount_amount: parseSafeNum(o.discount_amount),
        points_discount: parseSafeNum(o.points_discount),
        shipping_fee: parseSafeNum(o.shipping_fee),
        station_fee: parseSafeNum(o.station_fee),
        packaging_fee: parseSafeNum(o.packaging_fee),
        handling_fee: parseSafeNum(o.handling_fee),
        other_fee: parseSafeNum(o.other_fee),
        other_fee_note: o.other_fee_note || '',
        fee_payer: o.fee_payer || 'CUSTOMER',
        total_amount: totalAmount,
        paid_amount: paidAmount,
        direct_paid_amount: paidAmount,
        fifo_offset_amount: 0,
        remaining_debt: Math.max(0, totalAmount - paidAmount),
        payment_method: o.payment_method || 'TIỀN MẶT',
        notes: o.notes || '',
        staff_name: o.salesperson_name || o.sales_signed_name || '',
        salesperson_name: o.salesperson_name || o.sales_signed_name || '',
        sales_signature: o.sales_signature || null,
        sales_signed_name: o.sales_signed_name || null,
        sales_signed_at: o.sales_signed_at || null,
        customer_signature: o.customer_signature || null,
        customer_signed_name: o.customer_signed_name || null,
        customer_signed_at: o.customer_signed_at || null,
        warehouse_signature: o.warehouse_signature || null,
        warehouse_signed_name: o.warehouse_signed_name || null,
        warehouse_signed_at: o.warehouse_signed_at || null,
        delivery_customer_signature: o.delivery_customer_signature || null,
        delivery_customer_signed_name: o.delivery_customer_signed_name || null,
        delivery_customer_signed_at: o.delivery_customer_signed_at || null,
        items: items || []
    };
}

// =========================================================================
// 7b. GET /api/branch-pos/orders/:id — Chi tiết 1 đơn để In (Xuất Kho / Phiếu Gửi / Báo Giá) & Sửa Đơn
// =========================================================================
router.get('/orders/:id', async (req, res) => {
    try {
        const orderId = parseInt(req.params.id, 10);
        if (!orderId || isNaN(orderId)) {
            return res.status(400).json({ success: false, error: 'Mã đơn hàng không hợp lệ!' });
        }

        const scope = getBranchUserScope(req);
        const whConfig = await loadWarehousesConfig(pool);

        const ordRes = await pool.query(`
            SELECT o.id, o.order_code, o.status, o.created_at,
                   o.warehouse_id, o.warehouse_name, o.created_by_user_id,
                   o.customer_id, o.customer_name, o.customer_phone, o.customer_address,
                   o.delivery_company, o.carrier_address, o.driver_name, o.vehicle_plate, o.license_plate,
                   o.recipient_name, o.recipient_phone, o.shipping_note,
                   o.subtotal_amount, o.discount_amount, o.points_discount,
                   o.shipping_fee, o.station_fee, o.packaging_fee, o.handling_fee, o.other_fee, o.other_fee_note,
                   o.fee_payer, o.total_amount, o.paid_amount, o.payment_method, o.notes,
                   o.sales_signature, o.sales_signed_name, o.sales_signed_at,
                   o.customer_signature, o.customer_signed_name, o.customer_signed_at,
                   o.warehouse_signature, o.warehouse_signed_name, o.warehouse_signed_at,
                   o.delivery_customer_signature, o.delivery_customer_signed_name, o.delivery_customer_signed_at,
                   c.customer_code, COALESCE(NULLIF(TRIM(c.name), ''), c.full_name) AS customer_name_joined,
                   c.phone AS cust_phone_joined, c.address AS cust_address_joined,
                   e.full_name AS salesperson_name
            FROM orders o
            LEFT JOIN customers c ON o.customer_id = c.id
            LEFT JOIN employees e ON o.employee_id = e.id
            WHERE o.id = $1
            LIMIT 1
        `, [orderId]);

        if (ordRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng!' });
        }
        const o = ordRes.rows[0];

        if (scope.isBranchRestricted && o.warehouse_id && !scope.allowedWhIds.includes(String(o.warehouse_id))) {
            return res.status(403).json({ success: false, error: '⛔ Đơn hàng này thuộc chi nhánh khác!' });
        }

        const itRes = await pool.query(`
            SELECT oi.id, oi.product_id, oi.sku, oi.product_name,
                   COALESCE(p.unit, 'Cái') AS unit,
                   oi.quantity, oi.price, oi.total, oi.note,
                   COALESCE(oi.serial_number, '') AS serial_number,
                   COALESCE(oi.warranty_type, 'STANDARD') AS warranty_type,
                   COALESCE(oi.warranty_months, 24) AS warranty_months
            FROM order_items oi
            LEFT JOIN products p ON oi.product_id = p.id
            WHERE oi.order_id = $1
            ORDER BY oi.id ASC
        `, [orderId]);

        const items = itRes.rows.map(it => ({
            id: it.id,
            product_id: it.product_id,
            sku: it.sku || '',
            product_name: it.product_name || 'Sản phẩm SUNGO',
            unit: it.unit || 'Cái',
            quantity: parseSafeNum(it.quantity),
            price: parseSafeNum(it.price),
            total: parseSafeNum(it.total),
            note: it.note || '',
            serial_number: it.serial_number || '',
            warranty_type: it.warranty_type || 'STANDARD',
            warranty_months: parseInt(it.warranty_months, 10) || 24
        }));

        const whInfo = whConfig.byId.get(String(o.warehouse_id || '')) || whConfig.defaultWh;
        res.json({ success: true, order: buildPublicOrderDto(o, items, whInfo) });
    } catch (err) {
        console.error('[branch-pos/orders/:id GET] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 7c. PUT /api/branch-pos/orders/:id — Sửa Đơn Hàng Chi Nhánh (Bảo vệ giá sàn Mức 4 + Đồng bộ kho & công nợ)
// =========================================================================
router.put('/orders/:id', async (req, res) => {
    await intercompanyOrder.ensureDeliveryModeColumn(pool);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const orderId = parseInt(req.params.id, 10);
        if (!orderId || isNaN(orderId)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Mã đơn hàng không hợp lệ!' });
        }

        const scope = getBranchUserScope(req);
        if (scope.isKeeperOnly) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false,
                error: '⛔ Tài khoản Kho Vận không có quyền sửa đơn bán hàng!'
            });
        }

        const oldOrdRes = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
        if (oldOrdRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng cần sửa!' });
        }
        const oldOrder = oldOrdRes.rows[0];
        const oldStatus = String(oldOrder.status || 'PENDING').toUpperCase();

        if (scope.isBranchRestricted && oldOrder.warehouse_id && !scope.allowedWhIds.includes(String(oldOrder.warehouse_id))) {
            await client.query('ROLLBACK');
            return res.status(403).json({ success: false, error: '⛔ Đơn hàng này thuộc chi nhánh khác, bạn không có quyền sửa!' });
        }

        if (['COMPLETED', 'CANCELLED', 'RETURNED'].includes(oldStatus)) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false,
                error: `⛔ Đơn hàng đang ở trạng thái ${oldStatus} nên đã khóa chỉnh sửa để chống lệch tồn kho & công nợ!`
            });
        }

        const {
            warehouse_id,
            price_tier = 1,
            customer_id = null,
            customer_name = '',
            customer_phone = '',
            customer_address = '',
            delivery_company,
            carrier_address,
            driver_name,
            vehicle_plate,
            license_plate,
            recipient_name,
            recipient_phone,
            shipping_note,
            intercompany_delivery_mode,
            shipping_fee = 0,
            paid_amount = 0,
            payment_method = 'TIEN_MAT',
            notes = '',
            items = []
        } = req.body || {};

        const safeTier = parseInt(price_tier, 10);
        if (![1, 2, 3, 4].includes(safeTier)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: '⛔ Chi nhánh chỉ được chọn bảng giá từ Mức 1 đến Mức 4 (Giá Sỉ VIP). Mức 5 và 6 đã bị khóa!'
            });
        }

        if (!Array.isArray(items) || items.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'Đơn hàng phải có ít nhất 1 sản phẩm!'
            });
        }

        const whConfig = await loadWarehousesConfig(client);
        const branchWh = resolveRequestedWarehouse(whConfig, scope, warehouse_id || oldOrder.warehouse_id);

        // Lấy danh sách dòng hàng cũ để đối chiếu kho & giữ nguyên serial_number / warranty_type / giá vốn chốt cost_price nếu có
        const oldItemsRes = await client.query(`
            SELECT id, product_id, quantity, warehouse_id,
                   COALESCE(cost_price, 0) AS cost_price,
                   COALESCE(source_type, 'WAREHOUSE') AS source_type,
                   COALESCE(serial_number, '') AS serial_number,
                   COALESCE(warranty_type, 'STANDARD') AS warranty_type,
                   COALESCE(warranty_months, 24) AS warranty_months
            FROM order_items
            WHERE order_id = $1
            ORDER BY id ASC
        `, [orderId]);

        const oldMetaByPid = new Map();
        for (const oi of oldItemsRes.rows) {
            if (!oldMetaByPid.has(oi.product_id)) {
                oldMetaByPid.set(oi.product_id, {
                    cost_price: parseSafeNum(oi.cost_price),
                    serial_number: oi.serial_number || '',
                    warranty_type: oi.warranty_type || 'STANDARD',
                    warranty_months: oi.warranty_months || 24
                });
            }
        }

        const productIds = [...new Set(items.map(it => parseInt(it.product_id, 10)).filter(n => Number.isFinite(n) && n > 0))];
        if (productIds.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Danh sách sản phẩm không hợp lệ!' });
        }

        const prodRes = await (pool.hq || pool).query(`
            SELECT id, sku, product_name, unit,
                   COALESCE(NULLIF(import_price::text, '')::numeric, 0) AS import_price,
                   COALESCE(NULLIF(wholesale_price::text, '')::numeric, 0) AS wholesale_price,
                   COALESCE(NULLIF(retail_price::text, '')::numeric, 0) AS retail_price,
                   price_2, price_3, price_4, price_5, price_6,
                   warehouse_prices, supplier_stocks
            FROM products
            WHERE id = ANY($1::int[])
        `, [productIds]);
        const prodMap = new Map(prodRes.rows.map(r => [r.id, r]));

        let subtotal = 0;
        let cogs = 0;
        const validatedItems = [];

        for (const rawItem of items) {
            const pid = parseInt(rawItem.product_id, 10);
            const prod = prodMap.get(pid);
            if (!prod) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: `Sản phẩm #${pid} không tồn tại trong hệ thống!` });
            }

            const qty = Math.max(1, parseSafeNum(rawItem.quantity) || 1);
            const eff = warehousePricing.resolveProductEffectivePricing(prod, {
                warehouseId: branchWh.id,
                sourceType: 'WAREHOUSE'
            });

            const p1 = Math.max(0, Math.round(parseSafeNum(eff.retail_price)));
            const p2 = Math.max(0, Math.round(parseSafeNum(eff.price_2))) || p1;
            const p3 = Math.max(0, Math.round(parseSafeNum(eff.price_3))) || p2;
            const p4 = Math.max(0, Math.round(parseSafeNum(eff.price_4))) || p3;

            const tierDefaultPrice = { 1: p1, 2: p2, 3: p3, 4: p4 }[safeTier] || p1;
            const floorPrice = p4;
            const requestedPrice = rawItem.price !== undefined && rawItem.price !== null && rawItem.price !== ''
                ? Math.max(0, Math.round(parseSafeNum(rawItem.price)))
                : tierDefaultPrice;

            if (floorPrice > 0 && requestedPrice < floorPrice) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: `⛔ Giá bán "${prod.product_name}" (${fmtMoney(requestedPrice)}) thấp hơn mức 4 tối thiểu (${fmtMoney(floorPrice)}). Chi nhánh chỉ được bán từ Mức 4 (Giá Sỉ VIP) trở lên!`
                });
            }

            const oldMeta = oldMetaByPid.get(prod.id);
            let impPrice = (oldMeta && oldMeta.cost_price > 0)
                ? oldMeta.cost_price
                : (parseSafeNum(eff.import_price) || parseSafeNum(prod.import_price) || 0);
            if (impPrice <= 0) {
                if (parseSafeNum(prod.wholesale_price) > 0) impPrice = Math.round(parseSafeNum(prod.wholesale_price) * 0.90);
                else if (requestedPrice > 0) impPrice = Math.round(requestedPrice * 0.88);
            }

            const lineTotal = Math.round(qty * requestedPrice);
            subtotal += lineTotal;
            cogs += Math.round(qty * impPrice);

            const wType = rawItem.warranty_type || oldMeta?.warranty_type || 'STANDARD';
            const serialNum = rawItem.serial_number !== undefined ? String(rawItem.serial_number || '').trim() : (oldMeta?.serial_number || '');

            validatedItems.push({
                product_id: prod.id,
                sku: prod.sku || '',
                product_name: prod.product_name || 'Sản phẩm SUNGO',
                unit: prod.unit || 'Cái',
                quantity: qty,
                price: requestedPrice,
                total: lineTotal,
                cost_price: Math.round(impPrice),
                note: String(rawItem.note || '').trim(),
                serial_number: serialNum,
                warranty_type: wType,
                warranty_months: resolveWarrantyMonths(prod.product_name, rawItem.warranty_months || oldMeta?.warranty_months, wType)
            });
        }

        // Xử lý khách hàng
        let resolvedCustomerId = customer_id ? parseInt(customer_id, 10) : null;
        let finalCustName = String(customer_name || '').trim();
        let finalCustPhone = String(customer_phone || '').replace(/[^\d+]/g, '').trim();
        let finalCustAddress = String(customer_address || '').trim();

        if (resolvedCustomerId && !isNaN(resolvedCustomerId)) {
            const cRes = await client.query('SELECT id, name, full_name, phone, address FROM customers WHERE id = $1 LIMIT 1', [resolvedCustomerId]);
            if (cRes.rows.length > 0) {
                const c = cRes.rows[0];
                if (!finalCustName) finalCustName = c.name || c.full_name || 'Khách hàng';
                if (!finalCustPhone) finalCustPhone = c.phone || '';
                if (!finalCustAddress) finalCustAddress = c.address || '';
            } else {
                resolvedCustomerId = null;
            }
        } else if (finalCustPhone.replace(/[^\d]/g, '').length >= 8) {
            const digits = finalCustPhone.replace(/[^\d]/g, '');
            const existRes = await client.query(
                `SELECT id, name, full_name, phone, address FROM customers WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = $1 LIMIT 1`,
                [digits]
            );
            if (existRes.rows.length > 0) {
                const c = existRes.rows[0];
                resolvedCustomerId = c.id;
                if (!finalCustName) finalCustName = c.name || c.full_name || 'Khách hàng';
                if (!finalCustAddress) finalCustAddress = c.address || '';
            } else {
                const autoName = finalCustName || `Khách CN (${digits})`;
                const autoCode = `KH-${branchWh.code}-${Date.now().toString().slice(-5)}`;
                const insCust = await client.query(`
                    INSERT INTO customers
                    (customer_code, name, full_name, phone, address, tier, vip_level, branch_warehouse_id, branch_warehouse_name, created_by_user_id, created_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, NOW())
                    RETURNING id
                `, [autoCode, autoName, autoName, digits, finalCustAddress, safeTier, branchWh.id, branchWh.name, scope.userId]);
                resolvedCustomerId = insCust.rows[0].id;
                finalCustName = autoName;
            }
        }
        if (!finalCustName) finalCustName = 'Khách lẻ tại quầy';

        // Tính lại tổng tiền (giữ nguyên các khoản phí/giảm giá cũ nếu có)
        const shipFee = Math.max(0, Math.round(parseSafeNum(shipping_fee)));
        const extraFees = parseSafeNum(oldOrder.station_fee) + parseSafeNum(oldOrder.packaging_fee) + parseSafeNum(oldOrder.handling_fee) + parseSafeNum(oldOrder.other_fee);
        const discounts = parseSafeNum(oldOrder.discount_amount) + parseSafeNum(oldOrder.points_discount);
        const isCustomerPay = (oldOrder.fee_payer || 'CUSTOMER') === 'CUSTOMER';
        const totalAmount = Math.max(0, subtotal - discounts + (isCustomerPay ? (shipFee + extraFees) : 0));
        const finalPaid = Math.max(0, Math.round(parseSafeNum(paid_amount)));
        const finalPayMethod = normalizePaymentMethod(payment_method);
        const fundSource = finalPayMethod === 'TIỀN MẶT' ? 'TIEN_MAT_QUY' : 'TK_CONG_TY';

        cogs = Math.round(cogs);
        const grossProfit = Math.round(totalAmount - cogs);
        const netProfit = Math.round(subtotal - discounts - cogs);

        const tierLabel = `${safeTier}. ${TIER_NAME_MAP[safeTier]}`;
        const cleanUserNote = String(notes || '').replace(/^\[Đơn Chi Nhánh QR[^\]]*\]\s*/i, '').trim();
        const finalNotes = `[Đơn Chi Nhánh QR • ${branchWh.name} • Bảng giá: ${tierLabel}] ${cleanUserNote}`.trim();

        const finalDeliveryCompany = delivery_company !== undefined ? String(delivery_company || '').trim() : (oldOrder.delivery_company || '');
        const finalCarrierAddress = carrier_address !== undefined ? String(carrier_address || '').trim() : (oldOrder.carrier_address || '');
        const finalDriverName = driver_name !== undefined ? String(driver_name || '').trim() : (oldOrder.driver_name || '');
        const finalVehiclePlate = vehicle_plate !== undefined ? String(vehicle_plate || '').trim() : (oldOrder.vehicle_plate || '');
        const finalLicensePlate = license_plate !== undefined ? String(license_plate || '').trim() : (oldOrder.license_plate || '');
        const finalRecipientName = recipient_name !== undefined ? String(recipient_name || '').trim() : (oldOrder.recipient_name || '');
        const finalRecipientPhone = recipient_phone !== undefined ? String(recipient_phone || '').trim() : (oldOrder.recipient_phone || '');
        const finalShippingNote = shipping_note !== undefined ? String(shipping_note || '').trim() : (oldOrder.shipping_note || '');
        const finalDeliveryMode = intercompany_delivery_mode !== undefined
            ? intercompanyOrder.normalizeDeliveryMode(intercompany_delivery_mode)
            : intercompanyOrder.normalizeDeliveryMode(oldOrder.intercompany_delivery_mode);

        // Tính chênh lệch tồn kho chính xác theo từng cặp (product_id, warehouse_id)
        const stockDeltaMap = new Map();
        const addDelta = (pid, whId, delta) => {
            if (!pid || !delta) return;
            const key = `${pid}::${whId || ''}`;
            const cur = stockDeltaMap.get(key) || { pid, whId: whId || null, delta: 0 };
            cur.delta += delta;
            stockDeltaMap.set(key, cur);
        };
        for (const oi of oldItemsRes.rows) {
            if (oi.source_type === 'SUPPLIER_DROPSHIP') continue;
            addDelta(parseInt(oi.product_id, 10), oi.warehouse_id || oldOrder.warehouse_id || branchWh.id, parseSafeNum(oi.quantity));
        }
        for (const it of validatedItems) {
            addDelta(it.product_id, branchWh.id, -it.quantity);
        }

        // Cập nhật order_items
        await client.query('DELETE FROM order_items WHERE order_id = $1', [orderId]);
        for (const it of validatedItems) {
            await client.query(`
                INSERT INTO order_items (
                    order_id, product_id, quantity, price, total, serial_number, note,
                    sku, product_name, warehouse_id, warehouse_name,
                    warranty_type, warranty_months, cost_price, source_type
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'WAREHOUSE')
            `, [
                orderId, it.product_id, it.quantity, it.price, it.total, it.serial_number, it.note,
                it.sku, it.product_name, branchWh.id, branchWh.name,
                it.warranty_type, it.warranty_months, it.cost_price
            ]);
        }

        // Điều chỉnh tồn kho theo chênh lệch ròng (chỉ cập nhật các mặt hàng thực sự thay đổi)
        for (const entry of stockDeltaMap.values()) {
            if (entry.delta !== 0) {
                await fifoInventory.adjustProductStock(client, entry.pid, entry.delta, entry.whId);
            }
        }

        // Cập nhật bảng orders
        const updRes = await client.query(`
            UPDATE orders
            SET customer_id = $1,
                customer_name = $2,
                customer_phone = $3,
                customer_address = $4,
                subtotal_amount = $5,
                shipping_fee = $6,
                total_amount = $7,
                paid_amount = $8,
                payment_method = $9,
                notes = $10,
                cost_of_goods = $11,
                gross_profit = $12,
                net_profit = $13,
                cost_fund_source = $14,
                warehouse_id = $15,
                warehouse_name = $16,
                delivery_company = $17,
                carrier_address = $18,
                driver_name = $19,
                vehicle_plate = $20,
                license_plate = $21,
                recipient_name = $22,
                recipient_phone = $23,
                shipping_note = $24,
                intercompany_delivery_mode = $26
            WHERE id = $25
            RETURNING *
        `, [
            resolvedCustomerId, finalCustName, finalCustPhone, finalCustAddress,
            subtotal, shipFee, totalAmount, finalPaid, finalPayMethod, finalNotes,
            cogs, grossProfit, netProfit, fundSource,
            branchWh.id, branchWh.name,
            finalDeliveryCompany, finalCarrierAddress, finalDriverName, finalVehiclePlate, finalLicensePlate,
            finalRecipientName, finalRecipientPhone, finalShippingNote,
            orderId, finalDeliveryMode
        ]);
        const updatedRow = updRes.rows[0];

        // Đồng bộ giao dịch thu tiền tại đơn (TT-<order_code>)
        const txCode = 'TT-' + oldOrder.order_code;
        if (finalPaid > 0) {
            const payLabel = finalPayMethod === 'TIỀN MẶT' ? 'Tiền Mặt' : 'Chuyển Khoản';
            try {
                await client.query(`
                    INSERT INTO debt_transactions
                    (code, customer_id, customer_name, transaction_type, amount, payment_method, source_fund, notes, order_id, order_code, created_by, created_at)
                    VALUES ($1, $2, $3, 'RECEIVE', $4, $5, $6, $7, $8, $9, $10, NOW())
                    ON CONFLICT (code) DO UPDATE
                    SET amount = EXCLUDED.amount,
                        customer_id = EXCLUDED.customer_id,
                        customer_name = EXCLUDED.customer_name,
                        payment_method = EXCLUDED.payment_method,
                        source_fund = EXCLUDED.source_fund,
                        notes = EXCLUDED.notes
                `, [
                    txCode,
                    resolvedCustomerId,
                    finalCustName,
                    finalPaid,
                    payLabel,
                    fundSource,
                    `Thu tại đơn chi nhánh ${oldOrder.order_code} (đã cập nhật)`,
                    orderId,
                    oldOrder.order_code,
                    scope.fullName
                ]);
            } catch (dtErr) {
                console.warn('[branch-pos PUT] Lỗi cập nhật debt_transactions:', dtErr.message);
            }
        } else {
            await client.query('DELETE FROM debt_transactions WHERE code = $1', [txCode]).catch(() => {});
        }

        // Đồng bộ lại công nợ cho cả khách cũ (nếu đổi khách) lẫn khách mới
        if (oldOrder.customer_id && oldOrder.customer_id !== resolvedCustomerId) {
            await customerDebt.syncCustomerBalance(client, oldOrder.customer_id);
        }
        if (resolvedCustomerId) {
            await customerDebt.syncCustomerBalance(client, resolvedCustomerId);
        }

        await client.query('COMMIT');

        // Đồng bộ ngay PO mua hàng chi nhánh & Đơn hàng nội bộ trên Hội sở (nếu đơn đã phát sinh PO / Đơn HQ)
        let intercompanyInfo = null;
        try {
            if (req.company && !req.company.is_hq) {
                intercompanyInfo = await intercompanyOrder.syncSubsidiaryOrderToHq({
                    subPool: pool,
                    subCompany: req.company,
                    orderId: orderId,
                    actorUser: req.user,
                    syncExisting: true
                });
            }
        } catch (icErr) {
            console.error('[IntercompanyOrder] PUT /branch-pos/orders/:id sync error:', icErr.message);
        }

        const icSuffix = (intercompanyInfo && !intercompanyInfo.skipped && intercompanyInfo.message)
            ? `\n${intercompanyInfo.message}`
            : '';

        const publicItems = validatedItems.map(({ cost_price, ...pub }) => pub);
        return res.json({
            success: true,
            message: `✅ Đã cập nhật đơn hàng ${updatedRow.order_code} thành công!${icSuffix}`,
            intercompany: intercompanyInfo && !intercompanyInfo.skipped ? intercompanyInfo : undefined,
            order: buildPublicOrderDto(updatedRow, publicItems, branchWh)
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('[branch-pos/orders/:id PUT] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

function formatVnDateYmd(dateObj) {
    const vn = new Date(dateObj.getTime() + 7 * 3600 * 1000);
    const y = vn.getUTCFullYear();
    const m = String(vn.getUTCMonth() + 1).padStart(2, '0');
    const d = String(vn.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function isValidYmd(s) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '').trim());
}

function isValidHm(s) {
    return /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(s || '').trim());
}

// =========================================================================
// 8. GET /api/branch-pos/recent-orders — Danh sách đơn Chi nhánh có lọc Ngày/Giờ, Tìm kiếm, Thống kê & Phân trang
// =========================================================================
router.get('/recent-orders', async (req, res) => {
    try {
        const scope = getBranchUserScope(req);
        const whConfig = await loadWarehousesConfig(pool);
        const branchWh = resolveRequestedWarehouse(whConfig, scope, req.query.warehouse_id);

        const preset = String(req.query.preset || '').trim().toLowerCase();
        let dateFrom = isValidYmd(req.query.date_from) ? String(req.query.date_from).trim() : '';
        let dateTo = isValidYmd(req.query.date_to) ? String(req.query.date_to).trim() : '';
        const timeFrom = isValidHm(req.query.time_from) ? String(req.query.time_from).trim() : '';
        const timeTo = isValidHm(req.query.time_to) ? String(req.query.time_to).trim() : '';
        const statusFilter = String(req.query.status || 'ALL').trim().toUpperCase();
        const q = String(req.query.q || '').trim();
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(5, parseInt(req.query.limit, 10) || 20));
        const offset = (page - 1) * limit;

        // Xác định khoảng ngày theo giờ Việt Nam (+07) nếu người dùng chọn preset nhanh
        const now = new Date();
        const todayYmd = formatVnDateYmd(now);
        const effectivePreset = preset || ((dateFrom || dateTo) ? 'custom' : 'today');

        if (effectivePreset === 'today') {
            dateFrom = todayYmd;
            dateTo = todayYmd;
        } else if (effectivePreset === 'yesterday') {
            const yest = formatVnDateYmd(new Date(now.getTime() - 24 * 3600 * 1000));
            dateFrom = yest;
            dateTo = yest;
        } else if (effectivePreset === '7d') {
            dateFrom = formatVnDateYmd(new Date(now.getTime() - 6 * 24 * 3600 * 1000));
            dateTo = todayYmd;
        } else if (effectivePreset === 'this_month') {
            dateFrom = todayYmd.slice(0, 8) + '01';
            dateTo = todayYmd;
        } else if (effectivePreset === 'all') {
            dateFrom = '';
            dateTo = '';
        }

        const params = [branchWh.id];
        const whereParts = ['o.warehouse_id = $1'];

        if (!scope.isAdmin && scope.userId && ['SALE', 'SALES'].includes(scope.role)) {
            params.push(scope.userId);
            whereParts.push(`(o.created_by_user_id = $${params.length} OR o.warehouse_id = $1)`);
        }

        if (dateFrom) {
            params.push(`${dateFrom} 00:00:00`);
            whereParts.push(`o.created_at >= $${params.length}::timestamp`);
        }
        if (dateTo) {
            params.push(`${dateTo} 23:59:59.999`);
            whereParts.push(`o.created_at <= $${params.length}::timestamp`);
        }
        if (timeFrom) {
            params.push(`${timeFrom}:00`);
            whereParts.push(`o.created_at::time >= $${params.length}::time`);
        }
        if (timeTo) {
            params.push(`${timeTo}:59.999`);
            whereParts.push(`o.created_at::time <= $${params.length}::time`);
        }

        if (statusFilter && statusFilter !== 'ALL') {
            params.push(statusFilter);
            whereParts.push(`UPPER(COALESCE(o.status, 'PENDING')) = $${params.length}`);
        }

        if (q) {
            const search = buildSqlUnaccentSearch(['o.order_code', 'o.customer_name', 'o.customer_phone', 'o.notes'], q, params.length + 1);
            if (search.clause && search.clause !== '1=1') {
                whereParts.push(search.clause);
                params.push(...search.params);
            }
        }

        const whereSql = 'WHERE ' + whereParts.join(' AND ');

        // Truy vấn tổng hợp (chốt ca/ngày) + tổng số bản ghi + trang hiện tại
        const [sumRes, ordRes] = await Promise.all([
            pool.query(`
                SELECT COUNT(*)::int AS total_count,
                       COUNT(*) FILTER (WHERE UPPER(COALESCE(o.status, 'PENDING')) NOT IN ('CANCELLED', 'RETURNED'))::int AS active_orders,
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(o.status, 'PENDING')) NOT IN ('CANCELLED', 'RETURNED') THEN COALESCE(o.total_amount, 0) ELSE 0 END), 0) AS total_revenue,
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(o.status, 'PENDING')) NOT IN ('CANCELLED', 'RETURNED') THEN LEAST(COALESCE(o.total_amount, 0), COALESCE(o.paid_amount, 0)) ELSE 0 END), 0) AS total_paid
                FROM orders o
                ${whereSql}
            `, params),
            pool.query(`
                SELECT o.id, o.order_code, o.customer_id, o.customer_name, o.customer_phone, o.customer_address,
                       o.delivery_company, o.carrier_address, o.driver_name, o.recipient_name, o.recipient_phone, o.shipping_note,
                       o.subtotal_amount, o.discount_amount, o.points_discount,
                       o.shipping_fee, o.station_fee, o.packaging_fee, o.handling_fee, o.other_fee, o.other_fee_note,
                       o.fee_payer, o.total_amount, o.paid_amount,
                       o.payment_method, o.status, o.notes, o.warehouse_id, o.warehouse_name, o.created_at
                FROM orders o
                ${whereSql}
                ORDER BY o.created_at DESC, o.id DESC
                LIMIT $${params.length + 1} OFFSET $${params.length + 2}
            `, [...params, limit, offset])
        ]);

        const sumRow = sumRes.rows[0] || {};
        const totalCount = parseInt(sumRow.total_count, 10) || 0;
        const totalRevenue = Math.round(parseSafeNum(sumRow.total_revenue));
        const totalPaid = Math.round(parseSafeNum(sumRow.total_paid));
        const totalDebt = Math.max(0, totalRevenue - totalPaid);
        const totalPages = Math.max(1, Math.ceil(totalCount / limit));

        const orderIds = ordRes.rows.map(r => r.id);
        const itemsByOrder = new Map();
        if (orderIds.length > 0) {
            const itRes = await pool.query(`
                SELECT oi.id, oi.order_id, oi.product_id, oi.sku, oi.product_name,
                       COALESCE(p.unit, 'Cái') AS unit,
                       oi.quantity, oi.price, oi.total, oi.note,
                       COALESCE(oi.serial_number, '') AS serial_number,
                       COALESCE(oi.warranty_type, 'STANDARD') AS warranty_type
                FROM order_items oi
                LEFT JOIN products p ON oi.product_id = p.id
                WHERE oi.order_id = ANY($1::int[])
                ORDER BY oi.id ASC
            `, [orderIds]);
            for (const it of itRes.rows) {
                if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
                itemsByOrder.get(it.order_id).push({
                    id: it.id,
                    product_id: it.product_id,
                    sku: it.sku || '',
                    product_name: it.product_name || '',
                    unit: it.unit || 'Cái',
                    quantity: parseSafeNum(it.quantity),
                    price: parseSafeNum(it.price),
                    total: parseSafeNum(it.total),
                    note: it.note || '',
                    serial_number: it.serial_number || '',
                    warranty_type: it.warranty_type || 'STANDARD'
                });
            }
        }

        const orders = ordRes.rows.map(o => buildPublicOrderDto(o, itemsByOrder.get(o.id) || [], branchWh));

        res.json({
            success: true,
            warehouse: branchWh,
            filter: {
                preset: effectivePreset,
                date_from: dateFrom,
                date_to: dateTo,
                time_from: timeFrom,
                time_to: timeTo,
                status: statusFilter,
                q
            },
            summary: {
                total_orders: totalCount,
                active_orders: parseInt(sumRow.active_orders, 10) || 0,
                total_revenue: totalRevenue,
                total_paid: totalPaid,
                total_debt: totalDebt
            },
            pagination: {
                page,
                limit,
                total_count: totalCount,
                total_pages: totalPages
            },
            data: orders
        });
    } catch (err) {
        console.error('[branch-pos/recent-orders] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
