/**
 * Kiểm thử từ điển ngữ âm với các lỗi nhận dạng giọng nói thực tế.
 * Chạy: node --test tests/voice-dictionary.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const V = require('../services/voice-dictionary.service');
const CATALOG = require('./fixtures/catalog-sample');

const dict = V.buildDictionary(CATALOG);

/** Bộ ca nghe nhầm thực tế: [giọng nói trả về, tên chuẩn mong đợi] */
const CASES = [
    // Thương hiệu đã có trong danh sách cứng cũ
    ['lung linh chi 6.6 kw', 'Lumentree'],
    ['lemon tree 5kw', 'Lumentree'],
    ['lumen tri ultra', 'Lumentree'],
    ['biến tần đay e 12kw', 'Deye'],
    ['biến tần đê e 6kw', 'Deye'],
    ['biến tần sô lít 10kw', 'Solis'],
    ['biến tần xô lít 5kw', 'Solis'],
    ['lúc pao quơ 6kw', 'Luxpower'],
    ['pin a pét 15.3kwh', 'Apess'],
    ['pin a pê ét 16kwh', 'Apess'],
    ['tấm pin jin cô 600w', 'Jinko'],
    ['biến tần sun gâu 8kw', 'Sungrow'],

    // Thương hiệu THẬT trong danh mục mà danh sách cứng cũ KHÔNG có
    ['tấm pin sun pít 580w', 'Sunpeace'],
    ['tấm pin sung pít 610w', 'Sunpeace'],
    ['máy bơm son pum 2200w', 'Solpump'],
    ['máy bơm sô pum 1500w', 'Solpump'],
    ['biến tần se nơ gi 15kw', 'Senergy'],
    ['biến tần sun quay 20kw', 'Sunways'],
    ['biến tần vôn tích 5kw', 'Voltique'],
    ['biến tần a nơn 3kw', 'Anern'],
    ['mcb chin 63a', 'Chint'],
    ['biến tần sơ gi 6kw', 'Cergy'],
    ['dây dc ca di vi 4mm', 'Cadivi'],
    ['ats ôm li ka 63a', 'Omlika'],
    ['biến tần si no vo 4kw', 'Sinovo'],
    ['jack an đơ sơn 120a', 'Anderson'],

    // Sai nhẹ kiểu gõ phím hoặc đọc lệch
    ['bien tan deyer 12kw', 'Deye'],
    ['pin apes 15.3kwh', 'Apess'],
    ['tam pin jinkoo 600w', 'Jinko'],
    ['bien tan soliss 5kw', 'Solis'],
    ['bien tan lumentri', 'Lumentree'],
    ['may bom solpum 2200w', 'Solpump']
];

test('BÁO CÁO: tỷ lệ nhận diện đúng trên bộ ca nghe nhầm thực tế', () => {
    let ok = 0;
    const misses = [];
    for (const [spoken, expect] of CASES) {
        const r = V.correctTranscript(spoken, dict);
        if (new RegExp('\\b' + expect + '\\b', 'i').test(r.text)) ok++;
        else misses.push(`${spoken}  ->  ${r.text}  (cần ${expect})`);
    }
    const rate = (ok / CASES.length) * 100;
    console.log(`\n   Tổng ca thử: ${CASES.length}`);
    console.log(`   Nhận đúng : ${ok}`);
    console.log(`   Tỷ lệ     : ${rate.toFixed(1)}%`);
    if (misses.length) console.log('   Chưa nhận được:\n     - ' + misses.join('\n     - '));
    assert.ok(rate >= 90, `tỷ lệ nhận diện ${rate.toFixed(1)}% thấp hơn ngưỡng 90%`);
});

test('Khoá ngữ âm gom đúng các biến thể của cùng một hãng', () => {
    const k = V.vnPhoneticKey('Lumentree');
    assert.strictEqual(V.vnPhoneticKey('lemon tree'), k);
    assert.strictEqual(V.vnPhoneticKey('lumen tri'), k);
    assert.strictEqual(V.vnPhoneticKey('lumentri'), k);
});

test('Từ điển dựng từ danh mục, không phải danh sách viết tay', () => {
    assert.ok(dict.tokens.some(t => t.token.toLowerCase() === 'solpump'), 'phải có Solpump lấy từ danh mục');
    assert.ok(dict.tokens.some(t => t.token.toLowerCase() === 'voltique'), 'phải có Voltique lấy từ danh mục');
    assert.ok(dict.tokens.some(t => t.token.toLowerCase() === 'omlika'), 'phải có Omlika lấy từ danh mục');
});

test('Thêm hãng mới chỉ cần thêm sản phẩm, KHÔNG sửa code', () => {
    const before = V.buildDictionary(CATALOG);
    assert.ok(!before.tokens.some(t => t.token.toLowerCase() === 'growatt'));

    const after = V.buildDictionary([...CATALOG,
        { id: 999, sku: 'INV-GROW-10K', product_name: 'Biến tần Growatt 10kw 3 pha', unit: 'Bộ' }]);
    assert.ok(after.tokens.some(t => t.token.toLowerCase() === 'growatt'), 'hãng mới phải tự vào từ điển');

    const r = V.correctTranscript('biến tần gờ rô oát 10kw', after);
    assert.match(r.text, /Growatt/i, 'hãng mới phải nhận được ngay, không sửa code');
});

test('Mã model có số được giữ riêng, không trộn với tên hãng', () => {
    assert.notStrictEqual(V.vnPhoneticKey('yk6000'), V.vnPhoneticKey('yk500'));
    const r = V.correctTranscript('bộ điều khiển yk sáu nghìn', dict);
    assert.ok(typeof r.text === 'string');
});

test('Câu đã đúng thì KHÔNG bị sửa', () => {
    for (const s of ['biến tần Deye 12kw 3 pha', 'pin lưu trữ Apess 15.3kwh', 'tấm pin Jinko 600W']) {
        const r = V.correctTranscript(s, dict);
        assert.strictEqual(r.text, s, `không được sửa câu đã đúng: ${s}`);
    }
});

test('Không sửa bừa từ tiếng Việt thông thường', () => {
    const r = V.correctTranscript('bán cho anh Nam mười tấm pin màu đỏ', dict);
    assert.match(r.text, /anh Nam/);
    assert.match(r.text, /màu đỏ/);
    assert.strictEqual(r.corrections.length, 0, 'không được sửa gì: ' + JSON.stringify(r.corrections));
});

test('Tên người không bị biến thành tên hãng', () => {
    for (const s of ['tạo đơn cho anh Huy', 'báo giá cho chị Lan', 'khách Trần Văn Sơn']) {
        const r = V.correctTranscript(s, dict);
        assert.strictEqual(r.corrections.length, 0, `${s} -> ${r.text}`);
    }
});

test('Số lượng và công suất không bị đụng tới', () => {
    const r = V.correctTranscript('lấy 14 tấm pin sun pít 580w và 2000 mét dây', dict);
    assert.match(r.text, /\b14\b/);
    assert.match(r.text, /\b2000\b/);
    assert.match(r.text, /580w/i);
    assert.match(r.text, /Sunpeace/i);
});

test('Mỗi lần sửa đều ghi lại để hiện cho người dùng', () => {
    const r = V.correctTranscript('biến tần lung linh chi 6.6kw', dict);
    assert.strictEqual(r.corrections.length, 1);
    assert.strictEqual(r.corrections[0].to, 'Lumentree');
    assert.ok(['alias', 'phonetic', 'fuzzy'].includes(r.corrections[0].method));
});

test('Danh mục rỗng không làm sập', () => {
    const d0 = V.buildDictionary([]);
    const r = V.correctTranscript('biến tần đay e 12kw', d0);
    assert.strictEqual(r.text, 'biến tần đay e 12kw');
    assert.strictEqual(r.corrections.length, 0);
});

test('Thống kê từ điển đầy đủ để báo cáo', () => {
    assert.ok(dict.product_count > 0);
    assert.ok(dict.brand_count > 0);
    assert.ok(dict.alias_count > 0);
    assert.ok(dict.built_at);
});
