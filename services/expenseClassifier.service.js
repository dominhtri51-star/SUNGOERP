/**
 * SUNGO ERP – Phân loại dòng tiền Sổ Quỹ (THU & CHI) và tính đúng CHI PHÍ HOẠT ĐỘNG (OPEX)
 *
 * Vì sao cần: Sổ Quỹ (cash_transactions) ghi MỌI dòng tiền. Nhiều module tự đẩy phiếu sang
 * (lương, trả vay, góp/rút vốn, thu tiền hợp đồng...) mà không ghi danh mục → cột category nhận
 * giá trị mặc định của DB là 'Vận hành chung', nên mọi thứ trông như chi phí vận hành.
 * Bản cũ của báo cáo còn cộng tất cả khoản CHI vào OPEX nên con số bị đội lên.
 *
 * Module này CHỈ ĐỌC, không sửa dữ liệu cũ:
 *   - cashCategorySql(): suy ra "danh mục hiệu lực" cho từng phiếu (theo mã phiếu, cost_type,
 *     ghi chú, danh sách NCC) – phiếu cũ bị gán 'Vận hành chung' sẽ hiển thị đúng danh mục.
 *   - cashGroupSql() / cashInGroupSql(): nhóm của phiếu CHI / THU.
 *   - CATALOG + metaFor(): danh mục chuẩn dùng chung cho form và cho các module ghi phiếu mới.
 *
 * Nhóm CHI:
 *   OPEX      – chi phí hoạt động (tính vào OPEX & lợi nhuận ròng)
 *   SUPPLIER  – trả nhà cung cấp / mua hàng hoá, vật tư (đã nằm trong giá vốn)
 *   PAYROLL   – phiếu chi lương từ Bảng Lương (chi phí lương lấy từ bảng lương để không cộng trùng)
 *   LOAN      – trả nợ vay (gốc + lãi; lãi đã ghi riêng vào bảng expenses)
 *   EQUITY    – rút vốn / chia cổ tức
 *   REFUND    – hoàn cọc / trả tiền khách
 *   TRANSFER  – chuyển tiền nội bộ giữa các quỹ
 *   MIRROR    – (chỉ bảng expenses) bản sao của một phiếu chi đã có trong Sổ Quỹ
 * Nhóm THU:
 *   SALES (bán hàng / hợp đồng), DEPOSIT (cọc & công nợ KH), CAPITAL (góp vốn),
 *   LOAN_IN (nhận tiền vay), TRANSFER (chuyển quỹ), OTHER_IN (thu khác)
 */
const GROUP_LABELS = {
    OPEX: 'Chi phí hoạt động',
    SUPPLIER: 'Trả nhà cung cấp / mua hàng hoá',
    PAYROLL: 'Phiếu chi lương (đã tính theo bảng lương)',
    LOAN: 'Trả nợ vay (gốc + lãi)',
    EQUITY: 'Rút vốn / chia cổ tức',
    REFUND: 'Hoàn cọc / trả tiền khách',
    TRANSFER: 'Chuyển tiền nội bộ',
    MIRROR: 'Bản sao trùng (hoá đơn đã có trong Sổ Quỹ)',
    SALES: 'Thu bán hàng / hợp đồng',
    DEPOSIT: 'Thu cọc & công nợ khách hàng',
    CAPITAL: 'Góp vốn chủ sở hữu',
    LOAN_IN: 'Nhận tiền vay',
    OTHER_IN: 'Thu khác'
};

const GROUP_REASONS = {
    SUPPLIER: 'Tiền hàng đã được tính vào giá vốn khi bán, không phải chi phí hoạt động',
    PAYROLL: 'Chi phí lương lấy theo bảng lương (lương gộp + BHXH DN) để không cộng 2 lần',
    LOAN: 'Tiền gốc là trả nợ; tiền lãi đã được tính riêng vào chi phí lãi vay',
    EQUITY: 'Giao dịch vốn chủ sở hữu, không phải chi phí',
    REFUND: 'Trả lại tiền của khách, không phải chi phí',
    TRANSFER: 'Chỉ chuyển tiền giữa các quỹ của công ty',
    MIRROR: 'Đã được tính 1 lần ở phiếu chi tương ứng trong Sổ Quỹ'
};

/**
 * Danh mục chuẩn. v = giá trị lưu DB (giữ nguyên các giá trị cũ để dữ liệu cũ vẫn khớp).
 * type: CHI | THU | BOTH ; auto: chỉ do hệ thống tự ghi (không hiện trong form lập phiếu tay)
 */
const CATALOG = [
    // ---- CHI: chi phí hoạt động ----
    { v: 'Chi phí Giao hàng & Vận chuyển', t: 'Giao hàng & Logistics', type: 'CHI', grp: 'OPEX', icon: '📦' },
    { v: 'Chi phí Thuê Mặt bằng, Kho, Văn phòng', t: 'Thuê mặt bằng / Kho / VP', type: 'CHI', grp: 'OPEX', icon: '🏢' },
    { v: 'Chi phí Nhân công Thời vụ / Bốc xếp', t: 'Nhân công thời vụ / Bốc xếp', type: 'CHI', grp: 'OPEX', icon: '👷' },
    { v: 'Chi lương, thưởng, phụ cấp (chi tay)', t: 'Lương / thưởng chi tay (ngoài Bảng Lương)', type: 'CHI', grp: 'OPEX', icon: '👥' },
    { v: 'Chi phí Tiếp khách & Đối ngoại', t: 'Tiếp khách & Đối ngoại', type: 'CHI', grp: 'OPEX', icon: '☕' },
    { v: 'Chi phí Marketing & Bán hàng', t: 'Marketing & Bán hàng', type: 'CHI', grp: 'OPEX', icon: '📢' },
    { v: 'Điện, nước, Internet & Điện thoại', t: 'Điện, nước, Internet, ĐT', type: 'CHI', grp: 'OPEX', icon: '💡' },
    { v: 'Chi phí Vay mượn Vốn Chủ sở hữu', t: 'Lãi vay & chi phí tài chính', type: 'CHI', grp: 'OPEX', icon: '💰' },
    { v: 'Vận hành chung', t: 'Vận hành chung / Văn phòng', type: 'CHI', grp: 'OPEX', icon: '⚙️' },
    // ---- CHI: không phải chi phí hoạt động ----
    { v: 'Thanh toán Nhà Cung Cấp / Vật tư', t: 'Trả nhà cung cấp / Mua hàng', type: 'CHI', grp: 'SUPPLIER', icon: '🛒' },
    { v: 'Trả nợ vay (gốc)', t: 'Trả nợ vay (tiền gốc)', type: 'CHI', grp: 'LOAN', icon: '🏦' },
    { v: 'Rút vốn / Chia cổ tức', t: 'Rút vốn / Chia cổ tức', type: 'CHI', grp: 'EQUITY', icon: '👑' },
    { v: 'Chi hoàn cọc / trả khách hàng', t: 'Hoàn cọc / Trả tiền khách', type: 'CHI', grp: 'REFUND', icon: '🔄' },
    // ---- CHI: do hệ thống tự ghi ----
    { v: 'Chi lương theo Bảng Lương', t: 'Lương theo Bảng Lương', type: 'CHI', grp: 'PAYROLL', icon: '👥', auto: true },
    { v: 'Chi thưởng Tết theo Bảng Lương', t: 'Thưởng Tết theo Bảng Lương', type: 'CHI', grp: 'PAYROLL', icon: '🧧', auto: true },
    { v: 'Trả nợ vay ngân hàng (gốc + lãi)', t: 'Trả nợ vay ngân hàng', type: 'CHI', grp: 'LOAN', icon: '🏦', auto: true },
    { v: 'Phí vận chuyển giao hàng', t: 'Phí vận chuyển (đơn hàng)', type: 'CHI', grp: 'OPEX', icon: '🚚', auto: true },
    { v: 'Phí gửi hàng ra chành', t: 'Phí gửi chành (đơn hàng)', type: 'CHI', grp: 'OPEX', icon: '🚛', auto: true },
    { v: 'Phí đóng gói hàng hóa', t: 'Phí đóng gói (đơn hàng)', type: 'CHI', grp: 'OPEX', icon: '📦', auto: true },
    { v: 'Phí bốc xếp & nâng hạ', t: 'Phí bốc xếp (đơn hàng)', type: 'CHI', grp: 'OPEX', icon: '🏗️', auto: true },
    { v: 'Chi phí phụ trợ đơn hàng', t: 'Chi phí phụ trợ đơn hàng', type: 'CHI', grp: 'OPEX', icon: '🧾', auto: true },
    // ---- THU ----
    { v: 'Thu tiền hàng', t: 'Thu tiền hàng', type: 'THU', grp: 'SALES', icon: '💵' },
    { v: 'Thu tiền hợp đồng / công trình', t: 'Thu tiền hợp đồng / công trình', type: 'THU', grp: 'SALES', icon: '📑' },
    { v: 'Thu tiền cọc / công nợ khách hàng', t: 'Thu cọc / công nợ khách hàng', type: 'THU', grp: 'DEPOSIT', icon: '🤝' },
    { v: 'Góp vốn chủ sở hữu', t: 'Góp vốn chủ sở hữu', type: 'THU', grp: 'CAPITAL', icon: '👑' },
    { v: 'Nhận tiền vay', t: 'Nhận tiền vay (ngân hàng / cá nhân)', type: 'THU', grp: 'LOAN_IN', icon: '🏦' },
    { v: 'NCC hoàn tiền / trả lại', t: 'NCC hoàn tiền / trả lại', type: 'THU', grp: 'OTHER_IN', icon: '↩️' },
    { v: 'Thu khác', t: 'Thu khác', type: 'THU', grp: 'OTHER_IN', icon: '➕' },
    // ---- Cả hai ----
    { v: 'Chuyển quỹ nội bộ', t: 'Chuyển quỹ nội bộ (TM ⇄ NH)', type: 'BOTH', grp: 'TRANSFER', icon: '🔁' }
];

// cost_type ghi kèm phiếu mới theo nhóm (để phân loại chắc chắn, không phải đoán)
const GROUP_COST_TYPE = {
    OPEX: 'OPEX', SUPPLIER: 'SUPPLIER', PAYROLL: 'PAYROLL', LOAN: 'LOAN', EQUITY: 'EQUITY',
    REFUND: 'REFUND', TRANSFER: 'TRANSFER', SALES: 'SALES', DEPOSIT: 'DEPOSIT', CAPITAL: 'CAPITAL',
    LOAN_IN: 'LOAN_IN', OTHER_IN: 'OTHER_IN'
};

/** Thông tin danh mục (nhóm + cost_type) cho phiếu mới. Không có trong danh mục chuẩn → OPEX / OTHER_IN */
function metaFor(category, type) {
    const c = String(category || '').trim();
    const hit = CATALOG.find(x => x.v === c && (x.type === 'BOTH' || x.type === type));
    let grp = hit ? hit.grp : null;
    if (!grp) {
        const low = c.toLowerCase();
        if (type === 'THU') grp = /góp vốn/.test(low) ? 'CAPITAL' : /vay/.test(low) ? 'LOAN_IN' : /cọc|công nợ/.test(low) ? 'DEPOSIT' : /tiền hàng|hợp đồng|bán hàng/.test(low) ? 'SALES' : /chuyển quỹ/.test(low) ? 'TRANSFER' : 'OTHER_IN';
        else grp = /nhà cung cấp|ncc|vật tư|nhập hàng|mua hàng|tiền hàng/.test(low) ? 'SUPPLIER' : /hoàn cọc|trả khách/.test(low) ? 'REFUND' : /chuyển quỹ/.test(low) ? 'TRANSFER' : 'OPEX';
    }
    return { group: grp, cost_type: GROUP_COST_TYPE[grp] || null, known: !!hit };
}

const SUPPLIER_CAT = ['%nhà cung cấp%', '%ncc%', '%vật tư%', '%nhập hàng%', '%giá vốn%', '%mua hàng%', '%tiền hàng%'];
const REFUND_CAT = ['%hoàn cọc%', '%trả khách%', '%hoàn tiền khách%', '%trả lại tiền%'];
const TRANSFER_CAT = ['%chuyển quỹ%', '%chuyển nội bộ%', '%nộp tiền vào tài khoản%', '%rút tiền về quỹ%'];
const LOAN_CAT = ['trả nợ vay%', '%trả gốc vay%'];
const EQUITY_CAT = ['%rút vốn%', '%cổ tức%'];
// cost_type do module Đơn hàng / form Sổ Chi ghi cho chi phí vận hành thật
const OPEX_COST_TYPES = "('OPEX', 'SHIPPING', 'STATION', 'PACKAGING', 'HANDLING')";
// Các dòng bảng expenses do hệ thống tự sinh cho chi phí KHÔNG có phiếu chi tương ứng 1-1
const SYSTEM_EXPENSE_CATS = ['LƯƠNG & NHÂN SỰ', 'BẢO HIỂM DOANH NGHIỆP', 'CHI PHÍ LÃI VAY'];
const DEFAULT_CATS = "('', 'vận hành chung')";

const likeAny = (col, pats) => '(' + pats.map(p => `${col} ILIKE '${p.replace(/'/g, "''")}'`).join(' OR ') + ')';

// Có các bảng phụ để nhận diện phiếu trả NCC không? (kiểm tra 1 lần, cache)
let featurePromise = null;
function detectFeatures(pool) {
    if (!featurePromise) {
        featurePromise = pool.query(`
            SELECT to_regclass('public.supplier_payments') IS NOT NULL AS has_sp,
                   to_regclass('public.suppliers') IS NOT NULL AS has_sup,
                   EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'cost_type') AS has_cost_type,
                   EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'order_id') AS has_order_id
        `).then(r => r.rows[0]).catch(() => { featurePromise = null; return { has_sp: false, has_sup: false, has_cost_type: false, has_order_id: false }; });
    }
    return featurePromise;
}

function parts(f, a) {
    return {
        costType: f.has_cost_type ? `UPPER(COALESCE(${a}.cost_type, ''))` : `''`,
        cat: `COALESCE(${a}.category, '')`,
        catDefault: `LOWER(TRIM(COALESCE(${a}.category, ''))) IN ${DEFAULT_CATS}`,
        notes: `COALESCE(${a}.notes, '')`,
        code: `COALESCE(${a}.code, '')`,
        isOrderFee: `(${f.has_order_id ? `${a}.order_id IS NOT NULL OR ` : ''}COALESCE(${a}.code, '') LIKE 'PC-KP-%')`
    };
}

/** Dấu hiệu phiếu CHI là trả NCC dù danh mục để mặc định (ghi chú / bảng supplier_payments / tên NCC) */
function supplierHintSql(f, a) {
    const { notes } = parts(f, a);
    const list = [`${notes} ILIKE 'Thanh toán NCC%'`, `${notes} ILIKE 'Thanh toán tiền hàng NCC%'`];
    if (f.has_sp) list.push(`EXISTS (SELECT 1 FROM supplier_payments sp WHERE sp.payment_code = ${a}.code)`);
    if (f.has_sup) list.push(`EXISTS (SELECT 1 FROM suppliers s WHERE s.name IS NOT NULL AND s.name <> '' AND LOWER(TRIM(s.name)) = LOWER(TRIM(${a}.target_name)))`);
    return '(' + list.join(' OR ') + ')';
}

/** Nhóm của 1 phiếu CHI trong cash_transactions (alias mặc định ct) */
function cashGroupSql(f, a = 'ct') {
    const { costType, cat, catDefault, notes, code, isOrderFee } = parts(f, a);
    return `(CASE
        WHEN ${code} LIKE 'PC-LUONG-%' OR ${code} LIKE 'PC-THUONG-TET-%' OR ${costType} = 'PAYROLL' THEN 'PAYROLL'
        WHEN ${code} LIKE 'PC-VAY-%' OR ${costType} = 'LOAN' THEN 'LOAN'
        WHEN ${code} LIKE 'PC-RUTVON-%' OR ${code} LIKE 'PC-COTUC-%' OR ${costType} = 'EQUITY' THEN 'EQUITY'
        WHEN ${costType} = 'REFUND' THEN 'REFUND'
        WHEN ${costType} = 'TRANSFER' THEN 'TRANSFER'
        WHEN ${costType} IN ('COGS', 'SUPPLIER') THEN 'SUPPLIER'
        WHEN ${costType} IN ('SHIPPING', 'STATION', 'PACKAGING', 'HANDLING') OR (${costType} = 'OTHER' AND ${isOrderFee}) THEN 'OPEX'
        WHEN ${likeAny(cat, REFUND_CAT)} THEN 'REFUND'
        WHEN ${likeAny(cat, TRANSFER_CAT)} THEN 'TRANSFER'
        WHEN ${likeAny(cat, LOAN_CAT)} THEN 'LOAN'
        WHEN ${likeAny(cat, EQUITY_CAT)} THEN 'EQUITY'
        WHEN ${likeAny(cat, SUPPLIER_CAT)} OR ${notes} ILIKE 'Thanh toán NCC%' OR ${notes} ILIKE 'Thanh toán tiền hàng NCC%' THEN 'SUPPLIER'
        WHEN ${catDefault} AND ${costType} NOT IN ${OPEX_COST_TYPES} AND ${supplierHintSql(f, a)} THEN 'SUPPLIER'
        ELSE 'OPEX'
    END)`;
}

/** Nhóm của 1 phiếu THU trong cash_transactions */
function cashInGroupSql(f, a = 'ct') {
    const { costType, cat, code } = parts(f, a);
    return `(CASE
        WHEN ${costType} IN ('SALES', 'DEPOSIT', 'CAPITAL', 'LOAN_IN', 'TRANSFER', 'OTHER_IN') THEN ${costType}
        WHEN ${code} LIKE 'PT-VON-%' OR ${cat} ILIKE '%góp vốn%' THEN 'CAPITAL'
        WHEN ${likeAny(cat, TRANSFER_CAT)} THEN 'TRANSFER'
        WHEN ${cat} ILIKE '%vay%' OR ${cat} ILIKE '%giải ngân%' THEN 'LOAN_IN'
        WHEN ${cat} ILIKE '%cọc%' OR ${cat} ILIKE '%công nợ%' THEN 'DEPOSIT'
        WHEN ${code} LIKE 'PT-HĐ-%' OR ${cat} ILIKE '%tiền hàng%' OR ${cat} ILIKE '%hợp đồng%' OR ${cat} ILIKE '%bán hàng%' THEN 'SALES'
        ELSE 'OTHER_IN'
    END)`;
}

/** Nhóm cho cả THU lẫn CHI */
function cashFlowGroupSql(f, a = 'ct') {
    return `(CASE WHEN ${a}.type = 'THU' THEN ${cashInGroupSql(f, a)} ELSE ${cashGroupSql(f, a)} END)`;
}

/**
 * Danh mục hiệu lực (để hiển thị & lọc): phiếu do hệ thống tự đẩy sang mà bị gán mặc định
 * 'Vận hành chung' sẽ được hiển thị đúng danh mục. Danh mục người dùng chọn cụ thể được giữ nguyên.
 */
function cashCategorySql(f, a = 'ct') {
    const { costType, cat, catDefault, code } = parts(f, a);
    return `(CASE
        WHEN ${code} LIKE 'PC-LUONG-%' THEN 'Chi lương theo Bảng Lương'
        WHEN ${code} LIKE 'PC-THUONG-TET-%' THEN 'Chi thưởng Tết theo Bảng Lương'
        WHEN ${code} LIKE 'PC-VAY-%' THEN 'Trả nợ vay ngân hàng (gốc + lãi)'
        WHEN ${code} LIKE 'PC-RUTVON-%' OR ${code} LIKE 'PC-COTUC-%' THEN 'Rút vốn / Chia cổ tức'
        WHEN ${code} LIKE 'PT-VON-%' THEN 'Góp vốn chủ sở hữu'
        WHEN ${code} LIKE 'PT-HĐ-%' AND ${catDefault} THEN 'Thu tiền hợp đồng / công trình'
        WHEN NOT (${catDefault}) THEN TRIM(${cat})
        WHEN ${a}.type = 'THU' THEN 'Thu khác'
        WHEN ${costType} IN ('COGS', 'SUPPLIER') OR (${costType} NOT IN ${OPEX_COST_TYPES} AND ${supplierHintSql(f, a)}) THEN 'Thanh toán Nhà Cung Cấp / Vật tư'
        WHEN ${costType} = 'REFUND' THEN 'Chi hoàn cọc / trả khách hàng'
        WHEN ${costType} = 'TRANSFER' THEN 'Chuyển quỹ nội bộ'
        ELSE 'Vận hành chung'
    END)`;
}

/** Nhóm của 1 dòng bảng expenses (alias mặc định e) */
function expenseGroupSql(f, a = 'e') {
    const sysList = SYSTEM_EXPENSE_CATS.map(c => `'${c}'`).join(', ');
    const cat = `COALESCE(${a}.category, '')`;
    return `(CASE
        WHEN UPPER(${cat}) IN (${sysList}) THEN 'OPEX'
        WHEN EXISTS (
            SELECT 1 FROM cash_transactions m
            WHERE m.type = 'CHI'
              AND (
                    (m.amount = ${a}.total_amount AND LOWER(TRIM(COALESCE(m.target_name, ''))) = LOWER(TRIM(COALESCE(${a}.vendor_name, '')))
                     AND ABS(DATE(m.created_at) - ${a}.expense_date) <= 1)
                 OR (LENGTH(COALESCE(${a}.description, '')) > 5 AND m.code IS NOT NULL AND LENGTH(m.code) > 3 AND ${a}.description LIKE '%' || m.code || '%')
              )
        ) THEN 'MIRROR'
        WHEN ${likeAny(cat, SUPPLIER_CAT)} OR ${cat} ILIKE '%hàng hóa & vật tư%' THEN 'SUPPLIER'
        WHEN ${likeAny(cat, REFUND_CAT)} THEN 'REFUND'
        ELSE 'OPEX'
    END)`;
}

/**
 * SQL liệt kê TẤT CẢ khoản chi trong kỳ kèm nhóm:
 *   (src, ts [giờ VN], category, amount, grp, code, target, notes)
 * cashWhere / expWhere: điều kiện lọc ngày (cùng định dạng reports.route.js đang dùng).
 */
function allOutflowsSql(f, cashWhere, expWhere) {
    return `
        SELECT 'CASH' AS src,
               (ct.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh') AS ts,
               ${cashCategorySql(f, 'ct')} AS category,
               COALESCE(ct.amount, 0) AS amount,
               ${cashGroupSql(f, 'ct')} AS grp,
               ct.code AS code, ct.target_name AS target, ct.notes AS notes
        FROM cash_transactions ct
        WHERE ct.type = 'CHI' AND ${cashWhere.replace(/\bcreated_at\b/g, 'ct.created_at')}
        UNION ALL
        SELECT 'EXPENSE' AS src,
               e.expense_date::timestamp AS ts,
               COALESCE(NULLIF(e.category, ''), 'Chi phí khác') AS category,
               COALESCE(e.total_amount, 0) AS amount,
               ${expenseGroupSql(f, 'e')} AS grp,
               e.invoice_no AS code, e.vendor_name AS target, e.description AS notes
        FROM expenses e
        WHERE ${expWhere.replace(/\bexpense_date\b/g, 'e.expense_date')}
    `;
}

module.exports = {
    detectFeatures, cashGroupSql, cashInGroupSql, cashFlowGroupSql, cashCategorySql, expenseGroupSql, allOutflowsSql,
    metaFor, CATALOG, GROUP_LABELS, GROUP_REASONS, SYSTEM_EXPENSE_CATS
};
