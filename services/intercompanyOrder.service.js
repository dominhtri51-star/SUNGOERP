/**
 * SUNGO ERP – Dịch vụ Đồng Bộ Đơn Hàng Nội Bộ (Intercompany Auto-PO & HQ Order)
 *
 * Khi Công ty con / Chi nhánh (GIALAI, BMT, 5S, ...) chốt đơn sang trạng thái Lệnh Xuất (`SHIPPING_CMD`):
 *  1. Tự động tạo 1 Đơn Mua Hàng (PO) trong bảng `purchases` của chi nhánh với Nhà cung cấp là Hội sở (`NCC-HQ-SUNGO`).
 *  2. Tự động tạo 1 Đơn Bán Hàng trong bảng `orders` + `order_items` của Hội sở (`pool.hq`) với trạng thái `PROCESSING` (Đang xử lý),
 *     Khách hàng là Công ty con đó, để nhân viên Hội sở tiếp nhận xử lý tiếp theo.
 *  3. Gửi thông báo thời gian thực cho bộ phận Sale Admin / Kho / Kế toán / Admin Hội sở.
 *  4. Đảm bảo Idempotent 100% theo `po_code = PO-HQ-<order_code>` và `order_code = IC-<subCode>-<order_code>` (không bao giờ tạo trùng).
 */

const pool = require('../config/database');
const notificationService = require('./notification.service');

const HQ_SUPPLIER_CODE = 'NCC-HQ-SUNGO';
const HQ_SUPPLIER_NAME = 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO (Hội sở)';
const HQ_SUPPLIER_TAX = '0315614349';

async function ensureHqSupplierInSubDb(subPool) {
    const existing = await subPool.query(
        `SELECT id, supplier_code, name FROM suppliers
         WHERE UPPER(COALESCE(supplier_code, '')) = $1
            OR COALESCE(tax_code, '') = $2
            OR LOWER(COALESCE(name, '')) LIKE '%điện mặt trời sungo%'
         ORDER BY id ASC LIMIT 1`,
        [HQ_SUPPLIER_CODE, HQ_SUPPLIER_TAX]
    );
    if (existing.rows.length > 0) return existing.rows[0];

    const ins = await subPool.query(
        `INSERT INTO suppliers (supplier_code, name, tax_code, phone, address, note, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
         RETURNING id, supplier_code, name`,
        [
            HQ_SUPPLIER_CODE,
            HQ_SUPPLIER_NAME,
            HQ_SUPPLIER_TAX,
            '0389537893',
            '419/13 Song Hành Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM',
            'Nhà cung cấp nội bộ (Hội sở SUNGO) — tự động tạo khi phát sinh Lệnh Xuất chi nhánh'
        ]
    );
    return ins.rows[0];
}

async function ensureSubCustomerInHqDb(subCompany) {
    const subCode = String(subCompany.code || '').toUpperCase().trim();
    const subName = String(subCompany.name || subCompany.short_name || subCode).trim();
    const subTax = String(subCompany.tax_code || '').trim();
    const subPhone = String(subCompany.phone || '').trim();
    const custCode = `KH-CN-${subCode}`;

    const existing = await pool.hq.query(
        `SELECT id, full_name, name, phone FROM customers
         WHERE UPPER(COALESCE(customer_code, '')) = $1
            OR ($2 <> '' AND COALESCE(tax_code, vat_taxcode, '') = $2)
            OR LOWER(COALESCE(full_name, name, '')) = LOWER($3)
         ORDER BY id ASC LIMIT 1`,
        [custCode, subTax, subName]
    );
    if (existing.rows.length > 0) return existing.rows[0];

    // Kiểm tra cột tồn tại trong bảng customers HQ để INSERT an toàn
    const colsRes = await pool.hq.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'customers'`
    );
    const colSet = new Set(colsRes.rows.map(r => r.column_name));

    const insertCols = [];
    const insertVals = [];
    const add = (col, val) => {
        if (colSet.has(col)) {
            insertCols.push(col);
            insertVals.push(val);
        }
    };
    add('customer_code', custCode);
    add('full_name', subName);
    add('name', subName);
    add('phone', subPhone);
    add('address', subCompany.address || '');
    add('tax_code', subTax);
    add('vat_taxcode', subTax);
    add('vat_company', subName);
    add('customer_type', 'CHI_NHANH');
    add('notes', `Khách hàng nội bộ — Chi nhánh ${subName} (${subCode})`);

    const ph = insertCols.map((_, i) => `$${i + 1}`).join(', ');
    const ins = await pool.hq.query(
        `INSERT INTO customers (${insertCols.join(', ')}) VALUES (${ph}) RETURNING id, full_name, name, phone`,
        insertVals
    );
    return ins.rows[0];
}

async function syncSubsidiaryOrderToHq({ subPool, subCompany, orderId, actorUser, allowAnyStatus = false, sourceLabel = '' }) {
    if (!subCompany || subCompany.is_hq || !subCompany.code || String(subCompany.code).toUpperCase() === 'HQ') {
        return { skipped: true, reason: 'NOT_SUBSIDIARY' };
    }
    if (!subPool || typeof subPool.query !== 'function' || !orderId) {
        return { skipped: true, reason: 'INVALID_ARGS' };
    }

    const subCode = String(subCompany.code).toUpperCase().trim();
    const subName = String(subCompany.name || subCompany.short_name || subCode).trim();

    // 1. Đọc đơn hàng & chi tiết vật tư từ DB chi nhánh
    const ordRes = await subPool.query(`SELECT * FROM orders WHERE id = $1 LIMIT 1`, [orderId]);
    if (!ordRes.rows.length) return { skipped: true, reason: 'ORDER_NOT_FOUND' };
    const order = ordRes.rows[0];

    if (!allowAnyStatus && String(order.status || '').toUpperCase() !== 'SHIPPING_CMD') {
        return { skipped: true, reason: 'STATUS_NOT_SHIPPING_CMD' };
    }

    const itemsRes = await subPool.query(`SELECT * FROM order_items WHERE order_id = $1 ORDER BY id ASC`, [orderId]);
    // Chỉ đặt mua vật tư thiết bị thực tế từ Hội sở (bỏ qua dòng nhân công thi công LABOR-EPC)
    const rawItems = (itemsRes.rows || []).filter(i => String(i.sku || '').toUpperCase() !== 'LABOR-EPC');
    if (rawItems.length === 0) {
        return { skipped: true, reason: 'NO_ITEMS' };
    }

    const poCode = `PO-HQ-${order.order_code}`;
    const hqOrderCode = `IC-${subCode}-${order.order_code}`;

    // 2. Tra giá vốn & giá chuyển giao nội bộ từ bảng products trên HQ
    const pids = [...new Set(rawItems.map(i => parseInt(i.product_id, 10)).filter(Boolean))];
    const skus = [...new Set(rawItems.map(i => String(i.sku || '').trim().toUpperCase()).filter(Boolean))];
    const prodById = new Map();
    const prodBySku = new Map();
    if (pids.length > 0 || skus.length > 0) {
        const pRes = await pool.hq.query(
            `SELECT id, sku, product_name,
                    COALESCE(NULLIF(import_price::text, '')::numeric, 0) AS import_price,
                    COALESCE(NULLIF(wholesale_price::text, '')::numeric, 0) AS wholesale_price,
                    COALESCE(NULLIF(price_2::text, '')::numeric, 0) AS price_2,
                    COALESCE(NULLIF(price_3::text, '')::numeric, 0) AS price_3,
                    COALESCE(NULLIF(price_4::text, '')::numeric, 0) AS price_4,
                    COALESCE(NULLIF(price_5::text, '')::numeric, 0) AS price_5,
                    COALESCE(NULLIF(price_6::text, '')::numeric, 0) AS price_6
             FROM products
             WHERE ($1::int[] IS NOT NULL AND id = ANY($1::int[]))
                OR ($2::text[] IS NOT NULL AND UPPER(sku) = ANY($2::text[]))`,
            [pids.length ? pids : null, skus.length ? skus : null]
        );
        for (const p of pRes.rows) {
            prodById.set(p.id, p);
            if (p.sku) prodBySku.set(String(p.sku).trim().toUpperCase(), p);
        }
    }

    const rawCostTier = Number(subCompany && subCompany.cost_price_tier);
    const branchTier = (rawCostTier >= 2 && rawCostTier <= 6) ? rawCostTier : 6;
    let totalIntercompany = 0;
    let totalHqCogs = 0;
    const preparedItems = rawItems.map(it => {
        const qty = parseFloat(it.quantity) || 0;
        const pId = it.product_id ? parseInt(it.product_id, 10) : null;
        const skuUp = String(it.sku || '').trim().toUpperCase();
        const prod = (pId && prodById.get(pId)) || (skuUp && prodBySku.get(skuUp)) || null;
        const hqCost = Math.max(0, Math.round(parseFloat(prod?.import_price || it.cost_price || 0)));
        const tierTransferPrice = prod ? parseFloat(prod[`price_${branchTier}`] || 0) : 0;
        const transferPrice = Math.max(
            0,
            Math.round(
                tierTransferPrice ||
                parseFloat(prod?.wholesale_price || 0) ||
                parseFloat(prod?.price_3 || 0) ||
                hqCost ||
                parseFloat(it.price || 0)
            )
        );
        const lineTotal = Math.round(qty * transferPrice);
        totalIntercompany += lineTotal;
        totalHqCogs += Math.round(qty * hqCost);
        return {
            product_id: prod ? prod.id : pId,
            sku: it.sku || (prod ? prod.sku : ''),
            product_name: it.product_name || (prod ? prod.product_name : 'Vật tư'),
            name: it.product_name || (prod ? prod.product_name : 'Vật tư'),
            quantity: qty,
            qty: qty,
            price: transferPrice,
            unit_price: transferPrice,
            total: lineTotal,
            cost_price: hqCost
        };
    });

    totalIntercompany = Math.round(totalIntercompany);
    totalHqCogs = Math.round(totalHqCogs);

    let createdPo = null;
    let createdHqOrder = null;

    // 3. Tạo PO mua hàng từ Hội sở trong DB chi nhánh (Idempotent theo po_code)
    const existPo = await subPool.query(`SELECT id, po_code FROM purchases WHERE po_code = $1 LIMIT 1`, [poCode]);
    if (existPo.rows.length === 0) {
        const hqSup = await ensureHqSupplierInSubDb(subPool);
        const originText = sourceLabel || `Lệnh Xuất đơn hàng ${order.order_code}`;
        const poNote = `Tự động sinh từ ${originText} (Đơn: ${order.order_code} • KH: ${order.customer_name || '---'} • Đơn nội bộ HQ: ${hqOrderCode})`;
        const poIns = await subPool.query(
            `INSERT INTO purchases (
                po_code, supplier_id, supplier_name, note, status, items, docs,
                total_amount, items_amount, shipping_fee, other_fee, fee_notes, total_cost,
                created_at, updated_at
             ) VALUES (
                $1, $2, $3, $4, 'Chờ Giao Hàng', $5::jsonb, '{}'::jsonb,
                $6, $6, 0, 0, '', $6, NOW(), NOW()
             ) RETURNING id, po_code`,
            [poCode, hqSup.id, hqSup.name || HQ_SUPPLIER_NAME, poNote, JSON.stringify(preparedItems), totalIntercompany]
        );
        createdPo = poIns.rows[0];
    }

    // 4. Tạo Đơn Hàng nội bộ trạng thái PROCESSING (Đang xử lý) tại DB Hội sở (Idempotent theo order_code)
    const existHq = await pool.hq.query(`SELECT id, order_code FROM orders WHERE order_code = $1 LIMIT 1`, [hqOrderCode]);
    if (existHq.rows.length === 0) {
        const subCust = await ensureSubCustomerInHqDb(subCompany);
        const hqClient = await pool.hq.connect();
        try {
            await hqClient.query('BEGIN');
            const hqGrossProfit = Math.round(totalIntercompany - totalHqCogs);
            const hqNotes = `Đơn nội bộ tự động từ chi nhánh ${subName} (${subCode}) | Đơn CN: ${order.order_code} | PO CN: ${poCode} | KH cuối: ${order.customer_name || '---'}${order.customer_phone ? ' (' + order.customer_phone + ')' : ''}`;
            const ordIns = await hqClient.query(
                `INSERT INTO orders (
                    order_code, customer_id, customer_name, customer_phone,
                    subtotal_amount, total_amount, cost_of_goods, gross_profit, net_profit,
                    status, created_at, notes
                 ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, 'PROCESSING', NOW(), $10
                 ) RETURNING id, order_code`,
                [
                    hqOrderCode,
                    subCust.id,
                    `${subName} (${subCode})`,
                    subCompany.phone || subCust.phone || '',
                    totalIntercompany,
                    totalIntercompany,
                    totalHqCogs,
                    hqGrossProfit,
                    hqGrossProfit,
                    hqNotes
                ]
            );
            const newHqOrderId = ordIns.rows[0].id;
            for (const it of preparedItems) {
                await hqClient.query(
                    `INSERT INTO order_items (order_id, product_id, sku, product_name, quantity, price, total, cost_price)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                    [newHqOrderId, it.product_id, it.sku, it.product_name, it.quantity, it.price, it.total, it.cost_price]
                );
            }
            await hqClient.query('COMMIT');
            createdHqOrder = ordIns.rows[0];
        } catch (hqErr) {
            await hqClient.query('ROLLBACK').catch(() => {});
            throw hqErr;
        } finally {
            hqClient.release();
        }

        // 5. Gửi chuông thông báo cho nhân sự Hội sở biết có đơn chi nhánh mới cần xử lý
        try {
            const fmtAmt = new Intl.NumberFormat('vi-VN').format(totalIntercompany);
            await notificationService.createNotification({
                type: 'ORDER',
                title: `🏢 Đơn nội bộ mới từ ${subName}: ${hqOrderCode}`,
                body: `Lệnh xuất ${order.order_code} • PO: ${poCode} • ${preparedItems.length} mặt hàng • ${fmtAmt} đ (Đang xử lý)`,
                link: '#sale-orders',
                sender_id: actorUser ? actorUser.id : null,
                sender_name: actorUser ? (actorUser.full_name || actorUser.username) : subName,
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'KE_TOAN'],
                data: {
                    hq_order_id: createdHqOrder.id,
                    hq_order_code: hqOrderCode,
                    sub_company_code: subCode,
                    sub_order_code: order.order_code,
                    sub_po_code: poCode
                }
            });
        } catch (nErr) {
            console.warn('[IntercompanyOrder] Notification warning:', nErr.message);
        }
    }

    return {
        skipped: false,
        po_code: createdPo ? createdPo.po_code : poCode,
        hq_order_code: createdHqOrder ? createdHqOrder.order_code : hqOrderCode,
        created_po: Boolean(createdPo),
        created_hq_order: Boolean(createdHqOrder)
    };
}

module.exports = {
    syncSubsidiaryOrderToHq,
    HQ_SUPPLIER_CODE,
    HQ_SUPPLIER_NAME
};
