/**
 * Kiểm thử tự động cho services/pricing.service.js
 * Chạy: node --test tests/pricing.test.js
 * KHÔNG cần cơ sở dữ liệu - mọi hàm được kiểm thử đều là hàm thuần.
 */
const test = require('node:test');
const assert = require('node:assert');
const P = require('../services/pricing.service');

// Sản phẩm mẫu: đủ 6 mức giá
const full = {
    id: 1, sku: 'INV-DEYE-12K', product_name: 'Biến tần Deye 12kW', unit: 'Bộ',
    retail_price: 30000000, price_2: 28000000, price_3: 27000000,
    price_4: 26000000, price_5: 25000000, price_6: 24000000,
    wholesale_price: 23000000, import_price: 22000000
};
// Thiếu giá cấp 3..6, chỉ có cấp 2
const onlyP2 = { id: 2, sku: 'X', product_name: 'Hàng chỉ có giá cấp 2', retail_price: 10000000, price_2: 9000000 };
// Không có price_2, có wholesale_price
const wsOnly = { id: 3, sku: 'Y', product_name: 'Hàng chỉ có giá sỉ', retail_price: 10000000, wholesale_price: 8500000 };
// Chỉ có giá niêm yết
const retailOnly = { id: 4, sku: 'Z', product_name: 'Hàng chỉ có giá lẻ', retail_price: 5000000 };

// ---------- Bản gốc trong api/portal.route.js, dùng để đối chiếu ----------
function origGetPrice2(p) {
    const retail = Number(p.retail_price) || 0;
    if (Number(p.price_2) > 0) return Number(p.price_2);
    if (Number(p.wholesale_price) > 0) return Number(p.wholesale_price);
    return retail;
}
function origPriceForTier(p, userTier) {
    const retail = Number(p.retail_price) || 0;
    if (userTier <= 0) return retail;
    const price2 = origGetPrice2(p);
    if (userTier >= 3 && userTier <= 6) {
        const tp = Number(p['price_' + userTier]);
        return tp > 0 ? tp : price2;
    }
    return price2;
}

test('Giữ nguyên hành vi: khớp 100% với quy tắc cũ của cổng khách', () => {
    const products = [full, onlyP2, wsOnly, retailOnly];
    for (const p of products) {
        for (let t = 0; t <= 6; t++) {
            assert.strictEqual(P.priceForTier(p, t), origPriceForTier(p, t),
                `lệch ở sản phẩm ${p.sku} hạng ${t}`);
        }
    }
});

test('Hạng 1 dùng giá cấp 2, KHÔNG dùng giá niêm yết', () => {
    assert.strictEqual(P.priceForTier(full, 1), 28000000);
    assert.notStrictEqual(P.priceForTier(full, 1), full.retail_price);
});

test('Hạng 2 dùng giá cấp 2', () => {
    assert.strictEqual(P.priceForTier(full, 2), 28000000);
});

test('Hạng 3 đến 6 dùng đúng cột giá của hạng đó', () => {
    assert.strictEqual(P.priceForTier(full, 3), 27000000);
    assert.strictEqual(P.priceForTier(full, 4), 26000000);
    assert.strictEqual(P.priceForTier(full, 5), 25000000);
    assert.strictEqual(P.priceForTier(full, 6), 24000000);
});

test('Hạng 0 (khách vãng lai) dùng giá niêm yết', () => {
    assert.strictEqual(P.priceForTier(full, 0), 30000000);
});

test('Thiếu giá cấp N thì lùi về giá cấp 2, không lùi về giá niêm yết', () => {
    assert.strictEqual(P.priceForTier(onlyP2, 5), 9000000);
    assert.strictEqual(P.priceForTier(onlyP2, 6), 9000000);
});

test('Không có price_2 thì lấy giá sỉ, không có nữa mới lấy giá niêm yết', () => {
    assert.strictEqual(P.getPrice2(wsOnly), 8500000);
    assert.strictEqual(P.getPrice2(retailOnly), 5000000);
    assert.strictEqual(P.priceForTier(retailOnly, 4), 5000000);
});

test('Giá sỉ KHÔNG phải giá của riêng hạng nào', () => {
    // wholesale_price chỉ là đường lùi khi price_2 trống
    assert.notStrictEqual(P.priceForTier(full, 5), full.wholesale_price);
    assert.notStrictEqual(P.priceForTier(full, 6), full.wholesale_price);
});

test('Tên cột giá được ghi lại để giải thích nguồn giá', () => {
    assert.strictEqual(P.priceFieldForTier(full, 4), 'price_4');
    assert.strictEqual(P.priceFieldForTier(onlyP2, 4), 'price_2');
    assert.strictEqual(P.priceFieldForTier(wsOnly, 4), 'wholesale_price');
    assert.strictEqual(P.priceFieldForTier(retailOnly, 4), 'retail_price');
    assert.strictEqual(P.priceFieldForTier(full, 0), 'retail_price');
});

test('Tên 6 cấp giá theo màn hình quản lý sản phẩm', () => {
    assert.strictEqual(P.tierName(1), 'Giá Lẻ Mặc Định');
    assert.strictEqual(P.tierName(2), 'Chốt Sale');
    assert.strictEqual(P.tierName(3), 'Thợ');
    assert.strictEqual(P.tierName(4), 'Sỉ Cấp 1');
    assert.strictEqual(P.tierName(5), 'Sỉ VIP');
    assert.strictEqual(P.tierName(6), 'NPP / Cắt Lô');
    assert.strictEqual(P.tierName(0), 'Khách Vãng Lai');
});

test('Xác định hạng khách theo đúng quy tắc hiện hành', () => {
    assert.deepStrictEqual(
        { t: P.resolveCustomerTier({ tier: 4 }).tier, a: P.resolveCustomerTier({ tier: 4 }).assumed },
        { t: 4, a: false });
    assert.strictEqual(P.resolveCustomerTier({ vip_level: 5 }).tier, 5);
    assert.strictEqual(P.resolveCustomerTier({ customer_tier: 3 }).tier, 3);
    assert.strictEqual(P.resolveCustomerTier({ tier: '6' }).tier, 6);
});

test('Khách chưa có hạng thì về hạng 1 và được ĐÁNH DẤU là mặc định', () => {
    const r1 = P.resolveCustomerTier({ id: 9, name: 'Khách mới' });
    assert.strictEqual(r1.tier, 1);
    assert.strictEqual(r1.assumed, true);

    const r2 = P.resolveCustomerTier(null);
    assert.strictEqual(r2.tier, 1);
    assert.strictEqual(r2.assumed, true);

    const r3 = P.resolveCustomerTier({ tier: 99 });
    assert.strictEqual(r3.tier, 1);
    assert.strictEqual(r3.assumed, true);

    const r4 = P.resolveCustomerTier({ tier: 0 });
    assert.strictEqual(r4.tier, 1);
    assert.strictEqual(r4.assumed, true);
});

test('Dòng BOQ tính đúng giá và thành tiền theo hạng', () => {
    const line = P.buildPricedLine(full, 5, 3);
    assert.strictEqual(line.price, 25000000);
    assert.strictEqual(line.total, 75000000);
    assert.strictEqual(line.price_field, 'price_5');
    assert.strictEqual(line.price_fallback, false);
    assert.strictEqual(line.missing_price, false);
});

test('Dòng BOQ đánh dấu khi phải lùi cột giá', () => {
    const line = P.buildPricedLine(onlyP2, 5, 2);
    assert.strictEqual(line.price, 9000000);
    assert.strictEqual(line.price_fallback, true);
});

test('Sản phẩm không có giá nào thì bị đánh dấu thiếu giá', () => {
    const line = P.buildPricedLine({ id: 7, sku: 'NOPRICE', product_name: 'Chưa có giá' }, 3, 1);
    assert.strictEqual(line.price, 0);
    assert.strictEqual(line.missing_price, true);
});

test('Số lượng rỗng hoặc âm thì về 1', () => {
    assert.strictEqual(P.buildPricedLine(full, 2, 0).quantity, 1);
    assert.strictEqual(P.buildPricedLine(full, 2, null).quantity, 1);
});

test('Tổng tiền và giá vốn khớp công thức của API báo giá', () => {
    const items = [
        { quantity: 2, price: 10000000, wholesale_price: 8000000 },
        { quantity: 1, price: 5000000 }   // thiếu giá sỉ -> 85% giá bán
    ];
    const r = P.computeQuotationTotals(items, [], false);
    assert.strictEqual(r.total_amount, 25000000);
    assert.strictEqual(r.total_cost, 2 * 8000000 + 1 * 4250000);
    assert.strictEqual(r.profit_margin, 19.0);
});

test('Công thức biên lợi nhuận giữ nguyên dù biên thấp', () => {
    const r = P.computeQuotationTotals([{ quantity: 1, price: 10000000, wholesale_price: 9000000 }], [], false);
    assert.strictEqual(r.profit_margin, 10.0);
});

test('Biên thấp KHÔNG còn là lý do bắt duyệt', () => {
    // biên 4% nhưng vẫn bán trên giá vốn -> không phải duyệt
    const lines = [{ product_id: 1, price: 10000000, quantity: 1, import_price: 9500000 }];
    const r = P.evaluateApproval(lines);
    const t = P.computeQuotationTotals([{ quantity: 1, price: 10000000, wholesale_price: 9600000 }], [], false);
    assert.strictEqual(t.profit_margin, 4.0);
    assert.strictEqual(r.requires_approval, false);
    assert.strictEqual(r.suggested_status, 'QUOTING');
});

test('CHỈ bán dưới giá vốn mới bắt buộc duyệt', () => {
    const r = P.evaluateApproval([
        { product_id: 1, sku: 'A', product_name: 'Hàng A', price: 9000000, quantity: 2, import_price: 9500000 }
    ]);
    assert.strictEqual(r.requires_approval, true);
    assert.strictEqual(r.rule, 'BAN_DUOI_GIA_VON');
    assert.strictEqual(r.below_cost_lines.length, 1);
    assert.strictEqual(r.below_cost_lines[0].loss_per_unit, 500000);
    assert.strictEqual(r.total_loss, 1000000);
    assert.strictEqual(r.suggested_status, 'PENDING_APPROVAL');
});

test('Bán đúng bằng giá vốn thì KHÔNG phải duyệt', () => {
    const r = P.evaluateApproval([{ product_id: 1, price: 9500000, quantity: 1, import_price: 9500000 }]);
    assert.strictEqual(r.requires_approval, false);
});

test('Hàng chưa khai giá vốn thì không kết luận, không chặn', () => {
    const r = P.evaluateApproval([{ product_id: 1, price: 100, quantity: 1, import_price: 0 }]);
    assert.strictEqual(r.requires_approval, false);
    assert.strictEqual(r.below_cost_lines.length, 0);
});

test('Nhiều dòng lỗ thì cộng dồn tổng lỗ', () => {
    const r = P.evaluateApproval([
        { product_id: 1, price: 900, quantity: 2, import_price: 1000 },
        { product_id: 2, price: 500, quantity: 3, import_price: 700 },
        { product_id: 3, price: 2000, quantity: 1, import_price: 1500 }
    ]);
    assert.strictEqual(r.below_cost_lines.length, 2);
    assert.strictEqual(r.total_loss, 200 + 600);
});

test('Nhân công được cộng khi bật, bỏ qua khi tắt', () => {
    const items = [{ quantity: 1, price: 10000000, wholesale_price: 8000000 }];
    const labor = [{ quantity: 1, price: 2000000, cost: 1200000 }];
    assert.strictEqual(P.computeQuotationTotals(items, labor, true).total_amount, 12000000);
    assert.strictEqual(P.computeQuotationTotals(items, labor, false).total_amount, 10000000);
});

test('Báo giá rỗng không gây chia cho 0', () => {
    const r = P.computeQuotationTotals([], [], true);
    assert.strictEqual(r.total_amount, 0);
    assert.strictEqual(r.profit_margin, 0);
});

test('Phát hiện nhân viên sửa giá khác chính sách', () => {
    const ok = P.checkPriceAgainstPolicy(full, 4, 26000000);
    assert.strictEqual(ok.is_override, false);
    assert.strictEqual(ok.direction, 'ĐÚNG CHÍNH SÁCH');

    const low = P.checkPriceAgainstPolicy(full, 4, 24000000);
    assert.strictEqual(low.is_override, true);
    assert.strictEqual(low.direction, 'THẤP HƠN CHÍNH SÁCH');
    assert.strictEqual(low.expected_price, 26000000);
    assert.strictEqual(low.difference, -2000000);

    const high = P.checkPriceAgainstPolicy(full, 4, 27000000);
    assert.strictEqual(high.direction, 'CAO HƠN CHÍNH SÁCH');
});

test('Cảnh báo khi bán dưới giá vốn', () => {
    const r = P.checkPriceAgainstPolicy(full, 4, 21000000);
    assert.strictEqual(r.below_import_price, true);
});

test('Lệch 1 đồng do làm tròn thì không coi là sửa giá', () => {
    assert.strictEqual(P.checkPriceAgainstPolicy(full, 4, 26000001).is_override, false);
});

test('Rà cả giỏ hàng, chỉ trả về dòng lệch chính sách', () => {
    const map = { 1: full, 2: onlyP2 };
    const lines = [
        { product_id: 1, price: 26000000, quantity: 1 },   // đúng hạng 4
        { product_id: 2, price: 7000000, quantity: 2 }     // lệch
    ];
    const findings = P.auditCartPricing(lines, map, 4);
    assert.strictEqual(findings.length, 1);
    assert.strictEqual(findings[0].product_id, 2);
    assert.strictEqual(findings[0].is_override, true);
});

test('Giá dạng chuỗi có dấu phân cách vẫn đọc đúng', () => {
    const p = { retail_price: '30.000.000', price_2: '28000000' };
    assert.strictEqual(P.priceForTier(p, 2), 28000000);
});
