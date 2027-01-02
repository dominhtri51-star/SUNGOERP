const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const pool = require('../config/database');
const trashBin = require('../services/trashBin.service');

const paymentsDbFile = path.join(__dirname, '../data/payments.json');
const suppliersDbFile = path.join(__dirname, '../data/suppliers.json');
const purchasesDbFile = path.join(__dirname, '../data/purchases.json');

function isSubsidiaryContext() {
    try {
        const ctx = pool && typeof pool.getCompanyContext === 'function' ? pool.getCompanyContext() : null;
        return Boolean(ctx && ctx.code && String(ctx.code).toUpperCase() !== 'HQ');
    } catch (_) { return false; }
}

function readJSON(file) {
    if (isSubsidiaryContext()) return [];
    try { 
        if (!fs.existsSync(file)) return [];
        return JSON.parse(fs.readFileSync(file, 'utf8')); 
    } catch(e) { return []; }
}

function writeJSON(file, data) {
    if (isSubsidiaryContext()) return;
    try { fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8'); } catch(e) {}
}

// Chỉ ghi nhận nợ phải trả NCC (TK 331) khi hàng đã nhập kho (tồn kho tăng). PO chờ duyệt / đợi giao / đang vận chuyển / đã hủy chưa tính.
const PO_COUNTED_STATUS = 'Hoàn Tất Nhập Kho';

async function getSuppliersData() {
    try {
        if (pool && typeof pool.query === 'function') {
            const res = await pool.query("SELECT * FROM suppliers ORDER BY id DESC");
            if (res.rows.length > 0) return res.rows;
        }
    } catch(e) {}
    return readJSON(suppliersDbFile);
}

async function getPurchasesData() {
    try {
        if (pool && typeof pool.query === 'function') {
            const res = await pool.query("SELECT * FROM purchases ORDER BY id DESC");
            if (res.rows.length > 0) return res.rows;
        }
    } catch(e) {}
    return readJSON(purchasesDbFile);
}

async function getPaymentsData() {
    try {
        if (pool && typeof pool.query === 'function') {
            const [spRes, ctRes, trashRes, supRes] = await Promise.all([
                pool.query("SELECT * FROM supplier_payments ORDER BY id DESC"),
                pool.query("SELECT * FROM cash_transactions WHERE type = 'CHI' ORDER BY id DESC").catch(() => ({ rows: [] })),
                pool.query("SELECT item_code, status FROM system_trash_bin WHERE entity_type = 'CASH_OUT' AND status IN ('TRASHED', 'PURGED')").catch(() => ({ rows: [] })),
                pool.query("SELECT id, name FROM suppliers").catch(() => ({ rows: [] }))
            ]);

            const ctByCode = new Map();
            for (const ct of (ctRes.rows || [])) {
                if (ct.code && !ctByCode.has(ct.code)) {
                    ctByCode.set(ct.code, ct);
                }
            }

            // Loại trừ các phiếu chi đã được xóa vào Thùng Rác từ Sổ Chi / Sổ Quỹ
            const deletedCodes = new Set();
            for (const tr of (trashRes.rows || [])) {
                if (tr.item_code && !ctByCode.has(tr.item_code)) {
                    deletedCodes.add(tr.item_code);
                }
            }

            const suppliers = supRes.rows || [];
            const findSupplierByName = (name) => {
                if (!name) return null;
                const norm = String(name).trim().toLowerCase();
                return suppliers.find(s => (s.name || '').trim().toLowerCase() === norm) || null;
            };

            const seenCodes = new Set();
            const reconciled = [];

            for (const sp of (spRes.rows || [])) {
                const code = sp.payment_code;
                if (code && deletedCodes.has(code)) {
                    continue;
                }
                if (code) seenCodes.add(code);

                const ct = code ? ctByCode.get(code) : null;
                if (ct) {
                    const updatedName = (ct.target_name || sp.supplier_name || '').trim();
                    let updatedSupId = sp.supplier_id;
                    if (updatedName && updatedName.toLowerCase() !== (sp.supplier_name || '').trim().toLowerCase()) {
                        const matchedSup = findSupplierByName(updatedName);
                        if (matchedSup) updatedSupId = matchedSup.id;
                    }
                    reconciled.push({
                        ...sp,
                        supplier_id: updatedSupId,
                        supplier_name: updatedName || sp.supplier_name,
                        amount: parseFloat(ct.amount !== undefined && ct.amount !== null ? ct.amount : sp.amount) || 0,
                        payment_method: ct.payment_method || sp.payment_method,
                        note: (ct.notes !== undefined && ct.notes !== null && ct.notes !== '') ? ct.notes : sp.note
                    });
                } else {
                    reconciled.push({
                        ...sp,
                        amount: parseFloat(sp.amount) || 0
                    });
                }
            }

            // Bổ sung các phiếu chi trả Nhà Cung Cấp được lập trực tiếp từ Sổ Chi / Sổ Quỹ (nếu chưa có trong supplier_payments)
            for (const ct of (ctRes.rows || [])) {
                if (!ct.code || seenCodes.has(ct.code)) continue;
                const isSupplierCat =
                    ct.cost_type === 'COGS' ||
                    ct.cost_type === 'SUPPLIER' ||
                    (ct.category && /nhà cung cấp|vật tư/i.test(ct.category));
                if (!isSupplierCat) continue;
                const matchedSup = findSupplierByName(ct.target_name);
                if (!matchedSup) continue;
                seenCodes.add(ct.code);
                reconciled.push({
                    id: -Number(ct.id),
                    payment_code: ct.code,
                    supplier_id: matchedSup.id,
                    supplier_name: matchedSup.name,
                    amount: parseFloat(ct.amount) || 0,
                    payment_method: ct.payment_method || 'Chuyển Khoản (UNC)',
                    bank_account: '',
                    bank_name: '',
                    account_holder: matchedSup.name,
                    note: ct.notes || '',
                    attachment_url: ct.attachment_url || '',
                    status: 'Đã Thanh Toán',
                    created_at: ct.created_at
                });
            }

            return reconciled;
        }
    } catch(e) {
        console.warn("getPaymentsData error:", e.message);
    }
    return readJSON(paymentsDbFile);
}

// 1. [GET] /api/payments/supplier-debts: Thống kê tổng hợp & Dư nợ từng Nhà Cung Cấp (TK 331)
router.get('/supplier-debts', async (req, res) => {
    try {
        const suppliers = await getSuppliersData();
        const purchases = await getPurchasesData();
        const payments = await getPaymentsData();

        let totalPayableAll = 0;
        let totalPaidMonth = 0;
        let pendingCount = 0;

        const currentMonth = new Date().getMonth();
        const currentYear = new Date().getFullYear();

        // Tính các khoản chi trong tháng
        payments.forEach(p => {
            if (p.status === 'Chờ Duyệt') pendingCount++;
            if (p.status === 'Đã Thanh Toán' && p.created_at) {
                const d = new Date(p.created_at);
                if (d.getMonth() === currentMonth && d.getFullYear() === currentYear) {
                    totalPaidMonth += parseFloat(p.amount || 0);
                }
            }
        });

        // Tính nợ cho từng Nhà Cung Cấp
        const supplierDebts = suppliers.map(s => {
            // Tổng tiền hàng của các PO đã hoàn tất nhập kho
            const supPurchases = purchases.filter(po => 
                (Number(po.supplier_id) === Number(s.id) || (po.supplier_name && po.supplier_name.toLowerCase() === (s.name || '').toLowerCase())) &&
                po.status === PO_COUNTED_STATUS
            );
            const totalPurchased = supPurchases.reduce((sum, po) => sum + parseFloat(po.items_amount || po.total_amount || 0), 0);

            // Tổng tiền đã thanh toán (chỉ tính phiếu 'Đã Thanh Toán')
            const supPayments = payments.filter(p => 
                (Number(p.supplier_id) === Number(s.id) || (p.supplier_name && p.supplier_name.toLowerCase() === (s.name || '').toLowerCase())) &&
                p.status === 'Đã Thanh Toán'
            );
            const totalPaid = supPayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);

            // Dư nợ hiện tại (Bao gồm nợ đầu kỳ khi chưa có phần mềm)
            const openingDebt = parseFloat(s.opening_debt || 0);
            const currentDebt = Math.max(0, openingDebt + totalPurchased - totalPaid);
            totalPayableAll += currentDebt;

            // Đếm số đơn PO và số lần thanh toán
            const pendingPaymentsCount = payments.filter(p => 
                (Number(p.supplier_id) === Number(s.id) || (p.supplier_name && p.supplier_name.toLowerCase() === (s.name || '').toLowerCase())) &&
                p.status === 'Chờ Duyệt'
            ).length;

            return {
                id: s.id,
                supplier_code: s.supplier_code || `NCC${s.id}`,
                name: s.name,
                phone: s.phone || '',
                email: s.email || '',
                tax_code: s.tax_code || '',
                address: s.address || '',
                credit_limit: parseFloat(s.credit_limit || 0),
                debt_days: parseInt(s.debt_days || 30),
                advance_pct: parseInt(s.advance_pct || 0),
                remain_pct: parseInt(s.remain_pct || 100),
                bank_account: s.bank_account || '',
                bank_name: s.bank_name || '',
                account_holder: s.account_holder || s.name,
                opening_debt: openingDebt,
                opening_debt_date: s.opening_debt_date || null,
                opening_debt_note: s.opening_debt_note || '',
                total_purchased: totalPurchased,
                total_paid: totalPaid,
                current_debt: currentDebt,
                pending_payments_count: pendingPaymentsCount,
                orders_count: supPurchases.length,
                payments_count: supPayments.length
            };
        });

        // Sắp xếp nhà cung cấp nợ nhiều nhất lên đầu
        supplierDebts.sort((a, b) => b.current_debt - a.current_debt);

        const suppliersInDebtCount = supplierDebts.filter(s => s.current_debt > 0).length;

        res.json({
            success: true,
            summary: {
                total_payable: totalPayableAll,
                total_paid_month: totalPaidMonth,
                pending_approvals: pendingCount,
                suppliers_in_debt_count: suppliersInDebtCount,
                total_suppliers: suppliers.length
            },
            data: supplierDebts
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// 2. [GET] /api/payments/supplier/:id/statement: Sao kê lịch sử Mua hàng (PO) & Thanh toán (UNC) của 1 NCC
router.get('/supplier/:id/statement', async (req, res) => {
    try {
        const supId = parseInt(req.params.id);
        const { from_date, to_date } = req.query;
        const suppliers = await getSuppliersData();
        const purchases = await getPurchasesData();
        const payments = await getPaymentsData();

        const supplier = suppliers.find(s => Number(s.id) === Number(supId));
        if (!supplier) return res.status(404).json({ success: false, error: 'Không tìm thấy Nhà Cung Cấp' });

        const supPurchases = purchases.filter(po => 
            (Number(po.supplier_id) === Number(supId) || (po.supplier_name && po.supplier_name.toLowerCase() === supplier.name.toLowerCase()))
        );

        const supPayments = payments.filter(p => 
            (Number(p.supplier_id) === Number(supId) || (p.supplier_name && p.supplier_name.toLowerCase() === supplier.name.toLowerCase()))
        );

        const rawOpeningDebt = parseFloat(supplier.opening_debt || 0);
        let validPurchases = supPurchases.filter(po => po.status === PO_COUNTED_STATUS);
        let validPayments = supPayments.filter(p => p.status === 'Đã Thanh Toán');

        let periodOpeningDebt = rawOpeningDebt;

        if (from_date) {
            const fromTime = new Date(from_date).setHours(0, 0, 0, 0);
            // Tính số phát sinh trước kỳ đối chiếu để tính số dư đầu kỳ chính xác
            const prePurchases = validPurchases.filter(po => new Date(po.created_at || po.receive_date || Date.now()).getTime() < fromTime);
            const prePoTotal = prePurchases.reduce((sum, po) => sum + parseFloat(po.items_amount || po.total_amount || 0), 0);

            const prePayments = validPayments.filter(p => new Date(p.created_at || Date.now()).getTime() < fromTime);
            const prePayTotal = prePayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);

            periodOpeningDebt = rawOpeningDebt + prePoTotal - prePayTotal;

            validPurchases = validPurchases.filter(po => new Date(po.created_at || po.receive_date || Date.now()).getTime() >= fromTime);
            validPayments = validPayments.filter(p => new Date(p.created_at || Date.now()).getTime() >= fromTime);
        }

        if (to_date) {
            const toTime = new Date(to_date).setHours(23, 59, 59, 999);
            validPurchases = validPurchases.filter(po => new Date(po.created_at || po.receive_date || Date.now()).getTime() <= toTime);
            validPayments = validPayments.filter(p => new Date(p.created_at || Date.now()).getTime() <= toTime);
        }

        const totalPurchasedPeriod = validPurchases.reduce((sum, po) => sum + parseFloat(po.items_amount || po.total_amount || 0), 0);
        const totalPaidPeriod = validPayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);
        const closingDebt = periodOpeningDebt + totalPurchasedPeriod - totalPaidPeriod;

        // Tổng toàn bộ thời gian (All-time)
        const allPurchased = supPurchases.filter(po => po.status === PO_COUNTED_STATUS).reduce((sum, po) => sum + parseFloat(po.items_amount || po.total_amount || 0), 0);
        const allPaid = supPayments.filter(p => p.status === 'Đã Thanh Toán').reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);
        const allCurrentDebt = Math.max(0, rawOpeningDebt + allPurchased - allPaid);

        res.json({
            success: true,
            supplier: {
                ...supplier,
                opening_debt: rawOpeningDebt,
                period_opening_debt: periodOpeningDebt,
                period_purchased: totalPurchasedPeriod,
                period_paid: totalPaidPeriod,
                period_closing_debt: closingDebt,
                total_purchased: allPurchased,
                total_paid: allPaid,
                current_debt: allCurrentDebt
            },
            purchases: validPurchases,
            payments: validPayments
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// 3. [GET] /api/payments & /api/payments/history: Danh sách Phiếu chi / UNC
const handleListPayments = async (req, res) => {
    try {
        const { status, supplier_id } = req.query;
        let data = await getPaymentsData();
        
        if (status && status !== 'ALL') {
            data = data.filter(p => p.status === status);
        }
        if (supplier_id) {
            data = data.filter(p => Number(p.supplier_id) === parseInt(supplier_id));
        }
        
        res.json({ success: true, data });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
};
router.get('/', handleListPayments);
router.get('/history', handleListPayments);

// Helper chuẩn hóa Ngày giao dịch (YYYY-MM-DD -> timestamp giờ VN, giữ đúng ngày không bị lệch múi giờ)
function resolvePaymentTimestamp(paymentDateRaw) {
    if (!paymentDateRaw) return null;
    const str = String(paymentDateRaw).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
    const vnNow = new Date(Date.now() + 7 * 3600 * 1000);
    const todayVn = `${vnNow.getUTCFullYear()}-${String(vnNow.getUTCMonth() + 1).padStart(2, '0')}-${String(vnNow.getUTCDate()).padStart(2, '0')}`;
    if (str === todayVn) return null; // Hôm nay -> dùng NOW() giữ đúng giờ phút hiện tại
    return `${str} 12:00:00`;
}

// 4. [POST] /api/payments: Tạo Phiếu chi / UNC mới
router.post('/', async (req, res) => {
    try {
        const payload = req.body;
        const paymentCode = payload.payment_code || ('UNC-' + Math.floor(100000 + Math.random() * 900000));
        const supplierId = payload.supplier_id ? parseInt(payload.supplier_id) : null;
        const supplierName = payload.supplier_name || 'Nhà Cung Cấp';
        const amount = parseFloat(payload.amount || 0);
        const paymentMethod = payload.payment_method || 'Chuyển Khoản (UNC)';
        const bankAccount = payload.bank_account || '';
        const bankName = payload.bank_name || '';
        const accountHolder = payload.account_holder || payload.supplier_name || '';
        const note = payload.note || '';
        const attachmentUrl = payload.attachment_url ? String(payload.attachment_url).trim() : '';
        const customCreatedAt = resolvePaymentTimestamp(payload.payment_date);
        const isAutoApprove = payload.auto_approve === true;
        const status = isAutoApprove ? 'Đã Thanh Toán' : 'Chờ Duyệt';

        let newPayment = null;

        if (pool && typeof pool.query === 'function') {
            try {
                await pool.query(`ALTER TABLE supplier_payments ADD COLUMN IF NOT EXISTS attachment_url TEXT`).catch(() => {});
                const query = `
                    INSERT INTO supplier_payments (
                        payment_code, supplier_id, supplier_name, amount, payment_method,
                        bank_account, bank_name, account_holder, note, status, created_at, updated_at, attachment_url
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamp, NOW()), NOW(), $12)
                    RETURNING *
                `;
                const result = await pool.query(query, [
                    paymentCode, supplierId, supplierName, amount, paymentMethod,
                    bankAccount, bankName, accountHolder, note, status, customCreatedAt, attachmentUrl
                ]);
                newPayment = result.rows[0];
            } catch (dbErr) {
                console.error("Lỗi insert DB supplier_payments:", dbErr.message);
            }
        }

        let data = readJSON(paymentsDbFile);
        const newId = data.length > 0 ? Math.max(...data.map(d => d.id || 0)) + 1 : 1;
        if (!newPayment) {
            newPayment = {
                id: newId,
                payment_code: paymentCode,
                supplier_id: supplierId,
                supplier_name: supplierName,
                amount: amount,
                payment_method: paymentMethod,
                bank_account: bankAccount,
                bank_name: bankName,
                account_holder: accountHolder,
                note: note,
                attachment_url: attachmentUrl,
                status: status,
                created_at: customCreatedAt ? new Date(customCreatedAt.replace(' ', 'T') + '+07:00').toISOString() : new Date().toISOString()
            };
        }
        data.unshift(newPayment);
        writeJSON(paymentsDbFile, data);

        // Nếu auto approve hoặc tạo xong duyệt ngay, ghi đồng bộ vào cash_transactions (đúng ngày giao dịch + chứng từ đính kèm)
        if (isAutoApprove && pool && typeof pool.query === 'function') {
            try {
                await pool.query(`
                    INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, notes, category, cost_type, created_at, attachment_url)
                    VALUES ($1, 'CHI', $2, $3, $4, $5, 'Thanh toán Nhà Cung Cấp / Vật tư', 'SUPPLIER', COALESCE($6::timestamp, NOW()), $7)
                `, [newPayment.payment_code, newPayment.supplier_name, newPayment.amount, newPayment.payment_method, newPayment.note || 'Thanh toán NCC ' + newPayment.supplier_name, newPayment.created_at || customCreatedAt, newPayment.attachment_url || attachmentUrl || '']);
            } catch (sqlErr) {
                console.error("Lỗi đồng bộ Sổ Quỹ:", sqlErr.message);
            }
        }

        res.status(201).json({ 
            success: true, 
            message: `✅ Đã lập ${newPayment.payment_code} thành công!`,
            data: newPayment 
        });
    } catch (e) { 
        res.status(500).json({ success: false, error: e.message }); 
    }
});

// 5. [PUT] /api/payments/:id/status: Duyệt Chi / Hủy Phiếu
router.put('/:id/status', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        const targetStatus = req.body.status; // 'Đã Thanh Toán' hoặc 'Đã Hủy'

        let dbRow = null;
        if (pool && typeof pool.query === 'function') {
            try {
                const upRes = await pool.query(
                    "UPDATE supplier_payments SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *",
                    [targetStatus, id]
                );
                if (upRes.rows.length > 0) dbRow = upRes.rows[0];
            } catch(e) {}
        }

        let data = readJSON(paymentsDbFile);
        const index = data.findIndex(x => Number(x.id) === Number(id));
        if (index !== -1) {
            data[index].status = targetStatus;
            data[index].updated_at = new Date().toISOString();
            writeJSON(paymentsDbFile, data);
            if (!dbRow) dbRow = data[index];
        }

        if (dbRow) {
            // Khi duyệt chi (Đã Thanh Toán), đồng bộ ghi 1 dòng CHI vào Sổ Quỹ (cash_transactions)
            if (targetStatus === 'Đã Thanh Toán' && pool && typeof pool.query === 'function') {
                try {
                    const checkExist = await pool.query("SELECT id FROM cash_transactions WHERE code = $1", [dbRow.payment_code]);
                    if (checkExist.rows.length === 0) {
                        await pool.query(`
                            INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, notes, category, cost_type, created_at, attachment_url)
                            VALUES ($1, 'CHI', $2, $3, $4, $5, 'Thanh toán Nhà Cung Cấp / Vật tư', 'SUPPLIER', COALESCE($6::timestamp, NOW()), $7)
                        `, [dbRow.payment_code, dbRow.supplier_name, dbRow.amount, dbRow.payment_method || 'Chuyển Khoản', dbRow.note || 'Thanh toán tiền hàng NCC ' + dbRow.supplier_name, dbRow.created_at || null, dbRow.attachment_url || '']);
                    }
                } catch (sqlErr) {
                    console.error("Lỗi ghi Sổ Quỹ khi duyệt chi:", sqlErr.message);
                }
            } else if (targetStatus === 'Đã Hủy' && pool && typeof pool.query === 'function' && dbRow.payment_code) {
                try {
                    await pool.query("DELETE FROM cash_transactions WHERE code = $1", [dbRow.payment_code]);
                } catch (e) {}
            }

            res.json({ 
                success: true, 
                message: `✅ Đã cập nhật trạng thái phiếu thành "${targetStatus}"!`,
                data: dbRow 
            });
        } else {
            res.status(404).json({ success: false, error: 'Không tìm thấy phiếu chi' });
        }
    } catch (e) { 
        res.status(500).json({ success: false, error: e.message }); 
    }
});

// 5.1. [PUT] /api/payments/:id: Chỉnh sửa số tiền / nội dung Phiếu Chi NCC & đồng bộ Sổ Chi / Sổ Quỹ
router.put('/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const { supplier_id, supplier_name, amount, payment_method, bank_account, bank_name, note, payment_date, attachment_url } = req.body;
        const amt = parseFloat(amount) || 0;
        const customCreatedAt = resolvePaymentTimestamp(payment_date);
        if (amt <= 0) {
            return res.status(400).json({ success: false, error: 'Số tiền thanh toán phải lớn hơn 0' });
        }

        let updatedRow = null;
        if (pool && typeof pool.query === 'function') {
            if (id > 0) {
                const upRes = await pool.query(`
                    UPDATE supplier_payments
                    SET supplier_id = COALESCE($1, supplier_id),
                        supplier_name = COALESCE(NULLIF($2, ''), supplier_name),
                        amount = $3,
                        payment_method = COALESCE(NULLIF($4, ''), payment_method),
                        bank_account = COALESCE($5, bank_account),
                        bank_name = COALESCE($6, bank_name),
                        note = COALESCE($7, note),
                        created_at = COALESCE($8::timestamp, created_at),
                        attachment_url = COALESCE($10, attachment_url),
                        updated_at = NOW()
                    WHERE id = $9
                    RETURNING *
                `, [supplier_id ? parseInt(supplier_id, 10) : null, supplier_name || '', amt, payment_method || '', bank_account, bank_name, note, customCreatedAt, id, attachment_url !== undefined ? String(attachment_url) : null]);
                if (upRes.rows.length > 0) {
                    updatedRow = upRes.rows[0];
                    if (updatedRow.payment_code) {
                        await pool.query(`
                            UPDATE cash_transactions
                            SET target_name = $1, amount = $2, payment_method = $3, notes = $4,
                                created_at = COALESCE($6::timestamp, created_at),
                                attachment_url = COALESCE($7, attachment_url)
                            WHERE code = $5 AND type = 'CHI'
                        `, [updatedRow.supplier_name, amt, updatedRow.payment_method || 'Chuyển Khoản (UNC)', updatedRow.note || '', updatedRow.payment_code, customCreatedAt, attachment_url !== undefined ? String(attachment_url) : null]);
                    }
                }
            } else if (id < 0) {
                const ctId = Math.abs(id);
                const ctUp = await pool.query(`
                    UPDATE cash_transactions
                    SET target_name = COALESCE(NULLIF($1, ''), target_name),
                        amount = $2,
                        payment_method = COALESCE(NULLIF($3, ''), payment_method),
                        notes = COALESCE($4, notes)
                    WHERE id = $5 AND type = 'CHI'
                    RETURNING *
                `, [supplier_name || '', amt, payment_method || '', note, ctId]);
                if (ctUp.rows.length > 0) {
                    const ct = ctUp.rows[0];
                    updatedRow = {
                        id,
                        payment_code: ct.code,
                        supplier_id: supplier_id ? parseInt(supplier_id, 10) : null,
                        supplier_name: ct.target_name,
                        amount: amt,
                        payment_method: ct.payment_method,
                        note: ct.notes
                    };
                }
            }
        }

        let data = readJSON(paymentsDbFile);
        const idx = data.findIndex(x => Number(x.id) === Number(id));
        if (idx !== -1) {
            data[idx] = {
                ...data[idx],
                ...(supplier_id ? { supplier_id: parseInt(supplier_id, 10) } : {}),
                ...(supplier_name ? { supplier_name } : {}),
                amount: amt,
                ...(payment_method ? { payment_method } : {}),
                ...(bank_account !== undefined ? { bank_account } : {}),
                ...(bank_name !== undefined ? { bank_name } : {}),
                ...(note !== undefined ? { note } : {}),
                updated_at: new Date().toISOString()
            };
            writeJSON(paymentsDbFile, data);
            if (!updatedRow) updatedRow = data[idx];
        }

        if (!updatedRow) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy phiếu chi để cập nhật' });
        }

        res.json({
            success: true,
            message: `✅ Đã cập nhật phiếu chi [${updatedRow.payment_code}] và đồng bộ công nợ Nhà Cung Cấp thành công!`,
            data: updatedRow
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// 6. [DELETE] /api/payments/:id: Xóa Phiếu Chi NCC / UNC 2 Lớp (Chuyển vào Thùng Rác chờ Giám đốc duyệt)
router.delete('/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!id) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });

        let paymentRow = null;
        if (pool && typeof pool.query === 'function') {
            try {
                const pRes = await pool.query("SELECT * FROM supplier_payments WHERE id = $1", [id]);
                if (pRes.rows.length > 0) paymentRow = pRes.rows[0];
            } catch (e) {}
        }
        let data = readJSON(paymentsDbFile);
        const jsonItem = data.find(x => Number(x.id) === Number(id)) || null;
        const p = paymentRow || jsonItem;

        if (!p) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy phiếu chi NCC / UNC' });
        }

        let cashRows = [];
        if (p.payment_code && pool && typeof pool.query === 'function') {
            try {
                const cRes = await pool.query("SELECT * FROM cash_transactions WHERE code = $1", [p.payment_code]);
                cashRows = cRes.rows || [];
                await pool.query("DELETE FROM cash_transactions WHERE code = $1", [p.payment_code]);
            } catch (e) {}
        }

        await trashBin.moveToTrash(pool, {
            entity_type: 'CASH_OUT',
            entity_label: 'Phiếu chi (UNC Nhà cung cấp)',
            original_id: p.id,
            item_code: p.payment_code || ('UNC-' + p.id),
            item_title: `Phiếu chi NCC ${p.payment_code || ('#' + p.id)} - ${p.supplier_name || 'Nhà cung cấp'}`,
            item_subtitle: `PTTT: ${p.payment_method || '---'} • Trạng thái: ${p.status || '---'} • Ghi chú: ${p.note || ''}`,
            amount: parseFloat(p.amount || 0),
            source_module: 'accounting-payments',
            req,
            payload: {
                supplier_payment: p,
                cash_transactions: cashRows
            }
        });

        if (pool && typeof pool.query === 'function') {
            try {
                await pool.query("DELETE FROM supplier_payments WHERE id = $1", [id]);
            } catch (e) {}
        }
        data = data.filter(x => Number(x.id) !== Number(id));
        writeJSON(paymentsDbFile, data);

        res.json({
            success: true,
            trashed: true,
            message: `🗑️ Đã chuyển phiếu chi ${p.payment_code || ('#' + id)} vào Thùng Rác (Lớp 1) chờ Giám đốc duyệt!`
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

router.getPaymentsData = getPaymentsData;
module.exports = router;