const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { smartMatch, smartScore } = require('../services/smartSearch.service');
const customerDebt = require('../services/customerDebt.service');
const trashBin = require('../services/trashBin.service');

// Hàm tạo chữ viết tắt Avatar (VD: "Anh Quốc Lưu" -> "AL", "Đức Camera" -> "ĐC")
function getAvatarInitials(name) {
    if (!name || typeof name !== 'string') return 'KH';
    const words = name.trim().split(/\s+/).filter(Boolean);
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    const first = words[0][0];
    const last = words[words.length - 1][0];
    return (first + last).toUpperCase();
}

// Hàm tính toán số dư thực tế của khách hàng (Chỉ tính đơn ĐÃ GIAO / HOÀN THÀNH + Giao dịch Sổ Nợ hợp lệ)
async function calculatePartnerBalance(client, customerId) {
    return customerDebt.calculatePartnerBalance(client, customerId);
}

// =========================================================================
// 1. GET /api/debt-book/summary : TỔNG QUAN PHẢI THU & PHẢI TRẢ
// =========================================================================
router.get('/summary', async (req, res) => {
    try {
        const query = `
            WITH partner_orders AS (
                SELECT 
                    customer_id,
                    COALESCE(SUM(total_amount), 0) as total_orders,
                    COALESCE(SUM(paid_amount), 0) as total_order_paid
                FROM orders 
                WHERE ${customerDebt.deliveredOrderWhereSql()}
                  AND customer_id IS NOT NULL
                GROUP BY customer_id
            ),
            partner_tx AS (
                SELECT 
                    dt.customer_id,
                    COALESCE(SUM(CASE WHEN dt.transaction_type = 'RECEIVE' THEN dt.amount ELSE 0 END), 0) as total_received,
                    COALESCE(SUM(CASE WHEN dt.transaction_type = 'PAY' THEN dt.amount ELSE 0 END), 0) as total_paid_out
                FROM debt_transactions dt
                WHERE dt.customer_id IS NOT NULL
                  AND ${customerDebt.activeDebtTxWhereSql('dt')}
                GROUP BY dt.customer_id
            )
            SELECT 
                c.id,
                c.name,
                c.full_name,
                COALESCE(po.total_orders, 0) as total_orders,
                COALESCE(po.total_order_paid, 0) as total_order_paid,
                COALESCE(ptx.total_received, 0) as total_received,
                COALESCE(ptx.total_paid_out, 0) as total_paid_out
            FROM customers c
            LEFT JOIN partner_orders po ON c.id = po.customer_id
            LEFT JOIN partner_tx ptx ON c.id = ptx.customer_id
            WHERE (COALESCE(po.total_orders, 0) > 0 OR COALESCE(ptx.total_received, 0) > 0 OR COALESCE(ptx.total_paid_out, 0) > 0)
        `;

        const { rows } = await pool.query(query);

        let totalReceivable = 0; // Phải thu (Net > 0)
        let totalPayable = 0;    // Phải trả (Net < 0)
        let debtorCount = 0;     // Số khách phải thu
        let creditorCount = 0;   // Số khách phải trả

        rows.forEach(r => {
            const orders = parseFloat(r.total_orders || 0);
            const received = parseFloat(r.total_received || 0);
            const paidOut = parseFloat(r.total_paid_out || 0);
            const orderPaid = parseFloat(r.total_order_paid || 0);
            const unlinked = Math.max(0, orderPaid - received);
            
            const net = (orders + paidOut) - (received + unlinked);
            if (net > 0) {
                totalReceivable += net;
                debtorCount++;
            } else if (net < 0) {
                totalPayable += Math.abs(net);
                creditorCount++;
            }
        });

        // Đếm lịch nhắc nợ sắp tới
        const reminderRes = await pool.query(`
            SELECT COUNT(DISTINCT customer_id) as count 
            FROM debt_transactions 
            WHERE reminder_date IS NOT NULL AND reminder_date >= CURRENT_DATE
        `);
        const reminderCount = parseInt(reminderRes.rows[0]?.count || 0);

        // Đếm tổng hợp các đơn hàng đã xác nhận đang xử lý / đang xuất / đang giao chưa hoàn thành
        const uncompletedRes = await pool.query(`
            SELECT 
                COUNT(id) as uncompleted_orders_count,
                COALESCE(SUM(total_amount), 0) as uncompleted_orders_total,
                COALESCE(SUM(total_amount - COALESCE(paid_amount, 0)), 0) as uncompleted_orders_remaining,
                COUNT(DISTINCT customer_id) as uncompleted_customers_count
            FROM orders 
            WHERE status IN ('PROCESSING', 'CONFIRMED', 'CUSTOMER_SIGNED', 'SHIPPING_CMD', 'PACKED', 'SHIPPED')
        `);
        const unc = uncompletedRes.rows[0] || {};

        res.json({
            success: true,
            summary: {
                total_receivable: Math.round(totalReceivable),
                total_payable: Math.round(totalPayable),
                debtor_count: debtorCount,
                creditor_count: creditorCount,
                reminder_count: reminderCount,
                uncompleted_orders_count: parseInt(unc.uncompleted_orders_count || 0),
                uncompleted_orders_total: Math.round(parseFloat(unc.uncompleted_orders_total || 0)),
                uncompleted_orders_remaining: Math.round(parseFloat(unc.uncompleted_orders_remaining || 0)),
                uncompleted_customers_count: parseInt(unc.uncompleted_customers_count || 0)
            }
        });
    } catch(err) {
        console.error('Lỗi GET /api/debt-book/summary:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 2. GET /api/debt-book/partners : DANH SÁCH KHÁCH HÀNG & NHÀ CUNG CẤP SỔ NỢ
// =========================================================================
router.get('/partners', async (req, res) => {
    try {
        const { search, partner_type, debt_status } = req.query;

        const query = `
            WITH partner_orders AS (
                SELECT 
                    customer_id,
                    COALESCE(SUM(total_amount), 0) as total_orders,
                    COALESCE(SUM(paid_amount), 0) as total_order_paid,
                    COUNT(id) as orders_count,
                    MAX(created_at) as latest_order_date
                FROM orders 
                WHERE ${customerDebt.deliveredOrderWhereSql()}
                  AND customer_id IS NOT NULL
                GROUP BY customer_id
            ),
            partner_tx AS (
                SELECT 
                    dt.customer_id,
                    COALESCE(SUM(CASE WHEN dt.transaction_type = 'RECEIVE' THEN dt.amount ELSE 0 END), 0) as total_received,
                    COALESCE(SUM(CASE WHEN dt.transaction_type = 'PAY' THEN dt.amount ELSE 0 END), 0) as total_paid_out,
                    MAX(dt.created_at) as latest_tx_date,
                    (ARRAY_AGG(dt.reminder_date ORDER BY dt.reminder_date DESC NULLS LAST))[1] as active_reminder
                FROM debt_transactions dt
                WHERE dt.customer_id IS NOT NULL
                  AND ${customerDebt.activeDebtTxWhereSql('dt')}
                GROUP BY dt.customer_id
            ),
            partner_uncompleted AS (
                SELECT 
                    o.customer_id,
                    COUNT(o.id) as uncompleted_count,
                    COALESCE(SUM(o.total_amount), 0) as uncompleted_total,
                    COALESCE(SUM(o.total_amount - COALESCE(o.paid_amount, 0)), 0) as uncompleted_remaining,
                    ARRAY_TO_STRING(ARRAY_AGG(DISTINCT COALESCE(e.full_name, o.sales_signed_name, 'Sale')) FILTER (WHERE e.full_name IS NOT NULL OR o.sales_signed_name IS NOT NULL), ', ') as sales_names
                FROM orders o
                LEFT JOIN employees e ON o.employee_id = e.id
                WHERE o.status IN ('PROCESSING', 'CONFIRMED', 'CUSTOMER_SIGNED', 'SHIPPING_CMD', 'PACKED', 'SHIPPED')
                  AND o.customer_id IS NOT NULL
                GROUP BY o.customer_id
            )
            SELECT 
                c.id,
                COALESCE(NULLIF(c.full_name, ''), NULLIF(c.name, ''), 'Khách Hàng') as name,
                c.phone,
                c.address,
                c.customer_code,
                COALESCE(po.total_orders, 0) as total_orders,
                COALESCE(po.orders_count, 0) as orders_count,
                COALESCE(po.total_order_paid, 0) as total_order_paid,
                COALESCE(ptx.total_received, 0) as total_received,
                COALESCE(ptx.total_paid_out, 0) as total_paid_out,
                COALESCE(punc.uncompleted_count, 0) as uncompleted_count,
                COALESCE(punc.uncompleted_total, 0) as uncompleted_total,
                COALESCE(punc.uncompleted_remaining, 0) as uncompleted_remaining,
                COALESCE(punc.sales_names, '') as sales_names,
                GREATEST(po.latest_order_date, ptx.latest_tx_date) as last_activity_date,
                ptx.active_reminder as reminder_date
            FROM customers c
            LEFT JOIN partner_orders po ON c.id = po.customer_id
            LEFT JOIN partner_tx ptx ON c.id = ptx.customer_id
            LEFT JOIN partner_uncompleted punc ON c.id = punc.customer_id
            ORDER BY c.id DESC
        `;

        const { rows } = await pool.query(query);

        let partners = rows.map(r => {
            const orders = parseFloat(r.total_orders || 0);
            const received = parseFloat(r.total_received || 0);
            const paidOut = parseFloat(r.total_paid_out || 0);
            const orderPaid = parseFloat(r.total_order_paid || 0);
            const unlinked = Math.max(0, orderPaid - received);

            const net = (orders + paidOut) - (received + unlinked);
            const roundedNet = Math.round(net);

            let debtType = 'ZERO';
            let debtLabel = 'Hết nợ';
            if (roundedNet > 0) {
                debtType = 'RECEIVABLE';
                debtLabel = 'Phải thu';
            } else if (roundedNet < 0) {
                debtType = 'PAYABLE';
                debtLabel = 'Khách trả dư / Cọc trước (Dư Có)';
            }

            return {
                id: r.id,
                name: r.name,
                phone: r.phone || '',
                address: r.address || '',
                customer_code: r.customer_code || '',
                initials: getAvatarInitials(r.name),
                partner_type: 'CUSTOMER',
                net_balance: roundedNet,
                amount: Math.abs(roundedNet),
                debt_type: debtType,
                debt_label: debtLabel,
                last_activity_date: r.last_activity_date,
                reminder_date: r.reminder_date,
                uncompleted_orders_count: parseInt(r.uncompleted_count || 0),
                uncompleted_orders_total: Math.round(parseFloat(r.uncompleted_total || 0)),
                uncompleted_orders_remaining: Math.round(parseFloat(r.uncompleted_remaining || 0)),
                sales_names: r.sales_names || ''
            };
        });

        // 1. Khi có từ khóa tìm kiếm: Tìm thông minh & chấm điểm độ khớp trên TOÀN BỘ đối tác khách hàng
        const hasSearch = (search && search.trim().length > 0);
        if (hasSearch) {
            const scored = [];
            for (const p of partners) {
                const sc = smartScore([p.name, p.phone, p.customer_code, p.sales_names, p.address], search);
                if (sc > 0) scored.push({ p, sc });
            }
            scored.sort((a, b) => {
                if (b.sc !== a.sc) return b.sc - a.sc;
                const aHasDebt = a.p.debt_type !== 'ZERO';
                const bHasDebt = b.p.debt_type !== 'ZERO';
                if (aHasDebt && !bHasDebt) return -1;
                if (!aHasDebt && bHasDebt) return 1;
                return b.p.amount - a.p.amount;
            });
            partners = scored.map(x => x.p);
        } else {
            // 2. Lọc theo trạng thái nợ khi không tìm kiếm
            if (debt_status === 'UNCOMPLETED') {
                partners = partners.filter(p => (p.uncompleted_orders_count || 0) > 0);
                partners.sort((a, b) => (b.uncompleted_orders_total || 0) - (a.uncompleted_orders_total || 0));
            } else if (debt_status && debt_status !== 'ALL') {
                partners = partners.filter(p => p.debt_type === debt_status);
            } else {
                // Mặc định ưu tiên hiển thị những người CÓ NỢ lên đầu, sau đó đến người CÓ ĐƠN CHƯA HOÀN TẤT
                partners.sort((a, b) => {
                    const aHasDebt = a.debt_type !== 'ZERO';
                    const bHasDebt = b.debt_type !== 'ZERO';
                    if (aHasDebt && !bHasDebt) return -1;
                    if (!aHasDebt && bHasDebt) return 1;
                    if (a.amount !== b.amount) return b.amount - a.amount;
                    return (b.uncompleted_orders_total || 0) - (a.uncompleted_orders_total || 0);
                });
            }
        }

        res.json({
            success: true,
            total: partners.length,
            partners
        });
    } catch(err) {
        console.error('Lỗi GET /api/debt-book/partners:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 3. GET /api/debt-book/partner/:id : CHI TIẾT SỔ NỢ ĐỐI TÁC & LỊCH SỬ GIAO DỊCH
// =========================================================================
router.get('/partner/:id', async (req, res) => {
    try {
        const { id } = req.params;

        // 1. Thông tin đối tác
        const custRes = await pool.query(`
            SELECT id, COALESCE(NULLIF(full_name, ''), NULLIF(name, ''), 'Khách Hàng') as name, 
                   phone, address, customer_code, debt_limit
            FROM customers 
            WHERE id = $1
        `, [id]);

        if (custRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng trong hệ thống!' });
        }
        const cust = custRes.rows[0];
        cust.initials = getAvatarInitials(cust.name);

        // 2. Lấy tất cả Đơn Hàng ĐÃ GIAO / HOÀN THÀNH của khách (đã phát sinh công nợ)
        const ordersRes = await pool.query(`
            SELECT 
                id, order_code, total_amount, paid_amount, 
                (total_amount - COALESCE(paid_amount, 0)) as remaining,
                created_at, status, notes
            FROM orders 
            WHERE customer_id = $1 
              AND ${customerDebt.deliveredOrderWhereSql()}
            ORDER BY created_at ASC
        `, [id]);

        // 3. Lấy tất cả Giao Dịch Sổ Nợ hợp lệ (loại trừ cọc gắn riêng trên đơn chưa giao)
        const txRes = await pool.query(`
            SELECT 
                dt.id, dt.code, dt.transaction_type, dt.amount, dt.balance_after,
                dt.payment_method, dt.source_fund, dt.order_id, dt.order_code,
                dt.notes, dt.reminder_date, dt.created_by, dt.created_at
            FROM debt_transactions dt
            WHERE dt.customer_id = $1
              AND ${customerDebt.activeDebtTxWhereSql('dt')}
            ORDER BY dt.created_at ASC
        `, [id]);

        // 4. Kết hợp và tính toán Running Balance (Dòng thời gian giao dịch)
        const timelineEvents = [];

        // Tổng tiền đã nhận qua các phiếu thu debt_transactions
        const totalReceived = txRes.rows
            .filter(t => t.transaction_type === 'RECEIVE')
            .reduce((sum, t) => sum + parseFloat(t.amount || 0), 0);

        // Tổng tiền đã thanh toán trực tiếp trên các đơn hàng
        const totalOrderPaid = ordersRes.rows
            .reduce((sum, o) => sum + parseFloat(o.paid_amount || 0), 0);

        // Quỹ thanh toán ban đầu thực tế (vượt ngoài các phiếu thu debt_transactions để tránh nhân đôi thanh toán)
        let unlinkedInitialPool = Math.max(0, totalOrderPaid - totalReceived);

        const priceAdjustOrderIds = new Set(
            txRes.rows.filter(t => t.transaction_type === 'PRICE_ADJUST' && t.order_id).map(t => parseInt(t.order_id, 10))
        );

        ordersRes.rows.forEach(o => {
            const ordTotal = parseFloat(o.total_amount || 0);
            const wasPriceAdjusted = priceAdjustOrderIds.has(parseInt(o.id, 10));
            timelineEvents.push({
                type: 'SALE_ORDER',
                type_label: 'Nợ đơn bán',
                code: o.order_code,
                order_id: o.id,
                order_code: o.order_code,
                amount: ordTotal,
                change: ordTotal, // Tăng nợ khách
                notes: wasPriceAdjusted ? `Ghi nợ cho đơn ${o.order_code} • ⚠️ Đã chỉnh giá sau hoàn thành` : `Ghi nợ cho đơn ${o.order_code}`,
                created_at: o.created_at,
                is_order: true,
                price_adjusted: wasPriceAdjusted
            });

            // Nếu đơn này có thanh toán ban đầu chưa được phản ánh qua các phiếu thu debt_transactions
            const ordPaid = parseFloat(o.paid_amount || 0);
            if (ordPaid > 0 && unlinkedInitialPool > 0) {
                const initialPaidForThisOrder = Math.min(ordPaid, unlinkedInitialPool);
                if (initialPaidForThisOrder > 0) {
                    timelineEvents.push({
                        type: 'RECEIVE',
                        type_label: 'Tôi đã nhận',
                        code: 'TT-' + o.order_code,
                        order_id: o.id,
                        order_code: o.order_code,
                        amount: initialPaidForThisOrder,
                        change: -initialPaidForThisOrder, // Giảm nợ khách
                        notes: `Thanh toán cho đơn ${o.order_code}`,
                        created_at: new Date(new Date(o.created_at).getTime() + 1000).toISOString(),
                        is_initial_paid: true
                    });
                    unlinkedInitialPool -= initialPaidForThisOrder;
                }
            }
        });

        txRes.rows.forEach(t => {
            const amt = parseFloat(t.amount || 0);
            const txType = String(t.transaction_type || '').toUpperCase();
            if (txType === 'PRICE_ADJUST') {
                timelineEvents.push({
                    id: t.id,
                    type: 'PRICE_ADJUST',
                    type_label: 'Đã chỉnh giá (Đơn hoàn thành)',
                    code: t.code,
                    order_id: t.order_id,
                    order_code: t.order_code,
                    amount: amt,
                    change: 0, // Không cộng/trừ thêm vào running balance vì SALE_ORDER đã mang tổng tiền mới
                    payment_method: t.payment_method || 'ĐIỀU CHỈNH GIÁ',
                    source_fund: t.source_fund || 'AUDIT_PRICE',
                    notes: t.notes || `Đã chỉnh giá đơn hoàn thành ${t.order_code || ''}`,
                    created_by: t.created_by,
                    created_at: t.created_at,
                    is_direct_tx: false,
                    is_price_adjust: true
                });
                return;
            }
            if (txType === 'REMINDER') {
                return;
            }
            const isReceive = (txType === 'RECEIVE');
            timelineEvents.push({
                id: t.id,
                type: txType,
                type_label: isReceive ? 'Tôi đã nhận' : 'Tôi đã đưa',
                code: t.code,
                order_id: t.order_id,
                order_code: t.order_code,
                amount: amt,
                change: isReceive ? -amt : amt,
                payment_method: t.payment_method,
                source_fund: t.source_fund,
                notes: t.notes || (isReceive ? 'Khách thanh toán / chuyển khoản cọc' : 'Chi hoàn trả khách'),
                attachment_url: t.attachment_url || '',
                created_by: t.created_by,
                reminder_date: t.reminder_date,
                created_at: t.created_at,
                is_direct_tx: true
            });
        });

        // Sắp xếp tăng dần theo thời gian để tính số dư lũy kế
        timelineEvents.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

        let currentRunning = 0;
        timelineEvents.forEach(e => {
            currentRunning += e.change;
            e.running_balance = Math.round(currentRunning);
            e.balance_type = e.running_balance > 0 ? 'RECEIVABLE' : (e.running_balance < 0 ? 'PAYABLE' : 'ZERO');
            e.balance_abs = Math.abs(e.running_balance);
        });

        // Đảo ngược lại (mới nhất lên trên) để hiển thị trong UI
        timelineEvents.reverse();

        const netBalance = Math.round(currentRunning);
        let debtType = 'ZERO';
        let debtLabel = 'HẾT NỢ';
        if (netBalance > 0) {
            debtType = 'RECEIVABLE';
            debtLabel = 'TÔI PHẢI THU';
        } else if (netBalance < 0) {
            debtType = 'PAYABLE';
            debtLabel = 'TÔI PHẢI TRẢ';
        }

        // Lấy lịch nhắc nợ gần nhất
        const lastReminderRes = await pool.query(`
            SELECT reminder_date, notes FROM debt_transactions 
            WHERE customer_id = $1 AND reminder_date IS NOT NULL 
            ORDER BY reminder_date DESC LIMIT 1
        `, [id]);

        // Lấy danh sách đơn hàng đã xác nhận đang xử lý / đang xuất / đang giao chưa hoàn thành của khách hàng
        const uncompletedOrdersRes = await pool.query(`
            SELECT 
                o.id,
                o.order_code,
                o.created_at,
                o.status,
                o.total_amount,
                o.paid_amount,
                (o.total_amount - COALESCE(o.paid_amount, 0)) as remaining,
                o.dispatched_at,
                o.notes,
                COALESCE(o.customer_address, o.carrier_address, '') AS shipping_address,
                COALESCE(e.full_name, o.sales_signed_name, 'Chưa gán') AS sales_name,
                CASE 
                    WHEN o.status = 'SHIPPED' THEN true 
                    ELSE false 
                END AS is_dispatched
            FROM orders o
            LEFT JOIN employees e ON o.employee_id = e.id
            WHERE o.customer_id = $1 
              AND o.status IN ('PROCESSING', 'CONFIRMED', 'CUSTOMER_SIGNED', 'SHIPPING_CMD', 'PACKED', 'SHIPPED')
            ORDER BY o.created_at DESC
        `, [id]);

        // Tính toán phân bổ FIFO để ánh xạ số tiền đã thu từ Sổ Nợ sang từng đơn hàng
        const fifoOrderMap = new Map();
        {
            const totalDirectOrderPaid = ordersRes.rows.reduce((s, r) => {
                const tot = Math.round(parseFloat(r.total_amount || 0));
                const dir = Math.min(tot, Math.max(0, Math.round(parseFloat(r.paid_amount || 0))));
                return s + dir;
            }, 0);
            const totalSettledPool = Math.max(totalDirectOrderPaid, Math.round(totalReceived));
            let excessPool = Math.max(0, totalSettledPool - totalDirectOrderPaid);

            const ledgerItems = [
                ...ordersRes.rows.map(r => {
                    const tot = Math.round(parseFloat(r.total_amount || 0));
                    const dir = Math.min(tot, Math.max(0, Math.round(parseFloat(r.paid_amount || 0))));
                    return { id: r.id, is_tx: false, created_at: r.created_at, total: tot, direct: dir, rem: Math.max(0, tot - dir) };
                }),
                ...txRes.rows.filter(t => t.transaction_type === 'PAY').map(t => {
                    const tot = Math.round(parseFloat(t.amount || 0));
                    return { id: t.id, is_tx: true, created_at: t.created_at, total: tot, direct: 0, rem: Math.max(0, tot) };
                })
            ].sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || (a.id - b.id));

            for (const item of ledgerItems) {
                const use = Math.min(excessPool, item.rem);
                excessPool -= use;
                if (!item.is_tx) {
                    fifoOrderMap.set(item.id, {
                        direct: item.direct,
                        offset: use,
                        paid: item.direct + use,
                        remaining: item.rem - use
                    });
                }
            }
        }

        const uncompletedOrders = uncompletedOrdersRes.rows.map(o => {
            const tot = Math.round(parseFloat(o.total_amount || 0));
            const dir = Math.min(tot, Math.max(0, Math.round(parseFloat(o.paid_amount || 0))));
            const al = fifoOrderMap.get(o.id) || { direct: dir, offset: 0, paid: dir, remaining: Math.max(0, tot - dir) };
            return {
                id: o.id,
                order_code: o.order_code,
                created_at: o.created_at,
                status: o.status,
                total_amount: tot,
                direct_paid_amount: al.direct,
                fifo_offset_amount: al.offset,
                paid_amount: al.paid,
                remaining: al.remaining,
                is_fifo_settled: al.offset > 0,
                dispatched_at: o.dispatched_at,
                notes: o.notes || '',
                shipping_address: o.shipping_address || '',
                sales_name: o.sales_name,
                is_dispatched: Boolean(o.is_dispatched)
            };
        });

        const uncompletedCount = uncompletedOrders.length;
        const uncompletedTotal = uncompletedOrders.reduce((acc, o) => acc + o.total_amount, 0);
        const uncompletedRemaining = uncompletedOrders.reduce((acc, o) => acc + o.remaining, 0);

        res.json({
            success: true,
            partner: {
                ...cust,
                net_balance: netBalance,
                amount: Math.abs(netBalance),
                debt_type: debtType,
                debt_label: debtLabel,
                active_reminder: lastReminderRes.rows[0] || null,
                uncompleted_orders_count: uncompletedCount,
                uncompleted_orders_total: uncompletedTotal,
                uncompleted_orders_remaining: uncompletedRemaining
            },
            transactions: timelineEvents,
            uncompleted_orders: uncompletedOrders
        });
    } catch(err) {
        console.error('Lỗi GET /api/debt-book/partner/:id:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 4. POST /api/debt-book/transaction : TẠO GIAO DỊCH NHANH ("TÔI ĐÃ NHẬN" / "TÔI ĐÃ ĐƯA")
// =========================================================================
router.post('/transaction', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const {
            customer_id,
            customer_name,
            transaction_type, // 'RECEIVE' (Tôi đã nhận) hoặc 'PAY' (Tôi đã đưa)
            amount,
            payment_method, // 'Chuyển Khoản' hoặc 'Tiền Mặt'
            source_fund,    // 'TK_CONG_TY' hoặc 'TIEN_MAT_QUY'
            notes,
            reminder_date,
            transaction_date, // Thời gian nhận / đưa tiền cụ thể
            auto_settle_orders // Tự động cấn trừ đơn hàng cũ
        } = req.body;

        const amt = parseFloat(amount);
        if (!amt || amt <= 0) {
            throw new Error("Vui lòng nhập số tiền giao dịch hợp lệ (> 0 VNĐ)!");
        }

        if (!['RECEIVE', 'PAY'].includes(transaction_type)) {
            throw new Error("Loại giao dịch không hợp lệ ('RECEIVE' hoặc 'PAY')!");
        }

        // 1. Xác thực hoặc tạo mới Khách Hàng nếu chưa có ID
        let custId = customer_id ? parseInt(customer_id, 10) : null;
        let custName = customer_name ? customer_name.trim() : '';

        if (!custId && custName) {
            const findCust = await client.query("SELECT id, name FROM customers WHERE name ILIKE $1 OR full_name ILIKE $1 LIMIT 1", [custName]);
            if (findCust.rows.length > 0) {
                custId = findCust.rows[0].id;
                custName = findCust.rows[0].name;
            } else {
                const newCust = await client.query(`
                    INSERT INTO customers (name, full_name, current_debt, payable_debt, created_at)
                    VALUES ($1, $1, 0, 0, NOW()) RETURNING id
                `, [custName]);
                custId = newCust.rows[0].id;
            }
        }

        if (!custId) {
            throw new Error("Vui lòng chọn hoặc nhập tên khách hàng!");
        }

        const method = payment_method || 'Chuyển Khoản';
        const fund = source_fund || (method === 'Tiền Mặt' ? 'TIEN_MAT_QUY' : 'TK_CONG_TY');
        const txCode = (transaction_type === 'RECEIVE' ? 'GDN-' : 'GDC-') + Date.now().toString().slice(-8);
        const userName = req.user?.full_name || req.user?.username || 'Kế Toán';
        const txDate = (transaction_date && !isNaN(new Date(transaction_date).getTime())) ? new Date(transaction_date) : new Date();

        // 2. Ghi nhận giao dịch vào debt_transactions
        const attachUrl = req.body.attachment_url ? String(req.body.attachment_url).trim() : '';
        const insertTx = await client.query(`
            INSERT INTO debt_transactions 
            (code, customer_id, customer_name, transaction_type, amount, payment_method, source_fund, notes, attachment_url, reminder_date, created_by, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            RETURNING id, code, created_at
        `, [
            txCode, custId, custName, transaction_type, amt, 
            method, fund, notes || (transaction_type === 'RECEIVE' ? 'Tôi đã nhận tiền' : 'Tôi đã đưa tiền'),
            attachUrl,
            reminder_date ? new Date(reminder_date) : null,
            userName,
            txDate
        ]);

        // 3. ĐỒNG BỘ VÀO SỔ QUỸ KẾ TOÁN (cash_transactions)
        const cashCategory = transaction_type === 'RECEIVE' 
            ? 'Thu tiền cọc / công nợ khách hàng' 
            : 'Chi hoàn cọc / trả khách hàng';
        const cashType = transaction_type === 'RECEIVE' ? 'THU' : 'CHI';

        await client.query(`
            INSERT INTO cash_transactions 
            (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, attachment_url, customer_id, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, 'KHONG_HOA_DON', $7, $8, $9, $10, $11)
        `, [
            txCode, cashType, custName, amt, method, cashCategory, fund, 
            notes || `Giao dịch nhanh Sổ Nợ: ${transaction_type === 'RECEIVE' ? 'Thu' : 'Chi'} ${custName}`,
            attachUrl,
            custId,
            txDate
        ]);

        // 4. "Tôi đã nhận tiền" / "Tôi đã đưa tiền" là giao dịch sổ nợ độc lập, KHÔNG tự động ghi đè làm sai lệch paid_amount của đơn hàng gốc

        // 5. Cập nhật current_debt và payable_debt trong bảng customers
        const netBal = await calculatePartnerBalance(client, custId);
        const curDebt = netBal > 0 ? netBal : 0;
        const payDebt = netBal < 0 ? Math.abs(netBal) : 0;

        await client.query(`
            UPDATE customers 
            SET current_debt = $1, payable_debt = $2
            WHERE id = $3
        `, [curDebt, payDebt, custId]);

        // Cập nhật lại balance_after trong debt_transactions
        await client.query("UPDATE debt_transactions SET balance_after = $1 WHERE id = $2", [netBal, insertTx.rows[0].id]);

        await client.query('COMMIT');

        res.json({
            success: true,
            code: txCode,
            message: `✅ Đã lưu giao dịch ${transaction_type === 'RECEIVE' ? 'nhận' : 'đưa'} ${new Intl.NumberFormat('vi-VN').format(amt)} đ thành công!`,
            net_balance: netBal
        });
    } catch(err) {
        await client.query('ROLLBACK');
        console.error('Lỗi POST /api/debt-book/transaction:', err);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// =========================================================================
// 5. PUT /api/debt-book/transaction/:id : SỬA LẠI GIAO DỊCH SAI SỐ TIỀN / NGÀY GIỜ / HÌNH THỨC
// =========================================================================
router.put('/transaction/:id', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { id } = req.params;
        const {
            amount,
            transaction_type, // 'RECEIVE' hoặc 'PAY'
            payment_method,
            source_fund,
            notes,
            transaction_date
        } = req.body;

        const txRes = await client.query("SELECT * FROM debt_transactions WHERE id = $1 FOR UPDATE", [id]);
        if (txRes.rows.length === 0) {
            throw new Error("Không tìm thấy giao dịch cần sửa!");
        }
        const oldTx = txRes.rows[0];
        if (String(oldTx.transaction_type || '').toUpperCase() === 'PRICE_ADJUST') {
            throw new Error("🔒 Nhật ký [Đã chỉnh giá đơn hoàn thành] là chứng từ đối soát kế toán, không thể chỉnh sửa thủ công tại Sổ Nợ!");
        }

        const newAmt = parseFloat(amount);
        if (!newAmt || newAmt <= 0) {
            throw new Error("Vui lòng nhập số tiền giao dịch hợp lệ (> 0 VNĐ)!");
        }

        const newType = transaction_type || oldTx.transaction_type;
        if (!['RECEIVE', 'PAY'].includes(newType)) {
            throw new Error("Loại giao dịch không hợp lệ ('RECEIVE' hoặc 'PAY')!");
        }

        const method = payment_method || oldTx.payment_method || 'Chuyển Khoản';
        const fund = source_fund || oldTx.source_fund || 'TK_CONG_TY';
        const newDate = (transaction_date && !isNaN(new Date(transaction_date).getTime())) 
            ? new Date(transaction_date) 
            : oldTx.created_at;

        // Xử lý cấn trừ đơn hàng nếu có thay đổi số tiền hoặc loại giao dịch
        const custId = oldTx.customer_id;
        const oldAmt = parseFloat(oldTx.amount || 0);
        const oldType = oldTx.transaction_type;

        if (custId) {
            // Trường hợp 1: RECEIVE -> PAY: Thu hồi toàn bộ tiền đã cấn trừ trên đơn
            if (oldType === 'RECEIVE' && newType === 'PAY') {
                let toRollback = oldAmt;
                const paidOrders = await client.query(`
                    SELECT id, order_code, total_amount, paid_amount 
                    FROM orders 
                    WHERE customer_id = $1 
                      AND ${customerDebt.deliveredOrderWhereSql()}
                      AND paid_amount > 0
                    ORDER BY created_at DESC FOR UPDATE
                `, [custId]);

                for (const ord of paidOrders.rows) {
                    if (toRollback <= 0) break;
                    const curPaid = parseFloat(ord.paid_amount || 0);
                    const rollback = Math.min(toRollback, curPaid);
                    await client.query("UPDATE orders SET paid_amount = $1 WHERE id = $2", [curPaid - rollback, ord.id]);
                    toRollback -= rollback;
                }
            }
            // Trường hợp 2: PAY -> RECEIVE: Cấn trừ số tiền mới vào đơn nợ cũ
            else if (oldType === 'PAY' && newType === 'RECEIVE') {
                let toApply = newAmt;
                const unpaidOrders = await client.query(`
                    SELECT id, order_code, total_amount, paid_amount 
                    FROM orders 
                    WHERE customer_id = $1 
                      AND ${customerDebt.deliveredOrderWhereSql()}
                      AND (total_amount - COALESCE(paid_amount, 0)) > 0
                    ORDER BY created_at ASC FOR UPDATE
                `, [custId]);

                for (const ord of unpaidOrders.rows) {
                    if (toApply <= 0) break;
                    const unpaid = Math.max(0, parseFloat(ord.total_amount) - parseFloat(ord.paid_amount || 0));
                    if (unpaid > 0) {
                        const apply = Math.min(toApply, unpaid);
                        const newPaid = parseFloat(ord.paid_amount || 0) + apply;
                        await client.query("UPDATE orders SET paid_amount = $1 WHERE id = $2", [newPaid, ord.id]);
                        toApply -= apply;
                    }
                }
            }
            // Trường hợp 3: Cùng là RECEIVE nhưng thay đổi số tiền
            else if (oldType === 'RECEIVE' && newType === 'RECEIVE') {
                if (newAmt < oldAmt) {
                    // Giảm tiền thu -> Thu hồi phần chênh lệch (oldAmt - newAmt)
                    let toRollback = oldAmt - newAmt;
                    const paidOrders = await client.query(`
                        SELECT id, order_code, total_amount, paid_amount 
                        FROM orders 
                        WHERE customer_id = $1 
                          AND ${customerDebt.deliveredOrderWhereSql()}
                          AND paid_amount > 0
                        ORDER BY created_at DESC FOR UPDATE
                    `, [custId]);

                    for (const ord of paidOrders.rows) {
                        if (toRollback <= 0) break;
                        const curPaid = parseFloat(ord.paid_amount || 0);
                        const rollback = Math.min(toRollback, curPaid);
                        await client.query("UPDATE orders SET paid_amount = $1 WHERE id = $2", [curPaid - rollback, ord.id]);
                        toRollback -= rollback;
                    }
                } else if (newAmt > oldAmt) {
                    // Tăng tiền thu -> Cấn trừ thêm phần chênh lệch (newAmt - oldAmt)
                    let toApply = newAmt - oldAmt;
                    const unpaidOrders = await client.query(`
                        SELECT id, order_code, total_amount, paid_amount 
                        FROM orders 
                        WHERE customer_id = $1 
                          AND ${customerDebt.deliveredOrderWhereSql()}
                          AND (total_amount - COALESCE(paid_amount, 0)) > 0
                        ORDER BY created_at ASC FOR UPDATE
                    `, [custId]);

                    for (const ord of unpaidOrders.rows) {
                        if (toApply <= 0) break;
                        const unpaid = Math.max(0, parseFloat(ord.total_amount) - parseFloat(ord.paid_amount || 0));
                        if (unpaid > 0) {
                            const apply = Math.min(toApply, unpaid);
                            const newPaid = parseFloat(ord.paid_amount || 0) + apply;
                            await client.query("UPDATE orders SET paid_amount = $1 WHERE id = $2", [newPaid, ord.id]);
                            toApply -= apply;
                        }
                    }
                }
            }
        }

        // 1. Cập nhật debt_transactions
        const nextAttach = req.body.attachment_url !== undefined ? String(req.body.attachment_url).trim() : (oldTx.attachment_url || '');
        await client.query(`
            UPDATE debt_transactions
            SET transaction_type = $1, amount = $2, payment_method = $3,
                source_fund = $4, notes = $5, attachment_url = $6, created_at = $7
            WHERE id = $8
        `, [newType, newAmt, method, fund, notes !== undefined ? notes : oldTx.notes, nextAttach, newDate, id]);

        // 2. Cập nhật cash_transactions nếu có code
        if (oldTx.code) {
            const cashType = newType === 'RECEIVE' ? 'THU' : 'CHI';
            const cashCategory = newType === 'RECEIVE' 
                ? 'Thu tiền cọc / công nợ khách hàng' 
                : 'Chi hoàn cọc / trả khách hàng';
            await client.query(`
                UPDATE cash_transactions
                SET type = $1, amount = $2, payment_method = $3,
                    source_fund = $4, notes = $5, attachment_url = $6, category = $7, created_at = $8
                WHERE code = $9
            `, [cashType, newAmt, method, fund, notes !== undefined ? notes : oldTx.notes, nextAttach, cashCategory, newDate, oldTx.code]);
        }

        // 3. Cập nhật lại số dư công nợ của khách hàng
        let netBal = 0;
        if (custId) {
            netBal = await calculatePartnerBalance(client, custId);
            const curDebt = netBal > 0 ? netBal : 0;
            const payDebt = netBal < 0 ? Math.abs(netBal) : 0;
            await client.query("UPDATE customers SET current_debt = $1, payable_debt = $2 WHERE id = $3", [curDebt, payDebt, custId]);
            await client.query("UPDATE debt_transactions SET balance_after = $1 WHERE id = $2", [netBal, id]);
        }

        await client.query('COMMIT');

        res.json({
            success: true,
            message: `✅ Đã cập nhật giao dịch thành công! Số tiền mới: ${new Intl.NumberFormat('vi-VN').format(newAmt)} đ`,
            net_balance: netBal
        });
    } catch(err) {
        await client.query('ROLLBACK');
        console.error('Lỗi PUT /api/debt-book/transaction/:id:', err);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// =========================================================================
// 6. POST /api/debt-book/reminder : ĐẶT LỊCH NHẮC NỢ CHO KHÁCH HÀNG
// =========================================================================
router.post('/reminder', async (req, res) => {
    try {
        const { customer_id, reminder_date, notes } = req.body;
        if (!customer_id || !reminder_date) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn khách hàng và ngày hẹn nhắc nợ!' });
        }

        const code = 'REM-' + Date.now().toString().slice(-6);
        await pool.query(`
            INSERT INTO debt_transactions 
            (code, customer_id, transaction_type, amount, reminder_date, notes, created_by, created_at)
            VALUES ($1, $2, 'REMINDER', 0, $3, $4, $5, NOW())
        `, [
            code, parseInt(customer_id, 10), new Date(reminder_date), 
            notes || 'Hẹn ngày thanh toán nợ', 
            req.user?.full_name || 'Kế Toán'
        ]);

        res.json({
            success: true,
            message: `✅ Đã đặt lịch nhắc nợ vào ngày ${new Date(reminder_date).toLocaleDateString('vi-VN')}!`
        });
    } catch(err) {
        console.error('Lỗi POST /api/debt-book/reminder:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 7. DELETE /api/debt-book/transaction/:id : XÓA GIAO DỊCH 2 LỚP (CHUYỂN VÀO THÙNG RÁC & HOÀN LẠI DƯ NỢ)
// =========================================================================
router.delete('/transaction/:id', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { id } = req.params;

        const txRes = await client.query("SELECT * FROM debt_transactions WHERE id = $1 FOR UPDATE", [id]);
        if (txRes.rows.length === 0) {
            throw new Error("Không tìm thấy giao dịch cần xóa!");
        }
        const tx = txRes.rows[0];
        if (String(tx.transaction_type || '').toUpperCase() === 'PRICE_ADJUST') {
            throw new Error("🔒 Nhật ký [Đã chỉnh giá đơn hoàn thành] là chứng từ đối soát kế toán, không thể xóa!");
        }
        const isReceipt = String(tx.transaction_type || '').toUpperCase() === 'RECEIVE';

        // 1. Chụp snapshot trong cash_transactions (nếu có đồng bộ mã) và xóa khỏi Sổ Quỹ hoạt động
        let cashRows = [];
        if (tx.code) {
            const cRes = await client.query("SELECT * FROM cash_transactions WHERE code = $1", [tx.code]);
            cashRows = cRes.rows || [];
            await client.query("DELETE FROM cash_transactions WHERE code = $1", [tx.code]);
        }

        // 2. Thu hồi cấn trừ đơn hàng nếu là RECEIVE
        const orderPaidRollbacks = [];
        if (isReceipt && tx.customer_id) {
            let toRollback = parseFloat(tx.amount || 0);
            const paidOrders = await client.query(`
                SELECT id, order_code, total_amount, paid_amount 
                FROM orders 
                WHERE customer_id = $1 
                  AND status IN ('SHIPPED', 'COMPLETED')
                  AND paid_amount > 0
                ORDER BY created_at DESC FOR UPDATE
            `, [tx.customer_id]);

            for (const ord of paidOrders.rows) {
                if (toRollback <= 0) break;
                const curPaid = parseFloat(ord.paid_amount || 0);
                const rollback = Math.min(toRollback, curPaid);
                await client.query("UPDATE orders SET paid_amount = $1 WHERE id = $2", [curPaid - rollback, ord.id]);
                orderPaidRollbacks.push({ order_id: ord.id, rollback_amount: rollback });
                toRollback -= rollback;
            }
        }

        // Chuyển vào Thùng Rác (Lớp 1)
        await trashBin.moveToTrash(client, {
            entity_type: isReceipt ? 'CASH_IN' : 'CASH_OUT',
            entity_label: isReceipt ? 'Phiếu thu (Sổ nợ)' : 'Phiếu chi (Sổ nợ)',
            original_id: tx.id,
            item_code: tx.code || ('GD-' + tx.id),
            item_title: `${isReceipt ? 'Phiếu thu' : 'Phiếu chi'} Sổ Nợ ${tx.code || ('#' + tx.id)} - ${tx.customer_name || 'Đối tác'}`,
            item_subtitle: `Loại: ${tx.transaction_type} • PTTT: ${tx.payment_method || '---'} • Ghi chú: ${tx.notes || ''}`,
            amount: parseFloat(tx.amount || 0),
            source_module: 'debt-book',
            req,
            payload: {
                debt_transaction: tx,
                cash_transactions: cashRows,
                order_paid_rollbacks: orderPaidRollbacks,
                customer_id: tx.customer_id || null
            }
        });

        // 3. Xóa giao dịch trong debt_transactions (đã lưu trong Thùng Rác)
        await client.query("DELETE FROM debt_transactions WHERE id = $1", [id]);

        // 4. Tính toán lại số dư của khách
        if (tx.customer_id) {
            const netBal = await calculatePartnerBalance(client, tx.customer_id);
            const curDebt = netBal > 0 ? netBal : 0;
            const payDebt = netBal < 0 ? Math.abs(netBal) : 0;
            await client.query("UPDATE customers SET current_debt = $1, payable_debt = $2 WHERE id = $3", [curDebt, payDebt, tx.customer_id]);
        }

        await client.query('COMMIT');
        res.json({
            success: true,
            trashed: true,
            message: "🗑️ Đã chuyển phiếu giao dịch vào Thùng Rác (Lớp 1) và hoàn lại số dư nợ! Khi nào rảnh Giám đốc sẽ duyệt xóa vĩnh viễn hoặc khôi phục lại."
        });
    } catch(err) {
        await client.query('ROLLBACK');
        console.error('Lỗi DELETE /api/debt-book/transaction/:id:', err);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

module.exports = router;
