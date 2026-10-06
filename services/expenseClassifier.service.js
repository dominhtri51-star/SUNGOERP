/**
 * SUNGO ERP – Phân loại khoản CHI để tính đúng CHI PHÍ HOẠT ĐỘNG (OPEX)
 *
 * Vì sao cần: Sổ Quỹ (cash_transactions, type = 'CHI') ghi MỌI dòng tiền ra, gồm cả những khoản
 * KHÔNG phải chi phí trong kỳ. Bản cũ cộng tất cả vào OPEX nên con số bị đội lên:
 *   - Trả tiền hàng cho nhà cung cấp  → tiền hàng đã nằm trong GIÁ VỐN (import_price) khi bán, không phải OPEX
 *   - Trả nợ vay (cả gốc lẫn lãi)     → gốc là trả nợ; lãi đã được ghi riêng vào bảng expenses
 *   - Rút vốn cổ đông                  → giao dịch vốn chủ sở hữu
 *   - Hoàn cọc / trả tiền khách       → trả lại tiền của khách, không phải chi phí
 *   - Chi lương (số thực lĩnh)         → bảng lương đã ghi chi phí lương GỘP + BHXH vào bảng expenses
 *   - Bảng expenses còn chứa BẢN SAO của các phiếu chi có hoá đơn (đồng bộ để báo cáo thuế)
 *     và HOÁ ĐƠN ĐẦU VÀO nhập hàng (XML)  → bị cộng trùng
 *
 * Module này CHỈ ĐỌC, không sửa dữ liệu cũ: phân loại dựa trên mã phiếu, cost_type, danh mục, ghi chú.
 *
 * Nhóm của mỗi khoản chi:
 *   OPEX      – chi phí hoạt động (tính vào OPEX & lợi nhuận ròng)
 *   SUPPLIER  – trả nhà cung cấp / mua hàng hoá, vật tư (dòng tiền, đã nằm trong giá vốn)
 *   PAYROLL   – phiếu chi lương thực lĩnh (chi phí lương lấy từ bảng lương để không cộng trùng)
 *   LOAN      – trả nợ vay gốc + lãi (lãi lấy từ bảng expenses 'CHI PHÍ LÃI VAY')
 *   EQUITY    – rút vốn cổ đông
 *   REFUND    – hoàn cọc / trả tiền khách
 *   TRANSFER  – chuyển tiền nội bộ giữa các quỹ
 *   MIRROR    – (chỉ bảng expenses) bản sao của một phiếu chi đã có trong Sổ Quỹ
 */
const GROUP_LABELS = {
    OPEX: 'Chi phí hoạt động',
    SUPPLIER: 'Trả nhà cung cấp / mua hàng hoá',
    PAYROLL: 'Phiếu chi lương (đã tính theo bảng lương)',
    LOAN: 'Trả nợ vay (gốc + lãi)',
    EQUITY: 'Rút vốn cổ đông',
    REFUND: 'Hoàn cọc / trả tiền khách',
    TRANSFER: 'Chuyển tiền nội bộ',
    MIRROR: 'Bản sao trùng (hoá đơn đã có trong Sổ Quỹ)'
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

const SUPPLIER_CAT = ['%nhà cung cấp%', '%ncc%', '%vật tư%', '%nhập hàng%', '%hàng hoá%', '%hàng hóa%', '%giá vốn%', '%mua hàng%', '%tiền hàng%'];
const REFUND_CAT = ['%hoàn cọc%', '%trả khách%', '%hoàn tiền khách%', '%trả lại tiền%'];
const TRANSFER_CAT = ['%chuyển quỹ%', '%chuyển nội bộ%', '%nộp tiền vào tài khoản%', '%rút tiền về quỹ%'];
// Các dòng bảng expenses do hệ thống tự sinh cho chi phí KHÔNG có phiếu chi tương ứng 1-1
const SYSTEM_EXPENSE_CATS = ['LƯƠNG & NHÂN SỰ', 'BẢO HIỂM DOANH NGHIỆP', 'CHI PHÍ LÃI VAY'];

const likeAny = (col, pats) => '(' + pats.map(p => `${col} ILIKE '${p.replace(/'/g, "''")}'`).join(' OR ') + ')';

// Có các bảng phụ để nhận diện phiếu trả NCC không? (kiểm tra 1 lần, cache)
let featurePromise = null;
function detectFeatures(pool) {
    if (!featurePromise) {
        featurePromise = pool.query(`
            SELECT to_regclass('public.supplier_payments') IS NOT NULL AS has_sp,
                   to_regclass('public.suppliers') IS NOT NULL AS has_sup,
                   EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cash_transactions' AND column_name = 'cost_type') AS has_cost_type
        `).then(r => r.rows[0]).catch(() => ({ has_sp: false, has_sup: false, has_cost_type: false }));
    }
    return featurePromise;
}

/** Biểu thức SQL trả về nhóm của 1 dòng cash_transactions (alias mặc định ct) */
function cashGroupSql(f, a = 'ct') {
    const costType = f.has_cost_type ? `UPPER(COALESCE(${a}.cost_type, ''))` : `''`;
    const cat = `COALESCE(${a}.category, '')`;
    const notes = `COALESCE(${a}.notes, '')`;
    const code = `COALESCE(${a}.code, '')`;
    const supplierExists = [
        f.has_sp ? `EXISTS (SELECT 1 FROM supplier_payments sp WHERE sp.payment_code = ${a}.code)` : null,
        f.has_sup ? `EXISTS (SELECT 1 FROM suppliers s WHERE s.name IS NOT NULL AND s.name <> '' AND LOWER(TRIM(s.name)) = LOWER(TRIM(${a}.target_name)))` : null
    ].filter(Boolean);
    return `(CASE
        WHEN ${code} LIKE 'PC-LUONG-%' OR ${code} LIKE 'PC-THUONG-TET-%' OR ${costType} = 'PAYROLL' THEN 'PAYROLL'
        WHEN ${code} LIKE 'PC-VAY-%' OR ${costType} = 'LOAN' THEN 'LOAN'
        WHEN ${code} LIKE 'PC-RUTVON-%' OR ${costType} = 'EQUITY' THEN 'EQUITY'
        WHEN ${costType} IN ('REFUND', 'OTHER') OR ${likeAny(cat, REFUND_CAT)} THEN 'REFUND'
        WHEN ${costType} = 'TRANSFER' OR ${likeAny(cat, TRANSFER_CAT)} THEN 'TRANSFER'
        WHEN ${costType} IN ('COGS', 'SUPPLIER') OR ${likeAny(cat, SUPPLIER_CAT)}
             OR ${notes} ILIKE 'Thanh toán NCC%' OR ${notes} ILIKE 'Thanh toán tiền hàng NCC%'
             ${supplierExists.length ? `OR (${costType} NOT IN ('OPEX', 'SHIPPING', 'STATION', 'PACKAGING', 'HANDLING') AND (${supplierExists.join(' OR ')}))` : ''}
             THEN 'SUPPLIER'
        ELSE 'OPEX'
    END)`;
}

/** Biểu thức SQL trả về nhóm của 1 dòng bảng expenses (alias mặc định e) */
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
        WHEN ${likeAny(cat, SUPPLIER_CAT)} THEN 'SUPPLIER'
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
               COALESCE(NULLIF(ct.category, ''), 'Vận hành chung') AS category,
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

module.exports = { detectFeatures, cashGroupSql, expenseGroupSql, allOutflowsSql, GROUP_LABELS, GROUP_REASONS, SYSTEM_EXPENSE_CATS };
