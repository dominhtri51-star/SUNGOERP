const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const pricing = require('../services/pricing.service');
const priceAudit = require('../services/price-audit.service');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const googleDriveService = require('../services/googleDrive.service');
const { recalculateAllOrders, recalculateOrderProfit } = require('../services/orderProfit.service');
const fifoInventory = require('../services/fifoInventory.service');
const { buildSqlUnaccentSearch } = require('../services/smartSearch.service');
const customerDebt = require('../services/customerDebt.service');
const trashBin = require('../services/trashBin.service');
const warehousePricing = require('../services/warehousePricing.service');
const intercompanyOrder = require('../services/intercompanyOrder.service');

// Tự động đảm bảo UNIQUE constraint trên warranties(serial_number) và PRIMARY KEY
(async () => {
    try {
        if (pool && typeof pool.query === 'function') {
            await pool.query(`
                DO $$
                BEGIN
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint c
                        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
                        WHERE c.conrelid = 'warranties'::regclass AND c.contype IN ('u', 'p') AND a.attname = 'serial_number'
                    ) THEN
                        ALTER TABLE warranties ADD CONSTRAINT warranties_serial_number_unique UNIQUE (serial_number);
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    NULL;
                END $$;

                DO $$
                BEGIN
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint c
                        WHERE c.conrelid = 'warranties'::regclass AND c.contype = 'p'
                    ) THEN
                        ALTER TABLE warranties ADD PRIMARY KEY (id);
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    NULL;
                END $$;

                -- Tuân thủ Nguyên Tắc Vàng: Thêm cột an toàn cho order_items không ảnh hưởng dữ liệu cũ
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS note TEXT;
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS sku TEXT;
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS product_name TEXT;
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS warehouse_id VARCHAR(50);
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS warehouse_name VARCHAR(100);
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS warranty_type VARCHAR(20) DEFAULT 'STANDARD';
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS warranty_months INT DEFAULT 24;
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cost_price NUMERIC(18,2) DEFAULT NULL;
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS source_type VARCHAR(30) DEFAULT 'WAREHOUSE';
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS supplier_id INT DEFAULT NULL;
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS supplier_name VARCHAR(255) DEFAULT '';
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS supplier_location VARCHAR(255) DEFAULT '';
                ALTER TABLE order_items ADD COLUMN IF NOT EXISTS vat_rate NUMERIC;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS quote_notes_snapshot TEXT;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS vat_policy_rate NUMERIC;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_locked BOOLEAN DEFAULT FALSE;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_id VARCHAR(50);
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_name VARCHAR(255);
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_dispatch_confirmed BOOLEAN DEFAULT FALSE;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_dispatched_by VARCHAR(150);
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_dispatched_at TIMESTAMPTZ;
                DO $$ BEGIN
                    ALTER TABLE orders ALTER COLUMN warehouse_name TYPE VARCHAR(255);
                EXCEPTION WHEN OTHERS THEN NULL;
                END $$;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by_user_id INT;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_signature TEXT;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_signed_name VARCHAR(255);
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_signed_at TIMESTAMP;
                ALTER TABLE warranties ADD COLUMN IF NOT EXISTS order_id INT;
                ALTER TABLE warranties ADD COLUMN IF NOT EXISTS order_code VARCHAR(100);
                CREATE TABLE IF NOT EXISTS branch_order_sequences (
                    branch_code VARCHAR(20) NOT NULL,
                    seq_date VARCHAR(10) NOT NULL,
                    last_seq INT NOT NULL DEFAULT 0,
                    PRIMARY KEY (branch_code, seq_date)
                );
                CREATE INDEX IF NOT EXISTS idx_order_items_wh_id ON order_items (warehouse_id);
                CREATE INDEX IF NOT EXISTS idx_orders_wh_id ON orders (warehouse_id);
                CREATE INDEX IF NOT EXISTS idx_orders_created_by_uid ON orders (created_by_user_id);
            `);
        }
    } catch (e) {
        console.warn('Warranties constraint check warning in orders:', e.message);
    }
})();

// =========================================================================
// MULTI-BRANCH & MULTI-WAREHOUSE RBAC + ATOMIC ORDER SEQUENCE HELPERS
// =========================================================================
const DEFAULT_WAREHOUSES_LIST = [
    { id: 'W_1787251173853', code: 'KBH', name: 'Kho Tổng Biên Hoà' },
    { id: 'W_1787299591212', code: 'KBD', name: 'Kho Bình Dương' }
];

async function loadWarehousesConfig(clientOrPool) {
    // Danh sách kho luôn thống nhất từ CSDL trung tâm HQ để bán chéo kho & áp bảng giá theo kho
    const hqDb = (pool && pool.hq) ? pool.hq : (clientOrPool || pool);
    const activeCtx = pool && typeof pool.getCompanyContext === 'function' ? pool.getCompanyContext() : null;
    let list = DEFAULT_WAREHOUSES_LIST.map(w => ({ ...w }));
    try {
        const res = await hqDb.query("SELECT setting_value FROM system_settings WHERE setting_key = 'warehouses' LIMIT 1");
        if (res.rows.length > 0 && res.rows[0].setting_value) {
            const raw = res.rows[0].setting_value;
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (Array.isArray(parsed) && parsed.length > 0) {
                list = parsed.filter(w => w && w.id).map(w => ({
                    id: String(w.id).trim(),
                    code: String(w.code || '').trim().toUpperCase(),
                    name: String(w.name || w.code || w.id).trim()
                }));
            }
        }
    } catch (e) {}

    const byId = new Map();
    for (const w of DEFAULT_WAREHOUSES_LIST) {
        byId.set(w.id, { ...w });
    }
    byId.set('W_1787299591212', { id: 'W_1787299591212', code: 'KBD', name: 'Kho Buôn Mê Thuột' });
    for (const w of list) {
        byId.set(w.id, w);
    }
    const shopDefWhId = activeCtx && activeCtx.company && activeCtx.company.default_warehouse_id
        ? String(activeCtx.company.default_warehouse_id).trim()
        : '';
    const defaultWh = (shopDefWhId && byId.get(shopDefWhId)) || list[0] || byId.get('W_1787251173853') || DEFAULT_WAREHOUSES_LIST[0];
    return { list, byId, defaultWh };
}

function resolveWarehouseInfo(whConfig, whId, fallbackName) {
    const cfg = whConfig || { byId: new Map(), defaultWh: DEFAULT_WAREHOUSES_LIST[0] };
    const cleanId = whId ? String(whId).trim() : '';
    if (cleanId && cfg.byId.has(cleanId)) {
        return cfg.byId.get(cleanId);
    }
    if (cleanId) {
        return {
            id: cleanId,
            code: cleanId.replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase() || 'WH',
            name: (fallbackName && String(fallbackName).trim()) ? String(fallbackName).trim() : cleanId
        };
    }
    return cfg.defaultWh;
}

/**
 * Sinh mã đơn hàng định danh theo Chi nhánh & chống trùng tuyệt đối toàn hệ thống bằng UPSERT nguyên tử PostgreSQL:
 * Định dạng: DH-<BRANCH_CODE>-<YYMMDD>-<SEQ4> (VD: DH-KGL-261031-0001)
 */
async function generateBranchOrderCode(client, branchCode) {
    const cleanBranch = String(branchCode || 'HQ').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'HQ';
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
        const dupCheck = await client.query('SELECT 1 FROM orders WHERE order_code = $1 LIMIT 1', [candidate]);
        if (dupCheck.rows.length === 0) {
            return candidate;
        }
    }
    return `${orderPrefix}-${cleanBranch}-${yymmdd}-${Date.now().toString().slice(-5)}`;
}

function getOrderAccessScope(req) {
    const u = req.user || {};
    const role = String(u.role || '').toUpperCase().trim();
    const isAdmin = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR'].includes(role);
    const isKeeperRole = ['NHAN_VIEN_KHO', 'THU_KHO', 'KHO', 'WAREHOUSE'].includes(role);
    const primaryWhId = u.primary_warehouse_id ? String(u.primary_warehouse_id).trim() : null;
    const rawAllowed = Array.isArray(u.allowed_warehouses)
        ? u.allowed_warehouses.map(x => String(x || '').trim()).filter(Boolean)
        : [];
    const allowedWhIds = rawAllowed.length > 0 ? rawAllowed : (primaryWhId ? [primaryWhId] : []);
    return {
        role,
        isAdmin,
        isKeeperRole,
        primaryWhId,
        allowedWhIds,
        isRestrictedKeeper: !isAdmin && isKeeperRole && allowedWhIds.length > 0,
        isBranchSale: !isAdmin && ['SALE', 'SALES'].includes(role) && Boolean(primaryWhId),
        isBranchSaleAdmin: !isAdmin && ['SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD'].includes(role) && Boolean(primaryWhId),
        userId: parseInt(u.id, 10) || -1,
        empCode: String(u.emp_id || '').trim()
    };
}

const COMPLETED_PAYMENT_ADJUST_ROLES = [
    'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR',
    'KE_TOAN', 'KE_TOAN_TRUONG', 'ACCOUNTANT'
];

const COMPLETED_FULL_EDIT_ROLES = [
    'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR'
];

function canAdjustCompletedPayment(req) {
    const role = String(req?.user?.role || '').toUpperCase().trim();
    return COMPLETED_PAYMENT_ADJUST_ROLES.includes(role);
}

function canEditCompletedOrder(req) {
    const role = String(req?.user?.role || '').toUpperCase().trim();
    return COMPLETED_FULL_EDIT_ROLES.includes(role);
}

function normalizeOrderPaymentMethod(rawMethod, fallback = 'TIỀN MẶT') {
    const s = String(rawMethod || '').toUpperCase().trim();
    if (!s) return fallback;
    if (s === 'TIEN_MAT' || s === 'TIỀN MẶT' || s === 'CASH') return 'TIỀN MẶT';
    if (s === 'CHUYEN_KHOAN' || s === 'CHUYỂN KHOẢN' || s === 'BANK' || s === 'QR') return 'CHUYỂN KHOẢN';
    if (s === 'CONG_NO' || s === 'CÔNG NỢ' || s === 'DEBT') return 'CÔNG NỢ';
    return String(rawMethod).trim();
}

// Helper: Tách chuỗi nhiều mã Serial (hỗ trợ khoảng trắng, dấu phẩy, xuống dòng, dấu gạch ngang nối nhiều serial)
function splitSerialNumbers(rawStr) {
    if (!rawStr) return [];
    const tokens = String(rawStr)
        .split(/[\s,;\n/|]+/)
        .map(s => s.trim())
        .filter(Boolean);
    const result = [];
    for (const token of tokens) {
        if (token.includes('-')) {
            const parts = token.split('-').map(p => p.trim()).filter(Boolean);
            if (parts.length > 1 && parts.every(p => p.length >= 6 && (p.match(/\d/g) || []).length >= 3)) {
                result.push(...parts);
                continue;
            }
        }
        result.push(token);
    }
    return [...new Set(result)];
}

// Helper: Xác định chính xác số tháng bảo hành từ tên sản phẩm (VD: BH 18T, BH 12T) hoặc cấu hình dòng hàng
function resolveWarrantyMonths(productName, itemWarrantyMonths, warType) {
    if (warType === 'NO_WARRANTY') return 0;
    const name = String(productName || '');
    const mMonth = name.match(/\b(?:BH|BẢO\s*HÀNH)\s*(\d+)\s*(?:T|THÁNG|THANG)\b/i);
    if (mMonth && mMonth[1]) {
        const parsed = parseInt(mMonth[1], 10);
        if (parsed > 0) return parsed;
    }
    const mYear = name.match(/\b(?:BH|BẢO\s*HÀNH)\s*(\d+)\s*(?:NĂM|NAM)\b/i);
    if (mYear && mYear[1]) {
        const parsed = parseInt(mYear[1], 10);
        if (parsed > 0) return parsed * 12;
    }
    const itemMonths = parseInt(itemWarrantyMonths, 10);
    if (itemMonths > 0) return itemMonths;
    const lower = name.toLowerCase();
    if (lower.includes('tấm pin') || lower.includes('solar panel') || lower.includes('mono')) return 120;
    if (lower.includes('pin lưu trữ') || lower.includes('lithium') || lower.includes('lifepo4')) return 60;
    if (lower.includes('bơm') || lower.includes('pump')) return 24;
    return 24;
}

const parseSafeNum = (val) => {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'number') return isNaN(val) ? 0 : val;
    let str = String(val).trim().replace(/[đĐ\s]/g, '');
    if (/^-?\d+$/.test(str)) return parseInt(str, 10) || 0;
    if (/^-?\d+\.\d+$/.test(str) && !/^-?\d{1,3}\.\d{3}$/.test(str)) {
        return parseFloat(str) || 0;
    }
    str = str.replace(/\./g, '').replace(/,/g, '.');
    return parseFloat(str) || 0;
};

/**
 * Đồng bộ công nợ & doanh số khách hàng chuẩn xác theo Sổ Nợ (Chỉ tính đơn ĐÃ GIAO / HOÀN THÀNH)
 */
async function syncCustomerBalance(clientOrPool, customerId) {
    return customerDebt.syncCustomerBalance(clientOrPool, customerId);
}

// Đồng bộ lại công nợ toàn bộ khách hàng theo quy tắc "Đã giao hàng mới tính nợ" khi khởi động
setTimeout(() => {
    customerDebt.syncAllCustomersBalance(pool).catch(err => {
        console.warn('Cảnh báo syncAllCustomersBalance khi khởi động:', err.message);
    });
}, 1500);

/**
 * So khớp ánh xạ công nợ FIFO ảo từ Sổ Nợ (debt_transactions) sang danh sách đơn hàng.
 * TUYỆT ĐỐI KHÔNG sửa cột orders.paid_amount trong DB (tránh nhân đôi phiếu đối chiếu công nợ),
 * chỉ tính toán và đính kèm:
 * - direct_paid_amount: tiền thanh toán trực tiếp gắn tại đơn (orders.paid_amount)
 * - fifo_offset_amount: tiền được khấu trừ tự động từ Sổ Nợ theo thứ tự đơn cũ -> đơn mới (FIFO)
 * - effective_paid_amount: tổng tiền đã thu thực tế cho đơn này (direct + fifo_offset)
 * - effective_debt_amount: số tiền còn nợ thực tế của đơn này
 * - payment_status: 'PAID' | 'PARTIAL' | 'UNPAID' | 'CANCELLED'
 * - is_fifo_settled: true nếu có khấu trừ từ Sổ Nợ
 */
async function attachFifoPaymentStatus(clientOrPool, orders) {
    if (!Array.isArray(orders) || orders.length === 0) return orders;
    try {
        const customerIds = Array.from(new Set(
            orders.map(o => o.customer_id ? parseInt(o.customer_id, 10) : null).filter(Boolean)
        ));

        const fifoMap = new Map();

        if (customerIds.length > 0) {
            const [allCustOrdersRes, allCustTxRes] = await Promise.all([
                clientOrPool.query(`
                    SELECT id, customer_id, order_code, total_amount, paid_amount, status, dispatched_at, created_at
                    FROM orders
                    WHERE customer_id = ANY($1::int[])
                    ORDER BY created_at ASC, id ASC
                `, [customerIds]),
                clientOrPool.query(`
                    SELECT id, customer_id, code, transaction_type, amount, order_id, order_code, created_at
                    FROM debt_transactions
                    WHERE customer_id = ANY($1::int[])
                    ORDER BY created_at ASC, id ASC
                `, [customerIds])
            ]);

            const ordersByCust = new Map();
            for (const row of allCustOrdersRes.rows) {
                const cid = parseInt(row.customer_id, 10);
                if (!ordersByCust.has(cid)) ordersByCust.set(cid, []);
                ordersByCust.get(cid).push(row);
            }

            const txByCust = new Map();
            for (const tx of allCustTxRes.rows) {
                const cid = parseInt(tx.customer_id, 10);
                if (!txByCust.has(cid)) txByCust.set(cid, []);
                txByCust.get(cid).push(tx);
            }

            for (const cid of customerIds) {
                const custOrders = ordersByCust.get(cid) || [];
                const custTx = txByCust.get(cid) || [];

                const orderStatusById = new Map();
                const orderStatusByCode = new Map();
                const dispatchedOrders = [];
                const pendingOrders = [];

                for (const r of custOrders) {
                    orderStatusById.set(parseInt(r.id, 10), r.status);
                    if (r.order_code) orderStatusByCode.set(String(r.order_code).trim(), r.status);
                    if (r.status === 'CANCELLED' || r.status === 'RETURNED') continue;

                    const isDispatched = customerDebt.isDeliveredStatus(r.status);
                    if (isDispatched) dispatchedOrders.push(r);
                    else pendingOrders.push(r);
                }

                const activeCustTx = custTx.filter(t =>
                    customerDebt.isDebtTxActiveForDeliveredLedger(t, orderStatusById, orderStatusByCode)
                );

                const dispatchedDirectSum = dispatchedOrders.reduce((s, r) => {
                    const tot = Math.round(parseSafeNum(r.total_amount));
                    const dir = Math.min(tot, Math.max(0, Math.round(parseSafeNum(r.paid_amount))));
                    return s + dir;
                }, 0);

                const totalReceived = activeCustTx
                    .filter(t => t.transaction_type === 'RECEIVE')
                    .reduce((s, t) => s + Math.round(parseSafeNum(t.amount)), 0);

                const totalSettled = Math.max(dispatchedDirectSum, totalReceived);
                let excessPool = Math.max(0, totalSettled - dispatchedDirectSum);

                // 1. Khấu trừ FIFO ưu tiên cho các đơn ĐÃ GIAO / HOÀN THÀNH và các khoản chi PAY theo đúng thứ tự thời gian
                const activeLedgerItems = [
                    ...dispatchedOrders.map(r => {
                        const tot = Math.round(parseSafeNum(r.total_amount));
                        const dir = Math.min(tot, Math.max(0, Math.round(parseSafeNum(r.paid_amount))));
                        return {
                            id: r.id,
                            item_key: 'ord_' + r.id,
                            is_tx: false,
                            created_at: r.created_at,
                            total: tot,
                            direct: dir,
                            rem: Math.max(0, tot - dir)
                        };
                    }),
                    ...activeCustTx.filter(t => t.transaction_type === 'PAY').map(t => {
                        const tot = Math.round(parseSafeNum(t.amount));
                        return {
                            id: t.id,
                            item_key: 'tx_' + t.id,
                            is_tx: true,
                            created_at: t.created_at,
                            total: tot,
                            direct: 0,
                            rem: Math.max(0, tot)
                        };
                    })
                ].sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || String(a.item_key).localeCompare(String(b.item_key)));

                for (const item of activeLedgerItems) {
                    const use = Math.min(excessPool, item.rem);
                    excessPool -= use;
                    if (!item.is_tx) {
                        fifoMap.set(item.id, {
                            direct: item.direct,
                            offset: use,
                            paid: item.direct + use,
                            remaining: item.rem - use,
                            total: item.total
                        });
                    }
                }

                // 2. Các đơn đang chờ xử lý (PENDING / PROCESSING): giữ nguyên tiền cọc trực tiếp (hoặc khấu trừ nếu khách còn dư tiền ứng trước)
                for (const r of pendingOrders) {
                    const tot = Math.round(parseSafeNum(r.total_amount));
                    const dir = Math.min(tot, Math.max(0, Math.round(parseSafeNum(r.paid_amount))));
                    const rem = Math.max(0, tot - dir);
                    const use = Math.min(excessPool, rem);
                    excessPool -= use;
                    fifoMap.set(r.id, {
                        direct: dir,
                        offset: use,
                        paid: dir + use,
                        remaining: rem - use,
                        total: tot
                    });
                }
            }
        }

        for (const o of orders) {
            const tot = Math.round(parseSafeNum(o.total_amount));
            const dir = Math.min(tot, Math.max(0, Math.round(parseSafeNum(o.paid_amount))));
            if (o.status === 'CANCELLED' || o.status === 'RETURNED') {
                o.direct_paid_amount = dir;
                o.fifo_offset_amount = 0;
                o.effective_paid_amount = dir;
                o.effective_debt_amount = 0;
                o.payment_status = 'CANCELLED';
                o.is_fifo_settled = false;
            } else if (fifoMap.has(o.id)) {
                const al = fifoMap.get(o.id);
                o.direct_paid_amount = al.direct;
                o.fifo_offset_amount = al.offset;
                o.effective_paid_amount = al.paid;
                o.effective_debt_amount = al.remaining;
                o.payment_status = al.remaining <= 0 ? 'PAID' : (al.paid > 0 ? 'PARTIAL' : 'UNPAID');
                o.is_fifo_settled = al.offset > 0;
            } else {
                const rem = Math.max(0, tot - dir);
                o.direct_paid_amount = dir;
                o.fifo_offset_amount = 0;
                o.effective_paid_amount = dir;
                o.effective_debt_amount = rem;
                o.payment_status = rem <= 0 ? 'PAID' : (dir > 0 ? 'PARTIAL' : 'UNPAID');
                o.is_fifo_settled = false;
            }
        }
    } catch (err) {
        console.warn('Lỗi attachFifoPaymentStatus:', err.message);
    }
    return orders;
}

// GET: LẤY DANH SÁCH ĐƠN HÀNG (Tích hợp Khóa SQL "Mù Kho Khác" cho Thủ kho & Cô lập đơn Chi nhánh)
router.get('/', async (req, res) => {
    try {
        await intercompanyOrder.ensureDeliveryModeColumn(pool);
        const { date_from, date_to, limit, status, search } = req.query;
        const scope = getOrderAccessScope(req);
        let query = `
            SELECT 
                o.id, o.order_code, o.customer_id, o.total_amount, o.paid_amount, o.status,
                o.payment_method, o.delivery_company, o.driver_name, o.license_plate, o.notes,
                o.cancel_reason, o.refund_amount, o.created_at, o.customer_phone, o.delivery_proofs,
                o.employee_id, o.shipping_fee, o.station_fee, o.packaging_fee, o.handling_fee,
                o.other_fee, o.other_fee_note, o.discount_amount, o.points_discount, o.subtotal_amount,
                o.cost_of_goods, o.gross_profit, o.net_profit, o.cost_fund_source, o.sync_accounting,
                o.warehouse_id, o.warehouse_name, o.created_by_user_id,
                COALESCE(o.warehouse_dispatch_confirmed, FALSE) as warehouse_dispatch_confirmed,
                o.warehouse_dispatched_by, o.warehouse_dispatched_at,
                o.customer_signed_at, o.customer_signed_name,
                o.sales_signed_at, o.sales_signed_name,
                (CASE WHEN o.customer_signature IS NOT NULL AND LENGTH(o.customer_signature) > 10 THEN TRUE ELSE FALSE END) as has_customer_signature,
                (CASE WHEN o.sales_signature IS NOT NULL AND LENGTH(o.sales_signature) > 10 THEN TRUE ELSE FALSE END) as has_sales_signature,
                o.quote_sign_token, o.customer_address, o.carrier_address, o.recipient_name,
                o.recipient_phone, o.vehicle_plate, o.shipping_note, o.dispatched_by, o.dispatched_at,
                o.warehouse_commission, o.fee_payer,
                COALESCE(o.intercompany_delivery_mode, 'DIRECT_CUSTOMER') as intercompany_delivery_mode,
                COALESCE(NULLIF(o.customer_name, ''), c.full_name, 'Khách Lẻ') as customer_name,
                COALESCE(NULLIF(o.customer_phone, ''), c.phone, '') as customer_phone,
                c.tier as customer_tier,
                e.full_name as salesperson_name,
                e.emp_code as salesperson_code,
                wh.full_name as dispatched_by_name,
                wh.emp_code as dispatched_by_code
            FROM orders o 
            LEFT JOIN customers c ON o.customer_id = c.id 
            LEFT JOIN employees e ON o.employee_id = e.id
            LEFT JOIN employees wh ON o.dispatched_by = wh.id
        `;
        const params = [];
        const whereClauses = [];

        // 1. KHÓA BẢO MẬT TRỰC TIẾP TẠI SQL CHO THỦ KHO ("MÙ KHO KHÁC")
        if (scope.isRestrictedKeeper) {
            const allowedStatuses = ['SHIPPING_CMD', 'PACKED', 'SHIPPED'];
            params.push(allowedStatuses);
            whereClauses.push(`o.status = ANY($${params.length}::text[])`);

            params.push(scope.allowedWhIds);
            const pWhArr = params.length;
            whereClauses.push(`(
                EXISTS (
                    SELECT 1 FROM order_items oi_wh
                    WHERE oi_wh.order_id = o.id
                      AND COALESCE(NULLIF(oi_wh.warehouse_id, ''), 'W_1787251173853') = ANY($${pWhArr}::text[])
                )
                OR (
                    NOT EXISTS (SELECT 1 FROM order_items oi_emp WHERE oi_emp.order_id = o.id)
                    AND COALESCE(NULLIF(o.warehouse_id, ''), 'W_1787251173853') = ANY($${pWhArr}::text[])
                )
            )`);
        } else if (scope.isBranchSale) {
            // 2. CÔ LẬP ĐƠN HÀNG CHO SALE CHI NHÁNH: Chỉ thấy đơn do chính mình lên / phụ trách
            params.push(scope.userId);
            const pUid = params.length;
            params.push(scope.empCode);
            const pEmp = params.length;
            whereClauses.push(`(
                o.created_by_user_id = $${pUid}
                OR EXISTS (
                    SELECT 1 FROM employees e_bs
                    WHERE e_bs.id = o.employee_id
                      AND (
                          e_bs.user_id = $${pUid}
                          OR ($${pEmp} <> '' AND UPPER(COALESCE(e_bs.emp_code, '')) = UPPER($${pEmp}))
                      )
                )
            )`);
        } else if (scope.isBranchSaleAdmin) {
            // 3. TRƯỞNG NHÓM SALE CHI NHÁNH: Thấy các đơn thuộc chi nhánh mình hoặc có hàng xuất từ chi nhánh mình
            params.push(scope.primaryWhId);
            const pBWh = params.length;
            params.push(scope.userId);
            const pUid = params.length;
            whereClauses.push(`(
                o.warehouse_id = $${pBWh}
                OR o.created_by_user_id = $${pUid}
                OR EXISTS (SELECT 1 FROM order_items oi_bsa WHERE oi_bsa.order_id = o.id AND oi_bsa.warehouse_id = $${pBWh})
                OR EXISTS (SELECT 1 FROM users u_bsa WHERE u_bsa.id = o.created_by_user_id AND u_bsa.primary_warehouse_id = $${pBWh})
            )`);
        }

        if (date_from && date_to) {
            params.push(date_from + ' 00:00:00');
            params.push(date_to + ' 23:59:59.999999');
            whereClauses.push(`o.created_at >= $${params.length - 1}::timestamp AND o.created_at <= $${params.length}::timestamp`);
        } else if (date_from) {
            params.push(date_from + ' 00:00:00');
            whereClauses.push(`o.created_at >= $${params.length}::timestamp`);
        } else if (date_to) {
            params.push(date_to + ' 23:59:59.999999');
            whereClauses.push(`o.created_at <= $${params.length}::timestamp`);
        }

        if (status && status !== 'ALL') {
            params.push(status);
            whereClauses.push(`o.status = $${params.length}`);
        }

        if (search && search.trim()) {
            const searchObj = buildSqlUnaccentSearch(
                [
                    'o.order_code',
                    'o.customer_name',
                    'o.customer_phone',
                    'c.full_name',
                    'c.name',
                    'c.nickname',
                    'c.phone',
                    'c.customer_code',
                    'e.full_name',
                    'o.delivery_company',
                    'o.recipient_name',
                    'o.recipient_phone',
                    'o.customer_address',
                    'o.notes',
                    `(SELECT COALESCE(string_agg(COALESCE(oi_s.product_name, '') || ' ' || COALESCE(oi_s.sku, '') || ' ' || COALESCE(oi_s.serial_number, ''), ' '), '') FROM order_items oi_s WHERE oi_s.order_id = o.id)`
                ],
                search.trim(),
                params.length + 1
            );
            whereClauses.push(searchObj.clause);
            params.push(...searchObj.params);
        }

        if (whereClauses.length > 0) {
            query += ' WHERE ' + whereClauses.join(' AND ');
        }

        const maxLimit = limit ? Math.min(1000, parseInt(limit)) : 1000;
        params.push(maxLimit);
        query += ` ORDER BY o.created_at DESC, o.id DESC LIMIT $${params.length}`;

        const [result, whConfig] = await Promise.all([
            pool.query(query, params),
            loadWarehousesConfig(pool)
        ]);
        const orders = result.rows;
        if (orders.length > 0) {
            const orderIds = orders.map(o => o.id);
            const [itemsRes] = await Promise.all([
                pool.query(`
                    SELECT oi.id, oi.order_id, COALESCE(oi.product_name, p.product_name, 'Thiết bị') as product_name, 
                           COALESCE(oi.sku, p.sku, 'N/A') as sku, 
                           COALESCE(p.unit, 'Bộ') as unit,
                           COALESCE(oi.vat_rate, p.vat_rate, 10)::numeric as vat_rate,
                           p.accounting_code,
                           p.accounting_name,
                           oi.price, COALESCE(oi.quantity, 1) as quantity, oi.product_id,
                           COALESCE(NULLIF(oi.cost_price, 0), p.import_price, 0)::numeric as import_price,
                           oi.cost_price,
                           COALESCE(oi.source_type, 'WAREHOUSE') as source_type,
                           oi.supplier_id,
                           COALESCE(oi.supplier_name, '') as supplier_name,
                           COALESCE(oi.supplier_location, '') as supplier_location,
                           oi.serial_number,
                           oi.note,
                           oi.warehouse_id,
                           oi.warehouse_name,
                           COALESCE(oi.warranty_type, 'STANDARD') as warranty_type,
                           COALESCE(oi.warranty_months, 24) as warranty_months
                    FROM order_items oi 
                    LEFT JOIN products p ON oi.product_id = p.id 
                    WHERE oi.order_id = ANY($1)
                    ORDER BY oi.id ASC
                `, [orderIds]),
                attachFifoPaymentStatus(pool, orders)
            ]);
            orders.forEach(o => {
                // Giữ đầy đủ toàn bộ mặt hàng của đơn (kể cả đơn ghép 2 kho) để Thủ kho in Phiếu Xuất Kho đầy đủ hợp pháp
                const rawItems = itemsRes.rows.filter(i => i.order_id === o.id);
                o.items = rawItems.map(i => {
                    const rawWhId = i.warehouse_id ? String(i.warehouse_id).trim() : null;
                    const whInfo = resolveWarehouseInfo(whConfig, rawWhId || o.warehouse_id || whConfig.defaultWh.id, i.warehouse_name);
                    const mapped = {
                        ...i,
                        raw_warehouse_id: rawWhId,
                        warehouse_id: whInfo.id,
                        warehouse_name: whInfo.name
                    };
                    if (scope.isRestrictedKeeper) {
                        mapped.is_my_warehouse = scope.allowedWhIds.includes(String(whInfo.id));
                    }
                    return mapped;
                });
                const uniqueWhIds = [...new Set(o.items.map(i => i.warehouse_id).filter(Boolean))];
                const uniqueWhNames = [...new Set(o.items.map(i => i.warehouse_name).filter(Boolean))];
                o.is_split_warehouse = uniqueWhIds.length > 1;
                o.has_unassigned_warehouse = o.items.length > 0
                    ? o.items.some(i => !i.raw_warehouse_id)
                    : !o.warehouse_id;
                o.assigned_warehouses_summary = uniqueWhNames.length > 0
                    ? uniqueWhNames.join(' + ')
                    : (o.warehouse_name || whConfig.defaultWh.name);
                if (scope.isRestrictedKeeper) {
                    o.viewer_allowed_warehouses = scope.allowedWhIds;
                }
                o.has_zero_cost = o.items.length > 0 && o.items.some(i => parseFloat(i.import_price) <= 0);
            });
            // Gắn thông tin thương hiệu Chi nhánh (White-label & Bill-To/Ship-To) cho các đơn nội bộ IC-... bên Hội sở
            if (!req.company || req.company.is_hq) {
                await Promise.all(orders.map(async (o) => {
                    if (o.order_code && /^IC-/i.test(o.order_code)) {
                        o.intercompany_branding = await intercompanyOrder.resolveIntercompanyBrandingForOrder(o).catch(() => null);
                    }
                }));
            }
        }
        res.json({ success: true, data: orders, count: orders.length });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// POST: TỰ ĐỘNG TÍNH TOÁN VÀ ĐỒNG BỘ LẠI LỢI NHUẬN CHO TOÀN BỘ ĐƠN HÀNG (Hoặc theo đơn cụ thể)
router.post('/recalculate-profits', async (req, res) => {
    try {
        const { order_id } = req.body;
        if (order_id) {
            const result = await recalculateOrderProfit(order_id);
            return res.json({ 
                success: true, 
                message: `Đã cập nhật lại giá vốn và lợi nhuận cho đơn hàng ${result?.orderCode || order_id}!`, 
                data: result 
            });
        }
        const results = await recalculateAllOrders();
        res.json({ 
            success: true, 
            message: `Đã đồng bộ lại chi phí & lợi nhuận cho ${results.length} đơn hàng (giữ nguyên giá vốn lịch sử tại thời điểm lên đơn; chỉ bổ sung dòng thiếu giá vốn = 0đ)!`, 
            count: results.length, 
            data: results 
        });
    } catch (err) { 
        res.status(500).json({ success: false, error: err.message }); 
    }
});

// GET: LẤY CHI TIẾT 1 ĐƠN HÀNG (Tích hợp Khóa "Mù Kho Khác" & Phân tách mặt hàng Đơn ghép đa kho)
router.get('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const scope = getOrderAccessScope(req);
        const [orderRes, whConfig] = await Promise.all([
            pool.query(`
                SELECT o.*, 
                       c.full_name as customer_name_joined, 
                       c.phone as customer_phone, 
                       c.address as customer_address, 
                       c.tier as customer_tier,
                       COALESCE(c.shipping_addresses, '[]'::jsonb) as customer_shipping_addresses,
                       e.full_name as salesperson_name,
                       e.emp_code as salesperson_code,
                       e.user_id as salesperson_user_id,
                       wh.full_name as dispatched_by_name,
                       wh.emp_code as dispatched_by_code
                FROM orders o 
                LEFT JOIN customers c ON o.customer_id = c.id 
                LEFT JOIN employees e ON o.employee_id = e.id
                LEFT JOIN employees wh ON o.dispatched_by = wh.id
                WHERE o.id = $1
            `, [id]),
            loadWarehousesConfig(pool)
        ]);
        if(orderRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng' });
        const ordRow = orderRes.rows[0];
        
        const orderIdNum = parseInt(id, 10) || -1;
        const [itemsRes, docsRes, expensesRes, linkedDebtTxRes] = await Promise.all([
            pool.query(`
                SELECT oi.id, 
                       oi.order_id, 
                       oi.product_id, 
                       oi.quantity, 
                       oi.price, 
                       oi.total, 
                       oi.serial_number,
                       oi.note,
                       oi.warehouse_id,
                       oi.warehouse_name,
                       oi.cost_price,
                       COALESCE(oi.source_type, 'WAREHOUSE') as source_type,
                       oi.supplier_id,
                       COALESCE(oi.supplier_name, '') as supplier_name,
                       COALESCE(oi.supplier_location, '') as supplier_location,
                       COALESCE(oi.warranty_type, 'STANDARD') as warranty_type,
                       COALESCE(oi.warranty_months, 24) as warranty_months,
                       COALESCE(oi.product_name, p.product_name, 'Thiết bị') as product_name, 
                       COALESCE(oi.sku, p.sku, 'N/A') as sku,
                       COALESCE(p.unit, 'Bộ') as unit,
                       COALESCE(oi.vat_rate, p.vat_rate, 10)::numeric as vat_rate,
                       p.accounting_code,
                       p.accounting_name,
                       COALESCE(NULLIF(oi.cost_price, 0), p.import_price, 0) as import_price,
                       p.stocks,
                       COALESCE(p.stock_qty, 0) as stock_qty 
                FROM order_items oi 
                LEFT JOIN products p ON oi.product_id = p.id 
                WHERE oi.order_id = $1
                ORDER BY oi.id ASC
            `, [id]),
            pool.query('SELECT * FROM order_docs WHERE order_id = $1 ORDER BY id DESC', [id]),
            pool.query('SELECT * FROM cash_transactions WHERE order_id = $1 ORDER BY id ASC', [id]),
            pool.query(`
                SELECT id, code, transaction_type, amount, payment_method, source_fund, order_id, order_code, notes, created_at
                FROM debt_transactions
                WHERE code = $1
                   OR order_id = $2
                   OR (order_code IS NOT NULL AND order_code <> '' AND order_code ILIKE $3)
                ORDER BY id DESC
            `, ['TT-' + ordRow.order_code, orderIdNum, '%' + ordRow.order_code + '%']).catch(() => ({ rows: [] })),
            attachFifoPaymentStatus(pool, orderRes.rows)
        ]);

        const normalizedItems = itemsRes.rows.map(i => {
            const rawWhId = i.warehouse_id ? String(i.warehouse_id).trim() : null;
            const whInfo = resolveWarehouseInfo(whConfig, rawWhId || ordRow.warehouse_id || whConfig.defaultWh.id, i.warehouse_name);
            const mapped = {
                ...i,
                raw_warehouse_id: rawWhId,
                warehouse_id: whInfo.id,
                warehouse_name: whInfo.name
            };
            if (scope.isRestrictedKeeper) {
                mapped.is_my_warehouse = scope.allowedWhIds.includes(String(whInfo.id));
            }
            return mapped;
        });

        // Kiểm tra quyền truy cập của Thủ kho bị khóa kho ("Mù Kho Khác")
        if (scope.isRestrictedKeeper) {
            const allowedDispatchStatuses = ['SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED'];
            const hasMyWhItem = normalizedItems.length > 0
                ? normalizedItems.some(i => scope.allowedWhIds.includes(String(i.warehouse_id)))
                : scope.allowedWhIds.includes(String(ordRow.warehouse_id || whConfig.defaultWh.id));
            if (!allowedDispatchStatuses.includes(ordRow.status) || !hasMyWhItem) {
                return res.status(403).json({
                    success: false,
                    error: '⛔ Lệnh xuất kho này thuộc kho chi nhánh khác, tài khoản của bạn không có quyền truy cập!'
                });
            }
        } else if (scope.isBranchSale) {
            const isOwnOrder = (ordRow.created_by_user_id === scope.userId)
                || (ordRow.salesperson_user_id === scope.userId)
                || (scope.empCode && String(ordRow.salesperson_code || '').toUpperCase() === scope.empCode.toUpperCase());
            if (!isOwnOrder) {
                return res.status(403).json({
                    success: false,
                    error: '⛔ Đơn hàng này thuộc nhân viên / chi nhánh khác, tài khoản của bạn không có quyền xem!'
                });
            }
        }

        const uniqueWhIds = [...new Set(normalizedItems.map(i => i.warehouse_id).filter(Boolean))];
        const uniqueWhNames = [...new Set(normalizedItems.map(i => i.warehouse_name).filter(Boolean))];
        const hasUnassignedWh = normalizedItems.length > 0
            ? normalizedItems.some(i => !i.raw_warehouse_id)
            : !ordRow.warehouse_id;
        let intercompanyBranding = null;
        if ((!req.company || req.company.is_hq) && ordRow.order_code && /^IC-/i.test(ordRow.order_code)) {
            intercompanyBranding = await intercompanyOrder.resolveIntercompanyBrandingForOrder(ordRow).catch(() => null);
        }
        res.json({ 
            success: true, 
            data: { 
                ...ordRow, 
                intercompany_delivery_mode: intercompanyOrder.normalizeDeliveryMode(ordRow.intercompany_delivery_mode),
                intercompany_branding: intercompanyBranding,
                items: normalizedItems, 
                is_split_warehouse: uniqueWhIds.length > 1,
                has_unassigned_warehouse: hasUnassignedWh,
                assigned_warehouses_summary: uniqueWhNames.length > 0
                    ? uniqueWhNames.join(' + ')
                    : (ordRow.warehouse_name || whConfig.defaultWh.name),
                viewer_allowed_warehouses: scope.isRestrictedKeeper ? scope.allowedWhIds : undefined,
                can_adjust_completed_payment: canAdjustCompletedPayment(req),
                can_edit_completed_order: canEditCompletedOrder(req),
                linked_debt_txs: linkedDebtTxRes.rows || [],
                docs: docsRes.rows,
                accounting_expenses: expensesRes.rows 
            } 
        });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// GET: TẢI HÌNH ẢNH CHỮ KÝ (CUSTOMER HOẶC SALES) TỐI ƯU HÓA BĂNG THÔNG & HTTP CACHE
router.get('/:id/signatures/:type', async (req, res) => {
    try {
        const { id, type } = req.params;
        const col = type === 'sales' ? 'sales_signature' : 'customer_signature';
        const result = await pool.query(`SELECT ${col} as sig FROM orders WHERE id = $1`, [id]);
        if (result.rows.length === 0 || !result.rows[0].sig) {
            return res.status(404).send('Không tìm thấy chữ ký');
        }
        const sig = result.rows[0].sig;
        if (typeof sig === 'string' && sig.startsWith('data:image/')) {
            const parts = sig.split(',');
            const mimeMatch = parts[0].match(/:(.*?);/);
            const mimeType = mimeMatch ? mimeMatch[1] : 'image/png';
            const buf = Buffer.from(parts[1], 'base64');
            res.setHeader('Content-Type', mimeType);
            res.setHeader('Cache-Control', 'public, max-age=86400');
            return res.send(buf);
        }
        res.redirect(sig);
    } catch(err) {
        res.status(500).send(err.message);
    }
});

// GET: TẢI CHỨNG TỪ TỪ BẢNG order_docs THEO ID
router.get('/:id/docs/:docId', async (req, res) => {
    try {
        const { id, docId } = req.params;
        const result = await pool.query('SELECT doc_name, doc_url, file_url FROM order_docs WHERE id = $1 AND order_id = $2', [docId, id]);
        if (result.rows.length === 0) {
            return res.status(404).send('Không tìm thấy chứng từ');
        }
        const row = result.rows[0];
        const url = row.doc_url || row.file_url;
        if (typeof url === 'string' && url.startsWith('data:')) {
            const parts = url.split(',');
            const mimeMatch = parts[0].match(/:(.*?);/);
            const mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
            const buf = Buffer.from(parts[1], 'base64');
            res.setHeader('Content-Type', mimeType);
            res.setHeader('Cache-Control', 'public, max-age=86400');
            return res.send(buf);
        }
        res.redirect(url);
    } catch(err) {
        res.status(500).send(err.message);
    }
});

// POST: TẠO ĐƠN HÀNG MỚI (Từ POS / Kinh Doanh — Sinh mã đơn theo Chi nhánh & Hỗ trợ Bán chéo kho)
router.post('/', async (req, res) => {
    await intercompanyOrder.ensureDeliveryModeColumn(pool);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const scope = getOrderAccessScope(req);
        if (scope.isKeeperRole) {
            await client.query('ROLLBACK');
            return res.status(403).json({ success: false, error: '⛔ Tài khoản Kho Vận không có quyền khởi tạo đơn bán hàng!' });
        }

        const { 
            customer_id, customer_name, total_amount, paid_amount, payment_method, notes, items, 
            employee_id, emp_id, employee_code,
            shipping_fee, station_fee, packaging_fee, handling_fee, other_fee, other_fee_note,
            discount_amount, points_discount, cost_fund_source, sync_accounting, fee_payer,
            warehouse_id, warehouse_name, intercompany_delivery_mode
        } = req.body;
        const finalDeliveryMode = intercompanyOrder.normalizeDeliveryMode(intercompany_delivery_mode);

        // Kiểm tra tệp khách hàng CRM theo chi nhánh nếu là Sale chi nhánh
        if ((scope.isBranchSale || scope.isBranchSaleAdmin) && customer_id) {
            const cid = parseInt(customer_id, 10);
            if (cid && !isNaN(cid)) {
                const custAccess = await client.query(`
                    SELECT c.id FROM customers c
                    WHERE c.id = $1
                      AND (
                          c.branch_warehouse_id = $2
                          OR c.created_by_user_id = $3
                          OR EXISTS (
                              SELECT 1 FROM orders o_sc
                              LEFT JOIN employees e_sc ON o_sc.employee_id = e_sc.id
                              WHERE o_sc.customer_id = c.id
                                AND (
                                    e_sc.user_id = $3
                                    OR ($4 <> '' AND UPPER(COALESCE(e_sc.emp_code, '')) = UPPER($4))
                                )
                          )
                      )
                    LIMIT 1
                `, [cid, scope.primaryWhId, scope.userId, scope.empCode]);
                if (custAccess.rows.length === 0) {
                    await client.query('ROLLBACK');
                    return res.status(403).json({
                        success: false,
                        error: '⛔ Khách hàng này thuộc tệp quản lý của Chi nhánh khác! Bạn chỉ được lên đơn cho khách thuộc chi nhánh mình hoặc khách do bạn tạo.'
                    });
                }
            }
        }

        const whConfig = await loadWarehousesConfig(client);
        const branchWhId = scope.primaryWhId
            || warehouse_id
            || (Array.isArray(items) && items.length > 0 ? items[0].warehouse_id : null)
            || whConfig.defaultWh.id;
        const branchWh = resolveWarehouseInfo(whConfig, branchWhId, warehouse_name);

        // Sinh mã đơn hàng định danh chi nhánh, chống trùng tuyệt đối toàn hệ thống (VD: DH-KGL-261031-0001)
        const order_code = await generateBranchOrderCode(client, branchWh.code);
        const finalPaymentMethod = payment_method || 'TIEN_MAT';
        const finalNotes = notes || '';

        const shipFee = parseSafeNum(shipping_fee);
        const stnFee = parseSafeNum(station_fee);
        const packFee = parseSafeNum(packaging_fee);
        const handFee = parseSafeNum(handling_fee);
        const othFee = parseSafeNum(other_fee);
        const othNote = (other_fee_note || '').trim();
        const discAmount = parseSafeNum(discount_amount);
        const ptsDiscount = parseSafeNum(points_discount);
        const fundSource = cost_fund_source || 'TIEN_MAT_QUY';
        const shouldSync = sync_accounting !== false;
        const finalFeePayer = (fee_payer === 'CUSTOMER') ? 'CUSTOMER' : 'SHOP';

        // Tự động phân giải Mã Nhân Viên (emp_code / emp_id / user_id) sang employees.id
        let resolvedEmpId = null;
        const rawEmp = employee_id || emp_id || employee_code;
        if (rawEmp) {
            try {
                const empCheck = await client.query(
                    `SELECT id FROM employees WHERE id::text = $1 OR emp_code = $1 OR user_id::text = $1 LIMIT 1`,
                    [String(rawEmp).trim()]
                );
                if (empCheck.rows.length > 0) {
                    resolvedEmpId = empCheck.rows[0].id;
                }
            } catch (e) {
                console.warn('[WARN] Không thể phân giải employee_id:', rawEmp, e.message);
            }
        }
        if (!resolvedEmpId && req.user && req.user.id) {
            try {
                const userEmp = await client.query(
                    `SELECT id FROM employees WHERE user_id = $1 LIMIT 1`,
                    [req.user.id]
                );
                if (userEmp.rows.length > 0) {
                    resolvedEmpId = userEmp.rows[0].id;
                }
            } catch (e) {
                console.warn('[WARN] Không thể tìm employee theo req.user.id:', req.user.id, e.message);
            }
        }

        // Tính toán doanh số, giá vốn theo đúng KHO CHI NHÁNH hoặc KHO NCC BÁN SANG TAY (Batch query siêu tốc)
        let subtotal = 0;
        let cogs = 0;
        if (items && Array.isArray(items) && items.length > 0) {
            const pIds = items
                .filter(i => i.product_id)
                .map(i => parseInt(i.product_id));
            const impMap = {};
            if (pIds.length > 0) {
                const prodDb = (pool && pool.hq) ? pool.hq : client;
                const pRes = await prodDb.query(`
                    SELECT id, 
                           COALESCE(NULLIF(import_price::text, '')::numeric, 0) as import_price,
                           COALESCE(NULLIF(wholesale_price::text, '')::numeric, 0) as wholesale_price,
                           COALESCE(NULLIF(retail_price::text, '')::numeric, 0) as retail_price,
                           price_2, price_3, price_4, price_5, price_6,
                           COALESCE(vat_rate, 10)::numeric as vat_rate,
                           warehouse_prices, supplier_stocks
                    FROM products WHERE id = ANY($1::int[])
                `, [pIds]);
                pRes.rows.forEach(r => { 
                    impMap[r.id] = {
                        ...r,
                        import_price: parseFloat(r.import_price) || 0,
                        wholesale_price: parseFloat(r.wholesale_price) || 0,
                        retail_price: parseFloat(r.retail_price) || 0
                    }; 
                });
            }

            for (let item of items) {
                const qty = parseSafeNum(item.quantity) || 1;
                const price = parseSafeNum(item.price);
                const pInfo = impMap[item.product_id] || {};
                const isDropship = String(item.source_type || '').toUpperCase() === 'SUPPLIER_DROPSHIP'
                    || String(item.warehouse_id || '').startsWith('SUP:');
                item._sourceType = isDropship ? 'SUPPLIER_DROPSHIP' : 'WAREHOUSE';
                item._supplierId = item.supplier_id ? (parseInt(item.supplier_id, 10) || null) : null;
                item._supplierName = String(item.supplier_name || '').trim();
                item._supplierLocation = String(item.supplier_location || '').trim();

                const effWhId = isDropship ? branchWh.id : (item.warehouse_id || branchWh.id);
                const effPricing = warehousePricing.resolveProductEffectivePricing(pInfo, {
                    warehouseId: effWhId,
                    sourceType: item._sourceType,
                    supplierId: item._supplierId,
                    supplierName: item._supplierName,
                    supplierLocation: item._supplierLocation
                });

                const isBranchOrder = Boolean(req.company && !req.company.is_hq);
                const branchCostTier = isBranchOrder
                    ? ((Number(req.company.cost_price_tier) >= 2 && Number(req.company.cost_price_tier) <= 6)
                        ? Number(req.company.cost_price_tier)
                        : 6)
                    : null;
                const branchTierPrice = branchCostTier ? Math.max(0, Math.round(parseFloat(pInfo[`price_${branchCostTier}`]) || 0)) : 0;

                let impPrice = isBranchOrder
                    ? (branchTierPrice || parseSafeNum(item.cost_price) || parseSafeNum(item.import_price) || 0)
                    : (parseSafeNum(item.import_price) || parseSafeNum(item.cost_price) || effPricing.import_price || pInfo.import_price || 0);
                if (impPrice <= 0) {
                    if (!isBranchOrder && pInfo.wholesale_price > 0) {
                        impPrice = Math.round(pInfo.wholesale_price * 0.90);
                    } else if (price > 0) {
                        impPrice = Math.round(price * 0.88);
                    } else if (pInfo.retail_price > 0) {
                        impPrice = Math.round(pInfo.retail_price * 0.80);
                    }
                }
                item._resolvedCostPrice = Math.round(impPrice);
                const parsedItemVat = (item.vat_rate !== undefined && item.vat_rate !== null && item.vat_rate !== '' && !isNaN(Number(item.vat_rate)))
                    ? Number(item.vat_rate)
                    : ((pInfo.vat_rate !== undefined && pInfo.vat_rate !== null && !isNaN(Number(pInfo.vat_rate))) ? Number(pInfo.vat_rate) : 10);
                item._resolvedVatRate = parsedItemVat;
                subtotal += qty * price;
                cogs += qty * impPrice;
            }
        }
        if (subtotal === 0 && total_amount) subtotal = parseSafeNum(total_amount);

        const totalOrderCosts = shipFee + stnFee + packFee + handFee + othFee;
        const feeAddition = (finalFeePayer === 'CUSTOMER') ? totalOrderCosts : 0;
        const calculatedTotal = Math.max(0, subtotal - discAmount - ptsDiscount + feeAddition);
        const finalTotal = total_amount !== undefined ? parseSafeNum(total_amount) : calculatedTotal;
        const finalPaid = (paid_amount !== undefined && paid_amount !== null && paid_amount !== '') ? parseSafeNum(paid_amount) : 0;

        cogs = Math.round(cogs);
        if (cogs === 0 && finalTotal > 0) {
            cogs = Math.round(finalTotal * 0.88);
        }
        let grossProfit = Math.round(finalTotal - cogs);
        const netProfit = Math.round((finalFeePayer === 'CUSTOMER') ? (Math.max(0, subtotal - discAmount - ptsDiscount) - cogs) : (grossProfit - totalOrderCosts));

        // LƯU Ý NGHIỆP VỤ CÔNG NỢ:
        // Khi mới tạo đơn hàng (status = 'PENDING'), đơn hàng CHƯA GIAO nên CHƯA phát sinh công nợ khách hàng.
        // Không chặn lên đơn mới tại bước này; trần hạn mức công nợ được kiểm tra khi chuyển đơn sang trạng thái GIAO HÀNG ('SHIPPED' / 'COMPLETED').

        // ---------------------------------------------------------------
        // ĐỐI CHIẾU GIÁ THEO CHÍNH SÁCH HẠNG KHÁCH (áp dụng cho cả POS và BOQ,
        // vì hai màn hình đó đều lên đơn qua endpoint này).
        // Không chặn sửa giá. Chỉ ghi nhận, và đánh dấu khi bán dưới giá vốn.
        // ---------------------------------------------------------------
        let priceAuditResult = { tier: null, tier_name: null, overrides: [], requires_approval: false, below_cost_lines: [], total_loss: 0 };
        try {
            let custRow = null;
            if (customer_id) {
                const cr = await client.query('SELECT * FROM customers WHERE id = $1 LIMIT 1', [parseInt(customer_id, 10)]);
                custRow = cr.rows[0] || null;
            }
            const tierInfo = pricing.resolveCustomerTier(custRow);

            const auditIds = (items || [])
                .map(it => parseInt(it.product_id, 10))
                .filter(Number.isFinite);
            let priceMap = {};
            if (auditIds.length > 0) {
                const prodDb = (pool && pool.hq) ? pool.hq : client;
                const pr = await prodDb.query(
                    `SELECT id, sku, product_name, retail_price, price_2, price_3, price_4,
                            price_5, price_6, wholesale_price, import_price
                     FROM products WHERE id = ANY($1::int[])`, [[...new Set(auditIds)]]);
                pr.rows.forEach(r => { priceMap[r.id] = r; });
            }

            const auditLines = (items || []).map(it => {
                const prod = priceMap[parseInt(it.product_id, 10)];
                return {
                    product_id: it.product_id,
                    sku: it.sku || (prod && prod.sku) || '',
                    product_name: it.product_name || (prod && prod.product_name) || '',
                    price: parseSafeNum(it.price),
                    quantity: parseSafeNum(it.quantity) || 1,
                    import_price: it.import_price != null ? parseSafeNum(it.import_price) : (prod ? Number(prod.import_price) || 0 : 0)
                };
            });

            const findings = pricing.auditCartPricing(auditLines, priceMap, tierInfo.tier);
            const approval = pricing.evaluateApproval(auditLines);
            priceAuditResult = {
                tier: tierInfo.tier,
                tier_name: tierInfo.name,
                tier_assumed: tierInfo.assumed,
                overrides: findings,
                override_count: findings.length,
                requires_approval: approval.requires_approval,
                approval_rule: approval.rule,
                below_cost_lines: approval.below_cost_lines,
                total_loss: approval.total_loss
            };
            priceAuditResult._ctx = {
                customer_id: customer_id || null,
                tier: tierInfo.tier,
                tier_name: tierInfo.name,
                user_id: req.user ? req.user.id : null,
                user_name: (req.user && (req.user.full_name || req.user.username)) || 'Không rõ'
            };
            priceAuditResult._findings = findings;
            priceAuditResult._belowCost = approval.below_cost_lines;
        } catch (auditErr) {
            console.warn('Đối chiếu giá đơn hàng:', auditErr.message);
        }

        const genSignToken = 'qt_' + crypto.randomBytes(16).toString('hex');
        const creatorUserId = req.user?.id ? parseInt(req.user.id, 10) : null;
        // Đóng băng điều khoản hóa đơn & chính sách thuế VAT tại thời điểm tạo đơn (không bị ảnh hưởng nếu sau này đổi chính sách thuế/giá)
        let frozenQuoteNotes = null;
        try {
            const qnRes = await client.query("SELECT setting_value FROM system_settings WHERE setting_key = 'quote_notes' LIMIT 1");
            if (qnRes.rows.length > 0 && qnRes.rows[0].setting_value) {
                frozenQuoteNotes = String(qnRes.rows[0].setting_value).trim();
            }
        } catch (_) {}
        const resolvedItemVats = (items || []).map(it => it._resolvedVatRate).filter(v => Number.isFinite(v));
        const frozenVatPolicyRate = resolvedItemVats.length > 0
            ? (resolvedItemVats.every(v => v === 8) ? 8 : (resolvedItemVats.every(v => v === 0) ? 0 : 10))
            : 10;

        const orderRes = await client.query(`
            INSERT INTO orders (
                order_code, customer_id, customer_name, subtotal_amount, total_amount, paid_amount, 
                payment_method, notes, status, employee_id,
                shipping_fee, station_fee, packaging_fee, handling_fee, other_fee, other_fee_note,
                discount_amount, points_discount, cost_of_goods, gross_profit, net_profit,
                cost_fund_source, sync_accounting, fee_payer, quote_sign_token,
                warehouse_id, warehouse_name, created_by_user_id, intercompany_delivery_mode,
                quote_notes_snapshot, vat_policy_rate, created_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, 
                $7, $8, 'PENDING', $9,
                $10, $11, $12, $13, $14, $15,
                $16, $17, $18, $19, $20,
                $21, $22, $23, $24,
                $25, $26, $27, $28,
                $29, $30, NOW()
            ) RETURNING id
        `, [
            order_code, customer_id || null, customer_name || 'Khách Lẻ', subtotal, finalTotal, finalPaid,
            finalPaymentMethod, finalNotes, resolvedEmpId,
            shipFee, stnFee, packFee, handFee, othFee, othNote,
            discAmount, ptsDiscount, cogs, grossProfit, netProfit,
            fundSource, shouldSync, finalFeePayer, genSignToken,
            branchWh.id, branchWh.name, creatorUserId, finalDeliveryMode,
            frozenQuoteNotes, frozenVatPolicyRate
        ]);
        const orderId = orderRes.rows[0].id;

        // Nhật ký chỉnh sửa giá để Giám đốc kiểm tra
        if (priceAuditResult._ctx) {
            await priceAudit.logPriceOverrides(
                { ...priceAuditResult._ctx, doc_type: 'ORDER', doc_code: order_code, doc_id: orderId },
                priceAuditResult._findings || [],
                priceAuditResult._belowCost || []
            ).catch(() => {});
        }

        // Tự động chèn chữ ký của nhân viên kinh doanh nếu tài khoản đã có chữ ký cá nhân
        if (req.user && req.user.id) {
            try {
                const uSigRes = await client.query("SELECT full_name, username, signature_url FROM users WHERE id = $1", [req.user.id]);
                if (uSigRes.rows.length > 0 && uSigRes.rows[0].signature_url) {
                    await client.query(`
                        UPDATE orders 
                        SET sales_signature = $1,
                            sales_signed_name = $2,
                            sales_signed_at = NOW()
                        WHERE id = $3
                    `, [uSigRes.rows[0].signature_url, uSigRes.rows[0].full_name || uSigRes.rows[0].username || 'Đại diện bán hàng', orderId]);
                }
            } catch(e) {}
        }
        
        // Ghi danh sách sản phẩm (Batch Insert) & Trừ kho song song (Siêu tốc)
        if (items && Array.isArray(items) && items.length > 0) {
            const itemValues = [];
            const itemParams = [];
            let pIdx = 1;
            for (let item of items) {
                const qty = parseFloat(item.quantity) || 1;
                const price = parseFloat(item.price) || 0;
                const itemTotal = qty * price;
                const serial = (item.serial_number || '').trim();
                const note = (item.note || '').trim();
                const sku = item.sku || null;
                const prodName = item.product_name || null;
                const isDropship = item._sourceType === 'SUPPLIER_DROPSHIP';
                const itemWh = resolveWarehouseInfo(whConfig, isDropship ? branchWh.id : (item.warehouse_id || branchWh.id), isDropship ? branchWh.name : item.warehouse_name);
                const whId = itemWh.id;
                const whName = isDropship
                    ? (`NCC: ${item._supplierLocation || item._supplierName || 'Sang tay'}`).slice(0, 100)
                    : itemWh.name;
                item._resolvedWhId = whId;
                const warType = (item.warranty_type === 'NO_WARRANTY') ? 'NO_WARRANTY' : 'STANDARD';
                const warMonths = resolveWarrantyMonths(prodName, item.warranty_months, warType);
                const lockedCost = item._resolvedCostPrice || 0;
                const lockedVat = Number.isFinite(item._resolvedVatRate) ? item._resolvedVatRate : 10;
                itemValues.push(`($${pIdx}, $${pIdx+1}, $${pIdx+2}, $${pIdx+3}, $${pIdx+4}, $${pIdx+5}, $${pIdx+6}, $${pIdx+7}, $${pIdx+8}, $${pIdx+9}, $${pIdx+10}, $${pIdx+11}, $${pIdx+12}, $${pIdx+13}, $${pIdx+14}, $${pIdx+15}, $${pIdx+16}, $${pIdx+17}, $${pIdx+18})`);
                itemParams.push(
                    orderId, item.product_id, qty, price, itemTotal, serial, note, sku, prodName, whId, whName, warType, warMonths,
                    lockedCost, item._sourceType || 'WAREHOUSE', item._supplierId || null, item._supplierName || '', item._supplierLocation || '', lockedVat
                );
                pIdx += 19;
            }
            await client.query(
                `INSERT INTO order_items (order_id, product_id, quantity, price, total, serial_number, note, sku, product_name, warehouse_id, warehouse_name, warranty_type, warranty_months, cost_price, source_type, supplier_id, supplier_name, supplier_location, vat_rate) VALUES ${itemValues.join(', ')}`,
                itemParams
            );

            // Ghi nhận Serial vào hệ thống bảo hành (Tự động kích hoạt ngay ngày bán hàng)
            for (let item of items) {
                const serialStr = (item.serial_number || '').trim();
                const warType = (item.warranty_type === 'NO_WARRANTY') ? 'NO_WARRANTY' : 'STANDARD';
                const warMonths = resolveWarrantyMonths(item.product_name, item.warranty_months, warType);
                if (serialStr) {
                    const rawSerials = splitSerialNumbers(serialStr);
                    for (const sn of rawSerials) {
                        try {
                            if (warType === 'NO_WARRANTY') {
                                await client.query(`
                                    INSERT INTO warranties (serial_number, sku, customer_name, customer_phone, warranty_months, activated_at, product_id, status, notes, order_id, order_code)
                                    VALUES ($1, (SELECT sku FROM products WHERE id = $2), $3, $4, 0, NOW(), $2, 'NO_WARRANTY', 'Bán giá sỉ không bảo hành - Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ', $5, $6)
                                    ON CONFLICT (serial_number) DO UPDATE
                                    SET status = 'NO_WARRANTY', warranty_months = 0, notes = 'Bán giá sỉ không bảo hành - Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ', order_id = EXCLUDED.order_id, order_code = EXCLUDED.order_code, customer_name = COALESCE(EXCLUDED.customer_name, warranties.customer_name), customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), warranties.customer_phone)
                                `, [sn, item.product_id, customer_name || 'Khách Lẻ', req.body.customer_phone || '', orderId, order_code]);
                            } else {
                                await client.query(`
                                    INSERT INTO warranties (serial_number, sku, customer_name, customer_phone, warranty_months, activated_at, product_id, status, order_id, order_code)
                                    VALUES ($1, (SELECT sku FROM products WHERE id = $2), $3, $4, $5, NOW(), $2, 'ACTIVE', $6, $7)
                                    ON CONFLICT (serial_number) DO UPDATE
                                    SET customer_name = COALESCE(EXCLUDED.customer_name, warranties.customer_name),
                                        customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), warranties.customer_phone),
                                        sku = COALESCE(EXCLUDED.sku, warranties.sku),
                                        product_id = COALESCE(EXCLUDED.product_id, warranties.product_id),
                                        warranty_months = EXCLUDED.warranty_months,
                                        status = COALESCE(warranties.status, 'ACTIVE'),
                                        order_id = COALESCE(EXCLUDED.order_id, warranties.order_id),
                                        order_code = COALESCE(EXCLUDED.order_code, warranties.order_code)
                                `, [sn, item.product_id, customer_name || 'Khách Lẻ', req.body.customer_phone || '', warMonths, orderId, order_code]);
                            }
                        } catch(wErr) {
                            console.warn(`[Warranties] Lỗi ghi nhận serial ${sn}:`, wErr.message);
                        }
                    }
                }
            }

            // Trừ kho chuẩn xác theo từng nguồn xuất:
            // - Kho chi nhánh: trừ thẳng vào đúng kho chi nhánh (cho phép âm)
            // - Bán sang tay Kho NCC: trừ vào tồn sẵn có của đúng NCC trong supplier_stocks, KHÔNG trừ Kho Thực công ty!
            for (let item of items.filter(i => i.product_id)) {
                const qty = parseFloat(item.quantity) || 1;
                if (item._sourceType === 'SUPPLIER_DROPSHIP') {
                    try {
                        await warehousePricing.adjustSupplierDropshipStock(client, item.product_id, {
                            supplierId: item._supplierId,
                            supplierName: item._supplierName,
                            supplierLocation: item._supplierLocation
                        }, -qty);
                    } catch (supErr) {
                        console.error(`[Supplier Stock] Lỗi trừ tồn NCC sp ${item.product_id}:`, supErr.message);
                    }
                } else {
                    const targetWhId = item._resolvedWhId || item.warehouse_id || branchWh.id;
                    try {
                        await fifoInventory.adjustProductStock(client, item.product_id, -qty, targetWhId);
                    } catch (stkErr) {
                        console.error(`[Stock] Lỗi trừ kho sản phẩm ${item.product_id} tại kho ${targetWhId}:`, stkErr.message);
                    }
                }
            }
        }

        // TỰ ĐỘNG ĐỒNG BỘ TIỀN THANH TOÁN / CỌC VÀO SỔ NỢ (debt_transactions)
        if (finalPaid > 0) {
            const pMethod = (fundSource === 'TIEN_MAT_QUY' || fundSource === 'Tiền Mặt') ? 'Tiền Mặt' : 'Chuyển Khoản';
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
                    'TT-' + order_code,
                    customer_id || null,
                    customer_name || 'Khách Lẻ',
                    finalPaid,
                    pMethod,
                    fundSource || 'TK_CONG_TY',
                    `Thanh toán / Cọc đơn hàng ${order_code}`,
                    orderId,
                    order_code,
                    req.user?.full_name || req.user?.username || 'Hệ Thống'
                ]);
            } catch (dtErr) {
                console.warn('Lỗi ghi nhận debt_transactions khi tạo đơn:', dtErr.message);
            }
        }

        // TỰ ĐỘNG ĐỒNG BỘ CÔNG NỢ & DOANH SỐ VỀ CRM NGAY KHI TẠO ĐƠN (Khớp 100% Sổ Nợ)
        if (customer_id) {
            await syncCustomerBalance(client, customer_id);
        }

        // TỰ ĐỘNG ĐỒNG BỘ CHI PHÍ SANG SỔ QUỸ KẾ TOÁN (cash_transactions)
        if (shouldSync && totalOrderCosts > 0) {
            const pMethod = (fundSource === 'TIEN_MAT_QUY' || fundSource === 'Tiền Mặt') ? 'Tiền Mặt' : 'Chuyển Khoản';
            const custDisplay = customer_name || 'Khách Lẻ';

            if (shipFee > 0) {
                await client.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                    VALUES ($1, 'CHI', 'Đơn vị vận chuyển', $2, $3, 'Phí vận chuyển giao hàng', 'KHONG_HOA_DON', $4, $5, $6, $7, 'SHIPPING', NOW())
                `, ['PC-VC-' + order_code, shipFee, pMethod, fundSource, `Cước vận chuyển đơn hàng ${order_code} (${custDisplay})`, orderId, order_code]);
            }
            if (stnFee > 0) {
                await client.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                    VALUES ($1, 'CHI', 'Xe trung chuyển chành', $2, $3, 'Phí gửi hàng ra chành', 'KHONG_HOA_DON', $4, $5, $6, $7, 'STATION', NOW())
                `, ['PC-CH-' + order_code, stnFee, pMethod, fundSource, `Phí gửi hàng ra chành xe cho đơn ${order_code} (${custDisplay})`, orderId, order_code]);
            }
            if (packFee > 0) {
                await client.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                    VALUES ($1, 'CHI', 'Đóng gói / Pallet', $2, $3, 'Phí đóng gói hàng hóa', 'KHONG_HOA_DON', $4, $5, $6, $7, 'PACKAGING', NOW())
                `, ['PC-DG-' + order_code, packFee, pMethod, fundSource, `Phí đóng gói pallet, kiện gỗ cho đơn ${order_code} (${custDisplay})`, orderId, order_code]);
            }
            if (handFee > 0) {
                await client.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                    VALUES ($1, 'CHI', 'Đội bốc xếp / Xe cẩu', $2, $3, 'Phí bốc xếp & nâng hạ', 'KHONG_HOA_DON', $4, $5, $6, $7, 'HANDLING', NOW())
                `, ['PC-BX-' + order_code, handFee, pMethod, fundSource, `Phí bốc vác, nâng hạ thiết bị cho đơn ${order_code} (${custDisplay})`, orderId, order_code]);
            }
            if (othFee > 0) {
                await client.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                    VALUES ($1, 'CHI', 'Chi phí khác', $2, $3, 'Chi phí phụ trợ đơn hàng', 'KHONG_HOA_DON', $4, $5, $6, $7, 'OTHER', NOW())
                `, ['PC-KP-' + order_code, othFee, pMethod, fundSource, `${othNote || 'Chi phí ngoài'} cho đơn hàng ${order_code} (${custDisplay})`, orderId, order_code]);
            }
        }

        await client.query('COMMIT');

        // Đồng bộ tự động sang PO mua Hội sở + Đơn Đang Xử Lý tại Hội sở nếu là đơn Lệnh Xuất ở Công ty con
        try {
            if (req.company && !req.company.is_hq) {
                await intercompanyOrder.syncSubsidiaryOrderToHq({
                    subPool: pool,
                    subCompany: req.company,
                    orderId: orderId,
                    actorUser: req.user
                });
            }
        } catch (icErr) {
            console.error('[IntercompanyOrder] POST /orders sync error:', icErr.message);
        }

        // Phát thông báo thời gian thực khi có Đơn Hàng Mới
        try {
            const notificationService = require('../services/notification.service');
            const senderName = req.user ? (req.user.full_name || req.user.username) : 'Nhân viên kinh doanh';
            const fmtAmount = new Intl.NumberFormat('vi-VN').format(finalTotal || 0);
            notificationService.createNotification({
                type: 'ORDER',
                title: `📦 Đơn hàng mới: ${order_code}`,
                body: `Khách: ${customer_name || 'Khách lẻ'} • Tổng: ${fmtAmount} đ • Tạo bởi: ${senderName}`,
                link: `#order-history?order_id=${orderId}`,
                sender_id: req.user ? req.user.id : null,
                sender_name: senderName,
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'WAREHOUSE', 'KE_TOAN'],
                data: {
                    order_id: orderId,
                    order_code: order_code,
                    customer_name: customer_name || 'Khách lẻ',
                    total_amount: finalTotal
                }
            }).catch(e => console.error('Notification error on order:', e.message));
        } catch (notifErr) {
            console.warn('⚠️ Lỗi gửi thông báo đơn hàng:', notifErr.message);
        }

        res.json({
            success: true,
            orderId,
            order_code,
            // Kết quả đối chiếu chính sách giá để giao diện hiển thị cảnh báo
            pricing_audit: {
                tier: priceAuditResult.tier,
                tier_name: priceAuditResult.tier_name,
                tier_assumed: priceAuditResult.tier_assumed,
                override_count: priceAuditResult.override_count || 0,
                overrides: priceAuditResult.overrides || [],
                requires_approval: !!priceAuditResult.requires_approval,
                below_cost_lines: priceAuditResult.below_cost_lines || [],
                total_loss: priceAuditResult.total_loss || 0
            }
        });
    } catch (err) { 
        await client.query('ROLLBACK'); 
        res.status(500).json({ success: false, error: err.message }); 
    } finally { client.release(); }
});

// PUT: CẬP NHẬT CHI TIẾT ĐƠN HÀNG (Đồng bộ tồn kho chuẩn xác theo từng Kho chi nhánh)
router.put('/:id', async (req, res) => {
    await intercompanyOrder.ensureDeliveryModeColumn(pool);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const scope = getOrderAccessScope(req);
        if (scope.isKeeperRole) {
            await client.query('ROLLBACK');
            return res.status(403).json({ success: false, error: '⛔ Tài khoản Kho Vận chỉ được phép thao tác qua cổng Lệnh Xuất Kho!' });
        }
        const whConfig = await loadWarehousesConfig(client);

        const { 
            delivery_company, carrier_address, driver_name, vehicle_plate, license_plate, 
            recipient_name, recipient_phone, shipping_note,
            notes, paid_amount, status, payment_method, 
            items, cancel_reason, refund_amount,
            customer_id, customer_name, customer_phone, customer_address,
            shipping_fee, station_fee, packaging_fee, handling_fee, other_fee, other_fee_note,
            discount_amount, points_discount, cost_fund_source, sync_accounting,
            fee_payer, intercompany_delivery_mode, edit_reason
        } = req.body;
        
        const oldOrderRes = await client.query('SELECT * FROM orders WHERE id=$1', [req.params.id]);
        if (oldOrderRes.rows.length === 0) throw new Error('Không tìm thấy đơn hàng');
        const oldOrder = oldOrderRes.rows[0];
        const oldStatus = oldOrder.status;
        const custId = oldOrder.customer_id;
        const orderCode = oldOrder.order_code;

        // CHẶN CHỈNH SỬA ĐƠN HÀNG ĐÃ HOÀN THÀNH (COMPLETED) ĐỐI VỚI NHÂN SỰ THƯỜNG — RIÊNG ADMIN ĐƯỢC PHÉP SỬA VÀ TỰ ĐỘNG GHI NHẬT KÝ ĐÃ CHỈNH GIÁ VÀO SỔ NỢ KẾ TOÁN
        const isAdminCompletedEdit = (oldStatus === 'COMPLETED' && canEditCompletedOrder(req));
        let completedOldSnapshot = null;
        if (oldStatus === 'COMPLETED' && !isAdminCompletedEdit) {
            if (status === 'RETURNED') {
                await client.query("UPDATE orders SET status = 'RETURNED' WHERE id = $1", [parseInt(req.params.id, 10)]);
                await client.query("DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(req.params.id)]);
                if (custId) await syncCustomerBalance(client, custId);
                await client.query('COMMIT');
                return res.json({ success: true, message: 'Đã chuyển đơn hàng sang trạng thái Trả Hàng (QC).' });
            }
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false,
                code: 'ORDER_COMPLETED_LOCKED',
                error: '⛔ ĐƠN HÀNG ĐÃ HOÀN THÀNH: Chỉ Admin / Giám Đốc mới có quyền chỉnh sửa đơn hoàn thành. Mọi khoản thu công nợ vui lòng nhập bên Sổ Nợ Kế Toán.'
            });
        }
        if (isAdminCompletedEdit) {
            const oldItemsSnapRes = await client.query(
                `SELECT id, product_id, sku, product_name, quantity, price, total FROM order_items WHERE order_id = $1 ORDER BY id ASC`,
                [parseInt(req.params.id, 10)]
            );
            completedOldSnapshot = {
                total_amount: Math.round(parseSafeNum(oldOrder.total_amount)),
                subtotal_amount: Math.round(parseSafeNum(oldOrder.subtotal_amount)),
                discount_amount: Math.round(parseSafeNum(oldOrder.discount_amount) + parseSafeNum(oldOrder.points_discount)),
                items: oldItemsSnapRes.rows || []
            };
        }

        const shipFee = shipping_fee !== undefined ? parseSafeNum(shipping_fee) : parseSafeNum(oldOrder.shipping_fee);
        const stnFee = station_fee !== undefined ? parseSafeNum(station_fee) : parseSafeNum(oldOrder.station_fee);
        const packFee = packaging_fee !== undefined ? parseSafeNum(packaging_fee) : parseSafeNum(oldOrder.packaging_fee);
        const handFee = handling_fee !== undefined ? parseSafeNum(handling_fee) : parseSafeNum(oldOrder.handling_fee);
        const othFee = other_fee !== undefined ? parseSafeNum(other_fee) : parseSafeNum(oldOrder.other_fee);
        const othNote = other_fee_note !== undefined ? (other_fee_note || '').trim() : (oldOrder.other_fee_note || '');
        const discAmount = discount_amount !== undefined ? parseSafeNum(discount_amount) : parseSafeNum(oldOrder.discount_amount);
        const ptsDiscount = points_discount !== undefined ? parseSafeNum(points_discount) : parseSafeNum(oldOrder.points_discount);
        const fundSource = cost_fund_source !== undefined ? cost_fund_source : (oldOrder.cost_fund_source || 'TIEN_MAT_QUY');
        const shouldSync = sync_accounting !== undefined ? Boolean(sync_accounting) : (oldOrder.sync_accounting !== false);

        const finalCustomerId = customer_id !== undefined ? (customer_id ? parseInt(customer_id, 10) : null) : (oldOrder.customer_id || null);
        const finalCustomerName = customer_name ? customer_name.trim() : (oldOrder.customer_name || 'Khách Lẻ');
        const finalCustomerPhone = customer_phone !== undefined ? customer_phone.trim() : (oldOrder.customer_phone || '');
        const finalCustomerAddress = customer_address !== undefined ? customer_address.trim() : (oldOrder.customer_address || '');
        const finalDeliveryCompany = delivery_company !== undefined ? delivery_company : (oldOrder.delivery_company || '');
        const finalCarrierAddress = carrier_address !== undefined ? carrier_address.trim() : (oldOrder.carrier_address || '');
        const finalDriverName = driver_name !== undefined ? driver_name : (oldOrder.driver_name || '');
        const finalVehiclePlate = vehicle_plate !== undefined ? vehicle_plate.trim() : (oldOrder.vehicle_plate || '');
        const finalRecipientName = recipient_name !== undefined ? recipient_name.trim() : (oldOrder.recipient_name || '');
        const finalRecipientPhone = recipient_phone !== undefined ? recipient_phone.trim() : (oldOrder.recipient_phone || '');
        const finalLicensePlate = license_plate !== undefined ? license_plate : (oldOrder.license_plate || '');
        const finalShippingNote = shipping_note !== undefined ? shipping_note.trim() : (oldOrder.shipping_note || '');
        const finalDeliveryMode = intercompany_delivery_mode !== undefined
            ? intercompanyOrder.normalizeDeliveryMode(intercompany_delivery_mode)
            : intercompanyOrder.normalizeDeliveryMode(oldOrder.intercompany_delivery_mode);
        const finalPaidAmount = paid_amount !== undefined ? parseSafeNum(paid_amount) : parseSafeNum(oldOrder.paid_amount);
        const finalStatus = status || oldStatus || 'PENDING';
        const finalPaymentMethod = payment_method || oldOrder.payment_method || 'TIỀN MẶT';
        let beforeCustDebt = 0;
        if (finalCustomerId && customerDebt.isActuallyShippedStatus(finalStatus)) {
            const beforeDetail = await customerDebt.calculatePartnerBalanceDetail(client, finalCustomerId);
            beforeCustDebt = beforeDetail.currentDebt;
        }
        let newSubtotal = 0;
        let newCogs = 0;
        let finalOrderWhId = req.body.warehouse_id || oldOrder.warehouse_id || null;
        let finalOrderWhName = req.body.warehouse_name || oldOrder.warehouse_name || null;
        let markDispatchConfirmed = Boolean(req.body.warehouse_dispatch_confirmed);

        if (items && Array.isArray(items)) {
            const orderIdInt = parseInt(req.params.id, 10);
            const fallbackOrderWhId = oldOrder.warehouse_id || whConfig.defaultWh.id;
            
            // 1. Kiểm tra chênh lệch số lượng mặt hàng theo TỪNG KHO CHI NHÁNH (WAREHOUSE) và từng KHO NCC (SUPPLIER_DROPSHIP)
            const oldItemsRes = await client.query(
                "SELECT id, product_id, quantity, COALESCE(cost_price, 0) as cost_price, vat_rate, warehouse_id, warehouse_name, COALESCE(source_type, 'WAREHOUSE') as source_type, supplier_id, COALESCE(supplier_name, '') as supplier_name, COALESCE(supplier_location, '') as supplier_location FROM order_items WHERE order_id = $1",
                [orderIdInt]
            );
            const oldItemById = new Map();
            const oldWhByPid = new Map();
            const oldCostByKey = new Map();
            const oldCostByPid = new Map();
            const oldVatByPid = new Map();
            const pidHadExplicitWh = new Set();
            const oldQtyMap = {};
            const oldDropshipItems = [];
            for (const oldItem of oldItemsRes.rows) {
                if (oldItem.id) oldItemById.set(String(oldItem.id), oldItem);
                const pid = parseInt(oldItem.product_id, 10);
                if (pid && oldItem.vat_rate !== null && oldItem.vat_rate !== undefined && !oldVatByPid.has(pid)) {
                    oldVatByPid.set(pid, Number(oldItem.vat_rate));
                }
                const oldCost = parseSafeNum(oldItem.cost_price);
                if (pid && oldCost > 0) {
                    const srcKey = `${pid}__${oldItem.source_type || 'WAREHOUSE'}__${oldItem.warehouse_id || fallbackOrderWhId}`;
                    if (!oldCostByKey.has(srcKey)) oldCostByKey.set(srcKey, oldCost);
                    if (!oldCostByPid.has(pid)) oldCostByPid.set(pid, oldCost);
                }
                if (oldItem.source_type === 'SUPPLIER_DROPSHIP') {
                    if (pid && oldStatus !== 'CANCELLED' && oldStatus !== 'RETURNED') {
                        oldDropshipItems.push(oldItem);
                    }
                    continue;
                }
                if (pid && (oldItem.warehouse_id || oldOrder.warehouse_id)) {
                    pidHadExplicitWh.add(pid);
                }
                const whId = oldItem.warehouse_id || fallbackOrderWhId;
                if (pid && !oldWhByPid.has(pid)) oldWhByPid.set(pid, whId);
                if (pid && oldStatus !== 'CANCELLED' && oldStatus !== 'RETURNED') {
                    const key = `${pid}__${whId}`;
                    oldQtyMap[key] = (oldQtyMap[key] || 0) + (parseFloat(oldItem.quantity) || 0);
                }
            }

            // Chuẩn hóa kho xuất / nguồn NCC sang tay cho từng dòng hàng mới
            for (const it of items) {
                const pid = parseInt(it.product_id, 10);
                const prevRow = it.id ? oldItemById.get(String(it.id)) : null;
                const isDropship = String(it.source_type || prevRow?.source_type || '').toUpperCase() === 'SUPPLIER_DROPSHIP'
                    || String(it.warehouse_id || '').startsWith('SUP:');
                it._sourceType = isDropship ? 'SUPPLIER_DROPSHIP' : 'WAREHOUSE';
                it._supplierId = it.supplier_id !== undefined ? (parseInt(it.supplier_id, 10) || null) : (prevRow?.supplier_id || null);
                it._supplierName = it.supplier_name !== undefined ? String(it.supplier_name || '').trim() : String(prevRow?.supplier_name || '').trim();
                it._supplierLocation = it.supplier_location !== undefined ? String(it.supplier_location || '').trim() : String(prevRow?.supplier_location || '').trim();

                const prevEffectiveWhId = prevRow?.warehouse_id || (pid ? oldWhByPid.get(pid) : null) || fallbackOrderWhId;
                const rawWhId = isDropship ? fallbackOrderWhId : (it.warehouse_id || prevEffectiveWhId);
                const whInfo = resolveWarehouseInfo(whConfig, rawWhId, isDropship ? null : (it.warehouse_name || prevRow?.warehouse_name));
                it._resolvedWhId = whInfo.id;
                it._resolvedWhName = isDropship
                    ? (`NCC: ${it._supplierLocation || it._supplierName || 'Sang tay'}`).slice(0, 100)
                    : whInfo.name;
                if (!isDropship && it.warehouse_id && (String(whInfo.id) !== String(prevEffectiveWhId) || !prevRow?.warehouse_id)) {
                    markDispatchConfirmed = true;
                }
            }

            const uniqueResolvedWhIds = [...new Set(items.filter(it => it._sourceType !== 'SUPPLIER_DROPSHIP').map(it => it._resolvedWhId).filter(Boolean))];
            const uniqueResolvedWhNames = [...new Set(items.map(it => it._resolvedWhName).filter(Boolean))];
            if (uniqueResolvedWhIds.length > 0) {
                finalOrderWhId = uniqueResolvedWhIds[0];
                finalOrderWhName = uniqueResolvedWhNames.join(' + ');
            } else if (uniqueResolvedWhNames.length > 0) {
                finalOrderWhName = uniqueResolvedWhNames.join(' + ');
            }

            const newQtyMap = {};
            const newDropshipItems = [];
            if (finalStatus !== 'CANCELLED' && finalStatus !== 'RETURNED') {
                for (const it of items) {
                    const pid = parseInt(it.product_id, 10);
                    if (!pid) continue;
                    if (it._sourceType === 'SUPPLIER_DROPSHIP') {
                        newDropshipItems.push(it);
                    } else {
                        const key = `${pid}__${it._resolvedWhId}`;
                        newQtyMap[key] = (newQtyMap[key] || 0) + (parseSafeNum(it.quantity) || 1);
                    }
                }
            }

            // Hoàn & trừ lại tồn Kho NCC cho các dòng bán sang tay (nếu có)
            for (const oldDs of oldDropshipItems) {
                await warehousePricing.adjustSupplierDropshipStock(client, oldDs.product_id, {
                    supplierId: oldDs.supplier_id,
                    supplierName: oldDs.supplier_name,
                    supplierLocation: oldDs.supplier_location
                }, +(parseFloat(oldDs.quantity) || 0));
            }
            for (const newDs of newDropshipItems) {
                await warehousePricing.adjustSupplierDropshipStock(client, newDs.product_id, {
                    supplierId: newDs._supplierId,
                    supplierName: newDs._supplierName,
                    supplierLocation: newDs._supplierLocation
                }, -(parseSafeNum(newDs.quantity) || 1));
            }

            // Điều chỉnh tồn kho CHỈ THEO CHÊNH LỆCH THỰC TẾ (Delta) ĐÚNG TỪNG KHO
            // Nếu tổng SL của sản phẩm không đổi (chỉ đổi kho / tách kho), dùng transferProductStockBetweenWarehouses để bảo toàn lô FIFO & tổng tồn
            const allKeys = new Set([...Object.keys(oldQtyMap), ...Object.keys(newQtyMap)]);
            const keysByPid = new Map();
            for (const key of allKeys) {
                const [pidStr] = key.split('__');
                const pid = parseInt(pidStr, 10);
                if (!pid) continue;
                if (!keysByPid.has(pid)) keysByPid.set(pid, []);
                keysByPid.get(pid).push(key);
            }
            for (const [pid, pKeys] of keysByPid.entries()) {
                let totalOld = 0;
                let totalNew = 0;
                const releasedFromWh = [];
                const addedToWh = [];
                for (const key of pKeys) {
                    const [, whId] = key.split('__');
                    const oQ = oldQtyMap[key] || 0;
                    const nQ = newQtyMap[key] || 0;
                    totalOld += oQ;
                    totalNew += nQ;
                    if (oQ > nQ) releasedFromWh.push({ whId, qty: oQ - nQ });
                    else if (nQ > oQ) addedToWh.push({ whId, qty: nQ - oQ });
                }

                if (Math.abs(totalOld - totalNew) < 1e-6 && totalOld > 0) {
                    // Tổng số lượng giữ nguyên -> chỉ điều chuyển kho (nếu đơn cũ đã có gán kho tường minh)
                    if (pidHadExplicitWh.has(pid)) {
                        let rIdx = 0;
                        let aIdx = 0;
                        while (rIdx < releasedFromWh.length && aIdx < addedToWh.length) {
                            const r = releasedFromWh[rIdx];
                            const a = addedToWh[aIdx];
                            const moveQty = Math.min(r.qty, a.qty);
                            if (moveQty > 0 && r.whId !== a.whId) {
                                await fifoInventory.transferProductStockBetweenWarehouses(client, pid, r.whId, a.whId, moveQty);
                            }
                            r.qty -= moveQty;
                            a.qty -= moveQty;
                            if (r.qty <= 1e-6) rIdx++;
                            if (a.qty <= 1e-6) aIdx++;
                        }
                    }
                } else {
                    // Ưu tiên cộng hoàn trả kho cũ (delta > 0) trước rồi mới trừ kho mới (delta < 0)
                    // để tránh việc tạm thời trừ lẹm sang Tồn NCC khi đổi kho kèm đổi số lượng
                    for (const key of pKeys) {
                        const [, whId] = key.split('__');
                        const oldQ = oldQtyMap[key] || 0;
                        const newQ = newQtyMap[key] || 0;
                        const delta = oldQ - newQ;
                        if (delta > 0) {
                            await fifoInventory.adjustProductStock(client, pid, +delta, whId);
                        }
                    }
                    for (const key of pKeys) {
                        const [, whId] = key.split('__');
                        const oldQ = oldQtyMap[key] || 0;
                        const newQ = newQtyMap[key] || 0;
                        const delta = oldQ - newQ;
                        if (delta < 0) {
                            await fifoInventory.adjustProductStock(client, pid, -Math.abs(delta), whId);
                        }
                    }
                }
            }

            // 2. Xóa các dòng order_items cũ để ghi nhận danh sách thiết bị mới cập nhật
            await client.query("DELETE FROM order_items WHERE order_id = $1", [orderIdInt]);

            // 3. Chèn các mặt hàng mới (Bảo toàn tuyệt đối warehouse_id, warehouse_name & giá vốn chốt lịch sử cost_price)
            for(let i of items) {
                const qty = parseSafeNum(i.quantity) || 1;
                const price = parseSafeNum(i.price);
                const itemTotal = qty * price;
                newSubtotal += itemTotal;

                const prevRow = i.id ? oldItemById.get(String(i.id)) : null;
                const pid = parseInt(i.product_id, 10);
                const sourceChanged = prevRow && (
                    String(prevRow.source_type || 'WAREHOUSE') !== String(i._sourceType || 'WAREHOUSE') ||
                    (i._sourceType === 'SUPPLIER_DROPSHIP' && String(prevRow.supplier_id || '') !== String(i._supplierId || ''))
                );
                const prevKey = pid ? `${pid}__${i._sourceType || 'WAREHOUSE'}__${i._resolvedWhId || fallbackOrderWhId}` : '';
                const lockedPrevCost = sourceChanged
                    ? 0
                    : (parseSafeNum(prevRow?.cost_price)
                        || (prevKey ? (oldCostByKey.get(prevKey) || 0) : 0)
                        || (pid ? (oldCostByPid.get(pid) || 0) : 0));

                // Ưu tiên tuyệt đối giá vốn lịch sử đã chốt trên đơn; chỉ đọc giá vốn danh mục khi thêm SP mới / đổi nguồn NCC / dòng cũ chưa có giá vốn
                let impPrice = lockedPrevCost > 0
                    ? lockedPrevCost
                    : (parseSafeNum(i.cost_price) || parseSafeNum(i.import_price));
                if (!impPrice && i.product_id) {
                    const prodDb = (pool && pool.hq) ? pool.hq : client;
                    const pRes = await prodDb.query(
                        "SELECT import_price, wholesale_price, retail_price, price_2, price_3, price_4, price_5, price_6, warehouse_prices, supplier_stocks FROM products WHERE id = $1",
                        [i.product_id]
                    );
                    if (pRes.rows.length > 0) {
                        const eff = warehousePricing.resolveProductEffectivePricing(pRes.rows[0], {
                            warehouseId: i._resolvedWhId,
                            sourceType: i._sourceType,
                            supplierId: i._supplierId,
                            supplierName: i._supplierName,
                            supplierLocation: i._supplierLocation
                        });
                        const isBranchOrder = Boolean(req.company && !req.company.is_hq);
                        const branchCostTier = isBranchOrder
                            ? ((Number(req.company.cost_price_tier) >= 2 && Number(req.company.cost_price_tier) <= 6)
                                ? Number(req.company.cost_price_tier)
                                : 6)
                            : null;
                        const branchTierPrice = branchCostTier ? Math.max(0, Math.round(parseFloat(pRes.rows[0][`price_${branchCostTier}`]) || 0)) : 0;
                        impPrice = isBranchOrder
                            ? (branchTierPrice || parseSafeNum(i.cost_price) || 0)
                            : (parseSafeNum(eff.import_price) || parseSafeNum(pRes.rows[0].import_price));
                        if (!impPrice || impPrice <= 0) {
                            const ws = parseSafeNum(pRes.rows[0].wholesale_price);
                            if (!isBranchOrder && ws > 0) {
                                impPrice = Math.round(ws * 0.90);
                            } else if (price > 0) {
                                impPrice = Math.round(price * 0.88);
                            } else if (parseSafeNum(pRes.rows[0].retail_price) > 0) {
                                impPrice = Math.round(parseSafeNum(pRes.rows[0].retail_price) * 0.80);
                            }
                        }
                    }
                }
                if (!impPrice && price > 0) {
                    impPrice = Math.round(price * 0.88);
                }
                impPrice = Math.round(impPrice);
                newCogs += qty * impPrice;

                // Bảo toàn thuế suất VAT lịch sử đã chốt trên dòng đơn (không bị nhảy theo danh mục mới khi sửa đơn cũ)
                let lockedItemVat = (prevRow && prevRow.vat_rate !== null && prevRow.vat_rate !== undefined && !isNaN(Number(prevRow.vat_rate)))
                    ? Number(prevRow.vat_rate)
                    : ((pid && oldVatByPid.has(pid)) ? oldVatByPid.get(pid) : null);
                if (lockedItemVat === null && i.vat_rate !== undefined && i.vat_rate !== null && i.vat_rate !== '' && !isNaN(Number(i.vat_rate))) {
                    lockedItemVat = Number(i.vat_rate);
                }
                if (lockedItemVat === null && i.product_id) {
                    const prodDb = (pool && pool.hq) ? pool.hq : client;
                    const pvRes = await prodDb.query("SELECT vat_rate FROM products WHERE id = $1 LIMIT 1", [i.product_id]);
                    if (pvRes.rows.length > 0 && pvRes.rows[0].vat_rate !== null && pvRes.rows[0].vat_rate !== undefined) {
                        lockedItemVat = Number(pvRes.rows[0].vat_rate);
                    }
                }
                if (lockedItemVat === null || isNaN(lockedItemVat)) {
                    lockedItemVat = (oldOrder.vat_policy_rate !== null && oldOrder.vat_policy_rate !== undefined && !isNaN(Number(oldOrder.vat_policy_rate)))
                        ? Number(oldOrder.vat_policy_rate)
                        : 10;
                }

                const warType = (i.warranty_type === 'NO_WARRANTY') ? 'NO_WARRANTY' : 'STANDARD';
                const warMonths = resolveWarrantyMonths(i.product_name, i.warranty_months, warType);

                await client.query(
                    "INSERT INTO order_items (order_id, product_id, quantity, price, total, serial_number, note, sku, product_name, warehouse_id, warehouse_name, warranty_type, warranty_months, cost_price, source_type, supplier_id, supplier_name, supplier_location, vat_rate) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)", 
                    [orderIdInt, i.product_id, qty, price, itemTotal, i.serial_number || '', (i.note || '').trim(), i.sku || null, i.product_name || null, i._resolvedWhId, i._resolvedWhName, warType, warMonths, impPrice, i._sourceType || 'WAREHOUSE', i._supplierId || null, i._supplierName || '', i._supplierLocation || '', lockedItemVat]
                );

                // Tự động đồng bộ bảo hành theo gói (Chính hãng hoặc Bán sỉ không bảo hành), ngày kích hoạt chuẩn theo ngày lên đơn
                if (i.serial_number && String(i.serial_number).trim() !== '') {
                    const rawSerials = splitSerialNumbers(i.serial_number);
                    const orderSaleDate = oldOrder.created_at || new Date();
                    for (const sn of rawSerials) {
                        if (warType === 'NO_WARRANTY') {
                            await client.query(`
                                INSERT INTO warranties (serial_number, sku, customer_name, customer_phone, warranty_months, activated_at, product_id, status, notes, order_id, order_code) 
                                VALUES (
                                    $1, 
                                    (SELECT sku FROM products WHERE id = $2), 
                                    $3, 
                                    $4,
                                    0, 
                                    $5, 
                                    $2, 
                                    'NO_WARRANTY',
                                    'Bán giá sỉ không bảo hành - Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ',
                                    $6,
                                    $7
                                )
                                ON CONFLICT (serial_number) DO UPDATE
                                SET customer_name = COALESCE(EXCLUDED.customer_name, warranties.customer_name),
                                    customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), warranties.customer_phone),
                                    sku = COALESCE(EXCLUDED.sku, warranties.sku),
                                    product_id = COALESCE(EXCLUDED.product_id, warranties.product_id),
                                    activated_at = EXCLUDED.activated_at,
                                    status = 'NO_WARRANTY',
                                    warranty_months = 0,
                                    notes = 'Bán giá sỉ không bảo hành - Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ',
                                    order_id = EXCLUDED.order_id,
                                    order_code = EXCLUDED.order_code
                            `, [sn, i.product_id, finalCustomerName, finalCustomerPhone, orderSaleDate, orderIdInt, oldOrder.order_code]);
                        } else {
                            await client.query(`
                                INSERT INTO warranties (serial_number, sku, customer_name, customer_phone, warranty_months, activated_at, product_id, status, order_id, order_code) 
                                VALUES (
                                    $1, 
                                    (SELECT sku FROM products WHERE id = $2), 
                                    $3, 
                                    $4,
                                    $5, 
                                    $6, 
                                    $2, 
                                    'ACTIVE',
                                    $7,
                                    $8
                                )
                                ON CONFLICT (serial_number) DO UPDATE
                                SET customer_name = COALESCE(EXCLUDED.customer_name, warranties.customer_name),
                                    customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), warranties.customer_phone),
                                    sku = COALESCE(EXCLUDED.sku, warranties.sku),
                                    product_id = COALESCE(EXCLUDED.product_id, warranties.product_id),
                                    activated_at = EXCLUDED.activated_at,
                                    warranty_months = EXCLUDED.warranty_months,
                                    status = COALESCE(warranties.status, 'ACTIVE'),
                                    order_id = COALESCE(EXCLUDED.order_id, warranties.order_id),
                                    order_code = COALESCE(EXCLUDED.order_code, warranties.order_code)
                            `, [sn, i.product_id, finalCustomerName, finalCustomerPhone, warMonths, orderSaleDate, orderIdInt, oldOrder.order_code]);
                        }
                    }
                }
            }
        } else {
            newSubtotal = parseSafeNum(oldOrder.subtotal_amount) || parseSafeNum(oldOrder.total_amount) || 0;
            newCogs = parseSafeNum(oldOrder.cost_of_goods) || 0;
        }

        const finalFeePayer = (fee_payer !== undefined) 
            ? ((fee_payer === 'CUSTOMER') ? 'CUSTOMER' : 'SHOP') 
            : (oldOrder.fee_payer || 'SHOP');
        const totalOrderCosts = shipFee + stnFee + packFee + handFee + othFee;
        const feeAddition = (finalFeePayer === 'CUSTOMER') ? totalOrderCosts : 0;
        const newTotalAmount = Math.max(0, newSubtotal - discAmount - ptsDiscount + feeAddition);

        newCogs = Math.round(newCogs);
        if (newCogs === 0 && newTotalAmount > 0) {
            newCogs = Math.round(newTotalAmount * 0.88);
        }
        let grossProfit = Math.round(newTotalAmount - newCogs);
        const netProfit = Math.round((finalFeePayer === 'CUSTOMER') ? (Math.max(0, newSubtotal - discAmount - ptsDiscount) - newCogs) : (grossProfit - totalOrderCosts));

        // KỊCH BẢN HỦY ĐƠN: CẬP NHẬT GHI CHÚ & XÓA HOA HỒNG (Đảm bảo hoàn kho chuẩn xác, không bị cộng trùng 2 lần)
        let finalNotes = notes !== undefined ? notes : (oldOrder.notes || '');
        if (oldStatus !== 'CANCELLED' && finalStatus === 'CANCELLED') {
            // Nếu payload không truyền items, hoàn tồn kho dựa trên order_items trong DB
            // (Nếu có truyền items thì logic tính delta ở trên đã tự động hoàn kho chuẩn xác 1 lần duy nhất)
            if (!items || !Array.isArray(items)) {
                const oldItemsRes = await client.query(
                    "SELECT product_id, quantity, warehouse_id, COALESCE(source_type, 'WAREHOUSE') as source_type, supplier_id, supplier_name, supplier_location FROM order_items WHERE order_id = $1",
                    [req.params.id]
                );
                for (let oldItem of oldItemsRes.rows) {
                    if (oldItem.product_id) {
                        const oQty = parseFloat(oldItem.quantity) || 0;
                        if (oldItem.source_type === 'SUPPLIER_DROPSHIP') {
                            await warehousePricing.adjustSupplierDropshipStock(client, oldItem.product_id, {
                                supplierId: oldItem.supplier_id,
                                supplierName: oldItem.supplier_name,
                                supplierLocation: oldItem.supplier_location
                            }, +oQty);
                        } else {
                            const oWhId = oldItem.warehouse_id || oldOrder.warehouse_id || whConfig.defaultWh.id;
                            await fifoInventory.adjustProductStock(client, oldItem.product_id, +oQty, oWhId);
                        }
                    }
                }
            }
            finalNotes = `[HỆ THỐNG]: Đã hoàn lại tồn kho. Lý do hủy: ${cancel_reason || 'Không có'}. Hoàn tiền khách: ${refund_amount || 0}đ.\n` + finalNotes;
            // Xóa khỏi bảng hoa hồng nếu đơn bị hủy
            await client.query("DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(req.params.id)]);
        }

        const isFinalDelivered = customerDebt.isActuallyShippedStatus(finalStatus);
        const isBecomingCompleted = (finalStatus === 'COMPLETED');
        let fallbackSnapshotNotes = oldOrder.quote_notes_snapshot || null;
        if (!fallbackSnapshotNotes) {
            try {
                const qnRes = await client.query("SELECT setting_value FROM system_settings WHERE setting_key = 'quote_notes' LIMIT 1");
                if (qnRes.rows.length > 0 && qnRes.rows[0].setting_value) {
                    fallbackSnapshotNotes = String(qnRes.rows[0].setting_value).trim();
                }
            } catch (_) {}
        }
        const dispatchActorName = markDispatchConfirmed
            ? `${req.user?.full_name || req.user?.username || 'Hội Sở'} (${scope.isAdmin ? 'Quản Trị' : (scope.isBranchSale ? 'Sale CN' : 'Sale Hội Sở')})`
            : (oldOrder.warehouse_dispatched_by || null);
        await client.query(`
            UPDATE orders 
            SET customer_id=$1, customer_name=$2, customer_phone=$3, customer_address=$4,
                delivery_company=$5, driver_name=$6, license_plate=$7, notes=$8, 
                paid_amount=$9, status=$10, payment_method=$11, 
                subtotal_amount=$12, total_amount=$13,
                shipping_fee=$14, station_fee=$15, packaging_fee=$16, handling_fee=$17, other_fee=$18, other_fee_note=$19,
                discount_amount=$20, points_discount=$21, cost_of_goods=$22, gross_profit=$23, net_profit=$24,
                cost_fund_source=$25, sync_accounting=$26,
                carrier_address=$27, recipient_name=$28, recipient_phone=$29, vehicle_plate=$30, shipping_note=$31,
                fee_payer=$32,
                dispatched_at = CASE WHEN $33::boolean THEN COALESCE(dispatched_at, NOW()) ELSE dispatched_at END,
                warehouse_id = COALESCE($34::varchar, warehouse_id),
                warehouse_name = COALESCE($35::varchar, warehouse_name),
                warehouse_dispatch_confirmed = CASE WHEN $36::boolean THEN TRUE ELSE COALESCE(warehouse_dispatch_confirmed, FALSE) END,
                warehouse_dispatched_by = CASE WHEN $36::boolean THEN $37::varchar ELSE warehouse_dispatched_by END,
                warehouse_dispatched_at = CASE WHEN $36::boolean THEN NOW() ELSE warehouse_dispatched_at END,
                intercompany_delivery_mode = $39,
                is_locked = CASE WHEN $40::boolean THEN TRUE ELSE COALESCE(is_locked, FALSE) END,
                locked_at = CASE WHEN $40::boolean THEN COALESCE(locked_at, NOW()) ELSE locked_at END,
                quote_notes_snapshot = COALESCE(NULLIF(quote_notes_snapshot, ''), $41),
                vat_policy_rate = COALESCE(vat_policy_rate, 10)
            WHERE id=$38
        `, [
            finalCustomerId, finalCustomerName, finalCustomerPhone, finalCustomerAddress,
            finalDeliveryCompany, finalDriverName, finalLicensePlate, finalNotes, 
            finalPaidAmount, finalStatus, finalPaymentMethod, 
            newSubtotal, newTotalAmount,
            shipFee, stnFee, packFee, handFee, othFee, othNote,
            discAmount, ptsDiscount, newCogs, grossProfit, netProfit,
            fundSource, shouldSync,
            finalCarrierAddress, finalRecipientName, finalRecipientPhone, finalVehiclePlate, finalShippingNote,
            finalFeePayer,
            isFinalDelivered,
            finalOrderWhId,
            finalOrderWhName,
            markDispatchConfirmed,
            dispatchActorName,
            parseInt(req.params.id, 10),
            finalDeliveryMode,
            isBecomingCompleted,
            fallbackSnapshotNotes
        ]);
        
        // ĐỒNG BỘ SANG SỔ QUỸ KẾ TOÁN (cash_transactions) VÀ SỔ NỢ (debt_transactions)
        if (finalStatus === 'CANCELLED') {
            // Nếu đơn hàng bị HỦY -> Tự động xóa sạch mọi giao dịch/chi phí phát sinh của đơn hàng trong Sổ Quỹ & Sổ Nợ
            await client.query("DELETE FROM cash_transactions WHERE order_id = $1 OR order_code = $2 OR notes LIKE $3", [parseInt(req.params.id, 10), orderCode, '%' + orderCode + '%']);
            await client.query("DELETE FROM debt_transactions WHERE code = $1 OR order_id = $2 OR order_code = $3", ['TT-' + orderCode, parseInt(req.params.id, 10), orderCode]);
        } else {
            // Chỉ cập nhật giao dịch TT-<orderCode> trong debt_transactions khi số tiền thanh toán trực tiếp tại đơn thực sự thay đổi
            const oldPaidAmount = parseSafeNum(oldOrder.paid_amount);
            const paidChanged = (paid_amount !== undefined && finalPaidAmount !== oldPaidAmount) || (finalCustomerId !== custId && finalPaidAmount > 0);
            if (paidChanged) {
                const pMethod = (fundSource === 'TIEN_MAT_QUY' || fundSource === 'Tiền Mặt') ? 'Tiền Mặt' : 'Chuyển Khoản';
                if (finalPaidAmount > 0) {
                    try {
                        await client.query(`
                            INSERT INTO debt_transactions 
                            (code, customer_id, customer_name, transaction_type, amount, payment_method, source_fund, notes, order_id, order_code, created_by, created_at)
                            VALUES ($1, $2, $3, 'RECEIVE', $4, $5, $6, $7, $8, $9, $10, COALESCE($11, NOW()))
                            ON CONFLICT (code) DO UPDATE 
                            SET amount = EXCLUDED.amount,
                                customer_id = EXCLUDED.customer_id,
                                customer_name = EXCLUDED.customer_name,
                                payment_method = EXCLUDED.payment_method,
                                notes = EXCLUDED.notes
                        `, [
                            'TT-' + orderCode,
                            finalCustomerId || null,
                            finalCustomerName || 'Khách Lẻ',
                            finalPaidAmount,
                            pMethod,
                            fundSource || 'TK_CONG_TY',
                            `Thanh toán / Cọc đơn hàng ${orderCode}`,
                            parseInt(req.params.id, 10),
                            orderCode,
                            req.user?.full_name || req.user?.username || 'Hệ Thống',
                            oldOrder.created_at
                        ]);
                    } catch (dtErr) {
                        console.warn('Lỗi ghi nhận debt_transactions khi cập nhật đơn:', dtErr.message);
                    }
                } else {
                    await client.query("DELETE FROM debt_transactions WHERE code = $1", ['TT-' + orderCode]);
                }
            }
        }
        
        if (shouldSync && finalStatus !== 'CANCELLED') {
            await client.query("DELETE FROM cash_transactions WHERE order_id = $1 AND cost_type IS NOT NULL", [parseInt(req.params.id, 10)]);

            const pMethod = (fundSource === 'TIEN_MAT_QUY' || fundSource === 'Tiền Mặt') ? 'Tiền Mặt' : 'Chuyển Khoản';
            const orderIdInt = parseInt(req.params.id, 10);

            if (shipFee > 0) {
                await client.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                    VALUES ($1, 'CHI', $2, $3, $4, 'Phí vận chuyển giao hàng', 'KHONG_HOA_DON', $5, $6, $7, $8, 'SHIPPING', NOW())
                `, [
                    'PC-VC-' + orderCode,
                    finalDeliveryCompany || 'Đơn vị vận chuyển',
                    shipFee,
                    pMethod,
                    fundSource,
                    `Cước vận chuyển đơn hàng ${orderCode} (${finalCustomerName})`,
                    orderIdInt,
                    orderCode
                ]);
            }

            if (stnFee > 0) {
                await client.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                    VALUES ($1, 'CHI', 'Xe trung chuyển chành', $2, $3, 'Phí gửi hàng ra chành', 'KHONG_HOA_DON', $4, $5, $6, $7, 'STATION', NOW())
                `, [
                    'PC-CH-' + orderCode,
                    stnFee,
                    pMethod,
                    fundSource,
                    `Phí gửi hàng ra chành xe cho đơn ${orderCode} (${finalCustomerName})`,
                    orderIdInt,
                    orderCode
                ]);
            }

            if (packFee > 0) {
                await client.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                    VALUES ($1, 'CHI', 'Đóng gói / Pallet', $2, $3, 'Phí đóng gói hàng hóa', 'KHONG_HOA_DON', $4, $5, $6, $7, 'PACKAGING', NOW())
                `, [
                    'PC-DG-' + orderCode,
                    packFee,
                    pMethod,
                    fundSource,
                    `Phí đóng gói pallet, kiện gỗ cho đơn ${orderCode} (${finalCustomerName})`,
                    orderIdInt,
                    orderCode
                ]);
            }

            if (handFee > 0) {
                await client.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                    VALUES ($1, 'CHI', 'Đội bốc xếp / Xe cẩu', $2, $3, 'Phí bốc xếp & nâng hạ', 'KHONG_HOA_DON', $4, $5, $6, $7, 'HANDLING', NOW())
                `, [
                    'PC-BX-' + orderCode,
                    handFee,
                    pMethod,
                    fundSource,
                    `Phí bốc vác, nâng hạ thiết bị cho đơn ${orderCode} (${finalCustomerName})`,
                    orderIdInt,
                    orderCode
                ]);
            }

            if (othFee > 0) {
                await client.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                    VALUES ($1, 'CHI', 'Chi phí khác', $2, $3, 'Chi phí phụ trợ đơn hàng', 'KHONG_HOA_DON', $4, $5, $6, $7, 'OTHER', NOW())
                `, [
                    'PC-KP-' + orderCode,
                    othFee,
                    pMethod,
                    fundSource,
                    `${othNote || 'Chi phí ngoài'} cho đơn hàng ${orderCode} (${finalCustomerName})`,
                    req.params.id,
                    orderCode
                ]);
            }
        }

        // KIỂM TRA HẠN MỨC CÔNG NỢ KHI ĐƠN HÀNG Ở TRẠNG THÁI GIAO HÀNG ('SHIPPED' / 'COMPLETED')
        // (Admin chỉnh sửa đơn đã COMPLETED không bị chặn hạn mức để đảm bảo chốt lại đúng số liệu kế toán)
        if (!isAdminCompletedEdit && finalCustomerId && customerDebt.isActuallyShippedStatus(finalStatus)) {
            const debtCheck = await customerDebt.checkDeliveryDebtLimitAfterUpdate(client, {
                customerId: finalCustomerId,
                beforeDebt: beforeCustDebt,
                orderCode
            });
            if (!debtCheck.allowed) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    code: debtCheck.code,
                    error: debtCheck.error
                });
            }
        }

        // ĐỒNG BỘ CÔNG NỢ & DOANH SỐ VỀ CRM (CẢ KHÁCH HÀNG CŨ & MỚI NẾU CÓ THAY ĐỔI)
        const customersToSync = Array.from(new Set([custId, finalCustomerId].filter(Boolean)));
        let syncedFinalCustBalance = null;
        for (const cid of customersToSync) {
            const bal = await syncCustomerBalance(client, cid);
            if (cid === finalCustomerId) syncedFinalCustBalance = bal;
        }

        // GHI NHẬT KÝ "ĐÃ CHỈNH GIÁ" VÀO SỔ NỢ KẾ TOÁN (debt_transactions) KHI ADMIN SỬA GIÁ ĐƠN ĐÃ HOÀN THÀNH
        let priceAdjustAudit = null;
        if (isAdminCompletedEdit && completedOldSnapshot && finalStatus !== 'CANCELLED') {
            const oldTotal = Math.round(completedOldSnapshot.total_amount || 0);
            const newTotal = Math.round(newTotalAmount || 0);
            const deltaTotal = newTotal - oldTotal;
            const oldSub = Math.round(completedOldSnapshot.subtotal_amount || 0);
            const newSub = Math.round(newSubtotal || 0);
            const oldDisc = Math.round(completedOldSnapshot.discount_amount || 0);
            const newDisc = Math.round((discAmount || 0) + (ptsDiscount || 0));

            // So sánh đơn giá từng sản phẩm (so theo id / product_id / sku)
            const newItemsSnapRes = await client.query(
                `SELECT id, product_id, sku, product_name, quantity, price, total FROM order_items WHERE order_id = $1 ORDER BY id ASC`,
                [parseInt(req.params.id, 10)]
            );
            const newSnapItems = newItemsSnapRes.rows || [];
            const fmtVn = (v) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(v) || 0));
            const itemPriceDiffs = [];
            const oldByKey = new Map();
            for (const oi of completedOldSnapshot.items) {
                const k = oi.product_id ? `P:${oi.product_id}` : `N:${String(oi.product_name || '').trim().toLowerCase()}`;
                if (!oldByKey.has(k)) oldByKey.set(k, oi);
            }
            for (const ni of newSnapItems) {
                const k = ni.product_id ? `P:${ni.product_id}` : `N:${String(ni.product_name || '').trim().toLowerCase()}`;
                const prev = oldByKey.get(k);
                const oldP = prev ? Math.round(parseFloat(prev.price) || 0) : null;
                const newP = Math.round(parseFloat(ni.price) || 0);
                if (oldP !== null && oldP !== newP) {
                    itemPriceDiffs.push(`${ni.product_name || ni.sku || 'SP'}: ${fmtVn(oldP)} → ${fmtVn(newP)} đ`);
                }
            }

            const hasPriceChange = (deltaTotal !== 0) || (newSub !== oldSub) || (newDisc !== oldDisc) || itemPriceDiffs.length > 0;
            if (hasPriceChange) {
                const actorName = req.user?.full_name || req.user?.username || 'Admin';
                const deltaSign = deltaTotal > 0 ? '+' : '';
                const detailPart = itemPriceDiffs.length > 0
                    ? ` • Đổi giá: ${itemPriceDiffs.slice(0, 4).join('; ')}${itemPriceDiffs.length > 4 ? ` (+${itemPriceDiffs.length - 4} SP)` : ''}`
                    : '';
                const discPart = (newDisc !== oldDisc)
                    ? ` • Giảm trừ: ${fmtVn(oldDisc)} → ${fmtVn(newDisc)} đ`
                    : '';
                const cleanReason = String(edit_reason || '').trim();
                const reasonPart = cleanReason ? ` • Lý do: ${cleanReason}` : '';
                const auditCode = `DCG-${orderCode}-${String(Date.now()).slice(-4)}`;
                const auditNote = `Đã chỉnh giá đơn hoàn thành ${orderCode}: Tổng đơn ${fmtVn(oldTotal)} đ → ${fmtVn(newTotal)} đ (${deltaSign}${fmtVn(deltaTotal)} đ)${detailPart}${discPart}${reasonPart} • Người chỉnh: ${actorName}`;
                const balAfter = syncedFinalCustBalance ? syncedFinalCustBalance.netBalance : null;

                await client.query(`
                    INSERT INTO debt_transactions
                    (code, customer_id, customer_name, transaction_type, amount, balance_after, payment_method, source_fund, notes, order_id, order_code, created_by, created_at)
                    VALUES ($1, $2, $3, 'PRICE_ADJUST', $4, $5, 'ĐIỀU CHỈNH GIÁ', 'AUDIT_PRICE', $6, $7, $8, $9, NOW())
                `, [
                    auditCode,
                    finalCustomerId || null,
                    finalCustomerName || 'Khách Lẻ',
                    deltaTotal,
                    balAfter,
                    auditNote,
                    parseInt(req.params.id, 10),
                    orderCode,
                    actorName
                ]);

                // Ghi vết ngắn vào ghi chú đơn hàng để xem trực tiếp trên đơn
                const vnNow = new Date(Date.now() + 7 * 3600 * 1000);
                const stamp = `${String(vnNow.getUTCHours()).padStart(2, '0')}:${String(vnNow.getUTCMinutes()).padStart(2, '0')} ${String(vnNow.getUTCDate()).padStart(2, '0')}/${String(vnNow.getUTCMonth() + 1).padStart(2, '0')}/${vnNow.getUTCFullYear()}`;
                const ordAuditLine = `📝 [ADMIN ĐÃ CHỈNH GIÁ ${stamp} — ${auditCode}] ${fmtVn(oldTotal)} đ → ${fmtVn(newTotal)} đ (${deltaSign}${fmtVn(deltaTotal)} đ)${reasonPart} (bởi ${actorName})`;
                const mergedNotes = finalNotes ? `${finalNotes}\n${ordAuditLine}` : ordAuditLine;
                await client.query('UPDATE orders SET notes = $1 WHERE id = $2', [mergedNotes, parseInt(req.params.id, 10)]);

                priceAdjustAudit = {
                    code: auditCode,
                    old_total: oldTotal,
                    new_total: newTotal,
                    delta_total: deltaTotal,
                    note: auditNote
                };
            }
        }

        // Chỉ giữ hoa hồng khi đơn hàng đã HOÀN THÀNH (COMPLETED)
        if (finalStatus === 'COMPLETED') {
            await recalculateOrderProfit(parseInt(req.params.id, 10), client);
        } else {
            await client.query(
                "DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1 AND paid_status != 'PAID'",
                [String(req.params.id)]
            );
        }

        await client.query('COMMIT');
        let intercompanyInfo = null;
        try {
            if (req.company && !req.company.is_hq) {
                intercompanyInfo = await intercompanyOrder.syncSubsidiaryOrderToHq({
                    subPool: pool,
                    subCompany: req.company,
                    orderId: parseInt(req.params.id, 10),
                    actorUser: req.user,
                    syncExisting: true
                });
            } else {
                const hqStatusChanged = Boolean(finalStatus && oldStatus && String(finalStatus).toUpperCase() !== String(oldStatus).toUpperCase());
                intercompanyInfo = await intercompanyOrder.syncHqOrderStatusBackToSubsidiary({
                    hqOrderId: parseInt(req.params.id, 10),
                    actorUser: req.user,
                    statusChanged: hqStatusChanged
                });
            }
        } catch (icErr) {
            console.error('[IntercompanyOrder] PUT /orders/:id sync error:', icErr.message);
        }
        try {
            const { syncErpOrderWithZaloById } = require('../services/zaloCheckout.service');
            syncErpOrderWithZaloById(req.params.id).catch(() => {});
        } catch (_) {}
        const respMsgParts = [];
        if (priceAdjustAudit) {
            const fmtVn = (v) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(v) || 0));
            const sgn = priceAdjustAudit.delta_total > 0 ? '+' : '';
            respMsgParts.push(`Đã lưu chỉnh sửa đơn hoàn thành & ghi sổ nợ kế toán [Đã chỉnh giá ${priceAdjustAudit.code}]: ${fmtVn(priceAdjustAudit.old_total)} đ → ${fmtVn(priceAdjustAudit.new_total)} đ (${sgn}${fmtVn(priceAdjustAudit.delta_total)} đ)`);
        }
        if (intercompanyInfo && !intercompanyInfo.skipped && intercompanyInfo.message) {
            respMsgParts.push(intercompanyInfo.message);
        }
        res.json({ 
            success: true,
            message: respMsgParts.length > 0 ? respMsgParts.join(' • ') : undefined,
            price_adjusted: Boolean(priceAdjustAudit),
            price_adjust_audit: priceAdjustAudit || undefined,
            intercompany: intercompanyInfo && !intercompanyInfo.skipped ? intercompanyInfo : undefined,
            data: { 
                subtotal_amount: newSubtotal, 
                total_amount: newTotalAmount, 
                cost_of_goods: newCogs, 
                gross_profit: grossProfit, 
                net_profit: netProfit,
                total_order_costs: totalOrderCosts 
            } 
        });
    } catch(e) { 
        await client.query('ROLLBACK'); 
        res.status(500).json({ success: false, error: e.message }); 
    } finally { client.release(); }
});

// PUT: ĐIỀU CHỈNH THU TẠI ĐƠN (CỌC/TT) & HÌNH THỨC TT CHO ĐƠN ĐÃ HOÀN THÀNH (CHỈ KẾ TOÁN & ADMIN)
router.put('/:id/adjust-payment', async (req, res) => {
    if (!canAdjustCompletedPayment(req)) {
        return res.status(403).json({
            success: false,
            code: 'FORBIDDEN_PAYMENT_ADJUST',
            error: '⛔ Chỉ Kế Toán và Quản Trị Viên (Admin/Giám Đốc) mới có quyền điều chỉnh Thu tại đơn (Cọc/TT) cho đơn hàng đã hoàn thành!'
        });
    }

    const orderIdInt = parseInt(req.params.id, 10);
    if (!orderIdInt || isNaN(orderIdInt)) {
        return res.status(400).json({ success: false, error: 'Mã định danh đơn hàng không hợp lệ!' });
    }

    if (req.body.paid_amount === undefined || req.body.paid_amount === null || req.body.paid_amount === '') {
        return res.status(400).json({ success: false, error: 'Vui lòng nhập số tiền Thu tại đơn (Cọc/TT) hợp lệ!' });
    }

    const newPaid = Math.round(parseSafeNum(req.body.paid_amount));
    if (isNaN(newPaid) || newPaid < 0) {
        return res.status(400).json({ success: false, error: 'Số tiền Thu tại đơn không được âm!' });
    }

    const reason = String(req.body.reason || '').trim().slice(0, 300);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const ordRes = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderIdInt]);
        if (ordRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng!' });
        }

        const oldOrder = ordRes.rows[0];
        if (oldOrder.status === 'CANCELLED' || oldOrder.status === 'RETURNED') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: '⛔ Không thể điều chỉnh tiền thu cho đơn hàng đã Hủy hoặc Trả hàng!'
            });
        }

        const orderCode = oldOrder.order_code;
        const custId = oldOrder.customer_id ? parseInt(oldOrder.customer_id, 10) : null;
        const custName = oldOrder.customer_name || 'Khách Lẻ';
        const oldPaid = Math.round(parseSafeNum(oldOrder.paid_amount));
        const oldMethod = normalizeOrderPaymentMethod(oldOrder.payment_method, 'TIỀN MẶT');
        const finalMethod = normalizeOrderPaymentMethod(req.body.payment_method, oldMethod);

        // Kiểm tra phiếu Sổ Nợ hiện hữu gắn với đơn hàng (TT-<orderCode> và các phiếu thu nợ PT-)
        const ttCode = 'TT-' + orderCode;
        const existingTtRes = await client.query(
            'SELECT id, code, amount, payment_method, source_fund, notes FROM debt_transactions WHERE code = $1 LIMIT 1',
            [ttCode]
        );
        const linkedPtRes = await client.query(`
            SELECT id, code, amount, order_id, order_code
            FROM debt_transactions
            WHERE code LIKE 'PT-%'
              AND (order_id = $1 OR (order_code IS NOT NULL AND order_code <> '' AND order_code ILIKE $2))
            ORDER BY id DESC
        `, [orderIdInt, '%' + orderCode + '%']);

        const existingTt = existingTtRes.rows[0] || null;
        const linkedPts = linkedPtRes.rows || [];

        const dtMethod = finalMethod === 'TIỀN MẶT'
            ? 'Tiền Mặt'
            : (finalMethod === 'CHUYỂN KHOẢN'
                ? 'Chuyển Khoản'
                : (oldOrder.cost_fund_source === 'TIEN_MAT_QUY' ? 'Tiền Mặt' : 'Chuyển Khoản'));
        const dtFund = dtMethod === 'Tiền Mặt' ? 'TIEN_MAT_QUY' : 'TK_CONG_TY';

        const actorName = req.user?.full_name || req.user?.username || 'Kế Toán/Admin';
        const actorRole = String(req.user?.role || '').toUpperCase().trim();
        const vnNow = new Date(Date.now() + 7 * 3600 * 1000);
        const vnTimeStr = `${String(vnNow.getUTCDate()).padStart(2, '0')}/${String(vnNow.getUTCMonth() + 1).padStart(2, '0')}/${vnNow.getUTCFullYear()} ${String(vnNow.getUTCHours()).padStart(2, '0')}:${String(vnNow.getUTCMinutes()).padStart(2, '0')}`;
        const fmt = (n) => new Intl.NumberFormat('vi-VN').format(Math.round(n || 0));

        // Quyết định đồng bộ Sổ Nợ (debt_transactions) an toàn, tuyệt đối tránh tính trùng công nợ
        let debtSyncAction = 'ORDER_ONLY';
        const hasExplicitSyncFlag = (req.body.sync_debt_book !== undefined && req.body.sync_debt_book !== null);
        const requestedSyncDebt = hasExplicitSyncFlag
            ? Boolean(req.body.sync_debt_book)
            : (Boolean(existingTt) || linkedPts.length === 0);

        const ttNoteText = `Thanh toán / Cọc đơn hàng ${orderCode} (Điều chỉnh ${vnTimeStr} bởi ${actorName}${reason ? ': ' + reason : ''})`;

        if (existingTt) {
            // Đơn đang có phiếu TT-<orderCode> trên Sổ Nợ -> BẮT BUỘC đồng bộ để không lệch sổ
            if (newPaid > 0) {
                await client.query(`
                    UPDATE debt_transactions
                    SET amount = $1,
                        payment_method = $2,
                        source_fund = $3,
                        customer_id = COALESCE($4, customer_id),
                        customer_name = $5,
                        notes = $6
                    WHERE id = $7
                `, [newPaid, dtMethod, dtFund, custId, custName, ttNoteText, existingTt.id]);
                debtSyncAction = 'UPDATED_TT';
            } else {
                await client.query('DELETE FROM debt_transactions WHERE id = $1', [existingTt.id]);
                debtSyncAction = 'DELETED_TT';
            }
        } else if (requestedSyncDebt && newPaid > 0) {
            // Chưa có phiếu TT- và Kế Toán/Admin chọn đồng bộ tạo phiếu TT- vào Sổ Nợ
            await client.query(`
                INSERT INTO debt_transactions
                (code, customer_id, customer_name, transaction_type, amount, payment_method, source_fund, notes, order_id, order_code, created_by, created_at)
                VALUES ($1, $2, $3, 'RECEIVE', $4, $5, $6, $7, $8, $9, $10, COALESCE($11, NOW()))
                ON CONFLICT (code) DO UPDATE
                SET amount = EXCLUDED.amount,
                    payment_method = EXCLUDED.payment_method,
                    source_fund = EXCLUDED.source_fund,
                    customer_id = EXCLUDED.customer_id,
                    customer_name = EXCLUDED.customer_name,
                    notes = EXCLUDED.notes
            `, [ttCode, custId, custName, newPaid, dtMethod, dtFund, ttNoteText, orderIdInt, orderCode, actorName, oldOrder.created_at]);
            debtSyncAction = 'CREATED_TT';
        } else {
            // Không tạo phiếu TT- trùng lặp (VD: đơn đã có phiếu thu PT- bên Sổ Nợ/Sổ Quỹ hoặc đã cấn trừ FIFO GDN-)
            debtSyncAction = 'ORDER_ONLY';
        }

        // Ghi vết kiểm toán vào ghi chú đơn hàng (chỉ sửa paid_amount, payment_method, notes — giữ nguyên 100% hàng hóa/giá/kho)
        const syncLabelMap = {
            UPDATED_TT: `Đồng bộ ${ttCode}`,
            DELETED_TT: `Xóa ${ttCode}`,
            CREATED_TT: `Tạo ${ttCode}`,
            ORDER_ONLY: linkedPts.length > 0 ? `Giữ nguyên ${linkedPts.map(p => p.code).join(', ')}` : 'Chỉ sửa trên đơn'
        };
        const auditLine = `[Điều chỉnh Thu tại đơn ${vnTimeStr} bởi ${actorName} (${actorRole})]: ${fmt(oldPaid)} đ → ${fmt(newPaid)} đ | ${finalMethod} | ${syncLabelMap[debtSyncAction]}${reason ? ' | Lý do: ' + reason : ''}`;
        const prevNotes = String(oldOrder.notes || '').trim();
        const nextNotes = prevNotes ? `${prevNotes}\n${auditLine}` : auditLine;

        const updatedRes = await client.query(`
            UPDATE orders
            SET paid_amount = $1,
                payment_method = $2,
                notes = $3
            WHERE id = $4
            RETURNING *
        `, [newPaid, finalMethod, nextNotes, orderIdInt]);

        // Đồng bộ lại công nợ & số dư khách hàng về bảng customers (TK 131)
        let customerBalance = null;
        if (custId) {
            customerBalance = await syncCustomerBalance(client, custId);
        }

        const updatedOrder = updatedRes.rows[0];
        const freshLinkedRes = await client.query(`
            SELECT id, code, transaction_type, amount, payment_method, source_fund, order_id, order_code, notes, created_at
            FROM debt_transactions
            WHERE code = $1
               OR order_id = $2
               OR (order_code IS NOT NULL AND order_code <> '' AND order_code ILIKE $3)
            ORDER BY id DESC
        `, [ttCode, orderIdInt, '%' + orderCode + '%']);

        await client.query('COMMIT');

        // Tính lại trạng thái FIFO thực tế của đơn hàng ngay sau COMMIT (chạy trên pool tránh lock transaction)
        await attachFifoPaymentStatus(pool, [updatedOrder]);
        try {
            const { syncErpOrderWithZaloById } = require('../services/zaloCheckout.service');
            syncErpOrderWithZaloById(orderIdInt, { effectivePaidAmount: updatedOrder.effective_paid_amount }).catch(() => {});
        } catch (_) {}

        console.log(`💰 [Order Adjust-Payment] ${orderCode} (#${orderIdInt}) | ${fmt(oldPaid)} -> ${fmt(newPaid)} | ${finalMethod} | ${debtSyncAction} | by ${actorName} (${actorRole})`);

        res.json({
            success: true,
            message: `Đã điều chỉnh Thu tại đơn ${orderCode}: ${fmt(oldPaid)} đ → ${fmt(newPaid)} đ (${syncLabelMap[debtSyncAction]}).`,
            data: {
                id: orderIdInt,
                order_code: orderCode,
                old_paid_amount: oldPaid,
                paid_amount: newPaid,
                payment_method: finalMethod,
                debt_sync_action: debtSyncAction,
                direct_paid_amount: updatedOrder.direct_paid_amount,
                fifo_offset_amount: updatedOrder.fifo_offset_amount,
                effective_paid_amount: updatedOrder.effective_paid_amount,
                effective_debt_amount: updatedOrder.effective_debt_amount,
                payment_status: updatedOrder.payment_status,
                notes: nextNotes,
                customer_balance: customerBalance,
                linked_debt_txs: freshLinkedRes.rows || []
            }
        });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('❌ [Order Adjust-Payment] Error:', err);
        res.status(500).json({ success: false, error: err.message || 'Lỗi khi điều chỉnh tiền thu tại đơn!' });
    } finally {
        client.release();
    }
});

router.put('/:id/status', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const scope = getOrderAccessScope(req);
        const whConfig = await loadWarehousesConfig(client);
        const { status, dispatched_by } = req.body;
        const orderId = req.params.id;
        // Lấy thông tin đơn hàng và trạng thái hiện tại
        const curOrd = await client.query("SELECT status, customer_id, order_code, dispatched_by, gross_profit, total_amount, cost_of_goods, warehouse_id FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
        if (curOrd.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng' });
        }
        const ordData = curOrd.rows[0];

        if (scope.isRestrictedKeeper) {
            if (!['SHIPPING_CMD', 'PACKED', 'SHIPPED'].includes(status)) {
                await client.query('ROLLBACK');
                return res.status(403).json({ success: false, error: '⛔ Tài khoản Thủ kho chỉ được cập nhật trạng thái trong phạm vi xuất kho (Lệnh xuất / Đã đóng gói / Đã giao)!' });
            }
            const oiCheck = await client.query(
                `SELECT 1 FROM order_items WHERE order_id = $1 AND COALESCE(NULLIF(warehouse_id, ''), 'W_1787251173853') = ANY($2::text[]) LIMIT 1`,
                [orderId, scope.allowedWhIds]
            );
            const emptyCheck = await client.query('SELECT 1 FROM order_items WHERE order_id = $1 LIMIT 1', [orderId]);
            const hasWhAccess = oiCheck.rows.length > 0 || (emptyCheck.rows.length === 0 && scope.allowedWhIds.includes(String(ordData.warehouse_id || whConfig.defaultWh.id)));
            if (!hasWhAccess) {
                await client.query('ROLLBACK');
                return res.status(403).json({ success: false, error: '⛔ Lệnh xuất kho này thuộc kho chi nhánh khác, tài khoản của bạn không có quyền cập nhật!' });
            }
        }
        const oldStatus = ordData.status;
        const custId = ordData.customer_id;
        const orderCode = ordData.order_code;

        if (oldStatus === 'COMPLETED' && status !== 'RETURNED' && status !== 'COMPLETED' && !canEditCompletedOrder(req)) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false,
                code: 'ORDER_COMPLETED_LOCKED',
                error: '⛔ Đơn hàng đã HOÀN THÀNH nên đã khóa trạng thái, chỉ Admin / Giám Đốc mới có quyền mở lại!'
            });
        }

        let beforeCustDebt = 0;
        if (custId && customerDebt.isActuallyShippedStatus(status)) {
            const beforeDetail = await customerDebt.calculatePartnerBalanceDetail(client, custId);
            beforeCustDebt = beforeDetail.currentDebt;
        }

        // 1. Chỉ khi chính thức chuyển sang trạng thái GIAO HÀNG (SHIPPED, COMPLETED) mới ghi nhận dispatched_at & hoa hồng xuất kho
        let finalDispatchedBy = dispatched_by ? parseInt(dispatched_by, 10) : null;
        const isDispatchedStatus = customerDebt.isActuallyShippedStatus(status);

        if (isDispatchedStatus) {
            if (!finalDispatchedBy) {
                finalDispatchedBy = ordData.dispatched_by;
                if (!finalDispatchedBy && req.user) {
                    const userEmp = await client.query("SELECT id FROM employees WHERE user_id = $1 LIMIT 1", [req.user.id]);
                    if (userEmp.rows.length > 0) finalDispatchedBy = userEmp.rows[0].id;
                }
                if (!finalDispatchedBy) {
                    const defWh = await client.query("SELECT id FROM employees WHERE emp_code = 'NVKHO' LIMIT 1");
                    if (defWh.rows.length > 0) finalDispatchedBy = defWh.rows[0].id;
                }
            }

            const polRes = await client.query("SELECT rate_per_order, profit_percent FROM warehouse_kpi_policies WHERE id = 1 LIMIT 1");
            const ratePerOrder = polRes.rows[0] ? parseFloat(polRes.rows[0].rate_per_order) || 0 : 20000;
            const profitPercent = polRes.rows[0] ? parseFloat(polRes.rows[0].profit_percent) || 0 : 0;

            let orderGp = parseFloat(ordData.gross_profit);
            if (isNaN(orderGp)) {
                const tot = parseFloat(ordData.total_amount) || 0;
                const cog = parseFloat(ordData.cost_of_goods) || 0;
                orderGp = Math.max(0, tot - cog);
            }
            orderGp = Math.max(0, orderGp || 0);

            const profitComm = Math.round(orderGp * (profitPercent / 100));
            const calculatedWhCommission = ratePerOrder + profitComm;

            await client.query(`
                UPDATE orders 
                SET status = $1,
                    dispatched_by = COALESCE($2, dispatched_by),
                    dispatched_at = COALESCE(dispatched_at, NOW()),
                    warehouse_commission = COALESCE(NULLIF(warehouse_commission, 0), $3),
                    is_locked = CASE WHEN $1 = 'COMPLETED' THEN TRUE ELSE COALESCE(is_locked, FALSE) END,
                    locked_at = CASE WHEN $1 = 'COMPLETED' THEN COALESCE(locked_at, NOW()) ELSE locked_at END,
                    quote_notes_snapshot = COALESCE(NULLIF(quote_notes_snapshot, ''), (SELECT setting_value FROM system_settings WHERE setting_key = 'quote_notes' LIMIT 1)),
                    vat_policy_rate = COALESCE(vat_policy_rate, 10)
                WHERE id = $4
            `, [status, finalDispatchedBy, calculatedWhCommission, orderId]);
        } else {
            await client.query("UPDATE orders SET status = $1 WHERE id = $2", [status, orderId]);
        }

        // Kiểm tra hạn mức công nợ khi đơn hàng chuyển sang trạng thái GIAO HÀNG (SHIPPED / COMPLETED)
        if (custId && isDispatchedStatus) {
            const debtCheck = await customerDebt.checkDeliveryDebtLimitAfterUpdate(client, {
                customerId: custId,
                beforeDebt: beforeCustDebt,
                orderCode
            });
            if (!debtCheck.allowed) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    code: debtCheck.code,
                    error: debtCheck.error
                });
            }
        }

        // 2. ĐỒNG BỘ TỒN KHO & LÔ HÀNG FIFO KHI THAY ĐỔI TRẠNG THÁI (ĐÚNG TỪNG KHO CHI NHÁNH):
        // A. HỦY ĐƠN: Hoàn lại tồn kho đúng nguồn xuất (Kho chi nhánh hoặc Kho NCC sang tay)
        if (status === 'CANCELLED' && oldStatus !== 'CANCELLED' && oldStatus !== 'RETURNED') {
            const itemsRes = await client.query(
                "SELECT product_id, quantity, warehouse_id, COALESCE(source_type, 'WAREHOUSE') as source_type, supplier_id, supplier_name, supplier_location FROM order_items WHERE order_id = $1",
                [orderId]
            );
            for (let item of itemsRes.rows) {
                if (item.product_id) {
                    const rQty = parseFloat(item.quantity) || 0;
                    try {
                        if (item.source_type === 'SUPPLIER_DROPSHIP') {
                            await warehousePricing.adjustSupplierDropshipStock(client, item.product_id, {
                                supplierId: item.supplier_id,
                                supplierName: item.supplier_name,
                                supplierLocation: item.supplier_location
                            }, +rQty);
                        } else {
                            const rWhId = item.warehouse_id || ordData.warehouse_id || whConfig.defaultWh.id;
                            await fifoInventory.adjustProductStock(client, item.product_id, +rQty, rWhId);
                        }
                    } catch (stkErr) {
                        console.error(`[Stock Rollback] Lỗi hoàn kho sp ${item.product_id}:`, stkErr.message);
                    }
                }
            }
            // Tự động xóa sạch mọi giao dịch/chi phí phát sinh của đơn trong Sổ Quỹ, Sổ Nợ và Bảng Hoa Hồng
            await client.query("DELETE FROM cash_transactions WHERE order_id = $1 OR order_code = $2 OR notes LIKE $3", [orderId, orderCode, '%' + orderCode + '%']);
            await client.query("DELETE FROM debt_transactions WHERE code = $1 OR order_id = $2 OR order_code = $3", ['TT-' + orderCode, parseInt(orderId, 10), orderCode]);
            await client.query("DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(orderId)]);
        }
        if (status === 'RETURNED') {
            await client.query("DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(orderId)]);
        }
        // B. MỞ LẠI ĐƠN TỪ CANCELLED SANG ĐANG HOẠT ĐỘNG: Trừ lại tồn kho đúng nguồn xuất
        else if (oldStatus === 'CANCELLED' && status !== 'CANCELLED' && status !== 'RETURNED') {
            const itemsRes = await client.query(
                "SELECT product_id, quantity, warehouse_id, COALESCE(source_type, 'WAREHOUSE') as source_type, supplier_id, supplier_name, supplier_location FROM order_items WHERE order_id = $1",
                [orderId]
            );
            for (let item of itemsRes.rows) {
                if (item.product_id) {
                    const dQty = parseFloat(item.quantity) || 0;
                    try {
                        if (item.source_type === 'SUPPLIER_DROPSHIP') {
                            await warehousePricing.adjustSupplierDropshipStock(client, item.product_id, {
                                supplierId: item.supplier_id,
                                supplierName: item.supplier_name,
                                supplierLocation: item.supplier_location
                            }, -dQty);
                        } else {
                            const dWhId = item.warehouse_id || ordData.warehouse_id || whConfig.defaultWh.id;
                            await fifoInventory.adjustProductStock(client, item.product_id, -dQty, dWhId);
                        }
                    } catch (stkErr) {
                        console.error(`[Stock Deduct] Lỗi trừ kho sp ${item.product_id}:`, stkErr.message);
                    }
                }
            }
        }
        
        // 3. Đồng bộ Công Nợ & Doanh Số về bảng customers (Chuẩn 100% Sổ Nợ)
        if (custId) {
            await syncCustomerBalance(client, custId);
        }

        // 4. Chỉ giữ / cập nhật hoa hồng khi đơn hàng ở trạng thái HOÀN THÀNH (COMPLETED)
        if (status === 'COMPLETED') {
            await recalculateOrderProfit(orderId, client);
        } else {
            await client.query(
                "DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1 AND paid_status != 'PAID'",
                [String(orderId)]
            );
        }

        await client.query('COMMIT');
        let intercompanyInfo = null;
        try {
            const upSt = String(status || '').toUpperCase();
            if (req.company && !req.company.is_hq && ['SHIPPING_CMD', 'CANCELLED', 'RETURNED', 'PACKED', 'SHIPPED'].includes(upSt)) {
                intercompanyInfo = await intercompanyOrder.syncSubsidiaryOrderToHq({
                    subPool: pool,
                    subCompany: req.company,
                    orderId: orderId,
                    actorUser: req.user,
                    syncExisting: true
                });
            } else if (!req.company || req.company.is_hq) {
                intercompanyInfo = await intercompanyOrder.syncHqOrderStatusBackToSubsidiary({
                    hqOrderId: orderId,
                    actorUser: req.user,
                    statusChanged: Boolean(upSt && upSt !== String(oldStatus || '').toUpperCase())
                });
            }
        } catch (icErr) {
            console.error('[IntercompanyOrder] PUT /orders/:id/status sync error:', icErr.message);
        }
        try {
            if (custId && status && status !== oldStatus) {
                const { notifyOrderStatusChanged } = require('../services/portalPush.service');
                notifyOrderStatusChanged(custId, orderId, orderCode, status);
            }
            const { syncErpOrderWithZaloById } = require('../services/zaloCheckout.service');
            syncErpOrderWithZaloById(orderId).catch(() => {});
        } catch (_) {}
        const icMsg = (intercompanyInfo && !intercompanyInfo.skipped && intercompanyInfo.message)
            ? ` • ${intercompanyInfo.message}`
            : ((intercompanyInfo && !intercompanyInfo.skipped && (intercompanyInfo.created_po || intercompanyInfo.created_hq_order))
                ? ` • Đã tự động tạo PO ${intercompanyInfo.po_code} & Đơn Hội sở ${intercompanyInfo.hq_order_code} (Đang xử lý)`
                : '');
        res.json({
            success: true,
            intercompany: intercompanyInfo && !intercompanyInfo.skipped ? intercompanyInfo : undefined,
            message: 'Đã cập nhật trạng thái đơn hàng và đồng bộ Tồn Kho, Sổ Quỹ & Công Nợ' + icMsg
        });
    } catch(e) { 
        await client.query('ROLLBACK');
        res.status(500).json({ success: false, error: e.message }); 
    } finally {
        client.release();
    }
});

// Tự động nâng cấp bảng order_docs nếu thiếu cột
(async () => {
    try {
        await pool.query(`
            ALTER TABLE order_docs ADD COLUMN IF NOT EXISTS doc_type VARCHAR(100);
            ALTER TABLE order_docs ADD COLUMN IF NOT EXISTS file_url TEXT;
            ALTER TABLE order_docs ADD COLUMN IF NOT EXISTS doc_name VARCHAR(255);
            ALTER TABLE order_docs ADD COLUMN IF NOT EXISTS doc_url TEXT;
        `);
    } catch(e) {}
})();

// API TẢI TÀI LIỆU (Hỗ trợ PDF, Ảnh, Word, Excel - đẩy lên Google Cloud Storage)
router.post('/:id/docs', async (req, res) => { 
    try {
        const { file_name, file_data, doc_name, doc_url, doc_type } = req.body;
        const name = file_name || doc_name || 'Tài liệu';
        let url = file_data || doc_url || '';
        const type = doc_type || file_name || 'DOCUMENT';

        if (url && typeof url === 'string' && url.startsWith('data:')) {
            const matches = url.match(/^data:([^;]+);base64,(.+)$/);
            if (matches) {
                let mimeType = matches[1];
                if (/\.pdf$/i.test(name) && (!mimeType || mimeType === 'application/octet-stream')) {
                    mimeType = 'application/pdf';
                }
                const buffer = Buffer.from(matches[2], 'base64');
                const uploadResult = await googleDriveService.uploadFile({
                    buffer,
                    originalname: name,
                    mimetype: mimeType,
                    subfolder: 'order_docs'
                });
                if (uploadResult && uploadResult.url) {
                    url = uploadResult.url;
                }
            }
        }

        await pool.query(
            "INSERT INTO order_docs (order_id, doc_type, file_url, doc_name, doc_url) VALUES ($1, $2, $3, $4, $5)", 
            [req.params.id, type, url, name, url]
        );
        res.json({ success: true, file_url: url });
    } catch(e) { 
        console.error("Lỗi tải tài liệu đơn hàng:", e.message);
        res.status(500).json({ success: false, error: e.message }); 
    }
});

router.delete('/:id/docs/:docId', async (req, res) => {
    try {
        const docRes = await pool.query("SELECT * FROM order_docs WHERE id = $1 AND order_id = $2", [req.params.docId, req.params.id]);
        if (docRes.rows.length > 0) {
            const doc = docRes.rows[0];
            await trashBin.moveToTrash(pool, {
                entity_type: 'PROJECT_DOC',
                entity_label: 'Hồ sơ dự án / Chứng từ đơn hàng',
                original_id: doc.id,
                item_code: `DOC-DH-${req.params.id}`,
                item_title: doc.file_name || doc.doc_type || ('Chứng từ #' + doc.id),
                item_subtitle: `Đơn hàng #${req.params.id} • Loại: ${doc.doc_type || 'Chứng từ'}`,
                amount: 0,
                source_module: 'order-history',
                req,
                payload: { sub_type: 'ORDER_DOC', order_id: req.params.id, doc }
            });
        }
        await pool.query("DELETE FROM order_docs WHERE id = $1 AND order_id = $2", [req.params.docId, req.params.id]);
        res.json({ success: true, trashed: true, message: '🗑️ Đã chuyển chứng từ đơn hàng vào Thùng Rác chờ Giám đốc duyệt!' });
    } catch(e) { res.status(500).json({ success: false, error: e.message }); }
});

// ===================================
// API TRẢ HÀNG VÀ KIỂM ĐỊNH KHO QC (RMA & RETURNS)
// ===================================

// Tự động nâng cấp bảng return_orders & return_items nếu thiếu cột
(async () => {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS return_orders (
                id SERIAL PRIMARY KEY,
                order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
                order_code VARCHAR(100),
                customer_name VARCHAR(255),
                customer_phone VARCHAR(50),
                reason TEXT,
                deduction_fee NUMERIC DEFAULT 0,
                refund_amount NUMERIC DEFAULT 0,
                status VARCHAR(50) DEFAULT 'PENDING_QC',
                processed_by VARCHAR(100),
                processed_at TIMESTAMP,
                qc_notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS return_items (
                id SERIAL PRIMARY KEY,
                return_id INTEGER REFERENCES return_orders(id) ON DELETE CASCADE,
                product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
                product_name VARCHAR(255),
                sku VARCHAR(100),
                return_qty INTEGER DEFAULT 1,
                price NUMERIC DEFAULT 0,
                good_qty INTEGER DEFAULT 0,
                defect_qty INTEGER DEFAULT 0,
                qc_status VARCHAR(50) DEFAULT 'PENDING',
                qc_note TEXT
            );
            ALTER TABLE return_orders ADD COLUMN IF NOT EXISTS customer_phone VARCHAR(50);
            ALTER TABLE return_orders ADD COLUMN IF NOT EXISTS processed_by VARCHAR(100);
            ALTER TABLE return_orders ADD COLUMN IF NOT EXISTS processed_at TIMESTAMP;
            ALTER TABLE return_orders ADD COLUMN IF NOT EXISTS qc_notes TEXT;
            ALTER TABLE return_items ADD COLUMN IF NOT EXISTS sku VARCHAR(100);
            ALTER TABLE return_items ADD COLUMN IF NOT EXISTS good_qty INTEGER DEFAULT 0;
            ALTER TABLE return_items ADD COLUMN IF NOT EXISTS defect_qty INTEGER DEFAULT 0;
            ALTER TABLE return_items ADD COLUMN IF NOT EXISTS qc_status VARCHAR(50) DEFAULT 'PENDING';
            ALTER TABLE return_items ADD COLUMN IF NOT EXISTS qc_note TEXT;
        `);
    } catch (e) {
        console.error("Return orders schema check:", e.message);
    }
})();

// Lấy danh sách phiếu trả hàng (Kèm chi tiết món và thông tin đơn gốc)
router.get('/returns/list', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT ro.*, 
                   COALESCE(ro.customer_phone, o.customer_phone, c.phone, '') as customer_phone_resolved,
                   COALESCE(c.address, '') as customer_address
            FROM return_orders ro
            LEFT JOIN orders o ON ro.order_id = o.id
            LEFT JOIN customers c ON o.customer_id = c.id
            ORDER BY ro.id DESC
        `);
        const returns = result.rows;
        if (returns.length > 0) {
            const retIds = returns.map(r => r.id);
            const itemsRes = await pool.query(`
                SELECT ri.*, p.sku as product_sku, p.image_url 
                FROM return_items ri 
                LEFT JOIN products p ON ri.product_id = p.id 
                WHERE ri.return_id = ANY($1)
            `, [retIds]);
            returns.forEach(r => { 
                r.customer_phone = r.customer_phone || r.customer_phone_resolved;
                r.items = itemsRes.rows.filter(i => i.return_id === r.id); 
            });
        }
        res.json({ success: true, data: returns });
    } catch(e) { res.status(500).json({ success: false, error: e.message }); }
});

// Lấy chi tiết 1 phiếu trả hàng
router.get('/returns/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const result = await pool.query(`
            SELECT ro.*, 
                   COALESCE(ro.customer_phone, o.customer_phone, c.phone, '') as customer_phone,
                   COALESCE(c.address, '') as customer_address,
                   o.total_amount as original_order_total
            FROM return_orders ro
            LEFT JOIN orders o ON ro.order_id = o.id
            LEFT JOIN customers c ON o.customer_id = c.id
            WHERE ro.id = $1
        `, [id]);
        if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy phiếu trả hàng' });
        
        const retOrder = result.rows[0];
        const itemsRes = await pool.query(`
            SELECT ri.*, p.sku as product_sku, p.image_url, p.stock_qty as current_stock, p.defective_qty as current_defective
            FROM return_items ri 
            LEFT JOIN products p ON ri.product_id = p.id 
            WHERE ri.return_id = $1
        `, [id]);
        retOrder.items = itemsRes.rows;
        res.json({ success: true, data: retOrder });
    } catch(e) { res.status(500).json({ success: false, error: e.message }); }
});

// Tạo phiếu trả hàng mới (Gắn liền với đơn hàng)
router.post('/:id/return', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { reason, deduction_fee, refund_amount, return_items, customer_phone } = req.body;
        
        const orderRes = await client.query('SELECT order_code, customer_name, customer_phone FROM orders WHERE id = $1', [req.params.id]);
        if (orderRes.rows.length === 0) throw new Error('Không tìm thấy đơn hàng gốc');
        const o = orderRes.rows[0];
        const phone = customer_phone || o.customer_phone || '';

        const retRes = await client.query(
            `INSERT INTO return_orders (order_id, order_code, customer_name, customer_phone, reason, deduction_fee, refund_amount, status, created_at) 
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING_QC', NOW()) RETURNING id`,
            [req.params.id, o.order_code, o.customer_name, phone, reason || '', deduction_fee || 0, refund_amount || 0]
        );
        const returnId = retRes.rows[0].id;

        if (return_items && Array.isArray(return_items)) {
            for (let item of return_items) {
                const qty = parseInt(item.return_qty) || 0;
                if (qty > 0) {
                    await client.query(
                        `INSERT INTO return_items (return_id, product_id, product_name, sku, return_qty, price, qc_status) 
                         VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')`,
                        [returnId, item.product_id || null, item.product_name || 'Thiết bị', item.sku || '', qty, item.price || 0]
                    );
                }
            }
        }
        await client.query('COMMIT');
        res.json({ success: true, return_id: returnId });
    } catch(e) { 
        await client.query('ROLLBACK'); 
        res.status(500).json({ success: false, error: e.message }); 
    } finally { client.release(); }
});

// Tạo phiếu trả hàng tự do / trực tiếp
router.post('/returns/create-direct', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { order_id, order_code, customer_name, customer_phone, reason, deduction_fee, refund_amount, return_items } = req.body;
        
        const finalOrderCode = order_code || ('TH-' + Math.floor(Date.now() / 1000));
        const finalCustName = customer_name || 'Khách Hàng';
        const finalPhone = customer_phone || '';

        const retRes = await client.query(
            `INSERT INTO return_orders (order_id, order_code, customer_name, customer_phone, reason, deduction_fee, refund_amount, status, created_at) 
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING_QC', NOW()) RETURNING id`,
            [order_id || null, finalOrderCode, finalCustName, finalPhone, reason || '', deduction_fee || 0, refund_amount || 0]
        );
        const returnId = retRes.rows[0].id;

        if (return_items && Array.isArray(return_items)) {
            for (let item of return_items) {
                const qty = parseInt(item.return_qty) || 0;
                if (qty > 0) {
                    await client.query(
                        `INSERT INTO return_items (return_id, product_id, product_name, sku, return_qty, price, qc_status) 
                         VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')`,
                        [returnId, item.product_id || null, item.product_name || 'Thiết bị', item.sku || '', qty, item.price || 0]
                    );
                }
            }
        }
        await client.query('COMMIT');
        res.json({ success: true, return_id: returnId });
    } catch(e) { 
        await client.query('ROLLBACK'); 
        res.status(500).json({ success: false, error: e.message }); 
    } finally { client.release(); }
});

// Xử lý kiểm định QC & Nhập kho sản phẩm trả lại
router.post('/returns/:id/process', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { id } = req.params;
        const { qc_items, qc_notes, processed_by } = req.body;
        
        if (qc_items && Array.isArray(qc_items)) {
            for (let item of qc_items) {
                const goodQty = parseInt(item.good_qty) || 0;
                const defectQty = parseInt(item.defect_qty) || 0;
                const itemNote = item.qc_note || '';

                if (item.id) {
                    await client.query(
                        `UPDATE return_items 
                         SET good_qty = $1, defect_qty = $2, qc_note = $3, qc_status = 'QC_CHECKED' 
                         WHERE id = $4`,
                        [goodQty, defectQty, itemNote, item.id]
                    );
                }

                if (item.product_id) {
                    // Hàng tốt đạt chuẩn -> Cộng vào tồn kho bán hàng (stocks JSONB + stock_qty) & Khôi phục lô FIFO
                    if (goodQty > 0) {
                        try {
                            await fifoInventory.adjustProductStock(client, item.product_id, +goodQty);
                        } catch (fifoErr) {
                            console.error(`[FIFO] Lỗi hoàn tồn kho lô trả hàng sp ${item.product_id}:`, fifoErr.message);
                        }
                    }
                    // Hàng lỗi / hỏng / chờ bảo hành -> Cộng vào kho hàng lỗi (defective_qty)
                    if (defectQty > 0) {
                        const masterDb = (pool && pool.hq) ? pool.hq : client;
                        await masterDb.query("UPDATE products SET defective_qty = defective_qty + $1 WHERE id = $2", [defectQty, item.product_id]);
                    }
                }
            }
        }
        
        await client.query(
            `UPDATE return_orders 
             SET status = 'COMPLETED', processed_at = NOW(), processed_by = $1, qc_notes = $2 
             WHERE id = $3`, 
            [processed_by || 'Nhân Viên QC', qc_notes || '', id]
        );
        await client.query('COMMIT');
        res.json({ success: true });
    } catch(e) { 
        await client.query('ROLLBACK'); 
        res.status(500).json({ success: false, error: e.message }); 
    } finally { client.release(); }
});

// Hủy phiếu trả hàng (Chỉ khi đang PENDING_QC)
router.delete('/returns/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const check = await pool.query('SELECT * FROM return_orders WHERE id = $1', [id]);
        if (check.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy phiếu trả hàng' });
        
        if (check.rows[0].status === 'COMPLETED') {
            return res.status(400).json({ success: false, error: 'Không thể xóa phiếu trả hàng đã được kiểm định & nhập kho!' });
        }

        const retOrd = check.rows[0];
        let retItems = [];
        try {
            const riRes = await pool.query('SELECT * FROM return_items WHERE return_order_id = $1', [id]);
            retItems = riRes.rows || [];
        } catch (e) {}

        await trashBin.moveToTrash(pool, {
            entity_type: 'ORDER',
            entity_label: 'Đơn hàng (Phiếu trả hàng)',
            original_id: retOrd.id,
            item_code: retOrd.return_code || ('TH-' + retOrd.id),
            item_title: `Phiếu trả hàng ${retOrd.return_code || ('#' + retOrd.id)} - ${retOrd.customer_name || ''}`,
            item_subtitle: `Đơn gốc: ${retOrd.order_code || ('#' + retOrd.order_id)} • Lý do: ${retOrd.reason || ''}`,
            amount: parseFloat(retOrd.total_refund || 0),
            source_module: 'return-orders',
            req,
            payload: { sub_type: 'RETURN_ORDER', return_order: retOrd, return_items: retItems }
        });

        await pool.query('DELETE FROM return_items WHERE return_order_id = $1', [id]);
        await pool.query('DELETE FROM return_orders WHERE id = $1', [id]);
        res.json({ success: true, trashed: true, message: '🗑️ Đã chuyển phiếu trả hàng vào Thùng Rác chờ Giám đốc duyệt!' });
    } catch(e) { res.status(500).json({ success: false, error: e.message }); }
});

// ====================================================================
// QUY TẮC BẢO VỆ CHỨNG TỪ & BẰNG CHỨNG XUẤT KHO (CHỐNG GIAN LẬN & PHỤC VỤ THUẾ)
// 1. Chỉ nhân sự tải ảnh mới được quyền xóa sửa sai
// 2. Chỉ được xóa trong vòng 15 phút. Quá 15 phút, ảnh bị khóa vĩnh viễn
// ====================================================================
const PROOF_LOCK_TIMEOUT_MS = 15 * 60 * 1000; // 15 phút

function normalizeProof(p) {
    if (!p) return null;
    if (typeof p === 'string') {
        let uploaded_at = null;
        const m = p.match(/(\d{13})/);
        if (m) {
            try {
                const ts = parseInt(m[1], 10);
                if (ts > 1500000000000 && ts < 2500000000000) {
                    uploaded_at = new Date(ts).toISOString();
                }
            } catch(e) {}
        }
        return {
            url: p,
            uploaded_at: uploaded_at,
            uploaded_by_id: null,
            uploaded_by_emp_id: null,
            uploaded_by_name: 'Kho (Lưu trữ)',
            uploaded_by_username: null
        };
    }
    return {
        url: p.url || '',
        uploaded_at: p.uploaded_at || null,
        uploaded_by_id: p.uploaded_by_id || null,
        uploaded_by_emp_id: p.uploaded_by_emp_id || null,
        uploaded_by_name: p.uploaded_by_name || 'Kho',
        uploaded_by_username: p.uploaded_by_username || null
    };
}

function checkCanDeleteProof(rawProof, user) {
    const p = normalizeProof(rawProof);
    if (!p || !p.url) {
        return { canDelete: false, code: 'INVALID_PROOF', error: 'Ảnh bằng chứng không hợp lệ!' };
    }

    // 1. Kiểm tra thời gian: nếu không có thời gian hoặc quá 15 phút -> Khóa vĩnh viễn
    if (!p.uploaded_at) {
        return {
            canDelete: false,
            code: 'PROOF_LOCKED',
            error: 'Ảnh chứng từ đã được lưu trữ vĩnh viễn để phục vụ giải trình cơ quan thuế & kiểm toán! Không thể xóa.'
        };
    }

    const uploadTime = new Date(p.uploaded_at).getTime();
    if (isNaN(uploadTime)) {
        return {
            canDelete: false,
            code: 'PROOF_LOCKED',
            error: 'Ảnh chứng từ đã được lưu trữ cố định để bảo vệ hồ sơ thuế.'
        };
    }

    const now = Date.now();
    const elapsedMs = now - uploadTime;
    if (elapsedMs > PROOF_LOCK_TIMEOUT_MS) {
        const elapsedMinutes = Math.floor(elapsedMs / (60 * 1000));
        return {
            canDelete: false,
            code: 'PROOF_LOCKED',
            error: `Đã quá thời hạn sửa sai (${elapsedMinutes} phút, tối đa 15 phút)! Ảnh đã bị khóa vĩnh viễn để lưu trữ báo cáo giải trình cơ quan thuế và bằng chứng giao nhận.`
        };
    }

    // 2. Kiểm tra quyền sở hữu (Chỉ người đăng mới được xóa sửa sai trong 15 phút)
    if (!user) {
        return {
            canDelete: false,
            code: 'UNAUTHORIZED',
            error: 'Yêu cầu đăng nhập để xác thực quyền xóa ảnh!'
        };
    }

    const isOwner = (
        (p.uploaded_by_id && user.id && String(p.uploaded_by_id) === String(user.id)) ||
        (p.uploaded_by_username && user.username && p.uploaded_by_username.toLowerCase() === user.username.toLowerCase()) ||
        (p.uploaded_by_emp_id && user.emp_id && String(p.uploaded_by_emp_id) === String(user.emp_id))
    );

    if (!isOwner) {
        return {
            canDelete: false,
            code: 'PERMISSION_DENIED',
            error: `Bạn không thể xóa ảnh này! Chỉ nhân sự đã tải ảnh lên (${p.uploaded_by_name || 'người đăng'}) mới có quyền xóa sửa sai trong vòng 15 phút.`
        };
    }

    const remainingMinutes = Math.max(1, Math.ceil((PROOF_LOCK_TIMEOUT_MS - elapsedMs) / (60 * 1000)));
    return { canDelete: true, remainingMinutes };
}

function retainLockedProofs(oldRaw, updatedProofs, currentUser) {
    let oldList = [];
    if (Array.isArray(oldRaw)) oldList = oldRaw;
    else if (typeof oldRaw === 'string' && oldRaw.trim()) {
        try { oldList = JSON.parse(oldRaw); } catch(e) {}
    }
    const result = [...updatedProofs];
    oldList.forEach(oldItem => {
        const check = checkCanDeleteProof(oldItem, currentUser);
        if (!check.canDelete) {
            const normOld = normalizeProof(oldItem);
            const exists = result.some(item => {
                const normItem = normalizeProof(item);
                return normItem && normItem.url === normOld.url;
            });
            if (!exists) {
                result.push(normOld);
            }
        }
    });
    return result;
}

// API ĐIỀU PHỐI & XÁC NHẬN GÁN KHO CHI NHÁNH XUẤT HÀNG (Dành cho Thủ Kho Hội Sở, Sale Hội Sở & Quản Trị)
router.put('/:id/assign-warehouse', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const orderId = parseInt(req.params.id, 10);
        if (!orderId || isNaN(orderId)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Mã định danh đơn hàng không hợp lệ!' });
        }

        const scope = getOrderAccessScope(req);
        const whConfig = await loadWarehousesConfig(client);

        // Thủ kho chi nhánh bị khóa cứng không được phép điều phối đơn sang kho chi nhánh khác
        if (scope.isRestrictedKeeper) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false,
                error: '⛔ Tài khoản Thủ kho chi nhánh bị khóa quyền điều phối sang kho khác! Chỉ nhân sự Hội sở / Quản trị mới được điều phối kho.'
            });
        }

        const ordRes = await client.query(`
            SELECT o.id, o.order_code, o.status, o.customer_id, o.warehouse_id, o.warehouse_name,
                   o.created_by_user_id, e.user_id as salesperson_user_id, e.emp_code as salesperson_code
            FROM orders o
            LEFT JOIN employees e ON o.employee_id = e.id
            WHERE o.id = $1
            FOR UPDATE OF o
        `, [orderId]);

        if (ordRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng cần điều phối!' });
        }
        const ordData = ordRes.rows[0];

        if (scope.isBranchSale) {
            const isOwnOrder = (ordData.created_by_user_id === scope.userId)
                || (ordData.salesperson_user_id === scope.userId)
                || (scope.empCode && String(ordData.salesperson_code || '').toUpperCase() === scope.empCode.toUpperCase());
            if (!isOwnOrder) {
                await client.query('ROLLBACK');
                return res.status(403).json({
                    success: false,
                    error: '⛔ Đơn hàng này thuộc nhân viên khác, bạn không có quyền điều chỉnh kho!'
                });
            }
        }

        if (ordData.status === 'COMPLETED' && !canEditCompletedOrder(req)) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false,
                error: '⛔ Đơn hàng đã HOÀN THÀNH nên bị khóa điều phối kho xuất!'
            });
        }
        if (['CANCELLED', 'RETURNED'].includes(ordData.status)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: '⚠️ Đơn hàng đã Hủy hoặc Trả hàng nên không thể điều phối xuất kho!'
            });
        }

        const { items, warehouse_id: bulkWarehouseId, promote_to_shipping_cmd } = req.body || {};
        const incomingItems = Array.isArray(items) ? items : [];

        const curItemsRes = await client.query(
            "SELECT id, product_id, quantity, serial_number, warehouse_id, warehouse_name FROM order_items WHERE order_id = $1 ORDER BY id ASC",
            [orderId]
        );

        const resolvedWhList = [];
        for (const curOi of curItemsRes.rows) {
            let matchedInput = incomingItems.find(it => Number(it.order_item_id || it.id) === Number(curOi.id));
            if (!matchedInput && incomingItems.length > 0 && curOi.product_id) {
                const samePidMatches = incomingItems.filter(it => Number(it.product_id) === Number(curOi.product_id));
                if (samePidMatches.length === 1) matchedInput = samePidMatches[0];
            }

            const oldWhId = curOi.warehouse_id || ordData.warehouse_id || whConfig.defaultWh.id;
            const requestedWhId = (matchedInput && matchedInput.warehouse_id)
                ? matchedInput.warehouse_id
                : (bulkWarehouseId || oldWhId);
            const newWhInfo = resolveWarehouseInfo(whConfig, requestedWhId, matchedInput?.warehouse_name || curOi.warehouse_name);
            const newSerial = (matchedInput && matchedInput.serial_number !== undefined)
                ? String(matchedInput.serial_number || '').trim()
                : (curOi.serial_number || '');

            await client.query(`
                UPDATE order_items
                SET warehouse_id = $1,
                    warehouse_name = $2,
                    serial_number = $3
                WHERE id = $4 AND order_id = $5
            `, [newWhInfo.id, newWhInfo.name, newSerial, curOi.id, orderId]);

            const hadExplicitWh = Boolean(curOi.warehouse_id || ordData.warehouse_id);
            const itemQty = parseFloat(curOi.quantity) || 0;
            if (hadExplicitWh && oldWhId !== newWhInfo.id && curOi.product_id && itemQty > 0) {
                try {
                    await fifoInventory.transferProductStockBetweenWarehouses(client, curOi.product_id, oldWhId, newWhInfo.id, itemQty);
                } catch (trErr) {
                    console.error(`[DISPATCH-WH] Lỗi điều chuyển tồn kho SP ${curOi.product_id} từ ${oldWhId} -> ${newWhInfo.id}:`, trErr.message);
                }
            }

            resolvedWhList.push(newWhInfo);
        }

        if (resolvedWhList.length === 0) {
            const fallbackWhInfo = resolveWarehouseInfo(whConfig, bulkWarehouseId || ordData.warehouse_id || whConfig.defaultWh.id);
            resolvedWhList.push(fallbackWhInfo);
        }

        const uniqueWhIds = [...new Set(resolvedWhList.map(w => w.id).filter(Boolean))];
        const uniqueWhNames = [...new Set(resolvedWhList.map(w => w.name).filter(Boolean))];
        const primaryOrderWhId = uniqueWhIds[0] || whConfig.defaultWh.id;
        const summaryOrderWhName = uniqueWhNames.join(' + ') || whConfig.defaultWh.name;

        let nextStatus = ordData.status;
        if (Boolean(promote_to_shipping_cmd) && ['PENDING', 'PROCESSING'].includes(ordData.status)) {
            nextStatus = 'SHIPPING_CMD';
        }

        const roleLabel = scope.isKeeperRole
            ? 'Kho Hội Sở'
            : (scope.isAdmin ? 'Ban Quản Trị' : (scope.isBranchSale ? 'Sale CN' : 'Sale Hội Sở'));
        const actorName = `${req.user?.full_name || req.user?.username || 'Điều phối Hội sở'} (${roleLabel})`;

        const updOrdRes = await client.query(`
            UPDATE orders
            SET warehouse_id = $1,
                warehouse_name = $2,
                warehouse_dispatch_confirmed = TRUE,
                warehouse_dispatched_by = $3,
                warehouse_dispatched_at = NOW(),
                status = $4
            WHERE id = $5
            RETURNING warehouse_dispatched_at
        `, [primaryOrderWhId, summaryOrderWhName, actorName, nextStatus, orderId]);

        await client.query('COMMIT');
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
            } else {
                const hqStatusChanged = Boolean(nextStatus && ordData.status && String(nextStatus).toUpperCase() !== String(ordData.status).toUpperCase());
                intercompanyInfo = await intercompanyOrder.syncHqOrderStatusBackToSubsidiary({
                    hqOrderId: orderId,
                    actorUser: req.user,
                    statusChanged: hqStatusChanged
                });
            }
        } catch (icErr) {
            console.error('[IntercompanyOrder] PUT /orders/:id/assign-warehouse sync error:', icErr.message);
        }
        const icMsg = (intercompanyInfo && !intercompanyInfo.skipped && intercompanyInfo.message)
            ? ` • ${intercompanyInfo.message}`
            : ((intercompanyInfo && !intercompanyInfo.skipped && (intercompanyInfo.created_po || intercompanyInfo.created_hq_order))
                ? ` • Đã tự động tạo PO ${intercompanyInfo.po_code} & Đơn Hội sở ${intercompanyInfo.hq_order_code} (Đang xử lý)`
                : '');
        res.json({
            success: true,
            intercompany: intercompanyInfo && !intercompanyInfo.skipped ? intercompanyInfo : undefined,
            message: `Đã xác nhận điều phối đơn ${ordData.order_code} về [${summaryOrderWhName}]!${icMsg}`,
            data: {
                order_id: orderId,
                order_code: ordData.order_code,
                status: nextStatus,
                warehouse_id: primaryOrderWhId,
                warehouse_name: summaryOrderWhName,
                is_split_warehouse: uniqueWhIds.length > 1,
                warehouse_dispatch_confirmed: true,
                warehouse_dispatched_by: actorName,
                warehouse_dispatched_at: updOrdRes.rows[0]?.warehouse_dispatched_at || new Date().toISOString()
            }
        });
    } catch (err) {
        await client.query('ROLLBACK');
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// API DÀNH RIÊNG CHO KHO: Cập nhật vận chuyển & Serial (Bảo toàn tuyệt đối Giá tiền)
router.put('/:id/wms-out', async (req, res) => {
    const client = await pool.connect();
    const fs = require('fs');
    const path = require('path');
    try {
        await client.query('BEGIN');
        const { id } = req.params;
        const { 
            delivery_company, carrier_address, driver_name, vehicle_plate, license_plate, 
            recipient_name, recipient_phone, shipping_note, notes, status, items, delivery_proofs,
            shipping_fee, station_fee, packaging_fee, handling_fee, other_fee, other_fee_note, cost_fund_source,
            dispatched_by, fee_payer
        } = req.body;

        const hasFeeUpdate = shipping_fee !== undefined || station_fee !== undefined || packaging_fee !== undefined || handling_fee !== undefined || other_fee !== undefined || fee_payer !== undefined;
        const shipFee = shipping_fee !== undefined ? parseSafeNum(shipping_fee) : null;
        const stnFee = station_fee !== undefined ? parseSafeNum(station_fee) : null;
        const packFee = packaging_fee !== undefined ? parseSafeNum(packaging_fee) : null;
        const handFee = handling_fee !== undefined ? parseSafeNum(handling_fee) : null;
        const othFee = other_fee !== undefined ? parseSafeNum(other_fee) : null;
        const othFeeNote = other_fee_note !== undefined ? other_fee_note : null;
        const fundSource = cost_fund_source !== undefined ? cost_fund_source : null;
        const feePayerVal = fee_payer !== undefined ? ((fee_payer === 'CUSTOMER') ? 'CUSTOMER' : 'SHOP') : null;

        // Xử lý Người xuất kho, Mức hoa hồng xuất kho & Khóa bảo mật "Mù Kho Khác"
        const scope = getOrderAccessScope(req);
        const whConfig = await loadWarehousesConfig(client);
        let finalDispatchedBy = dispatched_by ? parseInt(dispatched_by, 10) : null;
        const curOrd = await client.query("SELECT customer_id, status, order_code, dispatched_by, gross_profit, total_amount, cost_of_goods, delivery_proofs, notes, warehouse_id FROM orders WHERE id = $1 FOR UPDATE", [id]);
        if (curOrd.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng!' });
        }
        const ordData = curOrd.rows[0] || {};

        if (scope.isRestrictedKeeper) {
            if (!['SHIPPING_CMD', 'PACKED', 'SHIPPED'].includes(ordData.status)) {
                await client.query('ROLLBACK');
                return res.status(403).json({
                    success: false,
                    error: '⛔ Đơn hàng này chưa có Lệnh Xuất Kho hoặc đã khóa, tài khoản Thủ kho không có quyền thao tác!'
                });
            }
            if (status && !['SHIPPING_CMD', 'PACKED', 'SHIPPED'].includes(status)) {
                await client.query('ROLLBACK');
                return res.status(403).json({
                    success: false,
                    error: '⛔ Tài khoản Thủ kho chỉ được chuyển trạng thái trong phạm vi xuất kho (Lệnh xuất / Đã đóng gói / Đã giao)!'
                });
            }
            const oiCheck = await client.query(
                `SELECT 1 FROM order_items WHERE order_id = $1 AND COALESCE(NULLIF(warehouse_id, ''), 'W_1787251173853') = ANY($2::text[]) LIMIT 1`,
                [id, scope.allowedWhIds]
            );
            const emptyCheck = await client.query('SELECT 1 FROM order_items WHERE order_id = $1 LIMIT 1', [id]);
            const hasWhAccess = oiCheck.rows.length > 0 || (emptyCheck.rows.length === 0 && scope.allowedWhIds.includes(String(ordData.warehouse_id || whConfig.defaultWh.id)));
            if (!hasWhAccess) {
                await client.query('ROLLBACK');
                return res.status(403).json({
                    success: false,
                    error: '⛔ Lệnh xuất kho này thuộc kho chi nhánh khác, tài khoản của bạn không có quyền thao tác!'
                });
            }
        }
        const effectiveWmsStatus = status || ordData.status;
        let beforeWmsCustDebt = 0;
        if (ordData.customer_id && customerDebt.isActuallyShippedStatus(effectiveWmsStatus)) {
            const beforeDetail = await customerDebt.calculatePartnerBalanceDetail(client, ordData.customer_id);
            beforeWmsCustDebt = beforeDetail.currentDebt;
        }

        if (!finalDispatchedBy) {
            finalDispatchedBy = ordData.dispatched_by;
            if (!finalDispatchedBy && req.user) {
                const userEmp = await client.query("SELECT id FROM employees WHERE user_id = $1 LIMIT 1", [req.user.id]);
                if (userEmp.rows.length > 0) finalDispatchedBy = userEmp.rows[0].id;
            }
            if (!finalDispatchedBy) {
                const defWh = await client.query("SELECT id FROM employees WHERE emp_code = 'NVKHO' LIMIT 1");
                if (defWh.rows.length > 0) finalDispatchedBy = defWh.rows[0].id;
            }
        }

        const polRes = await client.query("SELECT rate_per_order, profit_percent FROM warehouse_kpi_policies WHERE id = 1 LIMIT 1");
        const ratePerOrder = polRes.rows[0] ? parseFloat(polRes.rows[0].rate_per_order) || 0 : 20000;
        const profitPercent = polRes.rows[0] ? parseFloat(polRes.rows[0].profit_percent) || 0 : 0;

        let orderGp = parseFloat(ordData.gross_profit);
        if (isNaN(orderGp)) {
            const tot = parseFloat(ordData.total_amount) || 0;
            const cog = parseFloat(ordData.cost_of_goods) || 0;
            orderGp = Math.max(0, tot - cog);
        }
        orderGp = Math.max(0, orderGp || 0);

        const profitComm = Math.round(orderGp * (profitPercent / 100));
        const rateWhCommission = ratePerOrder + profitComm;

        // Xử lý Upload Ảnh Giao Hàng (nếu có gửi kèm)
        let proofsJson = null;
        if (delivery_proofs !== undefined) {
            let proofUrls = [];
            if (Array.isArray(delivery_proofs)) {
                for (let i = 0; i < delivery_proofs.length; i++) {
                    const proof = delivery_proofs[i];
                    if (typeof proof === 'string' && proof.startsWith('data:image')) {
                        const matches = proof.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
                        const mime = matches ? matches[1] : 'image/jpeg';
                        const base64Str = matches ? matches[2] : proof.replace(/^data:image\/\w+;base64,/, '');
                        const buffer = Buffer.from(base64Str, 'base64');
                        const fileName = `proof_${id}_${Date.now()}_${i}.jpg`;
                        
                        const uploadResult = await googleDriveService.uploadFile({
                            buffer: buffer,
                            originalname: fileName,
                            mimetype: mime,
                            subfolder: 'proofs'
                        });
                        proofUrls.push({
                            url: uploadResult.url,
                            uploaded_at: new Date().toISOString(),
                            uploaded_by_id: req.user?.id || null,
                            uploaded_by_emp_id: req.user?.emp_id || null,
                            uploaded_by_name: req.user?.full_name || req.user?.username || 'Kho',
                            uploaded_by_username: req.user?.username || null
                        });
                    } else if (proof) {
                        proofUrls.push(normalizeProof(proof));
                    }
                }
            }
            // Bảo vệ các ảnh cũ đã bị khóa khỏi bị xóa mất khi submit form
            proofUrls = retainLockedProofs(ordData.delivery_proofs, proofUrls, req.user);
            proofsJson = JSON.stringify(proofUrls);
        }

        // Bảo vệ toàn vẹn ghi chú đơn hàng của Sale: không để template dán thùng đè lên ghi chú Sale
        const finalNotes = (notes !== undefined && notes !== null && notes !== 'Hàng điện tử - Dễ vỡ xin nhẹ tay' && String(notes).trim() !== '') ? notes : (ordData.notes || '');

        // Update thông tin giao vận, tình trạng và chi phí giao vận do kho cập nhật
        const isWmsDelivered = customerDebt.isActuallyShippedStatus(effectiveWmsStatus);
        await client.query(`
            UPDATE orders 
            SET delivery_company = COALESCE($1, delivery_company),
                driver_name = COALESCE($2, driver_name),
                license_plate = COALESCE($3, license_plate),
                notes = $4,
                status = COALESCE($5, status),
                delivery_proofs = COALESCE($6, delivery_proofs),
                carrier_address = COALESCE($7, carrier_address),
                recipient_name = COALESCE($8, recipient_name),
                recipient_phone = COALESCE($9, recipient_phone),
                vehicle_plate = COALESCE($10, vehicle_plate),
                shipping_note = COALESCE($11, shipping_note),
                shipping_fee = COALESCE($12, shipping_fee),
                station_fee = COALESCE($13, station_fee),
                packaging_fee = COALESCE($14, packaging_fee),
                handling_fee = COALESCE($15, handling_fee),
                other_fee = COALESCE($16, other_fee),
                other_fee_note = COALESCE($17, other_fee_note),
                cost_fund_source = COALESCE($18, cost_fund_source),
                dispatched_by = COALESCE($19, dispatched_by),
                dispatched_at = CASE WHEN $22::boolean THEN COALESCE(dispatched_at, NOW()) ELSE dispatched_at END,
                warehouse_commission = CASE WHEN $22::boolean THEN COALESCE(NULLIF(warehouse_commission, 0), $20) ELSE warehouse_commission END,
                fee_payer = COALESCE($21, fee_payer)
            WHERE id = $23
        `, [
            delivery_company, driver_name, license_plate, finalNotes, status, proofsJson,
            carrier_address, recipient_name, recipient_phone, vehicle_plate, shipping_note,
            shipFee, stnFee, packFee, handFee, othFee, othFeeNote, fundSource,
            finalDispatchedBy, rateWhCommission, feePayerVal,
            isWmsDelivered,
            id
        ]);

        // Tự động chèn chữ ký của nhân viên kho nếu có chữ ký lưu theo tài khoản và đơn chưa ký kho
        if (req.user && req.user.id) {
            try {
                const uSigRes = await client.query("SELECT signature_url, full_name, username FROM users WHERE id = $1 LIMIT 1", [req.user.id]);
                if (uSigRes.rows[0] && uSigRes.rows[0].signature_url) {
                    const uSig = uSigRes.rows[0].signature_url;
                    const uName = uSigRes.rows[0].full_name || uSigRes.rows[0].username || 'Thủ Kho Xuất';
                    await client.query(`
                        UPDATE orders 
                        SET warehouse_signature = COALESCE(warehouse_signature, $1),
                            warehouse_signed_name = COALESCE(warehouse_signed_name, $2),
                            warehouse_signed_at = COALESCE(warehouse_signed_at, NOW())
                        WHERE id = $3 AND warehouse_signature IS NULL
                    `, [uSig, uName, id]);
                }
            } catch (sigErr) {
                console.warn('Cảnh báo tự động gắn chữ ký kho:', sigErr.message);
            }
        }

        // Tự động tính lại lợi nhuận chuẩn xác nếu kho cập nhật chi phí
        if (hasFeeUpdate) {
            try {
                await recalculateOrderProfit(id, client);
            } catch (recalcErr) {
                console.warn('Cảnh báo tính lại lợi nhuận sau khi kho cập nhật chi phí:', recalcErr.message);
            }

            // Đồng bộ sang Sổ Quỹ Kế Toán (cash_transactions)
            try {
                const ordRes = await client.query('SELECT order_code, customer_name, cost_fund_source, sync_accounting FROM orders WHERE id = $1', [id]);
                const ord = ordRes.rows[0];
                if (ord && ord.sync_accounting !== false) {
                    const orderCode = ord.order_code;
                    const custName = ord.customer_name || 'Khách Lẻ';
                    const fSource = ord.cost_fund_source || 'TIEN_MAT_QUY';
                    const pMethod = (fSource === 'TIEN_MAT_QUY' || fSource === 'Tiền Mặt') ? 'Tiền Mặt' : 'Chuyển Khoản';
                    const orderIdInt = parseInt(id, 10);

                    await client.query("DELETE FROM cash_transactions WHERE order_id = $1 AND cost_type IS NOT NULL", [orderIdInt]);

                    const fRes = await client.query(`
                        SELECT COALESCE(NULLIF(shipping_fee, '')::numeric, 0) as s_fee,
                               COALESCE(NULLIF(station_fee, '')::numeric, 0) as st_fee,
                               COALESCE(NULLIF(packaging_fee, '')::numeric, 0) as p_fee,
                               COALESCE(NULLIF(handling_fee, '')::numeric, 0) as h_fee,
                               COALESCE(NULLIF(other_fee, '')::numeric, 0) as o_fee,
                               other_fee_note
                        FROM orders WHERE id = $1
                    `, [orderIdInt]);
                    const fees = fRes.rows[0] || {};

                    if (fees.s_fee > 0) {
                        await client.query(`
                            INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                            VALUES ($1, 'CHI', $2, $3, $4, 'Phí vận chuyển giao hàng', 'KHONG_HOA_DON', $5, $6, $7, $8, 'SHIPPING', NOW())
                        `, ['PC-VC-' + orderCode, delivery_company || 'Đơn vị vận chuyển', fees.s_fee, pMethod, fSource, `Cước vận chuyển đơn hàng ${orderCode} (${custName})`, orderIdInt, orderCode]);
                    }
                    if (fees.st_fee > 0) {
                        await client.query(`
                            INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                            VALUES ($1, 'CHI', 'Xe trung chuyển chành', $2, $3, 'Phí gửi hàng ra chành', 'KHONG_HOA_DON', $4, $5, $6, $7, 'STATION', NOW())
                        `, ['PC-CH-' + orderCode, fees.st_fee, pMethod, fSource, `Phí gửi hàng ra chành xe cho đơn ${orderCode} (${custName})`, orderIdInt, orderCode]);
                    }
                    if (fees.p_fee > 0) {
                        await client.query(`
                            INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                            VALUES ($1, 'CHI', 'Đóng gói / Pallet', $2, $3, 'Phí đóng gói hàng hóa', 'KHONG_HOA_DON', $4, $5, $6, $7, 'PACKAGING', NOW())
                        `, ['PC-DG-' + orderCode, fees.p_fee, pMethod, fSource, `Phí đóng gói pallet, kiện gỗ cho đơn ${orderCode} (${custName})`, orderIdInt, orderCode]);
                    }
                    if (fees.h_fee > 0) {
                        await client.query(`
                            INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                            VALUES ($1, 'CHI', 'Đội bốc xếp / Xe cẩu', $2, $3, 'Phí bốc xếp & nâng hạ', 'KHONG_HOA_DON', $4, $5, $6, $7, 'HANDLING', NOW())
                        `, ['PC-BX-' + orderCode, fees.h_fee, pMethod, fSource, `Phí bốc vác, nâng hạ thiết bị cho đơn ${orderCode} (${custName})`, orderIdInt, orderCode]);
                    }
                    if (fees.o_fee > 0) {
                        await client.query(`
                            INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, order_id, order_code, cost_type, created_at)
                            VALUES ($1, 'CHI', 'Chi phí khác', $2, $3, 'Chi phí phụ trợ đơn hàng', 'KHONG_HOA_DON', $4, $5, $6, $7, 'OTHER', NOW())
                        `, ['PC-KP-' + orderCode, fees.o_fee, pMethod, fSource, `${fees.other_fee_note || 'Chi phí ngoài'} cho đơn hàng ${orderCode} (${custName})`, orderIdInt, orderCode]);
                    }
                }
            } catch (cashErr) {
                console.warn('Cảnh báo đồng bộ Sổ Quỹ từ kho:', cashErr.message);
            }
        }

        // Lấy thông tin khách hàng, mã đơn và ngày bán hàng trước khi chạy vòng lặp
        const custNameRes = await client.query('SELECT customer_name, customer_phone, order_code, created_at FROM orders WHERE id=$1', [id]);
        const warrantyCustomer = custNameRes.rows[0]?.customer_name || 'Khách Lẻ';
        const warrantyPhone = custNameRes.rows[0]?.customer_phone || '';
        const orderCode = custNameRes.rows[0]?.order_code || '';
        const orderSaleDate = custNameRes.rows[0]?.created_at || new Date();

        // Update Serial & Warehouse Xuất Hàng (Khóa đổi kho đối với Thủ kho & Bảo toàn mặt hàng kho khác trên Đơn ghép đa kho)
        if (items && items.length > 0) {
            for (let i of items) {
                const oiId = parseInt(i.order_item_id || i.id, 10);
                let curOiRes;
                if (oiId && !isNaN(oiId)) {
                    curOiRes = await client.query(
                        "SELECT oi.id, oi.product_id, oi.warehouse_id, oi.warehouse_name, oi.quantity, oi.warranty_type, oi.warranty_months, COALESCE(oi.product_name, p.product_name) as product_name FROM order_items oi LEFT JOIN products p ON oi.product_id = p.id WHERE oi.id = $1 AND oi.order_id = $2 LIMIT 1",
                        [oiId, id]
                    );
                } else {
                    curOiRes = await client.query(
                        "SELECT oi.id, oi.product_id, oi.warehouse_id, oi.warehouse_name, oi.quantity, oi.warranty_type, oi.warranty_months, COALESCE(oi.product_name, p.product_name) as product_name FROM order_items oi LEFT JOIN products p ON oi.product_id = p.id WHERE oi.product_id = $1 AND oi.order_id = $2 LIMIT 1",
                        [i.product_id, id]
                    );
                }
                const curOi = curOiRes.rows[0];
                if (!curOi) continue;

                const effProdId = curOi.product_id || i.product_id;
                const oldWhId = curOi.warehouse_id || ordData.warehouse_id || whConfig.defaultWh.id;

                if (scope.isRestrictedKeeper) {
                    // Nếu dòng hàng này trên Đơn ghép được chỉ định xuất tại kho chi nhánh khác -> Bỏ qua 100% để kho kia tự xuất, không ghi đè!
                    if (!scope.allowedWhIds.includes(String(oldWhId))) {
                        continue;
                    }
                    // Khóa đổi kho cứng: Thủ kho không được tự ý chuyển mặt hàng sang kho chi nhánh khác ngoài phạm vi cho phép
                    if (i.warehouse_id && String(i.warehouse_id) !== String(oldWhId) && !scope.allowedWhIds.includes(String(i.warehouse_id))) {
                        await client.query('ROLLBACK');
                        return res.status(403).json({
                            success: false,
                            error: '⛔ Khóa đổi kho: Tài khoản Thủ kho không được phép chuyển mặt hàng sang kho chi nhánh khác!'
                        });
                    }
                }

                const newWhInfo = resolveWarehouseInfo(whConfig, i.warehouse_id || oldWhId, i.warehouse_name || curOi.warehouse_name);
                const newWhId = newWhInfo.id;
                const newWhName = newWhInfo.name;
                const itemQty = parseFloat(curOi.quantity) || 1;
                const warType = curOi.warranty_type || 'STANDARD';
                const warMonths = resolveWarrantyMonths(curOi.product_name || i.product_name, curOi.warranty_months || i.warranty_months, warType);

                await client.query(`
                    UPDATE order_items 
                    SET serial_number = $1,
                        warehouse_id = $2,
                        warehouse_name = $3
                    WHERE id = $4 AND order_id = $5
                `, [i.serial_number || '', newWhId, newWhName, curOi.id, id]);

                // Nếu kho xuất thực tế thay đổi so với kho ban đầu đã gán tường minh -> Điều chuyển trừ tồn kho đúng kho!
                const hadExplicitWmsWh = Boolean(curOi.warehouse_id || ordData.warehouse_id);
                if (hadExplicitWmsWh && oldWhId !== newWhId && itemQty > 0 && effProdId) {
                    try {
                        await fifoInventory.transferProductStockBetweenWarehouses(client, effProdId, oldWhId, newWhId, itemQty);
                    } catch (whErr) {
                        console.error(`[WMS] Lỗi điều chuyển tồn kho sp ${effProdId} từ ${oldWhId} sang ${newWhId}:`, whErr.message);
                    }
                }

                // Tự động kích hoạt/đồng bộ bảo hành theo đúng ngày bán đơn hàng
                if (i.serial_number && String(i.serial_number).trim() !== '' && effProdId) {
                    const rawSerials = splitSerialNumbers(i.serial_number);
                    for (const sn of rawSerials) {
                        if (warType === 'NO_WARRANTY') {
                            await client.query(`
                                INSERT INTO warranties (serial_number, sku, customer_name, customer_phone, warranty_months, activated_at, product_id, status, notes, order_id, order_code) 
                                VALUES (
                                    $1, 
                                    (SELECT sku FROM products WHERE id = $2), 
                                    $3, 
                                    $4,
                                    0, 
                                    $5,
                                    $2,
                                    'NO_WARRANTY',
                                    'Bán giá sỉ không bảo hành - Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ',
                                    $6,
                                    $7
                                )
                                ON CONFLICT (serial_number) DO UPDATE 
                                SET activated_at = EXCLUDED.activated_at, 
                                    customer_name = COALESCE(EXCLUDED.customer_name, warranties.customer_name),
                                    customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), warranties.customer_phone),
                                    sku = COALESCE(EXCLUDED.sku, warranties.sku),
                                    product_id = COALESCE(EXCLUDED.product_id, warranties.product_id),
                                    status = 'NO_WARRANTY',
                                    warranty_months = 0,
                                    notes = 'Bán giá sỉ không bảo hành - Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ',
                                    order_id = EXCLUDED.order_id,
                                    order_code = EXCLUDED.order_code
                            `, [sn, effProdId, warrantyCustomer, warrantyPhone, orderSaleDate, id, orderCode]);
                        } else {
                            await client.query(`
                                INSERT INTO warranties (serial_number, sku, customer_name, customer_phone, warranty_months, activated_at, product_id, status, order_id, order_code) 
                                VALUES (
                                    $1, 
                                    (SELECT sku FROM products WHERE id = $2), 
                                    $3, 
                                    $4,
                                    $5, 
                                    $6,
                                    $2,
                                    'ACTIVE',
                                    $7,
                                    $8
                                )
                                ON CONFLICT (serial_number) DO UPDATE 
                                SET activated_at = EXCLUDED.activated_at, 
                                    customer_name = COALESCE(EXCLUDED.customer_name, warranties.customer_name),
                                    customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), warranties.customer_phone),
                                    sku = COALESCE(EXCLUDED.sku, warranties.sku),
                                    product_id = COALESCE(EXCLUDED.product_id, warranties.product_id),
                                    warranty_months = EXCLUDED.warranty_months,
                                    status = COALESCE(warranties.status, 'ACTIVE'),
                                    order_id = COALESCE(EXCLUDED.order_id, warranties.order_id),
                                    order_code = COALESCE(EXCLUDED.order_code, warranties.order_code)
                            `, [sn, effProdId, warrantyCustomer, warrantyPhone, warMonths, orderSaleDate, id, orderCode]);
                        }
                    }
                }
            }

            // Đồng bộ lại kho tổng hợp lên bảng orders để danh sách đơn & lệnh xuất luôn nhất quán 100%
            const syncWhRes = await client.query(
                "SELECT warehouse_id, warehouse_name FROM order_items WHERE order_id = $1 ORDER BY id ASC",
                [id]
            );
            const syncWhIds = [...new Set(syncWhRes.rows.map(r => r.warehouse_id).filter(Boolean))];
            const syncWhNames = [...new Set(syncWhRes.rows.map(r => r.warehouse_name).filter(Boolean))];
            if (syncWhIds.length > 0) {
                const syncPrimaryWhId = syncWhIds[0];
                const syncSummaryWhName = syncWhNames.join(' + ');
                if (!scope.isRestrictedKeeper) {
                    const hqActor = `${req.user?.full_name || req.user?.username || 'Kho Hội Sở'} (${scope.isAdmin ? 'Ban Quản Trị' : 'Kho Hội Sở'})`;
                    await client.query(`
                        UPDATE orders
                        SET warehouse_id = $1,
                            warehouse_name = $2,
                            warehouse_dispatch_confirmed = TRUE,
                            warehouse_dispatched_by = COALESCE(warehouse_dispatched_by, $3),
                            warehouse_dispatched_at = COALESCE(warehouse_dispatched_at, NOW())
                        WHERE id = $4
                    `, [syncPrimaryWhId, syncSummaryWhName, hqActor, id]);
                } else {
                    await client.query(`
                        UPDATE orders
                        SET warehouse_id = $1,
                            warehouse_name = $2
                        WHERE id = $3
                    `, [syncPrimaryWhId, syncSummaryWhName, id]);
                }
            }
        }

        // Kiểm tra hạn mức công nợ & đồng bộ công nợ khách hàng khi kho xác nhận Giao Hàng (SHIPPED / COMPLETED)
        if (ordData.customer_id && customerDebt.isActuallyShippedStatus(effectiveWmsStatus)) {
            const debtCheck = await customerDebt.checkDeliveryDebtLimitAfterUpdate(client, {
                customerId: ordData.customer_id,
                beforeDebt: beforeWmsCustDebt,
                orderCode: ordData.order_code
            });
            if (!debtCheck.allowed) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    code: debtCheck.code,
                    error: debtCheck.error
                });
            }
        }
        if (ordData.customer_id) {
            await syncCustomerBalance(client, ordData.customer_id);
        }

        await client.query('COMMIT');
        let reverseSyncInfo = null;
        try {
            if (!req.company || req.company.is_hq) {
                const wmsStatusChanged = Boolean(effectiveWmsStatus && ordData.status && String(effectiveWmsStatus).toUpperCase() !== String(ordData.status).toUpperCase());
                reverseSyncInfo = await intercompanyOrder.syncHqOrderStatusBackToSubsidiary({
                    hqOrderId: parseInt(id, 10),
                    actorUser: req.user,
                    statusChanged: wmsStatusChanged
                });
            }
        } catch (icErr) {
            console.error('[IntercompanyOrder] PUT /orders/:id/wms-out reverse sync error:', icErr.message);
        }
        try {
            if (ordData.customer_id && (effectiveWmsStatus !== ordData.status || delivery_company)) {
                const { notifyOrderStatusChanged } = require('../services/portalPush.service');
                notifyOrderStatusChanged(ordData.customer_id, id, ordData.order_code, effectiveWmsStatus || 'SHIPPED', {
                    carrier: delivery_company || '',
                    plate: license_plate || vehicle_plate || ''
                });
            }
        } catch (_) {}
        res.json({
            success: true,
            proofUrls: proofsJson ? JSON.parse(proofsJson) : [],
            intercompany: reverseSyncInfo && !reverseSyncInfo.skipped ? reverseSyncInfo : undefined
        });
    } catch(e) { 
        await client.query('ROLLBACK'); 
        res.status(500).json({ success: false, error: e.message }); 
    } finally { client.release(); }
});

// [WMS] TẢI LÊN VÀ TỰ ĐỘNG LƯU ẢNH BẰNG CHỨNG GIAO NHẬN (GCS) KÈM METADATA NGƯỜI ĐĂNG & MỐC 15 PHÚT
router.post('/:id/proofs', async (req, res) => {
    try {
        const { id } = req.params;
        const { file_data, file_name, image } = req.body;
        const dataUri = file_data || image;
        if (!dataUri) {
            return res.status(400).json({ success: false, error: 'Thiếu dữ liệu hình ảnh (file_data)' });
        }

        const matches = dataUri.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
        const mimeType = matches ? matches[1] : 'image/jpeg';
        const base64Str = matches ? matches[2] : dataUri.replace(/^data:image\/\w+;base64,/, '');
        const buffer = Buffer.from(base64Str, 'base64');
        const ext = file_name ? path.extname(file_name) || '.jpg' : '.jpg';
        const rawFileName = `proof_${id}_${Date.now()}${ext}`;

        // Upload trực tiếp lên Google Cloud Storage (Tự động nén qua sharp)
        const uploadResult = await googleDriveService.uploadFile({
            buffer,
            originalname: rawFileName,
            mimetype: mimeType,
            subfolder: 'proofs'
        });

        const newUrl = uploadResult.url;

        // Lấy và cập nhật mảng delivery_proofs của đơn hàng trong database
        const curRes = await pool.query("SELECT delivery_proofs FROM orders WHERE id = $1", [id]);
        if (curRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng' });
        }

        let proofs = [];
        const rawProofs = curRes.rows[0].delivery_proofs;
        if (Array.isArray(rawProofs)) {
            proofs = rawProofs;
        } else if (typeof rawProofs === 'string' && rawProofs.trim()) {
            try { proofs = JSON.parse(rawProofs); } catch(e) { proofs = []; }
        }
        if (!Array.isArray(proofs)) proofs = [];

        // Lưu thông tin người tải lên và mốc thời gian để khóa sau 15 phút
        const newProofItem = {
            url: newUrl,
            uploaded_at: new Date().toISOString(),
            uploaded_by_id: req.user?.id || null,
            uploaded_by_emp_id: req.user?.emp_id || null,
            uploaded_by_name: req.user?.full_name || req.user?.username || 'Kho',
            uploaded_by_username: req.user?.username || null
        };

        proofs.push(newProofItem);

        await pool.query("UPDATE orders SET delivery_proofs = $1 WHERE id = $2", [JSON.stringify(proofs), id]);

        if (!req.company || req.company.is_hq) {
            intercompanyOrder.syncHqOrderStatusBackToSubsidiary({
                hqOrderId: parseInt(id, 10),
                actorUser: req.user
            }).catch((icErr) => console.error('[IntercompanyOrder] POST /orders/:id/proofs reverse sync error:', icErr.message));
        }

        return res.json({
            success: true,
            url: newUrl,
            proof: newProofItem,
            delivery_proofs: proofs,
            message: 'Đã tải lên và lưu ảnh bằng chứng! (Có 15 phút để sửa sai nếu đăng nhầm)'
        });
    } catch(err) {
        console.error('Lỗi POST /api/orders/:id/proofs:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
});

// [WMS] XÓA ẢNH BẰNG CHỨNG GIAO NHẬN (CHỈ CHO PHÉP CHÍNH NGƯỜI TẢI XÓA TRONG VÒNG 15 PHÚT)
router.delete('/:id/proofs', async (req, res) => {
    try {
        const { id } = req.params;
        const { url, index } = req.body;

        const curRes = await pool.query("SELECT delivery_proofs FROM orders WHERE id = $1", [id]);
        if (curRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng' });
        }

        let proofs = [];
        const rawProofs = curRes.rows[0].delivery_proofs;
        if (Array.isArray(rawProofs)) {
            proofs = rawProofs;
        } else if (typeof rawProofs === 'string' && rawProofs.trim()) {
            try { proofs = JSON.parse(rawProofs); } catch(e) { proofs = []; }
        }
        if (!Array.isArray(proofs)) proofs = [];

        let targetIndex = -1;
        if (typeof index === 'number' && index >= 0 && index < proofs.length) {
            targetIndex = index;
        } else if (url) {
            targetIndex = proofs.findIndex(p => {
                const norm = normalizeProof(p);
                return norm && norm.url === url;
            });
        }

        if (targetIndex === -1) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy ảnh cần xóa trong đơn hàng!' });
        }

        const targetProof = proofs[targetIndex];
        const check = checkCanDeleteProof(targetProof, req.user);
        if (!check.canDelete) {
            return res.status(403).json({
                success: false,
                code: check.code || 'FORBIDDEN',
                error: check.error
            });
        }

        // Hợp lệ: Chính người tải thực hiện xóa sửa sai trong vòng 15 phút
        proofs.splice(targetIndex, 1);

        await pool.query("UPDATE orders SET delivery_proofs = $1 WHERE id = $2", [JSON.stringify(proofs), id]);

        return res.json({
            success: true,
            delivery_proofs: proofs,
            message: 'Đã xóa ảnh sửa sai thành công trong thời gian cho phép!'
        });
    } catch(err) {
        console.error('Lỗi DELETE /api/orders/:id/proofs:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
});

// [VÔ HIỆU HÓA AUTO-CLEANUP ĐỂ BẢO TỒN DỮ LIỆU ĐƠN HÀNG LỊCH SỬ]
// Không tự động DELETE bất kỳ đơn hàng nào của công ty trong nền.
// (async () => {
//     try {
//         await pool.query("DELETE FROM orders WHERE status = 'PENDING' AND created_at < NOW() - INTERVAL '30 days'");
//     } catch(e) {}
// })();

// [BULK ACTION] XÓA HÀNG LOẠT ĐƠN HÀNG (DÀNH CHO ADMIN)
router.post('/bulk-delete', async (req, res) => {
    const client = await pool.connect();
    try {
        const { order_ids, password } = req.body;
        if (!order_ids || !Array.isArray(order_ids) || order_ids.length === 0) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn ít nhất 1 đơn hàng để xóa!' });
        }

        // Lấy danh sách các đơn hàng cần xóa
        const ordersRes = await client.query(
            'SELECT * FROM orders WHERE id = ANY($1::int[])',
            [order_ids]
        );

        if (ordersRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng nào trong danh sách chọn!' });
        }

        const orders = ordersRes.rows;
        const nonPendingOrders = orders.filter(o => o.status !== 'PENDING' && o.status !== 'NEW' && o.status !== 'CANCELLED');

        const isAdmin = req.user && ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(String(req.user.role || '').toUpperCase());

        // Nếu có đơn không phải PENDING/NEW/CANCELLED -> Chỉ Quản trị viên cấp cao (ADMIN) mới có quyền tiêu hủy
        if (nonPendingOrders.length > 0 && !isAdmin) {
            return res.status(403).json({
                success: false,
                error: `Trong ${order_ids.length} đơn chọn có ${nonPendingOrders.length} đơn đã xử lý hoặc xuất kho. Chỉ Quản trị viên cấp cao (ADMIN) mới có quyền xóa!`
            });
        }

        await client.query('BEGIN');

        const deletedIds = [];
        const customerIdsToSync = new Set();

        for (const ord of orders) {
            const orderId = ord.id;
            const orderCode = ord.order_code;
            const status = ord.status;
            if (ord.customer_id) customerIdsToSync.add(ord.customer_id);

            // Chụp snapshot toàn bộ dữ liệu liên quan đến đơn hàng trước khi đưa vào Thùng Rác (Lớp 1)
            let orderItems = [], orderDocs = [], cashTxs = [], debtTxs = [], retOrders = [], retItems = [], comms = [];
            try { orderItems = (await client.query('SELECT * FROM order_items WHERE order_id = $1', [orderId])).rows || []; } catch (e) {}
            try { orderDocs = (await client.query('SELECT * FROM order_docs WHERE order_id = $1', [orderId])).rows || []; } catch (e) {}
            try { cashTxs = (await client.query('SELECT * FROM cash_transactions WHERE order_id = $1 OR order_code = $2 OR notes LIKE $3', [orderId, orderCode, '%' + orderCode + '%'])).rows || []; } catch (e) {}
            try { debtTxs = (await client.query('SELECT * FROM debt_transactions WHERE code = $1 OR order_id = $2 OR order_code = $3', ['TT-' + orderCode, orderId, orderCode])).rows || []; } catch (e) {}
            try { retOrders = (await client.query('SELECT * FROM return_orders WHERE order_id = $1', [orderId])).rows || []; } catch (e) {}
            try { retItems = (await client.query('SELECT * FROM return_items WHERE return_order_id IN (SELECT id FROM return_orders WHERE order_id = $1)', [orderId])).rows || []; } catch (e) {}
            try { comms = (await client.query("SELECT * FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(orderId)])).rows || []; } catch (e) {}

            const stockRestoredOnTrash = (status !== 'CANCELLED' && status !== 'RETURNED');

            await trashBin.moveToTrash(client, {
                entity_type: 'ORDER',
                entity_label: 'Đơn hàng',
                original_id: orderId,
                item_code: orderCode || ('DH-' + orderId),
                item_title: `Đơn hàng ${orderCode || ('#' + orderId)} - ${ord.customer_name || 'Khách hàng'}`,
                item_subtitle: `Trạng thái: ${status} • Người bán: ${ord.seller_name || ord.created_by || '---'} • Kho: ${ord.warehouse || '---'}`,
                amount: parseFloat(ord.total_amount || 0),
                source_module: 'order-history',
                req,
                payload: {
                    order: ord,
                    order_items: orderItems,
                    order_docs: orderDocs,
                    cash_transactions: cashTxs,
                    debt_transactions: debtTxs,
                    return_orders: retOrders,
                    return_items: retItems,
                    sales_commissions: comms,
                    stock_restored_on_trash: stockRestoredOnTrash
                }
            });

            // 1. Phục hồi kho đúng nguồn đã xuất nếu đơn chưa bị hủy/trả trước đó
            if (stockRestoredOnTrash) {
                for (let item of orderItems) {
                    if (item.product_id) {
                        const rQty = parseFloat(item.quantity) || 0;
                        try {
                            if (item.source_type === 'SUPPLIER_DROPSHIP') {
                                await warehousePricing.adjustSupplierDropshipStock(client, item.product_id, {
                                    supplierId: item.supplier_id,
                                    supplierName: item.supplier_name,
                                    supplierLocation: item.supplier_location
                                }, +rQty);
                            } else {
                                const rWhId = item.warehouse_id || ord.warehouse_id || null;
                                await fifoInventory.adjustProductStock(client, item.product_id, +rQty, rWhId);
                            }
                        } catch (fifoErr) {
                            console.error(`[Bulk Delete Stock] Lỗi hoàn kho sp ${item.product_id}:`, fifoErr.message);
                        }
                    }
                }
            }

            // 2. Dọn sạch Sổ Quỹ (cash_transactions) & Hoa hồng
            try {
                await client.query('DELETE FROM cash_transactions WHERE order_id = $1 OR order_code = $2 OR notes LIKE $3', [orderId, orderCode, '%' + orderCode + '%']);
            } catch(e) {}
            try {
                await client.query("DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(orderId)]);
            } catch(e) {}

            // 3. Dọn sạch chứng từ, chi tiết đơn, đổi trả
            try { await client.query('DELETE FROM order_docs WHERE order_id = $1', [orderId]); } catch(e) {}
            try { await client.query('DELETE FROM order_items WHERE order_id = $1', [orderId]); } catch(e) {}
            try { await client.query('DELETE FROM return_items WHERE return_order_id IN (SELECT id FROM return_orders WHERE order_id = $1)', [orderId]); } catch(e) {}
            try { await client.query('DELETE FROM return_orders WHERE order_id = $1', [orderId]); } catch(e) {}

            // 4. Xóa đơn hàng khỏi danh sách hoạt động (đã nằm trong Thùng Rác)
            await client.query('DELETE FROM orders WHERE id = $1', [orderId]);
            deletedIds.push(orderId);
        }

        // 5. Đồng bộ lại công nợ & doanh số cho các khách hàng liên quan (Chuẩn 100% Sổ Nợ)
        for (const custId of customerIdsToSync) {
            await syncCustomerBalance(client, custId);
        }

        await client.query('COMMIT');

        res.json({
            success: true,
            trashed: true,
            deleted_count: deletedIds.length,
            message: `🗑️ Đã chuyển ${deletedIds.length} đơn hàng vào Thùng Rác (Lớp 1)! Khi nào rảnh Giám đốc sẽ duyệt xóa vĩnh viễn hoặc khôi phục lại.`
        });
    } catch(err) {
        await client.query('ROLLBACK');
        console.error('[Bulk Delete Orders Error]', err);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// [BẢO MẬT KÉP - XÓA 2 LỚP] CHUYỂN ĐƠN HÀNG VÀO THÙNG RÁC CHỜ GIÁM ĐỐC DUYỆT
router.delete('/:id/force', async (req, res) => {
    try {
        const orderId = req.params.id;
        const orderRes = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
        if (orderRes.rows.length === 0) return res.json({ success: false, error: 'Không tìm thấy đơn hàng!' });
        
        const ord = orderRes.rows[0];
        const status = ord.status;
        const custId = ord.customer_id;
        const orderCode = ord.order_code;
        const isAdmin = req.user && ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(String(req.user.role || '').toUpperCase());

        // NẾU ĐƠN KHÔNG PHẢI "CHỜ XÁC NHẬN" -> ADMIN MỚI CÓ QUYỀN TRẢM
        if (status !== 'PENDING' && status !== 'NEW' && status !== 'CANCELLED') {
            if (!isAdmin) {
                return res.status(403).json({ success: false, error: 'Đơn đã xử lý hoặc đã hủy/trả! Chỉ Quản trị viên cấp cao (ADMIN) mới có quyền xóa.' });
            }
        }

        // Chụp snapshot toàn bộ dữ liệu liên quan đến đơn hàng trước khi đưa vào Thùng Rác (Lớp 1)
        let orderItems = [], orderDocs = [], cashTxs = [], debtTxs = [], retOrders = [], retItems = [], comms = [];
        try { orderItems = (await pool.query('SELECT * FROM order_items WHERE order_id = $1', [orderId])).rows || []; } catch (e) {}
        try { orderDocs = (await pool.query('SELECT * FROM order_docs WHERE order_id = $1', [orderId])).rows || []; } catch (e) {}
        try { cashTxs = (await pool.query('SELECT * FROM cash_transactions WHERE order_id = $1 OR order_code = $2 OR notes LIKE $3', [orderId, orderCode, '%' + orderCode + '%'])).rows || []; } catch (e) {}
        try { debtTxs = (await pool.query('SELECT * FROM debt_transactions WHERE code = $1 OR order_id = $2 OR order_code = $3', ['TT-' + orderCode, parseInt(orderId, 10), orderCode])).rows || []; } catch (e) {}
        try { retOrders = (await pool.query('SELECT * FROM return_orders WHERE order_id = $1', [orderId])).rows || []; } catch (e) {}
        try { retItems = (await pool.query('SELECT * FROM return_items WHERE return_order_id IN (SELECT id FROM return_orders WHERE order_id = $1)', [orderId])).rows || []; } catch (e) {}
        try { comms = (await pool.query("SELECT * FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(orderId)])).rows || []; } catch (e) {}

        const stockRestoredOnTrash = (status !== 'CANCELLED' && status !== 'RETURNED');

        await trashBin.moveToTrash(pool, {
            entity_type: 'ORDER',
            entity_label: 'Đơn hàng',
            original_id: orderId,
            item_code: orderCode || ('DH-' + orderId),
            item_title: `Đơn hàng ${orderCode || ('#' + orderId)} - ${ord.customer_name || 'Khách hàng'}`,
            item_subtitle: `Trạng thái: ${status} • Người bán: ${ord.seller_name || ord.created_by || '---'} • Kho: ${ord.warehouse || '---'}`,
            amount: parseFloat(ord.total_amount || 0),
            source_module: 'order-history',
            req,
            payload: {
                order: ord,
                order_items: orderItems,
                order_docs: orderDocs,
                cash_transactions: cashTxs,
                debt_transactions: debtTxs,
                return_orders: retOrders,
                return_items: retItems,
                sales_commissions: comms,
                stock_restored_on_trash: stockRestoredOnTrash
            }
        });

        // Phục hồi Tồn kho đúng nguồn đã xuất (Nếu đơn hàng chưa bị hủy/trả trước đó)
        if (stockRestoredOnTrash) {
            for (let item of orderItems) {
                if (item.product_id) {
                    const rQty = parseFloat(item.quantity) || 0;
                    try {
                        if (item.source_type === 'SUPPLIER_DROPSHIP') {
                            await warehousePricing.adjustSupplierDropshipStock(pool, item.product_id, {
                                supplierId: item.supplier_id,
                                supplierName: item.supplier_name,
                                supplierLocation: item.supplier_location
                            }, +rQty);
                        } else {
                            const rWhId = item.warehouse_id || ord.warehouse_id || null;
                            await fifoInventory.adjustProductStock(pool, item.product_id, +rQty, rWhId);
                        }
                    } catch (fifoErr) {
                        console.error(`[Force Delete Stock] Lỗi hoàn kho sp ${item.product_id}:`, fifoErr.message);
                    }
                }
            }
        }

        // 1. Tự động dọn dẹp sạch sẽ các phiếu thu/chi liên quan đến đơn trong Sổ Quỹ (cash_transactions) & Hoa hồng
        try {
            await pool.query('DELETE FROM cash_transactions WHERE order_id = $1 OR order_code = $2 OR notes LIKE $3', [orderId, orderCode, '%' + orderCode + '%']);
        } catch(e) {}
        try {
            await pool.query("DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(orderId)]);
        } catch(e) {}

        // 2. Dọn sạch chứng từ, danh mục hàng và đơn hàng khỏi bảng hoạt động (đã lưu trong Thùng Rác)
        try { await pool.query('DELETE FROM order_docs WHERE order_id = $1', [orderId]); } catch(e) {}
        try { await pool.query('DELETE FROM order_items WHERE order_id = $1', [orderId]); } catch(e) {}
        try { await pool.query('DELETE FROM return_items WHERE return_order_id IN (SELECT id FROM return_orders WHERE order_id = $1)', [orderId]); } catch(e) {}
        try { await pool.query('DELETE FROM return_orders WHERE order_id = $1', [orderId]); } catch(e) {}
        await pool.query('DELETE FROM orders WHERE id = $1', [orderId]);

        // 3. Đồng bộ lại Công Nợ & Doanh Số về CRM Khách Hàng (Chuẩn 100% Sổ Nợ)
        if (custId) {
            await syncCustomerBalance(pool, custId);
        }

        res.json({
            success: true,
            trashed: true,
            message: `🗑️ Đã chuyển đơn hàng ${orderCode || ('#' + orderId)} vào Thùng Rác (Lớp 1)! Khi nào rảnh Giám đốc sẽ duyệt xóa vĩnh viễn hoặc khôi phục lại.`
        });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});
// API UPLOAD CHỨNG TỪ (Tự động đồng bộ Google Drive / Local)
router.post('/:id/docs', async (req, res) => {
    try {
        const id = req.params.id; // Lấy ID đơn hàng
        const payload = req.body;

        if (!payload.file_data) {
            return res.status(400).json({success: false, error: 'Thiếu file data'});
        }

        // 1. Giải mã file Base64
        const matches = payload.file_data.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
        if (!matches) return res.status(400).json({success: false, error: 'File sai định dạng'});

        const mimeType = matches[1];
        const buffer = Buffer.from(matches[2], 'base64');
        const ext = payload.file_name?.toLowerCase().includes('pdf') ? '.pdf' : '.jpg';
        const rawFileName = payload.file_name || `proof_${id}_${Date.now()}${ext}`;

        // 2. Upload file qua Google Drive Service
        const uploadResult = await googleDriveService.uploadFile({
            buffer: buffer,
            originalname: rawFileName,
            mimetype: mimeType,
            subfolder: 'proofs'
        });

        const fileUrl = uploadResult.url;

        // 3. Lưu đường dẫn vào Database
        const dbFile = path.join(__dirname, '../data/orders.json');
        if (fs.existsSync(dbFile)) {
            let data = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
            const idx = data.findIndex(x => x.id == id);
            if (idx !== -1) {
                if(!data[idx].docs) data[idx].docs = [];
                data[idx].docs.push({
                    id: Date.now(),
                    doc_type: payload.file_name,
                    file_url: fileUrl,
                    storage: uploadResult.storage,
                    fileId: uploadResult.fileId || null
                });
                fs.writeFileSync(dbFile, JSON.stringify(data, null, 2));
                return res.json({
                    success: true,
                    file_url: fileUrl,
                    storage: uploadResult.storage
                });
            }
        }
        res.status(404).json({success: false, error: 'Không tìm thấy đơn hàng trong Database'});
    } catch(e) { 
        console.error("LỖI UPLOAD:", e);
        res.status(500).json({success: false, error: e.message}); 
    }
});

// API XÓA FILE CHỨNG TỪ
router.delete('/:id/docs/:docId', (req, res) => {
    try {
        const id = req.params.id;
        const docId = parseInt(req.params.docId);
        const fs = require('fs');
        const path = require('path');
        const dbFile = path.join(__dirname, '../data/orders.json');
        
        if (fs.existsSync(dbFile)) {
            let data = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
            const idx = data.findIndex(x => x.id == id);
            if (idx !== -1 && data[idx].docs) {
                data[idx].docs = data[idx].docs.filter(d => d.id !== docId);
                fs.writeFileSync(dbFile, JSON.stringify(data, null, 2));
                return res.json({success: true});
            }
        }
        res.status(404).json({success: false});
    } catch(e) { res.status(500).json({success: false}); }
});

// [POST] ĐÍNH KÈM FILE VÀO ĐƠN HÀNG (Bổ sung file, không ghi đè toàn bộ đơn)
router.post('/:id/attach-file', async (req, res) => {
    try {
        const orderId = req.params.id;
        const { fileUrl } = req.body;
        
        const getOrder = await pool.query('SELECT attached_files FROM orders WHERE id = $1', [orderId]);
        if (getOrder.rows.length === 0) return res.json({ success: false, error: 'Không tìm thấy đơn hàng' });
        
        let files = [];
        const dbFiles = getOrder.rows[0].attached_files;
        if (typeof dbFiles === 'string') {
            try { files = JSON.parse(dbFiles); } catch(e) {}
        } else if (Array.isArray(dbFiles)) {
            files = dbFiles;
        }
        
        files.push(fileUrl);
        await pool.query('UPDATE orders SET attached_files = $1 WHERE id = $2', [JSON.stringify(files), orderId]);
        
        res.json({ success: true, files: files });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// ====================================================================
// CỔNG KÝ BÁO GIÁ ĐIỆN TỬ TRỰC TUYẾN (PUBLIC QUOTE SIGNING PORTAL)
// ====================================================================

// 1. GET: LẤY DỮ LIỆU BÁO GIÁ ĐƠN HÀNG CÔNG KHAI (KHÔNG YÊU CẦU ĐĂNG NHẬP)
router.get('/public-quote/:idOrToken', async (req, res) => {
    try {
        const { idOrToken } = req.params;
        if (!idOrToken) return res.status(400).json({ success: false, error: 'Thiếu mã đơn hàng hoặc mã định danh' });

        let orderRes;
        const isNumeric = /^\d+$/.test(idOrToken);

        if (isNumeric) {
            orderRes = await pool.query(`
                SELECT o.*, 
                       c.full_name as customer_name_joined, 
                       c.phone as customer_phone, 
                       c.address as customer_address, 
                       c.tier as customer_tier,
                       e.full_name as salesperson_name,
                       e.emp_code as salesperson_code,
                       e.phone as salesperson_phone,
                       COALESCE(o.sales_signature, u.signature_url) as sales_signature,
                       COALESCE(o.sales_signed_name, e.full_name, 'Đại Diện SUNGO') as sales_signed_name
                FROM orders o 
                LEFT JOIN customers c ON o.customer_id = c.id 
                LEFT JOIN employees e ON o.employee_id = e.id
                LEFT JOIN users u ON (e.user_id = u.id OR LOWER(e.email) = LOWER(u.username))
                WHERE o.id = $1
                LIMIT 1
            `, [parseInt(idOrToken)]);
        } else {
            orderRes = await pool.query(`
                SELECT o.*, 
                       c.full_name as customer_name_joined, 
                       c.phone as customer_phone, 
                       c.address as customer_address, 
                       c.tier as customer_tier,
                       e.full_name as salesperson_name,
                       e.emp_code as salesperson_code,
                       e.phone as salesperson_phone,
                       COALESCE(o.sales_signature, u.signature_url) as sales_signature,
                       COALESCE(o.sales_signed_name, e.full_name, 'Đại Diện SUNGO') as sales_signed_name
                FROM orders o 
                LEFT JOIN customers c ON o.customer_id = c.id 
                LEFT JOIN employees e ON o.employee_id = e.id
                LEFT JOIN users u ON (e.user_id = u.id OR LOWER(e.email) = LOWER(u.username))
                WHERE o.quote_sign_token = $1 OR UPPER(o.order_code) = UPPER($1)
                LIMIT 1
            `, [idOrToken]);
        }

        if (orderRes.rows.length === 0) {
            // Kiểm tra xem có phải là Báo Giá BOQ (quotations) không
            let qRes;
            if (isNumeric) {
                qRes = await pool.query('SELECT * FROM quotations WHERE id = $1 LIMIT 1', [parseInt(idOrToken)]);
            } else {
                qRes = await pool.query('SELECT * FROM quotations WHERE quote_sign_token = $1 OR UPPER(quotation_code) = UPPER($1) LIMIT 1', [idOrToken]);
            }

            if (qRes && qRes.rows.length > 0) {
                const q = qRes.rows[0];

                // Sinh token ký nếu chưa có
                if (!q.quote_sign_token) {
                    const genToken = 'QST-BOQ-' + q.id + '-' + Math.random().toString(36).substring(2, 10).toUpperCase();
                    await pool.query('UPDATE quotations SET quote_sign_token = $1 WHERE id = $2', [genToken, q.id]);
                    q.quote_sign_token = genToken;
                }

                let qItems = q.items;
                if (typeof qItems === 'string') {
                    try { qItems = JSON.parse(qItems); } catch(e) { qItems = []; }
                }
                let laborItems = q.labor_items;
                if (typeof laborItems === 'string') {
                    try { laborItems = JSON.parse(laborItems); } catch(e) { laborItems = []; }
                }

                const mappedItems = (qItems || []).map((it, idx) => ({
                    id: idx + 1,
                    product_name: it.product_name || 'Thiết bị BOQ',
                    sku: it.sku || 'N/A',
                    unit: it.unit || 'Bộ',
                    vat_rate: 10,
                    price: parseFloat(it.price || it.unit_price || 0),
                    quantity: parseFloat(it.quantity || it.qty || 1),
                    note: it.description || ''
                }));

                (laborItems || []).forEach((l, idx) => {
                    mappedItems.push({
                        id: 1000 + idx + 1,
                        product_name: l.name || l.item_name || 'Hạng mục thi công hoàn thiện',
                        sku: 'LABOR',
                        unit: l.unit || 'Hệ',
                        vat_rate: 10,
                        price: parseFloat(l.price || l.unit_price || 0),
                        quantity: parseFloat(l.qty || l.quantity || 1),
                        note: 'Bóc tách chi phí nhân công & lắp đặt trọn gói'
                    });
                });

                const quotationOrder = {
                    id: q.id,
                    order_code: q.quotation_code,
                    customer_name: q.customer_name,
                    customer_phone: q.phone,
                    customer_address: q.address || '',
                    salesperson_name: q.sale_name || q.created_by,
                    total_amount: parseFloat(q.total_amount || 0),
                    paid_amount: 0,
                    created_at: q.created_at,
                    customer_signature: q.customer_signature,
                    customer_signed_name: q.customer_signed_name,
                    customer_signed_at: q.customer_signed_at,
                    sales_signature: q.sales_signature,
                    sales_signed_name: q.sales_signed_name,
                    sales_signed_at: q.sales_signed_at,
                    quote_sign_token: q.quote_sign_token,
                    items: mappedItems,
                    is_quotation_boq: true
                };

                let settings = {};
                try {
                    const setRes = await pool.query("SELECT setting_key, setting_value FROM system_settings");
                    if (setRes.rows && setRes.rows.length > 0) {
                        setRes.rows.forEach(r => {
                            try { settings[r.setting_key] = JSON.parse(r.setting_value); }
                            catch(e) { settings[r.setting_key] = r.setting_value; }
                        });
                    }
                } catch(e) {}

                return res.json({
                    success: true,
                    data: {
                        order: quotationOrder,
                        settings: settings
                    }
                });
            }

            return res.status(404).json({ success: false, error: 'Không tìm thấy thông tin báo giá đơn hàng này' });
        }

        const order = orderRes.rows[0];

        // Tạo token ký nếu chưa có
        if (!order.quote_sign_token) {
            const genToken = 'QST-' + order.id + '-' + Math.random().toString(36).substring(2, 10).toUpperCase();
            await pool.query('UPDATE orders SET quote_sign_token = $1 WHERE id = $2', [genToken, order.id]);
            order.quote_sign_token = genToken;
        }

        // Lấy danh sách sản phẩm trong đơn hàng
        const itemsRes = await pool.query(`
            SELECT oi.id, oi.order_id, 
                   COALESCE(oi.product_name, p.product_name, 'Thiết bị') as product_name, 
                   COALESCE(oi.sku, p.sku, 'N/A') as sku, 
                   COALESCE(p.unit, 'Bộ') as unit,
                   COALESCE(oi.vat_rate, p.vat_rate, 10)::numeric as vat_rate,
                   p.accounting_code,
                   p.accounting_name,
                   oi.price, 
                   COALESCE(oi.quantity, 1) as quantity, 
                   oi.product_id, 
                   oi.serial_number,
                   oi.note,
                   COALESCE(oi.warranty_type, 'STANDARD') as warranty_type,
                   COALESCE(oi.warranty_months, 24) as warranty_months
            FROM order_items oi 
            LEFT JOIN products p ON oi.product_id = p.id 
            WHERE oi.order_id = $1
            ORDER BY oi.id ASC
        `, [order.id]);

        order.items = itemsRes.rows;

        // Lấy cấu hình hệ thống (Tên công ty, hotline, logo, tài khoản VietQR, ghi chú)
        let settings = {};
        try {
            const setRes = await pool.query("SELECT setting_key, setting_value FROM system_settings");
            if (setRes.rows && setRes.rows.length > 0) {
                setRes.rows.forEach(r => {
                    try { settings[r.setting_key] = JSON.parse(r.setting_value); }
                    catch(e) { settings[r.setting_key] = r.setting_value; }
                });
            }
        } catch(e) {
            console.error("Lỗi tải settings cho public-quote:", e.message);
        }

        res.json({
            success: true,
            data: {
                order: order,
                settings: settings
            }
        });
    } catch (err) {
        console.error("Lỗi lấy thông tin public quote:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2. POST: KÝ TAY ĐIỆN TỬ CHO BÁO GIÁ ĐƠN HÀNG (KHÁCH HÀNG HOẶC NHÂN VIÊN KD)
router.post('/public-quote/:idOrToken/sign', async (req, res) => {
    try {
        const { idOrToken } = req.params;
        const { party, signature_base64, signer_name } = req.body; // party: 'CUSTOMER' | 'SALES'

        if (!signature_base64 || typeof signature_base64 !== 'string' || !signature_base64.startsWith('data:image')) {
            return res.status(400).json({ success: false, error: 'Dữ liệu chữ ký không hợp lệ!' });
        }

        let orderRes;
        const isNumeric = /^\d+$/.test(idOrToken);

        if (isNumeric) {
            orderRes = await pool.query(`
                SELECT id, order_code, customer_name, quote_sign_token FROM orders 
                WHERE id = $1 LIMIT 1
            `, [parseInt(idOrToken)]);
        } else {
            orderRes = await pool.query(`
                SELECT id, order_code, customer_name, quote_sign_token FROM orders 
                WHERE quote_sign_token = $1 OR UPPER(order_code) = UPPER($1) LIMIT 1
            `, [idOrToken]);
        }

        if (orderRes.rows.length === 0) {
            let qRes;
            if (isNumeric) {
                qRes = await pool.query('SELECT id, quotation_code, customer_name, quote_sign_token FROM quotations WHERE id = $1 LIMIT 1', [parseInt(idOrToken)]);
            } else {
                qRes = await pool.query('SELECT id, quotation_code, customer_name, quote_sign_token FROM quotations WHERE quote_sign_token = $1 OR UPPER(quotation_code) = UPPER($1) LIMIT 1', [idOrToken]);
            }

            if (qRes && qRes.rows.length > 0) {
                const q = qRes.rows[0];
                const now = new Date();

                if (party === 'SALES') {
                    await pool.query(`
                        UPDATE quotations 
                        SET sales_signature = $1,
                            sales_signed_at = $2,
                            sales_signed_name = $3
                        WHERE id = $4
                    `, [signature_base64, now, signer_name || 'Đại diện SUNGO', q.id]);
                } else {
                    await pool.query(`
                        UPDATE quotations 
                        SET customer_signature = $1,
                            customer_signed_at = $2,
                            customer_signed_name = $3,
                            status = 'CUSTOMER_SIGNED'
                        WHERE id = $4
                    `, [signature_base64, now, signer_name || q.customer_name || 'Khách Hàng', q.id]);
                }

                // Đồng bộ cập nhật sang data/quotations.json nếu có
                try {
                    const qDbFile = path.join(__dirname, '../data/quotations.json');
                    if (fs.existsSync(qDbFile)) {
                        const qData = JSON.parse(fs.readFileSync(qDbFile, 'utf8'));
                        const itemIdx = qData.findIndex(x => x.id === q.id || x.quotation_id === q.id || x.quotation_code === q.quotation_code);
                        if (itemIdx !== -1) {
                            if (party === 'SALES') {
                                qData[itemIdx].sales_signature = signature_base64;
                                qData[itemIdx].sales_signed_at = now.toISOString();
                                qData[itemIdx].sales_signed_name = signer_name || 'Đại diện SUNGO';
                            } else {
                                qData[itemIdx].customer_signature = signature_base64;
                                qData[itemIdx].customer_signed_at = now.toISOString();
                                qData[itemIdx].customer_signed_name = signer_name || q.customer_name || 'Khách Hàng';
                                qData[itemIdx].status = 'CUSTOMER_SIGNED';
                            }
                            fs.writeFileSync(qDbFile, JSON.stringify(qData, null, 2), 'utf8');
                        }
                    }
                } catch (fsErr) {
                    console.warn("Lỗi sync signature sang quotations.json:", fsErr.message);
                }

                return res.json({
                    success: true,
                    message: party === 'SALES' ? '✅ Đại diện bán hàng đã ký thành công!' : '✅ Khách hàng đã ký xác nhận báo giá thành công!',
                    party: party,
                    signed_at: now
                });
            }

            return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng hoặc báo giá' });
        }

        const order = orderRes.rows[0];
        const now = new Date();

        if (party === 'SALES') {
            await pool.query(`
                UPDATE orders 
                SET sales_signature = $1,
                    sales_signed_at = $2,
                    sales_signed_name = $3
                WHERE id = $4
            `, [signature_base64, now, signer_name || 'Đại diện SUNGO', order.id]);
        } else if (party === 'WAREHOUSE') {
            await pool.query(`
                UPDATE orders 
                SET warehouse_signature = $1,
                    warehouse_signed_at = $2,
                    warehouse_signed_name = $3
                WHERE id = $4
            `, [signature_base64, now, signer_name || 'Thủ kho xuất', order.id]);
        } else {
            // Mặc định là Khách Hàng (CUSTOMER)
            const docType = String(req.body.doc_type || req.body.document_type || 'BOTH').toUpperCase();
            const customerName = signer_name || order.customer_name || 'Khách Hàng';

            if (docType === 'DELIVERY') {
                await pool.query(`
                    UPDATE orders 
                    SET delivery_customer_signature = $1,
                        delivery_customer_signed_at = $2,
                        delivery_customer_signed_name = $3
                    WHERE id = $4
                `, [signature_base64, now, customerName, order.id]);
            } else if (docType === 'QUOTE') {
                await pool.query(`
                    UPDATE orders 
                    SET customer_signature = $1,
                        customer_signed_at = $2,
                        customer_signed_name = $3
                    WHERE id = $4
                `, [signature_base64, now, customerName, order.id]);
            } else {
                // BOTH: Áp dụng chữ ký cho cả Báo Giá và Biên Bản Giao Hàng
                await pool.query(`
                    UPDATE orders 
                    SET customer_signature = $1,
                        customer_signed_at = $2,
                        customer_signed_name = $3,
                        delivery_customer_signature = $1,
                        delivery_customer_signed_at = $2,
                        delivery_customer_signed_name = $3
                    WHERE id = $4
                `, [signature_base64, now, customerName, order.id]);
            }
        }

        // Tùy chọn lưu làm chữ ký mặc định của tài khoản nhân viên (Sales hoặc Kho)
        if (req.body.save_as_default && (party === 'SALES' || party === 'WAREHOUSE')) {
            try {
                let uId = req.user ? req.user.id : null;
                if (!uId && req.body.user_id) uId = req.body.user_id;
                if (uId && pool) {
                    await pool.query("UPDATE users SET signature_url = $1 WHERE id = $2", [signature_base64, uId]);
                }
            } catch(uErr) {
                console.warn("Lỗi lưu default signature:", uErr.message);
            }
        }

        let respMsg = '✅ Đã lưu chữ ký thành công!';
        if (party === 'SALES') respMsg = '✅ Đại diện bán hàng đã ký thành công!';
        else if (party === 'WAREHOUSE') respMsg = '✅ Thủ kho đã ký xuất kho thành công!';
        else {
            const docType = String(req.body.doc_type || req.body.document_type || 'BOTH').toUpperCase();
            if (docType === 'DELIVERY') respMsg = '✅ Quý khách đã ký nhận Biên Bản Giao Hàng thành công!';
            else if (docType === 'QUOTE') respMsg = '✅ Quý khách đã ký xác nhận Báo Giá thành công!';
            else respMsg = '✅ Quý khách đã ký xác nhận Báo Giá & Biên Bản Giao Hàng thành công!';
        }

        res.json({
            success: true,
            message: respMsg,
            party: party,
            signed_at: now
        });
    } catch (err) {
        console.error("Lỗi ký báo giá:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3. POST: ĐẶT LẠI CHỮ KÝ BÁO GIÁ ĐƠN HÀNG (KHI CẦN KÝ LẠI)
router.post('/:id/reset-quote-signature', async (req, res) => {
    try {
        const { id } = req.params;
        const { party } = req.body; // 'CUSTOMER' | 'SALES' | 'ALL'

        if (party === 'DELIVERY') {
            await pool.query(`
                UPDATE orders 
                SET delivery_customer_signature = NULL, delivery_customer_signed_at = NULL, delivery_customer_signed_name = NULL 
                WHERE id = $1
            `, [id]);
        } else if (party === 'CUSTOMER') {
            await pool.query(`
                UPDATE orders 
                SET customer_signature = NULL, customer_signed_at = NULL, customer_signed_name = NULL,
                    delivery_customer_signature = NULL, delivery_customer_signed_at = NULL, delivery_customer_signed_name = NULL
                WHERE id = $1
            `, [id]);
            await pool.query(`
                UPDATE quotations 
                SET customer_signature = NULL, customer_signed_at = NULL, customer_signed_name = NULL, status = 'QUOTING'
                WHERE id = $1
            `, [id]);
        } else if (party === 'SALES') {
            await pool.query(`
                UPDATE orders 
                SET sales_signature = NULL, sales_signed_at = NULL, sales_signed_name = NULL 
                WHERE id = $1
            `, [id]);
            await pool.query(`
                UPDATE quotations 
                SET sales_signature = NULL, sales_signed_at = NULL, sales_signed_name = NULL 
                WHERE id = $1
            `, [id]);
        } else {
            // ALL
            await pool.query(`
                UPDATE orders 
                SET customer_signature = NULL, customer_signed_at = NULL, customer_signed_name = NULL,
                    delivery_customer_signature = NULL, delivery_customer_signed_at = NULL, delivery_customer_signed_name = NULL,
                    sales_signature = NULL, sales_signed_at = NULL, sales_signed_name = NULL 
                WHERE id = $1
            `, [id]);
            await pool.query(`
                UPDATE quotations 
                SET customer_signature = NULL, customer_signed_at = NULL, customer_signed_name = NULL,
                    sales_signature = NULL, sales_signed_at = NULL, sales_signed_name = NULL, status = 'QUOTING'
                WHERE id = $1
            `, [id]);
        }

        // Đồng bộ reset sang data/quotations.json nếu có
        try {
            const qDbFile = path.join(__dirname, '../data/quotations.json');
            if (fs.existsSync(qDbFile)) {
                const qData = JSON.parse(fs.readFileSync(qDbFile, 'utf8'));
                const itemIdx = qData.findIndex(x => x.id == id || x.quotation_id == id);
                if (itemIdx !== -1) {
                    if (party === 'CUSTOMER') {
                        qData[itemIdx].customer_signature = null;
                        qData[itemIdx].customer_signed_at = null;
                        qData[itemIdx].customer_signed_name = null;
                        qData[itemIdx].status = 'QUOTING';
                    } else if (party === 'SALES') {
                        qData[itemIdx].sales_signature = null;
                        qData[itemIdx].sales_signed_at = null;
                        qData[itemIdx].sales_signed_name = null;
                    } else {
                        qData[itemIdx].customer_signature = null;
                        qData[itemIdx].customer_signed_at = null;
                        qData[itemIdx].customer_signed_name = null;
                        qData[itemIdx].sales_signature = null;
                        qData[itemIdx].sales_signed_at = null;
                        qData[itemIdx].sales_signed_name = null;
                        qData[itemIdx].status = 'QUOTING';
                    }
                    fs.writeFileSync(qDbFile, JSON.stringify(qData, null, 2), 'utf8');
                }
            }
        } catch (fsErr) {
            console.warn("Lỗi sync reset signature sang quotations.json:", fsErr.message);
        }

        res.json({ success: true, message: '✅ Đã đặt lại chữ ký báo giá thành công!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;