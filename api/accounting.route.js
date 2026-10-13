const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const expenseClassifier = require('../services/expenseClassifier.service');
const { erpSyncService } = require('../services/zalo-crm/erp-sync-service');

// cost_type cho phiếu mới suy từ danh mục chuẩn (người dùng chọn rõ "Giá vốn / NCC" thì giữ nguyên)
function resolveCostType(costType, category, type) {
    const ct = String(costType || '').toUpperCase();
    if (type !== 'THU' && (ct === 'COGS' || ct === 'SUPPLIER')) return 'COGS';
    const m = expenseClassifier.metaFor(category, type === 'THU' ? 'THU' : 'CHI');
    return m.group === 'SUPPLIER' ? 'COGS' : m.cost_type;
}

const initTable = async () => {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS cash_transactions (
                id SERIAL PRIMARY KEY,
                code VARCHAR(50),
                type VARCHAR(10),
                target_name VARCHAR(255),
                amount NUMERIC(15,2),
                payment_method VARCHAR(50) DEFAULT 'Tiền Mặt',
                category VARCHAR(100) DEFAULT 'Vận hành chung',
                tax_status VARCHAR(50) DEFAULT 'KHONG_HOA_DON',
                source_fund VARCHAR(50) DEFAULT 'TK_CONG_TY',
                attachment_url TEXT,
                notes TEXT,
                customer_id INT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);
        // Add columns if not exists
        await pool.query(`
            DO $$
            BEGIN
                IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'payment_method') THEN
                    ALTER TABLE cash_transactions ADD COLUMN payment_method VARCHAR(50) DEFAULT 'Tiền Mặt';
                END IF;
                IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'customer_id') THEN
                    ALTER TABLE cash_transactions ADD COLUMN customer_id INT;
                END IF;
                IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'category') THEN
                    ALTER TABLE cash_transactions ADD COLUMN category VARCHAR(100) DEFAULT 'Vận hành chung';
                END IF;
                IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'tax_status') THEN
                    ALTER TABLE cash_transactions ADD COLUMN tax_status VARCHAR(50) DEFAULT 'KHONG_HOA_DON';
                END IF;
                IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'source_fund') THEN
                    ALTER TABLE cash_transactions ADD COLUMN source_fund VARCHAR(50) DEFAULT 'TK_CONG_TY';
                END IF;
                IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'attachment_url') THEN
                    ALTER TABLE cash_transactions ADD COLUMN attachment_url TEXT;
                END IF;
                IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'order_id') THEN
                    ALTER TABLE cash_transactions ADD COLUMN order_id INT;
                END IF;
                IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'order_code') THEN
                    ALTER TABLE cash_transactions ADD COLUMN order_code VARCHAR(50);
                END IF;
                IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'cost_type') THEN
                    ALTER TABLE cash_transactions ADD COLUMN cost_type VARCHAR(50);
                END IF;
            END $$;
        `);
    } catch(e) { console.log("Lỗi init bảng cash_transactions:", e.message); }
};
initTable();

// Hàm đồng bộ công nợ khách hàng (100% khớp logic Sổ Nợ debt-book & CRM)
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
                        - (
                            COALESCE((SELECT SUM(amount) FROM debt_transactions WHERE customer_id = $1 AND transaction_type = 'RECEIVE'), 0)
                            + GREATEST(0, 
                                COALESCE((
                                    SELECT SUM(paid_amount) 
                                    FROM orders 
                                    WHERE customer_id = $1 
                                      AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) 
                                      AND status NOT IN ('CANCELLED', 'RETURNED')
                                ), 0) 
                                - COALESCE((SELECT SUM(amount) FROM debt_transactions WHERE customer_id = $1 AND transaction_type = 'RECEIVE'), 0)
                            )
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
        console.warn('Lỗi syncCustomerBalance trong accounting:', err.message);
    }
}

// 1. GET: Lấy thống kê Sổ Quỹ & Danh sách Giao Dịch Thu/Chi (Hỗ trợ lọc ngày & Siêu tốc chống nghẽn mạng)
router.get('/cash', async (req, res) => {
    try {
        const { type, category, tax_status, source_fund, search, date_from, date_to, limit, group } = req.query;
        // Danh mục hiệu lực + nhóm dòng tiền (phiếu cũ do module khác đẩy sang bị gán 'Vận hành chung' vẫn hiện đúng)
        const feat = await expenseClassifier.detectFeatures(pool);
        const catSql = expenseClassifier.cashCategorySql(feat, 'cash_transactions');
        const grpSql = expenseClassifier.cashFlowGroupSql(feat, 'cash_transactions');
        let query = `SELECT *, ${catSql} AS category_display, ${grpSql} AS cash_group FROM cash_transactions`;
        const params = [];
        const conditions = [];

        if (group && group !== 'ALL' && /^[A-Z_]{2,20}$/.test(group)) {
            params.push(group);
            conditions.push(`${grpSql} = $${params.length}`);
        }

        if (type && type !== 'ALL') {
            params.push(type);
            conditions.push(`type = $${params.length}`);
        }
        if (category && category !== 'ALL') {
            params.push(category);
            conditions.push(`${catSql} = $${params.length}`);
        }
        if (tax_status && tax_status !== 'ALL') {
            params.push(tax_status);
            conditions.push(`tax_status = $${params.length}`);
        }
        if (source_fund && source_fund !== 'ALL') {
            params.push(source_fund);
            conditions.push(`source_fund = $${params.length}`);
        }
        if (search && search.trim()) {
            params.push(`%${search.trim()}%`);
            conditions.push(`(code ILIKE $${params.length} OR target_name ILIKE $${params.length} OR notes ILIKE $${params.length} OR category ILIKE $${params.length} OR order_code ILIKE $${params.length})`);
        }
        if (date_from && date_to) {
            params.push(date_from + ' 00:00:00');
            params.push(date_to + ' 23:59:59');
            conditions.push(`created_at >= $${params.length - 1}::timestamp AND created_at <= $${params.length}::timestamp`);
        } else if (date_from) {
            params.push(date_from + ' 00:00:00');
            conditions.push(`created_at >= $${params.length}::timestamp`);
        } else if (date_to) {
            params.push(date_to + ' 23:59:59');
            conditions.push(`created_at <= $${params.length}::timestamp`);
        }

        if (conditions.length > 0) {
            query += " WHERE " + conditions.join(" AND ");
        }
        
        const maxLimit = limit ? Math.min(1000, parseInt(limit)) : 1000;
        params.push(maxLimit);
        query += ` ORDER BY created_at DESC, id DESC LIMIT $${params.length}`;

        const transRes = await pool.query(query, params);
        
        // 1. Tính tổng Quỹ Tiền Mặt LŨY KẾ (Toàn bộ thời gian - Chuẩn mực số dư kế toán)
        const sumRes = await pool.query(`
            SELECT 
                COALESCE(SUM(CASE WHEN type = 'THU' THEN amount ELSE 0 END), 0) as total_thu,
                COALESCE(SUM(CASE WHEN type = 'CHI' THEN amount ELSE 0 END), 0) as total_chi,
                COALESCE(SUM(CASE WHEN type = 'THU' AND (payment_method = 'Tiền Mặt' OR source_fund = 'TIEN_MAT_QUY') THEN amount ELSE 0 END), 0) as thu_cash,
                COALESCE(SUM(CASE WHEN type = 'THU' AND payment_method != 'Tiền Mặt' AND source_fund != 'TIEN_MAT_QUY' THEN amount ELSE 0 END), 0) as thu_bank,
                COALESCE(SUM(CASE WHEN type = 'CHI' AND (payment_method = 'Tiền Mặt' OR source_fund = 'TIEN_MAT_QUY') THEN amount ELSE 0 END), 0) as chi_cash,
                COALESCE(SUM(CASE WHEN type = 'CHI' AND payment_method != 'Tiền Mặt' AND source_fund != 'TIEN_MAT_QUY' THEN amount ELSE 0 END), 0) as chi_bank,
                -- Phân loại Thuế vs Quản trị
                COALESCE(SUM(CASE WHEN type = 'CHI' AND tax_status IN ('CO_HOA_DON', 'BANG_KE_01', 'KHOAN_VIEC_08') THEN amount ELSE 0 END), 0) as chi_tax_valid,
                -- Chỉ tiêu B4: chỉ tính CHI PHÍ thật không hoá đơn (bỏ trả NCC, lương bảng lương, trả vay, rút vốn, hoàn cọc, chuyển quỹ)
                COALESCE(SUM(CASE WHEN type = 'CHI' AND (tax_status = 'KHONG_HOA_DON' OR tax_status IS NULL) AND ${grpSql} = 'OPEX' THEN amount ELSE 0 END), 0) as chi_tax_invalid,
                -- Phân bổ theo 4 nhóm trọng yếu
                COALESCE(SUM(CASE WHEN type = 'CHI' AND category ILIKE '%Giao hàng%' THEN amount ELSE 0 END), 0) as chi_shipping,
                COALESCE(SUM(CASE WHEN type = 'CHI' AND (category ILIKE '%Thuê%' OR category ILIKE '%Kho%' OR category ILIKE '%Văn phòng%') THEN amount ELSE 0 END), 0) as chi_rent,
                COALESCE(SUM(CASE WHEN type = 'CHI' AND (category ILIKE '%Thời vụ%' OR category ILIKE '%Nhân công%') THEN amount ELSE 0 END), 0) as chi_labor,
                COALESCE(SUM(CASE WHEN type = 'CHI' AND (category ILIKE '%Vay%' OR category ILIKE '%Chủ sở hữu%') THEN amount ELSE 0 END), 0) as chi_owner_loan
            FROM cash_transactions
        `);
        const totalThu = parseFloat(sumRes.rows[0].total_thu || 0);
        const totalChi = parseFloat(sumRes.rows[0].total_chi || 0);
        const currentCash = totalThu - totalChi;

        // 2. Tính Tổng Thu và Chi TRONG KỲ LỌC (nếu có chọn khoảng ngày)
        let periodThu = totalThu;
        let periodChi = totalChi;
        let periodB4 = parseFloat(sumRes.rows[0].chi_tax_invalid || 0);
        let periodValidTax = parseFloat(sumRes.rows[0].chi_tax_valid || 0);

        if (date_from || date_to) {
            let periodParams = [];
            let periodWhere = [];
            if (date_from && date_to) {
                periodParams.push(date_from + ' 00:00:00', date_to + ' 23:59:59');
                periodWhere.push(`created_at >= $1::timestamp AND created_at <= $2::timestamp`);
            } else if (date_from) {
                periodParams.push(date_from + ' 00:00:00');
                periodWhere.push(`created_at >= $1::timestamp`);
            } else if (date_to) {
                periodParams.push(date_to + ' 23:59:59');
                periodWhere.push(`created_at <= $1::timestamp`);
            }
            const pRes = await pool.query(`
                SELECT 
                    COALESCE(SUM(CASE WHEN type = 'THU' THEN amount ELSE 0 END), 0) as p_thu,
                    COALESCE(SUM(CASE WHEN type = 'CHI' THEN amount ELSE 0 END), 0) as p_chi,
                    COALESCE(SUM(CASE WHEN type = 'CHI' AND (tax_status = 'KHONG_HOA_DON' OR tax_status IS NULL) AND ${grpSql} = 'OPEX' THEN amount ELSE 0 END), 0) as p_b4,
                    COALESCE(SUM(CASE WHEN type = 'CHI' AND tax_status IN ('CO_HOA_DON', 'BANG_KE_01', 'KHOAN_VIEC_08') THEN amount ELSE 0 END), 0) as p_valid
                FROM cash_transactions
                WHERE ${periodWhere.join(' AND ')}
            `, periodParams);
            periodThu = parseFloat(pRes.rows[0].p_thu || 0);
            periodChi = parseFloat(pRes.rows[0].p_chi || 0);
            periodB4 = parseFloat(pRes.rows[0].p_b4 || 0);
            periodValidTax = parseFloat(pRes.rows[0].p_valid || 0);
        }

        // 3. Phân loại dòng tiền theo nhóm trong kỳ lọc (THU: bán hàng / cọc / góp vốn / vay...; CHI: OPEX / trả NCC / lương / vay...)
        const flowGroups = { THU: {}, CHI: {} };
        try {
            const gParams = [];
            const gWhere = [];
            if (date_from) { gParams.push(date_from + ' 00:00:00'); gWhere.push(`created_at >= $${gParams.length}::timestamp`); }
            if (date_to) { gParams.push(date_to + ' 23:59:59'); gWhere.push(`created_at <= $${gParams.length}::timestamp`); }
            const gRes = await pool.query(`
                SELECT type, ${grpSql} AS grp, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS cnt
                FROM cash_transactions
                ${gWhere.length ? 'WHERE ' + gWhere.join(' AND ') : ''}
                GROUP BY 1, 2
            `, gParams);
            gRes.rows.forEach(r => {
                const t = r.type === 'THU' ? 'THU' : 'CHI';
                flowGroups[t][r.grp] = {
                    total: parseFloat(r.total) || 0,
                    count: parseInt(r.cnt, 10) || 0,
                    label: expenseClassifier.GROUP_LABELS[r.grp] || r.grp
                };
            });
        } catch (gErr) {
            console.error('Lỗi phân loại nhóm dòng tiền:', gErr.message);
        }

        // Tự động tính Nợ Phải Thu Khách Hàng (TK 131 từ Orders: Tổng tiền - Đã thanh toán)
        let totalReceivable = 0;
        try {
            const debtRes = await pool.query("SELECT COALESCE(SUM(total_amount - COALESCE(paid_amount,0)), 0) as debt FROM orders WHERE status != 'CANCELLED' AND status != 'RETURNED'");
            totalReceivable = parseFloat(debtRes.rows[0].debt || 0);
        } catch (e) {}

        res.json({
            success: true,
            summary: {
                total_cash: currentCash,
                total_thu: totalThu,
                total_chi: totalChi,
                period_thu: periodThu,
                period_chi: periodChi,
                period_b4: periodB4,
                period_valid_tax: periodValidTax,
                is_filtered_date: !!(date_from || date_to),
                total_receivable: totalReceivable,
                thu_cash: parseFloat(sumRes.rows[0].thu_cash || 0),
                thu_bank: parseFloat(sumRes.rows[0].thu_bank || 0),
                chi_cash: parseFloat(sumRes.rows[0].chi_cash || 0),
                chi_bank: parseFloat(sumRes.rows[0].chi_bank || 0),
                chi_tax_valid: parseFloat(sumRes.rows[0].chi_tax_valid || 0),
                chi_tax_invalid: parseFloat(sumRes.rows[0].chi_tax_invalid || 0),
                chi_shipping: parseFloat(sumRes.rows[0].chi_shipping || 0),
                chi_rent: parseFloat(sumRes.rows[0].chi_rent || 0),
                chi_labor: parseFloat(sumRes.rows[0].chi_labor || 0),
                chi_owner_loan: parseFloat(sumRes.rows[0].chi_owner_loan || 0),
                count_transactions: transRes.rows.length,
                flow_groups: flowGroups
            },
            categories: expenseClassifier.CATALOG,
            transactions: transRes.rows
        });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// 2. POST: Ghi nhận Phiếu Thu / Phiếu Chi mới
router.post('/cash', async (req, res) => {
    try {
        const { 
            type, target_name, amount, payment_method, 
            category, tax_status, source_fund, attachment_url, 
            notes, customer_id 
        } = req.body;
        
        const code = (type === 'THU' ? 'PT-' : 'PC-') + Date.now().toString().slice(-6);
        const method = payment_method || 'Tiền Mặt';
        const cat = category || (type === 'THU' ? 'Thu tiền hàng' : 'Vận hành chung');
        const taxStat = tax_status || (type === 'THU' ? 'KHONG_AP_DUNG' : 'KHONG_HOA_DON');
        const fund = source_fund || (method === 'Tiền Mặt' ? 'TIEN_MAT_QUY' : 'TK_CONG_TY');
        const amt = parseFloat(amount) || 0;
        if (type !== 'THU' && type !== 'CHI') return res.status(400).json({ success: false, error: 'Loại phiếu không hợp lệ' });
        if (!(amt > 0)) return res.status(400).json({ success: false, error: 'Số tiền phải lớn hơn 0' });
        // Ghi kèm nhóm (cost_type) theo danh mục → báo cáo phân loại chắc chắn, không phải đoán
        const costType = resolveCostType(req.body.cost_type, cat, type);

        await pool.query(
            `INSERT INTO cash_transactions 
             (code, type, target_name, amount, payment_method, category, tax_status, source_fund, attachment_url, notes, customer_id, cost_type) 
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [code, type, target_name, amt, method, cat, taxStat, fund, attachment_url || '', notes || '', customer_id || null, costType]
        );

        // Nếu là chi có hóa đơn VAT / Bảng kê hợp lệ, tự động đồng bộ sang bảng expenses (báo cáo thuế)
        if (type === 'CHI' && (taxStat === 'CO_HOA_DON' || taxStat === 'BANG_KE_01')) {
            try {
                await pool.query(`
                    INSERT INTO expenses (expense_date, category, description, vendor_name, has_invoice, total_amount, amount_before_tax, tax_status, source_fund)
                    VALUES (CURRENT_DATE, $1, $2, $3, $4, $5, $6, $7, $8)
                `, [cat, notes || `${code} - ${target_name}`, target_name, taxStat === 'CO_HOA_DON', amt, amt, taxStat, fund]);
            } catch (expErr) {
                console.error("Lỗi đồng bộ chi phí sang expenses:", expErr.message);
            }
        }

        // Nếu là thu nợ của khách hàng và có customer_id, ghi nhận thanh toán vào bảng customers
        if (type === 'THU' && customer_id) {
            try {
                await pool.query(`
                    UPDATE customers 
                    SET current_debt = GREATEST(0, COALESCE(current_debt, 0) - $1),
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $2
                `, [amt, customer_id]);
            } catch (custErr) {
                console.error("Lỗi cập nhật công nợ khách hàng:", custErr.message);
            }
        }

        res.json({ success: true, code, message: `Đã lập ${type === 'THU' ? 'Phiếu Thu' : 'Phiếu Chi'} #${code} thành công!` });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// Cập nhật phiếu giao dịch Sổ Quỹ (cash_transactions)
router.put('/cash/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { 
            type, target_name, amount, payment_method, 
            category, tax_status, source_fund, attachment_url, 
            notes, cost_type, transaction_date 
        } = req.body;

        const amt = parseFloat(amount) || 0;
        if (!target_name || amt <= 0) {
            return res.status(400).json({ success: false, error: 'Tên đối tượng và số tiền không hợp lệ' });
        }

        const txRes = await pool.query("SELECT * FROM cash_transactions WHERE id = $1", [id]);
        if (txRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Phiếu giao dịch không tồn tại hoặc đã bị xóa' });
        }
        const oldTx = txRes.rows[0];

        const txType = type || oldTx.type;
        const method = payment_method || (source_fund === 'TIEN_MAT_QUY' ? 'Tiền Mặt' : 'Chuyển Khoản');
        const cat = category || oldTx.category || (txType === 'THU' ? 'Thu tiền hàng' : 'Vận hành chung');
        const taxStat = tax_status || oldTx.tax_status || (txType === 'THU' ? 'KHONG_AP_DUNG' : 'KHONG_HOA_DON');
        const fund = source_fund || oldTx.source_fund || 'TK_CONG_TY';
        const costTypeVal = resolveCostType(cost_type || oldTx.cost_type, cat, txType);

        let createdAt = oldTx.created_at;
        if (transaction_date) {
            const parsed = new Date(transaction_date);
            if (!isNaN(parsed.getTime())) createdAt = parsed;
        }

        const updateRes = await pool.query(
            `UPDATE cash_transactions 
             SET type = $1, target_name = $2, amount = $3, payment_method = $4, category = $5,
                 tax_status = $6, source_fund = $7, attachment_url = $8, notes = $9,
                 cost_type = $10, created_at = $11
             WHERE id = $12 RETURNING *`,
            [txType, target_name, amt, method, cat, taxStat, fund, attachment_url || '', notes || '', costTypeVal, createdAt, id]
        );

        // Nếu phiếu thu/chi liên quan tới customer_id, đồng bộ lại công nợ khách hàng
        if (oldTx.customer_id) {
            try {
                await syncCustomerBalance(oldTx.customer_id);
            } catch(custErr) {
                console.warn('Lỗi sync customer balance:', custErr.message);
            }
        }

        // Nếu có bản ghi trong expenses liên kết mã phiếu (ví dụ chi có HĐ/Bảng kê), đồng bộ
        try {
            await pool.query(`
                UPDATE expenses 
                SET expense_date = $1, category = $2, description = $3, vendor_name = $4,
                    has_invoice = $5, total_amount = $6, amount_before_tax = $7,
                    tax_status = $8, source_fund = $9
                WHERE description LIKE $10
            `, [createdAt, cat, notes || `${oldTx.code} - ${target_name}`, target_name, taxStat === 'CO_HOA_DON', amt, amt, taxStat, fund, `%${oldTx.code}%`]);
        } catch(e) {}

        res.json({
            success: true,
            message: `Đã cập nhật ${txType === 'THU' ? 'Phiếu Thu' : 'Phiếu Chi'} [${oldTx.code}] thành công!`,
            transaction: updateRes.rows[0]
        });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// Xóa một phiếu giao dịch khỏi Sổ Quỹ (cash_transactions)
router.delete('/cash/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const txRes = await pool.query("SELECT * FROM cash_transactions WHERE id = $1", [id]);
        if (txRes.rows.length === 0) {
            return res.json({ success: true, message: 'Giao dịch không tồn tại hoặc đã được xóa trước đó' });
        }
        const tx = txRes.rows[0];

        // 1. Xóa giao dịch khỏi cash_transactions
        await pool.query("DELETE FROM cash_transactions WHERE id = $1", [id]);

        // 2. Nếu phiếu thu/chi liên quan tới customer_id, đồng bộ lại công nợ
        if (tx.customer_id) {
            try {
                await syncCustomerBalance(tx.customer_id);
            } catch(e) {}
        }

        // 3. Nếu là phiếu chi liên quan tới expenses (chi phí thuế), xóa bản ghi đồng bộ
        try {
            await pool.query("DELETE FROM expenses WHERE description LIKE $1", [`%${tx.code}%`]);
        } catch(e) {}

        res.json({ 
            success: true, 
            message: `Đã xóa phiếu giao dịch [${tx.code}] (${tx.type === 'THU' ? 'Phiếu Thu' : 'Phiếu Chi'}) khỏi Sổ Quỹ!` 
        });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// ==========================================
// 1.2. API SỔ CHI - QUẢN LÝ & TÍNH TOÁN CHI PHÍ CÔNG TY (EXPENSES BOOK)
// ==========================================
router.get('/expenses-book', async (req, res) => {
    try {
        const { category, tax_status, source_fund, cost_type, search, date_from, date_to, limit, group } = req.query;
        // Nhóm của từng phiếu chi (OPEX / trả NCC / lương / vay / rút vốn / hoàn cọc / chuyển quỹ) – dùng chung với Báo Cáo Doanh Thu
        const feat = await expenseClassifier.detectFeatures(pool);
        const groupSql = expenseClassifier.cashGroupSql(feat, 'cash_transactions');
        // Danh mục hiệu lực: phiếu do module khác đẩy sang bị gán mặc định 'Vận hành chung' sẽ hiện đúng danh mục
        const catSql = expenseClassifier.cashCategorySql(feat, 'cash_transactions');
        let query = `SELECT *, ${groupSql} AS expense_group, ${catSql} AS category_display FROM cash_transactions WHERE type = 'CHI'`;
        const params = [];
        const conditions = [];

        if (group && group !== 'ALL' && /^[A-Z_]{2,20}$/.test(group)) {
            params.push(group);
            conditions.push(`${groupSql} = $${params.length}`);
        }

        if (category && category !== 'ALL') {
            params.push(category);
            conditions.push(`${catSql} = $${params.length}`);
        }
        if (cost_type && cost_type !== 'ALL') {
            params.push(cost_type);
            conditions.push(`cost_type = $${params.length}`);
        }
        if (tax_status && tax_status !== 'ALL') {
            params.push(tax_status);
            conditions.push(`tax_status = $${params.length}`);
        }
        if (source_fund && source_fund !== 'ALL') {
            params.push(source_fund);
            conditions.push(`source_fund = $${params.length}`);
        }
        if (search && search.trim()) {
            params.push(`%${search.trim()}%`);
            conditions.push(`(code ILIKE $${params.length} OR target_name ILIKE $${params.length} OR notes ILIKE $${params.length} OR category ILIKE $${params.length} OR order_code ILIKE $${params.length})`);
        }
        if (date_from && date_to) {
            params.push(date_from + ' 00:00:00');
            params.push(date_to + ' 23:59:59');
            conditions.push(`created_at >= $${params.length - 1}::timestamp AND created_at <= $${params.length}::timestamp`);
        } else if (date_from) {
            params.push(date_from + ' 00:00:00');
            conditions.push(`created_at >= $${params.length}::timestamp`);
        } else if (date_to) {
            params.push(date_to + ' 23:59:59');
            conditions.push(`created_at <= $${params.length}::timestamp`);
        }

        if (conditions.length > 0) {
            query += " AND " + conditions.join(" AND ");
        }

        const maxLimit = limit ? Math.min(2000, parseInt(limit)) : 2000;
        params.push(maxLimit);
        query += ` ORDER BY created_at DESC, id DESC LIMIT $${params.length}`;

        const transRes = await pool.query(query, params);

        // Thống kê chi phí tổng hợp trong kỳ lọc (hoặc toàn bộ)
        let dateWhere = "type = 'CHI'";
        let dateParams = [];
        if (date_from && date_to) {
            dateParams.push(date_from + ' 00:00:00', date_to + ' 23:59:59');
            dateWhere += " AND created_at >= $1::timestamp AND created_at <= $2::timestamp";
        } else if (date_from) {
            dateParams.push(date_from + ' 00:00:00');
            dateWhere += " AND created_at >= $1::timestamp";
        } else if (date_to) {
            dateParams.push(date_to + ' 23:59:59');
            dateWhere += " AND created_at <= $1::timestamp";
        }

        const sumRes = await pool.query(`
            SELECT 
                COALESCE(SUM(amount), 0) as total_expenses,
                COUNT(*) as count_expenses,
                COALESCE(SUM(CASE WHEN (payment_method = 'Tiền Mặt' OR source_fund = 'TIEN_MAT_QUY') THEN amount ELSE 0 END), 0) as cash_expenses,
                COALESCE(SUM(CASE WHEN (payment_method != 'Tiền Mặt' AND source_fund != 'TIEN_MAT_QUY') THEN amount ELSE 0 END), 0) as bank_expenses,
                COALESCE(SUM(CASE WHEN tax_status IN ('CO_HOA_DON', 'BANG_KE_01', 'KHOAN_VIEC_08') THEN amount ELSE 0 END), 0) as tax_valid,
                COALESCE(SUM(CASE WHEN tax_status = 'KHONG_HOA_DON' OR tax_status IS NULL THEN amount ELSE 0 END), 0) as tax_b4
            FROM cash_transactions
            WHERE ${dateWhere}
        `, dateParams);

        // Tổng theo nhóm (OPEX thật sự vs trả NCC, lương, vay, rút vốn, hoàn cọc...)
        const grpRes = await pool.query(`
            SELECT ${groupSql} AS grp, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS cnt
            FROM cash_transactions
            WHERE ${dateWhere}
            GROUP BY 1
        `, dateParams);
        const groups = {};
        grpRes.rows.forEach(r => {
            groups[r.grp] = {
                total: parseFloat(r.total) || 0,
                count: parseInt(r.cnt, 10) || 0,
                label: expenseClassifier.GROUP_LABELS[r.grp] || r.grp,
                reason: expenseClassifier.GROUP_REASONS[r.grp] || ''
            };
        });

        // Thống kê phân bổ theo danh mục chi phí (để tính toán và phân bổ chi phí)
        const catRes = await pool.query(`
            SELECT 
                ${catSql} as category,
                COALESCE(SUM(amount), 0) as total,
                COUNT(*) as count
            FROM cash_transactions
            WHERE ${dateWhere}
            GROUP BY 1
            ORDER BY total DESC
        `, dateParams);

        const totalExp = parseFloat(sumRes.rows[0]?.total_expenses || 0);
        const categories = catRes.rows.map(r => ({
            category: r.category || 'Chi phí khác',
            total: parseFloat(r.total || 0),
            count: parseInt(r.count || 0),
            pct: totalExp > 0 ? parseFloat(((parseFloat(r.total || 0) / totalExp) * 100).toFixed(1)) : 0
        }));

        res.json({
            success: true,
            summary: {
                total_expenses: totalExp,
                count: parseInt(sumRes.rows[0]?.count_expenses || 0),
                opex: groups.OPEX ? groups.OPEX.total : 0,
                cogs: groups.SUPPLIER ? groups.SUPPLIER.total : 0,
                groups,
                tax_valid: parseFloat(sumRes.rows[0]?.tax_valid || 0),
                tax_b4: parseFloat(sumRes.rows[0]?.tax_b4 || 0),
                cash_expenses: parseFloat(sumRes.rows[0]?.cash_expenses || 0),
                bank_expenses: parseFloat(sumRes.rows[0]?.bank_expenses || 0),
                categories
            },
            expenses: transRes.rows
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/expenses-book', async (req, res) => {
    try {
        const { 
            target_name, amount, payment_method, 
            category, tax_status, source_fund, attachment_url, 
            notes, cost_type, expense_date, invoice_no
        } = req.body;

        const amt = parseFloat(amount) || 0;
        if (!target_name || amt <= 0) {
            return res.status(400).json({ success: false, error: 'Tên người nhận tiền và số tiền chi không hợp lệ' });
        }

        const method = payment_method || 'Chuyển Khoản';
        const isUNC = method.includes('UNC') || method.includes('Chuyển Khoản');
        const code = (isUNC ? 'UNC-' : 'PC-') + Date.now().toString().slice(-6);
        const cat = category || 'Vận hành chung';
        const taxStat = tax_status || 'KHONG_HOA_DON';
        const fund = source_fund || (method === 'Tiền Mặt' ? 'TIEN_MAT_QUY' : 'TK_CONG_TY');
        const costType = resolveCostType(cost_type, cat, 'CHI');
        
        let createdAt = new Date();
        if (expense_date) {
            const parsed = new Date(expense_date);
            if (!isNaN(parsed.getTime())) createdAt = parsed;
        }

        const insertRes = await pool.query(
            `INSERT INTO cash_transactions 
             (code, type, target_name, amount, payment_method, category, tax_status, source_fund, attachment_url, notes, cost_type, created_at) 
             VALUES ($1, 'CHI', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
            [code, target_name, amt, method, cat, taxStat, fund, attachment_url || '', notes || '', costType, createdAt]
        );

        // Nếu là chi có hóa đơn VAT / Bảng kê, tự động đồng bộ sang bảng expenses để báo cáo thuế
        if (taxStat === 'CO_HOA_DON' || taxStat === 'BANG_KE_01') {
            try {
                await pool.query(`
                    INSERT INTO expenses (expense_date, category, description, vendor_name, has_invoice, invoice_no, total_amount, amount_before_tax, tax_status, source_fund)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                `, [createdAt, cat, notes || `${code} - ${target_name}`, target_name, taxStat === 'CO_HOA_DON', invoice_no || '', amt, amt, taxStat, fund]);
            } catch (expErr) {
                console.error("Lỗi đồng bộ chi phí sang expenses:", expErr.message);
            }
        }

        res.json({
            success: true,
            code,
            message: `Đã lập Phiếu Chi #${code} và ghi nhận chi phí vào Sổ Chi thành công!`,
            transaction: insertRes.rows[0]
        });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

router.put('/expenses-book/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { 
            target_name, amount, payment_method, 
            category, tax_status, source_fund, attachment_url, 
            notes, cost_type, expense_date, invoice_no
        } = req.body;

        const amt = parseFloat(amount) || 0;
        if (!target_name || amt <= 0) {
            return res.status(400).json({ success: false, error: 'Tên người nhận tiền và số tiền chi không hợp lệ' });
        }

        const txRes = await pool.query("SELECT * FROM cash_transactions WHERE id = $1 AND type = 'CHI'", [id]);
        if (txRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Phiếu chi không tồn tại hoặc đã bị xóa' });
        }
        const oldTx = txRes.rows[0];

        const method = payment_method || (source_fund === 'TIEN_MAT_QUY' ? 'Tiền Mặt' : 'Chuyển Khoản (UNC)');
        const cat = category || 'Vận hành chung';
        const costType = resolveCostType(cost_type, cat, 'CHI');
        const taxStat = tax_status || 'KHONG_HOA_DON';
        const fund = source_fund || 'TK_CONG_TY';
        const createdAt = expense_date ? new Date(expense_date) : oldTx.created_at;

        const updateRes = await pool.query(
            `UPDATE cash_transactions 
             SET target_name = $1, amount = $2, payment_method = $3, category = $4,
                 tax_status = $5, source_fund = $6, attachment_url = $7, notes = $8,
                 cost_type = $9, created_at = $10
             WHERE id = $11 RETURNING *`,
            [target_name, amt, method, cat, taxStat, fund, attachment_url || '', notes || '', costType, createdAt, id]
        );

        // Đồng bộ cập nhật bảng expenses nếu có liên kết
        try {
            await pool.query(`
                UPDATE expenses 
                SET expense_date = $1, category = $2, description = $3, vendor_name = $4,
                    has_invoice = $5, invoice_no = $6, total_amount = $7, amount_before_tax = $8,
                    tax_status = $9, source_fund = $10
                WHERE description LIKE $11
            `, [createdAt, cat, notes || `${oldTx.code} - ${target_name}`, target_name, taxStat === 'CO_HOA_DON', invoice_no || '', amt, amt, taxStat, fund, `%${oldTx.code}%`]);
        } catch(e) {
            console.error("Lỗi cập nhật đồng bộ expenses:", e.message);
        }

        res.json({
            success: true,
            message: `Đã cập nhật Phiếu Chi [${oldTx.code}] thành công!`,
            transaction: updateRes.rows[0]
        });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

router.delete('/expenses-book/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const txRes = await pool.query("SELECT * FROM cash_transactions WHERE id = $1 AND type = 'CHI'", [id]);
        if (txRes.rows.length === 0) {
            return res.json({ success: true, message: 'Phiếu chi không tồn tại hoặc đã được xóa trước đó' });
        }
        const tx = txRes.rows[0];
        await pool.query("DELETE FROM cash_transactions WHERE id = $1", [id]);
        res.json({ 
            success: true, 
            message: `Đã xóa phiếu chi [${tx.code}] khỏi Sổ Chi!` 
        });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// ==========================================
// 1.5. API CÔNG NỢ PHẢI THU KHÁCH HÀNG (TK 131) - ĐỒNG BỘ CRM & ĐƠN HÀNG
// ==========================================
router.get('/receivables-aging', async (req, res) => {
    try {
        const query = `
            WITH partner_orders AS (
                SELECT 
                    o.customer_id,
                    COALESCE(SUM(o.total_amount), 0) as total_orders,
                    COALESCE(SUM(o.paid_amount), 0) as total_order_paid,
                    COUNT(o.id) as orders_count,
                    MIN(o.created_at) as oldest_order_date,
                    MAX(o.created_at) as latest_order_date,
                    (ARRAY_AGG(o.order_code ORDER BY o.created_at DESC))[1] as latest_order_code,
                    JSON_AGG(
                        JSON_BUILD_OBJECT(
                            'id', o.id,
                            'order_code', o.order_code,
                            'total_amount', o.total_amount,
                            'paid_amount', COALESCE(o.paid_amount, 0),
                            'remaining', (o.total_amount - COALESCE(o.paid_amount, 0)),
                            'created_at', o.created_at,
                            'status', o.status,
                            'days_overdue', GREATEST(0, DATE_PART('day', NOW() - o.created_at)::int)
                        ) ORDER BY o.created_at ASC
                    ) as orders_detail
                FROM orders o
                WHERE (o.status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR o.dispatched_at IS NOT NULL)
                  AND o.status NOT IN ('CANCELLED', 'RETURNED')
                  AND o.customer_id IS NOT NULL
                GROUP BY o.customer_id
            ),
            partner_tx AS (
                SELECT 
                    dt.customer_id,
                    COALESCE(SUM(CASE WHEN dt.transaction_type = 'RECEIVE' THEN dt.amount ELSE 0 END), 0) as total_received,
                    COALESCE(SUM(CASE WHEN dt.transaction_type = 'PAY' THEN dt.amount ELSE 0 END), 0) as total_paid_out,
                    MIN(dt.created_at) as oldest_tx_date,
                    MAX(dt.created_at) as latest_tx_date
                FROM debt_transactions dt
                WHERE dt.customer_id IS NOT NULL
                GROUP BY dt.customer_id
            )
            SELECT 
                c.id as customer_id,
                COALESCE(NULLIF(c.full_name, ''), NULLIF(c.name, ''), 'Khách Hàng') as customer_name,
                c.phone as customer_phone,
                c.address as customer_address,
                c.customer_code,
                COALESCE(c.debt_limit, 0) as debt_limit,
                COALESCE(c.tier, c.vip_level, 1) as customer_tier,
                COALESCE(po.orders_count, 0) as unpaid_orders_count,
                (COALESCE(po.total_orders, 0) + COALESCE(ptx.total_paid_out, 0)) as total_order_amount,
                (COALESCE(ptx.total_received, 0) + GREATEST(0, COALESCE(po.total_order_paid, 0) - COALESCE(ptx.total_received, 0))) as total_paid,
                ROUND((COALESCE(po.total_orders, 0) + COALESCE(ptx.total_paid_out, 0)) - (COALESCE(ptx.total_received, 0) + GREATEST(0, COALESCE(po.total_order_paid, 0) - COALESCE(ptx.total_received, 0)))) as remaining_debt,
                COALESCE(po.oldest_order_date, ptx.oldest_tx_date) as oldest_order_date,
                GREATEST(po.latest_order_date, ptx.latest_tx_date) as latest_order_date,
                po.latest_order_code,
                GREATEST(0, DATE_PART('day', NOW() - COALESCE(po.oldest_order_date, ptx.oldest_tx_date))::int) as days_overdue,
                COALESCE(po.orders_detail, '[]'::json) as orders_detail
            FROM customers c
            LEFT JOIN partner_orders po ON c.id = po.customer_id
            LEFT JOIN partner_tx ptx ON c.id = ptx.customer_id
            WHERE (COALESCE(po.total_orders, 0) > 0 OR COALESCE(ptx.total_received, 0) > 0 OR COALESCE(ptx.total_paid_out, 0) > 0)
            ORDER BY remaining_debt DESC
        `;

        const { rows } = await pool.query(query);

        let totalDebt = 0;
        let totalPayable = 0;
        let normalDebt = 0;
        let warningDebt = 0;
        let dangerDebt = 0;
        let debtorCount = 0;
        let creditorCount = 0;

        const debtorList = rows.map(d => {
            const rem = parseFloat(d.remaining_debt || 0);
            const days = parseInt(d.days_overdue || 0);

            let debt_type = 'ZERO';
            let debt_label = 'Hết nợ';
            let aging_status = 'ZERO';

            if (rem > 0) {
                debt_type = 'RECEIVABLE';
                debt_label = 'Phải thu';
                totalDebt += rem;
                debtorCount++;

                if (days > 25) {
                    aging_status = 'DANGER';
                    dangerDebt += rem;
                } else if (days > 10) {
                    aging_status = 'WARNING';
                    warningDebt += rem;
                } else {
                    aging_status = 'NORMAL';
                    normalDebt += rem;
                }
            } else if (rem < 0) {
                debt_type = 'PAYABLE';
                debt_label = 'Khách trả dư / Cọc trước (Dư Có 131)';
                aging_status = 'PAYABLE';
                totalPayable += Math.abs(rem);
                creditorCount++;
            } else {
                aging_status = 'ZERO';
            }

            return {
                ...d,
                remaining_debt: rem,
                amount: Math.abs(rem),
                debt_type,
                debt_label,
                total_order_amount: parseFloat(d.total_order_amount || 0),
                total_paid: parseFloat(d.total_paid || 0),
                aging_status
            };
        });

        res.json({
            success: true,
            summary: {
                total_debt: totalDebt,
                total_payable: totalPayable,
                normal_debt: normalDebt,
                warning_debt: warningDebt,
                danger_debt: dangerDebt,
                debtor_count: debtorCount,
                creditor_count: creditorCount
            },
            debts: debtorList
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// 1.6. API BẢNG ĐỐI CHIẾU CÔNG NỢ CHI TIẾT THEO KHÁCH HÀNG (IN & XUẤT EXCEL THEO MẪU SUNGO)
router.get('/debt-statement', async (req, res) => {
    try {
        const { customer_id, customer_name, from_date, to_date } = req.query;
        if (!customer_id && !customer_name) {
            return res.status(400).json({ success: false, error: "Vui lòng chỉ định khách hàng cần đối chiếu công nợ!" });
        }

        // 1. Thông tin khách hàng
        let custInfo = { name: customer_name || 'Khách Hàng', phone: '', address: '', customer_code: '' };
        if (customer_id && parseInt(customer_id) > 0) {
            const cRes = await pool.query("SELECT * FROM customers WHERE id = $1", [customer_id]);
            if (cRes.rows.length > 0) {
                const c = cRes.rows[0];
                custInfo = {
                    id: c.id,
                    name: c.full_name || c.name || customer_name,
                    phone: c.phone || '',
                    address: c.address || '',
                    customer_code: c.customer_code || '',
                    debt_limit: c.debt_limit || 0
                };
            }
        }

        // 2. Danh sách các đơn hàng của khách hàng
        const cId = parseInt(customer_id) || 0;
        const cName = customer_name || custInfo.name || '';

        let orderSql = `
            SELECT o.id, o.order_code, o.total_amount, o.paid_amount, 
                   (o.total_amount - COALESCE(o.paid_amount, 0)) as remaining,
                   o.created_at, o.status, o.notes,
                   COALESCE(NULLIF(o.shipping_fee::text, '')::numeric, 0) as shipping_fee,
                   COALESCE(NULLIF(o.station_fee::text, '')::numeric, 0) as station_fee,
                   COALESCE(NULLIF(o.packaging_fee::text, '')::numeric, 0) as packaging_fee,
                   COALESCE(NULLIF(o.handling_fee::text, '')::numeric, 0) as handling_fee,
                   COALESCE(NULLIF(o.other_fee::text, '')::numeric, 0) as other_fee,
                   COALESCE(o.other_fee_note, '') as other_fee_note,
                   COALESCE(o.fee_payer, 'CUSTOMER') as fee_payer,
                   COALESCE(NULLIF(o.discount_amount::text, '')::numeric, 0) as discount_amount,
                   COALESCE(NULLIF(o.points_discount::text, '')::numeric, 0) as points_discount,
                   COALESCE(NULLIF(o.subtotal_amount::text, '')::numeric, 0) as subtotal_amount
            FROM orders o
            WHERE (o.status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR o.dispatched_at IS NOT NULL)
              AND o.status NOT IN ('CANCELLED', 'RETURNED')
              AND (
                  ($1::int > 0 AND (o.customer_id = $1 OR o.customer_name IN (SELECT name FROM customers WHERE id = $1) OR o.customer_name IN (SELECT full_name FROM customers WHERE id = $1)))
                  OR ($2::text != '' AND (o.customer_name = $2 OR o.customer_name ILIKE $2))
              )
        `;
        const params = [cId, cName];

        if (from_date) {
            params.push(from_date);
            orderSql += ` AND o.created_at >= $${params.length}`;
        }
        if (to_date) {
            params.push(to_date + ' 23:59:59');
            orderSql += ` AND o.created_at <= $${params.length}`;
        }

        orderSql += " ORDER BY o.created_at ASC";
        const ordersRes = await pool.query(orderSql, params);

        let totalGrossAmount = 0;
        let totalPaidAmount = 0;
        let statementOrders = [];

        // CHẾ ĐỘ MẶC ĐỊNH (không chọn ngày): chỉ đơn chưa thanh toán đủ + giao dịch dư.
        // Bù trừ FIFO ảo khi đọc (không sửa dữ liệu) để tiền khách chuyển chung được gạch vào đơn cũ nhất.
        const unpaidMode = !from_date && !to_date;
        let fifo = null, hiddenPaidOrders = 0, leftoverCredit = 0;
        if (unpaidMode) {
            const rcv = await pool.query(`
                SELECT COALESCE(SUM(dt.amount), 0) AS received
                FROM debt_transactions dt
                WHERE dt.transaction_type = 'RECEIVE' AND (
                    ($1::int > 0 AND (dt.customer_id = $1 OR dt.customer_name IN (SELECT name FROM customers WHERE id = $1) OR dt.customer_name IN (SELECT full_name FROM customers WHERE id = $1)))
                    OR ($2::text != '' AND (dt.customer_name = $2 OR dt.customer_name ILIKE $2))
                )`, [cId, cName]);
            const sumOrderPaid = ordersRes.rows.reduce((a, o) => a + (parseFloat(o.paid_amount) || 0), 0);
            const settled = Math.max(sumOrderPaid, parseFloat(rcv.rows[0].received) || 0);
            fifo = erpSyncService.allocateFifo(ordersRes.rows, settled);
            let allocated = 0;
            fifo.forEach(v => { allocated += v.paid; });
            leftoverCredit = Math.max(0, Math.round(settled) - allocated);
        }

        // 3. Lấy chi tiết từng mặt hàng trong từng đơn
        for (const ord of ordersRes.rows) {
            let total = parseFloat(ord.total_amount || 0);
            let paid = parseFloat(ord.paid_amount || 0);
            let rem = parseFloat(ord.remaining || 0);
            if (fifo) {
                const f = fifo.get(ord.id);
                if (!f || f.remaining <= 0) { hiddenPaidOrders++; continue; }
                paid = f.paid; rem = f.remaining;
            }
            totalGrossAmount += total;
            totalPaidAmount += paid;

            const itemsRes = await pool.query(`
                SELECT oi.id, oi.product_id, 
                       COALESCE(NULLIF(oi.product_name, ''), p.product_name, 'Sản phẩm / Thiết bị') as product_name,
                       COALESCE(p.unit, 'Bộ') as unit,
                       COALESCE(oi.quantity, 1) as quantity,
                       COALESCE(oi.price, 0) as price,
                       COALESCE(oi.total, (COALESCE(oi.quantity, 1) * COALESCE(oi.price, 0))) as total
                FROM order_items oi
                LEFT JOIN products p ON oi.product_id = p.id
                WHERE oi.order_id = $1
                ORDER BY oi.id ASC
            `, [ord.id]);

            let items = itemsRes.rows.map(item => ({
                id: item.id,
                product_name: item.product_name,
                unit: item.unit,
                quantity: parseFloat(item.quantity) || 1,
                price: parseFloat(item.price) || 0,
                total: parseFloat(item.total) || 0
            }));

            // Nếu đơn hàng chưa có chi tiết items, tạo 1 dòng tổng quát
            if (items.length === 0) {
                items.push({
                    id: 0,
                    product_name: `Đơn hàng thiết bị năng lượng mặt trời #${ord.order_code}`,
                    unit: 'Gói',
                    quantity: 1,
                    price: total,
                    total: total
                });
            }

            statementOrders.push({
                order_id: ord.id,
                order_code: ord.order_code,
                order_date: ord.created_at,
                total_amount: total,
                paid_amount: paid,
                remaining_debt: rem,
                status: ord.status,
                notes: ord.notes || '',
                shipping_fee: parseFloat(ord.shipping_fee) || 0,
                station_fee: parseFloat(ord.station_fee) || 0,
                packaging_fee: parseFloat(ord.packaging_fee) || 0,
                handling_fee: parseFloat(ord.handling_fee) || 0,
                other_fee: parseFloat(ord.other_fee) || 0,
                other_fee_note: ord.other_fee_note || '',
                fee_payer: ord.fee_payer || 'CUSTOMER',
                discount_amount: (parseFloat(ord.discount_amount) || 0) + (parseFloat(ord.points_discount) || 0),
                subtotal_amount: parseFloat(ord.subtotal_amount) || 0,
                items: items
            });
        }

        // 4. LẤY CÁC GIAO DỊCH THU / NHẬN / ĐƯA TIỀN TỪ debt_transactions
        let txSql = `
            SELECT dt.id, dt.code, dt.transaction_type, dt.amount, dt.payment_method, dt.source_fund,
                   dt.order_id, dt.order_code, dt.notes, dt.created_by, dt.created_at
            FROM debt_transactions dt
            WHERE (
                ($1::int > 0 AND (dt.customer_id = $1 OR dt.customer_name IN (SELECT name FROM customers WHERE id = $1) OR dt.customer_name IN (SELECT full_name FROM customers WHERE id = $1)))
                OR ($2::text != '' AND (dt.customer_name = $2 OR dt.customer_name ILIKE $2))
            )
        `;
        const txParams = [cId, cName];
        if (from_date) {
            txParams.push(from_date);
            txSql += ` AND dt.created_at >= $${txParams.length}`;
        }
        if (to_date) {
            txParams.push(to_date + ' 23:59:59');
            txSql += ` AND dt.created_at <= $${txParams.length}`;
        }
        txSql += " ORDER BY dt.created_at ASC";
        const txRes = await pool.query(txSql, txParams);

        // 5. LẤY THÊM CÁC PHIẾU THU/CHI TỪ cash_transactions (Loại bỏ các giao dịch nội bộ PC-SBH/PT-SBH)
        let cashSql = `
            SELECT ct.id, ct.code, ct.type, ct.amount, ct.payment_method, ct.source_fund,
                   ct.order_id, ct.order_code, ct.notes, ct.created_at
            FROM cash_transactions ct
            WHERE (
                ($1::int > 0 AND (ct.customer_id = $1 OR ct.target_name IN (SELECT name FROM customers WHERE id = $1) OR ct.target_name IN (SELECT full_name FROM customers WHERE id = $1)))
                OR ($2::text != '' AND (ct.target_name = $2 OR ct.target_name ILIKE $2))
            )
            AND ct.category != 'Thu tiền bán lẻ ngay'
            AND ct.code NOT LIKE 'PC-SBH%' AND ct.code NOT LIKE 'PT-SBH%'
            AND ct.code NOT IN (SELECT code FROM debt_transactions WHERE code IS NOT NULL)
        `;
        const cashParams = [cId, cName];
        if (from_date) {
            cashParams.push(from_date);
            cashSql += ` AND ct.created_at >= $${cashParams.length}`;
        }
        if (to_date) {
            cashParams.push(to_date + ' 23:59:59');
            cashSql += ` AND ct.created_at <= $${cashParams.length}`;
        }
        cashSql += " ORDER BY ct.created_at ASC";
        const cashRes = await pool.query(cashSql, cashParams);

        // 6. XÂY DỰNG DANH SÁCH GIAO DỊCH THU/NHẬN/ĐƯA TIỀN THỰC TẾ
        const transactions = [];
        const txOrderIds = new Set();

        for (const t of txRes.rows) {
            if (t.order_id) txOrderIds.add(t.order_id);
            transactions.push({
                id: t.id,
                code: t.code,
                transaction_type: t.transaction_type, // 'RECEIVE' or 'PAY'
                amount: parseFloat(t.amount || 0),
                payment_method: t.payment_method || (t.transaction_type === 'RECEIVE' ? 'Chuyển Khoản' : 'Tiền Mặt'),
                source_fund: t.source_fund,
                order_id: t.order_id,
                order_code: t.order_code,
                notes: t.notes || (t.transaction_type === 'RECEIVE' ? 'Khách thanh toán / chuyển khoản cọc' : 'Chi hoàn trả khách'),
                created_by: t.created_by,
                created_at: t.created_at,
                date: t.created_at
            });
        }

        for (const c of cashRes.rows) {
            if (c.order_id) txOrderIds.add(c.order_id);
            const isReceive = (c.type === 'THU');
            transactions.push({
                id: 'cash_' + c.id,
                code: c.code,
                transaction_type: isReceive ? 'RECEIVE' : 'PAY',
                amount: parseFloat(c.amount || 0),
                payment_method: c.payment_method || (isReceive ? 'Chuyển Khoản' : 'Tiền Mặt'),
                source_fund: c.source_fund,
                order_id: c.order_id,
                order_code: c.order_code,
                notes: c.notes || (isReceive ? 'Thu nợ / cọc khách hàng' : 'Chi hoàn tiền khách'),
                created_by: 'Kế Toán',
                created_at: c.created_at,
                date: c.created_at
            });
        }

        if (unpaidMode) {
            // Chỉ giữ giao dịch "dư" (ghi nợ/đưa tiền, dư nợ đầu kỳ) từ sổ nợ; khoản thu đã được bù trừ vào đơn.
            for (let i = transactions.length - 1; i >= 0; i--) {
                const t = transactions[i];
                if (t.transaction_type !== 'PAY' || String(t.id).startsWith('cash_')) transactions.splice(i, 1);
            }
            txOrderIds.clear();
            if (leftoverCredit > 0) {
                transactions.push({
                    id: 'surplus', code: '', transaction_type: 'RECEIVE', amount: leftoverCredit,
                    payment_method: 'Chuyển Khoản', source_fund: null, order_id: null, order_code: null,
                    notes: 'Khách đã chuyển dư / ứng trước (chưa gạch vào đơn nào)', created_by: '',
                    created_at: new Date(), date: new Date()
                });
            }
        }
        transactions.sort((a, b) => new Date(a.date) - new Date(b.date));

        // 7. TÍNH TOÁN TỔNG CỘNG
        let totalGross = totalGrossAmount; // Tổng tiền các đơn hàng
        let totalPaid = 0;
        let totalReturned = 0;

        for (const t of transactions) {
            if (t.transaction_type === 'RECEIVE') {
                totalPaid += t.amount;
            } else if (t.transaction_type === 'PAY') {
                totalGross += t.amount;
            }
        }

        for (const ord of statementOrders) {
            if (ord.paid_amount > 0 && !txOrderIds.has(ord.order_id)) {
                totalPaid += parseFloat(ord.paid_amount || 0);
            }
        }

        const remainingBalance = totalGross - totalPaid;

        // 8. TẠO SỔ CÁI LEDGER ĐỒNG BỘ
        const ledger = [];
        for (const ord of statementOrders) {
            ledger.push({
                entry_type: 'ORDER',
                id: ord.order_id,
                code: ord.order_code,
                date: ord.order_date,
                type_label: 'Đơn hàng bán',
                notes: ord.notes || '',
                items: ord.items,
                debit: ord.total_amount,
                credit: 0,
                amount: ord.total_amount
            });
        }
        for (const t of transactions) {
            const isRec = (t.transaction_type === 'RECEIVE');
            ledger.push({
                entry_type: t.transaction_type,
                id: t.id,
                code: t.code,
                date: t.date,
                type_label: isRec ? 'Tôi đã nhận tiền' : 'Tôi đã đưa tiền',
                notes: t.notes,
                payment_method: t.payment_method,
                source_fund: t.source_fund,
                created_by: t.created_by,
                items: [],
                debit: isRec ? 0 : t.amount,
                credit: isRec ? t.amount : 0,
                amount: t.amount
            });
        }
        ledger.sort((a, b) => new Date(a.date) - new Date(b.date));
        let running = 0;
        ledger.forEach((e, idx) => {
            e.stt = idx + 1;
            running += (e.debit - e.credit);
            e.running_balance = Math.round(running);
        });

        const allDates = [...statementOrders.map(o => o.order_date), ...transactions.map(t => t.date)].filter(Boolean);
        allDates.sort((a, b) => new Date(a) - new Date(b));
        const earliestDate = allDates.length > 0 ? allDates[0] : new Date();
        const latestDate = allDates.length > 0 ? allDates[allDates.length - 1] : new Date();

        res.json({
            success: true,
            company: {
                name: "CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO",
                address: "419/13 Song hành xa lộ Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM",
                phone: "0937039889",
                email: "info@sungo.vn",
                website: "sungo.vn"
            },
            customer: custInfo,
            mode: unpaidMode ? 'unpaid' : 'range',
            hidden_paid_orders: hiddenPaidOrders,
            date_range: {
                from_date: from_date || earliestDate,
                to_date: to_date || latestDate
            },
            summary: {
                total_orders_count: statementOrders.length,
                total_orders_amount: totalGrossAmount,
                total_gross_amount: totalGross,
                total_paid_amount: totalPaid,
                total_returned_amount: totalReturned,
                remaining_balance: remainingBalance,
                debt_type: remainingBalance > 0 ? 'RECEIVABLE' : (remainingBalance < 0 ? 'PAYABLE' : 'ZERO'),
                debt_label: remainingBalance > 0 ? 'TÔI PHẢI THU' : (remainingBalance < 0 ? 'TÔI PHẢI TRẢ' : 'HẾT NỢ')
            },
            orders: statementOrders,
            transactions: transactions,
            ledger: ledger
        });
    } catch (e) {
        console.error("Lỗi GET /api/accounting/debt-statement:", e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// THU HỒI CÔNG NỢ & ĐỒNG BỘ ĐƠN HÀNG + SỔ QUỸ
router.post('/collect-debt', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { 
            customer_id, customer_name, order_id, 
            amount, payment_method, source_fund, notes 
        } = req.body;

        const collectAmt = parseFloat(amount) || 0;
        if (collectAmt <= 0) {
            throw new Error("Số tiền thu nợ phải lớn hơn 0");
        }

        const custName = customer_name || 'Khách Hàng';
        const method = payment_method || 'Chuyển Khoản';
        const fund = source_fund || (method === 'Tiền Mặt' ? 'TIEN_MAT_QUY' : 'TK_CONG_TY');
        const code = 'PT-' + Date.now().toString().slice(-6);

        // 1. Ghi nhận Phiếu Thu vào cash_transactions
        await client.query(`
            INSERT INTO cash_transactions 
            (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, customer_id)
            VALUES ($1, 'THU', $2, $3, $4, 'Thu tiền hàng', 'KHONG_AP_DUNG', $5, $6, $7)
        `, [code, custName, collectAmt, method, fund, notes || `Thu nợ khách hàng ${custName}`, (customer_id && parseInt(customer_id) > 0) ? customer_id : null]);

        // 2. Phân bổ tiền thu trừ nợ vào Đơn Hàng (orders)
        let remainingToApply = collectAmt;
        let settledOrders = [];

        if (order_id) {
            // Thu đích danh đơn hàng
            const ordRes = await client.query("SELECT id, order_code, total_amount, paid_amount FROM orders WHERE id = $1 FOR UPDATE", [order_id]);
            if (ordRes.rows.length > 0) {
                const ord = ordRes.rows[0];
                const currentUnpaid = Math.max(0, parseFloat(ord.total_amount) - parseFloat(ord.paid_amount || 0));
                const apply = Math.min(remainingToApply, currentUnpaid);
                const newPaid = parseFloat(ord.paid_amount || 0) + apply;
                await client.query("UPDATE orders SET paid_amount = $1 WHERE id = $2", [newPaid, ord.id]);
                settledOrders.push({ order_id: ord.id, order_code: ord.order_code, applied: apply });
                remainingToApply -= apply;
            }
        } else {
            // Thu nợ tổng thể: Trừ theo thứ tự đơn cũ nhất trước (FIFO) - chỉ các đơn đã xuất / có lệnh xuất
            let orderQuery = `
                SELECT id, order_code, total_amount, paid_amount 
                FROM orders 
                WHERE (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL)
                  AND status NOT IN ('CANCELLED', 'RETURNED')
                  AND (total_amount - COALESCE(paid_amount, 0)) > 0
            `;
            let params = [];
            if (customer_id && parseInt(customer_id) > 0) {
                params.push(customer_id);
                orderQuery += ` AND customer_id = $${params.length}`;
            } else if (customer_name) {
                params.push(customer_name);
                orderQuery += ` AND customer_name = $${params.length}`;
            }
            orderQuery += " ORDER BY created_at ASC FOR UPDATE";

            const unpaidOrders = await client.query(orderQuery, params);
            for (const ord of unpaidOrders.rows) {
                if (remainingToApply <= 0) break;
                const currentUnpaid = Math.max(0, parseFloat(ord.total_amount) - parseFloat(ord.paid_amount || 0));
                if (currentUnpaid > 0) {
                    const apply = Math.min(remainingToApply, currentUnpaid);
                    const newPaid = parseFloat(ord.paid_amount || 0) + apply;
                    await client.query("UPDATE orders SET paid_amount = $1 WHERE id = $2", [newPaid, ord.id]);
                    settledOrders.push({ order_id: ord.id, order_code: ord.order_code, applied: apply });
                    remainingToApply -= apply;
                }
            }
        }

        // 1b. Ghi nhận đồng bộ vào debt_transactions để hiển thị ngay trong Sổ Nợ
        const cIdInt = (customer_id && parseInt(customer_id) > 0) ? parseInt(customer_id) : null;
        const linkedOrderId = order_id ? parseInt(order_id) : (settledOrders.length > 0 ? settledOrders[0].order_id : null);
        const linkedOrderCode = settledOrders.length > 0 ? settledOrders.map(s => s.order_code).join(', ') : null;

        await client.query(`
            INSERT INTO debt_transactions 
            (code, customer_id, customer_name, transaction_type, amount, payment_method, source_fund, notes, order_id, order_code, created_by, created_at)
            VALUES ($1, $2, $3, 'RECEIVE', $4, $5, $6, $7, $8, $9, $10, NOW())
        `, [
            code, cIdInt, custName, collectAmt, method, fund, 
            notes || `Thu nợ khách hàng ${custName}`,
            linkedOrderId, linkedOrderCode,
            req.user?.full_name || req.user?.username || 'Kế Toán'
        ]);

        // 3. Cập nhật current_debt & payable_debt trong bảng customers
        if (cIdInt) {
            await syncCustomerBalance(client, cIdInt);
        }

        await client.query('COMMIT');
        res.json({
            success: true,
            code,
            message: `Đã thu nợ ${new Intl.NumberFormat('vi-VN').format(collectAmt)} đ của khách hàng ${custName}!`,
            settled_orders: settledOrders
        });
    } catch (e) {
        await client.query('ROLLBACK');
        res.status(500).json({ success: false, error: e.message });
    } finally {
        client.release();
    }
});

// ==========================================
// API BÁO CÁO THUẾ GTGT (HỖ TRỢ KẾ TOÁN TRƯỞNG)
// ==========================================
router.get('/tax-summary', async (req, res) => {
    try {
        const { period } = req.query; // Format: YYYY-MM hoặc YYYY
        const currentPeriod = period || new Date().toISOString().slice(0, 7); // Mặc định tháng hiện tại: 2026-08

        // 1. Lấy danh sách Hóa Đơn Bán Ra (Chỉ lấy các hóa đơn ĐÃ PHÁT HÀNH chính thức hoặc NHẬP TAY)
        const outRes = await pool.query(`
            SELECT * FROM invoices 
            WHERE (status IN ('ISSUED', 'Đã Phát Hành') OR ref_type = 'MANUAL')
              AND (issued_at::text LIKE $1 OR created_at::text LIKE $1)
            ORDER BY issued_at DESC, id DESC
        `, [`${currentPeriod}%`]);

        let vatOut0 = 0, vatOut8 = 0, vatOut10 = 0;
        let revOut0 = 0, revOut8 = 0, revOut10 = 0;
        let totalRevOut = 0, totalVatOut = 0;

        const outList = outRes.rows.map(inv => {
            const total = parseFloat(inv.total_amount || 0);
            const vat = parseFloat(inv.vat_amount || 0);
            const net = parseFloat(inv.amount_before_tax || (total - vat));
            const rate = parseInt(inv.vat_rate || 8);

            totalRevOut += net;
            totalVatOut += vat;

            if (rate === 0) { revOut0 += net; vatOut0 += vat; }
            else if (rate === 10) { revOut10 += net; vatOut10 += vat; }
            else { revOut8 += net; vatOut8 += vat; }

            let items = [];
            if (typeof inv.items_snapshot === 'string') {
                try { items = JSON.parse(inv.items_snapshot); } catch(e) {}
            } else if (Array.isArray(inv.items_snapshot)) {
                items = inv.items_snapshot;
            }

            return {
                id: inv.id,
                ref_id: inv.ref_id,
                ref_type: inv.ref_type,
                invoice_no: inv.invoice_no,
                invoice_symbol: inv.invoice_symbol || '1C26T-AA/26E',
                issued_at: inv.issued_at || inv.created_at,
                company_name: inv.company_name || 'Khách Lẻ',
                tax_code: inv.tax_code || '',
                amount_before_tax: net,
                vat_rate: rate,
                vat_amount: vat,
                total_amount: total,
                provider: inv.provider,
                items: items
            };
        });

        // 2. Lấy danh sách Hóa Đơn Mua Vào (Từ bảng expenses có has_invoice = true)
        const inRes = await pool.query(`
            SELECT * FROM expenses 
            WHERE has_invoice = true 
              AND expense_date::text LIKE $1
            ORDER BY expense_date DESC, id DESC
        `, [`${currentPeriod}%`]);

        let totalRevIn = 0, totalVatIn = 0;
        const inList = inRes.rows.map(exp => {
            const total = parseFloat(exp.total_amount || 0);
            const vat = parseFloat(exp.vat_amount || 0);
            const net = parseFloat(exp.amount_before_tax || (total - vat));
            const needUNC = total >= 20000000;

            totalRevIn += net;
            totalVatIn += vat;

            return {
                id: exp.id,
                expense_date: exp.expense_date,
                category: exp.category,
                description: exp.description,
                vendor_name: exp.vendor_name,
                vendor_tax_code: exp.vendor_tax_code,
                invoice_no: exp.invoice_no,
                amount_before_tax: net,
                vat_rate: exp.vat_rate || (vat > 0 ? 8 : 0),
                vat_amount: vat,
                total_amount: total,
                need_unc: needUNC,
                unc_status: needUNC ? 'Yêu cầu UNC ngân hàng (>20Tr)' : 'Hợp lệ thanh toán tiền mặt'
            };
        });

        // 3. Tính toán nghĩa vụ thuế GTGT kỳ này
        const vatDifference = totalVatOut - totalVatIn;
        const vatPayable = Math.max(0, vatDifference); // Thuế GTGT phải nộp (Chỉ tiêu [40])
        const vatCarriedForward = Math.max(0, -vatDifference); // Thuế GTGT còn được khấu trừ chuyển kỳ sau (Chỉ tiêu [43])

        res.json({
            success: true,
            period: currentPeriod,
            summary: {
                total_rev_out: totalRevOut,
                total_vat_out: totalVatOut,
                rev_out_0: revOut0, vat_out_0: vatOut0,
                rev_out_8: revOut8, vat_out_8: vatOut8,
                rev_out_10: revOut10, vat_out_10: vatOut10,
                total_rev_in: totalRevIn,
                total_vat_in: totalVatIn,
                vat_payable: vatPayable,
                vat_carried_forward: vatCarriedForward
            },
            vat_out_list: outList,
            vat_in_list: inList
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// API BÁO CÁO TÀI CHÍNH QUẢN TRỊ & P&L THỰC TẾ
// ==========================================
router.get('/financial-statement', async (req, res) => {
    try {
        const { period } = req.query; // Format: YYYY-MM hoặc YYYY
        const currentPeriod = period || new Date().toISOString().slice(0, 7);

        // 1. Doanh thu thuần & Giá vốn hàng bán (COGS) từ Đơn hàng trong kỳ
        const orderRes = await pool.query(`
            SELECT o.id, o.order_code, o.total_amount, o.paid_amount, o.status, o.created_at,
                   COALESCE(SUM(oi.quantity * COALESCE(p.import_price, 0)), 0) as total_cogs
            FROM orders o
            LEFT JOIN order_items oi ON o.id = oi.order_id
            LEFT JOIN products p ON oi.product_id = p.id
            WHERE (o.status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR o.dispatched_at IS NOT NULL)
              AND o.status NOT IN ('CANCELLED', 'RETURNED')
              AND o.created_at::text LIKE $1
            GROUP BY o.id
        `, [`${currentPeriod}%`]);

        let totalGrossRevenue = 0;
        let totalCOGS = 0;
        orderRes.rows.forEach(r => {
            totalGrossRevenue += parseFloat(r.total_amount || 0);
            totalCOGS += parseFloat(r.total_cogs || 0);
        });

        // 2. Chi phí từ Sổ Quỹ (cash_transactions) và Bảng Expenses trong kỳ
        const cashExpRes = await pool.query(`
            SELECT 
                category,
                tax_status,
                COALESCE(SUM(amount), 0) as total_amt
            FROM cash_transactions
            WHERE type = 'CHI' AND created_at::text LIKE $1
            GROUP BY category, tax_status
        `, [`${currentPeriod}%`]);

        // Phân loại chi phí theo nhóm và theo hóa đơn
        let expShipping = { invoiced: 0, non_invoiced: 0, total: 0 };
        let expRent = { invoiced: 0, non_invoiced: 0, total: 0 };
        let expLabor = { invoiced: 0, non_invoiced: 0, total: 0 };
        let expOwnerLoan = { invoiced: 0, non_invoiced: 0, total: 0 };
        let expGeneral = { invoiced: 0, non_invoiced: 0, total: 0 };

        cashExpRes.rows.forEach(r => {
            const amt = parseFloat(r.total_amt || 0);
            const isTaxValid = ['CO_HOA_DON', 'BANG_KE_01', 'KHOAN_VIEC_08'].includes(r.tax_status);
            const cat = (r.category || '').toLowerCase();

            let targetGroup = expGeneral;
            if (cat.includes('giao hàng') || cat.includes('vận chuyển') || cat.includes('ship')) {
                targetGroup = expShipping;
            } else if (cat.includes('thuê') || cat.includes('kho') || cat.includes('mặt bằng') || cat.includes('văn phòng')) {
                targetGroup = expRent;
            } else if (cat.includes('thời vụ') || cat.includes('nhân công') || cat.includes('bốc xếp')) {
                targetGroup = expLabor;
            } else if (cat.includes('vay') || cat.includes('chủ sở hữu') || cat.includes('tài chính')) {
                targetGroup = expOwnerLoan;
            }

            if (isTaxValid) {
                targetGroup.invoiced += amt;
            } else {
                targetGroup.non_invoiced += amt;
            }
            targetGroup.total += amt;
        });

        // 3. Chi phí tiền lương chính thức nhân sự từ bảng payrolls
        let totalPayrollCost = 0;
        try {
            const payRes = await pool.query(`
                SELECT COALESCE(SUM(total_gross_salary + total_commission + total_allowance + total_bonus + total_insurance_comp), 0) as payroll_total
                FROM payrolls
                WHERE period_key = $1 OR period_key LIKE $2
            `, [currentPeriod, `${currentPeriod}%`]);
            totalPayrollCost = parseFloat(payRes.rows[0]?.payroll_total || 0);
        } catch (e) {}

        // 4. Chi phí lãi vay ngân hàng từ bảng loan_repayments
        let totalInterestBank = 0;
        try {
            const loanRes = await pool.query(`
                SELECT COALESCE(SUM(interest_paid), 0) as interest_total
                FROM loan_repayments
                WHERE repayment_date::text LIKE $1
            `, [`${currentPeriod}%`]);
            totalInterestBank = parseFloat(loanRes.rows[0]?.interest_total || 0);
        } catch (e) {}

        // 5. Tổng hợp các cột P&L 3 Cột (Có HĐ, Không HĐ, Tổng thực tế)
        const totalExpInvoiced = expShipping.invoiced + expRent.invoiced + expLabor.invoiced + expOwnerLoan.invoiced + expGeneral.invoiced + totalPayrollCost + totalInterestBank;
        const totalExpNonInvoiced = expShipping.non_invoiced + expRent.non_invoiced + expLabor.non_invoiced + expOwnerLoan.non_invoiced + expGeneral.non_invoiced;
        const totalOperatingExpenses = totalExpInvoiced + totalExpNonInvoiced;

        const grossProfit = totalGrossRevenue - totalCOGS;
        const profitBeforeTaxReal = grossProfit - totalOperatingExpenses; // Lợi nhuận trước thuế thực tế

        // Tính thuế TNDN ước tính: Sổ thuế loại trừ toàn bộ chi phí không có hóa đơn (Chỉ tiêu B4)
        const profitTaxBook = grossProfit - totalExpInvoiced; // Lợi nhuận theo sổ thuế (sẽ cao hơn do mất chi phí không HĐ)
        const estimatedCitTax = Math.max(0, profitTaxBook * 0.20); // Thuế TNDN 20%
        const netProfitPocket = profitBeforeTaxReal - estimatedCitTax; // Lợi nhuận ròng thực sự bỏ túi

        // 6. Tổng hợp công nợ 131 & 331
        let ar131 = 0;
        try {
            const arRes = await pool.query("SELECT COALESCE(SUM(total_amount - COALESCE(paid_amount,0)), 0) as ar FROM orders WHERE (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) AND status NOT IN ('CANCELLED', 'RETURNED')");
            ar131 = parseFloat(arRes.rows[0]?.ar || 0);
        } catch (e) {}

        let ap331 = 0;
        try {
            const apRes = await pool.query("SELECT COALESCE(SUM(total_amount), 0) as ap FROM expenses WHERE has_invoice = true AND expense_date::text LIKE $1", [`${currentPeriod}%`]);
            ap331 = parseFloat(apRes.rows[0]?.ap || 0);
        } catch (e) {}

        res.json({
            success: true,
            period: currentPeriod,
            pnl_3cols: {
                revenue: { invoiced: totalGrossRevenue, non_invoiced: 0, total: totalGrossRevenue },
                cogs: { invoiced: totalCOGS, non_invoiced: 0, total: totalCOGS },
                gross_profit: { invoiced: grossProfit, non_invoiced: 0, total: grossProfit },
                expenses: {
                    shipping: expShipping,
                    rent: expRent,
                    labor: expLabor,
                    owner_loan: expOwnerLoan,
                    payroll: { invoiced: totalPayrollCost, non_invoiced: 0, total: totalPayrollCost },
                    bank_interest: { invoiced: totalInterestBank, non_invoiced: 0, total: totalInterestBank },
                    general: expGeneral,
                    total_invoiced: totalExpInvoiced,
                    total_non_invoiced: totalExpNonInvoiced,
                    total_operating: totalOperatingExpenses
                },
                profit_before_tax_real: profitBeforeTaxReal,
                profit_tax_book: profitTaxBook,
                non_deductible_b4: totalExpNonInvoiced,
                estimated_cit_tax: estimatedCitTax,
                net_profit_pocket: netProfitPocket,
                net_margin_pocket: totalGrossRevenue > 0 ? ((netProfitPocket / totalGrossRevenue) * 100).toFixed(2) : '0.00'
            },
            pnl: {
                gross_revenue: totalGrossRevenue,
                deductions: 0,
                net_revenue: totalGrossRevenue,
                cogs: totalCOGS,
                gross_profit: grossProfit,
                gross_margin: totalGrossRevenue > 0 ? ((grossProfit / totalGrossRevenue) * 100).toFixed(2) : '0.00',
                operating_expenses: totalOperatingExpenses,
                payroll_expenses: totalPayrollCost,
                interest_expenses: totalInterestBank,
                total_expenses: totalOperatingExpenses,
                net_profit: netProfitPocket,
                net_margin: totalGrossRevenue > 0 ? ((netProfitPocket / totalGrossRevenue) * 100).toFixed(2) : '0.00'
            },
            balance_indicators: {
                receivables_131: ar131,
                payables_331: ap331
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;