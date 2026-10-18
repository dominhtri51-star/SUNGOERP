/**
 * =========================================================================
 * SUNGO ERP - NHẬT KÝ CHỈNH SỬA GIÁ (PRICE OVERRIDE LOG)
 * =========================================================================
 * Ghi lại mọi lần giá bán khác với chính sách giá theo hạng khách, để
 * Giám đốc kiểm tra về sau. KHÔNG chặn nghiệp vụ sửa giá.
 *
 * Bảng price_override_logs là phần mở rộng. Chưa chạy migration thì hàm
 * dưới đây im lặng bỏ qua, hệ thống vẫn chạy bình thường.
 * Xem database/migrations/2026-10-18_price_override_logs.sql
 * =========================================================================
 */
const pool = require('../config/database');

let _hasTable = null;

async function hasLogTable() {
    if (_hasTable !== null) return _hasTable;
    try {
        const r = await pool.query(`
            SELECT 1 FROM information_schema.tables
            WHERE table_name = 'price_override_logs' LIMIT 1
        `);
        _hasTable = r.rows.length > 0;
    } catch (e) {
        _hasTable = false;
    }
    return _hasTable;
}

/**
 * @param {Object} ctx
 *   doc_type      'QUOTATION' | 'ORDER' | 'POS'
 *   doc_code      mã chứng từ
 *   doc_id        id chứng từ (có thể null)
 *   customer_id   mã khách
 *   tier          hạng giá đã áp
 *   tier_name     tên hạng
 *   user_id       người thao tác
 *   user_name     tên người thao tác
 * @param {Array} findings  danh sách dòng lệch, từ pricing.auditCartPricing
 * @param {Array} belowCost danh sách dòng bán dưới giá vốn, từ pricing.evaluateApproval
 */
async function logPriceOverrides(ctx = {}, findings = [], belowCost = []) {
    const rows = [];
    const belowSet = new Set((belowCost || []).map(b => String(b.product_id)));

    (findings || []).forEach(f => {
        rows.push({
            product_id: f.product_id, sku: f.sku || '', product_name: f.product_name || '',
            expected_price: f.expected_price, actual_price: f.submitted_price,
            difference: f.difference, price_field: f.price_field,
            below_import_price: !!f.below_import_price || belowSet.has(String(f.product_id)),
            reason: f.direction
        });
    });

    // Dòng bán dưới giá vốn mà vẫn đúng chính sách hạng (giá hạng thấp hơn giá vốn)
    (belowCost || []).forEach(b => {
        if (rows.some(r => String(r.product_id) === String(b.product_id))) return;
        rows.push({
            product_id: b.product_id, sku: b.sku || '', product_name: b.product_name || '',
            expected_price: b.price, actual_price: b.price, difference: 0,
            price_field: null, below_import_price: true,
            reason: 'GIÁ HẠNG THẤP HƠN GIÁ VỐN'
        });
    });

    if (rows.length === 0) return { logged: 0, skipped: 'không có dòng nào lệch' };

    // Luôn ghi ra log máy chủ, kể cả khi chưa có bảng
    console.warn(`[GIÁ] ${ctx.doc_type || '?'} ${ctx.doc_code || ''}: ${rows.length} dòng lệch chính sách`
        + ` (hạng ${ctx.tier} - ${ctx.tier_name}), người lập: ${ctx.user_name || 'không rõ'}`);

    if (!(await hasLogTable())) {
        return { logged: 0, skipped: 'chưa có bảng price_override_logs' };
    }

    let logged = 0;
    for (const r of rows) {
        try {
            await pool.query(`
                INSERT INTO price_override_logs (
                    doc_type, doc_code, doc_id, customer_id, tier, tier_name,
                    product_id, sku, product_name, expected_price, actual_price,
                    difference, price_field, below_import_price, reason,
                    created_by_id, created_by_name
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
            `, [
                ctx.doc_type || null, ctx.doc_code || null, ctx.doc_id || null,
                ctx.customer_id || null, ctx.tier || null, ctx.tier_name || null,
                r.product_id || null, r.sku, r.product_name,
                r.expected_price, r.actual_price, r.difference, r.price_field,
                r.below_import_price, r.reason,
                ctx.user_id || null, ctx.user_name || 'Không rõ'
            ]);
            logged++;
        } catch (e) {
            console.warn('logPriceOverrides:', e.message);
        }
    }
    return { logged };
}

module.exports = { logPriceOverrides, hasLogTable };
