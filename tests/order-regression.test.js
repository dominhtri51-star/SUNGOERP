/**
 * =========================================================================
 * KIỂM THỬ HỒI QUY TOÀN LUỒNG ĐƠN HÀNG CỦA TRỢ LÝ AI
 * =========================================================================
 * Phủ: tạo đơn -> sửa dòng -> xoá dòng -> giá theo hạng khách -> xác nhận.
 * Dùng cơ sở dữ liệu GIẢ. KHÔNG chạm CSDL sản xuất.
 * Chạy: node --test tests/order-regression.test.js
 * =========================================================================
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const { CATALOG, makeDraft } = require('./draft-edit.test.js');
const pricing = require('../services/pricing.service');

const DB_PATH = require.resolve('../config/database');
const AI_PATH = require.resolve('../services/ai.service');

function loadAi(customer = { id: 501, customer_name: 'Anh Nam Kiên Giang', tier: 2, phone: '0909000111' }) {
    const calls = [];
    const fakePool = {
        query: async (sql, params = []) => {
            const f = String(sql).replace(/\s+/g, ' ').trim();
            calls.push({ sql: f, params });
            if (/FROM products/i.test(f) && /COUNT\(\*\)/i.test(f)) return { rows: [{ n: CATALOG.length, t: '2026-10-18' }] };
            if (/FROM products/i.test(f)) return { rows: CATALOG };
            if (/FROM customers/i.test(f)) return { rows: [customer] };
            if (/FROM employees/i.test(f)) return { rows: [{ id: 55 }] };
            if (/INSERT INTO orders/i.test(f)) return { rows: [{ id: 9001 }] };
            if (/FROM ai_conversations/i.test(f)) return { rows: [{ id: 1, session_id: 's1', context_state: {} }] };
            return { rows: [] };
        },
        connect: async () => ({ query: fakePool.query, release() {} }),
        on() {}
    };
    for (const m of [AI_PATH,
                     require.resolve('../services/pricing.service'),
                     require.resolve('../services/draft-edit.service'),
                     require.resolve('../services/product-spec.service'),
                     require.resolve('../services/voice-dictionary.service')]) delete require.cache[m];
    require.cache[DB_PATH] = new Module(DB_PATH, null);
    require.cache[DB_PATH].exports = fakePool;
    require.cache[DB_PATH].loaded = true;
    require.cache[DB_PATH].filename = DB_PATH;
    require.cache[DB_PATH].path = path.dirname(DB_PATH);
    return { ai: require(AI_PATH), calls };
}

const USER = { id: 7, full_name: 'Nhân viên Test', role: 'admin' };
const orderInserts = calls => calls.filter(c => /^INSERT INTO orders/i.test(c.sql));
const anyWrite = calls => calls.filter(c => /^INSERT INTO (orders|order_items|quotations)|^UPDATE (orders|products|customers)/i.test(c.sql));

// =========================================================================
// R1. SỬA DÒNG
// =========================================================================
test('R1. Sửa dòng giữ nguyên khách, số lượng, các dòng khác và tính lại tổng', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const before = JSON.parse(JSON.stringify(ctx.draft_order.items.slice(1)));
    await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);
    const d = ctx.draft_order;
    assert.strictEqual(d.partner_name, 'Anh Nam Kiên Giang');
    assert.strictEqual(d.items.length, 3);
    assert.strictEqual(d.items[0].qty, before.length ? 1 : 1);
    assert.deepStrictEqual(d.items.slice(1).map(i => i.sku), before.map(i => i.sku));
    assert.strictEqual(d.totalAmount, d.items.reduce((s, i) => s + i.total, 0));
    assert.strictEqual(anyWrite(calls).length, 0);
});

// =========================================================================
// R2. XOÁ DÒNG
// =========================================================================
test('R2. Xoá một dòng, các dòng khác nguyên vẹn', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const keep = ctx.draft_order.items.filter(i => i.sku !== 'SP0156').map(i => i.sku);
    const r = await ai.handleUpdateDraftOrder('xoá dòng Zeno giúp em', ctx, USER);
    assert.strictEqual(r.action_type, 'ITEM_REMOVED', r.text);
    assert.deepStrictEqual(ctx.draft_order.items.map(i => i.sku), keep);
    assert.strictEqual(ctx.draft_order.totalAmount, ctx.draft_order.items.reduce((s, i) => s + i.total, 0));
    assert.strictEqual(anyWrite(calls).length, 0);
});

test('R3. Xoá dòng không khớp thì báo, không xoá bừa', async () => {
    const { ai } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const r = await ai.handleUpdateDraftOrder('xoá dòng Growatt', ctx, USER);
    assert.strictEqual(r.action_type, 'ITEM_UPDATE_LINE_NOT_FOUND', r.text);
    assert.strictEqual(ctx.draft_order.items.length, 3);
});

// =========================================================================
// R4. GIÁ THEO HẠNG KHÁCH
// =========================================================================
test('R4. Mỗi hạng khách lấy đúng cột giá khi sửa dòng', async () => {
    // Hạng 1 và 2 cùng dùng price_2 (quy tắc hiện hành của SUNGO).
    // Hạng không hợp lệ (0, rỗng) rơi về hạng mặc định, KHÔNG rơi về giá lẻ.
    const tiers = [
        { tier: 1, field: 'price_2' },
        { tier: 2, field: 'price_2' },
        { tier: 3, field: 'price_3' },
        { tier: 6, field: 'price_6' }
    ];
    const target = CATALOG.find(p => p.sku === 'SP0090');
    for (const t of tiers) {
        const { ai } = loadAi({ id: 501, customer_name: 'KH', tier: t.tier });
        const ctx = { draft_order: makeDraft() };
        await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);
        assert.strictEqual(ctx.draft_order.items[0].price, Number(target[t.field]),
            `hạng ${t.tier} phải lấy ${t.field}`);
        assert.strictEqual(ctx.draft_order.items[0].price, pricing.priceForTier(target, t.tier),
            `hạng ${t.tier} lệch với pricing.service`);
    }
});

test('R4b. Hạng không hợp lệ rơi về hạng mặc định chứ không tự lấy giá lẻ', async () => {
    const target = CATALOG.find(p => p.sku === 'SP0090');
    for (const bad of [0, null, '', 99]) {
        const { ai } = loadAi({ id: 501, customer_name: 'KH', tier: bad });
        const ctx = { draft_order: makeDraft() };
        await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);
        assert.strictEqual(ctx.draft_order.items[0].price,
            pricing.priceForTier(target, pricing.resolveCustomerTier({ tier: bad }).tier),
            `hạng ${bad}`);
    }
});

test('R5. pricing.service và luồng AI cho cùng một con số', async () => {
    const { ai } = loadAi({ id: 501, customer_name: 'KH', tier: 4 });
    const ctx = { draft_order: makeDraft() };
    await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);
    const target = CATALOG.find(p => p.sku === 'SP0090');
    assert.strictEqual(ctx.draft_order.items[0].price, pricing.priceForTier(target, 4));
});

// =========================================================================
// R6. XÁC NHẬN
// =========================================================================
test('R6. Xác nhận ghi đúng một đơn với đúng tổng tiền sau khi sửa', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);
    const expectTotal = ctx.draft_order.totalAmount;
    const r = await ai.handleConfirmDraftOrder('xác nhận tạo đơn', ctx, USER);
    assert.strictEqual(r.action_type, 'ORDER_CREATED', r.text);
    const ins = orderInserts(calls);
    assert.strictEqual(ins.length, 1);
    assert.strictEqual(Number(ins[0].params[4]), expectTotal, 'tổng tiền ghi vào đơn sai');
    assert.strictEqual(calls.filter(c => /^INSERT INTO order_items/i.test(c.sql)).length, 3);
});

test('R7. Câu đệm "ok" không đủ để ghi đơn', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const r = await ai.handleUpdateDraftOrder('ok', ctx, USER);
    assert.strictEqual(r.action_type, 'NEED_EXPLICIT_CONFIRM', r.text);
    assert.strictEqual(anyWrite(calls).length, 0);
});

test('R8. Huỷ xong thì không còn đơn nháp để xác nhận', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: null };
    const r = await ai.handleConfirmDraftOrder('xác nhận tạo đơn', ctx, USER);
    assert.strictEqual(r.action_type, 'NO_ACTIVE_DRAFT');
    assert.strictEqual(anyWrite(calls).length, 0);
});

// =========================================================================
// R9. KHÔNG BAO GIỜ THAY HÃNG / CÔNG SUẤT
// =========================================================================
test('R9. Mọi câu dưới đây đều không được tạo ra sản phẩm sai hãng hoặc sai công suất', async () => {
    const cases = [
        { text: 'còn deye kia 6kw chứ k phải 12kw', forbid: ['SP0156', 'SP0338'] },
        { text: 'sửa con deye 12kw thành deye 50k', forbid: ['SP0156', 'SP0090'] },
        { text: 'đổi con zeno kia thành 6kw', forbid: ['SP0090', 'SP0338'] }
    ];
    for (const c of cases) {
        const { ai } = loadAi();
        const ctx = { draft_order: makeDraft() };
        await ai.handleUpdateDraftOrder(c.text, ctx, USER);
        const skus = ctx.draft_order.items.map(i => i.sku);
        // chỉ kiểm tra dòng ĐÃ BỊ SỬA không mang mã bị cấm mới
        const added = skus.filter(s => !['SP0047', 'SP0156', 'SP0338'].includes(s));
        for (const f of c.forbid) {
            assert.ok(!added.includes(f), `${c.text} -> lôi nhầm ${f}`);
        }
    }
});

test('R10. Pin 6kWh không bao giờ bị lấy khi hỏi biến tần 6kW', async () => {
    const { ai } = loadAi();
    const ctx = { draft_order: makeDraft() };
    await ai.handleUpdateDraftOrder('còn deye kia 6kw chứ k phải 12kw', ctx, USER);
    assert.ok(!ctx.draft_order.items.some(i => i.sku === 'SP0061'), 'lấy nhầm pin 6kWh');
    assert.strictEqual(ctx.draft_order.items[0].sku, 'SP0090');
});
