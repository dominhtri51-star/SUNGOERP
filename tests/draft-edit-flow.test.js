/**
 * =========================================================================
 * KIỂM THỬ ĐẦU-CUỐI LUỒNG SỬA ĐƠN NHÁP
 * =========================================================================
 * Dùng cơ sở dữ liệu GIẢ. KHÔNG kết nối CSDL thật, KHÔNG ghi dữ liệu sản xuất.
 * Chạy: node --test tests/draft-edit-flow.test.js
 * =========================================================================
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const { CATALOG, makeDraft } = require('./draft-edit.test.js');

const DB_PATH = require.resolve('../config/database');
const AI_PATH = require.resolve('../services/ai.service');

function loadAi() {
    const calls = [];
    const fakePool = {
        query: async (sql, params = []) => {
            const flat = String(sql).replace(/\s+/g, ' ').trim();
            calls.push({ sql: flat, params });
            if (/FROM products/i.test(flat) && /retail_price/i.test(flat)) return { rows: CATALOG };
            if (/FROM products/i.test(flat) && /COUNT\(\*\)/i.test(flat)) return { rows: [{ n: CATALOG.length, t: '2026-10-18' }] };
            if (/FROM products/i.test(flat)) return { rows: CATALOG };
            if (/FROM customers/i.test(flat)) return { rows: [{ id: 501, customer_name: 'Anh Nam Kiên Giang', tier: 2, phone: '0909000111' }] };
            if (/FROM employees/i.test(flat)) return { rows: [{ id: 55 }] };
            if (/INSERT INTO orders/i.test(flat)) return { rows: [{ id: 9001 }] };
            if (/INSERT INTO order_items/i.test(flat)) return { rows: [] };
            if (/FROM ai_conversations/i.test(flat)) return { rows: [{ id: 1, session_id: 's1', context_state: {} }] };
            if (/FROM ai_business_rules/i.test(flat)) return { rows: [] };
            return { rows: [] };
        },
        connect: async () => ({ query: fakePool.query, release() {} }),
        on() {}
    };
    for (const m of [AI_PATH, require.resolve('../services/pricing.service'),
                     require.resolve('../services/draft-edit.service'),
                     require.resolve('../services/voice-dictionary.service')]) {
        delete require.cache[m];
    }
    require.cache[DB_PATH] = new Module(DB_PATH, null);
    require.cache[DB_PATH].exports = fakePool;
    require.cache[DB_PATH].loaded = true;
    require.cache[DB_PATH].filename = DB_PATH;
    require.cache[DB_PATH].path = path.dirname(DB_PATH);
    return { ai: require(AI_PATH), calls };
}

const USER = { id: 7, full_name: 'Nhân viên Test', role: 'admin' };
const writes = calls => calls.filter(c => /^INSERT INTO (orders|order_items|quotations)/i.test(c.sql));

// =========================================================================
test('F1. "còn deye kia 6kw chứ k phải 12kw" sửa đúng dòng, không thêm dòng', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const r = await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);

    assert.strictEqual(r.action_type, 'ITEM_UPDATED', r.text);
    const items = ctx.draft_order.items;
    assert.strictEqual(items.length, 3, 'số dòng thay đổi');
    assert.strictEqual(items[0].sku, 'SP0090', 'dòng Deye 12kW chưa được sửa thành Deye 6kW');
    assert.strictEqual(items[1].sku, 'SP0156', 'dòng Zeno bị đụng');
    assert.strictEqual(items[2].sku, 'SP0338', 'dòng Deye 50K bị đụng');
    assert.ok(!items.some(i => i.sku === 'SP0047'), 'Deye 12kW vẫn còn');
    assert.strictEqual(items[0].qty, 1, 'số lượng bị đổi');
    assert.strictEqual(writes(calls).length, 0, 'đã ghi CSDL khi chưa xác nhận');
});

test('F2. Giữ nguyên khách hàng sau khi sửa sản phẩm', async () => {
    const { ai } = loadAi();
    const ctx = { draft_order: makeDraft() };
    await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);
    assert.strictEqual(ctx.draft_order.partner_name, 'Anh Nam Kiên Giang');
    assert.strictEqual(ctx.draft_order.customer_id, 501);
    assert.strictEqual(ctx.draft_order.customer_code, 'KH0501');
});

test('F3. Tổng tiền được tính lại từ server', async () => {
    const { ai } = loadAi();
    const ctx = { draft_order: makeDraft() };
    await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);
    const items = ctx.draft_order.items;
    const expect = items.reduce((s, i) => s + i.total, 0);
    assert.strictEqual(ctx.draft_order.totalAmount, expect);
    assert.notStrictEqual(ctx.draft_order.totalAmount, 146000000, 'tổng tiền không đổi sau khi sửa');
});

test('F4. Giá lấy theo hạng khách (tier 2 -> price_2), không phải giá lẻ', async () => {
    const { ai } = loadAi();
    const ctx = { draft_order: makeDraft() };
    await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);
    assert.strictEqual(ctx.draft_order.items[0].price, 20000000); // price_2 của SP0090
});

test('F5. Không có hàng phù hợp thì báo không tìm thấy, không thay hàng khác', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const r = await ai.handleUpdateDraftOrder('còn deye kia 8kw chứ k phải 12kw', ctx, USER);
    assert.strictEqual(r.action_type, 'ITEM_UPDATE_PRODUCT_NOT_FOUND', r.text);
    assert.strictEqual(ctx.draft_order.items.length, 3);
    assert.strictEqual(ctx.draft_order.items[0].sku, 'SP0047', 'đơn nháp bị sửa dù không tìm thấy hàng');
    assert.strictEqual(writes(calls).length, 0);
});

test('F6. Chặn xác nhận khi còn thao tác sửa đang chờ', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    await ai.handleUpdateDraftOrder('còn deye kia 8kw chứ k phải 12kw', ctx, USER);
    const r = await ai.handleConfirmDraftOrder('xác nhận tạo đơn', ctx, USER);
    assert.strictEqual(r.action_type, 'CONFIRM_BLOCKED_PENDING_EDIT', r.text);
    assert.strictEqual(writes(calls).length, 0, 'đã tạo đơn dù đang treo yêu cầu sửa');
    assert.ok(ctx.draft_order, 'đơn nháp bị xoá');
});

test('F7. "bỏ qua sửa" thì gỡ treo và cho phép tạo đơn trở lại', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    await ai.handleUpdateDraftOrder('còn deye kia 8kw chứ k phải 12kw', ctx, USER);
    const d = await ai.handleUpdateDraftOrder('bỏ qua sửa', ctx, USER);
    assert.strictEqual(d.action_type, 'ITEM_UPDATE_DISCARDED');
    const r = await ai.handleConfirmDraftOrder('xác nhận tạo đơn', ctx, USER);
    assert.strictEqual(r.action_type, 'ORDER_CREATED', r.text);
    assert.strictEqual(calls.filter(c => /^INSERT INTO orders/i.test(c.sql)).length, 1);
});

test('F8. Chặn xác nhận khi còn dòng chưa xác minh được sản phẩm', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    ctx.draft_order.items.push({ name: 'biến tần gì đó 9kw', qty: 1, price: 0, total: 0, line_id: 'ln_x' });
    const r = await ai.handleConfirmDraftOrder('xác nhận tạo đơn', ctx, USER);
    assert.strictEqual(r.action_type, 'CONFIRM_BLOCKED_UNVERIFIED_ITEM', r.text);
    assert.strictEqual(writes(calls).length, 0);
});

test('F9. Không ghi CSDL trước khi xác nhận', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);
    await ai.handleUpdateDraftOrder('thêm 1 pin Apess 15.3kwh', ctx, USER);
    assert.strictEqual(writes(calls).length, 0, 'có lệnh ghi khi chưa xác nhận');
});

test('F10. Bấm xác nhận hai lần chỉ tạo MỘT đơn', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const r1 = await ai.handleConfirmDraftOrder('xác nhận tạo đơn', ctx, USER);
    assert.strictEqual(r1.action_type, 'ORDER_CREATED', r1.text);
    ctx.draft_order = makeDraft(); // người dùng bấm lại trên cùng bản nháp
    const r2 = await ai.handleConfirmDraftOrder('xác nhận tạo đơn', ctx, USER);
    assert.strictEqual(r2.action_type, 'ORDER_ALREADY_CONFIRMED', r2.text);
    assert.strictEqual(calls.filter(c => /^INSERT INTO orders/i.test(c.sql)).length, 1, 'tạo trùng đơn');
});

test('F11. Câu gõ bàn phím và câu từ micro dùng cùng một bộ xử lý', async () => {
    const phrase = 'còn deye kia 6kw chứ k phải 12kw';
    const run = async voiceMode => {
        const { ai } = loadAi();
        const ctx = { draft_order: makeDraft() };
        const r = await ai.handleUpdateDraftOrder(phrase, ctx, USER, { voiceMode });
        return { action: r.action_type, skus: ctx.draft_order.items.map(i => i.sku), total: ctx.draft_order.totalAmount };
    };
    const byKeyboard = await run(false);
    const byMicrophone = await run(true);
    assert.deepStrictEqual(byMicrophone, byKeyboard);
    assert.deepStrictEqual(byKeyboard.skus, ['SP0090', 'SP0156', 'SP0338']);
});

// =========================================================================
// G. CÂU NHIỀU THAO TÁC
// =========================================================================
test('G1. "Sửa con Deye 12kW thành Deye 6kW rồi thêm 2 tấm pin 615Wp" làm cả hai việc', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const r = await ai.handleUpdateDraftOrder('Sửa con Deye 12kW thành Deye 6kW rồi thêm 2 tấm pin 615Wp', ctx, USER);
    const skus = ctx.draft_order.items.map(i => i.sku);
    assert.ok(skus.includes('SP0090'), 'chưa sửa thành Deye 6kW: ' + JSON.stringify(skus));
    assert.ok(skus.includes('SP0615'), 'chưa thêm tấm pin 615Wp: ' + JSON.stringify(skus));
    assert.ok(!skus.includes('SP0047'), 'Deye 12kW vẫn còn');
    assert.strictEqual(ctx.draft_order.items.length, 4, 'số dòng sai: ' + JSON.stringify(skus));
    assert.strictEqual(r.action_type, 'MULTI_OP_DONE', r.text);
    assert.strictEqual(writes(calls).length, 0, 'ghi CSDL khi chưa xác nhận');
});

test('G2. Thao tác thứ hai không tìm thấy thì BÁO RÕ, không im lặng bỏ qua', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const r = await ai.handleUpdateDraftOrder('Sửa con Deye 12kW thành Deye 6kW rồi thêm 2 tấm pin 999Wp', ctx, USER);
    assert.match(r.text, /Đã làm/, r.text);
    assert.match(r.text, /không tìm thấy/i, r.text);
    assert.match(r.text, /999/, r.text);
    // thao tác 1 vẫn được giữ, thao tác 2 không tự thay bằng hàng khác
    const skus = ctx.draft_order.items.map(i => i.sku);
    assert.ok(skus.includes('SP0090'));
    assert.strictEqual(ctx.draft_order.items.length, 3, 'tự thêm hàng sai: ' + JSON.stringify(skus));
    assert.strictEqual(writes(calls).length, 0);
});

test('G3. Đang vướng một thao tác thì không cho xác nhận tạo đơn', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    await ai.handleUpdateDraftOrder('Sửa con Deye 12kW thành Deye 6kW rồi thêm 2 tấm pin 999Wp', ctx, USER);
    const c = await ai.handleConfirmDraftOrder('xác nhận tạo đơn', ctx, USER);
    assert.strictEqual(c.action_type, 'CONFIRM_BLOCKED_PENDING_EDIT', c.text);
    assert.strictEqual(writes(calls).length, 0);
});
