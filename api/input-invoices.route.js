const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const AdmZip = require('adm-zip');
const XLSX = require('xlsx');
const pool = require('../config/database.js');
const taxReportService = require('../services/taxReport.service.js');
const gdtInvoiceService = require('../services/gdtInvoice.service.js');
const emailInvoiceService = require('../services/emailInvoice.service.js');
const googleDriveService = require('../services/googleDrive.service.js');
const supplierAiSync = require('../services/supplierAiSync.service.js');
const invoiceItemMatcher = require('../services/invoiceItemMatcher.service.js');
const historicalPo = require('../services/historicalPo.service.js');
const mstLookup = require('../services/mstLookup.service.js');
const invoiceAuditTools = require('../services/invoiceAuditTools.service.js');
const bankStatementMatch = require('../services/bankStatementMatch.service.js');
const vendorSourcingIntel = require('../services/vendorSourcingIntel.service.js');
const poInvoiceSync = require('../services/poInvoiceSync.service.js');
const productAccountingInfer = require('../services/productAccountingInfer.service.js');
const consolidatedPoMatcher = require('../services/consolidatedPoMatcher.service.js');

// =========================================================================
// PHÂN HỆ QUẢN LÝ HÓA ĐƠN ĐẦU VÀO (/api/input-invoices)
// - Lưu trữ hợp nhất trên bảng `expenses` (đồng bộ 100% Báo cáo thuế HTKK 01-2/GTGT)
// - Liên kết 1-1 / N-1 / 1-N với Đơn mua hàng (`purchases`) & Tờ khai Đơn nhập khẩu (`imports`)
// - Tích hợp kéo hóa đơn từ Cổng Hóa đơn điện tử Tổng cục Thuế (hoadondientu.gdt.gov.vn)
// - Bóc tách hàng loạt XML chuẩn Thông tư 78 & Excel kết xuất từ Tổng cục Thuế
// =========================================================================

const ALLOWED_ROLES = new Set([
    'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'DIRECTOR',
    'KE_TOAN', 'KE_TOAN_TRUONG', 'KTT', 'THU_MUA'
]);

function requireInputInvoiceAccess(req, res, next) {
    if (!req.user) {
        return res.status(401).json({ success: false, error: 'Chưa xác thực người dùng!' });
    }
    const role = String(req.user.role || '').toUpperCase().trim();
    const hqRole = String(req.user.hq_role || '').toUpperCase().trim();
    const customMods = Array.isArray(req.user.custom_modules) ? req.user.custom_modules : [];
    const hasCustom = customMods.some(m => {
        if (typeof m === 'string') return m === '*' || m === 'accounting-input-vat' || m === 'accounting-vat';
        if (m && typeof m === 'object') return m.id === 'accounting-input-vat' && m.level !== 'NONE';
        return false;
    });

    if (ALLOWED_ROLES.has(role) || ALLOWED_ROLES.has(hqRole) || req.user.is_super_owner || hasCustom) {
        return next();
    }
    return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'Bạn không có quyền truy cập phân hệ Quản Lý Hóa Đơn Đầu Vào!'
    });
}

router.use(requireInputInvoiceAccess);

const os = require('os');
const crypto = require('crypto');

const ZIP_TMP_DIR = path.join(os.tmpdir(), 'sungo-zip-uploads');
try { fs.mkdirSync(ZIP_TMP_DIR, { recursive: true }); } catch (_) {}

// Cấu hình upload đĩa tạm (không giữ 300MB trong RAM!) cho tệp .ZIP cả năm (tối đa 5.000 tệp bên trong) & tệp .XML/.PDF
const uploadXml = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => {
            try { fs.mkdirSync(ZIP_TMP_DIR, { recursive: true }); } catch (_) {}
            cb(null, ZIP_TMP_DIR);
        },
        filename: (req, file, cb) => {
            const safeExt = path.extname(file.originalname || '').toLowerCase().replace(/[^.a-z0-9]/g, '') || '.bin';
            cb(null, `inv_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${safeExt}`);
        }
    }),
    limits: { fileSize: 300 * 1024 * 1024, files: 150 },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!['.xml', '.zip', '.pdf'].includes(ext)) {
            return cb(new Error(`Chỉ chấp nhận 1 tệp .zip cả năm (tối đa 5.000 tệp bên trong) hoặc tệp .xml / .pdf hóa đơn (không hỗ trợ ${ext || 'tệp này'}).`));
        }
        cb(null, true);
    }
});

// Bộ theo dõi tiến độ chạy nền cho các tệp .ZIP cả năm (tối đa 5.000 tệp)
const zipUploadJobs = new Map();
function pruneOldZipJobs() {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [k, v] of zipUploadJobs.entries()) {
        if (v.updated_at < cutoff) zipUploadJobs.delete(k);
    }
}
function safeUnlinkFile(filePath) {
    if (!filePath) return;
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) {}
}

const uploadExcel = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!['.xlsx', '.xls', '.csv'].includes(ext)) {
            return cb(new Error('Chỉ chấp nhận tệp Excel (.xlsx, .xls) hoặc .csv xuất từ Cổng Tổng cục Thuế!'));
        }
        cb(null, true);
    }
});

const uploadAttachment = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!['.pdf', '.xml', '.zip', '.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
            return cb(new Error('Chỉ chấp nhận chứng từ định dạng XML, ZIP, PDF hoặc ảnh (.jpg, .png, .webp)!'));
        }
        cb(null, true);
    }
});

const _schemaReady = new Set();

function getActiveDbKey() {
    const ctx = pool && typeof pool.getCompanyContext === 'function' ? pool.getCompanyContext() : null;
    return (ctx && (ctx.dbName || ctx.db_name)) ? (ctx.dbName || ctx.db_name) : 'HQ';
}

async function ensureInputInvoiceSchema() {
    const key = getActiveDbKey() + ':input_v3';
    if (_schemaReady.has(key)) return;
    await taxReportService.ensureTaxSchema(pool);
    await pool.query(`
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conrelid = 'expenses'::regclass
                  AND contype IN ('p', 'u')
                  AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'expenses'::regclass AND attname = 'id')]
            ) THEN
                ALTER TABLE expenses ADD PRIMARY KEY (id);
            END IF;
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END $$;

        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS purchase_id INTEGER;
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS import_id INTEGER;
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS customs_decl_no VARCHAR(100) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS customs_decl_date DATE;
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS customs_office VARCHAR(150) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS import_tax_amount NUMERIC DEFAULT 0;
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS source_type VARCHAR(30) DEFAULT 'MANUAL';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS gdt_invoice_id VARCHAR(120) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS gdt_status VARCHAR(80) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS cqt_code VARCHAR(100) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS buyer_tax_code VARCHAR(50) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS buyer_name VARCHAR(255) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS vendor_address TEXT DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS items_snapshot JSONB DEFAULT '[]'::jsonb;
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS pdf_file_url TEXT DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS link_status VARCHAR(30) DEFAULT 'UNLINKED';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS reconcile_status VARCHAR(30) DEFAULT 'PENDING';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS internal_review_status VARCHAR(30) DEFAULT 'PENDING';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS is_service_invoice BOOLEAN DEFAULT false;
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS is_pos_invoice BOOLEAN DEFAULT false;
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS signing_date VARCHAR(40) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS lookup_code VARCHAR(120) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS lookup_url TEXT DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS vendor_mst_status VARCHAR(160) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS vendor_mst_checked_at TIMESTAMPTZ;

        CREATE TABLE IF NOT EXISTS input_invoice_links (
            id SERIAL PRIMARY KEY,
            expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
            target_type VARCHAR(20) NOT NULL, -- 'PURCHASE' | 'IMPORT'
            target_id INTEGER NOT NULL,
            target_code VARCHAR(100) DEFAULT '',
            customs_decl_no VARCHAR(100) DEFAULT '',
            allocated_amount NUMERIC DEFAULT 0,
            notes TEXT DEFAULT '',
            linked_by VARCHAR(120) DEFAULT '',
            created_at TIMESTAMPTZ DEFAULT NOW(),
            UNIQUE (expense_id, target_type, target_id)
        );
        CREATE INDEX IF NOT EXISTS idx_iil_expense_id ON input_invoice_links(expense_id);
        CREATE INDEX IF NOT EXISTS idx_iil_target ON input_invoice_links(target_type, target_id);
        CREATE INDEX IF NOT EXISTS idx_exp_purchase_id ON expenses(purchase_id);
        CREATE INDEX IF NOT EXISTS idx_exp_import_id ON expenses(import_id);
        CREATE INDEX IF NOT EXISTS idx_exp_gdt_id ON expenses(gdt_invoice_id);
    `);

    // Tự động nhận diện hóa đơn máy tính tiền (ký hiệu chứa chữ M sau năm, VD 1C26M...)
    try {
        await pool.query(`
            UPDATE expenses
            SET is_pos_invoice = true
            WHERE COALESCE(is_pos_invoice, false) = false
              AND (
                  COALESCE(invoice_symbol, '') ~* '^[0-9]?[CK][0-9]{2}M'
                  OR COALESCE(notes, '') ILIKE '%Máy tính tiền%'
              )
        `);
    } catch (_) {}

    // Tự động đồng bộ các hóa đơn cũ đã có po_code sang trạng thái LINKED_PO nếu khớp bảng purchases
    try {
        await pool.query(`
            UPDATE expenses e
            SET purchase_id = p.id,
                link_status = CASE WHEN COALESCE(e.link_status, 'UNLINKED') = 'UNLINKED' THEN 'LINKED_PO' ELSE e.link_status END
            FROM purchases p
            WHERE e.purchase_id IS NULL
              AND COALESCE(TRIM(e.po_code), '') <> ''
              AND UPPER(TRIM(e.po_code)) = UPPER(TRIM(p.po_code))
        `);
        await pool.query(`
            INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, linked_by)
            SELECT e.id, 'PURCHASE', e.purchase_id, COALESCE(e.po_code, ''), COALESCE(e.total_amount, 0), 'AUTO_MIGRATE'
            FROM expenses e
            WHERE e.purchase_id IS NOT NULL
            ON CONFLICT (expense_id, target_type, target_id) DO NOTHING
        `);
    } catch (_) {}

    _schemaReady.add(key);
}

function normVnText(s) {
    return String(s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function cleanTaxCode(s) {
    return String(s || '').replace(/[^0-9-]/g, '').trim();
}

function isOwnCompanySeller(vendorMst, myMst) {
    const v = cleanTaxCode(vendorMst);
    const m = cleanTaxCode(myMst);
    if (!v || !m) return false;
    return v === m;
}

// Tập từ chung về loại hình doanh nghiệp & ngành năng lượng cần loại bỏ khi so khớp tên NCC
// (tránh lỗi mọi "CÔNG TY TNHH ĐIỆN MẶT TRỜI ..." đều khớp nhau)
const COMPANY_STOPWORDS = new Set([
    'cong', 'ty', 'cty', 'tnhh', 'co', 'phan', 'cp', 'mtv', 'mot', 'thanh', 'vien',
    'thuong', 'mai', 'tm', 'dich', 'vu', 'dv', 'tmdv', 'sx', 'san', 'xuat',
    'xnk', 'xuat', 'nhap', 'khau', 'dau', 'tu', 'xay', 'dung', 'xd', 'tap', 'doan',
    'chi', 'nhanh', 'cn', 'van', 'phong', 'dai', 'dien', 'mat', 'troi', 'nang', 'luong',
    'cong', 'nghe', 'ky', 'thuat', 'thiet', 'bi', 'giai', 'phap', 'he', 'thong',
    'tong', 'viet', 'nam', 'vn', 'quoc', 'te', 'ltd', 'jsc', 'corp', 'co', 'company', 'va'
]);

function extractCompanyBrandTokens(rawName) {
    const norm = normVnText(rawName);
    if (!norm) return [];
    return norm.split(' ').filter(w => w.length >= 2 && !COMPANY_STOPWORDS.has(w));
}

const AUTO_MATCH_MIN_SCORE = 95;
const AUTO_MATCH_SUGGEST_MIN_SCORE = 80;
const AUTO_MATCH_MAX_DAYS = 45;

function parseJsonSafe(v, fallback) {
    if (v === null || v === undefined) return fallback;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch (_) { return fallback; }
}

function normalizePurchaseLite(row) {
    const items = parseJsonSafe(row.items, []);
    const docs = parseJsonSafe(row.docs, {});
    const shippingFee = parseFloat(row.shipping_fee) || 0;
    const otherFee = parseFloat(row.other_fee) || 0;
    let itemsAmount = parseFloat(row.items_amount) || 0;
    if (!itemsAmount && Array.isArray(items) && items.length > 0) {
        itemsAmount = items.reduce((sum, it) => sum + ((parseFloat(it.qty) || 0) * (parseFloat(it.price) || 0)), 0);
    }
    if (!itemsAmount) itemsAmount = parseFloat(row.total_amount) || 0;
    const totalCost = parseFloat(row.total_cost) || (itemsAmount + shippingFee + otherFee);
    return {
        id: Number(row.id),
        po_code: row.po_code || `PO-${row.id}`,
        supplier_id: row.supplier_id ? Number(row.supplier_id) : null,
        supplier_name: row.supplier_name || '',
        status: row.status || 'Chờ Duyệt',
        items: Array.isArray(items) ? items : [],
        items_amount: Math.round(itemsAmount),
        total_amount: Math.round(itemsAmount),
        total_cost: Math.round(totalCost),
        receive_date: row.receive_date || row.created_at,
        created_at: row.created_at,
        note: row.note || '',
        invoice_docs: Array.isArray(docs.invoice) ? docs.invoice : []
    };
}

function normalizeImportLite(row) {
    const docs = parseJsonSafe(row.docs, {});
    const customsFiles = Array.isArray(docs.customs) ? docs.customs : [];
    const commercialFiles = Array.isArray(docs.commercial) ? docs.commercial : [];
    const totalValue = parseFloat(row.total_value) || 0;
    const exchangeRate = parseFloat(row.exchange_rate) || 25400;
    const currency = row.currency || 'USD';
    const vndValue = currency.toUpperCase() === 'VND' ? Math.round(totalValue) : Math.round(totalValue * exchangeRate);
    return {
        id: Number(row.id),
        po_code: row.po_code || `IMP-${row.id}`,
        supplier_name: row.supplier_name || '',
        status: row.status || 'Chờ Thanh Toán',
        total_value: totalValue,
        currency,
        exchange_rate: exchangeRate,
        vnd_value: vndValue,
        eta_date: row.eta_date,
        tracking_number: row.tracking_number || '',
        note: row.note || '',
        created_at: row.created_at,
        customs_docs: customsFiles,
        commercial_docs: commercialFiles
    };
}

function isDuplicateCheckNeeded(vendorMst, invNo) {
    return Boolean(String(invNo || '').trim() && String(vendorMst || '').trim());
}

function stripLeadingZeros(invNo) {
    const s = String(invNo || '').trim();
    const stripped = s.replace(/^0+/, '');
    return stripped || s;
}

function normInvoiceSymbolKey(sym) {
    return String(sym || '').trim().toUpperCase().replace(/^1(?=[A-Z])/, '');
}

async function findExistingExpense({ gdtId, vendorMst, invSymbol, invNo }) {
    if (gdtId) {
        const byGdt = await pool.query(`SELECT id, gdt_status FROM expenses WHERE gdt_invoice_id = $1 LIMIT 1`, [gdtId]);
        if (byGdt.rows.length > 0) return byGdt.rows[0];
    }
    if (isDuplicateCheckNeeded(vendorMst, invNo)) {
        const cleanMst = cleanTaxCode(vendorMst);
        const cleanNo = stripLeadingZeros(invNo);
        const rawSym = String(invSymbol || '').trim().toUpperCase();
        const normSym = normInvoiceSymbolKey(rawSym);
        const byKey = await pool.query(`
            SELECT id, gdt_status FROM expenses
            WHERE has_invoice = true
              AND REGEXP_REPLACE(COALESCE(vendor_tax_code, ''), '[^0-9-]', '', 'g') = $1
              AND COALESCE(NULLIF(LTRIM(TRIM(COALESCE(invoice_no, '')), '0'), ''), TRIM(COALESCE(invoice_no, ''))) = $2
              AND (
                  UPPER(TRIM(COALESCE(invoice_symbol, ''))) = $3
                  OR REGEXP_REPLACE(UPPER(TRIM(COALESCE(invoice_symbol, ''))), '^1(?=[A-Z])', '') = $4
                  OR $4 = ''
                  OR TRIM(COALESCE(invoice_symbol, '')) = ''
              )
            ORDER BY id ASC
            LIMIT 1
        `, [cleanMst, cleanNo, rawSym, normSym]);
        if (byKey.rows.length > 0) return byKey.rows[0];
    }
    return null;
}

/**
 * Bổ sung đầy đủ XML, PDF, chi tiết từng dòng hàng hóa (`items_snapshot`), địa chỉ NCC, mã CQT
 * cho một hóa đơn đã có sẵn (VD: bản ghi nhập từ Excel TCT trước đó chỉ có bảng kê tổng hợp)
 * + tự động nâng cấp PO lịch sử (nếu đã tạo dạng tổng hợp) và đồng bộ lại Nhà Cung Cấp!
 */
async function enrichExistingExpenseFromParsed(existingId, { parsed = {}, xmlBuffer = null, xmlName = '', pdfFile = null, actor = 'XML Enrich' } = {}) {
    const curRes = await pool.query(`SELECT * FROM expenses WHERE id = $1 LIMIT 1`, [existingId]);
    if (!curRes.rows.length) return { enriched: false };
    const curRow = curRes.rows[0];
    const invNo = parsed.invoice_no || curRow.invoice_no || String(existingId);

    let nextXmlUrl = curRow.xml_file_url || '';
    let nextPdfUrl = curRow.pdf_file_url || '';
    let didUpdate = false;

    if (!nextXmlUrl && xmlBuffer) {
        try {
            const upXml = await googleDriveService.uploadFile({
                buffer: xmlBuffer,
                originalname: xmlName || `einvoice-${invNo}.xml`,
                mimetype: 'application/xml',
                subfolder: 'input-invoices'
            });
            nextXmlUrl = upXml.url || '';
            if (nextXmlUrl) didUpdate = true;
        } catch (_) {}
    }

    if (!nextPdfUrl && pdfFile && pdfFile.buffer) {
        try {
            const upPdf = await googleDriveService.uploadFile({
                buffer: pdfFile.buffer,
                originalname: pdfFile.name || `einvoice-${invNo}.pdf`,
                mimetype: 'application/pdf',
                subfolder: 'input-invoices'
            });
            nextPdfUrl = upPdf.url || '';
            if (nextPdfUrl) didUpdate = true;
        } catch (_) {}
    }

    const existingItems = parseJsonSafe(curRow.items_snapshot, []);
    const newItems = Array.isArray(parsed.items_snapshot) ? parsed.items_snapshot : [];
    const hasNewItems = (!Array.isArray(existingItems) || existingItems.length === 0) && newItems.length > 0;

    const curDesc = String(curRow.description || '').trim();
    const isGenericDesc = !curDesc || /^HĐĐT mua vào\b/i.test(curDesc);
    const nextDesc = (hasNewItems && parsed.description && isGenericDesc) ? parsed.description : '';
    const nextAddr = (!curRow.vendor_address && parsed.vendor_address) ? parsed.vendor_address : '';
    const nextCqt = (!curRow.cqt_code && parsed.cqt_code) ? parsed.cqt_code : '';
    const nextBuyerMst = (!curRow.buyer_tax_code && parsed.buyer_tax_code) ? parsed.buyer_tax_code : '';
    const nextBuyerName = (!curRow.buyer_name && parsed.buyer_name) ? parsed.buyer_name : '';
    const nextSigningDate = (!curRow.signing_date && parsed.signing_date) ? parsed.signing_date : '';
    const nextLookupCode = (!curRow.lookup_code && parsed.lookup_code) ? parsed.lookup_code : '';
    const nextLookupUrl = (!curRow.lookup_url && parsed.lookup_url) ? parsed.lookup_url : '';
    const nextIsPos = (!curRow.is_pos_invoice && parsed.is_pos_invoice) ? true : false;

    if (didUpdate || hasNewItems || nextDesc || nextAddr || nextCqt || nextBuyerMst || nextSigningDate || nextLookupCode || nextLookupUrl || nextIsPos) {
        await pool.query(`
            UPDATE expenses
            SET xml_file_url = COALESCE(NULLIF($1, ''), xml_file_url),
                pdf_file_url = COALESCE(NULLIF($2, ''), pdf_file_url),
                items_snapshot = CASE WHEN $3 THEN $4::jsonb ELSE items_snapshot END,
                description = COALESCE(NULLIF($5, ''), description),
                vendor_address = COALESCE(NULLIF($6, ''), vendor_address),
                cqt_code = COALESCE(NULLIF($7, ''), cqt_code),
                buyer_tax_code = COALESCE(NULLIF($8, ''), buyer_tax_code),
                buyer_name = COALESCE(NULLIF($9, ''), buyer_name),
                signing_date = COALESCE(NULLIF($10, ''), signing_date),
                lookup_code = COALESCE(NULLIF($11, ''), lookup_code),
                lookup_url = COALESCE(NULLIF($12, ''), lookup_url),
                is_pos_invoice = CASE WHEN $13 THEN true ELSE COALESCE(is_pos_invoice, false) END
            WHERE id = $14
        `, [
            nextXmlUrl,
            nextPdfUrl,
            hasNewItems,
            JSON.stringify(newItems),
            nextDesc,
            nextAddr,
            nextCqt,
            nextBuyerMst,
            nextBuyerName,
            nextSigningDate,
            nextLookupCode,
            nextLookupUrl,
            nextIsPos,
            existingId
        ]);

        // Nâng cấp PO lịch sử (nếu hóa đơn này đã tạo PO-HIST dạng tổng hợp trước khi có XML)
        await historicalPo.syncHistoricalPoFromEnrichedInvoice(pool, existingId, actor).catch(() => {});
        if (curRow.link_status === 'LINKED_PO' || curRow.link_status === 'LINKED_IMPORT') {
            await supplierAiSync.syncSupplierFromLinkedExpense(pool, existingId, actor).catch(() => {});
        }
        return { enriched: true, added_items: hasNewItems ? newItems.length : 0, xml_url: nextXmlUrl, pdf_url: nextPdfUrl };
    }
    return { enriched: false };
}

function escapePrintHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

function fmtMoneyVn(n) {
    return new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0));
}

function fmtDateVn(d) {
    if (!d) return '—';
    const m = String(d).match(/(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(d).slice(0, 10);
}

/**
 * Tạo bản thể hiện HTML Hóa Đơn Điện Tử (TT78) sạch đẹp để kế toán Xem / In PDF / Lưu trữ ZIP
 */
function renderInvoiceArchiveHtml(inv, companyInfo = {}) {
    const items = parseJsonSafe(inv.items_snapshot, []);
    const myName = companyInfo.name || inv.buyer_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO';
    const myMst = companyInfo.tax_code || inv.buyer_tax_code || '';
    const myAddr = companyInfo.address || '';

    const itemRowsHtml = Array.isArray(items) && items.length > 0
        ? items.map((it, idx) => `
            <tr>
                <td class="c">${idx + 1}</td>
                <td>${escapePrintHtml(it.product_name || '')}</td>
                <td class="c">${escapePrintHtml(it.unit || '')}</td>
                <td class="r">${escapePrintHtml(it.quantity ?? '')}</td>
                <td class="r">${fmtMoneyVn(it.unit_price)}</td>
                <td class="c">${escapePrintHtml(it.vat_rate || (inv.vat_rate ? inv.vat_rate + '%' : ''))}</td>
                <td class="r b">${fmtMoneyVn(it.amount)}</td>
            </tr>
        `).join('')
        : `
            <tr>
                <td class="c">1</td>
                <td>${escapePrintHtml(inv.description || `Hàng hóa / dịch vụ theo hóa đơn ${inv.invoice_symbol || ''} #${inv.invoice_no || inv.id}`)}
                    <div class="sub-note">(Bản tổng hợp bảng kê — chưa nạp tệp XML chi tiết từng dòng hàng hóa)</div>
                </td>
                <td class="c">Gói</td>
                <td class="r">1</td>
                <td class="r">${fmtMoneyVn(inv.amount_before_tax)}</td>
                <td class="c">${inv.vat_rate || 0}%</td>
                <td class="r b">${fmtMoneyVn(inv.amount_before_tax)}</td>
            </tr>
        `;

    return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<title>HĐĐT ${escapePrintHtml(inv.invoice_symbol || '')} #${escapePrintHtml(inv.invoice_no || inv.id)} - ${escapePrintHtml(inv.vendor_name || '')}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #0f172a; background: #f1f5f9; margin: 0; padding: 20px; font-size: 13px; }
  .toolbar { max-width: 820px; margin: 0 auto 14px; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
  .btn { border: none; border-radius: 8px; padding: 8px 14px; font-weight: 700; cursor: pointer; font-size: 12px; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }
  .btn-primary { background: #1e293b; color: #fff; }
  .btn-outline { background: #fff; color: #334155; border: 1px solid #cbd5e1; }
  .sheet { max-width: 820px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 28px 32px; box-shadow: 0 4px 24px rgba(15,23,42,.06); }
  .head { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 14px; margin-bottom: 16px; gap: 16px; }
  .title { text-align: center; flex: 1; }
  .title h1 { margin: 0; font-size: 18px; letter-spacing: .5px; color: #b91c1c; }
  .title .sub { font-size: 11px; color: #475569; margin-top: 4px; }
  .meta { text-align: right; font-size: 12px; line-height: 1.6; min-width: 190px; }
  .box { border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; margin-bottom: 12px; line-height: 1.6; }
  .box-title { font-size: 10.5px; text-transform: uppercase; font-weight: 800; color: #475569; letter-spacing: .4px; margin-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 7px 8px; vertical-align: top; }
  th { background: #f8fafc; font-weight: 800; font-size: 11px; text-transform: uppercase; color: #334155; }
  .c { text-align: center; } .r { text-align: right; } .b { font-weight: 700; }
  .sub-note { font-size: 11px; color: #64748b; font-style: italic; margin-top: 3px; }
  .totals { width: 340px; margin-left: auto; border-collapse: collapse; }
  .totals td { border: none; padding: 5px 8px; }
  .totals .grand td { border-top: 2px solid #0f172a; font-size: 14px; font-weight: 900; color: #0f172a; padding-top: 8px; }
  .foot { margin-top: 18px; padding-top: 12px; border-top: 1px dashed #cbd5e1; display: flex; justify-content: space-between; font-size: 11px; color: #475569; gap: 12px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 10.5px; font-weight: 700; background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; }
  @media print {
    body { background: #fff; padding: 0; }
    .toolbar { display: none !important; }
    .sheet { border: none; box-shadow: none; padding: 10px 14px; max-width: 100%; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <div style="font-weight:800;color:#334155;">Bản Thể Hiện Hóa Đơn Điện Tử Lưu Trữ (SUNGO ERP)</div>
    <div style="display:flex;gap:8px;">
      <button class="btn btn-primary" onclick="window.print()">In / Lưu PDF</button>
      <button class="btn btn-outline" onclick="window.close()">Đóng</button>
    </div>
  </div>
  <div class="sheet">
    <div class="head">
      <div class="title">
        <h1>HÓA ĐƠN GIÁ TRỊ GIA TĂNG</h1>
        <div class="sub">(Bản thể hiện lưu trữ kế toán từ dữ liệu hóa đơn điện tử)</div>
        <div class="sub">Ngày lập: <b>${fmtDateVn(inv.expense_date)}</b></div>
      </div>
      <div class="meta">
        <div>Mẫu số / Ký hiệu: <b>${escapePrintHtml(inv.invoice_symbol || inv.invoice_form || '—')}</b></div>
        <div>Số hóa đơn: <b style="color:#b91c1c;font-size:15px;">${escapePrintHtml(inv.invoice_no || inv.id)}</b></div>
        <div>Trạng thái: <span class="badge">${escapePrintHtml(inv.gdt_status || 'Hợp lệ')}</span></div>
      </div>
    </div>

    <div class="box">
      <div class="box-title">Đơn vị bán hàng (Nhà cung cấp)</div>
      <div><b>${escapePrintHtml(inv.vendor_name || '—')}</b></div>
      <div>Mã số thuế: <b>${escapePrintHtml(inv.vendor_tax_code || '—')}</b></div>
      ${inv.vendor_address ? `<div>Địa chỉ: ${escapePrintHtml(inv.vendor_address)}</div>` : ''}
    </div>

    <div class="box">
      <div class="box-title">Đơn vị mua hàng</div>
      <div><b>${escapePrintHtml(myName)}</b></div>
      <div>Mã số thuế: <b>${escapePrintHtml(myMst || '—')}</b></div>
      ${myAddr ? `<div>Địa chỉ: ${escapePrintHtml(myAddr)}</div>` : ''}
      <div>Hình thức thanh toán: <b>${inv.payment_type === 'CASH' ? 'Tiền mặt (TM)' : 'Chuyển khoản (CK)'}</b>${inv.po_code ? ` &nbsp;•&nbsp; Liên kết PO: <b>${escapePrintHtml(inv.po_code)}</b>` : ''}</div>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width:40px;">STT</th>
          <th>Tên hàng hóa, dịch vụ</th>
          <th style="width:62px;">ĐVT</th>
          <th style="width:65px;">Số lượng</th>
          <th style="width:110px;">Đơn giá</th>
          <th style="width:62px;">Thuế suất</th>
          <th style="width:120px;">Thành tiền</th>
        </tr>
      </thead>
      <tbody>${itemRowsHtml}</tbody>
    </table>

    <table class="totals">
      <tr><td>Cộng tiền hàng (chưa thuế):</td><td class="r b">${fmtMoneyVn(inv.amount_before_tax)} đ</td></tr>
      <tr><td>Tiền thuế GTGT (${inv.vat_rate || 0}%):</td><td class="r b">${fmtMoneyVn(inv.vat_amount)} đ</td></tr>
      <tr class="grand"><td>Tổng tiền thanh toán:</td><td class="r">${fmtMoneyVn(inv.total_amount)} đ</td></tr>
    </table>

    <div class="foot">
      <div>
        <div><b>Mã CQT:</b> ${escapePrintHtml(inv.cqt_code || '—')}</div>
        <div><b>Nguồn dữ liệu:</b> ${escapePrintHtml(inv.source_type || 'MANUAL')} ${inv.xml_file_url ? '• Đã lưu XML gốc' : ''} ${inv.pdf_file_url ? '• Đã lưu PDF gốc' : ''}</div>
      </div>
      <div style="text-align:right;">
        <div>Xuất từ SUNGO ERP</div>
        <div>${new Date().toLocaleString('vi-VN')}</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

async function readStoredFileBuffer(fileUrl) {
    const raw = String(fileUrl || '').trim();
    if (!raw) return null;
    if (raw.startsWith('/uploads/')) {
        const uploadsRoot = path.resolve(__dirname, '../public/uploads');
        const resolved = path.resolve(__dirname, '../public', raw.replace(/^\/+/, ''));
        if (!resolved.startsWith(uploadsRoot + path.sep)) return null;
        if (fs.existsSync(resolved)) {
            return fs.readFileSync(resolved);
        }
        return null;
    }
    if (/^https:\/\/storage\.googleapis\.com\//i.test(raw)) {
        try {
            const resp = await fetch(raw, { signal: AbortSignal.timeout(10000) });
            if (!resp.ok) return null;
            const ab = await resp.arrayBuffer();
            return Buffer.from(ab);
        } catch (_) {
            return null;
        }
    }
    return null;
}

async function getMyCompanyTaxCode() {
    try {
        const r = await pool.query(`SELECT setting_value FROM system_settings WHERE setting_key IN ('tax_code', 'quote_store_tax') LIMIT 1`);
        return String(r.rows[0]?.setting_value || '').replace(/\s+/g, '');
    } catch (_) {
        return '';
    }
}

async function loadLearnedItemAliases() {
    try {
        const r = await pool.query(`SELECT setting_value FROM system_settings WHERE setting_key = 'invoice_item_aliases' LIMIT 1`);
        if (r.rows.length > 0 && r.rows[0].setting_value) {
            const parsed = parseJsonSafe(r.rows[0].setting_value, []);
            return Array.isArray(parsed) ? parsed : [];
        }
    } catch (_) {}
    return [];
}

async function addLearnedItemAliases(newPairs = [], actor = 'KeToan') {
    const existing = await loadLearnedItemAliases();
    const keySet = new Set(existing.map(a => `${a.inv_norm}||${a.po_norm}`));
    let added = 0;
    const nowIso = new Date().toISOString();
    for (const p of newPairs) {
        const invNorm = invoiceItemMatcher.normVn(p.inv_name || '');
        const poNorm = invoiceItemMatcher.normVn(p.po_name || '');
        if (!invNorm || !poNorm) continue;
        const k = `${invNorm}||${poNorm}`;
        if (keySet.has(k)) continue;
        keySet.add(k);
        existing.unshift({
            inv_name: String(p.inv_name || '').slice(0, 220),
            po_name: String(p.po_name || '').slice(0, 220),
            inv_norm: invNorm.slice(0, 220),
            po_norm: poNorm.slice(0, 220),
            vendor_tax_code: cleanTaxCode(p.vendor_tax_code || ''),
            created_by: actor,
            created_at: nowIso
        });
        added++;
    }
    const trimmed = existing.slice(0, 500);
    await pool.query(`
        INSERT INTO system_settings (setting_key, setting_value)
        VALUES ('invoice_item_aliases', $1)
        ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value
    `, [JSON.stringify(trimmed)]);
    return { added, total: trimmed.length };
}

async function recomputeExpenseLinkState(expenseId, explicitMode = null) {
    const expRes = await pool.query(`SELECT * FROM expenses WHERE id = $1`, [expenseId]);
    if (!expRes.rows.length) return null;
    const exp = expRes.rows[0];

    const linksRes = await pool.query(`SELECT * FROM input_invoice_links WHERE expense_id = $1 ORDER BY id ASC`, [expenseId]);
    const links = linksRes.rows;

    let linkStatus = 'UNLINKED';
    let purchaseId = null;
    let importId = null;
    let poCode = '';
    let customsDeclNo = exp.customs_decl_no || '';
    let isImportVat = Boolean(exp.is_import_vat);
    let reconcileStatus = 'PENDING';

    if (links.length > 0) {
        const firstPo = links.find(l => l.target_type === 'PURCHASE');
        const firstImp = links.find(l => l.target_type === 'IMPORT');
        if (firstPo && firstImp) {
            linkStatus = 'LINKED_PO';
        } else if (firstImp) {
            linkStatus = 'LINKED_IMPORT';
        } else {
            linkStatus = 'LINKED_PO';
        }

        if (firstPo) {
            purchaseId = firstPo.target_id;
            poCode = firstPo.target_code || poCode;
        }
        if (firstImp) {
            importId = firstImp.target_id;
            if (!poCode) poCode = firstImp.target_code || '';
            if (firstImp.customs_decl_no) customsDeclNo = firstImp.customs_decl_no;
        }

        // Đối soát chênh lệch tổng tiền hóa đơn gắn vào PO/Import (hỗ trợ cả 1-1 lẫn gộp 1 HĐ ↔ N PO!)
        if (firstPo && links.length === 1) {
            const pRes = await pool.query(`SELECT total_amount, items_amount, total_cost FROM purchases WHERE id = $1`, [firstPo.target_id]).catch(() => ({ rows: [] }));
            if (pRes.rows.length > 0) {
                const poVal = Math.round(parseFloat(pRes.rows[0].items_amount || pRes.rows[0].total_amount || 0));
                const sumRes = await pool.query(`
                    SELECT COALESCE(SUM(COALESCE(e.total_amount, 0)), 0) AS sum_tot,
                           COALESCE(SUM(COALESCE(e.amount_before_tax, 0)), 0) AS sum_pre
                    FROM input_invoice_links l
                    JOIN expenses e ON e.id = l.expense_id
                    WHERE l.target_type = 'PURCHASE' AND l.target_id = $1
                `, [firstPo.target_id]);
                const sumTot = Math.round(parseFloat(sumRes.rows[0]?.sum_tot || 0));
                const sumPre = Math.round(parseFloat(sumRes.rows[0]?.sum_pre || 0));
                const diffTot = Math.abs(poVal - sumTot);
                const diffPre = Math.abs(poVal - sumPre);
                const tol = Math.max(50000, Math.round(poVal * 0.015));
                reconcileStatus = (diffTot <= tol || diffPre <= tol) ? 'MATCHED' : 'MISMATCH';
            }
        } else if (firstPo && links.length > 1) {
            const poIds = links.filter(l => l.target_type === 'PURCHASE').map(l => Number(l.target_id));
            if (poIds.length > 0) {
                const pSumRes = await pool.query(`
                    SELECT COALESCE(SUM(COALESCE(items_amount, total_amount, 0)), 0) AS sum_po
                    FROM purchases WHERE id = ANY($1::int[])
                `, [poIds]).catch(() => ({ rows: [] }));
                const sumPo = Math.round(parseFloat(pSumRes.rows[0]?.sum_po || 0));
                const expTot = Math.round(parseFloat(exp.total_amount) || 0);
                const expPre = Math.round(parseFloat(exp.amount_before_tax) || 0);
                const tol = Math.max(50000, Math.round(expTot * 0.02));
                reconcileStatus = (Math.abs(expTot - sumPo) <= tol || Math.abs(expPre - sumPo) <= tol) ? 'MATCHED' : 'MISMATCH';
            } else {
                reconcileStatus = 'MATCHED';
            }
        } else {
            reconcileStatus = 'MATCHED';
        }
    } else if (explicitMode === 'OPERATING_EXPENSE' || exp.link_status === 'OPERATING_EXPENSE') {
        linkStatus = 'OPERATING_EXPENSE';
        reconcileStatus = 'MATCHED';
    } else {
        linkStatus = 'UNLINKED';
        reconcileStatus = 'PENDING';
    }

    const upd = await pool.query(`
        UPDATE expenses
        SET purchase_id = $1,
            import_id = $2,
            po_code = $3,
            customs_decl_no = $4,
            is_import_vat = $5,
            link_status = $6,
            reconcile_status = $7
        WHERE id = $8
        RETURNING *
    `, [purchaseId, importId, poCode, customsDeclNo, isImportVat, linkStatus, reconcileStatus, expenseId]);
    return upd.rows[0];
}

function buildInputInvoiceQueryWhere(query = {}) {
    const { period, period_type, link_status, source_type, search, file_filter, review_filter } = query;
    const params = [];
    const where = [
        `(COALESCE(has_invoice, false) = true OR COALESCE(is_import_vat, false) = true OR COALESCE(source_type, '') IN ('GDT_SYNC', 'EMAIL_SYNC', 'XML_UPLOAD', 'EXCEL_IMPORT', 'CUSTOMS_DECL'))`
    ];

    if (period && period !== 'ALL') {
        const bounds = taxReportService.resolveTaxPeriod(period_type || '', period);
        params.push(bounds.startDate, bounds.endDate);
        where.push(`expense_date >= $${params.length - 1}::date AND expense_date < $${params.length}::date`);
    }

    if (link_status && link_status !== 'ALL' && link_status !== 'AI_MATCH' && link_status !== 'ITEM_MISMATCH') {
        if (link_status === 'UNLINKED') {
            where.push(`COALESCE(link_status, 'UNLINKED') = 'UNLINKED'`);
        } else if (link_status === 'IMPORT_CUSTOMS') {
            where.push(`(COALESCE(link_status, '') = 'LINKED_IMPORT' OR COALESCE(is_import_vat, false) = true OR COALESCE(import_id, 0) > 0 OR COALESCE(TRIM(customs_decl_no), '') <> '')`);
        } else {
            params.push(link_status);
            where.push(`COALESCE(link_status, 'UNLINKED') = $${params.length}`);
        }
    }

    if (source_type && source_type !== 'ALL') {
        params.push(source_type);
        where.push(`COALESCE(source_type, 'MANUAL') = $${params.length}`);
    }

    if (file_filter && file_filter !== 'ALL') {
        if (file_filter === 'NO_XML') where.push(`COALESCE(xml_file_url, '') = ''`);
        else if (file_filter === 'HAS_XML') where.push(`COALESCE(xml_file_url, '') <> ''`);
        else if (file_filter === 'NO_PDF') where.push(`COALESCE(pdf_file_url, '') = ''`);
        else if (file_filter === 'HAS_PDF') where.push(`COALESCE(pdf_file_url, '') <> ''`);
        else if (file_filter === 'HAS_BOTH') where.push(`COALESCE(xml_file_url, '') <> '' AND COALESCE(pdf_file_url, '') <> ''`);
        else if (file_filter === 'POS_MTT') where.push(`COALESCE(is_pos_invoice, false) = true`);
        else if (file_filter === 'CANCELLED_ADJ') where.push(`(COALESCE(deductible, true) = false OR COALESCE(gdt_status, '') ~* 'h[uủ]y|thay\\s*th[eế]|đi[eề]u\\s*ch[iỉ]nh')`);
        else if (file_filter === 'MISSING_UNC_5M') where.push(`COALESCE(total_amount, 0) >= 5000000 AND COALESCE(deductible, true) = true AND (COALESCE(has_unc, false) = false OR COALESCE(payment_type, '') = 'CASH')`);
        else if (file_filter === 'MST_RISK') where.push(`COALESCE(vendor_mst_status, '') ILIKE 'RISK:%'`);
        else if (file_filter === 'SIGN_DATE_DIFF') where.push(`COALESCE(signing_date, '') <> '' AND TO_CHAR(expense_date, 'YYYY-MM-DD') <> LEFT(signing_date, 10)`);
    }

    if (review_filter && review_filter !== 'ALL') {
        if (review_filter === 'SERVICE_ONLY') where.push(`COALESCE(is_service_invoice, false) = true`);
        else if (review_filter === 'PENDING') where.push(`COALESCE(internal_review_status, 'PENDING') = 'PENDING'`);
        else if (review_filter === 'APPROVED') where.push(`COALESCE(internal_review_status, 'PENDING') = 'APPROVED'`);
        else if (review_filter === 'INVALID') where.push(`COALESCE(internal_review_status, 'PENDING') = 'INVALID'`);
    }

    if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const pIdx = `$${params.length}`;
        where.push(`(
            COALESCE(vendor_name, '') ILIKE ${pIdx}
            OR COALESCE(vendor_tax_code, '') ILIKE ${pIdx}
            OR COALESCE(invoice_no, '') ILIKE ${pIdx}
            OR COALESCE(invoice_symbol, '') ILIKE ${pIdx}
            OR COALESCE(po_code, '') ILIKE ${pIdx}
            OR COALESCE(customs_decl_no, '') ILIKE ${pIdx}
            OR COALESCE(description, '') ILIKE ${pIdx}
            OR COALESCE(lookup_code, '') ILIKE ${pIdx}
            OR COALESCE(unc_ref, '') ILIKE ${pIdx}
        )`);
    }

    return { where, params };
}

async function getCompanyProfileSettings() {
    const settingsRes = await pool.query(`
        SELECT setting_key, setting_value FROM system_settings
        WHERE setting_key IN ('company_name', 'quote_store_name', 'tax_code', 'quote_store_tax', 'company_address', 'quote_store_address')
    `).catch(() => ({ rows: [] }));
    const stMap = {};
    for (const r of settingsRes.rows) stMap[r.setting_key] = r.setting_value;
    return {
        name: stMap.company_name || stMap.quote_store_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
        tax_code: stMap.tax_code || stMap.quote_store_tax || '',
        address: stMap.company_address || stMap.quote_store_address || ''
    };
}

// =========================================================================
// 1. DANH SÁCH HÓA ĐƠN ĐẦU VÀO & THỐNG KÊ KPI
// =========================================================================
router.get('/', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const { where, params } = buildInputInvoiceQueryWhere(req.query);

        const [expRes, linksRes, purchasesRes, importsRes, myMst, erpCutoffDate, learnedAliases] = await Promise.all([
            pool.query(`SELECT * FROM expenses WHERE ${where.join(' AND ')} ORDER BY expense_date DESC, id DESC`, params),
            pool.query(`SELECT * FROM input_invoice_links ORDER BY id ASC`).catch(() => ({ rows: [] })),
            pool.query(`SELECT * FROM purchases ORDER BY id DESC`).catch(() => ({ rows: [] })),
            pool.query(`SELECT * FROM imports ORDER BY id DESC`).catch(() => ({ rows: [] })),
            getMyCompanyTaxCode(),
            historicalPo.detectErpCutoffDate(pool),
            loadLearnedItemAliases()
        ]);

        const purchaseMap = new Map();
        purchasesRes.rows.forEach(r => purchaseMap.set(Number(r.id), normalizePurchaseLite(r)));
        const importMap = new Map();
        importsRes.rows.forEach(r => importMap.set(Number(r.id), normalizeImportLite(r)));

        const linksByExpense = new Map();
        for (const l of linksRes.rows) {
            const eid = Number(l.expense_id);
            if (!linksByExpense.has(eid)) linksByExpense.set(eid, []);
            const enriched = {
                id: l.id,
                target_type: l.target_type,
                target_id: Number(l.target_id),
                target_code: l.target_code || '',
                customs_decl_no: l.customs_decl_no || '',
                allocated_amount: Math.round(parseFloat(l.allocated_amount) || 0),
                notes: l.notes || '',
                linked_by: l.linked_by || ''
            };
            if (l.target_type === 'PURCHASE' && purchaseMap.has(enriched.target_id)) {
                const po = purchaseMap.get(enriched.target_id);
                enriched.target_code = po.po_code;
                enriched.supplier_name = po.supplier_name;
                enriched.target_amount = po.total_amount;
                enriched.target_status = po.status;
                enriched.target_date = po.receive_date;
                enriched.target_items_preview = (po.items || [])
                    .slice(0, 3)
                    .map(it => `${it.name || it.product_name || ''} ×${it.actual_qty ?? it.qty ?? 0}`)
                    .filter(Boolean)
                    .join(' · ');
            } else if (l.target_type === 'IMPORT' && importMap.has(enriched.target_id)) {
                const imp = importMap.get(enriched.target_id);
                enriched.target_code = imp.po_code;
                enriched.supplier_name = imp.supplier_name;
                enriched.target_amount = imp.vnd_value;
                enriched.currency = imp.currency;
                enriched.foreign_value = imp.total_value;
                enriched.target_status = imp.status;
                enriched.customs_docs = imp.customs_docs;
            }
            linksByExpense.get(eid).push(enriched);
        }

        const data = expRes.rows.map(row => {
            const items = parseJsonSafe(row.items_snapshot, []);
            const safeItems = Array.isArray(items) ? items : [];
            const links = linksByExpense.get(Number(row.id)) || [];
            const wrongBuyerMst = Boolean(
                myMst && row.buyer_tax_code &&
                String(row.buyer_tax_code).replace(/\s+/g, '') !== myMst
            );

            // Kiểm toán chi tiết tên hàng hóa giữa HĐ đã gắn PO với mặt hàng trên PO (phát hiện ghép nhầm trùng tiền nhưng khác hàng!)
            let itemAudit = null;
            const poLinks = links.filter(l => l.target_type === 'PURCHASE' && purchaseMap.has(l.target_id));
            if (poLinks.length > 0 && safeItems.length > 0) {
                const combinedPoItems = poLinks.flatMap(l => purchaseMap.get(l.target_id)?.items || []);
                if (combinedPoItems.length > 0) {
                    itemAudit = invoiceItemMatcher.compareInvoiceItemsWithPoItems(safeItems, combinedPoItems, learnedAliases);
                }
            }

            const expDateYmd = row.expense_date ? String(row.expense_date).slice(0, 10) : '';
            const isPreErp = Boolean(
                expDateYmd && erpCutoffDate && expDateYmd < erpCutoffDate &&
                (row.link_status || 'UNLINKED') === 'UNLINKED' &&
                !row.is_import_vat && row.deductible !== false
            );

            return {
                ...row,
                amount_before_tax: Math.round(parseFloat(row.amount_before_tax) || 0),
                vat_rate: Math.round(parseFloat(row.vat_rate) || 0),
                vat_amount: Math.round(parseFloat(row.vat_amount) || 0),
                total_amount: Math.round(parseFloat(row.total_amount) || 0),
                import_tax_amount: Math.round(parseFloat(row.import_tax_amount) || 0),
                items_snapshot: safeItems,
                links,
                item_audit: itemAudit,
                is_pre_erp: isPreErp,
                wrong_buyer_mst: wrongBuyerMst
            };
        });

        const stats = {
            total_count: data.length,
            total_pre_tax: 0,
            total_vat: 0,
            deductible_vat: 0,
            total_amount: 0,
            unlinked_count: 0,
            linked_po_count: 0,
            linked_import_count: 0,
            operating_count: 0,
            gdt_synced_count: 0,
            mismatch_count: 0,
            with_items_count: 0,
            missing_items_count: 0,
            item_mismatch_count: 0,
            pre_erp_unlinked_count: 0,
            approved_count: 0,
            invalid_count: 0,
            pending_review_count: 0,
            service_count: 0,
            mst_risk_count: 0,
            missing_unc_5m_count: 0,
            sign_date_diff_count: 0
        };
        for (const r of data) {
            stats.total_pre_tax += r.amount_before_tax;
            stats.total_vat += r.vat_amount;
            if (r.deductible !== false) stats.deductible_vat += r.vat_amount;
            stats.total_amount += r.total_amount;
            const ls = r.link_status || 'UNLINKED';
            if (ls === 'UNLINKED') stats.unlinked_count++;
            else if (ls === 'LINKED_PO') stats.linked_po_count++;
            else if (ls === 'LINKED_IMPORT') stats.linked_import_count++;
            else if (ls === 'OPERATING_EXPENSE') stats.operating_count++;
            if (r.source_type === 'GDT_SYNC') stats.gdt_synced_count++;
            if (r.items_snapshot.length > 0) stats.with_items_count++;
            else stats.missing_items_count++;
            if (r.item_audit && r.item_audit.item_status === 'MISMATCH') stats.item_mismatch_count++;
            if (r.is_pre_erp) stats.pre_erp_unlinked_count++;
            const rev = r.internal_review_status || 'PENDING';
            if (rev === 'APPROVED') stats.approved_count++;
            else if (rev === 'INVALID') stats.invalid_count++;
            else stats.pending_review_count++;
            if (r.is_service_invoice) stats.service_count++;
            if (/^RISK:/i.test(String(r.vendor_mst_status || ''))) stats.mst_risk_count++;
            if (r.total_amount >= 5000000 && r.deductible !== false && (!r.has_unc || r.payment_type === 'CASH')) stats.missing_unc_5m_count++;
            const expYmd = r.expense_date ? String(r.expense_date).slice(0, 10) : '';
            const signYmd = r.signing_date ? String(r.signing_date).slice(0, 10) : '';
            if (expYmd && signYmd && signYmd !== expYmd) stats.sign_date_diff_count++;
            if (r.reconcile_status === 'MISMATCH' || r.wrong_buyer_mst || (r.item_audit && r.item_audit.item_status === 'MISMATCH')) stats.mismatch_count++;
        }

        res.json({
            success: true,
            data,
            stats,
            erp_cutoff_date: erpCutoffDate,
            company_tax_code: myMst,
            gdt_session: gdtInvoiceService.getSessionStatus()
        });
    } catch (err) {
        console.error('[InputInvoices GET /] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 2. DANH SÁCH ĐƠN MUA HÀNG (PO) & ĐƠN NHẬP KHẨU (TỜ KHAI HQ) ĐỂ LIÊN KẾT
// =========================================================================
router.get('/link-options', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const [purchasesRes, importsRes, linksRes] = await Promise.all([
            pool.query(`SELECT * FROM purchases ORDER BY id DESC LIMIT 400`).catch(() => ({ rows: [] })),
            pool.query(`SELECT * FROM imports ORDER BY id DESC LIMIT 300`).catch(() => ({ rows: [] })),
            pool.query(`
                SELECT l.target_type, l.target_id, l.expense_id, l.customs_decl_no,
                       e.invoice_symbol, e.invoice_no, e.vendor_name, e.expense_date,
                       e.amount_before_tax, e.vat_amount, e.total_amount, e.is_import_vat, e.source_type
                FROM input_invoice_links l
                JOIN expenses e ON e.id = l.expense_id
                ORDER BY e.expense_date DESC, e.id DESC
            `).catch(() => ({ rows: [] }))
        ]);

        const poLinkedMap = new Map();
        const impLinkedMap = new Map();
        for (const r of linksRes.rows) {
            const tid = Number(r.target_id);
            const item = {
                expense_id: Number(r.expense_id),
                invoice_symbol: r.invoice_symbol || '',
                invoice_no: r.invoice_no || '',
                customs_decl_no: r.customs_decl_no || '',
                vendor_name: r.vendor_name || '',
                expense_date: r.expense_date,
                amount_before_tax: Math.round(parseFloat(r.amount_before_tax) || 0),
                vat_amount: Math.round(parseFloat(r.vat_amount) || 0),
                total_amount: Math.round(parseFloat(r.total_amount) || 0),
                is_import_vat: Boolean(r.is_import_vat),
                source_type: r.source_type || 'MANUAL'
            };
            const map = r.target_type === 'IMPORT' ? impLinkedMap : poLinkedMap;
            if (!map.has(tid)) map.set(tid, []);
            map.get(tid).push(item);
        }

        const purchases = purchasesRes.rows.map(row => {
            const p = normalizePurchaseLite(row);
            const linked = poLinkedMap.get(p.id) || [];
            const linkedTotal = linked.reduce((s, x) => s + x.total_amount, 0);
            const linkedVat = linked.reduce((s, x) => s + x.vat_amount, 0);
            return {
                ...p,
                linked_invoices: linked,
                linked_count: linked.length,
                linked_total: linkedTotal,
                linked_vat: linkedVat,
                variance: p.total_amount - linkedTotal
            };
        });

        const imports = importsRes.rows.map(row => {
            const imp = normalizeImportLite(row);
            const linked = impLinkedMap.get(imp.id) || [];
            const linkedTotal = linked.reduce((s, x) => s + x.total_amount, 0);
            const linkedVat = linked.reduce((s, x) => s + x.vat_amount, 0);
            const customsDeclNos = [...new Set(linked.map(x => x.customs_decl_no).filter(Boolean))];
            return {
                ...imp,
                linked_invoices: linked,
                linked_count: linked.length,
                linked_total: linkedTotal,
                linked_vat: linkedVat,
                customs_decl_nos: customsDeclNos
            };
        });

        res.json({ success: true, purchases, imports });
    } catch (err) {
        console.error('[InputInvoices GET /link-options] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2b. XEM NHANH CHI TIẾT PO & SO KHỚP SONG SONG VỚI HÓA ĐƠN ĐẦU VÀO
router.get('/po-preview/:poId', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const poId = parseInt(req.params.poId, 10);
        if (!Number.isFinite(poId) || poId <= 0) {
            return res.status(400).json({ success: false, error: 'ID Đơn mua hàng (PO) không hợp lệ!' });
        }
        const expenseId = parseInt(req.query.expense_id, 10) || null;

        const [poRes, linksRes, expRes, aliasRes] = await Promise.all([
            pool.query(`
                SELECT p.*, COALESCE(s.tax_code, '') AS supplier_tax_code, COALESCE(s.name, '') AS supplier_master_name
                FROM purchases p
                LEFT JOIN suppliers s ON s.id = p.supplier_id
                WHERE p.id = $1
                LIMIT 1
            `, [poId]),
            pool.query(`
                SELECT l.expense_id, l.allocated_amount, l.notes, l.linked_by,
                       e.invoice_symbol, e.invoice_no, e.expense_date, e.vendor_name, e.total_amount
                FROM input_invoice_links l
                JOIN expenses e ON e.id = l.expense_id
                WHERE l.target_type = 'PURCHASE' AND l.target_id = $1
                ORDER BY e.expense_date DESC, e.id DESC
            `, [poId]).catch(() => ({ rows: [] })),
            expenseId
                ? pool.query(`SELECT * FROM expenses WHERE id = $1 LIMIT 1`, [expenseId]).catch(() => ({ rows: [] }))
                : Promise.resolve({ rows: [] }),
            pool.query(`SELECT setting_value FROM system_settings WHERE setting_key = 'invoice_item_aliases' LIMIT 1`).catch(() => ({ rows: [] }))
        ]);

        if (!poRes.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy Đơn mua hàng (PO) này!' });
        }

        const rawPo = poRes.rows[0];
        const po = normalizePurchaseLite(rawPo);
        po.supplier_tax_code = rawPo.supplier_tax_code || '';
        po.supplier_name = po.supplier_name || rawPo.supplier_master_name || '';
        po.shipping_fee = Math.round(parseFloat(rawPo.shipping_fee) || 0);
        po.other_fee = Math.round(parseFloat(rawPo.other_fee) || 0);
        po.linked_invoices = (linksRes.rows || []).map(x => ({
            expense_id: Number(x.expense_id),
            invoice_symbol: x.invoice_symbol || '',
            invoice_no: x.invoice_no || '',
            expense_date: x.expense_date,
            vendor_name: x.vendor_name || '',
            total_amount: Math.round(parseFloat(x.total_amount) || 0),
            allocated_amount: Math.round(parseFloat(x.allocated_amount) || 0),
            linked_by: x.linked_by || ''
        }));

        let invoice = null;
        let itemCompare = null;
        let isLinkedToThisPo = false;
        let invoiceLinkedPos = [];
        if (expRes.rows.length) {
            const rawExp = expRes.rows[0];
            const invItems = parseJsonSafe(rawExp.items_snapshot, []);
            const safeInvItems = Array.isArray(invItems) ? invItems : [];
            const invLinksRes = await pool.query(`
                SELECT l.target_id, l.target_code, l.allocated_amount, p.po_code, p.total_amount, p.items_amount
                FROM input_invoice_links l
                LEFT JOIN purchases p ON p.id = l.target_id
                WHERE l.expense_id = $1 AND l.target_type = 'PURCHASE'
                ORDER BY l.id ASC
            `, [Number(rawExp.id)]).catch(() => ({ rows: [] }));

            invoiceLinkedPos = (invLinksRes.rows || []).map(x => ({
                id: Number(x.target_id),
                po_code: x.po_code || x.target_code || `PO-${x.target_id}`,
                total_amount: Math.round(parseFloat(x.items_amount || x.total_amount || x.allocated_amount) || 0)
            }));
            isLinkedToThisPo = invoiceLinkedPos.some(x => x.id === po.id);

            invoice = {
                id: Number(rawExp.id),
                invoice_symbol: rawExp.invoice_symbol || '',
                invoice_no: rawExp.invoice_no || '',
                expense_date: rawExp.expense_date,
                vendor_name: rawExp.vendor_name || '',
                vendor_tax_code: rawExp.vendor_tax_code || '',
                amount_before_tax: Math.round(parseFloat(rawExp.amount_before_tax) || 0),
                vat_rate: Math.round(parseFloat(rawExp.vat_rate) || 0),
                vat_amount: Math.round(parseFloat(rawExp.vat_amount) || 0),
                total_amount: Math.round(parseFloat(rawExp.total_amount) || 0),
                link_status: rawExp.link_status || 'UNLINKED',
                internal_review_status: rawExp.internal_review_status || 'PENDING',
                xml_file_url: rawExp.xml_file_url || '',
                pdf_file_url: rawExp.pdf_file_url || '',
                items_snapshot: safeInvItems,
                linked_pos: invoiceLinkedPos
            };

            const learnedAliases = parseJsonSafe(aliasRes.rows[0]?.setting_value, []);
            if (safeInvItems.length > 0 && po.items.length > 0) {
                itemCompare = invoiceItemMatcher.compareInvoiceItemsWithPoItems(
                    safeInvItems,
                    po.items,
                    Array.isArray(learnedAliases) ? learnedAliases : []
                );
            }
        }

        res.json({
            success: true,
            purchase: po,
            invoice,
            item_compare: itemCompare,
            is_linked_to_this_po: isLinkedToThisPo
        });
    } catch (err) {
        console.error('[InputInvoices GET /po-preview/:poId] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 3. TẠO MỚI / CẬP NHẬT / XÓA HÓA ĐƠN ĐẦU VÀO & TỜ KHAI NHẬP KHẨU
// =========================================================================
router.post('/', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const b = req.body || {};
        const vendorName = String(b.vendor_name || '').trim();
        if (!vendorName) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập Tên Nhà Cung Cấp / Cơ quan Hải quan!' });
        }

        const expDate = b.expense_date || new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const isImportVat = Boolean(b.is_import_vat);
        const invForm = String(b.invoice_form || (isImportVat ? 'TK' : '1')).trim();
        const invSym = String(b.invoice_symbol || (isImportVat ? 'TKHQ' : '')).trim().toUpperCase();
        const customsDeclNo = String(b.customs_decl_no || '').trim().toUpperCase();
        const invNo = String(b.invoice_no || customsDeclNo || '').trim();
        const vendorMst = String(b.vendor_tax_code || '').trim();

        const preTax = Math.round(parseFloat(b.amount_before_tax || 0) || 0);
        const vatRate = Math.round(parseFloat(b.vat_rate || 0) || 0);
        const vatAmt = (b.vat_amount !== undefined && b.vat_amount !== '')
            ? Math.round(parseFloat(b.vat_amount) || 0)
            : Math.round(preTax * (vatRate / 100));
        const importTaxAmt = Math.round(parseFloat(b.import_tax_amount || 0) || 0);
        const totAmt = (b.total_amount !== undefined && parseFloat(b.total_amount) > 0)
            ? Math.round(parseFloat(b.total_amount))
            : (preTax + vatAmt);

        const dup = await findExistingExpense({ vendorMst, invSymbol: invSym, invNo });
        if (dup) {
            return res.status(409).json({
                success: false,
                error: `Hóa đơn đầu vào #${invNo} (${invSym}) của MST ${vendorMst} đã tồn tại trong hệ thống!`
            });
        }

        const sourceType = b.source_type || (isImportVat ? 'CUSTOMS_DECL' : 'MANUAL');
        const ins = await pool.query(`
            INSERT INTO expenses (
                expense_date, category, description, vendor_name, vendor_tax_code, vendor_address,
                has_invoice, invoice_form, invoice_symbol, invoice_no,
                amount_before_tax, vat_rate, vat_amount, total_amount,
                deductible, is_import_vat, payment_type, has_unc, unc_ref, po_code,
                purchase_id, import_id, customs_decl_no, customs_decl_date, customs_office, import_tax_amount,
                source_type, cqt_code, tax_status, notes, link_status
            ) VALUES (
                $1, $2, $3, $4, $5, $6,
                true, $7, $8, $9,
                $10, $11, $12, $13,
                $14, $15, $16, $17, $18, $19,
                $20, $21, $22, $23, $24, $25,
                $26, $27, 'CO_HOA_DON', $28, $29
            ) RETURNING *
        `, [
            expDate,
            b.category || (isImportVat ? 'Thuế GTGT Khâu Nhập Khẩu' : 'Nhập Hàng Hóa & Vật Tư'),
            String(b.description || '').trim(),
            vendorName,
            vendorMst,
            String(b.vendor_address || '').trim(),
            invForm, invSym, invNo,
            preTax, vatRate, vatAmt, totAmt,
            b.deductible !== false,
            isImportVat,
            b.payment_type || 'BANK',
            Boolean(b.has_unc),
            String(b.unc_ref || '').trim(),
            String(b.po_code || '').trim().toUpperCase(),
            b.purchase_id ? parseInt(b.purchase_id, 10) : null,
            b.import_id ? parseInt(b.import_id, 10) : null,
            customsDeclNo,
            b.customs_decl_date || null,
            String(b.customs_office || '').trim(),
            importTaxAmt,
            sourceType,
            String(b.cqt_code || '').trim(),
            String(b.notes || '').trim(),
            b.link_status || 'UNLINKED'
        ]);

        const created = ins.rows[0];
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        // Gắn liên kết nếu người dùng chọn sẵn Đơn mua hàng / Đơn nhập khẩu
        if (b.purchase_id) {
            const poIdNum = parseInt(b.purchase_id, 10);
            const poR = await pool.query(`SELECT po_code FROM purchases WHERE id = $1`, [poIdNum]).catch(() => ({ rows: [] }));
            await pool.query(`
                INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, linked_by)
                VALUES ($1, 'PURCHASE', $2, $3, $4, $5)
                ON CONFLICT (expense_id, target_type, target_id) DO NOTHING
            `, [created.id, poIdNum, poR.rows[0]?.po_code || b.po_code || '', totAmt, actor]);
            await poInvoiceSync.syncPurchaseInvoiceDocs(pool, [poIdNum]).catch(() => {});
        }
        if (b.import_id) {
            const impR = await pool.query(`SELECT po_code FROM imports WHERE id = $1`, [parseInt(b.import_id, 10)]).catch(() => ({ rows: [] }));
            await pool.query(`
                INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, customs_decl_no, allocated_amount, linked_by)
                VALUES ($1, 'IMPORT', $2, $3, $4, $5, $6)
                ON CONFLICT (expense_id, target_type, target_id) DO NOTHING
            `, [created.id, parseInt(b.import_id, 10), impR.rows[0]?.po_code || b.po_code || '', customsDeclNo, totAmt, actor]);
        }

        const finalRow = await recomputeExpenseLinkState(created.id, b.link_status === 'OPERATING_EXPENSE' ? 'OPERATING_EXPENSE' : null);
        res.json({ success: true, data: finalRow, message: `✅ Đã lưu hóa đơn đầu vào #${invNo || created.id}!` });
    } catch (err) {
        console.error('[InputInvoices POST /] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Tạo nhanh Chứng từ Thuế GTGT Tờ khai Hải quan từ 1 Đơn Nhập Khẩu
router.post('/from-import/:importId', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const importId = parseInt(req.params.importId, 10);
        const impRes = await pool.query(`SELECT * FROM imports WHERE id = $1`, [importId]);
        if (!impRes.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy lô hàng nhập khẩu!' });
        }
        const imp = normalizeImportLite(impRes.rows[0]);
        const b = req.body || {};

        const customsDeclNo = String(b.customs_decl_no || '').trim().toUpperCase();
        if (!customsDeclNo) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập Số Tờ Khai Hải Quan (VD: 106543210980)!' });
        }
        const declDate = b.customs_decl_date || b.expense_date || new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const customsOffice = String(b.customs_office || 'Chi cục Hải quan Cửa khẩu').trim();
        const preTax = b.amount_before_tax !== undefined && b.amount_before_tax !== ''
            ? Math.round(parseFloat(b.amount_before_tax) || 0)
            : imp.vnd_value;
        const importTaxAmt = Math.round(parseFloat(b.import_tax_amount || 0) || 0);
        const vatRate = b.vat_rate !== undefined && b.vat_rate !== '' ? Math.round(parseFloat(b.vat_rate) || 0) : 8;
        const vatAmt = b.vat_amount !== undefined && b.vat_amount !== ''
            ? Math.round(parseFloat(b.vat_amount) || 0)
            : Math.round((preTax + importTaxAmt) * (vatRate / 100));
        const totAmt = preTax + importTaxAmt + vatAmt;

        // Lấy file tờ khai đầu tiên trong Két HQ nếu có
        const firstCustomsUrl = (imp.customs_docs && imp.customs_docs[0] && imp.customs_docs[0].url) ? imp.customs_docs[0].url : '';

        const ins = await pool.query(`
            INSERT INTO expenses (
                expense_date, category, description, vendor_name, vendor_tax_code,
                has_invoice, invoice_form, invoice_symbol, invoice_no,
                amount_before_tax, vat_rate, vat_amount, total_amount,
                deductible, is_import_vat, payment_type, has_unc, unc_ref,
                po_code, import_id, customs_decl_no, customs_decl_date, customs_office, import_tax_amount,
                source_type, pdf_file_url, tax_status, notes, link_status, reconcile_status
            ) VALUES (
                $1, 'Thuế GTGT Khâu Nhập Khẩu', $2, $3, $4,
                true, 'TK', 'TKHQ', $5,
                $6, $7, $8, $9,
                $10, true, 'BANK', $11, $12,
                $13, $14, $15, $16, $17, $18,
                'CUSTOMS_DECL', $19, 'CO_HOA_DON', $20, 'LINKED_IMPORT', 'MATCHED'
            ) RETURNING *
        `, [
            declDate,
            String(b.description || `Tờ khai HQ #${customsDeclNo} · Lô NK ${imp.po_code} (${imp.supplier_name})`).trim(),
            String(b.vendor_name || `${imp.supplier_name || 'NCC Quốc Tế'} (${customsOffice})`).trim(),
            String(b.vendor_tax_code || 'HAIQUAN').trim(),
            customsDeclNo,
            preTax, vatRate, vatAmt, totAmt,
            b.deductible !== false,
            Boolean(b.has_unc),
            String(b.unc_ref || '').trim(),
            imp.po_code,
            imp.id,
            customsDeclNo,
            declDate,
            customsOffice,
            importTaxAmt,
            firstCustomsUrl,
            String(b.notes || `Giấy nộp tiền NSNN khâu nhập khẩu · ${imp.total_value} ${imp.currency} (Tỷ giá ${imp.exchange_rate})`).trim()
        ]);

        const created = ins.rows[0];
        const actor = req.user?.full_name || req.user?.username || 'KeToan';
        await pool.query(`
            INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, customs_decl_no, allocated_amount, linked_by)
            VALUES ($1, 'IMPORT', $2, $3, $4, $5, $6)
            ON CONFLICT (expense_id, target_type, target_id) DO NOTHING
        `, [created.id, imp.id, imp.po_code, customsDeclNo, totAmt, actor]);

        res.json({
            success: true,
            data: created,
            message: `✅ Đã ghi nhận Tờ khai Hải quan #${customsDeclNo} & liên kết lô nhập khẩu ${imp.po_code}!`
        });
    } catch (err) {
        console.error('[InputInvoices POST /from-import] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put('/:id', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const id = parseInt(req.params.id, 10);
        const curRes = await pool.query(`SELECT * FROM expenses WHERE id = $1`, [id]);
        if (!curRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn đầu vào!' });
        const cur = curRes.rows[0];
        const b = req.body || {};

        const nextPre = b.amount_before_tax !== undefined ? Math.round(parseFloat(b.amount_before_tax) || 0) : Math.round(parseFloat(cur.amount_before_tax) || 0);
        const nextRate = b.vat_rate !== undefined ? Math.round(parseFloat(b.vat_rate) || 0) : Math.round(parseFloat(cur.vat_rate) || 0);
        const nextVat = b.vat_amount !== undefined ? Math.round(parseFloat(b.vat_amount) || 0) : Math.round(parseFloat(cur.vat_amount) || 0);
        const nextTot = b.total_amount !== undefined ? Math.round(parseFloat(b.total_amount) || 0) : (nextPre + nextVat);
        const nextImpTax = b.import_tax_amount !== undefined ? Math.round(parseFloat(b.import_tax_amount) || 0) : Math.round(parseFloat(cur.import_tax_amount) || 0);

        await pool.query(`
            UPDATE expenses
            SET expense_date = COALESCE($1, expense_date),
                category = COALESCE($2, category),
                description = COALESCE($3, description),
                vendor_name = COALESCE($4, vendor_name),
                vendor_tax_code = COALESCE($5, vendor_tax_code),
                vendor_address = COALESCE($6, vendor_address),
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
                customs_decl_no = COALESCE($19, customs_decl_no),
                customs_decl_date = COALESCE($20, customs_decl_date),
                customs_office = COALESCE($21, customs_office),
                import_tax_amount = $22,
                notes = COALESCE($23, notes),
                is_service_invoice = COALESCE($24, is_service_invoice),
                internal_review_status = COALESCE($25, internal_review_status),
                signing_date = COALESCE($26, signing_date),
                lookup_code = COALESCE($27, lookup_code),
                lookup_url = COALESCE($28, lookup_url)
            WHERE id = $29
        `, [
            b.expense_date || null,
            b.category !== undefined ? b.category : null,
            b.description !== undefined ? b.description : null,
            b.vendor_name !== undefined ? b.vendor_name : null,
            b.vendor_tax_code !== undefined ? b.vendor_tax_code : null,
            b.vendor_address !== undefined ? b.vendor_address : null,
            b.invoice_form !== undefined ? String(b.invoice_form) : null,
            b.invoice_symbol !== undefined ? String(b.invoice_symbol).toUpperCase() : null,
            b.invoice_no !== undefined ? String(b.invoice_no) : null,
            nextPre, nextRate, nextVat, nextTot,
            b.deductible !== undefined ? Boolean(b.deductible) : null,
            b.is_import_vat !== undefined ? Boolean(b.is_import_vat) : null,
            b.payment_type !== undefined ? String(b.payment_type) : null,
            b.has_unc !== undefined ? Boolean(b.has_unc) : null,
            b.unc_ref !== undefined ? String(b.unc_ref) : null,
            b.customs_decl_no !== undefined ? String(b.customs_decl_no).trim().toUpperCase() : null,
            b.customs_decl_date || null,
            b.customs_office !== undefined ? String(b.customs_office) : null,
            nextImpTax,
            b.notes !== undefined ? String(b.notes) : null,
            b.is_service_invoice !== undefined ? Boolean(b.is_service_invoice) : null,
            b.internal_review_status !== undefined ? String(b.internal_review_status).toUpperCase() : null,
            b.signing_date !== undefined ? String(b.signing_date) : null,
            b.lookup_code !== undefined ? String(b.lookup_code) : null,
            b.lookup_url !== undefined ? String(b.lookup_url) : null,
            id
        ]);

        const finalRow = await recomputeExpenseLinkState(id, b.link_status || null);
        res.json({ success: true, data: finalRow, message: '✅ Đã cập nhật hóa đơn đầu vào!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.delete('/:id', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const id = parseInt(req.params.id, 10);
        const del = await pool.query(`DELETE FROM expenses WHERE id = $1 RETURNING id`, [id]);
        if (!del.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn cần xóa!' });
        res.json({ success: true, message: '🗑️ Đã xóa hóa đơn đầu vào!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 4. LIÊN KẾT HÓA ĐƠN ĐẦU VÀO <-> ĐƠN MUA HÀNG (PO) & TỜ KHAI NHẬP KHẨU
// =========================================================================
router.post('/:id/link', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const expenseId = parseInt(req.params.id, 10);
        const expRes = await pool.query(`SELECT * FROM expenses WHERE id = $1`, [expenseId]);
        if (!expRes.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn đầu vào!' });
        }
        const exp = expRes.rows[0];
        const b = req.body || {};
        const mode = String(b.mode || 'REPLACE').toUpperCase();
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        const prevPoIds = (await pool.query(
            `SELECT target_id FROM input_invoice_links WHERE expense_id = $1 AND target_type = 'PURCHASE'`, [expenseId]
        ).catch(() => ({ rows: [] }))).rows.map(r => Number(r.target_id));

        if (mode === 'OPERATING_EXPENSE') {
            await pool.query(`DELETE FROM input_invoice_links WHERE expense_id = $1`, [expenseId]);
            if (prevPoIds.length) await poInvoiceSync.syncPurchaseInvoiceDocs(pool, prevPoIds).catch(() => {});
            const updated = await recomputeExpenseLinkState(expenseId, 'OPERATING_EXPENSE');
            return res.json({ success: true, data: updated, message: '✅ Đã phân loại là Chi phí vận hành (không cần liên kết PO/NK).' });
        }

        if (mode === 'UNLINK') {
            await pool.query(`DELETE FROM input_invoice_links WHERE expense_id = $1`, [expenseId]);
            if (prevPoIds.length) await poInvoiceSync.syncPurchaseInvoiceDocs(pool, prevPoIds).catch(() => {});
            await pool.query(`UPDATE expenses SET link_status = 'UNLINKED', purchase_id = NULL, import_id = NULL, po_code = '', reconcile_status = 'PENDING' WHERE id = $1`, [expenseId]);
            const r = await pool.query(`SELECT * FROM expenses WHERE id = $1`, [expenseId]);
            return res.json({ success: true, data: r.rows[0], message: '✅ Đã gỡ toàn bộ liên kết của hóa đơn.' });
        }

        const links = Array.isArray(b.links) ? b.links : [];
        if (b.replace !== false) {
            await pool.query(`DELETE FROM input_invoice_links WHERE expense_id = $1`, [expenseId]);
        }

        let lastCustomsDecl = '';
        for (const item of links) {
            const targetType = String(item.target_type || '').toUpperCase();
            const targetId = parseInt(item.target_id, 10);
            if (!['PURCHASE', 'IMPORT'].includes(targetType) || !targetId) continue;

            let targetCode = String(item.target_code || '').trim();
            if (targetType === 'PURCHASE') {
                const pr = await pool.query(`SELECT po_code FROM purchases WHERE id = $1`, [targetId]).catch(() => ({ rows: [] }));
                if (!pr.rows.length) continue;
                targetCode = pr.rows[0].po_code;
            } else {
                const ir = await pool.query(`SELECT po_code FROM imports WHERE id = $1`, [targetId]).catch(() => ({ rows: [] }));
                if (!ir.rows.length) continue;
                targetCode = ir.rows[0].po_code;
            }

            const declNo = String(item.customs_decl_no || b.customs_decl_no || '').trim().toUpperCase();
            if (declNo) lastCustomsDecl = declNo;
            const allocAmt = item.allocated_amount !== undefined ? Math.round(parseFloat(item.allocated_amount) || 0) : Math.round(parseFloat(exp.total_amount) || 0);

            await pool.query(`
                INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, customs_decl_no, allocated_amount, notes, linked_by)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (expense_id, target_type, target_id)
                DO UPDATE SET customs_decl_no = EXCLUDED.customs_decl_no, allocated_amount = EXCLUDED.allocated_amount, notes = EXCLUDED.notes
            `, [expenseId, targetType, targetId, targetCode, declNo, allocAmt, String(item.notes || '').trim(), actor]);
        }

        if (b.customs_decl_no !== undefined || b.customs_decl_date !== undefined || b.customs_office !== undefined || b.is_import_vat !== undefined) {
            await pool.query(`
                UPDATE expenses
                SET customs_decl_no = COALESCE($1, customs_decl_no),
                    customs_decl_date = COALESCE($2, customs_decl_date),
                    customs_office = COALESCE($3, customs_office),
                    is_import_vat = COALESCE($4, is_import_vat)
                WHERE id = $5
            `, [
                (b.customs_decl_no !== undefined ? String(b.customs_decl_no).trim().toUpperCase() : (lastCustomsDecl || null)),
                b.customs_decl_date || null,
                b.customs_office !== undefined ? String(b.customs_office).trim() : null,
                b.is_import_vat !== undefined ? Boolean(b.is_import_vat) : null,
                expenseId
            ]);
        }

        const updated = await recomputeExpenseLinkState(expenseId);
        const affectedPoIds = [...new Set([
            ...prevPoIds,
            ...links.filter(l => String(l.target_type || '').toUpperCase() === 'PURCHASE').map(l => parseInt(l.target_id, 10)).filter(Boolean)
        ])];
        if (affectedPoIds.length) {
            await poInvoiceSync.syncPurchaseInvoiceDocs(pool, affectedPoIds).catch(() => {});
        }

        // AI phân tích ngược thông tin Nhà Cung Cấp từ hóa đơn vừa liên kết & đẩy về Quản Lý Nhà Cung Cấp
        let supplierSync = { synced: false };
        let productInfer = { updated_products: 0 };
        if (links.length > 0) {
            supplierSync = await supplierAiSync.syncSupplierFromLinkedExpense(pool, expenseId, actor);
            try {
                productInfer = await productAccountingInfer.applyInferredProductAccounting({ expenseIds: [expenseId] });
                if (productInfer.learned_pairs && productInfer.learned_pairs.length > 0) {
                    await addLearnedItemAliases(productInfer.learned_pairs, actor).catch(() => {});
                }
            } catch (infErr) {
                console.warn('[ProductInfer on link] warning:', infErr.message);
            }
        }
        const supNote = supplierSync.synced
            ? ` • AI đã cập nhật hồ sơ NCC ${supplierSync.supplier_name}${supplierSync.filled_fields?.length ? ` (+${supplierSync.filled_fields.join(', ')})` : ''}`
            : '';
        const prodNote = productInfer.updated_products > 0
            ? ` • Nội suy tên kế toán & nguồn nhập cho ${productInfer.updated_products} SP`
            : '';

        res.json({
            success: true,
            data: updated,
            supplier_sync: supplierSync,
            product_infer: productInfer,
            message: `✅ Đã cập nhật liên kết Đơn mua hàng / Tờ khai nhập khẩu${supNote}${prodNote}!`
        });
    } catch (err) {
        console.error('[InputInvoices POST /:id/link] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.delete('/:id/link/:linkId', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const expenseId = parseInt(req.params.id, 10);
        const linkId = parseInt(req.params.linkId, 10);
        const del = await pool.query(`DELETE FROM input_invoice_links WHERE id = $1 AND expense_id = $2 RETURNING target_type, target_id`, [linkId, expenseId]);
        if (del.rows[0] && del.rows[0].target_type === 'PURCHASE') {
            await poInvoiceSync.syncPurchaseInvoiceDocs(pool, [del.rows[0].target_id]).catch(() => {});
        }
        const updated = await recomputeExpenseLinkState(expenseId);
        res.json({ success: true, data: updated, message: '✅ Đã gỡ liên kết!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Helper dùng chung tính toán AI Gợi Ý Ghép PO/Nhập Khẩu (1-1 chuẩn ≥95%, 1-1 kiểm tra tay, và 1 HĐ ↔ N PO gộp cùng NCC)
async function computeInputInvoiceAiSuggestions() {
    await ensureInputInvoiceSchema();
    const myMst = cleanTaxCode(await getMyCompanyTaxCode());

    const [unlinkedRes, poRes, impRes, supRes, existingLinksRes, learnedAliases] = await Promise.all([
        pool.query(`
            SELECT * FROM expenses
            WHERE (COALESCE(has_invoice, false) = true OR COALESCE(is_import_vat, false) = true)
              AND COALESCE(link_status, 'UNLINKED') = 'UNLINKED'
              AND COALESCE(total_amount, 0) > 0
            ORDER BY expense_date DESC LIMIT 300
        `),
        pool.query(`
            SELECT p.*, COALESCE(s.tax_code, '') AS supplier_tax_code, COALESCE(s.name, '') AS supplier_master_name
            FROM purchases p
            LEFT JOIN suppliers s ON s.id = p.supplier_id
            ORDER BY p.id DESC LIMIT 450
        `).catch(() => ({ rows: [] })),
        pool.query(`SELECT * FROM imports ORDER BY id DESC LIMIT 200`).catch(() => ({ rows: [] })),
        pool.query(`SELECT id, name, tax_code FROM suppliers`).catch(() => ({ rows: [] })),
        pool.query(`
            SELECT target_type, target_id, COALESCE(SUM(allocated_amount), 0) AS linked_total, COUNT(*)::int AS link_cnt
            FROM input_invoice_links
            GROUP BY target_type, target_id
        `).catch(() => ({ rows: [] })),
        loadLearnedItemAliases()
    ]);

    const supplierMstByNormName = new Map();
    for (const s of supRes.rows) {
        const mst = cleanTaxCode(s.tax_code);
        const nm = normVnText(s.name);
        if (mst && nm) supplierMstByNormName.set(nm, mst);
    }

    const alreadyLinkedMap = new Map();
    for (const l of existingLinksRes.rows) {
        alreadyLinkedMap.set(`${l.target_type}:${l.target_id}`, {
            linkedTotal: parseFloat(l.linked_total) || 0,
            linkCnt: parseInt(l.link_cnt, 10) || 0
        });
    }

    const pos = poRes.rows.map(row => {
        const lite = normalizePurchaseLite(row);
        const mst = cleanTaxCode(row.supplier_tax_code)
            || supplierMstByNormName.get(normVnText(row.supplier_name))
            || supplierMstByNormName.get(normVnText(row.supplier_master_name))
            || '';
        return {
            ...lite,
            supplier_tax_code: mst,
            supplier_master_name: row.supplier_master_name || lite.supplier_name
        };
    });

    const imps = impRes.rows.map(row => {
        const lite = normalizeImportLite(row);
        const mst = supplierMstByNormName.get(normVnText(row.supplier_name)) || '';
        return { ...lite, supplier_tax_code: mst, supplier_master_name: lite.supplier_name };
    });

    const scoreSupplierIdentity = (expMst, expName, expBrandTokens, expBrandCore, cand) => {
        const candMst = cleanTaxCode(cand.supplier_tax_code);
        const candName = normVnText(cand.supplier_name);
        const candMasterName = normVnText(cand.supplier_master_name);
        const candBrandTokens = extractCompanyBrandTokens(cand.supplier_name || cand.supplier_master_name);
        const candBrandCore = candBrandTokens.join(' ');

        if (expMst && candMst) {
            if (expMst === candMst) {
                return { score: 50, reason: `Trùng MST NCC (${expMst})` };
            }
            return { score: 0, reason: '' };
        }
        if (expName && (candName || candMasterName)) {
            if ((candName && expName === candName) || (candMasterName && expName === candMasterName)) {
                return { score: 48, reason: 'Trùng chính xác tên NCC' };
            }
            if (expBrandCore.length >= 3 && candBrandCore.length >= 3 && expBrandCore === candBrandCore) {
                return { score: 48, reason: 'Trùng tên thương hiệu NCC' };
            }
            if (expBrandTokens.length > 0 && candBrandTokens.length > 0) {
                const setA = new Set(expBrandTokens);
                const setB = new Set(candBrandTokens);
                let inter = 0;
                for (const t of setA) if (setB.has(t)) inter++;
                const union = new Set([...setA, ...setB]).size;
                const jaccard = union > 0 ? inter / union : 0;
                if (inter >= 1 && jaccard >= 0.75) {
                    return { score: 38, reason: `Khớp thương hiệu NCC (${Math.round(jaccard * 100)}%)` };
                }
            }
        }
        return { score: 0, reason: '' };
    };

    const allCandidatePairs = [];
    const eligibleExpenses = [];

    for (const exp of unlinkedRes.rows) {
        const expMst = cleanTaxCode(exp.vendor_tax_code);
        if (isOwnCompanySeller(expMst, myMst)) continue;

        const expName = normVnText(exp.vendor_name);
        const expBrandTokens = extractCompanyBrandTokens(exp.vendor_name);
        const expBrandCore = expBrandTokens.join(' ');
        const expTot = Math.round(parseFloat(exp.total_amount) || 0);
        const expPre = Math.round(parseFloat(exp.amount_before_tax) || 0);
        const expDateMs = exp.expense_date ? new Date(exp.expense_date).getTime() : 0;
        if (!expTot && !expPre) continue;

        const expItems = parseJsonSafe(exp.items_snapshot, []);
        eligibleExpenses.push({ exp, expMst, expName, expBrandTokens, expBrandCore, expTot, expPre, expDateMs, expItems });

        const evaluateCandidate = (targetType, cand, candAmt, candDateStr) => {
            if (!candAmt || candAmt <= 0) return;
            const linkedInfo = alreadyLinkedMap.get(`${targetType}:${cand.id}`);
            if (linkedInfo && linkedInfo.linkCnt > 0 && linkedInfo.linkedTotal >= candAmt * 0.9) return;
            if (!expDateMs || !candDateStr) return;
            const dMs = new Date(candDateStr).getTime();
            if (isNaN(dMs)) return;
            const daysDiff = Math.abs(expDateMs - dMs) / 86400000;
            // Cho phép xét tối đa 120 ngày nếu trùng chính xác 100% giá trị + cùng NCC (nhưng >45 ngày không bao giờ đạt >=95% tự động ghép!)
            if (daysDiff > 120) return;

            const supMatch = scoreSupplierIdentity(expMst, expName, expBrandTokens, expBrandCore, cand);
            if (supMatch.score === 0) return;

            // Đối chiếu chi tiết từng dòng hàng hóa (tên hàng, hãng, model, công suất, SL) nếu HĐ có dữ liệu hàng hóa
            const itemCheck = targetType === 'PURCHASE'
                ? invoiceItemMatcher.compareInvoiceItemsWithPoItems(expItems, cand.items || [], learnedAliases)
                : { compared: false, item_status: 'NO_PO_ITEMS', item_verified: false, pairs: [], summary_label: '' };

            const diffTot = expTot > 0 ? Math.abs(candAmt - expTot) : Infinity;
            const diffPre = expPre > 0 ? Math.abs(candAmt - expPre) : Infinity;
            const diffCost = (cand.total_cost && cand.total_cost > 0 && expTot > 0) ? Math.abs(cand.total_cost - expTot) : Infinity;

            let bestDiff = Math.min(diffTot, diffCost);
            let matchedPreTaxExact = false;
            if (diffPre <= 1000 && diffPre < bestDiff) {
                bestDiff = diffPre;
                matchedPreTaxExact = true;
            }

            const ratio = bestDiff / candAmt;
            const isExactAmount = bestDiff <= 1000 || ratio <= 0.0005;

            // Quá 45 ngày: CHỈ gợi ý khi trùng 100% công ty (score>=48) VÀ (trùng chính xác giá trị HOẶC khớp 100% chi tiết hàng hóa!)
            if (daysDiff > AUTO_MATCH_MAX_DAYS && !((isExactAmount || itemCheck.item_status === 'MATCH') && supMatch.score >= 48)) return;

            let valueScore = 0;
            let valueReason = '';
            if (isExactAmount) {
                valueScore = 45;
                valueReason = matchedPreTaxExact
                    ? 'Khớp chính xác tiền trước thuế'
                    : (bestDiff === 0 ? 'Khớp chính xác 100% giá trị' : `Khớp sát giá trị (lệch ${bestDiff.toLocaleString('vi-VN')}đ)`);
            } else if (bestDiff <= 50000 || ratio <= 0.005) {
                valueScore = 35;
                valueReason = `Khớp sát giá trị (lệch ${(ratio * 100).toFixed(2)}%)`;
            } else if (ratio <= 0.02) {
                valueScore = 20;
                valueReason = `Lệch nhẹ giá trị (${(ratio * 100).toFixed(2)}%)`;
            } else if (itemCheck.item_status === 'MATCH' && ratio <= 0.06 && daysDiff <= AUTO_MATCH_MAX_DAYS) {
                // Nếu TÊN HÀNG + MODEL + SỐ LƯỢNG khớp chuẩn -> vẫn gợi ý kiểm tra tay ngay cả khi nhân viên gõ lệch giá 2–6%!
                valueScore = 16;
                valueReason = `Lệch giá ${(ratio * 100).toFixed(1)}% nhưng khớp tên hàng`;
            } else {
                return;
            }

            let dateScore = 0;
            let dateReason = `Cách ${Math.round(daysDiff)} ngày`;
            if (daysDiff <= 3) {
                dateScore = 10;
                dateReason = daysDiff < 1 ? 'Cùng ngày lập' : `Cách ${Math.round(daysDiff)} ngày`;
            } else if (daysDiff <= 10) {
                dateScore = 7;
            } else if (daysDiff <= 21) {
                dateScore = 4;
            } else if (daysDiff <= AUTO_MATCH_MAX_DAYS) {
                dateScore = 2;
            } else {
                // 46–120 ngày: hạ trần điểm về 88% (chỉ gợi ý duyệt tay, không tự động ghép)
                dateScore = -7;
                dateReason = `Cách ${Math.round(daysDiff)} ngày (>45N · cần xem tay)`;
            }

            // Chấm điểm & chốt chặn bảo vệ theo TÊN HÀNG HÓA (tránh tuyệt đối ghép nhầm trùng tiền nhưng khác hàng!)
            let itemScoreDelta = 0;
            const reasons = [supMatch.reason, valueReason, dateReason];
            if (itemCheck.compared) {
                if (itemCheck.item_status === 'MATCH') {
                    itemScoreDelta = 15;
                    reasons.unshift(`✅ ${itemCheck.summary_label}`);
                } else if (itemCheck.item_status === 'PARTIAL') {
                    itemScoreDelta = 4;
                    reasons.push(`ℹ️ ${itemCheck.summary_label}`);
                } else if (itemCheck.item_status === 'MISMATCH') {
                    // CẢNH BÁO ĐỎ: cùng NCC & cùng số tiền nhưng KHÁC HẲN TÊN HÀNG -> loại khỏi tự động ghép!
                    itemScoreDelta = -40;
                    reasons.unshift(`⚠️ KHÁC TÊN HÀNG SO VỚI PO (${itemCheck.summary_label})`);
                }
            }

            let totalScore = Math.max(0, Math.min(100, supMatch.score + valueScore + dateScore + itemScoreDelta));
            if (daysDiff > AUTO_MATCH_MAX_DAYS) totalScore = Math.min(89, totalScore);
            if (itemCheck.item_status === 'MISMATCH') totalScore = Math.min(55, totalScore);
            if (totalScore < AUTO_MATCH_SUGGEST_MIN_SCORE) return;

            allCandidatePairs.push({
                match_kind: 'SINGLE',
                expense_id: exp.id,
                expense_date: exp.expense_date,
                invoice_no: exp.invoice_no,
                invoice_symbol: exp.invoice_symbol,
                vendor_name: exp.vendor_name,
                vendor_tax_code: exp.vendor_tax_code || '',
                total_amount: expTot,
                target_type: targetType,
                target_id: cand.id,
                target_code: cand.po_code,
                target_date: String(candDateStr).slice(0, 10),
                supplier_name: cand.supplier_name,
                target_amount: candAmt,
                targets: [{
                    target_type: targetType,
                    target_id: cand.id,
                    target_code: cand.po_code,
                    target_amount: candAmt,
                    target_date: String(candDateStr).slice(0, 10)
                }],
                amount_diff: Math.round(bestDiff),
                exact_amount: isExactAmount,
                days_diff: Math.round(daysDiff),
                score: totalScore,
                item_verified: Boolean(itemCheck.item_verified),
                item_check: itemCheck,
                auto_eligible: totalScore >= AUTO_MATCH_MIN_SCORE && itemCheck.item_status !== 'MISMATCH',
                reasons
            });
        };

        if (!exp.is_import_vat) {
            for (const po of pos) evaluateCandidate('PURCHASE', po, po.total_amount, po.receive_date || po.created_at);
        }
        for (const imp of imps) evaluateCandidate('IMPORT', imp, imp.vnd_value, imp.eta_date || imp.created_at);
    }

    // PASS 1: Gán cặp 1-1 tối ưu theo điểm giảm dần
    allCandidatePairs.sort((a, b) =>
        (b.score - a.score) ||
        (a.amount_diff - b.amount_diff) ||
        (a.days_diff - b.days_diff)
    );

    const usedExpenses = new Set();
    const usedTargets = new Set();
    const suggestions = [];

    for (const pair of allCandidatePairs) {
        const tKey = `${pair.target_type}:${pair.target_id}`;
        if (usedExpenses.has(pair.expense_id) || usedTargets.has(tKey)) continue;
        usedExpenses.add(pair.expense_id);
        usedTargets.add(tKey);
        suggestions.push(pair);
    }

    // PASS 2: Tìm ghép gộp 1 HĐ ↔ 2 hoặc 3 PO cùng NCC có tổng tiền KHỚP CHÍNH XÁC (≤ 1.000đ hoặc ≤ 0.05%) trong 45 ngày
    for (const item of eligibleExpenses) {
        const { exp, expMst, expName, expBrandTokens, expBrandCore, expTot, expDateMs, expItems } = item;
        if (usedExpenses.has(exp.id) || exp.is_import_vat || expTot <= 0 || !expDateMs) continue;

        const sameSupPos = pos.filter(po => {
            if (!po.total_amount || po.total_amount <= 0 || po.total_amount >= expTot) return false;
            const tKey = `PURCHASE:${po.id}`;
            if (usedTargets.has(tKey)) return false;
            const linkedInfo = alreadyLinkedMap.get(tKey);
            if (linkedInfo && linkedInfo.linkCnt > 0 && linkedInfo.linkedTotal >= po.total_amount * 0.9) return false;
            const poDateMs = new Date(po.receive_date || po.created_at || 0).getTime();
            if (isNaN(poDateMs) || Math.abs(expDateMs - poDateMs) / 86400000 > AUTO_MATCH_MAX_DAYS) return false;
            const supMatch = scoreSupplierIdentity(expMst, expName, expBrandTokens, expBrandCore, po);
            return supMatch.score >= 48;
        }).slice(0, 18);

        if (sameSupPos.length < 2) continue;

        let foundCombo = null;
        const tol = Math.max(1000, Math.round(expTot * 0.0005));

        // Thử cặp 2 PO
        for (let i = 0; i < sameSupPos.length && !foundCombo; i++) {
            for (let j = i + 1; j < sameSupPos.length; j++) {
                const sum = sameSupPos[i].total_amount + sameSupPos[j].total_amount;
                const diff = Math.abs(sum - expTot);
                if (diff <= tol) {
                    foundCombo = { pos: [sameSupPos[i], sameSupPos[j]], sum, diff };
                    break;
                }
            }
        }
        // Thử bộ 3 PO nếu chưa thấy cặp 2 PO
        if (!foundCombo && sameSupPos.length >= 3) {
            const lim = Math.min(sameSupPos.length, 14);
            for (let i = 0; i < lim && !foundCombo; i++) {
                for (let j = i + 1; j < lim && !foundCombo; j++) {
                    for (let k = j + 1; k < lim; k++) {
                        const sum = sameSupPos[i].total_amount + sameSupPos[j].total_amount + sameSupPos[k].total_amount;
                        const diff = Math.abs(sum - expTot);
                        if (diff <= tol) {
                            foundCombo = { pos: [sameSupPos[i], sameSupPos[j], sameSupPos[k]], sum, diff };
                            break;
                        }
                    }
                }
            }
        }

        if (foundCombo) {
            const combinedPoItems = foundCombo.pos.flatMap(p => p.items || []);
            const comboItemCheck = invoiceItemMatcher.compareInvoiceItemsWithPoItems(expItems || [], combinedPoItems, learnedAliases);
            if (comboItemCheck.item_status === 'MISMATCH') continue;

            usedExpenses.add(exp.id);
            foundCombo.pos.forEach(p => usedTargets.add(`PURCHASE:${p.id}`));
            const maxDays = Math.max(...foundCombo.pos.map(p => Math.round(Math.abs(expDateMs - new Date(p.receive_date || p.created_at).getTime()) / 86400000)));
            const comboReasons = [
                `Gộp ${foundCombo.pos.length} PO cùng NCC`,
                foundCombo.diff === 0 ? 'Tổng tiền khớp 100%' : `Tổng tiền lệch ${foundCombo.diff.toLocaleString('vi-VN')}đ`,
                `Trong ${maxDays} ngày`
            ];
            if (comboItemCheck.item_status === 'MATCH') comboReasons.unshift(`✅ ${comboItemCheck.summary_label}`);
            suggestions.push({
                match_kind: 'MULTI_PO',
                expense_id: exp.id,
                expense_date: exp.expense_date,
                invoice_no: exp.invoice_no,
                invoice_symbol: exp.invoice_symbol,
                vendor_name: exp.vendor_name,
                vendor_tax_code: exp.vendor_tax_code || '',
                total_amount: expTot,
                target_type: 'PURCHASE',
                target_id: foundCombo.pos[0].id,
                target_code: foundCombo.pos.map(p => p.po_code).join(' + '),
                target_date: String(foundCombo.pos[0].receive_date || foundCombo.pos[0].created_at || '').slice(0, 10),
                supplier_name: foundCombo.pos[0].supplier_name,
                target_amount: foundCombo.sum,
                targets: foundCombo.pos.map(p => ({
                    target_type: 'PURCHASE',
                    target_id: p.id,
                    target_code: p.po_code,
                    target_amount: p.total_amount,
                    target_date: String(p.receive_date || p.created_at || '').slice(0, 10)
                })),
                amount_diff: foundCombo.diff,
                exact_amount: true,
                days_diff: maxDays,
                score: comboItemCheck.item_status === 'MATCH' ? 94 : 92,
                item_verified: Boolean(comboItemCheck.item_verified),
                item_check: comboItemCheck,
                auto_eligible: false,
                reasons: comboReasons
            });
        }
    }

    suggestions.sort((a, b) => (b.score - a.score) || ((b.item_verified ? 1 : 0) - (a.item_verified ? 1 : 0)) || (a.amount_diff - b.amount_diff));
    const autoEligibleCount = suggestions.filter(s => s.auto_eligible).length;
    const multiPoCount = suggestions.filter(s => s.match_kind === 'MULTI_PO').length;
    const exactAmtCount = suggestions.filter(s => s.exact_amount).length;
    const itemVerifiedCount = suggestions.filter(s => s.item_verified).length;

    return {
        min_auto_score: AUTO_MATCH_MIN_SCORE,
        auto_eligible_count: autoEligibleCount,
        multi_po_count: multiPoCount,
        exact_amount_count: exactAmtCount,
        item_verified_count: itemVerifiedCount,
        suggestions
    };
}

// Endpoint nhẹ dùng cho Tab lọc "✨ AI Gợi Ý Ghép PO" trên bảng Hóa Đơn Đầu Vào
router.get('/ai-suggestions', async (req, res) => {
    try {
        const result = await computeInputInvoiceAiSuggestions();
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 4A. QUÉT GỢI Ý GÁN LẠI & LỌC LẠI CHO CÁC HÓA ĐƠN ĐÃ GẮN PO NHƯNG SAI TÊN HÀNG
// =========================================================================
router.get('/mismatch-resuggest', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const [linkedExpRes, linksRes, poRes, supRes, learnedAliases] = await Promise.all([
            pool.query(`
                SELECT * FROM expenses
                WHERE COALESCE(link_status, '') = 'LINKED_PO'
                  AND jsonb_array_length(COALESCE(items_snapshot, '[]'::jsonb)) > 0
                ORDER BY expense_date DESC, id DESC
            `),
            pool.query(`SELECT * FROM input_invoice_links WHERE target_type = 'PURCHASE'`).catch(() => ({ rows: [] })),
            pool.query(`
                SELECT p.*, COALESCE(s.tax_code, '') AS supplier_tax_code, COALESCE(s.name, '') AS supplier_master_name
                FROM purchases p
                LEFT JOIN suppliers s ON s.id = p.supplier_id
                ORDER BY p.id DESC LIMIT 600
            `).catch(() => ({ rows: [] })),
            pool.query(`SELECT id, name, tax_code FROM suppliers`).catch(() => ({ rows: [] })),
            loadLearnedItemAliases()
        ]);

        const supMstByNorm = new Map();
        for (const s of supRes.rows) {
            const mst = cleanTaxCode(s.tax_code);
            const nm = normVnText(s.name);
            if (mst && nm) supMstByNorm.set(nm, mst);
        }

        const poMap = new Map();
        const allPos = poRes.rows.map(row => {
            const lite = normalizePurchaseLite(row);
            const mst = cleanTaxCode(row.supplier_tax_code)
                || supMstByNorm.get(normVnText(row.supplier_name))
                || supMstByNorm.get(normVnText(row.supplier_master_name))
                || '';
            const enriched = { ...lite, supplier_tax_code: mst, supplier_master_name: row.supplier_master_name || lite.supplier_name };
            poMap.set(enriched.id, enriched);
            return enriched;
        });

        const linksByExp = new Map();
        const linkedPoToExp = new Map();
        for (const l of linksRes.rows) {
            const eid = Number(l.expense_id);
            const tid = Number(l.target_id);
            if (!linksByExp.has(eid)) linksByExp.set(eid, []);
            linksByExp.get(eid).push(tid);
            if (!linkedPoToExp.has(tid)) linkedPoToExp.set(tid, []);
            linkedPoToExp.get(tid).push(eid);
        }

        const expNoById = new Map(linkedExpRes.rows.map(e => [Number(e.id), `${e.invoice_symbol || ''} #${e.invoice_no || e.id}`.trim()]));

        const results = [];
        for (const exp of linkedExpRes.rows) {
            const curPoIds = linksByExp.get(Number(exp.id)) || [];
            if (!curPoIds.length) continue;
            const curPoItems = curPoIds.flatMap(pid => poMap.get(pid)?.items || []);
            const invItems = parseJsonSafe(exp.items_snapshot, []);
            const curAudit = invoiceItemMatcher.compareInvoiceItemsWithPoItems(invItems, curPoItems, learnedAliases);
            if (!curAudit.compared || curAudit.item_status !== 'MISMATCH') continue;

            const expMst = cleanTaxCode(exp.vendor_tax_code);
            const expBrand = extractCompanyBrandTokens(exp.vendor_name).join(' ');
            const expTot = Math.round(parseFloat(exp.total_amount) || 0);
            const expDateMs = exp.expense_date ? new Date(exp.expense_date).getTime() : 0;

            // Quét TẤT CẢ PO cùng nhà cung cấp để tìm PO khớp ĐÚNG TÊN HÀNG HÓA hơn!
            const candidates = [];
            for (const po of allPos) {
                if (curPoIds.includes(po.id)) continue;
                const poMst = cleanTaxCode(po.supplier_tax_code);
                const poBrand = extractCompanyBrandTokens(po.supplier_name || po.supplier_master_name).join(' ');
                const sameSup = (expMst && poMst && expMst === poMst) ||
                    (expBrand.length >= 3 && poBrand.length >= 3 && (expBrand === poBrand || expBrand.includes(poBrand) || poBrand.includes(expBrand)));
                if (!sameSup) continue;

                const ic = invoiceItemMatcher.compareInvoiceItemsWithPoItems(invItems, po.items || [], learnedAliases);
                if (!ic.compared || ic.item_status === 'MISMATCH') continue;

                const poAmt = po.total_amount || 0;
                const amtDiff = Math.abs(poAmt - expTot);
                const amtRatio = poAmt > 0 ? amtDiff / poAmt : 1;
                const poMs = new Date(po.receive_date || po.created_at || 0).getTime();
                const daysDiff = (expDateMs && !isNaN(poMs)) ? Math.round(Math.abs(expDateMs - poMs) / 86400000) : 999;
                if (daysDiff > 90 && amtRatio > 0.08) continue;

                const linkedExps = linkedPoToExp.get(po.id) || [];
                const isAlreadyLinked = linkedExps.length > 0;

                let rankScore = ic.avg_pair_score;
                if (ic.item_status === 'MATCH') rankScore += 20;
                if (amtDiff <= 1000 || amtRatio <= 0.005) rankScore += 25;
                else if (amtRatio <= 0.03) rankScore += 15;
                else if (amtRatio <= 0.08) rankScore += 5;
                if (daysDiff <= 7) rankScore += 10;
                else if (daysDiff <= 30) rankScore += 5;
                if (!isAlreadyLinked) rankScore += 12; // Ưu tiên PO chưa gắn hóa đơn

                candidates.push({
                    target_id: po.id,
                    target_code: po.po_code,
                    target_date: String(po.receive_date || po.created_at || '').slice(0, 10),
                    target_amount: poAmt,
                    amount_diff: amtDiff,
                    days_diff: daysDiff,
                    is_already_linked: isAlreadyLinked,
                    linked_invoice_label: isAlreadyLinked ? linkedExps.map(id => expNoById.get(id) || `HĐ #${id}`).join(', ') : '',
                    item_check: ic,
                    rank_score: Math.min(100, Math.round(rankScore))
                });
            }

            candidates.sort((a, b) => (b.rank_score - a.rank_score) || (a.amount_diff - b.amount_diff) || (a.days_diff - b.days_diff));

            results.push({
                expense_id: Number(exp.id),
                invoice_symbol: exp.invoice_symbol || '',
                invoice_no: exp.invoice_no || '',
                vendor_name: exp.vendor_name || '',
                total_amount: expTot,
                current_po_codes: curPoIds.map(pid => poMap.get(pid)?.po_code || `PO-${pid}`),
                current_audit: curAudit,
                better_po: candidates[0] || null,
                candidates: candidates.slice(0, 4)
            });
        }

        res.json({
            success: true,
            count: results.length,
            with_better_po_count: results.filter(r => r.better_po).length,
            items: results
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Thao tác xử lý nhanh hóa đơn sai tên hàng: Gỡ hàng loạt để lọc lại AI | Đổi thẳng sang PO đúng hơn | Dạy AI nhớ cặp tên hàng
router.post('/relink-mismatched', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const b = req.body || {};
        const action = String(b.action || '').toUpperCase();
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        if (action === 'SWAP_PO') {
            const expId = parseInt(b.expense_id, 10);
            const newPoId = parseInt(b.new_purchase_id, 10);
            if (!expId || !newPoId) {
                return res.status(400).json({ success: false, error: 'Thiếu mã hóa đơn hoặc mã PO đích cần gán lại!' });
            }
            const [eRes, pRes] = await Promise.all([
                pool.query(`SELECT id, total_amount FROM expenses WHERE id = $1`, [expId]),
                pool.query(`SELECT id, po_code, total_amount FROM purchases WHERE id = $1`, [newPoId])
            ]);
            if (!eRes.rows.length || !pRes.rows.length) {
                return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn hoặc PO đích!' });
            }
            const oldLinksRes = await pool.query(`SELECT target_id FROM input_invoice_links WHERE expense_id = $1 AND target_type = 'PURCHASE'`, [expId]).catch(() => ({ rows: [] }));
            const syncPoIds = [...new Set([...oldLinksRes.rows.map(r => Number(r.target_id)), newPoId])];
            await pool.query(`DELETE FROM input_invoice_links WHERE expense_id = $1`, [expId]);
            await pool.query(`
                INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, notes, linked_by)
                VALUES ($1, 'PURCHASE', $2, $3, $4, $5, $6)
            `, [expId, newPoId, pRes.rows[0].po_code || '', Math.round(parseFloat(eRes.rows[0].total_amount) || 0), 'Gán lại PO đúng tên hàng theo gợi ý AI', actor]);
            const updated = await recomputeExpenseLinkState(expId);
            await poInvoiceSync.syncPurchaseInvoiceDocs(pool, syncPoIds).catch(() => {});
            const supSync = await supplierAiSync.syncSupplierFromLinkedExpense(pool, expId, actor);
            return res.json({
                success: true,
                data: updated,
                supplier_sync: supSync,
                message: `✅ Đã chuyển liên kết sang ${pRes.rows[0].po_code} (đúng tên hàng hóa)!`
            });
        }

        if (action === 'TEACH_ALIAS') {
            const expId = parseInt(b.expense_id, 10);
            if (!expId) return res.status(400).json({ success: false, error: 'Thiếu mã hóa đơn!' });
            const [eRes, lRes] = await Promise.all([
                pool.query(`SELECT * FROM expenses WHERE id = $1`, [expId]),
                pool.query(`SELECT target_id FROM input_invoice_links WHERE expense_id = $1 AND target_type = 'PURCHASE'`, [expId])
            ]);
            if (!eRes.rows.length || !lRes.rows.length) {
                return res.status(404).json({ success: false, error: 'Hóa đơn chưa gắn PO để học quy đổi tên hàng!' });
            }
            const poIds = lRes.rows.map(r => Number(r.target_id));
            const pRes = await pool.query(`SELECT items FROM purchases WHERE id = ANY($1::int[])`, [poIds]);
            const poItems = pRes.rows.flatMap(r => parseJsonSafe(r.items, []));
            const invItems = parseJsonSafe(eRes.rows[0].items_snapshot, []);
            const learned = await loadLearnedItemAliases();
            const audit = invoiceItemMatcher.compareInvoiceItemsWithPoItems(invItems, poItems, learned);
            const pairsToTeach = (audit.pairs || [])
                .filter(p => p.inv_name && p.po_name && p.status !== 'MATCH')
                .map(p => ({ inv_name: p.inv_name, po_name: p.po_name, vendor_tax_code: eRes.rows[0].vendor_tax_code }));
            if (!pairsToTeach.length) {
                return res.json({ success: true, added: 0, message: 'ℹ️ Các mặt hàng trên hóa đơn này đã khớp sẵn với PO!' });
            }
            const saved = await addLearnedItemAliases(pairsToTeach, actor);
            return res.json({
                success: true,
                added: saved.added,
                total_aliases: saved.total,
                message: `✅ Đã xác nhận đúng hàng & dạy AI ghi nhớ ${saved.added} cặp quy đổi tên hàng hóa (áp dụng vĩnh viễn cho mọi hóa đơn sau)!`
            });
        }

        if (action === 'UNLINK_ALL') {
            let targetExpIds = Array.isArray(b.expense_ids)
                ? b.expense_ids.map(x => parseInt(x, 10)).filter(Boolean)
                : [];

            // Nếu không truyền danh sách cụ thể -> tự tìm toàn bộ HĐ đang MISMATCH tên hàng
            if (!targetExpIds.length) {
                const [linkedExpRes, linksRes, poRes, learned] = await Promise.all([
                    pool.query(`SELECT id, items_snapshot FROM expenses WHERE COALESCE(link_status, '') = 'LINKED_PO' AND jsonb_array_length(COALESCE(items_snapshot, '[]'::jsonb)) > 0`),
                    pool.query(`SELECT expense_id, target_id FROM input_invoice_links WHERE target_type = 'PURCHASE'`),
                    pool.query(`SELECT id, items FROM purchases`),
                    loadLearnedItemAliases()
                ]);
                const poItemsMap = new Map(poRes.rows.map(p => [Number(p.id), parseJsonSafe(p.items, [])]));
                const byExp = new Map();
                for (const l of linksRes.rows) {
                    const eid = Number(l.expense_id);
                    if (!byExp.has(eid)) byExp.set(eid, []);
                    byExp.get(eid).push(Number(l.target_id));
                }
                for (const exp of linkedExpRes.rows) {
                    const pids = byExp.get(Number(exp.id)) || [];
                    if (!pids.length) continue;
                    const poItems = pids.flatMap(pid => poItemsMap.get(pid) || []);
                    const cmp = invoiceItemMatcher.compareInvoiceItemsWithPoItems(parseJsonSafe(exp.items_snapshot, []), poItems, learned);
                    if (cmp.compared && cmp.item_status === 'MISMATCH') {
                        targetExpIds.push(Number(exp.id));
                    }
                }
            }

            const affectedPoIds = new Set();
            if (targetExpIds.length > 0) {
                const prevL = await pool.query(`SELECT target_id FROM input_invoice_links WHERE expense_id = ANY($1::int[]) AND target_type = 'PURCHASE'`, [targetExpIds]).catch(() => ({ rows: [] }));
                prevL.rows.forEach(r => affectedPoIds.add(Number(r.target_id)));
            }
            for (const eid of targetExpIds) {
                await pool.query(`DELETE FROM input_invoice_links WHERE expense_id = $1`, [eid]);
                await pool.query(`UPDATE expenses SET link_status = 'UNLINKED', purchase_id = NULL, po_code = '', reconcile_status = 'PENDING' WHERE id = $1`, [eid]);
            }
            if (affectedPoIds.size > 0) {
                await poInvoiceSync.syncPurchaseInvoiceDocs(pool, Array.from(affectedPoIds)).catch(() => {});
            }

            const freshAi = await computeInputInvoiceAiSuggestions();
            return res.json({
                success: true,
                unlinked_count: targetExpIds.length,
                ai_suggestions_count: freshAi.suggestions.length,
                item_verified_count: freshAi.item_verified_count,
                message: targetExpIds.length > 0
                    ? `🔓 Đã gỡ ${targetExpIds.length} hóa đơn sai tên hàng về trạng thái Chưa liên kết & quét lại AI (${freshAi.suggestions.length} gợi ý mới, ${freshAi.item_verified_count} khớp tên hàng)!`
                    : 'ℹ️ Không còn hóa đơn nào sai tên hàng để gỡ.'
            });
        }

        return res.status(400).json({ success: false, error: 'Thao tác không hợp lệ (hỗ trợ UNLINK_ALL, SWAP_PO, TEACH_ALIAS).' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 4B. TỰ ĐỘNG TẠO PO TỪ HÓA ĐƠN CŨ (TRƯỚC KHI CÓ PHẦN MỀM) & LƯU TRỮ HÓA ĐƠN
// =========================================================================
router.get('/pre-erp-candidates', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const cutoffDate = req.query.cutoff_date ? String(req.query.cutoff_date).trim() : null;
        const includeAll = req.query.include_all === '1' || req.query.include_all === 'true';
        const data = await historicalPo.getPreErpCandidates(pool, { cutoffDate, includeAllUnlinked: includeAll });
        res.json({ success: true, ...data });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/create-po-from-invoices', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const b = req.body || {};
        const expenseIds = Array.isArray(b.expense_ids) ? b.expense_ids : (b.expense_id ? [b.expense_id] : []);
        const markOpexIds = Array.isArray(b.mark_opex_ids) ? b.mark_opex_ids : [];
        const mode = String(b.mode || 'HISTORICAL').toUpperCase() === 'ACTIVE_DRAFT' ? 'ACTIVE_DRAFT' : 'HISTORICAL';
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        if (!expenseIds.length && !markOpexIds.length) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn ít nhất 1 hóa đơn để tạo PO hoặc phân loại chi phí!' });
        }

        const result = await historicalPo.createPosFromInvoices(pool, {
            expenseIds,
            markOpexIds,
            mode,
            actor,
            forceInferred: Boolean(b.force_inferred),
            recomputeLinkFn: recomputeExpenseLinkState
        });

        const msgParts = [];
        if (result.created_count > 0) msgParts.push(`tạo mới & liên kết ${result.created_count} Đơn Nội Suy`);
        if (result.marked_opex_count > 0) msgParts.push(`phân loại ${result.marked_opex_count} HĐ Chi phí vận hành`);
        if (result.created_suppliers_count > 0) msgParts.push(`tự thêm ${result.created_suppliers_count} NCC mới`);
        if (result.synced_suppliers_count > 0) msgParts.push(`AI cập nhật hồ sơ ${result.synced_suppliers_count} NCC`);

        let finalMsg = 'ℹ️ Các hóa đơn đã được liên kết PO trước đó.';
        if (msgParts.length > 0 && result.needs_confirm_count > 0) {
            finalMsg = `✅ Đã ${msgParts.join(' • ')} — ⚠️ tạm dừng ${result.needs_confirm_count} HĐ cần xác nhận vì NCC vẫn còn PO thật nợ chứng từ!`;
        } else if (msgParts.length > 0) {
            finalMsg = `✅ Đã ${msgParts.join(' • ')}!`;
        } else if (result.needs_confirm_count > 0) {
            finalMsg = `⚠️ Đã tạm dừng ${result.needs_confirm_count} HĐ vì NCC vẫn còn PO thật nợ chứng từ — vui lòng kiểm tra tab "PO Nợ Chứng Từ" hoặc xác nhận nếu vẫn muốn tạo Đơn Nội Suy!`;
        }

        res.json({
            success: true,
            ...result,
            message: finalMsg
        });
    } catch (err) {
        console.error('[InputInvoices POST /create-po-from-invoices] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Tải trọn bộ ZIP lưu trữ kế toán (Excel 2 sheet tổng hợp + chi tiết hàng hóa + XML gốc + PDF gốc + Bản thể hiện HTML)
router.get('/export-archive', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const { period } = req.query;
        const { where, params } = buildInputInvoiceQueryWhere(req.query);

        const [expRes, companyInfo] = await Promise.all([
            pool.query(`SELECT * FROM expenses WHERE ${where.join(' AND ')} ORDER BY expense_date DESC, id DESC LIMIT 400`, params),
            getCompanyProfileSettings()
        ]);

        const zip = new AdmZip();
        const summaryRows = [];
        const detailRows = [];
        let xmlCount = 0;
        let pdfCount = 0;

        for (let i = 0; i < expRes.rows.length; i++) {
            const inv = expRes.rows[i];
            const items = parseJsonSafe(inv.items_snapshot, []);
            const ymd = String(inv.expense_date || '').slice(0, 10) || 'no-date';
            const mstClean = String(inv.vendor_tax_code || 'NOMST').replace(/[^0-9A-Za-z]/g, '');
            const symClean = String(inv.invoice_symbol || 'HD').replace(/[^0-9A-Za-z]/g, '');
            const noClean = String(inv.invoice_no || inv.id).replace(/[^0-9A-Za-z]/g, '');
            const fileStem = `${ymd}_${mstClean}_${symClean}_${noClean}`;

            summaryRows.push({
                'STT': i + 1,
                'Ngày HĐ': fmtDateVn(inv.expense_date),
                'Ký hiệu': inv.invoice_symbol || '',
                'Số HĐ': inv.invoice_no || '',
                'MST NCC': inv.vendor_tax_code || '',
                'Nhà Cung Cấp': inv.vendor_name || '',
                'Liên kết PO': inv.po_code || '',
                'Trạng thái': inv.link_status || 'UNLINKED',
                'Trước thuế': Math.round(parseFloat(inv.amount_before_tax) || 0),
                'Thuế suất (%)': Math.round(parseFloat(inv.vat_rate) || 0),
                'Tiền VAT': Math.round(parseFloat(inv.vat_amount) || 0),
                'Tổng thanh toán': Math.round(parseFloat(inv.total_amount) || 0),
                'Số dòng hàng': Array.isArray(items) ? items.length : 0,
                'Có XML': inv.xml_file_url ? 'Có' : 'Thiếu',
                'Có PDF': inv.pdf_file_url ? 'Có' : 'Thiếu',
                'Nguồn': inv.source_type || 'MANUAL',
                'Diễn giải': inv.description || ''
            });

            if (Array.isArray(items) && items.length > 0) {
                items.forEach((it, idx) => {
                    detailRows.push({
                        'Ngày HĐ': fmtDateVn(inv.expense_date),
                        'Ký hiệu': inv.invoice_symbol || '',
                        'Số HĐ': inv.invoice_no || '',
                        'MST NCC': inv.vendor_tax_code || '',
                        'Nhà Cung Cấp': inv.vendor_name || '',
                        'Mã PO': inv.po_code || '',
                        'STT Dòng': idx + 1,
                        'Tên Hàng Hóa / Dịch Vụ': it.product_name || '',
                        'ĐVT': it.unit || '',
                        'Số Lượng': Number(it.quantity) || 0,
                        'Đơn Giá': Math.round(Number(it.unit_price) || 0),
                        'Thuế Suất': it.vat_rate || `${inv.vat_rate || 0}%`,
                        'Thành Tiền Trước Thuế': Math.round(Number(it.amount) || 0)
                    });
                });
            }

            if (inv.xml_file_url) {
                const xmlBuf = await readStoredFileBuffer(inv.xml_file_url);
                if (xmlBuf) {
                    zip.addFile(`XML/${fileStem}.xml`, xmlBuf);
                    xmlCount++;
                }
            }
            if (inv.pdf_file_url) {
                const pdfBuf = await readStoredFileBuffer(inv.pdf_file_url);
                if (pdfBuf) {
                    const ext = path.extname(String(inv.pdf_file_url).split('?')[0]).toLowerCase() || '.pdf';
                    zip.addFile(`PDF/${fileStem}${ext}`, pdfBuf);
                    pdfCount++;
                }
            }
            const htmlDoc = renderInvoiceArchiveHtml(inv, companyInfo);
            zip.addFile(`Ban_The_Hien_HTML/${fileStem}.html`, Buffer.from(htmlDoc, 'utf8'));
        }

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows.length ? summaryRows : [{ 'Thông báo': 'Chưa có hóa đơn trong bộ lọc này' }]), 'Bang_Ke_01_2_GTGT');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detailRows.length ? detailRows : [{ 'Thông báo': 'Chưa có chi tiết hàng hóa (hãy quét Zoho Mail hoặc nạp XML)' }]), 'Chi_Tiet_Hang_Hoa');
        const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        zip.addFile('Bang_Ke_Hoa_Don_Dau_Vao.xlsx', xlsxBuf);

        const readme = [
            `BO HO SO LUU TRU HOA DON DAU VAO — ${companyInfo.name} (MST: ${companyInfo.tax_code})`,
            `Thoi gian xuat: ${new Date().toLocaleString('vi-VN')}`,
            `Ky loc: ${period || 'ALL'}`,
            `Tong so hoa don: ${expRes.rows.length}`,
            `Tong so tep XML goc: ${xmlCount}`,
            `Tong so tep PDF goc: ${pdfCount}`,
            `Tong so dong hang hoa chi tiet: ${detailRows.length}`,
            `Cau truc thu muc:`,
            `  - Bang_Ke_Hoa_Don_Dau_Vao.xlsx (Sheet 1: Bang ke 01-2/GTGT, Sheet 2: Chi tiet tung dong hang hoa)`,
            `  - XML/ (Tep XML chuan TT78 goc tu NCC / Zoho Mail / TCT)`,
            `  - PDF/ (Ban PDF / Anh chung tu goc)`,
            `  - Ban_The_Hien_HTML/ (Ban the hien hoa don mo bang trinh duyet de xem/in)`
        ].join('\n');
        zip.addFile('HUONG_DAN_HO_SO.txt', Buffer.from(readme, 'utf8'));

        const zipBuffer = zip.toBuffer();
        const fname = `Ho_So_Hoa_Don_Dau_Vao_${String(period || 'ALL').replace(/[^A-Za-z0-9_-]/g, '')}.zip`;
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
        res.send(zipBuffer);
    } catch (err) {
        console.error('[InputInvoices GET /export-archive] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Xem / In Bản thể hiện HĐĐT chuẩn lưu trữ kế toán cho từng hóa đơn
router.get('/:id/print-html', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const id = parseInt(req.params.id, 10);
        const [r, settingsRes] = await Promise.all([
            pool.query(`SELECT * FROM expenses WHERE id = $1 LIMIT 1`, [id]),
            pool.query(`SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('company_name', 'quote_store_name', 'tax_code', 'quote_store_tax', 'company_address', 'quote_store_address')`).catch(() => ({ rows: [] }))
        ]);
        if (!r.rows.length) return res.status(404).send('<h3>Không tìm thấy hóa đơn đầu vào!</h3>');
        const stMap = {};
        for (const row of settingsRes.rows) stMap[row.setting_key] = row.setting_value;
        const html = renderInvoiceArchiveHtml(r.rows[0], {
            name: stMap.company_name || stMap.quote_store_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
            tax_code: stMap.tax_code || stMap.quote_store_tax || '',
            address: stMap.company_address || stMap.quote_store_address || ''
        });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
    } catch (err) {
        res.status(500).send(`<h3>Lỗi tạo bản thể hiện hóa đơn: ${escapePrintHtml(err.message)}</h3>`);
    }
});

// Tìm nhanh XML + PDF của đúng 1 hóa đơn trong hộp thư Zoho Mail (±25 ngày quanh ngày lập HĐ)
router.post('/:id/email-enrich', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const id = parseInt(req.params.id, 10);
        const r = await pool.query(`SELECT * FROM expenses WHERE id = $1 LIMIT 1`, [id]);
        if (!r.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn đầu vào!' });
        const exp = r.rows[0];
        const actor = req.user?.full_name || req.user?.username || 'Zoho Enrich';

        const found = await emailInvoiceService.searchSingleInvoiceInMailbox({
            invoiceNo: exp.invoice_no,
            invoiceSymbol: exp.invoice_symbol,
            vendorTaxCode: exp.vendor_tax_code,
            vendorName: exp.vendor_name,
            expenseDate: exp.expense_date
        });

        if (!found.found) {
            return res.json({
                success: false,
                found: false,
                error: `Đã quét ${found.scanned} email quanh ngày ${fmtDateVn(exp.expense_date)} (${found.fromYmd} → ${found.toYmd}) nhưng chưa thấy email đính kèm XML/PDF của HĐ #${exp.invoice_no}. Bạn có thể tải tệp XML/ZIP từ web TCT rồi nạp trực tiếp ở đây!`
            });
        }

        if (found.kind === 'XML_PAIR') {
            const entry = found.entry;
            const enr = await enrichExistingExpenseFromParsed(id, {
                parsed: entry.parsed,
                xmlBuffer: entry.xmlBuffer,
                xmlName: entry.xmlName,
                pdfFile: entry.pdfFile,
                actor
            });
            const updated = await pool.query(`SELECT * FROM expenses WHERE id = $1`, [id]);
            return res.json({
                success: true,
                found: true,
                kind: 'XML_PAIR',
                data: { ...updated.rows[0], items_snapshot: parseJsonSafe(updated.rows[0]?.items_snapshot, []) },
                message: `✅ Đã tìm thấy trong Zoho Mail & bổ sung ${enr.added_items || (entry.parsed?.items_snapshot?.length || 0)} dòng hàng hóa${enr.xml_url ? ' + XML' : ''}${enr.pdf_url ? ' + PDF' : ''}!`
            });
        }

        // PDF_ONLY fallback
        const pdfEntry = found.entry;
        const upPdf = await googleDriveService.uploadFile({
            buffer: pdfEntry.pdfFile.buffer,
            originalname: pdfEntry.pdfFile.name || `einvoice-${exp.invoice_no}.pdf`,
            mimetype: 'application/pdf',
            subfolder: 'input-invoices'
        });
        const upd = await pool.query(`UPDATE expenses SET pdf_file_url = COALESCE(NULLIF($1, ''), pdf_file_url) WHERE id = $2 RETURNING *`, [upPdf.url || '', id]);
        await historicalPo.syncHistoricalPoFromEnrichedInvoice(pool, id, actor).catch(() => {});
        res.json({
            success: true,
            found: true,
            kind: 'PDF_ONLY',
            data: upd.rows[0],
            message: `✅ Đã tìm thấy tệp PDF "${pdfEntry.pdfFile.name}" trong Zoho Mail & đính kèm vào hóa đơn!`
        });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// Tự động gợi ý / áp dụng ghép nối HĐ đầu vào chưa liên kết với Đơn mua hàng (PO) & Đơn nhập khẩu
// Quy tắc nghiêm ngặt: chỉ tự động ghép các cặp đạt độ tin cậy >= 95% (khớp MST hoặc tên thương hiệu NCC chính xác + giá trị chuẩn + trong vòng 45 ngày)
router.post('/auto-match', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const dryRun = req.body?.dry_run !== false;
        const singlePair = req.body?.single_pair && typeof req.body.single_pair === 'object' ? req.body.single_pair : null;
        const actor = req.user?.full_name || req.user?.username || 'AutoMatch';

        // Hỗ trợ duyệt 1 chạm từng cặp gợi ý (kể cả 1-1 lẫn gộp nhiều PO) + AI tự phân tích ngược đẩy sang Nhà Cung Cấp!
        if (singlePair && singlePair.expense_id && (singlePair.target_id || (Array.isArray(singlePair.targets) && singlePair.targets.length > 0))) {
            const expId = parseInt(singlePair.expense_id, 10);
            const expRes = await pool.query(`SELECT id, total_amount FROM expenses WHERE id = $1`, [expId]);
            if (!expRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn đầu vào!' });

            const targetList = Array.isArray(singlePair.targets) && singlePair.targets.length > 0
                ? singlePair.targets
                : [{ target_type: singlePair.target_type || 'PURCHASE', target_id: singlePair.target_id }];

            const linkedCodes = [];
            for (const tgt of targetList) {
                const targetId = parseInt(tgt.target_id, 10);
                if (!targetId) continue;
                const targetType = String(tgt.target_type || 'PURCHASE').toUpperCase() === 'IMPORT' ? 'IMPORT' : 'PURCHASE';
                const targetTable = targetType === 'IMPORT' ? 'imports' : 'purchases';
                const tgtRes = await pool.query(`SELECT id, po_code, total_amount FROM ${targetTable} WHERE id = $1`, [targetId]);
                if (!tgtRes.rows.length) continue;

                const allocAmt = targetList.length > 1
                    ? Math.round(parseFloat(tgt.target_amount || tgtRes.rows[0].total_amount || 0))
                    : Math.round(parseFloat(expRes.rows[0].total_amount) || 0);
                const noteTxt = targetList.length > 1
                    ? `AI gợi ý gộp ${targetList.length} PO (đã duyệt)`
                    : (singlePair.score ? `AI gợi ý ${singlePair.score}% (đã duyệt)` : 'Duyệt ghép thủ công từ gợi ý AI');

                await pool.query(`
                    INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, notes, linked_by)
                    VALUES ($1, $2, $3, $4, $5, $6, $7)
                    ON CONFLICT (expense_id, target_type, target_id) DO NOTHING
                `, [expId, targetType, targetId, tgtRes.rows[0].po_code || '', allocAmt, noteTxt, actor]);
                linkedCodes.push(tgtRes.rows[0].po_code || targetType);
            }

            if (!linkedCodes.length) {
                return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng đích hợp lệ!' });
            }

            await recomputeExpenseLinkState(expId);
            const supplierSync = await supplierAiSync.syncSupplierFromLinkedExpense(pool, expId, actor);
            const supNote = supplierSync.synced
                ? ` • AI đã phân tích & cập nhật NCC ${supplierSync.supplier_name}${supplierSync.filled_fields?.length ? ` (+${supplierSync.filled_fields.join(', ')})` : ''}`
                : '';

            return res.json({
                success: true,
                applied_count: 1,
                supplier_sync: supplierSync,
                message: `✅ Đã ghép hóa đơn vào ${linkedCodes.join(' + ')}${supNote}!`
            });
        }

        const analysis = await computeInputInvoiceAiSuggestions();
        let appliedCount = 0;
        const syncedSuppliers = new Set();

        if (!dryRun) {
            for (const pair of analysis.suggestions) {
                if (!pair.auto_eligible || pair.score < AUTO_MATCH_MIN_SCORE || pair.match_kind !== 'SINGLE') continue;
                await pool.query(`
                    INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, notes, linked_by)
                    VALUES ($1, $2, $3, $4, $5, $6, $7)
                    ON CONFLICT (expense_id, target_type, target_id) DO NOTHING
                `, [pair.expense_id, pair.target_type, pair.target_id, pair.target_code, pair.total_amount, `Auto-match ${pair.score}% (${pair.reasons.join(', ')})`, actor]);
                await recomputeExpenseLinkState(pair.expense_id);
                appliedCount++;

                const supSync = await supplierAiSync.syncSupplierFromLinkedExpense(pool, pair.expense_id, actor);
                if (supSync.synced && supSync.supplier_name) syncedSuppliers.add(supSync.supplier_name);
            }
        }

        let productInferSummary = null;
        if (!dryRun && appliedCount > 0) {
            const matchedPoIds = analysis.suggestions
                .filter(p => p.auto_eligible && p.target_type === 'PURCHASE')
                .map(p => Number(p.target_id))
                .filter(Boolean);
            if (matchedPoIds.length) await poInvoiceSync.syncPurchaseInvoiceDocs(pool, matchedPoIds).catch(() => {});
            try {
                const matchedExpIds = analysis.suggestions.filter(p => p.auto_eligible).map(p => p.expense_id);
                productInferSummary = await productAccountingInfer.applyInferredProductAccounting({ expenseIds: matchedExpIds });
                if (productInferSummary.learned_pairs && productInferSummary.learned_pairs.length > 0) {
                    await addLearnedItemAliases(productInferSummary.learned_pairs, actor).catch(() => {});
                }
            } catch (infErr) {
                console.warn('[ProductInfer on auto-match] warning:', infErr.message);
            }
        }

        res.json({
            success: true,
            dry_run: dryRun,
            min_auto_score: analysis.min_auto_score,
            auto_eligible_count: analysis.auto_eligible_count,
            multi_po_count: analysis.multi_po_count,
            exact_amount_count: analysis.exact_amount_count,
            item_verified_count: analysis.item_verified_count,
            suggestions: analysis.suggestions,
            applied_count: appliedCount,
            synced_suppliers_count: syncedSuppliers.size,
            product_infer: productInferSummary,
            message: dryRun
                ? `Tìm thấy ${analysis.auto_eligible_count} cặp đạt chuẩn tự động ghép (≥ ${AUTO_MATCH_MIN_SCORE}%) và ${analysis.suggestions.length - analysis.auto_eligible_count} cặp cần kiểm tra tay.`
                : (appliedCount > 0
                    ? `✅ Đã tự động liên kết ${appliedCount} hóa đơn (≥ ${AUTO_MATCH_MIN_SCORE}%)${syncedSuppliers.size > 0 ? ` • Cập nhật ${syncedSuppliers.size} NCC` : ''}${productInferSummary && productInferSummary.updated_products > 0 ? ` • Nội suy tên kế toán cho ${productInferSummary.updated_products} SP!` : '!'}`
                    : `ℹ️ Không có cặp nào đạt độ tin cậy ≥ ${AUTO_MATCH_MIN_SCORE}% để tự động ghép.`)
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 4b. NỘI SUY TÊN KẾ TOÁN (ĐA NHÀ CUNG CẤP) & NGUỒN NHẬP CHO SẢN PHẨM
// =========================================================================
router.get('/infer-accounting-preview', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const expId = req.query.expense_id ? parseInt(req.query.expense_id, 10) : null;
        const overwritePrimary = req.query.overwrite_primary === '1' || req.query.overwrite_primary === 'true';
        const result = await productAccountingInfer.buildInferenceFromLinkedInvoices({
            expenseIds: expId ? [expId] : null,
            overwritePrimary
        });
        res.json({ success: true, ...result });
    } catch (err) {
        console.error('[InputInvoices GET /infer-accounting-preview] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/infer-accounting-apply', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const b = req.body || {};
        const actor = req.user?.full_name || req.user?.username || 'KeToan';
        const result = await productAccountingInfer.applyInferredProductAccounting({
            expenseIds: Array.isArray(b.expense_ids) ? b.expense_ids : null,
            productIds: Array.isArray(b.product_ids) ? b.product_ids : null,
            overwritePrimary: Boolean(b.overwrite_primary)
        });
        if (result.learned_pairs && result.learned_pairs.length > 0) {
            await addLearnedItemAliases(result.learned_pairs, actor).catch(() => {});
        }
        res.json({
            success: true,
            ...result,
            message: `✅ Đã nội suy & cập nhật tên kế toán + nguồn nhập cho ${result.updated_products} sản phẩm (${result.multi_supplier_products_count} SP đa NCC/tên kế toán, +${result.new_accounting_names_count} tên KT mới, +${result.new_import_sources_count} nguồn nhập mới)!`
        });
    } catch (err) {
        console.error('[InputInvoices POST /infer-accounting-apply] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 4c. BÀN LÀM VIỆC HÓA ĐƠN GỘP (1 HĐ ↔ 2..40 PO) & LỌC HOÀN THIỆN PO TREO
// =========================================================================
router.get('/consolidated-po-workbench', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const result = await consolidatedPoMatcher.buildConsolidatedPoWorkbench({
            supplier: req.query.supplier || 'ALL',
            month: req.query.month || 'ALL',
            po_status: req.query.po_status || 'ALL',
            search: req.query.search || '',
            max_days: req.query.max_days || 70
        });
        res.json({ success: true, ...result });
    } catch (err) {
        console.error('[InputInvoices GET /consolidated-po-workbench] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/apply-consolidated-link', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const b = req.body || {};
        const expenseId = parseInt(b.expense_id, 10);
        const poIds = Array.isArray(b.po_ids)
            ? [...new Set(b.po_ids.map(x => parseInt(x, 10)).filter(n => Number.isFinite(n) && n > 0))]
            : [];

        if (!expenseId) return res.status(400).json({ success: false, error: 'Thiếu ID hóa đơn đầu vào!' });
        if (poIds.length === 0 && !b.create_missing_po) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn ít nhất 1 PO để gắn vào hóa đơn!' });
        }

        const expRes = await pool.query(`SELECT * FROM expenses WHERE id = $1`, [expenseId]);
        if (!expRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn đầu vào!' });
        const exp = expRes.rows[0];
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        if (b.replace !== false) {
            await pool.query(`DELETE FROM input_invoice_links WHERE expense_id = $1`, [expenseId]);
        }

        let linkedPoCount = 0;
        let linkedPoSum = 0;
        let firstSupplierId = null;
        let firstSupplierName = exp.vendor_name || '';

        if (poIds.length > 0) {
            const poRows = (await pool.query(`SELECT id, po_code, supplier_id, supplier_name, items_amount, total_amount FROM purchases WHERE id = ANY($1::int[])`, [poIds])).rows;
            for (const po of poRows) {
                const poAmt = Math.round(parseFloat(po.items_amount || po.total_amount) || 0);
                if (!firstSupplierId && po.supplier_id) firstSupplierId = Number(po.supplier_id);
                if (!firstSupplierName && po.supplier_name) firstSupplierName = po.supplier_name;
                await pool.query(`
                    INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, notes, linked_by)
                    VALUES ($1, 'PURCHASE', $2, $3, $4, $5, $6)
                    ON CONFLICT (expense_id, target_type, target_id)
                    DO UPDATE SET allocated_amount = EXCLUDED.allocated_amount, notes = EXCLUDED.notes
                `, [expenseId, Number(po.id), po.po_code || `PO-${po.id}`, poAmt, `Hóa đơn gộp (${poIds.length} PO)`, actor]);
                linkedPoCount++;
                linkedPoSum += poAmt;
            }
        }

        // Tùy chọn: Tự động tạo thêm 1 PO Bù Phần Thiếu (từ các dòng hàng còn thiếu trên hóa đơn) và gắn luôn vào hóa đơn!
        let createdMissingPo = null;
        if (b.create_missing_po) {
            const expTot = Math.round(parseFloat(exp.total_amount) || 0);
            const remainingAmt = Math.max(0, expTot - linkedPoSum);
            const rawMissing = Array.isArray(b.missing_items) ? b.missing_items : [];
            const poItems = rawMissing
                .filter(it => (parseFloat(it.missing_qty) || 0) > 0)
                .map(it => {
                    const qty = parseFloat(it.missing_qty) || 1;
                    const vatMul = 1 + ((parseFloat(it.vat_rate) || 8) / 100);
                    const priceWithVat = Math.round((parseFloat(it.unit_price) || 0) * vatMul);
                    return {
                        sku: '',
                        name: String(it.product_name || 'Hàng bổ sung theo HĐ').trim(),
                        unit: String(it.unit || 'Cái').trim(),
                        qty,
                        actual_qty: qty,
                        price: priceWithVat,
                        subtotal: Math.round(qty * priceWithVat)
                    };
                });

            const poAmount = remainingAmt > 0
                ? remainingAmt
                : poItems.reduce((s, x) => s + (x.subtotal || 0), 0);

            if (poAmount > 0) {
                if (!firstSupplierId && exp.vendor_tax_code) {
                    const sRes = await pool.query(`SELECT id, name FROM suppliers WHERE UPPER(TRIM(tax_code)) = UPPER(TRIM($1)) LIMIT 1`, [exp.vendor_tax_code]).catch(() => ({ rows: [] }));
                    if (sRes.rows.length) {
                        firstSupplierId = Number(sRes.rows[0].id);
                        firstSupplierName = sRes.rows[0].name || firstSupplierName;
                    }
                }
                const poCode = `PO-BU-${String(exp.invoice_no || exp.id).replace(/[^A-Za-z0-9]/g, '').slice(-6)}-${Date.now().toString().slice(-4)}`;
                const invDate = exp.expense_date ? String(exp.expense_date).slice(0, 10) : new Date().toISOString().slice(0, 10);
                const poDocs = [];
                if (exp.xml_file_url) poDocs.push({ type: 'XML_INVOICE', name: `HĐĐT ${exp.invoice_symbol || ''} #${exp.invoice_no || exp.id} (XML)`, url: exp.xml_file_url });
                if (exp.pdf_file_url) poDocs.push({ type: 'PDF_INVOICE', name: `HĐĐT ${exp.invoice_symbol || ''} #${exp.invoice_no || exp.id} (PDF)`, url: exp.pdf_file_url });
                const insPo = await pool.query(`
                    INSERT INTO purchases (
                        po_code, supplier_id, supplier_name, note, status,
                        items, docs, total_amount, items_amount, shipping_fee, other_fee, total_cost,
                        receive_date, created_at, updated_at
                    ) VALUES (
                        $1, $2, $3, $4, 'Hoàn Tất Nhập Kho',
                        $5::jsonb, $6::jsonb, $7, $7, 0, 0, $7,
                        $8::timestamp, $8::timestamp, NOW()
                    )
                    RETURNING id, po_code, total_amount
                `, [
                    poCode,
                    firstSupplierId,
                    firstSupplierName || exp.vendor_name || 'Nhà cung cấp',
                    `[PO NỘI SUY] PO bù phần thiếu từ hóa đơn gộp ${exp.invoice_symbol || ''} #${exp.invoice_no || exp.id} (có thể Hoàn tác / Gộp sang PO thật)`,
                    JSON.stringify(poItems.length ? poItems : [{ name: `Bổ sung theo HĐ ${exp.invoice_symbol || ''} #${exp.invoice_no || exp.id}`, qty: 1, actual_qty: 1, price: poAmount, subtotal: poAmount }]),
                    JSON.stringify(poDocs),
                    poAmount,
                    `${invDate} 00:00:00`
                ]);
                createdMissingPo = insPo.rows[0];
                await pool.query(`
                    INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, notes, linked_by)
                    VALUES ($1, 'PURCHASE', $2, $3, $4, $5, $6)
                    ON CONFLICT (expense_id, target_type, target_id) DO NOTHING
                `, [expenseId, Number(createdMissingPo.id), createdMissingPo.po_code, poAmount, 'PO bù phần thiếu từ HĐ gộp', actor]);
                linkedPoCount++;
            }
        }

        const updated = await recomputeExpenseLinkState(expenseId);
        const allLinkedPoIds = [...poIds, ...(createdMissingPo ? [Number(createdMissingPo.id)] : [])];
        if (allLinkedPoIds.length) {
            await poInvoiceSync.syncPurchaseInvoiceDocs(pool, allLinkedPoIds).catch(() => {});
        }

        let supplierSync = { synced: false };
        let productInfer = { updated_products: 0 };
        try {
            supplierSync = await supplierAiSync.syncSupplierFromLinkedExpense(pool, expenseId, actor);
        } catch (_) {}
        try {
            productInfer = await productAccountingInfer.applyInferredProductAccounting({ expenseIds: [expenseId] });
            if (productInfer.learned_pairs && productInfer.learned_pairs.length > 0) {
                await addLearnedItemAliases(productInfer.learned_pairs, actor).catch(() => {});
            }
        } catch (_) {}

        res.json({
            success: true,
            data: updated,
            linked_po_count: linkedPoCount,
            created_missing_po: createdMissingPo,
            product_infer: productInfer,
            message: `✅ Đã gắn gộp ${linkedPoCount} PO vào HĐ ${exp.invoice_symbol || ''} #${exp.invoice_no || exp.id}` +
                (createdMissingPo ? ` (gồm PO bù ${createdMissingPo.po_code})` : '') +
                (productInfer.updated_products > 0 ? ` • Nội suy tên KT cho ${productInfer.updated_products} SP!` : '!')
        });
    } catch (err) {
        console.error('[InputInvoices POST /apply-consolidated-link] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 5. UPLOAD TỆP .ZIP CẢ NĂM (1 TỆP .ZIP / LẦN · TỐI ĐA 5.000 TỆP · 300MB) & XML/PDF/EXCEL
// =========================================================================
router.get('/upload-job/:jobId', (req, res) => {
    pruneOldZipJobs();
    const job = zipUploadJobs.get(String(req.params.jobId || ''));
    if (!job) {
        return res.status(404).json({ success: false, error: 'Không tìm thấy tiến trình xử lý tệp ZIP (hoặc đã hết hạn).' });
    }
    const activeDb = getActiveDbKey();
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
            enriched_count: job.enriched_count,
            duplicate_count: job.duplicate_count,
            skipped_own_sales: job.skipped_own_sales,
            truncated: job.truncated,
            warnings: job.warnings.slice(0, 15),
            errors: job.errors.slice(0, 15),
            message: job.message,
            error: job.error || ''
        }
    });
});

router.post('/upload-xml', (req, res, next) => {
    uploadXml.fields([{ name: 'files', maxCount: 150 }, { name: 'file', maxCount: 1 }])(req, res, (err) => {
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
    const cleanupAllTempFiles = () => fileList.forEach(f => safeUnlinkFile(f && f.path));

    if (!fileList.length) {
        return res.status(400).json({ success: false, error: 'Vui lòng chọn 1 tệp .ZIP cả năm hoặc tệp .XML / .PDF hóa đơn điện tử!' });
    }

    const zipFiles = fileList.filter(f => path.extname(f.originalname || '').toLowerCase() === '.zip');
    // Quy tắc bắt buộc: mỗi lần chỉ cho phép tải lên ĐÚNG 1 tệp .ZIP duy nhất (tối đa 5.000 tệp bên trong)
    if (zipFiles.length > 1 || (zipFiles.length === 1 && fileList.length > 1)) {
        cleanupAllTempFiles();
        return res.status(400).json({
            success: false,
            error: 'Mỗi lần chỉ được tải lên 1 tệp .ZIP duy nhất! (Mỗi tệp .ZIP cả năm hỗ trợ tối đa 5.000 tệp bên trong, tối đa 300 MB).'
        });
    }

    try {
        await ensureInputInvoiceSchema();
        const myMst = await getMyCompanyTaxCode();
        const purchaseId = req.body?.purchase_id ? parseInt(req.body.purchase_id, 10) : null;
        const importId = req.body?.import_id ? parseInt(req.body.import_id, 10) : null;
        const actor = req.user?.full_name || req.user?.username || 'KeToan';
        const companyCtx = pool.getCompanyContext ? pool.getCompanyContext() : null;
        const dbKey = getActiveDbKey();

        // Hàm dùng chung xử lý 1 cặp hóa đơn XML (+ PDF nếu có)
        const createBatchRunner = () => {
            const stats = {
                inserted_count: 0,
                enriched_count: 0,
                duplicate_count: 0,
                skipped_own_sales: 0,
                warnings: [],
                errors: []
            };
            let missingPdfRowsCache = null;
            const matchedPdfExpenseIds = new Set();

            const processOneInvoicePair = async (entry) => {
                try {
                    const parsed = entry.parsed;
                    const invNo = parsed.invoice_no || ('XML-' + Date.now().toString().slice(-6));

                    if (isOwnCompanySeller(parsed.vendor_tax_code, myMst)) {
                        stats.skipped_own_sales++;
                        return;
                    }
                    if ((parsed.total_amount || 0) <= 0 && (parsed.amount_before_tax || 0) <= 0 && !parsed.vendor_tax_code) {
                        if (stats.warnings.length < 20) stats.warnings.push(`⏭️ Bỏ qua "${entry.xmlName}" (không phải HĐ GTGT hợp lệ).`);
                        return;
                    }

                    const dup = await findExistingExpense({
                        vendorMst: parsed.vendor_tax_code,
                        invSymbol: parsed.invoice_symbol,
                        invNo: parsed.invoice_no
                    });
                    if (dup) {
                        const enr = await enrichExistingExpenseFromParsed(dup.id, {
                            parsed,
                            xmlBuffer: entry.xmlBuffer,
                            xmlName: entry.xmlName,
                            pdfFile: entry.pdfFile,
                            actor
                        });
                        if (enr.enriched) stats.enriched_count++;
                        else stats.duplicate_count++;
                        return;
                    }

                    if (myMst && parsed.buyer_tax_code && parsed.buyer_tax_code.replace(/\s+/g, '') !== myMst) {
                        if (stats.warnings.length < 20) {
                            stats.warnings.push(`⚠️ HĐ #${invNo} (${parsed.vendor_name}) có MST người mua "${parsed.buyer_tax_code}" khác MST công ty (${myMst}).`);
                        }
                    }

                    let xmlUrl = '';
                    let pdfUrl = '';
                    try {
                        const up = await googleDriveService.uploadFile({
                            buffer: entry.xmlBuffer,
                            originalname: entry.xmlName || `einvoice-${invNo}.xml`,
                            mimetype: 'application/xml',
                            subfolder: 'input-invoices'
                        });
                        xmlUrl = up.url || '';
                    } catch (_) {}

                    if (entry.pdfFile && entry.pdfFile.buffer) {
                        try {
                            const upPdf = await googleDriveService.uploadFile({
                                buffer: entry.pdfFile.buffer,
                                originalname: entry.pdfFile.name || `einvoice-${invNo}.pdf`,
                                mimetype: 'application/pdf',
                                subfolder: 'input-invoices'
                            });
                            pdfUrl = upPdf.url || '';
                        } catch (_) {}
                    }

                    const noteParts = [];
                    if (parsed.cqt_code) noteParts.push(`Mã CQT: ${parsed.cqt_code}`);
                    if (parsed.payment_method) noteParts.push(`TT: ${parsed.payment_method}`);

                    const ins = await pool.query(`
                        INSERT INTO expenses (
                            expense_date, category, description, vendor_name, vendor_tax_code, vendor_address,
                            buyer_tax_code, buyer_name,
                            has_invoice, invoice_form, invoice_symbol, invoice_no,
                            amount_before_tax, vat_rate, vat_amount, total_amount,
                            deductible, payment_type, has_unc, xml_file_url, pdf_file_url,
                            source_type, cqt_code, gdt_status, items_snapshot, tax_status, notes,
                            signing_date, lookup_code, lookup_url, is_pos_invoice
                        ) VALUES (
                            $1, 'Nhập Hàng Hóa & Vật Tư', $2, $3, $4, $5,
                            $6, $7,
                            true, $8, $9, $10,
                            $11, $12, $13, $14,
                            true, $15, false, $16, $17,
                            'XML_UPLOAD', $18, 'XML TT78 hợp lệ', $19, 'CO_HOA_DON', $20,
                            $21, $22, $23, $24
                        ) RETURNING id
                    `, [
                        parsed.expense_date, parsed.description, parsed.vendor_name, parsed.vendor_tax_code, parsed.vendor_address || '',
                        parsed.buyer_tax_code || '', parsed.buyer_name || '',
                        parsed.invoice_form, parsed.invoice_symbol, invNo,
                        parsed.amount_before_tax, parsed.vat_rate, parsed.vat_amount, parsed.total_amount,
                        parsed.payment_type, xmlUrl, pdfUrl,
                        parsed.cqt_code || '', JSON.stringify(parsed.items_snapshot || []), noteParts.join(' · '),
                        parsed.signing_date || '', parsed.lookup_code || '', parsed.lookup_url || '', Boolean(parsed.is_pos_invoice)
                    ]);

                    const createdId = ins.rows[0].id;
                    if (purchaseId) {
                        const pr = await pool.query(`SELECT po_code FROM purchases WHERE id = $1`, [purchaseId]).catch(() => ({ rows: [] }));
                        if (pr.rows.length) {
                            await pool.query(`
                                INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, linked_by)
                                VALUES ($1, 'PURCHASE', $2, $3, $4, $5) ON CONFLICT DO NOTHING
                            `, [createdId, purchaseId, pr.rows[0].po_code, parsed.total_amount, actor]);
                            await recomputeExpenseLinkState(createdId);
                            await poInvoiceSync.syncPurchaseInvoiceDocs(pool, [purchaseId]).catch(() => {});
                        }
                    } else if (importId) {
                        const ir = await pool.query(`SELECT po_code FROM imports WHERE id = $1`, [importId]).catch(() => ({ rows: [] }));
                        if (ir.rows.length) {
                            await pool.query(`
                                INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, linked_by)
                                VALUES ($1, 'IMPORT', $2, $3, $4, $5) ON CONFLICT DO NOTHING
                            `, [createdId, importId, ir.rows[0].po_code, parsed.total_amount, actor]);
                            await recomputeExpenseLinkState(createdId);
                        }
                    }
                    stats.inserted_count++;
                } catch (fileErr) {
                    if (stats.errors.length < 25) stats.errors.push(`${entry.xmlName}: ${fileErr.message}`);
                }
            };

            const processOneStandalonePdf = async (pdf) => {
                if (!missingPdfRowsCache) {
                    const r = await pool.query(`
                        SELECT id, invoice_symbol, invoice_no, vendor_tax_code
                        FROM expenses
                        WHERE has_invoice = true AND COALESCE(pdf_file_url, '') = '' AND COALESCE(invoice_no, '') <> ''
                        ORDER BY expense_date DESC LIMIT 2000
                    `);
                    missingPdfRowsCache = r.rows || [];
                }
                const fnameUpper = String(pdf.originalname || '').toUpperCase();
                const matchedExp = missingPdfRowsCache.find(e => {
                    if (matchedPdfExpenseIds.has(e.id)) return false;
                    const cleanNo = stripLeadingZeros(e.invoice_no);
                    if (!cleanNo || cleanNo.length < 2) return false;
                    const rx = new RegExp(`(^|[^0-9])0*${cleanNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^0-9]|$)`);
                    if (!rx.test(fnameUpper)) return false;
                    const sym = normInvoiceSymbolKey(e.invoice_symbol);
                    const mst = cleanTaxCode(e.vendor_tax_code);
                    if (mst && fnameUpper.includes(mst)) return true;
                    if (sym && fnameUpper.includes(sym)) return true;
                    return cleanNo.length >= 4;
                });
                if (matchedExp) {
                    try {
                        const upPdf = await googleDriveService.uploadFile({
                            buffer: pdf.buffer,
                            originalname: pdf.originalname,
                            mimetype: 'application/pdf',
                            subfolder: 'input-invoices'
                        });
                        if (upPdf.url) {
                            await pool.query(`UPDATE expenses SET pdf_file_url = $1 WHERE id = $2`, [upPdf.url, matchedExp.id]);
                            await historicalPo.syncHistoricalPoFromEnrichedInvoice(pool, matchedExp.id, actor).catch(() => {});
                            matchedPdfExpenseIds.add(matchedExp.id);
                            stats.enriched_count++;
                        }
                    } catch (_) {}
                }
            };

            const buildSummaryMessage = (truncated = false) => {
                const totalSuccess = stats.inserted_count + stats.enriched_count;
                const msgParts = [];
                if (stats.inserted_count) msgParts.push(`thêm mới ${stats.inserted_count} HĐ`);
                if (stats.enriched_count) msgParts.push(`bổ sung XML/PDF & chi tiết hàng cho ${stats.enriched_count} HĐ sẵn có`);
                if (stats.duplicate_count) msgParts.push(`đã đầy đủ ${stats.duplicate_count} HĐ`);
                if (stats.skipped_own_sales) msgParts.push(`lọc bỏ ${stats.skipped_own_sales} HĐ bán ra của công ty`);
                if (truncated) msgParts.push('đã chạm ngưỡng tối đa 5.000 tệp/ZIP');
                if (totalSuccess > 0) return `✅ Đã xử lý xong: ${msgParts.join(' • ')}!`;
                if (stats.duplicate_count > 0 || stats.skipped_own_sales > 0) return `ℹ️ Hoàn tất: ${msgParts.join(' • ')}.`;
                return `❌ Không đọc được tệp hóa đơn GTGT hợp lệ nào${stats.errors.length ? ': ' + stats.errors.slice(0, 3).join('; ') : ''}.`;
            };

            return { stats, processOneInvoicePair, processOneStandalonePdf, buildSummaryMessage };
        };

        // TRƯỜNG HỢP 1: Tải lên 1 TỆP .ZIP (Hỗ trợ cả năm tới 5.000 tệp / 300MB, xử lý streaming siêu nhẹ RAM!)
        if (zipFiles.length === 1) {
            const zf = zipFiles[0];
            let zipMeta;
            try {
                zipMeta = emailInvoiceService.inspectZipFileStats(zf.path, 5000);
            } catch (zipErr) {
                cleanupAllTempFiles();
                return res.status(400).json({ success: false, error: `Tệp .ZIP không hợp lệ hoặc bị hỏng/có mật khẩu: ${zipErr.message}` });
            }

            // Nếu ZIP lớn (> 25 tệp hoặc > 5MB) -> chạy nền streaming + trả về job_id để UI hiển thị thanh tiến độ live!
            if (zipMeta.total_entries > 25 || (zf.size || 0) > 5 * 1024 * 1024) {
                pruneOldZipJobs();
                const jobId = `zip_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
                const job = {
                    job_id: jobId,
                    db_key: dbKey,
                    filename: zf.originalname,
                    status: 'RUNNING',
                    total: Math.max(1, zipMeta.total_entries),
                    processed: 0,
                    inserted_count: 0,
                    enriched_count: 0,
                    duplicate_count: 0,
                    skipped_own_sales: 0,
                    truncated: zipMeta.truncated,
                    warnings: [],
                    errors: [],
                    message: `⏳ Đang giải nén & xử lý ${zipMeta.total_entries} mục trong "${zf.originalname}"...`,
                    error: '',
                    updated_at: Date.now()
                };
                zipUploadJobs.set(jobId, job);

                // Chạy nền giữ nguyên đúng ngữ cảnh Pháp nhân / CSDL (`runWithCompany`)
                setImmediate(() => {
                    pool.runWithCompany(companyCtx, async () => {
                        const runner = createBatchRunner();
                        try {
                            const streamState = await emailInvoiceService.processZipFileStreaming(zf.path, {
                                maxFiles: 5000,
                                onInvoicePair: async (pair) => {
                                    await runner.processOneInvoicePair(pair);
                                    job.inserted_count = runner.stats.inserted_count;
                                    job.enriched_count = runner.stats.enriched_count;
                                    job.duplicate_count = runner.stats.duplicate_count;
                                    job.skipped_own_sales = runner.stats.skipped_own_sales;
                                    job.warnings = runner.stats.warnings;
                                    job.errors = runner.stats.errors;
                                    job.updated_at = Date.now();
                                },
                                onUnmatchedPdf: async (pdf) => {
                                    await runner.processOneStandalonePdf(pdf);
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
                            job.error = bgErr.message || 'Lỗi xử lý tệp ZIP';
                            job.message = `❌ Lỗi xử lý tệp ZIP: ${job.error}`;
                            job.updated_at = Date.now();
                        } finally {
                            safeUnlinkFile(zf.path);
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

            // ZIP nhỏ (<= 25 tệp): xử lý trực tiếp ngay lập tức
            const runner = createBatchRunner();
            try {
                const streamState = await emailInvoiceService.processZipFileStreaming(zf.path, {
                    maxFiles: 5000,
                    onInvoicePair: runner.processOneInvoicePair,
                    onUnmatchedPdf: runner.processOneStandalonePdf
                });
                const totalSuccess = runner.stats.inserted_count + runner.stats.enriched_count;
                return res.json({
                    success: totalSuccess > 0 || runner.stats.duplicate_count > 0 || runner.stats.skipped_own_sales > 0,
                    ...runner.stats,
                    truncated: Boolean(streamState.truncated),
                    message: runner.buildSummaryMessage(Boolean(streamState.truncated))
                });
            } finally {
                cleanupAllTempFiles();
            }
        }

        // TRƯỜNG HỢP 2: Tải lên nhiều tệp .XML / .PDF lẻ (không phải .ZIP)
        const runner = createBatchRunner();
        try {
            const attachments = fileList.map(f => ({
                filename: f.originalname,
                content: fs.readFileSync(f.path),
                contentType: f.mimetype
            }));
            const mediaBundle = emailInvoiceService.extractAllMediaFromAttachments(attachments);
            for (const pair of (mediaBundle.pairs || [])) {
                await runner.processOneInvoicePair(pair);
            }
            for (const pdf of (mediaBundle.unmatchedPdfs || [])) {
                await runner.processOneStandalonePdf({ originalname: pdf.name, buffer: pdf.buffer });
            }
            const totalSuccess = runner.stats.inserted_count + runner.stats.enriched_count;
            res.json({
                success: totalSuccess > 0 || runner.stats.duplicate_count > 0 || runner.stats.skipped_own_sales > 0,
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

router.post('/import-excel', (req, res, next) => {
    uploadExcel.single('file')(req, res, (err) => {
        if (err) return res.status(400).json({ success: false, error: err.message });
        next();
    });
}, async (req, res) => {
    if (!req.file) return res.status(400).json({ success: false, error: 'Vui lòng chọn tệp Excel xuất từ Tổng cục Thuế!' });
    try {
        await ensureInputInvoiceSchema();
        const rows = gdtInvoiceService.parseGdtExcelBuffer(req.file.buffer);
        let inserted = 0;
        let duplicates = 0;

        for (const item of rows) {
            const dup = await findExistingExpense({
                vendorMst: item.vendor_tax_code,
                invSymbol: item.invoice_symbol,
                invNo: item.invoice_no
            });
            if (dup) {
                duplicates++;
                continue;
            }
            await pool.query(`
                INSERT INTO expenses (
                    expense_date, category, description, vendor_name, vendor_tax_code, vendor_address,
                    has_invoice, invoice_form, invoice_symbol, invoice_no,
                    amount_before_tax, vat_rate, vat_amount, total_amount,
                    deductible, payment_type, has_unc,
                    source_type, gdt_status, cqt_code, tax_status, is_pos_invoice
                ) VALUES (
                    $1, 'Nhập Hàng Hóa & Vật Tư', $2, $3, $4, $5,
                    true, $6, $7, $8,
                    $9, $10, $11, $12,
                    $13, 'BANK', false,
                    'EXCEL_IMPORT', $14, $15, 'CO_HOA_DON', $16
                )
            `, [
                item.expense_date, item.description, item.vendor_name, item.vendor_tax_code, item.vendor_address,
                item.invoice_form, item.invoice_symbol, item.invoice_no,
                item.amount_before_tax, item.vat_rate, item.vat_amount, item.total_amount,
                item.deductible, item.gdt_status, item.cqt_code, Boolean(item.is_pos_invoice)
            ]);
            inserted++;
        }

        res.json({
            success: true,
            total_rows: rows.length,
            inserted_count: inserted,
            duplicate_count: duplicates,
            message: `✅ Đã nhập ${inserted} hóa đơn đầu vào từ Excel TCT (bỏ qua ${duplicates} HĐ trùng trong tổng ${rows.length} dòng)!`
        });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/:id/upload-attachment', (req, res, next) => {
    uploadAttachment.single('file')(req, res, (err) => {
        if (err) return res.status(400).json({ success: false, error: err.message });
        next();
    });
}, async (req, res) => {
    if (!req.file) return res.status(400).json({ success: false, error: 'Vui lòng chọn tệp XML, ZIP, PDF hoặc ảnh chứng từ!' });
    try {
        await ensureInputInvoiceSchema();
        const id = parseInt(req.params.id, 10);
        const cur = await pool.query(`SELECT * FROM expenses WHERE id = $1`, [id]);
        if (!cur.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn đầu vào!' });
        const actor = req.user?.full_name || req.user?.username || 'KeToan';
        const ext = path.extname(req.file.originalname || '').toLowerCase();

        // Nếu người dùng nạp XML hoặc ZIP vào thẳng hóa đơn -> bóc tách chi tiết hàng hóa + đính kèm XML & PDF!
        if (ext === '.xml' || ext === '.zip') {
            const extracted = emailInvoiceService.extractInvoicesFromAttachments([{
                filename: req.file.originalname,
                content: req.file.buffer,
                contentType: req.file.mimetype
            }]);
            if (extracted.length > 0) {
                const entry = extracted[0];
                const enr = await enrichExistingExpenseFromParsed(id, {
                    parsed: entry.parsed,
                    xmlBuffer: entry.xmlBuffer,
                    xmlName: entry.xmlName,
                    pdfFile: entry.pdfFile,
                    actor
                });
                const upd = await pool.query(`SELECT * FROM expenses WHERE id = $1`, [id]);
                return res.json({
                    success: true,
                    data: { ...upd.rows[0], items_snapshot: parseJsonSafe(upd.rows[0]?.items_snapshot, []) },
                    message: `✅ Đã bóc tách XML thành công: bổ sung ${enr.added_items || (entry.parsed?.items_snapshot?.length || 0)} dòng hàng hóa${enr.pdf_url ? ' & PDF' : ''}!`
                });
            }
            return res.status(400).json({ success: false, error: 'Tệp XML/ZIP không chứa hóa đơn điện tử TT78 hợp lệ!' });
        }

        const up = await googleDriveService.uploadFile({
            buffer: req.file.buffer,
            originalname: req.file.originalname,
            mimetype: req.file.mimetype,
            subfolder: 'input-invoices'
        });

        const upd = await pool.query(`UPDATE expenses SET pdf_file_url = $1 WHERE id = $2 RETURNING *`, [up.url || '', id]);
        await historicalPo.syncHistoricalPoFromEnrichedInvoice(pool, id, actor).catch(() => {});
        res.json({ success: true, url: up.url, data: upd.rows[0], message: '✅ Đã đính kèm tệp chứng từ PDF/Ảnh!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 6. CÔNG CỤ KÉO HÓA ĐƠN ĐẦU VÀO TỪ TỔNG CỤC THUẾ (hoadondientu.gdt.gov.vn)
// =========================================================================
router.get('/gdt/config', async (req, res) => {
    try {
        const cfg = await gdtInvoiceService.getPublicConfig();
        res.json({ success: true, data: cfg });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/gdt/config', async (req, res) => {
    try {
        const saved = await gdtInvoiceService.saveConfig(req.body || {});
        res.json({ success: true, data: saved, message: '✅ Đã lưu cấu hình tài khoản Cổng Tổng cục Thuế!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/gdt/session', (req, res) => {
    res.json({ success: true, session: gdtInvoiceService.getSessionStatus() });
});

router.get('/gdt/captcha', async (req, res) => {
    try {
        const cap = await gdtInvoiceService.fetchCaptcha();
        res.json({ success: true, key: cap.key, content: cap.content });
    } catch (err) {
        res.status(502).json({ success: false, error: err.message });
    }
});

router.post('/gdt/login', async (req, res) => {
    try {
        const { username, password, ckey, cvalue, save_credentials } = req.body || {};
        const session = await gdtInvoiceService.authenticate({
            username,
            password,
            ckey,
            cvalue,
            saveCredentials: save_credentials !== false
        });
        res.json({ success: true, session, message: `✅ Đã kết nối Cổng Tổng cục Thuế thành công (MST: ${session.username})!` });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/gdt/logout', (req, res) => {
    gdtInvoiceService.clearSession();
    res.json({ success: true, message: 'Đã ngắt phiên kết nối Tổng cục Thuế.' });
});

router.post('/gdt/pull', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const b = req.body || {};
        const todayVn = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const defaultFrom = todayVn.slice(0, 8) + '01';
        const fromDate = String(b.from_date || defaultFrom).trim();
        const toDate = String(b.to_date || todayVn).trim();
        const includeSco = b.include_sco !== false;
        const fetchDetails = Boolean(b.fetch_details);

        const pulled = await gdtInvoiceService.pullPurchaseInvoices({
            fromDate,
            toDate,
            includeSco,
            fetchDetails
        });

        let inserted = 0;
        let updated = 0;
        let skipped = 0;

        for (const item of pulled.items) {
            const existing = await findExistingExpense({
                gdtId: item.gdt_invoice_id,
                vendorMst: item.vendor_tax_code,
                invSymbol: item.invoice_symbol,
                invNo: item.invoice_no
            });

            if (existing) {
                // Cập nhật trạng thái TCT (vd: phát hiện hóa đơn bị hủy/thay thế) & bổ sung items_snapshot nếu trước đó chưa có
                await pool.query(`
                    UPDATE expenses
                    SET gdt_invoice_id = CASE WHEN COALESCE(gdt_invoice_id, '') = '' THEN $1 ELSE gdt_invoice_id END,
                        gdt_status = $2,
                        cqt_code = CASE WHEN COALESCE(cqt_code, '') = '' THEN $3 ELSE cqt_code END,
                        deductible = CASE WHEN $4 = false THEN false ELSE deductible END,
                        items_snapshot = CASE WHEN jsonb_array_length(COALESCE(items_snapshot, '[]'::jsonb)) = 0 AND jsonb_array_length($5::jsonb) > 0 THEN $5::jsonb ELSE items_snapshot END,
                        description = CASE WHEN jsonb_array_length(COALESCE(items_snapshot, '[]'::jsonb)) = 0 AND jsonb_array_length($5::jsonb) > 0 THEN $6 ELSE description END
                    WHERE id = $7
                `, [
                    item.gdt_invoice_id,
                    item.gdt_status,
                    item.cqt_code,
                    item.deductible,
                    JSON.stringify(item.items_snapshot || []),
                    item.description,
                    existing.id
                ]);
                if (existing.gdt_status !== item.gdt_status) updated++;
                else skipped++;
                continue;
            }

            await pool.query(`
                INSERT INTO expenses (
                    expense_date, category, description, vendor_name, vendor_tax_code, vendor_address,
                    buyer_tax_code, buyer_name,
                    has_invoice, invoice_form, invoice_symbol, invoice_no,
                    amount_before_tax, vat_rate, vat_amount, total_amount,
                    deductible, payment_type, has_unc,
                    source_type, gdt_invoice_id, gdt_status, cqt_code, items_snapshot, tax_status, notes, is_pos_invoice
                ) VALUES (
                    $1, 'Nhập Hàng Hóa & Vật Tư', $2, $3, $4, $5,
                    $6, $7,
                    true, $8, $9, $10,
                    $11, $12, $13, $14,
                    $15, $16, false,
                    'GDT_SYNC', $17, $18, $19, $20, 'CO_HOA_DON', $21, $22
                )
            `, [
                item.expense_date, item.description, item.vendor_name, item.vendor_tax_code, item.vendor_address,
                item.buyer_tax_code, item.buyer_name,
                item.invoice_form, item.invoice_symbol, item.invoice_no,
                item.amount_before_tax, item.vat_rate, item.vat_amount, item.total_amount,
                item.deductible, item.payment_type,
                item.gdt_invoice_id, item.gdt_status, item.cqt_code, JSON.stringify(item.items_snapshot || []), item.notes,
                Boolean(item.is_pos_invoice || item.is_sco)
            ]);
            inserted++;
        }

        res.json({
            success: true,
            total_fetched: pulled.items.length,
            inserted_count: inserted,
            updated_count: updated,
            skipped_count: skipped,
            chunks_queried: pulled.chunks_queried,
            message: `✅ Đã kéo ${pulled.items.length} hóa đơn đầu vào từ Tổng cục Thuế (${fromDate} → ${toDate}): thêm mới ${inserted}, cập nhật ${updated}, đã có ${skipped}!`
        });
    } catch (err) {
        const status = err.code === 'GDT_SESSION_EXPIRED' ? 401 : 500;
        res.status(status).json({
            success: false,
            code: err.code || 'GDT_PULL_ERROR',
            error: err.message
        });
    }
});

router.post('/:id/gdt-detail', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const id = parseInt(req.params.id, 10);
        const r = await pool.query(`SELECT * FROM expenses WHERE id = $1`, [id]);
        if (!r.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn đầu vào!' });
        const exp = r.rows[0];
        if (!exp.vendor_tax_code || !exp.invoice_no) {
            return res.status(400).json({ success: false, error: 'Hóa đơn thiếu MST người bán hoặc Số hóa đơn để truy vấn Tổng cục Thuế!' });
        }

        const det = await gdtInvoiceService.fetchInvoiceDetail({
            nbmst: exp.vendor_tax_code,
            khhdon: exp.invoice_symbol,
            shdon: exp.invoice_no,
            khmshdon: exp.invoice_form || '1',
            isSco: String(exp.notes || '').includes('Máy tính tiền')
        });

        const upd = await pool.query(`
            UPDATE expenses
            SET items_snapshot = $1,
                description = CASE WHEN $2 <> '' THEN $2 ELSE description END,
                vendor_address = CASE WHEN COALESCE(vendor_address, '') = '' THEN $3 ELSE vendor_address END,
                cqt_code = CASE WHEN COALESCE(cqt_code, '') = '' THEN $4 ELSE cqt_code END,
                gdt_status = CASE WHEN $5 <> '' THEN $5 ELSE gdt_status END
            WHERE id = $6
            RETURNING *
        `, [
            JSON.stringify(det.items_snapshot || []),
            det.items_snapshot && det.items_snapshot.length ? det.description : '',
            det.vendor_address || '',
            det.cqt_code || '',
            det.gdt_status || '',
            id
        ]);

        res.json({
            success: true,
            data: { ...upd.rows[0], items_snapshot: det.items_snapshot || [] },
            message: `✅ Đã tải chi tiết ${(det.items_snapshot || []).length} dòng hàng hóa từ Tổng cục Thuế!`
        });
    } catch (err) {
        const status = err.code === 'GDT_SESSION_EXPIRED' ? 401 : 500;
        res.status(status).json({ success: false, code: err.code || 'GDT_DETAIL_ERROR', error: err.message });
    }
});

// =========================================================================
// 7. KÉO HÓA ĐƠN ĐẦU VÀO TỰ ĐỘNG TỪ HỘP THƯ ZOHO MAIL / IMAP
//    (Dùng chung cho cả nút Kéo thủ công lẫn Lịch Tự Động hàng ngày)
// =========================================================================
async function executeEmailInvoicePull({
    fromDate,
    toDate,
    folder,
    maxEmails = 350,
    actor = 'Zoho Mail',
    isAuto = false
} = {}) {
    await ensureInputInvoiceSchema();
    const todayVn = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    const effFromDate = String(fromDate || (todayVn.slice(0, 8) + '01')).trim();
    const effToDate = String(toDate || todayVn).trim();
    const effFolder = String(folder || '').trim() || undefined;

    const pulled = await emailInvoiceService.pullInvoicesFromMailbox({
        fromDate: effFromDate,
        toDate: effToDate,
        folder: effFolder,
        maxEmails: Math.min(400, Math.max(20, parseInt(maxEmails, 10) || 350)),
        includePdfOnly: true
    });

    const myMst = await getMyCompanyTaxCode();
    let inserted = 0;
    let enriched = 0;
    let pdfMatched = 0;
    let skipped = 0;
    let skippedOwnSales = 0;
    const warnings = [];

    for (const entry of pulled.invoices) {
        const parsed = entry.parsed;
        const invNo = parsed.invoice_no || ('MAIL-' + Date.now().toString().slice(-6));

        // Bắt buộc bỏ qua Hóa đơn BÁN RA của chính công ty (VinInvoice/HĐĐT gửi bản sao về hộp thư)
        if (isOwnCompanySeller(parsed.vendor_tax_code, myMst)) {
            skippedOwnSales++;
            continue;
        }
        if ((parsed.total_amount || 0) <= 0 && (parsed.amount_before_tax || 0) <= 0 && !parsed.vendor_tax_code) {
            skipped++;
            continue;
        }

        const existing = await findExistingExpense({
            vendorMst: parsed.vendor_tax_code,
            invSymbol: parsed.invoice_symbol,
            invNo: parsed.invoice_no
        });

        if (existing) {
            const enr = await enrichExistingExpenseFromParsed(existing.id, {
                parsed,
                xmlBuffer: entry.xmlBuffer,
                xmlName: entry.xmlName,
                pdfFile: entry.pdfFile,
                actor
            });
            if (enr.enriched) enriched++;
            else skipped++;
            continue;
        }

        if (myMst && parsed.buyer_tax_code && parsed.buyer_tax_code.replace(/\s+/g, '') !== myMst) {
            warnings.push(`⚠️ HĐ #${invNo} (${parsed.vendor_name}) có MST người mua "${parsed.buyer_tax_code}" khác MST công ty (${myMst}).`);
        }

        let xmlUrl = '';
        let pdfUrl = '';
        try {
            const upXml = await googleDriveService.uploadFile({
                buffer: entry.xmlBuffer,
                originalname: entry.xmlName || `einvoice-${invNo}.xml`,
                mimetype: 'application/xml',
                subfolder: 'input-invoices'
            });
            xmlUrl = upXml.url || '';
        } catch (_) {}

        if (entry.pdfFile && entry.pdfFile.buffer) {
            try {
                const upPdf = await googleDriveService.uploadFile({
                    buffer: entry.pdfFile.buffer,
                    originalname: entry.pdfFile.name || `einvoice-${invNo}.pdf`,
                    mimetype: 'application/pdf',
                    subfolder: 'input-invoices'
                });
                pdfUrl = upPdf.url || '';
            } catch (_) {}
        }

        const noteParts = [`Zoho Mail${isAuto ? ' (Tự động)' : ''}: ${entry.mailSubject || entry.mailFrom || 'HĐĐT'}`];
        if (parsed.cqt_code) noteParts.push(`Mã CQT: ${parsed.cqt_code}`);
        if (parsed.payment_method) noteParts.push(`TT: ${parsed.payment_method}`);

        await pool.query(`
            INSERT INTO expenses (
                expense_date, category, description, vendor_name, vendor_tax_code, vendor_address,
                buyer_tax_code, buyer_name,
                has_invoice, invoice_form, invoice_symbol, invoice_no,
                amount_before_tax, vat_rate, vat_amount, total_amount,
                deductible, payment_type, has_unc, xml_file_url, pdf_file_url,
                source_type, cqt_code, gdt_status, items_snapshot, tax_status, notes,
                signing_date, lookup_code, lookup_url, is_pos_invoice
            ) VALUES (
                $1, 'Nhập Hàng Hóa & Vật Tư', $2, $3, $4, $5,
                $6, $7,
                true, $8, $9, $10,
                $11, $12, $13, $14,
                true, $15, false, $16, $17,
                'EMAIL_SYNC', $18, $19, $20, 'CO_HOA_DON', $21,
                $22, $23, $24, $25
            )
        `, [
            parsed.expense_date, parsed.description, parsed.vendor_name, parsed.vendor_tax_code, parsed.vendor_address || '',
            parsed.buyer_tax_code || '', parsed.buyer_name || '',
            parsed.invoice_form, parsed.invoice_symbol, invNo,
            parsed.amount_before_tax, parsed.vat_rate, parsed.vat_amount, parsed.total_amount,
            parsed.payment_type, xmlUrl, pdfUrl,
            parsed.cqt_code || '', isAuto ? 'Tự động Zoho Mail' : 'Đồng bộ Zoho Mail', JSON.stringify(parsed.items_snapshot || []), noteParts.join(' · '),
            parsed.signing_date || '', parsed.lookup_code || '', parsed.lookup_url || '', Boolean(parsed.is_pos_invoice)
        ]);
        inserted++;
    }

    // Bổ sung PDF từ các email chỉ gửi kèm PDF (không có XML) cho hóa đơn Excel đang thiếu PDF
    if (Array.isArray(pulled.pdf_only) && pulled.pdf_only.length > 0) {
        const missingPdfRes = await pool.query(`
            SELECT id, invoice_symbol, invoice_no, vendor_tax_code, vendor_name, expense_date
            FROM expenses
            WHERE has_invoice = true AND COALESCE(pdf_file_url, '') = '' AND COALESCE(invoice_no, '') <> ''
            ORDER BY expense_date DESC LIMIT 500
        `);
        const usedIds = new Set();
        for (const pEntry of pulled.pdf_only) {
            const hay = `${pEntry.pdfFile?.name || ''} ${pEntry.mailSubject || ''}`.toUpperCase();
            const mailMs = pEntry.mailDate ? new Date(`${pEntry.mailDate}T00:00:00Z`).getTime() : 0;
            const match = missingPdfRes.rows.find(e => {
                if (usedIds.has(e.id)) return false;
                const cleanNo = stripLeadingZeros(e.invoice_no);
                if (!cleanNo || cleanNo.length < 3) return false;
                const rx = new RegExp(`(^|[^0-9])0*${cleanNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^0-9]|$)`);
                if (!rx.test(hay)) return false;
                if (mailMs && e.expense_date) {
                    const dMs = new Date(e.expense_date).getTime();
                    if (!isNaN(dMs) && Math.abs(mailMs - dMs) > 25 * 86400 * 1000) return false;
                }
                const sym = normInvoiceSymbolKey(e.invoice_symbol);
                const mst = cleanTaxCode(e.vendor_tax_code);
                if (mst && hay.includes(mst)) return true;
                if (sym && hay.includes(sym)) return true;
                const brands = extractCompanyBrandTokens(e.vendor_name);
                return brands.some(b => b.length >= 4 && normVnText(hay).includes(b));
            });
            if (match && pEntry.pdfFile?.buffer) {
                try {
                    const upPdf = await googleDriveService.uploadFile({
                        buffer: pEntry.pdfFile.buffer,
                        originalname: pEntry.pdfFile.name || `einvoice-${match.invoice_no}.pdf`,
                        mimetype: 'application/pdf',
                        subfolder: 'input-invoices'
                    });
                    if (upPdf.url) {
                        await pool.query(`UPDATE expenses SET pdf_file_url = $1 WHERE id = $2`, [upPdf.url, match.id]);
                        await historicalPo.syncHistoricalPoFromEnrichedInvoice(pool, match.id, actor).catch(() => {});
                        usedIds.add(match.id);
                        pdfMatched++;
                    }
                } catch (_) {}
            }
        }
    }

    return {
        folder: pulled.folder,
        from_date: effFromDate,
        to_date: effToDate,
        total_in_range: pulled.total_in_range,
        matched_attachment_emails: pulled.matched_attachment_emails,
        extracted_count: pulled.invoices.length,
        inserted_count: inserted,
        enriched_count: enriched + pdfMatched,
        pdf_matched_count: pdfMatched,
        skipped_count: skipped,
        skipped_own_sales: skippedOwnSales,
        warnings,
        message: `✅ Đã quét ${pulled.total_in_range} email trong "${pulled.folder}" (${effFromDate} → ${effToDate}): tìm thấy ${pulled.invoices.length} HĐ XML (thêm mới ${inserted}, bổ sung XML/PDF & chi tiết hàng ${enriched + pdfMatched}, đã có ${skipped}${skippedOwnSales > 0 ? `, lọc bỏ ${skippedOwnSales} HĐ bán ra của chính công ty` : ''})!`
    };
}

router.executeEmailInvoicePull = executeEmailInvoicePull;

router.get('/email/config', async (req, res) => {
    try {
        const cfg = await emailInvoiceService.getPublicConfig();
        res.json({ success: true, data: cfg });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/email/config', async (req, res) => {
    try {
        const saved = await emailInvoiceService.saveConfig(req.body || {});
        res.json({ success: true, data: saved, message: '✅ Đã lưu cấu hình hộp thư & lịch tự động Zoho Mail!' });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/email/schedule', async (req, res) => {
    try {
        const b = req.body || {};
        const saved = await emailInvoiceService.saveConfig({
            auto_sync_enabled: b.auto_sync_enabled !== undefined ? Boolean(b.auto_sync_enabled) : true,
            auto_sync_times: b.auto_sync_times,
            auto_sync_lookback_days: b.auto_sync_lookback_days
        });
        const timesTxt = (saved.auto_sync_times || []).join(', ');
        res.json({
            success: true,
            data: saved,
            message: saved.auto_sync_enabled
                ? `✅ Đã bật lịch tự động kéo hóa đơn mỗi ngày lúc ${timesTxt} (quét lùi ${saved.auto_sync_lookback_days} ngày)!`
                : '⏸️ Đã tạm tắt lịch tự động kéo hóa đơn Zoho Mail.'
        });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/email/run-scheduled-now', async (req, res) => {
    try {
        const scheduler = require('../services/emailInvoiceScheduler.service.js');
        const comp = req.company || { code: 'HQ', name: 'SUNGO Hội Sở', is_hq: true };
        const actor = req.user?.full_name || req.user?.username || 'Chạy lịch ngay';
        const result = await scheduler.runPullForActiveContext({
            companyCode: comp.code || 'HQ',
            companyName: comp.short_name || comp.name || 'SUNGO Hội Sở',
            isHq: comp.is_hq !== false,
            slotKey: null,
            trigger: 'MANUAL_SCHEDULE_TEST',
            actor
        });
        if (result.skipped) {
            return res.status(400).json({
                success: false,
                error: result.reason === 'ALREADY_RUNNING'
                    ? 'Đang có tiến trình kéo hóa đơn Zoho Mail chạy ngầm, vui lòng đợi vài giây!'
                    : 'Chưa cấu hình hộp thư Zoho Mail!'
            });
        }
        if (result.success === false) {
            return res.status(400).json({ success: false, error: result.error || 'Chạy kéo tự động thất bại!' });
        }
        const cfg = await emailInvoiceService.getPublicConfig();
        res.json({
            success: true,
            ...result,
            config: cfg
        });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/email/test', async (req, res) => {
    try {
        const result = await emailInvoiceService.testConnection(req.body || {});
        res.json({ success: true, data: result, message: result.message });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/email/pull', async (req, res) => {
    try {
        const b = req.body || {};
        // Nếu người dùng gửi kèm thông tin cấu hình mới trên form, lưu luôn trước khi kéo
        if (b.email || b.host || (b.password && !String(b.password).includes('•')) || b.folder) {
            await emailInvoiceService.saveConfig({
                host: b.host,
                email: b.email,
                password: b.password,
                folder: b.folder
            });
        }

        const actor = req.user?.full_name || req.user?.username || 'Zoho Mail';
        const result = await executeEmailInvoicePull({
            fromDate: b.from_date,
            toDate: b.to_date,
            folder: b.folder,
            maxEmails: b.max_emails,
            actor,
            isAuto: false
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 8. BỘ 5 CÔNG CỤ KẾ TOÁN THUẾ NÂNG CAO (DUYỆT NỘI BỘ, ĐỐI CHIẾU TCT,
//    KIỂM TRA HỢP LỆ, TRA CỨU MST RỦI RO, MISA/FAST/AIO.PDF & KHỚP SAO KÊ UNC)
// =========================================================================

// 8.1 Duyệt nội bộ 1 chạm & Gắn cờ Hóa đơn dịch vụ (HĐ DV)
router.patch('/:id/review', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const id = parseInt(req.params.id, 10);
        const b = req.body || {};
        const validStatuses = new Set(['PENDING', 'APPROVED', 'INVALID']);
        const nextStatus = b.internal_review_status !== undefined
            ? String(b.internal_review_status).toUpperCase().trim()
            : null;
        if (nextStatus && !validStatuses.has(nextStatus)) {
            return res.status(400).json({ success: false, error: 'Trạng thái duyệt nội bộ không hợp lệ (PENDING / APPROVED / INVALID).' });
        }
        const upd = await pool.query(`
            UPDATE expenses
            SET internal_review_status = COALESCE($1, internal_review_status),
                is_service_invoice = COALESCE($2, is_service_invoice),
                deductible = COALESCE($3, deductible),
                notes = COALESCE($4, notes)
            WHERE id = $5
            RETURNING *
        `, [
            nextStatus,
            b.is_service_invoice !== undefined ? Boolean(b.is_service_invoice) : null,
            b.deductible !== undefined ? Boolean(b.deductible) : null,
            b.notes !== undefined ? String(b.notes) : null,
            id
        ]);
        if (!upd.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hóa đơn đầu vào!' });
        res.json({ success: true, data: upd.rows[0], message: '✅ Đã cập nhật trạng thái duyệt hóa đơn!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8.2 Duyệt nội bộ / Gắn cờ hàng loạt
router.post('/bulk-review', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const b = req.body || {};
        const ids = (Array.isArray(b.ids) ? b.ids : []).map(x => parseInt(x, 10)).filter(n => Number.isFinite(n) && n > 0);
        if (!ids.length) return res.status(400).json({ success: false, error: 'Vui lòng chọn ít nhất 1 hóa đơn!' });

        const validStatuses = new Set(['PENDING', 'APPROVED', 'INVALID']);
        const nextStatus = b.internal_review_status !== undefined ? String(b.internal_review_status).toUpperCase().trim() : null;
        if (nextStatus && !validStatuses.has(nextStatus)) {
            return res.status(400).json({ success: false, error: 'Trạng thái duyệt không hợp lệ.' });
        }

        const r = await pool.query(`
            UPDATE expenses
            SET internal_review_status = COALESCE($1, internal_review_status),
                is_service_invoice = COALESCE($2, is_service_invoice),
                deductible = COALESCE($3, deductible)
            WHERE id = ANY($4::int[])
            RETURNING id
        `, [
            nextStatus,
            b.is_service_invoice !== undefined ? Boolean(b.is_service_invoice) : null,
            b.deductible !== undefined ? Boolean(b.deductible) : null,
            ids
        ]);
        res.json({
            success: true,
            updated_count: r.rows.length,
            message: `✅ Đã cập nhật hàng loạt ${r.rows.length} hóa đơn!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8.3 Đối chiếu chéo Bảng kê Excel Tổng cục Thuế <-> ERP
router.post('/cross-check-gdt', (req, res, next) => {
    uploadExcel.single('file')(req, res, (err) => {
        if (err) return res.status(400).json({ success: false, error: err.message });
        next();
    });
}, async (req, res) => {
    if (!req.file) return res.status(400).json({ success: false, error: 'Vui lòng chọn tệp Excel xuất từ Tổng cục Thuế!' });
    try {
        await ensureInputInvoiceSchema();
        const expRes = await pool.query(`
            SELECT id, expense_date, invoice_symbol, invoice_no, vendor_name, vendor_tax_code,
                   amount_before_tax, vat_amount, total_amount, deductible, gdt_status, source_type, is_import_vat
            FROM expenses
            WHERE COALESCE(has_invoice, false) = true OR COALESCE(is_import_vat, false) = true
        `);
        const report = invoiceAuditTools.crossCheckGdtExcelAgainstErp(req.file.buffer, expRes.rows);
        res.json({ success: true, data: report });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// 8.4 Áp dụng xử lý sau đối chiếu TCT (Nhập bù HĐ thiếu + Khóa khấu trừ VAT các HĐ đã bị Hủy/Thay thế)
router.post('/cross-check-apply', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const b = req.body || {};
        const importMissing = Array.isArray(b.import_missing) ? b.import_missing : [];
        const lockRisk = Array.isArray(b.lock_risk_ids) ? b.lock_risk_ids : [];

        let importedCount = 0;
        let lockedCount = 0;

        for (const item of importMissing) {
            if (!item || !item.invoice_no) continue;
            const dup = await findExistingExpense({
                vendorMst: item.vendor_tax_code,
                invSymbol: item.invoice_symbol,
                invNo: item.invoice_no
            });
            if (dup) continue;
            await pool.query(`
                INSERT INTO expenses (
                    expense_date, category, description, vendor_name, vendor_tax_code, vendor_address,
                    has_invoice, invoice_form, invoice_symbol, invoice_no,
                    amount_before_tax, vat_rate, vat_amount, total_amount,
                    deductible, payment_type, has_unc,
                    source_type, gdt_status, cqt_code, tax_status, is_pos_invoice
                ) VALUES (
                    $1, 'Nhập Hàng Hóa & Vật Tư', $2, $3, $4, $5,
                    true, $6, $7, $8,
                    $9, $10, $11, $12,
                    $13, 'BANK', false,
                    'EXCEL_IMPORT', $14, $15, 'CO_HOA_DON', $16
                )
            `, [
                item.expense_date, item.description || `HĐĐT ${item.invoice_symbol || ''} #${item.invoice_no}`,
                item.vendor_name || 'Nhà Cung Cấp (TCT)', item.vendor_tax_code || '', item.vendor_address || '',
                item.invoice_form || '1', item.invoice_symbol || '', item.invoice_no,
                Math.round(Number(item.amount_before_tax) || 0), Math.round(Number(item.vat_rate) || 0),
                Math.round(Number(item.vat_amount) || 0), Math.round(Number(item.total_amount) || 0),
                item.deductible !== false, item.gdt_status || 'Nhập bù đối chiếu TCT', item.cqt_code || '',
                Boolean(/^\d?[CK]\d{2}M/i.test(String(item.invoice_symbol || '')))
            ]);
            importedCount++;
        }

        for (const risk of lockRisk) {
            const eid = parseInt(risk?.expense_id || risk, 10);
            if (!Number.isFinite(eid) || eid <= 0) continue;
            const statusText = String(risk?.gdt_status || 'Đã bị hủy / thay thế (TCT)').slice(0, 80);
            const r = await pool.query(`
                UPDATE expenses
                SET deductible = false,
                    gdt_status = $1,
                    internal_review_status = 'INVALID'
                WHERE id = $2
                RETURNING id
            `, [statusText, eid]);
            if (r.rows.length) lockedCount++;
        }

        res.json({
            success: true,
            imported_count: importedCount,
            locked_count: lockedCount,
            message: `✅ Đã xử lý đối chiếu TCT: nhập bù ${importedCount} HĐ còn thiếu, khóa khấu trừ ${lockedCount} HĐ bị Hủy/Thay thế!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8.5 Kiểm tra tính hợp lệ & Rủi ro thuế toàn kỳ
router.get('/validity-audit', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const { where, params } = buildInputInvoiceQueryWhere(req.query);
        const [expRes, myMst] = await Promise.all([
            pool.query(`SELECT * FROM expenses WHERE ${where.join(' AND ')} ORDER BY expense_date DESC, id DESC`, params),
            getMyCompanyTaxCode()
        ]);
        const audit = invoiceAuditTools.runInvoiceValidityAudit(expRes.rows, myMst);
        res.json({ success: true, data: { ...audit, my_mst: myMst } });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8.6 Xuất Excel đa chuẩn kế toán (MISA SME/AMIS | FAST Accounting | Bảng kê 01-2/GTGT)
router.get('/export-excel', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const { where, params } = buildInputInvoiceQueryWhere(req.query);
        const expRes = await pool.query(`SELECT * FROM expenses WHERE ${where.join(' AND ')} ORDER BY expense_date ASC, id ASC LIMIT 2000`, params);
        const preset = String(req.query.preset || 'SUMMARY').toUpperCase();
        const buf = invoiceAuditTools.buildAccountingExcelBuffer(expRes.rows, {
            preset,
            descPrefix: String(req.query.prefix || ''),
            itemMode: String(req.query.item_mode || 'FIRST').toUpperCase(),
            debitAccount: String(req.query.debit_account || '1561').trim() || '1561',
            serviceDebitAccount: String(req.query.service_debit_account || '6427').trim() || '6427',
            creditAccount: String(req.query.credit_account || '331').trim() || '331',
            vatAccount: String(req.query.vat_account || '1331').trim() || '1331'
        });
        const periodTag = String(req.query.period || 'ALL').replace(/[^A-Za-z0-9_-]/g, '');
        const fname = `SUNGO_HoaDonDauVao_${preset}_${periodTag}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
        res.send(buf);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8.7 In Đóng Cuốn AIO.PDF (Gộp tối đa 250 HĐ vào 1 bộ HTML in/Lưu PDF có bìa mục lục)
router.get('/export-aio', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const { where, params } = buildInputInvoiceQueryWhere(req.query);
        const limit = Math.min(250, Math.max(1, parseInt(req.query.limit, 10) || 200));
        const [expRes, companyInfo] = await Promise.all([
            pool.query(`SELECT * FROM expenses WHERE ${where.join(' AND ')} ORDER BY expense_date ASC, id ASC LIMIT ${limit}`, params),
            getCompanyProfileSettings()
        ]);
        const periodLabel = String(req.query.period || 'Tất cả thời gian');
        const html = invoiceAuditTools.buildAioPrintableBookHtml(expRes.rows, companyInfo, periodLabel);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
    } catch (err) {
        res.status(500).send(`<h3>Lỗi tạo bộ in AIO.PDF: ${escapePrintHtml(err.message)}</h3>`);
    }
});

// 8.8 Tra cứu tình trạng 1 MST doanh nghiệp (và đồng bộ vào expenses + suppliers)
router.get('/mst-lookup/:mst', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const mst = mstLookup.cleanMst(req.params.mst);
        const force = String(req.query.force || '') === '1' || String(req.query.force || '').toLowerCase() === 'true';
        const batch = await mstLookup.checkAndSyncTaxCodes(pool, [mst], { force, maxFresh: 1 });
        res.json({ success: true, data: batch.results[0] || null });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8.9 Quét hàng loạt tình trạng MST Nhà Cung Cấp trong kỳ & Cảnh báo DN rủi ro (kèm hàng hóa chủ lực + NSX/Hãng)
router.post('/mst-check-batch', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const b = req.body || {};
        const { where, params } = buildInputInvoiceQueryWhere(b);
        const expRowsRes = await pool.query(`
            SELECT id, expense_date, vendor_name, vendor_tax_code, vendor_address,
                   amount_before_tax, total_amount, description, items_snapshot, vendor_mst_status
            FROM expenses
            WHERE ${where.join(' AND ')} AND COALESCE(TRIM(vendor_tax_code), '') <> ''
            ORDER BY expense_date DESC
        `, params);
        const summaryMap = vendorSourcingIntel.buildVendorSummaryMapFromExpenses(expRowsRes.rows);

        let mstList = Array.isArray(b.msts) ? b.msts : [];
        if (!mstList.length) {
            // Ưu tiên sắp xếp theo tổng giá trị hóa đơn lớn nhất trước để NCC trọng yếu được kiểm tra đầu tiên
            mstList = [...summaryMap.values()]
                .sort((a, b2) => b2.total_spend - a.total_spend)
                .slice(0, 150)
                .map(x => x.tax_code);
        }
        const report = await mstLookup.checkAndSyncTaxCodes(pool, mstList, {
            force: Boolean(b.force),
            maxFresh: Math.min(20, Math.max(1, parseInt(b.max_fresh, 10) || 10))
        });

        // Gắn thông tin tên công ty ERP, tổng chi tiêu, số HĐ & mặt hàng chủ lực vào từng dòng MST (không bao giờ trống '—')
        report.results = (report.results || []).map(item => {
            const sum = summaryMap.get(item.tax_code) || null;
            return {
                ...item,
                company_name: item.company_name || sum?.erp_vendor_name || '',
                address: item.address || sum?.erp_address || '',
                invoice_count: sum?.invoice_count || 0,
                total_spend: sum?.total_spend || 0,
                last_invoice_date: sum?.last_invoice_date || '',
                top_products: sum?.top_products || [],
                detected_brands: sum?.detected_brands || [],
                detected_manufacturers: sum?.detected_manufacturers || [],
                product_groups: sum?.product_groups || []
            };
        });

        const pendingNote = report.pending_count > 0
            ? ` (${report.pending_count} MST chờ đợt kế tiếp do giới hạn tần suất miễn phí VietQR)`
            : '';
        res.json({
            success: true,
            data: report,
            message: `✅ Đã xác minh ${report.checked_count}/${report.total_msts} MST NCC: ${report.active_count} đang hoạt động, ${report.risk_count} cảnh báo RỦI RO${pendingNote}!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8.9b Xem nhanh toàn bộ hàng hóa đã mua từ 1 MST, so sánh giá nội bộ & truy nguồn công ty gốc nhập khẩu
router.get('/mst-vendor-intel/:mst', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const mst = mstLookup.cleanMst(req.params.mst);
        if (!mst) return res.status(400).json({ success: false, error: 'Thiếu Mã Số Thuế cần xem!' });

        const hqDb = pool.hq || pool;
        const [allExpRes, supRes, cacheRes] = await Promise.all([
            pool.query(`
                SELECT id, expense_date, invoice_symbol, invoice_no, vendor_name, vendor_tax_code, vendor_address,
                       amount_before_tax, vat_amount, total_amount, deductible, has_unc, po_code,
                       description, items_snapshot, vendor_mst_status
                FROM expenses
                WHERE COALESCE(has_invoice, false) = true
                ORDER BY expense_date DESC
            `),
            pool.query(`
                SELECT * FROM suppliers
                WHERE REGEXP_REPLACE(COALESCE(tax_code, ''), '[^0-9-]', '', 'g') = $1
                LIMIT 1
            `, [mst]).catch(() => ({ rows: [] })),
            hqDb.query(`SELECT * FROM mst_lookup_cache WHERE tax_code = $1 LIMIT 1`, [mst]).catch(() => ({ rows: [] }))
        ]);

        const intel = vendorSourcingIntel.buildVendorSourcingIntel(
            mst,
            allExpRes.rows,
            supRes.rows[0] || null,
            cacheRes.rows[0] || null
        );
        res.json({ success: true, data: intel });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8.10 Bóc bổ sung ngày ký + mã tra cứu + trang tải PDF gốc từ tệp XML đã lưu
router.post('/extract-xml-meta', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const limit = Math.min(700, Math.max(10, parseInt(req.body?.limit, 10) || 300));
        const r = await pool.query(`
            SELECT id, invoice_symbol, xml_file_url, signing_date, lookup_code, lookup_url, is_pos_invoice
            FROM expenses
            WHERE COALESCE(xml_file_url, '') <> ''
              AND (COALESCE(signing_date, '') = '' OR COALESCE(lookup_code, '') = '' OR COALESCE(lookup_url, '') = '')
            ORDER BY id DESC
            LIMIT $1
        `, [limit]);

        let scanned = 0;
        let updated = 0;
        let foundSigning = 0;
        let foundLookupCode = 0;
        let foundLookupUrl = 0;

        const CONCURRENCY = 8;
        for (let i = 0; i < r.rows.length; i += CONCURRENCY) {
            const batch = r.rows.slice(i, i + CONCURRENCY);
            await Promise.all(batch.map(async (row) => {
                scanned++;
                const buf = await readStoredFileBuffer(row.xml_file_url);
                if (!buf) return;
                const meta = gdtInvoiceService.extractXmlExtraMetadata(buf.toString('utf8'), row.invoice_symbol || '');
                const nextSign = (!row.signing_date && meta.signing_date) ? meta.signing_date : '';
                const nextCode = (!row.lookup_code && meta.lookup_code) ? meta.lookup_code : '';
                const nextUrl = (!row.lookup_url && meta.lookup_url) ? meta.lookup_url : '';
                const nextPos = (!row.is_pos_invoice && meta.is_pos_invoice);

                if (nextSign || nextCode || nextUrl || nextPos) {
                    await pool.query(`
                        UPDATE expenses
                        SET signing_date = COALESCE(NULLIF($1, ''), signing_date),
                            lookup_code = COALESCE(NULLIF($2, ''), lookup_code),
                            lookup_url = COALESCE(NULLIF($3, ''), lookup_url),
                            is_pos_invoice = CASE WHEN $4 THEN true ELSE COALESCE(is_pos_invoice, false) END
                        WHERE id = $5
                    `, [nextSign, nextCode, nextUrl, nextPos, row.id]);
                    updated++;
                    if (nextSign) foundSigning++;
                    if (nextCode) foundLookupCode++;
                    if (nextUrl) foundLookupUrl++;
                }
            }));
        }

        res.json({
            success: true,
            data: { scanned, updated, found_signing: foundSigning, found_lookup_code: foundLookupCode, found_lookup_url: foundLookupUrl },
            message: `✅ Đã quét ${scanned} tệp XML: cập nhật ${updated} HĐ (${foundSigning} ngày ký, ${foundLookupCode} mã tra cứu, ${foundLookupUrl} cổng tải PDF NCC)!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8.11 Nhập Sao kê Ngân hàng (Excel/CSV) -> AI đối chiếu tự ghép UNC (xem trước)
router.post('/bank-statement/preview', (req, res, next) => {
    uploadExcel.single('file')(req, res, (err) => {
        if (err) return res.status(400).json({ success: false, error: err.message });
        next();
    });
}, async (req, res) => {
    if (!req.file) return res.status(400).json({ success: false, error: 'Vui lòng chọn tệp Sao kê ngân hàng (.xlsx, .xls hoặc .csv)!' });
    try {
        await ensureInputInvoiceSchema();
        const txs = bankStatementMatch.parseBankStatementBuffer(req.file.buffer);
        const expRes = await pool.query(`
            SELECT id, expense_date, invoice_symbol, invoice_no, vendor_name, vendor_tax_code, total_amount, has_unc, unc_ref
            FROM expenses
            WHERE COALESCE(has_invoice, false) = true
              AND COALESCE(has_unc, false) = false
              AND COALESCE(deductible, true) = true
              AND COALESCE(total_amount, 0) > 0
            ORDER BY expense_date DESC
            LIMIT 1500
        `);
        const result = bankStatementMatch.matchBankStatementWithInvoices(txs, expRes.rows);
        res.json({
            success: true,
            data: {
                ...result,
                unlinked_unc_checked: expRes.rows.length
            },
            message: `✨ Đọc được ${result.total_debit_txs} giao dịch CHI trên sao kê — AI tìm thấy ${result.matched_count} hóa đơn khớp UNC!`
        });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// 8.12 Áp dụng gán UNC hàng loạt từ kết quả khớp Sao kê Ngân hàng
router.post('/bank-statement/apply', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const matches = Array.isArray(req.body?.matches) ? req.body.matches : [];
        if (!matches.length) return res.status(400).json({ success: false, error: 'Chưa chọn cặp hóa đơn — UNC nào để áp dụng!' });

        let applied = 0;
        for (const m of matches) {
            const eid = parseInt(m.expense_id, 10);
            if (!Number.isFinite(eid) || eid <= 0) continue;
            const refStr = String(m.unc_ref || m.tx_ref || '').trim();
            const dtStr = String(m.tx_date || '').trim();
            const uncLabel = [refStr, dtStr ? `(${fmtDateVn(dtStr)})` : ''].filter(Boolean).join(' ').slice(0, 120) || 'UNC-SAO-KE';
            const r = await pool.query(`
                UPDATE expenses
                SET has_unc = true,
                    payment_type = 'BANK',
                    unc_ref = $1
                WHERE id = $2
                RETURNING id
            `, [uncLabel, eid]);
            if (r.rows.length) applied++;
        }

        res.json({
            success: true,
            applied_count: applied,
            message: `✅ Đã gán chứng từ UNC ngân hàng cho ${applied} hóa đơn đầu vào!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 9. BÀN XỬ LÝ "PO NỢ CHỨNG TỪ" (1-1, 1-N, N-1, M-N), ĐỒNG BỘ 2 CHIỀU DOCS,
//    GOM CHI PHÍ VẬN HÀNH (OPEX) & KIỂM SOÁT / HOÀN TÁC ĐƠN NỘI SUY
// =========================================================================

// 9.1 Tải toàn bộ dữ liệu bàn làm việc PO Nợ Chứng Từ
router.get('/po-debt-workbench', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const learnedAliases = await loadLearnedItemAliases();
        const data = await poInvoiceSync.buildPoDebtWorkbench(pool, learnedAliases);
        res.json({ success: true, data });
    } catch (err) {
        console.error('[InputInvoices GET /po-debt-workbench] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 9.2 Ghép nhóm linh hoạt M Hóa đơn ↔ N PO (hỗ trợ 1-1, 1-N gộp PO, N-1 tách HĐ, M-N gộp chéo!)
router.post('/po-debt/link-group', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const b = req.body || {};
        const expIds = [...new Set((Array.isArray(b.expense_ids) ? b.expense_ids : []).map(x => parseInt(x, 10)).filter(n => Number.isFinite(n) && n > 0))];
        const poIds = [...new Set((Array.isArray(b.purchase_ids) ? b.purchase_ids : []).map(x => parseInt(x, 10)).filter(n => Number.isFinite(n) && n > 0))];
        if (!expIds.length || !poIds.length) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn ít nhất 1 Hóa đơn và 1 Đơn Mua Hàng (PO) để ghép!' });
        }

        const [expRows, poRows] = await Promise.all([
            pool.query(`SELECT id, invoice_symbol, invoice_no, total_amount FROM expenses WHERE id = ANY($1::int[])`, [expIds]),
            pool.query(`SELECT id, po_code, items_amount, total_amount FROM purchases WHERE id = ANY($1::int[])`, [poIds])
        ]);
        if (!expRows.rows.length || !poRows.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy Hóa đơn hoặc PO đã chọn!' });
        }

        const actor = req.user?.full_name || req.user?.username || 'KeToan';
        const kindLabel = expRows.rows.length === 1 && poRows.rows.length === 1
            ? '1-1'
            : (expRows.rows.length === 1 ? `1 HĐ gộp ${poRows.rows.length} PO` : (poRows.rows.length === 1 ? `${expRows.rows.length} HĐ tách 1 PO` : `Nhóm chéo ${expRows.rows.length} HĐ ↔ ${poRows.rows.length} PO`));

        const totalPoSum = poRows.rows.reduce((s, p) => s + Math.round(parseFloat(p.items_amount || p.total_amount) || 0), 0) || 1;
        let linksCreated = 0;

        for (const e of expRows.rows) {
            const eAmt = Math.round(parseFloat(e.total_amount) || 0);
            for (const p of poRows.rows) {
                const pAmt = Math.round(parseFloat(p.items_amount || p.total_amount) || 0);
                const alloc = poRows.rows.length === 1
                    ? eAmt
                    : Math.round(eAmt * (pAmt / totalPoSum));
                await pool.query(`
                    INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, notes, linked_by)
                    VALUES ($1, 'PURCHASE', $2, $3, $4, $5, $6)
                    ON CONFLICT (expense_id, target_type, target_id)
                    DO UPDATE SET allocated_amount = EXCLUDED.allocated_amount, notes = EXCLUDED.notes
                `, [Number(e.id), Number(p.id), p.po_code || `PO-${p.id}`, alloc, kindLabel, actor]);
                linksCreated++;
            }
            await recomputeExpenseLinkState(Number(e.id));
            await supplierAiSync.syncSupplierFromLinkedExpense(pool, Number(e.id), actor).catch(() => {});
        }

        // Đồng bộ chứng từ XML/PDF sang purchases.docs.invoice cho tất cả PO vừa ghép!
        const docSync = await poInvoiceSync.syncPurchaseInvoiceDocs(pool, poIds).catch(() => ({ updated_pos: 0 }));

        res.json({
            success: true,
            links_created: linksCreated,
            synced_pos: docSync.updated_pos || 0,
            message: `✅ Đã ghép thành công ${kindLabel} (${expRows.rows.length} HĐ ↔ ${poRows.rows.length} PO) & đồng bộ chứng từ sang Quản Lý Mua Hàng!`
        });
    } catch (err) {
        console.error('[InputInvoices POST /po-debt/link-group] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 9.3 Đồng bộ 1 lần toàn bộ tệp XML/PDF/thẻ HĐ VAT đã liên kết sang `purchases.docs.invoice`
router.post('/po-debt/sync-all-docs', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const result = await poInvoiceSync.syncPurchaseInvoiceDocs(pool, null);
        res.json({
            success: true,
            data: result,
            message: `✅ Đã đồng bộ chứng từ hóa đơn VAT sang ${result.updated_pos} Đơn Mua Hàng (kiểm tra ${result.checked_pos} PO, ${result.synced_links} chứng từ)!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 9.4 Gom nhanh các hóa đơn dịch vụ / vận chuyển / quảng cáo sang Chi Phí Vận Hành (OPEX)
router.post('/po-debt/batch-opex', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const ids = [...new Set((Array.isArray(req.body?.expense_ids) ? req.body.expense_ids : []).map(x => parseInt(x, 10)).filter(n => Number.isFinite(n) && n > 0))];
        if (!ids.length) return res.status(400).json({ success: false, error: 'Chưa chọn hóa đơn Chi phí vận hành nào!' });

        const r = await pool.query(`
            UPDATE expenses
            SET link_status = 'OPERATING_EXPENSE',
                reconcile_status = 'MATCHED'
            WHERE id = ANY($1::int[])
              AND COALESCE(link_status, 'UNLINKED') = 'UNLINKED'
            RETURNING id
        `, [ids]);

        res.json({
            success: true,
            updated_count: r.rows.length,
            message: `✅ Đã phân loại ${r.rows.length} hóa đơn sang Chi Phí Vận Hành (không tạo PO thừa)!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 9.5 Hoàn tác / Xóa Đơn Nội Suy (PO-HIST / PO-NS) — tùy chọn gộp thẳng hóa đơn của nó sang PO thật!
router.post('/inferred-po/undo', async (req, res) => {
    try {
        await ensureInputInvoiceSchema();
        const poId = parseInt(req.body?.purchase_id, 10);
        const mergeTargetId = req.body?.merge_into_purchase_id ? parseInt(req.body.merge_into_purchase_id, 10) : null;
        if (!poId) return res.status(400).json({ success: false, error: 'Thiếu ID Đơn Nội Suy cần hoàn tác!' });

        const poRes = await pool.query(`SELECT * FROM purchases WHERE id = $1 LIMIT 1`, [poId]);
        if (!poRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy Đơn Mua Hàng!' });
        const po = poRes.rows[0];
        if (!poInvoiceSync.isInferredPoRow(po)) {
            return res.status(400).json({ success: false, error: `Đơn ${po.po_code} là PO thật (không phải Đơn Nội Suy) nên không thể hoàn tác tại đây!` });
        }

        const linkedRes = await pool.query(
            `SELECT expense_id, allocated_amount FROM input_invoice_links WHERE target_type = 'PURCHASE' AND target_id = $1`,
            [poId]
        );
        const expIds = linkedRes.rows.map(r => Number(r.expense_id));
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        await pool.query(`DELETE FROM input_invoice_links WHERE target_type = 'PURCHASE' AND target_id = $1`, [poId]);

        let mergedCode = '';
        if (mergeTargetId && mergeTargetId !== poId) {
            const targetRes = await pool.query(`SELECT id, po_code FROM purchases WHERE id = $1 LIMIT 1`, [mergeTargetId]);
            if (targetRes.rows.length) {
                mergedCode = targetRes.rows[0].po_code || `PO-${mergeTargetId}`;
                for (const row of linkedRes.rows) {
                    await pool.query(`
                        INSERT INTO input_invoice_links (expense_id, target_type, target_id, target_code, allocated_amount, notes, linked_by)
                        VALUES ($1, 'PURCHASE', $2, $3, $4, $5, $6)
                        ON CONFLICT (expense_id, target_type, target_id) DO NOTHING
                    `, [Number(row.expense_id), mergeTargetId, mergedCode, Number(row.allocated_amount) || 0, `Chuyển từ Đơn Nội Suy ${po.po_code}`, actor]);
                }
                await poInvoiceSync.syncPurchaseInvoiceDocs(pool, [mergeTargetId]).catch(() => {});
            }
        }

        // Xóa PO Nội Suy đã hoàn tác
        await pool.query(`DELETE FROM purchases WHERE id = $1`, [poId]);

        for (const eid of expIds) {
            await recomputeExpenseLinkState(eid);
        }

        res.json({
            success: true,
            deleted_po_code: po.po_code,
            returned_invoices_count: expIds.length,
            merged_into_po_code: mergedCode,
            message: mergedCode
                ? `✅ Đã xóa Đơn Nội Suy ${po.po_code} & chuyển ${expIds.length} hóa đơn sang PO thật ${mergedCode}!`
                : `✅ Đã hoàn tác & xóa Đơn Nội Suy ${po.po_code} (trả ${expIds.length} hóa đơn về trạng thái Chưa liên kết)!`
        });
    } catch (err) {
        console.error('[InputInvoices POST /inferred-po/undo] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
