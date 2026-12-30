// ==========================================
// BẢO MẬT: TỰ ĐỘNG ĐÍNH KÈM JWT TOKEN CHO MỌI API CALL
// ==========================================
(function() {
    const originalFetch = window.fetch;
    window.fetch = function(url, options = {}) {
        options = options || {};
        let token = localStorage.getItem('sungo_token');
        if (!token) {
            try {
                const u = JSON.parse(localStorage.getItem('sungo_user') || '{}');
                token = u.token || '';
            } catch(e) {}
        }
        if (!token) {
            // App native: cookie phiên do Android/iOS đặt sẵn (sống sót khi WebView bị xoá localStorage)
            try {
                const m = document.cookie.match(/(?:^|;\s*)sungo_token=([^;]+)/);
                if (m) token = decodeURIComponent(m[1]);
            } catch(e) {}
        } else if (!/(?:^|;\s*)sungo_token=/.test(document.cookie || '')) {
            // Đồng bộ cookie phiên an toàn để <img>/<audio> tài liệu nội bộ tự gửi kèm xác thực (không lộ token trên URL)
            try {
                const secureFlag = window.location.protocol === 'https:' ? '; Secure' : '';
                document.cookie = `sungo_token=${encodeURIComponent(token)}; path=/; SameSite=Lax${secureFlag}`;
            } catch(_) {}
        }

        if (typeof url === 'string' && url.startsWith('/api/')) {
            const activeCompany = (localStorage.getItem('sungo_active_company') || '').toUpperCase().trim();
            options.headers = options.headers || {};
            if (options.headers instanceof Headers) {
                if (token && !options.headers.has('Authorization')) {
                    options.headers.set('Authorization', 'Bearer ' + token);
                }
                if (activeCompany && !options.headers.has('X-Company-Code')) {
                    options.headers.set('X-Company-Code', activeCompany);
                }
            } else if (Array.isArray(options.headers)) {
                if (token && !options.headers.some(([k]) => k.toLowerCase() === 'authorization')) {
                    options.headers.push(['Authorization', 'Bearer ' + token]);
                }
                if (activeCompany && !options.headers.some(([k]) => k.toLowerCase() === 'x-company-code')) {
                    options.headers.push(['X-Company-Code', activeCompany]);
                }
            } else {
                if (token && !options.headers['Authorization'] && !options.headers['authorization']) {
                    options.headers['Authorization'] = 'Bearer ' + token;
                }
                if (activeCompany && !options.headers['X-Company-Code'] && !options.headers['x-company-code']) {
                    options.headers['X-Company-Code'] = activeCompany;
                }
            }
        }
        return originalFetch(url, options).then(res => {
            const __isNativeApp = !!(window.SungoAndroidHost || (window.SungoIOS && window.SungoIOS.isNative) || (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()));
            const __urlStr = String(url || '');
            // App native: KHÔNG xoá phiên chỉ vì 1 API phụ trả 401 (xoá phiên = huỷ token FCM/APNs => mất cuộc gọi đến).
            // Chỉ đăng xuất khi chính /api/users/me xác nhận phiên đã hết hạn.
            if (res.status === 401 && __isNativeApp && !__urlStr.includes('/api/users/me') && !__urlStr.includes('/api/users/login')) {
                console.warn('🔒 [Native] Bỏ qua 401 từ API phụ để giữ phiên & cuộc gọi:', __urlStr);
                return res;
            }
            if (res.status === 401 && !url.includes('/api/users/login')) {
                console.warn('🔒 [Security] Phiên đăng nhập cần làm mới, chuyển hướng về trang đăng nhập...');
                localStorage.removeItem('sungo_user');
                localStorage.removeItem('sungo_token');
                localStorage.removeItem('sungo_active_company');
                try { document.cookie = 'sungo_token=; path=/; max-age=0'; } catch (_) {}
                if (!window.location.pathname.endsWith('index.html') && !window.location.pathname.endsWith('/')) {
                    window.location.href = '/index.html';
                }
            }
            return res;
        });
    };
})();

// Hàm khử khuẩn chuỗi an toàn chống XSS
window.escapeHtml = function(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
};

// ==========================================
// CÔNG CỤ TÌM KIẾM & XẾP HẠNG THÔNG MINH TIẾNG VIỆT (SMART SEARCH & RANKING ENGINE)
// Hỗ trợ:
// 1. Bỏ dấu tiếng Việt, chuẩn hóa Unicode (NFC/NFD), không phân biệt hoa thường.
// 2. Tìm kiếm đa từ khóa (token-based) không phụ thuộc thứ tự từ.
// 3. Khớp thông minh cả dữ liệu có dấu lẫn dữ liệu nhập thiếu dấu trong CSDL.
// 4. Tìm theo tên viết tắt / chữ cái đầu (Acronym: vd "nlx", "mc" -> "NL Xanh Mạnh Cường", "nlmt" -> "Năng lượng mặt trời").
// 5. Tìm theo SĐT (bỏ khoảng trắng/dấu chấm/+84, tìm 4 số cuối), mã đơn, mã SKU, công suất (6kw / 6 kw / 615w).
// 6. Chịu lỗi chính tả nhẹ (Fuzzy/Typo tolerance: sai/đảo 1 ký tự với từ >= 4 ký tự).
// 7. Chấm điểm độ liên quan (smartSearchScore) & ưu tiên Khách VIP / Sản phẩm còn tồn kho nổi lên đầu.
// ==========================================
window.removeVietnameseTones = function(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .replace(/[ơƠớỚờỜởỞỡỠợỢ]/g, 'o')
        .replace(/[ưƯứỨừỪửỬữỮựỰ]/g, 'u')
        .toLowerCase()
        .trim();
};

window._normPhoneQuery = function(str) {
    const s = String(str || '').trim();
    if (/^\+?84\d{7,10}$/.test(s.replace(/[\s.\-()]/g, ''))) {
        return '0' + s.replace(/[\s.\-()]/g, '').replace(/^\+?84/, '');
    }
    return s;
};

window._buildSearchAcronyms = function(words) {
    if (!words || words.length < 2) return [];
    const firstChars = words.map(w => w[0]).join('');
    const expanded = words.map(w => (w.length <= 2 ? w : w[0])).join('');
    const result = [firstChars];
    if (expanded !== firstChars) result.push(expanded);
    return result;
};

window._isOneEditOrTransposition = function(a, b) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > 1) return false;
    if (a === b) return true;

    let i = 0;
    let j = 0;
    let edits = 0;
    while (i < la && j < lb) {
        if (a[i] === b[j]) {
            i++;
            j++;
        } else {
            edits++;
            if (edits > 1) return false;
            if (i + 1 < la && j + 1 < lb && a[i] === b[j + 1] && a[i + 1] === b[j]) {
                i += 2;
                j += 2;
            } else if (la > lb) {
                i++;
            } else if (lb > la) {
                j++;
            } else {
                i++;
                j++;
            }
        }
    }
    if (i < la || j < lb) edits++;
    return edits <= 1;
};

window.smartSearchScore = function(targets, query, options = {}) {
    if (!query || !String(query).trim()) return 1;
    if (!targets) return 0;

    const rawQueryInput = window._normPhoneQuery(String(query).normalize('NFC').toLowerCase().trim());
    const cleanQuery = window.removeVietnameseTones(rawQueryInput);
    if (!cleanQuery) return 1;

    const spacedQuery = cleanQuery.replace(/[-_./,;:()[\]{}+]+/g, ' ').replace(/\s+/g, ' ').trim();
    const rawSpacedQuery = rawQueryInput.replace(/[-_./,;:()[\]{}+]+/g, ' ').replace(/\s+/g, ' ').trim();
    const compactQuery = cleanQuery.replace(/[^a-z0-9]/g, '');

    const rawFields = (Array.isArray(targets) ? targets : [targets])
        .filter(v => v !== null && v !== undefined && String(v).trim() !== '')
        .map((v, idx) => {
            const raw = String(v).normalize('NFC').toLowerCase().trim();
            const clean = window.removeVietnameseTones(raw);
            const spaced = clean.replace(/[-_./,;:()[\]{}+]+/g, ' ').replace(/\s+/g, ' ').trim();
            const rawSpaced = raw.replace(/[-_./,;:()[\]{}+]+/g, ' ').replace(/\s+/g, ' ').trim();
            const compact = clean.replace(/[^a-z0-9]/g, '');
            const words = spaced ? spaced.split(' ').filter(Boolean) : [];
            const rawWords = rawSpaced ? rawSpaced.split(' ').filter(Boolean) : [];
            const acronyms = window._buildSearchAcronyms(words);
            const weight = idx === 0 ? 1.6 : (idx === 1 ? 1.45 : (idx === 2 ? 1.2 : (idx <= 4 ? 1.0 : 0.75)));
            return { idx, raw, clean, spaced, rawSpaced, compact, words, rawWords, acronyms, weight };
        });

    if (rawFields.length === 0) return 0;

    let compactDirectBonus = 0;
    if (compactQuery.length >= 3) {
        for (const f of rawFields) {
            if (f.compact === compactQuery) {
                compactDirectBonus = Math.max(compactDirectBonus, 240 * f.weight);
            } else if (f.compact.includes(compactQuery)) {
                compactDirectBonus = Math.max(compactDirectBonus, 95 * f.weight);
            }
        }
        if (compactDirectBonus > 0 && /^\d+$/.test(compactQuery) && spacedQuery.includes(' ')) {
            return Math.round(compactDirectBonus);
        }
    }

    const cleanTokens = spacedQuery.split(' ').filter(Boolean);
    const rawTokens = rawSpacedQuery.split(' ').filter(Boolean);
    if (cleanTokens.length === 0) return compactDirectBonus > 0 ? Math.round(compactDirectBonus) : 1;

    let totalScore = 0;

    for (let tkIdx = 0; tkIdx < cleanTokens.length; tkIdx++) {
        const tok = cleanTokens[tkIdx];
        const rawTok = rawTokens[tkIdx] || tok;
        const tokIsAccented = rawTok !== tok;

        let bestTokenScore = 0;

        for (const f of rawFields) {
            let fieldTokenScore = 0;

            // 1. Khớp nguyên từ (Whole word match)
            if (f.words.indexOf(tok) !== -1) {
                for (let wIdx = 0; wIdx < f.words.length; wIdx++) {
                    if (f.words[wIdx] !== tok) continue;
                    const rw = f.rawWords[wIdx] || tok;
                    const rwIsAccented = rw !== tok;

                    // Nếu người dùng gõ có dấu (vd: 'tủ'), tránh khớp nhầm từ có dấu khác (vd: 'từ', 'tự') ở các trường phụ
                    if (tokIsAccented && rwIsAccented && rw !== rawTok) {
                        if (f.idx >= 2) continue;
                        fieldTokenScore = Math.max(fieldTokenScore, 12 * f.weight);
                        continue;
                    }

                    let sc = 65 * f.weight;
                    if (f.idx <= 1 && wIdx === f.words.length - 1) sc += 38;
                    else if (f.idx <= 1 && wIdx === 0) sc += 22;

                    if (tokIsAccented && rw === rawTok) sc += 48;

                    fieldTokenScore = Math.max(fieldTokenScore, sc);
                }
            }

            // 2. Khớp tiền tố đầu từ (Word prefix match)
            if (fieldTokenScore < 40 * f.weight) {
                for (let wIdx = 0; wIdx < f.words.length; wIdx++) {
                    const w = f.words[wIdx];
                    if (w.length > tok.length && w.startsWith(tok)) {
                        const rw = f.rawWords[wIdx] || w;
                        const rwPrefix = rw.slice(0, rawTok.length);
                        const rwPrefixIsAccented = window.removeVietnameseTones(rwPrefix) !== rwPrefix;

                        if (tokIsAccented && rwPrefixIsAccented && rwPrefix !== rawTok && f.idx >= 2) {
                            continue;
                        }

                        let sc = 45 * f.weight;
                        if (f.idx <= 1 && wIdx === f.words.length - 1) sc += 18;
                        if (tokIsAccented && rwPrefix === rawTok) sc += 30;
                        fieldTokenScore = Math.max(fieldTokenScore, sc);
                    }
                }
            }

            // 3. Khớp chuỗi con (Substring hoặc Compact substring: vd "7715" trong "0984997715", "615" trong "jkm615n", "6kw" trong "6 kw")
            if (fieldTokenScore === 0 && tok.length >= 3) {
                if (f.spaced.includes(tok) || f.clean.includes(tok)) {
                    if (tokIsAccented && !f.raw.includes(rawTok) && f.raw !== f.clean && f.idx >= 3) {
                        // Bỏ qua khớp chuỗi con lệch dấu ở trường mô tả dài
                    } else {
                        let sc = 30 * f.weight;
                        if (tokIsAccented && f.raw.includes(rawTok)) sc += 25;
                        fieldTokenScore = Math.max(fieldTokenScore, sc);
                    }
                } else if (f.compact.includes(tok.replace(/[^a-z0-9]/g, ''))) {
                    fieldTokenScore = Math.max(fieldTokenScore, 26 * f.weight);
                }
            }

            // 4. Khớp chữ cái viết tắt (Acronym: vd "nlx", "nlxmc", "mc" -> "NL Xanh Mạnh Cường")
            if (fieldTokenScore === 0 && tok.length >= 2 && f.idx <= 2 && f.acronyms.length > 0) {
                for (const ac of f.acronyms) {
                    if (ac === tok) {
                        fieldTokenScore = Math.max(fieldTokenScore, 55 * f.weight);
                    } else if (ac.startsWith(tok)) {
                        fieldTokenScore = Math.max(fieldTokenScore, 42 * f.weight);
                    } else if (tok.length >= 3 && ac.includes(tok)) {
                        fieldTokenScore = Math.max(fieldTokenScore, 30 * f.weight);
                    }
                }
            }

            bestTokenScore = Math.max(bestTokenScore, fieldTokenScore);
        }

        // 5. Chịu lỗi chính tả nhẹ (Typo / Fuzzy match: từ chữ cái >= 4 ký tự trên trường Tên/SKU chính)
        if (bestTokenScore === 0 && tok.length >= 4 && /^[a-z]+$/.test(tok)) {
            for (const f of rawFields) {
                if (f.idx > 1) continue;
                for (const w of f.words) {
                    if (w.length >= 4 && /^[a-z]+$/.test(w) && w[0] === tok[0]) {
                        if (window._isOneEditOrTransposition(tok, w)) {
                            bestTokenScore = Math.max(bestTokenScore, 14 * f.weight);
                        }
                    }
                }
            }
        }

        if (bestTokenScore === 0) {
            return compactDirectBonus > 0 ? Math.round(compactDirectBonus) : 0;
        }

        totalScore += bestTokenScore;
    }

    // Thưởng điểm khớp nguyên cụm (Phrase / Exact / Prefix bonus)
    for (const f of rawFields) {
        if (f.idx > 2) break;
        if (f.spaced === spacedQuery || f.clean === cleanQuery) {
            totalScore += 180 * f.weight;
            if (rawSpacedQuery !== spacedQuery && f.rawSpaced === rawSpacedQuery) totalScore += 65;
            break;
        } else if (cleanTokens.length > 1 && (f.spaced.startsWith(spacedQuery) || f.clean.startsWith(cleanQuery))) {
            totalScore += 95 * f.weight;
            if (rawSpacedQuery !== spacedQuery && f.rawSpaced.startsWith(rawSpacedQuery)) totalScore += 45;
            break;
        } else if (cleanTokens.length > 1 && (f.spaced.includes(spacedQuery) || f.clean.includes(cleanQuery))) {
            totalScore += 70 * f.weight;
            if (rawSpacedQuery !== spacedQuery && f.rawSpaced.includes(rawSpacedQuery)) totalScore += 35;
            break;
        }
    }

    return Math.round(totalScore > 0 ? totalScore : compactDirectBonus);
};

window.smartSearchMatch = function(targets, query) {
    if (!query || !String(query).trim()) return true;
    return window.smartSearchScore(targets, query) > 0;
};

window.smartSearchFilterAndSort = function(items, query, getTargetsFn, options = {}) {
    if (!Array.isArray(items)) return [];
    const q = String(query || '').trim();
    if (!q) {
        return options.limit ? items.slice(0, options.limit) : [...items];
    }

    const scored = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const targets = getTargetsFn(item);
        const baseScore = window.smartSearchScore(targets, q, options);
        if (baseScore > 0) {
            const extra = typeof options.boostFn === 'function' ? (Number(options.boostFn(item, baseScore)) || 0) : 0;
            scored.push({ item, score: baseScore + extra, idx: i });
        }
    }

    scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.idx - b.idx;
    });

    const result = scored.map(x => x.item);
    return options.limit ? result.slice(0, options.limit) : result;
};

window.smartSearchCustomerScore = function(c, query) {
    if (!c) return 0;
    const identityScore = window.smartSearchScore(
        [c.full_name, c.name, c.nickname, c.phone, c.customer_code, c.vat_company, c.company_name, c.vat_taxcode, c.tax_code],
        query
    );
    if (identityScore <= 0) {
        const addrScore = c.address ? window.smartSearchScore([c.address], query) : 0;
        return addrScore > 0 ? Math.min(45, Math.round(addrScore * 0.4)) : 0;
    }
    const tier = parseInt(c.tier || c.vip_level || c.customer_tier || 1, 10) || 1;
    // Chỉ cộng mạnh điểm VIP khi khớp rõ ràng vào Tên / SĐT / Mã KH (identityScore >= 40)
    const tierBoost = identityScore >= 40 ? (Math.max(0, tier - 1) * 38) : (Math.max(0, tier - 1) * 6);
    const hasPhoneBoost = (c.phone && String(c.phone).trim().length >= 8) ? 18 : 0;
    const hasActivityBoost = (Math.abs(parseFloat(c.current_debt || 0)) > 0 || parseFloat(c.total_sales || 0) > 0) ? 16 : 0;
    return identityScore + tierBoost + hasPhoneBoost + hasActivityBoost;
};

window.smartSearchProductScore = function(p, query) {
    if (!p) return 0;
    const primaryScore = window.smartSearchScore(
        [p.product_name || p.name, p.sku, p.category, p.brand, p.bin_location, p.accounting_name],
        query
    );
    const stock = (parseFloat(p.stock_qty || 0) + parseFloat(p.virtual_stock || 0));
    const stockBoost = stock > 0 ? 12 : 0;
    if (primaryScore > 0) {
        return primaryScore + stockBoost;
    }
    const descScore = p.description ? window.smartSearchScore([p.description], query) : 0;
    return descScore > 0 ? Math.min(50, Math.round(descScore * 0.45)) + (stock > 0 ? 4 : 0) : 0;
};

// ==========================================
// CHUẨN HÓA MÚI GIỜ VIỆT NAM (ASIA/HO_CHI_MINH - GMT+7) TOÀN HỆ THỐNG
// Tuân thủ 100% Nguyên Tắc Vàng: An toàn dữ liệu, không can thiệp CSDL.
// ==========================================
window.parseVietnamDate = function(timestamp) {
    if (!timestamp) return new Date();
    if (timestamp instanceof Date) return timestamp;
    let s = String(timestamp).trim();
    if (!s) return new Date();
    // Nếu là dạng 'YYYY-MM-DD HH:mm:ss' từ CSDL Postgres (múi giờ Asia/Ho_Chi_Minh +07:00), chuyển thành ISO +07:00
    if (s.includes(' ') && !s.includes('T')) {
        s = s.replace(' ', 'T');
    }
    if (!s.endsWith('Z') && !/[+-]\d{2}(:?\d{2})?$/.test(s)) {
        s += '+07:00';
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? new Date(timestamp) : d;
};

window.formatVietnamDateTime = function(timestamp, options = {}) {
    if (!timestamp) return '---';
    const d = window.parseVietnamDate(timestamp);
    if (isNaN(d.getTime())) return String(timestamp);
    const defaults = {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    };
    return new Intl.DateTimeFormat('vi-VN', { ...defaults, ...options }).format(d);
};

window.formatVietnamDate = function(timestamp) {
    if (!timestamp) return '---';
    const d = window.parseVietnamDate(timestamp);
    if (isNaN(d.getTime())) return String(timestamp);
    return new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(d);
};

window.formatVietnamTime = function(timestamp) {
    if (!timestamp) return '--:--';
    const d = window.parseVietnamDate(timestamp);
    if (isNaN(d.getTime())) return '--:--';
    return new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).format(d);
};

const ALL_SYSTEM_GROUPS = [
    { 
        group: 'Trí Tuệ Nhân Tạo & Điều Hành', 
        roles: ['*'], 
        items: [ 
            { id: 'ai-assistant', icon: 'fa-robot text-amber-400', title: 'Trợ Lý AI Thông Minh', desc: 'Đối thoại 2 chiều, tạo đơn, báo cáo CFO & tra cứu ERP' } 
        ] 
    },
    { 
        group: 'Truyền Thông & Workplace Nội Bộ', 
        roles: ['*'], 
        items: [ 
            { id: 'workplace', icon: 'fa-comments', title: 'Workplace & Trao Đổi', desc: 'Kênh phòng ban, nhóm phối hợp & chat 1-1' },
            { id: 'media-library', icon: 'fa-photo-film text-rose-400', title: 'Kho Media & Video', desc: 'Lưu trữ clip quảng cáo, video sản phẩm & ảnh công trình (tối đa 10GB/file)' }
        ] 
    },
    { 
        group: 'Tổng Quan & Hệ Thống', 
        roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'], 
        items: [ 
            { id: 'holding-hub', icon: 'fa-sitemap text-amber-400', title: 'Quản Lý Công Ty Con', desc: 'Tổng hợp Tập đoàn (Gia Lai, BMT...) & đồng bộ danh mục sản phẩm 1 chiều' },
            { id: 'admin-dash', icon: 'fa-chart-pie', title: 'Báo Cáo Doanh Thu', desc: 'KPI doanh thu, tăng trưởng & thống kê' }, 
            { id: 'business-health', icon: 'fa-heartbeat', title: 'Sức Khoẻ Doanh Nghiệp', desc: 'Báo cáo CFO, dòng tiền & tài chính' }, 
            { id: 'admin-products', icon: 'fa-solar-panel', title: 'Danh Mục Sản Phẩm', desc: 'Bảng giá, tấm pin & inverter' }, 
            { id: 'cost-price', icon: 'fa-lock-open text-red-500', title: 'Giá Vốn Sản Phẩm', desc: 'Quyền xem và chỉnh sửa giá vốn nhập hàng thiết bị (#admin-products)', noMenu: true }, 
            { id: 'admin-approve', icon: 'fa-check-double', title: 'Duyệt Báo Giá', desc: 'Phê duyệt giá bán & chiết khấu sale' }, 
            { id: 'vattusolar-admin', icon: 'fa-globe text-emerald-400', title: 'Quản Trị VattuSolar.com', desc: 'Quản lý danh mục sản phẩm & cổng API bảo mật cho web quảng cáo vattusolar.com' },
            { id: 'settings', icon: 'fa-cogs', title: 'Cài Đặt Hệ Thống', desc: 'Cấu hình công ty, kho & phân quyền' }, 
            { id: 'admin-users', icon: 'fa-user-shield', title: 'Quản Lý Tài Khoản (RBAC)', desc: 'Tài khoản nhân viên, mật khẩu & quyền' }, 
            { id: 'security-center', icon: 'fa-shield-halved', title: 'Trung Tâm Bảo Mật', desc: 'Nhật ký đăng nhập, IP lạ & cảnh báo tấn công' },
            { id: 'trash-bin', icon: 'fa-trash-can-arrow-up text-rose-400', title: 'Thùng Rác Duyệt Xóa (2 Lớp)', desc: 'Giám đốc duyệt xóa vĩnh viễn một lượt hoặc khôi phục Sản phẩm, Đơn hàng, PO, KH, BOQ, Thu/Chi, Dự án & Hồ sơ' } 
        ] 
    },
    { 
        group: 'Bán Hàng & CRM', 
        roles: ['ADMIN', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN', 'KE_TOAN', 'KE_TOAN_TRUONG', 'THU_MUA', 'NHAN_VIEN_KHO', 'WAREHOUSE', 'KY_THUAT'], 
        items: [ 
            { id: 'branch-pos', icon: 'fa-qrcode text-emerald-400', title: 'Lên Đơn Chi Nhánh (QR)', desc: 'Bán hàng chi nhánh siêu dễ bằng quét mã QR & in tem QR (giá mức 1–4)' },
            { id: 'price-list', icon: 'fa-tags text-amber-400', title: 'Bảng Giá & Xuất PDF AI', desc: 'Tra cứu bảng giá 6 cấp & thiết kế xuất PDF bảng giá bằng AI' },
            { id: 'zalo-crm', icon: 'fa-comments text-amber-400', title: 'Zalo Bán Hàng & CSKH', desc: 'Quản lý đa Zalo cá nhân, chat khách hàng & nhắc nợ tự động' },
            { id: 'fb-fanpage', icon: 'fa-brands fa-facebook-f text-sky-400', title: 'Facebook Fanpage & CSKH', desc: 'Gộp Inbox & Bình luận đa Fanpage, ẩn SĐT chống cướp khách & tự đẩy CRM' },
            { id: 'sale-crm', icon: 'fa-users', title: 'Khách Hàng (CRM)', desc: 'Quản lý thông tin & lịch sử khách hàng' }, 
            { id: 'portal-accounts', icon: 'fa-user-check', title: 'Duyệt Tài Khoản Portal', desc: 'Duyệt khách đăng ký cổng giá sỉ & gắn hồ sơ CRM' }, 
            { id: 'portal-settings', icon: 'fa-sliders', title: 'Cấu Hình Cổng Khách Hàng', desc: 'Hotline, chân trang footer, VietQR & banner shop' },
            { id: 'vattusolar-admin', icon: 'fa-globe text-emerald-400', title: 'Quản Trị VattuSolar.com', desc: 'Quản lý danh mục sản phẩm & cổng API bảo mật cho web quảng cáo vattusolar.com' },
            { id: 'sale-orders', icon: 'fa-shopping-cart', title: 'Tạo Đơn Hàng', desc: 'Lập đơn bán buôn & bán sỉ' }, 
            { id: 'order-history', icon: 'fa-receipt', title: 'Quản Lý Đơn Hàng', desc: 'Theo dõi tiến độ đơn hàng' }, 
            { id: 'return-orders', icon: 'fa-boxes', title: 'Kho QC & Trả Hàng', desc: 'Quản lý hàng lỗi & đổi trả' }, 
            { id: 'sale-boq', icon: 'fa-file-invoice-dollar', title: 'Báo Giá Dự Án (BOQ)', desc: 'Công cụ tính toán công suất & giá BOQ' }, 
            { id: 'boq-list', icon: 'fa-history', title: 'Danh Sách BOQ', desc: 'Lưu trữ & tra cứu hồ sơ BOQ' },
            { id: 'admin-boq-combos', icon: 'fa-wand-magic-sparkles text-amber-400', title: 'Mẫu Combo BOQ & Hàng Hot', desc: 'Cài đặt mẫu báo giá Hybrid, Bơm nước, Combo 5-10 năm & Hàng Hot sẵn kho' } 
        ] 
    },
    { 
        group: 'Thu Mua & Vật Tư', 
        roles: ['ADMIN', 'THU_MUA'], 
        items: [ 
            { id: 'suppliers', icon: 'fa-building', title: 'Quản Lý Nhà Cung Cấp', desc: 'Danh bạ NCC & điều khoản nhập' }, 
            { id: 'import-orders', icon: 'fa-ship', title: 'Đơn Nhập Khẩu', desc: 'Tiến độ tàu hàng, container quốc tế' }, 
            { id: 'purchases', icon: 'fa-shopping-cart', title: 'Mua Hàng', desc: 'Phiếu yêu cầu & mua hàng nội địa' }, 
            { id: 'procurement-inventory', icon: 'fa-warehouse', title: 'Tồn Kho & Giá Vốn', desc: 'Lượng tồn kho & giá vốn nhập' } 
        ] 
    },
    { 
        group: 'Kho Vận & Đóng Gói (WMS)', 
        roles: ['ADMIN', 'NHAN_VIEN_KHO', 'WAREHOUSE'], 
        items: [ 
            { id: 'inventory-dash', icon: 'fa-boxes', title: 'Sơ Đồ Tồn Kho', desc: 'Sơ đồ vị trí kệ hàng & tồn kho' }, 
            { id: 'warehouse-in', icon: 'fa-box-open', title: 'Lệnh Nhập Kho', desc: 'Tạo & xác nhận phiếu nhập kho' }, 
            { id: 'warehouse-out', icon: 'fa-dolly', title: 'Lệnh Xuất & Đóng Gói', desc: 'Tạo lệnh xuất kho giao hàng' } 
        ] 
    },
    { 
        group: 'Kỹ Thuật & Thi Công', 
        roles: ['ADMIN', 'BAO_HANH', 'KY_THUAT', 'TECH', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'WAREHOUSE', 'THU_MUA'], 
        items: [ 
            { id: 'warranty-hub', icon: 'fa-screwdriver-wrench text-orange-400', title: 'Trung Tâm Xử Lý Bảo Hành', desc: 'Bảng xử lý bảo hành kỹ thuật, phân công KTV & tỷ lệ lỗi / bán ra' },
            { id: 'warranty-list', icon: 'fa-barcode', title: 'Quản Lý Mã Serial', desc: 'Tra cứu serial pin & inverter' },
            { id: 'project-list', icon: 'fa-folder-open', title: 'Lưu Trữ Hồ Sơ Dự Án', desc: 'Hồ sơ kỹ thuật, bản vẽ CAD' }, 
            { id: 'om-schedule', icon: 'fa-tools', title: 'Lịch Bảo Trì O&M', desc: 'Lập lịch bảo dưỡng định kỳ solar' }
        ] 
    },
    { 
        group: 'Quản Lý Dự Án', 
        roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN', 'KY_THUAT', 'TECH', 'NHA_THAU_THI_CONG', 'THAU_THI_CONG', 'NHA_THAU_GIAM_SAT', 'GIAM_SAT', 'NHA_CUNG_CAP', 'SUPPLIER'], 
        items: [ 
            { id: 'project-contractors', icon: 'fa-project-diagram', title: 'Quản Lý Dự Án', desc: 'Tiến độ 5 bước, thu chi công trình, vật tư & nghiệm thu' }, 
            { id: 'contractor-teams', icon: 'fa-user-shield', title: 'Danh Bạ Đội Thầu', desc: 'Danh sách đội thi công & giám sát ngoài (tùy chọn)' }, 
            { id: 'marketplace', icon: 'fa-gavel', title: 'Sàn Đấu Thầu', desc: 'Đăng tin mời thầu & xem báo giá từ đội thầu ngoài' },
            { id: 'contractor-portal', icon: 'fa-clipboard-check', title: 'Dự Án Nhận & Nghiệm Thu', desc: 'Gửi báo cáo tiến độ, hình ảnh thi công', contractorOnly: true },
            { id: 'contractor-my-profile', icon: 'fa-id-card', title: 'Hồ Sơ Năng Lực', desc: 'Hồ sơ năng lực nhà thầu', contractorOnly: true }
        ] 
    },
    { 
        group: 'Nhân Sự & Tiền Lương', 
        roles: ['ADMIN', 'KE_TOAN', 'HR', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN'], 
        items: [ 
            { id: 'my-hub', icon: 'fa-user-astronaut', title: 'Trang Cá Nhân Của Tôi', desc: 'Lương, hoa hồng, chấm công, phép & đơn từ của tôi' }, 
            { id: 'hr-employees', icon: 'fa-id-badge', title: 'Hồ Sơ Nhân Sự', desc: 'Hồ sơ nhân viên & hợp đồng' }, 
            { id: 'attendance-manager', icon: 'fa-fingerprint', title: 'Chấm Công & Thưởng Phạt', desc: 'Quét vân tay, đi trễ, chuyên cần' }, 
            { id: 'sales-commissions', icon: 'fa-hand-holding-usd', title: 'Hoa Hồng & Doanh Số', desc: 'Chốt hoa hồng theo kỳ lương & đẩy chi trả' }, 
            { id: 'debt-kpi', icon: 'fa-medal', title: 'KPI Thu Nợ & Thưởng Phạt', desc: 'Đánh giá KPI thu hồi công nợ' }, 
            { id: 'payroll-manager', icon: 'fa-file-invoice-dollar', title: 'Bảng Lương & Chi Trả', desc: 'Bảng lương tháng & bảo hiểm' } 
        ] 
    },
    { 
        group: 'Vốn & Khoản Vay (CFO)', 
        roles: ['ADMIN', 'KE_TOAN'], 
        items: [ 
            { id: 'finance-loans', icon: 'fa-university', title: 'Vay & Lãi Vay Ngân Hàng', desc: 'Khế ước vay, lịch trả nợ' }, 
            { id: 'finance-capital', icon: 'fa-chart-pie', title: 'Cơ Cấu Nguồn Vốn & Cổ Đông', desc: 'Vốn điều lệ, cổ phần cổ đông' } 
        ] 
    },
    { 
        group: 'Kế Toán & Tài Chính', 
        roles: ['ADMIN', 'KE_TOAN'], 
        items: [ 
            { id: 'accounting-vault', icon: 'fa-vault', title: 'Két Sắt Hồ Sơ & Thuế', desc: 'Kho tài liệu quyết toán thuế' }, 
            { id: 'accounting-cashbook', icon: 'fa-book-journal-whills', title: 'Sổ Quỹ (Thu & Chi)', desc: 'Lưu lại các giao dịch thu và chi tiền mặt / NH' }, 
            { id: 'accounting-bank-recon', icon: 'fa-building-columns', title: 'So Khớp Dòng Tiền & Sao Kê NH', desc: 'Tải Sổ phụ PDF/Excel • So khớp trả NCC (331) & Thu tiền chưa xuất HĐ VAT' }, 
            { id: 'accounting-inventory-156', icon: 'fa-boxes-stacked', title: 'Tồn Kho Kế Toán (TK 1561)', desc: 'Nạp Sổ S08-DN • Đối chiếu kho thực tế ERP, gộp mã trùng & giảm tồn ảo' }, 
            { id: 'expense-book', icon: 'fa-receipt', title: 'Sổ Chi (Chi Phí Công Ty)', desc: 'Ghi nhận chi phí, tính toán chi phí công ty & OPEX' }, 
            { id: 'debt-book', icon: 'fa-book-bookmark', title: 'Sổ Nợ (Giao Dịch Nhanh)', desc: 'Ghi nhận cọc, thu chi nhanh, nợ khách hàng' },
            { id: 'accounting-cash', icon: 'fa-wallet', title: 'Công Nợ Phải Thu (131)', desc: 'Theo dõi nợ khách hàng' }, 
            { id: 'accounting-payments', icon: 'fa-file-invoice-dollar', title: 'Phải Trả NCC & UNC (331)', desc: 'Lệnh chi tiền & UNC nhà cung cấp' }, 
            { id: 'contract-billing', icon: 'fa-file-contract', title: 'Hợp Đồng & Thanh Toán', desc: 'Soạn thảo & ký hợp đồng online' }, 
            { id: 'accounting-vat', icon: 'fa-file-invoice', title: 'Quản Lý Hóa Đơn Điện Tử Bán Hàng', desc: 'Hóa đơn điện tử bán ra VAT e-Invoice' }, 
            { id: 'accounting-input-vat', icon: 'fa-file-import', title: 'Quản Lý Hóa Đơn Đầu Vào', desc: 'Kéo HĐĐT từ Tổng cục Thuế • Liên kết PO & Tờ khai Nhập khẩu' }, 
            { id: 'accounting-tax', icon: 'fa-file-excel', title: 'Báo Cáo Thuế (HTKK)', desc: 'Kết xuất dữ liệu thuế HTKK' } 
        ] 
    }
];

const DEFAULT_ROLE_PERMISSIONS = {
    'ADMIN': { '*': 'EDIT' },
    'SUPER_ADMIN': { '*': 'EDIT' },
    'GIAM_DOC': { '*': 'EDIT' },
    'SALE_ADMIN': {
        'admin-products': 'EDIT',
        'branch-pos': 'EDIT',
        'price-list': 'EDIT',
        'cost-price': 'EDIT',
        'zalo-crm': 'EDIT',
        'fb-fanpage': 'EDIT',
        'sale-crm': 'EDIT',
        'portal-accounts': 'EDIT',
        'portal-settings': 'EDIT',
        'vattusolar-admin': 'EDIT',
        'sale-orders': 'EDIT',
        'order-history': 'EDIT',
        'debt-book': 'EDIT',
        'expense-book': 'VIEW',
        'return-orders': 'EDIT',
        'sales-commissions': 'EDIT',
        'sale-boq': 'EDIT',
        'sale-boq-hybrid': 'EDIT',
        'sale-boq-ongrid': 'EDIT',
        'sale-boq-offgrid': 'EDIT',
        'sale-boq-pump': 'EDIT',
        'boq-list': 'EDIT',
        'admin-boq-combos': 'EDIT',
        'admin-approve': 'EDIT',
        'inventory-dash': 'VIEW',
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'project-contractors': 'EDIT'
    },
    'SALE': {
        'admin-products': 'VIEW', // Nhân viên kinh doanh: Chỉ Xem sản phẩm (không sửa/xóa được)
        'branch-pos': 'EDIT',     // Lên đơn chi nhánh quét mã QR (giới hạn mức giá 1–4)
        'price-list': 'EDIT',     // Tra cứu bảng giá 6 cấp & xuất PDF AI gửi khách
        'cost-price': 'NONE',     // Mặc định không xem giá vốn, trừ khi được Admin phân quyền riêng
        'zalo-crm': 'EDIT',
        'fb-fanpage': 'EDIT',
        'sale-crm': 'EDIT',
        'sale-orders': 'EDIT',
        'order-history': 'EDIT',
        'debt-book': 'EDIT',
        'return-orders': 'EDIT',
        'sales-commissions': 'VIEW',
        'sale-boq': 'EDIT',
        'sale-boq-hybrid': 'EDIT',
        'sale-boq-ongrid': 'EDIT',
        'sale-boq-offgrid': 'EDIT',
        'sale-boq-pump': 'EDIT',
        'boq-list': 'EDIT',
        'admin-boq-combos': 'VIEW',
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT'
    },
    'SALES': {
        'admin-products': 'VIEW',
        'branch-pos': 'EDIT',
        'price-list': 'EDIT',
        'cost-price': 'NONE',
        'zalo-crm': 'EDIT',
        'fb-fanpage': 'EDIT',
        'sale-crm': 'EDIT',
        'sale-orders': 'EDIT',
        'order-history': 'EDIT',
        'debt-book': 'EDIT',
        'return-orders': 'EDIT',
        'sales-commissions': 'VIEW',
        'sale-boq': 'EDIT',
        'sale-boq-hybrid': 'EDIT',
        'sale-boq-ongrid': 'EDIT',
        'sale-boq-offgrid': 'EDIT',
        'sale-boq-pump': 'EDIT',
        'boq-list': 'EDIT',
        'admin-boq-combos': 'VIEW',
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT'
    },
    'THU_MUA': {
        'admin-products': 'EDIT',
        'price-list': 'EDIT',
        'cost-price': 'EDIT',
        'suppliers': 'EDIT',
        'import-orders': 'EDIT',
        'purchases': 'EDIT',
        'procurement-inventory': 'EDIT',
        'marketplace': 'EDIT'
    },
    'NHAN_VIEN_KHO': {
        'admin-products': 'VIEW',
        'branch-pos': 'EDIT',
        'price-list': 'EDIT',
        'cost-price': 'VIEW',
        'inventory-dash': 'EDIT',
        'warehouse-in': 'EDIT',
        'warehouse-out': 'EDIT',
        'return-orders': 'EDIT'
    },
    'WAREHOUSE': {
        'admin-products': 'VIEW',
        'branch-pos': 'EDIT',
        'cost-price': 'VIEW',
        'inventory-dash': 'EDIT',
        'warehouse-in': 'EDIT',
        'warehouse-out': 'EDIT',
        'return-orders': 'EDIT'
    },
    'KE_TOAN_TRUONG': {
        'admin-products': 'VIEW',
        'price-list': 'EDIT',
        'cost-price': 'EDIT',
        'zalo-crm': 'EDIT',
        'fb-fanpage': 'EDIT',
        'accounting-vault': 'EDIT',
        'accounting-cashbook': 'EDIT',
        'accounting-bank-recon': 'EDIT',
        'accounting-inventory-156': 'EDIT',
        'expense-book': 'EDIT',
        'debt-book': 'EDIT',
        'accounting-cash': 'EDIT',
        'accounting-payments': 'EDIT',
        'contract-billing': 'EDIT',
        'accounting-vat': 'EDIT',
        'accounting-input-vat': 'EDIT',
        'accounting-tax': 'EDIT',
        'business-health': 'EDIT',
        'hr-employees': 'EDIT',
        'attendance-manager': 'EDIT',
        'sales-commissions': 'EDIT',
        'debt-kpi': 'EDIT',
        'payroll-manager': 'EDIT',
        'finance-loans': 'EDIT',
        'finance-capital': 'EDIT'
    },
    'KE_TOAN': {
        'admin-products': 'VIEW',
        'price-list': 'EDIT',
        'zalo-crm': 'EDIT',
        'fb-fanpage': 'EDIT',
        'accounting-vault': 'EDIT',
        'accounting-cashbook': 'EDIT',
        'accounting-bank-recon': 'EDIT',
        'accounting-inventory-156': 'EDIT',
        'expense-book': 'EDIT',
        'debt-book': 'EDIT',
        'accounting-cash': 'EDIT',
        'accounting-payments': 'EDIT',
        'contract-billing': 'EDIT',
        'accounting-vat': 'EDIT',
        'accounting-input-vat': 'EDIT',
        'accounting-tax': 'EDIT',
        'business-health': 'EDIT',
        'hr-employees': 'EDIT',
        'attendance-manager': 'EDIT',
        'sales-commissions': 'EDIT',
        'debt-kpi': 'EDIT',
        'payroll-manager': 'EDIT',
        'finance-loans': 'EDIT',
        'finance-capital': 'EDIT'
    },
    'KY_THUAT': {
        'admin-products': 'VIEW',
        'price-list': 'EDIT',
        'project-list': 'EDIT',
        'om-schedule': 'EDIT',
        'warranty-hub': 'EDIT',
        'warranty-list': 'EDIT'
    },
    'TECH': {
        'admin-products': 'VIEW',
        'project-list': 'EDIT',
        'om-schedule': 'EDIT',
        'warranty-hub': 'EDIT',
        'warranty-list': 'EDIT'
    },
    'BAO_HANH': {
        'admin-products': 'VIEW',
        'project-list': 'EDIT',
        'om-schedule': 'EDIT',
        'warranty-hub': 'EDIT',
        'warranty-list': 'EDIT'
    },
    'HR': {
        'hr-employees': 'EDIT',
        'attendance-manager': 'EDIT',
        'payroll-manager': 'EDIT',
        'debt-kpi': 'EDIT',
        'sales-commissions': 'VIEW'
    },
    'NHA_THAU_THI_CONG': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    },
    'THAU_THI_CONG': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    },
    'NHA_THAU_GIAM_SAT': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    },
    'GIAM_SAT': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    },
    'NHA_CUNG_CAP': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    },
    'SUPPLIER': {
        'marketplace': 'EDIT',
        'bidding-marketplace': 'EDIT',
        'contractor-portal': 'EDIT',
        'contractor-my-profile': 'EDIT'
    }
};

window.ALL_SYSTEM_GROUPS = ALL_SYSTEM_GROUPS;
window.DEFAULT_ROLE_PERMISSIONS = DEFAULT_ROLE_PERMISSIONS;
const baseMenus = ALL_SYSTEM_GROUPS;

// Cấu hình phím tắt thanh điều hướng Mobile Bottom Tab Bar theo từng Vai Trò
// NGUYÊN TẮC VÀNG: Workplace LUÔN LUÔN đứng đầu tiên (Index 0) cho tất cả tài khoản vì tác tác liên tục
const roleBottomNavs = {
    'ADMIN': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'admin-dash', icon: 'fa-chart-pie', label: 'Báo Cáo' },
        { id: 'sale-orders', icon: 'fa-cart-plus', label: 'Bán Hàng' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Tồn Kho' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'SUPER_ADMIN': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'admin-dash', icon: 'fa-chart-pie', label: 'Báo Cáo' },
        { id: 'sale-orders', icon: 'fa-cart-plus', label: 'Bán Hàng' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Tồn Kho' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'GIAM_DOC': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'admin-dash', icon: 'fa-chart-pie', label: 'Báo Cáo' },
        { id: 'sale-orders', icon: 'fa-cart-plus', label: 'Bán Hàng' },
        { id: 'business-health', icon: 'fa-heartbeat', label: 'Tài Chính' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'SALE': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'sale-orders', icon: 'fa-cart-plus', label: 'Tạo Đơn' },
        { id: 'sale-crm', icon: 'fa-users', label: 'Khách CRM' },
        { id: 'sale-boq', icon: 'fa-file-invoice-dollar', label: 'Báo Giá' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'SALES': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'sale-orders', icon: 'fa-cart-plus', label: 'Tạo Đơn' },
        { id: 'sale-crm', icon: 'fa-users', label: 'Khách CRM' },
        { id: 'sale-boq', icon: 'fa-file-invoice-dollar', label: 'Báo Giá' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'TRUONG_PHONG_KD': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'sale-crm', icon: 'fa-users', label: 'Khách CRM' },
        { id: 'sales-commissions', icon: 'fa-hand-holding-usd', label: 'Hoa Hồng Đội' },
        { id: 'sale-boq', icon: 'fa-file-invoice-dollar', label: 'Báo Giá' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'SALE_LEAD': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'sale-crm', icon: 'fa-users', label: 'Khách CRM' },
        { id: 'sales-commissions', icon: 'fa-hand-holding-usd', label: 'Hoa Hồng Đội' },
        { id: 'sale-boq', icon: 'fa-file-invoice-dollar', label: 'Báo Giá' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'SALE_ADMIN': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'sale-crm', icon: 'fa-users', label: 'Khách CRM' },
        { id: 'admin-approve', icon: 'fa-check-double', label: 'Duyệt Giá' },
        { id: 'order-history', icon: 'fa-receipt', label: 'Đơn Hàng' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'NHA_THAU_THI_CONG': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'THAU_THI_CONG': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'NHA_THAU_GIAM_SAT': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'GIAM_SAT': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'NHA_CUNG_CAP': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'SUPPLIER': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'marketplace', icon: 'fa-gavel', label: 'Sàn Thầu' },
        { id: 'contractor-portal', icon: 'fa-clipboard-check', label: 'Dự Án Nhận' },
        { id: 'contractor-my-profile', icon: 'fa-id-card', label: 'Hồ Sơ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'THU_MUA': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'suppliers', icon: 'fa-building', label: 'Nhà Cung Cấp' },
        { id: 'procurement-inventory', icon: 'fa-warehouse', label: 'Tồn Kho' },
        { id: 'purchases', icon: 'fa-shopping-cart', label: 'Mua Hàng' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'NHAN_VIEN_KHO': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Sơ Đồ Kho' },
        { id: 'warehouse-in', icon: 'fa-box-open', label: 'Lệnh Nhập' },
        { id: 'warehouse-out', icon: 'fa-dolly', label: 'Lệnh Xuất' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'WAREHOUSE': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Sơ Đồ Kho' },
        { id: 'warehouse-in', icon: 'fa-box-open', label: 'Lệnh Nhập' },
        { id: 'warehouse-out', icon: 'fa-dolly', label: 'Lệnh Xuất' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'THU_KHO': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Sơ Đồ Kho' },
        { id: 'warehouse-in', icon: 'fa-box-open', label: 'Lệnh Nhập' },
        { id: 'warehouse-out', icon: 'fa-dolly', label: 'Lệnh Xuất' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'KHO': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Sơ Đồ Kho' },
        { id: 'warehouse-in', icon: 'fa-box-open', label: 'Lệnh Nhập' },
        { id: 'warehouse-out', icon: 'fa-dolly', label: 'Lệnh Xuất' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'QUAN_LY_KHO': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'inventory-dash', icon: 'fa-boxes', label: 'Sơ Đồ Kho' },
        { id: 'warehouse-in', icon: 'fa-box-open', label: 'Lệnh Nhập' },
        { id: 'warehouse-out', icon: 'fa-dolly', label: 'Lệnh Xuất' },
        { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' }
    ],
    'KE_TOAN_TRUONG': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'contract-billing', icon: 'fa-file-signature', label: 'Hợp Đồng' },
        { id: 'accounting-cashbook', icon: 'fa-book-journal-whills', label: 'Sổ Quỹ' },
        { id: 'debt-book', icon: 'fa-book-bookmark', label: 'Sổ Nợ' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'KE_TOAN': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'accounting-cashbook', icon: 'fa-book-journal-whills', label: 'Sổ Quỹ' },
        { id: 'debt-book', icon: 'fa-book-bookmark', label: 'Sổ Nợ' },
        { id: 'accounting-cash', icon: 'fa-wallet', label: 'Công Nợ 131' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'KY_THUAT': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'warranty-hub', icon: 'fa-screwdriver-wrench', label: 'Xử Lý BH' },
        { id: 'om-schedule', icon: 'fa-tools', label: 'Lịch O&M' },
        { id: 'warranty-list', icon: 'fa-barcode', label: 'Mã Serial' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'TECH': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'warranty-hub', icon: 'fa-screwdriver-wrench', label: 'Xử Lý BH' },
        { id: 'om-schedule', icon: 'fa-tools', label: 'Lịch O&M' },
        { id: 'warranty-list', icon: 'fa-barcode', label: 'Mã Serial' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ],
    'BAO_HANH': [
        { id: 'workplace', icon: 'fa-comments', label: 'Workplace' },
        { id: 'warranty-hub', icon: 'fa-screwdriver-wrench', label: 'Xử Lý BH' },
        { id: 'om-schedule', icon: 'fa-tools', label: 'Lịch O&M' },
        { id: 'warranty-list', icon: 'fa-barcode', label: 'Mã Serial' },
        { id: '__more__', icon: 'fa-bars', label: 'Menu' }
    ]
};

// Bản đồ liên kết phân hệ con và phân hệ cha (Sub-module to Parent mapping)
const SUB_MODULE_MAP = {
    // 1. Phân hệ Báo Giá BOQ & các loại báo giá chi tiết
    'sale-boq-hybrid': 'sale-boq',
    'sale-boq-ongrid': 'sale-boq',
    'sale-boq-offgrid': 'sale-boq',
    'sale-boq-pump': 'sale-boq',
    'admin-boq-combos': 'sale-boq',
    
    // 2. Bán hàng & Đơn hàng
    'pos': 'sale-orders',
    'admin-orders': 'sale-orders',
    'orders': 'order-history',
    'order-management': 'order-history',
    'order-history-backup': 'order-history',
    'sale-history': 'order-history',
    
    // 3. CRM & Khách hàng
    'admin-crm': 'sale-crm',
    'customer-crm.module': 'sale-crm',
    'customer-profile.module': 'sale-crm',
    
    // 4. Quản lý dự án, nhà thầu & thi công
    'contractor-active': 'project-contractors',
    'contractor-bidding': 'project-contractors',
    'contractor-eval': 'project-contractors',
    'contractor-handover': 'project-contractors',
    'contractor-payout': 'project-contractors',
    'contractor-progress': 'project-contractors',
    'construction-management': 'project-contractors',
    
    // 5. Cổng nghiệm thu nhà thầu
    'supervisor-evaluation': 'contractor-portal',
    
    // 6. Thu mua & Nhà cung cấp
    'supplier-bom-requests': 'suppliers',
    'supplier-products': 'suppliers',
    'supplier-quotes': 'suppliers',

    // 7. Kỹ thuật & Bảo hành (kế thừa quyền warranty-list nếu chưa phân riêng)
    'warranty-hub': 'warranty-list'
};
window.SUB_MODULE_MAP = SUB_MODULE_MAP;

function getModulePermission(moduleId, user = null) {
    if (!user) {
        try {
            const uStr = localStorage.getItem('sungo_user');
            user = uStr ? JSON.parse(uStr) : null;
        } catch(e) {}
    }
    if (!user) return 'NONE';
    const role = String(user.role || 'GUEST').toUpperCase().trim();
    if (['SUPER_ADMIN', 'ADMIN', 'GIAM_DOC', 'GIÁM ĐỐC', 'QUẢN TRỊ VIÊN'].includes(role)) return 'EDIT';

    const parentModuleId = SUB_MODULE_MAP[moduleId] || null;

    // 1. Kiểm tra quyền ghi đè riêng cho nhân viên (custom_modules hoặc custom_permissions) TRƯỚC TIÊN
    const customMods = user.custom_modules || user.custom_permissions;
    if (customMods) {
        if (typeof customMods === 'object' && !Array.isArray(customMods)) {
            if (customMods[moduleId]) return customMods[moduleId];
            if (parentModuleId && customMods[parentModuleId]) return customMods[parentModuleId];
        } else if (Array.isArray(customMods)) {
            for (let m of customMods) {
                if (m === `${moduleId}:NONE` || (parentModuleId && m === `${parentModuleId}:NONE`)) return 'NONE';
                if (m === `${moduleId}:EDIT` || m === moduleId || (parentModuleId && (m === `${parentModuleId}:EDIT` || m === parentModuleId))) return 'EDIT';
                if (m === `${moduleId}:VIEW` || (parentModuleId && m === `${parentModuleId}:VIEW`)) return 'VIEW';
            }
        }
    }

    if (moduleId === 'workplace' || moduleId === 'ai-assistant' || moduleId === 'my-hub' || moduleId === 'media-library') return 'EDIT'; // Mặc định cho nhân viên nội bộ (nếu không bị khóa :NONE hoặc :VIEW)

    // 2. Kiểm tra quyền theo Vai trò (Role permissions)
    const permsMap = window.__rolePermissions || {};
    let rolePerms = permsMap[role] || permsMap[user.role];
    if (!rolePerms) {
        const uRole = (role === 'KY_THUAT' || role === 'TECH' || role === 'BAO_HANH') ? 'KY_THUAT' : role;
        rolePerms = DEFAULT_ROLE_PERMISSIONS[uRole] || DEFAULT_ROLE_PERMISSIONS[user.role] || {};
    }

    if (Array.isArray(rolePerms)) {
        if (rolePerms.includes('*') || rolePerms.includes('all')) return 'EDIT';
        for (let m of rolePerms) {
            if (m === `${moduleId}:EDIT` || m === moduleId || (parentModuleId && (m === `${parentModuleId}:EDIT` || m === parentModuleId))) return 'EDIT';
            if (m === `${moduleId}:VIEW` || (parentModuleId && m === `${parentModuleId}:VIEW`)) return 'VIEW';
        }
    } else if (typeof rolePerms === 'object') {
        if (rolePerms['*'] === 'EDIT' || rolePerms['*'] === 'VIEW') return rolePerms['*'];
        if (rolePerms['*']) return 'EDIT';
        if (rolePerms[moduleId]) return rolePerms[moduleId];
        if (parentModuleId && rolePerms[parentModuleId]) return rolePerms[parentModuleId];
    }

    return 'NONE';
}
window.getModulePermission = getModulePermission;

function canEditModule(moduleId, user = null) {
    return getModulePermission(moduleId, user) === 'EDIT';
}
window.canEditModule = canEditModule;

function canViewModule(moduleId, user = null) {
    return getModulePermission(moduleId, user) !== 'NONE';
}
window.canViewModule = canViewModule;

function isModuleAllowed(moduleId, user = null) {
    return canViewModule(moduleId, user);
}
window.isModuleAllowed = isModuleAllowed;

// Danh sách module ĐỘC QUYỀN HỘI SỞ (tự động ẩn & khóa hoàn toàn khi đang ở Công ty con / Chi nhánh / CTV)
window.ALL_SYSTEM_GROUPS = ALL_SYSTEM_GROUPS;
window.HQ_ONLY_MODULES = [
    'holding-hub',
    'admin-products',
    'vattusolar-admin',
    'portal-accounts',
    'portal-settings',
    'security-center',
    'open-api-admin',
    'business-health',
    'capital-management',
    'loans-management',
    'cost-price',
    'department-kpi',
    'debt-kpi'
];

// Các module đã tắt hoàn toàn trên toàn hệ thống (cả Hội sở & Chi nhánh)
window.SYSTEM_DISABLED_MODULES = ['ai-assistant'];

window.isModuleHiddenForActiveCompany = function(moduleId) {
    if (!moduleId) return false;
    if (window.SYSTEM_DISABLED_MODULES.includes(moduleId)) return true;
    const activeComp = (window.SungoWorkspace && window.SungoWorkspace.activeCompany) || window.__sungoCompany || null;
    const activeCode = String(
        (activeComp && activeComp.code) ||
        localStorage.getItem('sungo_active_company') ||
        'HQ'
    ).toUpperCase().trim();
    const isSub = (activeComp && activeComp.is_subsidiary) || (activeCode && activeCode !== 'HQ');
    if (!isSub) return false;
    if (window.HQ_ONLY_MODULES.includes(moduleId)) return true;
    const disabled = Array.isArray(activeComp && activeComp.disabled_modules) ? activeComp.disabled_modules : [];
    return disabled.includes(moduleId);
};

function getMenuForRole(role, customModules = [], dynamicRolePerms = null) { 
    const isAdmin = role === 'SUPER_ADMIN' || role === 'ADMIN' || role === 'GIAM_DOC';
    const isExternalContractor = ['NHA_THAU_THI_CONG', 'THAU_THI_CONG', 'NHA_THAU_GIAM_SAT', 'GIAM_SAT', 'NHA_CUNG_CAP', 'SUPPLIER'].includes(String(role || '').toUpperCase().trim());
    if (isAdmin) {
        return ALL_SYSTEM_GROUPS.map(group => ({
            ...group,
            items: group.items.filter(item => !item.noMenu && !item.contractorOnly && !window.isModuleHiddenForActiveCompany(item.id))
        })).filter(g => g.items.length > 0);
    }
    
    const dummyUser = { role: role, custom_modules: customModules };

    // Lọc các nhóm menu theo danh sách được phép + ẩn module bị tắt theo chi nhánh
    const visibleGroups = [];
    ALL_SYSTEM_GROUPS.forEach(group => {
        const allowedItems = group.items.filter(item =>
            !item.noMenu &&
            (!item.contractorOnly || isExternalContractor) &&
            !window.isModuleHiddenForActiveCompany(item.id) &&
            isModuleAllowed(item.id, dummyUser)
        );
        if (allowedItems.length > 0) {
            visibleGroups.push({
                group: group.group,
                roles: group.roles,
                items: allowedItems
            });
        }
    });

    return visibleGroups;
}
window.getMenuForRole = getMenuForRole;

// --- CHUẨN HÓA THÔNG TIN MẶC ĐỊNH THEO CÔNG TY / CHI NHÁNH ĐANG CHỌN ---
window.getActiveCompanyDefaults = function(settingsData = null, sysKey = null) {
    const d = (settingsData && typeof settingsData === 'object') ? settingsData : {};
    const wsComp = (window.SungoWorkspace && window.SungoWorkspace.activeCompany) || window.__sungoCompany || d._company || {};
    const code = String(
        wsComp.code ||
        (d._company && d._company.code) ||
        localStorage.getItem('sungo_active_company') ||
        'HQ'
    ).toUpperCase().trim();
    const isHq = code === 'HQ' || wsComp.is_hq === true;

    const systemTagMap = {
        hybrid: 'RMS HYBRID TECHNOLOGY',
        ongrid: 'RMS ZERO-EXPORT TECHNOLOGY',
        offgrid: 'RMS OFF-GRID TECHNOLOGY',
        pump: 'RMS SOLAR PUMP TECHNOLOGY'
    };
    const branchTagMap = {
        hybrid: 'GIẢI PHÁP ĐIỆN MẶT TRỜI HYBRID',
        ongrid: 'GIẢI PHÁP ĐIỆN MẶT TRỜI BÁM TẢI',
        offgrid: 'GIẢI PHÁP ĐIỆN MẶT TRỜI ĐỘC LẬP',
        pump: 'GIẢI PHÁP BƠM NƯỚC MẶT TRỜI'
    };
    const qt = (d.quote_templates && sysKey && d.quote_templates[sysKey]) ? d.quote_templates[sysKey] : {};

    if (isHq) {
        return {
            is_hq: true,
            code: 'HQ',
            short_name: 'SUNGO',
            preset_label: 'Chuẩn SUNGO',
            brand_name: String(d.boq_brand_name || '').trim() || 'SUNGO SOLAR',
            brand_tag: String(d.boq_brand_tag || '').trim() || (sysKey && systemTagMap[sysKey]) || 'RMS HYBRID TECHNOLOGY',
            company_name: d.store_name || d.quote_store_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
            tax_code: d.store_tax || d.tax_code || '0315614349',
            phone: d.company_hotline || d.store_phone || d.quote_store_phone || '0855.959.656',
            email: d.company_email || d.quote_store_email || 'contact@sungo.vn',
            web: d.company_website !== undefined ? String(d.company_website || '').trim() : 'www.sungo.vn',
            address: d.store_address || d.quote_store_address || '419/13 Song Hành Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM',
            logo: d.store_logo !== undefined ? String(d.store_logo || '').trim() : 'https://sungo.vn/wp-content/uploads/2023/11/logo-sungo.png',
            sign_title: String(d.boq_sign_title || '').trim() || (qt.right_sign || '').trim() || 'ĐẠI DIỆN SUNGO SOLAR',
            signer_name: String(d.boq_signer_name || '').trim()
        };
    }

    const compName = String(d.store_name || d.company_name || d.quote_store_name || wsComp.name || '').trim();
    const shortName = String(d.store_short_name || wsComp.short_name || compName || code).trim();
    const customBrand = String(d.boq_brand_name || '').trim();
    const brandName = customBrand || shortName.toUpperCase();
    const isSungoNamed = brandName.includes('SUNGO') || compName.toUpperCase().includes('SUNGO');
    const rawWeb = String(d.company_website || '').trim();
    const web = (!isSungoNamed && rawWeb.toLowerCase() === 'www.sungo.vn') ? '' : rawWeb;
    const rawLogo = String(d.store_logo || '').trim();
    const logo = (!isSungoNamed && rawLogo.includes('logo-sungo.png')) ? String(wsComp.logo_url || '').trim() : (rawLogo || String(wsComp.logo_url || '').trim());
    const customSign = String(d.boq_sign_title || '').trim();
    const rawSign = customSign || String(qt.right_sign || '').trim();
    const signTitle = (rawSign && rawSign.toUpperCase() !== 'ĐẠI DIỆN SUNGO SOLAR')
        ? rawSign
        : `ĐẠI DIỆN ${brandName}`;

    return {
        is_hq: false,
        code,
        short_name: shortName,
        preset_label: `Chuẩn ${customBrand || shortName}`,
        brand_name: brandName,
        brand_tag: String(d.boq_brand_tag || '').trim() || (sysKey && branchTagMap[sysKey]) || 'GIẢI PHÁP ĐIỆN MẶT TRỜI',
        company_name: compName || shortName,
        tax_code: String(d.store_tax || d.tax_code || wsComp.tax_code || '').trim(),
        phone: String(d.company_hotline || d.store_phone || d.quote_store_phone || wsComp.phone || '').trim(),
        email: String(d.company_email || d.quote_store_email || '').trim(),
        web,
        address: String(d.store_address || d.company_address || d.quote_store_address || wsComp.address || '').trim(),
        logo,
        sign_title: signTitle,
        signer_name: String(d.boq_signer_name || '').trim()
    };
};

// --- PHÂN QUYỀN XEM LỢI NHUẬN & GIÁ VỐN BOQ (ADMIN HỘI SỞ HOẶC GIÁM ĐỐC / ADMIN CHI NHÁNH ĐANG CHỌN) ---
window.canViewBoqProfit = function(user = null) {
    if (!user) {
        try {
            const uStr = localStorage.getItem('sungo_user') || localStorage.getItem('currentUser') || sessionStorage.getItem('sungo_user');
            user = uStr ? JSON.parse(uStr) : null;
        } catch(e) {}
    }
    if (!user) return false;
    const role = String(user.role || '').toUpperCase().trim();
    const hqRole = String(user.hq_role || '').toUpperCase().trim();
    const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR'];
    return ADMIN_ROLES.includes(role) || (Boolean(user.is_holding_admin) && ADMIN_ROLES.includes(hqRole));
};

// --- PHÂN QUYỀN XEM & SỬA GIÁ VỐN THIẾT BỊ (#admin-products) ---
window.canViewCostPrice = function(user = null) {
    if (!user) {
        try {
            const uStr = localStorage.getItem('sungo_user');
            user = uStr ? JSON.parse(uStr) : null;
        } catch(e) {}
    }
    if (!user) return false;
    // Khi đang ở chi nhánh (không phải Admin Hội sở): tuyệt đối không cho xem Giá Vốn gốc Hội sở
    const activeCompCode = String(
        user.active_company_code ||
        (window.SungoWorkspace && window.SungoWorkspace.activeCompany && window.SungoWorkspace.activeCompany.code) ||
        localStorage.getItem('sungo_active_company') ||
        'HQ'
    ).toUpperCase().trim();
    if (!user.is_holding_admin && activeCompCode && activeCompCode !== 'HQ') {
        return false;
    }
    const role = String(user.role || '').toUpperCase().trim();
    const FULL_ROLES = [
        'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'GIÁM ĐỐC', 'QUẢN TRỊ VIÊN',
        'KE_TOAN', 'KE_TOAN_TRUONG',
        'THU_MUA',
        'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD',
        'KHO', 'THU_KHO', 'NHAN_VIEN_KHO', 'WAREHOUSE'
    ];
    if (FULL_ROLES.includes(role)) return true;

    const customMods = user.custom_modules || user.custom_permissions || [];
    if (customMods.includes('cost-price:NONE') || customMods.includes('admin-products:NONE')) return false;
    if (typeof window.canEditModule === 'function' && window.canEditModule('admin-products', user)) return true;
    if (typeof window.canEditModule === 'function' && window.canEditModule('cost-price', user)) return true;
    if (typeof window.canViewModule === 'function' && window.canViewModule('cost-price', user)) return true;

    return customMods.some(m => 
        ['admin-products:EDIT', 'admin-products', 'cost-price:EDIT', 'cost-price', 'cost-price:VIEW', 'product-cost', 'product-cost:EDIT', 'product-cost:VIEW', 'xem-gia-von', 'sua-gia-von'].includes(m)
    );
};

window.canEditCostPrice = function(user = null) {
    if (!user) {
        try {
            const uStr = localStorage.getItem('sungo_user');
            user = uStr ? JSON.parse(uStr) : null;
        } catch(e) {}
    }
    if (!user) return false;
    // Khi đang ở chi nhánh (không phải Admin Hội sở): tuyệt đối không cho xem Giá Vốn gốc Hội sở
    const activeCompCode = String(
        user.active_company_code ||
        (window.SungoWorkspace && window.SungoWorkspace.activeCompany && window.SungoWorkspace.activeCompany.code) ||
        localStorage.getItem('sungo_active_company') ||
        'HQ'
    ).toUpperCase().trim();
    if (!user.is_holding_admin && activeCompCode && activeCompCode !== 'HQ') {
        return false;
    }
    const role = String(user.role || '').toUpperCase().trim();
    const FULL_ROLES = [
        'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'GIÁM ĐỐC', 'QUẢN TRỊ VIÊN',
        'KE_TOAN', 'KE_TOAN_TRUONG',
        'THU_MUA',
        'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD',
        'KHO', 'THU_KHO', 'NHAN_VIEN_KHO', 'WAREHOUSE'
    ];
    if (FULL_ROLES.includes(role)) return true;

    const customMods = user.custom_modules || user.custom_permissions || [];
    if (customMods.includes('cost-price:NONE') || customMods.includes('admin-products:NONE') || customMods.includes('cost-price:VIEW')) return false;
    if (typeof window.canEditModule === 'function' && window.canEditModule('admin-products', user)) return true;
    if (typeof window.canEditModule === 'function' && window.canEditModule('cost-price', user)) return true;

    return customMods.some(m => 
        ['admin-products:EDIT', 'admin-products', 'cost-price:EDIT', 'cost-price', 'product-cost:EDIT', 'product-cost', 'sua-gia-von'].includes(m)
    );
};

async function logout() {
    try {
        if (window.modNotifications && window.modNotifications.eventSource) {
            window.modNotifications.eventSource.close();
            window.modNotifications.eventSource = null;
        }
    } catch (e) {}

    try {
        if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            for (const reg of regs) {
                try {
                    if (reg.active) reg.active.postMessage({ type: 'SET_AUTH_STATE', loggedIn: false });
                    const notifs = await reg.getNotifications();
                    notifs.forEach(n => n.close());
                    if (reg.pushManager) {
                        const sub = await reg.pushManager.getSubscription();
                        if (sub) {
                            await fetch('/api/workplace/push-unsubscribe', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ endpoint: sub.endpoint })
                            }).catch(() => {});
                            await sub.unsubscribe().catch(() => {});
                        }
                    }
                } catch (e) {}
            }
        }
    } catch (e) {}

    localStorage.removeItem('sungo_user'); 
    localStorage.removeItem('sungo_token'); 
    localStorage.removeItem('sungo_active_company');
    localStorage.removeItem('user');
    try {
        document.cookie = 'sungo_company=; path=/; max-age=0';
        document.cookie = 'sungo_token=; path=/; max-age=0';
    } catch (_) {}

    if (window.SungoIOS && window.SungoIOS.isNative && typeof window.SungoIOS.returnToShell === 'function') {
        window.SungoIOS.returnToShell();
        return;
    }
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SungoNative) {
        window.Capacitor.Plugins.SungoNative.returnToShell();
        return;
    }
    window.location.href = '/index.html'; 
}
window.logout = logout;

// --- HÀM MỚI: Lấy mã nhân viên để phục vụ API và tính KPI ---
window.getCurrentEmployeeId = function() {
    const userDataStr = localStorage.getItem('sungo_user');
    if (userDataStr) {
        return JSON.parse(userDataStr).empId || 'UNKNOWN';
    }
    return 'UNKNOWN';
};

// ==========================================
// CÁC HÀM XỬ LÝ GIAO DIỆN MOBILE & DRAWER
// ==========================================

window.openMobileSidebar = function() {
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    if (!sidebar || !backdrop) return;
    
    sidebar.classList.remove('translate-x-full');
    backdrop.classList.remove('hidden');
    setTimeout(() => {
        backdrop.classList.add('opacity-100');
        backdrop.classList.remove('opacity-0');
    }, 10);
};

window.closeMobileSidebar = function() {
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    if (!sidebar || !backdrop) return;
    
    sidebar.classList.add('translate-x-full');
    backdrop.classList.remove('opacity-100');
    backdrop.classList.add('opacity-0');
    setTimeout(() => {
        backdrop.classList.add('hidden');
    }, 300);
};

window.toggleMobileSidebar = function(force) {
    const sidebar = document.getElementById('app-sidebar');
    if (!sidebar) return;
    const isClosed = sidebar.classList.contains('translate-x-full');
    if (force === true || (force === undefined && isClosed)) {
        window.openMobileSidebar();
    } else {
        window.closeMobileSidebar();
    }
};

// ==========================================
// CÁC HÀM XỬ LÝ GIAO DIỆN DESKTOP SIDEBAR (COLLAPSIBLE RIGHT MENU)
// ==========================================

window.toggleDesktopSidebar = function(forceCollapse) {
    const sidebar = document.getElementById('app-sidebar');
    const toggleBtn = document.getElementById('desktop-sidebar-toggle');
    const toggleIcon = document.getElementById('desktop-sidebar-toggle-icon');
    const toggleText = document.getElementById('desktop-sidebar-toggle-text');
    const floatingBtn = document.getElementById('desktop-floating-toggle');
    if (!sidebar) return;

    const isCollapsed = sidebar.classList.contains('desktop-collapsed');
    const shouldCollapse = (forceCollapse !== undefined) ? forceCollapse : !isCollapsed;

    if (shouldCollapse) {
        sidebar.classList.add('desktop-collapsed');
        localStorage.setItem('sungo_desktop_sidebar_collapsed', 'true');
        
        if (toggleBtn) toggleBtn.setAttribute('title', 'Mở Menu bên phải (Ctrl + B)');
        if (toggleIcon) {
            toggleIcon.className = 'fas fa-indent';
        }
        if (toggleText) toggleText.innerText = 'Hiện Menu';
        if (floatingBtn) {
            floatingBtn.classList.remove('hidden');
            floatingBtn.classList.add('md:flex');
        }
    } else {
        sidebar.classList.remove('desktop-collapsed');
        localStorage.setItem('sungo_desktop_sidebar_collapsed', 'false');
        
        if (toggleBtn) toggleBtn.setAttribute('title', 'Thu gọn Menu bên phải (Ctrl + B)');
        if (toggleIcon) {
            toggleIcon.className = 'fas fa-outdent';
        }
        if (toggleText) toggleText.innerText = 'Thu Gọn';
        if (floatingBtn) {
            floatingBtn.classList.add('hidden');
            floatingBtn.classList.remove('md:flex');
        }
    }
};

window.initDesktopSidebar = function() {
    const savedState = localStorage.getItem('sungo_desktop_sidebar_collapsed');
    if (savedState === 'true') {
        window.toggleDesktopSidebar(true);
    } else {
        window.toggleDesktopSidebar(false);
    }
    
    // Lắng nghe phím tắt Ctrl + B hoặc Cmd + B để Ẩn / Hiện Menu nhanh
    if (!window.__sidebarShortcutBound) {
        window.__sidebarShortcutBound = true;
        document.addEventListener('keydown', function(e) {
            if ((e.ctrlKey || e.metaKey) && (e.key === 'b' || e.key === 'B')) {
                const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
                if (tag === 'input' || tag === 'textarea') return;
                e.preventDefault();
                window.toggleDesktopSidebar();
            }
        });
    }
};

window.toggleMobileProfileSheet = function(show) {
    const sheet = document.getElementById('mobile-profile-sheet');
    const backdrop = document.getElementById('profile-sheet-backdrop');
    if (!sheet || !backdrop) return;
    
    const isClosed = sheet.classList.contains('translate-y-full');
    const shouldOpen = show !== undefined ? show : isClosed;
    
    if (shouldOpen) {
        backdrop.classList.remove('hidden');
        sheet.classList.remove('translate-y-full');
        setTimeout(() => {
            backdrop.classList.add('opacity-100');
            backdrop.classList.remove('opacity-0');
        }, 10);
    } else {
        sheet.classList.add('translate-y-full');
        backdrop.classList.remove('opacity-100');
        backdrop.classList.add('opacity-0');
        setTimeout(() => {
            backdrop.classList.add('hidden');
        }, 300);
    }
};

// Render thanh Mobile Bottom Navigation Bar (Thanh điều hướng duy nhất trên mobile)
window.renderMobileBottomNav = function(role, activeModuleId) {
    const nav = document.getElementById('mobile-bottom-nav');
    if (!nav) return;
    
    const rawRole = (role || 'ADMIN').toUpperCase();
    const userRole = (rawRole === 'KY_THUAT' || rawRole === 'TECH') ? 'BAO_HANH' : rawRole;
    let navItems = [...(roleBottomNavs[userRole] || roleBottomNavs[role] || roleBottomNavs['ADMIN'] || [])];
    
    // NGUYÊN TẮC BẮT BUỘC: Workplace LUÔN LUÔN nằm ở thanh menu phía dưới ĐẦU TIÊN (Index 0) cho toàn bộ user
    if (!navItems.some(i => i.id === 'workplace')) {
        navItems.unshift({ id: 'workplace', icon: 'fa-comments', label: 'Workplace' });
    } else if (navItems[0].id !== 'workplace') {
        navItems = navItems.filter(i => i.id !== 'workplace');
        navItems.unshift({ id: 'workplace', icon: 'fa-comments', label: 'Workplace' });
    }
    // Giữ tối đa 5 items để vừa vặn màn hình điện thoại
    if (navItems.length > 5) {
        const moreItem = navItems.find(i => i.id === '__more__') || { id: '__more__', icon: 'fa-bars', label: 'Tất Cả' };
        const coreItems = navItems.filter(i => i.id !== '__more__').slice(0, 4);
        navItems = [...coreItems, moreItem];
    }
    
    const hasActiveItem = navItems.some(i => i.id === activeModuleId);
    
    let html = '';
    navItems.forEach(item => {
        if (item.id === '__more__') {
            const hasLauncher = !!window.SungoLauncher;
            const isMoreActive = activeModuleId === '__home__' || !hasActiveItem;
            if (hasLauncher) item = { ...item, icon: 'fa-grip', label: 'Ứng Dụng' };
            const activeColor = isMoreActive ? 'text-amber-300' : 'text-slate-300/80 hover:text-white';
            const activeBg = isMoreActive
                ? 'bg-gradient-to-b from-white/25 to-amber-400/25 text-amber-300 border border-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_4px_12px_rgba(245,158,11,0.22)]'
                : 'text-slate-300/80';
            
            html += `
            <button onclick="${hasLauncher ? 'window.SungoLauncher.show()' : 'toggleMobileSidebar()'}" class="flex-1 flex flex-col items-center justify-center py-1 ${activeColor} transition active:scale-90 cursor-pointer group">
                <div class="w-9 h-8 rounded-2xl flex items-center justify-center transition ${activeBg}">
                    <i class="fas ${item.icon} text-sm"></i>
                </div>
                <span class="text-[10px] ${isMoreActive ? 'font-black' : 'font-bold'} mt-0.5 tracking-tight">${item.label}</span>
            </button>`;
        } else {
            const isActive = item.id === activeModuleId;
            const activeColor = isActive ? 'text-amber-300' : 'text-slate-300/80 hover:text-white';
            const activeBg = isActive
                ? 'bg-gradient-to-b from-white/25 to-amber-400/25 text-amber-300 border border-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_4px_12px_rgba(245,158,11,0.22)]'
                : 'text-slate-300/80';
            
            const isWp = item.id === 'workplace';
            const unreadCount = window.__wpUnreadCount || 0;
            const badgeVisible = isWp && unreadCount > 0;
            const badgeText = unreadCount > 99 ? '99+' : unreadCount;

            html += `
            <button id="bottom-tab-${item.id}" onclick="loadModule('${item.id}', '${item.label}')" class="flex-1 flex flex-col items-center justify-center py-1 ${activeColor} transition active:scale-90 cursor-pointer group relative">
                <div class="w-9 h-8 rounded-2xl flex items-center justify-center transition ${activeBg} relative">
                    <i class="fas ${item.icon} text-sm"></i>
                    ${isWp ? `<span id="bottom-tab-badge-workplace" class="${badgeVisible ? '' : 'hidden'} absolute -top-1 -right-1 bg-red-500 text-white text-[9px] font-black min-w-4 h-4 px-1 rounded-full flex items-center justify-center border border-white/70 animate-pulse z-10 shadow-xs">${badgeText}</span>` : ''}
                </div>
                <span class="text-[10px] ${isActive ? 'font-black' : 'font-semibold'} mt-0.5 tracking-tight truncate max-w-[66px] text-center">${item.label}</span>
            </button>`;
        }
    });
    
    nav.innerHTML = html;
};

// Cập nhật số lượng tin nhắn chưa đọc trên tab Workplace Mobile Bottom Nav
window.updateWorkplaceBottomBadge = function(unreadCount) {
    window.__wpUnreadCount = parseInt(unreadCount, 10) || 0;
    const badge = document.getElementById('bottom-tab-badge-workplace');
    if (!badge) return;
    if (window.__wpUnreadCount > 0) {
        badge.innerText = window.__wpUnreadCount > 99 ? '99+' : window.__wpUnreadCount;
        badge.classList.remove('hidden');
    } else {
        badge.classList.add('hidden');
    }
};

// Cập nhật số lượng hội thoại chưa đọc trên mục Facebook Fanpage & CSKH ở Sidebar
window.updateFbFanpageSidebarBadge = function(unreadCount) {
    window.__fbfpUnreadCount = parseInt(unreadCount, 10) || 0;
    const badge = document.getElementById('sidebar-badge-fb-fanpage');
    if (!badge) return;
    if (window.__fbfpUnreadCount > 0) {
        badge.innerText = window.__fbfpUnreadCount > 99 ? '99+' : window.__fbfpUnreadCount;
        badge.classList.remove('hidden');
    } else {
        badge.classList.add('hidden');
    }
};

// Cập nhật avatar toàn cục của người dùng hiện tại
window.updateCurrentUserAvatar = function(newAvatarUrl) {
    const userDataStr = localStorage.getItem('sungo_user');
    if (!userDataStr) return;
    const currentUser = JSON.parse(userDataStr);
    currentUser.avatar_url = newAvatarUrl || null;
    localStorage.setItem('sungo_user', JSON.stringify(currentUser));

    const roleInitials = (currentUser.name || currentUser.username || currentUser.role || 'AD').substring(0, 2).toUpperCase();
    const avatarBadgeEl = document.getElementById('user-avatar-badge');
    if (avatarBadgeEl) {
        avatarBadgeEl.innerHTML = newAvatarUrl ? `<img src="${newAvatarUrl}" class="w-full h-full object-cover rounded-full">` : roleInitials;
    }
    const mobileAvatar = document.getElementById('mobile-user-avatar');
    if (mobileAvatar) {
        mobileAvatar.innerHTML = newAvatarUrl ? `<img src="${newAvatarUrl}" class="w-full h-full object-cover rounded-full">` : roleInitials;
    }
    const sheetAvatar = document.getElementById('sheet-user-avatar');
    if (sheetAvatar) {
        sheetAvatar.innerHTML = newAvatarUrl ? `<img src="${newAvatarUrl}" class="w-full h-full object-cover rounded-2xl">` : roleInitials;
    }
    const wpTopbarAvatar = document.getElementById('wp-topbar-my-avatar');
    if (wpTopbarAvatar) {
        wpTopbarAvatar.innerHTML = newAvatarUrl ? `<img src="${newAvatarUrl}" class="w-full h-full object-cover">` : roleInitials;
    }
};

// ==========================================
// QUẢN LÝ HỒ SƠ & CHỮ KÝ ĐIỆN TỬ CÁ NHÂN TOÀN CỤC
// ==========================================
window.__globalSignatureInk = '#1e3a8a';
window.__globalSignatureCanvas = null;
window.__globalSignatureCtx = null;
window.__globalSignatureDrawing = false;
window.__globalSignatureHasDrawn = false;
window.__selectedAvatarUrl = null;
window.__selectedAvatarFile = null;

window.switchGlobalProfileTab = function(tab) {
    const avatarPane = document.getElementById('global-tab-pane-avatar');
    const signPane = document.getElementById('global-tab-pane-signature');
    const privacyPane = document.getElementById('global-tab-pane-privacy');
    const btnAvatar = document.getElementById('global-tab-btn-avatar');
    const btnSign = document.getElementById('global-tab-btn-signature');
    const btnPrivacy = document.getElementById('global-tab-btn-privacy');

    const inactiveCls = 'px-3.5 py-2.5 text-xs font-bold border-b-2 border-transparent text-slate-500 hover:text-slate-800 flex items-center gap-1.5 cursor-pointer transition whitespace-nowrap';

    if (avatarPane) avatarPane.classList.toggle('hidden', tab !== 'avatar');
    if (signPane) signPane.classList.toggle('hidden', tab !== 'signature');
    if (privacyPane) privacyPane.classList.toggle('hidden', tab !== 'privacy');

    if (btnAvatar) {
        btnAvatar.className = tab === 'avatar'
            ? 'px-3.5 py-2.5 text-xs font-bold border-b-2 border-amber-500 text-amber-600 flex items-center gap-1.5 cursor-pointer transition whitespace-nowrap'
            : inactiveCls;
    }
    if (btnSign) {
        btnSign.className = tab === 'signature'
            ? 'px-3.5 py-2.5 text-xs font-bold border-b-2 border-indigo-600 text-indigo-600 flex items-center gap-1.5 cursor-pointer transition relative whitespace-nowrap'
            : (inactiveCls + ' relative');
    }
    if (btnPrivacy) {
        btnPrivacy.className = tab === 'privacy'
            ? 'px-3.5 py-2.5 text-xs font-bold border-b-2 border-rose-600 text-rose-600 flex items-center gap-1.5 cursor-pointer transition whitespace-nowrap'
            : inactiveCls;
    }

    if (tab === 'signature') {
        setTimeout(() => {
            window.initGlobalSignatureCanvas();
        }, 60);
    }
};

window.requestDeactivateMyAccount = async function() {
    const pwdInput = document.getElementById('global-deactivate-password');
    const btn = document.getElementById('global-btn-deactivate-account');
    const password = pwdInput ? pwdInput.value : '';
    if (!password) {
        alert('Vui lòng nhập mật khẩu hiện tại để xác nhận!');
        if (pwdInput) pwdInput.focus();
        return;
    }
    if (!confirm('CẢNH BÁO: Bạn có chắc chắn muốn XÓA / VÔ HIỆU HÓA vĩnh viễn tài khoản truy cập này không? Bạn sẽ bị đăng xuất ngay lập tức trên mọi thiết bị.')) {
        return;
    }
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang xử lý...';
    }
    try {
        const res = await fetch('/api/users/me/deactivate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password })
        });
        const json = await res.json();
        if (json.success) {
            try {
                if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SungoNative) {
                    await window.Capacitor.Plugins.SungoNative.clearBiometricCredentials();
                }
            } catch (_) {}
            alert(json.message || 'Đã xóa / vô hiệu hóa tài khoản thành công.');
            if (typeof window.logout === 'function') {
                window.logout();
            } else {
                localStorage.clear();
                window.location.href = '/index.html';
            }
        } else {
            alert('⚠️ ' + (json.error || 'Không thể thực hiện yêu cầu.'));
        }
    } catch (e) {
        alert('Lỗi kết nối máy chủ: ' + e.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-trash-alt"></i> Xác Nhận Xóa / Vô Hiệu Hóa Tài Khoản';
        }
    }
};

window.openChangeAvatarModal = function(defaultTab = 'avatar') {
    let modal = document.getElementById('global-modal-change-avatar');
    if (!modal) {
        if (window.modWorkplace && typeof window.modWorkplace.openAvatarModal === 'function') {
            return window.modWorkplace.openAvatarModal();
        }
        return;
    }
    const userDataStr = localStorage.getItem('sungo_user');
    const u = userDataStr ? JSON.parse(userDataStr) : {};
    const initials = (u.name || u.username || 'AD').substring(0, 2).toUpperCase();

    window.__selectedAvatarUrl = u.avatar_url || null;
    window.__selectedAvatarFile = null;

    const previewBox = document.getElementById('global-avatar-preview-box');
    if (previewBox) {
        if (u.avatar_url) {
            previewBox.innerHTML = `<img src="${u.avatar_url}" class="w-full h-full object-cover">`;
        } else {
            previewBox.innerHTML = `<span id="global-avatar-preview-text">${initials}</span>`;
        }
    }

    const presetsGrid = document.getElementById('global-avatar-presets-grid');
    if (presetsGrid) {
        const presets = [
            { title: 'Tổng Giám Đốc', url: 'https://images.unsplash.com/photo-1560250097-0b93528c311a?w=150&auto=format&fit=crop&q=80' },
            { title: 'Quản Lý Nữ', url: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=150&auto=format&fit=crop&q=80' },
            { title: 'Kỹ Sư Trưởng', url: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80' },
            { title: 'Kế Toán Trưởng', url: 'https://images.unsplash.com/photo-1580489944761-15a19d654956?w=150&auto=format&fit=crop&q=80' },
            { title: 'Thủ Kho Vận', url: 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=150&auto=format&fit=crop&q=80' },
            { title: 'Chuyên Viên Sale', url: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80' },
            { title: 'Chuyên Viên Kỹ Thuật', url: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150&auto=format&fit=crop&q=80' },
            { title: 'Chăm Sóc KH', url: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=150&auto=format&fit=crop&q=80' }
        ];
        presetsGrid.innerHTML = presets.map(p => `
            <div onclick="window.selectGlobalAvatarPreset('${p.url}')" class="group flex flex-col items-center p-1.5 rounded-xl border border-slate-200 hover:border-amber-400 hover:bg-amber-50/60 cursor-pointer transition text-center active:scale-95">
                <img src="${p.url}" class="w-11 h-11 sm:w-12 sm:h-12 rounded-full object-cover shadow-2xs border border-slate-200 group-hover:scale-105 transition">
                <span class="text-[10px] font-bold text-slate-600 mt-1 truncate max-w-full">${p.title}</span>
            </div>
        `).join('');
    }

    // Cập nhật chữ ký hiện tại
    const sigWrap = document.getElementById('global-current-signature-wrap');
    const sigImg = document.getElementById('global-current-signature-img');
    const sigBadge = document.getElementById('global-tab-signature-badge');

    if (u.signature_url) {
        if (sigWrap) sigWrap.classList.remove('hidden');
        if (sigImg) sigImg.src = u.signature_url;
        if (sigBadge) sigBadge.classList.remove('hidden');
    } else {
        if (sigWrap) sigWrap.classList.add('hidden');
        if (sigBadge) sigBadge.classList.add('hidden');
    }

    modal.classList.remove('hidden');
    window.switchGlobalProfileTab(defaultTab);
};

window.closeChangeAvatarModal = function() {
    const modal = document.getElementById('global-modal-change-avatar');
    if (modal) modal.classList.add('hidden');
};

window.selectGlobalAvatarPreset = function(url) {
    window.__selectedAvatarUrl = url;
    window.__selectedAvatarFile = null;
    const previewBox = document.getElementById('global-avatar-preview-box');
    if (previewBox) {
        previewBox.innerHTML = `<img src="${url}" class="w-full h-full object-cover">`;
    }
};

window.handleGlobalAvatarFileSelect = function(input) {
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    window.__selectedAvatarFile = file;
    window.__selectedAvatarUrl = null;

    const reader = new FileReader();
    reader.onload = (e) => {
        const previewBox = document.getElementById('global-avatar-preview-box');
        if (previewBox) {
            previewBox.innerHTML = `<img src="${e.target.result}" class="w-full h-full object-cover">`;
        }
    };
    reader.readAsDataURL(file);
};

window.saveGlobalAvatar = async function() {
    const btnSave = document.getElementById('global-btn-save-avatar');
    if (btnSave) {
        btnSave.disabled = true;
        btnSave.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang lưu...';
    }

    try {
        let res;
        if (window.__selectedAvatarFile) {
            const formData = new FormData();
            formData.append('avatar', window.__selectedAvatarFile);
            res = await fetch('/api/users/me/avatar', {
                method: 'POST',
                body: formData
            });
        } else if (window.__selectedAvatarUrl) {
            res = await fetch('/api/users/me/avatar', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ avatar_url: window.__selectedAvatarUrl })
            });
        } else {
            alert('Vui lòng chọn hoặc tải lên ảnh đại diện!');
            if (btnSave) { btnSave.disabled = false; btnSave.innerHTML = '<i class="fas fa-check"></i> Lưu Ảnh Đại Diện'; }
            return;
        }

        const json = await res.json();
        if (json.success && json.avatar_url) {
            window.updateCurrentUserAvatar(json.avatar_url);
            window.closeChangeAvatarModal();
            alert('✅ Đã cập nhật ảnh đại diện thành công!');
            if (window.modWorkplace && typeof window.modWorkplace.updateMyAvatarTopbar === 'function') {
                window.modWorkplace.updateMyAvatarTopbar();
            }
        } else {
            alert('❌ Lỗi: ' + (json.error || 'Không thể lưu avatar'));
        }
    } catch(e) {
        alert('Lỗi cập nhật ảnh đại diện: ' + e.message);
    } finally {
        if (btnSave) {
            btnSave.disabled = false;
            btnSave.innerHTML = '<i class="fas fa-check"></i> Lưu Ảnh Đại Diện';
        }
    }
};

// ==========================================
// BẢNG VẼ CHỮ KÝ ĐIỆN TỬ CÁ NHÂN (SIGNATURE PAD)
// ==========================================
window.initGlobalSignatureCanvas = function() {
    const canvas = document.getElementById('global-signature-canvas');
    if (!canvas) return;

    window.__globalSignatureCanvas = canvas;
    const ctx = canvas.getContext('2d');
    window.__globalSignatureCtx = ctx;

    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 2;
    canvas.width = (rect.width || 360) * ratio;
    canvas.height = (rect.height || 144) * ratio;
    ctx.scale(ratio, ratio);

    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = window.__globalSignatureInk || '#1e3a8a';

    function getPos(e) {
        const r = canvas.getBoundingClientRect();
        const clientX = e.touches ? e.touches[0].clientX : e.clientX;
        const clientY = e.touches ? e.touches[0].clientY : e.clientY;
        return { x: clientX - r.left, y: clientY - r.top };
    }

    function startDraw(e) {
        window.__globalSignatureDrawing = true;
        window.__globalSignatureHasDrawn = true;
        const p = getPos(e);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        const ph = document.getElementById('global-canvas-placeholder');
        if (ph) ph.classList.add('hidden');
        if (e.cancelable) e.preventDefault();
    }

    function draw(e) {
        if (!window.__globalSignatureDrawing) return;
        const p = getPos(e);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        if (e.cancelable) e.preventDefault();
    }

    function stopDraw() {
        window.__globalSignatureDrawing = false;
    }

    canvas.onmousedown = startDraw;
    canvas.onmousemove = draw;
    canvas.onmouseup = stopDraw;
    canvas.onmouseleave = stopDraw;

    canvas.ontouchstart = startDraw;
    canvas.ontouchmove = draw;
    canvas.ontouchend = stopDraw;
};

window.clearGlobalSignatureCanvas = function() {
    const canvas = window.__globalSignatureCanvas;
    const ctx = window.__globalSignatureCtx;
    if (canvas && ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const ph = document.getElementById('global-canvas-placeholder');
        if (ph) ph.classList.remove('hidden');
    }
    window.__globalSignatureHasDrawn = false;
};

window.setGlobalSignatureInk = function(color) {
    window.__globalSignatureInk = color;
    if (window.__globalSignatureCtx) {
        window.__globalSignatureCtx.strokeStyle = color;
    }
};

window.handleGlobalSignatureFileSelect = function(input) {
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    const reader = new FileReader();
    reader.onload = function(e) {
        const img = new Image();
        img.onload = function() {
            const canvas = window.__globalSignatureCanvas;
            const ctx = window.__globalSignatureCtx;
            if (!canvas || !ctx) return;

            window.clearGlobalSignatureCanvas();
            const ph = document.getElementById('global-canvas-placeholder');
            if (ph) ph.classList.add('hidden');

            const rect = canvas.getBoundingClientRect();
            const w = rect.width || 360;
            const h = rect.height || 144;
            const scale = Math.min((w - 20) / img.width, (h - 20) / img.height, 1);
            const drawW = img.width * scale;
            const drawH = img.height * scale;
            const drawX = (w - drawW) / 2;
            const drawY = (h - drawH) / 2;

            ctx.drawImage(img, drawX, drawY, drawW, drawH);
            window.__globalSignatureHasDrawn = true;
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
};

window.saveGlobalSignature = async function() {
    const canvas = window.__globalSignatureCanvas;
    if (!canvas || !window.__globalSignatureHasDrawn) {
        return alert("⚠️ Vui lòng ký tay vào khung vẽ hoặc tải ảnh chữ ký từ máy lên trước khi lưu!");
    }

    const btnSave = document.getElementById('global-btn-save-signature');
    if (btnSave) {
        btnSave.disabled = true;
        btnSave.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang lưu...';
    }

    try {
        const base64Data = canvas.toDataURL('image/png');
        const res = await fetch('/api/users/me/signature', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ signature_base64: base64Data })
        });

        const json = await res.json();
        if (json.success && json.signature_url) {
            // Cập nhật localStorage
            try {
                const u = JSON.parse(localStorage.getItem('sungo_user') || '{}');
                u.signature_url = json.signature_url;
                localStorage.setItem('sungo_user', JSON.stringify(u));
            } catch(e) {}

            // Cập nhật giao diện modal
            const sigWrap = document.getElementById('global-current-signature-wrap');
            const sigImg = document.getElementById('global-current-signature-img');
            const sigBadge = document.getElementById('global-tab-signature-badge');

            if (sigWrap) sigWrap.classList.remove('hidden');
            if (sigImg) sigImg.src = json.signature_url;
            if (sigBadge) sigBadge.classList.remove('hidden');

            alert('✅ Đã lưu chữ ký điện tử cá nhân thành công!\nTừ giờ Báo Giá và Phiếu Xuất Kho sẽ tự động chèn chữ ký của bạn.');
        } else {
            alert('❌ Lỗi: ' + (json.error || 'Không thể lưu chữ ký'));
        }
    } catch(e) {
        alert('Lỗi lưu chữ ký: ' + e.message);
    } finally {
        if (btnSave) {
            btnSave.disabled = false;
            btnSave.innerHTML = '<i class="fas fa-save"></i> Lưu Chữ Ký Cá Nhân';
        }
    }
};

window.deleteGlobalSignature = async function() {
    if (!confirm('Bạn có chắc chắn muốn xóa chữ ký điện tử cá nhân đang lưu?')) return;

    try {
        const res = await fetch('/api/users/me/signature', { method: 'DELETE' });
        const json = await res.json();
        if (json.success) {
            try {
                const u = JSON.parse(localStorage.getItem('sungo_user') || '{}');
                delete u.signature_url;
                localStorage.setItem('sungo_user', JSON.stringify(u));
            } catch(e) {}

            const sigWrap = document.getElementById('global-current-signature-wrap');
            const sigBadge = document.getElementById('global-tab-signature-badge');
            if (sigWrap) sigWrap.classList.add('hidden');
            if (sigBadge) sigBadge.classList.add('hidden');

            window.clearGlobalSignatureCanvas();
            alert('Đã xóa chữ ký điện tử cá nhân!');
        } else {
            alert('Lỗi: ' + (json.error || 'Không thể xóa'));
        }
    } catch(e) {
        alert('Lỗi xóa chữ ký: ' + e.message);
    }
};

window.__appInitialized = false;

window.reloadAppMenu = function() {
    const userDataStr = localStorage.getItem('sungo_user');
    if (!userDataStr) return;
    const currentUser = JSON.parse(userDataStr);
    
    const userGroups = getMenuForRole(currentUser.role, currentUser.custom_modules, window.__rolePermissions);
    let menuHtml = '';
    
    userGroups.forEach(group => {
        menuHtml += `<div class="px-5 py-2 mt-3 border-t border-slate-800/80 pt-3 first:border-0 first:mt-0 first:pt-1"><p class="text-[10px] font-black text-slate-500 uppercase tracking-widest">${group.group}</p></div>`;
        group.items.forEach(m => {
            const fbBadge = m.id === 'fb-fanpage'
                ? `<span id="sidebar-badge-fb-fanpage" class="${(window.__fbfpUnreadCount || 0) > 0 ? '' : 'hidden'} ml-auto bg-rose-500 text-white text-[10px] font-black min-w-4 h-4 px-1.5 rounded-full flex items-center justify-center shadow-xs animate-pulse">${(window.__fbfpUnreadCount || 0) > 99 ? '99+' : (window.__fbfpUnreadCount || 0)}</span>`
                : '';
            menuHtml += `<a href="javascript:void(0)" id="menu-btn-${m.id}" onclick="loadModule('${m.id}', '${m.title}'); return false;" class="menu-item flex items-center px-5 py-2.5 text-xs md:text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-amber-400 cursor-pointer transition rounded-xl mx-2 my-0.5"><i class="fas ${m.icon} w-5 text-center"></i><span class="ml-3 truncate flex-1">${m.title}</span>${fbBadge}</a>`;
        });
    });
    
    const sidebarEl = document.getElementById('sidebar-menu');
    if (sidebarEl) sidebarEl.innerHTML = menuHtml;
    if (window.SungoWorkspace && window.SungoWorkspace.activeCompany) {
        window.SungoWorkspace.updateChromeBranding(window.SungoWorkspace.activeCompany);
    }
};

window.__sungoRehydrateSession = async function() {
    try {
        const readCookie = (n) => { const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + n + '=([^;]+)')); return m ? decodeURIComponent(m[1]) : ''; };
        const bearer = readCookie('sungo_token') || readCookie('token') || localStorage.getItem('sungo_token') || '';
        const headers = bearer ? { 'Authorization': 'Bearer ' + bearer } : {};
        const res = await fetch('/api/users/me', { credentials: 'include', cache: 'no-store', headers });
        if (!res.ok) return null;
        const data = await res.json();
        const u = data && (data.user || data.data || data);
        if (!u || !u.id) return null;
        const cookieComp = (document.cookie.match(/(?:^|;\s*)sungo_company=([^;]+)/) || [])[1];
        const comp = String(decodeURIComponent(cookieComp || '') || u.active_company_code || 'HQ').toUpperCase();
        const tokenCookie = bearer;
        const sessionData = {
            id: u.id,
            username: u.username || '',
            role: u.role,
            hq_role: u.hq_role || u.role,
            is_holding_admin: Boolean(u.is_holding_admin),
            active_company_code: comp,
            name: u.full_name || u.name || u.username,
            avatar: '👤',
            empId: u.emp_id || u.empId,
            custom_modules: u.custom_modules || [],
            primary_warehouse_id: u.primary_warehouse_id || null,
            allowed_warehouses: Array.isArray(u.allowed_warehouses) ? u.allowed_warehouses : [],
            token: tokenCookie,
            avatar_url: u.avatar_url || null,
            signature_url: u.signature_url || null
        };
        const str = JSON.stringify(sessionData);
        localStorage.setItem('sungo_user', str);
        if (tokenCookie && !localStorage.getItem('sungo_token')) localStorage.setItem('sungo_token', tokenCookie);
        if (!localStorage.getItem('sungo_active_company')) localStorage.setItem('sungo_active_company', comp);
        return str;
    } catch (_) {
        return null;
    }
};

async function initApp() {
    if (window.__appInitialized) return;
    window.__appInitialized = true;

    let userDataStr = localStorage.getItem('sungo_user');
    if (!userDataStr) {
        // Bộ nhớ WebView bị xoá (xoá cache / dọn RAM) nhưng cookie phiên còn hợp lệ:
        // khôi phục phiên từ máy chủ thay vì đá về trang đăng nhập (tránh mất cuộc gọi đến & huỷ token FCM).
        userDataStr = await window.__sungoRehydrateSession();
        if (!userDataStr) return window.location.href = '/index.html';
    }
    
    const currentUser = JSON.parse(userDataStr);
    const roleInitials = (currentUser.name || currentUser.username || currentUser.role || 'AD').substring(0, 2).toUpperCase();
    
    // Khởi tạo ngữ cảnh Đa Công Ty / Shop Switcher trước khi nạp quyền & menu
    if (window.SungoWorkspace && typeof window.SungoWorkspace.init === 'function') {
        try {
            const wsInfo = await window.SungoWorkspace.init();
            if (wsInfo && wsInfo.active_company) {
                currentUser.role = wsInfo.active_company.my_role || currentUser.role;
                currentUser.hq_role = wsInfo.hq_role || currentUser.hq_role || currentUser.role;
                currentUser.is_holding_admin = Boolean(wsInfo.is_holding_admin);
                currentUser.active_company_code = wsInfo.active_company.code;
                localStorage.setItem('sungo_user', JSON.stringify(currentUser));
            }
        } catch (e) {
            console.warn('Init SungoWorkspace warning:', e);
        }
    }

    // Tải cấu hình phân quyền động từ settings (theo đúng Shop đang chọn)
    try {
        const setRes = await fetch('/api/settings?t=' + Date.now());
        const setJson = await setRes.json();
        if (setJson.success && setJson.data && setJson.data.role_permissions) {
            window.__rolePermissions = setJson.data.role_permissions;
        }
    } catch(e) {
        console.warn("Không tải được role_permissions động, dùng mặc định");
    }

    // Helper toàn cục tra cứu phạm vi Chi nhánh / Kho của tài khoản hiện tại
    window.getUserWarehouseScope = function(userObj) {
        let u = userObj;
        if (!u) {
            try { u = JSON.parse(localStorage.getItem('sungo_user') || '{}'); } catch(e) { u = {}; }
        }
        const role = String(u.role || '').toUpperCase().trim();
        const isAdmin = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(role);
        const isKeeperRole = ['NHAN_VIEN_KHO', 'THU_KHO', 'KHO', 'WAREHOUSE'].includes(role);
        const primaryWarehouseId = u.primary_warehouse_id ? String(u.primary_warehouse_id).trim() : null;
        const rawAllowed = Array.isArray(u.allowed_warehouses) ? u.allowed_warehouses.map(x => String(x || '').trim()).filter(Boolean) : [];
        const allowedWarehouses = rawAllowed.length > 0 ? rawAllowed : (primaryWarehouseId ? [primaryWarehouseId] : []);
        return {
            isAdmin,
            role,
            isKeeperRole,
            primaryWarehouseId,
            allowedWarehouses,
            isRestrictedKeeper: isKeeperRole && allowedWarehouses.length > 0,
            isBranchSale: ['SALE', 'SALES'].includes(role) && Boolean(primaryWarehouseId),
            isBranchSaleAdmin: ['SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD'].includes(role) && Boolean(primaryWarehouseId)
        };
    };

    // Tự động đồng bộ tài khoản, chi nhánh kho và avatar mới nhất từ CSDL máy chủ
    fetch('/api/users/me')
        .then(r => r.json())
        .then(res => {
            if (res.success && res.data) {
                const u = res.data;
                const localStr = localStorage.getItem('sungo_user');
                if (localStr) {
                    const localUser = JSON.parse(localStr);
                    let changed = false;
                    if (localUser.avatar_url !== (u.avatar_url || null)) {
                        localUser.avatar_url = u.avatar_url || null;
                        changed = true;
                    }
                    if (localUser.signature_url !== (u.signature_url || null)) {
                        localUser.signature_url = u.signature_url || null;
                        changed = true;
                    }
                    if (u.full_name && localUser.name !== u.full_name) {
                        localUser.name = u.full_name;
                        changed = true;
                    }
                    if (u.role && localUser.role !== u.role) {
                        localUser.role = u.role;
                        changed = true;
                    }
                    if (u.username && localUser.username !== u.username) {
                        localUser.username = u.username;
                        changed = true;
                    }
                    if (u.emp_id !== undefined && localUser.empId !== u.emp_id) {
                        localUser.empId = u.emp_id;
                        changed = true;
                    }
                    const nextPrimaryWh = u.primary_warehouse_id || null;
                    if ((localUser.primary_warehouse_id || null) !== nextPrimaryWh) {
                        localUser.primary_warehouse_id = nextPrimaryWh;
                        changed = true;
                    }
                    const nextAllowedWhs = Array.isArray(u.allowed_warehouses) ? u.allowed_warehouses : [];
                    if (JSON.stringify(localUser.allowed_warehouses || []) !== JSON.stringify(nextAllowedWhs)) {
                        localUser.allowed_warehouses = nextAllowedWhs;
                        changed = true;
                    }
                    if (Array.isArray(u.custom_modules) && JSON.stringify(localUser.custom_modules || []) !== JSON.stringify(u.custom_modules)) {
                        localUser.custom_modules = u.custom_modules;
                        changed = true;
                    }
                    if (changed) {
                        localStorage.setItem('sungo_user', JSON.stringify(localUser));
                        if (typeof window.updateCurrentUserAvatar === 'function') {
                            window.updateCurrentUserAvatar(localUser.avatar_url);
                        }
                        const uName = document.getElementById('user-name');
                        if (uName && localUser.name) uName.innerText = localUser.name;
                        const sName = document.getElementById('sheet-user-name');
                        if (sName && localUser.name) sName.innerText = localUser.name;
                        const uRole = document.getElementById('user-role');
                        const lbl = (window.SungoWorkspace && window.SungoWorkspace.getRoleLabel) ? window.SungoWorkspace.getRoleLabel(localUser.role) : localUser.role;
                        if (uRole) uRole.innerText = lbl;
                        const sRole = document.getElementById('sheet-user-role');
                        if (sRole) sRole.innerText = lbl;
                        if (typeof window.reloadAppMenu === 'function') window.reloadAppMenu();
                    }
                    if (window.SungoWorkspace && Array.isArray(u.companies)) {
                        window.SungoWorkspace.companies = u.companies;
                        if (u.active_company) window.SungoWorkspace.activeCompany = u.active_company;
                        window.SungoWorkspace.isHoldingAdmin = Boolean(u.is_holding_admin);
                        window.SungoWorkspace.renderAll();
                    }
                }
            }
        })
        .catch(err => console.warn('Không thể đồng bộ /api/users/me:', err));

    // Cập nhật tên và role trên Desktop
    const userNameEl = document.getElementById('user-name');
    if (userNameEl) userNameEl.innerText = currentUser.name;
    
    const userRoleEl = document.getElementById('user-role');
    if (userRoleEl) userRoleEl.innerText = currentUser.role;
    
    const avatarBadgeEl = document.getElementById('user-avatar-badge');
    if (avatarBadgeEl) {
        if (currentUser.avatar_url) {
            avatarBadgeEl.innerHTML = `<img src="${currentUser.avatar_url}" class="w-full h-full object-cover rounded-full">`;
        } else {
            avatarBadgeEl.innerText = roleInitials;
        }
    }

    // Cập nhật tên và avatar trên Mobile Header & Mobile Sheet
    const mobileAvatar = document.getElementById('mobile-user-avatar');
    if (mobileAvatar) {
        if (currentUser.avatar_url) {
            mobileAvatar.innerHTML = `<img src="${currentUser.avatar_url}" class="w-full h-full object-cover rounded-full">`;
        } else {
            mobileAvatar.innerText = roleInitials;
        }
    }

    const sheetAvatar = document.getElementById('sheet-user-avatar');
    if (sheetAvatar) {
        if (currentUser.avatar_url) {
            sheetAvatar.innerHTML = `<img src="${currentUser.avatar_url}" class="w-full h-full object-cover rounded-2xl">`;
        } else {
            sheetAvatar.innerText = roleInitials;
        }
    }

    const sheetName = document.getElementById('sheet-user-name');
    if (sheetName) sheetName.innerText = currentUser.name;

    const sheetRole = document.getElementById('sheet-user-role');
    if (sheetRole) sheetRole.innerText = currentUser.role;
    
    const userGroups = getMenuForRole(currentUser.role, currentUser.custom_modules, window.__rolePermissions);
    if (userGroups.length === 0) return logout();
    
    let menuHtml = ''; 
    let firstMenu = null;
    let targetMenu = null;
    const rawHash = window.location.hash ? window.location.hash.replace('#', '') : null;
    const hashModule = rawHash ? rawHash.split('?')[0].split('&')[0] : null;
    
    userGroups.forEach(group => {
        menuHtml += `<div class="px-5 py-2 mt-3 border-t border-slate-800/80 pt-3 first:border-0 first:mt-0 first:pt-1"><p class="text-[10px] font-black text-slate-500 uppercase tracking-widest">${group.group}</p></div>`;
        group.items.forEach(m => {
            if (!firstMenu && m.id !== 'ai-assistant') firstMenu = m;
            if (hashModule && m.id === hashModule) targetMenu = m;
            const fbBadge = m.id === 'fb-fanpage'
                ? `<span id="sidebar-badge-fb-fanpage" class="${(window.__fbfpUnreadCount || 0) > 0 ? '' : 'hidden'} ml-auto bg-rose-500 text-white text-[10px] font-black min-w-4 h-4 px-1.5 rounded-full flex items-center justify-center shadow-xs animate-pulse">${(window.__fbfpUnreadCount || 0) > 99 ? '99+' : (window.__fbfpUnreadCount || 0)}</span>`
                : '';
            menuHtml += `<a href="javascript:void(0)" id="menu-btn-${m.id}" onclick="loadModule('${m.id}', '${m.title}'); return false;" class="menu-item flex items-center px-5 py-2.5 text-xs md:text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-amber-400 cursor-pointer transition rounded-xl mx-2 my-0.5"><i class="fas ${m.icon} w-5 text-center"></i><span class="ml-3 truncate flex-1">${m.title}</span>${fbBadge}</a>`;
        });
    });
    
    const sidebarEl = document.getElementById('sidebar-menu');
    if (sidebarEl) sidebarEl.innerHTML = menuHtml;

    // Nạp nhanh số hội thoại chưa đọc của Facebook Fanpage cho Sidebar Badge
    fetch('/api/fb-fanpage/overview?page_ids=ALL')
        .then(r => r.json())
        .then(d => {
            if (d && d.success && d.stats && typeof window.updateFbFanpageSidebarBadge === 'function') {
                window.updateFbFanpageSidebarBadge(d.stats.unread_conversations || 0);
            }
        })
        .catch(() => {});
    
    // Khởi tạo trạng thái thu gọn/mở rộng thanh Menu Desktop
    if (typeof window.initDesktopSidebar === 'function') {
        window.initDesktopSidebar();
    }
    
    // Vào app: có #module thì mở thẳng phân hệ đó, không có thì hiện màn hình Ứng Dụng (Launchpad)
    if (targetMenu) {
        loadModule(targetMenu.id, targetMenu.title);
    } else if (window.SungoLauncher) {
        history.replaceState(null, '', '#home');
        window.SungoLauncher.show({ noHash: true });
    } else if (firstMenu) {
        loadModule(firstMenu.id, firstMenu.title);
    }
}

const moduleCache = {};

async function loadModule(moduleId, title) {
    if (moduleId === 'ai-assistant') {
        if (typeof window.closeMobileSidebar === 'function') window.closeMobileSidebar();
        if (window.SungoAI) window.SungoAI.toggle(true);
        return;
    }
    if (window.SungoLauncher && window.SungoLauncher.isOpen()) window.SungoLauncher.hide();
    window.__currentModuleId = moduleId;
    document.body.setAttribute('data-module', moduleId);

    // Loại bỏ toàn bộ nút nổi (AI Assistant, Chuông thông báo) ở tất cả các hạng mục để không che khuất thành phần khác (đã có ở Launcher & Header)
    const aiFabEl = document.getElementById('sungo-ai-fab');
    const notifFabEl = document.getElementById('btn-notif-mobile');
    if (aiFabEl) {
        aiFabEl.classList.add('hidden');
        aiFabEl.style.display = 'none';
    }
    if (notifFabEl) {
        notifFabEl.classList.add('hidden');
        notifFabEl.style.display = 'none';
    }

    if (!window.location.hash || !window.location.hash.replace('#', '').startsWith(moduleId)) {
        window.location.hash = moduleId;
    }
    
    // Cập nhật tiêu đề trang trên Desktop và Mobile Header
    const pageTitleEl = document.getElementById('page-title');
    if (pageTitleEl) pageTitleEl.innerText = title;

    const mobilePageTitleEl = document.getElementById('mobile-page-title');
    if (mobilePageTitleEl) mobilePageTitleEl.innerText = title;
    
    // Đóng mobile sidebar drawer nếu đang mở
    window.closeMobileSidebar();
    
    // Cập nhật active class cho Sidebar Menu
    document.querySelectorAll('.menu-item').forEach(el => { 
        el.classList.remove('text-amber-400', 'bg-slate-800', 'font-bold', 'shadow-xs'); 
        el.classList.add('text-slate-400'); 
    });
    
    const activeBtn = document.getElementById(`menu-btn-${moduleId}`);
    if (activeBtn) { 
        activeBtn.classList.remove('text-slate-400'); 
        activeBtn.classList.add('text-amber-400', 'bg-slate-800', 'font-bold', 'shadow-xs'); 
    }
    
    // Cập nhật active class cho Mobile Bottom Tab Bar
    const userDataStr = localStorage.getItem('sungo_user');
    const currentUser = userDataStr ? JSON.parse(userDataStr) : null;
    if (currentUser) {
        window.renderMobileBottomNav(currentUser.role, moduleId);
    }
    
    const contentDiv = document.getElementById('main-content');
    if (!contentDiv) return;
    
    // Cuộn mượt lên đầu trang
    contentDiv.scrollTo({ top: 0, behavior: 'smooth' });

    // Dừng polling của Workplace nếu chuyển sang module khác
    if (window.modWorkplace && typeof window.modWorkplace.stopPolling === 'function' && moduleId !== 'workplace') {
        window.modWorkplace.stopPolling();
    }
    
    // KIỂM TRA QUYỀN TRUY CẬP (RBAC FIREWALL)
    if (currentUser && !isModuleAllowed(moduleId, currentUser)) {
        const allowedGroups = getMenuForRole(currentUser.role, currentUser.custom_modules, window.__rolePermissions);
        const firstAllowed = (allowedGroups[0] && allowedGroups[0].items[0]) ? allowedGroups[0].items[0] : null;

        contentDiv.innerHTML = `
            <div class="max-w-xl mx-auto my-12 bg-white rounded-3xl p-8 border border-red-200 shadow-xl text-center space-y-4">
                <div class="w-16 h-16 rounded-2xl bg-red-50 text-red-500 border border-red-100 flex items-center justify-center mx-auto text-2xl shadow-inner">
                    <i class="fas fa-lock"></i>
                </div>
                <div>
                    <h3 class="text-xl font-black text-slate-800">Không Có Quyền Truy Cập</h3>
                    <p class="text-xs text-slate-500 mt-1">Phân hệ: <span class="font-bold text-red-600">${title || moduleId}</span></p>
                </div>
                <div class="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-slate-700 text-left space-y-1">
                    <p class="font-bold text-amber-800 flex items-center gap-1.5"><i class="fas fa-info-circle"></i> Thông tin tài khoản:</p>
                    <p>• Họ tên: <b>${currentUser.name || 'N/A'}</b> (Mã NV: <b>${currentUser.empId || 'N/A'}</b>)</p>
                    <p>• Vai trò: <b>${currentUser.role}</b></p>
                    <p class="text-slate-500 text-[11px] pt-1">Vai trò hoặc tài khoản này chưa được cấu hình quyền xem phân hệ <b>${moduleId}</b>. Vui lòng liên hệ Quản trị viên để được phân quyền.</p>
                </div>
                ${firstAllowed ? `
                <button onclick="loadModule('${firstAllowed.id}', '${firstAllowed.title}')" class="bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold px-6 py-3 rounded-xl text-xs transition uppercase tracking-wider shadow-md">
                    <i class="fas fa-arrow-left mr-1.5"></i> Về Phân Hệ Cho Phép (${firstAllowed.title})
                </button>
                ` : ''}
            </div>
        `;
        return;
    }

    try {
        // Dọn dẹp các modal/sheet đã được đưa ra document.body từ module trước
        document.querySelectorAll('.teleported-module-modal, #mh-sheet, #mh-toast').forEach(el => el.remove());
        document.getElementById('mobile-bottom-nav')?.classList.remove('hidden');

        let targetFile = moduleId;
        if (targetFile === 'bidding-marketplace') targetFile = 'marketplace';
        if (targetFile === 'accounting-expenses') targetFile = 'expense-book';
        const res = await fetch(`/modules/${targetFile}.html?v=` + Date.now());
        if (!res.ok) throw new Error("Chưa có file");
        const html = await res.text();
        contentDiv.innerHTML = html;
        
        const scripts = contentDiv.querySelectorAll('script');
        scripts.forEach(oldScript => {
            const newScript = document.createElement('script');
            Array.from(oldScript.attributes).forEach(attr => newScript.setAttribute(attr.name, attr.value));
            
            if (oldScript.src) {
                newScript.src = oldScript.src;
            } else {
                newScript.appendChild(document.createTextNode(oldScript.innerHTML));
            }
            oldScript.parentNode.replaceChild(newScript, oldScript);
        });
        
    } catch (err) { 
        contentDiv.innerHTML = `<div class="flex flex-col items-center justify-center h-64 text-slate-400"><i class="fas fa-solar-panel text-4xl mb-3 text-amber-500"></i><p class="font-bold text-sm">Phân hệ đang được hoàn thiện.</p><p class="text-xs text-slate-400 mt-1">Vui lòng quay lại sau.</p></div>`; 
    }
}
window.loadModule = loadModule;

// ====================================================================
// TIỆN ÍCH TOAST & SAO CHÉP CLIPBOARD TOÀN HỆ THỐNG
// ====================================================================
window.showToast = function(msg, type = 'success') {
    let container = document.getElementById('global-toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'global-toast-container';
        container.className = 'fixed bottom-5 right-5 z-[99999] flex flex-col gap-2 pointer-events-none max-w-sm w-auto';
        document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    const isSuccess = type === 'success';
    toast.className = `pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-2xl shadow-2xl text-xs sm:text-sm font-bold border transition-all duration-300 transform translate-y-4 opacity-0 ${
        isSuccess 
            ? 'bg-slate-900/95 text-white border-slate-700 shadow-slate-900/50 backdrop-blur-md' 
            : 'bg-rose-900/95 text-rose-100 border-rose-700 shadow-rose-900/50 backdrop-blur-md'
    }`;

    const icon = isSuccess ? '<i class="fas fa-check-circle text-emerald-400 text-base shrink-0"></i>' : '<i class="fas fa-exclamation-circle text-rose-400 text-base shrink-0"></i>';
    toast.innerHTML = `${icon} <span class="truncate">${msg}</span>`;
    container.appendChild(toast);

    requestAnimationFrame(() => {
        toast.classList.remove('translate-y-4', 'opacity-0');
    });

    setTimeout(() => {
        toast.classList.add('translate-y-4', 'opacity-0');
        setTimeout(() => toast.remove(), 300);
    }, 2500);
};

window.copyToClipboard = async function(text, label = 'nội dung') {
    if (text === undefined || text === null) return;
    const cleanText = String(text).trim();
    if (!cleanText) return;

    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(cleanText);
        } else {
            const textArea = document.createElement('textarea');
            textArea.value = cleanText;
            textArea.style.position = 'fixed';
            textArea.style.left = '-999999px';
            textArea.style.top = '-999999px';
            document.body.appendChild(textArea);
            textArea.focus();
            textArea.select();
            document.execCommand('copy');
            textArea.remove();
        }
        window.showToast(`📋 Đã sao chép ${label}: "${cleanText}"`, 'success');
    } catch(err) {
        console.error('Lỗi sao chép:', err);
        window.prompt('Nhấn Ctrl+C / Cmd+C để sao chép:', cleanText);
    }
};

window.openZaloChatForCustomer = async function(phone, name) {
    if (!phone) {
        alert('Khách hàng này chưa có số điện thoại!');
        return;
    }
    try {
        const res = await fetch('/api/zalo-crm/lookup-by-phone?phone=' + encodeURIComponent(phone));
        const json = await res.json();
        if (json.success && json.data && json.data.customer_id) {
            window.__zcrm_open_customer_id = json.data.customer_id;
        }
    } catch(e) {}
    loadModule('zalo-crm', 'Zalo Bán Hàng & CSKH');
};

window.openTrashBinModule = function(filterType = 'ALL') {
    window.__initialTrashBinFilter = filterType || 'ALL';
    if (window.SungoLauncher && typeof window.SungoLauncher.isOpen === 'function' && window.SungoLauncher.isOpen()) {
        window.SungoLauncher.hide();
    }
    window.location.hash = '#trash-bin';
    if (typeof loadModule === 'function') {
        loadModule('trash-bin', 'Thùng Rác Duyệt Xóa (2 Lớp)');
    }
};

window.addEventListener('hashchange', () => {
    const raw = window.location.hash ? window.location.hash.replace('#', '') : '';
    const modId = raw.split('?')[0].split('&')[0];
    if (!modId) return;
    if (modId === 'home') {
        if (window.SungoLauncher) window.SungoLauncher.show({ noHash: true });
        return;
    }
    if (window.SungoLauncher && window.SungoLauncher.isOpen()) window.SungoLauncher.hide();
    let found = null;
    for (const g of ALL_SYSTEM_GROUPS) {
        const it = g.items.find(x => x.id === modId);
        if (it) { found = it; break; }
    }
    if (found && window.__currentModuleId !== modId) {
        loadModule(found.id, found.title);
    }
});

// =========================================================================
// SỬA LỖI IN ẤN TRÊN APP ANDROID / SAMSUNG (ONE UI WEBVIEW PRINT SPOOLER)
// App Android cũ dùng off-screen 0x0 WebView + activePrintWebView = null sớm
// khiến Samsung Print Service bị trắng trang hoặc không mở được hộp thoại in.
// Chuyển toàn bộ window.open('', '_blank') -> render trực tiếp trong Main WebView
// và gọi Capacitor SungoNative.printCurrentPage() (WebView đã attach & layout thật).
// =========================================================================
(function installAndroidNativePrintFix() {
    function isAndroidNative() {
        return Boolean(
            window.SungoAndroidHost ||
            (window.SungoIOS && window.SungoIOS.platform === 'android') ||
            (/Android/i.test(navigator.userAgent || '') && window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())
        );
    }

    function shareFileNatively(file) {
        return new Promise((resolve, reject) => {
            if (!file) return reject(new Error('Không có tệp để chia sẻ'));
            const reader = new FileReader();
            reader.onloadend = () => {
                try {
                    const res = String(reader.result || '');
                    const idx = res.indexOf(',');
                    const b64 = idx > -1 ? res.slice(idx + 1) : res;
                    const fname = file.name || ('SUNGO_' + Date.now() + '.png');
                    const mime = file.type || 'image/png';
                    const plug = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SungoNative;
                    if (window.SungoAndroidHost && typeof window.SungoAndroidHost.shareBase64File === 'function') {
                        window.SungoAndroidHost.shareBase64File(b64, fname, mime);
                        return resolve();
                    }
                    const fallbackPreview = () => {
                        if (plug && typeof plug.previewBase64File === 'function') {
                            plug.previewBase64File({ base64: b64, fileName: fname, mimeType: mime })
                                .then(() => resolve())
                                .catch(() => {
                                    if (window.SungoAndroidHost && typeof window.SungoAndroidHost.previewBase64File === 'function') {
                                        window.SungoAndroidHost.previewBase64File(b64, fname, mime);
                                        return resolve();
                                    }
                                    reject(new Error('Native share bridge unavailable'));
                                });
                            return;
                        }
                        if (window.SungoAndroidHost && typeof window.SungoAndroidHost.previewBase64File === 'function') {
                            window.SungoAndroidHost.previewBase64File(b64, fname, mime);
                            return resolve();
                        }
                        reject(new Error('Native share bridge unavailable'));
                    };
                    if (plug && typeof plug.shareBase64File === 'function') {
                        plug.shareBase64File({ base64: b64, fileName: fname, mimeType: mime })
                            .then(() => resolve())
                            .catch(() => fallbackPreview());
                        return;
                    }
                    fallbackPreview();
                } catch (e) {
                    reject(e);
                }
            };
            reader.onerror = () => reject(new Error('Không đọc được tệp để chia sẻ'));
            reader.readAsDataURL(file);
        });
    }

    function installNativeSharePolyfill() {
        const hasNativeBridge = Boolean(
            (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SungoNative && (window.Capacitor.Plugins.SungoNative.shareBase64File || window.Capacitor.Plugins.SungoNative.previewBase64File)) ||
            (window.SungoAndroidHost && (window.SungoAndroidHost.shareBase64File || window.SungoAndroidHost.previewBase64File))
        );
        if (!hasNativeBridge) return;
        const canShareFn = function(data) {
            if (data && Array.isArray(data.files) && data.files.length > 0) return true;
            return false;
        };
        const shareFn = function(data) {
            if (data && Array.isArray(data.files) && data.files.length > 0) {
                return shareFileNatively(data.files[0]);
            }
            return Promise.reject(new Error('Chỉ hỗ trợ chia sẻ tệp/ảnh'));
        };
        try {
            Object.defineProperty(navigator, 'canShare', { configurable: true, writable: true, value: canShareFn });
            Object.defineProperty(navigator, 'share', { configurable: true, writable: true, value: shareFn });
        } catch (_) {
            try { navigator.canShare = canShareFn; navigator.share = shareFn; } catch (_2) {}
        }
    }

    function invokeNativePrint() {
        try {
            if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SungoNative && typeof window.Capacitor.Plugins.SungoNative.printCurrentPage === 'function') {
                window.Capacitor.Plugins.SungoNative.printCurrentPage();
                return true;
            }
        } catch (_) {}
        try {
            if (window.SungoAndroidHost && typeof window.SungoAndroidHost.printCurrentPage === 'function') {
                window.SungoAndroidHost.printCurrentPage();
                return true;
            }
        } catch (_) {}
        return false;
    }

    function closeAndroidPrintOverlay() {
        const old = document.getElementById('sungo-android-print-overlay');
        if (old) old.remove();
        document.documentElement.classList.remove('sungo-ap-active');
        if (window.__sungoApOrigTitle !== undefined) {
            document.title = window.__sungoApOrigTitle;
            window.__sungoApOrigTitle = undefined;
        }
    }

    function openAndroidInPagePrint(htmlBuffer) {
        if (!htmlBuffer || !String(htmlBuffer).trim()) return;
        closeAndroidPrintOverlay();

        const parser = new DOMParser();
        const parsed = parser.parseFromString(String(htmlBuffer), 'text/html');
        const docTitle = (parsed.title || '').trim();
        if (docTitle) {
            window.__sungoApOrigTitle = document.title;
            document.title = docTitle;
        }

        // Gỡ script & thanh nút thừa trong HTML in để tránh gọi lặp window.print()
        parsed.querySelectorAll('script, #erp-action-bar, .no-print-bar').forEach(el => el.remove());

        const styleParts = [];
        parsed.querySelectorAll('style').forEach(st => {
            if (st.textContent) styleParts.push(st.textContent);
            st.remove();
        });

        const overlay = document.createElement('div');
        overlay.id = 'sungo-android-print-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483645;background:#e2e8f0;display:flex;flex-direction:column;overflow:hidden;';

        const basePrintCss = document.createElement('style');
        basePrintCss.textContent = `
            #sungo-android-print-overlay .sungo-ap-bar {
                background:#0f172a;color:#fff;padding:10px 14px;
                padding-top:max(10px, env(safe-area-inset-top, 10px));
                display:flex;align-items:center;justify-content:space-between;gap:8px;
                border-bottom:3px solid #f59e0b;flex-shrink:0;
                font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
            }
            #sungo-android-print-overlay .sungo-ap-scroll {
                flex:1;overflow:auto;-webkit-overflow-scrolling:touch;padding:12px;
                display:flex;justify-content:center;align-items:flex-start;
            }
            #sungo-android-print-sheet {
                background:#fff;color:#0f172a;width:100%;max-width:860px;min-height:400px;
                border-radius:10px;box-shadow:0 8px 30px rgba(15,23,42,.22);padding:12px;
                box-sizing:border-box;
            }
            @media print {
                html, body { background:#fff !important; margin:0 !important; padding:0 !important; height:auto !important; overflow:visible !important; }
                body > :not(#sungo-android-print-overlay) { display:none !important; }
                #sungo-android-print-overlay {
                    position:static !important; inset:auto !important; display:block !important;
                    background:#fff !important; overflow:visible !important; height:auto !important;
                }
                #sungo-android-print-overlay .sungo-ap-bar { display:none !important; }
                #sungo-android-print-overlay .sungo-ap-scroll {
                    display:block !important; overflow:visible !important; padding:0 !important;
                }
                #sungo-android-print-sheet {
                    max-width:none !important; width:100% !important; min-height:0 !important;
                    border-radius:0 !important; box-shadow:none !important; padding:0 !important; margin:0 !important;
                }
            }
        `;
        overlay.appendChild(basePrintCss);

        if (styleParts.length) {
            const docStyle = document.createElement('style');
            docStyle.textContent = styleParts.join('\n');
            overlay.appendChild(docStyle);
        }

        const bar = document.createElement('div');
        bar.className = 'sungo-ap-bar';
        bar.innerHTML = `
            <button type="button" id="sungo-ap-close" style="background:#ef4444;color:#fff;border:none;padding:9px 12px;border-radius:9px;font-weight:800;font-size:12px;cursor:pointer;">✕ Đóng</button>
            <button type="button" id="sungo-ap-share" style="background:#059669;color:#fff;border:none;padding:9px 12px;border-radius:9px;font-weight:800;font-size:12px;cursor:pointer;">📤 App in / Zalo</button>
            <button type="button" id="sungo-ap-print" style="background:#2563eb;color:#fff;border:none;padding:9px 14px;border-radius:9px;font-weight:800;font-size:12px;cursor:pointer;">🖨️ In ngay</button>
        `;
        overlay.appendChild(bar);

        const scrollWrap = document.createElement('div');
        scrollWrap.className = 'sungo-ap-scroll';
        const sheet = document.createElement('div');
        sheet.id = 'sungo-android-print-sheet';
        sheet.innerHTML = parsed.body ? parsed.body.innerHTML : String(htmlBuffer);
        // Reset scale transform nếu phiếu có inline transform zoom
        sheet.querySelectorAll('.print-sheet, .desktop-document-sheet').forEach(el => {
            el.style.transform = 'none';
            el.style.width = '100%';
            el.style.maxWidth = '100%';
        });
        scrollWrap.appendChild(sheet);
        overlay.appendChild(scrollWrap);

        document.documentElement.classList.add('sungo-ap-active');
        document.body.appendChild(overlay);

        bar.querySelector('#sungo-ap-close').onclick = closeAndroidPrintOverlay;
        bar.querySelector('#sungo-ap-print').onclick = () => invokeNativePrint();
        bar.querySelector('#sungo-ap-share').onclick = async () => {
            const shareBtn = bar.querySelector('#sungo-ap-share');
            const origTxt = shareBtn.innerHTML;
            shareBtn.disabled = true;
            shareBtn.innerHTML = '⏳ Đang tạo...';
            try {
                if (typeof window.html2canvas !== 'function') {
                    await new Promise((res, rej) => {
                        const s = document.createElement('script');
                        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
                        s.onload = res; s.onerror = rej;
                        document.head.appendChild(s);
                    });
                }
                const canvas = await window.html2canvas(sheet, { scale: 2, useCORS: true, allowTaint: true, backgroundColor: '#ffffff' });
                const blob = await (await fetch(canvas.toDataURL('image/png'))).blob();
                const safeName = (document.title || 'SUNGO_Phieu').replace(/[^a-zA-Z0-9\-_À-ỹà-ỹ\s]/g, '').trim().replace(/\s+/g, '_') + '.png';
                await shareFileNatively(new File([blob], safeName, { type: 'image/png' }));
            } catch (e) {
                alert('Không thể chia sẻ sang app khác: ' + (e.message || e));
            } finally {
                shareBtn.disabled = false;
                shareBtn.innerHTML = origTxt;
            }
        };

        // Đợi ảnh (logo, VietQR, dấu mộc) tải xong tối đa 1.4 giây rồi mới gọi hộp thoại In Android/Samsung
        const imgs = Array.from(sheet.querySelectorAll('img'));
        let fired = false;
        const doPrint = () => {
            if (fired) return;
            fired = true;
            requestAnimationFrame(() => setTimeout(() => invokeNativePrint(), 180));
        };
        if (!imgs.length) {
            doPrint();
        } else {
            let pending = 0;
            imgs.forEach(img => {
                if (!img.complete) {
                    pending++;
                    const doneOne = () => { if (--pending <= 0) doPrint(); };
                    img.addEventListener('load', doneOne, { once: true });
                    img.addEventListener('error', doneOne, { once: true });
                }
            });
            if (pending === 0) doPrint();
            else setTimeout(doPrint, 1400);
        }
    }

    function applyPatch() {
        if (!isAndroidNative()) return;
        installNativeSharePolyfill();
        if (window.__sungoAndroidPrintEngineReady) return;
        window.__sungoAndroidPrintEngineReady = true;

        window.__sungoAndroidPrintHtml = openAndroidInPagePrint;
        window.__sungoAndroidClosePrint = closeAndroidPrintOverlay;
        window.__sungoAndroidShareFile = shareFileNatively;

        const prevPrint = window.print;
        window.print = function() {
            if (!invokeNativePrint() && typeof prevPrint === 'function') {
                prevPrint.call(window);
            }
        };

        const prevOpen = window.open;
        window.open = function(url, target, features) {
            const cleanUrl = String(url || '').trim();
            if (!cleanUrl || cleanUrl === 'about:blank') {
                let buffer = '';
                let flushed = false;
                const flush = () => {
                    if (flushed || !buffer.trim()) return;
                    flushed = true;
                    openAndroidInPagePrint(buffer);
                };
                const fakeDoc = {
                    open: function() { buffer = ''; return fakeDoc; },
                    write: function(h) { buffer += String(h || ''); clearTimeout(fakeDoc._t); fakeDoc._t = setTimeout(flush, 260); },
                    writeln: function(h) { fakeDoc.write(String(h || '') + '\n'); },
                    close: function() { clearTimeout(fakeDoc._t); setTimeout(flush, 60); },
                    body: { innerHTML: '' }
                };
                return { document: fakeDoc, focus: function() {}, print: function() { flush(); }, close: function() { closeAndroidPrintOverlay(); }, closed: false };
            }
            return typeof prevOpen === 'function' ? prevOpen.call(window, url, target, features) : null;
        };
    }

    applyPatch();
    document.addEventListener('DOMContentLoaded', applyPatch);
    window.addEventListener('load', () => {
        window.__sungoAndroidPrintEngineReady = false;
        applyPatch();
    });
})();

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}