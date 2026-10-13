const pool = require('../config/database');

/**
 * Dịch vụ Quản lý Giá Vốn Nhập Kho FIFO (First In, First Out)
 * & Phân Bổ Chi Phí Mua Hàng Phát Sinh (Phí Ship, Bốc Xếp, Chi Khác)
 */

function parseSafeMoney(val) {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'number') return isNaN(val) ? 0 : Math.round(val);
    const str = String(val).trim().replace(/[đĐ\s]/g, '');
    const clean = str.replace(/[^0-9-]/g, '');
    return clean ? parseInt(clean, 10) || 0 : 0;
}

/**
 * 1. Phân bổ chi phí phát sinh (phí ship, chi khác) vào từng sản phẩm trong đơn mua hàng
 * Nguyên tắc kế toán: Phân bổ theo tỷ trọng giá trị hàng hóa (hoặc số lượng nếu giá trị = 0)
 * 
 * @param {Array} items - Danh sách vật tư [{ product_id, name, unit, qty, price }]
 * @param {number} shippingFee - Phí ship/vận chuyển
 * @param {number} otherFee - Chi phí phát sinh khác
 * @param {string} feeNotes - Ghi chú chi phí
 */
function allotFeesToItems(items, shippingFee = 0, otherFee = 0, feeNotes = '') {
    if (!Array.isArray(items)) items = [];
    const ship = Math.max(0, parseSafeMoney(shippingFee));
    const other = Math.max(0, parseSafeMoney(otherFee));
    const totalExtraFee = ship + other;

    let itemsAmount = 0;
    let totalQty = 0;

    items.forEach(it => {
        const q = Math.max(0, parseFloat(it.qty) || 0);
        const p = Math.max(0, parseFloat(it.price) || 0);
        itemsAmount += (q * p);
        totalQty += q;
    });

    const allottedItems = items.map(it => {
        const q = Math.max(0, parseFloat(it.qty) || 0);
        const p = Math.max(0, parseFloat(it.price) || 0);
        const itemSubtotal = q * p;

        let allottedFee = 0;
        if (totalExtraFee > 0) {
            if (itemsAmount > 0) {
                allottedFee = Math.round(totalExtraFee * (itemSubtotal / itemsAmount));
            } else if (totalQty > 0) {
                allottedFee = Math.round(totalExtraFee * (q / totalQty));
            }
        }

        const unitFee = q > 0 ? (allottedFee / q) : 0;
        const unitCost = Math.round((p + unitFee) * 100) / 100;
        const totalCost = Math.round(unitCost * q);

        return {
            ...it,
            qty: q,
            price: p,
            subtotal: itemSubtotal,
            allotted_fee: allottedFee,
            unit_fee: unitFee,
            unit_cost: unitCost,
            total_cost: totalCost
        };
    });

    const totalCostAll = itemsAmount + totalExtraFee;

    return {
        items: allottedItems,
        items_amount: itemsAmount,
        shipping_fee: ship,
        other_fee: other,
        fee_notes: (feeNotes || '').trim(),
        total_cost: totalCostAll
    };
}

/**
 * 2. Ghi nhận các Lô Hàng FIFO (Inventory Batches) khi Đơn Mua Hàng hoàn tất nhập kho
 * 
 * @param {object} clientOrPool - PostgreSQL client hoặc pool
 * @param {object} po - Dữ liệu đơn mua hàng (purchases)
 */
async function recordPurchaseBatches(clientOrPool, po) {
    if (!po || !po.id || !Array.isArray(po.items)) return;
    const db = clientOrPool || pool;

    const poId = parseInt(po.id, 10);
    const poCode = po.po_code || `PO-${poId}`;
    const supplierId = po.supplier_id ? parseInt(po.supplier_id, 10) : null;
    const receiveDate = po.receive_date ? new Date(po.receive_date) : new Date();

    // 1. Xóa các lô cũ của PO này (nếu có cập nhật lại để tránh trùng lặp)
    await db.query("DELETE FROM inventory_batches WHERE po_id = $1", [poId]);

    // 2. Phân bổ chi phí phát sinh nếu chưa có sẵn trong po.items
    const alloted = allotFeesToItems(po.items, po.shipping_fee, po.other_fee, po.fee_notes);

    // 3. Tạo lô hàng FIFO mới cho từng sản phẩm
    for (const it of alloted.items) {
        const prodId = parseInt(it.product_id, 10);
        if (!prodId || isNaN(prodId)) continue;

        const initialQty = parseFloat(it.actual_qty !== undefined ? it.actual_qty : it.qty) || 0;
        if (initialQty <= 0) continue;

        const purchasePrice = parseFloat(it.price) || 0;
        const allottedFee = parseFloat(it.unit_fee || 0);
        const unitCost = parseFloat(it.unit_cost || (purchasePrice + allottedFee));

        await db.query(`
            INSERT INTO inventory_batches (
                product_id, po_id, po_code, supplier_id, initial_qty, remaining_qty,
                purchase_price, allotted_fee, unit_cost, receive_date, created_at
            ) VALUES (
                $1, $2, $3, $4, $5, $5, $6, $7, $8, $9, NOW()
            )
        `, [prodId, poId, poCode, supplierId, initialQty, purchasePrice, allottedFee, unitCost, receiveDate]);

        // 4. Tính toán và cập nhật lại Giá Vốn FIFO trong danh mục sản phẩm
        await recalculateProductFifoCost(db, prodId);
    }
}

/**
 * 3. Trừ tồn kho các Lô Hàng theo đúng thứ tự FIFO (Nhập trước Xuất trước) khi Bán Hàng
 * 
 * @param {object} clientOrPool - PostgreSQL client hoặc pool
 * @param {number} productId - ID sản phẩm
 * @param {number} quantitySold - Số lượng bán cần trừ
 */
async function consumeInventoryFifo(clientOrPool, productId, quantitySold) {
    const db = clientOrPool || pool;
    const prodId = parseInt(productId, 10);
    let qtyToDeduct = Math.max(0, parseFloat(quantitySold) || 0);
    if (!prodId || qtyToDeduct <= 0) return;

    // Lấy danh sách các lô hàng còn tồn theo thứ tự nhập trước xuất trước (FIFO)
    const batchesRes = await db.query(`
        SELECT id, remaining_qty, unit_cost, receive_date 
        FROM inventory_batches 
        WHERE product_id = $1 AND remaining_qty > 0 
        ORDER BY receive_date ASC, id ASC
        FOR UPDATE
    `, [prodId]);

    for (const batch of batchesRes.rows) {
        if (qtyToDeduct <= 0) break;
        const currentBatchQty = parseFloat(batch.remaining_qty) || 0;

        if (currentBatchQty <= qtyToDeduct) {
            // Tiêu thụ hết sạch lô này
            await db.query("UPDATE inventory_batches SET remaining_qty = 0 WHERE id = $1", [batch.id]);
            qtyToDeduct -= currentBatchQty;
        } else {
            // Trừ một phần của lô này, lô này vẫn còn hàng tồn
            const newRemaining = currentBatchQty - qtyToDeduct;
            await db.query("UPDATE inventory_batches SET remaining_qty = $1 WHERE id = $2", [newRemaining, batch.id]);
            qtyToDeduct = 0;
            break;
        }
    }

    // Ghi chú: Việc xuất kho bán hàng chỉ làm thay đổi số lượng tồn kho của các lô hàng.
    // Tuyệt đối KHÔNG gọi hàm ghi đè lên giá vốn sản phẩm (products.import_price) trong danh mục!
}

/**
 * 4. Hoàn lại tồn kho vào Lô Hàng khi Hủy Đơn / Đổi Trả Hàng (Return)
 * 
 * @param {object} clientOrPool - PostgreSQL client hoặc pool
 * @param {number} productId - ID sản phẩm
 * @param {number} quantityReturned - Số lượng hoàn trả
 */
async function restoreInventoryFifo(clientOrPool, productId, quantityReturned) {
    const db = clientOrPool || pool;
    const prodId = parseInt(productId, 10);
    let qtyToRestore = Math.max(0, parseFloat(quantityReturned) || 0);
    if (!prodId || qtyToRestore <= 0) return;

    // 1. Hoàn lại vào các lô đã bị xuất trước đó (remaining_qty < initial_qty) theo thứ tự LIFO (lô xuất sau cùng được bù trước)
    const batchesRes = await db.query(`
        SELECT id, initial_qty, remaining_qty 
        FROM inventory_batches 
        WHERE product_id = $1 AND remaining_qty < initial_qty 
        ORDER BY receive_date DESC, id DESC
        FOR UPDATE
    `, [prodId]);

    for (const batch of batchesRes.rows) {
        if (qtyToRestore <= 0) break;
        const initQ = parseFloat(batch.initial_qty) || 0;
        const remQ = parseFloat(batch.remaining_qty) || 0;
        const deficit = Math.max(0, initQ - remQ);
        if (deficit > 0) {
            const addBack = Math.min(qtyToRestore, deficit);
            await db.query("UPDATE inventory_batches SET remaining_qty = remaining_qty + $1 WHERE id = $2", [addBack, batch.id]);
            qtyToRestore -= addBack;
        }
    }

    // 2. Nếu vẫn còn số lượng hoàn lại (ví dụ trả vượt quá lượng đã xuất của các lô có sẵn)
    if (qtyToRestore > 0) {
        const latestBatchRes = await db.query(`
            SELECT id FROM inventory_batches WHERE product_id = $1 ORDER BY receive_date DESC, id DESC LIMIT 1
        `, [prodId]);
        if (latestBatchRes.rows.length > 0) {
            await db.query("UPDATE inventory_batches SET remaining_qty = remaining_qty + $1 WHERE id = $2", [qtyToRestore, latestBatchRes.rows[0].id]);
        } else {
            // Nếu chưa có bất kỳ lô nào, tạo lô hoàn trả dựa trên giá vốn hiện hành của sản phẩm
            const prodRes = await db.query("SELECT import_price FROM products WHERE id = $1", [prodId]);
            const cost = parseFloat(prodRes.rows[0]?.import_price) || 0;
            await db.query(`
                INSERT INTO inventory_batches (
                    product_id, po_id, po_code, supplier_id, initial_qty, remaining_qty,
                    purchase_price, allotted_fee, unit_cost, receive_date, created_at
                ) VALUES ($1, NULL, 'HOAN-TRA-BAN-HANG', NULL, $2, $2, $3, 0, $3, NOW(), NOW())
            `, [prodId, qtyToRestore, cost]);
        }
    }

    // Ghi chú: Hoàn trả đơn hàng chỉ hoàn tồn kho các lô hàng.
    // Tuyệt đối KHÔNG làm thay đổi giá vốn sản phẩm (products.import_price) trong danh mục!
}

/**
 * 5. Tự động tính lại Giá Vốn FIFO trong danh mục sản phẩm (products.import_price)
 * Nguyên tắc FIFO: Giá vốn hiển thị và áp dụng xuất kho là Giá vốn của Lô Hàng Cũ Nhất CÒN TỒN (remaining_qty > 0).
 * CHÚ Ý BẢO VỆ DỮ LIỆU: Chỉ cập nhật bổ sung vào bảng products nếu sản phẩm CHƯA CÓ GIÁ VỐN (import_price IS NULL hoặc = 0).
 * Tuyệt đối KHÔNG ghi đè lên giá vốn danh mục do Kế toán/Admin đã thiết lập trong #admin-products!
 * 
 * @param {object} clientOrPool - PostgreSQL client hoặc pool
 * @param {number} productId - ID sản phẩm
 */
async function recalculateProductFifoCost(clientOrPool, productId) {
    const db = clientOrPool || pool;
    const prodId = parseInt(productId, 10);
    if (!prodId) return 0;

    // 1. Tìm lô cũ nhất còn tồn kho
    const activeBatchRes = await db.query(`
        SELECT unit_cost, remaining_qty, po_code, receive_date 
        FROM inventory_batches 
        WHERE product_id = $1 AND remaining_qty > 0 
        ORDER BY receive_date ASC, id ASC 
        LIMIT 1
    `, [prodId]);

    let effectiveCost = 0;

    if (activeBatchRes.rows.length > 0) {
        // Lô cũ nhất còn tồn kho -> Đây chính là giá vốn FIFO hiện hành!
        effectiveCost = parseFloat(activeBatchRes.rows[0].unit_cost) || 0;
    } else {
        // Nếu không còn lô nào có remaining_qty > 0 (tồn kho = 0):
        // Lấy giá vốn của lô nhập gần đây nhất để làm giá tham chiếu
        const latestBatchRes = await db.query(`
            SELECT unit_cost 
            FROM inventory_batches 
            WHERE product_id = $1 
            ORDER BY receive_date DESC, id DESC 
            LIMIT 1
        `, [prodId]);

        if (latestBatchRes.rows.length > 0) {
            effectiveCost = parseFloat(latestBatchRes.rows[0].unit_cost) || 0;
        }
    }

    // 2. CHỈ cập nhật vào bảng products nếu sản phẩm CHƯA CÓ GIÁ VỐN (import_price IS NULL hoặc = 0)
    // Tuyệt đối không ghi đè giá vốn danh mục đã có của Admin/Kế toán!
    if (effectiveCost > 0) {
        await db.query(`
            UPDATE products 
            SET import_price = $1 
            WHERE id = $2 AND (import_price IS NULL OR import_price = 0)
        `, [effectiveCost, prodId]);
    }

    return effectiveCost;
}

/**
 * 6. Lấy danh sách các Lô Hàng FIFO của một sản phẩm (để đối soát, kiểm toán kho)
 */
async function getProductBatches(clientOrPool, productId) {
    const db = clientOrPool || pool;
    const prodId = parseInt(productId, 10);
    if (!prodId) return [];

    const res = await db.query(`
        SELECT b.*, s.name as supplier_name
        FROM inventory_batches b
        LEFT JOIN suppliers s ON b.supplier_id = s.id
        WHERE b.product_id = $1
        ORDER BY b.receive_date ASC, b.id ASC
    `, [prodId]);

    return res.rows;
}

/**
 * 7. Đồng bộ Tồn Kho Toàn Diện (Multi-Warehouse & Single Source of Truth)
 * Đảm bảo: stock_qty LUÔN LUÔN BẰNG TỔNG CÁC KHO (stocks JSONB)
 * Đồng thời khấu trừ hoặc hoàn lại các lô hàng FIFO tương ứng
 * 
 * @param {object} clientOrPool - PostgreSQL client hoặc pool
 * @param {number} productId - ID sản phẩm
 * @param {number} deltaQty - Số lượng thay đổi (Âm: trừ kho xuất bán; Dương: hoàn trả/nhập kho)
 * @param {string} warehouseId - ID kho chỉ định (Mặc định: Kho Thủ Đức W_1787251248452)
 */
const DEFAULT_PRIMARY_WH = 'W_1787251248452'; // Kho Thủ Đức (Tổng Kho SunGo)

async function adjustProductStock(clientOrPool, productId, deltaQty, warehouseId = null) {
    const db = clientOrPool || pool;
    const prodId = parseInt(productId, 10);
    const delta = parseFloat(deltaQty) || 0;
    if (!prodId || delta === 0) return;

    // Khóa dòng sản phẩm để cập nhật an toàn trong transaction
    const pRes = await db.query(
        "SELECT id, stock_qty, stocks FROM products WHERE id = $1 FOR UPDATE",
        [prodId]
    );
    if (pRes.rows.length === 0) return;

    const prod = pRes.rows[0];
    let stocks = {};
    if (prod.stocks && typeof prod.stocks === 'object') {
        stocks = { ...prod.stocks };
    }
    // Đảm bảo 3 kho mặc định luôn tồn tại
    if (stocks['W_1787251173853'] === undefined) stocks['W_1787251173853'] = 0; // KBH
    if (stocks['W_1787251248452'] === undefined) stocks['W_1787251248452'] = 0; // KTD
    if (stocks['W_1787299591212'] === undefined) stocks['W_1787299591212'] = 0; // KBD

    const targetWh = warehouseId && stocks[warehouseId] !== undefined ? warehouseId : DEFAULT_PRIMARY_WH;

    if (delta < 0) {
        // TRỪ KHO (Xuất hàng bán / Xuất kho)
        let needed = Math.abs(delta);
        
        // 1. Ưu tiên trừ kho chỉ định
        const curTargetStock = parseFloat(stocks[targetWh]) || 0;
        if (curTargetStock >= needed) {
            stocks[targetWh] = Math.max(0, curTargetStock - needed);
            needed = 0;
        } else {
            needed -= curTargetStock;
            stocks[targetWh] = 0;
            // 2. Nếu kho chỉ định không đủ, trừ tiếp từ các kho còn hàng khác (ưu tiên KTD -> KBH -> KBD)
            const fallbackOrder = [DEFAULT_PRIMARY_WH, 'W_1787251173853', 'W_1787299591212'];
            for (const wh of fallbackOrder) {
                if (needed <= 0) break;
                if (wh === targetWh) continue;
                const whQty = parseFloat(stocks[wh]) || 0;
                if (whQty > 0) {
                    if (whQty >= needed) {
                        stocks[wh] = whQty - needed;
                        needed = 0;
                    } else {
                        needed -= whQty;
                        stocks[wh] = 0;
                    }
                }
            }
        }

        // Tính lại tổng tồn kho thực tế chính xác bằng tổng các kho
        const newTotalStock = Math.max(0, Object.values(stocks).reduce((sum, v) => sum + (parseFloat(v) || 0), 0));

        await db.query(
            "UPDATE products SET stock_qty = $1, stocks = $2 WHERE id = $3",
            [newTotalStock, JSON.stringify(stocks), prodId]
        );

        // Khấu trừ lô FIFO
        try {
            await consumeInventoryFifo(db, prodId, Math.abs(delta));
        } catch (fifoErr) {
            console.error(`[FIFO] Lỗi khấu trừ lô sp ${prodId}:`, fifoErr.message);
        }
    } else {
        // CỘNG KHO (Hoàn hủy đơn / Nhập hàng mới)
        const curTargetStock = parseFloat(stocks[targetWh]) || 0;
        stocks[targetWh] = curTargetStock + delta;

        const newTotalStock = Math.max(0, Object.values(stocks).reduce((sum, v) => sum + (parseFloat(v) || 0), 0));

        await db.query(
            "UPDATE products SET stock_qty = $1, stocks = $2 WHERE id = $3",
            [newTotalStock, JSON.stringify(stocks), prodId]
        );

        // Hoàn lại lô FIFO
        try {
            await restoreInventoryFifo(db, prodId, delta);
        } catch (fifoErr) {
            console.error(`[FIFO] Lỗi hoàn lô sp ${prodId}:`, fifoErr.message);
        }
    }
}

/**
 * 8. Chuyển đổi trừ kho giữa 2 kho (Ví dụ: Soạn hàng đổi từ Kho Thủ Đức sang Kho Biên Hoà)
 * Hoàn lại tồn kho cho fromWarehouseId và trừ tồn kho vào toWarehouseId
 */
async function transferProductStockBetweenWarehouses(clientOrPool, productId, fromWarehouseId, toWarehouseId, quantity) {
    const db = clientOrPool || pool;
    const prodId = parseInt(productId, 10);
    const qty = parseFloat(quantity) || 0;
    if (!prodId || qty <= 0 || !fromWarehouseId || !toWarehouseId || fromWarehouseId === toWarehouseId) return;

    const pRes = await db.query(
        "SELECT id, stock_qty, stocks FROM products WHERE id = $1 FOR UPDATE",
        [prodId]
    );
    if (pRes.rows.length === 0) return;

    const prod = pRes.rows[0];
    let stocks = (prod.stocks && typeof prod.stocks === 'object') ? { ...prod.stocks } : {};
    if (stocks['W_1787251173853'] === undefined) stocks['W_1787251173853'] = 0; // KBH
    if (stocks['W_1787251248452'] === undefined) stocks['W_1787251248452'] = 0; // KTD
    if (stocks['W_1787299591212'] === undefined) stocks['W_1787299591212'] = 0; // KBD

    // Hoàn lại số lượng đã trừ cho kho cũ (fromWarehouseId)
    const curFrom = parseFloat(stocks[fromWarehouseId]) || 0;
    stocks[fromWarehouseId] = curFrom + qty;

    // Trừ số lượng xuất thực tế từ kho mới (toWarehouseId)
    const curTo = parseFloat(stocks[toWarehouseId]) || 0;
    stocks[toWarehouseId] = Math.max(0, curTo - qty);

    const newTotalStock = Math.max(0, Object.values(stocks).reduce((sum, v) => sum + (parseFloat(v) || 0), 0));

    await db.query(
        "UPDATE products SET stock_qty = $1, stocks = $2 WHERE id = $3",
        [newTotalStock, JSON.stringify(stocks), prodId]
    );
}

module.exports = {
    allotFeesToItems,
    recordPurchaseBatches,
    consumeInventoryFifo,
    restoreInventoryFifo,
    recalculateProductFifoCost,
    getProductBatches,
    adjustProductStock,
    transferProductStockBetweenWarehouses
};

