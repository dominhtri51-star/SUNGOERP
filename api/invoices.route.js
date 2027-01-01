const express = require('express');
const router = express.Router();
const pool = require('../config/database.js');
const vininvoiceService = require('../services/vininvoice.service.js');
const customerVatProfiles = require('../services/customerVatProfiles.service.js');
const taxInvoiceBom = require('../services/taxInvoiceBom.service.js');
const gdtInvoiceService = require('../services/gdtInvoice.service.js');
const emailInvoiceService = require('../services/emailInvoice.service.js');
const googleDriveService = require('../services/googleDrive.service.js');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const SALES_ZIP_TMP_DIR = path.join(os.tmpdir(), 'sungo-sales-zip-uploads');
try { fs.mkdirSync(SALES_ZIP_TMP_DIR, { recursive: true }); } catch (_) {}

const uploadSalesXml = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => {
            try { fs.mkdirSync(SALES_ZIP_TMP_DIR, { recursive: true }); } catch (_) {}
            cb(null, SALES_ZIP_TMP_DIR);
        },
        filename: (req, file, cb) => {
            const safeExt = path.extname(file.originalname || '').toLowerCase().replace(/[^.a-z0-9]/g, '') || '.bin';
            cb(null, `sales_inv_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${safeExt}`);
        }
    }),
    limits: { fileSize: 300 * 1024 * 1024, files: 150 },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!['.xml', '.zip', '.pdf'].includes(ext)) {
            return cb(new Error(`Chỉ chấp nhận 1 tệp .zip cả năm (tối đa 5.000 tệp bên trong) hoặc tệp .xml / .pdf hóa đơn bán ra (không hỗ trợ ${ext || 'tệp này'}).`));
        }
        cb(null, true);
    }
});

const uploadSalesExcel = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!['.xlsx', '.xls', '.csv'].includes(ext)) {
            return cb(new Error('Chỉ chấp nhận tệp Excel (.xlsx, .xls) hoặc .csv kết xuất danh sách hóa đơn bán ra!'));
        }
        cb(null, true);
    }
});

const salesZipJobs = new Map();
const _salesSchemaReady = new Set();

function getActiveSalesDbKey() {
    const ctx = pool && typeof pool.getCompanyContext === 'function' ? pool.getCompanyContext() : null;
    return (ctx && (ctx.dbName || ctx.db_name)) ? (ctx.dbName || ctx.db_name) : 'HQ';
}

function pruneOldSalesZipJobs() {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [k, v] of salesZipJobs.entries()) {
        if (v.updated_at < cutoff) salesZipJobs.delete(k);
    }
}

function safeUnlinkSalesTemp(filePath) {
    if (!filePath) return;
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) {}
}

async function ensureSalesInvoiceImportSchema() {
    const key = getActiveSalesDbKey() + ':sales_import_v1';
    if (_salesSchemaReady.has(key)) return;
    await pool.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS xml_file_url TEXT`);
    await pool.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS pdf_file_url TEXT`);
    await pool.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cqt_code VARCHAR(120)`);
    await pool.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS source_type VARCHAR(40)`);
    _salesSchemaReady.add(key);
}

async function readStoredSalesFileBuffer(fileUrl) {
    const raw = String(fileUrl || '').trim();
    if (!raw) return null;
    if (raw.startsWith('/uploads/')) {
        const uploadsRoot = path.resolve(__dirname, '../public/uploads');
        const resolved = path.resolve(__dirname, '../public', raw.replace(/^\/+/, ''));
        if (!resolved.startsWith(uploadsRoot + path.sep)) return null;
        if (fs.existsSync(resolved)) return fs.readFileSync(resolved);
        return null;
    }
    if (/^https:\/\/storage\.googleapis\.com\//i.test(raw)) {
        try {
            const resp = await fetch(raw, { signal: AbortSignal.timeout(10000) });
            if (!resp.ok) return null;
            return Buffer.from(await resp.arrayBuffer());
        } catch (_) {
            return null;
        }
    }
    return null;
}

// Cấu hình Multer để nhận file XML & PDF hóa đơn
const storage = multer.diskStorage({
    destination: function (req, file, cb) { 
        const dir = 'public/uploads/invoices/';
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
    },
    filename: function (req, file, cb) { 
        cb(null, 'einvoice-' + Date.now() + path.extname(file.originalname));
    }
});
const upload = multer({ storage: storage });

// Đảm bảo bảng expenses tồn tại
pool.query(`
    CREATE TABLE IF NOT EXISTS expenses (
        id SERIAL PRIMARY KEY,
        expense_date DATE NOT NULL,
        category VARCHAR(100),
        description TEXT,
        vendor_name VARCHAR(255),
        vendor_tax_code VARCHAR(50),
        has_invoice BOOLEAN DEFAULT false,
        invoice_no VARCHAR(50),
        amount_before_tax NUMERIC DEFAULT 0,
        vat_rate INTEGER DEFAULT 0,
        vat_amount NUMERIC DEFAULT 0,
        total_amount NUMERIC DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
`).catch(console.error);

// 1. GET: Danh sách toàn bộ Hóa Đơn
router.get('/', async (req, res) => {
    try {
        await Promise.all([
            customerVatProfiles.ensureCustomerVatProfilesColumn(pool),
            ensureSalesInvoiceImportSchema()
        ]);
        const { status, period } = req.query;
        let query = `
            SELECT i.*,
                   o.customer_id AS linked_customer_id,
                   c.vat_company AS cust_vat_company,
                   c.vat_taxcode AS cust_vat_taxcode,
                   c.vat_address AS cust_vat_address,
                   c.vat_email AS cust_vat_email,
                   COALESCE(c.vat_profiles, '[]'::jsonb) AS cust_vat_profiles
            FROM invoices i
            LEFT JOIN orders o ON i.ref_type = 'ORDER' AND UPPER(o.order_code) = UPPER(i.ref_id)
            LEFT JOIN customers c ON c.id = o.customer_id
        `;
        const params = [];
        const whereClauses = [];

        if (status) {
            params.push(status);
            whereClauses.push(`i.status = $${params.length}`);
        }

        if (period) {
            // period dạng YYYY-MM
            params.push(`${period}%`);
            whereClauses.push(`(i.issued_at::text LIKE $${params.length} OR i.created_at::text LIKE $${params.length})`);
        }

        if (whereClauses.length > 0) {
            query += ' WHERE ' + whereClauses.join(' AND ');
        }

        query += ` ORDER BY COALESCE(i.issued_at, i.created_at) DESC, COALESCE(NULLIF(regexp_replace(COALESCE(i.invoice_no, ''), '[^0-9]', '', 'g'), '')::bigint, 0) DESC, i.id DESC`;
        const result = await pool.query(query, params);
        
        // Chuẩn hóa parse items_snapshot & danh sách hồ sơ VAT của khách hàng từ CRM
        const invoices = result.rows.map(inv => {
            let items = [];
            if (typeof inv.items_snapshot === 'string') {
                try { items = JSON.parse(inv.items_snapshot); } catch (e) { items = []; }
            } else if (Array.isArray(inv.items_snapshot)) {
                items = inv.items_snapshot;
            }
            const profiles = inv.linked_customer_id
                ? customerVatProfiles.hydrateCustomerProfiles({
                    id: inv.linked_customer_id,
                    vat_company: inv.cust_vat_company,
                    vat_taxcode: inv.cust_vat_taxcode,
                    vat_address: inv.cust_vat_address,
                    vat_email: inv.cust_vat_email,
                    vat_profiles: inv.cust_vat_profiles
                })
                : [];
            return { ...inv, items_snapshot: items, customer_vat_profiles: profiles };
        });

        res.json({ success: true, data: invoices });
    } catch (err) { 
        res.status(500).json({ success: false, error: err.message }); 
    }
});

// 2. GET: Thống kê nhanh theo 4 trạng thái
router.get('/stats', async (req, res) => {
    try {
        const statsRes = await pool.query(`
            SELECT 
                COUNT(CASE WHEN status = 'PENDING_DRAFT' OR status = 'Chờ Phát Hành' THEN 1 END) as count_pending,
                COUNT(CASE WHEN status = 'DRAFT_CREATED' THEN 1 END) as count_draft_created,
                COUNT(CASE WHEN status = 'ISSUED' OR status = 'Đã Phát Hành' THEN 1 END) as count_issued,
                COUNT(CASE WHEN ref_type = 'MANUAL' THEN 1 END) as count_manual,
                COALESCE(SUM(CASE WHEN status IN ('ISSUED', 'Đã Phát Hành') THEN total_amount ELSE 0 END), 0) as total_revenue_issued,
                COALESCE(SUM(CASE WHEN status IN ('ISSUED', 'Đã Phát Hành') THEN vat_amount ELSE 0 END), 0) as total_vat_issued,
                COALESCE(SUM(CASE WHEN status IN ('PENDING_DRAFT', 'Chờ Phát Hành', 'DRAFT_CREATED') THEN total_amount ELSE 0 END), 0) as total_revenue_pending,
                COALESCE(SUM(CASE WHEN status IN ('PENDING_DRAFT', 'Chờ Phát Hành', 'DRAFT_CREATED') THEN vat_amount ELSE 0 END), 0) as total_vat_pending
            FROM invoices
        `);
        res.json({ success: true, data: statsRes.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3. GET: Chi tiết 1 hóa đơn kèm thông tin sản phẩm và đơn hàng
router.get('/:id', async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id || ''))) return next();
    try {
        const result = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [req.params.id]);
        if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn' });
        
        const inv = result.rows[0];
        let items = [];
        if (typeof inv.items_snapshot === 'string') {
            try { items = JSON.parse(inv.items_snapshot); } catch (e) { items = []; }
        } else if (Array.isArray(inv.items_snapshot)) {
            items = inv.items_snapshot;
        }

        res.json({ success: true, data: { ...inv, items_snapshot: items } });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 4. POST: Đồng bộ đơn hàng đã bán sang Vùng Hóa Đơn Chờ Xuất (PENDING_DRAFT)
// Tự động map Mã hàng & Tên hàng kế toán chuẩn
router.post('/sync-pending', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        
        // Tải bộ quy tắc BOM Tủ điện & Khoản không xuất HĐ (phí ship/đồ tự chế) 1 lần duy nhất
        const activeBomRules = await taxInvoiceBom.listRules(client, { activeOnly: true }).catch(() => []);

        // Quét tất cả đơn hàng hoàn tất hoặc đã giao / thanh toán
        const orders = await client.query(`
            SELECT o.id, o.order_code, o.customer_id, o.customer_name, o.total_amount,
                   o.shipping_fee, o.station_fee, o.packaging_fee, o.handling_fee, o.other_fee,
                   o.status,
                   c.full_name as customer_name_crm, 
                   c.phone as customer_phone_crm,
                   c.address as customer_address_crm,
                   c.vat_company, 
                   c.vat_taxcode, 
                   c.vat_address, 
                   c.vat_email
            FROM orders o 
            LEFT JOIN customers c ON o.customer_id = c.id
            WHERE (o.status IN ('Đã Hoàn Tất', 'COMPLETED', 'SHIPPED', 'DELIVERED', 'PAID', 'CONFIRMED') OR o.paid_amount > 0)
              AND o.status NOT IN ('CANCELLED', 'DRAFT', 'RETURNED')
            ORDER BY o.id DESC
        `);

        let syncedCount = 0;

        for (let o of orders.rows) {
            // Kiểm tra xem đơn hàng đã có trong bảng invoices chưa
            const check = await client.query(`SELECT id FROM invoices WHERE ref_id = $1`, [o.order_code]);
            if (check.rowCount === 0) {
                // Lấy chi tiết các dòng hàng trong đơn và JOIN với bảng products để lấy Mã & Tên Kế Toán
                const itemsRes = await client.query(`
                    SELECT oi.*, 
                           p.sku,
                           p.product_name,
                           p.accounting_code,
                           p.accounting_name,
                           p.unit,
                           COALESCE(oi.vat_rate, p.vat_rate, $2::numeric, 10) as prod_vat_rate
                    FROM order_items oi
                    LEFT JOIN products p ON oi.product_id = p.id
                    WHERE oi.order_id = $1
                `, [o.id, (o.vat_policy_rate !== null && o.vat_policy_rate !== undefined && !isNaN(Number(o.vat_policy_rate))) ? Number(o.vat_policy_rate) : 10]);

                const totalOrderFees = (parseFloat(o.shipping_fee) || 0) + (parseFloat(o.station_fee) || 0) + (parseFloat(o.packaging_fee) || 0) + (parseFloat(o.handling_fee) || 0) + (parseFloat(o.other_fee) || 0);
                const bomApplied = taxInvoiceBom.transformItemsWithRules(itemsRes.rows || [], activeBomRules, { shippingFee: totalOrderFees });
                let itemsSnapshot = bomApplied.invoice_lines || [];
                let totalBeforeTax = bomApplied.summary.total_invoice_net || 0;
                let totalVat = bomApplied.summary.total_invoice_vat || 0;
                let totalWithTax = bomApplied.summary.total_invoice_gross || 0;

                const bomNotes = [];
                if (bomApplied.exploded_log.length > 0) {
                    bomNotes.push(`🧩 Tự tách BOM: ${bomApplied.exploded_log.map(e => `${e.source_name} -> ${e.component_count} linh kiện`).join('; ')}`);
                }
                if (bomApplied.excluded_lines.length > 0) {
                    bomNotes.push(`🚚 Đã loại khoản không xuất HĐ (${bomApplied.summary.total_excluded_non_invoiceable.toLocaleString('vi-VN')}đ): ${bomApplied.excluded_lines.map(e => e.commercial_name).join(', ')}`);
                }

                // Nếu đơn không có dòng sản phẩm cụ thể, tạo 1 dòng mặc định
                if (itemsSnapshot.length === 0) {
                    const gross = parseFloat(o.total_amount || 0);
                    const orderVatRate = (o.vat_policy_rate !== null && o.vat_policy_rate !== undefined && !isNaN(Number(o.vat_policy_rate))) ? Number(o.vat_policy_rate) : 10;
                    const net = Math.round(gross / (1 + orderVatRate / 100));
                    const vat = gross - net;
                    totalBeforeTax = net;
                    totalVat = vat;
                    totalWithTax = gross;
                    itemsSnapshot.push({
                        product_id: null,
                        accounting_code: 'DV-SOLAR-01',
                        accounting_name: 'Cung cấp thiết bị và lắp đặt hệ thống điện mặt trời',
                        commercial_name: 'Đơn hàng ' + o.order_code,
                        unit: 'Gói',
                        quantity: 1,
                        unit_price: net,
                        gross_price: gross,
                        vat_rate: orderVatRate,
                        vat_amount: vat,
                        total_amount: gross
                    });
                }

                // Thông tin Doanh nghiệp / Khách hàng VAT
                const companyName = o.vat_company || o.customer_name || o.customer_name_crm || 'Khách Lẻ';
                const taxCode = o.vat_taxcode || '';
                const companyAddress = o.vat_address || o.customer_address_crm || '';
                const vatEmail = o.vat_email || '';

                await client.query(`
                    INSERT INTO invoices (
                        ref_type, ref_id, customer_name, tax_code, 
                        company_name, company_address, vat_email, 
                        total_amount, amount_before_tax, vat_rate, vat_amount, 
                        status, provider, invoice_symbol, items_snapshot, notes
                    ) VALUES (
                        'ORDER', $1, $2, $3, 
                        $4, $5, $6, 
                        $7, $8, $9, $10, 
                        'PENDING_DRAFT', 'VinInvoice', '1C26T-AA/26E', $11, $12
                    )
                `, [
                    o.order_code,
                    o.customer_name || o.customer_name_crm || 'Khách Lẻ',
                    taxCode,
                    companyName,
                    companyAddress,
                    vatEmail,
                    totalWithTax,
                    totalBeforeTax,
                    8,
                    totalVat,
                    JSON.stringify(itemsSnapshot),
                    'Đồng bộ từ đơn hàng ' + o.order_code + (bomNotes.length ? ' · ' + bomNotes.join(' | ') : '. Chờ kế toán kiểm tra và tạo nháp.')
                ]);

                syncedCount++;
            }
        }

        await client.query('COMMIT');
        res.json({ 
            success: true, 
            message: `Đã quét và đồng bộ ${syncedCount} đơn hàng mới vào Vùng Hóa Đơn Chờ Xuất!`,
            count: syncedCount 
        });
    } catch (err) { 
        await client.query('ROLLBACK');
        res.status(500).json({ success: false, error: err.message }); 
    } finally {
        client.release();
    }
});

// 4a. POST: ÁP DỤNG QUY TẮC BÓC TÁCH BOM TỦ ĐIỆN & LỌC PHÍ SHIP / ĐỒ TỰ CHẾ CHO HÓA ĐƠN NHÁP
router.post('/:id/apply-bom-rules', async (req, res) => {
    try {
        const invId = parseInt(req.params.id, 10);
        const invRes = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [invId]);
        if (!invRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn!' });
        const inv = invRes.rows[0];
        if (inv.status === 'ISSUED' || inv.status === 'Đã Phát Hành') {
            return res.status(400).json({ success: false, error: 'Hóa đơn đã phát hành chính thức, không thể bóc tách lại!' });
        }

        const rawItems = typeof inv.items_snapshot === 'string'
            ? JSON.parse(inv.items_snapshot || '[]')
            : (Array.isArray(inv.items_snapshot) ? inv.items_snapshot : []);
        const rules = await taxInvoiceBom.listRules(pool, { activeOnly: true });
        const transformed = taxInvoiceBom.transformItemsWithRules(rawItems, rules, { shippingFee: 0 });

        if (transformed.exploded_log.length === 0 && transformed.excluded_lines.length === 0 && transformed.absorbed_lines.length === 0) {
            return res.json({
                success: true,
                changed: false,
                data: inv,
                message: 'ℹ️ Không có dòng hàng Tủ điện / Phí ship / Đồ tự chế nào cần bóc tách trên hóa đơn nháp này.'
            });
        }

        const noteParts = [];
        if (transformed.exploded_log.length) noteParts.push(`🧩 Bóc tách BOM: ${transformed.exploded_log.map(e => `${e.source_name} -> ${e.component_count} LK`).join('; ')}`);
        if (transformed.excluded_lines.length) noteParts.push(`🚚 Loại 0 HĐ (${transformed.summary.total_excluded_non_invoiceable.toLocaleString('vi-VN')}đ): ${transformed.excluded_lines.map(e => e.commercial_name).join(', ')}`);
        if (transformed.absorbed_lines.length) noteParts.push(`🔁 Phân bổ ${transformed.summary.total_absorbed.toLocaleString('vi-VN')}đ vào giá thiết bị chính`);
        const newNote = `${inv.notes ? inv.notes + ' · ' : ''}${noteParts.join(' | ')}`.slice(0, 1000);

        const upd = await pool.query(`
            UPDATE invoices
            SET items_snapshot = $1::jsonb,
                amount_before_tax = $2,
                vat_amount = $3,
                total_amount = $4,
                notes = $5
            WHERE id = $6
            RETURNING *
        `, [
            JSON.stringify(transformed.invoice_lines),
            transformed.summary.total_invoice_net,
            transformed.summary.total_invoice_vat,
            transformed.summary.total_invoice_gross,
            newNote,
            invId
        ]);

        res.json({
            success: true,
            changed: true,
            data: { ...upd.rows[0], items_snapshot: transformed.invoice_lines },
            summary: transformed.summary,
            message: `✅ Đã bóc tách ${transformed.exploded_log.length} mục BOM & xử lý ${transformed.excluded_lines.length + transformed.absorbed_lines.length} mục phí ship/tự chế!`
        });
    } catch (err) {
        console.error('[Invoices POST /:id/apply-bom-rules] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 4b. GET: XUẤT FILE EXCEL NHẬP LÊN CỔNG VININVOICE
router.get('/:id/export-vininvoice-excel', async (req, res) => {
    try {
        const XLSX = require('xlsx');
        const invRes = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [req.params.id]);
        if (invRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn' });

        const invoice = invRes.rows[0];
        let items = [];
        if (typeof invoice.items_snapshot === 'string') {
            try { items = JSON.parse(invoice.items_snapshot); } catch (e) { items = []; }
        } else if (Array.isArray(invoice.items_snapshot)) {
            items = invoice.items_snapshot;
        }

        if (items.length === 0) {
            const netAmount = parseFloat(invoice.amount_before_tax || (parseFloat(invoice.total_amount || 0) - parseFloat(invoice.vat_amount || 0)));
            const vatStr = (invoice.vat_rate === 0 || invoice.vat_rate === '0') ? '0%' : `${invoice.vat_rate || 8}%`;
            items = [{
                accounting_code: 'HH-VATTU',
                accounting_name: invoice.company_name ? `Hàng hóa xuất HĐ theo đơn ${invoice.ref_id}` : 'Hàng hóa dịch vụ',
                unit: 'Bộ',
                quantity: 1,
                unit_price: netAmount,
                vat_rate: vatStr
            }];
        }

        const headers = [
            'STT', 'Mã sản phẩm', 'Tên sản phẩm', 'Đơn vị tính', 'Số lượng', 'Đơn giá', 
            'Thuế  GTGT', 'Tính chất', 'Loại hàng hoá đặc trưng', 'Số khung', 'Số máy', 
            'BKS phương tiện vận chuyển', 'Người gửi hàng', 'Địa chỉ người gửi', 'MST người gửi', 'Số định danh người gửi'
        ];

        const rows = items.map((it, idx) => {
            const vatStr = (it.vat_rate === 0 || it.vat_rate === '0') ? '0%' : (it.vat_rate === 'KCT' ? 'KCT' : `${it.vat_rate || 8}%`);
            return [
                idx + 1,
                it.accounting_code || it.sku || `SP${String(idx + 1).padStart(4, '0')}`,
                it.accounting_name || it.commercial_name || it.product_name || 'Hàng hóa dịch vụ',
                it.unit || 'Bộ',
                parseFloat(it.quantity || 1),
                parseFloat(it.unit_price || 0),
                vatStr,
                1,
                '', '', '', '', '', '', '', ''
            ];
        });

        const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
        ws['!cols'] = [
            { wch: 6 }, { wch: 18 }, { wch: 45 }, { wch: 12 }, { wch: 12 }, { wch: 18 },
            { wch: 14 }, { wch: 12 }, { wch: 22 }, { wch: 15 }, { wch: 15 }, { wch: 22 },
            { wch: 20 }, { wch: 30 }, { wch: 16 }, { wch: 22 }
        ];

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Sheet1");

        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        const cleanRef = (invoice.ref_id || 'HD').replace(/[^a-zA-Z0-9_-]/g, '_');
        const fileName = `VinInvoice_${cleanRef}.xlsx`;

        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.send(buf);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 4c. GET: TẢI FILE MẪU EXCEL CHUẨN VININVOICE
router.get('/sample-vininvoice-template', (req, res) => {
    try {
        const XLSX = require('xlsx');
        const headers = [
            'STT', 'Mã sản phẩm', 'Tên sản phẩm', 'Đơn vị tính', 'Số lượng', 'Đơn giá', 
            'Thuế  GTGT', 'Tính chất', 'Loại hàng hoá đặc trưng', 'Số khung', 'Số máy', 
            'BKS phương tiện vận chuyển', 'Người gửi hàng', 'Địa chỉ người gửi', 'MST người gửi', 'Số định danh người gửi'
        ];
        const sampleRow = [1, 'CF-04', 'Cafe Hạt Arabica', 'Kg', 5, 300000, '5%', 1, '', '', '', '', '', '', '', ''];
        const ws = XLSX.utils.aoa_to_sheet([headers, sampleRow]);
        ws['!cols'] = [
            { wch: 6 }, { wch: 18 }, { wch: 45 }, { wch: 12 }, { wch: 12 }, { wch: 18 },
            { wch: 14 }, { wch: 12 }, { wch: 22 }, { wch: 15 }, { wch: 15 }, { wch: 22 },
            { wch: 20 }, { wch: 30 }, { wch: 16 }, { wch: 22 }
        ];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Disposition', `attachment; filename="SUNGO_Mau_Import_VinInvoice.xlsx"`);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.send(buf);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5. POST: TẠO HÓA ĐƠN NHÁP ĐẨY LÊN API VININVOICE (DRAFT_CREATED)
// TUYỆT ĐỐI KHÔNG XUẤT BẢN / KÝ SỐ TRỰC TIẾP
router.post('/:id/create-draft', async (req, res) => {
    try {
        const { provider, invoice_symbol, notes } = req.body;
        const invRes = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [req.params.id]);
        if (invRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn' });

        const invoice = invRes.rows[0];

        // Tạo mã hóa đơn nháp duy nhất trên cổng e-Invoice
        const chosenProvider = provider || invoice.provider || 'VinInvoice';
        const symbol = invoice_symbol || invoice.invoice_symbol || '1C26T-AA/26E';
        const draftCode = 'DRAFT-' + chosenProvider.toUpperCase().slice(0, 3) + '-' + Date.now().toString().slice(-6);
        const kttNotes = `Đã đẩy nháp lên cổng ${chosenProvider}. Chờ Kế toán trưởng đăng nhập ${chosenProvider} để kiểm tra, duyệt và ký phát hành.`;

        const updateRes = await pool.query(`
            UPDATE invoices 
            SET status = 'DRAFT_CREATED',
                provider = $1,
                invoice_symbol = $2,
                draft_code = $3,
                notes = COALESCE($4, notes),
                ktt_notes = $5
            WHERE id = $6
            RETURNING *
        `, [chosenProvider, symbol, draftCode, notes, kttNotes, req.params.id]);

        res.json({
            success: true,
            message: `✅ Đã tạo thành công Hóa Đơn Nháp trên cổng ${chosenProvider}! (Mã Nháp: ${draftCode})\n⚠️ LƯU Ý: Hóa đơn chưa được ký số. Kế toán trưởng vui lòng đăng nhập cổng ${chosenProvider} để rà soát và phát hành chính thức.`,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5a. GET: LẤY CẤU HÌNH API KẾT NỐI VININVOICE
router.get('/vininvoice/config', async (req, res) => {
    try {
        const config = await vininvoiceService.getConfig();
        res.json({ success: true, data: config });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5b. POST: LƯU CẤU HÌNH API KẾT NỐI VININVOICE
router.post('/vininvoice/config', async (req, res) => {
    try {
        const updated = await vininvoiceService.saveConfig(req.body);
        res.json({ success: true, message: 'Đã lưu cấu hình API VinInvoice thành công!', data: updated });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5c. POST: KIỂM TRA KẾT NỐI API VININVOICE (LẤY LOGIN_KEY)
router.post('/vininvoice/test-connection', async (req, res) => {
    try {
        const result = await vininvoiceService.testConnection();
        res.json(result);
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Helper: Chuẩn hóa dữ liệu chi tiết từ VinInvoice (detail hoặc list item)
function extractVinInvoiceFinancials(v, detail = null) {
    const total = Math.round(parseFloat((detail && detail.invoiceTotal) ?? v.invoiceTotal ?? 0) || 0);
    let preTax = 0;
    let vatAmt = 0;
    let vatRate = 8;
    let itemsSnapshot = [];

    if (detail) {
        preTax = Math.round(parseFloat(detail.totalAmountExcludeTax ?? detail.subTotal ?? 0) || 0);
        vatAmt = Math.round(parseFloat(detail.totalTaxAmount ?? detail.taxAmount ?? 0) || 0);
        if (preTax <= 0 && total > 0) preTax = Math.max(0, total - vatAmt);
        const taxInfo = Array.isArray(detail.taxRateInfos) && detail.taxRateInfos.length > 0 ? detail.taxRateInfos[0] : null;
        if (taxInfo && taxInfo.taxRateEnum) {
            const parsedR = parseFloat(String(taxInfo.taxRateEnum).replace(/[^0-9.]/g, ''));
            if (!isNaN(parsedR)) vatRate = parsedR;
        } else if (preTax > 0 && vatAmt >= 0) {
            const ratio = Math.round((vatAmt / preTax) * 100);
            if ([0, 5, 8, 10].includes(ratio)) vatRate = ratio;
        }
        const rawItems = Array.isArray(detail.productItems) ? detail.productItems : [];
        itemsSnapshot = rawItems.map((it, idx) => {
            const qty = parseFloat(it.quantity) || 1;
            const netTotal = Math.round(parseFloat(it.amountTotal) || (qty * (parseFloat(it.amount) || 0)));
            const unitPrice = Math.round(parseFloat(it.amount) || (qty > 0 ? netTotal / qty : netTotal));
            const iRate = it.taxRate !== undefined && it.taxRate !== null
                ? (parseFloat(String(it.taxRate).replace(/[^0-9.]/g, '')) || 0)
                : vatRate;
            const iVat = it.taxAmount !== undefined && it.taxAmount !== null
                ? Math.round(parseFloat(it.taxAmount) || 0)
                : Math.round(netTotal * (iRate / 100));
            return {
                product_id: null,
                accounting_code: it.itemCode || it.invoiceItemSeqId || `VIN-${idx + 1}`,
                accounting_name: String(it.description || it.Description || `Mặt hàng #${idx + 1}`).trim(),
                commercial_name: String(it.description || it.Description || `Mặt hàng #${idx + 1}`).trim(),
                unit: String(it.quantityUomDesc || 'Bộ').trim(),
                quantity: qty,
                unit_price: unitPrice,
                vat_rate: iRate,
                vat_amount: iVat,
                total_amount: netTotal + iVat
            };
        });
    } else {
        // Fallback ước tính chuẩn khi đồng bộ nhanh hàng trăm hóa đơn lịch sử (có thể bấm Tải Chi Tiết từng tờ)
        const rateMatch = String(v.taxRateEnum || '').match(/(\d+)/);
        const parsedR = rateMatch ? parseInt(rateMatch[1], 10) : 8;
        vatRate = [0, 5, 8, 10].includes(parsedR) ? parsedR : 8;
        preTax = vatRate > 0 ? Math.round(total / (1 + vatRate / 100)) : total;
        vatAmt = Math.max(0, total - preTax);
    }

    const companyName = String(v.toPartyName || detail?.toPartyName || v.toName || detail?.toName || 'Khách Lẻ').trim();
    const customerName = String(v.toName || detail?.toName || v.toPartyName || detail?.toPartyName || 'Khách Lẻ').trim();
    const taxCode = String(v.toPartyTaxId || detail?.toPartyTaxId || '').trim();
    const address = String(v.toAddress || detail?.toAddress || '').trim();
    const email = String(v.toEmailAddress || detail?.toEmailAddress || '').trim();
    const symbol = String(v.invoiceFormSerial || `${v.invoiceForm || '1'}${v.invoiceSerial || ''}`).trim();
    const invNo = String(v.invoiceNo || '').trim();
    const issuedAt = v.issuedDate ? new Date(Number(v.issuedDate)) : (v.invoiceDate ? new Date(Number(v.invoiceDate)) : new Date());
    const refLookup = v.referenceNumber ? `https://vininvoice.vn/tra-cuu?code=${encodeURIComponent(v.referenceNumber)}` : '';
    const cqtCode = v.externalId ? ` · Mã CQT: ${v.externalId}` : '';
    const refTxt = v.referenceNumber ? ` · Mã tra cứu: ${v.referenceNumber}` : '';
    const kttNotes = `Đã đồng bộ tự động từ cổng VinInvoice (${v.issueStatus || 'CQT đã cấp mã'}${cqtCode}${refTxt}).`;

    return {
        total,
        preTax,
        vatAmt,
        vatRate,
        itemsSnapshot,
        companyName,
        customerName,
        taxCode,
        address,
        email,
        symbol,
        invNo,
        issuedAt,
        einvLink: refLookup,
        kttNotes
    };
}

function normStrForMatch(s) {
    return String(s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/[^a-z0-9]/g, '');
}

// 5c-2. POST: KÉO & ĐỒNG BỘ TỰ ĐỘNG CÁC HÓA ĐƠN ĐÃ KÝ SỐ TỪ CỔNG VININVOICE VỀ ERP
// - Tự động khớp và nâng trạng thái các HĐ Nháp (DRAFT_CREATED / PENDING_DRAFT) sang ISSUED
// - Nhập mới các HĐ đã ký trực tiếp trên cổng VinInvoice mà chưa có trong ERP (không trùng lặp)
// - Lưu draft_code = 'VIN-<invoiceId>' để hỗ trợ xem PDF / tải XML trực tiếp 1-chạm
router.post('/vininvoice/sync-signed', async (req, res) => {
    try {
        const vnNow = new Date(Date.now() + 7 * 3600 * 1000);
        const defaultTo = vnNow.toISOString().slice(0, 10);
        const defaultFrom = `${vnNow.getUTCFullYear()}-${String(vnNow.getUTCMonth() + 1).padStart(2, '0')}-01`;
        const fromDate = String(req.body?.fromDate || defaultFrom).slice(0, 10);
        const toDate = String(req.body?.toDate || defaultTo).slice(0, 10);
        const fetchDetails = req.body?.fetchDetails !== false;

        // 1. Gọi VinInvoice API lấy danh sách hóa đơn đã phát hành (isIssued = 1)
        const searchRes = await vininvoiceService.searchInvoices({
            fromDate,
            toDate,
            onlyIssued: true,
            includeCancelled: false
        });
        const vinItems = searchRes.items || [];

        if (vinItems.length === 0) {
            return res.json({
                success: true,
                fromDate,
                toDate,
                total_from_vininvoice: 0,
                promoted_drafts: 0,
                imported_new: 0,
                updated_existing: 0,
                skipped_already_synced: 0,
                message: `Không tìm thấy hóa đơn đã ký nào trên VinInvoice trong khoảng ${fromDate} → ${toDate}.`
            });
        }

        // 2. Đọc toàn bộ hóa đơn hiện có của Pháp nhân hiện tại để đối chiếu chống trùng
        const existingRes = await pool.query(`
            SELECT id, ref_type, ref_id, customer_name, company_name, tax_code,
                   total_amount, amount_before_tax, vat_amount, vat_rate,
                   invoice_no, invoice_symbol, draft_code, status, einv_link,
                   issued_at, created_at, items_snapshot
            FROM invoices
        `);
        const existingRows = existingRes.rows || [];

        const byVinId = new Map();
        const byNoSymbol = new Map();
        const byId = new Map();
        const byRefId = new Map();
        const openDrafts = [];

        const normNo = (n) => String(n || '').trim().replace(/^0+/, '') || '';
        const normSym = (s) => String(s || '').trim().toUpperCase();

        for (const r of existingRows) {
            byId.set(String(r.id), r);
            if (r.ref_id) byRefId.set(String(r.ref_id).trim().toUpperCase(), r);
            const dc = String(r.draft_code || '').trim();
            const mVin = dc.match(/^VIN-(\d+)$/i);
            if (mVin) byVinId.set(mVin[1], r);
            const nNo = normNo(r.invoice_no);
            if (nNo) {
                byNoSymbol.set(`${nNo}|${normSym(r.invoice_symbol)}`, r);
                byNoSymbol.set(`${nNo}|*`, r);
            }
            const isIssued = r.status === 'ISSUED' || r.status === 'Đã Phát Hành';
            if (!isIssued) {
                openDrafts.push(r);
            }
        }

        const matchedDraftIds = new Set();
        let promotedDrafts = 0;
        let updatedExisting = 0;
        let skippedAlreadySynced = 0;
        const toInsert = [];

        for (const v of vinItems) {
            const vinId = String(v.invoiceId);
            const sym = String(v.invoiceFormSerial || `${v.invoiceForm || '1'}${v.invoiceSerial || ''}`).trim();
            const invNo = String(v.invoiceNo || '').trim();
            const nNo = normNo(invNo);
            const vTotal = Math.round(parseFloat(v.invoiceTotal || 0) || 0);
            const vDateMs = Number(v.issuedDate || v.invoiceDate || Date.now());
            const vMst = String(v.toPartyTaxId || '').trim();
            const vNameNorm = normStrForMatch(v.toPartyName || v.toName || '');

            // Tier 0: Đã tồn tại theo VIN-<invoiceId> hoặc Số HĐ + Ký hiệu
            let matched = byVinId.get(vinId)
                || (nNo ? (byNoSymbol.get(`${nNo}|${normSym(sym)}`) || byNoSymbol.get(`${nNo}|*`)) : null);

            // Tier 1: Khớp theo thirdPartyCode (ERP-INV-<id> hoặc mã đơn hàng DH-...)
            if (!matched && v.thirdPartyCode) {
                const tp = String(v.thirdPartyCode).trim();
                const mErp = tp.match(/^ERP-INV-(\d+)$/i);
                if (mErp && byId.has(mErp[1])) {
                    matched = byId.get(mErp[1]);
                } else if (byRefId.has(tp.toUpperCase())) {
                    matched = byRefId.get(tp.toUpperCase());
                }
            }

            // Tier 2: Tự khớp thông minh với các HĐ nháp chưa phát hành (DRAFT_CREATED / PENDING_DRAFT)
            if (!matched && vTotal > 0) {
                let bestCandidate = null;
                let bestScore = 0;
                for (const d of openDrafts) {
                    if (matchedDraftIds.has(d.id)) continue;
                    const dTotal = Math.round(parseFloat(d.total_amount || 0) || 0);
                    if (Math.abs(dTotal - vTotal) > 1500) continue; // lệch quá 1.500đ thì bỏ qua

                    const dDateMs = new Date(d.created_at || Date.now()).getTime();
                    const daysDiff = Math.abs(vDateMs - dDateMs) / (24 * 3600 * 1000);
                    if (daysDiff > 30) continue;

                    const dMst = String(d.tax_code || '').trim();
                    const dNameNorm = normStrForMatch(d.company_name || d.customer_name || '');
                    let score = 0;
                    if (vMst && dMst && vMst === dMst) score += 100;
                    else if (vNameNorm && dNameNorm && (vNameNorm === dNameNorm || vNameNorm.includes(dNameNorm) || dNameNorm.includes(vNameNorm))) score += 70;
                    else continue;

                    if (d.status === 'DRAFT_CREATED') score += 20;
                    score -= daysDiff; // ưu tiên ngày gần nhất
                    if (score > bestScore) {
                        bestScore = score;
                        bestCandidate = d;
                    }
                }
                if (bestCandidate && bestScore >= 60) {
                    matched = bestCandidate;
                    matchedDraftIds.add(bestCandidate.id);
                }
            }

            const fin = extractVinInvoiceFinancials(v, null);
            const nextDraftCode = `VIN-${vinId}`;

            if (matched) {
                const alreadyIssued = matched.status === 'ISSUED' || matched.status === 'Đã Phát Hành';
                if (alreadyIssued) {
                    const needsEnrich = !String(matched.draft_code || '').startsWith('VIN-')
                        || !matched.einv_link
                        || !matched.invoice_symbol
                        || String(matched.invoice_symbol).includes('AA/26E');
                    if (needsEnrich) {
                        await pool.query(`
                            UPDATE invoices
                            SET draft_code = COALESCE(NULLIF($1, ''), draft_code),
                                invoice_no = COALESCE(NULLIF($2, ''), invoice_no),
                                invoice_symbol = COALESCE(NULLIF($3, ''), invoice_symbol),
                                einv_link = COALESCE(NULLIF($4, ''), einv_link),
                                issued_at = COALESCE(issued_at, $5)
                            WHERE id = $6
                        `, [nextDraftCode, invNo, sym, fin.einvLink, fin.issuedAt, matched.id]);
                        updatedExisting++;
                    } else {
                        skippedAlreadySynced++;
                    }
                } else {
                    // Nâng HĐ Nháp -> ĐÃ KÝ & PHÁT HÀNH CHÍNH THỨC (ISSUED)!
                    await pool.query(`
                        UPDATE invoices
                        SET status = 'ISSUED',
                            provider = 'VinInvoice',
                            invoice_no = $1,
                            invoice_symbol = $2,
                            draft_code = $3,
                            issued_at = $4,
                            einv_link = COALESCE(NULLIF($5, ''), einv_link),
                            ktt_notes = $6
                        WHERE id = $7
                    `, [invNo, sym, nextDraftCode, fin.issuedAt, fin.einvLink, fin.kttNotes, matched.id]);
                    promotedDrafts++;
                }
                // Cập nhật index chống trùng trong chính phiên đồng bộ
                byVinId.set(vinId, { ...matched, status: 'ISSUED', draft_code: nextDraftCode, invoice_no: invNo, invoice_symbol: sym });
                if (nNo) byNoSymbol.set(`${nNo}|${normSym(sym)}`, matched);
            } else {
                toInsert.push(v);
            }
        }

        // 3. Với các hóa đơn mới kéo trực tiếp từ cổng VinInvoice:
        //    Gọi /detail song song (batch 8, tối đa 80 tờ mới nhất mỗi lượt để nhanh & lấy đúng tiền trước thuế / VAT 8%-10% / danh sách hàng hóa)
        const detailMap = new Map();
        if (fetchDetails && toInsert.length > 0) {
            const toHydrate = toInsert.slice(0, 80);
            const CONCURRENCY = 8;
            for (let i = 0; i < toHydrate.length; i += CONCURRENCY) {
                const batch = toHydrate.slice(i, i + CONCURRENCY);
                await Promise.all(batch.map(async (v) => {
                    try {
                        const d = await vininvoiceService.getInvoiceDetail(v.invoiceId);
                        detailMap.set(String(v.invoiceId), d);
                    } catch (_) {}
                }));
            }
        }

        let importedNew = 0;
        for (const v of toInsert) {
            const vinId = String(v.invoiceId);
            const detail = detailMap.get(vinId) || null;
            const fin = extractVinInvoiceFinancials(v, detail);
            const refId = `VIN-${fin.invNo || vinId}`;
            const draftCode = `VIN-${vinId}`;
            const itemsJson = JSON.stringify(
                fin.itemsSnapshot.length > 0
                    ? fin.itemsSnapshot
                    : [{
                        product_id: null,
                        accounting_code: 'VIN-SYNC',
                        accounting_name: `Hóa đơn GTGT #${fin.invNo} (${fin.symbol})`,
                        commercial_name: `Hóa đơn GTGT #${fin.invNo}`,
                        unit: 'HĐ',
                        quantity: 1,
                        unit_price: fin.preTax,
                        vat_rate: fin.vatRate,
                        vat_amount: fin.vatAmt,
                        total_amount: fin.total
                    }]
            );

            await pool.query(`
                INSERT INTO invoices (
                    ref_type, ref_id, customer_name, tax_code,
                    company_name, company_address, vat_email,
                    total_amount, amount_before_tax, vat_rate, vat_amount,
                    invoice_no, invoice_symbol, draft_code,
                    status, provider, items_snapshot, einv_link,
                    notes, ktt_notes, issued_at, created_at
                ) VALUES (
                    'VININVOICE', $1, $2, $3,
                    $4, $5, $6,
                    $7, $8, $9, $10,
                    $11, $12, $13,
                    'ISSUED', 'VinInvoice', $14::jsonb, $15,
                    $16, $17, $18, $18
                )
            `, [
                refId, fin.customerName, fin.taxCode,
                fin.companyName, fin.address, fin.email,
                fin.total, fin.preTax, fin.vatRate, fin.vatAmt,
                fin.invNo, fin.symbol, draftCode,
                itemsJson, fin.einvLink,
                `Kéo tự động từ VinInvoice (${fin.symbol} - #${fin.invNo})`,
                fin.kttNotes,
                fin.issuedAt
            ]);
            importedNew++;
        }

        const msgParts = [];
        if (promotedDrafts > 0) msgParts.push(`cập nhật ${promotedDrafts} HĐ nháp thành Đã Ký`);
        if (importedNew > 0) msgParts.push(`kéo mới ${importedNew} HĐ đã ký từ VinInvoice`);
        if (updatedExisting > 0) msgParts.push(`bổ sung mã tra cứu/PDF cho ${updatedExisting} HĐ cũ`);
        const summaryMsg = msgParts.length > 0
            ? `✅ Đồng bộ VinInvoice (${fromDate} → ${toDate}) thành công: ${msgParts.join(', ')}! (Tổng tìm thấy ${vinItems.length} HĐ đã ký)`
            : `✅ Toàn bộ ${vinItems.length} hóa đơn đã ký trong giai đoạn ${fromDate} → ${toDate} đã được đồng bộ đầy đủ trước đó!`;

        res.json({
            success: true,
            fromDate,
            toDate,
            account_username: searchRes.account_username,
            total_from_vininvoice: vinItems.length,
            promoted_drafts: promotedDrafts,
            imported_new: importedNew,
            updated_existing: updatedExisting,
            skipped_already_synced: skippedAlreadySynced,
            hydrated_details: detailMap.size,
            message: summaryMsg
        });
    } catch (err) {
        console.error('[Invoices /vininvoice/sync-signed] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5c-3. GET: TẢI / XEM TRỰC TIẾP FILE PDF HOẶC XML HÓA ĐƠN ĐÃ KÝ (ƯU TIÊN FILE ĐÃ LƯU TỪ ZIP/XML/PDF, FALLBACK VININVOICE)
router.get('/:id/vininvoice-file', async (req, res) => {
    try {
        await ensureSalesInvoiceImportSchema();
        const invRes = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [req.params.id]);
        if (!invRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn!' });
        const inv = invRes.rows[0];

        const fileType = String(req.query.type || 'pdf').toLowerCase() === 'xml' ? 'xml' : 'pdf';
        const safeNo = String(inv.invoice_no || inv.id).replace(/[^A-Za-z0-9_-]/g, '');
        const safeSym = String(inv.invoice_symbol || 'HD').replace(/[^A-Za-z0-9_-]/g, '');

        // Ưu tiên tệp XML / PDF đã được nạp và lưu trữ trực tiếp trong kho chứng từ ERP
        const storedUrl = fileType === 'xml' ? inv.xml_file_url : inv.pdf_file_url;
        if (storedUrl) {
            const storedBuf = await readStoredSalesFileBuffer(storedUrl);
            if (storedBuf && storedBuf.length > 0) {
                const fname = `HoaDon_${safeSym}_${safeNo}.${fileType}`;
                res.setHeader('Content-Type', fileType === 'xml' ? 'application/xml; charset=utf-8' : 'application/pdf');
                res.setHeader('Content-Disposition', `${fileType === 'pdf' ? 'inline' : 'attachment'}; filename="${fname}"`);
                res.setHeader('Content-Length', storedBuf.length);
                return res.send(storedBuf);
            }
            if (/^https?:\/\//i.test(storedUrl)) {
                return res.redirect(storedUrl);
            }
        }

        let vinId = '';
        const m = String(inv.draft_code || '').match(/^VIN-(\d+)$/i);
        if (m) vinId = m[1];

        // Nếu HĐ cũ chưa lưu VIN-<invoiceId>, thử tự tìm trên VinInvoice theo ngày phát hành + số hóa đơn
        if (!vinId && inv.invoice_no) {
            const dt = new Date(inv.issued_at || inv.created_at || Date.now());
            const dFrom = new Date(dt.getTime() - 3 * 24 * 3600 * 1000).toISOString().slice(0, 10);
            const dTo = new Date(dt.getTime() + 3 * 24 * 3600 * 1000).toISOString().slice(0, 10);
            const sRes = await vininvoiceService.searchInvoices({ fromDate: dFrom, toDate: dTo, onlyIssued: true }).catch(() => ({ items: [] }));
            const targetNo = String(inv.invoice_no).replace(/^0+/, '');
            const hit = (sRes.items || []).find(x => String(x.invoiceNo || '').replace(/^0+/, '') === targetNo);
            if (hit && hit.invoiceId) {
                vinId = String(hit.invoiceId);
                await pool.query(`UPDATE invoices SET draft_code = $1 WHERE id = $2`, [`VIN-${vinId}`, inv.id]).catch(() => {});
            }
        }

        if (!vinId) {
            return res.status(400).json({ success: false, error: `Hóa đơn này chưa có tệp ${fileType.toUpperCase()} lưu trữ và chưa liên kết VinInvoice! Hãy nạp tệp XML/PDF/ZIP hoặc bấm "Kéo HĐ Đã Ký".` });
        }

        const fileRes = await vininvoiceService.downloadInvoiceFile(vinId, fileType);
        const fname = `HoaDon_${safeSym}_${safeNo}.${fileRes.ext}`;

        res.setHeader('Content-Type', fileRes.contentType);
        res.setHeader('Content-Disposition', `${fileType === 'pdf' ? 'inline' : 'attachment'}; filename="${fname}"`);
        res.setHeader('Content-Length', fileRes.buffer.length);
        res.send(fileRes.buffer);
    } catch (err) {
        console.error('[Invoices /:id/vininvoice-file] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5c-4. POST: LÀM MỚI CHI TIẾT MẶT HÀNG & THUẾ SUẤT CHUẨN TỪ VININVOICE CHO 1 HÓA ĐƠN
router.post('/:id/refresh-vininvoice-detail', async (req, res) => {
    try {
        const invRes = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [req.params.id]);
        if (!invRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn!' });
        const inv = invRes.rows[0];
        const m = String(inv.draft_code || '').match(/^VIN-(\d+)$/i);
        if (!m) return res.status(400).json({ success: false, error: 'Hóa đơn chưa có mã liên kết VinInvoice (VIN-ID)!' });

        const detail = await vininvoiceService.getInvoiceDetail(m[1]);
        const fin = extractVinInvoiceFinancials(detail, detail);
        const updateRes = await pool.query(`
            UPDATE invoices
            SET company_name = COALESCE(NULLIF($1, ''), company_name),
                tax_code = COALESCE(NULLIF($2, ''), tax_code),
                company_address = COALESCE(NULLIF($3, ''), company_address),
                vat_email = COALESCE(NULLIF($4, ''), vat_email),
                amount_before_tax = $5,
                vat_amount = $6,
                vat_rate = $7,
                total_amount = $8,
                items_snapshot = CASE WHEN $9::jsonb <> '[]'::jsonb THEN $9::jsonb ELSE items_snapshot END,
                einv_link = COALESCE(NULLIF($10, ''), einv_link)
            WHERE id = $11
            RETURNING *
        `, [
            fin.companyName, fin.taxCode, fin.address, fin.email,
            fin.preTax, fin.vatAmt, fin.vatRate, fin.total,
            JSON.stringify(fin.itemsSnapshot || []), fin.einvLink, inv.id
        ]);
        res.json({ success: true, data: updateRes.rows[0], message: '✅ Đã cập nhật chi tiết hàng hóa & thuế chuẩn từ VinInvoice!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5d. POST: ĐẨY HÓA ĐƠN NHÁP TRỰC TIẾP LÊN VININVOICE QUA API (1-CHẠM)
router.post('/:id/push-vininvoice-api', async (req, res) => {
    try {
        const invRes = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [req.params.id]);
        if (invRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn này trên hệ thống!' });
        }

        const invoice = invRes.rows[0];
        let items = [];
        try {
            items = typeof invoice.items_snapshot === 'string' 
                ? JSON.parse(invoice.items_snapshot) 
                : (invoice.items_snapshot || []);
        } catch(e) {
            items = [];
        }

        if (items.length === 0) {
            return res.status(400).json({ success: false, error: 'Hóa đơn chưa có danh mục sản phẩm/dịch vụ để xuất HĐĐT!' });
        }

        // Gọi dịch vụ VinInvoice tạo HĐ nháp trên cổng
        const vinResult = await vininvoiceService.createDraftInvoice(invoice, items);

        const draftCode = `VIN-${vinResult.invoiceId}`;
        const symbol = vinResult.invoiceSerial ? `1${vinResult.invoiceSerial}` : (invoice.invoice_symbol || '1C26TMT');
        const kttNotes = `Đã đẩy nháp tự động qua API VinInvoice (ID: ${vinResult.invoiceId}, Ký hiệu: ${vinResult.invoiceSerial || 'C26TMT'}). Chờ Kế toán trưởng duyệt và cắm USB Token NewCA ký số trên cổng VinInvoice.`;

        const updateRes = await pool.query(`
            UPDATE invoices
            SET status = 'DRAFT_CREATED',
                provider = 'VinInvoice',
                invoice_symbol = $1,
                draft_code = $2,
                ktt_notes = $3
            WHERE id = $4
            RETURNING *
        `, [symbol, draftCode, kttNotes, req.params.id]);

        res.json({
            success: true,
            message: `🎉 Đã tạo Hóa Đơn Nháp thành công trên VinInvoice (Mã HĐ: ${vinResult.invoiceId})!`,
            data: updateRes.rows[0],
            vinResult: vinResult
        });
    } catch(err) {
        console.error('Lỗi đẩy HĐ lên VinInvoice API:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 6. POST: KẾ TOÁN TRƯỞNG XÁC NHẬN ĐÃ DUYỆT & PHÁT HÀNH TRÊN VININVOICE (ISSUED)
// Sau khi KTT đã ký số trên cổng VinInvoice, cập nhật số hóa đơn chính thức về ERP
router.post('/:id/confirm-issued', async (req, res) => {
    try {
        const { invoice_no, invoice_symbol, issued_at, einv_link, ktt_notes } = req.body;
        
        if (!invoice_no || invoice_no.trim() === '') {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập Số Hóa Đơn chính thức đã phát hành trên cổng e-Invoice!' });
        }

        const invRes = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [req.params.id]);
        if (invRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn' });

        const result = await pool.query(`
            UPDATE invoices 
            SET status = 'ISSUED',
                invoice_no = $1,
                invoice_symbol = COALESCE($2, invoice_symbol),
                issued_at = COALESCE($3, CURRENT_TIMESTAMP),
                einv_link = $4,
                ktt_notes = COALESCE($5, 'Kế toán trưởng đã xác nhận duyệt và phát hành trên cổng HĐĐT.')
            WHERE id = $6
            RETURNING *
        `, [
            invoice_no.trim(),
            invoice_symbol ? invoice_symbol.trim() : null,
            issued_at ? new Date(issued_at) : new Date(),
            einv_link || '',
            ktt_notes,
            req.params.id
        ]);

        res.json({
            success: true,
            message: `✅ Đã ghi nhận Hóa Đơn Chính Thức: #${invoice_no.trim()}! Hóa đơn đã sẵn sàng phục vụ Báo Cáo Thuế.`,
            data: result.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7. PUT: Chỉnh sửa thông tin hóa đơn & Dòng hàng kế toán (Trước khi xuất nháp)
router.put('/:id', async (req, res) => {
    try {
        const { 
            company_name, 
            tax_code, 
            company_address, 
            vat_email, 
            provider, 
            invoice_symbol, 
            items_snapshot,
            notes 
        } = req.body;

        let totalBeforeTax = 0;
        let totalVat = 0;
        let totalWithTax = 0;
        let normalizedItems = [];

        if (items_snapshot && Array.isArray(items_snapshot)) {
            normalizedItems = items_snapshot.map(item => {
                const qty = parseFloat(item.quantity) || 1;
                const unitPrice = parseFloat(item.unit_price) || 0;
                const vatRate = (item.vat_rate !== undefined && item.vat_rate !== null && item.vat_rate !== '') ? parseFloat(item.vat_rate) : 10;
                const lineNet = Math.round(qty * unitPrice);
                const lineVat = Math.round(lineNet * (vatRate / 100));
                const lineTotal = lineNet + lineVat;

                totalBeforeTax += lineNet;
                totalVat += lineVat;
                totalWithTax += lineTotal;

                return {
                    product_id: item.product_id || null,
                    accounting_code: item.accounting_code || 'HH-001',
                    accounting_name: item.accounting_name || 'Hàng hóa dịch vụ',
                    commercial_name: item.commercial_name || item.accounting_name,
                    unit: item.unit || 'Bộ',
                    quantity: qty,
                    unit_price: unitPrice,
                    vat_rate: vatRate,
                    vat_amount: lineVat,
                    total_amount: lineTotal
                };
            });
        }

        const updateRes = await pool.query(`
            UPDATE invoices 
            SET company_name = COALESCE($1, company_name),
                tax_code = COALESCE($2, tax_code),
                company_address = COALESCE($3, company_address),
                vat_email = COALESCE($4, vat_email),
                provider = COALESCE($5, provider),
                invoice_symbol = COALESCE($6, invoice_symbol),
                items_snapshot = CASE WHEN $7::jsonb IS NOT NULL THEN $7::jsonb ELSE items_snapshot END,
                amount_before_tax = CASE WHEN $8::numeric > 0 THEN $8::numeric ELSE amount_before_tax END,
                vat_amount = CASE WHEN $9::numeric > 0 THEN $9::numeric ELSE vat_amount END,
                total_amount = CASE WHEN $10::numeric > 0 THEN $10::numeric ELSE total_amount END,
                notes = COALESCE($11, notes)
            WHERE id = $12
            RETURNING *
        `, [
            company_name,
            tax_code,
            company_address,
            vat_email,
            provider,
            invoice_symbol,
            normalizedItems.length > 0 ? JSON.stringify(normalizedItems) : null,
            totalBeforeTax > 0 ? totalBeforeTax : null,
            totalVat > 0 ? totalVat : null,
            totalWithTax > 0 ? totalWithTax : null,
            notes,
            req.params.id
        ]);

        res.json({ success: true, message: 'Đã cập nhật thông tin hóa đơn', data: updateRes.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8. POST: Nhập hóa đơn ngoại tuyến / Thủ công (Xuất trực tiếp ngoài cổng VinInvoice)
router.post('/manual', async (req, res) => {
    try {
        const { 
            invoice_no, 
            invoice_symbol,
            issued_at, 
            company_name, 
            tax_code, 
            company_address,
            total_amount, 
            vat_rate, 
            vat_amount, 
            item_name,
            einv_link,
            notes 
        } = req.body;

        if (!invoice_no || !total_amount) {
            return res.status(400).json({ success: false, error: 'Vui lòng điền đủ Số Hóa Đơn và Doanh Thu!' });
        }

        const rate = (vat_rate !== undefined && vat_rate !== null && vat_rate !== '') ? parseFloat(vat_rate) : 10;
        const total = parseFloat(total_amount);
        const vat = vat_amount !== undefined ? parseFloat(vat_amount) : Math.round(total * (rate / 100));
        const totalWithTax = total + vat;

        const manualItem = [{
            accounting_code: 'HH-NGOAITUYEN',
            accounting_name: item_name || 'Hàng hóa, dịch vụ năng lượng mặt trời',
            unit: 'Gói',
            quantity: 1,
            unit_price: total,
            vat_rate: rate,
            vat_amount: vat,
            total_amount: totalWithTax
        }];

        const result = await pool.query(`
            INSERT INTO invoices (
                ref_type, ref_id, company_name, tax_code, company_address,
                total_amount, amount_before_tax, vat_rate, vat_amount, 
                invoice_no, invoice_symbol, status, provider, 
                items_snapshot, einv_link, notes, ktt_notes, issued_at
            ) VALUES (
                'MANUAL', 'Nhập Ngoại Tuyến', $1, $2, $3,
                $4, $5, $6, $7,
                $8, $9, 'ISSUED', 'VinInvoice (Ngoài hệ thống)',
                $10, $11, $12, 'Hóa đơn xuất trực tiếp trên cổng VinInvoice được ghi nhận vào sổ thuế', $13
            ) RETURNING *
        `, [
            company_name || 'Khách Lẻ',
            tax_code || '',
            company_address || '',
            totalWithTax,
            total,
            rate,
            vat,
            invoice_no.trim(),
            invoice_symbol || '1C26T-AA/26E',
            JSON.stringify(manualItem),
            einv_link || '',
            notes || 'Hóa đơn ngoại tuyến',
            issued_at ? new Date(issued_at) : new Date()
        ]);

        res.json({ success: true, data: result.rows[0], message: 'Đã lưu hóa đơn ngoại tuyến thành công!' });
    } catch (err) { 
        res.status(500).json({ success: false, error: err.message }); 
    }
});

// 9. DELETE: Hủy / Xóa hóa đơn nháp
router.delete('/:id', async (req, res) => {
    try {
        const inv = await pool.query(`SELECT status, invoice_no FROM invoices WHERE id = $1`, [req.params.id]);
        if (inv.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn' });
        
        if (inv.rows[0].status === 'ISSUED' || inv.rows[0].status === 'Đã Phát Hành') {
            return res.status(400).json({ 
                success: false, 
                error: 'Hóa đơn đã xuất chính thức (# ' + inv.rows[0].invoice_no + ') không được tự ý xóa! Vui lòng lập biên bản điều chỉnh/hủy hóa đơn theo quy định Thuế.' 
            });
        }

        await pool.query(`DELETE FROM invoices WHERE id = $1`, [req.params.id]);
        res.json({ success: true, message: 'Đã xóa bản ghi hóa đơn nháp' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ===================================
// PHÂN HỆ HÓA ĐƠN ĐẦU VÀO (EXPENSES — CHUẨN THÔNG TƯ 78/2021)
// ===================================
const taxReportService = require('../services/taxReport.service');

router.get('/expenses', async (req, res) => {
    try {
        await taxReportService.ensureTaxSchema(pool);
        const { period, period_type } = req.query;
        let query = `SELECT * FROM expenses`;
        const params = [];
        if (period) {
            const bounds = taxReportService.resolveTaxPeriod(period_type || '', period);
            params.push(bounds.startDate, bounds.endDate);
            query += ` WHERE expense_date >= $1::date AND expense_date < $2::date`;
        }
        query += ` ORDER BY expense_date DESC, id DESC`;
        const result = await pool.query(query, params);
        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/expenses', async (req, res) => {
    try {
        await taxReportService.ensureTaxSchema(pool);
        const b = req.body || {};
        const expDate = b.expense_date || new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const hasInv = b.has_invoice !== false;
        const invForm = String(b.invoice_form || '1').trim();
        const invSym = String(b.invoice_symbol || '').trim().toUpperCase();
        const invNo = String(b.invoice_no || '').trim();
        const vendorName = String(b.vendor_name || '').trim();
        const vendorMst = String(b.vendor_tax_code || '').trim();
        if (!vendorName) return res.status(400).json({ success: false, error: 'Vui lòng nhập Tên Nhà Cung Cấp / Người bán!' });

        const preTax = Math.round(parseFloat(b.amount_before_tax || 0) || 0);
        const vatRate = Math.round(parseFloat(b.vat_rate || 0) || 0);
        const vatAmt = b.vat_amount !== undefined && b.vat_amount !== ''
            ? Math.round(parseFloat(b.vat_amount) || 0)
            : Math.round(preTax * (vatRate / 100));
        const totAmt = b.total_amount !== undefined && parseFloat(b.total_amount) > 0
            ? Math.round(parseFloat(b.total_amount))
            : (preTax + vatAmt);

        // Chống nhập trùng hóa đơn đầu vào (cùng MST + Ký hiệu + Số HĐ)
        if (hasInv && invNo && vendorMst) {
            const dup = await pool.query(`
                SELECT id FROM expenses
                WHERE has_invoice = true
                  AND UPPER(COALESCE(vendor_tax_code, '')) = UPPER($1)
                  AND UPPER(COALESCE(invoice_no, '')) = UPPER($2)
                  AND UPPER(COALESCE(invoice_symbol, '')) = UPPER($3)
                LIMIT 1
            `, [vendorMst, invNo, invSym]);
            if (dup.rows.length > 0) {
                return res.status(409).json({
                    success: false,
                    error: `⚠️ Hóa đơn đầu vào #${invNo} (${invSym}) của MST ${vendorMst} đã tồn tại trong sổ thuế!`
                });
            }
        }

        const result = await pool.query(`
            INSERT INTO expenses (
                expense_date, category, description, vendor_name, vendor_tax_code,
                has_invoice, invoice_form, invoice_symbol, invoice_no,
                amount_before_tax, vat_rate, vat_amount, total_amount,
                deductible, is_import_vat, payment_type, has_unc, unc_ref, po_code, tax_status, notes
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9,
                $10, $11, $12, $13,
                $14, $15, $16, $17, $18, $19, $20, $21
            ) RETURNING *
        `, [
            expDate, b.category || 'Nhập Hàng Hóa & Vật Tư', b.description || '',
            vendorName, vendorMst, hasInv, invForm, invSym, invNo,
            preTax, vatRate, vatAmt, totAmt,
            b.deductible !== false, Boolean(b.is_import_vat), b.payment_type || 'BANK',
            Boolean(b.has_unc), String(b.unc_ref || '').trim(),
            String(b.po_code || '').trim().toUpperCase(),
            hasInv ? 'CO_HOA_DON' : 'KHONG_HOA_DON',
            String(b.notes || '').trim()
        ]);
        res.json({ success: true, data: result.rows[0], message: `✅ Đã lưu hóa đơn đầu vào #${invNo || result.rows[0].id}!` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put('/expenses/:id', async (req, res) => {
    try {
        await taxReportService.ensureTaxSchema(pool);
        const curRes = await pool.query(`SELECT * FROM expenses WHERE id = $1`, [req.params.id]);
        if (!curRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn đầu vào!' });
        const cur = curRes.rows[0];
        const b = req.body || {};

        const nextPre = b.amount_before_tax !== undefined ? Math.round(parseFloat(b.amount_before_tax) || 0) : cur.amount_before_tax;
        const nextRate = b.vat_rate !== undefined ? Math.round(parseFloat(b.vat_rate) || 0) : cur.vat_rate;
        const nextVat = b.vat_amount !== undefined ? Math.round(parseFloat(b.vat_amount) || 0) : cur.vat_amount;
        const nextTot = b.total_amount !== undefined ? Math.round(parseFloat(b.total_amount) || 0) : (Number(nextPre) + Number(nextVat));

        const upd = await pool.query(`
            UPDATE expenses
            SET expense_date = COALESCE($1, expense_date),
                category = COALESCE($2, category),
                description = COALESCE($3, description),
                vendor_name = COALESCE($4, vendor_name),
                vendor_tax_code = COALESCE($5, vendor_tax_code),
                has_invoice = COALESCE($6, has_invoice),
                invoice_form = COALESCE($7, invoice_form),
                invoice_symbol = COALESCE($8, invoice_symbol),
                invoice_no = COALESCE($9, invoice_no),
                amount_before_tax = $10,
                vat_rate = $11,
                vat_amount = $12,
                total_amount = $13,
                deductible = COALESCE($14, deductible),
                is_import_vat = COALESCE($15, is_import_vat),
                payment_type = COALESCE($16, payment_type),
                has_unc = COALESCE($17, has_unc),
                unc_ref = COALESCE($18, unc_ref),
                po_code = COALESCE($19, po_code),
                notes = COALESCE($20, notes)
            WHERE id = $21
            RETURNING *
        `, [
            b.expense_date || null,
            b.category !== undefined ? b.category : null,
            b.description !== undefined ? b.description : null,
            b.vendor_name !== undefined ? b.vendor_name : null,
            b.vendor_tax_code !== undefined ? b.vendor_tax_code : null,
            b.has_invoice !== undefined ? Boolean(b.has_invoice) : null,
            b.invoice_form !== undefined ? String(b.invoice_form) : null,
            b.invoice_symbol !== undefined ? String(b.invoice_symbol).toUpperCase() : null,
            b.invoice_no !== undefined ? String(b.invoice_no) : null,
            nextPre, nextRate, nextVat, nextTot,
            b.deductible !== undefined ? Boolean(b.deductible) : null,
            b.is_import_vat !== undefined ? Boolean(b.is_import_vat) : null,
            b.payment_type !== undefined ? String(b.payment_type) : null,
            b.has_unc !== undefined ? Boolean(b.has_unc) : null,
            b.unc_ref !== undefined ? String(b.unc_ref) : null,
            b.po_code !== undefined ? String(b.po_code).toUpperCase() : null,
            b.notes !== undefined ? String(b.notes) : null,
            req.params.id
        ]);
        res.json({ success: true, data: upd.rows[0], message: '✅ Đã cập nhật hóa đơn đầu vào!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.delete('/expenses/:id', async (req, res) => {
    try {
        const del = await pool.query(`DELETE FROM expenses WHERE id = $1 RETURNING id`, [req.params.id]);
        if (!del.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy dòng cần xóa!' });
        res.json({ success: true, message: '🗑️ Đã xóa hóa đơn đầu vào!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Dọn sạch các dòng chi lương/BHXH/nội bộ bị đánh dấu nhầm has_invoice=true nhưng không có số HĐ, MST & VAT=0
router.post('/expenses/cleanup-non-vat', async (req, res) => {
    try {
        const r = await pool.query(`
            UPDATE expenses
            SET has_invoice = FALSE
            WHERE has_invoice = TRUE
              AND COALESCE(TRIM(invoice_no), '') = ''
              AND COALESCE(TRIM(vendor_tax_code), '') = ''
              AND COALESCE(vat_amount, 0) <= 0
            RETURNING id
        `);
        res.json({
            success: true,
            cleaned: r.rowCount || 0,
            message: `✅ Đã tách ${r.rowCount || 0} khoản chi nội bộ (lương/BHXH không có hóa đơn VAT) ra khỏi Bảng kê Mua vào 01-2/GTGT!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// API BÓC TÁCH HÀNG LOẠT FILE XML HÓA ĐƠN ĐẦU VÀO CHUẨN THÔNG TƯ 78/2021 (Hỗ trợ 1 hoặc nhiều file!)
const uploadXmlMulti = upload.fields([{ name: 'files', maxCount: 50 }, { name: 'file', maxCount: 1 }]);
router.post('/upload-xml', uploadXmlMulti, async (req, res) => {
    const fileList = [
        ...((req.files && req.files.files) || []),
        ...((req.files && req.files.file) || [])
    ];
    if (fileList.length === 0) {
        return res.status(400).json({ success: false, error: 'Vui lòng chọn ít nhất 1 tệp XML hóa đơn điện tử!' });
    }

    try {
        await taxReportService.ensureTaxSchema(pool);
        // Lấy MST công ty hiện tại để cảnh báo nếu XML xuất nhầm MST người mua
        const mstRes = await pool.query(`SELECT setting_value FROM system_settings WHERE setting_key IN ('tax_code','quote_store_tax') LIMIT 1`).catch(() => ({ rows: [] }));
        const myMst = String(mstRes.rows[0]?.setting_value || '').replace(/\s+/g, '');

        const inserted = [];
        const skippedDup = [];
        const errors = [];
        const warnings = [];

        for (const f of fileList) {
            try {
                const xmlData = fs.readFileSync(f.path, 'utf8');
                const parsed = taxReportService.parseVietnamEInvoiceXml(xmlData);
                const invNo = parsed.invoice_no || ('XML-' + Date.now().toString().slice(-6));

                // Kiểm tra trùng theo MST người bán + Ký hiệu + Số HĐ
                if (parsed.invoice_no && parsed.vendor_tax_code) {
                    const dup = await pool.query(`
                        SELECT id FROM expenses
                        WHERE has_invoice = true
                          AND UPPER(COALESCE(vendor_tax_code, '')) = UPPER($1)
                          AND UPPER(COALESCE(invoice_no, '')) = UPPER($2)
                          AND UPPER(COALESCE(invoice_symbol, '')) = UPPER($3)
                        LIMIT 1
                    `, [parsed.vendor_tax_code, parsed.invoice_no, parsed.invoice_symbol || '']);
                    if (dup.rows.length > 0) {
                        skippedDup.push(`${parsed.invoice_symbol || ''} #${invNo} (${parsed.vendor_name})`);
                        continue;
                    }
                }

                if (myMst && parsed.buyer_tax_code && parsed.buyer_tax_code.replace(/\s+/g, '') !== myMst) {
                    warnings.push(`⚠️ HĐ #${invNo} (${parsed.vendor_name}) có MST người mua "${parsed.buyer_tax_code}" KHÁC MST công ty hiện tại (${myMst})!`);
                }

                const noteParts = [];
                if (parsed.cqt_code) noteParts.push(`Mã CQT: ${parsed.cqt_code}`);
                if (parsed.payment_method) noteParts.push(`TT: ${parsed.payment_method}`);

                const ins = await pool.query(`
                    INSERT INTO expenses (
                        expense_date, category, description, vendor_name, vendor_tax_code,
                        has_invoice, invoice_form, invoice_symbol, invoice_no,
                        amount_before_tax, vat_rate, vat_amount, total_amount,
                        deductible, payment_type, has_unc, xml_file_url, tax_status, notes
                    ) VALUES (
                        $1, 'Nhập Hàng Hóa & Vật Tư', $2, $3, $4,
                        true, $5, $6, $7,
                        $8, $9, $10, $11,
                        true, $12, false, $13, 'CO_HOA_DON', $14
                    ) RETURNING *
                `, [
                    parsed.expense_date, parsed.description, parsed.vendor_name, parsed.vendor_tax_code,
                    parsed.invoice_form, parsed.invoice_symbol, invNo,
                    parsed.amount_before_tax, parsed.vat_rate, parsed.vat_amount, parsed.total_amount,
                    parsed.payment_type, '/uploads/invoices/' + path.basename(f.path), noteParts.join(' · ')
                ]);
                inserted.push(ins.rows[0]);
            } catch (fileErr) {
                errors.push(`${f.originalname}: ${fileErr.message}`);
            }
        }

        const msg = inserted.length > 0
            ? `✅ Đã bóc tách thành công ${inserted.length}/${fileList.length} hóa đơn XML chuẩn TT78!` +
              (skippedDup.length ? ` (Bỏ qua ${skippedDup.length} HĐ trùng)` : '') +
              (warnings.length ? `\n${warnings.join('\n')}` : '')
            : (skippedDup.length > 0
                ? `ℹ️ Toàn bộ ${skippedDup.length} tệp XML đã tồn tại trong sổ hóa đơn đầu vào (không tạo trùng)!`
                : `❌ Không đọc được tệp XML nào: ${errors.join('; ')}`);

        res.json({
            success: inserted.length > 0 || skippedDup.length > 0,
            data: inserted[0] || null,
            inserted_count: inserted.length,
            duplicate_count: skippedDup.length,
            warnings,
            errors,
            message: msg
        });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Lỗi bóc tách file XML: ' + err.message });
    }
});

// ĐIỀU CHỈNH NHÓM CHỈ TIÊU / THUẾ SUẤT / LOẠI TRỪ HÓA ĐƠN BÁN RA NGAY TỪ BẢNG CHI TIẾT TỜ KHAI 01/GTGT
router.put('/:id/tax-adjust', async (req, res) => {
    try {
        await taxReportService.ensureTaxSchema(pool);
        const curRes = await pool.query(`SELECT * FROM invoices WHERE id = $1`, [req.params.id]);
        if (!curRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn bán ra!' });
        const cur = curRes.rows[0];
        const b = req.body || {};

        const validCats = ['NORMAL', 'KCT', 'KTT_32A', 'EXCLUDED'];
        const nextCat = validCats.includes(String(b.tax_category || '').toUpperCase())
            ? String(b.tax_category).toUpperCase()
            : (cur.tax_category || 'NORMAL');
        const nextRate = b.vat_rate !== undefined ? Math.round(parseFloat(b.vat_rate) || 0) : Math.round(parseFloat(cur.vat_rate || 0) || 0);
        const nextPre = b.amount_before_tax !== undefined ? Math.round(parseFloat(b.amount_before_tax) || 0) : Math.round(parseFloat(cur.amount_before_tax || 0) || 0);
        const nextVat = (nextCat === 'KCT' || nextCat === 'KTT_32A' || nextRate === 0)
            ? 0
            : (b.vat_amount !== undefined ? Math.round(parseFloat(b.vat_amount) || 0) : Math.round(nextPre * nextRate / 100));
        const nextTot = b.total_amount !== undefined && parseFloat(b.total_amount) > 0
            ? Math.round(parseFloat(b.total_amount))
            : (nextPre + nextVat);

        const upd = await pool.query(`
            UPDATE invoices
            SET tax_category = $1,
                vat_rate = $2,
                amount_before_tax = $3,
                vat_amount = $4,
                total_amount = $5,
                company_name = COALESCE(NULLIF($6, ''), company_name),
                tax_code = COALESCE($7, tax_code),
                tax_adjust_note = COALESCE($8, tax_adjust_note)
            WHERE id = $9
            RETURNING *
        `, [
            nextCat, nextRate, nextPre, nextVat, nextTot,
            b.company_name !== undefined ? String(b.company_name).trim() : '',
            b.tax_code !== undefined ? String(b.tax_code).trim() : null,
            b.tax_adjust_note !== undefined ? String(b.tax_adjust_note).trim() : null,
            req.params.id
        ]);
        res.json({ success: true, data: upd.rows[0], message: '✅ Đã điều chỉnh hóa đơn trên tờ khai 01/GTGT!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// NẠP HÓA ĐƠN BÁN HÀNG NHANH (TƯƠNG ĐƯƠNG PHÂN HỆ HÓA ĐƠN ĐẦU VÀO)
// - Hỗ trợ 1 tệp .ZIP cả năm (tối đa 5.000 tệp / 300 MB) giải nén streaming + thanh tiến độ live
// - Hỗ trợ chọn / kéo thả nhiều tệp .XML (TT78) & .PDF lẻ (tự ghép cặp XML+PDF)
// - Hỗ trợ nhập Excel bảng kê "Kết xuất danh sách hóa đơn bán ra" (TCT / VinInvoice / MISA / VNPT)
// - Tự động lọc bỏ HĐ đầu vào của NCC (chống nạp nhầm)
// - Tự động khớp & nâng HĐ Chờ Xuất / Đã Nạp Cổng sang ĐÃ KÝ (ISSUED), chống trùng 100%
// =========================================================================
function cleanSalesMst(s) {
    return String(s || '').replace(/[^0-9-]/g, '').trim();
}
function stripSalesZeros(no) {
    const s = String(no || '').trim().replace(/^0+/, '');
    return s || String(no || '').trim();
}
function normSalesSym(sym) {
    return String(sym || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}
function isLikelyInputInvoice(parsed, myMst) {
    const me = cleanSalesMst(myMst);
    if (!me || me.length < 10) return false;
    const seller = cleanSalesMst(parsed.vendor_tax_code);
    const buyer = cleanSalesMst(parsed.buyer_tax_code);
    if (seller && seller !== me && buyer && buyer === me) return true;
    return false;
}
function buildSalesItemsFromParsed(parsed) {
    const rawItems = Array.isArray(parsed.items_snapshot) ? parsed.items_snapshot : [];
    const defaultRate = Number.isFinite(Number(parsed.vat_rate)) ? Math.round(Number(parsed.vat_rate)) : 8;
    const mapped = rawItems.map((it, idx) => {
        const name = String(it.product_name || it.accounting_name || it.commercial_name || '').trim();
        if (!name) return null;
        const qty = Number(it.quantity) || 1;
        const amt = Math.round(Number(it.amount) || (qty * (Number(it.unit_price) || 0)) || 0);
        const unitPrice = Number(it.unit_price) || (qty > 0 ? Math.round(amt / qty) : amt);
        const rateMatch = String(it.vat_rate ?? '').match(/(\d+(?:\.\d+)?)/);
        const lineRate = rateMatch ? Math.round(parseFloat(rateMatch[1])) : defaultRate;
        const lineVat = Math.round(amt * lineRate / 100);
        return {
            product_id: null,
            accounting_code: `XML-${idx + 1}`,
            accounting_name: name,
            commercial_name: name,
            unit: String(it.unit || 'Cái').trim() || 'Cái',
            quantity: qty,
            unit_price: unitPrice,
            vat_rate: lineRate,
            vat_amount: lineVat,
            total_amount: amt + lineVat
        };
    }).filter(Boolean);

    if (mapped.length > 0) return mapped;
    const preTax = Math.round(Number(parsed.amount_before_tax) || 0);
    const vatAmt = Math.round(Number(parsed.vat_amount) || 0);
    const total = Math.round(Number(parsed.total_amount) || (preTax + vatAmt));
    return [{
        product_id: null,
        accounting_code: parsed.source_type === 'EXCEL_IMPORT' ? 'TCT-EXCEL' : 'XML-TT78',
        accounting_name: parsed.description || `Hóa đơn GTGT bán ra ${parsed.invoice_symbol || ''} #${parsed.invoice_no || ''}`.trim(),
        commercial_name: parsed.description || `Hóa đơn GTGT #${parsed.invoice_no || ''}`,
        unit: 'HĐ',
        quantity: 1,
        unit_price: preTax,
        vat_rate: defaultRate,
        vat_amount: vatAmt,
        total_amount: total
    }];
}
function isPlaceholderSalesItems(itemsRaw) {
    let arr = itemsRaw;
    if (typeof arr === 'string') {
        try { arr = JSON.parse(arr); } catch (_) { arr = []; }
    }
    if (!Array.isArray(arr) || arr.length === 0) return true;
    if (arr.length === 1) {
        const code = String(arr[0]?.accounting_code || '').toUpperCase();
        if (['VIN-SYNC', 'TCT-EXCEL', 'XML-TT78', 'MANUAL', 'DV-SOLAR-01'].includes(code)) return true;
    }
    return false;
}
function parseIsoIssueDate(ymd) {
    const s = String(ymd || '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return new Date(`${s.slice(0, 10)}T08:00:00+07:00`);
    return new Date();
}

async function getMySalesCompanyTaxCode() {
    try {
        const r = await pool.query(`SELECT setting_value FROM system_settings WHERE setting_key IN ('tax_code', 'quote_store_tax') LIMIT 1`);
        return cleanSalesMst(r.rows[0]?.setting_value || '');
    } catch (_) {
        return '';
    }
}

router.get('/sales-upload-job/:jobId', (req, res) => {
    pruneOldSalesZipJobs();
    const job = salesZipJobs.get(String(req.params.jobId || ''));
    if (!job) {
        return res.status(404).json({ success: false, error: 'Không tìm thấy tiến trình xử lý tệp ZIP (hoặc đã hết hạn).' });
    }
    const activeDb = getActiveSalesDbKey();
    if (job.db_key && job.db_key !== activeDb) {
        return res.status(403).json({ success: false, error: 'Tiến trình này thuộc pháp nhân khác!' });
    }
    res.json({
        success: true,
        job: {
            job_id: job.job_id,
            status: job.status,
            filename: job.filename,
            total: job.total,
            processed: job.processed,
            percent: job.total > 0 ? Math.min(100, Math.round((job.processed / job.total) * 100)) : (job.status === 'DONE' ? 100 : 0),
            inserted_count: job.inserted_count,
            promoted_count: job.promoted_count,
            enriched_count: job.enriched_count,
            duplicate_count: job.duplicate_count,
            skipped_input_invoices: job.skipped_input_invoices,
            truncated: job.truncated,
            warnings: job.warnings.slice(0, 15),
            errors: job.errors.slice(0, 15),
            message: job.message,
            error: job.error || ''
        }
    });
});

router.post('/sales-import/upload-xml', (req, res, next) => {
    uploadSalesXml.fields([{ name: 'files', maxCount: 150 }, { name: 'file', maxCount: 1 }])(req, res, (err) => {
        if (err) {
            const msg = err.code === 'LIMIT_FILE_SIZE'
                ? 'Tệp tải lên vượt quá giới hạn tối đa 300 MB!'
                : err.message;
            return res.status(400).json({ success: false, error: msg });
        }
        next();
    });
}, async (req, res) => {
    const fileList = [
        ...((req.files && req.files.files) || []),
        ...((req.files && req.files.file) || [])
    ];
    const cleanupAllTempFiles = () => fileList.forEach(f => safeUnlinkSalesTemp(f && f.path));

    if (!fileList.length) {
        return res.status(400).json({ success: false, error: 'Vui lòng chọn 1 tệp .ZIP cả năm hoặc tệp .XML / .PDF hóa đơn bán hàng!' });
    }

    const zipFiles = fileList.filter(f => path.extname(f.originalname || '').toLowerCase() === '.zip');
    if (zipFiles.length > 1 || (zipFiles.length === 1 && fileList.length > 1)) {
        cleanupAllTempFiles();
        return res.status(400).json({
            success: false,
            error: 'Mỗi lần chỉ được tải lên 1 tệp .ZIP duy nhất! (Mỗi tệp .ZIP cả năm hỗ trợ tối đa 5.000 tệp bên trong, tối đa 300 MB).'
        });
    }

    try {
        await ensureSalesInvoiceImportSchema();
        const myMst = await getMySalesCompanyTaxCode();
        const targetInvoiceId = req.body?.target_invoice_id ? parseInt(req.body.target_invoice_id, 10) : null;
        const companyCtx = pool.getCompanyContext ? pool.getCompanyContext() : null;
        const dbKey = getActiveSalesDbKey();

        const createSalesBatchRunner = async () => {
            const existingRes = await pool.query(`
                SELECT id, ref_type, ref_id, customer_name, company_name, company_address, vat_email, tax_code,
                       total_amount, amount_before_tax, vat_amount, vat_rate,
                       invoice_no, invoice_symbol, draft_code, status, provider, einv_link,
                       xml_file_url, pdf_file_url, cqt_code, items_snapshot, issued_at, created_at
                FROM invoices
            `);
            const existingRows = existingRes.rows || [];
            const byNoSym = new Map();
            const byNoOnly = new Map();
            const openDrafts = [];
            const byId = new Map();

            const registerRow = (r) => {
                byId.set(Number(r.id), r);
                const nNo = stripSalesZeros(r.invoice_no);
                const nSym = normSalesSym(r.invoice_symbol);
                if (nNo) {
                    if (nSym) byNoSym.set(`${nNo}|${nSym}`, r);
                    if (!byNoOnly.has(nNo)) byNoOnly.set(nNo, r);
                }
            };
            for (const r of existingRows) {
                registerRow(r);
                const isIssued = r.status === 'ISSUED' || r.status === 'Đã Phát Hành';
                if (!isIssued) openDrafts.push(r);
            }

            const stats = {
                inserted_count: 0,
                promoted_count: 0,
                enriched_count: 0,
                duplicate_count: 0,
                skipped_input_invoices: 0,
                warnings: [],
                errors: []
            };
            const matchedDraftIds = new Set();
            const matchedPdfInvIds = new Set();
            let targetDraftConsumed = false;

            const uploadMediaPair = async (xmlBuffer, xmlName, pdfFile, invNo) => {
                let xmlUrl = '';
                let pdfUrl = '';
                if (xmlBuffer && Buffer.isBuffer(xmlBuffer) && xmlBuffer.length > 0) {
                    try {
                        const up = await googleDriveService.uploadFile({
                            buffer: xmlBuffer,
                            originalname: xmlName || `sales-einvoice-${invNo}.xml`,
                            mimetype: 'application/xml',
                            subfolder: 'sales-invoices'
                        });
                        xmlUrl = up.url || '';
                    } catch (_) {}
                }
                if (pdfFile && pdfFile.buffer && Buffer.isBuffer(pdfFile.buffer) && pdfFile.buffer.length > 0) {
                    try {
                        const upPdf = await googleDriveService.uploadFile({
                            buffer: pdfFile.buffer,
                            originalname: pdfFile.name || `sales-einvoice-${invNo}.pdf`,
                            mimetype: 'application/pdf',
                            subfolder: 'sales-invoices'
                        });
                        pdfUrl = upPdf.url || '';
                    } catch (_) {}
                }
                return { xmlUrl, pdfUrl };
            };

            const processOneSalesPair = async (entry) => {
                try {
                    const parsed = entry.parsed || {};
                    const invNo = String(parsed.invoice_no || '').trim();
                    const invSym = String(parsed.invoice_symbol || '').trim().toUpperCase();

                    if (isLikelyInputInvoice(parsed, myMst)) {
                        stats.skipped_input_invoices++;
                        return;
                    }
                    if (!invNo && (parsed.total_amount || 0) <= 0 && (parsed.amount_before_tax || 0) <= 0) {
                        if (stats.warnings.length < 20) stats.warnings.push(`⏭️ Bỏ qua "${entry.xmlName}" (không phải HĐ GTGT hợp lệ).`);
                        return;
                    }

                    const sellerMst = cleanSalesMst(parsed.vendor_tax_code);
                    if (myMst && sellerMst && sellerMst !== myMst && stats.warnings.length < 20) {
                        stats.warnings.push(`⚠️ HĐ #${invNo || entry.xmlName} có MST người bán "${sellerMst}" khác MST công ty (${myMst}).`);
                    }

                    const nNo = stripSalesZeros(invNo);
                    const nSym = normSalesSym(invSym);
                    let existing = (nNo && nSym) ? byNoSym.get(`${nNo}|${nSym}`) : null;
                    if (!existing && nNo) {
                        const cand = byNoOnly.get(nNo);
                        if (cand) {
                            const candSym = normSalesSym(cand.invoice_symbol);
                            if (!candSym || !nSym || candSym === nSym || String(cand.invoice_symbol || '').includes('AA/26E')) {
                                existing = cand;
                            }
                        }
                    }

                    const salesItems = buildSalesItemsFromParsed(parsed);
                    const hasRealItems = Array.isArray(parsed.items_snapshot) && parsed.items_snapshot.length > 0;
                    const buyerCompany = String(parsed.buyer_name || parsed.buyer_person_name || 'Khách Lẻ').trim() || 'Khách Lẻ';
                    const buyerPerson = String(parsed.buyer_person_name || parsed.buyer_name || 'Khách Lẻ').trim() || 'Khách Lẻ';
                    const buyerMst = cleanSalesMst(parsed.buyer_tax_code);
                    const buyerAddr = String(parsed.buyer_address || '').trim();
                    const buyerEmail = String(parsed.buyer_email || '').trim();
                    const issuedAt = parseIsoIssueDate(parsed.expense_date);
                    const providerName = parsed.provider_name || 'XML TT78';
                    const noteParts = [];
                    if (parsed.cqt_code) noteParts.push(`Mã CQT: ${parsed.cqt_code}`);
                    if (parsed.lookup_code) noteParts.push(`Mã tra cứu: ${parsed.lookup_code}`);
                    if (parsed.payment_method) noteParts.push(`TT: ${parsed.payment_method}`);
                    const kttNotes = `Nạp nhanh từ XML TT78 (${providerName}${noteParts.length ? ' · ' + noteParts.join(' · ') : ''}).`;

                    // 1. Đã tồn tại trong bảng invoices
                    if (existing) {
                        const alreadyIssued = existing.status === 'ISSUED' || existing.status === 'Đã Phát Hành';
                        const needXml = !existing.xml_file_url && Boolean(entry.xmlBuffer);
                        const needPdf = !existing.pdf_file_url && Boolean(entry.pdfFile && entry.pdfFile.buffer);
                        const needItems = hasRealItems && isPlaceholderSalesItems(existing.items_snapshot);
                        const needMeta = !existing.cqt_code && Boolean(parsed.cqt_code)
                            || (!existing.einv_link && Boolean(parsed.lookup_url))
                            || (!existing.company_address && Boolean(buyerAddr))
                            || (!existing.vat_email && Boolean(buyerEmail))
                            || (!existing.invoice_symbol || String(existing.invoice_symbol).includes('AA/26E'));

                        if (!alreadyIssued) {
                            const { xmlUrl, pdfUrl } = await uploadMediaPair(entry.xmlBuffer, entry.xmlName, entry.pdfFile, invNo || existing.id);
                            const upd = await pool.query(`
                                UPDATE invoices
                                SET status = 'ISSUED',
                                    invoice_no = COALESCE(NULLIF($1, ''), invoice_no),
                                    invoice_symbol = COALESCE(NULLIF($2, ''), invoice_symbol),
                                    issued_at = COALESCE($3, issued_at),
                                    company_name = COALESCE(NULLIF($4, ''), company_name),
                                    tax_code = COALESCE(NULLIF($5, ''), tax_code),
                                    company_address = COALESCE(NULLIF($6, ''), company_address),
                                    vat_email = COALESCE(NULLIF($7, ''), vat_email),
                                    xml_file_url = COALESCE(NULLIF($8, ''), xml_file_url),
                                    pdf_file_url = COALESCE(NULLIF($9, ''), pdf_file_url),
                                    cqt_code = COALESCE(NULLIF($10, ''), cqt_code),
                                    einv_link = COALESCE(NULLIF($11, ''), einv_link),
                                    items_snapshot = CASE WHEN $12::boolean THEN $13::jsonb ELSE items_snapshot END,
                                    ktt_notes = COALESCE(NULLIF($14, ''), ktt_notes),
                                    provider = COALESCE(NULLIF($15, ''), provider)
                                WHERE id = $16
                                RETURNING *
                            `, [
                                invNo, invSym, issuedAt, buyerCompany, buyerMst, buyerAddr, buyerEmail,
                                xmlUrl, pdfUrl, parsed.cqt_code || '', parsed.lookup_url || '',
                                needItems, JSON.stringify(salesItems), kttNotes, providerName, existing.id
                            ]);
                            if (upd.rows[0]) registerRow(upd.rows[0]);
                            stats.promoted_count++;
                            return;
                        }

                        if (needXml || needPdf || needItems || needMeta) {
                            const { xmlUrl, pdfUrl } = await uploadMediaPair(
                                needXml ? entry.xmlBuffer : null,
                                entry.xmlName,
                                needPdf ? entry.pdfFile : null,
                                invNo || existing.id
                            );
                            const upd = await pool.query(`
                                UPDATE invoices
                                SET invoice_symbol = CASE WHEN COALESCE(invoice_symbol, '') = '' OR invoice_symbol LIKE '%AA/26E%' THEN COALESCE(NULLIF($1, ''), invoice_symbol) ELSE invoice_symbol END,
                                    company_address = COALESCE(NULLIF(company_address, ''), NULLIF($2, '')),
                                    vat_email = COALESCE(NULLIF(vat_email, ''), NULLIF($3, '')),
                                    tax_code = COALESCE(NULLIF(tax_code, ''), NULLIF($4, '')),
                                    xml_file_url = COALESCE(NULLIF(xml_file_url, ''), NULLIF($5, '')),
                                    pdf_file_url = COALESCE(NULLIF(pdf_file_url, ''), NULLIF($6, '')),
                                    cqt_code = COALESCE(NULLIF(cqt_code, ''), NULLIF($7, '')),
                                    einv_link = COALESCE(NULLIF(einv_link, ''), NULLIF($8, '')),
                                    items_snapshot = CASE WHEN $9::boolean THEN $10::jsonb ELSE items_snapshot END,
                                    issued_at = COALESCE(issued_at, $11)
                                WHERE id = $12
                                RETURNING *
                            `, [
                                invSym, buyerAddr, buyerEmail, buyerMst, xmlUrl, pdfUrl,
                                parsed.cqt_code || '', parsed.lookup_url || '',
                                needItems, JSON.stringify(salesItems), issuedAt, existing.id
                            ]);
                            if (upd.rows[0]) registerRow(upd.rows[0]);
                            stats.enriched_count++;
                        } else {
                            stats.duplicate_count++;
                        }
                        return;
                    }

                    // 2. Thử ghép & nâng cấp HĐ Chờ Xuất / Đã Nạp Cổng (ưu tiên HĐ do kế toán chọn sẵn hoặc khớp thông minh)
                    let matchedDraft = null;
                    if (targetInvoiceId && !targetDraftConsumed) {
                        const explicit = byId.get(targetInvoiceId);
                        if (explicit && explicit.status !== 'ISSUED' && explicit.status !== 'Đã Phát Hành') {
                            matchedDraft = explicit;
                            targetDraftConsumed = true;
                            matchedDraftIds.add(explicit.id);
                        }
                    }
                    if (!matchedDraft && (parsed.total_amount || 0) > 0) {
                        const vTotal = Math.round(Number(parsed.total_amount) || 0);
                        const vDateMs = issuedAt.getTime();
                        const vNameNorm = normStrForMatch(buyerCompany);
                        let bestCandidate = null;
                        let bestScore = 0;
                        for (const d of openDrafts) {
                            if (matchedDraftIds.has(d.id)) continue;
                            const dTotal = Math.round(parseFloat(d.total_amount || 0) || 0);
                            if (Math.abs(dTotal - vTotal) > 1500) continue;
                            const dDateMs = new Date(d.created_at || Date.now()).getTime();
                            const daysDiff = Math.abs(vDateMs - dDateMs) / (24 * 3600 * 1000);
                            if (daysDiff > 45) continue;
                            const dMst = cleanSalesMst(d.tax_code);
                            const dNameNorm = normStrForMatch(d.company_name || d.customer_name || '');
                            let score = 0;
                            if (buyerMst && dMst && buyerMst === dMst) score += 100;
                            else if (vNameNorm && dNameNorm && (vNameNorm === dNameNorm || vNameNorm.includes(dNameNorm) || dNameNorm.includes(vNameNorm))) score += 70;
                            else continue;
                            if (d.status === 'DRAFT_CREATED') score += 20;
                            score -= daysDiff * 0.5;
                            if (score > bestScore) {
                                bestScore = score;
                                bestCandidate = d;
                            }
                        }
                        if (bestCandidate && bestScore >= 60) {
                            matchedDraft = bestCandidate;
                            matchedDraftIds.add(bestCandidate.id);
                        }
                    }

                    const { xmlUrl, pdfUrl } = await uploadMediaPair(entry.xmlBuffer, entry.xmlName, entry.pdfFile, invNo || Date.now());

                    if (matchedDraft) {
                        const upd = await pool.query(`
                            UPDATE invoices
                            SET status = 'ISSUED',
                                provider = $1,
                                invoice_no = $2,
                                invoice_symbol = $3,
                                issued_at = $4,
                                company_name = COALESCE(NULLIF($5, ''), company_name),
                                tax_code = COALESCE(NULLIF($6, ''), tax_code),
                                company_address = COALESCE(NULLIF($7, ''), company_address),
                                vat_email = COALESCE(NULLIF($8, ''), vat_email),
                                amount_before_tax = $9,
                                vat_rate = $10,
                                vat_amount = $11,
                                total_amount = $12,
                                xml_file_url = COALESCE(NULLIF($13, ''), xml_file_url),
                                pdf_file_url = COALESCE(NULLIF($14, ''), pdf_file_url),
                                cqt_code = COALESCE(NULLIF($15, ''), cqt_code),
                                einv_link = COALESCE(NULLIF($16, ''), einv_link),
                                items_snapshot = CASE WHEN $17::boolean THEN $18::jsonb ELSE items_snapshot END,
                                ktt_notes = $19,
                                source_type = 'XML_UPLOAD'
                            WHERE id = $20
                            RETURNING *
                        `, [
                            providerName, invNo, invSym || '1C26TMT', issuedAt,
                            buyerCompany, buyerMst, buyerAddr, buyerEmail,
                            Math.round(parsed.amount_before_tax || 0), Math.round(parsed.vat_rate || 0),
                            Math.round(parsed.vat_amount || 0), Math.round(parsed.total_amount || 0),
                            xmlUrl, pdfUrl, parsed.cqt_code || '', parsed.lookup_url || '',
                            hasRealItems, JSON.stringify(salesItems), kttNotes, matchedDraft.id
                        ]);
                        if (upd.rows[0]) registerRow(upd.rows[0]);
                        stats.promoted_count++;
                        return;
                    }

                    // 3. Tạo mới hóa đơn bán ra ĐÃ PHÁT HÀNH (ISSUED)
                    const refId = `XML-${invSym || 'HD'}-${invNo || Date.now().toString().slice(-6)}`;
                    const ins = await pool.query(`
                        INSERT INTO invoices (
                            ref_type, ref_id, customer_name, tax_code,
                            company_name, company_address, vat_email,
                            total_amount, amount_before_tax, vat_rate, vat_amount,
                            invoice_no, invoice_symbol,
                            status, provider, items_snapshot, einv_link,
                            xml_file_url, pdf_file_url, cqt_code, source_type,
                            notes, ktt_notes, issued_at, created_at
                        ) VALUES (
                            'XML_UPLOAD', $1, $2, $3,
                            $4, $5, $6,
                            $7, $8, $9, $10,
                            $11, $12,
                            'ISSUED', $13, $14::jsonb, $15,
                            $16, $17, $18, 'XML_UPLOAD',
                            $19, $20, $21, $21
                        ) RETURNING *
                    `, [
                        refId, buyerPerson, buyerMst,
                        buyerCompany, buyerAddr, buyerEmail,
                        Math.round(parsed.total_amount || 0), Math.round(parsed.amount_before_tax || 0),
                        Math.round(parsed.vat_rate || 0), Math.round(parsed.vat_amount || 0),
                        invNo || ('XML-' + Date.now().toString().slice(-6)), invSym || '1C26TMT',
                        providerName, JSON.stringify(salesItems), parsed.lookup_url || '',
                        xmlUrl, pdfUrl, parsed.cqt_code || '',
                        `Nạp nhanh từ tệp XML (${invSym || ''} #${invNo || ''})`.trim(),
                        kttNotes, issuedAt
                    ]);
                    if (ins.rows[0]) registerRow(ins.rows[0]);
                    stats.inserted_count++;
                } catch (fileErr) {
                    if (stats.errors.length < 25) stats.errors.push(`${entry.xmlName}: ${fileErr.message}`);
                }
            };

            const processOneStandaloneSalesPdf = async (pdf) => {
                const fnameUpper = String(pdf.originalname || '').toUpperCase();
                const candidates = Array.from(byId.values()).filter(r =>
                    !matchedPdfInvIds.has(r.id) &&
                    !r.pdf_file_url &&
                    String(r.invoice_no || '').trim() !== ''
                );
                const matched = candidates.find(r => {
                    const cleanNo = stripSalesZeros(r.invoice_no);
                    if (!cleanNo || cleanNo.length < 2) return false;
                    const rx = new RegExp(`(^|[^0-9])0*${cleanNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^0-9]|$)`);
                    if (!rx.test(fnameUpper)) return false;
                    const sym = normSalesSym(r.invoice_symbol);
                    const mst = cleanSalesMst(r.tax_code);
                    if (sym && fnameUpper.includes(sym)) return true;
                    if (mst && fnameUpper.includes(mst)) return true;
                    return cleanNo.length >= 4;
                });
                if (matched) {
                    try {
                        const upPdf = await googleDriveService.uploadFile({
                            buffer: pdf.buffer,
                            originalname: pdf.originalname,
                            mimetype: 'application/pdf',
                            subfolder: 'sales-invoices'
                        });
                        if (upPdf.url) {
                            await pool.query(`UPDATE invoices SET pdf_file_url = $1 WHERE id = $2`, [upPdf.url, matched.id]);
                            matched.pdf_file_url = upPdf.url;
                            matchedPdfInvIds.add(matched.id);
                            stats.enriched_count++;
                        }
                    } catch (_) {}
                }
            };

            const buildSummaryMessage = (truncated = false) => {
                const totalAction = stats.inserted_count + stats.promoted_count + stats.enriched_count;
                const parts = [];
                if (stats.inserted_count) parts.push(`thêm mới ${stats.inserted_count} HĐ bán ra`);
                if (stats.promoted_count) parts.push(`nâng ${stats.promoted_count} HĐ nháp thành Đã Ký`);
                if (stats.enriched_count) parts.push(`bổ sung XML/PDF & hàng hóa cho ${stats.enriched_count} HĐ sẵn có`);
                if (stats.duplicate_count) parts.push(`đã đầy đủ ${stats.duplicate_count} HĐ`);
                if (stats.skipped_input_invoices) parts.push(`lọc bỏ ${stats.skipped_input_invoices} HĐ đầu vào của NCC`);
                if (truncated) parts.push('đã chạm ngưỡng tối đa 5.000 tệp/ZIP');
                if (totalAction > 0) return `✅ Đã nạp nhanh xong: ${parts.join(' • ')}!`;
                if (stats.duplicate_count > 0 || stats.skipped_input_invoices > 0) return `ℹ️ Hoàn tất: ${parts.join(' • ')}.`;
                return `❌ Không đọc được tệp hóa đơn bán ra GTGT hợp lệ nào${stats.errors.length ? ': ' + stats.errors.slice(0, 3).join('; ') : ''}.`;
            };

            return { stats, processOneSalesPair, processOneStandaloneSalesPdf, buildSummaryMessage };
        };

        // TRƯỜNG HỢP 1: Tải lên 1 tệp .ZIP cả năm (tối đa 5.000 tệp / 300 MB)
        if (zipFiles.length === 1) {
            const zf = zipFiles[0];
            let zipMeta;
            try {
                zipMeta = emailInvoiceService.inspectZipFileStats(zf.path, 5000);
            } catch (zipErr) {
                cleanupAllTempFiles();
                return res.status(400).json({ success: false, error: `Tệp .ZIP không hợp lệ hoặc bị hỏng/có mật khẩu: ${zipErr.message}` });
            }

            if (zipMeta.total_entries > 25 || (zf.size || 0) > 5 * 1024 * 1024) {
                pruneOldSalesZipJobs();
                const jobId = `szip_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
                const job = {
                    job_id: jobId,
                    db_key: dbKey,
                    filename: zf.originalname,
                    status: 'RUNNING',
                    total: Math.max(1, zipMeta.total_entries),
                    processed: 0,
                    inserted_count: 0,
                    promoted_count: 0,
                    enriched_count: 0,
                    duplicate_count: 0,
                    skipped_input_invoices: 0,
                    truncated: zipMeta.truncated,
                    warnings: [],
                    errors: [],
                    message: `⏳ Đang giải nén & nạp ${zipMeta.total_entries} mục hóa đơn bán ra trong "${zf.originalname}"...`,
                    error: '',
                    updated_at: Date.now()
                };
                salesZipJobs.set(jobId, job);

                setImmediate(() => {
                    pool.runWithCompany(companyCtx, async () => {
                        try {
                            const runner = await createSalesBatchRunner();
                            const streamState = await emailInvoiceService.processZipFileStreaming(zf.path, {
                                maxFiles: 5000,
                                onInvoicePair: async (pair) => {
                                    await runner.processOneSalesPair(pair);
                                    job.inserted_count = runner.stats.inserted_count;
                                    job.promoted_count = runner.stats.promoted_count;
                                    job.enriched_count = runner.stats.enriched_count;
                                    job.duplicate_count = runner.stats.duplicate_count;
                                    job.skipped_input_invoices = runner.stats.skipped_input_invoices;
                                    job.warnings = runner.stats.warnings;
                                    job.errors = runner.stats.errors;
                                    job.updated_at = Date.now();
                                },
                                onUnmatchedPdf: async (pdf) => {
                                    await runner.processOneStandaloneSalesPdf(pdf);
                                    job.enriched_count = runner.stats.enriched_count;
                                    job.updated_at = Date.now();
                                },
                                onProgress: (st) => {
                                    if (st.total > 0) job.total = st.total;
                                    job.processed = st.processed;
                                    job.truncated = Boolean(st.truncated);
                                    job.updated_at = Date.now();
                                }
                            });
                            job.processed = job.total;
                            job.truncated = Boolean(streamState.truncated);
                            job.status = 'DONE';
                            job.message = runner.buildSummaryMessage(job.truncated);
                            job.updated_at = Date.now();
                        } catch (bgErr) {
                            job.status = 'ERROR';
                            job.error = bgErr.message || 'Lỗi xử lý tệp ZIP hóa đơn bán ra';
                            job.message = `❌ Lỗi xử lý tệp ZIP: ${job.error}`;
                            job.updated_at = Date.now();
                        } finally {
                            safeUnlinkSalesTemp(zf.path);
                        }
                    });
                });

                return res.json({
                    success: true,
                    async_job: true,
                    job_id: jobId,
                    total_entries: zipMeta.total_entries,
                    message: job.message
                });
            }

            const runner = await createSalesBatchRunner();
            try {
                const streamState = await emailInvoiceService.processZipFileStreaming(zf.path, {
                    maxFiles: 5000,
                    onInvoicePair: runner.processOneSalesPair,
                    onUnmatchedPdf: runner.processOneStandaloneSalesPdf
                });
                const totalOk = runner.stats.inserted_count + runner.stats.promoted_count + runner.stats.enriched_count;
                return res.json({
                    success: totalOk > 0 || runner.stats.duplicate_count > 0 || runner.stats.skipped_input_invoices > 0,
                    ...runner.stats,
                    truncated: Boolean(streamState.truncated),
                    message: runner.buildSummaryMessage(Boolean(streamState.truncated))
                });
            } finally {
                cleanupAllTempFiles();
            }
        }

        // TRƯỜNG HỢP 2: Nhiều tệp .XML / .PDF lẻ
        const runner = await createSalesBatchRunner();
        try {
            const attachments = fileList.map(f => ({
                filename: f.originalname,
                content: fs.readFileSync(f.path),
                contentType: f.mimetype
            }));
            const mediaBundle = emailInvoiceService.extractAllMediaFromAttachments(attachments);
            for (const pair of (mediaBundle.pairs || [])) {
                await runner.processOneSalesPair(pair);
            }
            for (const pdf of (mediaBundle.unmatchedPdfs || [])) {
                await runner.processOneStandaloneSalesPdf({ originalname: pdf.name, buffer: pdf.buffer });
            }
            const totalOk = runner.stats.inserted_count + runner.stats.promoted_count + runner.stats.enriched_count;
            res.json({
                success: totalOk > 0 || runner.stats.duplicate_count > 0 || runner.stats.skipped_input_invoices > 0,
                ...runner.stats,
                message: runner.buildSummaryMessage(false)
            });
        } finally {
            cleanupAllTempFiles();
        }
    } catch (err) {
        cleanupAllTempFiles();
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/sales-import/excel', (req, res, next) => {
    uploadSalesExcel.single('file')(req, res, (err) => {
        if (err) return res.status(400).json({ success: false, error: err.message });
        next();
    });
}, async (req, res) => {
    if (!req.file) return res.status(400).json({ success: false, error: 'Vui lòng chọn tệp Excel kết xuất danh sách hóa đơn bán ra!' });
    try {
        await ensureSalesInvoiceImportSchema();
        const rows = gdtInvoiceService.parseGdtSalesExcelBuffer(req.file.buffer);
        if (!rows.length) {
            return res.status(400).json({ success: false, error: 'Không tìm thấy dòng hóa đơn bán ra nào trong tệp Excel!' });
        }

        const existingRes = await pool.query(`
            SELECT id, customer_name, company_name, tax_code, total_amount,
                   invoice_no, invoice_symbol, status, cqt_code, einv_link,
                   company_address, vat_email, created_at
            FROM invoices
        `);
        const byNoSym = new Map();
        const byNoOnly = new Map();
        const openDrafts = [];
        for (const r of (existingRes.rows || [])) {
            const nNo = stripSalesZeros(r.invoice_no);
            const nSym = normSalesSym(r.invoice_symbol);
            if (nNo) {
                if (nSym) byNoSym.set(`${nNo}|${nSym}`, r);
                if (!byNoOnly.has(nNo)) byNoOnly.set(nNo, r);
            }
            if (r.status !== 'ISSUED' && r.status !== 'Đã Phát Hành') openDrafts.push(r);
        }

        const matchedDraftIds = new Set();
        let inserted = 0;
        let promoted = 0;
        let enriched = 0;
        let duplicates = 0;
        let skippedCancelled = 0;

        for (const item of rows) {
            if (item.is_cancelled) {
                skippedCancelled++;
                continue;
            }
            const nNo = stripSalesZeros(item.invoice_no);
            const nSym = normSalesSym(item.invoice_symbol);
            let existing = (nNo && nSym) ? byNoSym.get(`${nNo}|${nSym}`) : null;
            if (!existing && nNo) {
                const cand = byNoOnly.get(nNo);
                if (cand && (!normSalesSym(cand.invoice_symbol) || !nSym || normSalesSym(cand.invoice_symbol) === nSym || String(cand.invoice_symbol || '').includes('AA/26E'))) {
                    existing = cand;
                }
            }

            const issuedAt = parseIsoIssueDate(item.issue_date);
            if (existing) {
                const alreadyIssued = existing.status === 'ISSUED' || existing.status === 'Đã Phát Hành';
                if (!alreadyIssued) {
                    await pool.query(`
                        UPDATE invoices
                        SET status = 'ISSUED',
                            invoice_no = COALESCE(NULLIF($1, ''), invoice_no),
                            invoice_symbol = COALESCE(NULLIF($2, ''), invoice_symbol),
                            issued_at = $3,
                            cqt_code = COALESCE(NULLIF($4, ''), cqt_code),
                            einv_link = COALESCE(NULLIF($5, ''), einv_link),
                            company_address = COALESCE(NULLIF($6, ''), company_address),
                            vat_email = COALESCE(NULLIF($7, ''), vat_email),
                            ktt_notes = COALESCE(NULLIF(ktt_notes, ''), $8)
                        WHERE id = $9
                    `, [
                        item.invoice_no, item.invoice_symbol || '1C26TMT', issuedAt,
                        item.cqt_code || '', item.lookup_url || '',
                        item.company_address || '', item.vat_email || '',
                        `Nạp từ bảng kê Excel bán ra (${item.gdt_status})`, existing.id
                    ]);
                    promoted++;
                } else if ((!existing.cqt_code && item.cqt_code) || (!existing.company_address && item.company_address) || (!existing.vat_email && item.vat_email)) {
                    await pool.query(`
                        UPDATE invoices
                        SET cqt_code = COALESCE(NULLIF(cqt_code, ''), NULLIF($1, '')),
                            company_address = COALESCE(NULLIF(company_address, ''), NULLIF($2, '')),
                            vat_email = COALESCE(NULLIF(vat_email, ''), NULLIF($3, '')),
                            einv_link = COALESCE(NULLIF(einv_link, ''), NULLIF($4, ''))
                        WHERE id = $5
                    `, [item.cqt_code || '', item.company_address || '', item.vat_email || '', item.lookup_url || '', existing.id]);
                    enriched++;
                } else {
                    duplicates++;
                }
                continue;
            }

            // Tự động khớp với HĐ nháp đang chờ phát hành
            let matchedDraft = null;
            if (item.total_amount > 0) {
                const vNameNorm = normStrForMatch(item.company_name);
                const vMst = cleanSalesMst(item.tax_code);
                const vDateMs = issuedAt.getTime();
                let bestCand = null;
                let bestScore = 0;
                for (const d of openDrafts) {
                    if (matchedDraftIds.has(d.id)) continue;
                    const dTotal = Math.round(parseFloat(d.total_amount || 0) || 0);
                    if (Math.abs(dTotal - item.total_amount) > 1500) continue;
                    const daysDiff = Math.abs(vDateMs - new Date(d.created_at || Date.now()).getTime()) / (24 * 3600 * 1000);
                    if (daysDiff > 45) continue;
                    const dMst = cleanSalesMst(d.tax_code);
                    const dNameNorm = normStrForMatch(d.company_name || d.customer_name || '');
                    let score = 0;
                    if (vMst && dMst && vMst === dMst) score += 100;
                    else if (vNameNorm && dNameNorm && (vNameNorm === dNameNorm || vNameNorm.includes(dNameNorm) || dNameNorm.includes(vNameNorm))) score += 70;
                    else continue;
                    if (d.status === 'DRAFT_CREATED') score += 20;
                    score -= daysDiff * 0.5;
                    if (score > bestScore) { bestScore = score; bestCand = d; }
                }
                if (bestCand && bestScore >= 60) {
                    matchedDraft = bestCand;
                    matchedDraftIds.add(bestCand.id);
                }
            }

            if (matchedDraft) {
                await pool.query(`
                    UPDATE invoices
                    SET status = 'ISSUED',
                        invoice_no = $1,
                        invoice_symbol = $2,
                        issued_at = $3,
                        company_name = COALESCE(NULLIF($4, ''), company_name),
                        tax_code = COALESCE(NULLIF($5, ''), tax_code),
                        company_address = COALESCE(NULLIF($6, ''), company_address),
                        vat_email = COALESCE(NULLIF($7, ''), vat_email),
                        cqt_code = COALESCE(NULLIF($8, ''), cqt_code),
                        einv_link = COALESCE(NULLIF($9, ''), einv_link),
                        ktt_notes = $10,
                        source_type = 'EXCEL_IMPORT'
                    WHERE id = $11
                `, [
                    item.invoice_no, item.invoice_symbol || '1C26TMT', issuedAt,
                    item.company_name, cleanSalesMst(item.tax_code),
                    item.company_address || '', item.vat_email || '',
                    item.cqt_code || '', item.lookup_url || '',
                    `Nạp từ Excel TCT (${item.gdt_status}${item.cqt_code ? ' · Mã CQT: ' + item.cqt_code : ''})`,
                    matchedDraft.id
                ]);
                byNoSym.set(`${nNo}|${nSym}`, { ...matchedDraft, status: 'ISSUED', invoice_no: item.invoice_no, invoice_symbol: item.invoice_symbol });
                promoted++;
                continue;
            }

            const salesItems = buildSalesItemsFromParsed({ ...item, source_type: 'EXCEL_IMPORT' });
            const refId = `TCT-${item.invoice_symbol || 'HD'}-${item.invoice_no}`;
            const ins = await pool.query(`
                INSERT INTO invoices (
                    ref_type, ref_id, customer_name, tax_code,
                    company_name, company_address, vat_email,
                    total_amount, amount_before_tax, vat_rate, vat_amount,
                    invoice_no, invoice_symbol,
                    status, provider, items_snapshot, einv_link,
                    cqt_code, source_type, notes, ktt_notes, issued_at, created_at
                ) VALUES (
                    'EXCEL_IMPORT', $1, $2, $3,
                    $4, $5, $6,
                    $7, $8, $9, $10,
                    $11, $12,
                    'ISSUED', 'Excel TCT', $13::jsonb, $14,
                    $15, 'EXCEL_IMPORT', $16, $17, $18, $18
                ) RETURNING id
            `, [
                refId, item.customer_name, cleanSalesMst(item.tax_code),
                item.company_name, item.company_address || '', item.vat_email || '',
                item.total_amount, item.amount_before_tax, item.vat_rate, item.vat_amount,
                item.invoice_no, item.invoice_symbol || '1C26TMT',
                JSON.stringify(salesItems), item.lookup_url || '',
                item.cqt_code || '',
                `Nạp từ Excel bán ra TCT (${item.invoice_symbol || ''} #${item.invoice_no})`,
                `${item.gdt_status}${item.cqt_code ? ' · Mã CQT: ' + item.cqt_code : ''}`,
                issuedAt
            ]);
            const insertedStub = { id: ins.rows[0].id, status: 'ISSUED', invoice_no: item.invoice_no, invoice_symbol: item.invoice_symbol };
            if (nNo && nSym) byNoSym.set(`${nNo}|${nSym}`, insertedStub);
            if (nNo && !byNoOnly.has(nNo)) byNoOnly.set(nNo, insertedStub);
            inserted++;
        }

        const msgParts = [];
        if (inserted) msgParts.push(`thêm mới ${inserted} HĐ`);
        if (promoted) msgParts.push(`nâng ${promoted} HĐ nháp → Đã Ký`);
        if (enriched) msgParts.push(`bổ sung thông tin ${enriched} HĐ`);
        if (duplicates) msgParts.push(`bỏ qua ${duplicates} HĐ trùng`);
        if (skippedCancelled) msgParts.push(`lọc ${skippedCancelled} HĐ đã hủy/thay thế`);

        res.json({
            success: true,
            total_rows: rows.length,
            inserted_count: inserted,
            promoted_count: promoted,
            enriched_count: enriched,
            duplicate_count: duplicates,
            skipped_cancelled: skippedCancelled,
            message: `✅ Nạp Excel bán ra hoàn tất (${rows.length} dòng): ${msgParts.join(' • ') || 'Không có dữ liệu mới'}!`
        });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

module.exports = router;
