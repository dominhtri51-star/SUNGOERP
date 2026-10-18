/**
 * =========================================================================
 * SUNGO ERP - BỘ XỬ LÝ KHOẢNG THỜI GIAN TIẾNG VIỆT
 * =========================================================================
 * Dùng chung cho trợ lý AI và các báo cáo.
 *
 * NGUYÊN TẮC
 *  - Mọi phép tính ngày dựa trên lịch Việt Nam (Asia/Ho_Chi_Minh, UTC+7,
 *    không có giờ mùa hè), KHÔNG dựa vào UTC của máy chủ.
 *  - Khoảng thời gian luôn nửa mở [start, end) để không sót hay trùng
 *    giao dịch lúc 23:59:59.
 *  - Các cột thời gian trong CSDL là TIMESTAMP không kèm múi giờ, lưu theo
 *    giờ Việt Nam, nên trả về chuỗi 'YYYY-MM-DD HH:mm:ss' để so sánh trực
 *    tiếp. Không dùng CURRENT_DATE của Postgres vì nó theo múi giờ của
 *    phiên CSDL, có thể là UTC và lệch một ngày trong khoảng 0h-7h sáng.
 *  - Không tự đổi ngày người dùng đã nêu rõ.
 *
 * Toàn bộ là hàm thuần, kiểm thử được không cần cơ sở dữ liệu.
 * =========================================================================
 */

const TIMEZONE = 'Asia/Ho_Chi_Minh';

/** Lấy ngày tháng năm theo lịch Việt Nam tại thời điểm `now` */
function vnParts(now = new Date()) {
    const f = new Intl.DateTimeFormat('en-CA', {
        timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit'
    });
    const [y, m, d] = f.format(now).split('-').map(Number);
    return { y, m, d };
}

const pad = n => String(n).padStart(2, '0');

/** {y,m,d} -> số ngày tuyệt đối, để cộng trừ ngày không lệ thuộc múi giờ */
function toDayNumber({ y, m, d }) {
    return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}
function fromDayNumber(n) {
    const dt = new Date(n * 86400000);
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}
function addDays(parts, n) {
    return fromDayNumber(toDayNumber(parts) + n);
}
/** Thứ trong tuần: 1 = Thứ Hai ... 7 = Chủ Nhật (tuần Việt Nam bắt đầu Thứ Hai) */
function isoWeekday(parts) {
    const dow = new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay(); // 0=CN
    return dow === 0 ? 7 : dow;
}
function addMonths(parts, n) {
    const total = (parts.y * 12) + (parts.m - 1) + n;
    return { y: Math.floor(total / 12), m: (total % 12) + 1, d: 1 };
}

/** Mốc đầu ngày dạng chuỗi cho SQL */
function startStr(p) { return `${p.y}-${pad(p.m)}-${pad(p.d)} 00:00:00`; }
/** Nhãn ngày kiểu Việt Nam */
function dmy(p) { return `${pad(p.d)}/${pad(p.m)}/${p.y}`; }

function makeRange(startParts, endPartsExclusive, label, key) {
    const days = toDayNumber(endPartsExclusive) - toDayNumber(startParts);
    return {
        matched: true,
        key,
        label,
        timezone: TIMEZONE,
        start: startStr(startParts),              // bao gồm
        end: startStr(endPartsExclusive),         // KHÔNG bao gồm
        start_date: `${startParts.y}-${pad(startParts.m)}-${pad(startParts.d)}`,
        end_date_inclusive: dmy(addDays(endPartsExclusive, -1)),
        start_display: dmy(startParts),
        days
    };
}

function singleDay(parts, label, key) {
    return makeRange(parts, addDays(parts, 1), label, key);
}

/** Bỏ dấu tiếng Việt để so khớp cho chắc */
function strip(str) {
    return String(str || '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/đ/g, 'd').replace(/Đ/g, 'D')
        .toLowerCase();
}

/**
 * Đọc khoảng thời gian từ câu tiếng Việt.
 * @returns {Object|null} null nghĩa là câu không nêu mốc thời gian nào.
 */
function parseVietnamesePeriod(text, now = new Date()) {
    const raw = String(text || '');
    const s = strip(raw);
    const today = vnParts(now);

    // --- 1. KHOẢNG NGÀY RÕ RÀNG: "từ 01/10 đến 15/10", "từ 1/10/2026 tới 15/10/2026"
    const rangeRe = /tu\s+ngay\s*(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?\s*(?:den|toi|->|-)\s*(?:ngay\s*)?(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?|tu\s*(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?\s*(?:den|toi|->|-)\s*(?:ngay\s*)?(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?/;
    const rm = s.match(rangeRe);
    if (rm) {
        const g = rm.slice(1).filter(v => v !== undefined);
        // g = [d1, m1, (y1), d2, m2, (y2)] - suy ra theo số phần tử
        let d1, m1, y1, d2, m2, y2;
        if (g.length === 6) { [d1, m1, y1, d2, m2, y2] = g.map(Number); }
        else if (g.length === 5) { [d1, m1, y1, d2, m2] = g.map(Number); y2 = y1; }
        else if (g.length === 4) { [d1, m1, d2, m2] = g.map(Number); y1 = today.y; y2 = today.y; }
        else return null;
        const fixY = y => (y === undefined ? today.y : (y < 100 ? 2000 + y : y));
        y1 = fixY(y1); y2 = fixY(y2);
        const a = { y: y1, m: m1, d: d1 };
        const b = { y: y2, m: m2, d: d2 };
        if (!validDate(a) || !validDate(b)) return null;
        if (toDayNumber(b) < toDayNumber(a)) return null;
        return makeRange(a, addDays(b, 1), `Từ ${dmy(a)} đến ${dmy(b)}`, 'CUSTOM_RANGE');
    }

    // --- 2. NGÀY CỤ THỂ: "ngày 15/10/2026", "15/10", "15-10-2026"
    const dayRe = /(?:ngay\s*)?(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?/;
    const dm = s.match(dayRe);
    if (dm) {
        const d = Number(dm[1]), m = Number(dm[2]);
        let y = dm[3] !== undefined ? Number(dm[3]) : today.y;
        if (y < 100) y += 2000;
        const p = { y, m, d };
        if (validDate(p)) {
            return singleDay(p, `Ngày ${dmy(p)}`, 'SPECIFIC_DAY');
        }
    }

    // --- 3. "N ngày trước" = ĐÚNG MỘT NGÀY cách đây N ngày
    const nAgo = s.match(/(\d{1,3})\s*ngay\s*(?:truoc|truoc do)\b/);
    if (nAgo) {
        const n = Number(nAgo[1]);
        if (n >= 0 && n <= 3650) {
            const p = addDays(today, -n);
            return singleDay(p, `Ngày ${dmy(p)} (${n} ngày trước)`, 'N_DAYS_AGO');
        }
    }

    // --- 4. "N ngày qua" / "N ngày gần đây" = KHOẢNG N ngày tính đến hôm nay
    const nLast = s.match(/(\d{1,3})\s*ngay\s*(?:qua|gan day|vua qua|gan nhat)\b/);
    if (nLast) {
        const n = Number(nLast[1]);
        if (n >= 1 && n <= 3650) {
            const a = addDays(today, -(n - 1));
            return makeRange(a, addDays(today, 1), `${n} ngày qua (${dmy(a)} - ${dmy(today)})`, 'LAST_N_DAYS');
        }
    }

    // --- 5. NGÀY TƯƠNG ĐỐI
    if (/\bhom kia\b|\bbua kia\b/.test(s)) {
        const p = addDays(today, -2);
        return singleDay(p, `Hôm Kia (${dmy(p)})`, 'DAY_BEFORE_YESTERDAY');
    }
    if (/\bhom qua\b|\bbua qua\b|\bngay qua\b/.test(s)) {
        const p = addDays(today, -1);
        return singleDay(p, `Hôm Qua (${dmy(p)})`, 'YESTERDAY');
    }
    if (/\bhom nay\b|\bbua nay\b|\bngay hom nay\b|\bhien tai\b/.test(s)) {
        return singleDay(today, `Hôm Nay (${dmy(today)})`, 'TODAY');
    }

    // --- 6. TUẦN (bắt đầu Thứ Hai)
    const weekStart = addDays(today, -(isoWeekday(today) - 1));
    if (/\btuan (?:truoc|roi|vua roi|ngoai)\b/.test(s)) {
        const a = addDays(weekStart, -7);
        return makeRange(a, weekStart, `Tuần Trước (${dmy(a)} - ${dmy(addDays(weekStart, -1))})`, 'LAST_WEEK');
    }
    if (/\btuan nay\b|\btrong tuan\b/.test(s)) {
        return makeRange(weekStart, addDays(today, 1), `Tuần Này (${dmy(weekStart)} - ${dmy(today)})`, 'THIS_WEEK');
    }

    // --- 7. THÁNG
    const monthStart = { y: today.y, m: today.m, d: 1 };
    if (/\bthang (?:truoc|roi|vua roi)\b/.test(s)) {
        const a = addMonths(monthStart, -1);
        return makeRange(a, monthStart, `Tháng ${a.m}/${a.y}`, 'LAST_MONTH');
    }
    if (/\bthang nay\b|\btrong thang\b/.test(s)) {
        return makeRange(monthStart, addDays(today, 1), `Tháng ${today.m}/${today.y} (đến ${dmy(today)})`, 'THIS_MONTH');
    }

    // --- 8. QUÝ
    const qIndex = Math.floor((today.m - 1) / 3);          // 0..3
    const quarterStart = { y: today.y, m: qIndex * 3 + 1, d: 1 };
    if (/\bquy (?:truoc|roi|vua roi)\b/.test(s)) {
        const a = addMonths(quarterStart, -3);
        return makeRange(a, quarterStart, `Quý ${Math.floor((a.m - 1) / 3) + 1}/${a.y}`, 'LAST_QUARTER');
    }
    if (/\bquy nay\b|\btrong quy\b/.test(s)) {
        return makeRange(quarterStart, addDays(today, 1), `Quý ${qIndex + 1}/${today.y} (đến ${dmy(today)})`, 'THIS_QUARTER');
    }

    // --- 9. NĂM
    const yearStart = { y: today.y, m: 1, d: 1 };
    if (/\bnam (?:truoc|ngoai|roi|vua roi)\b/.test(s)) {
        const a = { y: today.y - 1, m: 1, d: 1 };
        return makeRange(a, yearStart, `Năm ${a.y}`, 'LAST_YEAR');
    }
    if (/\bnam nay\b|\btrong nam\b/.test(s)) {
        return makeRange(yearStart, addDays(today, 1), `Năm ${today.y} (đến ${dmy(today)})`, 'THIS_YEAR');
    }

    return null;   // câu không nêu mốc thời gian
}

function validDate({ y, m, d }) {
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    if (y < 2000 || y > 2100) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Khoảng mặc định khi câu hỏi không nêu mốc thời gian nào */
function defaultPeriod(now = new Date()) {
    const today = vnParts(now);
    return singleDay(today, `Hôm Nay (${dmy(today)})`, 'TODAY');
}

module.exports = {
    TIMEZONE,
    vnParts,
    addDays,
    addMonths,
    isoWeekday,
    validDate,
    parseVietnamesePeriod,
    defaultPeriod,
    dmy
};
