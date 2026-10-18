/**
 * =========================================================================
 * KIỂM THỬ SỬA ĐƠN NHÁP THEO DÒNG (UPDATE_ITEM)
 * =========================================================================
 * Tình huống thật: đơn nháp của Anh Nam Kiên Giang có
 *   Deye Hybrid 12kW (SP0047) + Zeno Hybrid 6kW (SP0156) + Deye Hybrid 50K (SP0338)
 * Người dùng gõ: "còn deye kia 6kw chứ k phải 12kw"
 * Hệ thống TỪNG thêm Deye 50K thành dòng thứ tư. Bộ kiểm thử này khoá lại
 * hành vi đúng: SỬA đúng dòng Deye 12kW thành Deye 6kW.
 *
 * KHÔNG kết nối cơ sở dữ liệu thật. Chạy: node --test tests/draft-edit.test.js
 * =========================================================================
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const de = require('../services/draft-edit.service');

const BRANDS = ['deye', 'zeno', 'lumentree', 'apess', 'luxpower', 'growatt'];

/** Danh mục rút gọn, tên đúng như trên hệ thống thật */
const CATALOG = [
    { id: 47,  sku: 'SP0047', product_name: 'Biến tần Deye Hybrid 12kW SUN-12K-SG04LP3-EU', unit: 'Bộ', retail_price: 32000000, price_2: 30000000, price_3: 29100000, price_4: 28200000, price_5: 27300000, price_6: 26400000, import_price: 26000000, stock_qty: 5 },
    { id: 156, sku: 'SP0156', product_name: 'Biến tần Zeno Hybrid 6kW ZN-6K',               unit: 'Bộ', retail_price: 18000000, price_2: 17000000, price_3: 16490000, price_4: 15980000, price_5: 15470000, price_6: 14960000, import_price: 14000000, stock_qty: 4 },
    { id: 338, sku: 'SP0338', product_name: 'Biến tần Deye Hybrid 50K SUN-50K-SG01HP3',     unit: 'Bộ', retail_price: 85000000, price_2: 82000000, price_3: 79540000, price_4: 77080000, price_5: 74620000, price_6: 72160000, import_price: 70000000, stock_qty: 2 },
    { id: 90,  sku: 'SP0090', product_name: 'Biến tần Deye Hybrid 6kW SUN-6K-SG03LP1-EU',   unit: 'Bộ', retail_price: 21000000, price_2: 20000000, price_3: 19400000, price_4: 18800000, price_5: 18200000, price_6: 17600000, import_price: 17000000, stock_qty: 7 },
    { id: 12,  sku: 'SP0012', product_name: 'Pin lưu trữ Apess 15.3kWh LV',                 unit: 'Bộ', retail_price: 45000000, price_2: 43000000, price_3: 41710000, price_4: 40420000, price_5: 39130000, price_6: 37840000, import_price: 38000000, stock_qty: 3 },
    { id: 615, sku: 'SP0615', product_name: 'Tấm pin Canadian 615Wp TOPBiHiKu6',           unit: 'Tấm', retail_price: 2400000, price_2: 2250000, price_3: 2182500, price_4: 2115000, price_5: 2047500, price_6: 1980000, import_price: 1900000, stock_qty: 120 },
    { id: 550, sku: 'SP0550', product_name: 'Tấm pin Jinko 550W',                          unit: 'Tấm', retail_price: 2100000, price_2: 1980000, price_3: 1920600, price_4: 1861200, price_5: 1801800, price_6: 1742400, import_price: 1700000, stock_qty: 80 },
    { id: 66,  sku: 'SP0066', product_name: 'Biến tần Lumentree 5,5kW bám tải',            unit: 'Bộ', retail_price: 15000000, price_2: 14200000, price_3: 13774000, price_4: 13348000, price_5: 12922000, price_6: 12496000, import_price: 12000000, stock_qty: 6 },
    { id: 68,  sku: 'SP0068', product_name: 'Biến tần Hybrid Lumentree 6.6kW ULTRA',         unit: 'Bộ', retail_price: 17000000, price_2: 16000000, price_3: 15520000, price_4: 15040000, price_5: 14560000, price_6: 14080000, import_price: 13000000, stock_qty: 9 },
    { id: 70,  sku: 'SP0070', product_name: 'Jack MC4 cặp đực cái',                          unit: 'Cái', retail_price: 25000, price_2: 22000, price_3: 21340, price_4: 20680, price_5: 20020, price_6: 19360, import_price: 15000, stock_qty: 500 },
    { id: 61,  sku: 'SP0061', product_name: 'Pin lưu trữ Apess 6kWh LV',                   unit: 'Bộ', retail_price: 24000000, price_2: 22500000, price_3: 21825000, price_4: 21150000, price_5: 20475000, price_6: 19800000, import_price: 19000000, stock_qty: 5 }
];

/** Đơn nháp 3 dòng đúng như bằng chứng người dùng gửi */
function makeDraft() {
    const items = [
        { product: CATALOG[0], id: 47,  name: CATALOG[0].product_name, sku: 'SP0047', qty: 1, unit: 'Bộ', price: 30000000, total: 30000000 },
        { product: CATALOG[1], id: 156, name: CATALOG[1].product_name, sku: 'SP0156', qty: 2, unit: 'Bộ', price: 17000000, total: 34000000 },
        { product: CATALOG[2], id: 338, name: CATALOG[2].product_name, sku: 'SP0338', qty: 1, unit: 'Bộ', price: 82000000, total: 82000000 }
    ];
    de.ensureLineIds(items);
    return {
        type: 'SALE', status: 'AWAITING_CONFIRMATION',
        partner_name: 'Anh Nam Kiên Giang', partner_phone: '0909000111',
        customer_id: 501, customer_code: 'KH0501',
        items, product: items[0].product, qty: 1, unitPrice: 30000000,
        totalAmount: 146000000
    };
}

// =========================================================================
// A. TÁCH CÂU: phải hiểu "6kw chứ k phải 12kw"
// =========================================================================
test('A1. Hiểu câu sửa: muốn 6kW, từ chối 12kW, hãng Deye', () => {
    const c = de.parseCorrection('còn deye kia 6kw chứ k phải 12kw', BRANDS);
    assert.strictEqual(c.isCorrection, true);
    assert.strictEqual(c.brand, 'deye');
    assert.strictEqual(c.wantedSpec.val, 6);
    assert.strictEqual(c.wantedSpec.unit, 'kw');
    assert.strictEqual(c.rejectedSpec.val, 12);
});

test('A2. Biến thể có dấu và "không phải ... mà là ..."', () => {
    for (const s of ['con Deye kia 6kW chứ không phải 12kW', 'deye không phải 12kw mà là 6kw']) {
        const c = de.parseCorrection(s, BRANDS);
        assert.strictEqual(c.isCorrection, true, s);
        assert.strictEqual(c.wantedSpec.val, 6, s);
        assert.strictEqual(c.rejectedSpec.val, 12, s);
    }
});

test('A3. Câu THÊM hàng không bị hiểu nhầm thành câu sửa', () => {
    assert.strictEqual(de.parseCorrection('thêm 2 biến tần Deye 6kw', BRANDS).isCorrection, false);
    assert.strictEqual(de.parseCorrection('lấy thêm 1 pin Apess 15.3kwh', BRANDS).isCorrection, false);
});

// =========================================================================
// B. QUY TẮC TÌM KIẾM BẮT BUỘC (mục 3 trong yêu cầu)
// =========================================================================
test('B1. Nói Deye 6kW thì KHÔNG được ra Deye 12kW', () => {
    const r = de.filterProductsStrict(CATALOG, { brand: 'deye', spec: { val: 6, unit: 'kw' } });
    assert.ok(r.every(p => p.sku !== 'SP0047'), 'Deye 12kW vẫn lọt');
});

test('B2. Nói Deye 6kW thì KHÔNG được ra Deye 50kW', () => {
    const r = de.filterProductsStrict(CATALOG, { brand: 'deye', spec: { val: 6, unit: 'kw' } });
    assert.ok(r.every(p => p.sku !== 'SP0338'), 'Deye 50K vẫn lọt');
});

test('B3. Nói Deye 6kW thì KHÔNG được ra Zeno 6kW', () => {
    const r = de.filterProductsStrict(CATALOG, { brand: 'deye', spec: { val: 6, unit: 'kw' } });
    assert.ok(r.every(p => p.sku !== 'SP0156'), 'Zeno 6kW vẫn lọt');
    // danh mục có hai model Deye 6kW (1 pha và 3 pha) -> đều hợp lệ, AI sẽ hỏi chọn
    assert.deepStrictEqual(r.map(p => p.sku), ['SP0090']);
});

test('B4. Không chọn sản phẩm chỉ vì tên có chữ Hybrid', () => {
    // Không nêu hãng, chỉ nêu công suất 6kW: chỉ 2 sản phẩm 6kW được phép lọt,
    // không phải toàn bộ hàng "Hybrid"
    const r = de.filterProductsStrict(CATALOG, { spec: { val: 6, unit: 'kw' } });
    assert.deepStrictEqual(r.map(p => p.sku).sort(), ['SP0090', 'SP0156']);
    assert.ok(!r.some(p => p.sku === 'SP0061'), 'pin 6kWh lọt vào kết quả 6kW');
});

test('B5. Không có hàng phù hợp thì trả về rỗng, không thay bằng hàng khác', () => {
    const r = de.filterProductsStrict(CATALOG, { brand: 'deye', spec: { val: 8, unit: 'kw' } });
    assert.strictEqual(r.length, 0);
});

test('B6. Chỉ rõ model thì phải đối chiếu model', () => {
    const r = de.filterProductsStrict(CATALOG, { brand: 'deye', model: 'SG03LP1' });
    assert.deepStrictEqual(r.map(p => p.sku), ['SP0090']);
});

// =========================================================================
// C. SỬA ĐÚNG MỘT DÒNG
// =========================================================================
test('C1. Tìm đúng dòng Deye 12kW để sửa (không nhầm sang Zeno hay 50K)', () => {
    const draft = makeDraft();
    const c = de.parseCorrection('còn deye kia 6kw chứ k phải 12kw', BRANDS);
    const t = de.findTargetLine(draft.items, { brand: c.brand, rejectedSpec: c.rejectedSpec, deviceType: c.deviceType });
    assert.strictEqual(t.found, true);
    assert.strictEqual(t.line.sku, 'SP0047');
});

test('C2. Sửa 12kW thành 6kW KHÔNG làm tăng số dòng', () => {
    const draft = makeDraft();
    const before = draft.items.length;
    const t = de.findTargetLine(draft.items, { brand: 'deye', rejectedSpec: { val: 12, unit: 'kw' } });
    const rep = de.replaceLineProduct(draft.items, t.line.line_id, CATALOG[3], 20000000);
    assert.strictEqual(rep.replaced, true);
    assert.strictEqual(rep.items.length, before, 'số dòng bị thay đổi');
    assert.strictEqual(rep.items.filter(i => i.sku === 'SP0338').length, 1, 'Deye 50K bị nhân bản');
    assert.strictEqual(rep.items[0].sku, 'SP0090');
});

test('C3. Giữ nguyên số lượng khi không yêu cầu đổi số lượng', () => {
    const draft = makeDraft();
    draft.items[0].qty = 3; draft.items[0].total = 90000000;
    const rep = de.replaceLineProduct(draft.items, draft.items[0].line_id, CATALOG[3], 20000000);
    assert.strictEqual(rep.items[0].qty, 3);
    assert.strictEqual(rep.items[0].total, 60000000);
});

test('C4. Các dòng khác không bị đụng tới', () => {
    const draft = makeDraft();
    const snapshot = JSON.stringify(draft.items.slice(1));
    const rep = de.replaceLineProduct(draft.items, draft.items[0].line_id, CATALOG[3], 20000000);
    assert.strictEqual(JSON.stringify(rep.items.slice(1)), snapshot);
    // mảng gốc không bị sửa tại chỗ
    assert.strictEqual(draft.items[0].sku, 'SP0047');
});

test('C5. Nhiều dòng cùng khớp thì phải hỏi lại, không tự chọn', () => {
    const items = [
        { name: 'Biến tần Deye Hybrid 12kW A', sku: 'A', qty: 1, total: 1 },
        { name: 'Biến tần Deye Hybrid 12kW B', sku: 'B', qty: 1, total: 1 }
    ];
    de.ensureLineIds(items);
    const t = de.findTargetLine(items, { brand: 'deye', rejectedSpec: { val: 12, unit: 'kw' } });
    assert.strictEqual(t.found, false);
    assert.strictEqual(t.reason, 'AMBIGUOUS');
    assert.strictEqual(t.candidates.length, 2);
});

test('C6. line_id ổn định, không đổi sau khi sửa dòng', () => {
    const draft = makeDraft();
    const ids = draft.items.map(i => i.line_id);
    const rep = de.replaceLineProduct(draft.items, ids[0], CATALOG[3], 20000000);
    assert.deepStrictEqual(rep.items.map(i => i.line_id), ids);
    de.ensureLineIds(rep.items);
    assert.deepStrictEqual(rep.items.map(i => i.line_id), ids, 'ensureLineIds cấp lại mã mới');
});

// =========================================================================
// D. THÊM / XÓA DÒNG
// =========================================================================
test('D1. Thêm sản phẩm mới làm tăng đúng một dòng', () => {
    const draft = makeDraft();
    const added = [...draft.items, { product: CATALOG[4], id: 12, name: CATALOG[4].product_name, sku: 'SP0012', qty: 1, unit: 'Bộ', price: 43000000, total: 43000000 }];
    de.ensureLineIds(added);
    assert.strictEqual(added.length, draft.items.length + 1);
    assert.strictEqual(new Set(added.map(i => i.line_id)).size, added.length);
});

test('D2. Xóa một dòng không ảnh hưởng dòng khác', () => {
    const draft = makeDraft();
    const keep = JSON.stringify([draft.items[0], draft.items[2]]);
    const r = de.removeLine(draft.items, draft.items[1].line_id);
    assert.strictEqual(r.removed, true);
    assert.strictEqual(r.items.length, 2);
    assert.strictEqual(JSON.stringify(r.items), keep);
});

// =========================================================================
// E. TỔNG TIỀN
// =========================================================================
test('E1. Tính lại tổng tiền chính xác sau khi sửa dòng', () => {
    const draft = makeDraft();
    assert.strictEqual(de.recalcDraftTotals(draft.items).total_amount, 146000000);
    const rep = de.replaceLineProduct(draft.items, draft.items[0].line_id, CATALOG[3], 20000000);
    const t = de.recalcDraftTotals(rep.items);
    assert.strictEqual(t.total_amount, 20000000 + 34000000 + 82000000);
    assert.strictEqual(t.line_count, 3);
    assert.strictEqual(t.total_qty, 4);
});

module.exports = { CATALOG, makeDraft, BRANDS };

test('A4. "đổi sản phẩm thành ..." vẫn thuộc luồng thay toàn bộ, không phải sửa dòng', () => {
    assert.strictEqual(de.parseCorrection('đổi sản phẩm thành Lumentree 6.6kw', BRANDS).isCorrection, false);
    assert.strictEqual(de.parseCorrection('đổi qua biến tần Deye 6kw', BRANDS).isCorrection, false);
    // nhưng nói rõ "dòng/con/cái" thì đúng là sửa một dòng
    assert.strictEqual(de.parseCorrection('sửa dòng deye thành 6kw', BRANDS).isCorrection, true);
    assert.strictEqual(de.parseCorrection('đổi con deye kia thành 6kw', BRANDS).isCorrection, true);
});
