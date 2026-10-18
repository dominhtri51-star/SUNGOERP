/**
 * =========================================================================
 * KIỂM THỬ CHUẨN HOÁ CÔNG SUẤT & LỌC CỨNG DÙNG CHUNG
 * =========================================================================
 * Danh mục thật viết công suất rất lộn xộn: 6kW, 6KW, 6 kW, 6K, 6 ký,
 * 50K, 5,5kW... và kW / kWp / kWh / kVA rất dễ bị coi là một.
 * Chạy: node --test tests/product-spec.test.js
 * =========================================================================
 */
const test = require('node:test');
const assert = require('node:assert');
const ps = require('../services/product-spec.service');
const { analyzeCatalog } = require('../scripts/kiem-tra-danh-muc.js');
const SAMPLE = require('./fixtures/catalog-sample.js');
const { CATALOG } = require('./draft-edit.test.js');

const one = t => { const s = ps.readSpecs(t); return s.length ? s[0] : null; };

// =========================================================================
// S. ĐỌC CÔNG SUẤT VIẾT LỘN XỘN
// =========================================================================
test('S1. Mọi cách viết 6kW đều ra cùng một trị số', () => {
    for (const t of ['6kW', '6KW', '6 kW', '6K', '6 ký', '6kw', '6 K']) {
        const s = one(t);
        assert.ok(s, `không đọc được: ${t}`);
        assert.strictEqual(s.val, 6, t);
        assert.strictEqual(s.unit, 'kw', t);
        assert.strictEqual(s.family, 'POWER', t);
    }
});

test('S2. 50K và 50kW là một', () => {
    assert.ok(ps.specsMatch(one('50K'), one('50kW')));
    assert.strictEqual(one('50K').val, 50);
});

test('S3. Số thập phân dùng dấu chấm hay dấu phẩy đều được', () => {
    assert.strictEqual(one('5.5kW').val, 5.5);
    assert.strictEqual(one('5,5kW').val, 5.5);
    assert.ok(ps.specsMatch(one('5,5kW'), one('5.5 kw')));
    assert.strictEqual(one('15,3kWh').val, 15.3);
});

test('S4. kW, kWp, W, Wp, kWh là những họ KHÁC NHAU', () => {
    assert.strictEqual(one('6kW').family, 'POWER');
    assert.strictEqual(one('6kWp').family, 'PEAK');
    assert.strictEqual(one('6kWh').family, 'ENERGY');
    assert.strictEqual(one('600W').family, 'POWER');
    assert.strictEqual(one('600Wp').family, 'PEAK');
    assert.strictEqual(one('5kVA').family, 'APPARENT');
    assert.strictEqual(ps.specsMatch(one('6kW'), one('6kWh')), false, 'kW bị coi là kWh');
    assert.strictEqual(ps.specsMatch(one('6kW'), one('6kWp')), false, 'kW bị coi là kWp');
    assert.strictEqual(ps.specsMatch(one('6kW'), one('6kVA')), false, 'kW bị coi là kVA');
});

test('S5. Quy đổi trong cùng họ: 6kW = 6000W', () => {
    assert.ok(ps.specsMatch(one('6kW'), one('6000W')));
    assert.ok(ps.specsMatch(one('0.615kWp'), one('615Wp')));
});

test('S6. Tấm pin ghi 615W hay 615Wp đều khớp nhau', () => {
    assert.ok(ps.specsMatch(one('615Wp'), one('615W'), { panelContext: true }));
    assert.strictEqual(ps.specsMatch(one('615Wp'), one('615W')), false, 'ngoài ngữ cảnh tấm pin thì không được lẫn');
});

test('S7. Không nhầm công suất biến tần với dung lượng pin lưu trữ', () => {
    const inv = CATALOG.find(p => p.sku === 'SP0090');  // Biến tần Deye 6kW
    const bat = CATALOG.find(p => p.sku === 'SP0061');  // Pin Apess 6kWh
    assert.strictEqual(ps.productHasSpec(bat, one('6kW')), false, 'pin 6kWh bị khớp với 6kW');
    assert.strictEqual(ps.productHasSpec(inv, one('6kWh')), false, 'biến tần 6kW bị khớp với 6kWh');
    const got = ps.filterProductsStrict(CATALOG, { spec: one('6kW'), deviceType: 'INVERTER' });
    assert.ok(got.every(p => p.sku !== 'SP0061'), 'pin lưu trữ lọt vào kết quả hỏi biến tần');
});

test('S8. Con số chỉ tiền không bị đọc thành công suất', () => {
    assert.deepStrictEqual(ps.readSpecs('giá 500k').map(s => s.raw), []);
    assert.deepStrictEqual(ps.readSpecs('bớt 200k đồng').map(s => s.raw), []);
});

test('S9. Số lượng, số pha và năm bảo hành không bị coi là công suất', () => {
    const B = ['deye', 'apess', 'canadian'];
    for (const t of ['thêm 2 tấm pin 615Wp', 'biến tần Deye 12kw 3 pha', 'pin Apess 15.3kwh bảo hành 10 năm']) {
        const c = ps.extractCriteria(t, B);
        assert.strictEqual(c.unverifiedNumbers.length, 0, t);
        assert.strictEqual(c.specs.length, 1, t);
    }
});

test('S10. Công suất không xác minh được thì báo, để AI hỏi lại chứ không đoán', () => {
    const c = ps.extractCriteria('lấy 1 biến tần Deye 8', ['deye']);
    assert.strictEqual(c.specs.length, 0);
    assert.deepStrictEqual(c.unverifiedNumbers.map(u => u.val), [8]);
});

// =========================================================================
// T. LỌC CỨNG DÙNG CHUNG CHO CẢ THÊM VÀ SỬA
// =========================================================================
test('T1. draft-edit và product-spec dùng đúng một hàm lọc', () => {
    const de = require('../services/draft-edit.service');
    assert.strictEqual(de.filterProductsStrict, ps.filterProductsStrict);
    assert.strictEqual(de.productHasBrand, ps.productHasBrand);
    assert.strictEqual(de.readSpecs, ps.readSpecs);
});

test('T2. Hỏi Deye 6kW không bao giờ ra Zeno, 12kW hay 50K', () => {
    const got = ps.filterProductsStrict(CATALOG, { brand: 'deye', spec: one('6kW') });
    assert.deepStrictEqual(got.map(p => p.sku), ['SP0090']);
    assert.ok(got.every(p => !['SP0156', 'SP0047', 'SP0338', 'SP0061'].includes(p.sku)));
});

test('T3. Linh kiện không được trả về khi người dùng hỏi thiết bị', () => {
    const withComponent = [...SAMPLE, { id: 9999, sku: 'CELL-32140', product_name: 'Cell pin 32140 6kw', category: 'Cell pin' }];
    const got = ps.filterProductsStrict(withComponent, { spec: one('6kW'), deviceType: 'INVERTER' });
    assert.ok(got.every(p => p.sku !== 'CELL-32140'));
});

// =========================================================================
// U. ĐỐI CHIẾU TRÊN DANH MỤC MẪU LẤY TỪ HỆ THỐNG THẬT
// =========================================================================
test('U1. Không lọt hàng sai hãng hay sai công suất trên danh mục mẫu thật', () => {
    const a = analyzeCatalog(SAMPLE);
    assert.ok(a.checked > 0, 'không có trường hợp nào được kiểm tra');
    assert.deepStrictEqual(a.leaks, [], 'bộ lọc để lọt hàng sai');
});

test('U2. Mọi sản phẩm đọc được công suất đều tự khớp với chính nó', () => {
    for (const p of SAMPLE) {
        const specs = ps.readSpecs(p.product_name);
        if (specs.length === 0) continue;
        assert.ok(ps.productHasSpec(p, specs[0]), `${p.product_name} không khớp chính nó`);
    }
});

test('U3. Script đối chiếu danh mục không ghi gì vào cơ sở dữ liệu', () => {
    const src = require('node:fs').readFileSync(require.resolve('../scripts/kiem-tra-danh-muc.js'), 'utf8');
    assert.ok(!/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE)\b/i.test(src), 'script có lệnh SQL ghi');
    assert.ok(!/require\(['"]pg['"]\)|config\/database/.test(src), 'script có kết nối CSDL');
    assert.ok(!/unlink|rmSync|rmdir/.test(src), 'script có lệnh xoá tệp');
    // Lần ghi tệp duy nhất được phép là bản sao danh mục khi người dùng
    // chủ động truyền --dump, và bản sao đó không được chứa giá.
    const writes = src.match(/writeFileSync/g) || [];
    assert.strictEqual(writes.length, 1, 'có lệnh ghi tệp ngoài --dump');
    const dumpBlock = src.slice(src.indexOf("const dump = getArg('dump')"), src.indexOf('=== 1. TỔNG QUAN'));
    assert.ok(/if \(dump\)/.test(dumpBlock), 'ghi tệp không được bảo vệ bởi --dump');
    assert.ok(!/price|gia_|retail|import_price|cost/i.test(dumpBlock), 'bản sao danh mục có chứa giá');
});
