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

const spec = require('./product-spec.service');

// MỘT bộ luật dùng chung với luồng THÊM hàng (findMatchingProduct).
// Không nhân bản luật ở đây nữa, để hai luồng không bao giờ lệch nhau.
const strip = spec.strip;
const readSpecs = spec.readSpecs;
const productHasBrand = spec.productHasBrand;
const productHasSpec = spec.productHasSpec;
const productDeviceType = spec.productDeviceType;
const filterProductsStrict = spec.filterProductsStrict;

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
    } else {
        // "sửa con Deye 12kW THÀNH Deye 6kW": vế trước "thành" là dòng cần tìm,
        // vế sau là thứ người dùng muốn.
        const toPos = s.search(/\b(?:thanh|sang|qua|ra)\b/);
        if (toPos > -1 && specs.length > 0) {
            const before = specs.filter(sp => sp.index < toPos);
            const after = specs.filter(sp => sp.index > toPos);
            if (after.length > 0) {
                wanted = after[after.length - 1];
                rejected = before.length > 0 ? before[before.length - 1] : null;
            } else if (before.length > 0) {
                wanted = before[before.length - 1];
            }
        } else if (specs.length > 0) {
            wanted = specs[specs.length - 1];
        }
    }

    // Thương hiệu, loại thiết bị, model: dùng chung bộ nhận diện với luồng thêm hàng
    const brand = spec.detectBrands(s, knownBrands)[0] || null;
    const deviceType = spec.textDeviceType(s);
    const model = spec.detectModel(raw);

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
 * "Xóa dòng thứ hai", "bỏ dòng 2", "xoá mục cuối" -> chỉ số dòng (bắt đầu từ 1).
 * Trả null nếu câu không nói tới thứ tự dòng.
 */
const ORDINAL_WORDS = { nhat: 1, mot: 1, hai: 2, ba: 3, bon: 4, tu: 4, nam: 5, sau: 6, bay: 7, tam: 8, chin: 9, muoi: 10 };
function readLineOrdinal(text, lineCount) {
    const s = strip(text);
    if (/\b(?:dong|muc|mat hang|san pham|cai|con)\s+(?:cuoi cung|cuoi)\b/.test(s)) return lineCount || null;
    if (/\b(?:dong|muc|mat hang|san pham|cai|con)\s+(?:dau tien|dau)\b/.test(s)) return 1;

    let m = s.match(/\b(?:dong|muc|mat hang|san pham|cai|con)\s+(?:thu\s+)?(\d+)\b/);
    if (m) return parseInt(m[1], 10);

    m = s.match(/\b(?:dong|muc|mat hang|san pham|cai|con)\s+thu\s+([a-z]+)\b/);
    if (m && ORDINAL_WORDS[m[1]]) return ORDINAL_WORDS[m[1]];

    return null;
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


/**
 * =========================================================================
 * TÁCH CÂU NHIỀU THAO TÁC
 * =========================================================================
 * "Sửa con Deye 12kW thành Deye 6kW rồi thêm 2 tấm pin 615Wp."
 *   -> [ {kind:'EDIT', text:'Sửa con Deye 12kW thành Deye 6kW'},
 *        {kind:'ADD',  text:'thêm 2 tấm pin 615Wp'} ]
 *
 * Chỉ tách ở những từ nối RÕ RÀNG, và chỉ khi cả hai vế đều có động từ thao
 * tác. "Biến tần 6kw và pin 15kwh" là MỘT yêu cầu hai món, không phải hai
 * thao tác, nên không tách.
 * =========================================================================
 */
const ADD_VERB = /\b(them|lay them|lay|mua|ban|dat|bo sung|kem|gan)\b/;
const EDIT_VERB = /\b(sua|doi|thay|chinh|cap nhat)\b/;
const DEL_VERB = /\b(xoa|bo|loai|go|huy dong|bot)\b/;

function classifyOperation(text) {
    const s = strip(text);
    if (EDIT_VERB.test(s) || /\bchu\s*(k|ko|khong)\s*phai\b|\bkhong phai\b/.test(s)) return 'EDIT';
    if (DEL_VERB.test(s)) return 'REMOVE';
    if (ADD_VERB.test(s)) return 'ADD';
    return 'UNKNOWN';
}

function splitOperations(text) {
    const raw = String(text || '').trim();
    if (!raw) return [];

    // Từ nối mạnh. "va" chỉ tính khi vế sau mở đầu bằng động từ thao tác.
    const SEP = /\s*(?:,\s*)?\b(?:roi|sau do|xong roi|xong|tiep theo|dong thoi|tien the)\b\s*|\s*;\s*|\s*(?:,\s*)?\bva\b(?=\s*(?:them|lay|mua|ban|dat|bo sung|sua|doi|thay|chinh|xoa|bo|loai|go)\b)\s*/;

    const normalized = strip(raw);
    const parts = [];
    let cursor = 0;
    let probe = normalized;
    let offset = 0;
    while (true) {
        const m = probe.match(SEP);
        if (!m || m.index === undefined) break;
        const cut = offset + m.index;
        parts.push(raw.slice(cursor, cut));
        cursor = cut + m[0].length;
        offset = cursor;
        probe = normalized.slice(cursor);
    }
    parts.push(raw.slice(cursor));

    const segs = parts.map(t => t.trim()).filter(t => t.length > 0);
    if (segs.length < 2) return [{ kind: classifyOperation(raw), text: raw }];

    const ops = segs.map(t => ({ kind: classifyOperation(t), text: t }));

    // Vế nào không có động từ thao tác thì nối lại vế trước - đó là phần bổ
    // nghĩa chứ không phải thao tác mới.
    const merged = [];
    for (const op of ops) {
        if (op.kind === 'UNKNOWN' && merged.length > 0) {
            const prev = merged[merged.length - 1];
            prev.text = `${prev.text} ${op.text}`.trim();
        } else {
            merged.push({ ...op });
        }
    }
    if (merged.length < 2) return [{ kind: classifyOperation(raw), text: raw }];
    return merged;
}

module.exports = {
    strip,
    classifyOperation,
    splitOperations,
    readLineOrdinal,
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
