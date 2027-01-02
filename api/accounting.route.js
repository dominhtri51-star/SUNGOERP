const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const multer = require('multer');
const expenseClassifier = require('../services/expenseClassifier.service');
const { erpSyncService } = require('../services/zalo-crm/erp-sync-service');
const customerDebt = require('../services/customerDebt.service');
const trashBin = require('../services/trashBin.service');
const taxHistoryService = require('../services/taxHistory.service');
const fs = require('fs');
const path = require('path');
const paymentsDbFile = path.join(__dirname, '../data/payments.json');

const taxArchiveDir = path.join(__dirname, '../public/uploads/tax-archive');
if (!fs.existsSync(taxArchiveDir)) fs.mkdirSync(taxArchiveDir, { recursive: true });
const taxArchiveStorage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, taxArchiveDir),
    filename: (req, file, cb) => {
        const compCode = String(req.company?.code || 'HQ').replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase() || 'HQ';
        const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^.a-z0-9]/g, '') || '.bin';
        cb(null, `${compCode}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    }
});
const uploadTaxArchive = multer({
    storage: taxArchiveStorage,
    limits: { fileSize: 25 * 1024 * 1024, files: 50 }
});

async function syncSupplierPaymentFromCashTx(tx) {
    if (!tx || !tx.code || String(tx.type || 'CHI').toUpperCase() !== 'CHI') return;
    try {
        const targetName = String(tx.target_name || '').trim();
        const amt = parseFloat(tx.amount) || 0;
        const method = tx.payment_method || 'Chuyển Khoản (UNC)';
        const note = tx.notes || '';
        const cat = String(tx.category || '');
        const costType = String(tx.cost_type || '').toUpperCase();
        const isSupplierExpense = costType === 'COGS' || costType === 'SUPPLIER' || /nhà cung cấp|vật tư/i.test(cat);

        // Tìm Nhà Cung Cấp khớp tên (nếu có)
        let matchedSup = null;
        if (targetName) {
            const supRes = await pool.query(
                "SELECT id, name FROM suppliers WHERE LOWER(TRIM(name)) = LOWER(TRIM($1)) LIMIT 1",
                [targetName]
            );
            if (supRes.rows.length > 0) matchedSup = supRes.rows[0];
        }

        // Kiểm tra đã có bản ghi trong supplier_payments theo payment_code chưa
        const existRes = await pool.query("SELECT * FROM supplier_payments WHERE payment_code = $1", [tx.code]);
        let updatedSp = null;
        if (existRes.rows.length > 0) {
            const upRes = await pool.query(`
                UPDATE supplier_payments
                SET supplier_id = COALESCE($1, supplier_id),
                    supplier_name = COALESCE(NULLIF($2, ''), supplier_name),
                    amount = $3,
                    payment_method = COALESCE(NULLIF($4, ''), payment_method),
                    note = $5,
                    attachment_url = COALESCE($7, attachment_url),
                    updated_at = NOW()
                WHERE payment_code = $6
                RETURNING *
            `, [matchedSup ? matchedSup.id : null, targetName, amt, method, note, tx.code, tx.attachment_url !== undefined ? String(tx.attachment_url) : null]);
            updatedSp = upRes.rows[0] || null;
        } else if (isSupplierExpense && matchedSup) {
            const insRes = await pool.query(`
                INSERT INTO supplier_payments (
                    payment_code, supplier_id, supplier_name, amount, payment_method,
                    bank_account, bank_name, account_holder, note, attachment_url, status, created_at, updated_at
                ) VALUES ($1, $2, $3, $4, $5, '', '', $3, $6, $8, 'Đã Thanh Toán', COALESCE($7, NOW()), NOW())
                RETURNING *
            `, [tx.code, matchedSup.id, matchedSup.name, amt, method, note, tx.created_at || new Date(), tx.attachment_url || '']);
            updatedSp = insRes.rows[0] || null;
        }

        // Đồng bộ file dự phòng payments.json (chỉ chạy trên HQ, không ghi đè từ chi nhánh)
        const _ctxSync = pool && typeof pool.getCompanyContext === 'function' ? pool.getCompanyContext() : null;
        if ((!_ctxSync || !_ctxSync.code || String(_ctxSync.code).toUpperCase() === 'HQ') && updatedSp && fs.existsSync(paymentsDbFile)) {
            try {
                const list = JSON.parse(fs.readFileSync(paymentsDbFile, 'utf8') || '[]');
                const idx = list.findIndex(x => x.payment_code === tx.code || Number(x.id) === Number(updatedSp.id));
                if (idx !== -1) {
                    list[idx] = { ...list[idx], ...updatedSp };
                } else {
                    list.unshift(updatedSp);
                }
                fs.writeFileSync(paymentsDbFile, JSON.stringify(list, null, 2), 'utf8');
            } catch (e) {}
        }
    } catch (err) {
        console.warn("Lỗi syncSupplierPaymentFromCashTx:", err.message);
    }
}

async function detachSupplierPaymentByCode(code) {
    if (!code) return null;
    try {
        const spRes = await pool.query("SELECT * FROM supplier_payments WHERE payment_code = $1", [code]);
        const spRow = spRes.rows[0] || null;
        if (spRow) {
            await pool.query("DELETE FROM supplier_payments WHERE payment_code = $1", [code]);
        }
        const _ctxDel = pool && typeof pool.getCompanyContext === 'function' ? pool.getCompanyContext() : null;
        if ((!_ctxDel || !_ctxDel.code || String(_ctxDel.code).toUpperCase() === 'HQ') && fs.existsSync(paymentsDbFile)) {
            try {
                const list = JSON.parse(fs.readFileSync(paymentsDbFile, 'utf8') || '[]');
                const filtered = list.filter(x => x.payment_code !== code);
                if (filtered.length !== list.length) {
                    fs.writeFileSync(paymentsDbFile, JSON.stringify(filtered, null, 2), 'utf8');
                }
            } catch (e) {}
        }
        return spRow;
    } catch (e) {
        return null;
    }
}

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

// Hàm đồng bộ công nợ khách hàng (100% khớp logic Sổ Nợ debt-book & CRM - chỉ tính đơn ĐÃ GIAO / HOÀN THÀNH)
async function syncCustomerBalance(clientOrPool, customerId) {
    return customerDebt.syncCustomerBalance(clientOrPool, customerId);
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

async function resolveCompanyVoucherPrefix(db, kind, defaultPrefix) {
    try {
        const key = kind === 'THU' ? 'receipt_prefix' : 'payment_prefix';
        const r = await (db || pool).query(`SELECT setting_value FROM system_settings WHERE setting_key = $1 LIMIT 1`, [key]);
        const clean = String(r.rows[0]?.setting_value || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 10);
        if (clean) return clean + '-';
    } catch (_) {}
    return defaultPrefix;
}

// 2. POST: Ghi nhận Phiếu Thu / Phiếu Chi mới
router.post('/cash', async (req, res) => {
    try {
        const { 
            type, target_name, amount, payment_method, 
            category, tax_status, source_fund, attachment_url, 
            notes, customer_id 
        } = req.body;
        
        const prefix = await resolveCompanyVoucherPrefix(pool, type === 'THU' ? 'THU' : 'CHI', type === 'THU' ? 'PT-' : 'PC-');
        const code = prefix + Date.now().toString().slice(-6);
        const method = payment_method || 'Tiền Mặt';
        const cat = category || (type === 'THU' ? 'Thu tiền hàng' : 'Vận hành chung');
        const taxStat = tax_status || (type === 'THU' ? 'KHONG_AP_DUNG' : 'KHONG_HOA_DON');
        const fund = source_fund || (method === 'Tiền Mặt' ? 'TIEN_MAT_QUY' : 'TK_CONG_TY');
        const amt = parseFloat(amount) || 0;
        if (type !== 'THU' && type !== 'CHI') return res.status(400).json({ success: false, error: 'Loại phiếu không hợp lệ' });
        if (!(amt > 0)) return res.status(400).json({ success: false, error: 'Số tiền phải lớn hơn 0' });
        // Ghi kèm nhóm (cost_type) theo danh mục → báo cáo phân loại chắc chắn, không phải đoán
        const costType = resolveCostType(req.body.cost_type, cat, type);

        const insertCashRes = await pool.query(
            `INSERT INTO cash_transactions 
             (code, type, target_name, amount, payment_method, category, tax_status, source_fund, attachment_url, notes, customer_id, cost_type) 
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
            [code, type, target_name, amt, method, cat, taxStat, fund, attachment_url || '', notes || '', customer_id || null, costType]
        );
        if (type === 'CHI') {
            await syncSupplierPaymentFromCashTx(insertCashRes.rows[0]);
        }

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

        // Đồng bộ sang supplier_payments nếu là phiếu chi trả Nhà Cung Cấp / UNC
        if (txType === 'CHI') {
            await syncSupplierPaymentFromCashTx(updateRes.rows[0]);
        }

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

// Xóa một phiếu giao dịch khỏi Sổ Quỹ (cash_transactions) - Xóa 2 Lớp (Chuyển vào Thùng Rác)
router.delete('/cash/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const txRes = await pool.query("SELECT * FROM cash_transactions WHERE id = $1", [id]);
        if (txRes.rows.length === 0) {
            return res.json({ success: true, message: 'Giao dịch không tồn tại hoặc đã được xóa trước đó' });
        }
        const tx = txRes.rows[0];
        const isReceipt = String(tx.type || '').toUpperCase() === 'THU';

        let expRows = [];
        let spRow = null;
        if (tx.code) {
            try {
                const exRes = await pool.query("SELECT * FROM expenses WHERE description LIKE $1", [`%${tx.code}%`]);
                expRows = exRes.rows || [];
            } catch (e) {}
            if (!isReceipt) {
                spRow = await detachSupplierPaymentByCode(tx.code);
            }
        }

        await trashBin.moveToTrash(pool, {
            entity_type: isReceipt ? 'CASH_IN' : 'CASH_OUT',
            entity_label: isReceipt ? 'Phiếu thu' : 'Phiếu chi',
            original_id: tx.id,
            item_code: tx.code || ((isReceipt ? 'PT-' : 'PC-') + tx.id),
            item_title: `${isReceipt ? 'Phiếu thu' : 'Phiếu chi'} ${tx.code || ('#' + tx.id)} - ${tx.target_name || 'Đối tác'}`,
            item_subtitle: `Hạng mục: ${tx.category || '---'} • PTTT: ${tx.payment_method || '---'} • Ghi chú: ${tx.notes || ''}`,
            amount: parseFloat(tx.amount || 0),
            source_module: 'accounting-cashbook',
            req,
            payload: {
                cash_transaction: tx,
                expenses: expRows,
                supplier_payment: spRow,
                customer_id: tx.customer_id || null
            }
        });

        // 1. Xóa giao dịch khỏi cash_transactions (đã lưu trong Thùng Rác)
        await pool.query("DELETE FROM cash_transactions WHERE id = $1", [id]);

        // 2. Nếu phiếu thu/chi liên quan tới customer_id, đồng bộ lại công nợ
        if (tx.customer_id) {
            try {
                await syncCustomerBalance(tx.customer_id);
            } catch(e) {}
        }

        // 3. Nếu là phiếu chi liên quan tới expenses (chi phí thuế), xóa bản ghi đồng bộ
        if (tx.code) {
            try {
                await pool.query("DELETE FROM expenses WHERE description LIKE $1", [`%${tx.code}%`]);
            } catch(e) {}
        }

        res.json({ 
            success: true,
            trashed: true,
            message: `🗑️ Đã chuyển ${isReceipt ? 'Phiếu Thu' : 'Phiếu Chi'} [${tx.code}] vào Thùng Rác (Lớp 1)! Khi nào rảnh Giám đốc sẽ duyệt xóa vĩnh viễn hoặc khôi phục lại.` 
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
        const payPrefix = await resolveCompanyVoucherPrefix(pool, 'CHI', isUNC ? 'UNC-' : 'PC-');
        const code = (isUNC && payPrefix === 'UNC-' ? 'UNC-' : payPrefix) + Date.now().toString().slice(-6);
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

        await syncSupplierPaymentFromCashTx(insertRes.rows[0]);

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

        // Đồng bộ ngay sang supplier_payments (Công nợ Phải Trả Nhà Cung Cấp TK 331)
        await syncSupplierPaymentFromCashTx(updateRes.rows[0]);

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
        const spRow = tx.code ? await detachSupplierPaymentByCode(tx.code) : null;

        await trashBin.moveToTrash(pool, {
            entity_type: 'CASH_OUT',
            entity_label: 'Phiếu chi',
            original_id: tx.id,
            item_code: tx.code || ('PC-' + tx.id),
            item_title: `Phiếu chi ${tx.code || ('#' + tx.id)} - ${tx.target_name || 'Chi phí công ty'}`,
            item_subtitle: `Hạng mục: ${tx.category || '---'} • Quỹ: ${tx.source_fund || '---'} • Ghi chú: ${tx.notes || ''}`,
            amount: parseFloat(tx.amount || 0),
            source_module: 'expense-book',
            req,
            payload: {
                cash_transaction: tx,
                supplier_payment: spRow
            }
        });

        await pool.query("DELETE FROM cash_transactions WHERE id = $1", [id]);
        res.json({ 
            success: true,
            trashed: true,
            message: `🗑️ Đã chuyển phiếu chi [${tx.code}] vào Thùng Rác (Lớp 1)! Khi nào rảnh Giám đốc sẽ duyệt xóa vĩnh viễn hoặc khôi phục lại.` 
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
                WHERE ${customerDebt.deliveredOrderWhereSql('o')}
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
                  AND ${customerDebt.activeDebtTxWhereSql('dt')}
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
            WHERE ${customerDebt.deliveredOrderWhereSql('o')}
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
        // Bù trừ FIFO ảo khi đọc (không sửa dữ liệu) để tiền khách chuyển chung được gạch vào khoản nợ / đơn cũ nhất.
        const unpaidMode = !from_date && !to_date;
        let fifo = null, hiddenPaidOrders = 0, leftoverCredit = 0;
        if (unpaidMode) {
            const rcv = await pool.query(`
                SELECT COALESCE(SUM(dt.amount), 0) AS received
                FROM debt_transactions dt
                WHERE dt.transaction_type = 'RECEIVE'
                  AND ${customerDebt.activeDebtTxWhereSql('dt')}
                  AND (
                    ($1::int > 0 AND (dt.customer_id = $1 OR dt.customer_name IN (SELECT name FROM customers WHERE id = $1) OR dt.customer_name IN (SELECT full_name FROM customers WHERE id = $1)))
                    OR ($2::text != '' AND (dt.customer_name = $2 OR dt.customer_name ILIKE $2))
                )`, [cId, cName]);
            const payTxRes = await pool.query(`
                SELECT dt.id, dt.amount, dt.created_at
                FROM debt_transactions dt
                WHERE dt.transaction_type = 'PAY'
                  AND ${customerDebt.activeDebtTxWhereSql('dt')}
                  AND (
                    ($1::int > 0 AND (dt.customer_id = $1 OR dt.customer_name IN (SELECT name FROM customers WHERE id = $1) OR dt.customer_name IN (SELECT full_name FROM customers WHERE id = $1)))
                    OR ($2::text != '' AND (dt.customer_name = $2 OR dt.customer_name ILIKE $2))
                )
                ORDER BY dt.created_at ASC`, [cId, cName]);
            const sumOrderPaid = ordersRes.rows.reduce((a, o) => {
                const tot = Math.round(parseFloat(o.total_amount) || 0);
                const dir = Math.min(tot, Math.max(0, Math.round(parseFloat(o.paid_amount) || 0)));
                return a + dir;
            }, 0);
            const settled = Math.max(sumOrderPaid, Math.round(parseFloat(rcv.rows[0].received) || 0));
            const fifoItems = [
                ...ordersRes.rows.map(o => ({
                    id: o.id,
                    item_key: 'ord_' + o.id,
                    created_at: o.created_at,
                    total_amount: o.total_amount,
                    paid_amount: o.paid_amount
                })),
                ...payTxRes.rows.map(t => ({
                    id: t.id,
                    item_key: 'tx_' + t.id,
                    created_at: t.created_at,
                    total_amount: t.amount,
                    paid_amount: 0
                }))
            ].sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || String(a.item_key).localeCompare(String(b.item_key)));
            fifo = erpSyncService.allocateFifo(fifoItems, settled);
            let allocated = 0;
            for (const fi of fifoItems) {
                const fv = fifo.get(fi.item_key);
                if (fv) allocated += fv.paid;
            }
            leftoverCredit = Math.max(0, Math.round(settled) - allocated);
        }

        // 3. Lấy chi tiết từng mặt hàng trong từng đơn
        for (const ord of ordersRes.rows) {
            let total = parseFloat(ord.total_amount || 0);
            let paid = parseFloat(ord.paid_amount || 0);
            let rem = parseFloat(ord.remaining || 0);
            if (fifo) {
                const f = fifo.get('ord_' + ord.id) || fifo.get(ord.id);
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

        // 4. LẤY CÁC GIAO DỊCH THU / NHẬN / ĐƯA TIỀN & NHẬT KÝ ĐIỀU CHỈNH GIÁ TỪ debt_transactions
        let txSql = `
            SELECT dt.id, dt.code, dt.transaction_type, dt.amount, dt.payment_method, dt.source_fund,
                   dt.order_id, dt.order_code, dt.notes, dt.created_by, dt.created_at
            FROM debt_transactions dt
            WHERE dt.transaction_type IN ('RECEIVE', 'PAY', 'PRICE_ADJUST')
              AND ${customerDebt.activeDebtTxWhereSql('dt')}
              AND (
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

        const priceAdjustedOrderIds = new Set();
        for (const t of txRes.rows) {
            if (t.order_id && t.transaction_type === 'RECEIVE') txOrderIds.add(t.order_id);
            if (t.order_id && t.transaction_type === 'PRICE_ADJUST') priceAdjustedOrderIds.add(t.order_id);
            const isPriceAdj = (t.transaction_type === 'PRICE_ADJUST');
            transactions.push({
                id: t.id,
                code: t.code,
                transaction_type: t.transaction_type, // 'RECEIVE' | 'PAY' | 'PRICE_ADJUST'
                amount: parseFloat(t.amount || 0),
                payment_method: t.payment_method || (isPriceAdj ? 'ĐIỀU CHỈNH GIÁ' : (t.transaction_type === 'RECEIVE' ? 'Chuyển Khoản' : 'Tiền Mặt')),
                source_fund: t.source_fund,
                order_id: t.order_id,
                order_code: t.order_code,
                notes: t.notes || (isPriceAdj ? 'Đã chỉnh giá đơn hoàn thành' : (t.transaction_type === 'RECEIVE' ? 'Khách thanh toán / chuyển khoản cọc' : 'Chi hoàn trả khách')),
                created_by: t.created_by,
                created_at: t.created_at,
                date: t.created_at,
                is_price_adjust: isPriceAdj
            });
        }
        // Gắn cờ price_adjusted cho các đơn hàng có điều chỉnh giá để sao kê hiển thị rõ
        for (const so of statementOrders) {
            if (priceAdjustedOrderIds.has(so.order_id)) {
                so.price_adjusted = true;
            }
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
            // Chỉ giữ giao dịch "dư" (ghi nợ/đưa tiền, dư nợ đầu kỳ) chưa được thanh toán hết theo FIFO & giữ nhật ký PRICE_ADJUST của các đơn đang hiển thị.
            const visibleOrderIdSet = new Set(statementOrders.map(o => o.order_id));
            for (let i = transactions.length - 1; i >= 0; i--) {
                const t = transactions[i];
                if (t.transaction_type === 'PRICE_ADJUST') {
                    if (t.order_id && visibleOrderIdSet.size > 0 && !visibleOrderIdSet.has(t.order_id)) {
                        transactions.splice(i, 1);
                    }
                    continue;
                }
                if (t.transaction_type !== 'PAY' || String(t.id).startsWith('cash_')) {
                    transactions.splice(i, 1);
                    continue;
                }
                const fTx = fifo ? fifo.get('tx_' + t.id) : null;
                if (fTx) {
                    if (fTx.remaining <= 0) {
                        transactions.splice(i, 1);
                    } else {
                        t.amount = fTx.remaining;
                    }
                }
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

        let sumReceiveTx = 0;
        for (const t of transactions) {
            if (t.transaction_type === 'RECEIVE') {
                sumReceiveTx += t.amount;
            } else if (t.transaction_type === 'PAY') {
                totalGross += t.amount;
            }
        }

        if (unpaidMode) {
            totalPaid = sumReceiveTx + statementOrders.reduce((s, ord) => s + parseFloat(ord.paid_amount || 0), 0);
        } else {
            const sumOrdersDirectPaid = statementOrders.reduce((s, ord) => s + parseFloat(ord.paid_amount || 0), 0);
            totalPaid = Math.max(sumReceiveTx, sumOrdersDirectPaid);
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
            const isPriceAdj = (t.transaction_type === 'PRICE_ADJUST');
            const isRec = (t.transaction_type === 'RECEIVE');
            ledger.push({
                entry_type: t.transaction_type,
                id: t.id,
                code: t.code,
                date: t.date,
                type_label: isPriceAdj ? 'Đã chỉnh giá (Đơn hoàn thành)' : (isRec ? 'Tôi đã nhận tiền' : 'Tôi đã đưa tiền'),
                notes: t.notes,
                payment_method: t.payment_method,
                source_fund: t.source_fund,
                created_by: t.created_by,
                items: [],
                debit: isPriceAdj ? 0 : (isRec ? 0 : t.amount),
                credit: isPriceAdj ? 0 : (isRec ? t.amount : 0),
                amount: t.amount,
                is_price_adjust: isPriceAdj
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
        const recPrefix = await resolveCompanyVoucherPrefix(client, 'THU', 'PT-');
        const code = recPrefix + Date.now().toString().slice(-6);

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
            // Thu nợ tổng thể: Trừ theo thứ tự đơn cũ nhất trước (FIFO) - chỉ các đơn đã giao / hoàn thành
            let orderQuery = `
                SELECT id, order_code, total_amount, paid_amount 
                FROM orders 
                WHERE status IN ('SHIPPED', 'COMPLETED')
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
// API BÁO CÁO THUẾ GTGT CHUẨN THÔNG TƯ 80/2021 (THÁNG / QUÝ / NĂM)
// ==========================================
const taxReportService = require('../services/taxReport.service');
const taxModulesService = require('../services/taxModules.service');
const taxInvoiceBomService = require('../services/taxInvoiceBom.service');
const holdingAnalyticsService = require('../services/holdingAnalytics.service');

router.get('/tax-summary', async (req, res) => {
    try {
        const result = await taxReportService.getTaxSummaryReport({
            period_type: req.query.period_type || '',
            period: req.query.period || ''
        }, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-summary] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// LƯU CẤU HÌNH & ĐIỀU CHỈNH KỲ THUẾ: [22], [37], [38], [39a], [40b], [42], THUẾ SUẤT TNDN & KHÓA KỲ
router.put('/tax-period-settings', async (req, res) => {
    try {
        await taxReportService.ensureTaxSchema(pool);
        const b = req.body || {};
        const periodKey = String(b.period_key || b.period || '').trim();
        if (!periodKey) return res.status(400).json({ success: false, error: 'Thiếu mã kỳ thuế (VD: 2026-Q4 hoặc 2026-12)!' });

        const curRes = await pool.query(`SELECT * FROM tax_period_settings WHERE period_key = $1 LIMIT 1`, [periodKey]);
        const cur = curRes.rows[0] || {};

        const numOrCur = (field, def = 0) => b[field] !== undefined ? Math.max(0, Math.round(parseFloat(b[field]) || 0)) : Math.max(0, Math.round(parseFloat(cur[field] ?? def) || 0));
        const carryIn = numOrCur('carry_forward_in', 0);
        const useManualCarry = b.use_manual_carry !== undefined ? Boolean(b.use_manual_carry) : Boolean(cur.use_manual_carry);
        const adj37 = numOrCur('adj_decrease_37', 0);
        const adj38 = numOrCur('adj_increase_38', 0);
        const tr39a = numOrCur('transfer_in_39a', 0);
        const off40b = numOrCur('project_offset_40b', 0);
        const ref42 = numOrCur('refund_request_42', 0);
        const adjNotes = b.adj_notes !== undefined ? String(b.adj_notes || '').trim() : String(cur.adj_notes || '');
        const citRate = b.cit_rate !== undefined ? Math.min(Math.max(parseFloat(b.cit_rate) || 20, 0), 50) : (parseFloat(cur.cit_rate) || 20);
        const citPriorLoss = numOrCur('cit_prior_loss_c3a', 0);
        const citPrepaid = numOrCur('cit_prepaid_e', 0);
        const isLocked = b.is_locked !== undefined ? Boolean(b.is_locked) : Boolean(cur.is_locked);
        const notes = b.notes !== undefined ? String(b.notes || '').trim() : String(cur.notes || '');
        const actor = String(req.user?.full_name || req.user?.username || 'Kế toán trưởng');

        const { rows } = await pool.query(`
            INSERT INTO tax_period_settings (
                period_key, carry_forward_in, use_manual_carry,
                adj_decrease_37, adj_increase_38, transfer_in_39a, project_offset_40b, refund_request_42, adj_notes,
                cit_rate, cit_prior_loss_c3a, cit_prepaid_e, is_locked, notes, updated_by, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW())
            ON CONFLICT (period_key) DO UPDATE SET
                carry_forward_in = EXCLUDED.carry_forward_in,
                use_manual_carry = EXCLUDED.use_manual_carry,
                adj_decrease_37 = EXCLUDED.adj_decrease_37,
                adj_increase_38 = EXCLUDED.adj_increase_38,
                transfer_in_39a = EXCLUDED.transfer_in_39a,
                project_offset_40b = EXCLUDED.project_offset_40b,
                refund_request_42 = EXCLUDED.refund_request_42,
                adj_notes = EXCLUDED.adj_notes,
                cit_rate = EXCLUDED.cit_rate,
                cit_prior_loss_c3a = EXCLUDED.cit_prior_loss_c3a,
                cit_prepaid_e = EXCLUDED.cit_prepaid_e,
                is_locked = EXCLUDED.is_locked,
                notes = EXCLUDED.notes,
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()
            RETURNING *
        `, [periodKey, carryIn, useManualCarry, adj37, adj38, tr39a, off40b, ref42, adjNotes, citRate, citPriorLoss, citPrepaid, isLocked, notes, actor]);

        res.json({
            success: true,
            data: rows[0],
            message: `✅ Đã lưu điều chỉnh chỉ tiêu tờ khai kỳ ${periodKey}!`
        });
    } catch (err) {
        console.error('[Accounting PUT /tax-period-settings] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// BÀN ĐỐI SOÁT & GÁN NỐI ĐƠN HÀNG <-> HÓA ĐƠN VININVOICE
router.get('/tax-reconciliation', async (req, res) => {
    try {
        const result = await taxReportService.getOrderInvoiceReconciliation({
            period_type: req.query.period_type || '',
            period: req.query.period || ''
        }, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-reconciliation] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tax-reconciliation/link', async (req, res) => {
    try {
        const result = await taxReportService.linkOrderToInvoice(req.body || {}, req.user, pool);
        res.json(result);
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.delete('/tax-reconciliation/link', async (req, res) => {
    try {
        const result = await taxReportService.unlinkOrderFromInvoice(req.body || req.query || {}, pool);
        res.json(result);
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/tax-reconciliation/auto-match', async (req, res) => {
    try {
        const result = await taxReportService.autoMatchHighConfidence(req.body || {}, req.user, pool);
        res.json(result);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tax-reconciliation/approve-batch', async (req, res) => {
    try {
        const result = await taxReportService.approveMatchBatch(req.body || {}, req.user, pool);
        res.json(result);
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/tax-reconciliation/order-exception', async (req, res) => {
    try {
        const result = await taxReportService.setOrderTaxException(req.body || {}, req.user, pool);
        res.json(result);
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/tax-reconciliation/standalone-invoice', async (req, res) => {
    try {
        const result = await taxReportService.markInvoiceStandalone(req.body || {}, req.user, pool);
        res.json(result);
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// QUY TẮC XUẤT HÓA ĐƠN DOANH NGHIỆP VN (BOM BÓC TÁCH TỦ ĐIỆN & HÀNG KHÔNG XUẤT HÓA ĐƠN: PHÍ SHIP / ĐỒ TỰ CHẾ)
router.get('/tax-bom-rules', async (req, res) => {
    try {
        const rules = await taxInvoiceBomService.listRules(pool);
        res.json({ success: true, data: rules });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tax-bom-rules', async (req, res) => {
    try {
        const actor = req.user?.full_name || req.user?.username || 'KeToan';
        const saved = await taxInvoiceBomService.saveRule(pool, req.body || {}, actor);
        res.json({ success: true, data: saved, message: `✅ Đã lưu quy tắc "${saved.title}"!` });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.delete('/tax-bom-rules/:id', async (req, res) => {
    try {
        await taxInvoiceBomService.deleteRule(pool, req.params.id);
        res.json({ success: true, message: '🗑️ Đã xóa quy tắc xuất hóa đơn!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tax-bom-rules/simulate', async (req, res) => {
    try {
        const b = req.body || {};
        const rules = await taxInvoiceBomService.listRules(pool, { activeOnly: true });
        const result = taxInvoiceBomService.transformItemsWithRules(
            Array.isArray(b.items) ? b.items : [],
            rules,
            { shippingFee: Number(b.shipping_fee) || 0 }
        );
        res.json({ success: true, data: result });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// PHÂN LOẠI CHI PHÍ HỢP LỆ (CÓ HĐ VAT) vs KHÔNG HỢP LỆ & PHƯƠNG ÁN XỬ LÝ KẾ TOÁN
router.get('/tax-expense-compliance', async (req, res) => {
    try {
        const result = await taxReportService.getExpenseComplianceReport({
            period_type: req.query.period_type || '',
            period: req.query.period || ''
        }, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-expense-compliance] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tax-expense-compliance/resolve', async (req, res) => {
    try {
        const result = await taxReportService.setExpenseTaxResolution(req.body || {}, req.user, pool);
        res.json(result);
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// CÁC MODULE CON MỚI: PRE-FLIGHT AUDIT, TNCN 05/KK, KHO THUẾ TK156, CÔNG NỢ 131/331, SỔ QUỸ 111/112
router.get('/tax-preflight', async (req, res) => {
    try {
        const result = await taxModulesService.getTaxPreflightAudit({
            period_type: req.query.period_type || '',
            period: req.query.period || ''
        }, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-preflight] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/tax-pit-payroll', async (req, res) => {
    try {
        const result = await taxModulesService.getTaxPitPayrollReport({
            period_type: req.query.period_type || '',
            period: req.query.period || ''
        }, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-pit-payroll] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/tax-inventory-156', async (req, res) => {
    try {
        const result = await taxModulesService.getTaxInventoryCogsReport({
            period_type: req.query.period_type || '',
            period: req.query.period || ''
        }, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-inventory-156] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/tax-debt-131-331', async (req, res) => {
    try {
        const result = await taxModulesService.getTaxDebtLedgerReport({
            period_type: req.query.period_type || '',
            period: req.query.period || ''
        }, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-debt-131-331] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/tax-cash-111-112', async (req, res) => {
    try {
        const result = await taxModulesService.getTaxCashBankReport({
            period_type: req.query.period_type || '',
            period: req.query.period || ''
        }, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-cash-111-112] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// XUẤT FILE XML TỜ KHAI 01/GTGT CHUẨN HTKK TỔNG CỤC THUẾ (NẠP THẲNG VÀO PHẦN MỀM HTKK!)
router.get('/tax-export-xml', async (req, res) => {
    try {
        const q = { period_type: req.query.period_type || '', period: req.query.period || '' };
        const taxData = await taxReportService.getTaxSummaryReport(q, pool);
        const xmlBuf = taxModulesService.buildHtkk01GtgtXml(taxData);
        const mst = String(taxData.company?.tax_code || req.company?.code || 'HQ').replace(/[^0-9A-Za-z_-]/g, '');
        const fname = `01_GTGT_${mst}_${taxData.period || 'all'}.xml`;
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
        res.send(xmlBuf);
    } catch (err) {
        console.error('[Accounting /tax-export-xml] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// XUẤT TRỌN BỘ HỒ SƠ THUẾ (.ZIP ĐỒNG NHẤT 100% VỚI TỜ KHAI HTKK + XML + 12 SHEET EXCEL + CSV SỔ SÁCH)
router.get('/tax-export-zip', async (req, res) => {
    try {
        const compCode = String(req.company?.code || 'HQ').toUpperCase();
        const result = await holdingAnalyticsService.buildTaxVaultZip({
            companyCode: compCode,
            period_type: req.query.period_type || 'quarter',
            period: req.query.period || ''
        });
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
        res.setHeader('Content-Length', result.buffer.length);
        res.send(result.buffer);
    } catch (err) {
        console.error('[Accounting /tax-export-zip] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// XUẤT FILE EXCEL CHUẨN KẾ TOÁN THUẾ & HTKK TRỌN BỘ 12 SHEET (.XLSX — ĐỦ 100% DÒNG KHÔNG CẮT 200!)
router.get('/tax-export-xlsx', async (req, res) => {
    try {
        const q = { period_type: req.query.period_type || '', period: req.query.period || '' };
        const [taxData, pnlData, recData, compData, pitData, invData, debtData, cashData] = await Promise.all([
            taxReportService.getTaxSummaryReport(q, pool),
            taxReportService.getDualBookFinancialStatement(q, pool),
            taxReportService.getOrderInvoiceReconciliation({ ...q, export_all: true }, pool),
            taxReportService.getExpenseComplianceReport(q, pool),
            taxModulesService.getTaxPitPayrollReport(q, pool),
            taxModulesService.getTaxInventoryCogsReport(q, pool),
            taxModulesService.getTaxDebtLedgerReport(q, pool),
            taxModulesService.getTaxCashBankReport(q, pool)
        ]);
        const preflightData = await taxModulesService.getTaxPreflightAudit(q, pool, {
            taxData, pnlData, recData, compData, pitData, invData, debtData, cashData
        });
        const buf = taxModulesService.buildFullTaxExcelWorkbook({
            taxData, pnlData, recData, compData, pitData, invData, debtData, cashData, preflightData
        });
        const compCode = String(req.company?.code || 'HQ').toUpperCase();
        const fname = `BaoCaoThue_HTKK_${compCode}_${taxData.period || 'all'}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
        res.send(buf);
    } catch (err) {
        console.error('[Accounting /tax-export-xlsx] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// API BÁO CÁO TÀI CHÍNH 2 SỔ (SỔ THUẾ vs QUẢN TRỊ) & THUẾ TNDN
// Đã loại trừ hoàn toàn tiền trả NCC & hoàn cọc khách khỏi chi phí vận hành!
// ==========================================
router.get('/financial-statement', async (req, res) => {
    try {
        const result = await taxReportService.getDualBookFinancialStatement({
            period_type: req.query.period_type || '',
            period: req.query.period || ''
        }, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /financial-statement] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// API KHO DỮ LIỆU KẾ TOÁN & THUẾ LỊCH SỬ (2019 -> NAY)
// Hỗ trợ nạp hàng loạt XML HTKK/eTax (tự bóc chỉ tiêu), PDF, Excel, nhập tay & so sánh đa năm!
// ==========================================
router.get('/tax-history', async (req, res) => {
    try {
        const result = await taxHistoryService.getHistoricalOverview({
            start_year: req.query.start_year || 2019
        }, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-history] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tax-history/upload', uploadTaxArchive.array('files', 50), async (req, res) => {
    try {
        const files = req.files || [];
        if (!files.length) return res.status(400).json({ success: false, error: 'Chưa chọn tệp nào để tải lên!' });
        const result = await taxHistoryService.ingestUploadedFiles(files, req.body || {}, req.user, pool);
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-history/upload] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tax-history/save', uploadTaxArchive.single('file'), async (req, res) => {
    try {
        const payload = { ...(req.body || {}) };
        if (req.file) {
            payload.file_url = `/uploads/tax-archive/${path.basename(req.file.path)}`;
            payload.file_name = Buffer.from(req.file.originalname || req.file.filename, 'latin1').toString('utf8');
            payload.file_size = req.file.size || 0;
            const ext = path.extname(payload.file_name).toLowerCase();
            if (!payload.source_format || payload.source_format === 'MANUAL') {
                payload.source_format = ext === '.xml' ? 'XML_HTKK' : (ext === '.pdf' ? 'PDF' : (ext === '.xlsx' || ext === '.xls' ? 'EXCEL' : 'FILE'));
            }
        }
        const saved = await taxHistoryService.upsertFiling(payload, req.user, pool);
        res.json({ success: true, record: saved, message: '✅ Đã lưu hồ sơ kế toán lịch sử thành công!' });
    } catch (err) {
        console.error('[Accounting /tax-history/save] Error:', err);
        res.status(400).json({ success: false, error: err.message });
    }
});

router.put('/tax-history/:id', uploadTaxArchive.single('file'), async (req, res) => {
    try {
        const payload = { ...(req.body || {}), id: Number(req.params.id) };
        if (req.file) {
            payload.file_url = `/uploads/tax-archive/${path.basename(req.file.path)}`;
            payload.file_name = Buffer.from(req.file.originalname || req.file.filename, 'latin1').toString('utf8');
            payload.file_size = req.file.size || 0;
        }
        const saved = await taxHistoryService.upsertFiling(payload, req.user, pool);
        if (!saved) return res.status(404).json({ success: false, error: 'Không tìm thấy hồ sơ cần sửa.' });
        res.json({ success: true, record: saved, message: '✅ Đã cập nhật số liệu hồ sơ lịch sử!' });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.delete('/tax-history/:id', async (req, res) => {
    try {
        const deleted = await taxHistoryService.deleteFiling(Number(req.params.id), pool);
        if (!deleted) return res.status(404).json({ success: false, error: 'Không tìm thấy hồ sơ cần xóa.' });
        res.json({ success: true, message: '🗑️ Đã xóa hồ sơ lịch sử.' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/tax-history/template-xlsx', async (req, res) => {
    try {
        const buf = taxHistoryService.buildHistoryTemplateWorkbook();
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="Mau_Nhap_KeToan_LichSu_2019_Nay.xlsx"');
        res.send(buf);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tax-history/import-xlsx', uploadTaxArchive.single('file'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ success: false, error: 'Chưa chọn file Excel mẫu!' });
        const result = await taxHistoryService.importHistoryExcel(req.file.path, req.user, pool);
        try { fs.unlinkSync(req.file.path); } catch (_) {}
        res.json(result);
    } catch (err) {
        console.error('[Accounting /tax-history/import-xlsx] Error:', err);
        res.status(400).json({ success: false, error: err.message });
    }
});

router.get('/tax-history/export-xlsx', async (req, res) => {
    try {
        const overview = await taxHistoryService.getHistoricalOverview({ start_year: req.query.start_year || 2019 }, pool);
        const buf = taxHistoryService.buildMultiYearExcelWorkbook(overview);
        const compCode = String(req.company?.code || 'HQ').toUpperCase();
        const fname = `BaoCao_KeToan_DaNam_${compCode}_${overview.founding_year}_${overview.current_year}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
        res.send(buf);
    } catch (err) {
        console.error('[Accounting /tax-history/export-xlsx] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tax-history/apply-carry-22', async (req, res) => {
    try {
        const { target_period_key, amount, source_title } = req.body || {};
        if (!target_period_key) return res.status(400).json({ success: false, error: 'Thiếu kỳ mục tiêu!' });
        await taxReportService.ensureTaxSchema(pool);
        const updatedBy = (req.user && (req.user.full_name || req.user.username)) || 'Kế toán';
        const val = Math.max(0, Number(amount) || 0);
        await pool.query(`
            INSERT INTO tax_period_settings (period_key, carry_forward_in, use_manual_carry, adj_notes, updated_by, updated_at)
            VALUES ($1, $2, TRUE, $3, $4, NOW())
            ON CONFLICT (period_key) DO UPDATE SET
                carry_forward_in = EXCLUDED.carry_forward_in,
                use_manual_carry = TRUE,
                adj_notes = COALESCE(NULLIF(tax_period_settings.adj_notes, ''), EXCLUDED.adj_notes),
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()
        `, [String(target_period_key).trim(), val, `Kết chuyển [43] từ ${source_title || 'hồ sơ lịch sử'}`, updatedBy]);
        res.json({ success: true, message: `✅ Đã kết chuyển ${val.toLocaleString('vi-VN')} đ vào chỉ tiêu [22] kỳ ${target_period_key}!` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;