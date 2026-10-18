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

/**
 * Loại thiết bị của một sản phẩm, suy từ nhóm hàng để chỉ có MỘT bộ phân loại.
 * Trả null cho những nhóm không thuộc bốn loại chính (dây, aptomat, công tơ,
 * tủ điện...) để chúng KHÔNG bị bộ lọc loại oan.
 */
const GROUP_TO_DEVICE = {
    PANEL: 'PANEL', INVERTER: 'INVERTER', BATTERY: 'BATTERY', PUMP: 'PUMP',
    CELL: 'COMPONENT', CONNECTOR: 'COMPONENT', MOUNT: 'COMPONENT'
};
function productDeviceType(product) {
    return GROUP_TO_DEVICE[productGroup(product)] || null;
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



/* =========================================================================
 * SỐ ĐẾM VIẾT BẰNG CHỮ
 * =======================================================================*/
const WORD_NUMBERS = {
    mot: 1, hai: 2, ba: 3, bon: 4, tu: 4, nam: 5, sau: 6, bay: 7, tam: 8,
    chin: 9, muoi: 10, 'muoi hai': 12, 'muoi lam': 15, 'hai muoi': 20, chuc: 10
};
/** Đơn vị đếm đứng sau số, dùng để biết chắc đó là số lượng */
const COUNT_UNITS = 'con|bo|cai|chiec|tam|cuc|thanh|soi|cuon|thung|hop|cap|doi|jack|bich|vi|pack|mon|dong|tam pin';

/** Bản tiếng Việt bỏ dấu nhưng GIỮ NGUYÊN độ dài, để ánh xạ vị trí 1-1 */
function flatten(text) {
    return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

/**
 * "Một con Deye 6kW" -> "1 con Deye 6kW".
 * Chỉ đổi khi chắc chắn là số lượng: đứng trước đơn vị đếm, hoặc đứng ngay
 * sau động từ thêm/lấy/mua/bán/đặt. Không đụng "năm" trong "bảo hành năm năm".
 */
function normalizeWordNumbers(text) {
    const src = String(text || '');
    const flat = flatten(src);
    const words = Object.keys(WORD_NUMBERS).sort((a, b) => b.length - a.length)
        .map(w => w.replace(/ /g, '\\s+')).join('|');
    const re = new RegExp(
        `(^|[^a-z0-9])(${words})(?=\\s+(?:${COUNT_UNITS})\\b)|` +
        `(\\b(?:them|lay|mua|ban|dat)\\s+)(${words})\\b`, 'g');

    const edits = [];
    let m;
    while ((m = re.exec(flat)) !== null) {
        const word = (m[2] || m[4] || '').replace(/\s+/g, ' ');
        const val = WORD_NUMBERS[word];
        if (!val) continue;
        const start = m.index + (m[1] || m[3] || '').length;
        edits.push({ start, end: start + (m[2] || m[4]).length, val });
    }
    let out = src;
    for (let i = edits.length - 1; i >= 0; i--) {
        out = out.slice(0, edits[i].start) + edits[i].val + out.slice(edits[i].end);
    }
    return out;
}

/* =========================================================================
 * NHẬN DIỆN THƯƠNG HIỆU
 * =======================================================================*/

/**
 * Từ PHỔ BIẾN trong tên hàng, tuyệt đối không được coi là thương hiệu.
 * Gồm từ loại thiết bị, từ mô tả, từ kỹ thuật và từ tiếng Việt không dấu.
 */
const GENERIC_WORDS = new Set((
    // loại thiết bị và nhóm hàng
    'solar panel inverter hybrid battery pin tam cell module string micro ' +
    'bien tan luu tru acquy ac quy bom bomb pump may mach bo cuc tam thanh ' +
    // kiểu hoạt động
    'grid ongrid offgrid off on hoa luoi doc lap bam tai backup ups mppt pwm ' +
    // từ mô tả
    'max min new pro plus ultra lite mini smart standard premium series type ' +
    'model set kit combo full half mono poly perc topcon bifacial ' +
    'lithium lifepo4 lipo agm gel chi axit ' +
    // vật liệu, phụ kiện chung
    'inox nhom thep nhua dong day cap cable jack dau noi kep khung ray rail ' +
    'bolt oc vit mount gia do tu dien vo box ' +
    // linh tinh
    'wifi bluetooth remote meter controller dieu khien man hinh led display bms mcb mccb mc4 spd ' +
    'made china vietnam viet nam nhap khau chinh hang bao hanh moi cu ' +
    'pha phase pcs chiec cai bo tui thung cuon met mm cm ' +
    'cho tho dong khi cao chi ngo sna gia ban le si'
).split(/\s+/).filter(Boolean));

/** Đơn vị và hậu tố kỹ thuật, không phải hãng */
const UNIT_TOKENS = new Set('kw kwh kwp wp kva ah hp m3 vdc vac mah mm cm m2 a v w'.split(' '));

function isGenericWord(tok) {
    const t = strip(tok);
    return GENERIC_WORDS.has(t) || UNIT_TOKENS.has(t) || /^\d/.test(t) || t.length < 3;
}

/**
 * Danh sách thương hiệu của một danh mục.
 * 1. Nếu dữ liệu gốc có trường brand -> DÙNG LUÔN, không suy đoán.
 * 2. Nếu không, suy ra từ tên hàng nhưng loại hết từ phổ biến, và loại cả
 *    những từ xuất hiện ở quá nhiều sản phẩm (đó là từ loại hàng, không
 *    phải tên hãng).
 */
function deriveBrands(products = [], opts = {}) {
    const list = (products || []).filter(Boolean);
    if (list.length === 0) return { brands: [], source: 'empty' };

    const fromField = new Set();
    for (const p of list) {
        const b = String(p.brand || p.brand_name || p.manufacturer || '').trim();
        if (b && !isGenericWord(b)) fromField.add(strip(b));
    }
    if (fromField.size >= 3) {
        return { brands: [...fromField].sort(), source: 'brand_field' };
    }

    const maxShare = opts.maxShare != null ? opts.maxShare : 0.3;
    const minCount = opts.minCount != null ? opts.minCount : 2;
    const count = new Map();
    for (const p of list) {
        const seen = new Set();
        for (const tok of strip(p.product_name || '').split(/[^a-z]+/)) {
            if (isGenericWord(tok) || seen.has(tok)) continue;
            seen.add(tok);
            count.set(tok, (count.get(tok) || 0) + 1);
        }
    }
    const cap = Math.max(minCount, Math.floor(list.length * maxShare));
    const brands = [...count.entries()]
        .filter(([, n]) => n >= minCount && n <= cap)
        .map(([t]) => t)
        .sort();
    return { brands, source: 'derived', rejectedCommon: [...count.entries()].filter(([, n]) => n > cap).map(([t]) => t).sort() };
}

/* =========================================================================
 * NHÓM HÀNG & YÊU CẦU CÔNG SUẤT
 * =======================================================================*/

/**
 * Nhóm hàng chi tiết. Dùng để biết sản phẩm nào BẮT BUỘC phải có công suất
 * và sản phẩm nào không (phụ kiện, dây, aptomat, jack...).
 */
function productGroup(product) {
    const n = strip((product && (product.product_name || product.name)) || '') + ' ' +
              strip((product && product.category) || '');
    if (/\bcell pin\b|\b32140\b|\b18650\b|\b32700\b/.test(n)) return 'CELL';
    if (/\bmc4\b|\bjack\b|\bdau noi\b|\bconnector\b|\banderson\b/.test(n)) return 'CONNECTOR';
    if (/\bmcb\b|\bmccb\b|\brcbo\b|\brccb\b|\baptomat\b|\bcb \b|\bcau chi\b|\bspd\b|\bchong set\b/.test(n)) return 'BREAKER';
    if (/\bday\b|\bcap\b|\bcable\b|\bday dc\b|\bday ac\b/.test(n)) return 'CABLE';
    if (/\brail\b|\bkep\b|\bkhung\b|\bgia do\b|\bchan l\b|\bbat z\b|\bthanh nhom\b/.test(n)) return 'MOUNT';
    if (/\bbms\b|\bmach bao ve\b/.test(n)) return 'BMS';
    if (/\bbo dieu khien\b|\bcontroller\b|\bdieu khien\b/.test(n)) return 'CONTROLLER';
    if (/\bcong to\b|\bmeter\b|\bdong ho\b|\bct kep\b|\bsmart meter\b/.test(n)) return 'METER';
    if (/\btu dien\b|\bvo tu\b|\bbox\b/.test(n)) return 'ENCLOSURE';
    if (/\bmay bom\b|\bbom\b|\bpump\b/.test(n)) return 'PUMP';
    if (/\btam pin\b|\bpanel\b|\bwp\b|\bkwp\b/.test(n)) return 'PANEL';
    if (/\bbien tan\b|\binverter\b/.test(n)) return 'INVERTER';
    if (/\bpin luu tru\b|\bkwh\b|\bbattery\b|\blifepo4\b|\blithium\b|\bac quy\b/.test(n)) return 'BATTERY';
    return 'OTHER';
}

/** Chỉ bốn nhóm này mới bắt buộc có công suất trong tên */
const GROUPS_NEED_CAPACITY = new Set(['INVERTER', 'BATTERY', 'PANEL', 'PUMP']);
function needsCapacity(product) {
    return GROUPS_NEED_CAPACITY.has(productGroup(product));
}

/* =========================================================================
 * SỐ PHA, ĐIỆN ÁP, KIỂU INVERTER - LỌC THÊM KHI CÓ NHIỀU MODEL
 * =======================================================================*/

/** 1 pha / 3 pha. null nghĩa là không nói tới. */
function readPhase(text) {
    const s = strip(text);
    if (/\b(3|ba)\s*pha\b|\b3p\b|\bthree phase\b/.test(s)) return 3;
    if (/\b(1|mot)\s*pha\b|\b1p\b|\bsingle phase\b/.test(s)) return 1;
    return null;
}

/** hybrid / hoà lưới / độc lập / bơm */
function readInverterKind(text) {
    const s = strip(text);
    if (/\bbom\b|\bpump\b|\bpumping\b/.test(s)) return 'PUMP';
    if (/\bhybrid\b/.test(s)) return 'HYBRID';
    if (/\bhoa luoi\b|\bongrid\b|\bon grid\b|\bgrid tie\b|\bbam tai\b/.test(s)) return 'ONGRID';
    if (/\bdoc lap\b|\boffgrid\b|\boff grid\b\b/.test(s)) return 'OFFGRID';
    return null;
}

/**
 * LỌC CỨNG. Đây là điều kiện BẮT BUỘC, không phải điểm cộng trừ:
 * nói Deye thì không bao giờ ra Zeno, nói 6kW thì không bao giờ ra 12kW,
 * nói 6kW thì không bao giờ ra pin 6kWh.
 */
function filterProductsStrict(products = [], criteria = {}) {
    const { brand, brands, spec, specs, deviceType, model, phase, inverterKind } = criteria;
    const brandList = (brands && brands.length ? brands : (brand ? [brand] : []));
    const specList = (specs && specs.length ? specs : (spec ? [spec] : []));
    const panelContext = deviceType === 'PANEL';

    const kept = (products || []).filter(p => {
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

        // Số pha: chỉ loại khi sản phẩm GHI RÕ số pha khác với yêu cầu.
        // Tên hàng không ghi pha thì giữ lại để hỏi, không tự loại.
        if (phase) {
            const pp = readPhase((p.product_name || p.name || '') + ' ' + (p.sku || ''));
            if (pp && pp !== phase) return false;
        }

        // Kiểu inverter: hybrid / hoà lưới / độc lập / bơm
        if (inverterKind) {
            const pk = readInverterKind((p.product_name || p.name || '') + ' ' + (p.category || ''));
            if (pk && pk !== inverterKind) return false;
        }

        if (model) {
            const n = strip((p.product_name || p.name || '') + ' ' + (p.sku || '')).replace(/[^a-z0-9]+/g, '');
            if (!n.includes(strip(model).replace(/[^a-z0-9]+/g, ''))) return false;
        }
        return true;
    });

    // THU HẸP: nếu có hàng GHI RÕ đúng số pha / đúng kiểu inverter thì chỉ
    // giữ những hàng đó. Hàng không ghi chỉ được giữ khi không có hàng nào
    // ghi rõ - để không loại oan sản phẩm đặt tên thiếu.
    const narrow = (list, want, reader) => {
        if (!want) return list;
        const exact = list.filter(p => reader((p.product_name || p.name || '') + ' ' + (p.category || '') + ' ' + (p.sku || '')) === want);
        return exact.length > 0 ? exact : list;
    };
    let out = narrow(kept, phase, readPhase);
    out = narrow(out, inverterKind, readInverterKind);
    return out;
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
        phase: readPhase(text),
        inverterKind: readInverterKind(text),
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
    GENERIC_WORDS,
    isGenericWord,
    deriveBrands,
    productGroup,
    needsCapacity,
    readPhase,
    readInverterKind,
    normalizeWordNumbers,
    flatten,
    WORD_NUMBERS,
    filterProductsStrict,
    extractCriteria
};
