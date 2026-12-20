const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const pool = require('../config/database');
const pricing = require('../services/pricing.service');
const priceAudit = require('../services/price-audit.service');
const customerDebt = require('../services/customerDebt.service');
const trashBin = require('../services/trashBin.service');

const dbFile = path.join(__dirname, '../data/quotations.json');

/**
 * Bảng quotations vốn chỉ lưu tên khách dạng chữ, không có customer_id,
 * nên báo giá không truy ngược được hồ sơ CRM và khi chuyển thành đơn hàng
 * thì mất luôn mã khách. Cột customer_id là phần mở rộng, chỉ dùng khi CSDL
 * đã được thêm cột (xem database/migrations/). Không có cột thì hệ thống
 * vẫn chạy y như cũ.
 */
let _hasCustomerIdCol = null;
async function quotationsHasCustomerId() {
    if (_hasCustomerIdCol !== null) return _hasCustomerIdCol;
    try {
        const r = await pool.query(`
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'quotations' AND column_name = 'customer_id' LIMIT 1
        `);
        _hasCustomerIdCol = r.rows.length > 0;
    } catch (e) {
        _hasCustomerIdCol = false;
    }
    return _hasCustomerIdCol;
}

/** Tìm hồ sơ khách trong CRM theo id, số điện thoại hoặc tên chính xác */
async function findCrmCustomer({ customer_id, phone, customer_name }) {
    try {
        if (customer_id) {
            const r = await pool.query('SELECT * FROM customers WHERE id = $1 LIMIT 1', [parseInt(customer_id, 10)]);
            if (r.rows.length) return r.rows[0];
        }
        const digits = String(phone || '').replace(/[^0-9]/g, '');
        if (digits.length >= 9) {
            const r = await pool.query(
                "SELECT * FROM customers WHERE regexp_replace(COALESCE(phone,''), '[^0-9]', '', 'g') = $1 LIMIT 1",
                [digits]
            );
            if (r.rows.length) return r.rows[0];
        }
        const nm = String(customer_name || '').trim();
        if (nm.length >= 3) {
            const r = await pool.query(
                "SELECT * FROM customers WHERE LOWER(COALESCE(full_name, name, '')) = LOWER($1) LIMIT 1",
                [nm]
            );
            if (r.rows.length) return r.rows[0];
        }
    } catch (e) {
        console.warn('findCrmCustomer:', e.message);
    }
    return null;
}

/** Nạp sản phẩm theo id để đối chiếu giá chính sách */
async function loadProductMap(items) {
    const ids = [...new Set((items || [])
        .map(it => it.product_id != null ? it.product_id : it.id)
        .filter(v => v !== null && v !== undefined && String(v).trim() !== '' && !isNaN(parseInt(v, 10)))
        .map(v => parseInt(v, 10)))];
    if (ids.length === 0) return {};
    try {
        const r = await (pool.hq || pool).query(
            `SELECT id, sku, product_name, retail_price, price_2, price_3, price_4, price_5, price_6,
                    wholesale_price, import_price
             FROM products WHERE id = ANY($1::int[])`, [ids]);
        const map = {};
        r.rows.forEach(row => { map[row.id] = row; });
        return map;
    } catch (e) {
        console.warn('loadProductMap:', e.message);
        return {};
    }
}

// Đảm bảo cấu trúc cột & index bảng quotations luôn đầy đủ cho từng CSDL chi nhánh/công ty
const _ensuredQuotationSchemas = new Set();
function getActiveCompanyKey(req) {
    const raw = (req && (req.companyCode || (req.company && req.company.code) || (req.headers && req.headers['x-company-code']))) || 'HQ';
    return String(raw).toUpperCase().trim() || 'HQ';
}
async function ensureQuotationsSchema(req) {
    if (!pool || typeof pool.query !== 'function') return;
    const key = getActiveCompanyKey(req);
    if (_ensuredQuotationSchemas.has(key)) return;
    try {
        await pool.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS uq_quotations_quotation_code ON quotations (quotation_code);
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS quote_sign_token VARCHAR(255);
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS shop_info JSONB;
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS labor_items JSONB;
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS items JSONB;
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS tenant_id INT;
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS include_labor BOOLEAN DEFAULT TRUE;
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS customer_signature TEXT;
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS customer_signed_name VARCHAR(255);
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS customer_signed_at TIMESTAMP;
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS sales_signature TEXT;
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS sales_signed_name VARCHAR(255);
            ALTER TABLE quotations ADD COLUMN IF NOT EXISTS sales_signed_at TIMESTAMP;
        `);
        _ensuredQuotationSchemas.add(key);
    } catch (e) {
        console.warn(`Init quotations table schema warning [${key}]:`, e.message);
    }
}
ensureQuotationsSchema(null);

function readDB() {
    try {
        if (!fs.existsSync(dbFile)) return [];
        const content = fs.readFileSync(dbFile, 'utf8');
        return JSON.parse(content);
    } catch (error) {
        return [];
    }
}

function findQuotationIndex(data, rawId) {
    if (!rawId) return -1;
    const strId = String(rawId).trim();
    const numId = parseInt(strId, 10);
    return data.findIndex(x => (
        (!isNaN(numId) && (x.quotation_id === numId || x.id === numId || parseInt(x.quotation_id) === numId || parseInt(x.id) === numId)) ||
        (x.quotation_code && x.quotation_code.toLowerCase() === strId.toLowerCase()) ||
        (x.code && x.code.toLowerCase() === strId.toLowerCase())
    ));
}

function writeDB(data) {
    try {
        fs.writeFileSync(dbFile, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
        console.warn('Lỗi ghi file quotations.json:', e.message);
    }
}

function enrichQuotation(q) {
    if (!q) return null;
    const items = q.items || [];
    let calculatedCost = 0;
    
    (Array.isArray(items) ? items : []).forEach(it => {
        const qty = parseFloat(it.quantity || it.qty || 1) || 0;
        const price = parseFloat(it.price || it.unit_price || 0) || 0;
        const wsPrice = parseFloat(it.wholesale_price || (price * 0.85)) || 0;
        calculatedCost += wsPrice * qty;
    });

    const totalAmount = parseFloat(q.total_amount || q.total_value || 0) || 0;
    const totalCost = q.total_cost !== undefined && q.total_cost !== null ? parseFloat(q.total_cost) : Math.round(calculatedCost);
    const profitMargin = totalAmount > 0 ? parseFloat((((totalAmount - totalCost) / totalAmount) * 100).toFixed(1)) : 0;
    // Cờ cần duyệt: bản đọc dự phòng từ file JSON không có giá vốn từng dòng,
    // nên giữ nguyên giá trị đã lưu thay vì tính lại theo mốc 15% đã bỏ.
    const isBelowFloor = q.is_below_floor === true;

    const brand = (q.brand_name || '').toUpperCase();
    let sysType = q.system_type;
    if (!sysType) {
        if (brand.includes('HYBRID') || (q.quotation_code || '').startsWith('HYB')) sysType = 'HYBRID';
        else if (brand.includes('PUMP') || brand.includes('BƠM') || (q.quotation_code || '').startsWith('PUMP') || (q.quotation_code || '').startsWith('PMP')) sysType = 'PUMP';
        else if (brand.includes('ONGRID') || brand.includes('BÁM TẢI') || (q.quotation_code || '').startsWith('ONG')) sysType = 'ONGRID';
        else sysType = 'OFFGRID';
    }

    return {
        ...q,
        quotation_id: q.quotation_id || q.id,
        id: q.id || q.quotation_id,
        system_type: sysType,
        total_amount: totalAmount,
        total_cost: totalCost,
        profit_margin: profitMargin,
        is_below_floor: isBelowFloor,
        project_name: q.project_name || `Dự án Điện Mặt Trời ${sysType} ${q.system_kwp || ''}kWp`,
        customer_name: q.customer_name || 'Khách Hàng',
        phone: q.phone || q.customer_phone || '',
        sale_name: q.sale_name || q.created_by || 'Nhân viên kinh doanh',
        status: q.status || (isBelowFloor ? 'PENDING_APPROVAL' : 'QUOTING')
    };
}

const BOQ_PROFIT_ADMIN_ROLES = new Set(['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR']);

function isBoqProfitAdmin(req) {
    const u = req && req.user;
    if (!u) return false;
    const role = String(u.role || '').toUpperCase().trim();
    const hqRole = String(u.hq_role || '').toUpperCase().trim();
    return BOQ_PROFIT_ADMIN_ROLES.has(role) || (Boolean(u.is_holding_admin) && BOQ_PROFIT_ADMIN_ROLES.has(hqRole));
}

function isBranchNonHqUser(req) {
    const u = req && req.user;
    if (!u || u.is_holding_admin) return false;
    const activeCode = String(u.active_company_code || (req.company && req.company.code) || 'HQ').toUpperCase().trim();
    return Boolean(activeCode && activeCode !== 'HQ');
}

function isActiveBranchContext(req) {
    if (req && req.company && !req.company.is_hq) return true;
    const u = req && req.user;
    const activeCode = String((u && u.active_company_code) || (req && req.company && req.company.code) || 'HQ').toUpperCase().trim();
    return Boolean(activeCode && activeCode !== 'HQ');
}

function resolveEffectiveUnitCost(prod, req) {
    if (!prod) return 0;
    if (isActiveBranchContext(req)) {
        const rawTier = Number(req && req.company && req.company.cost_price_tier);
        const tier = (rawTier >= 2 && rawTier <= 6) ? rawTier : 6;
        return Math.max(0, Math.round(parseFloat(prod[`price_${tier}`]) || 0));
    }
    return parseFloat(prod.import_price || prod.wholesale_price || 0) || 0;
}

function stripBoqLineCost(line) {
    if (!line || typeof line !== 'object') return line;
    const copy = { ...line };
    delete copy.wholesale_price;
    delete copy.wholesale;
    delete copy.cost_price;
    delete copy.import_price;
    delete copy.profit;
    delete copy.profit_margin;
    if (copy.price_policy && typeof copy.price_policy === 'object') {
        const pp = { ...copy.price_policy };
        delete pp.below_import_price;
        copy.price_policy = pp;
    }
    return copy;
}

function sanitizeQuotationForRole(q, req) {
    if (!q || typeof q !== 'object') return q;
    const canSee = isBoqProfitAdmin(req);
    if (canSee) {
        if (!isBranchNonHqUser(req)) return { ...q, can_view_profit: true };
        const copy = { ...q, can_view_profit: true };
        if (Array.isArray(copy.items)) {
            copy.items = copy.items.map(line => {
                if (!line || typeof line !== 'object') return line;
                const c = { ...line };
                delete c.import_price;
                return c;
            });
        }
        if (Array.isArray(copy.labor_items)) {
            copy.labor_items = copy.labor_items.map(line => {
                if (!line || typeof line !== 'object') return line;
                const c = { ...line };
                delete c.import_price;
                return c;
            });
        }
        return copy;
    }
    const copy = { ...q, can_view_profit: false };
    delete copy.total_cost;
    delete copy.profit_margin;
    delete copy.gross_profit;
    delete copy.expected_profit;
    if (Array.isArray(copy.items)) copy.items = copy.items.map(stripBoqLineCost);
    if (Array.isArray(copy.labor_items)) copy.labor_items = copy.labor_items.map(stripBoqLineCost);
    return copy;
}

function rowToQuotation(row) {
    if (!row) return null;
    let items = row.items;
    if (typeof items === 'string') {
        try { items = JSON.parse(items); } catch(e) { items = []; }
    }
    let laborItems = row.labor_items;
    if (typeof laborItems === 'string') {
        try { laborItems = JSON.parse(laborItems); } catch(e) { laborItems = []; }
    }
    let shopInfo = row.shop_info;
    if (typeof shopInfo === 'string') {
        try { shopInfo = JSON.parse(shopInfo); } catch(e) { shopInfo = null; }
    }
    return enrichQuotation({
        ...row,
        quotation_id: row.id,
        items: items || [],
        labor_items: laborItems || [],
        shop_info: shopInfo || row.shop_info || null
    });
}

/**
 * [GET] /api/quotations/tier-prices
 * Trả về giá đúng hạng của khách cho một danh sách sản phẩm.
 * Dành cho module BOQ và các màn hình khác lấy giá từ MỘT nguồn duy nhất
 * thay vì tự chép lại quy tắc ở trình duyệt.
 *   ?customer_id=123&product_ids=1,2,3
 */
router.get('/tier-prices', async (req, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({ success: false, error: 'Yêu cầu đăng nhập.' });
        }
        const customerId = parseInt(req.query.customer_id, 10) || null;
        const ids = String(req.query.product_ids || '')
            .split(',').map(v => parseInt(v, 10)).filter(Number.isFinite);

        let customer = null;
        if (customerId) {
            const r = await pool.query('SELECT * FROM customers WHERE id = $1 LIMIT 1', [customerId]);
            customer = r.rows[0] || null;
        }
        const tierInfo = pricing.resolveCustomerTier(customer);

        let prices = [];
        if (ids.length > 0) {
            const pr = await (pool.hq || pool).query(
                `SELECT id, sku, product_name, unit, retail_price, price_2, price_3, price_4,
                        price_5, price_6, wholesale_price, import_price
                 FROM products WHERE id = ANY($1::int[])`, [ids]);
            const canSeeCost = isBoqProfitAdmin(req);
            prices = pr.rows.map(row => {
                const entry = {
                    product_id: row.id,
                    sku: row.sku,
                    product_name: row.product_name,
                    unit: row.unit || 'Bộ',
                    price: pricing.priceForTier(row, tierInfo.tier),
                    price_field: pricing.priceFieldForTier(row, tierInfo.tier),
                    retail_price: pricing.num(row.retail_price),
                    missing_price: pricing.priceForTier(row, tierInfo.tier) <= 0
                };
                if (canSeeCost) entry.wholesale_price = resolveEffectiveUnitCost(row, req);
                return entry;
            });
        }

        return res.json({
            success: true,
            customer_found: !!customer,
            tier: tierInfo.tier,
            tier_name: tierInfo.name,
            tier_assumed: tierInfo.assumed,
            tier_source: tierInfo.source,
            prices
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// [GET] Lấy danh sách Báo giá (Cô lập tuyệt đối theo từng công ty/chi nhánh đang chọn; lợi nhuận chỉ trả về cho Admin)
router.get('/', async (req, res) => {
    try {
        const canSeeProfit = isBoqProfitAdmin(req);
        if (pool && typeof pool.query === 'function') {
            await ensureQuotationsSchema(req);
            const dbRes = await pool.query("SELECT * FROM quotations ORDER BY id DESC");
            const data = dbRes.rows.map(rowToQuotation);
            return res.json({
                success: true,
                company_code: getActiveCompanyKey(req),
                can_view_profit: canSeeProfit,
                data: data.map(q => sanitizeQuotationForRole(q, req))
            });
        }
        const rawData = readDB();
        const data = rawData.map(enrichQuotation);
        res.json({ success: true, can_view_profit: canSeeProfit, data: data.map(q => sanitizeQuotationForRole(q, req)) });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// [POST] Tạo Báo giá mới
router.post('/', async (req, res) => {
    try {
        const payload = req.body || {};
        
        // 1. Khử khuẩn & ép kiểu an toàn toàn bộ giá trị số (chống NaN gây lỗi Postgres numeric)
        const totalAmount = Number(payload.total_amount) || 0;
        const monthlyBill = Number(payload.monthly_bill) || 0;
        const systemKwp = Number(payload.system_kwp) || 0;
        const paybackYears = Number(payload.payback_years) || 3.5;
        const npvAmount = Number(payload.npv_amount) || 0;
        const roePercent = Number(payload.roe_percent) || 0;
        const customerName = (payload.customer_name || 'Khách Hàng').trim();
        const phone = (payload.phone || '').trim();
        const brandName = (payload.brand_name || 'SUNGO SOLAR').trim();
        const projectName = (payload.project_name || `Dự Án Điện Mặt Trời ${systemKwp}kWp - ${customerName}`).trim();
        const systemType = (payload.system_type || 'HYBRID').toUpperCase();
        const storeId = parseInt(payload.store_id) || 1;
        const items = Array.isArray(payload.items) ? payload.items : [];
        const laborItems = Array.isArray(payload.labor_items) ? payload.labor_items : [];
        const shopInfo = (payload.shop_info && typeof payload.shop_info === 'object') ? payload.shop_info : {};
        const includeLabor = payload.include_labor !== false;

        // ---------------------------------------------------------------
        // KIỂM TRA LẠI GIÁ THEO CHÍNH SÁCH HẠNG KHÁCH (server-side)
        // Không chặn nghiệp vụ sửa giá đang tồn tại, chỉ phát hiện và ghi nhận
        // để người duyệt nhìn thấy. Giá vốn và biên lợi nhuận dùng chung một
        // công thức với BOQ và trợ lý AI qua services/pricing.service.js.
        // ---------------------------------------------------------------
        const crmCustomer = await findCrmCustomer({
            customer_id: payload.customer_id,
            phone,
            customer_name: customerName
        });
        const tierInfo = pricing.resolveCustomerTier(crmCustomer);
        const productMap = await loadProductMap(items);
        const priceFindings = pricing.auditCartPricing(items, productMap, tierInfo.tier);

        // Gắn dấu vết chính sách giá & bù giá vốn từ DB (khi Sale không có trường giá vốn gửi lên hoặc đang ở chi nhánh dùng giá cấp chi nhánh)
        const branchNonHq = isActiveBranchContext(req);
        items.forEach(it => {
            const pid = it.product_id != null ? it.product_id : it.id;
            const prod = productMap[pid] || productMap[String(pid)];
            if (!prod) return;
            const dbCost = resolveEffectiveUnitCost(prod, req);
            if ((branchNonHq || !parseFloat(it.wholesale_price) || !isBoqProfitAdmin(req)) && dbCost > 0) {
                it.wholesale_price = dbCost;
            }
            if (branchNonHq) {
                if (dbCost > 0) it.import_price = dbCost;
                else delete it.import_price;
            } else if ((!parseFloat(it.import_price) || !isBoqProfitAdmin(req)) && parseFloat(prod.import_price || 0) > 0) {
                it.import_price = parseFloat(prod.import_price);
            }
            const chk = pricing.checkPriceAgainstPolicy(prod, tierInfo.tier, it.price != null ? it.price : it.unit_price);
            it.price_policy = {
                tier: tierInfo.tier,
                tier_name: tierInfo.name,
                price_field: chk.price_field,
                expected_price: chk.expected_price,
                is_override: chk.is_override,
                difference: chk.difference,
                below_import_price: chk.below_import_price,
                overridden_by: chk.is_override ? (payload.created_by || 'Không rõ') : null,
                checked_at: new Date().toISOString()
            };
        });

        if (priceFindings.length > 0) {
            console.warn(`[BÁO GIÁ] ${priceFindings.length} dòng lệch chính sách giá (hạng ${tierInfo.tier} - ${tierInfo.name}), người lập: ${payload.created_by || 'không rõ'}`);
        }

        const totals = pricing.computeQuotationTotals(items, laborItems, includeLabor);
        let totalCost = totals.total_cost;
        // Công thức biên lợi nhuận GIỮ NGUYÊN, vẫn tính trên tổng tiền do giao
        // diện gửi lên (BOQ có thể đã trừ chiết khấu hoặc cộng VAT).
        const profitMargin = totalAmount > 0
            ? parseFloat((((totalAmount - totalCost) / totalAmount) * 100).toFixed(1))
            : 0;

        // QUY TẮC DUYỆT MỚI: bỏ điều kiện biên dưới 15%.
        // Chỉ bắt buộc duyệt khi có dòng bán THẤP HƠN GIÁ VỐN.
        const approvalItems = items.map(it => {
            const pid = it.product_id != null ? it.product_id : it.id;
            const prod = productMap[pid] || productMap[String(pid)];
            return {
                ...it,
                product_id: pid,
                product_name: it.product_name || (prod && prod.product_name) || '',
                sku: it.sku || (prod && prod.sku) || '',
                import_price: it.import_price != null ? it.import_price : (prod ? prod.import_price : 0)
            };
        });
        const approval = pricing.evaluateApproval(approvalItems);
        const isBelowFloor = approval.requires_approval;   // cột cũ nay mang nghĩa "cần duyệt"

        // Cảnh báo khi tổng tiền gửi lên lệch nhiều so với tổng các dòng hàng
        const lineSum = totals.total_amount;
        const amountGap = lineSum > 0 ? Math.abs(totalAmount - lineSum) / lineSum : 0;
        if (lineSum > 0 && amountGap > 0.02) {
            console.warn(`[BÁO GIÁ] Tổng tiền gửi lên ${totalAmount} lệch ${(amountGap * 100).toFixed(1)}% so với tổng dòng hàng ${lineSum}`);
        }

        let status = payload.status;
        if (!status) {
            status = approval.requires_approval ? 'PENDING_APPROVAL' : 'QUOTING';
        } else if (approval.requires_approval) {
            status = 'PENDING_APPROVAL';   // bán dưới giá vốn thì luôn phải duyệt
        }

        // Xác định tiền tố mã báo giá theo thương hiệu / loại hệ thống
        let prefix = 'HYB';
        const bUpper = (brandName + ' ' + systemType).toUpperCase();
        if (bUpper.includes('ONGRID') || bUpper.includes('ON-GRID') || bUpper.includes('BÁM TẢI')) prefix = 'ONG';
        else if (bUpper.includes('PUMP') || bUpper.includes('BƠM')) prefix = 'PMP';
        else if (bUpper.includes('OFF-GRID') || bUpper.includes('OFFGRID') || bUpper.includes('ĐỘC LẬP')) prefix = 'OFF';
        else prefix = 'HYB';

        // Xử lý mã báo giá:
        let quotationCode = payload.quotation_code ? String(payload.quotation_code).trim() : '';
        if (!quotationCode || quotationCode.endsWith('-000000') || quotationCode === '---') {
            quotationCode = `${prefix}-${Math.floor(100000 + Math.random() * 900000)}`;
        }

        // Đảm bảo không trùng mã đã có trong CSDL PostgreSQL
        if (pool && typeof pool.query === 'function') {
            await ensureQuotationsSchema(req);
            try {
                const dupCheck = await pool.query("SELECT id FROM quotations WHERE UPPER(quotation_code) = UPPER($1) LIMIT 1", [quotationCode]);
                if (dupCheck.rows.length > 0) {
                    quotationCode = `${prefix}-${Math.floor(100000 + Math.random() * 900000)}`;
                }
            } catch(e) {}
        }

        const signToken = payload.quote_sign_token || `QST-BOQ-${quotationCode}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

        let savedQuotation = null;

        // Lưu vào PostgreSQL DB
        if (pool && typeof pool.query === 'function') {
            try {
                const insertRes = await pool.query(`
                    INSERT INTO quotations (
                        quotation_code, store_id, brand_name, project_name, customer_name,
                        phone, sale_name, created_by, emp_id, system_type, monthly_bill,
                        system_kwp, total_amount, total_cost, profit_margin, is_below_floor,
                        payback_years, npv_amount, roe_percent, status, items, labor_items,
                        quote_sign_token, shop_info, include_labor, created_at, updated_at
                    ) VALUES (
                        $1, $2, $3, $4, $5,
                        $6, $7, $8, $9, $10, $11,
                        $12, $13, $14, $15, $16,
                        $17, $18, $19, $20, $21, $22,
                        $23, $24, $25, NOW(), NOW()
                    )
                    RETURNING *;
                `, [
                    quotationCode, storeId, brandName, projectName, customerName,
                    phone, payload.sale_name || payload.created_by || 'Nhân viên kinh doanh', payload.created_by || 'Nhân viên kinh doanh', payload.emp_id || 'EMP001', systemType,
                    monthlyBill, systemKwp, totalAmount, Math.round(totalCost), profitMargin, isBelowFloor,
                    paybackYears, npvAmount, roePercent, status,
                    JSON.stringify(items), JSON.stringify(laborItems),
                    signToken, JSON.stringify(shopInfo), includeLabor
                ]);

                if (insertRes.rows && insertRes.rows.length > 0) {
                    // Gắn mã khách CRM nếu CSDL đã có cột customer_id.
                    // Làm bằng UPDATE riêng để hệ thống vẫn chạy khi chưa thêm cột.
                    if (crmCustomer && crmCustomer.id && await quotationsHasCustomerId()) {
                        try {
                            const up = await pool.query(
                                'UPDATE quotations SET customer_id = $1 WHERE id = $2 RETURNING *',
                                [crmCustomer.id, insertRes.rows[0].id]
                            );
                            if (up.rows.length) insertRes.rows[0] = up.rows[0];
                        } catch (e) {
                            console.warn('Không gắn được customer_id cho báo giá:', e.message);
                        }
                    }
                    savedQuotation = rowToQuotation(insertRes.rows[0]);

                    // Nhật ký chỉnh sửa giá để Giám đốc kiểm tra
                    await priceAudit.logPriceOverrides({
                        doc_type: 'QUOTATION',
                        doc_code: quotationCode,
                        doc_id: insertRes.rows[0].id,
                        customer_id: crmCustomer ? crmCustomer.id : null,
                        tier: tierInfo.tier,
                        tier_name: tierInfo.name,
                        user_id: req.user ? req.user.id : null,
                        user_name: (req.user && (req.user.full_name || req.user.username)) || payload.created_by || 'Không rõ'
                    }, priceFindings, approval.below_cost_lines);
                }
            } catch (dbErr) {
                console.error("Lỗi insert DB quotations:", dbErr.message);
                return res.status(500).json({ success: false, error: "Lỗi lưu cơ sở dữ liệu: " + dbErr.message });
            }
        }

        // Fallback sang JSON chỉ khi không có kết nối DB (tránh trộn dữ liệu giữa các chi nhánh)
        if (!savedQuotation) {
            if (pool && typeof pool.query === 'function') {
                return res.status(500).json({ success: false, error: 'Không thể lưu báo giá vào CSDL chi nhánh' });
            }
            const data = readDB();
            const newId = data.length > 0 ? Math.max(...data.map(d => d.quotation_id || d.id || 0)) + 1 : 1;
            savedQuotation = enrichQuotation({
                id: newId,
                quotation_id: newId,
                quotation_code: quotationCode,
                quote_sign_token: signToken,
                ...payload,
                customer_name: customerName,
                project_name: projectName,
                brand_name: brandName,
                phone: phone,
                system_type: systemType,
                monthly_bill: monthlyBill,
                system_kwp: systemKwp,
                total_amount: totalAmount,
                total_cost: Math.round(totalCost),
                profit_margin: profitMargin,
                is_below_floor: isBelowFloor,
                payback_years: paybackYears,
                npv_amount: npvAmount,
                roe_percent: roePercent,
                status: status,
                items: items,
                labor_items: laborItems,
                shop_info: shopInfo,
                include_labor: includeLabor,
                created_at: new Date().toISOString()
            });
            data.unshift(savedQuotation);
            writeDB(data);
        }
        
        console.log(`✅ Đã lưu thành công báo giá: ${savedQuotation.quotation_code} [${savedQuotation.status}] ID=${savedQuotation.id}`);

        // Phát thông báo thời gian thực khi có Báo Giá Mới
        try {
            const notificationService = require('../services/notification.service');
            const senderName = req.user ? (req.user.full_name || req.user.username) : (savedQuotation.sale_name || 'Nhân viên kinh doanh');
            const fmtAmount = new Intl.NumberFormat('vi-VN').format(savedQuotation.total_amount || 0);
            const notifTitle = `📑 Báo giá mới: ${savedQuotation.quotation_code}`;
            const notifBody = `${savedQuotation.customer_name || 'Khách hàng'} • ${savedQuotation.project_name || savedQuotation.system_type || 'Dự án'} • ${fmtAmount} đ`;
            const notifLink = savedQuotation.is_below_floor ? '#admin-approve' : '#boq-list';

            notificationService.createNotification({
                type: 'QUOTATION',
                title: notifTitle,
                body: notifBody,
                link: notifLink,
                sender_id: req.user ? req.user.id : null,
                sender_name: senderName,
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN'],
                data: {
                    quotation_id: savedQuotation.quotation_id || savedQuotation.id,
                    quotation_code: savedQuotation.quotation_code,
                    total_amount: savedQuotation.total_amount,
                    is_below_floor: savedQuotation.is_below_floor,
                    status: savedQuotation.status
                }
            }).catch(e => console.error('Notification error on quote:', e.message));
        } catch (notifErr) {
            console.warn('⚠️ Lỗi gửi thông báo báo giá:', notifErr.message);
        }

        const canSeeProfit = isBoqProfitAdmin(req);
        const pricingAudit = {
            customer_id: crmCustomer ? crmCustomer.id : null,
            customer_found: !!crmCustomer,
            tier: tierInfo.tier,
            tier_name: tierInfo.name,
            tier_assumed: tierInfo.assumed,
            tier_source: tierInfo.source,
            overrides: priceFindings,
            override_count: priceFindings.length,
            requires_approval: approval.requires_approval,
            approval_rule: approval.rule
        };
        if (canSeeProfit) {
            pricingAudit.below_cost_lines = approval.below_cost_lines;
            pricingAudit.total_loss = approval.total_loss;
            pricingAudit.profit_margin = profitMargin;
        }

        res.status(201).json({
            success: true,
            quotation: sanitizeQuotationForRole(savedQuotation, req),
            pricing_audit: pricingAudit
        });
        
    } catch (e) {
        console.error("❌ Lỗi khi lưu Báo Giá:", e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// [GET] Lấy chi tiết bóc tách vật tư & nhân công
router.get('/:id/details', async (req, res) => {
    try {
        let q = null;
        const idParam = req.params.id;
        const isNum = !isNaN(parseInt(idParam)) && /^\d+$/.test(idParam);

        if (pool && typeof pool.query === 'function') {
            await ensureQuotationsSchema(req);
            const dbRes = isNum
                ? await pool.query("SELECT * FROM quotations WHERE id = $1 LIMIT 1", [parseInt(idParam)])
                : await pool.query("SELECT * FROM quotations WHERE quote_sign_token = $1 OR UPPER(quotation_code) = UPPER($1) LIMIT 1", [idParam]);
            if (dbRes && dbRes.rows.length > 0) {
                q = rowToQuotation(dbRes.rows[0]);
            }
        } else {
            const data = readDB();
            const idx = findQuotationIndex(data, idParam);
            if (idx !== -1) q = enrichQuotation(data[idx]);
        }
        
        if (q) {
            const safeQ = sanitizeQuotationForRole(q, req);
            const allDetails = [
                ...(safeQ.items || []).map(i => ({ ...i, is_labor: false })),
                ...(safeQ.labor_items || []).map(l => ({ 
                    ...l, 
                    is_labor: true, 
                    product_name: l.name || l.item_name || 'Hạng mục thi công', 
                    quantity: parseFloat(l.qty || l.quantity || 1), 
                    price: parseFloat(l.price || l.unit_price || 0),
                    total: (parseFloat(l.qty || l.quantity || 1) || 0) * (parseFloat(l.price || l.unit_price || 0) || 0)
                }))
            ];
            res.json({ success: true, can_view_profit: isBoqProfitAdmin(req), data: allDetails, quotation: safeQ });
        } else {
            res.status(404).json({ success: false, error: 'Không tìm thấy chi tiết báo giá' });
        }
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// [GET] Lấy chi tiết Báo giá theo ID hoặc Mã Code
router.get('/:id', async (req, res) => {
    try {
        const idParam = req.params.id;
        const isNum = !isNaN(parseInt(idParam)) && /^\d+$/.test(idParam);

        if (pool && typeof pool.query === 'function') {
            await ensureQuotationsSchema(req);
            const dbRes = isNum
                ? await pool.query("SELECT * FROM quotations WHERE id = $1 LIMIT 1", [parseInt(idParam)])
                : await pool.query("SELECT * FROM quotations WHERE quote_sign_token = $1 OR UPPER(quotation_code) = UPPER($1) LIMIT 1", [idParam]);
            if (dbRes && dbRes.rows.length > 0) {
                const enriched = sanitizeQuotationForRole(rowToQuotation(dbRes.rows[0]), req);
                return res.json({ success: true, can_view_profit: isBoqProfitAdmin(req), quotation: enriched, items: enriched.items || [] });
            }
            return res.status(404).json({ success: false, error: 'Không tìm thấy báo giá trong chi nhánh hiện tại' });
        }

        const data = readDB();
        const idx = findQuotationIndex(data, idParam);
        const q = idx !== -1 ? data[idx] : null;
        
        if (q) {
            const enriched = sanitizeQuotationForRole(enrichQuotation(q), req);
            res.json({ success: true, can_view_profit: isBoqProfitAdmin(req), quotation: enriched, items: enriched.items || [] });
        } else {
            res.status(404).json({ success: false, error: 'Không tìm thấy báo giá' });
        }
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// [PUT] Cập nhật / Sửa Báo Giá Toàn Diện
router.put('/:id', async (req, res) => {
    try {
        const idParam = req.params.id;
        const payload = req.body || {};
        const isNum = !isNaN(parseInt(idParam)) && /^\d+$/.test(idParam);

        let existingRow = null;
        let data = [];
        let jsonIdx = -1;
        if (pool && typeof pool.query === 'function') {
            await ensureQuotationsSchema(req);
            const findRes = isNum
                ? await pool.query("SELECT * FROM quotations WHERE id = $1 LIMIT 1", [parseInt(idParam)])
                : await pool.query("SELECT * FROM quotations WHERE UPPER(quotation_code) = UPPER($1) OR quote_sign_token = $1 LIMIT 1", [idParam]);
            if (findRes.rows.length > 0) {
                existingRow = findRes.rows[0];
            }
            if (!existingRow) {
                return res.status(404).json({ success: false, error: 'Không tìm thấy báo giá để cập nhật trong chi nhánh hiện tại' });
            }
        } else {
            data = readDB();
            jsonIdx = findQuotationIndex(data, idParam);
            if (jsonIdx === -1) {
                return res.status(404).json({ success: false, error: 'Không tìm thấy báo giá để cập nhật' });
            }
        }

        const base = existingRow || data[jsonIdx] || {};

        // Lấy danh sách thiết bị & thi công
        const items = payload.items !== undefined ? payload.items : (base.items || []);
        const laborItems = payload.labor_items !== undefined ? payload.labor_items : (base.labor_items || []);
        const parsedItems = typeof items === 'string' ? JSON.parse(items) : (Array.isArray(items) ? items : []);
        const parsedLabor = typeof laborItems === 'string' ? JSON.parse(laborItems) : (Array.isArray(laborItems) ? laborItems : []);

        // Tính lại giá vốn chuẩn từ DB (kể cả khi nhân viên không có quyền xem giá vốn gửi bản chỉnh sửa)
        const putProductMap = await loadProductMap(parsedItems);
        const isCallerAdmin = isBoqProfitAdmin(req);
        const putBranchNonHq = isActiveBranchContext(req);
        let totalCost = 0;
        parsedItems.forEach(it => {
            const pid = it.product_id != null ? it.product_id : it.id;
            const prod = putProductMap[pid] || putProductMap[String(pid)];
            const dbCost = resolveEffectiveUnitCost(prod, req);
            const qty = parseFloat(it.quantity || it.qty || 1) || 0;
            const price = parseFloat(it.price || it.unit_price || 0) || 0;
            const wsPrice = (!putBranchNonHq && isCallerAdmin && parseFloat(it.wholesale_price) > 0)
                ? parseFloat(it.wholesale_price)
                : (dbCost > 0 ? dbCost : (parseFloat(it.wholesale_price) || (price * 0.85)));
            if (wsPrice > 0) it.wholesale_price = wsPrice;
            if (putBranchNonHq) {
                if (dbCost > 0) it.import_price = dbCost;
                else delete it.import_price;
            } else if (prod && parseFloat(prod.import_price || 0) > 0) {
                it.import_price = parseFloat(prod.import_price);
            }
            totalCost += wsPrice * qty;
        });

        // Giá trị số an toàn
        const totalAmount = payload.total_amount !== undefined ? (Number(payload.total_amount) || 0) : (Number(base.total_amount) || 0);
        const monthlyBill = payload.monthly_bill !== undefined ? (Number(payload.monthly_bill) || 0) : (Number(base.monthly_bill) || 0);
        const systemKwp = payload.system_kwp !== undefined ? (Number(payload.system_kwp) || 0) : (Number(base.system_kwp) || 0);
        const profitMargin = totalAmount > 0 ? parseFloat((((totalAmount - totalCost) / totalAmount) * 100).toFixed(1)) : 0;

        // QUY TẮC DUYỆT MỚI: bỏ mốc biên 15%, chỉ xét bán dưới giá vốn.
        const putApprovalLines = parsedItems.map(it => {
            const pid = it.product_id != null ? it.product_id : it.id;
            const prod = putProductMap[pid] || putProductMap[String(pid)];
            return {
                ...it,
                product_id: pid,
                import_price: it.import_price != null ? it.import_price : (prod ? prod.import_price : 0)
            };
        });
        const putApproval = pricing.evaluateApproval(putApprovalLines);
        const isBelowFloor = putApproval.requires_approval;

        let status = payload.status || base.status || 'QUOTING';
        if (payload.status_reset) {
            status = putApproval.requires_approval ? 'PENDING_APPROVAL' : 'QUOTING';
        } else if (putApproval.requires_approval && status !== 'APPROVED') {
            status = 'PENDING_APPROVAL';
        }

        let updatedQuotation = null;

        // Cập nhật vào PostgreSQL
        if (pool && typeof pool.query === 'function' && existingRow) {
            try {
                const updateRes = await pool.query(`
                    UPDATE quotations 
                    SET 
                        brand_name = COALESCE($1, brand_name),
                        project_name = COALESCE($2, project_name),
                        customer_name = COALESCE($3, customer_name),
                        phone = COALESCE($4, phone),
                        sale_name = COALESCE($5, sale_name),
                        created_by = COALESCE($6, created_by),
                        emp_id = COALESCE($7, emp_id),
                        system_type = COALESCE($8, system_type),
                        monthly_bill = $9,
                        system_kwp = $10,
                        total_amount = $11,
                        total_cost = $12,
                        profit_margin = $13,
                        is_below_floor = $14,
                        payback_years = COALESCE($15, payback_years),
                        npv_amount = COALESCE($16, npv_amount),
                        roe_percent = COALESCE($17, roe_percent),
                        status = $18,
                        items = $19,
                        labor_items = $20,
                        shop_info = COALESCE($21, shop_info),
                        include_labor = COALESCE($22, include_labor),
                        updated_at = NOW()
                    WHERE id = $23
                    RETURNING *;
                `, [
                    payload.brand_name || null,
                    payload.project_name || null,
                    payload.customer_name || null,
                    payload.phone || null,
                    payload.sale_name || null,
                    payload.created_by || null,
                    payload.emp_id || null,
                    payload.system_type || null,
                    monthlyBill,
                    systemKwp,
                    totalAmount,
                    Math.round(totalCost),
                    profitMargin,
                    isBelowFloor,
                    payload.payback_years ? Number(payload.payback_years) : null,
                    payload.npv_amount ? Number(payload.npv_amount) : null,
                    payload.roe_percent ? Number(payload.roe_percent) : null,
                    status,
                    JSON.stringify(parsedItems),
                    JSON.stringify(parsedLabor),
                    payload.shop_info ? JSON.stringify(payload.shop_info) : null,
                    payload.include_labor !== undefined ? payload.include_labor : null,
                    existingRow.id
                ]);

                if (updateRes.rows.length > 0) {
                    updatedQuotation = rowToQuotation(updateRes.rows[0]);
                }
            } catch(dbErr) {
                console.error("Lỗi update DB quotations:", dbErr.message);
                return res.status(500).json({ success: false, error: "Lỗi cập nhật CSDL: " + dbErr.message });
            }
        }

        // Cập nhật JSON cache chỉ khi chạy chế độ không có DB
        if (!pool || typeof pool.query !== 'function') {
            if (jsonIdx !== -1) {
                data[jsonIdx] = {
                    ...data[jsonIdx],
                    ...(updatedQuotation || payload),
                    total_amount: totalAmount,
                    total_cost: Math.round(totalCost),
                    profit_margin: profitMargin,
                    is_below_floor: isBelowFloor,
                    status: status,
                    updated_at: new Date().toISOString()
                };
                writeDB(data);
                if (!updatedQuotation) updatedQuotation = enrichQuotation(data[jsonIdx]);
            }
        }

        console.log(`✅ Đã cập nhật thành công báo giá: ${updatedQuotation.quotation_code} [${status}] ID=${updatedQuotation.id}`);
        res.json({ success: true, quotation: sanitizeQuotationForRole(updatedQuotation, req) });
    } catch(e) {
        console.error("❌ Lỗi PUT /api/quotations/:id:", e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// [PUT] Cập nhật Trạng Thái Báo Giá (Duyệt / Từ Chối / Đang Báo Giá / Khách Chốt)
router.put('/:id/status', async (req, res) => {
    try {
        const idParam = req.params.id;
        const { status, approved_by, reject_reason, notes } = req.body;
        if (!status) {
            return res.status(400).json({ success: false, error: 'Vui lòng cung cấp trạng thái cần cập nhật' });
        }

        const isNum = !isNaN(parseInt(idParam)) && /^\d+$/.test(idParam);
        let updatedQuote = null;

        if (pool && typeof pool.query === 'function') {
            try {
                let approvedAt = status === 'APPROVED' ? new Date() : null;
                let rejectedAt = status === 'REJECTED' ? new Date() : null;
                const updateRes = await pool.query(`
                    UPDATE quotations 
                    SET 
                        status = $1,
                        approved_by = COALESCE($2, approved_by),
                        approved_at = COALESCE($3, approved_at),
                        reject_reason = COALESCE($4, reject_reason),
                        rejected_by = COALESCE($5, rejected_by),
                        rejected_at = COALESCE($6, rejected_at),
                        admin_notes = COALESCE($7, admin_notes),
                        updated_at = NOW()
                    WHERE id = $8 OR UPPER(quotation_code) = UPPER($9)
                    RETURNING *;
                `, [
                    status,
                    approved_by || null, approvedAt,
                    reject_reason || null, approved_by || null, rejectedAt,
                    notes || null,
                    isNum ? parseInt(idParam) : -1,
                    idParam
                ]);
                if (updateRes.rows.length > 0) {
                    updatedQuote = rowToQuotation(updateRes.rows[0]);
                }
            } catch(dbErr) {
                console.error("Lỗi cập nhật status quotations DB:", dbErr.message);
            }
        }

        if (!pool || typeof pool.query !== 'function') {
            const data = readDB();
            const idx = findQuotationIndex(data, idParam);
            if (idx !== -1) {
                data[idx].status = status;
                if (status === 'APPROVED') {
                    data[idx].approved_by = approved_by || 'Admin';
                    data[idx].approved_at = new Date().toISOString();
                } else if (status === 'REJECTED') {
                    data[idx].reject_reason = reject_reason || 'Không đạt biên lợi nhuận yêu cầu';
                    data[idx].rejected_by = approved_by || 'Admin';
                    data[idx].rejected_at = new Date().toISOString();
                }
                if (notes) data[idx].admin_notes = notes;
                writeDB(data);
                if (!updatedQuote) updatedQuote = enrichQuotation(data[idx]);
            }
        }

        if (!updatedQuote) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy báo giá' });
        }

        console.log(`⚡ Đã cập nhật trạng thái Báo Giá ${updatedQuote.quotation_code} sang: ${status}`);
        res.json({ success: true, can_view_profit: isBoqProfitAdmin(req), quotation: sanitizeQuotationForRole(updatedQuote, req) });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// [POST] Chuyển đổi Báo Giá thành Đơn Hàng (Sale Order)
router.post('/:id/convert-to-order', async (req, res) => {
    try {
        const idParam = req.params.id;
        const isNum = !isNaN(parseInt(idParam)) && /^\d+$/.test(idParam);
        let q = null;

        let data = [];
        let idx = -1;
        if (pool && typeof pool.query === 'function') {
            await ensureQuotationsSchema(req);
            const qRes = isNum
                ? await pool.query("SELECT * FROM quotations WHERE id = $1 LIMIT 1", [parseInt(idParam)])
                : await pool.query("SELECT * FROM quotations WHERE UPPER(quotation_code) = UPPER($1) LIMIT 1", [idParam]);
            if (qRes.rows.length > 0) q = rowToQuotation(qRes.rows[0]);
        } else {
            data = readDB();
            idx = findQuotationIndex(data, idParam);
            if (idx !== -1) q = enrichQuotation(data[idx]);
        }

        if (!q) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy báo giá để chuyển đơn' });
        }

        let order_code = 'DH-' + (q.quotation_code || ('BOQ' + Math.floor(Date.now()/1000)));
        let orderId = null;

        // Lưu vào PostgreSQL nếu kết nối sẵn sàng
        if (pool && typeof pool.query === 'function') {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                // Tránh lỗi trùng order_code nếu báo giá từng được chuyển đơn trước đó
                const dupOrd = await client.query('SELECT id FROM orders WHERE order_code = $1 LIMIT 1', [order_code]);
                if (dupOrd.rows.length > 0) {
                    order_code = `${order_code}-${String(Date.now()).slice(-4)}`;
                }

                // Mang theo mã khách CRM sang đơn hàng.
                let convCustomerId = (await quotationsHasCustomerId()) ? (q.customer_id || null) : null;
                if (!convCustomerId) {
                    const found = await findCrmCustomer({ phone: q.phone, customer_name: q.customer_name });
                    convCustomerId = found ? found.id : null;
                }
                const qItemPids = [...new Set((q.items || []).map(it => parseInt(it.product_id, 10)).filter(Boolean))];
                const qProdCostMap = new Map();
                if (qItemPids.length > 0) {
                    const qProdRes = await (pool.hq || client).query(
                        `SELECT id,
                                COALESCE(NULLIF(import_price::text, '')::numeric, 0) AS import_price,
                                COALESCE(NULLIF(wholesale_price::text, '')::numeric, 0) AS wholesale_price,
                                price_2, price_3, price_4, price_5, price_6
                         FROM products WHERE id = ANY($1::int[])`,
                        [qItemPids]
                    );
                    qProdRes.rows.forEach(r => qProdCostMap.set(r.id, Math.max(0, Math.round(resolveEffectiveUnitCost(r, req)))));
                }

                let qTotalCogs = 0;
                const isBranchConvert = isActiveBranchContext(req);
                const preparedQItems = (q.items || []).map(it => {
                    const qty = parseFloat(it.quantity || it.qty || 1) || 0;
                    const price = parseFloat(it.price || it.unit_price || 0) || 0;
                    const itemTotal = qty * price;
                    const pId = it.product_id ? parseInt(it.product_id, 10) : null;
                    const dbCost = pId ? (qProdCostMap.get(pId) || 0) : 0;
                    const unitCost = isBranchConvert && dbCost > 0
                        ? dbCost
                        : Math.max(0, Math.round(parseFloat(it.import_price || it.cost_price) || dbCost));
                    qTotalCogs += qty * unitCost;
                    return { pId, sku: it.sku || '', name: it.product_name || 'Vật tư BOQ', qty, price, itemTotal, unitCost };
                });
                qTotalCogs = Math.round(qTotalCogs);
                const qTotalAmt = Math.round(parseFloat(q.total_amount) || 0);
                const qGrossProfit = Math.round(qTotalAmt - qTotalCogs);

                const orderRes = await client.query(
                    "INSERT INTO orders (order_code, customer_id, customer_name, customer_phone, subtotal_amount, total_amount, cost_of_goods, gross_profit, net_profit, status, created_at, notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING', NOW(), $10) RETURNING id",
                    [order_code, convCustomerId, q.customer_name, q.phone, qTotalAmt, qTotalAmt, qTotalCogs, qGrossProfit, qGrossProfit, `Tạo tự động từ Báo Giá BOQ: ${q.quotation_code}`]
                );
                orderId = orderRes.rows[0].id;

                for (const it of preparedQItems) {
                    await client.query(
                        "INSERT INTO order_items (order_id, product_id, sku, product_name, quantity, price, total, cost_price) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
                        [orderId, it.pId, it.sku, it.name, it.qty, it.price, it.itemTotal, it.unitCost]
                    );

                    if (it.pId) {
                        await (pool.hq || client).query("UPDATE products SET stock_qty = stock_qty - $1 WHERE id = $2 AND stock_qty >= $1", [it.qty, it.pId]);
                    }
                }

                // Cập nhật quotations trong PostgreSQL
                await client.query(`
                    UPDATE quotations 
                    SET status = 'WON', converted_order_code = $1, converted_order_id = $2, converted_at = NOW(), updated_at = NOW() 
                    WHERE id = $3 OR quotation_code = $4
                `, [order_code, orderId, q.id || 0, q.quotation_code]);

                await client.query('COMMIT');
            } catch (dbErr) {
                await client.query('ROLLBACK').catch(() => {});
                console.error("Lỗi insert DB Order:", dbErr);
                return res.status(500).json({
                    success: false,
                    error: 'Không thể tạo đơn hàng trong CSDL: ' + (dbErr.message || 'Lỗi không xác định')
                });
            } finally {
                client.release();
            }
        }

        // Cập nhật trạng thái báo giá sang WON (Khách chốt / Đã lên đơn)
        if (idx !== -1) {
            data[idx].status = 'WON';
            data[idx].converted_order_code = order_code;
            data[idx].converted_order_id = orderId;
            data[idx].converted_at = new Date().toISOString();
            writeDB(data);
        }

        res.json({
            success: true,
            message: `Đã chuyển đổi Báo Giá ${q.quotation_code} thành Đơn Hàng ${order_code} thành công!`,
            order_code: order_code,
            order_id: orderId,
            quotation: enrichQuotation({ ...q, status: 'WON', converted_order_code: order_code, converted_order_id: orderId })
        });

    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// [DELETE] Xóa Báo Giá & Tiêu Hủy Đồng Bộ Đơn Hàng, Sổ Quỹ, Hợp Đồng & Công Nợ Liên Quan
router.delete('/:id', async (req, res) => {
    try {
        const idParam = req.params.id;
        const isNum = !isNaN(parseInt(idParam)) && /^\d+$/.test(idParam);
        
        let q = null;
        let data = [];
        let idx = -1;
        if (pool && typeof pool.query === 'function') {
            await ensureQuotationsSchema(req);
            const qRes = isNum
                ? await pool.query("SELECT * FROM quotations WHERE id = $1 LIMIT 1", [parseInt(idParam)])
                : await pool.query("SELECT * FROM quotations WHERE UPPER(quotation_code) = UPPER($1) LIMIT 1", [idParam]);
            if (qRes.rows.length > 0) q = qRes.rows[0];
        } else {
            data = readDB();
            idx = findQuotationIndex(data, idParam);
            if (idx !== -1) q = data[idx];
        }

        if (!q) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy báo giá để xóa' });
        }

        const qCode = (q.quotation_code || q.code || '').trim();
        const qId = q.id || parseInt(idParam) || 0;
        const convOrderCode = (q.converted_order_code || '').trim();
        const qJson = idx !== -1 ? data[idx] : q;

        let snapOrders = [], snapOrderItems = [], snapContracts = [], snapContractPayments = [], snapCashTxs = [];
        if (pool && typeof pool.query === 'function') {
            try {
                const ordRes = await pool.query(
                    `SELECT * FROM orders
                     WHERE (order_code = $1 AND $1 != '')
                        OR (order_code = $2 AND $2 != '')
                        OR (order_code LIKE $3 AND $3 != '')
                        OR (notes LIKE $4 AND $4 != '')`,
                    [convOrderCode, 'DH-' + qCode, '%' + qCode + '%', '%' + qCode + '%']
                );
                snapOrders = ordRes.rows || [];
                for (const so of snapOrders) {
                    const oiRes = await pool.query('SELECT * FROM order_items WHERE order_id = $1', [so.id]);
                    snapOrderItems.push(...(oiRes.rows || []));
                }
            } catch (e) {}
            if (qCode) {
                try {
                    const cRes = await pool.query("SELECT * FROM contracts WHERE contract_code LIKE $1", ['%' + qCode + '%']);
                    snapContracts = cRes.rows || [];
                    for (const sc of snapContracts) {
                        const cpRes = await pool.query("SELECT * FROM contract_payments WHERE contract_id = $1", [sc.id]);
                        snapContractPayments.push(...(cpRes.rows || []));
                    }
                } catch (e) {}
                try {
                    const ctRes = await pool.query("SELECT * FROM cash_transactions WHERE notes LIKE $1 OR ref_code LIKE $1", ['%' + qCode + '%']);
                    snapCashTxs = ctRes.rows || [];
                } catch (e) {}
            }
        }

        // Chuyển Báo Giá Dự Án vào Thùng Rác (Lớp 1)
        await trashBin.moveToTrash(pool, {
            entity_type: 'QUOTATION',
            entity_label: 'Báo giá dự án',
            original_id: qId || qCode,
            item_code: qCode || ('BOQ-' + qId),
            item_title: `Báo giá ${qCode || ('#' + qId)} - ${q.customer_name || 'Khách hàng'}`,
            item_subtitle: `Hệ: ${q.system_type || 'Solar'} • Công suất: ${q.system_kwp || 0} kWp • Người lập: ${q.created_by || '---'}`,
            amount: parseFloat(q.total_amount || q.final_total || 0),
            source_module: 'boq-list',
            req,
            payload: {
                quotation_db: q,
                quotation_json: qJson,
                linked_orders: snapOrders,
                linked_order_items: snapOrderItems,
                linked_contracts: snapContracts,
                linked_contract_payments: snapContractPayments,
                linked_cash_transactions: snapCashTxs
            }
        });

        // Xử lý dọn dẹp liên kết trong PostgreSQL nếu có DB
        if (pool && typeof pool.query === 'function') {
            try {
                // 1. Tìm các đơn hàng liên quan đến Báo Giá này
                let linkedOrders = [];
                try {
                    const ordQuery = `
                        SELECT id, customer_id, order_code, status, total_amount, paid_amount 
                        FROM orders 
                        WHERE (order_code = $1 AND $1 != '') 
                           OR (order_code = $2 AND $2 != '') 
                           OR (order_code LIKE $3 AND $3 != '')
                           OR (notes LIKE $4 AND $4 != '')
                    `;
                    const ordRes = await pool.query(ordQuery, [
                        convOrderCode, 
                        'DH-' + qCode, 
                        '%' + qCode + '%', 
                        '%' + qCode + '%'
                    ]);
                    linkedOrders = ordRes.rows || [];
                } catch (ordFindErr) {
                    console.warn("Lỗi tìm đơn hàng liên quan báo giá:", ordFindErr.message);
                }

                // 2. Dọn dẹp từng đơn hàng liên quan
                const affectedCustIds = new Set();
                for (const ord of linkedOrders) {
                    if (ord.customer_id) affectedCustIds.add(ord.customer_id);

                    // Khôi phục tồn kho nếu đơn đã xuất hàng
                    if (['PACKED', 'SHIPPING_CMD', 'SHIPPED', 'COMPLETED'].includes(ord.status)) {
                        try {
                            const itemsRes = await pool.query('SELECT product_id, quantity FROM order_items WHERE order_id = $1', [ord.id]);
                            for (let item of itemsRes.rows) {
                                if (item.product_id) {
                                    await (pool.hq || pool).query('UPDATE products SET stock_qty = stock_qty + $1 WHERE id = $2', [item.quantity, item.product_id]);
                                }
                            }
                        } catch(stkErr) {}
                    }

                    // Dọn dẹp các chứng từ / bảng con của đơn
                    try { await pool.query('DELETE FROM cash_transactions WHERE order_id = $1 OR order_code = $2 OR notes LIKE $3', [ord.id, ord.order_code, '%' + ord.order_code + '%']); } catch(e) {}
                    try { await pool.query('DELETE FROM order_docs WHERE order_id = $1', [ord.id]); } catch(e) {}
                    try { await pool.query('DELETE FROM order_items WHERE order_id = $1', [ord.id]); } catch(e) {}
                    try { await pool.query('DELETE FROM return_items WHERE return_order_id IN (SELECT id FROM return_orders WHERE order_id = $1)', [ord.id]); } catch(e) {}
                    try { await pool.query('DELETE FROM return_orders WHERE order_id = $1', [ord.id]); } catch(e) {}
                    try { await pool.query('DELETE FROM orders WHERE id = $1', [ord.id]); } catch(e) {}
                }

                // 3. Dọn dẹp các phiếu thu / chi trong Sổ Quỹ (cash_transactions) liên quan trực tiếp đến mã BOQ
                if (qCode) {
                    try {
                        await pool.query("DELETE FROM cash_transactions WHERE notes LIKE $1 OR ref_code LIKE $1", ['%' + qCode + '%']);
                    } catch(e) {}
                }

                // 4. Dọn dẹp Hợp đồng & Thanh toán Hợp đồng (contracts & contract_payments) liên quan đến mã BOQ
                if (qCode) {
                    try {
                        const contractRes = await pool.query("SELECT id FROM contracts WHERE contract_code LIKE $1", ['%' + qCode + '%']);
                        for (let c of contractRes.rows) {
                            try { await pool.query("DELETE FROM contract_payments WHERE contract_id = $1", [c.id]); } catch(e) {}
                            try { await pool.query("DELETE FROM contracts WHERE id = $1", [c.id]); } catch(e) {}
                        }
                    } catch(e) {}
                }

                // 5. Dọn dẹp Bảo Hành / O&M nếu có liên quan
                if (qCode) {
                    try { await pool.query("DELETE FROM warranties WHERE notes LIKE $1", ['%' + qCode + '%']); } catch(e) {}
                    try { await pool.query("DELETE FROM om_schedules WHERE notes LIKE $1", ['%' + qCode + '%']); } catch(e) {}
                }

                // 6. Cập nhật lại Công Nợ & Doanh Số cho các Khách Hàng bị ảnh hưởng (chỉ tính đơn Đã Giao / Hoàn Thành)
                for (const custId of affectedCustIds) {
                    try {
                        await customerDebt.syncCustomerBalance(pool, custId);
                    } catch (custErr) {}
                }

                // 7. Xóa khỏi bảng PostgreSQL quotations
                await pool.query("DELETE FROM quotations WHERE id = $1 OR quotation_code = $2", [qId, qCode]);
            } catch (dbErr) {
                console.error("Lỗi dọn dẹp liên kết CSDL khi xóa báo giá:", dbErr);
            }
        }

        // Xóa Báo Giá khỏi danh sách
        if (idx !== -1) {
            data.splice(idx, 1);
            writeDB(data);
        }

        console.log(`🗑️ Đã chuyển Báo Giá ${qCode} vào Thùng Rác (Lớp 1) chờ Giám đốc duyệt!`);
        res.json({ 
            success: true,
            trashed: true,
            message: `🗑️ Đã chuyển Báo Giá ${qCode} vào Thùng Rác (Lớp 1)! Khi nào rảnh Giám đốc sẽ duyệt xóa vĩnh viễn hoặc khôi phục lại.` 
        });
    } catch (e) {
        console.error("Lỗi API DELETE /api/quotations:", e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router._boqProfitHelpers = {
    BOQ_PROFIT_ADMIN_ROLES,
    isBoqProfitAdmin,
    stripBoqLineCost,
    sanitizeQuotationForRole
};

module.exports = router;
