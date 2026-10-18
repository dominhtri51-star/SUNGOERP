#!/usr/bin/env node
/**
 * =========================================================================
 * ĐỐI CHIẾU BỘ LỌC SẢN PHẨM VỚI DANH MỤC THẬT - CHỈ ĐỌC
 * =========================================================================
 * Script này KHÔNG ghi, KHÔNG sửa, KHÔNG xoá bất cứ thứ gì. Chỉ đọc danh
 * mục rồi chấm điểm bộ lọc của trợ lý AI.
 *
 * CÁCH CHẠY (trên máy đang chạy được ứng dụng):
 *   node scripts/kiem-tra-danh-muc.js
 *       -> đọc qua API công khai http://localhost:3000/api/portal/products
 *          (không cần mật khẩu, không lấy giá vốn, không lấy dữ liệu khách)
 *
 *   node scripts/kiem-tra-danh-muc.js --url https://app.sungo.vn
 *   node scripts/kiem-tra-danh-muc.js --file duong-dan-ban-sao.json
 *
 * BÁO CÁO:
 *   1. Tổng số sản phẩm, số đọc được công suất, số KHÔNG đọc được.
 *   2. Phân bố theo họ đơn vị (kW / kWp / kWh / kVA ...).
 *   3. Những tên hàng bộ lọc chưa đọc được công suất -> AI sẽ HỎI LẠI chứ
 *      không đoán. Đây là danh sách cần chuẩn hoá tên trong danh mục.
 *   4. Kiểm tra an toàn: với từng sản phẩm, hỏi đúng hãng + đúng công suất
 *      thì bộ lọc có bao giờ trả về hàng KHÁC HÃNG hoặc KHÁC CÔNG SUẤT không.
 * =========================================================================
 */
const ps = require('../services/product-spec.service');

const args = process.argv.slice(2);
const getArg = (name, dflt) => {
    const i = args.indexOf('--' + name);
    return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

async function loadFromApi(base) {
    const all = [];
    for (let page = 1; page <= 50; page++) {
        const url = `${base.replace(/\/$/, '')}/api/portal/products?limit=100&page=${page}`;
        const r = await fetch(url);
        if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
        const j = await r.json();
        const rows = j.products || j.data || j.items || (Array.isArray(j) ? j : []);
        if (rows.length === 0) break;
        all.push(...rows);
        if (rows.length < 100) break;
    }
    return all;
}

function normalizeRow(r) {
    return {
        id: r.id,
        sku: r.sku || r.code || '',
        product_name: r.product_name || r.name || '',
        category: r.category || r.category_name || ''
    };
}

/** Hãng = từ xuất hiện ở nhiều tên hàng, không phải danh sách viết cứng */
function deriveBrands(products) {
    const STOP = new Set(['bien', 'tan', 'pin', 'tam', 'luu', 'tru', 'bo', 'cai', 'day', 'dc', 'ac',
        'hybrid', 'inverter', 'panel', 'cell', 'jack', 'kep', 'ray', 'cap', 'nguon', 'phu', 'kien',
        'mono', 'poly', 'lv', 'hv', 'eu', 'pha', 'hoa', 'luoi', 'doc', 'lap', 'bam', 'tai', 'den', 'do']);
    const count = new Map();
    for (const p of products) {
        const toks = new Set(ps.strip(p.product_name).split(/[^a-z]+/).filter(t => t.length >= 3 && !STOP.has(t)));
        for (const t of toks) count.set(t, (count.get(t) || 0) + 1);
    }
    return [...count.entries()].filter(([, n]) => n >= 2).map(([t]) => t);
}

/**
 * Phần lõi: chấm điểm bộ lọc trên một danh mục. Dùng chung cho script CLI
 * và cho kiểm thử tự động, để cái chạy tay và cái chạy máy không lệch nhau.
 */
function analyzeCatalog(rawProducts) {
    const products = rawProducts.map(normalizeRow).filter(p => p.product_name);
    const brands = deriveBrands(products);
    const noSpec = [];
    const family = new Map();
    for (const p of products) {
        const specs = ps.readSpecs(p.product_name);
        if (specs.length === 0) { noSpec.push(p); continue; }
        for (const s of specs) family.set(s.family, (family.get(s.family) || 0) + 1);
    }
    let checked = 0, ambiguous = 0;
    const leaks = [];
    for (const p of products) {
        const specs = ps.readSpecs(p.product_name);
        if (specs.length === 0) continue;
        const brand = brands.find(b => ps.productHasBrand(p, b));
        if (!brand) continue;
        const spec = specs[0];
        const dt = ps.productDeviceType(p);
        checked++;
        const got = ps.filterProductsStrict(products, { brand, spec, deviceType: dt });
        if (!got.some(g => g.id === p.id)) {
            leaks.push({ kind: 'SELF_EXCLUDED', product: p.product_name, brand, spec: spec.raw });
            continue;
        }
        const bad = got.filter(g => !ps.productHasBrand(g, brand) ||
            !ps.readSpecs(g.product_name).some(s2 => ps.specsMatch(s2, spec, { panelContext: dt === 'PANEL' })));
        if (bad.length > 0) {
            leaks.push({ kind: 'WRONG_PRODUCT', asked: `${brand} ${spec.raw}`, got: bad[0].product_name });
        }
        if (got.length > 1) ambiguous++;
    }
    return { products, brands, noSpec, family, checked, ambiguous, leaks };
}

module.exports = { analyzeCatalog, deriveBrands, normalizeRow };

if (require.main !== module) return;

(async () => {
    let products;
    const file = getArg('file');
    if (file) {
        const raw = require('node:fs').readFileSync(file, 'utf8');
        const j = JSON.parse(raw);
        products = (j.products || j.data || j).map(normalizeRow);
    } else {
        let base = getArg('url');
        if (!base) {
            try {
                const testRes = await fetch('http://localhost:3000/api/portal/products?limit=1', { signal: AbortSignal.timeout(1200) });
                if (testRes.ok) base = 'http://localhost:3000';
            } catch (_) {}
            if (!base) base = 'https://app.sungo.vn';
        }
        console.log(`Đang đọc danh mục từ ${base} (chỉ đọc)...`);
        products = (await loadFromApi(base)).map(normalizeRow);
    }

    const a = analyzeCatalog(products);
    products = a.products;
    const brands = a.brands;
    const noSpec = a.noSpec;
    const family = a.family;

    console.log('\n=== 1. TỔNG QUAN ===');
    console.log(`Tổng sản phẩm        : ${products.length}`);
    console.log(`Từ khoá hãng suy ra  : ${brands.length}`);

    const withSpec = products.length - noSpec.length;
    console.log(`Đọc được công suất   : ${withSpec} (${(withSpec / products.length * 100).toFixed(1)}%)`);
    console.log(`KHÔNG đọc được       : ${noSpec.length}`);

    console.log('\n=== 2. PHÂN BỐ THEO HỌ ĐƠN VỊ ===');
    for (const [f, n] of [...family.entries()].sort((a, b) => b[1] - a[1])) {
        console.log(`  ${String(f).padEnd(10)} ${n}`);
    }

    console.log('\n=== 3. TÊN HÀNG CHƯA ĐỌC ĐƯỢC CÔNG SUẤT (AI sẽ hỏi lại, không đoán) ===');
    if (noSpec.length === 0) console.log('  (không có)');
    for (const p of noSpec.slice(0, 40)) console.log(`  [${p.sku}] ${p.product_name}`);
    if (noSpec.length > 40) console.log(`  ... và ${noSpec.length - 40} sản phẩm nữa`);

    console.log('\n=== 4. KIỂM TRA AN TOÀN: hỏi đúng hãng + đúng công suất ===');
    const examples = a.leaks.slice(0, 10).map(l => l.kind === 'SELF_EXCLUDED'
        ? `  TỰ LOẠI MÌNH: ${l.product} (hãng ${l.brand}, ${l.spec})`
        : `  LỌT HÀNG SAI: hỏi ${l.asked} -> ${l.got}`);
    const checked = a.checked, ambiguous = a.ambiguous, leaks = a.leaks.length;
    console.log(`Số trường hợp đã thử       : ${checked}`);
    console.log(`Lọt hàng sai hãng/công suất: ${leaks}`);
    console.log(`Nhiều model cùng khớp (AI sẽ hỏi chọn model): ${ambiguous}`);
    if (examples.length > 0) { console.log('Ví dụ:'); examples.forEach(e => console.log(e)); }

    console.log('\nKẾT LUẬN: ' + (leaks === 0
        ? 'Bộ lọc KHÔNG để lọt sản phẩm sai hãng hoặc sai công suất trên danh mục này.'
        : `CÓ ${leaks} trường hợp cần xem lại (xem ví dụ ở trên).`));
    console.log('Script này chỉ đọc, không ghi gì vào cơ sở dữ liệu.\n');
})().catch(e => { console.error('Lỗi:', e.message); process.exit(1); });
