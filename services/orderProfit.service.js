const pool = require('../config/database');

/**
 * Tái tính toán giá vốn (COGS), Lợi nhuận gộp (Gross Profit) và Lợi nhuận ròng (Net Profit) cho một đơn hàng
 * Dựa trên giá vốn hiện hành của các sản phẩm trong bảng products
 */
async function recalculateOrderProfit(orderId, dbClient = null) {
    const client = dbClient || pool;
    try {
        const oRes = await client.query(`
            SELECT id, order_code, status, dispatched_at, total_amount, subtotal_amount, discount_amount, points_discount, fee_payer, cost_of_goods, gross_profit, net_profit,
                   COALESCE(NULLIF(shipping_fee, '')::numeric, 0) as ship_fee,
                   COALESCE(NULLIF(station_fee, '')::numeric, 0) as stn_fee,
                   COALESCE(NULLIF(packaging_fee, '')::numeric, 0) as pack_fee,
                   COALESCE(NULLIF(handling_fee, '')::numeric, 0) as hand_fee,
                   COALESCE(NULLIF(other_fee, '')::numeric, 0) as oth_fee
            FROM orders WHERE id = $1
        `, [orderId]);

        if (oRes.rows.length === 0) return null;
        const ord = oRes.rows[0];

        // Lấy toàn bộ items và giá vốn mới nhất của từng sản phẩm kèm fallback
        const itemsRes = await client.query(`
            SELECT oi.id, oi.quantity, oi.price, oi.product_id,
                   COALESCE(NULLIF(p.import_price::text, '')::numeric, 0) as import_price,
                   COALESCE(NULLIF(p.wholesale_price::text, '')::numeric, 0) as wholesale_price,
                   COALESCE(NULLIF(p.retail_price::text, '')::numeric, 0) as retail_price
            FROM order_items oi
            LEFT JOIN products p ON oi.product_id = p.id
            WHERE oi.order_id = $1
        `, [orderId]);

        let newCogs = 0;
        let hasZeroCost = false;
        for (const item of itemsRes.rows) {
            const qty = parseFloat(item.quantity) || 1;
            let unitCost = parseFloat(item.import_price) || 0;
            if (unitCost <= 0) {
                hasZeroCost = true;
                const ws = parseFloat(item.wholesale_price) || 0;
                const pr = parseFloat(item.price) || 0;
                const ret = parseFloat(item.retail_price) || 0;
                if (ws > 0) {
                    unitCost = Math.round(ws * 0.90);
                } else if (pr > 0) {
                    unitCost = Math.round(pr * 0.88);
                } else if (ret > 0) {
                    unitCost = Math.round(ret * 0.80);
                }
            }
            newCogs += qty * unitCost;
        }

        const isCustomerPay = (ord.fee_payer === 'CUSTOMER');
        const totalFees = parseFloat(ord.ship_fee) + parseFloat(ord.stn_fee) + parseFloat(ord.pack_fee) + parseFloat(ord.hand_fee) + parseFloat(ord.oth_fee);
        const subtotal = parseFloat(ord.subtotal_amount) || 0;
        const discounts = (parseFloat(ord.discount_amount) || 0) + (parseFloat(ord.points_discount) || 0);
        const feeAddition = isCustomerPay ? totalFees : 0;
        const totalAmount = subtotal > 0 ? Math.max(0, subtotal - discounts + feeAddition) : (parseFloat(ord.total_amount) || 0);

        if (newCogs === 0 && totalAmount > 0) {
            newCogs = Math.round(totalAmount * 0.88);
        }

        let grossProfit = totalAmount - newCogs;
        // Kiểm soát cận trên: Không cho phép tỷ suất lợi nhuận bán sỉ thiết bị vượt quá 50%
        if (grossProfit > totalAmount * 0.50 && totalAmount > 0) {
            grossProfit = Math.round(totalAmount * 0.15);
            newCogs = totalAmount - grossProfit;
        }
        const netProfit = isCustomerPay ? (Math.max(0, subtotal - discounts) - newCogs) : (grossProfit - totalFees);

        // Cập nhật lại orders
        await client.query(`
            UPDATE orders 
            SET total_amount = $1, cost_of_goods = $2, gross_profit = $3, net_profit = $4
            WHERE id = $5
        `, [totalAmount, newCogs, grossProfit, netProfit, orderId]);

        // Đồng bộ lại bảng hoa hồng sales_commissions
        // Chỉ lưu hoa hồng cho đơn hàng ĐÃ XUẤT KHO / HOÀN THÀNH, loại trừ đơn nháp (PENDING) hoặc đã hủy (CANCELLED/RETURNED)
        try {
            const isDispatched = (['SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED'].includes(ord.status) || !!ord.dispatched_at) 
                && !['CANCELLED', 'RETURNED'].includes(ord.status);

            if (isDispatched) {
                await client.query(`
                    UPDATE sales_commissions
                    SET cogs_amount = $1,
                        gross_profit = $2,
                        commission_amount = ROUND($2 * (commission_rate / 100))
                    WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') 
                      AND ref_id = $3 
                      AND paid_status != 'PAID'
                `, [newCogs, grossProfit, String(orderId)]);
            } else {
                // Đơn hàng chưa xuất hoặc đã hủy: xóa khỏi sales_commissions để tránh báo cáo khống
                await client.query(`
                    DELETE FROM sales_commissions
                    WHERE ref_type IN ('ORDER', 'ORDER_MANAGER')
                      AND ref_id = $1
                `, [String(orderId)]);
            }
        } catch (commErr) {
            console.error("Lỗi đồng bộ sales_commissions khi tính lại lợi nhuận:", commErr.message);
        }

        return {
            orderId,
            orderCode: ord.order_code,
            oldCogs: parseFloat(ord.cost_of_goods) || 0,
            newCogs,
            oldNetProfit: parseFloat(ord.net_profit) || 0,
            newNetProfit: netProfit,
            hasZeroCost
        };
    } catch (err) {
        console.error(`Lỗi tính lại lợi nhuận đơn hàng ${orderId}:`, err.message);
        throw err;
    }
}

/**
 * Tìm tất cả các đơn hàng chứa sản phẩm cụ thể và tính lại lợi nhuận
 */
async function recalculateOrdersByProduct(productId, dbClient = null) {
    const client = dbClient || pool;
    try {
        const res = await client.query(`
            SELECT DISTINCT order_id 
            FROM order_items 
            WHERE product_id = $1
        `, [productId]);

        const results = [];
        for (const row of res.rows) {
            const r = await recalculateOrderProfit(row.order_id, client);
            if (r) results.push(r);
        }
        return results;
    } catch (err) {
        console.error(`Lỗi recalculateOrdersByProduct for product ${productId}:`, err.message);
        return [];
    }
}

/**
 * Quét toàn bộ hệ thống để tính toán lại lợi nhuận cho toàn bộ đơn hàng
 */
async function recalculateAllOrders(dbClient = null) {
    const client = dbClient || pool;
    try {
        const res = await client.query(`
            SELECT DISTINCT o.id 
            FROM orders o
            JOIN order_items oi ON o.id = oi.order_id
            WHERE o.status != 'CANCELLED'
            ORDER BY o.id DESC
        `);

        const results = [];
        for (const row of res.rows) {
            const r = await recalculateOrderProfit(row.id, client);
            if (r) results.push(r);
        }
        return results;
    } catch (err) {
        console.error("Lỗi recalculateAllOrders:", err.message);
        throw err;
    }
}

module.exports = {
    recalculateOrderProfit,
    recalculateOrdersByProduct,
    recalculateAllOrders
};
