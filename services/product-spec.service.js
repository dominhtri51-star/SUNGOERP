/**
 * =========================================================================
 * SUNGO ERP - CHUẨN HOÁ THÔNG SỐ & LỌC CỨNG SẢN PHẨM
 * =========================================================================
 * MỘT nguồn luật duy nhất cho CẢ hai luồng của trợ lý AI:
 *   - THÊM dòng hàng  (ADD_ITEM  - findMatchingProduct)
 *   - SỬA dòng hàng   (UPDATE_ITEM - draft-edit.service)
 *
 * Trước đây mỗi luồng có luật riêng: luồng thêm chấm điểm mềm (sai hãng vẫn
 * lọt nếu tên giống), luồng sửa lọc cứng. Nay cả hai dùng chung tệp này.
 *
 * VẤN ĐỀ TÊN CÔNG SUẤT TRONG DANH MỤC THẬT
 *   Cùng một thứ được viết nhiều kiểu: "6kW", "6KW", "6 kW", "6K", "6 ký".
 *   Và các đơn vị KHÁC NHAU dễ bị coi là giống nhau:
 *     kW   công suất biến tần
 *     kWp  công suất đỉnh tấm pin
 *     kWh  dung lượng pin lưu trữ   <- TUYỆT ĐỐI không lẫn với kW
 *     kVA  công suất biểu kiến
 *   Luật ở đây: chỉ so sánh trong cùng HỌ đơn vị.
 *
 * Toàn bộ là hàm thuần, kiểm thử được không cần cơ sở dữ liệu.
 * =========================================================================
 */

function strip(s) {
    return String(s || '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/đ/g, 'd').replace(/Đ/g, 'D')
        .toLowerCase();
}

/** Họ đơn vị. Chỉ so sánh được trong cùng một họ. */
const UNIT_FAMILY = {
    kw: 'POWER', w: 'POWER',
    kwp: 'PEAK', wp: 'PEAK',
    kwh: 'ENERGY', wh: 'ENERGY',
    kva: 'APPARENT',
    ah: 'CHARGE',
    v: 'VOLT',
    hp: 'HP',
    m3: 'FLOW'
};

/** Hệ số quy về đơn vị gốc của họ (W, Wp, Wh...) */
const UNIT_SCALE = {
    kw: 1000, w: 1,
    kwp: 1000, wp: 1,
    kwh: 1000, wh: 1,
    kva: 1000,
    ah: 1, v: 1, hp: 1, m3: 1
};

/** Loại thiết bị suy ra từ đơn vị, dùng để tránh lẫn biến tần với pin lưu trữ */
const FAMILY_DEVICE = { POWER: 'INVERTER', APPARENT: 'INVERTER', PEAK: 'PANEL', ENERGY: 'BATTERY' };

function unitFamily(u) { return UNIT_FAMILY[u] || null; }

/** Quy thông số về trị số gốc để so sánh: 6kW -> 6000, 600W -> 600 */
function baseValue(spec) {
    if (!spec) return null;
    const sc = UNIT_SCALE[spec.unit];
    return sc ? spec.val * sc : null;
}

/**
 * Đọc mọi thông số trong một chuỗi, chấp nhận cách viết lộn xộn của danh mục thật.
 * Trả về [{ val, unit, family, base, index, raw, inferred }]
 */
function readSpecs(text) {
    const s = strip(text);
    const out = [];
    const seen = new Set();

    const push = (val, unit, index, raw, inferred) => {
        if (!isFinite(val) || val <= 0) return;
        const key = index + ':' + unit;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({
            val, unit,
            family: unitFamily(unit),
            base: baseValue({ val, unit }),
            index, raw: String(raw).trim(),
            inferred: !!inferred
        });
    };

    // 1. Đơn vị viết rõ. Đơn vị DÀI xếp trước để "kwh" không bị đọc thành "kw".
    //    Chấp nhận dấu phẩy thập phân (5,5kW) và khoảng trắng (6 kW).
    const re = /(\d+(?:[.,]\d+)?)\s*(kwh|kwp|kva|kw|wh|wp|ah|hp|m3|w|v)\b/g;
    let m;
    while ((m = re.exec(s)) !== null) {
        push(parseFloat(m[1].replace(',', '.')), m[2], m.index, m[0]);
    }

    // 2. Hậu tố "K" trần và tiếng lóng "ký": 50K, 6K, 6 ký  ->  kW
    //    Bỏ qua khi đang nói về TIỀN (10k, 500k đồng, giá 20k).
    const reK = /(\d+(?:[.,]\d+)?)\s*(k|ky)\b/g;
    while ((m = reK.exec(s)) !== null) {
        const before = s.slice(Math.max(0, m.index - 14), m.index);
        const after = s.slice(m.index + m[0].length, m.index + m[0].length + 10);
        if (/\b(gia|tien|dong|vnd|vnđ|con|bot|giam|tang)\s*$/.test(before)) continue;
        if (/^\s*(dong|vnd|d\b|tien)/.test(after)) continue;
        // "6kw" đã được bắt ở bước 1, không bắt lại thành "6k"
        if (/^\s*w/.test(after)) continue;
        push(parseFloat(m[1].replace(',', '.')), 'kw', m.index, m[0], true);
    }

    return out.sort((a, b) => a.index - b.index);
}

/**
 * Hai thông số có coi là MỘT không.
 * Khác họ đơn vị thì KHÔNG, kể cả trị số bằng nhau:
 *   6kW (biến tần) != 6kWh (pin lưu trữ)
 * Ngoại lệ duy nhất: tấm pin hay ghi 615W thay vì 615Wp.
 */
function specsMatch(a, b, opts = {}) {
    if (!a || !b) return false;
    const fa = a.family || unitFamily(a.unit);
    const fb = b.family || unitFamily(b.unit);
    if (!fa || !fb) return false;
    if (fa !== fb) {
        const pair = [fa, fb].sort().join('-');
        if (!(opts.panelContext && pair === 'PEAK-POWER')) return false;
    }
    const av = baseValue(a), bv = baseValue(b);
    if (av === null || bv === null) return false;
    const tol = Math.max(0.5, Math.max(av, bv) * 0.005); // 0.5%
    return Math.abs(av - bv) <= tol;
}

/** Sản phẩm có đúng thông số này không */
function productHasSpec(product, spec, opts = {}) {
    if (!spec) return true;
    const name = (product && (product.product_name || product.name)) || '';
    const panelContext = opts.panelContext || productDeviceType(product) === 'PANEL';
    return readSpecs(name).some(ps => specsMatch(ps, spec, { panelContext }));
}

/** So khớp thương hiệu theo TỪ, không theo chuỗi con (tránh "zeno" khớp "zenobia") */
function productHasBrand(product, brand) {
    if (!brand) return true;
    const hay = (strip((product && (product.product_name || product.name)) || '') + ' ' +
                 strip((product && product.sku) || '')).replace(/[^a-z0-9]+/g, ' ');
    return new RegExp('(^| )' + strip(brand).replace(/[^a-z0-9]+/g, ' ') + '( |$)').test(hay);
}

/** Loại thiết bị của một sản phẩm, đọc từ tên và nhóm hàng */
function productDeviceType(product) {
    const n = strip((product && (product.product_name || product.name)) || '') + ' ' +
              strip((product && product.category) || '');
    if (/\bcell pin\b|32140|\bjack\b|\bmc4\b|\bkep\b|\bray\b|\bphu kien\b|\blinh kien\b/.test(n)) return 'COMPONENT';
    if (/\btam pin\b|\bpanel\b|\bwp\b|\bkwp\b/.test(n)) return 'PANEL';
    if (/\bbien tan\b|\binverter\b/.test(n)) return 'INVERTER';
    if (/\bpin luu tru\b|\bkwh\b|\bbattery\b|\blifepo4\b|\blithium\b/.test(n)) return 'BATTERY';
    return null;
}

/** Loại thiết bị người dùng đang nói tới, đọc từ câu */
function textDeviceType(text) {
    const s = strip(text);
    if (/\bcell pin\b|32140|\bjack mc4\b|\bmc4\b|\bkep\b|\bphu kien\b|\blinh kien\b/.test(s)) return 'COMPONENT';
    if (/\btam pin\b|\bpanel\b|\bwp\b|\bkwp\b/.test(s)) return 'PANEL';
    if (/\bbien tan\b|\binverter\b|\bhybrid\b|\bhoa luoi\b|\bdoc lap\b/.test(s)) return 'INVERTER';
    if (/\bpin luu tru\b|\bpin\b|\bkwh\b|\blithium\b|\blifepo4\b/.test(s)) return 'BATTERY';
    return null;
}

/** Thương hiệu người dùng nhắc tới, chỉ nhận hãng CÓ THẬT trong danh mục */
function detectBrands(text, knownBrands = []) {
    const s = strip(text).replace(/[^a-z0-9]+/g, ' ');
    const found = [];
    for (const b of knownBrands) {
        const bs = strip(b).replace(/[^a-z0-9]+/g, ' ').trim();
        if (bs.length < 3) continue;
        if (new RegExp('(^| )' + bs + '( |$)').test(s)) found.push(b);
    }
    return found;
}

/** Mã model dạng chữ + số, ví dụ SG04LP3, GS04, YK6000 */
function detectModel(rawText) {
    const m = String(rawText || '').match(/\b([A-Za-z]{2,}[0-9]{2,}[A-Za-z0-9-]*)\b/);
    return m ? m[1] : null;
}

/**
 * LỌC CỨNG. Đây là điều kiện BẮT BUỘC, không phải điểm cộng trừ:
 * nói Deye thì không bao giờ ra Zeno, nói 6kW thì không bao giờ ra 12kW,
 * nói 6kW thì không bao giờ ra pin 6kWh.
 */
function filterProductsStrict(products = [], criteria = {}) {
    const { brand, brands, spec, specs, deviceType, model } = criteria;
    const brandList = (brands && brands.length ? brands : (brand ? [brand] : []));
    const specList = (specs && specs.length ? specs : (spec ? [spec] : []));
    const panelContext = deviceType === 'PANEL';

    return (products || []).filter(p => {
        if (brandList.length > 0 && !brandList.some(b => productHasBrand(p, b))) return false;

        if (deviceType) {
            const dt = productDeviceType(p);
            if (dt && dt !== deviceType) return false;
            // Người dùng không hỏi linh kiện thì không trả về linh kiện
            if (!dt && deviceType === 'COMPONENT') return false;
        } else if (productDeviceType(p) === 'COMPONENT') {
            return false;
        }

        for (const sp of specList) {
            if (!productHasSpec(p, sp, { panelContext })) return false;
        }

        if (model) {
            const n = strip((p.product_name || p.name || '') + ' ' + (p.sku || '')).replace(/[^a-z0-9]+/g, '');
            if (!n.includes(strip(model).replace(/[^a-z0-9]+/g, ''))) return false;
        }
        return true;
    });
}


/** Từ chỉ thiết bị, dùng để biết một con số trần có đang nói về công suất không */
const DEVICE_WORDS = ['bien tan', 'inverter', 'hybrid', 'pin', 'tam pin', 'panel', 'ac quy', 'may bom'];
/** Đơn vị đếm hoặc đơn vị thời gian đứng sau số thì đó không phải công suất */
const NOT_SPEC_AFTER = /^(pha|nam|thang|ngay|tuan|gio|bo|tam|cai|chiec|cuc|con|pcs|cell|md|%|lan|doi|bich|cuon|met|m\b)/;
/** Từ đứng trước cho biết con số là SỐ LƯỢNG */
const QTY_BEFORE = /(them|lay|mua|ban|dat|so luong|sl|x|khoang|chi)\s*$/;

/**
 * Tìm những con số TRẦN trông như công suất mà không có đơn vị.
 * Có cái này thì không được tự chọn sản phẩm (yêu cầu mục 3).
 */
function findUnverifiedCapacities(text, specs = [], knownBrands = []) {
    const s = strip(text);
    const brandSet = (knownBrands || []).map(b => strip(b));
    const out = [];
    const re = /(?:^|[^0-9a-z.,])(\d+(?:[.,]\d+)?)(?=([^0-9]|$))/g;
    let m;
    while ((m = re.exec(s)) !== null) {
        const val = parseFloat(m[1].replace(',', '.'));
        const idx = m.index + m[0].indexOf(m[1]);
        if (specs.some(sp => Math.abs(sp.index - idx) < 2)) continue;

        const after = s.slice(idx + m[1].length).replace(/^\s+/, '');
        if (NOT_SPEC_AFTER.test(after)) continue;

        const before = s.slice(Math.max(0, idx - 20), idx);
        if (QTY_BEFORE.test(before)) continue;

        const near = (before + ' ' + after.slice(0, 20));
        const looksLikeDevice = DEVICE_WORDS.some(w => near.includes(w)) ||
                                brandSet.some(b => b.length >= 3 && near.includes(b));
        if (!looksLikeDevice) continue;

        out.push({ val, index: idx });
    }
    return out;
}

/**
 * Rút tiêu chí tìm kiếm từ một câu của người dùng.
 * specs chỉ giữ những thông số HỢP LỆ (có đơn vị xác minh được).
 * unverifiedNumbers là các con số không rõ đơn vị -> KHÔNG được tự suy diễn.
 */
function extractCriteria(text, knownBrands = [], opts = {}) {
    const brands = detectBrands(text, knownBrands);
    let deviceType = textDeviceType(text);
    const specs = readSpecs(text).filter(sp => !(opts.excludeIndexes || []).includes(sp.index));

    // Đơn vị tự nó đã nói lên loại thiết bị khi câu không nói rõ
    if (!deviceType && specs.length > 0) {
        const fam = FAMILY_DEVICE[specs[0].family];
        if (fam) deviceType = fam;
    }

    // Con số TRẦN trông như công suất nhưng không có đơn vị để xác minh.
    // Số lượng ("thêm 2 tấm"), số pha ("3 pha"), năm bảo hành ("10 năm")
    // KHÔNG tính là công suất.
    const unverified = findUnverifiedCapacities(text, specs, knownBrands);

    return {
        brands,
        brand: brands[0] || null,
        specs,
        spec: specs[0] || null,
        deviceType,
        model: detectModel(text),
        unverifiedNumbers: unverified
    };
}

module.exports = {
    strip,
    UNIT_FAMILY,
    UNIT_SCALE,
    unitFamily,
    baseValue,
    readSpecs,
    specsMatch,
    productHasSpec,
    productHasBrand,
    productDeviceType,
    textDeviceType,
    detectBrands,
    detectModel,
    findUnverifiedCapacities,
    filterProductsStrict,
    extractCriteria
};
