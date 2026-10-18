/**
 * Kiểm thử bộ xử lý khoảng thời gian tiếng Việt (không cần cơ sở dữ liệu).
 * Chạy: node --test tests/date-range.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const D = require('../services/date-range.service');

// Mốc giả lập: 18/10/2026 lúc 10h sáng giờ Việt Nam (Chủ Nhật)
const NOW = new Date('2026-10-18T10:00:00+07:00');
const p = (q, now = NOW) => D.parseVietnamesePeriod(q, now);

function range(q, from, to, now = NOW) {
    const r = p(q, now);
    assert.ok(r, `không đọc được mốc thời gian từ: "${q}"`);
    assert.strictEqual(r.start, from + ' 00:00:00', `start sai cho "${q}"`);
    assert.strictEqual(r.end, to + ' 00:00:00', `end sai cho "${q}"`);
    return r;
}

test('Hôm nay', () => {
    const r = range('doanh thu hôm nay', '2026-10-18', '2026-10-19');
    assert.strictEqual(r.key, 'TODAY');
    assert.match(r.label, /18\/10\/2026/);
});

test('Hôm qua trả đúng ngày 17, KHÔNG phải hôm nay', () => {
    const r = range('doanh thu ngày hôm qua', '2026-10-17', '2026-10-18');
    assert.strictEqual(r.key, 'YESTERDAY');
    assert.match(r.label, /Hôm Qua/);
    assert.match(r.label, /17\/10\/2026/);
    assert.doesNotMatch(r.label, /Hôm Nay/);
});

test('Hôm kia trả đúng ngày 16', () => {
    const r = range('doanh thu hôm kia', '2026-10-16', '2026-10-17');
    assert.strictEqual(r.key, 'DAY_BEFORE_YESTERDAY');
});

test('3 ngày trước = đúng một ngày cách đây 3 ngày', () => {
    const r = range('doanh thu 3 ngày trước', '2026-10-15', '2026-10-16');
    assert.strictEqual(r.days, 1);
});

test('7 ngày qua = khoảng 7 ngày tính đến hôm nay', () => {
    const r = range('doanh thu 7 ngày qua', '2026-10-12', '2026-10-19');
    assert.strictEqual(r.days, 7);
});

test('Tuần này tính từ Thứ Hai', () => {
    // 18/10/2026 là Chủ Nhật -> tuần bắt đầu Thứ Hai 12/10
    range('doanh thu tuần này', '2026-10-12', '2026-10-19');
});

test('Tuần trước là trọn 7 ngày, không chồng lên tuần này', () => {
    const r = range('doanh thu tuần trước', '2026-10-05', '2026-10-12');
    assert.strictEqual(r.days, 7);
});

test('Tháng này và tháng trước', () => {
    range('doanh thu tháng này', '2026-10-01', '2026-10-19');
    const r = range('doanh thu tháng trước', '2026-09-01', '2026-10-01');
    assert.strictEqual(r.days, 30);
});

test('Quý này và quý trước', () => {
    range('doanh thu quý này', '2026-10-01', '2026-10-19');
    range('doanh thu quý trước', '2026-07-01', '2026-10-01');
});

test('Năm nay và năm ngoái', () => {
    range('doanh thu năm nay', '2026-01-01', '2026-10-19');
    const r = range('doanh thu năm ngoái', '2025-01-01', '2026-01-01');
    assert.strictEqual(r.days, 365);
});

test('Ngày cụ thể có năm và không có năm', () => {
    range('doanh thu ngày 15/10/2026', '2026-10-15', '2026-10-16');
    range('doanh thu 15/10', '2026-10-15', '2026-10-16');
    range('doanh thu ngày 15-10-2026', '2026-10-15', '2026-10-16');
});

test('Khoảng ngày tuỳ chọn, bao gồm cả ngày cuối', () => {
    const r = range('doanh thu từ 01/10 đến 15/10', '2026-10-01', '2026-10-16');
    assert.strictEqual(r.days, 15);
    assert.strictEqual(r.end_date_inclusive, '15/10/2026');
    range('doanh thu từ ngày 1/10/2026 đến ngày 15/10/2026', '2026-10-01', '2026-10-16');
});

test('Khoảng ngày đảo ngược bị từ chối, không tự sửa', () => {
    assert.strictEqual(p('doanh thu từ 15/10 đến 01/10'), null);
});

test('Ngày không tồn tại bị từ chối', () => {
    assert.strictEqual(p('doanh thu ngày 31/02/2026'), null);
    assert.strictEqual(p('doanh thu ngày 32/10/2026'), null);
});

// ---------- Chuyển tháng, chuyển năm ----------
test('Chuyển tháng: hôm qua của ngày 01/11 là 31/10', () => {
    const now = new Date('2026-11-01T08:00:00+07:00');
    range('doanh thu hôm qua', '2026-10-31', '2026-11-01', now);
});

test('Chuyển năm: hôm qua của ngày 01/01 là 31/12 năm trước', () => {
    const now = new Date('2027-01-01T09:00:00+07:00');
    range('doanh thu hôm qua', '2026-12-31', '2027-01-01', now);
    range('doanh thu hôm kia', '2026-12-30', '2026-12-31', now);
});

test('Chuyển năm: tháng trước của tháng 1 là tháng 12 năm trước', () => {
    const now = new Date('2027-01-15T09:00:00+07:00');
    range('doanh thu tháng trước', '2026-12-01', '2027-01-01', now);
});

test('Năm nhuận: 29/02/2028 hợp lệ, 29/02/2027 không', () => {
    const now = new Date('2028-03-05T09:00:00+07:00');
    range('doanh thu ngày 29/02/2028', '2028-02-29', '2028-03-01', now);
    assert.strictEqual(p('doanh thu ngày 29/02/2027', now), null);
});

// ---------- Múi giờ Việt Nam ----------
test('Lúc 0h30 sáng giờ Việt Nam, hôm nay vẫn là ngày Việt Nam', () => {
    // 0h30 ngày 18/10 giờ VN = 17h30 ngày 17/10 giờ UTC.
    // Nếu tính theo UTC sẽ ra ngày 17 - đây chính là lỗi cũ.
    const now = new Date('2026-10-18T00:30:00+07:00');
    range('doanh thu hôm nay', '2026-10-18', '2026-10-19', now);
    range('doanh thu hôm qua', '2026-10-17', '2026-10-18', now);
});

test('Lúc 23h30 giờ Việt Nam vẫn là ngày hôm đó', () => {
    const now = new Date('2026-10-18T23:30:00+07:00');
    range('doanh thu hôm nay', '2026-10-18', '2026-10-19', now);
});

test('Máy chủ chạy múi giờ khác vẫn ra ngày Việt Nam', () => {
    // cùng một thời điểm tuyệt đối, biểu diễn theo UTC
    const now = new Date('2026-10-17T18:00:00Z');   // = 01:00 ngày 18/10 giờ VN
    range('doanh thu hôm nay', '2026-10-18', '2026-10-19', now);
});

// ---------- Không nêu mốc ----------
test('Câu không nêu mốc thời gian trả về null, nơi gọi tự chọn mặc định', () => {
    assert.strictEqual(p('doanh thu'), null);
    assert.strictEqual(p('xem doanh số đi'), null);
});

test('Mặc định là hôm nay và có ghi rõ ngày', () => {
    const r = D.defaultPeriod(NOW);
    assert.strictEqual(r.key, 'TODAY');
    assert.strictEqual(r.start, '2026-10-18 00:00:00');
    assert.match(r.label, /18\/10\/2026/);
});

// ---------- Hai câu hỏi liên tiếp khác khoảng ----------
test('Hai câu liên tiếp cho hai khoảng khác nhau, không dính nhau', () => {
    const a = p('doanh thu hôm qua');
    const b = p('doanh thu tháng trước');
    assert.notStrictEqual(a.start, b.start);
    assert.strictEqual(a.start, '2026-10-17 00:00:00');
    assert.strictEqual(b.start, '2026-09-01 00:00:00');
    const c = p('doanh thu hôm qua');
    assert.strictEqual(c.start, a.start, 'hỏi lại phải ra cùng kết quả');
});

test('Khoảng luôn là nửa mở [start, end) - không sót giao dịch 23:59', () => {
    const r = p('doanh thu hôm qua');
    assert.ok(r.start < '2026-10-17 23:59:59');
    assert.ok('2026-10-17 23:59:59' < r.end, 'giao dịch 23:59:59 phải nằm trong khoảng');
    assert.ok(!('2026-10-18 00:00:00' < r.end), 'nửa đêm hôm sau phải nằm ngoài');
});
