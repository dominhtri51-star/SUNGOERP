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
        category: r.category || r.category_name || '',
        brand: r.brand || r.brand_name || r.manufacturer || ''
    };
}

/** Hãng: dùng chung luật với bộ lọc của trợ lý AI, không có luật riêng ở đây */
const deriveBrands = products => ps.deriveBrands(products);

/**
 * Phần lõi: chấm điểm bộ lọc trên một danh mục. Dùng chung cho script CLI
 * và cho kiểm thử tự động, để cái chạy tay và cái chạy máy không lệch nhau.
 */
function analyzeCatalog(rawProducts) {
    const products = rawProducts.map(normalizeRow).filter(p => p.product_name);
    const brandInfo = ps.deriveBrands(products);
    const brands = brandInfo.brands;

    // --- công suất: mỗi sản phẩm đếm MỘT lần cho mỗi họ đơn vị, không đếm
    //     trùng khi tên vừa ghi 6kW vừa ghi 6000W.
    const family = new Map();
    const noSpec = [];          // không đọc được công suất
    const noSpecNeeded = [];    // ... và lẽ ra PHẢI có
    const groups = new Map();
    for (const p of products) {
        const g = ps.productGroup(p);
        groups.set(g, (groups.get(g) || 0) + 1);

        const fams = new Set(ps.readSpecs(p.product_name).map(s2 => s2.family).filter(Boolean));
        // Điện áp một mình không tính là "có công suất" (24V không phải công suất)
        const power = new Set([...fams].filter(f => f !== 'VOLT' && f !== 'CHARGE'));
        for (const f of fams) family.set(f, (family.get(f) || 0) + 1);

        if (power.size === 0) {
            noSpec.push(p);
            if (ps.needsCapacity(p)) noSpecNeeded.push(p);
        }
    }

    // --- tỷ lệ tìm đúng
    let hitSku = 0, hitModel = 0, hitBrand = 0, modelable = 0;
    for (const p of products) {
        if (p.sku) {
            const bySku = products.filter(q => ps.strip(q.sku || '') === ps.strip(p.sku));
            if (bySku.length === 1 && bySku[0].id === p.id) hitSku++;
        }
        const model = ps.detectModel(p.product_name);
        if (model) {
            modelable++;
            const byModel = ps.filterProductsStrict(products, { model });
            if (byModel.length === 1 && byModel[0].id === p.id) hitModel++;
        }
        const b = brands.find(x => ps.productHasBrand(p, x));
        if (b) hitBrand++;
    }

    // --- an toàn + mơ hồ, có thêm lọc pha / kiểu inverter / model
    let checked = 0, ambiguousBefore = 0, ambiguousAfter = 0;
    const leaks = [];
    const stillAmbiguous = [];
    for (const p of products) {
        const specs = ps.readSpecs(p.product_name).filter(s2 => s2.family !== 'VOLT');
        if (specs.length === 0) continue;
        const brand = brands.find(b => ps.productHasBrand(p, b));
        if (!brand) continue;
        const spec = specs[0];
        const dt = ps.productDeviceType(p);
        checked++;

        const base = { brand, spec, deviceType: dt };
        const got = ps.filterProductsStrict(products, base);
        if (!got.some(g => g.id === p.id)) {
            leaks.push({ kind: 'SELF_EXCLUDED', product: p.product_name, brand, spec: spec.raw });
            continue;
        }
        const bad = got.filter(g => !ps.productHasBrand(g, brand) ||
            !ps.readSpecs(g.product_name).some(s2 => ps.specsMatch(s2, spec, { panelContext: dt === 'PANEL' })));
        if (bad.length > 0) leaks.push({ kind: 'WRONG_PRODUCT', asked: `${brand} ${spec.raw}`, got: bad[0].product_name });
        if (got.length > 1) ambiguousBefore++;

        // lọc thêm bằng số pha và kiểu inverter như người dùng thường nói
        const refined = ps.filterProductsStrict(products, {
            ...base,
            phase: ps.readPhase(p.product_name),
            inverterKind: ps.readInverterKind(p.product_name)
        });
        if (refined.length > 1) {
            ambiguousAfter++;
            if (stillAmbiguous.length < 15) {
                stillAmbiguous.push(`${brand} ${spec.raw} -> ${refined.length} model: ` +
                    refined.slice(0, 3).map(r => r.product_name).join(' | '));
            }
        }
    }

    return {
        products, brands, brandInfo, groups, noSpec, noSpecNeeded, family,
        checked, ambiguous: ambiguousBefore, ambiguousBefore, ambiguousAfter,
        stillAmbiguous, leaks,
        hitSku, hitModel, modelable, hitBrand
    };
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
    const pct = (n, d) => d > 0 ? (n / d * 100).toFixed(1) + '%' : '-';

    // Bản sao danh mục ĐÃ LOẠI thông tin nhạy cảm (không giá, không khách,
    // không tồn kho) - để kiểm thử ngoại tuyến.
    const dump = getArg('dump');
    if (dump) {
        require('node:fs').writeFileSync(dump, JSON.stringify(
            products.map(p => ({ id: p.id, sku: p.sku, product_name: p.product_name, category: p.category, brand: p.brand })),
            null, 1));
        console.log(`Đã lưu bản sao danh mục (chỉ tên, mã, nhóm - KHÔNG có giá) vào ${dump}`);
    }

    console.log('\n=== 1. TỔNG QUAN ===');
    console.log(`Tổng sản phẩm   : ${products.length}`);
    console.log(`Thương hiệu     : ${a.brands.length} (nguồn: ${a.brandInfo.source === 'brand_field' ? 'trường brand của dữ liệu gốc' : 'suy ra từ tên hàng'})`);
    console.log(`  ${a.brands.slice(0, 30).join(', ')}${a.brands.length > 30 ? ', ...' : ''}`);
    if (a.brandInfo.rejectedCommon && a.brandInfo.rejectedCommon.length > 0) {
        console.log(`Từ phổ biến đã LOẠI khỏi danh sách hãng: ${a.brandInfo.rejectedCommon.slice(0, 20).join(', ')}`);
    }

    console.log('\n=== 2. NHÓM HÀNG ===');
    for (const [g, n] of [...a.groups.entries()].sort((x, y) => y[1] - x[1])) {
        console.log(`  ${String(g).padEnd(12)} ${String(n).padStart(4)}${ps.needsCapacity({ product_name: '', category: g }) ? '' : ''}`);
    }

    console.log('\n=== 3. CÔNG SUẤT ===');
    const withSpec = products.length - a.noSpec.length;
    console.log(`Đọc được công suất                 : ${withSpec} (${pct(withSpec, products.length)})`);
    console.log(`Không có công suất trong tên       : ${a.noSpec.length}`);
    console.log(`  - thuộc nhóm KHÔNG cần công suất : ${a.noSpec.length - a.noSpecNeeded.length} (phụ kiện, dây, aptomat, jack, khung...)`);
    console.log(`  - thuộc nhóm LẼ RA PHẢI CÓ       : ${a.noSpecNeeded.length}  <-- cần chuẩn hoá tên`);
    if (a.noSpecNeeded.length > 0) {
        console.log('  Danh sách cần sửa tên:');
        for (const p of a.noSpecNeeded.slice(0, 40)) console.log(`    [${p.sku}] ${p.product_name}`);
        if (a.noSpecNeeded.length > 40) console.log(`    ... và ${a.noSpecNeeded.length - 40} sản phẩm nữa`);
    }

    console.log('\n=== 4. PHÂN BỐ ĐƠN VỊ (mỗi sản phẩm đếm một lần cho mỗi họ) ===');
    const FAM_VN = { POWER: 'kW / W   công suất', PEAK: 'kWp / Wp công suất đỉnh tấm pin', ENERGY: 'kWh      dung lượng pin', APPARENT: 'kVA      công suất biểu kiến', VOLT: 'V        điện áp (KHÔNG phải công suất)', CHARGE: 'Ah       dung lượng ắc quy', HP: 'HP       mã lực', FLOW: 'm3       lưu lượng' };
    for (const [f, n] of [...a.family.entries()].sort((x, y) => y[1] - x[1])) {
        console.log(`  ${(FAM_VN[f] || f).padEnd(34)} ${n}`);
    }

    console.log('\n=== 5. TỶ LỆ TÌM ĐÚNG ===');
    console.log(`Tìm bằng SKU ra đúng một sản phẩm   : ${a.hitSku}/${products.length} (${pct(a.hitSku, products.length)})`);
    console.log(`Tìm bằng model ra đúng một sản phẩm : ${a.hitModel}/${a.modelable} (${pct(a.hitModel, a.modelable)})`);
    console.log(`Xác định được hãng                  : ${a.hitBrand}/${products.length} (${pct(a.hitBrand, products.length)})`);

    console.log('\n=== 6. AN TOÀN: hỏi đúng hãng + đúng công suất ===');
    console.log(`Số trường hợp đã thử        : ${a.checked}`);
    console.log(`Lọt hàng sai hãng/công suất : ${a.leaks.length}`);
    for (const l of a.leaks.slice(0, 10)) {
        console.log(l.kind === 'SELF_EXCLUDED'
            ? `  TỰ LOẠI MÌNH: ${l.product} (hãng ${l.brand}, ${l.spec})`
            : `  LỌT HÀNG SAI: hỏi ${l.asked} -> ${l.got}`);
    }

    console.log('\n=== 7. NHIỀU MODEL CÙNG KHỚP ===');
    console.log(`Chỉ lọc hãng + công suất              : ${a.ambiguousBefore}`);
    console.log(`Lọc thêm số pha + kiểu inverter       : ${a.ambiguousAfter}  (giảm ${a.ambiguousBefore - a.ambiguousAfter})`);
    console.log('Còn lại là những ca AI PHẢI hỏi chọn model, không được tự chọn:');
    for (const t of a.stillAmbiguous) console.log(`  ${t}`);

    console.log('\nKẾT LUẬN: ' + (a.leaks.length === 0
        ? 'Bộ lọc KHÔNG để lọt sản phẩm sai hãng hoặc sai công suất trên danh mục này.'
        : `CÓ ${a.leaks.length} trường hợp cần xem lại.`));
    console.log('Script này chỉ đọc, không ghi gì vào cơ sở dữ liệu.\n');
})().catch(e => { console.error('Lỗi:', e.message); process.exit(1); });
