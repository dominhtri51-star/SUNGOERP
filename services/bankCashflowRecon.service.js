const pool = require('../config/database');
const { normVn } = require('./bankStatementParser.service');

// =========================================================================
// ENGINE SO KHỚP DÒNG TIỀN 2 CHIỀU TỪ SỔ PHỤ NGÂN HÀNG (TECHCOMBANK & MỌI NH)
// 1. CHIỀU CHI RA (OUT / Nợ):
//    - Khớp Nhà Cung Cấp (TK 331) + kiểm tra đã lập Phiếu Chi NCC (`supplier_payments`) chưa
//    - Tính chính xác: Tổng mua PO đã nhập kho vs Đã chi ERP vs Thực chi Sao kê NH -> Còn thiếu thực tế!
//    - Khớp Hóa đơn Đầu Vào (`expenses`) để gắn chứng từ UNC (`has_unc`, `unc_ref`)
//    - Tự tách: Rút nội bộ / Chuyển khoản nội bộ / Quảng cáo thẻ Facebook-Google / Phí ngân hàng
// 2. CHIỀU THU VÀO (IN / Có):
//    - Tự trích xuất mã đơn hàng trực tiếp từ diễn giải (`DH-5727534068`, `DH3236585673`, `DHKTD2611020012`...)
//    - Khớp tên khách hàng / công ty / CRM VAT profile (xử lý cả lỗi tách chữ PDF như `S OLARSUN`)
//    - Đối chiếu Hóa đơn bán ra VAT (`invoices` + `order_invoice_links`)
//    - Radar cảnh báo thuế: Liệt kê chính xác các khoản ĐÃ THU TIỀN VÀO TK CÔNG TY NHƯNG CHƯA XUẤT HÓA ĐƠN VAT!
// =========================================================================

const schemaReadyByKey = new Set();

function getDbKey(db) {
    try {
        const target = (db && typeof db.getCompanyContext === 'function') ? db : pool;
        const ctx = target && typeof target.getCompanyContext === 'function' ? target.getCompanyContext() : null;
        if (ctx && (ctx.dbName || ctx.db_name || ctx.code)) {
            return String(ctx.dbName || ctx.db_name || ctx.code);
        }
    } catch (_) {}
    return 'HQ';
}

async function ensureBankReconSchema(db = pool) {
    const key = getDbKey(db);
    if (schemaReadyByKey.has(key)) return;

    await db.query(`
        CREATE TABLE IF NOT EXISTS bank_statement_batches (
            id SERIAL PRIMARY KEY,
            batch_code VARCHAR(80) NOT NULL,
            bank_name VARCHAR(120) DEFAULT 'Techcombank',
            account_no VARCHAR(64) DEFAULT '',
            period_label VARCHAR(40) DEFAULT '',
            date_from DATE,
            date_to DATE,
            source_format VARCHAR(20) DEFAULT 'PDF',
            file_name TEXT DEFAULT '',
            opening_balance NUMERIC(18,2),
            closing_balance NUMERIC(18,2),
            total_credit NUMERIC(18,2) DEFAULT 0,
            total_debit NUMERIC(18,2) DEFAULT 0,
            total_fee_tax NUMERIC(18,2) DEFAULT 0,
            tx_count INT DEFAULT 0,
            inserted_count INT DEFAULT 0,
            duplicate_count INT DEFAULT 0,
            balance_verified BOOLEAN DEFAULT false,
            uploaded_by VARCHAR(120) DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS bank_transactions (
            id SERIAL PRIMARY KEY,
            batch_id INT REFERENCES bank_statement_batches(id) ON DELETE CASCADE,
            bank_name VARCHAR(120) DEFAULT 'Techcombank',
            account_no VARCHAR(64) DEFAULT '',
            tx_date DATE NOT NULL,
            tx_no VARCHAR(120) NOT NULL,
            direction VARCHAR(10) NOT NULL,
            amount NUMERIC(18,2) NOT NULL DEFAULT 0,
            fee_amount NUMERIC(18,2) DEFAULT 0,
            tax_amount NUMERIC(18,2) DEFAULT 0,
            balance_after NUMERIC(18,2),
            balance_ok BOOLEAN,
            remitter TEXT DEFAULT '',
            remitter_bank TEXT DEFAULT '',
            details TEXT DEFAULT '',
            row_index INT DEFAULT 0,
            category VARCHAR(40) DEFAULT 'UNCLASSIFIED',
            recon_status VARCHAR(30) DEFAULT 'UNMATCHED',
            vat_status VARCHAR(30) DEFAULT 'UNKNOWN',
            matched_supplier_id INT,
            matched_supplier_name TEXT DEFAULT '',
            matched_supplier_payment_id INT,
            matched_expense_id INT,
            matched_order_id INT,
            matched_order_code VARCHAR(80) DEFAULT '',
            matched_invoice_id INT,
            matched_invoice_no VARCHAR(80) DEFAULT '',
            matched_cash_tx_id INT,
            match_confidence INT DEFAULT 0,
            match_reason TEXT DEFAULT '',
            is_manual_override BOOLEAN DEFAULT false,
            notes TEXT DEFAULT '',
            matched_by VARCHAR(120) DEFAULT '',
            matched_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_tx_dedup
            ON bank_transactions (tx_no, tx_date, direction, amount);

        CREATE INDEX IF NOT EXISTS idx_bank_tx_date ON bank_transactions (tx_date DESC);
        CREATE INDEX IF NOT EXISTS idx_bank_tx_dir_status ON bank_transactions (direction, recon_status);
        CREATE INDEX IF NOT EXISTS idx_bank_tx_batch ON bank_transactions (batch_id);

        CREATE TABLE IF NOT EXISTS bank_tx_links (
            id SERIAL PRIMARY KEY,
            bank_tx_id INT NOT NULL REFERENCES bank_transactions(id) ON DELETE CASCADE,
            target_type VARCHAR(30) NOT NULL,
            target_id INT NOT NULL,
            target_code VARCHAR(100) DEFAULT '',
            allocated_amount NUMERIC(18,2) DEFAULT 0,
            notes TEXT DEFAULT '',
            created_by VARCHAR(120) DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (bank_tx_id, target_type, target_id)
        );

        CREATE TABLE IF NOT EXISTS bank_counterparty_rules (
            id SERIAL PRIMARY KEY,
            account_number VARCHAR(80) NOT NULL UNIQUE,
            account_name TEXT DEFAULT '',
            role_type VARCHAR(40) NOT NULL,
            linked_entity_id INT,
            linked_entity_name TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            created_by VARCHAR(120) DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
    `);

    // Bổ sung cột STK đối ứng & giờ giao dịch cho bảng đã tạo trước đó + cột UNC trên expenses
    await db.query(`
        ALTER TABLE bank_transactions ADD COLUMN IF NOT EXISTS remitter_account VARCHAR(80) DEFAULT '';
        ALTER TABLE bank_transactions ADD COLUMN IF NOT EXISTS tx_timestamp VARCHAR(40) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS invoice_symbol VARCHAR(50) DEFAULT '';
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS has_unc BOOLEAN DEFAULT false;
        ALTER TABLE expenses ADD COLUMN IF NOT EXISTS unc_ref VARCHAR(120) DEFAULT '';
    `).catch(() => {});

    schemaReadyByKey.add(key);
}

function fmtDateYmd(raw) {
    if (!raw) return '';
    if (raw instanceof Date && !isNaN(raw.getTime())) {
        return new Date(raw.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    }
    const m = String(raw).match(/(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : String(raw).slice(0, 10);
}

function compactAlphaNum(s) {
    return normVn(s).replace(/\s+/g, '');
}

function parseJsonSafe(v, fallback) {
    if (v === null || v === undefined) return fallback;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch (_) { return fallback; }
}

const ENTITY_STOPWORDS = new Set([
    'cong', 'ty', 'cty', 'tnhh', 'cp', 'co', 'phan', 'mtv', 'mot', 'thanh', 'vien',
    'tm', 'dv', 'sx', 'xnk', 'kt', 'cn', 'nl', 'xd', 'vt', 'dt', 'mt', 'tmdv', 'qc',
    'thuong', 'mai', 'dich', 'vu', 'san', 'xuat', 'dau', 'tu', 'phat', 'trien',
    'ky', 'thuat', 'cong', 'nghe', 'nang', 'luong', 'mat', 'troi', 'dien', 'giai', 'phap',
    'quoc', 'te', 'viet', 'nam', 'vn', 'group', 'corp', 'va', 'chi', 'nhanh', 'anh', 'chi',
    'chu', 'co', 'bac', 'em', 'ong', 'ba', 'khach', 'le', 'dai', 'ly', 'cua', 'hang', 'hkd',
    'company', 'limited', 'ltd', 'joint', 'stock', 'jsc', 'inc', 'llc', 'corporation'
]);

function decodeTreasuryTaxLabel(details) {
    const s = String(details || '').toUpperCase();
    const tmMatch = s.match(/TM[:\s]*(\d{4})/);
    const tm = tmMatch ? tmMatch[1] : '';
    const map = {
        '2863': 'Lệ phí Môn bài (TM 2863)',
        '2862': 'Lệ phí Môn bài bậc 1 (TM 2862)',
        '2864': 'Lệ phí Môn bài (TM 2864)',
        '1701': 'Thuế GTGT hàng sản xuất kinh doanh nội địa (TM 1701)',
        '1702': 'Thuế GTGT hàng nhập khẩu (TM 1702)',
        '1052': 'Thuế TNDN (TM 1052)',
        '1001': 'Thuế TNCN từ tiền lương tiền công (TM 1001)',
        '4911': 'Tiền chậm nộp thuế GTGT (TM 4911)',
        '4918': 'Tiền chậm nộp thuế TNDN (TM 4918)'
    };
    return map[tm] || (tm ? `Nộp thuế NSNN (Tiểu mục ${tm})` : 'Nộp thuế Kho bạc Nhà nước (NSNN)');
}

function cleanAccountKey(acc) {
    return String(acc || '').replace(/[^A-Za-z0-9]/g, '').trim().toUpperCase();
}

function isOwnerNameMatch(tx, ownerNames) {
    const remNorm = normVn(tx.remitter || '');
    const detNorm = normVn(tx.details || '');
    if (!remNorm && !detNorm) return false;
    for (const on of ownerNames) {
        const oNorm = normVn(on);
        if (oNorm.length < 5) continue;
        if (remNorm && (remNorm === oNorm || remNorm.includes(oNorm) || oNorm.includes(remNorm))) return true;
        if (detNorm && detNorm.includes(oNorm) && /\b(chuyen nop tien|chuyen|rut tien|tam ung|nop tien)\b/.test(detNorm)) return true;
    }
    return false;
}

const GENERIC_INDUSTRY_WORDS = new Set([
    'solar', 'energy', 'power', 'green', 'tech', 'electric', 'electrical',
    'battery', 'inverter', 'vietnam', 'trading', 'service', 'services',
    'import', 'export', 'logistics', 'transport', 'construction', 'engineering',
    'industrial', 'technology', 'solution', 'solutions', 'system', 'systems',
    'international', 'global', 'holding', 'holdings', 'investment'
]);

function extractDistinctTokens(name) {
    const rawWords = normVn(name).split(' ').filter(Boolean);
    const out = [];
    for (let i = 0; i < rawWords.length; i++) {
        const w = rawWords[i];
        if (ENTITY_STOPWORDS.has(w)) continue;
        if (w.length >= 2) {
            out.push(w);
        } else if (/^[a-z]$/.test(w)) {
            // Bỏ qua tiền tố xưng hô 'a' (Anh) / 'c' (Chị) đứng đầu tên (VD: "A Tuấn", "C Hoa")
            // nhưng GIỮ chữ cái phân biệt thương hiệu như "SOLAR E" hoặc "N.S.L"
            const isLeadingHonorific = i === 0 && (w === 'a' || w === 'c') && rawWords[i + 1] && rawWords[i + 1].length >= 2;
            if (!isLeadingHonorific) out.push(w);
        }
    }
    return out;
}

/**
 * Trích xuất tất cả mã đơn hàng SUNGO có trong diễn giải chuyển khoản:
 * - `TT DH- 5727534068` -> `DH5727534068`
 * - `TT DH3236585673` -> `DH3236585673`
 * - `TT DHKTD2611020012` -> `DHKTD2611020012`
 * - `DH-KTD-261104-0005` -> `DHKTD2611040005`
 */
function extractOrderCodeCandidates(details) {
    const raw = String(details || '').toUpperCase();
    const out = new Set();

    // 1. Mã dạng DH-KTD-261102-0012 hoặc DHKTD2611020012 (có thể có khoảng trắng tách từ do PDF wrap)
    const rxKtd = /DH[\s\-_]*([A-Z]{2,4})[\s\-_]*(\d{6})[\s\-_]*(\d{3,5})/g;
    let m;
    while ((m = rxKtd.exec(raw)) !== null) {
        out.add(`DH${m[1]}${m[2]}${m[3]}`);
    }

    // 2. Mã dạng DH-5727534068, DH- 5727534068, DH3236585673 (cho phép 1 dấu cách gãy dòng PDF trong dãy số!)
    const rxNum = /DH[\s\-_]*((?:\d[\s]?){8,12})\b/g;
    while ((m = rxNum.exec(raw)) !== null) {
        const digits = m[1].replace(/\s+/g, '');
        if (digits.length >= 8 && digits.length <= 12) {
            out.add(`DH${digits}`);
        }
    }

    // 3. Quét trên chuỗi bỏ toàn bộ khoảng trắng để chống gãy dòng PDF dạng `TT DH- 5\n727534068`
    const squashed = raw.replace(/[^A-Z0-9]/g, '');
    const rxSqKtd = /DH([A-Z]{2,4})(\d{10})/g;
    while ((m = rxSqKtd.exec(squashed)) !== null) {
        out.add(`DH${m[1]}${m[2]}`);
    }
    const rxSqNum = /DH(\d{9,11})/g;
    while ((m = rxSqNum.exec(squashed)) !== null) {
        out.add(`DH${m[1]}`);
    }

    return Array.from(out);
}

/**
 * Chấm điểm khớp tên đối tác / khách hàng / NCC giữa giao dịch ngân hàng và tên trong ERP
 * Xử lý cả khoảng trắng gãy dòng PDF (VD: `S OLARSUN` -> `solarsun`)
 * Tối ưu: Pre-compile & cache token/pattern theo tên mục tiêu, dùng kiểm tra ranh giới chuỗi thay vì new RegExp trong vòng lặp.
 */
const _compiledNameCache = new Map();
function precompileTargetName(targetName) {
    const key = String(targetName || '');
    const cached = _compiledNameCache.get(key);
    if (cached !== undefined) return cached;

    const normT = normVn(key);
    if (!normT || normT.length < 3) {
        if (_compiledNameCache.size < 8000) _compiledNameCache.set(key, null);
        return null;
    }
    const tokens = extractDistinctTokens(key);
    if (tokens.length === 0) {
        if (_compiledNameCache.size < 8000) _compiledNameCache.set(key, null);
        return null;
    }
    const brandCompact = tokens.join('');
    const hasSingleLetter = tokens.some(t => t.length === 1);
    const compiled = {
        tokens,
        tokenCount: tokens.length,
        brandCompact,
        brandPhrasePadded: ` ${tokens.join(' ')} `,
        brandCompactPadded: ` ${brandCompact} `,
        brandCheckable: brandCompact.length >= 5 && !GENERIC_INDUSTRY_WORDS.has(brandCompact),
        hasSingleLetter,
        tokenMeta: tokens.map(tok => ({
            tok,
            padded: ` ${tok} `,
            isGeneric: GENERIC_INDUSTRY_WORDS.has(tok),
            needBoundary: tok.length <= 2 || GENERIC_INDUSTRY_WORDS.has(tok),
            compactCheck: tok.length >= 4
        }))
    };
    if (_compiledNameCache.size >= 8000) _compiledNameCache.clear();
    _compiledNameCache.set(key, compiled);
    return compiled;
}

function scoreNameSimilarity(txTextNorm, txCompact, targetName, txPaddedOpt) {
    const pre = typeof targetName === 'object' && targetName !== null ? targetName : precompileTargetName(targetName);
    if (!pre) return { hit: false, score: 0, matched: [] };

    const txPadded = txPaddedOpt || ` ${txTextNorm} `;

    // 1. Khớp nguyên cụm thương hiệu không dấu
    if (pre.brandCheckable) {
        if (pre.hasSingleLetter) {
            if (txPadded.includes(pre.brandPhrasePadded) || txPadded.includes(pre.brandCompactPadded)) {
                return { hit: true, score: 44, matched: pre.tokens.slice(0, 3) };
            }
        } else if (txCompact.includes(pre.brandCompact)) {
            return { hit: true, score: 42, matched: pre.tokens.slice(0, 3) };
        }
    }

    // 2. Khớp từng token phân biệt (từ ngành chung như 'solar'/'energy' phải khớp ranh giới từ và KHÔNG được khớp đứng một mình)
    const hitTokens = [];
    let specificCount = 0;
    let hitLen = 0;
    for (let i = 0; i < pre.tokenMeta.length; i++) {
        const tm = pre.tokenMeta[i];
        const ok = tm.needBoundary
            ? txPadded.includes(tm.padded)
            : (txTextNorm.includes(tm.tok) || (tm.compactCheck && txCompact.includes(tm.tok)));
        if (ok) {
            hitTokens.push(tm.tok);
            hitLen += tm.tok.length;
            if (!tm.isGeneric) specificCount++;
        }
    }
    if (hitTokens.length === 0) return { hit: false, score: 0, matched: [] };

    const ratio = hitTokens.length / pre.tokenCount;

    if (hitTokens.length >= 2 && ratio >= 0.5 && (specificCount >= 1 || ratio === 1)) {
        return { hit: true, score: Math.min(40, 22 + hitTokens.length * 7), matched: hitTokens.slice(0, 3) };
    }
    if (pre.tokenCount === 1 && hitTokens.length === 1 && hitTokens[0].length >= 5 && specificCount === 1) {
        return { hit: true, score: 34, matched: hitTokens };
    }
    if (hitTokens.length >= 2 && specificCount >= 1 && hitLen >= 7) {
        return { hit: true, score: 28, matched: hitTokens.slice(0, 3) };
    }
    return { hit: false, score: 0, matched: [] };
}

function classifyOutQuick(tx, ownerNames = [], rule = null) {
    const combined = `${tx.remitter || ''} ${tx.details || ''}`;
    const norm = normVn(combined);
    const upper = combined.toUpperCase();
    const txNoUpper = String(tx.tx_no || '').toUpperCase();

    // 0. Quy tắc STK đã học ưu tiên tuyệt đối
    if (rule) {
        if (rule.role_type === 'OWNER_3388') {
            return { category: 'OWNER_DRAW_OUT', reason: `👔 Chủ DN rút tiền / Hoàn ứng TK 3388 (STK ${rule.account_number} · ${rule.linked_entity_name || tx.remitter})` };
        }
        if (rule.role_type === 'TAX_AUTHORITY') {
            return { category: 'TAX_NSNN', reason: `🏛️ ${decodeTreasuryTaxLabel(tx.details)}` };
        }
        if (rule.role_type === 'INTERNAL') {
            return { category: 'INTERNAL_TRANSFER', reason: `🔄 Chuyển khoản nội bộ (STK ${rule.account_number})` };
        }
    }

    // 1. Nộp thuế Kho bạc Nhà nước (NTDT+KB / KBNN / KHO BAC NHA NUOC)
    if (/KHO BAC NHA NUOC|KBNN|NTDT\+KB:|TKNS:7111/i.test(upper) || /\b(nop thue|kho bac nha nuoc|thue gtgt|thue tndn|thue tncn|le phi mon bai|bhxh|bao hiem xa hoi)\b/.test(norm)) {
        return { category: 'TAX_NSNN', reason: `🏛️ ${decodeTreasuryTaxLabel(tx.details)}` };
    }

    // 2. Phí ngân hàng thuần túy (VD: gói ICP Techcombank 100k + 10k VAT, phí SMS, phí quản lý TK)
    const amt = Math.round(parseFloat(tx.amount) || 0);
    const feeTax = Math.round((parseFloat(tx.fee_amount) || 0) + (parseFloat(tx.tax_amount) || 0));
    if (txNoUpper.includes('.ICP.')
        || (feeTax > 0 && Math.abs(amt - feeTax) <= 2)
        || /\b(phi quan ly|phi thuong nien|phi sms|phi duy tri|phi chuyen tien|thu phi|bank fee|account fee)\b/.test(norm)) {
        const vatPart = Math.round(parseFloat(tx.tax_amount) || 0);
        return {
            category: 'BANK_FEE',
            reason: `🏦 Phí dịch vụ ngân hàng${vatPart > 0 ? ` (gồm VAT NH được khấu trừ ${vatPart.toLocaleString('vi-VN')}đ)` : ''}`
        };
    }

    // 3. Thẻ tín dụng / Quảng cáo Facebook, Google, TikTok
    if (/FACEBK|FACEBOOK|META\s*PLATFORMS|GOOGLE\s*\*?ADS|TIKTOK|GD THE TREN INTERNET|THANH TOAN THE QUOC TE|DUBLIN IE/i.test(upper)) {
        return { category: 'OPEX_CARD_ADS', reason: 'Chi thẻ quốc tế / Quảng cáo trực tuyến' };
    }

    // 4. Chủ doanh nghiệp / Giám đốc rút tiền / hoàn ứng (TK 3388)
    const isOwner = isOwnerNameMatch(tx, ownerNames);
    if (isOwner && /\b(rut tien|chuyen khoan|hoan ung|tra no|chuyen tien)\b/.test(norm)) {
        return { category: 'OWNER_DRAW_OUT', reason: `👔 Chủ DN rút tiền / Công ty trả mượn TK 3388 (${tx.remitter || 'Chủ DN'})` };
    }
    if (/\b(chuyen khoan rut tien)\b/.test(norm)) {
        return { category: 'OWNER_DRAW_OUT', reason: `👔 Rút tiền từ TK công ty (${tx.remitter || 'Chủ DN'}) → Theo dõi TK 3388` };
    }

    // 5. Chuyển khoản nội bộ / Trả vay / Chi lương
    if (/\b(chuyen khoan noi bo|chuyen tien noi bo|chuyen quy|dieu chuyen von)\b/.test(norm)) {
        return { category: 'INTERNAL_TRANSFER', reason: 'Chuyển khoản nội bộ công ty' };
    }
    if (/\b(tra no vay|thu no goc|thu lai vay|thanh toan luong|chi luong|tam ung luong)\b/.test(norm)) {
        return { category: 'TAX_LOAN_PAYROLL', reason: 'Trả vay ngân hàng / Chi lương' };
    }

    return null;
}

function classifyInQuick(tx, ownerNames = [], rule = null) {
    const norm = normVn(`${tx.remitter || ''} ${tx.details || ''}`);
    if (rule) {
        if (rule.role_type === 'OWNER_3388') {
            return {
                category: 'OWNER_CAPITAL_IN',
                vat_status: 'NON_REVENUE',
                recon_status: 'MATCHED',
                reason: `👔 Chủ DN bơm vốn / Tạm ứng vào TK Công ty (TK 3388 · STK ${rule.account_number} · ${rule.linked_entity_name || tx.remitter})`
            };
        }
        if (rule.role_type === 'INTERNAL') {
            return {
                category: 'INTERNAL_IN',
                vat_status: 'NON_REVENUE',
                recon_status: 'IGNORED_INTERNAL',
                reason: `🔄 Chuyển khoản nội bộ (STK ${rule.account_number})`
            };
        }
    }

    if (/\b(tra lai|lai tien gui|lai khong ky han|interest)\b/.test(norm)) {
        return { category: 'BANK_INTEREST', vat_status: 'NON_REVENUE', recon_status: 'IGNORED_INTERNAL', reason: '🏦 Lãi tiền gửi ngân hàng (TK 515 — không thuộc doanh thu bán hàng)' };
    }

    // Nhận diện Giám đốc / Cổ đông bơm vốn / nộp tiền vào tài khoản Công ty (TK 3388)
    const isOwner = isOwnerNameMatch(tx, ownerNames);
    if (isOwner || /\b(chuyen nop tien|nop tien vao tk|bom von)\b/.test(norm)) {
        return {
            category: 'OWNER_CAPITAL_IN',
            vat_status: 'NON_REVENUE',
            recon_status: 'MATCHED',
            reason: `👔 Chủ DN bơm vốn / Cho công ty mượn tiền (TK 3388 · ${tx.remitter || 'Chủ DN'} — KHÔNG phải doanh thu bán hàng)`
        };
    }

    if (/\b(chuyen khoan noi bo|chuyen tien noi bo|nop tien mat|gop von|giai ngan|hoan thue|hoan phi|refund)\b/.test(norm)) {
        return { category: 'INTERNAL_IN', vat_status: 'NON_REVENUE', recon_status: 'IGNORED_INTERNAL', reason: 'Nộp quỹ nội bộ / Giải ngân / Hoàn tiền (không phải doanh thu)' };
    }
    return null;
}

const COMPLETED_ORDER_STATUSES = new Set([
    'COMPLETED', 'DELIVERED', 'DONE', 'HOÀN THÀNH', 'HOAN THANH', 'ĐÃ GIAO', 'DA GIAO', 'HOÀN TẤT'
]);

function isOrderCompleted(status) {
    const u = String(status || '').trim().toUpperCase();
    return COMPLETED_ORDER_STATUSES.has(u) || u.includes('HOÀN TẤT') || u.includes('HOÀN THÀNH') || u.includes('ĐÃ GIAO');
}

function isInvoiceIssued(status) {
    const u = String(status || '').trim().toUpperCase();
    return u === 'ISSUED' || u === 'ĐÃ PHÁT HÀNH' || u === 'DA PHAT HANH' || u === 'SIGNED';
}

/**
 * CHẠY SO KHỚP AI TOÀN BỘ GIAO DỊCH SỔ PHỤ NGÂN HÀNG (HOẶC THEO 1 BATCH / DANH SÁCH ID)
 * Không ghi đè các giao dịch kế toán đã chốt tay (`is_manual_override = true` hoặc `recon_status = 'MATCHED'`) trừ khi forceRescan = true
 */
async function runAutoReconciliation(db = pool, options = {}) {
    await ensureBankReconSchema(db);
    const batchId = options.batchId ? parseInt(options.batchId, 10) : null;
    const forceRescan = Boolean(options.forceRescan);

    const txWhere = [];
    const txParams = [];
    if (batchId) {
        txParams.push(batchId);
        txWhere.push(`batch_id = $${txParams.length}`);
    }
    if (!forceRescan) {
        txWhere.push(`COALESCE(is_manual_override, false) = false`);
        txWhere.push(`COALESCE(recon_status, 'UNMATCHED') NOT IN ('MATCHED')`);
    }

    const [
        txRes,
        supRes,
        spRes,
        expRes,
        orderRes,
        custRes,
        invRes,
        oilRes,
        cashRes,
        rulesRes,
        shRes,
        adminUsersRes
    ] = await Promise.all([
        db.query(`SELECT * FROM bank_transactions ${txWhere.length ? 'WHERE ' + txWhere.join(' AND ') : ''} ORDER BY tx_date ASC, id ASC`, txParams),
        db.query(`SELECT id, supplier_code, name, tax_code, phone, note FROM suppliers`).catch(() => ({ rows: [] })),
        db.query(`SELECT id, payment_code, supplier_id, supplier_name, amount, bank_account, bank_name, account_holder, note, status, created_at FROM supplier_payments WHERE status = 'Đã Thanh Toán' ORDER BY created_at DESC`).catch(() => ({ rows: [] })),
        db.query(`SELECT id, expense_date, vendor_name, vendor_tax_code, invoice_symbol, invoice_no, total_amount, has_unc, unc_ref, link_status FROM expenses WHERE has_invoice = true ORDER BY expense_date DESC`).catch(() => ({ rows: [] })),
        db.query(`SELECT id, order_code, customer_id, customer_name, recipient_name, customer_phone, total_amount, paid_amount, status, created_at FROM orders WHERE UPPER(COALESCE(status, '')) NOT IN ('CANCELLED', 'ĐÃ HỦY', 'HỦY', 'RETURNED') ORDER BY created_at DESC`).catch(() => ({ rows: [] })),
        db.query(`SELECT id, name, phone, vat_company, vat_taxcode, COALESCE(vat_profiles, '[]'::jsonb) AS vat_profiles FROM customers`).catch(() => ({ rows: [] })),
        db.query(`SELECT id, ref_type, ref_id, customer_name, company_name, tax_code, invoice_symbol, invoice_no, total_amount, vat_amount, status, issued_at, created_at FROM invoices ORDER BY COALESCE(issued_at, created_at) DESC`).catch(() => ({ rows: [] })),
        db.query(`SELECT order_id, order_code, invoice_id, allocated_amount FROM order_invoice_links`).catch(() => ({ rows: [] })),
        db.query(`SELECT id, code, type, target_name, amount, order_id, order_code, notes, created_at FROM cash_transactions ORDER BY created_at DESC LIMIT 3000`).catch(() => ({ rows: [] })),
        db.query(`SELECT * FROM bank_counterparty_rules`).catch(() => ({ rows: [] })),
        db.query(`SELECT full_name FROM shareholders WHERE COALESCE(full_name, '') <> ''`).catch(() => ({ rows: [] })),
        (pool.hq || db).query(`SELECT full_name FROM users WHERE UPPER(COALESCE(role, '')) IN ('ADMIN', 'DIRECTOR') AND COALESCE(full_name, '') <> ''`).catch(() => ({ rows: [] }))
    ]);

    const txs = txRes.rows || [];
    if (!txs.length) return { scanned: 0, matched_in: 0, matched_out: 0, missing_vat_in: 0, missing_erp_out: 0 };

    const ruleByAcc = new Map();
    for (const r of (rulesRes.rows || [])) {
        const k = cleanAccountKey(r.account_number);
        if (k) ruleByAcc.set(k, r);
    }

    // Danh sách tên Chủ doanh nghiệp / Cổ đông / Giám đốc để tự tách luồng TK 3388 (không nhầm với doanh thu bán hàng!)
    const ownerNames = [...new Set([
        ...(shRes.rows || []).map(r => r.full_name),
        ...(adminUsersRes.rows || []).map(r => r.full_name),
        ...(rulesRes.rows || []).filter(r => r.role_type === 'OWNER_3388').map(r => r.linked_entity_name || r.account_name),
        'Đỗ Minh Trí', 'Do Minh Tri'
    ].map(x => String(x || '').trim()).filter(x => x.length >= 5))];

    // Build fast indexes
    const suppliers = (supRes.rows || []).map(s => ({
        ...s,
        id: Number(s.id),
        tokens: extractDistinctTokens(s.name),
        compact: compactAlphaNum(s.name),
        tax_clean: String(s.tax_code || '').replace(/[^0-9]/g, '')
    }));

    // Bổ sung số tài khoản & chủ tài khoản từ lịch sử supplier_payments cho từng NCC
    const supExtraAccounts = new Map();
    for (const sp of (spRes.rows || [])) {
        const sid = Number(sp.supplier_id);
        if (!sid) continue;
        if (!supExtraAccounts.has(sid)) supExtraAccounts.set(sid, { accounts: new Set(), holders: new Set() });
        const acc = String(sp.bank_account || '').replace(/[^0-9]/g, '');
        if (acc.length >= 7) supExtraAccounts.get(sid).accounts.add(acc);
        if (sp.account_holder && sp.account_holder.trim().length >= 4) supExtraAccounts.get(sid).holders.add(sp.account_holder.trim());
    }

    const custMap = new Map();
    for (const c of (custRes.rows || [])) {
        const aliasNames = [c.name, c.vat_company].filter(Boolean);
        const profiles = parseJsonSafe(c.vat_profiles, []);
        if (Array.isArray(profiles)) {
            profiles.forEach(p => { if (p && p.company_name) aliasNames.push(p.company_name); });
        }
        custMap.set(Number(c.id), {
            ...c,
            alias_names: [...new Set(aliasNames.map(x => String(x).trim()).filter(Boolean))]
        });
    }

    const ordersByCompactCode = new Map();
    const orders = (orderRes.rows || []).map(o => {
        const cust = o.customer_id ? custMap.get(Number(o.customer_id)) : null;
        const names = [o.customer_name, o.recipient_name, ...(cust ? cust.alias_names : [])].filter(Boolean);
        const obj = {
            ...o,
            id: Number(o.id),
            total_amount: Math.round(parseFloat(o.total_amount) || 0),
            paid_amount: Math.round(parseFloat(o.paid_amount) || 0),
            order_date: fmtDateYmd(o.created_at),
            compact_code: String(o.order_code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase(),
            names: [...new Set(names.map(x => String(x).trim()).filter(Boolean))]
        };
        if (obj.compact_code) ordersByCompactCode.set(obj.compact_code, obj);
        return obj;
    });

    const issuedInvoices = (invRes.rows || [])
        .filter(inv => isInvoiceIssued(inv.status))
        .map(inv => ({
            ...inv,
            id: Number(inv.id),
            total_amount: Math.round(parseFloat(inv.total_amount) || 0),
            inv_date: fmtDateYmd(inv.issued_at || inv.created_at),
            ref_compact: String(inv.ref_id || '').replace(/[^A-Z0-9]/gi, '').toUpperCase(),
            names: [...new Set([inv.company_name, inv.customer_name].map(x => String(x || '').trim()).filter(Boolean))]
        }));

    // Map Order -> Linked Issued Invoices (qua ref_id hoặc order_invoice_links)
    const issuedInvById = new Map(issuedInvoices.map(i => [i.id, i]));
    const orderToIssuedInvs = new Map();
    const addOrdInv = (oid, inv) => {
        if (!oid || !inv) return;
        if (!orderToIssuedInvs.has(oid)) orderToIssuedInvs.set(oid, []);
        const arr = orderToIssuedInvs.get(oid);
        if (!arr.some(x => x.id === inv.id)) arr.push(inv);
    };
    for (const inv of issuedInvoices) {
        if (String(inv.ref_type || '').toUpperCase() === 'ORDER' && inv.ref_compact) {
            const o = ordersByCompactCode.get(inv.ref_compact);
            if (o) addOrdInv(o.id, inv);
        }
    }
    for (const link of (oilRes.rows || [])) {
        const inv = issuedInvById.get(Number(link.invoice_id));
        if (inv && link.order_id) addOrdInv(Number(link.order_id), inv);
    }

    const usedSpIds = new Set();
    const usedExpIds = new Set();

    // Lưu các sp_id đã được dùng bởi các tx đã chốt tay trước đó
    const lockedRes = await db.query(`SELECT matched_supplier_payment_id, matched_expense_id FROM bank_transactions WHERE recon_status = 'MATCHED'`).catch(() => ({ rows: [] }));
    for (const r of lockedRes.rows) {
        if (r.matched_supplier_payment_id) usedSpIds.add(Number(r.matched_supplier_payment_id));
        if (r.matched_expense_id) usedExpIds.add(Number(r.matched_expense_id));
    }

    let matchedIn = 0;
    let matchedOut = 0;
    let missingVatIn = 0;
    let missingErpOut = 0;

    for (const tx of txs) {
        const txDate = fmtDateYmd(tx.tx_date);
        const txMs = txDate ? new Date(`${txDate}T00:00:00Z`).getTime() : 0;
        const txAmt = Math.round(parseFloat(tx.amount) || 0);
        const txTextRaw = `${tx.remitter || ''} ${tx.details || ''}`;
        const txTextNorm = normVn(txTextRaw);
        const txCompact = compactAlphaNum(txTextRaw);
        const txUpper = txTextRaw.toUpperCase();
        const accKey = cleanAccountKey(tx.remitter_account);
        const accRule = accKey ? (ruleByAcc.get(accKey) || null) : null;

        // ============================================================
        // A. GIAO DỊCH CHI RA (OUT / Nợ) -> NCC 331 / CHỦ DN 3388 / THUẾ NSNN / OPEX
        // ============================================================
        if (tx.direction === 'OUT') {
            const quick = classifyOutQuick(tx, ownerNames, accRule);
            if (quick) {
                const isMatchedOrInternal = quick.category === 'INTERNAL_TRANSFER' || quick.category === 'BANK_FEE' || quick.category === 'OWNER_DRAW_OUT' || quick.category === 'TAX_NSNN';
                await db.query(`
                    UPDATE bank_transactions
                    SET category = $1, recon_status = $2, vat_status = 'N_A',
                        matched_supplier_id = NULL, matched_supplier_name = '',
                        matched_supplier_payment_id = NULL, matched_expense_id = NULL,
                        match_confidence = 97, match_reason = $3
                    WHERE id = $4
                `, [quick.category, isMatchedOrInternal ? 'MATCHED' : 'SUGGESTED', quick.reason, tx.id]);
                continue;
            }

            // 1. Tìm NCC khớp (ưu tiên quy tắc STK đã lưu -> bảng suppliers)
            let bestSup = null;
            let bestSupScore = 0;
            let bestSupReason = '';

            if (accRule && accRule.role_type === 'SUPPLIER_331' && accRule.linked_entity_id) {
                const foundS = suppliers.find(s => s.id === Number(accRule.linked_entity_id));
                if (foundS) {
                    bestSup = foundS;
                    bestSupScore = 100;
                    bestSupReason = `Khớp STK đã ghi nhớ (${accRule.account_number})`;
                }
            }

            if (!bestSup) {
                for (const s of suppliers) {
                    let sc = 0;
                    const reasons = [];
                    if (s.tax_clean.length >= 10 && txUpper.includes(s.tax_clean)) {
                        sc += 65;
                        reasons.push(`Khớp MST NCC ${s.tax_clean}`);
                    }
                    const extra = supExtraAccounts.get(s.id);
                    if (extra) {
                        for (const acc of extra.accounts) {
                            if ((accKey && accKey === acc) || txCompact.includes(acc)) {
                                sc += 80;
                                reasons.push(`Khớp STK NCC ${acc}`);
                                break;
                            }
                        }
                        for (const h of extra.holders) {
                            const hm = scoreNameSimilarity(txTextNorm, txCompact, h);
                            if (hm.hit) {
                                sc = Math.max(sc, hm.score + 20);
                                reasons.push(`Khớp chủ TK (${hm.matched.join(' ')})`);
                                break;
                            }
                        }
                    }
                    const nm = scoreNameSimilarity(txTextNorm, txCompact, s.name);
                    if (nm.hit) {
                        sc += nm.score + 18;
                        reasons.push(`Khớp tên NCC (${nm.matched.join(' ')})`);
                    }
                    if (sc > bestSupScore) {
                        bestSupScore = sc;
                        bestSup = s;
                        bestSupReason = reasons.join(' · ');
                    }
                }
            }

            // 2. Nếu khớp NCC -> tìm xem khoản CK này đã có Phiếu Chi NCC (`supplier_payments`) trên ERP chưa
            let matchedSp = null;
            if (bestSup && bestSupScore >= 45) {
                const supSps = (spRes.rows || []).filter(sp =>
                    !usedSpIds.has(Number(sp.id)) &&
                    (Number(sp.supplier_id) === bestSup.id || normVn(sp.supplier_name) === normVn(bestSup.name))
                );
                // Ưu tiên khớp tx_no trực tiếp trong note/code
                matchedSp = supSps.find(sp =>
                    tx.tx_no && tx.tx_no.length >= 6 &&
                    (`${sp.payment_code || ''} ${sp.note || ''}`).toUpperCase().includes(String(tx.tx_no).toUpperCase())
                );
                if (!matchedSp) {
                    let bestSpDiff = Infinity;
                    for (const sp of supSps) {
                        const spAmt = Math.round(parseFloat(sp.amount) || 0);
                        const amtDiff = Math.abs(spAmt - txAmt);
                        if (amtDiff > 2000 && amtDiff / Math.max(1, txAmt) > 0.002) continue;
                        const spDate = fmtDateYmd(sp.created_at);
                        const spMs = spDate ? new Date(`${spDate}T00:00:00Z`).getTime() : 0;
                        const dayDiff = (spMs && txMs) ? Math.abs((txMs - spMs) / 86400000) : 99;
                        if (dayDiff <= 10 && amtDiff + dayDiff * 100 < bestSpDiff) {
                            bestSpDiff = amtDiff + dayDiff * 100;
                            matchedSp = sp;
                        }
                    }
                }
                if (matchedSp) usedSpIds.add(Number(matchedSp.id));
            }

            // 3. Khớp Hóa đơn đầu vào (`expenses`) cho cả NCC vật tư lẫn chi phí OPEX (VD: QC TRÂU VANG 4,030,560đ!)
            let bestExp = null;
            let bestExpScore = 0;
            let bestExpReason = '';

            for (const exp of (expRes.rows || [])) {
                if (usedExpIds.has(Number(exp.id))) continue;
                const expAmt = Math.round(parseFloat(exp.total_amount) || 0);
                if (expAmt <= 0) continue;
                const amtDiff = Math.abs(expAmt - txAmt);
                if (amtDiff > 5000 && amtDiff / expAmt > 0.005) continue;

                const expDate = fmtDateYmd(exp.expense_date);
                const expMs = expDate ? new Date(`${expDate}T00:00:00Z`).getTime() : 0;
                const signedDays = (expMs && txMs) ? (txMs - expMs) / 86400000 : 0;
                if (signedDays < -15 || signedDays > 95) continue;

                const nm = scoreNameSimilarity(txTextNorm, txCompact, exp.vendor_name);
                const mst = String(exp.vendor_tax_code || '').replace(/[^0-9]/g, '');
                const mstHit = mst.length >= 10 && txUpper.includes(mst);
                const invNoClean = String(exp.invoice_no || '').replace(/^0+/, '');
                const invHit = invNoClean.length >= 3 && new RegExp(`(^|[^0-9])0*${invNoClean}([^0-9]|$)`).test(txUpper);
                if (!nm.hit && !mstHit && !invHit) continue;

                let sc = (amtDiff === 0 ? 45 : 35) + (mstHit ? 40 : (nm.hit ? nm.score : 0)) + (invHit ? 25 : 0);
                if (Math.abs(signedDays) <= 7) sc += 10;
                else if (Math.abs(signedDays) <= 30) sc += 5;
                sc = Math.min(100, sc);
                if (sc > bestExpScore) {
                    bestExpScore = sc;
                    bestExp = exp;
                    bestExpReason = `Khớp HĐ đầu vào ${exp.invoice_symbol || ''}#${exp.invoice_no || exp.id} (${exp.vendor_name})`;
                }
            }
            if (bestExp && bestExpScore >= 75) usedExpIds.add(Number(bestExp.id));
            else bestExp = null;

            // Tổng hợp kết quả OUT
            let category = 'UNCLASSIFIED';
            let reconStatus = 'UNMATCHED';
            let conf = 0;
            const reasons = [];

            const looksLikeExternalSupplier = !bestSup && /\b(thanh toan tien hang|tt tien hang|tra tien hang|ck tien hang|coc tien hang|dat coc tien hang|mua hang)\b/.test(txTextNorm) && Boolean(tx.remitter && tx.remitter.trim().length >= 4);

            if (bestSup && bestSupScore >= 45) {
                category = 'SUPPLIER_PAYMENT';
                reasons.push(bestSupReason);
                if (matchedSp) {
                    reconStatus = 'MATCHED';
                    conf = 96;
                    reasons.push(`Đã có phiếu chi ${matchedSp.payment_code}`);
                    matchedOut++;
                } else {
                    reconStatus = 'SUGGESTED';
                    conf = Math.min(94, bestSupScore);
                    reasons.push('⚠️ Chưa có phiếu chi NCC trên ERP!');
                    missingErpOut++;
                }
            } else if (looksLikeExternalSupplier) {
                category = 'SUPPLIER_PAYMENT';
                reconStatus = 'SUGGESTED';
                conf = 82;
                reasons.push(`Thanh toán tiền hàng cho ${tx.remitter} (NCC chưa có trong danh mục ERP)`);
            } else if (bestExp) {
                category = 'OPEX_EXPENSE';
                reconStatus = 'SUGGESTED';
                conf = bestExpScore;
            }
            if (bestExp) reasons.push(bestExpReason);

            await db.query(`
                UPDATE bank_transactions
                SET category = $1, recon_status = $2, vat_status = 'N_A',
                    matched_supplier_id = $3, matched_supplier_name = $4,
                    matched_supplier_payment_id = $5, matched_expense_id = $6,
                    match_confidence = $7, match_reason = $8
                WHERE id = $9
            `, [
                category, reconStatus,
                bestSup && bestSupScore >= 45 ? bestSup.id : null,
                bestSup && bestSupScore >= 45 ? bestSup.name : (looksLikeExternalSupplier ? tx.remitter : (bestExp ? bestExp.vendor_name : '')),
                matchedSp ? Number(matchedSp.id) : null,
                bestExp ? Number(bestExp.id) : null,
                conf, reasons.join(' · '), tx.id
            ]);
            continue;
        }

        // ============================================================
        // B. GIAO DỊCH THU VÀO (IN / Có) -> CHỦ DN 3388 / ĐƠN HÀNG + HÓA ĐƠN BÁN RA VAT
        // ============================================================
        const quickIn = classifyInQuick(tx, ownerNames, accRule);
        if (quickIn) {
            await db.query(`
                UPDATE bank_transactions
                SET category = $1, recon_status = $2, vat_status = $3,
                    matched_order_id = NULL, matched_order_code = '',
                    matched_invoice_id = NULL, matched_invoice_no = '',
                    match_confidence = 95, match_reason = $4
                WHERE id = $5
            `, [quickIn.category, quickIn.recon_status, quickIn.vat_status, quickIn.reason, tx.id]);
            continue;
        }

        // 1. Tìm Đơn Hàng khớp
        let bestOrder = null;
        let bestOrderScore = 0;
        let bestOrderReason = '';

        // 1A. Bắt chính xác mã đơn hàng trong diễn giải (`DH-5727534068`, `DH3236585673`, `DHKTD2611020012`...)
        const codeCandidates = extractOrderCodeCandidates(tx.details);
        for (const cc of codeCandidates) {
            const ord = ordersByCompactCode.get(cc);
            if (ord) {
                bestOrder = ord;
                const amtDiff = Math.abs(ord.total_amount - txAmt);
                bestOrderScore = amtDiff === 0 ? 100 : 96;
                bestOrderReason = amtDiff === 0
                    ? `Khớp mã đơn ${ord.order_code} & đúng 100% số tiền`
                    : `Khớp mã đơn ${ord.order_code} (thu ${txAmt < ord.total_amount ? '1 phần / cọc / phần còn lại' : 'vượt tổng đơn'})`;
                break;
            }
        }

        // 1B. Nếu chưa có mã đơn -> khớp theo Tên khách hàng / Công ty + Số tiền + Ngày
        if (!bestOrder) {
            for (const ord of orders) {
                if (ord.total_amount <= 0) continue;
                const ordMs = ord.order_date ? new Date(`${ord.order_date}T00:00:00Z`).getTime() : 0;
                const signedDays = (ordMs && txMs) ? (txMs - ordMs) / 86400000 : 0;
                if (signedDays < -15 || signedDays > 60) continue;

                const amtDiff = Math.abs(ord.total_amount - txAmt);
                const exactAmt = amtDiff === 0;
                const closeAmt = amtDiff <= 5000 || (amtDiff / ord.total_amount <= 0.005);
                const remaining = Math.max(0, ord.total_amount - ord.paid_amount);
                const exactRem = remaining > 0 && Math.abs(remaining - txAmt) <= 5000;
                if (!exactAmt && !closeAmt && !exactRem) continue;

                let nameBest = { hit: false, score: 0, matched: [] };
                for (const nm of ord.names) {
                    const s = scoreNameSimilarity(txTextNorm, txCompact, nm);
                    if (s.score > nameBest.score) nameBest = s;
                }
                if (!nameBest.hit) continue;

                let sc = (exactAmt ? 50 : (exactRem ? 46 : 40)) + nameBest.score;
                if (Math.abs(signedDays) <= 3) sc += 10;
                else if (Math.abs(signedDays) <= 10) sc += 6;
                else if (Math.abs(signedDays) <= 25) sc += 2;
                sc = Math.min(98, sc);

                if (sc > bestOrderScore) {
                    bestOrderScore = sc;
                    bestOrder = ord;
                    bestOrderReason = `Khớp khách "${ord.customer_name}" (${nameBest.matched.join(' ')}) · ${exactAmt ? 'trùng 100% tiền đơn' : 'khớp số tiền'} (${ord.order_code})`;
                }
            }
        }

        // 2. Đối chiếu Hóa Đơn Bán Ra VAT (`invoices` trạng thái ISSUED / Đã Phát Hành)
        let bestInv = null;
        let bestInvReason = '';

        // 2A. Kiểm tra đơn hàng đã liên kết trực tiếp hóa đơn bán ra chưa
        if (bestOrder) {
            const linkedInvs = orderToIssuedInvs.get(bestOrder.id) || [];
            if (linkedInvs.length > 0) {
                bestInv = linkedInvs.find(i => Math.abs(i.total_amount - txAmt) <= 5000) || linkedInvs[0];
                bestInvReason = `Đơn ${bestOrder.order_code} đã xuất HĐ ${bestInv.invoice_symbol || ''}#${bestInv.invoice_no}`;
            }
        }

        // 2B. Nếu đơn chưa gắn HĐ (hoặc chuyển khoản thẳng chưa khớp đơn) -> quét toàn bộ 1.287+ hóa đơn bán ra ISSUED!
        if (!bestInv) {
            let bestInvScore = 0;
            const targetNames = bestOrder ? [...bestOrder.names] : [];
            const orderAmt = bestOrder ? bestOrder.total_amount : 0;

            for (const inv of issuedInvoices) {
                if (inv.total_amount <= 0) continue;
                const invMs = inv.inv_date ? new Date(`${inv.inv_date}T00:00:00Z`).getTime() : 0;
                const signedDays = (invMs && txMs) ? (invMs - txMs) / 86400000 : 0;
                if (signedDays < -40 || signedDays > 45) continue;

                const diffTx = Math.abs(inv.total_amount - txAmt);
                const diffOrd = orderAmt > 0 ? Math.abs(inv.total_amount - orderAmt) : Infinity;
                const amtOkTx = diffTx <= 5000 || (diffTx / inv.total_amount <= 0.005);
                const amtOkOrd = orderAmt > 0 && (diffOrd <= 5000 || (diffOrd / inv.total_amount <= 0.005));
                if (!amtOkTx && !amtOkOrd) continue;

                // Kiểm tra tên công ty / khách hàng khớp với sao kê HOẶC với đơn hàng
                let nmScore = 0;
                let nmMatched = [];
                for (const invName of inv.names) {
                    const s1 = scoreNameSimilarity(txTextNorm, txCompact, invName);
                    if (s1.score > nmScore) { nmScore = s1.score; nmMatched = s1.matched; }
                    for (const ordName of targetNames) {
                        const s2 = scoreNameSimilarity(normVn(ordName), compactAlphaNum(ordName), invName);
                        if (s2.score > nmScore) { nmScore = s2.score; nmMatched = s2.matched; }
                    }
                }
                if (nmScore < 20) continue;

                let sc = (diffTx === 0 || diffOrd === 0 ? 50 : 40) + nmScore + (Math.abs(signedDays) <= 5 ? 10 : (Math.abs(signedDays) <= 15 ? 5 : 0));
                sc = Math.min(98, sc);
                if (sc > bestInvScore) {
                    bestInvScore = sc;
                    bestInv = inv;
                    bestInvReason = `Khớp HĐ bán ra ${inv.invoice_symbol || ''}#${inv.invoice_no} (${inv.company_name || inv.customer_name} · ${nmMatched.join(' ')})`;
                }
            }
            if (bestInvScore < 72) bestInv = null;
        }

        // 3. Xác định trạng thái hóa đơn đầu ra (VAT Compliance)
        const isDepositText = /\b(tam ung|dat coc|tien coc|coc hang|coc pin|cot tien|coc)\b/.test(txTextNorm);
        let category = bestOrder ? 'SALES_ORDER' : (isDepositText ? 'CUSTOMER_DEPOSIT' : 'SALES_ORDER');
        let vatStatus = 'MISSING_INVOICE';
        let reconStatus = 'UNMATCHED';
        let conf = bestOrderScore;
        const reasons = [];
        if (bestOrderReason) reasons.push(bestOrderReason);
        if (bestInvReason) reasons.push(bestInvReason);

        if (bestInv) {
            vatStatus = 'INVOICED_OK';
            reconStatus = bestOrder && bestOrderScore >= 95 ? 'MATCHED' : 'SUGGESTED';
            conf = Math.max(conf, 90);
            matchedIn++;
        } else if (bestOrder) {
            if (!isOrderCompleted(bestOrder.status) && isDepositText) {
                vatStatus = 'DEPOSIT_NO_INVOICE';
                category = 'CUSTOMER_DEPOSIT';
            } else {
                vatStatus = 'MISSING_INVOICE';
                missingVatIn++;
                reasons.push('🚨 Đã thu tiền nhưng CHƯA có HĐĐT bán ra!');
            }
            reconStatus = bestOrderScore >= 95 ? 'SUGGESTED' : 'SUGGESTED';
        } else if (isDepositText) {
            vatStatus = 'DEPOSIT_NO_INVOICE';
            category = 'CUSTOMER_DEPOSIT';
            reasons.push('⏳ Tiền tạm ứng / đặt cọc (chưa khớp đơn & chưa xuất HĐ)');
        } else {
            vatStatus = 'MISSING_INVOICE';
            missingVatIn++;
            reasons.push('🚨 Tiền vào TK công ty chưa khớp đơn & chưa có HĐĐT bán ra');
        }

        await db.query(`
            UPDATE bank_transactions
            SET category = $1, recon_status = $2, vat_status = $3,
                matched_order_id = $4, matched_order_code = $5,
                matched_invoice_id = $6, matched_invoice_no = $7,
                match_confidence = $8, match_reason = $9
            WHERE id = $10
        `, [
            category, reconStatus, vatStatus,
            bestOrder ? bestOrder.id : null,
            bestOrder ? bestOrder.order_code : '',
            bestInv ? bestInv.id : null,
            bestInv ? `${bestInv.invoice_symbol || ''}#${bestInv.invoice_no || bestInv.id}` : '',
            conf, reasons.join(' · '), tx.id
        ]);
    }

    return {
        scanned: txs.length,
        matched_in: matchedIn,
        matched_out: matchedOut,
        missing_vat_in: missingVatIn,
        missing_erp_out: missingErpOut
    };
}

/**
 * XÂY DỰNG BẢNG ĐỐI CHIẾU CÔNG NỢ & THANH TOÁN NHÀ CUNG CẤP (TK 331) + KIỂM TOÁN 6 ĐIỂM SAI SÓT CÔNG NỢ:
 * So sánh song song: Tổng mua hàng (PO đã nhập kho) vs Đã chi trên ERP (`supplier_payments`) vs Thực chi trên Sao kê Ngân hàng!
 * Tự động phát hiện:
 *   1. BANK_PAID_MISSING_ERP: Đã CK trên sao kê NH nhưng quên lập Phiếu Chi NCC trên ERP (nợ ảo cao hơn thực tế)
 *   2. ERP_UNC_MISSING_IN_BANK: Có phiếu chi chuyển khoản trên ERP trong kỳ sao kê nhưng KHÔNG thấy trừ tiền trên NH (nghi lập nhầm/trùng/chi TK cá nhân)
 *   3. DUPLICATE_ERP_PAYMENT: Nghi nhập trùng 2 phiếu chi NCC cùng số tiền trong ≤ 2 ngày
 *   4. OVERPAID_SUPPLIER: Tổng thực chi vượt Đầu kỳ + PO nhập kho (ứng trước hoặc quên nhập PO)
 *   5. SUSPICIOUS_PO_INFLATING_DEBT: PO ghi "trả vay / trả mượn / hàng mượn" hoặc PO âm chưa xử lý (làm phình nợ phải trả)
 *   6. BANK_PAY_NO_INPUT_VAT: CK trả NCC ≥ 20 triệu nhưng chưa khớp Hóa đơn VAT đầu vào
 */
async function buildSupplierDebtReconciliation(db = pool, filters = {}) {
    await ensureBankReconSchema(db);
    const batchId = filters.batchId ? parseInt(filters.batchId, 10) : null;
    const dateFrom = filters.dateFrom || '';
    const dateTo = filters.dateTo || '';

    const bankWhere = [`direction = 'OUT'`, `category = 'SUPPLIER_PAYMENT'`, `matched_supplier_id IS NOT NULL`];
    const bankParams = [];
    if (batchId) { bankParams.push(batchId); bankWhere.push(`batch_id = $${bankParams.length}`); }
    if (dateFrom) { bankParams.push(dateFrom); bankWhere.push(`tx_date >= $${bankParams.length}::date`); }
    if (dateTo) { bankParams.push(dateTo); bankWhere.push(`tx_date <= $${bankParams.length}::date`); }

    const windowWhere = [];
    const windowParams = [];
    if (batchId) { windowParams.push(batchId); windowWhere.push(`batch_id = $${windowParams.length}`); }
    if (dateFrom) { windowParams.push(dateFrom); windowWhere.push(`tx_date >= $${windowParams.length}::date`); }
    if (dateTo) { windowParams.push(dateTo); windowWhere.push(`tx_date <= $${windowParams.length}::date`); }

    const [supRes, poRes, spRes, bankRes, trashRes, winRes, unregRes] = await Promise.all([
        db.query(`SELECT id, supplier_code, name, tax_code, phone, opening_debt, debt_days, credit_limit FROM suppliers ORDER BY name ASC`),
        db.query(`SELECT id, po_code, supplier_id, supplier_name, items_amount, total_amount, status, note, items, docs, created_at FROM purchases WHERE status = 'Hoàn Tất Nhập Kho'`),
        db.query(`SELECT id, payment_code, supplier_id, supplier_name, amount, payment_method, bank_account, note, status, created_at FROM supplier_payments WHERE status = 'Đã Thanh Toán'`),
        db.query(`SELECT * FROM bank_transactions WHERE ${bankWhere.join(' AND ')} ORDER BY tx_date DESC, id DESC`, bankParams),
        db.query(`SELECT item_code FROM system_trash_bin WHERE entity_type = 'CASH_OUT' AND status IN ('TRASHED', 'PURGED')`).catch(() => ({ rows: [] })),
        db.query(`SELECT MIN(tx_date) AS min_d, MAX(tx_date) AS max_d, COUNT(*)::int AS cnt FROM bank_transactions ${windowWhere.length ? 'WHERE ' + windowWhere.join(' AND ') : ''}`, windowParams).catch(() => ({ rows: [] })),
        db.query(`SELECT COUNT(*)::int AS cnt, COALESCE(SUM(amount), 0) AS amt FROM bank_transactions WHERE direction = 'OUT' AND category = 'SUPPLIER_PAYMENT' AND matched_supplier_id IS NULL ${windowWhere.length ? 'AND ' + windowWhere.join(' AND ') : ''}`, windowParams).catch(() => ({ rows: [] }))
    ]);

    const trashedCodes = new Set((trashRes.rows || []).map(r => r.item_code).filter(Boolean));
    const activeSps = (spRes.rows || []).filter(sp => !trashedCodes.has(sp.payment_code));

    const bankWindowFrom = winRes.rows?.[0]?.min_d ? fmtDateYmd(winRes.rows[0].min_d) : '';
    const bankWindowTo = winRes.rows?.[0]?.max_d ? fmtDateYmd(winRes.rows[0].max_d) : '';
    const hasBankWindow = Boolean(bankWindowFrom && bankWindowTo && Number(winRes.rows?.[0]?.cnt || 0) > 0);

    const bankBySup = new Map();
    const matchedSpIdSet = new Set();
    for (const bt of (bankRes.rows || [])) {
        const sid = Number(bt.matched_supplier_id);
        if (!bankBySup.has(sid)) bankBySup.set(sid, []);
        bankBySup.get(sid).push(bt);
        if (bt.matched_supplier_payment_id) matchedSpIdSet.add(Number(bt.matched_supplier_payment_id));
    }

    const apAudit = {
        bank_window_from: bankWindowFrom,
        bank_window_to: bankWindowTo,
        bank_paid_missing_erp_count: 0,
        bank_paid_missing_erp_amount: 0,
        erp_unc_missing_in_bank_count: 0,
        erp_unc_missing_in_bank_amount: 0,
        duplicate_erp_payment_count: 0,
        duplicate_erp_payment_amount: 0,
        overpaid_supplier_count: 0,
        overpaid_supplier_amount: 0,
        suspicious_po_count: 0,
        suspicious_po_amount: 0,
        bank_pay_no_vat_count: 0,
        bank_pay_no_vat_amount: 0,
        unregistered_tx_count: Number(unregRes.rows?.[0]?.cnt || 0),
        unregistered_tx_amount: Math.round(parseFloat(unregRes.rows?.[0]?.amt) || 0),
        suppliers_with_anomalies: 0
    };

    const rows = (supRes.rows || []).map(s => {
        const sid = Number(s.id);
        const sNorm = normVn(s.name);
        const openingDebt = Math.round(parseFloat(s.opening_debt) || 0);

        const supPos = (poRes.rows || []).filter(po => Number(po.supplier_id) === sid || normVn(po.supplier_name) === sNorm);
        const totalPurchased = supPos.reduce((sum, po) => sum + Math.round(parseFloat(po.items_amount || po.total_amount) || 0), 0);

        const supSps = activeSps.filter(sp => Number(sp.supplier_id) === sid || normVn(sp.supplier_name) === sNorm);
        const erpPaid = supSps.reduce((sum, sp) => sum + Math.round(parseFloat(sp.amount) || 0), 0);
        const erpDebt = Math.max(0, openingDebt + totalPurchased - erpPaid);

        const bankTxs = bankBySup.get(sid) || [];
        const bankPaidTotal = bankTxs.reduce((sum, bt) => sum + Math.round(parseFloat(bt.amount) || 0), 0);
        const bankMissingInErpTxs = bankTxs.filter(bt => !bt.matched_supplier_payment_id);
        const bankMissingInErp = bankMissingInErpTxs.reduce((sum, bt) => sum + Math.round(parseFloat(bt.amount) || 0), 0);
        const bankAlreadyInErp = bankPaidTotal - bankMissingInErp;

        // Ước tính số đã trả thực tế sau khi cộng thêm các khoản đã CK trên sao kê nhưng quên nhập phiếu chi ERP
        const truePaidTotal = erpPaid + bankMissingInErp;
        const trueRemainingDebt = Math.max(0, openingDebt + totalPurchased - truePaidTotal);
        const overpaidAmount = Math.max(0, truePaidTotal - (openingDebt + totalPurchased));

        // ============================================================
        // KIỂM TOÁN 6 ĐIỂM SAI SÓT CÔNG NỢ NCC (TK 331)
        // ============================================================
        const anomalies = [];

        // 1. BANK_PAID_MISSING_ERP
        if (bankMissingInErpTxs.length > 0) {
            apAudit.bank_paid_missing_erp_count += bankMissingInErpTxs.length;
            apAudit.bank_paid_missing_erp_amount += bankMissingInErp;
            anomalies.push({
                code: 'BANK_PAID_MISSING_ERP',
                severity: 'HIGH',
                label: `${bankMissingInErpTxs.length} CK thiếu phiếu ERP`,
                amount: bankMissingInErp,
                detail: `Đã chuyển khoản ${bankMissingInErp.toLocaleString('vi-VN')}đ (${bankMissingInErpTxs.length} lệnh) trên sao kê NH nhưng chưa có phiếu chi NCC trên ERP → Dư nợ ERP đang bị CAO HƠN thực tế.`
            });
        }

        // 2. ERP_UNC_MISSING_IN_BANK (chỉ kiểm tra trong đúng khung ngày của sổ phụ đã tải!)
        const erpUncMissingInBank = [];
        if (hasBankWindow) {
            for (const sp of supSps) {
                if (matchedSpIdSet.has(Number(sp.id))) continue;
                const spDate = fmtDateYmd(sp.created_at);
                if (!spDate || spDate < bankWindowFrom || spDate > bankWindowTo) continue;
                const pm = normVn(sp.payment_method || '');
                // Bỏ qua chi tiền mặt hoặc cấn trừ công nợ
                if (/\b(tien mat|cash|can tru|bu tru)\b/.test(pm)) continue;
                const spAmt = Math.round(parseFloat(sp.amount) || 0);
                // Kiểm tra có giao dịch bank nào cùng số tiền ±2000đ & ±5 ngày không
                const spMs = new Date(`${spDate}T00:00:00Z`).getTime();
                const nearBank = bankTxs.some(bt => {
                    const bMs = new Date(`${fmtDateYmd(bt.tx_date)}T00:00:00Z`).getTime();
                    return Math.abs(Math.round(parseFloat(bt.amount) || 0) - spAmt) <= 2000 && Math.abs(bMs - spMs) <= 5 * 86400000;
                });
                if (!nearBank && spAmt > 0) {
                    erpUncMissingInBank.push({
                        id: Number(sp.id),
                        payment_code: sp.payment_code,
                        date: spDate,
                        amount: spAmt,
                        method: sp.payment_method || 'Chuyển Khoản',
                        note: sp.note || ''
                    });
                }
            }
        }
        if (erpUncMissingInBank.length > 0) {
            const sumMissing = erpUncMissingInBank.reduce((a, x) => a + x.amount, 0);
            apAudit.erp_unc_missing_in_bank_count += erpUncMissingInBank.length;
            apAudit.erp_unc_missing_in_bank_amount += sumMissing;
            anomalies.push({
                code: 'ERP_UNC_MISSING_IN_BANK',
                severity: 'HIGH',
                label: `${erpUncMissingInBank.length} UNC ERP không thấy trên NH`,
                amount: sumMissing,
                items: erpUncMissingInBank,
                detail: `Có ${erpUncMissingInBank.length} phiếu chi chuyển khoản trên ERP (${erpUncMissingInBank.map(x => x.payment_code).join(', ')}) trong kỳ ${bankWindowFrom} → ${bankWindowTo} nhưng KHÔNG thấy lệnh trừ tiền tương ứng trên sổ phụ NH (kiểm tra lập nhầm, chi bằng TK cá nhân hay hủy lệnh chưa xóa).`
            });
        }

        // 3. DUPLICATE_ERP_PAYMENT (cùng NCC, cùng số tiền, cách nhau ≤ 2 ngày)
        const duplicateErpPairs = [];
        const sortedSps = [...supSps].sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
        for (let i = 1; i < sortedSps.length; i++) {
            const prev = sortedSps[i - 1];
            const cur = sortedSps[i];
            const a1 = Math.round(parseFloat(prev.amount) || 0);
            const a2 = Math.round(parseFloat(cur.amount) || 0);
            const dtDays = Math.abs((new Date(cur.created_at) - new Date(prev.created_at)) / 86400000);
            if (a1 >= 1000000 && a1 === a2 && dtDays <= 2) {
                // Nếu cả 2 đều đã khớp 2 bút toán ngân hàng khác nhau thì là thanh toán thật (không phải trùng!)
                const bothMatchedBank = matchedSpIdSet.has(Number(prev.id)) && matchedSpIdSet.has(Number(cur.id));
                if (!bothMatchedBank) {
                    duplicateErpPairs.push({
                        codes: [prev.payment_code, cur.payment_code],
                        amount: a2,
                        dates: [fmtDateYmd(prev.created_at), fmtDateYmd(cur.created_at)]
                    });
                }
            }
        }
        if (duplicateErpPairs.length > 0) {
            const dupAmt = duplicateErpPairs.reduce((a, x) => a + x.amount, 0);
            apAudit.duplicate_erp_payment_count += duplicateErpPairs.length;
            apAudit.duplicate_erp_payment_amount += dupAmt;
            anomalies.push({
                code: 'DUPLICATE_ERP_PAYMENT',
                severity: 'HIGH',
                label: `Nghi trùng ${duplicateErpPairs.length} cặp phiếu chi`,
                amount: dupAmt,
                items: duplicateErpPairs,
                detail: `Phát hiện phiếu chi trùng số tiền trong ≤ 2 ngày (${duplicateErpPairs.map(p => p.codes.join(' & ')).join('; ')}) — kiểm tra tránh trừ nợ 2 lần!`
            });
        }

        // 4. OVERPAID_SUPPLIER (trả vượt tổng đầu kỳ + PO nhập kho)
        if (overpaidAmount >= 50000) {
            apAudit.overpaid_supplier_count++;
            apAudit.overpaid_supplier_amount += overpaidAmount;
            anomalies.push({
                code: 'OVERPAID_SUPPLIER',
                severity: 'MEDIUM',
                label: `Trả vượt PO +${overpaidAmount.toLocaleString('vi-VN')}đ`,
                amount: overpaidAmount,
                detail: `Tổng thanh toán thực tế vượt Đầu kỳ + PO nhập kho ${overpaidAmount.toLocaleString('vi-VN')}đ — kiểm tra tiền đặt cọc hàng chưa về kho hoặc thiếu PO mua hàng trên ERP.`
            });
        }

        // 5. SUSPICIOUS_PO_INFLATING_DEBT (PO trả vay / hàng mượn / PO âm)
        const suspiciousPos = [];
        for (const po of supPos) {
            const poAmt = Math.round(parseFloat(po.items_amount || po.total_amount) || 0);
            const poTextNorm = normVn(`${po.note || ''} ${typeof po.items === 'string' ? po.items : JSON.stringify(po.items || '')}`);
            const isLoanReturn = /\b(tra vay|tra muon|muon hang|hang muon|tra no hang|hang vay)\b/.test(poTextNorm);
            const isNeg = poAmt < 0;
            if (isLoanReturn || isNeg) {
                suspiciousPos.push({
                    id: Number(po.id),
                    po_code: po.po_code,
                    amount: poAmt,
                    date: fmtDateYmd(po.created_at),
                    reason: isLoanReturn ? 'PO ghi chú trả vay / hàng mượn đang cộng vào công nợ phải trả 331' : 'PO giá trị âm cần kiểm tra cấn trừ công nợ'
                });
            }
        }
        if (suspiciousPos.length > 0) {
            const susAmt = suspiciousPos.reduce((a, x) => a + Math.abs(x.amount), 0);
            apAudit.suspicious_po_count += suspiciousPos.length;
            apAudit.suspicious_po_amount += susAmt;
            anomalies.push({
                code: 'SUSPICIOUS_PO_INFLATING_DEBT',
                severity: 'HIGH',
                label: `${suspiciousPos.length} PO nghi phình nợ (trả vay/âm)`,
                amount: susAmt,
                items: suspiciousPos,
                detail: `Kiểm tra PO ${suspiciousPos.map(x => `${x.po_code} (${x.amount.toLocaleString('vi-VN')}đ)`).join(', ')}: ${suspiciousPos[0].reason}.`
            });
        }

        // 6. BANK_PAY_NO_INPUT_VAT (CK trả NCC ≥ 20tr nhưng chưa khớp HĐ VAT đầu vào)
        const largeBankNoVat = bankTxs.filter(bt => Math.round(parseFloat(bt.amount) || 0) >= 20000000 && !bt.matched_expense_id);
        if (largeBankNoVat.length > 0) {
            const noVatAmt = largeBankNoVat.reduce((a, bt) => a + Math.round(parseFloat(bt.amount) || 0), 0);
            apAudit.bank_pay_no_vat_count += largeBankNoVat.length;
            apAudit.bank_pay_no_vat_amount += noVatAmt;
            anomalies.push({
                code: 'BANK_PAY_NO_INPUT_VAT',
                severity: 'MEDIUM',
                label: `${largeBankNoVat.length} CK ≥20tr chưa gắn HĐ đầu vào`,
                amount: noVatAmt,
                detail: `${largeBankNoVat.length} lệnh chuyển khoản từ 20 triệu trở lên (tổng ${noVatAmt.toLocaleString('vi-VN')}đ) chưa liên kết Hóa đơn VAT đầu vào (expenses) để bảo vệ khấu trừ thuế GTGT.`
            });
        }

        const highAnomalyCount = anomalies.filter(a => a.severity === 'HIGH').length;
        if (anomalies.length > 0) apAudit.suppliers_with_anomalies++;

        return {
            supplier_id: sid,
            supplier_code: s.supplier_code || `NCC${sid}`,
            supplier_name: s.name,
            tax_code: s.tax_code || '',
            opening_debt: openingDebt,
            po_count: supPos.length,
            total_purchased: totalPurchased,
            erp_payment_count: supSps.length,
            erp_paid: erpPaid,
            erp_debt: erpDebt,
            bank_tx_count: bankTxs.length,
            bank_paid_total: bankPaidTotal,
            bank_already_in_erp: bankAlreadyInErp,
            bank_missing_in_erp_count: bankMissingInErpTxs.length,
            bank_missing_in_erp: bankMissingInErp,
            true_paid_total: truePaidTotal,
            true_remaining_debt: trueRemainingDebt,
            overpaid_amount: overpaidAmount,
            anomaly_count: anomalies.length,
            high_anomaly_count: highAnomalyCount,
            anomalies,
            erp_unc_missing_in_bank: erpUncMissingInBank,
            suspicious_pos: suspiciousPos,
            missing_bank_txs: bankMissingInErpTxs.map(bt => ({
                id: Number(bt.id),
                tx_date: fmtDateYmd(bt.tx_date),
                tx_no: bt.tx_no,
                amount: Math.round(parseFloat(bt.amount) || 0),
                details: bt.details,
                matched_expense_id: bt.matched_expense_id ? Number(bt.matched_expense_id) : null
            }))
        };
    });

    // Sắp xếp: NCC có sai sót nghiêm trọng (HIGH) hoặc CK thiếu ERP lên đầu, sau đó đến dư nợ cao nhất
    rows.sort((a, b) =>
        (b.high_anomaly_count - a.high_anomaly_count) ||
        (b.bank_missing_in_erp - a.bank_missing_in_erp) ||
        (b.anomaly_count - a.anomaly_count) ||
        (b.true_remaining_debt - a.true_remaining_debt) ||
        (b.total_purchased - a.total_purchased)
    );

    const totals = {
        total_purchased: rows.reduce((s, r) => s + r.total_purchased, 0),
        total_opening_debt: rows.reduce((s, r) => s + r.opening_debt, 0),
        total_erp_paid: rows.reduce((s, r) => s + r.erp_paid, 0),
        total_erp_debt: rows.reduce((s, r) => s + r.erp_debt, 0),
        total_bank_paid: rows.reduce((s, r) => s + r.bank_paid_total, 0),
        total_bank_missing_in_erp: rows.reduce((s, r) => s + r.bank_missing_in_erp, 0),
        total_bank_missing_count: rows.reduce((s, r) => s + r.bank_missing_in_erp_count, 0),
        total_true_remaining_debt: rows.reduce((s, r) => s + r.true_remaining_debt, 0)
    };

    return { totals, ap_audit: apAudit, suppliers: rows };
}

/**
 * TỔNG HỢP 5 LUỒNG TIỀN CFO + SỔ NẠP/RÚT CHỦ DOANH NGHIỆP (TK 3388) + DANH BẠ STK ĐỐI TÁC
 */
async function buildOwnerAndFiveStreamReport(db = pool, allTxs = []) {
    await ensureBankReconSchema(db);
    const rulesRes = await db.query(`SELECT * FROM bank_counterparty_rules ORDER BY created_at DESC`).catch(() => ({ rows: [] }));

    const streams = {
        owner_in: 0, owner_in_count: 0,
        owner_out: 0, owner_out_count: 0,
        owner_net: 0,
        customer_in: 0, customer_in_count: 0,
        customer_invoiced: 0, customer_missing_vat: 0, customer_deposit: 0,
        supplier_out: 0, supplier_out_count: 0,
        supplier_erp_matched: 0, supplier_erp_missing: 0, supplier_unregistered: 0,
        tax_nsnn_out: 0, tax_nsnn_count: 0,
        bank_fee_out: 0, bank_vat_deductible: 0, bank_interest_in: 0,
        opex_other_out: 0, opex_other_count: 0
    };

    const ownerByAcc = new Map();
    const ownerTxs = [];
    const unregSupMap = new Map();

    for (const t of (allTxs || [])) {
        const amt = Math.round(parseFloat(t.amount) || 0);
        const fee = Math.round(parseFloat(t.fee_amount) || 0);
        const tax = Math.round(parseFloat(t.tax_amount) || 0);
        streams.bank_vat_deductible += tax;

        if (t.direction === 'IN') {
            if (t.category === 'OWNER_CAPITAL_IN') {
                streams.owner_in += amt;
                streams.owner_in_count++;
                const accKey = t.remitter_account || t.remitter || 'CHU_DN';
                if (!ownerByAcc.has(accKey)) ownerByAcc.set(accKey, { account_no: t.remitter_account || '', holder: t.remitter || 'Chủ Doanh Nghiệp', bank: t.remitter_bank || '', total_in: 0, total_out: 0, count_in: 0, count_out: 0 });
                const o = ownerByAcc.get(accKey);
                o.total_in += amt;
                o.count_in++;
                ownerTxs.push(t);
            } else if (t.category === 'BANK_INTEREST') {
                streams.bank_interest_in += amt;
            } else if (t.vat_status !== 'NON_REVENUE') {
                streams.customer_in += amt;
                streams.customer_in_count++;
                if (t.vat_status === 'INVOICED_OK') streams.customer_invoiced += amt;
                else if (t.vat_status === 'DEPOSIT_NO_INVOICE') streams.customer_deposit += amt;
                else streams.customer_missing_vat += amt;
            }
        } else {
            if (t.category === 'OWNER_DRAW_OUT') {
                streams.owner_out += amt;
                streams.owner_out_count++;
                const accKey = t.remitter_account || t.remitter || 'CHU_DN';
                if (!ownerByAcc.has(accKey)) ownerByAcc.set(accKey, { account_no: t.remitter_account || '', holder: t.remitter || 'Chủ Doanh Nghiệp', bank: t.remitter_bank || '', total_in: 0, total_out: 0, count_in: 0, count_out: 0 });
                const o = ownerByAcc.get(accKey);
                o.total_out += amt;
                o.count_out++;
                ownerTxs.push(t);
            } else if (t.category === 'SUPPLIER_PAYMENT') {
                streams.supplier_out += amt;
                streams.supplier_out_count++;
                if (t.matched_supplier_id) {
                    if (t.matched_supplier_payment_id) streams.supplier_erp_matched += amt;
                    else streams.supplier_erp_missing += amt;
                } else {
                    streams.supplier_unregistered += amt;
                    const uKey = cleanAccountKey(t.remitter_account) || normVn(t.remitter || t.matched_supplier_name || 'KHAC');
                    if (!unregSupMap.has(uKey)) {
                        unregSupMap.set(uKey, {
                            account_no: t.remitter_account || '',
                            bank_name: t.remitter_bank || '',
                            supplier_name: t.remitter || t.matched_supplier_name || 'NCC chưa đăng ký',
                            tx_count: 0,
                            total_paid: 0
                        });
                    }
                    const u = unregSupMap.get(uKey);
                    u.tx_count++;
                    u.total_paid += amt;
                }
            } else if (t.category === 'TAX_NSNN') {
                streams.tax_nsnn_out += amt;
                streams.tax_nsnn_count++;
            } else if (t.category === 'BANK_FEE') {
                streams.bank_fee_out += (fee > 0 || tax > 0) ? (fee + tax) : amt;
            } else {
                streams.opex_other_out += amt;
                streams.opex_other_count++;
                if (fee > 0 || tax > 0) streams.bank_fee_out += (fee + tax);
            }
        }
    }

    streams.owner_net = streams.owner_in - streams.owner_out;

    return {
        five_streams: streams,
        owner_ledger: {
            total_in: streams.owner_in,
            total_out: streams.owner_out,
            net_company_owes_owner: streams.owner_net,
            accounts: Array.from(ownerByAcc.values()).map(a => ({ ...a, net: a.total_in - a.total_out })),
            transactions: ownerTxs
        },
        unregistered_suppliers: Array.from(unregSupMap.values()).sort((a, b) => b.total_paid - a.total_paid),
        counterparty_rules: rulesRes.rows || []
    };
}

async function saveCounterpartyRule(db = pool, payload = {}) {
    await ensureBankReconSchema(db);
    const acc = cleanAccountKey(payload.account_number);
    if (!acc || acc.length < 5) throw new Error('Số tài khoản đối ứng không hợp lệ!');
    const roleType = String(payload.role_type || '').toUpperCase();
    const validRoles = new Set(['OWNER_3388', 'SUPPLIER_331', 'CUSTOMER_131', 'TAX_AUTHORITY', 'OPEX_VENDOR', 'INTERNAL']);
    if (!validRoles.has(roleType)) throw new Error('Loại đối tượng STK không hợp lệ!');

    const r = await db.query(`
        INSERT INTO bank_counterparty_rules (account_number, account_name, role_type, linked_entity_id, linked_entity_name, notes, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (account_number)
        DO UPDATE SET
            account_name = COALESCE(NULLIF(EXCLUDED.account_name, ''), bank_counterparty_rules.account_name),
            role_type = EXCLUDED.role_type,
            linked_entity_id = EXCLUDED.linked_entity_id,
            linked_entity_name = EXCLUDED.linked_entity_name,
            notes = EXCLUDED.notes,
            created_by = EXCLUDED.created_by
        RETURNING *
    `, [
        acc,
        String(payload.account_name || '').trim(),
        roleType,
        payload.linked_entity_id ? parseInt(payload.linked_entity_id, 10) : null,
        String(payload.linked_entity_name || '').trim(),
        String(payload.notes || '').trim(),
        String(payload.created_by || 'KeToan').trim()
    ]);
    return r.rows[0];
}

/**
 * ĐỌC SỐ TIỀN BẰNG CHỮ TIẾNG VIỆT CHUẨN HỢP ĐỒNG PHÁP LÝ
 */
function numberToVietnameseWords(rawNum) {
    const num = Math.round(Math.abs(Number(rawNum) || 0));
    if (num === 0) return 'Không đồng';
    const digits = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
    const units = ['', ' nghìn', ' triệu', ' tỷ', ' nghìn tỷ', ' triệu tỷ'];

    function readTriple(n, isFull) {
        const h = Math.floor(n / 100);
        const t = Math.floor((n % 100) / 10);
        const u = n % 10;
        let out = '';
        if (h > 0 || isFull) {
            out += digits[h] + ' trăm';
            if (t === 0 && u > 0) out += ' lẻ';
        }
        if (t > 1) {
            out += (out ? ' ' : '') + digits[t] + ' mươi';
            if (u === 1) out += ' mốt';
            else if (u === 4) out += ' tư';
            else if (u === 5) out += ' lăm';
            else if (u > 0) out += ' ' + digits[u];
        } else if (t === 1) {
            out += (out ? ' ' : '') + 'mười';
            if (u === 5) out += ' lăm';
            else if (u > 0) out += ' ' + digits[u];
        } else if (u > 0) {
            out += (out ? ' ' : '') + digits[u];
        }
        return out.trim();
    }

    const groups = [];
    let tmp = num;
    while (tmp > 0) {
        groups.push(tmp % 1000);
        tmp = Math.floor(tmp / 1000);
    }

    const parts = [];
    for (let i = groups.length - 1; i >= 0; i--) {
        if (groups[i] > 0) {
            const isFull = i < groups.length - 1;
            parts.push(readTriple(groups[i], isFull) + (units[i] || ''));
        }
    }
    const text = parts.join(' ').replace(/\s+/g, ' ').trim();
    return text.charAt(0).toUpperCase() + text.slice(1) + ' đồng chẵn';
}

/**
 * BỘ LỌC AI PHÂN TÍCH TRÙNG KHỚP HÓA ĐƠN BÁN RA VAT CHO MỌI KHOẢN TIỀN CHUYỂN VÀO TÀI KHOẢN CÔNG TY
 * Nguyên tắc kế toán thuế: Mọi khoản tiền khách hàng chuyển vào TK công ty BẮT BUỘC phải đối chiếu được Hóa đơn VAT bán ra!
 * - Quét cả Hóa đơn ĐÃ PHÁT HÀNH (`ISSUED`) lẫn NHÁP CHƯA KÝ (`PENDING_DRAFT`, `DRAFT_CREATED`)
 * - Chấm điểm đa tín hiệu: Số tiền chính xác / Thanh toán nhiều đợt gộp 1 HĐ / 1 CK trả nhiều HĐ / Tên Công ty & Khách hàng / Hồ sơ VAT CRM / Từ khóa hàng hóa trong `items_snapshot` / Thời điểm xuất HĐ
 * - Phát hiện lệch số tiền, xuất HĐ trễ thời điểm (>7 ngày sau thu tiền), và khoản thu rủi ro cao chưa có HĐ!
 */
async function analyzeIncomingInvoiceMatches(db = pool, allTxs = []) {
    await ensureBankReconSchema(db);
    const inTxs = (allTxs || []).filter(t =>
        t.direction === 'IN' &&
        t.category !== 'OWNER_CAPITAL_IN' &&
        t.category !== 'BANK_INTEREST' &&
        t.vat_status !== 'NON_REVENUE'
    );

    const summary = {
        total_customer_in_count: inTxs.length,
        total_customer_in_amount: inTxs.reduce((s, t) => s + Math.round(parseFloat(t.amount) || 0), 0),
        exact_issued_count: 0, exact_issued_amount: 0,
        ai_suggested_count: 0, ai_suggested_amount: 0,
        draft_not_signed_count: 0, draft_not_signed_amount: 0,
        amount_or_date_diff_count: 0, amount_or_date_diff_amount: 0,
        deposit_tracking_count: 0, deposit_tracking_amount: 0,
        no_invoice_risk_count: 0, no_invoice_risk_amount: 0,
        compliance_rate_pct: 100
    };
    const byTxId = {};
    if (inTxs.length === 0) return { summary, by_tx_id: byTxId };

    const [invRes, custRes] = await Promise.all([
        db.query(`
            SELECT id, ref_type, ref_id, customer_name, tax_code, company_name, total_amount, amount_before_tax, vat_amount,
                   invoice_no, invoice_symbol, draft_code, status, items_snapshot, issued_at, created_at
            FROM invoices
            WHERE UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','DELETED','VOID')
            ORDER BY COALESCE(issued_at, created_at) DESC
            LIMIT 2500
        `),
        db.query(`SELECT id, name, vat_company, vat_tax_code, vat_profiles FROM customers`).catch(() => ({ rows: [] }))
    ]);

    // Map MST / company -> alias names từ CRM
    const crmAliasesByTax = new Map();
    const crmAliasesByName = new Map();
    for (const c of (custRes.rows || [])) {
        const names = [c.name, c.vat_company].filter(Boolean);
        const taxSet = new Set();
        if (c.vat_tax_code) taxSet.add(String(c.vat_tax_code).replace(/[^0-9]/g, ''));
        const profs = parseJsonSafe(c.vat_profiles, []);
        if (Array.isArray(profs)) {
            for (const p of profs) {
                if (p && p.company_name) names.push(p.company_name);
                if (p && p.tax_code) taxSet.add(String(p.tax_code).replace(/[^0-9]/g, ''));
            }
        }
        const uniqueNames = [...new Set(names.map(x => String(x).trim()).filter(Boolean))];
        for (const tax of taxSet) {
            if (tax.length >= 10) crmAliasesByTax.set(tax, uniqueNames);
        }
        if (c.name) crmAliasesByName.set(normVn(c.name), uniqueNames);
    }

    const invoices = (invRes.rows || []).map(inv => {
        const total = Math.round(parseFloat(inv.total_amount) || 0);
        const issued = isInvoiceIssued(inv.status);
        const invDate = fmtDateYmd(inv.issued_at || inv.created_at);
        const taxClean = String(inv.tax_code || '').replace(/[^0-9]/g, '');
        const extraAliases = (taxClean && crmAliasesByTax.get(taxClean)) || crmAliasesByName.get(normVn(inv.customer_name || '')) || [];
        const allNames = [...new Set([inv.company_name, inv.customer_name, ...extraAliases].map(x => String(x || '').trim()).filter(Boolean))];

        // Trích từ khóa hàng hóa đặc thù (model inverter, công suất kW/Wp, thương hiệu...)
        const itemsArr = parseJsonSafe(inv.items_snapshot, []);
        const itemText = Array.isArray(itemsArr)
            ? itemsArr.map(it => `${it.name || it.product_name || it.description || ''}`).join(' ')
            : String(inv.items_snapshot || '');
        const itemNorm = normVn(itemText);
        const itemKeywords = [...new Set(
            itemNorm.split(' ').filter(w =>
                w.length >= 4 &&
                !ENTITY_STOPWORDS.has(w) &&
                !GENERIC_INDUSTRY_WORDS.has(w) &&
                !/^(chinh|hang|loai|bao|hanh|thang|nam|tam|chiec|cai|bo|met|cuon|thung|dien|luong|nhom|khung)$/.test(w)
            )
        )].slice(0, 12);

        const label = inv.invoice_no
            ? `${inv.invoice_symbol || ''}#${inv.invoice_no}`
            : (inv.draft_code || `NHÁP #${inv.id}`);

        return {
            id: Number(inv.id),
            label,
            invoice_no: inv.invoice_no || '',
            invoice_symbol: inv.invoice_symbol || '',
            company_name: inv.company_name || '',
            customer_name: inv.customer_name || '',
            tax_code: inv.tax_code || '',
            tax_clean: taxClean,
            total_amount: total,
            inv_date: invDate,
            inv_ms: invDate ? new Date(`${invDate}T00:00:00Z`).getTime() : 0,
            status: inv.status || '',
            is_issued: issued,
            names: allNames,
            compiled_names: allNames.map(precompileTargetName).filter(Boolean),
            item_keywords: itemKeywords
        };
    });
    const invById = new Map(invoices.map(i => [i.id, i]));
    const sameInvSumById = new Map();
    for (const t of inTxs) {
        const lid = Number(t.matched_invoice_id);
        if (lid > 0) {
            sameInvSumById.set(lid, (sameInvSumById.get(lid) || 0) + Math.round(parseFloat(t.amount) || 0));
        }
    }

    // Gom nhóm các GD IN theo cùng STK hoặc tên đối tác để phát hiện Thanh toán nhiều đợt (Split payments -> 1 HĐ)
    const txGroupsBySender = new Map();
    for (const t of inTxs) {
        const sKey = cleanAccountKey(t.remitter_account) || (t.remitter && t.remitter.trim().length >= 4 ? normVn(t.remitter) : '');
        if (!sKey) continue;
        if (!txGroupsBySender.has(sKey)) txGroupsBySender.set(sKey, []);
        txGroupsBySender.get(sKey).push(t);
    }

    for (const t of inTxs) {
        const amt = Math.round(parseFloat(t.amount) || 0);
        const txDate = fmtDateYmd(t.tx_date);
        const txMs = txDate ? new Date(`${txDate}T00:00:00Z`).getTime() : 0;
        const txTextRaw = `${t.remitter || ''} ${t.details || ''} ${t.ord_customer_name || ''}`;
        const txTextNorm = normVn(txTextRaw);
        const txPadded = ` ${txTextNorm} `;
        const txCompact = compactAlphaNum(txTextRaw);
        const txUpper = txTextRaw.toUpperCase();

        // Kiểm tra giao dịch đã gắn hóa đơn chưa
        const linkedInv = t.matched_invoice_id ? invById.get(Number(t.matched_invoice_id)) : null;

        if (linkedInv) {
            if (!linkedInv.is_issued) {
                summary.draft_not_signed_count++;
                summary.draft_not_signed_amount += amt;
                byTxId[t.id] = {
                    ai_status: 'DRAFT_NOT_SIGNED',
                    severity: 'HIGH',
                    badge: '📝 HĐ Nháp chưa ký số',
                    detail_note: `Đã lập ${linkedInv.label} (${linkedInv.total_amount.toLocaleString('vi-VN')}đ) nhưng CHƯA KÝ SỐ trên VinInvoice — cần ký phát hành để tránh phạt thuế!`,
                    amount_diff: amt - linkedInv.total_amount,
                    late_days: 0,
                    candidates: []
                };
                continue;
            }

            const amtDiff = amt - linkedInv.total_amount;
            const lateDays = (linkedInv.inv_ms && txMs) ? Math.round((linkedInv.inv_ms - txMs) / 86400000) : 0;
            // Kiểm tra có nhiều GD cùng gắn 1 HĐ này không (thanh toán nhiều đợt)
            const sameInvSum = sameInvSumById.get(linkedInv.id) || 0;
            const sumDiff = sameInvSum - linkedInv.total_amount;
            const isAmtMismatch = Math.abs(amtDiff) > 5000 && Math.abs(sumDiff) > 5000;
            const isLateIssued = lateDays > 7;

            if (isAmtMismatch || isLateIssued) {
                const notes = [];
                if (isAmtMismatch) notes.push(`Lệch tiền: Thực thu ${amt.toLocaleString('vi-VN')}đ vs HĐ ${linkedInv.label} ${linkedInv.total_amount.toLocaleString('vi-VN')}đ (chênh ${amtDiff > 0 ? '+' : ''}${amtDiff.toLocaleString('vi-VN')}đ)`);
                if (isLateIssued) notes.push(`Xuất HĐ sau ngày thu tiền ${lateDays} ngày (${txDate} → ${linkedInv.inv_date}) — lưu ý rủi ro thời điểm xuất HĐ NĐ 125`);
                summary.amount_or_date_diff_count++;
                summary.amount_or_date_diff_amount += amt;
                byTxId[t.id] = {
                    ai_status: 'AMOUNT_OR_DATE_DIFF',
                    severity: 'MEDIUM',
                    badge: isAmtMismatch ? '⚠️ Lệch tiền với HĐ' : `⏰ Xuất HĐ trễ ${lateDays} ngày`,
                    detail_note: notes.join(' · '),
                    amount_diff: amtDiff,
                    late_days: lateDays,
                    candidates: []
                };
            } else {
                summary.exact_issued_count++;
                summary.exact_issued_amount += amt;
                byTxId[t.id] = {
                    ai_status: 'EXACT_ISSUED',
                    severity: 'OK',
                    badge: '✅ Hợp lệ HĐ VAT',
                    detail_note: `Khớp chuẩn ${linkedInv.label} (${linkedInv.inv_date})`,
                    amount_diff: amtDiff,
                    late_days: lateDays,
                    candidates: []
                };
            }
            continue;
        }

        // CHƯA GẮN HÓA ĐƠN -> CHẠY AI QUÉT TOÀN BỘ KHO HÓA ĐƠN BÁN RA ĐỂ TÌM ỨNG VIÊN TRÙNG KHỚP
        const sKey = cleanAccountKey(t.remitter_account) || (t.remitter && t.remitter.trim().length >= 4 ? normVn(t.remitter) : '');
        const groupTxs = sKey ? (txGroupsBySender.get(sKey) || []) : [];
        const groupSum = groupTxs.length >= 2 ? groupTxs.reduce((s, x) => s + Math.round(parseFloat(x.amount) || 0), 0) : 0;

        const candidates = [];
        for (const inv of invoices) {
            if (inv.total_amount <= 0) continue;
            const dayDiff = (inv.inv_ms && txMs) ? Math.round((inv.inv_ms - txMs) / 86400000) : 0;
            if (Math.abs(dayDiff) > 90) continue;

            const diff = Math.abs(inv.total_amount - amt);
            const exactAmt = diff === 0;
            const closeAmt = diff <= 5000 || (diff / inv.total_amount <= 0.005);
            const splitMatch = groupSum > 0 && Math.abs(inv.total_amount - groupSum) <= 5000;
            const ordAmtMatch = t.ord_total_amount > 0 && Math.abs(inv.total_amount - t.ord_total_amount) <= 5000;

            let bestNm = { hit: false, score: 0, matched: [] };
            const cNames = inv.compiled_names;
            for (let ci = 0; ci < cNames.length; ci++) {
                const sc = scoreNameSimilarity(txTextNorm, txCompact, cNames[ci], txPadded);
                if (sc.score > bestNm.score) {
                    bestNm = sc;
                    if (bestNm.score >= 44) break;
                }
            }
            const taxClean = inv.tax_clean || '';
            const taxHit = taxClean.length >= 10 && txUpper.includes(taxClean);
            const itemHits = inv.item_keywords.filter(kw => txTextNorm.includes(kw));

            // Bỏ qua nếu không trùng tiền, không trùng tên, không trùng MST và không trùng hàng hóa
            if (!exactAmt && !closeAmt && !splitMatch && !ordAmtMatch && !bestNm.hit && !taxHit) continue;
            if (!exactAmt && !closeAmt && !splitMatch && !ordAmtMatch && bestNm.score < 30 && itemHits.length === 0) continue;

            let score = 0;
            const reasons = [];
            let matchType = 'SINGLE';

            if (exactAmt) { score += 48; reasons.push('Trùng 100% số tiền'); }
            else if (closeAmt) { score += 38; reasons.push(`Gần khớp số tiền (lệch ${diff.toLocaleString('vi-VN')}đ)`); }
            else if (splitMatch) { score += 42; matchType = 'SPLIT_MULTI_TX'; reasons.push(`Cộng gộp ${groupTxs.length} lần CK của khách = ${groupSum.toLocaleString('vi-VN')}đ khớp 100% HĐ`); }
            else if (ordAmtMatch) { score += 36; reasons.push('Khớp tổng tiền Đơn hàng'); }

            if (taxHit) { score += 40; reasons.push(`Trùng MST ${inv.tax_code}`); }
            else if (bestNm.hit) { score += Math.min(42, bestNm.score); reasons.push(`Khớp tên "${inv.company_name || inv.customer_name}" (${bestNm.matched.join(' ')})`); }

            if (itemHits.length > 0) {
                score += Math.min(18, itemHits.length * 9);
                reasons.push(`Trùng mặt hàng (${itemHits.slice(0, 3).join(', ')})`);
            }

            if (Math.abs(dayDiff) <= 5) { score += 12; reasons.push(`Cùng thời điểm (${dayDiff >= 0 ? '+' : ''}${dayDiff} ngày)`); }
            else if (Math.abs(dayDiff) <= 15) score += 7;
            else if (Math.abs(dayDiff) <= 35) score += 2;

            // Nếu chỉ trùng mỗi số tiền (tên không khớp — hay gặp khi khách dùng TK người thân chuyển!) thì vẫn đề xuất ở mức 52-60% khi sát ngày (±10 ngày)
            if (!bestNm.hit && !taxHit && itemHits.length === 0 && !splitMatch) {
                if (!exactAmt || Math.abs(dayDiff) > 10) continue;
                score = Math.min(62, score);
                reasons.push('⚠️ Lưu ý: Khác tên người chuyển (có thể dùng TK người thân/kế toán)');
            }

            score = Math.min(99, score);
            if (score >= 48) {
                candidates.push({
                    invoice_id: inv.id,
                    label: inv.label,
                    company_name: inv.company_name || inv.customer_name,
                    customer_name: inv.customer_name,
                    tax_code: inv.tax_code,
                    total_amount: inv.total_amount,
                    inv_date: inv.inv_date,
                    status: inv.status,
                    is_issued: inv.is_issued,
                    score,
                    match_type: matchType,
                    reasons
                });
            }
        }

        candidates.sort((a, b) => (b.is_issued - a.is_issued) || (b.score - a.score));
        const topCandidates = candidates.slice(0, 3);
        const top = topCandidates[0] || null;

        if (top && !top.is_issued && top.score >= 65) {
            summary.draft_not_signed_count++;
            summary.draft_not_signed_amount += amt;
            byTxId[t.id] = {
                ai_status: 'DRAFT_NOT_SIGNED',
                severity: 'HIGH',
                badge: `📝 Có HĐ Nháp ${top.label} (${top.score}%)`,
                detail_note: `AI tìm thấy HĐ nháp ${top.label} (${top.company_name}) nhưng CHƯA KÝ SỐ phát hành!`,
                amount_diff: amt - top.total_amount,
                late_days: 0,
                candidates: topCandidates
            };
        } else if (top && top.is_issued && top.score >= 52) {
            summary.ai_suggested_count++;
            summary.ai_suggested_amount += amt;
            byTxId[t.id] = {
                ai_status: 'AI_SUGGESTED_INV',
                severity: 'MEDIUM',
                badge: `🤖 AI gợi ý ${top.label} (${top.score}%)`,
                detail_note: `${top.reasons.join(' · ')} — Bấm chốt ngay để khớp sổ VAT!`,
                amount_diff: amt - top.total_amount,
                late_days: 0,
                candidates: topCandidates
            };
        } else if (t.vat_status === 'DEPOSIT_NO_INVOICE' || t.category === 'CUSTOMER_DEPOSIT') {
            summary.deposit_tracking_count++;
            summary.deposit_tracking_amount += amt;
            byTxId[t.id] = {
                ai_status: 'DEPOSIT_TRACKING',
                severity: 'INFO',
                badge: '⏳ Tiền cọc — Chờ giao hàng xuất HĐ',
                detail_note: 'Khoản đặt cọc/tạm ứng của khách — nhớ xuất HĐ VAT ngay khi bàn giao thiết bị/nghiệm thu.',
                amount_diff: 0,
                late_days: 0,
                candidates: topCandidates
            };
        } else {
            summary.no_invoice_risk_count++;
            summary.no_invoice_risk_amount += amt;
            byTxId[t.id] = {
                ai_status: 'NO_INVOICE_RISK',
                severity: 'CRITICAL',
                badge: '🚨 CHƯA CÓ HĐ BÁN RA',
                detail_note: 'Nguyên tắc thuế: Tiền đã vào TK Công ty nhưng AI không tìm thấy HĐ bán ra khớp trong toàn hệ thống — cần lập HĐ nháp hoặc kiểm tra lại nguồn tiền!',
                amount_diff: amt,
                late_days: 0,
                candidates: topCandidates
            };
        }
    }

    const taxableAmt = Math.max(0, summary.total_customer_in_amount - summary.deposit_tracking_amount);
    summary.compliance_rate_pct = taxableAmt > 0
        ? Math.round(((summary.exact_issued_amount + summary.amount_or_date_diff_amount) / taxableAmt) * 100)
        : 100;

    return { summary, by_tx_id: byTxId };
}

/**
 * TỔNG HỢP DỮ LIỆU HỢP ĐỒNG MƯỢN TIỀN 0% (GIÁM ĐỐC <-> CÔNG TY) & PHỤ LỤC ĐỐI CHIẾU SỔ TK 3388
 */
async function buildOwnerLoanContractData(db = pool, filters = {}, companyMeta = {}) {
    await ensureBankReconSchema(db);
    const batchId = filters.batchId ? parseInt(filters.batchId, 10) : null;
    const dateFrom = String(filters.dateFrom || '').trim();
    const dateTo = String(filters.dateTo || '').trim();

    const where = [`category IN ('OWNER_CAPITAL_IN', 'OWNER_DRAW_OUT')`];
    const params = [];
    if (batchId) { params.push(batchId); where.push(`batch_id = $${params.length}`); }
    if (dateFrom) { params.push(dateFrom); where.push(`tx_date >= $${params.length}::date`); }
    if (dateTo) { params.push(dateTo); where.push(`tx_date <= $${params.length}::date`); }

    const [txRes, shRes, setRes, batchRes, vaultRes] = await Promise.all([
        db.query(`
            SELECT * FROM bank_transactions
            WHERE ${where.join(' AND ')}
            ORDER BY tx_date ASC, row_index ASC, id ASC
        `, params),
        db.query(`SELECT full_name, id_card_number, phone, email, address, ownership_percentage FROM shareholders ORDER BY ownership_percentage DESC NULLS LAST, id ASC LIMIT 5`).catch(() => ({ rows: [] })),
        db.query(`SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('owner_loan_lender_profile', 'company_director_name', 'company_address', 'company_tax_code', 'company_phone', 'company_name')`).catch(() => ({ rows: [] })),
        batchId
            ? db.query(`SELECT * FROM bank_statement_batches WHERE id = $1 LIMIT 1`, [batchId]).catch(() => ({ rows: [] }))
            : db.query(`SELECT * FROM bank_statement_batches ORDER BY date_to DESC NULLS LAST, id DESC LIMIT 1`).catch(() => ({ rows: [] })),
        db.query(`SELECT id, vault_code, title, doc_number, doc_date, file_url, created_at FROM tax_vault_documents WHERE sub_category = 'HD_MUON_TIEN_3388' OR source_module = 'BANK_RECON_LOAN_3388' ORDER BY created_at DESC LIMIT 5`).catch(() => ({ rows: [] }))
    ]);

    const settingsMap = {};
    for (const r of (setRes.rows || [])) settingsMap[r.setting_key] = r.setting_value;
    const savedLender = parseJsonSafe(settingsMap.owner_loan_lender_profile, {});
    const primarySh = (shRes.rows || [])[0] || {};
    const latestBatch = (batchRes.rows || [])[0] || {};

    const txs = (txRes.rows || []);
    let runningBalance = 0;
    let totalIn = 0;
    let totalOut = 0;
    let maxPeakBalance = 0;
    const ownerAccountsMap = new Map();

    const ledgerRows = txs.map((r, idx) => {
        const amt = Math.round(parseFloat(r.amount) || 0);
        const isIn = r.direction === 'IN';
        if (isIn) {
            totalIn += amt;
            runningBalance += amt;
        } else {
            totalOut += amt;
            runningBalance -= amt;
        }
        if (runningBalance > maxPeakBalance) maxPeakBalance = runningBalance;

        const accKey = r.remitter_account || r.remitter || 'TK_CA_NHAN';
        if (!ownerAccountsMap.has(accKey)) {
            ownerAccountsMap.set(accKey, {
                account_no: r.remitter_account || '',
                holder: r.remitter || savedLender.full_name || primarySh.full_name || 'Đỗ Minh Trí',
                bank_name: r.remitter_bank || latestBatch.bank_name || 'Techcombank',
                total_in: 0,
                total_out: 0
            });
        }
        const oa = ownerAccountsMap.get(accKey);
        if (isIn) oa.total_in += amt;
        else oa.total_out += amt;

        return {
            stt: idx + 1,
            id: Number(r.id),
            tx_date: fmtDateYmd(r.tx_date),
            tx_no: r.tx_no || '',
            direction: r.direction,
            remitter: r.remitter || '',
            remitter_account: r.remitter_account || '',
            remitter_bank: r.remitter_bank || '',
            details: r.details || '',
            amount_in: isIn ? amt : 0,
            amount_out: !isIn ? amt : 0,
            running_balance: runningBalance
        };
    });

    const firstDate = ledgerRows.length ? ledgerRows[0].tx_date : (dateFrom || fmtDateYmd(latestBatch.date_from) || new Date().toISOString().slice(0, 10));
    const lastDate = ledgerRows.length ? ledgerRows[ledgerRows.length - 1].tx_date : (dateTo || fmtDateYmd(latestBatch.date_to) || new Date().toISOString().slice(0, 10));
    const yearStr = (firstDate || '').slice(0, 4) || String(new Date().getFullYear());
    const qNum = Math.ceil((parseInt((lastDate || '2025-01-01').slice(5, 7), 10) || 1) / 3);
    const periodTag = `${yearStr}-Q${qNum}`;

    // Hạn mức đề xuất = làm tròn lên bội 500tr từ max(totalIn, maxPeakBalance)
    const suggestedLimit = Math.max(500000000, Math.ceil(Math.max(totalIn, maxPeakBalance, 100000000) / 500000000) * 500000000);
    const detectedLenderName = savedLender.full_name || primarySh.full_name || (ledgerRows[0]?.remitter ? ledgerRows[0].remitter : 'ĐỖ MINH TRÍ');

    const lender = {
        full_name: detectedLenderName,
        position: savedLender.position || 'Giám đốc / Chủ sở hữu',
        cccd: savedLender.cccd || primarySh.id_card_number || '',
        cccd_date: savedLender.cccd_date || '',
        cccd_place: savedLender.cccd_place || 'Cục Cảnh sát QLHC về TTXH',
        address: savedLender.address || primarySh.address || '',
        phone: savedLender.phone || primarySh.phone || '',
        accounts: Array.from(ownerAccountsMap.values())
    };

    const borrower = {
        company_code: companyMeta.code || 'HQ',
        company_name: companyMeta.name || settingsMap.company_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
        tax_code: companyMeta.tax_code || settingsMap.company_tax_code || '0315614349',
        address: companyMeta.address || settingsMap.company_address || '',
        phone: companyMeta.phone || settingsMap.company_phone || '',
        representative: savedLender.company_representative || settingsMap.company_director_name || detectedLenderName,
        representative_title: savedLender.company_rep_title || 'Giám đốc',
        bank_name: latestBatch.bank_name || 'Ngân hàng TMCP Kỹ Thương Việt Nam (Techcombank)',
        bank_account: latestBatch.account_no || (txs[0]?.account_no) || ''
    };

    const contract = {
        contract_no: savedLender.contract_no || `HĐMT-3388/${yearStr}/${borrower.company_code}-01`,
        sign_date: savedLender.sign_date || firstDate,
        reconcile_date: lastDate,
        period_from: firstDate,
        period_to: lastDate,
        period_tag: periodTag,
        term_months: Number(savedLender.term_months) || 12,
        interest_rate: '0% / năm (Không tính lãi)',
        max_limit: Number(savedLender.max_limit) || suggestedLimit,
        max_limit_words: numberToVietnameseWords(Number(savedLender.max_limit) || suggestedLimit),
        total_in: totalIn,
        total_in_words: numberToVietnameseWords(totalIn),
        total_out: totalOut,
        total_out_words: numberToVietnameseWords(totalOut),
        net_balance: runningBalance,
        net_balance_words: numberToVietnameseWords(Math.abs(runningBalance)),
        peak_balance: maxPeakBalance,
        tx_count: ledgerRows.length
    };

    return {
        contract,
        lender,
        borrower,
        ledger_rows: ledgerRows,
        saved_vault_contracts: vaultRes.rows || []
    };
}

/**
 * CẢNH BÁO SAI SÓT XUYÊN MODULE (DÙNG CHUNG CHO BÁO CÁO THUẾ, HÓA ĐƠN VAT, CÔNG NỢ NCC 331 & KÉT SẮT)
 * Tối ưu: Hỗ trợ lọc theo `mode` ('PAYABLES' bỏ qua quét HĐ bán ra 9s!) + cache 60s chống tính trùng lặp.
 */
const _crossModuleAlertsCache = new Map();
const _crossModuleAlertsInFlight = new Map();
const CROSS_ALERTS_TTL_MS = 60 * 1000;

function clearCrossModuleAlertsCache() {
    _crossModuleAlertsCache.clear();
}

async function buildCrossModuleAlerts(db = pool, options = {}) {
    const mode = String(options.mode || 'ALL').toUpperCase();
    const force = Boolean(options.force);
    const ctxCode = (db && typeof db.getCompanyContext === 'function' && db.getCompanyContext()?.code) || 'HQ';
    const cacheKey = `${ctxCode}:${mode}`;

    if (!force) {
        const cached = _crossModuleAlertsCache.get(cacheKey);
        if (cached && (Date.now() - cached.ts) < CROSS_ALERTS_TTL_MS) {
            return cached.data;
        }
        // Nếu đã có bản FULL ('ALL') còn tươi thì tái sử dụng luôn cho mọi mode con
        if (mode !== 'ALL') {
            const fullCached = _crossModuleAlertsCache.get(`${ctxCode}:ALL`);
            if (fullCached && (Date.now() - fullCached.ts) < CROSS_ALERTS_TTL_MS) {
                return fullCached.data;
            }
        }
        const inflight = _crossModuleAlertsInFlight.get(cacheKey);
        if (inflight) return inflight;
    }

    const runPromise = (async () => {
        await ensureBankReconSchema(db);
        const needInvMatch = (mode !== 'PAYABLES');
        const needSupRecon = (mode !== 'VAT');
        const needCfo = (mode !== 'VAT');

        const [batchRes, txRes, vaultContractRes] = await Promise.all([
            db.query(`SELECT id, bank_name, account_no, period_label, date_from, date_to, tx_count, closing_balance FROM bank_statement_batches ORDER BY date_to DESC NULLS LAST, id DESC LIMIT 1`),
            db.query(`
                SELECT bt.*, o.total_amount AS ord_total_amount, o.customer_name AS ord_customer_name
                FROM bank_transactions bt
                LEFT JOIN orders o ON o.id = bt.matched_order_id
                ORDER BY bt.tx_date DESC, bt.id DESC
                LIMIT 2000
            `),
            needCfo
                ? db.query(`SELECT id, title, doc_number, doc_date, created_at FROM tax_vault_documents WHERE sub_category = 'HD_MUON_TIEN_3388' OR source_module = 'BANK_RECON_LOAN_3388' ORDER BY created_at DESC LIMIT 1`).catch(() => ({ rows: [] }))
                : Promise.resolve({ rows: [] })
        ]);

        const latestBatch = batchRes.rows?.[0] || null;
        const allTxs = txRes.rows || [];
        if (!latestBatch && allTxs.length === 0) {
            const emptyRes = {
                has_data: false,
                latest_batch: null,
                missing_vat: { count: 0, total_amount: 0, ai_suggested_count: 0, draft_count: 0, diff_count: 0, deposit_count: 0, deposit_amount: 0, compliance_rate_pct: 100 },
                supplier_ap: { missing_erp_count: 0, missing_erp_amount: 0, erp_not_in_bank_count: 0, erp_not_in_bank_amount: 0, unregistered_count: 0, unregistered_amount: 0, duplicate_sp_count: 0, suspicious_po_count: 0, suspicious_po_amount: 0, overpaid_count: 0, bank_pay_no_vat_count: 0, total_anomaly_suppliers: 0 },
                owner_3388: { total_in: 0, total_out: 0, net_balance: 0, tx_count: 0, has_saved_contract: false }
            };
            _crossModuleAlertsCache.set(cacheKey, { ts: Date.now(), data: emptyRes });
            return emptyRes;
        }

        const [aiInv, supRecon, cfoReport] = await Promise.all([
            needInvMatch ? analyzeIncomingInvoiceMatches(db, allTxs) : Promise.resolve({ summary: {} }),
            needSupRecon ? buildSupplierDebtReconciliation(db, {}) : Promise.resolve({ ap_audit: {} }),
            needCfo ? buildOwnerAndFiveStreamReport(db, allTxs) : Promise.resolve({ owner_ledger: {}, unregistered_suppliers: [] })
        ]);

        const sInv = aiInv.summary || {};
        const ap = supRecon.ap_audit || {};
        const ol = cfoReport.owner_ledger || {};
        const savedVault = vaultContractRes.rows?.[0] || null;

        const result = {
            has_data: true,
            latest_batch: latestBatch ? {
                id: Number(latestBatch.id),
                bank_name: latestBatch.bank_name || 'Ngân hàng',
                account_no: latestBatch.account_no || '',
                period_label: latestBatch.period_label || '',
                date_from: fmtDateYmd(latestBatch.date_from),
                date_to: fmtDateYmd(latestBatch.date_to),
                tx_count: Number(latestBatch.tx_count) || 0,
                closing_balance: Math.round(parseFloat(latestBatch.closing_balance) || 0)
            } : null,
            missing_vat: {
                count: (sInv.no_invoice_risk_count || 0) + (sInv.ai_suggested_count || 0) + (sInv.draft_not_signed_count || 0),
                total_amount: (sInv.no_invoice_risk_amount || 0) + (sInv.ai_suggested_amount || 0) + (sInv.draft_not_signed_amount || 0),
                no_invoice_risk_count: sInv.no_invoice_risk_count || 0,
                no_invoice_risk_amount: sInv.no_invoice_risk_amount || 0,
                ai_suggested_count: sInv.ai_suggested_count || 0,
                ai_suggested_amount: sInv.ai_suggested_amount || 0,
                draft_count: sInv.draft_not_signed_count || 0,
                draft_amount: sInv.draft_not_signed_amount || 0,
                diff_count: sInv.amount_or_date_diff_count || 0,
                diff_amount: sInv.amount_or_date_diff_amount || 0,
                deposit_count: sInv.deposit_tracking_count || 0,
                deposit_amount: sInv.deposit_tracking_amount || 0,
                compliance_rate_pct: sInv.compliance_rate_pct !== undefined ? sInv.compliance_rate_pct : 100
            },
            supplier_ap: {
                missing_erp_count: ap.bank_paid_missing_erp_count || 0,
                missing_erp_amount: ap.bank_paid_missing_erp_amount || 0,
                erp_not_in_bank_count: ap.erp_unc_missing_in_bank_count || 0,
                erp_not_in_bank_amount: ap.erp_unc_missing_in_bank_amount || 0,
                unregistered_count: (cfoReport.unregistered_suppliers || []).length,
                unregistered_amount: (cfoReport.unregistered_suppliers || []).reduce((s, u) => s + (u.total_paid || 0), 0),
                duplicate_sp_count: ap.duplicate_erp_payment_count || 0,
                suspicious_po_count: ap.suspicious_po_count || 0,
                suspicious_po_amount: ap.suspicious_po_amount || 0,
                overpaid_count: ap.overpaid_supplier_count || 0,
                bank_pay_no_vat_count: ap.bank_pay_no_vat_count || 0,
                total_anomaly_suppliers: ap.suppliers_with_anomalies || 0
            },
            owner_3388: {
                total_in: ol.total_in || 0,
                total_out: ol.total_out || 0,
                net_balance: ol.net_company_owes_owner || 0,
                tx_count: (ol.transactions || []).length,
                has_saved_contract: Boolean(savedVault),
                latest_contract_title: savedVault ? savedVault.title : '',
                latest_contract_date: savedVault ? fmtDateYmd(savedVault.doc_date || savedVault.created_at) : ''
            }
        };
        _crossModuleAlertsCache.set(cacheKey, { ts: Date.now(), data: result });
        return result;
    })();

    _crossModuleAlertsInFlight.set(cacheKey, runPromise);
    try {
        return await runPromise;
    } finally {
        _crossModuleAlertsInFlight.delete(cacheKey);
    }
}

module.exports = {
    ensureBankReconSchema,
    extractOrderCodeCandidates,
    runAutoReconciliation,
    buildSupplierDebtReconciliation,
    buildOwnerAndFiveStreamReport,
    saveCounterpartyRule,
    numberToVietnameseWords,
    analyzeIncomingInvoiceMatches,
    buildOwnerLoanContractData,
    buildCrossModuleAlerts,
    clearCrossModuleAlertsCache
};
