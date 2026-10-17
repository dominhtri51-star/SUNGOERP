/**
 * Kiểm thử bộ hiểu câu của trợ lý AI (không cần cơ sở dữ liệu).
 * Bảo vệ các bản vá an toàn của Giai đoạn 1 khỏi bị phá về sau.
 * Chạy: node --test tests/ai-intent.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { normalizeSolarInput, detectIntent } = require('../services/ai.service');

const draft = { draft_order: { type: 'SALE', partner_name: 'Anh Nam' } };
const dq = { draft_quotation: { system_type: 'HYBRID' } };

// ---------- Không được tự sửa con số công suất ----------
const keepNumber = [
    ['bán cho anh Nam hệ 55kW', /55\s*kW/i, /5\.5/],
    ['báo giá hệ 66 kw cho chị Lan', /66\s*kW/i, /6\.6/],
    ['lắp hệ 62kw', /62\s*kW/i, /6\.2/],
    ['khách hỏi hệ 65 kW', /65\s*kW/i, /6\.5/],
    ['pin lưu trữ 153 kwh', /153\s*kWh/i, /15\.3/],
    ['hệ pin 512 kwh', /512\s*kWh/i, /5\.12/],
    ['pin 143 kwh', /143\s*kWh/i, /14\.3/]
];
for (const [input, must, mustNot] of keepNumber) {
    test(`Giữ nguyên con số: "${input}"`, () => {
        const out = normalizeSolarInput(input);
        assert.match(out, must);
        assert.doesNotMatch(out, mustNot);
    });
}

test('Nói rõ chữ "phẩy" thì vẫn ghép thành số thập phân', () => {
    assert.match(normalizeSolarInput('biến tần 6 phẩy 6 kw'), /6\.6kW/i);
});

test('Số tròn chục và giá tiền không bị đụng', () => {
    assert.match(normalizeSolarInput('hệ 120 kw thương mại'), /120kW/i);
    assert.match(normalizeSolarInput('bán 5 tấm pin giá 2.500.000 đồng'), /2\.500\.000/);
});

test('Số lượng lớn hợp lệ không bị cắt', () => {
    assert.match(normalizeSolarInput('mua 2000 mét dây DC Apess đen'), /2000/);
});

// ---------- Lệnh mơ hồ không được ghi hay xoá dữ liệu ----------
const notDangerous = [
    ['anh lấy 10 cái thôi', 'từ đệm "thôi"'],
    ['dùng lại đơn cũ', '"dùng lại" trùng "dừng lại"'],
    ['tao đi họp chút', '"tao đi" lẫn trong câu'],
    ['tao đi ăn cơm', '"tao đi" lẫn trong câu'],
    ['ok', 'tiếng đệm đồng ý'],
    ['đồng ý', 'tiếng đệm đồng ý']
];
for (const [input, why] of notDangerous) {
    test(`Không tạo/huỷ đơn với: "${input}" (${why})`, () => {
        const got = detectIntent(normalizeSolarInput(input), draft);
        assert.notStrictEqual(got, 'CONFIRM_DRAFT_ORDER');
        assert.notStrictEqual(got, 'CANCEL_DRAFT_ORDER');
    });
}

test('Tên riêng "Huy" không bị hiểu là lệnh huỷ', () => {
    const got = detectIntent(normalizeSolarInput('tạo đơn cho anh Huy 5 tấm pin'), draft);
    assert.notStrictEqual(got, 'CANCEL_DRAFT_ORDER');
});

// ---------- Lệnh rõ ràng vẫn phải chạy ----------
test('Huỷ rõ ràng vẫn huỷ được', () => {
    assert.strictEqual(detectIntent(normalizeSolarInput('hủy đơn'), draft), 'CANCEL_DRAFT_ORDER');
});
test('Xác nhận rõ ràng vẫn tạo được', () => {
    assert.strictEqual(detectIntent(normalizeSolarInput('xác nhận tạo đơn'), draft), 'CONFIRM_DRAFT_ORDER');
    assert.strictEqual(detectIntent(normalizeSolarInput('tạo đơn ngay'), draft), 'CONFIRM_DRAFT_ORDER');
});

// ---------- Báo giá tách hẳn khỏi đơn hàng ----------
test('Xác nhận và huỷ báo giá đi đúng nhánh riêng', () => {
    assert.strictEqual(detectIntent(normalizeSolarInput('xác nhận báo giá'), dq), 'CONFIRM_DRAFT_QUOTATION');
    assert.strictEqual(detectIntent(normalizeSolarInput('hủy báo giá'), dq), 'CANCEL_DRAFT_QUOTATION');
});

test('Lập báo giá mới được nhận đúng ý định', () => {
    assert.strictEqual(detectIntent(normalizeSolarInput('báo giá hệ hybrid 8 kwp cho anh Nam'), {}), 'CREATE_QUOTATION');
});

test('Thao tác trên báo giá đã có KHÔNG lập báo giá mới', () => {
    for (const s of ['in báo giá cho khách', 'gửi báo giá số 12 cho anh Nam', 'duyệt báo giá này']) {
        assert.notStrictEqual(detectIntent(normalizeSolarInput(s), {}), 'CREATE_QUOTATION', s);
    }
});

test('Tra cứu không đụng tới đơn hàng', () => {
    assert.strictEqual(detectIntent(normalizeSolarInput('còn bao nhiêu biến tần Deye 12kW'), {}), 'CHECK_INVENTORY');
    assert.strictEqual(detectIntent(normalizeSolarInput('chào em'), {}), 'GENERAL_CHAT');
});
