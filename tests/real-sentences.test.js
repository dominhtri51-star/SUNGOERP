/**
 * =========================================================================
 * KIỂM THỬ BẢY CÂU NÓI THẬT CỦA NHÂN VIÊN
 * =========================================================================
 * Mỗi ca cho ra đúng một trong bốn kết quả, không có kết quả thứ năm:
 *   ĐÚNG          - chọn đúng sản phẩm
 *   HỎI LẠI       - chưa đủ thông tin, AI hỏi, không tự chọn
 *   KHÔNG TÌM THẤY- báo rõ, không thay bằng hàng khác
 *   SAI           - chọn nhầm hãng hoặc nhầm công suất  (phải bằng 0)
 *
 * Dùng cơ sở dữ liệu GIẢ. KHÔNG chạm CSDL sản xuất.
 * Chạy: node --test tests/real-sentences.test.js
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
            const f = String(sql).replace(/\s+/g, ' ').trim();
            calls.push({ sql: f, params });
            if (/FROM products/i.test(f) && /COUNT\(\*\)/i.test(f)) return { rows: [{ n: CATALOG.length, t: '2026-10-18' }] };
            if (/FROM products/i.test(f)) return { rows: CATALOG };
            if (/FROM customers/i.test(f)) return { rows: [{ id: 501, customer_name: 'Anh Nam Kiên Giang', tier: 2 }] };
            if (/FROM employees/i.test(f)) return { rows: [{ id: 55 }] };
            if (/INSERT INTO orders/i.test(f)) return { rows: [{ id: 9001 }] };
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
const writes = calls => calls.filter(c => /^INSERT INTO (orders|order_items)/i.test(c.sql));

/** Chạy một câu trên đơn nháp rỗng (luồng THÊM) */
async function onEmptyDraft(sentence) {
    const { ai, calls } = loadAi();
    const ctx = {
        draft_order: {
            type: 'SALE', status: 'AWAITING_CONFIRMATION',
            partner_name: 'Anh Nam Kiên Giang', customer_id: 501,
            items: [], product: null, qty: 0, unitPrice: 0, totalAmount: 0
        }
    };
    const r = await ai.handleUpdateDraftOrder(sentence, ctx, USER);
    return { r, items: ctx.draft_order.items, calls, ctx };
}

const ASK = /^(ITEM_UPDATE_AMBIGUOUS|ORDER_NEED|NEED_EXPLICIT_CONFIRM|ORDER_DISAMBIG|ITEM_UPDATE_NEED_TARGET)/;
const NOTFOUND = /(NOT_FOUND|OUT_OF_STOCK)/;

// =========================================================================
test('C-1. "Một con Deye Hybrid 6kW" -> đúng biến tần Deye 6kW', async () => {
    const { r, items, calls } = await onEmptyDraft('Một con Deye Hybrid 6kW');
    if (ASK.test(r.action_type)) {
        // được phép hỏi vì có hai model Deye 6kW (1 pha và 3 pha)
        assert.match(r.text, /model|chọn|dòng nào/i, r.text);
    } else {
        assert.strictEqual(items.length, 1, r.text);
        assert.ok(['SP0090', 'SP0071'].includes(items[0].sku), 'chọn sai: ' + items[0].sku);
        assert.strictEqual(items[0].qty, 1, 'số lượng viết bằng chữ không đọc được');
    }
    // dù đúng hay hỏi lại, tuyệt đối không được ra Zeno / 12kW / 50K / pin 6kWh
    for (const bad of ['SP0156', 'SP0047', 'SP0338', 'SP0061']) {
        assert.ok(!items.some(i => i.sku === bad), 'lôi nhầm ' + bad);
    }
    assert.strictEqual(writes(calls).length, 0);
});

test('C-2. "Hai tấm pin 615Wp" -> đúng tấm pin, số lượng 2', async () => {
    const { r, items, calls } = await onEmptyDraft('Hai tấm pin 615Wp');
    assert.ok(!ASK.test(r.action_type) && !NOTFOUND.test(r.action_type), r.text);
    assert.strictEqual(items.length, 1, r.text);
    assert.strictEqual(items[0].sku, 'SP0615');
    assert.strictEqual(items[0].qty, 2, 'số lượng viết bằng chữ không đọc được');
    assert.strictEqual(writes(calls).length, 0);
});

test('C-3. "Một bộ Lumentree Ultra" -> đúng Lumentree ULTRA', async () => {
    const { r, items } = await onEmptyDraft('Một bộ Lumentree Ultra');
    if (!ASK.test(r.action_type)) {
        assert.strictEqual(items.length, 1, r.text);
        assert.strictEqual(items[0].sku, 'SP0068', 'chọn sai: ' + items[0].sku);
        assert.strictEqual(items[0].qty, 1);
    }
    assert.ok(!items.some(i => /Deye|Zeno/i.test(i.name)), 'lôi nhầm hãng khác');
});

test('C-4. "Ba jack MC4" -> đúng phụ kiện, không đòi công suất', async () => {
    const { r, items } = await onEmptyDraft('Ba jack MC4');
    assert.ok(!NOTFOUND.test(r.action_type), r.text);
    if (!ASK.test(r.action_type)) {
        assert.strictEqual(items.length, 1, r.text);
        assert.strictEqual(items[0].sku, 'SP0070');
        assert.strictEqual(items[0].qty, 3);
    }
});

test('C-5. "Sửa Deye 12kW thành Deye 6kW" -> sửa đúng dòng, không tăng dòng', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const r = await ai.handleUpdateDraftOrder('Sửa con Deye 12kW thành Deye 6kW', ctx, USER);
    const skus = ctx.draft_order.items.map(i => i.sku);
    assert.strictEqual(skus.length, 3, 'số dòng thay đổi: ' + JSON.stringify(skus));
    if (ASK.test(r.action_type)) {
        // có hai model Deye 6kW -> PHẢI hỏi và giữ nguyên đơn nháp
        assert.match(r.text, /model|chọn/i, r.text);
        assert.deepStrictEqual(skus, ['SP0047', 'SP0156', 'SP0338'], 'đã sửa dù chưa chọn model');
    } else {
        assert.ok(!skus.includes('SP0047'), 'Deye 12kW vẫn còn');
        assert.ok(['SP0090', 'SP0071'].includes(skus[0]), 'sửa thành sai hàng: ' + skus[0]);
        assert.ok(skus.includes('SP0156') && skus.includes('SP0338'), 'đụng vào dòng khác');
    }
    assert.strictEqual(writes(calls).length, 0);
});

test('C-6. "Xóa dòng thứ hai" -> xoá đúng dòng 2, hai dòng kia nguyên vẹn', async () => {
    const { ai, calls } = loadAi();
    const ctx = { draft_order: makeDraft() };
    const r = await ai.handleUpdateDraftOrder('Xóa dòng thứ hai', ctx, USER);
    assert.strictEqual(r.action_type, 'ITEM_REMOVED', r.text);
    assert.deepStrictEqual(ctx.draft_order.items.map(i => i.sku), ['SP0047', 'SP0338']);
    assert.strictEqual(ctx.draft_order.totalAmount, 30000000 + 82000000);
    assert.strictEqual(writes(calls).length, 0);
});

test('C-7. Thêm hai sản phẩm trong cùng một câu -> đúng hai dòng', async () => {
    const { r, items, calls } = await onEmptyDraft('thêm 2 tấm pin 615Wp và 3 jack MC4');
    assert.ok(!NOTFOUND.test(r.action_type), r.text);
    if (!ASK.test(r.action_type)) {
        assert.strictEqual(items.length, 2, 'không ra hai dòng: ' + JSON.stringify(items.map(i => i.sku)));
        const bySku = Object.fromEntries(items.map(i => [i.sku, i.qty]));
        assert.strictEqual(bySku['SP0615'], 2);
        assert.strictEqual(bySku['SP0070'], 3);
    }
    assert.strictEqual(writes(calls).length, 0);
});

// =========================================================================
test('C-8. Tổng kết: không ca nào chọn sai hãng hoặc sai công suất', async () => {
    const sentences = [
        'Một con Deye Hybrid 6kW', 'Hai tấm pin 615Wp', 'Một bộ Lumentree Ultra',
        'Ba jack MC4', 'thêm 2 tấm pin 615Wp và 3 jack MC4'
    ];
    const tally = { dung: 0, hoi: 0, khongTim: 0, sai: 0 };
    for (const sen of sentences) {
        const { r, items } = await onEmptyDraft(sen);
        if (ASK.test(r.action_type)) { tally.hoi++; continue; }
        if (NOTFOUND.test(r.action_type)) { tally.khongTim++; continue; }
        const ps = require('../services/product-spec.service');
        const want = ps.extractCriteria(sen, ['deye', 'zeno', 'lumentree', 'apess', 'canadian', 'jinko']);
        const wrong = items.some(it => {
            // Sai hãng: câu nêu đúng một hãng mà món hàng lại của hãng khác
            if (want.brands.length === 1 && !ps.productHasBrand(it.product, want.brands[0])) return true;
            // Sai công suất: món hàng CÓ công suất nhưng không khớp công suất nào
            // người dùng nêu. Phụ kiện không có công suất thì bỏ qua.
            const own = ps.readSpecs(it.product.product_name);
            if (want.specs.length > 0 && own.length > 0) {
                const ok = own.some(o => want.specs.some(w => ps.specsMatch(o, w,
                    { panelContext: ps.productDeviceType(it.product) === 'PANEL' })));
                if (!ok) return true;
            }
            return false;
        });
        if (wrong) tally.sai++; else tally.dung++;
    }
    console.log(`      đúng=${tally.dung} hỏi lại=${tally.hoi} không tìm thấy=${tally.khongTim} SAI=${tally.sai}`);
    assert.strictEqual(tally.sai, 0, 'có ca chọn sai hãng hoặc sai công suất');
});

// =========================================================================
// C-9. Danh mục có hai model cùng hãng cùng công suất -> PHẢI hỏi chọn model
// =========================================================================
test('C-9. Hai model Deye 6kW (1 pha và 3 pha) thì hỏi, nói rõ số pha thì chọn đúng', async () => {
    const DEYE_3P = {
        id: 71, sku: 'SP0071', product_name: 'Biến tần Deye Hybrid 6kW 3 pha SUN-6K-SG04LP3',
        unit: 'Bộ', retail_price: 26000000, price_2: 24500000, import_price: 20000000, stock_qty: 3
    };
    const ps = require('../services/product-spec.service');
    const plus = [...CATALOG, DEYE_3P];

    const both = ps.filterProductsStrict(plus, { brand: 'deye', spec: ps.readSpecs('6kW')[0] });
    assert.strictEqual(both.length, 2, 'phải còn hai ứng viên để AI hỏi');

    const p3 = ps.filterProductsStrict(plus, { brand: 'deye', spec: ps.readSpecs('6kW')[0], phase: 3 });
    assert.deepStrictEqual(p3.map(p => p.sku), ['SP0071'], 'nói 3 pha phải ra đúng bản 3 pha');

    const p1 = ps.filterProductsStrict(plus, { brand: 'deye', spec: ps.readSpecs('6kW')[0], phase: 1 });
    assert.deepStrictEqual(p1.map(p => p.sku), ['SP0090'], 'nói 1 pha phải loại bản 3 pha');
});
