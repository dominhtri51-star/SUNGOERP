/**
 * Kiểm thử luồng báo cáo doanh thu đầu-cuối: câu hỏi -> SQL -> câu trả lời.
 * Dùng cơ sở dữ liệu GIẢ, KHÔNG kết nối CSDL thật.
 * Chạy: node --test tests/revenue-report.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const DB_PATH = require.resolve('../config/database');
const AI_PATH = require.resolve('../services/ai.service');

/** Dựng trợ lý AI với một pool giả do ta điều khiển */
function loadAiWithFakePool(handler) {
    const calls = [];
    const fakePool = {
        query: async (sql, params = []) => {
            calls.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
            return handler(String(sql), params, calls);
        },
        connect: async () => ({ query: fakePool.query, release() {} }),
        on() {}
    };
    // Nạp pool giả vào bộ nhớ đệm module trước khi nạp ai.service
    delete require.cache[AI_PATH];
    delete require.cache[require.resolve('../services/pricing.service')];
    delete require.cache[require.resolve('../services/date-range.service')];
    require.cache[DB_PATH] = new Module(DB_PATH, null);
    require.cache[DB_PATH].exports = fakePool;
    require.cache[DB_PATH].loaded = true;
    require.cache[DB_PATH].filename = DB_PATH;
    require.cache[DB_PATH].path = path.dirname(DB_PATH);
    const ai = require(AI_PATH);
    return { ai, calls, fakePool };
}

/** Bộ xử lý mặc định: trả lời được mọi truy vấn khung của trợ lý */
function baseHandler(revenueRow, opts = {}) {
    return (sql) => {
        if (/FROM ai_conversations/i.test(sql)) {
            return opts.noConversation
                ? { rows: [] }
                : { rows: [{ id: 1, session_id: 's1', context_state: {} }] };
        }
        if (/INSERT INTO ai_conversations/i.test(sql)) return { rows: [{ id: 1, context_state: {} }] };
        if (/INSERT INTO ai_messages/i.test(sql)) return { rows: [{ id: 1 }] };
        if (/UPDATE ai_conversations/i.test(sql)) return { rows: [] };
        if (/FROM users WHERE id/i.test(sql)) return { rows: [{ id: 7 }] };
        if (/FROM employees WHERE user_id/i.test(sql)) {
            return { rows: opts.noEmployee ? [] : [{ id: 55 }] };
        }
        if (/FROM ai_business_rules/i.test(sql)) return { rows: [] };
        if (/FROM orders/i.test(sql) && /total_revenue/i.test(sql)) {
            if (opts.throwOnRevenue) throw new Error('connection terminated unexpectedly');
            return { rows: [revenueRow] };
        }
        return { rows: [] };
    };
}

const ROW = (o = {}) => ({
    total_orders: o.orders != null ? String(o.orders) : '3',
    total_revenue: o.revenue != null ? String(o.revenue) : '150000000',
    total_paid: o.paid != null ? String(o.paid) : '100000000',
    total_receivable: o.receivable != null ? String(o.receivable) : '50000000'
});

const ADMIN = { id: 7, role: 'ADMIN', full_name: 'Giám Đốc' };

/** Lấy truy vấn doanh thu trong danh sách đã gọi */
function revenueCall(calls) {
    return calls.find(c => /FROM orders/i.test(c.sql) && /total_revenue/i.test(c.sql));
}

test('Hỏi "doanh thu hôm qua" thì SQL phải lọc đúng ngày hôm qua', async () => {
    const { ai, calls } = loadAiWithFakePool(baseHandler(ROW()));
    const res = await ai.processChatMessage(7, 's1', 'doanh thu ngày hôm qua', 'ADMIN', ADMIN);

    const q = revenueCall(calls);
    assert.ok(q, 'phải có truy vấn doanh thu');
    assert.match(q.sql, /created_at >= \$1 AND created_at < \$2/, 'phải dùng khoảng nửa mở');
    assert.doesNotMatch(q.sql, /CURRENT_DATE/, 'không được dùng CURRENT_DATE của Postgres');

    const today = new Date();
    const y = new Date(today.getTime() - 86400000);
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' });
    assert.strictEqual(q.params[0], f.format(y) + ' 00:00:00');
    assert.strictEqual(q.params[1], f.format(today) + ' 00:00:00');

    assert.match(res.reply, /Hôm Qua/);
    assert.doesNotMatch(res.reply, /Hôm Nay/);
    assert.strictEqual(res.card.period_key, 'YESTERDAY');
});

test('Hỏi "doanh thu hôm kia" ra khoảng khác hôm qua', async () => {
    const a = loadAiWithFakePool(baseHandler(ROW()));
    await a.ai.processChatMessage(7, 's1', 'doanh thu hôm kia', 'ADMIN', ADMIN);
    const qa = revenueCall(a.calls);

    const b = loadAiWithFakePool(baseHandler(ROW()));
    await b.ai.processChatMessage(7, 's1', 'doanh thu hôm qua', 'ADMIN', ADMIN);
    const qb = revenueCall(b.calls);

    assert.notStrictEqual(qa.params[0], qb.params[0], 'hôm kia và hôm qua phải khác nhau');
    assert.strictEqual(qa.params[1], qb.params[0], 'hôm kia kết thúc đúng lúc hôm qua bắt đầu');
});

test('Hai câu hỏi liên tiếp dùng hai khoảng khác nhau', async () => {
    const { ai, calls } = loadAiWithFakePool(baseHandler(ROW()));
    await ai.processChatMessage(7, 's1', 'doanh thu hôm qua', 'ADMIN', ADMIN);
    await ai.processChatMessage(7, 's1', 'doanh thu tháng trước', 'ADMIN', ADMIN);
    const qs = calls.filter(c => /FROM orders/i.test(c.sql) && /total_revenue/i.test(c.sql));
    assert.strictEqual(qs.length, 2);
    assert.notStrictEqual(qs[0].params[0], qs[1].params[0]);
});

test('Ngày cụ thể trong câu hỏi được dùng nguyên vẹn', async () => {
    const { ai, calls } = loadAiWithFakePool(baseHandler(ROW()));
    const res = await ai.processChatMessage(7, 's1', 'doanh thu ngày 15/10/2026', 'ADMIN', ADMIN);
    const q = revenueCall(calls);
    assert.strictEqual(q.params[0], '2026-10-15 00:00:00');
    assert.strictEqual(q.params[1], '2026-10-16 00:00:00');
    assert.match(res.reply, /15\/10\/2026/);
});

test('Khoảng ngày tuỳ chọn bao gồm cả ngày cuối', async () => {
    const { ai, calls } = loadAiWithFakePool(baseHandler(ROW()));
    await ai.processChatMessage(7, 's1', 'doanh thu từ 01/10/2026 đến 15/10/2026', 'ADMIN', ADMIN);
    const q = revenueCall(calls);
    assert.strictEqual(q.params[0], '2026-10-01 00:00:00');
    assert.strictEqual(q.params[1], '2026-10-16 00:00:00');
});

test('Số liệu trả về đúng, không bị AI viết lại', async () => {
    const { ai } = loadAiWithFakePool(baseHandler(ROW({ orders: 12, revenue: 987654321, paid: 123456789, receivable: 864197532 })));
    const res = await ai.processChatMessage(7, 's1', 'doanh thu hôm qua', 'ADMIN', ADMIN);
    assert.match(res.reply, /12 đơn/);
    assert.match(res.reply, /987\.654\.321/);
    assert.match(res.reply, /123\.456\.789/);
    assert.match(res.reply, /864\.197\.532/);
});

test('Truy vấn lỗi thì BÁO LỖI, tuyệt đối không trả về số 0', async () => {
    const { ai } = loadAiWithFakePool(baseHandler(ROW(), { throwOnRevenue: true }));
    const res = await ai.processChatMessage(7, 's1', 'doanh thu hôm qua', 'ADMIN', ADMIN);
    assert.strictEqual(res.action_type, 'REVENUE_REPORT_ERROR');
    assert.match(res.reply, /không lấy được số liệu/i);
    assert.match(res.reply, /không phải doanh thu bằng 0/i);
    assert.doesNotMatch(res.reply, /Tổng đơn hàng: \*\*0 đơn\*\*/);
});

test('Không có dữ liệu thì mới hiển thị 0, kèm ghi chú rõ ràng', async () => {
    const { ai } = loadAiWithFakePool(baseHandler(ROW({ orders: 0, revenue: 0, paid: 0, receivable: 0 })));
    const res = await ai.processChatMessage(7, 's1', 'doanh thu hôm kia', 'ADMIN', ADMIN);
    assert.strictEqual(res.action_type, 'REVENUE_REPORT');
    assert.match(res.reply, /0 đơn/);
    assert.match(res.reply, /không có đơn hàng nào/i);
    assert.match(res.reply, /Truy vấn chạy bình thường/i);
});

test('Nhân viên chỉ xem được doanh thu của mình', async () => {
    const SALE = { id: 7, role: 'SALE', full_name: 'Nhân viên A' };
    const { ai, calls } = loadAiWithFakePool(baseHandler(ROW()));
    const res = await ai.processChatMessage(7, 's1', 'doanh thu hôm qua', 'SALE', SALE);
    const q = revenueCall(calls);
    assert.match(q.sql, /employee_id = \$3/);
    assert.strictEqual(q.params[2], 55);
    assert.match(res.reply, /Cá nhân/);
});

test('Nhân viên chưa gắn hồ sơ KHÔNG được xem doanh thu toàn công ty', async () => {
    const SALE = { id: 7, role: 'SALE', full_name: 'Nhân viên B' };
    const { ai, calls } = loadAiWithFakePool(baseHandler(ROW(), { noEmployee: true }));
    const res = await ai.processChatMessage(7, 's1', 'doanh thu hôm qua', 'SALE', SALE);
    assert.strictEqual(res.action_type, 'PERMISSION_DENIED');
    assert.strictEqual(revenueCall(calls), undefined, 'không được chạy truy vấn doanh thu');
});

test('Khách chưa đăng nhập không xem được doanh thu', async () => {
    const { ai, calls } = loadAiWithFakePool(baseHandler(ROW()));
    const res = await ai.processChatMessage(null, 's1', 'doanh thu hôm qua', 'GUEST', { id: null, role: 'GUEST' });
    assert.strictEqual(res.action_type, 'PERMISSION_DENIED');
    assert.strictEqual(revenueCall(calls), undefined);
});

test('Quản trị viên xem được toàn công ty, không bị lọc theo nhân viên', async () => {
    const { ai, calls } = loadAiWithFakePool(baseHandler(ROW()));
    const res = await ai.processChatMessage(7, 's1', 'doanh thu hôm qua', 'ADMIN', ADMIN);
    const q = revenueCall(calls);
    assert.doesNotMatch(q.sql, /employee_id =/);
    assert.match(res.reply, /Toàn công ty/);
});

test('Thẻ hiển thị mang đúng khoảng đã truy vấn', async () => {
    const { ai, calls } = loadAiWithFakePool(baseHandler(ROW()));
    const res = await ai.processChatMessage(7, 's1', 'doanh thu hôm qua', 'ADMIN', ADMIN);
    const q = revenueCall(calls);
    assert.strictEqual(res.card.range_from, q.params[0], 'thẻ phải khớp SQL');
    assert.strictEqual(res.card.range_to, q.params[1]);
    assert.strictEqual(res.card.timezone, 'Asia/Ho_Chi_Minh');
});

test('Định nghĩa doanh thu giữ nguyên: bỏ đơn huỷ và trả hàng', async () => {
    const { ai, calls } = loadAiWithFakePool(baseHandler(ROW()));
    await ai.processChatMessage(7, 's1', 'doanh thu hôm qua', 'ADMIN', ADMIN);
    const q = revenueCall(calls);
    assert.match(q.sql, /status NOT IN \('CANCELLED', 'RETURNED'\)/);
    assert.match(q.sql, /SUM\(total_amount\)/);
    assert.match(q.sql, /SUM\(paid_amount\)/);
});
