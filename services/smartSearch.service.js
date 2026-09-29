/**
 * DỊCH VỤ TÌM KIẾM THÔNG MINH TIẾNG VIỆT (VIETNAMESE SMART SEARCH)
 * Hỗ trợ bỏ dấu tiếng Việt, tìm kiếm không phân biệt hoa thường, tách từ đa từ khóa (token-based),
 * và xây dựng mệnh đề SQL PostgreSQL unaccent() chuẩn xác 100%.
 */

function removeVietnameseTones(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .replace(/[ơƠớỚờỜởỞỡỠợỢ]/g, 'o')
        .replace(/[ưƯứỨừỪửỬữỮựỰ]/g, 'u')
        .toLowerCase()
        .trim();
}

/**
 * Kiểm tra xem target có khớp với query không (hỗ trợ có dấu, không dấu, tách từ không theo thứ tự)
 * @param {string|string[]} targets Chuỗi hoặc mảng các chuỗi cần tìm kiếm
 * @param {string} query Từ khóa tìm kiếm người dùng nhập
 * @returns {boolean}
 */
function smartMatch(targets, query) {
    if (!query) return true;
    if (!targets) return false;

    let combinedRaw = '';
    if (Array.isArray(targets)) {
        combinedRaw = targets.filter(v => v !== null && v !== undefined).map(String).join(' ').toLowerCase();
    } else {
        combinedRaw = String(targets).toLowerCase();
    }
    const combinedClean = removeVietnameseTones(combinedRaw);

    const rawQuery = String(query).toLowerCase().trim();
    const cleanQuery = removeVietnameseTones(rawQuery);
    if (!cleanQuery) return true;

    // 1. Khớp nguyên cụm trực tiếp (cả có dấu lẫn không dấu)
    if (combinedRaw.includes(rawQuery) || combinedClean.includes(cleanQuery)) {
        return true;
    }

    // 2. Khớp đa từ (token-based): MỌI từ trong query đều phải có mặt trong chuỗi đích
    const tokens = cleanQuery.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;

    return tokens.every(tok => combinedClean.includes(tok) || combinedRaw.includes(tok));
}

/**
 * Xây dựng mệnh đề SQL PostgreSQL tìm kiếm không dấu bằng extension unaccent()
 * @param {string[]} fields Danh sách cột SQL, ví dụ: ['c.name', 'c.full_name', 'c.phone']
 * @param {string} query Từ khóa tìm kiếm
 * @param {number} startParamIndex Vị trí tham số $ bắt đầu (mặc định 1)
 * @returns {{ clause: string, params: string[], nextParamIndex: number }}
 */
function buildSqlUnaccentSearch(fields, query, startParamIndex = 1) {
    if (!query || !query.trim()) {
        return { clause: '1=1', params: [], nextParamIndex: startParamIndex };
    }
    const cleanQuery = removeVietnameseTones(query);
    const tokens = cleanQuery.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
        return { clause: '1=1', params: [], nextParamIndex: startParamIndex };
    }

    const coalescedTarget = fields.map(f => `COALESCE(${f}::text, '')`).join(" || ' ' || ");
    const conditions = [];
    const params = [];
    let curIndex = startParamIndex;

    for (const tok of tokens) {
        conditions.push(`unaccent(${coalescedTarget}) ILIKE unaccent($${curIndex})`);
        params.push(`%${tok}%`);
        curIndex++;
    }

    return {
        clause: `(${conditions.join(' AND ')})`,
        params,
        nextParamIndex: curIndex
    };
}

module.exports = {
    removeVietnameseTones,
    smartMatch,
    buildSqlUnaccentSearch
};
