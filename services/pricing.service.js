/**
 * =========================================================================
 * SUNGO ERP - DỊCH VỤ GIÁ BÁN THEO HẠNG KHÁCH HÀNG (PRICING SERVICE)
 * =========================================================================
 * Gom về MỘT CHỖ duy nhất quy tắc chọn giá bán đã tồn tại trong SUNGO.
 *
 * Trước file này, quy tắc được viết hai lần ở hai nơi:
 *   - api/portal.route.js            -> priceForTier() cho cổng khách hàng
 *   - public/modules/sale-orders.html -> getPriceForTier() chạy ở trình duyệt
 * Vì không có bản dùng chung ở tầng máy chủ nên module BOQ, API báo giá và
 * trợ lý AI đều bỏ qua hạng giá. File này sửa gốc vấn đề đó.
 *
 * KHÔNG tạo chính sách giá mới. Toàn bộ logic dưới đây là bản sao đúng
 * nguyên văn hành vi hiện hành của api/portal.route.js.
 *
 * Mọi hàm ở đây đều THUẦN (không đọc CSDL, không phụ thuộc trạng thái),
 * nên kiểm thử được mà không cần kết nối cơ sở dữ liệu.
 * =========================================================================
 */

/**
 * Tên 6 cấp giá, thống nhất theo màn hình Quản lý sản phẩm
 * (public/modules/admin-products.html). Mã cấp giữ nguyên 1..6.
 */
const TIER_NAMES = {
    1: 'Giá Lẻ Mặc Định',
    2: 'Chốt Sale',
    3: 'Thợ',
    4: 'Sỉ Cấp 1',
    5: 'Sỉ VIP',
    6: 'NPP / Cắt Lô'
};

const GUEST_TIER = 0;
const GUEST_TIER_NAME = 'Khách Vãng Lai';

/**
 * QUY TẮC DUYỆT (cập nhật theo chỉ đạo ngày 18/10/2026)
 * Bỏ điều kiện bắt buộc duyệt khi biên lợi nhuận dưới 15%.
 * Biên lợi nhuận VẪN được tính và hiển thị như cũ, chỉ không còn chặn.
 * Nay CHỈ bắt buộc duyệt khi GIÁ BÁN THẤP HƠN GIÁ VỐN (import_price).
 */
const APPROVAL_RULE = 'BAN_DUOI_GIA_VON';

/** Hạng mặc định khi khách chưa được gắn hạng - theo quy tắc hiện hành */
const DEFAULT_TIER = 1;

function num(v) {
    if (v === null || v === undefined || v === '') return 0;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : 0;
}

function tierName(tier) {
    const t = Number(tier);
    if (t === GUEST_TIER) return GUEST_TIER_NAME;
    return TIER_NAMES[t] || TIER_NAMES[DEFAULT_TIER];
}

/**
 * Giá cấp 2, có đường lùi: price_2 -> wholesale_price -> retail_price.
 * Bản sao của getPrice2() trong api/portal.route.js.
 */
function getPrice2(p) {
    const retail = num(p && p.retail_price);
    if (num(p && p.price_2) > 0) return num(p.price_2);
    if (num(p && p.wholesale_price) > 0) return num(p.wholesale_price);
    return retail;
}

/**
 * Giá áp dụng cho một hạng.
 * Bản sao của priceForTier() trong api/portal.route.js.
 *   hạng 0      -> giá niêm yết (khách chưa đăng nhập cổng khách)
 *   hạng 1, 2   -> giá cấp 2
 *   hạng 3..6   -> cột price_N, thiếu thì lùi về giá cấp 2
 */
function priceForTier(p, userTier) {
    const retail = num(p && p.retail_price);
    const t = Number(userTier);
    if (!Number.isFinite(t) || t <= 0) return retail;
    const price2 = getPrice2(p);
    if (t >= 3 && t <= 6) {
        const tp = num(p['price_' + t]);
        return tp > 0 ? tp : price2;
    }
    return price2;
}

/** Tên cột giá đã dùng - để giải thích cho người duyệt biết giá lấy từ đâu */
function priceFieldForTier(p, userTier) {
    const t = Number(userTier);
    if (!Number.isFinite(t) || t <= 0) return 'retail_price';
    if (t >= 3 && t <= 6 && num(p && p['price_' + t]) > 0) return 'price_' + t;
    if (num(p && p.price_2) > 0) return 'price_2';
    if (num(p && p.wholesale_price) > 0) return 'wholesale_price';
    return 'retail_price';
}

/**
 * Xác định hạng của một khách hàng.
 * Giữ ĐÚNG quy tắc hiện hành: đọc tier, rồi vip_level, rồi customer_tier;
 * thiếu hoặc ngoài 1..6 thì về hạng 1 (api/customers.route.js:144,
 * public/modules/sale-orders.html:1137, api/portal.route.js getViewerTier).
 * Trả thêm cờ `assumed` để nơi gọi hiển thị rõ cho người duyệt biết
 * hạng này là mặc định chứ không phải do ai gắn.
 */
function resolveCustomerTier(customer) {
    if (!customer) {
        return { tier: DEFAULT_TIER, name: tierName(DEFAULT_TIER), assumed: true, source: 'không có hồ sơ khách' };
    }
    const raw = customer.tier != null && customer.tier !== ''
        ? { v: customer.tier, src: 'tier' }
        : (customer.vip_level != null && customer.vip_level !== ''
            ? { v: customer.vip_level, src: 'vip_level' }
            : (customer.customer_tier != null && customer.customer_tier !== ''
                ? { v: customer.customer_tier, src: 'customer_tier' }
                : null));
    if (!raw) {
        return { tier: DEFAULT_TIER, name: tierName(DEFAULT_TIER), assumed: true, source: 'khách chưa được gắn hạng' };
    }
    let t = parseInt(raw.v, 10);
    if (!Number.isFinite(t) || t < 1 || t > 6) {
        return { tier: DEFAULT_TIER, name: tierName(DEFAULT_TIER), assumed: true, source: `giá trị ${raw.src} không hợp lệ` };
    }
    return { tier: t, name: tierName(t), assumed: false, source: raw.src };
}

/** Một dòng hàng trong BOQ, tính theo đúng hạng của khách */
function buildPricedLine(product, userTier, qty) {
    const quantity = num(qty) > 0 ? num(qty) : 1;
    const unitPrice = priceForTier(product, userTier);
    const field = priceFieldForTier(product, userTier);
    const t = Number(userTier);
    const wantedField = (t >= 3 && t <= 6) ? ('price_' + t) : (t >= 1 ? 'price_2' : 'retail_price');
    return {
        product_id: product && product.id,
        sku: (product && product.sku) || '',
        product_name: (product && product.product_name) || '',
        unit: (product && product.unit) || 'Bộ',
        quantity,
        price: unitPrice,
        unit_price: unitPrice,
        total: Math.round(unitPrice * quantity),
        wholesale_price: num(product && product.wholesale_price),
        import_price: num(product && product.import_price),
        price_field: field,
        price_fallback: field !== wantedField,
        missing_price: unitPrice <= 0
    };
}

/**
 * Tổng tiền, giá vốn, biên lợi nhuận và cờ cần duyệt.
 * Công thức giữ nguyên của api/quotations.route.js:
 *   giá vốn mỗi dòng = wholesale_price, thiếu thì lấy 85% giá bán
 *   biên dưới 15% thì phải duyệt
 */
function computeQuotationTotals(items = [], laborItems = [], includeLabor = true) {
    let totalAmount = 0;
    let totalCost = 0;

    (items || []).forEach(it => {
        const qty = num(it.quantity != null ? it.quantity : it.qty) || 0;
        const price = num(it.price != null ? it.price : it.unit_price);
        const ws = num(it.wholesale_price) > 0 ? num(it.wholesale_price) : price * 0.85;
        totalAmount += price * qty;
        totalCost += ws * qty;
    });

    if (includeLabor) {
        (laborItems || []).forEach(it => {
            const qty = num(it.quantity != null ? it.quantity : it.qty) || 0;
            const price = num(it.price != null ? it.price : it.unit_price);
            totalAmount += price * qty;
            totalCost += num(it.cost) * qty;
        });
    }

    totalAmount = Math.round(totalAmount);
    totalCost = Math.round(totalCost);
    // Công thức biên lợi nhuận giữ nguyên, chỉ còn mang tính thông tin
    const profitMargin = totalAmount > 0
        ? parseFloat((((totalAmount - totalCost) / totalAmount) * 100).toFixed(1))
        : 0;

    return {
        total_amount: totalAmount,
        total_cost: totalCost,
        profit_margin: profitMargin
    };
}

/**
 * Quyết định một chứng từ (báo giá, đơn hàng, phiếu POS) có phải chờ duyệt không.
 * CHỈ một điều kiện: có dòng nào bán thấp hơn giá vốn.
 * Giá vốn lấy từ products.import_price. Hàng chưa khai giá vốn thì không
 * kết luận được, nên không chặn.
 */
function evaluateApproval(lines = []) {
    const belowCost = [];
    (lines || []).forEach((ln, idx) => {
        const cost = num(ln.import_price);
        if (cost <= 0) return;
        const price = num(ln.price != null ? ln.price : ln.unit_price);
        if (price > 0 && price < cost) {
            belowCost.push({
                line_index: idx,
                product_id: ln.product_id != null ? ln.product_id : ln.id,
                sku: ln.sku || '',
                product_name: ln.product_name || ln.name || '',
                price,
                import_price: cost,
                loss_per_unit: Math.round(cost - price),
                quantity: num(ln.quantity != null ? ln.quantity : ln.qty) || 1,
                total_loss: Math.round((cost - price) * (num(ln.quantity != null ? ln.quantity : ln.qty) || 1))
            });
        }
    });
    return {
        requires_approval: belowCost.length > 0,
        rule: APPROVAL_RULE,
        below_cost_lines: belowCost,
        total_loss: belowCost.reduce((s2, b) => s2 + b.total_loss, 0),
        suggested_status: belowCost.length > 0 ? 'PENDING_APPROVAL' : 'QUOTING'
    };
}

/**
 * So giá nhân viên gửi lên với giá đúng chính sách.
 * KHÔNG chặn nghiệp vụ sửa giá đang tồn tại - chỉ phát hiện và ghi nhận,
 * để nơi gọi quyết định có cần duyệt hay không.
 */
function checkPriceAgainstPolicy(product, userTier, submittedPrice, opts = {}) {
    const tolerance = num(opts.tolerance) || 1;   // lệch 1 đồng do làm tròn thì bỏ qua
    const expected = priceForTier(product, userTier);
    const submitted = num(submittedPrice);
    const diff = Math.round(submitted - expected);
    const isOverride = Math.abs(diff) > tolerance;
    return {
        expected_price: expected,
        submitted_price: submitted,
        price_field: priceFieldForTier(product, userTier),
        difference: diff,
        percent: expected > 0 ? parseFloat(((diff / expected) * 100).toFixed(2)) : null,
        is_override: isOverride,
        direction: !isOverride ? 'ĐÚNG CHÍNH SÁCH' : (diff < 0 ? 'THẤP HƠN CHÍNH SÁCH' : 'CAO HƠN CHÍNH SÁCH'),
        below_import_price: num(product && product.import_price) > 0 && submitted < num(product.import_price)
    };
}

/** Rà cả giỏ hàng, trả về danh sách dòng lệch chính sách */
function auditCartPricing(lines = [], productMap = {}, userTier = DEFAULT_TIER) {
    const findings = [];
    (lines || []).forEach((ln, idx) => {
        const pid = ln.product_id != null ? ln.product_id : ln.id;
        const product = productMap[pid] || productMap[String(pid)];
        if (!product) return;
        const chk = checkPriceAgainstPolicy(product, userTier, ln.price != null ? ln.price : ln.unit_price);
        if (chk.is_override || chk.below_import_price) {
            findings.push({
                line_index: idx,
                product_id: pid,
                sku: product.sku || ln.sku || '',
                product_name: product.product_name || ln.product_name || '',
                ...chk
            });
        }
    });
    return findings;
}

module.exports = {
    TIER_NAMES,
    GUEST_TIER,
    GUEST_TIER_NAME,
    DEFAULT_TIER,
    APPROVAL_RULE,
    evaluateApproval,
    num,
    tierName,
    getPrice2,
    priceForTier,
    priceFieldForTier,
    resolveCustomerTier,
    buildPricedLine,
    computeQuotationTotals,
    checkPriceAgainstPolicy,
    auditCartPricing
};
