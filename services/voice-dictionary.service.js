/**
 * =========================================================================
 * SUNGO ERP - TỪ ĐIỂN NGỮ ÂM CHO NHẬN DIỆN GIỌNG NÓI
 * =========================================================================
 * VẤN ĐỀ CŨ
 *   public/js/ai-assistant.js chứa 14 dòng regex viết tay cho 14 thương hiệu.
 *   Danh mục thật của shop.sungo.vn có hơn 25 thương hiệu, và 6 hãng trong
 *   danh sách cứng đó thậm chí không còn bán. Mỗi lần nhập hãng mới lại phải
 *   sửa mã nguồn.
 *
 * CÁCH LÀM MỚI
 *   Từ điển được DỰNG TỪ CHÍNH BẢNG products: mọi token chữ Latin trong tên
 *   sản phẩm (tên hãng, mã model, mã kỹ thuật) đều được đưa vào từ điển kèm
 *   khoá ngữ âm. Thêm hãng mới chỉ cần nhập sản phẩm, KHÔNG sửa code.
 *
 *   Khi người dùng nói, giọng nói trả về chữ tiếng Việt. Ta quy cả hai phía
 *   về cùng một "khoá ngữ âm" rồi so khớp, kèm đối chiếu mờ và một bảng
 *   alias mồi cho các trường hợp sai lệch quá xa.
 *
 * Phần tính toán đều là hàm thuần, kiểm thử được không cần cơ sở dữ liệu.
 * =========================================================================
 */

/** Bỏ dấu tiếng Việt */
function stripTones(str) {
    return String(str || '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/đ/g, 'd').replace(/Đ/g, 'D');
}

/**
 * Khoá ngữ âm: quy một chuỗi về bộ khung phụ âm theo cách người Việt
 * phát âm chữ Latin. "Lumentree", "lemon tree", "lumen tri" cùng ra 'lmntr'.
 */
function vnPhoneticKey(str) {
    let s = stripTones(str).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!s) return '';
    // Giữ phần số riêng (mã model như yk6000) để không trộn lẫn
    const digits = s.replace(/[^0-9]/g, '');
    s = s.replace(/[0-9]/g, '');

    s = s
        .replace(/ph/g, 'f')
        .replace(/qu/g, 'kv')
        .replace(/gh/g, 'g')
        .replace(/kh/g, 'k')
        .replace(/th/g, 't')
        .replace(/tr/g, 'r')      // người Việt đọc tr gần r
        .replace(/ch/g, 'c')
        .replace(/nh/g, 'n')
        .replace(/ng/g, 'n')
        .replace(/gi/g, 'z')
        .replace(/[jg]/g, 'z')
        .replace(/[cqk]/g, 'k')
        .replace(/[sxz]/g, 's')
        .replace(/w/g, 'v')
        .replace(/y/g, 'i')
        .replace(/[aeiou]+/g, '')  // bỏ nguyên âm, giữ khung phụ âm
        .replace(/(.)\1+/g, '$1'); // gộp phụ âm lặp

    return s + (digits ? '#' + digits : '');
}

/** Dạng rút gọn giữ nguyên âm, dùng để đối chiếu mờ */
function loose(str) {
    return stripTones(str).toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .replace(/(.)\1+/g, '$1');
}

/** Chuẩn hoá chặt: không gộp ký tự lặp, dùng để biết token đã đúng chưa */
function exactNorm(str) {
    return stripTones(str).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function trigrams(s) {
    const t = '  ' + s + '  ';
    const out = new Set();
    for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3));
    return out;
}

function similarity(a, b) {
    const x = loose(a), y = loose(b);
    if (!x || !y) return 0;
    if (x === y) return 1;
    // Chuỗi chứa nhau chỉ được coi là giống khi độ dài tương đương.
    // Nếu không, cụm dài "bientandeye12kw" sẽ "giống" token "deye" và nuốt
    // mất cả loại thiết bị lẫn công suất.
    const ratio = Math.min(x.length, y.length) / Math.max(x.length, y.length);
    if (x.length >= 4 && y.length >= 4 && ratio >= 0.6 && (x.includes(y) || y.includes(x))) return 0.88;
    const t1 = trigrams(x), t2 = trigrams(y);
    let inter = 0;
    for (const g of t1) if (t2.has(g)) inter++;
    return inter / (t1.size + t2.size - inter);
}

/**
 * Bảng alias mồi: các kiểu nghe nhầm ở xa đến mức thuật toán ngữ âm không
 * bắt được. Đây là DỮ LIỆU, không phải mã xử lý riêng cho từng hãng - thêm
 * dòng mới không phải đụng logic. Chuyển từ danh sách regex cứng cũ sang.
 */
const SEED_ALIASES = {
    lumentree: ['lung linh chi', 'luu minh chi', 'lemon tree', 'lemon tri', 'lumen tri', 'lumen tree', 'lumen tre', 'lu mên tri'],
    deye: ['day e', 'de ye', 'đay e', 'đê e', 'đây e', 'đề e', 'đê dê'],
    solis: ['so lit', 'xo lit', 'so li', 'sô lít', 'xô lít'],
    luxpower: ['luc pao quo', 'luc pao', 'lac pao', 'lắc pao uơ', 'lúc pao quơ'],
    growatt: ['go ro oat', 'go ro wat', 'go gat', 'gro oat'],
    huawei: ['hua way', 'hoa vi', 'hu oa oay', 'hua oay'],
    sungrow: ['sun gau', 'sun go ro', 'san gau', 'sun grâu'],
    jinko: ['jin co', 'gin co', 'din co', 'jinkosolar', 'rin cô'],
    longi: ['lon gi', 'long gi', 'longji'],
    apess: ['a pet', 'a bet', 'a pech', 'apec', 'a pec', 'a pê ét'],
    canadian: ['ca na di an', 'ca na da', 'canadain'],
    goodwe: ['gut we', 'gut gue', 'gút uê'],
    sofar: ['so pha', 'so fa'],
    sunpeace: ['sun pit', 'sun pi', 'sung pit', 'sun bít'],
    solpump: ['son pum', 'so pum', 'sol bom', 'sông pum'],
    senergy: ['se nơ gi', 'si nơ gi', 'xe nơ di'],
    sunways: ['sun quay', 'sun oay', 'sun uây'],
    voltique: ['von tic', 'vôn tích', 'vol tic'],
    anern: ['a nơn', 'a nân', 'anon'],
    chint: ['chin', 'chinh', 'sin tơ'],
    cergy: ['sơ gi', 'xơ gi', 'ser gi'],
    cadivi: ['ca di vi', 'cadi vi'],
    omlika: ['om li ca', 'ôm li ka'],
    sinovo: ['si no vo', 'xi nô vô'],
    anderson: ['an đơ sơn', 'ăn đơ son']
};

/**
 * Dựng từ điển từ danh sách sản phẩm thật.
 * @param {Array} products  [{ id, sku, product_name, unit, category }]
 */
function buildDictionary(products = []) {
    const GENERIC = new Set(('max inox motor wifi bms set kit type pcs new mono poly half cell lithium lifepo4 '
        + 'solar panel inverter hybrid grid off on mppt pwm smart pro plus ultra mini standard series model '
        + 'made china vietnam battery combo remote meter controller green ray jack rail eco bluetooth '
        + 'pin pha cho bao tho dong khi cao chi ngo sna').split(/\s+/));

    const tokens = new Map();   // key: token thường -> thông tin

    const addToken = (tokRaw, product) => {
        const t = String(tokRaw || '').trim();
        if (t.length < 3) return;
        if (/[̀-ͯ]/.test(t.normalize('NFD').replace(/[a-zA-Z0-9\s.+-]/g, ''))) { /* vẫn cho qua */ }
        // Bỏ token có dấu tiếng Việt (đó là từ tiếng Việt, giọng nói đọc đúng)
        if (/[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i.test(t)) return;
        if (/^\d+$/.test(t)) return;
        if (/^(kw|kwh|kwp|wp|ah|hp|mm|cm|kva|vdc|vac|v|a|w)$/i.test(t)) return;
        const low = t.toLowerCase();
        if (GENERIC.has(low)) return;

        if (!tokens.has(low)) {
            tokens.set(low, {
                token: t,
                kind: /\d/.test(low) ? 'MODEL' : 'BRAND',
                key: vnPhoneticKey(low),
                loose: loose(low),
                count: 0,
                product_ids: []
            });
        }
        const e = tokens.get(low);
        e.count++;
        if (product && product.id && e.product_ids.length < 50) e.product_ids.push(product.id);
    };

    (products || []).forEach(p => {
        String(p.product_name || '').split(/[^A-Za-zÀ-ỹ0-9.+-]+/).forEach(t => addToken(t, p));
        if (p.sku) addToken(String(p.sku).replace(/[^A-Za-z0-9]/g, ''), p);
    });

    // Gộp bảng alias mồi, chỉ cho những token thật sự có trong danh mục
    const aliases = new Map();   // cụm nghe nhầm -> token chuẩn
    for (const [canon, list] of Object.entries(SEED_ALIASES)) {
        if (!tokens.has(canon)) continue;
        list.forEach(a => aliases.set(stripTones(a).toLowerCase().trim(), tokens.get(canon).token));
    }

    // Chỉ mục theo khoá ngữ âm
    const byKey = new Map();
    for (const e of tokens.values()) {
        if (!e.key) continue;
        if (!byKey.has(e.key)) byKey.set(e.key, []);
        byKey.get(e.key).push(e);
    }

    return {
        tokens: [...tokens.values()].sort((a, b) => b.count - a.count),
        byKey,
        aliases,
        brand_count: [...tokens.values()].filter(e => e.kind === 'BRAND').length,
        model_count: [...tokens.values()].filter(e => e.kind === 'MODEL').length,
        alias_count: aliases.size,
        product_count: (products || []).length,
        built_at: new Date().toISOString()
    };
}

/**
 * Sửa câu nói thành tên hãng / model chuẩn.
 * Thử ghép 1 đến 4 từ liên tiếp, ưu tiên cụm dài để "lemon tree" không bị
 * cắt rời. Trả về câu đã sửa và danh sách thay đổi để hiển thị cho người dùng.
 */
function correctTranscript(text, dict, opts = {}) {
    const minSim = opts.minSimilarity != null ? opts.minSimilarity : 0.74;
    const raw = String(text || '');
    if (!raw.trim() || !dict) return { text: raw, corrections: [] };

    const words = raw.split(/\s+/);
    const out = [];
    const corrections = [];
    let i = 0;

    while (i < words.length) {
        let best = null;
        // Token đã đúng sẵn thì bỏ qua hẳn, không thử ghép cụm quanh nó
        const selfBare = stripTones(words[i]).toLowerCase().replace(/[^a-z0-9]/g, '');
        const isAlreadyExact = selfBare && dict.tokens.some(t => exactNorm(t.token) === selfBare);

        if (!isAlreadyExact) {
            // cụm dài trước, nhưng cụm chứa sẵn một token đúng thì không đụng
            for (let span = Math.min(4, words.length - i); span >= 1; span--) {
                const phraseWords = words.slice(i, i + span);
                const phrase = phraseWords.join(' ');
                const bare = stripTones(phrase).toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
                if (!bare) continue;

                // Cụm nhiều từ mà bên trong đã có token đúng -> không gộp, tránh nuốt chữ
                if (span > 1 && phraseWords.some(w => {
                    const b = exactNorm(w);
                    return b && dict.tokens.some(t => exactNorm(t.token) === b);
                })) continue;

                // 1. Bảng alias mồi
                if (dict.aliases.has(bare)) {
                    const to = dict.aliases.get(bare);
                    if (exactNorm(to) !== exactNorm(phrase)) {
                        best = { span, to, from: phrase, method: 'alias', score: 1 };
                        break;
                    }
                }
                // 2. Khoá ngữ âm
                const key = vnPhoneticKey(bare);
                if (key && key.replace(/[^a-z]/g, '').length >= 3 && dict.byKey.has(key)) {
                    const cand = dict.byKey.get(key).sort((a, b) => b.count - a.count)[0];
                    if (exactNorm(cand.token) !== exactNorm(phrase)) {
                        best = { span, to: cand.token, from: phrase, method: 'phonetic', score: 0.95 };
                        break;
                    }
                }
                // 3. Đối chiếu mờ: chỉ cho cụm tối đa 2 từ, tránh nuốt cả câu
                if (span <= 2 && bare.replace(/\s/g, '').length >= 4) {
                    let bs = 0, bt = null;
                    for (const t of dict.tokens) {
                        if (t.kind !== 'BRAND') continue;
                        const sc = similarity(bare, t.token);
                        if (sc > bs) { bs = sc; bt = t; }
                    }
                    if (bt && bs >= minSim && exactNorm(bt.token) !== exactNorm(phrase)) {
                        best = { span, to: bt.token, from: phrase, method: 'fuzzy', score: Number(bs.toFixed(3)) };
                        break;
                    }
                }
            }
        }

        if (best) {
            out.push(best.to);
            corrections.push({ from: best.from, to: best.to, method: best.method, score: best.score });
            i += best.span;
        } else {
            out.push(words[i]);
            i += 1;
        }
    }

    return { text: out.join(' '), corrections };
}

// =========================================================================
// PHẦN ĐỌC CƠ SỞ DỮ LIỆU (có bộ nhớ đệm, tự dựng lại khi danh mục đổi)
// =========================================================================
let _cache = null;
let _signature = null;
let _cachedAt = 0;
const TTL_MS = 10 * 60 * 1000;

async function getDictionary(pool, { force = false } = {}) {
    const now = Date.now();
    if (!force && _cache && (now - _cachedAt) < TTL_MS) return _cache;

    // Chữ ký danh mục: số sản phẩm + lần cập nhật gần nhất.
    // Danh mục đổi là từ điển tự dựng lại, không cần sửa code.
    let sig = null;
    try {
        const r = await pool.query(`SELECT COUNT(*)::int AS n, COALESCE(MAX(updated_at), MAX(created_at)) AS t FROM products`);
        sig = `${r.rows[0].n}|${r.rows[0].t}`;
    } catch (e) {
        sig = 'unknown';
    }
    if (!force && _cache && sig === _signature) {
        _cachedAt = now;
        return _cache;
    }

    const pr = await pool.query(`SELECT id, sku, product_name, unit, category FROM products`);
    _cache = buildDictionary(pr.rows);
    _signature = sig;
    _cachedAt = now;
    return _cache;
}

function clearCache() { _cache = null; _signature = null; _cachedAt = 0; }

module.exports = {
    stripTones,
    exactNorm,
    vnPhoneticKey,
    loose,
    similarity,
    SEED_ALIASES,
    buildDictionary,
    correctTranscript,
    getDictionary,
    clearCache
};
