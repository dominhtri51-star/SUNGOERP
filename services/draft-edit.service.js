/**
 * =========================================================================
 * SUNGO ERP - SỬA ĐƠN NHÁP THEO TỪNG DÒNG HÀNG
 * =========================================================================
 * LỖI ĐÃ XẢY RA
 *   Đơn nháp của Anh Nam Kiên Giang có Deye Hybrid 12kW. Người dùng gõ
 *   "còn deye kia 6kw chứ k phải 12kw". Hệ thống THÊM Deye 50K thành dòng
 *   thứ ba thay vì SỬA dòng 12kW thành 6kW.
 *
 * BA NGUYÊN NHÂN
 *   1. Không có khái niệm "sửa một dòng". handleUpdateDraftOrder chỉ có hai
 *      lối: thay sạch toàn bộ (khi câu chứa "đổi sản phẩm") hoặc THÊM dòng
 *      mới. Câu sửa lỗi rơi vào lối thêm.
 *   2. Mệnh đề phủ định "chứ không phải 12kw" không được đọc, nên 12kW bị
 *      coi là công suất người dùng MUỐN, lẫn với 6kW.
 *   3. Thương hiệu và công suất chỉ là điểm cộng trừ trong hàm chấm điểm,
 *      không phải điều kiện lọc cứng, nên hàng sai hãng hoặc sai công suất
 *      vẫn lọt nếu các điểm khác đủ cao.
 *
 * Toàn bộ hàm ở đây là hàm thuần, kiểm thử được không cần cơ sở dữ liệu.
 * =========================================================================
 */

function strip(s) {
    return String(s || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd').replace(/Đ/g, 'D')
        .toLowerCase();
}

/** Mã dòng ổn định, để sửa đúng dòng chứ không sửa nhầm dòng khác */
let _lineSeq = 0;
function newLineId() {
    _lineSeq = (_lineSeq + 1) % 100000;
    return 'ln_' + Date.now().toString(36) + '_' + _lineSeq.toString(36);
}

/** Gắn line_id cho các dòng chưa có, không đụng dòng đã có */
function ensureLineIds(items = []) {
    (items || []).forEach(it => { if (it && !it.line_id) it.line_id = newLineId(); });
    return items;
}

/** Đọc mọi thông số công suất trong câu, kèm vị trí để biết cái nào bị phủ định */
function readSpecs(text) {
    const s = strip(text).replace(/,/g, '.');
    const out = [];
    const re = /(\d+(?:\.\d+)?)\s*(kwh|kwp|kw|wp|w|kva|ah|hp|m3|v)\b/g;
    let m;
    while ((m = re.exec(s)) !== null) {
        out.push({ val: parseFloat(m[1]), unit: m[2], index: m.index, raw: m[0].trim() });
    }
    return out;
}

/**
 * Nhận diện câu SỬA một dòng hàng, tách công suất MUỐN và công suất BỊ TỪ CHỐI.
 * Ví dụ: "còn deye kia 6kw chứ k phải 12kw"
 *   -> wanted 6kw, rejected 12kw, brand deye
 */
function parseCorrection(text, knownBrands = []) {
    const raw = String(text || '');
    const s = strip(raw);

    // Dấu hiệu đang SỬA chứ không phải thêm mới
    const NEG = /(?:chu\s*(?:k|ko|khong)\s*(?:phai|phai la)?|khong\s*phai(?:\s*la)?|chang\s*phai|nham|sai|lon)\b/;
    const REF = /\b(?:con|cai|thang|dong|cuc|bo)\s+[a-z0-9]+\s+(?:kia|do|no|nay|ay)\b|\b(?:kia|do|ay)\b/;
    // Danh từ chỉ dòng hàng là BẮT BUỘC, để câu "đổi sản phẩm" (thay toàn bộ
    // đơn nháp - luồng cũ) không bị kéo nhầm sang luồng sửa một dòng.
    const FIX = /\b(?:sua|doi|thay|chinh)\s+(?:lai\s+)?(?:dong|cai|con|thang)\b/;

    const hasNegation = NEG.test(s);
    const isCorrection = hasNegation || (REF.test(s) && readSpecs(s).length > 0) || FIX.test(s);
    if (!isCorrection) return { isCorrection: false };

    const specs = readSpecs(s);
    let wanted = null, rejected = null;

    if (hasNegation) {
        const negPos = s.search(NEG);
        // Thông số đứng SAU mệnh đề phủ định là thông số bị từ chối
        const after = specs.filter(sp => sp.index > negPos);
        const before = specs.filter(sp => sp.index < negPos);
        rejected = after[0] || null;
        wanted = before.length > 0 ? before[before.length - 1] : null;
        // "không phải 12kw mà là 6kw" - cái muốn nằm sau cái bị từ chối
        if (!wanted && after.length > 1) { rejected = after[0]; wanted = after[after.length - 1]; }
    } else if (specs.length > 0) {
        wanted = specs[specs.length - 1];
    }

    // Thương hiệu: chỉ lấy hãng CÓ THẬT trong danh mục
    let brand = null;
    for (const b of knownBrands) {
        const bs = strip(b);
        if (bs.length >= 3 && new RegExp('\\b' + bs + '\\b').test(s)) { brand = b; break; }
    }

    // Loại thiết bị
    let deviceType = null;
    if (/\bbien tan\b|\binverter\b|\bhybrid\b/.test(s)) deviceType = 'INVERTER';
    else if (/\bpin luu tru\b|\bpin\b|\bkwh\b|\bbattery\b/.test(s)) deviceType = 'BATTERY';
    else if (/\btam pin\b|\bpanel\b/.test(s)) deviceType = 'PANEL';

    // Model dạng chữ + số, ví dụ GS04, SG04LP3, YK6000
    const modelM = raw.match(/\b([A-Za-z]{2,}[0-9]{2,}[A-Za-z0-9-]*)\b/);
    const model = modelM ? modelM[1] : null;

    return {
        isCorrection: true,
        hasNegation,
        brand,
        wantedSpec: wanted,
        rejectedSpec: rejected,
        deviceType,
        model
    };
}

/** Sản phẩm có đúng thương hiệu này không (so khớp token, không so chuỗi con) */
function productHasBrand(product, brand) {
    if (!brand) return true;
    const name = strip((product && product.product_name) || '') + ' ' + strip((product && product.sku) || '');
    return new RegExp('\\b' + strip(brand) + '\\b').test(name.replace(/[^a-z0-9]+/g, ' '));
}

/** Sản phẩm có đúng thông số này không */
function productHasSpec(product, spec, tolerance = 0.01) {
    if (!spec) return true;
    const specs = readSpecs((product && product.product_name) || '');
    return specs.some(ps => ps.unit === spec.unit && Math.abs(ps.val - spec.val) <= tolerance);
}

function productDeviceType(product) {
    const n = strip((product && product.product_name) || '');
    if (/\bbien tan\b|\binverter\b/.test(n)) return 'INVERTER';
    if (/\bpin luu tru\b|\bkwh\b|\bcell pin\b/.test(n)) return 'BATTERY';
    if (/\btam pin\b/.test(n)) return 'PANEL';
    return null;
}

/**
 * LỌC CỨNG danh mục. Khác hàm chấm điểm cũ ở chỗ đây là điều kiện BẮT BUỘC:
 * nói Deye thì không bao giờ ra Zeno, nói 6kW thì không bao giờ ra 12kW.
 */
function filterProductsStrict(products = [], criteria = {}) {
    const { brand, spec, deviceType, model } = criteria;
    return (products || []).filter(p => {
        if (brand && !productHasBrand(p, brand)) return false;
        if (spec && !productHasSpec(p, spec)) return false;
        if (deviceType) {
            const dt = productDeviceType(p);
            if (dt && dt !== deviceType) return false;
        }
        if (model) {
            const n = strip((p.product_name || '') + ' ' + (p.sku || '')).replace(/[^a-z0-9]+/g, '');
            if (!n.includes(strip(model).replace(/[^a-z0-9]+/g, ''))) return false;
        }
        return true;
    });
}

/**
 * Tìm dòng cần sửa trong đơn nháp.
 * Ưu tiên: khớp cả hãng và công suất bị từ chối > chỉ hãng > chỉ công suất.
 */
function findTargetLine(items = [], criteria = {}) {
    const { brand, rejectedSpec, deviceType } = criteria;
    const list = (items || []).filter(Boolean);
    if (list.length === 0) return { found: false, reason: 'EMPTY' };

    const asProduct = it => ({
        product_name: it.name || (it.product && it.product.product_name) || '',
        sku: it.sku || (it.product && it.product.sku) || ''
    });

    let cands = list;
    if (brand) cands = cands.filter(it => productHasBrand(asProduct(it), brand));
    if (rejectedSpec) {
        const withSpec = cands.filter(it => productHasSpec(asProduct(it), rejectedSpec));
        if (withSpec.length > 0) cands = withSpec;
    }
    if (cands.length > 1 && deviceType) {
        const withType = cands.filter(it => {
            const dt = productDeviceType(asProduct(it));
            return !dt || dt === deviceType;
        });
        if (withType.length > 0) cands = withType;
    }

    if (cands.length === 0) return { found: false, reason: 'NO_MATCH' };
    if (cands.length > 1) return { found: false, reason: 'AMBIGUOUS', candidates: cands };
    return { found: true, line: cands[0] };
}

/**
 * Thay sản phẩm của ĐÚNG MỘT dòng, giữ nguyên số lượng và các dòng khác.
 * Trả về mảng MỚI, không sửa mảng gốc.
 */
function replaceLineProduct(items = [], lineId, newProduct, unitPrice) {
    let replaced = false;
    const out = (items || []).map(it => {
        if (!it || it.line_id !== lineId) return it;
        replaced = true;
        const qty = it.qty || 1;
        const price = Number(unitPrice) || 0;
        return {
            ...it,
            product: newProduct,
            id: newProduct.id,
            name: newProduct.product_name,
            sku: newProduct.sku || '',
            unit: (newProduct.unit && !/^\d+$/.test(newProduct.unit)) ? newProduct.unit : (it.unit || 'Bộ'),
            qty,
            price,
            total: Math.round(qty * price),
            qty_assumed: it.qty_assumed || false,
            line_id: it.line_id
        };
    });
    return { items: out, replaced };
}

/** Bỏ một dòng, các dòng khác giữ nguyên */
function removeLine(items = [], lineId) {
    const out = (items || []).filter(it => it && it.line_id !== lineId);
    return { items: out, removed: out.length !== (items || []).length };
}

/** Tính lại tổng tiền của đơn nháp từ các dòng */
function recalcDraftTotals(items = []) {
    const list = (items || []).filter(Boolean);
    const totalAmount = list.reduce((s, it) => s + (Number(it.total) || 0), 0);
    const totalQty = list.reduce((s, it) => s + (Number(it.qty) || 0), 0);
    return { total_amount: Math.round(totalAmount), total_qty: totalQty, line_count: list.length };
}

module.exports = {
    strip,
    newLineId,
    ensureLineIds,
    readSpecs,
    parseCorrection,
    productHasBrand,
    productHasSpec,
    productDeviceType,
    filterProductsStrict,
    findTargetLine,
    replaceLineProduct,
    removeLine,
    recalcDraftTotals
};
