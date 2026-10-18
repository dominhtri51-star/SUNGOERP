/**
 * Kiểm thử luồng tính giá báo giá đầu-cuối (không cần cơ sở dữ liệu).
 * Mô phỏng đúng chuỗi mà trợ lý AI và API báo giá chạy:
 *   hồ sơ khách -> hạng giá -> giá từng dòng -> tổng tiền, biên, cờ duyệt
 * Chạy: node --test tests/quotation-pricing.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const P = require('../services/pricing.service');

const PANEL = {
    id: 10, sku: 'PV-CANA-600', product_name: 'Tấm pin Canadian 600W', unit: 'Tấm',
    retail_price: 2500000, price_2: 2300000, price_3: 2250000,
    price_4: 2200000, price_5: 2150000, price_6: 2100000,
    wholesale_price: 2000000, import_price: 1900000
};
const INV = {
    id: 11, sku: 'INV-DEYE-12K', product_name: 'Biến tần Deye 12kW', unit: 'Bộ',
    retail_price: 30000000, price_2: 28000000, price_3: 27500000,
    price_4: 27000000, price_5: 26000000, price_6: 25000000,
    wholesale_price: 24000000, import_price: 23000000
};
// Hàng chưa cập nhật giá cấp cao
const BAT_NO_TIER = {
    id: 12, sku: 'BAT-APESS-153', product_name: 'Pin Apess 15.3kWh', unit: 'Bộ',
    retail_price: 60000000, price_2: 56000000, wholesale_price: 50000000, import_price: 48000000
};

/** Dựng BOQ y như trợ lý AI làm */
function buildQuote(customer, cart) {
    const tierInfo = P.resolveCustomerTier(customer);
    const lines = cart.map(c => P.buildPricedLine(c.product, tierInfo.tier, c.qty));
    const totals = P.computeQuotationTotals(lines, [], false);
    const approval = P.evaluateApproval(lines);
    return { tierInfo, lines, totals, approval };
}

test('Khách hạng 5 (Sỉ VIP) được đúng giá cấp 5 cho mọi dòng', () => {
    const q = buildQuote({ id: 1, tier: 5 }, [
        { product: PANEL, qty: 14 },
        { product: INV, qty: 1 }
    ]);
    assert.strictEqual(q.tierInfo.tier, 5);
    assert.strictEqual(q.tierInfo.name, 'Sỉ VIP');
    assert.strictEqual(q.lines[0].price, 2150000);
    assert.strictEqual(q.lines[1].price, 26000000);
    assert.strictEqual(q.totals.total_amount, 14 * 2150000 + 26000000);
});

test('Cùng giỏ hàng, hạng khác nhau ra tổng tiền khác nhau', () => {
    const cart = [{ product: PANEL, qty: 10 }, { product: INV, qty: 1 }];
    const t1 = buildQuote({ tier: 1 }, cart).totals.total_amount;
    const t3 = buildQuote({ tier: 3 }, cart).totals.total_amount;
    const t6 = buildQuote({ tier: 6 }, cart).totals.total_amount;
    assert.ok(t1 > t3, 'hạng 1 phải cao hơn hạng 3');
    assert.ok(t3 > t6, 'hạng 3 phải cao hơn hạng 6');
    assert.strictEqual(t1, 10 * 2300000 + 28000000);   // hạng 1 dùng giá cấp 2
    assert.strictEqual(t6, 10 * 2100000 + 25000000);
});

test('Hàng chưa có giá cấp cao thì lùi về cấp 2 và ĐƯỢC ĐÁNH DẤU', () => {
    const q = buildQuote({ tier: 6 }, [{ product: BAT_NO_TIER, qty: 1 }]);
    assert.strictEqual(q.lines[0].price, 56000000);
    assert.strictEqual(q.lines[0].price_fallback, true);
    assert.strictEqual(q.lines[0].price_field, 'price_2');
});

test('Khách chưa gắn hạng: áp hạng 1 và báo rõ là mặc định', () => {
    const q = buildQuote({ id: 99, name: 'Khách mới chưa phân hạng' }, [{ product: PANEL, qty: 1 }]);
    assert.strictEqual(q.tierInfo.tier, 1);
    assert.strictEqual(q.tierInfo.assumed, true);
    assert.strictEqual(q.lines[0].price, 2300000);
});

test('Không tìm thấy khách thì vẫn không được lấy giá niêm yết', () => {
    const q = buildQuote(null, [{ product: PANEL, qty: 1 }]);
    assert.strictEqual(q.tierInfo.tier, 1);
    assert.notStrictEqual(q.lines[0].price, PANEL.retail_price);
});

test('Biên lợi nhuận vẫn được tính và hiển thị như cũ', () => {
    const q = buildQuote({ tier: 6 }, [{ product: INV, qty: 1 }]);
    // giá bán 25.000.000, giá vốn sổ sách lấy wholesale_price 24.000.000 -> biên 4%
    assert.strictEqual(q.totals.total_cost, 24000000);
    assert.strictEqual(q.totals.profit_margin, 4.0);
});

test('Biên 4% nhưng vẫn trên giá vốn thì KHÔNG phải duyệt', () => {
    const q = buildQuote({ tier: 6 }, [{ product: INV, qty: 1 }]);
    // giá hạng 6 là 25.000.000, giá vốn import_price 23.000.000
    assert.strictEqual(q.approval.requires_approval, false);
});

test('Giá hạng thấp hơn giá vốn thì bắt buộc duyệt', () => {
    const CHEAP = { ...INV, price_6: 22000000 };   // thấp hơn import_price 23.000.000
    const q = buildQuote({ tier: 6 }, [{ product: CHEAP, qty: 2 }]);
    assert.strictEqual(q.approval.requires_approval, true);
    assert.strictEqual(q.approval.below_cost_lines.length, 1);
    assert.strictEqual(q.approval.total_loss, 2 * 1000000);
});

test('Quy tắc duyệt dùng chung một tên cho mọi kênh', () => {
    const q = buildQuote({ tier: 1 }, [{ product: PANEL, qty: 1 }]);
    assert.strictEqual(q.approval.rule, 'BAN_DUOI_GIA_VON');
});

test('Giá vốn lấy wholesale_price, không lấy import_price', () => {
    const q = buildQuote({ tier: 4 }, [{ product: INV, qty: 2 }]);
    assert.strictEqual(q.totals.total_cost, 2 * 24000000);
    assert.notStrictEqual(q.totals.total_cost, 2 * 23000000);
});

test('Nhân viên sửa giá thấp hơn chính sách bị ghi nhận, không bị chặn', () => {
    const chk = P.checkPriceAgainstPolicy(INV, 4, 25000000);
    assert.strictEqual(chk.is_override, true);
    assert.strictEqual(chk.expected_price, 27000000);
    assert.strictEqual(chk.difference, -2000000);
    assert.strictEqual(chk.below_import_price, false);   // vẫn trên giá vốn
});

test('Bán dưới giá vốn được phát hiện riêng', () => {
    const chk = P.checkPriceAgainstPolicy(INV, 4, 22000000);
    assert.strictEqual(chk.below_import_price, true);
});

test('Rà giỏ hàng chỉ trả về dòng lệch, dòng đúng không báo', () => {
    const map = { 10: PANEL, 11: INV };
    const lines = [
        { product_id: 10, price: 2200000, quantity: 5 },    // đúng hạng 4
        { product_id: 11, price: 20000000, quantity: 1 }    // lệch và dưới vốn
    ];
    const f = P.auditCartPricing(lines, map, 4);
    assert.strictEqual(f.length, 1);
    assert.strictEqual(f[0].product_id, 11);
    assert.strictEqual(f[0].below_import_price, true);
});

test('Giá lịch sử KHÔNG tham gia vào bất kỳ phép tính nào', () => {
    // pricing.service không có hàm nào đọc bảng quotations hay giá trung vị
    const api = Object.keys(P);
    assert.ok(!api.some(k => /median|historic|lich su|average/i.test(k)),
        'dịch vụ giá không được chứa logic giá lịch sử');
});
