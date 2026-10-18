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
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_id VARCHAR(50);
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_name VARCHAR(100);
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_signature TEXT;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_signed_name VARCHAR(255);
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_signed_at TIMESTAMP;
                ALTER TABLE warranties ADD COLUMN IF NOT EXISTS order_id INT;
                ALTER TABLE warranties ADD COLUMN IF NOT EXISTS order_code VARCHAR(100);
            `);
        }
    } catch (e) {
        console.warn('Warranties constraint check warning in orders:', e.message);
    }
})();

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
    if (/^-?\d+\.\d{2}$/.test(str)) return parseFloat(str) || 0;
    str = str.replace(/\./g, '').replace(/,/g, '.');
    return parseFloat(str) || 0;
};

/**
 * Đồng bộ công nợ & doanh số khách hàng chuẩn xác theo Sổ Nợ (Khấu trừ cả debt_transactions)
 */
async function syncCustomerBalance(clientOrPool, customerId) {
    if (!customerId) return;
    try {
        await clientOrPool.query(`
            UPDATE customers 
            SET 
                current_debt = GREATEST(0, agg.debt),
                payable_debt = GREATEST(0, -agg.debt),
                total_sales = agg.sales
            FROM (
                SELECT 
                    ROUND(
                        COALESCE((
                            SELECT SUM(total_amount) 
                            FROM orders 
                            WHERE customer_id = $1 
                              AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) 
                              AND status NOT IN ('CANCELLED', 'RETURNED')
                        ), 0)
                        + COALESCE((SELECT SUM(amount) FROM debt_transactions WHERE customer_id = $1 AND transaction_type = 'PAY'), 0)
                        - GREATEST(
                            COALESCE((SELECT SUM(amount) FROM debt_transactions WHERE customer_id = $1 AND transaction_type = 'RECEIVE'), 0),
                            COALESCE((
                                SELECT SUM(paid_amount) 
                                FROM orders 
                                WHERE customer_id = $1 
                                  AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) 
                                  AND status NOT IN ('CANCELLED', 'RETURNED')
                            ), 0)
                        )
                    ) as debt,
                    COALESCE((
                        SELECT SUM(total_amount) 
                        FROM orders 
                        WHERE customer_id = $1 
                          AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) 
                          AND status NOT IN ('CANCELLED', 'RETURNED')
                    ), 0) as sales
            ) agg
            WHERE id = $1
        `, [customerId]);
    } catch(err) {
        console.warn('Lỗi syncCustomerBalance:', err.message);
    }
}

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
                      AND status NOT IN ('CANCELLED', 'RETURNED')
                    ORDER BY created_at ASC, id ASC
                `, [customerIds]),
                clientOrPool.query(`
                    SELECT id, customer_id, code, transaction_type, amount, order_id, created_at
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

                const dispatchedOrders = [];
                const pendingOrders = [];

                for (const r of custOrders) {
                    const isDispatched = ['SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED'].includes(r.status) || r.dispatched_at !== null;
                    if (isDispatched) dispatchedOrders.push(r);
                    else pendingOrders.push(r);
                }

                const dispatchedDirectSum = dispatchedOrders.reduce((s, r) => {
                    const tot = Math.round(parseSafeNum(r.total_amount));
                    const dir = Math.min(tot, Math.max(0, Math.round(parseSafeNum(r.paid_amount))));
                    return s + dir;
                }, 0);

                const pendingDirectSum = pendingOrders.reduce((s, r) => {
                    const tot = Math.round(parseSafeNum(r.total_amount));
                    const dir = Math.min(tot, Math.max(0, Math.round(parseSafeNum(r.paid_amount))));
                    return s + dir;
                }, 0);

                const totalDirectSum = dispatchedDirectSum + pendingDirectSum;

                const totalReceived = custTx
                    .filter(t => t.transaction_type === 'RECEIVE')
                    .reduce((s, t) => s + Math.round(parseSafeNum(t.amount)), 0);

                const totalSettled = Math.max(totalDirectSum, totalReceived);
                let excessPool = Math.max(0, totalSettled - totalDirectSum);

                // 1. Khấu trừ FIFO ưu tiên cho các đơn đã xuất kho/hoàn thành và các khoản chi PAY theo đúng thứ tự thời gian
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
                    ...custTx.filter(t => t.transaction_type === 'PAY').map(t => {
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

// GET: LẤY DANH SÁCH ĐƠN HÀNG (Sạch biến rác, Kèm Customer Tier & Nhân viên bán hàng, Hỗ trợ lọc ngày & Siêu tốc)
router.get('/', async (req, res) => {
    try {
        const { date_from, date_to, limit, status, search } = req.query;
        let query = `
            SELECT 
                o.id, o.order_code, o.customer_id, o.total_amount, o.paid_amount, o.status,
                o.payment_method, o.delivery_company, o.driver_name, o.license_plate, o.notes,
                o.cancel_reason, o.refund_amount, o.created_at, o.customer_phone, o.delivery_proofs,
                o.employee_id, o.shipping_fee, o.station_fee, o.packaging_fee, o.handling_fee,
                o.other_fee, o.other_fee_note, o.discount_amount, o.points_discount, o.subtotal_amount,
                o.cost_of_goods, o.gross_profit, o.net_profit, o.cost_fund_source, o.sync_accounting,
                o.customer_signed_at, o.customer_signed_name,
                o.sales_signed_at, o.sales_signed_name,
                (CASE WHEN o.customer_signature IS NOT NULL AND LENGTH(o.customer_signature) > 10 THEN TRUE ELSE FALSE END) as has_customer_signature,
                (CASE WHEN o.sales_signature IS NOT NULL AND LENGTH(o.sales_signature) > 10 THEN TRUE ELSE FALSE END) as has_sales_signature,
                o.quote_sign_token, o.customer_address, o.carrier_address, o.recipient_name,
                o.recipient_phone, o.vehicle_plate, o.shipping_note, o.dispatched_by, o.dispatched_at,
                o.warehouse_commission, o.fee_payer,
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

        if (date_from && date_to) {
            params.push(date_from + ' 00:00:00');
            params.push(date_to + ' 23:59:59');
            whereClauses.push(`(o.created_at + INTERVAL '7 hours') >= $${params.length - 1}::timestamp AND (o.created_at + INTERVAL '7 hours') <= $${params.length}::timestamp`);
        } else if (date_from) {
            params.push(date_from + ' 00:00:00');
            whereClauses.push(`(o.created_at + INTERVAL '7 hours') >= $${params.length}::timestamp`);
        } else if (date_to) {
            params.push(date_to + ' 23:59:59');
            whereClauses.push(`(o.created_at + INTERVAL '7 hours') <= $${params.length}::timestamp`);
        }

        if (status && status !== 'ALL') {
            params.push(status);
            whereClauses.push(`o.status = $${params.length}`);
        }

        if (search && search.trim()) {
            const searchObj = buildSqlUnaccentSearch(
                ['o.order_code', 'o.customer_name', 'o.customer_phone', 'c.full_name', 'c.phone', 'o.notes'],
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

        const result = await pool.query(query, params);
        const orders = result.rows;
        if (orders.length > 0) {
            const orderIds = orders.map(o => o.id);
            // Tối ưu hóa: Lấy thông tin thiết bị kèm giá vốn để kiểm tra cảnh báo lời ảo & tính FIFO công nợ song song
            const [itemsRes] = await Promise.all([
                pool.query(`
                    SELECT oi.id, oi.order_id, COALESCE(oi.product_name, p.product_name, 'Thiết bị') as product_name, 
                           COALESCE(oi.sku, p.sku, 'N/A') as sku, 
                           COALESCE(p.unit, 'Bộ') as unit,
                           COALESCE(p.vat_rate, 8)::numeric as vat_rate,
                           p.accounting_code,
                           p.accounting_name,
                           oi.price, COALESCE(oi.quantity, 1) as quantity, oi.product_id,
                           COALESCE(p.import_price, 0)::numeric as import_price,
                           oi.serial_number,
                           oi.note,
                           oi.warehouse_id,
                           oi.warehouse_name,
                           COALESCE(oi.warranty_type, 'STANDARD') as warranty_type,
                           COALESCE(oi.warranty_months, 24) as warranty_months
                    FROM order_items oi 
                    LEFT JOIN products p ON oi.product_id = p.id 
                    WHERE oi.order_id = ANY($1)
                `, [orderIds]),
                attachFifoPaymentStatus(pool, orders)
            ]);
            orders.forEach(o => { 
                o.items = itemsRes.rows.filter(i => i.order_id === o.id);
                // Đánh dấu nếu đơn hàng có bất kỳ sản phẩm nào chưa nhập giá vốn
                o.has_zero_cost = o.items.length > 0 && o.items.some(i => parseFloat(i.import_price) <= 0);
            });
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
            message: `Đã tính toán và đồng bộ lại lợi nhuận chuẩn xác cho ${results.length} đơn hàng theo giá vốn hiện hành!`, 
            count: results.length, 
            data: results 
        });
    } catch (err) { 
        res.status(500).json({ success: false, error: err.message }); 
    }
});

// GET: LẤY CHI TIẾT 1 ĐƠN HÀNG
router.get('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const orderRes = await pool.query(`
            SELECT o.*, 
                   c.full_name as customer_name_joined, 
                   c.phone as customer_phone, 
                   c.address as customer_address, 
                   c.tier as customer_tier,
                   COALESCE(c.shipping_addresses, '[]'::jsonb) as customer_shipping_addresses,
                   e.full_name as salesperson_name,
                   e.emp_code as salesperson_code,
                   wh.full_name as dispatched_by_name,
                   wh.emp_code as dispatched_by_code
            FROM orders o 
            LEFT JOIN customers c ON o.customer_id = c.id 
            LEFT JOIN employees e ON o.employee_id = e.id
            LEFT JOIN employees wh ON o.dispatched_by = wh.id
            WHERE o.id = $1
        `, [id]);
        if(orderRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng' });
        
        const [itemsRes, docsRes, expensesRes] = await Promise.all([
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
                       COALESCE(oi.warranty_type, 'STANDARD') as warranty_type,
                       COALESCE(oi.warranty_months, 24) as warranty_months,
                       COALESCE(oi.product_name, p.product_name, 'Thiết bị') as product_name, 
                       COALESCE(oi.sku, p.sku, 'N/A') as sku,
                       COALESCE(p.unit, 'Bộ') as unit,
                       COALESCE(p.vat_rate, 8)::numeric as vat_rate,
                       p.accounting_code,
                       p.accounting_name,
                       COALESCE(p.import_price, 0) as import_price,
                       p.stocks,
                       COALESCE(p.stock_qty, 0) as stock_qty 
                FROM order_items oi 
                LEFT JOIN products p ON oi.product_id = p.id 
                WHERE oi.order_id = $1
                ORDER BY oi.id ASC
            `, [id]),
            pool.query('SELECT * FROM order_docs WHERE order_id = $1 ORDER BY id DESC', [id]),
            pool.query('SELECT * FROM cash_transactions WHERE order_id = $1 ORDER BY id ASC', [id]),
            attachFifoPaymentStatus(pool, orderRes.rows)
        ]);

        res.json({ 
            success: true, 
            data: { 
                ...orderRes.rows[0], 
                items: itemsRes.rows, 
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

// POST: TẠO ĐƠN HÀNG MỚI (Từ POS / Kinh Doanh)
router.post('/', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { 
            customer_id, customer_name, total_amount, paid_amount, payment_method, notes, items, 
            employee_id, emp_id, employee_code,
            shipping_fee, station_fee, packaging_fee, handling_fee, other_fee, other_fee_note,
            discount_amount, points_discount, cost_fund_source, sync_accounting, fee_payer
        } = req.body;

        const order_code = 'DH-' + Date.now().toString().slice(-6) + Math.floor(1000 + Math.random() * 9000);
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

        // Tính toán doanh số, giá vốn và lợi nhuận (Batch query siêu tốc)
        let subtotal = 0;
        let cogs = 0;
        if (items && Array.isArray(items) && items.length > 0) {
            const pIds = items
                .filter(i => i.product_id)
                .map(i => parseInt(i.product_id));
            const impMap = {};
            if (pIds.length > 0) {
                const pRes = await client.query(`
                    SELECT id, 
                           COALESCE(NULLIF(import_price::text, '')::numeric, 0) as import_price,
                           COALESCE(NULLIF(wholesale_price::text, '')::numeric, 0) as wholesale_price,
                           COALESCE(NULLIF(retail_price::text, '')::numeric, 0) as retail_price
                    FROM products WHERE id = ANY($1::int[])
                `, [pIds]);
                pRes.rows.forEach(r => { 
                    impMap[r.id] = {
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
                let impPrice = parseSafeNum(item.import_price) || pInfo.import_price || 0;
                if (impPrice <= 0) {
                    if (pInfo.wholesale_price > 0) {
                        impPrice = Math.round(pInfo.wholesale_price * 0.90);
                    } else if (price > 0) {
                        impPrice = Math.round(price * 0.88);
                    } else if (pInfo.retail_price > 0) {
                        impPrice = Math.round(pInfo.retail_price * 0.80);
                    }
                }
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

        if (cogs === 0 && finalTotal > 0) {
            cogs = Math.round(finalTotal * 0.88);
        }
        let grossProfit = finalTotal - cogs;
        if (grossProfit > finalTotal * 0.50 && finalTotal > 0) {
            grossProfit = Math.round(finalTotal * 0.15);
            cogs = finalTotal - grossProfit;
        }
        const netProfit = (finalFeePayer === 'CUSTOMER') ? (Math.max(0, subtotal - discAmount - ptsDiscount) - cogs) : (grossProfit - totalOrderCosts);

        // KIỂM TRA HẠN MỨC CÔNG NỢ (DEBT LIMIT CHECK)
        if (customer_id) {
            const custCheck = await client.query(`
                SELECT id, name, full_name, 
                       COALESCE(debt_limit, 0) as debt_limit,
                       ROUND(
                           COALESCE((
                               SELECT SUM(total_amount) 
                               FROM orders 
                               WHERE customer_id = $1 
                                 AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) 
                                 AND status NOT IN ('CANCELLED', 'RETURNED')
                           ), 0)
                           + COALESCE((SELECT SUM(amount) FROM debt_transactions WHERE customer_id = $1 AND transaction_type = 'PAY'), 0)
                           - GREATEST(
                               COALESCE((SELECT SUM(amount) FROM debt_transactions WHERE customer_id = $1 AND transaction_type = 'RECEIVE'), 0),
                               COALESCE((
                                   SELECT SUM(paid_amount) 
                                   FROM orders 
                                   WHERE customer_id = $1 
                                     AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) 
                                     AND status NOT IN ('CANCELLED', 'RETURNED')
                               ), 0)
                           )
                       ) as current_debt
                FROM customers WHERE id = $1
            `, [customer_id]);
            
            if (custCheck.rows.length > 0) {
                const c = custCheck.rows[0];
                const debtLimit = parseFloat(c.debt_limit) || 0;
                const currentDebt = parseFloat(c.current_debt) || 0;
                const newUnpaid = Math.max(0, finalTotal - finalPaid);
                
                if (debtLimit > 0 && (currentDebt + newUnpaid) > debtLimit) {
                    await client.query('ROLLBACK');
                    const custDisplayName = c.full_name || c.name || 'Khách Hàng';
                    const fmt = (num) => new Intl.NumberFormat('vi-VN').format(num || 0);
                    return res.status(400).json({
                        success: false,
                        code: 'DEBT_LIMIT_EXCEEDED',
                        error: `⛔ CHẶN LÊN ĐƠN: Khách hàng "${custDisplayName}" đã vượt hạn mức công nợ cho phép!\n• Nợ hiện tại: ${fmt(currentDebt)} đ\n• Nợ đơn này: ${fmt(newUnpaid)} đ (Tổng: ${fmt(currentDebt + newUnpaid)} đ)\n• Hạn mức tối đa: ${fmt(debtLimit)} đ\n👉 Yêu cầu thanh toán công nợ cũ trước khi lên đơn mới!`
                    });
                }
            }
        }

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
                const pr = await client.query(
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
        const orderRes = await client.query(`
            INSERT INTO orders (
                order_code, customer_id, customer_name, subtotal_amount, total_amount, paid_amount, 
                payment_method, notes, status, employee_id,
                shipping_fee, station_fee, packaging_fee, handling_fee, other_fee, other_fee_note,
                discount_amount, points_discount, cost_of_goods, gross_profit, net_profit,
                cost_fund_source, sync_accounting, fee_payer, quote_sign_token, created_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, 
                $7, $8, 'PENDING', $9,
                $10, $11, $12, $13, $14, $15,
                $16, $17, $18, $19, $20,
                $21, $22, $23, $24, NOW()
            ) RETURNING id
        `, [
            order_code, customer_id || null, customer_name || 'Khách Lẻ', subtotal, finalTotal, finalPaid,
            finalPaymentMethod, finalNotes, resolvedEmpId,
            shipFee, stnFee, packFee, handFee, othFee, othNote,
            discAmount, ptsDiscount, cogs, grossProfit, netProfit,
            fundSource, shouldSync, finalFeePayer, genSignToken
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
                const whId = item.warehouse_id || 'W_1787251248452';
                const whName = item.warehouse_name || (whId === 'W_1787251173853' ? 'Kho Biên Hoà' : (whId === 'W_1787299591212' ? 'Kho Bình Dương' : 'Kho Thủ Đức'));
                const warType = (item.warranty_type === 'NO_WARRANTY') ? 'NO_WARRANTY' : 'STANDARD';
                const warMonths = resolveWarrantyMonths(prodName, item.warranty_months, warType);
                itemValues.push(`($${pIdx}, $${pIdx+1}, $${pIdx+2}, $${pIdx+3}, $${pIdx+4}, $${pIdx+5}, $${pIdx+6}, $${pIdx+7}, $${pIdx+8}, $${pIdx+9}, $${pIdx+10}, $${pIdx+11}, $${pIdx+12})`);
                itemParams.push(orderId, item.product_id, qty, price, itemTotal, serial, note, sku, prodName, whId, whName, warType, warMonths);
                pIdx += 13;
            }
            await client.query(
                `INSERT INTO order_items (order_id, product_id, quantity, price, total, serial_number, note, sku, product_name, warehouse_id, warehouse_name, warranty_type, warranty_months) VALUES ${itemValues.join(', ')}`,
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

            // Trừ kho song song (Đồng bộ stocks JSONB + stock_qty) & Khấu trừ lô hàng FIFO
            for (let item of items.filter(i => i.product_id)) {
                const qty = parseFloat(item.quantity) || 1;
                try {
                    await fifoInventory.adjustProductStock(client, item.product_id, -qty, item.warehouse_id || 'W_1787251248452');
                } catch (stkErr) {
                    console.error(`[Stock] Lỗi trừ kho sản phẩm ${item.product_id}:`, stkErr.message);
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

// PUT: CẬP NHẬT CHI TIẾT ĐƠN HÀNG
router.put('/:id', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { 
            delivery_company, carrier_address, driver_name, vehicle_plate, license_plate, 
            recipient_name, recipient_phone, shipping_note,
            notes, paid_amount, status, payment_method, 
            items, cancel_reason, refund_amount,
            customer_id, customer_name, customer_phone, customer_address,
            shipping_fee, station_fee, packaging_fee, handling_fee, other_fee, other_fee_note,
            discount_amount, points_discount, cost_fund_source, sync_accounting,
            fee_payer
        } = req.body;
        
        const oldOrderRes = await client.query('SELECT * FROM orders WHERE id=$1', [req.params.id]);
        if (oldOrderRes.rows.length === 0) throw new Error('Không tìm thấy đơn hàng');
        const oldOrder = oldOrderRes.rows[0];
        const oldStatus = oldOrder.status;
        const custId = oldOrder.customer_id;
        const orderCode = oldOrder.order_code;

        // CHẶN CHỈNH SỬA ĐƠN HÀNG ĐÃ HOÀN THÀNH (COMPLETED) ĐỂ TRÁNH CHỒNG CHÉO CÔNG NỢ & KHO
        if (oldStatus === 'COMPLETED') {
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
                error: '⛔ ĐƠN HÀNG ĐÃ HOÀN THÀNH: Đơn hàng này đã chốt hoàn thành nên bị khóa chỉnh sửa (không thể thêm/sửa thiết bị, giá bán, chi phí hoặc số tiền thanh toán) để tránh chồng chéo công nợ! Mọi khoản thu công nợ vui lòng nhập bên Sổ Nợ Kế Toán.'
            });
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
        const finalPaidAmount = paid_amount !== undefined ? parseSafeNum(paid_amount) : parseSafeNum(oldOrder.paid_amount);
        const finalStatus = status || oldStatus || 'PENDING';
        const finalPaymentMethod = payment_method || oldOrder.payment_method || 'TIỀN MẶT';
        let newSubtotal = 0;
        let newCogs = 0;

        if (items && Array.isArray(items)) {
            const orderIdInt = parseInt(req.params.id, 10);
            
            // 1. Kiểm tra chênh lệch số lượng mặt hàng (Delta) giữa đơn cũ và đơn mới
            const oldItemsRes = await client.query("SELECT product_id, quantity FROM order_items WHERE order_id = $1", [orderIdInt]);
            const oldQtyMap = {};
            if (oldStatus !== 'CANCELLED' && oldStatus !== 'RETURNED') {
                for (const oldItem of oldItemsRes.rows) {
                    const pid = parseInt(oldItem.product_id, 10);
                    if (pid) {
                        oldQtyMap[pid] = (oldQtyMap[pid] || 0) + (parseFloat(oldItem.quantity) || 0);
                    }
                }
            }

            const newQtyMap = {};
            if (finalStatus !== 'CANCELLED' && finalStatus !== 'RETURNED') {
                for (const it of items) {
                    const pid = parseInt(it.product_id, 10);
                    if (pid) {
                        newQtyMap[pid] = (newQtyMap[pid] || 0) + (parseSafeNum(it.quantity) || 1);
                    }
                }
            }

            // Điều chỉnh tồn kho CHỈ THEO CHÊNH LỆCH THỰC TẾ (Delta)
            // Nếu không thay đổi số lượng hàng (sửa thông tin đơn, đổi ghi chú, đổi tài xế...) -> KHÔNG ĐỤNG ĐẾN KHO HAY LÔ HÀNG!
            const allPids = new Set([...Object.keys(oldQtyMap), ...Object.keys(newQtyMap)]);
            for (const pidStr of allPids) {
                const pid = parseInt(pidStr, 10);
                const oldQ = oldQtyMap[pid] || 0;
                const newQ = newQtyMap[pid] || 0;
                const delta = oldQ - newQ; // delta > 0: thừa ra -> hoàn lại kho; delta < 0: thiếu -> trừ thêm từ kho
                if (delta > 0) {
                    await fifoInventory.adjustProductStock(client, pid, +delta);
                } else if (delta < 0) {
                    await fifoInventory.adjustProductStock(client, pid, -Math.abs(delta));
                }
            }

            // 2. Xóa các dòng order_items cũ để ghi nhận danh sách thiết bị mới cập nhật
            await client.query("DELETE FROM order_items WHERE order_id = $1", [orderIdInt]);

            // 3. Chèn các mặt hàng mới
            for(let i of items) {
                const qty = parseSafeNum(i.quantity) || 1;
                const price = parseSafeNum(i.price);
                const itemTotal = qty * price;
                newSubtotal += itemTotal;

                let impPrice = parseSafeNum(i.import_price);
                if (!impPrice && i.product_id) {
                    const pRes = await client.query("SELECT import_price, wholesale_price, retail_price FROM products WHERE id = $1", [i.product_id]);
                    if (pRes.rows.length > 0) {
                        impPrice = parseSafeNum(pRes.rows[0].import_price);
                        if (!impPrice || impPrice <= 0) {
                            const ws = parseSafeNum(pRes.rows[0].wholesale_price);
                            if (ws > 0) {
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
                newCogs += qty * impPrice;

                const warType = (i.warranty_type === 'NO_WARRANTY') ? 'NO_WARRANTY' : 'STANDARD';
                const warMonths = resolveWarrantyMonths(i.product_name, i.warranty_months, warType);

                await client.query(
                    "INSERT INTO order_items (order_id, product_id, quantity, price, total, serial_number, note, sku, product_name, warranty_type, warranty_months) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)", 
                    [orderIdInt, i.product_id, qty, price, itemTotal, i.serial_number || '', (i.note || '').trim(), i.sku || null, i.product_name || null, warType, warMonths]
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

        if (newCogs === 0 && newTotalAmount > 0) {
            newCogs = Math.round(newTotalAmount * 0.88);
        }
        let grossProfit = newTotalAmount - newCogs;
        if (grossProfit > newTotalAmount * 0.50 && newTotalAmount > 0) {
            grossProfit = Math.round(newTotalAmount * 0.15);
            newCogs = newTotalAmount - grossProfit;
        }
        const netProfit = (finalFeePayer === 'CUSTOMER') ? (Math.max(0, newSubtotal - discAmount - ptsDiscount) - newCogs) : (grossProfit - totalOrderCosts);

        // KỊCH BẢN HỦY ĐƠN: CẬP NHẬT GHI CHÚ & XÓA HOA HỒNG (Đảm bảo hoàn kho chuẩn xác, không bị cộng trùng 2 lần)
        let finalNotes = notes !== undefined ? notes : (oldOrder.notes || '');
        if (oldStatus !== 'CANCELLED' && finalStatus === 'CANCELLED') {
            // Nếu payload không truyền items, hoàn tồn kho dựa trên order_items trong DB
            // (Nếu có truyền items thì logic tính delta ở trên đã tự động hoàn kho chuẩn xác 1 lần duy nhất)
            if (!items || !Array.isArray(items)) {
                const oldItemsRes = await client.query("SELECT product_id, quantity FROM order_items WHERE order_id = $1", [req.params.id]);
                for (let oldItem of oldItemsRes.rows) {
                    if (oldItem.product_id) {
                        const oQty = parseFloat(oldItem.quantity) || 0;
                        await fifoInventory.adjustProductStock(client, oldItem.product_id, +oQty);
                    }
                }
            }
            finalNotes = `[HỆ THỐNG]: Đã hoàn lại tồn kho. Lý do hủy: ${cancel_reason || 'Không có'}. Hoàn tiền khách: ${refund_amount || 0}đ.\n` + finalNotes;
            // Xóa khỏi bảng hoa hồng nếu đơn bị hủy
            await client.query("DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(req.params.id)]);
        }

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
                fee_payer=$32
            WHERE id=$33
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
            parseInt(req.params.id, 10)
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

        // ĐỒNG BỘ CÔNG NỢ & DOANH SỐ VỀ CRM (CẢ KHÁCH HÀNG CŨ & MỚI NẾU CÓ THAY ĐỔI)
        const customersToSync = Array.from(new Set([custId, finalCustomerId].filter(Boolean)));
        for (const cid of customersToSync) {
            await syncCustomerBalance(client, cid);
        }

        await client.query('COMMIT');
        res.json({ 
            success: true, 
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

router.put('/:id/status', async (req, res) => {
    try {
        const { status, dispatched_by } = req.body;
        const orderId = req.params.id;
        // Lấy thông tin đơn hàng và trạng thái hiện tại
        const curOrd = await pool.query("SELECT status, customer_id, order_code, dispatched_by, gross_profit, total_amount, cost_of_goods FROM orders WHERE id = $1", [orderId]);
        if (curOrd.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng' });
        const ordData = curOrd.rows[0];
        const oldStatus = ordData.status;
        const custId = ordData.customer_id;
        const orderCode = ordData.order_code;

        if (oldStatus === 'COMPLETED' && status !== 'RETURNED' && status !== 'COMPLETED') {
            return res.status(403).json({
                success: false,
                code: 'ORDER_COMPLETED_LOCKED',
                error: '⛔ Đơn hàng đã HOÀN THÀNH nên đã khóa trạng thái, không thể mở lại để chỉnh sửa!'
            });
        }

        // 1. Nếu chuyển sang trạng thái xuất kho (PACKED, SHIPPING_CMD, SHIPPED, COMPLETED)
        let finalDispatchedBy = dispatched_by ? parseInt(dispatched_by, 10) : null;
        const isDispatchedStatus = ['PACKED', 'SHIPPING_CMD', 'SHIPPED', 'COMPLETED'].includes(status);

        if (isDispatchedStatus) {
            if (!finalDispatchedBy) {
                finalDispatchedBy = ordData.dispatched_by;
                if (!finalDispatchedBy && req.user) {
                    const userEmp = await pool.query("SELECT id FROM employees WHERE user_id = $1 LIMIT 1", [req.user.id]);
                    if (userEmp.rows.length > 0) finalDispatchedBy = userEmp.rows[0].id;
                }
                if (!finalDispatchedBy) {
                    const defWh = await pool.query("SELECT id FROM employees WHERE emp_code = 'NVKHO' LIMIT 1");
                    if (defWh.rows.length > 0) finalDispatchedBy = defWh.rows[0].id;
                }
            }

            const polRes = await pool.query("SELECT rate_per_order, profit_percent FROM warehouse_kpi_policies WHERE id = 1 LIMIT 1");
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

            await pool.query(`
                UPDATE orders 
                SET status = $1,
                    dispatched_by = COALESCE($2, dispatched_by),
                    dispatched_at = COALESCE(dispatched_at, NOW()),
                    warehouse_commission = COALESCE(NULLIF(warehouse_commission, 0), $3)
                WHERE id = $4
            `, [status, finalDispatchedBy, calculatedWhCommission, orderId]);
        } else {
            await pool.query("UPDATE orders SET status = $1 WHERE id = $2", [status, orderId]);
        }

        // 2. ĐỒNG BỘ TỒN KHO & LÔ HÀNG FIFO KHI THAY ĐỔI TRẠNG THÁI:
        // A. HỦY ĐƠN: Hoàn lại tồn kho & khôi phục lô FIFO cho các sản phẩm trong đơn
        if (status === 'CANCELLED' && oldStatus !== 'CANCELLED' && oldStatus !== 'RETURNED') {
            const itemsRes = await pool.query("SELECT product_id, quantity FROM order_items WHERE order_id = $1", [orderId]);
            for (let item of itemsRes.rows) {
                if (item.product_id) {
                    const rQty = parseFloat(item.quantity) || 0;
                    try {
                        await fifoInventory.adjustProductStock(pool, item.product_id, +rQty);
                    } catch (stkErr) {
                        console.error(`[Stock Rollback] Lỗi hoàn kho sp ${item.product_id}:`, stkErr.message);
                    }
                }
            }
            // Tự động xóa sạch mọi giao dịch/chi phí phát sinh của đơn trong Sổ Quỹ và Bảng Hoa Hồng
            await pool.query("DELETE FROM cash_transactions WHERE order_id = $1 OR order_code = $2 OR notes LIKE $3", [orderId, orderCode, '%' + orderCode + '%']);
            await pool.query("DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(orderId)]);
        }
        if (status === 'RETURNED') {
            await pool.query("DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1", [String(orderId)]);
        }
        // B. MỞ LẠI ĐƠN TỪ CANCELLED SANG ĐANG HOẠT ĐỘNG: Trừ lại tồn kho & khấu trừ lô FIFO
        else if (oldStatus === 'CANCELLED' && status !== 'CANCELLED' && status !== 'RETURNED') {
            const itemsRes = await pool.query("SELECT product_id, quantity FROM order_items WHERE order_id = $1", [orderId]);
            for (let item of itemsRes.rows) {
                if (item.product_id) {
                    const dQty = parseFloat(item.quantity) || 0;
                    try {
                        await fifoInventory.adjustProductStock(pool, item.product_id, -dQty);
                    } catch (stkErr) {
                        console.error(`[Stock Deduct] Lỗi trừ kho sp ${item.product_id}:`, stkErr.message);
                    }
                }
            }
        }
        
        // 3. Đồng bộ Công Nợ & Doanh Số về bảng customers (Chuẩn 100% Sổ Nợ)
        if (custId) {
            await syncCustomerBalance(pool, custId);
        }
        
        res.json({ success: true, message: 'Đã cập nhật trạng thái đơn hàng và đồng bộ Tồn Kho, Sổ Quỹ & Công Nợ' });
    } catch(e) { 
        res.status(500).json({ success: false, error: e.message }); 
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
        await pool.query("DELETE FROM order_docs WHERE id = $1 AND order_id = $2", [req.params.docId, req.params.id]);
        res.json({ success: true });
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
                        await client.query("UPDATE products SET defective_qty = defective_qty + $1 WHERE id = $2", [defectQty, item.product_id]);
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
        const check = await pool.query('SELECT status FROM return_orders WHERE id = $1', [id]);
        if (check.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy phiếu trả hàng' });
        
        if (check.rows[0].status === 'COMPLETED') {
            return res.status(400).json({ success: false, error: 'Không thể xóa phiếu trả hàng đã được kiểm định & nhập kho!' });
        }

        await pool.query('DELETE FROM return_orders WHERE id = $1', [id]);
        res.json({ success: true });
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

        // Xử lý Người xuất kho & Mức hoa hồng xuất kho
        let finalDispatchedBy = dispatched_by ? parseInt(dispatched_by, 10) : null;
        const curOrd = await client.query("SELECT dispatched_by, gross_profit, total_amount, cost_of_goods, delivery_proofs, notes FROM orders WHERE id = $1", [id]);
        const ordData = curOrd.rows[0] || {};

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
                dispatched_at = COALESCE(dispatched_at, NOW()),
                warehouse_commission = COALESCE(NULLIF(warehouse_commission, 0), $20),
                fee_payer = COALESCE($21, fee_payer)
            WHERE id = $22
        `, [
            delivery_company, driver_name, license_plate, finalNotes, status, proofsJson,
            carrier_address, recipient_name, recipient_phone, vehicle_plate, shipping_note,
            shipFee, stnFee, packFee, handFee, othFee, othFeeNote, fundSource,
            finalDispatchedBy, rateWhCommission, feePayerVal,
            id
        ]);

        // Tự động chèn chữ ký của nhân viên kho nếu có chữ ký lưu theo tài khoản và đơn chưa ký kho
        if (req.user && req.user.id) {
            try {
                const uSigRes = await client.query("SELECT signature_url, name, username FROM users WHERE id = $1 LIMIT 1", [req.user.id]);
                if (uSigRes.rows[0] && uSigRes.rows[0].signature_url) {
                    const uSig = uSigRes.rows[0].signature_url;
                    const uName = uSigRes.rows[0].name || uSigRes.rows[0].username || 'Thủ Kho Xuất';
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

        // Update Serial & Warehouse Xuất Hàng
        if (items && items.length > 0) {
            for (let i of items) {
                // Lấy thông tin order_item hiện tại để kiểm tra kho xuất cũ vs kho mới và chính sách bảo hành
                const curOiRes = await client.query(
                    "SELECT oi.id, oi.warehouse_id, oi.quantity, oi.warranty_type, oi.warranty_months, COALESCE(oi.product_name, p.product_name) as product_name FROM order_items oi LEFT JOIN products p ON oi.product_id = p.id WHERE oi.product_id = $1 AND oi.order_id = $2 LIMIT 1",
                    [i.product_id, id]
                );
                const curOi = curOiRes.rows[0];
                const oldWhId = curOi?.warehouse_id || 'W_1787251248452'; // Mặc định trước đây khi tạo đơn luôn trừ Kho Thủ Đức
                const newWhId = i.warehouse_id || oldWhId;
                const newWhName = i.warehouse_name || (newWhId === 'W_1787251173853' ? 'Kho Biên Hoà' : (newWhId === 'W_1787299591212' ? 'Kho Bình Dương' : 'Kho Thủ Đức'));
                const itemQty = parseFloat(curOi?.quantity) || 1;
                const warType = curOi?.warranty_type || 'STANDARD';
                const warMonths = resolveWarrantyMonths(curOi?.product_name || i.product_name, curOi?.warranty_months || i.warranty_months, warType);

                await client.query(`
                    UPDATE order_items 
                    SET serial_number = $1,
                        warehouse_id = $2,
                        warehouse_name = $3
                    WHERE product_id = $4 AND order_id = $5
                `, [i.serial_number || '', newWhId, newWhName, i.product_id, id]);

                // Nếu kho xuất thực tế thay đổi so với kho ban đầu -> Điều chuyển trừ tồn kho đúng kho!
                if (curOi && oldWhId !== newWhId && itemQty > 0) {
                    try {
                        await fifoInventory.transferProductStockBetweenWarehouses(client, i.product_id, oldWhId, newWhId, itemQty);
                    } catch (whErr) {
                        console.error(`[WMS] Lỗi điều chuyển tồn kho sp ${i.product_id} từ ${oldWhId} sang ${newWhId}:`, whErr.message);
                    }
                }

                // Tự động kích hoạt/đồng bộ bảo hành theo đúng ngày bán đơn hàng
                if (i.serial_number && String(i.serial_number).trim() !== '') {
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
                            `, [sn, i.product_id, warrantyCustomer, warrantyPhone, orderSaleDate, id, orderCode]);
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
                            `, [sn, i.product_id, warrantyCustomer, warrantyPhone, warMonths, orderSaleDate, id, orderCode]);
                        }
                    }
                }
            }
        }
        await client.query('COMMIT');
        res.json({ success: true, proofUrls: proofsJson ? JSON.parse(proofsJson) : [] });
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
            'SELECT id, order_code, status, customer_id FROM orders WHERE id = ANY($1::int[])',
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
                error: `Trong ${order_ids.length} đơn chọn có ${nonPendingOrders.length} đơn đã xử lý hoặc xuất kho. Chỉ Quản trị viên cấp cao (ADMIN) mới có quyền tiêu hủy!`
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

            // 1. Phục hồi kho nếu đơn chưa bị hủy/trả trước đó
            if (status !== 'CANCELLED' && status !== 'RETURNED') {
                const itemsRes = await client.query('SELECT product_id, quantity FROM order_items WHERE order_id = $1', [orderId]);
                for (let item of itemsRes.rows) {
                    if (item.product_id) {
                        const rQty = parseFloat(item.quantity) || 0;
                        try {
                            await fifoInventory.adjustProductStock(client, item.product_id, +rQty);
                        } catch (fifoErr) {
                            console.error(`[Bulk Delete Stock] Lỗi hoàn kho sp ${item.product_id}:`, fifoErr.message);
                        }
                    }
                }
            }

            // 2. Dọn sạch Sổ Quỹ (cash_transactions)
            try {
                await client.query('DELETE FROM cash_transactions WHERE order_id = $1 OR order_code = $2 OR notes LIKE $3', [orderId, orderCode, '%' + orderCode + '%']);
            } catch(e) {}

            // 3. Dọn sạch chứng từ, chi tiết đơn, đổi trả
            try { await client.query('DELETE FROM order_docs WHERE order_id = $1', [orderId]); } catch(e) {}
            try { await client.query('DELETE FROM order_items WHERE order_id = $1', [orderId]); } catch(e) {}
            try { await client.query('DELETE FROM return_items WHERE return_order_id IN (SELECT id FROM return_orders WHERE order_id = $1)', [orderId]); } catch(e) {}
            try { await client.query('DELETE FROM return_orders WHERE order_id = $1', [orderId]); } catch(e) {}

            // 4. Xóa đơn hàng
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
            deleted_count: deletedIds.length,
            message: `Đã xóa vĩnh viễn thành công ${deletedIds.length} đơn hàng!`
        });
    } catch(err) {
        await client.query('ROLLBACK');
        console.error('[Bulk Delete Orders Error]', err);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// [BẢO MẬT KÉP] XÓA ĐƠN HÀNG VĨNH VIỄN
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
                return res.status(403).json({ success: false, error: 'Đơn đã xử lý hoặc đã hủy/trả! Chỉ Quản trị viên cấp cao (ADMIN) mới có quyền tiêu hủy.' });
            }
        }

        // Phục hồi Tồn kho (Nếu đơn hàng chưa bị hủy/trả trước đó)
        if (status !== 'CANCELLED' && status !== 'RETURNED') {
            const itemsRes = await pool.query('SELECT product_id, quantity FROM order_items WHERE order_id = $1', [orderId]);
            for (let item of itemsRes.rows) {
                if (item.product_id) {
                    const rQty = parseFloat(item.quantity) || 0;
                    try {
                        await fifoInventory.adjustProductStock(pool, item.product_id, +rQty);
                    } catch (fifoErr) {
                        console.error(`[Force Delete Stock] Lỗi hoàn kho sp ${item.product_id}:`, fifoErr.message);
                    }
                }
            }
        }

        // 1. Tự động dọn dẹp sạch sẽ các phiếu thu/chi liên quan đến đơn trong Sổ Quỹ (cash_transactions)
        try {
            await pool.query('DELETE FROM cash_transactions WHERE order_id = $1 OR order_code = $2 OR notes LIKE $3', [orderId, orderCode, '%' + orderCode + '%']);
        } catch(e) {}

        // 2. Tiêu hủy sạch sẽ toàn bộ chứng từ, danh mục hàng và đơn hàng
        try { await pool.query('DELETE FROM order_docs WHERE order_id = $1', [orderId]); } catch(e) {}
        try { await pool.query('DELETE FROM order_items WHERE order_id = $1', [orderId]); } catch(e) {}
        try { await pool.query('DELETE FROM return_items WHERE return_order_id IN (SELECT id FROM return_orders WHERE order_id = $1)', [orderId]); } catch(e) {}
        try { await pool.query('DELETE FROM return_orders WHERE order_id = $1', [orderId]); } catch(e) {}
        await pool.query('DELETE FROM orders WHERE id = $1', [orderId]);

        // 3. Đồng bộ lại Công Nợ & Doanh Số về CRM Khách Hàng (Chuẩn 100% Sổ Nợ)
        if (custId) {
            await syncCustomerBalance(pool, custId);
        }

        res.json({ success: true, message: 'Đã xóa vĩnh viễn đơn hàng và dọn dẹp sạch sẽ Sổ Quỹ & Công Nợ liên quan!' });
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
                    vat_rate: 8,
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
                        vat_rate: 8,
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
                   COALESCE(p.vat_rate, 8)::numeric as vat_rate,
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