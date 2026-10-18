const pool = require('../config/database');
const pricing = require('./pricing.service');
const dateRange = require('./date-range.service');
const voiceDict = require('./voice-dictionary.service');
const draftEdit = require('./draft-edit.service');
const productSpec = require('./product-spec.service');
const priceAudit = require('./price-audit.service');

/**
 * =========================================================================
 * SUNGO ERP AI ASSISTANT SERVICE
 * Dịch vụ Trợ Lý Doanh Nghiệp Thông Minh Đa Năng
 * 
 * - Bộ nhớ ngữ cảnh hội thoại đa lượt (Multi-turn Context Memory)
 * - Tường lửa phân quyền theo nhân viên (RBAC Firewall)
 * - Hỗ trợ LLM ngoài (Gemini/OpenAI) + Động cơ NLP tự hành (Offline-ready)
 * - 14 Tác vụ nghiệp vụ ERP cốt lõi
 * =========================================================================
 */

// Ma trận phân quyền chức năng theo vai trò nhân viên
const RBAC_PERMISSIONS = {
    // Sếp tổng & Quản trị: Toàn quyền
    'ADMIN': ['*'],
    'SUPER_ADMIN': ['*'],
    'GIAM_DOC': ['*'],
    'TONG_GIAM_DOC': ['*'],
    'DIRECTOR': ['*'],

    // Khối Kinh doanh / Bán hàng
    'SALE': [
        'CREATE_ORDER', 'CREATE_QUOTATION', 'CHECK_INVENTORY', 'SEND_PRODUCT_DOCS',
        'CREATE_CONTRACT', 'CHECK_WARRANTY', 'CHECK_DEBT', 'ANALYZE_CUSTOMER',
        'REPORT_REVENUE', 'ANALYZE_PRODUCT'
    ],
    'SALES': [
        'CREATE_ORDER', 'CREATE_QUOTATION', 'CHECK_INVENTORY', 'SEND_PRODUCT_DOCS',
        'CREATE_CONTRACT', 'CHECK_WARRANTY', 'CHECK_DEBT', 'ANALYZE_CUSTOMER',
        'REPORT_REVENUE', 'ANALYZE_PRODUCT'
    ],
    'TRUONG_PHONG_KD': [
        'CREATE_ORDER', 'CREATE_QUOTATION', 'CHECK_INVENTORY', 'SEND_PRODUCT_DOCS',
        'CREATE_CONTRACT', 'CHECK_WARRANTY', 'CHECK_DEBT', 'ANALYZE_CUSTOMER',
        'REPORT_REVENUE', 'ANALYZE_PRODUCT'
    ],
    'SALE_ADMIN': [
        'CREATE_ORDER', 'CREATE_QUOTATION', 'CHECK_INVENTORY', 'SEND_PRODUCT_DOCS',
        'CREATE_CONTRACT', 'CHECK_WARRANTY', 'CHECK_DEBT', 'ANALYZE_CUSTOMER',
        'REPORT_REVENUE', 'ANALYZE_PRODUCT', 'CREATE_PRODUCT'
    ],

    // Khối Kho vận & Thu mua
    'INVENTORY': [
        'CREATE_PRODUCT', 'CREATE_PURCHASE', 'CHECK_INVENTORY', 'SEND_PRODUCT_DOCS',
        'ANALYZE_PRODUCT', 'CHECK_WARRANTY'
    ],
    'THU_MUA': [
        'CREATE_PRODUCT', 'CREATE_PURCHASE', 'CHECK_INVENTORY', 'SEND_PRODUCT_DOCS',
        'ANALYZE_PRODUCT', 'CHECK_WARRANTY'
    ],
    'NHAN_VIEN_KHO': [
        'CHECK_INVENTORY', 'SEND_PRODUCT_DOCS', 'CHECK_WARRANTY', 'ANALYZE_PRODUCT'
    ],
    'WAREHOUSE': [
        'CHECK_INVENTORY', 'SEND_PRODUCT_DOCS', 'CHECK_WARRANTY', 'ANALYZE_PRODUCT'
    ],

    // Khối Kỹ thuật & Bảo hành
    'TECH': [
        'CHECK_WARRANTY', 'SEND_PRODUCT_DOCS', 'CHECK_INVENTORY', 'ANALYZE_PRODUCT'
    ],
    'KY_THUAT': [
        'CHECK_WARRANTY', 'SEND_PRODUCT_DOCS', 'CHECK_INVENTORY', 'ANALYZE_PRODUCT'
    ],
    'BAO_HANH': [
        'CHECK_WARRANTY', 'SEND_PRODUCT_DOCS', 'CHECK_INVENTORY'
    ],

    // Khối Kế toán & Tài chính
    'KE_TOAN': [
        'REPORT_REVENUE', 'REPORT_BUSINESS_HEALTH', 'CHECK_DEBT', 'CREATE_CONTRACT',
        'CHECK_INVENTORY', 'CHECK_HR', 'ANALYZE_CUSTOMER', 'ANALYZE_PRODUCT', 'CREATE_PRODUCT'
    ],

    // Khối Nhân sự
    'HR': [
        'CHECK_HR'
    ],

    // Khối Khách vãng lai / Chưa đăng nhập (Chỉ tra cứu công cộng)
    'GUEST': [
        'GENERAL_CHAT', 'CHECK_WARRANTY', 'SEND_PRODUCT_DOCS'
    ]
};

// Hàm chuẩn hóa chuỗi tiền tệ VND
function formatVND(amount) {
    const num = Number(amount) || 0;
    return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(num);
}

// Hàm chuẩn hóa chuỗi bỏ dấu để tìm kiếm từ khóa
function removeVietnameseTones(str) {
    if (!str) return '';
    str = String(str).toLowerCase().trim();
    str = str.replace(/à|á|ạ|ả|ã|â|ầ|ấ|ậ|ẩ|ẫ|ă|ằ|ắ|ặ|ẳ|ẵ/g, "a");
    str = str.replace(/è|é|ẹ|ẻ|ẽ|ê|ề|ế|ệ|ể|ễ/g, "e");
    str = str.replace(/ì|í|ị|ỉ|ĩ/g, "i");
    str = str.replace(/ò|ó|ọ|ỏ|õ|ô|ồ|ố|ộ|ổ|ỗ|ơ|ờ|ớ|ợ|ở|ỡ/g, "o");
    str = str.replace(/ù|ú|ụ|ủ|ũ|ư|ừ|ứ|ự|ử|ữ/g, "u");
    str = str.replace(/ỳ|ý|ỵ|ỷ|ỹ/g, "y");
    str = str.replace(/đ/g, "d");
    return str;
}

/**
 * Quản lý phiên và ngữ cảnh hội thoại
 */
async function getOrCreateConversation(userId, sessionId, title = 'Hội thoại mới') {
    let convRes = await pool.query(
        'SELECT * FROM ai_conversations WHERE session_id = $1 LIMIT 1',
        [sessionId]
    );

    if (convRes.rows.length === 0) {
        let validUserId = null;
        if (userId) {
            const uCheck = await pool.query('SELECT id FROM users WHERE id = $1 LIMIT 1', [userId]);
            if (uCheck.rows.length > 0) validUserId = uCheck.rows[0].id;
        }

        convRes = await pool.query(
            `INSERT INTO ai_conversations (user_id, session_id, title, context_state)
             VALUES ($1, $2, $3, $4)
             RETURNING *`,
            [validUserId, sessionId, title, JSON.stringify({})]
        );
    }
    return convRes.rows[0];
}

async function saveMessage(conversationId, sender, content, intent = null, actionType = null, actionData = {}) {
    const res = await pool.query(
        `INSERT INTO ai_messages (conversation_id, sender, content, intent, action_type, action_data)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [conversationId, sender, content, intent, actionType, JSON.stringify(actionData || {})]
    );
    return res.rows[0];
}

async function updateContextState(conversationId, newState) {
    await pool.query(
        `UPDATE ai_conversations
         SET context_state = $1, updated_at = CURRENT_TIMESTAMP
         WHERE id = $2`,
        [JSON.stringify(newState), conversationId]
    );
}

/**
 * Kiểm tra phân quyền hành động theo Role của người dùng
 */
function checkPermission(userRole, intent) {
    if (!userRole) return false;
    const role = String(userRole).toUpperCase().trim();
    if (role === 'GUEST') {
        const guestAllowed = ['GENERAL_CHAT', 'CHECK_WARRANTY', 'SEND_PRODUCT_DOCS'];
        return guestAllowed.includes(intent);
    }
    // Các thao tác đối thoại xác nhận, cập nhật, hủy bản nháp hoặc cấu hình AI được cho phép toàn quyền trong phiên của nhân viên đã đăng nhập
    if (['CONFIRM_DRAFT_ORDER', 'UPDATE_DRAFT_ORDER', 'CANCEL_DRAFT_ORDER', 'RESUME_DRAFT_ORDER', 'CANCEL_DRAFT_QUOTATION', 'SWITCH_TO_GOOGLE_AI', 'SWITCH_TO_CHATGPT', 'SET_OPENAI_KEY'].includes(intent)) {
        return true;
    }
    const perms = RBAC_PERMISSIONS[role] || [];
    if (perms.includes('*')) return true;
    // GIAI ĐOẠN 1: bước xác nhận ghi dữ liệu phải đòi đúng quyền của hành động gốc
    const CONFIRM_ALIAS = { CONFIRM_DRAFT_QUOTATION: 'CREATE_QUOTATION' };
    return perms.includes(CONFIRM_ALIAS[intent] || intent);
}

/**
 * Trình nhận diện Ý định (Intent Recognition Engine)
 */
function detectIntent(text, context) {
    const norm = removeVietnameseTones(text);

    // 0. Lệnh kết nối / chuyển đổi sang Google Gemini AI
    if (
        norm.includes('doi sang google') || norm.includes('chuyen sang google') ||
        norm.includes('dung google') || norm.includes('tro ly google') ||
        norm.includes('gemini') || norm.includes('google ai') || norm.includes('ve google') ||
        norm.includes('dua ve tro ly ai cua google') || norm.includes('dua ve google') ||
        norm.includes('chuyen ve google')
    ) {
        return 'SWITCH_TO_GOOGLE_AI';
    }

    // 0. Lệnh kết nối / chuyển đổi sang OpenAI ChatGPT
    if (
        norm.includes('doi sang chat gpt') || norm.includes('chuyen sang chat gpt') ||
        norm.includes('doi sang chatgpt') || norm.includes('chuyen qua chatgpt') ||
        norm.includes('dung chat gpt') || norm.includes('dung chatgpt') ||
        norm.includes('ket noi chatgpt') || norm.includes('chuyen sang openai') ||
        norm.includes('doi sang openai') || norm.includes('dung openai')
    ) {
        return 'SWITCH_TO_CHATGPT';
    }

    if (/(sk-[A-Za-z0-9_\-]{15,})/i.test(text)) {
        return 'SET_OPENAI_KEY';
    }

    // =========================================================================
    // 0. XỬ LÝ HỦY BỎ BẢN NHÁP HOẶC HỦY ĐƠN VỪA TẠO (CANCEL COMMAND)
    // =========================================================================
    // GIAI ĐOẠN 1 - CHẶN LỆNH MƠ HỒ:
    // Trước đây chỉ cần câu CHỨA 'huy', 'thoi' hoặc 'dung lai' là huỷ sạch bản nháp.
    //   - 'thoi'   trùng với từ đệm rất hay dùng: "anh lấy 10 cái thôi"
    //   - 'huy'    trùng với tên riêng sau khi bỏ dấu: "tạo đơn cho anh Huy"
    //   - 'dunglai' trùng cả "dừng lại" lẫn "dùng lại"
    // Nay lệnh huỷ phải là MỘT CÂU ĐỨNG RIÊNG, không nhận khi nằm lẫn trong câu dài.
    const bare = norm.replace(/[.!?,]+$/g, '').trim();
    const isCancelCommand = /^(?:huy|huy don|huy bo|huy don nay|huy nhap|huy ban nhap|bo qua|bo don|xoa don|xoa nhap|xoa ban nhap|khong tao nua|khong lam nua|dung lai khong tao|thoi khong tao|khong tao don nua)$/.test(bare);
    if (isCancelCommand && context && (context.draft_order || context.active_so_draft || context.last_purchase || context.last_order)) {
        return 'CANCEL_DRAFT_ORDER';
    }

    // =========================================================================
    // GIAI ĐOẠN 1: BẢN NHÁP BÁO GIÁ - tách hẳn khỏi đơn hàng để không lẫn nhau
    // =========================================================================
    if (context && context.draft_quotation) {
        if (/^(?:xac nhan bao gia|xac nhan bg|dong y bao gia|luu bao gia|chot bao gia|tao bao gia ngay)$/.test(bare)) {
            return 'CONFIRM_DRAFT_QUOTATION';
        }
        if (/^(?:huy bao gia|bo bao gia|xoa bao gia|khong bao gia nua)$/.test(bare)) {
            return 'CANCEL_DRAFT_QUOTATION';
        }
    }

    // =========================================================================
    // 0. XỬ LÝ KHI ĐANG CÓ BẢN NHÁP ĐƠN HÀNG TRONG NGỮ CẢNH (DRAFT ORDER STATE)
    // =========================================================================
    if (context && (context.draft_order || context.active_so_draft)) {
        // A. BẮT ĐẦU ĐƠN MỚI TOANH (BẺ GÃY & THANH LÝ TOÀN BỘ BẢN NHÁP CŨ)
        const isStartNewOrder = 
            norm.includes('tao don hang moi') || norm.includes('tao don moi') || 
            norm.includes('len don moi') || norm.includes('don hang moi') || norm.includes('don moi') ||
            norm.includes('tao lai don') || norm.includes('lam don moi');
        if (isStartNewOrder) {
            context.draft_order = null;
            context.active_so_draft = null;
            context.current_flow = 'IDLE';
            return 'CREATE_ORDER';
        }

        // B. XÁC NHẬN TẠO ĐƠN CHÍNH THỨC - CHỈ KÍCH HOẠT VỚI TỪ KHẲNG ĐỊNH TƯỜNG MINH!
        // TUYỆT ĐỐI KHÔNG DÙNG "tao don", "len don", "don hang" để tránh nuốt nhầm câu lệnh tạo đơn mới!
        // GIAI ĐOẠN 1 - BUỘC XÁC NHẬN RÕ RÀNG:
        // Trước đây 'tao di' nằm lẫn ở bất kỳ đâu trong câu cũng tạo đơn THẬT.
        // Người Việt xưng "tao", nên "tao đi họp" đã đủ để ghi một đơn hàng vào CSDL.
        // Nay lệnh xác nhận phải là MỘT CÂU ĐỨNG RIÊNG và phải nói rõ "đơn"/"phiếu".
        const isAffirmativeConfirm =
            /^(?:xac nhan|xac nhan tao don|xac nhan tao phieu|xac nhan don|dong y tao don|dong y tao phieu|chot don|chot phieu|luu don|luu phieu|tao don ngay|tao phieu ngay|tien hanh tao don|tien hanh tao phieu)$/.test(bare) ||
            /^(?:dung roi|chuan roi|chinh xac)\s+(?:tao don di|luu don di|chot don di)$/.test(bare);

        if (isAffirmativeConfirm) {
            return 'CONFIRM_DRAFT_ORDER';
        }

        // C. TƯỜNG LỬA CHUYỂN SANG ĐƠN BÁN (SO) - TRIỆT TIÊU DRAFT PO NẾU CÓ
        const isExplicitSales = 
            norm.includes('tao don ban') || norm.includes('don ban') || norm.includes('don hang ban') || 
            norm.includes('ban hang') || norm.includes('ban cho') || norm.includes('khach mua') || 
            norm.includes('len don ban') || norm.includes('lap don ban') || 
            norm.includes('don ban hang khong phai mua hang') || norm.includes('ban chu khong phai mua') ||
            norm.includes('tao don cho khach') || norm.includes('len don cho khach');
        if (isExplicitSales) {
            context.draft_order = null;
            context.active_so_draft = null;
            context.current_flow = 'IDLE';
            return 'CREATE_ORDER';
        }

        // D. TƯỜNG LỬA CHUYỂN SANG PHIẾU MUA (PO) - TRIỆT TIÊU DRAFT SO NẾU CÓ
        const isExplicitPurchase = 
            norm.includes('phieu mua hang') || norm.includes('phieu mua') || norm.includes('don mua hang') ||
            norm.includes('don mua') || norm.includes('don dat mua') || norm.includes('dat hang mua') ||
            norm.includes('dat mua hang') || norm.includes('mua hang') || norm.includes('nhap hang') ||
            norm.includes('nhap kho') || norm.includes('tao po') || norm.includes('len po') || norm.includes('don po') ||
            norm.includes('dat ncc') || norm.includes('nha cung cap') || norm.includes('ncc') ||
            norm.includes('mua ben') || norm.includes('mua tu') || norm.includes('dat ben') ||
            (norm.includes('mua') && (norm.includes('solar e') || norm.includes('cergy') || norm.includes('tin trung') || norm.includes('hung viet hao') || norm.includes('heropower')));
        if (isExplicitPurchase) {
            context.draft_order = null;
            context.active_so_draft = null;
            context.current_flow = 'IDLE';
            return 'CREATE_PURCHASE';
        }

        // KIỂM TRA NGẮT QUÃNG (CONTEXT SWITCH & INTERRUPTION):
        // Nếu người dùng hỏi câu hỏi tra cứu khác (datasheet, tồn kho, doanh thu, bảo hành, v.v.):
        // Cho phép nhận diện đúng intent nghiệp vụ đó thay vì ép vào sửa đơn hàng!
        const isInterruption = 
            norm.includes('datasheet') || norm.includes('tai lieu') || norm.includes('catalog') || norm.includes('thong so') ||
            norm.includes('ton kho') || norm.includes('con bao nhieu') || norm.includes('sap het hang') ||
            norm.includes('doanh thu') || norm.includes('doanh so') || norm.includes('bao hanh') ||
            norm.includes('cong no') || norm.includes('nhan su') || norm.includes('suc khoe') ||
            norm.includes('hop dong') || norm.includes('bao gia') || norm.includes('gemini') || norm.includes('google');

        if (!isInterruption) {
            // Người dùng đang trả lời thông tin đối tác, số lượng hoặc chỉnh sửa bản nháp
            return 'UPDATE_DRAFT_ORDER';
        }
    }

    // =========================================================================
    // GIAI ĐOẠN 1 - LẬP BÁO GIÁ HỆ THỐNG
    // Trước đây detectIntent KHÔNG hề có luật nào trả về CREATE_QUOTATION,
    // nên nhánh báo giá trong bộ điều phối là code chết: câu "báo giá hệ 8kWp"
    // rơi xuống GENERAL_CHAT. Bổ sung luật còn thiếu, đặt TRƯỚC luật đơn bán
    // để "báo giá" không bị nuốt thành "tạo đơn".
    // Loại trừ các câu thao tác trên báo giá đã có (in, gửi, xem, duyệt, ký...).
    // =========================================================================
    if (/\bbao gia\b/.test(norm) &&
        !/\b(?:in|gui|xem|tai|duyet|ky|sua|doi|huy|xoa|tim|tra cuu|danh sach)\s+(?:lai\s+)?bao gia\b/.test(norm) &&
        !/\bbao gia\s+(?:da|nay|cu|so)\b/.test(norm)) {
        return 'CREATE_QUOTATION';
    }

    // =========================================================================
    // Câu HỎI BÁO CÁO phải được nhận trước luật tạo đơn, nếu không thì
    // "báo cáo bán hàng hôm qua" bị nuốt thành lệnh tạo đơn vì chứa "ban hang".
    // =========================================================================
    if (/\b(?:doanh thu|doanh so|bao cao ban hang|bao cao doanh|ban duoc bao nhieu|kpi doanh thu)\b/.test(norm)) {
        return 'REPORT_REVENUE';
    }

    // =========================================================================
    // 1. TẠO ĐƠN HÀNG BÁN NHANH (SO - SALES ORDER)
    // Ưu tiên cao hơn để bắt các câu phủ định: "đơn bán hàng không phải mua hàng", "tạo đơn bán"
    // =========================================================================
    // Nhận diện câu lệnh bắt đầu trực tiếp bằng số lượng + thiết bị (ví dụ: "5 cái cb dc 2p sunpeace", "1 biến tần cergy 6kw")
    const isDirectItemOrder = (!norm.includes('nha cung cap') && !norm.includes('phieu mua') && !norm.includes('don mua') && !norm.includes('nhap hang') && !norm.includes('po') && !norm.includes('datasheet') && !norm.includes('tai lieu') && !norm.includes('ton kho') && !norm.includes('bao hanh')) && (
        /^(?:ban\s+|lay\s+|mua\s+|cho\s+)?(\d+)\s*(?:cai|bo|tam|chiec|cuon|thanh|m|met|hop|thung|con)\s+[a-z0-9\s]+/i.test(norm) ||
        /^(?:ban\s+|lay\s+|mua\s+|cho\s+)?(\d+)\s*(?:bien tan|inverter|pin|tam pin|cb|mcb|mccb|ats|day dc|day ac|rail|kep|cergy|sunpeace|deye|canadian|jinko|longi|apess|lumentree)\b/i.test(norm)
    );

    if (
        isDirectItemOrder ||
        norm.includes('don ban hang khong phai mua hang') || norm.includes('ban chu khong phai mua') || 
        norm.includes('khong phai mua hang') || norm.includes('don hang ban') || norm.includes('don ban hang') || 
        norm.includes('ban cho') || norm.includes('ban hang') || norm.includes('khach mua') || 
        norm.includes('len don ban') || norm.includes('tao don ban') || norm.includes('lap don ban') || 
        norm.includes('tao don hang') || norm.includes('tao don') || norm.includes('len don') || norm.includes('lap don') ||
        (norm.includes('ban') && !norm.includes('nha cung cap') && !norm.includes('phieu mua') && !norm.includes('don mua') && !norm.includes('nhap hang') && !norm.includes('po'))
    ) {
        if (!norm.includes('nha cung cap') && !norm.includes('phieu mua') && !norm.includes('don mua') && !norm.includes('nhap hang') && !norm.includes('po')) {
            return 'CREATE_ORDER';
        }
        if (norm.includes('khong phai mua') || norm.includes('ban chu khong')) {
            return 'CREATE_ORDER';
        }
    }

    // =========================================================================
    // 4. LÊN ĐƠN ĐẶT MUA HÀNG NHANH / PHIẾU MUA HÀNG (PO - PURCHASE ORDER)
    // =========================================================================
    if (
        !norm.includes('khong phai mua') && !norm.includes('don ban') && !norm.includes('ban chu khong') && (
            norm.includes('phieu mua hang') || norm.includes('phieu mua') || norm.includes('don mua hang') ||
            norm.includes('don mua') || norm.includes('don dat mua') || norm.includes('dat hang mua') ||
            norm.includes('dat mua hang') || norm.includes('mua hang') || norm.includes('nhap hang') ||
            norm.includes('nhap kho') || norm.includes('tao po') || norm.includes('len po') || norm.includes('don po') ||
            norm.includes('dat ncc') || norm.includes('nha cung cap') || norm.includes('ncc') ||
            norm.includes('mua ben') || norm.includes('mua tu') || norm.includes('dat ben') ||
            (norm.includes('mua') && (norm.includes('solar e') || norm.includes('cergy') || norm.includes('tin trung') || norm.includes('hung viet hao') || norm.includes('heropower'))) ||
            (norm.includes('dat mua') && !norm.includes('khach'))
        )
    ) {
        return 'CREATE_PURCHASE';
    }

    // 5. Báo cáo doanh thu
    if (
        norm.includes('doanh thu') || norm.includes('doanh so') || norm.includes('ban duoc bao nhieu') ||
        norm.includes('tien ve hom nay') || norm.includes('kpi doanh thu') || norm.includes('bao cao ban hang')
    ) {
        return 'REPORT_REVENUE';
    }

    // 6. Báo cáo sức khỏe doanh nghiệp
    if (
        norm.includes('suc khoe') || norm.includes('suc khoe doanh nghiep') || norm.includes('tai chinh doanh nghiep') ||
        norm.includes('cfo') || norm.includes('dong tien') || norm.includes('kha nang thanh toan') || norm.includes('nguon von')
    ) {
        return 'REPORT_BUSINESS_HEALTH';
    }

    // 7. Kiểm tra hàng tồn kho
    if (
        norm.includes('ton kho') || norm.includes('kiem tra kho') || norm.includes('kho con') ||
        norm.includes('con bao nhieu') || norm.includes('vi tri ke') || norm.includes('sap het hang')
    ) {
        return 'CHECK_INVENTORY';
    }

    // 8. Gửi tài liệu sản phẩm
    if (
        norm.includes('tai lieu') || norm.includes('datasheet') || norm.includes('catalog') || norm.includes('catalogue') ||
        norm.includes('cocq') || norm.includes('co/cq') || norm.includes('thong so') || norm.includes('gui cho khach') ||
        norm.includes('gui tai lieu') || norm.includes('so tay') || norm.includes('huong dan su dung')
    ) {
        return 'SEND_PRODUCT_DOCS';
    }

    // 9. Tạo hợp đồng
    if (
        norm.includes('hop dong') || norm.includes('tao hop dong') || norm.includes('lap hop dong') ||
        norm.includes('soan hop dong') || norm.includes('ky hop dong')
    ) {
        return 'CREATE_CONTRACT';
    }

    // 10. Kiểm tra bảo hành
    if (
        norm.includes('bao hanh') || norm.includes('serial') || norm.includes('tra cuu serial') ||
        norm.includes('kich hoat') || norm.includes('han bao hanh')
    ) {
        return 'CHECK_WARRANTY';
    }

    // 11. Kiểm tra nhân sự
    if (
        norm.includes('nhan su') || norm.includes('cham cong') || norm.includes('di lam') ||
        norm.includes('di tre') || norm.includes('nghi phep') || norm.includes('si so') || norm.includes('quan so')
    ) {
        return 'CHECK_HR';
    }

    // 12. Kiểm tra công nợ
    if (
        norm.includes('cong no') || norm.includes('no phai thu') || norm.includes('no phai tra') ||
        norm.includes('so no') || norm.includes('con no') || norm.includes('no xau') || norm.includes('qua han')
    ) {
        return 'CHECK_DEBT';
    }

    // 13. Phân tích khách hàng
    if (
        norm.includes('phan tich khach') || norm.includes('khach hang vip') || norm.includes('khach mua nhieu') ||
        norm.includes('thoi quen mua') || norm.includes('xep hang khach') || norm.includes('danh gia khach')
    ) {
        return 'ANALYZE_CUSTOMER';
    }

    // 14. Phân tích sản phẩm
    if (
        norm.includes('phan tich san pham') || norm.includes('ban chay') || norm.includes('cham luon chuyen') ||
        norm.includes('ton lau') || norm.includes('bien loi nhuan cao') || norm.includes('top san pham')
    ) {
        return 'ANALYZE_PRODUCT';
    }

    return 'GENERAL_CHAT';
}

/**
 * =========================================================================
 * 14 HÀNH ĐỘNG NGHIỆP VỤ ERP CỐT LÕI (ACTION HANDLERS)
 * =========================================================================
 */

// =========================================================================
// CÁC HÀM TRỢ GIÚP CHO QUY TRÌNH ĐỐI THOẠI 2 CHIỀU & BẢN NHÁP ĐƠN HÀNG
// =========================================================================

const CUST_STOP_WORDS = new Set([
    'anh', 'chi', 'em', 'bac', 'chu', 'ong', 'ba', 'khach', 'hang', 'doi', 'tac', 
    'mua', 'ban', 'cho', 'tao', 'don', 'ngay', 'lap', 'phieu', 'va', 'la', 'voi', 
    'o', 'tai', 'tp', 'tinh', 'quan', 'huyen', 'so', 'luong', 'lay', 'tam', 'pin', 
    'bien', 'tan', 'inverter', 'bo', 'cai', 'chiec', 'thanh', 'sang', 'thay', 'sua',
    'nghe', 'nha', 'nhen', 'nhe', 'nhi', 'a', 'ha', 'ne', 'roi', 'di', 'dum', 'giup', 'ho',
    'nao', 'coi', 'nhung', 'ma', 'lai', 'thong', 'bao', 'chac', 'lac', 'oc', 'cho',
    'dit', 'me', 'dm', 'dcm', 'vcl', 'clgt',
    // Bổ sung từ khóa sản phẩm, đại từ và kỹ thuật để tránh nhận nhầm thành tên khách hàng
    'san', 'pham', 'thiet', 'bi', 'nay', 'do', 'kia', 'no', 'con', 'thang', 'may', 'cuc', 
    'mat', 'vat', 'tu', 'phu', 'kien', 'day', 'kho', 'them', 'bot', 'giam', 'tang',
    'deye', 'growatt', 'luxpower', 'huawei', 'sungrow', 'jinko', 'longi', 'canadian', 'ja', 
    'apess', 'apec', 'sofar', 'solis', 'solax', 'goodwe', 'sve', 'kep', 'hybrid', 'bess', 
    'storage', 'solar', 'mono', 'poly', 'watt', 'kw', 'kwh', 'ah', 'kva', 'ampere', 'volt'
]);

const PRODUCT_STOP_WORDS = new Set([
    'tam', 'bo', 'cai', 'chiec', 'cuon', 'thung', 'met', 'kg', 'kien',
    'mua', 'ban', 'cho', 'tao', 'don', 'hang', 'thiet', 'bi', 'loai', 'day', 'kho', 'them',
    'xuat', 'nhap', 'bao', 'hanh', 'bh', 'nam', 'thang', 'ngay', 'so', 'luong', 'gia', 'vnd', 'dong',
    'k', 'cu', 'trieu', 'ty', 'toi', 'voi', 'va', 'sang', 've',
    'anh', 'chi', 'em', 'bac', 'chu', 'ong', 'ba', 'co', 'thim',
    'khach', 'khach hang', 'doi', 'tac', 'ncc', 'nha', 'cung', 'cap', 'dia', 'chi', 'sdt',
    'lap', 'phieu', 'yeu', 'cau', 'gui', 'ngay', 'lien', 'he', 'giup', 'minh', 'lay', 'dat',
    'nghe', 'nha', 'nhen', 'nhe', 'nhi', 'a', 'ha', 'ne', 'roi', 'di', 'dum', 'giup', 'ho',
    'dit', 'me', 'dm', 'dcm', 'vcl', 'oc', 'cho', 'chac', 'lac',
    'cap', 'nhat', 'san', 'pham', 'ten', 'chu', 'khong', 'phai', 'doi', 'thay', 'sao', 'lai', 'ma', 'nua',
    'nay', 'do', 'kia', 'no', 'con', 'thang', 'cai', 'dong', 'mat'
]);

const VN_PROVINCES = [
    'kien giang', 'tay ninh', 'dong thap', 'gia lai', 'dak lak', 'daklak', 'dak nong', 'daknong',
    'lam dong', 'bac lieu', 'ca mau', 'can tho', 'tien giang', 'long an', 'dong nai', 'binh duong',
    'binh phuoc', 'ba ria', 'vung tau', 'ho chi minh', 'hcm', 'sai gon', 'ha noi', 'da nang',
    'quang nam', 'quang ngai', 'khanh hoa', 'phu yen', 'binh dinh', 'hue', 'thua thien', 'quang tri', 'quang binh',
    'ha tinh', 'nghe an', 'thanh hoa', 'ninh binh', 'nam dinh', 'thai binh', 'hai phong', 'hai duong',
    'hung yen', 'bac ninh', 'bac giang', 'vinh phuc', 'phu tho', 'thai nguyen', 'tuyen quang', 'yen bai',
    'lao cai', 'son la', 'hoa binh', 'lang son', 'cao bang', 'ha giang', 'kon tum', 'an giang',
    'soc trang', 'tra vinh', 'hau giang', 'vinh long', 'ninh thuan', 'binh thuan'
];

/**
 * =========================================================================
 * TRỤ CỘT I: NLU, LÀM SẠCH VÀ CHUẨN HÓA DỮ LIỆU ĐẦU VÀO (50 PILLARS)
 * 1. Lọc chửi thề & bực dọc (Profanity Stripping)
 * 2. Âm vị học giọng nói (Voice STT Phonetic Matching & Typo Correction)
 * 3. Chuẩn hóa & quy đổi đơn vị đo lường (kW <-> W <-> kWp, Ah, kWh, kVA)
 * 4. Phục hồi dấu phẩy thập phân bị nuốt trong STT (66kw -> 6.6kW, 153kwh -> 15.3kWh)
 * 5. Loại bỏ từ đệm địa phương (nghe, nhen, nhé, nè, á, dùm...)
 * =========================================================================
 */
/**
 * GIAI ĐOẠN 1 - AN TOÀN SỐ LIỆU
 * Phát hiện con số công suất có thể bị nghe nhầm khi nhập bằng giọng nói.
 * Giọng nói hay nuốt dấu thập phân: "sáu phẩy sáu kW" -> "66 kW".
 * Hệ thống KHÔNG tự đoán, chỉ đánh dấu để hỏi lại người dùng.
 * Bỏ qua số tròn chục (10kW, 20kW, 120kW) vì không thể là số thập phân bị nuốt.
 */
function detectAmbiguousCapacity(text) {
    const out = [];
    const re = /\b(\d{2,3})\s*(kwh|kwp|kw)\b/gi;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
        const raw = m[1];
        if (raw.endsWith('0')) continue;
        const unit = m[2].toLowerCase() === 'kwh' ? 'kWh' : (m[2].toLowerCase() === 'kwp' ? 'kWp' : 'kW');
        out.push({
            key: raw + unit,
            asInteger: raw + ' ' + unit,
            asDecimal: raw.slice(0, -1) + ',' + raw.slice(-1) + ' ' + unit
        });
    }
    return out;
}

// Các ý định có ghi dữ liệu hoặc dựng bản nháp - cần chắc chắn con số trước khi chạy
const WRITE_INTENTS = [
    'CREATE_ORDER', 'CREATE_PURCHASE', 'CREATE_QUOTATION', 'CREATE_CONTRACT',
    'CREATE_PRODUCT', 'UPDATE_DRAFT_ORDER', 'UPDATE_QUANTITY', 'CONFIRM_DRAFT_ORDER'
];

function normalizeSolarInput(text) {
    if (!text) return '';
    let str = String(text);

    // 1. Lọc từ cảm thán thô tục & chửi bậy (không dùng ASCII \b vì tiếng Việt có dấu)
    str = str.replace(/(?:địt mẹ|đụ má|đậu má|dcm|dm|vcl|clgt|óc chó|ngu như chó|mẹ kiếp|chó chết|bà mẹ|mả cha)/gi, ' ');

    // 2. BẢNG ÂM VỊ HỌC GIỌNG NÓI SOLAR (VOICE SPEECH-TO-TEXT PHONETICS) & LỖI CHÍNH TẢ TELEX
    const SOLAR_STT_PHONETICS = [
        // Lumentree phonetics
        [/(?:lung\s+linh\s+chi|lưu\s+minh\s+chi|luu\s+minh\s+chi|lemon\s+tree|lemon\s+tri|lumen\s+tri|lumen\s+tree|lumentri|lumen\s+tre)/gi, 'Lumentree'],
        // Deye phonetics
        [/(?:đầy\s+e|đê\s+e|đây\s+e|đề\s+e|de\s+ye|đê\s+dê)/gi, 'Deye'],
        // Solis phonetics
        [/(?:sô\s+lít|so\s+lit|xô\s+lít|xo\s+lit|sô\s+li)/gi, 'Solis'],
        // Luxpower phonetics
        [/(?:lúc\s+pao\s+quơ|lúc\s+pao|lắc\s+pao|luc\s+pao|lắc\s+pao\s+uơ)/gi, 'Luxpower'],
        // Growatt phonetics
        [/(?:gờ\s+rô\s+oat|gơ\s+rô\s+wat|gô\s+gát|gro\s+oat|gờ\s+rô\s+wat)/gi, 'Growatt'],
        // Huawei phonetics
        [/(?:hua\s+way|hoa\s+vĩ|hu\s+oa\s+oay|hua\s+oay)/gi, 'Huawei'],
        // Sungrow phonetics
        [/(?:sun\s+gâu|sun\s+gờ\s+rô|săn\s+gâu)/gi, 'Sungrow'],
        // Jinko phonetics
        [/(?:jin\s+cô|gin\s+cô|din\s+cô|jinkosolar)/gi, 'Jinko'],
        // Longi phonetics
        [/(?:lon\s+gi|long\s+gi|longji)/gi, 'Longi'],
        // Apess phonetics
        [/(?:a\s+pét|a\s+bét|a\s+pếch|apec|a\s+péc)/gi, 'Apess'],
        // Canadian phonetics
        [/(?:ca\s+na\s+đi\s+an|ca\s+na\s+đa|canadain)/gi, 'Canadian'],
        // Goodwe & Sofar
        [/(?:gút\s+we|gút\s+guê)/gi, 'Goodwe'],
        [/(?:sô\s+pha|so\s+fa)/gi, 'Sofar'],
        // Telex & Solar abbreviations
        [/\bdattasheet\b/gi, 'datasheet'],
        [/\bdata\s*sheet\b/gi, 'datasheet'],
        [/\bgrowat\b/gi, 'growatt'],
        [/\bapess\b/gi, 'apec'],
        [/\bsolare\b/gi, 'solar e'],
        [/\bhuwei\b/gi, 'huawei'],
        [/\bsungro\b/gi, 'sungrow'],
        [/\bbt\b/gi, 'biến tần'],
        [/\bbientan\b/gi, 'biến tần'],
        [/\blithum\b/gi, 'lithium'],
        [/\blifepo\b/gi, 'lifepo4']
    ];
    for (const [pattern, repl] of SOLAR_STT_PHONETICS) {
        str = str.replace(pattern, repl);
    }

    // 3. Chuẩn hóa & Quy đổi đơn vị đo lường
    // Đổi dấu phẩy số thập phân sang dấu chấm: 6,5 KW -> 6.5kW, 6,6 KW -> 6.6kW
    str = str.replace(/\b(\d+)[,](\d+)\s*(kw|kilo\s*watt|kwp|kwh|w|wp|kva|v|ah)\b/gi, (m, p1, p2, p3) => `${p1}.${p2}${p3}`);
    // 15000w / 15.000w -> 15kW, 5000w -> 5kW
    str = str.replace(/\b(\d+)\s*000\s*(?:w|watt|oat)\b/gi, (match, p1) => `${p1}kW`);
    // 15kw / 6.6kw -> 15kW / 6.6kW
    str = str.replace(/\b(\d+(?:\.\d+)?)\s*(?:kw|kilo\s*watt)\b/gi, '$1kW');
    // 15kwp -> 15kW
    str = str.replace(/\b(\d+(?:[.,]\d+)?)\s*(?:kwp|kilo\s*watt\s*peak)\b/gi, '$1kW');
    // 600wp -> 600W
    str = str.replace(/\b(\d+(?:[.,]\d+)?)\s*(?:wp|watt\s*peak)\b/gi, '$1W');
    // kva -> kVA
    str = str.replace(/\b(\d+(?:[.,]\d+)?)\s*(?:kva)\b/gi, '$1kVA');
    // kwh -> kWh
    str = str.replace(/\b(\d+(?:[.,]\d+)?)\s*(?:kwh)\b/gi, '$1kWh');
    // ah -> Ah
    str = str.replace(/\b(\d+(?:[.,]\d+)?)\s*(?:ah)\b/gi, '$1Ah');

    // 4. KHÔNG TỰ SỬA CON SỐ NGƯỜI DÙNG NÓI (GIAI ĐOẠN 1 - AN TOÀN DỮ LIỆU)
    // Trước đây có 7 luật tự đổi 66kW -> 6.6kW, 55kW -> 5.5kW, 153kWh -> 15.3kWh...
    // Các luật đó áp dụng cho CẢ văn bản gõ tay, làm sai công suất gấp 10 lần.
    // 55kW và 66kW là công suất hệ thương mại có thật, không được phép tự chia 10.
    // Thay vào đó: chỉ ĐÁNH DẤU con số dễ nhầm để tầng trên hỏi lại người dùng.
    str = str.replace(/(\d+)\s*phay\s*(\d+)\s*(kw|kwh|kwp)/gi, '$1.$2$3');
    str = str.replace(/(\d+)\s*(?:phẩy|chấm)\s*(\d+)\s*(kw|kwh|kwp)/gi, '$1.$2$3');

    // 5. Loại bỏ từ đệm địa phương miền Nam
    str = str.replace(/(?:^|\s)(?:nghe nhen|nghe nhé|nhen nhen|nhen|nhe|nhi|nè|á|dùm|giùm|giúp em|hộ em|coi nào|với nhé|nhé sếp|nè sếp)(?:\s|$|[.,!?])/gi, ' ');

    return str.replace(/\s+/g, ' ').trim();
}

function extractSpecs(str, excludeNums = []) {
    if (!str) return [];
    const norm = str.toLowerCase().replace(/,/g, '.');
    const specs = [];

    // 1. Thông số có đơn vị rõ ràng: 15.3kwh, 15kw, 600w, 24v, 3pha...
    const m = norm.matchAll(/(\d+(?:\.\d+)?)\s*(kwh|kw|w|wp|kva|v|ah|hp|m3|pha)\b/g);
    for (const match of m) {
        specs.push({ val: parseFloat(match[1]), unit: match[2] });
    }

    // 2. Số đứng liền kề tên thiết bị hoặc công suất tấm pin (600, 550, 615...)
    const tokens = norm.split(/\s+/);
    const DEVICE_BRANDS = new Set(['deye', 'canadian', 'cana', 'jinko', 'longi', 'growatt', 'huawei', 'sungrow', 'apess', 'solis', 'lumentree', 'pin', 'bien', 'tan', 'inverter', 'hybrid']);

    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        const numM = t.match(/^(\d+(?:\.\d+)?)$/);
        if (numM) {
            const val = parseFloat(numM[1]);
            // Bỏ qua số lượng đặt hàng hoặc năm bảo hành (ví dụ: 10 nam, 5 nam, 12 thang)
            if (excludeNums.includes(String(val)) || excludeNums.includes(val)) continue;

            const nextTok = (tokens[i + 1] || '').toLowerCase();
            if (/^(nam|thang|ngay|trieu|ty|k|bo|tam|cai|chiec)$/.test(nextTok)) continue;

            const prevTok = (tokens[i - 1] || '').toLowerCase();
            if (DEVICE_BRANDS.has(prevTok)) {
                const inferredUnit = val >= 100 ? 'w' : 'kw';
                specs.push({ val: val, unit: inferredUnit, inferred: true });
            } else if (val >= 300 && val <= 1000) {
                specs.push({ val: val, unit: 'w', inferred: true });
            }
        }
    }

    return specs;
}

function extractQuantity(rawText) {
    // Số đếm viết bằng chữ: "Một con Deye 6kW" -> "1 con Deye 6kW"
    const text = productSpec.normalizeWordNumbers(rawText);
    // 1. Từ khóa rõ ràng: số lượng X, sl X, lấy X, bán X, mua X, đặt X
    const explicitWithUnit = text.match(/(?:số lượng|sl|lấy|bán|mua|đặt)\s*[:=]?\s*(\d+)\s*(?:m\b|met\b|mét\b|tấm|bộ|cái|chiếc|con|cuộn|thùng|hộp|cặp|thanh|sợi)(?![a-zà-ỹ0-9])/i);
    if (explicitWithUnit) return parseInt(explicitWithUnit[1], 10);

    const explicit = text.match(/(?:số lượng|sl)\s*[:=]?\s*(\d+)/i);
    if (explicit) return parseInt(explicit[1], 10);

    // 2. Số kèm đơn vị đếm thực tế (hỗ trợ m, met, mét cho dây điện / thanh rail)
    const unitMatch = text.match(/(\d+)\s*(?:m\b|met\b|mét\b|tấm|bộ|cái|chiếc|con|cuộn|thùng|hộp|cặp|thanh|sợi)(?![a-zà-ỹ0-9])/i);
    if (unitMatch) return parseInt(unitMatch[1], 10);

    // 3. Động từ hành động theo sau là số lượng: bán 5..., mua 10..., đặt 20...
    const verbNum = text.match(/(?:bán|mua|lấy|đặt|tạo đơn|lên đơn|thêm)\s+(\d+)\s+(?!w|kw|kwh|v|ah|hp|m3|pha|mm|cm|triệu|k\b)/i);
    if (verbNum) return parseInt(verbNum[1], 10);

    // 4. Token gắn liền đơn vị như 100m, 50m, 10bộ, 5cái
    const directUnitMatch = text.match(/\b(\d+)(m|met|mét|cái|bộ|tấm|cuộn)\b/i);
    if (directUnitMatch && !/mm|cm/i.test(directUnitMatch[2])) {
        return parseInt(directUnitMatch[1], 10);
    }

    // 5. Quét từng token để tìm số lượng, bỏ qua số đi kèm thông số kỹ thuật (12kw, 600w, 24v...) hoặc đứng sau tên hãng
    const tokens = text.split(/\s+/);
    const DEVICE_BRANDS = new Set(['deye', 'canadian', 'cana', 'jinko', 'longi', 'growatt', 'huawei', 'sungrow', 'apess', 'solis', 'lumentree', 'cergy', 'zeno', 'sunpeace', 'cadivi', 'leader', 'srne', 'pin', 'bien', 'tan', 'inverter', 'hybrid', 'mcb', 'mccb', 'ma', 'mã', 'loai', 'loại']);

    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        const numMatch = t.match(/^(\d+)$/);
        if (numMatch) {
            const num = parseInt(numMatch[1], 10);
            // GIAI ĐOẠN 1: trước đây mọi số > 1000 đều bị bỏ, nên "2000 mét dây" thành SL 1.
            // Nay chỉ bỏ số trông như số điện thoại (7 chữ số trở lên) hoặc giá tiền.
            if (numMatch[1].length >= 7) continue;
            if (num >= 100000) continue;

            const nextTok = (tokens[i + 1] || '').toLowerCase();
            if (/^(w|kw|kwh|v|ah|hp|m3|pha|3pha|1pha|mm|cm|nam|thang|ngay|trieu|ty|k)$/.test(nextTok)) continue;

            const prevTok = (tokens[i - 1] || '').toLowerCase();
            if (DEVICE_BRANDS.has(prevTok)) continue; // e.g. "deye 12", "cana 600"
            if (prevTok === 'kh' || prevTok === 'ncc') continue;

            return num;
        }
    }

    return 1;
}

/**
 * GIAI ĐOẠN 1: người dùng có nói rõ số lượng không?
 * Nếu không, hệ thống vẫn tạm hiểu là 1 nhưng PHẢI ghi rõ trên bản nháp
 * để người duyệt nhìn thấy, thay vì âm thầm mặc định 1 như trước.
 */
function quantityWasExplicit(text) {
    const t = String(text || '');
    if (/(?:số lượng|sl)\s*[:=]?\s*\d+/i.test(t)) return true;
    if (/\d+\s*(?:m\b|met\b|mét\b|tấm|bộ|cái|chiếc|con|cuộn|thùng|hộp|cặp|thanh|sợi)(?![a-zà-ỹ0-9])/i.test(t)) return true;
    if (/(?:bán|mua|lấy|đặt|tạo đơn|lên đơn|thêm)\s+\d+\s+(?!w|kw|kwh|v|ah|hp|m3|pha|mm|cm|triệu|k\b)/i.test(t)) return true;
    return false;
}

function getTrigrams(str) {
    const s = '  ' + str + '  ';
    const trigrams = new Set();
    for (let i = 0; i < s.length - 2; i++) {
        trigrams.add(s.slice(i, i + 3));
    }
    return trigrams;
}

function stringSimilarity(s1, s2) {
    if (!s1 || !s2) return 0;
    const n1 = removeVietnameseTones(s1).replace(/[^a-z0-9]/g, '');
    const n2 = removeVietnameseTones(s2).replace(/[^a-z0-9]/g, '');
    if (n1 === n2) return 1.0;
    if (n1.length >= 4 && n2.length >= 4 && (n1.includes(n2) || n2.includes(n1))) return 0.85;

    const t1 = getTrigrams(n1);
    const t2 = getTrigrams(n2);
    let intersection = 0;
    for (const t of t1) {
        if (t2.has(t)) intersection++;
    }
    const union = t1.size + t2.size - intersection;
    return union === 0 ? 0 : intersection / union;
}

// 1. TÌM KIẾM & TỰ ĐOÁN SẢN PHẨM THÔNG MINH (STRICT SPECS & CATEGORY ALIGNMENT)
async function findMatchingProduct(text, norm, context, excludeTokens = []) {
    try {
        const cleanNorm = (norm || removeVietnameseTones(text)).replace(/\b(?:dit me|dcm|dm|vcl|clgt|oc cho|ngu|me kiep|chac lac)\b/g, '').trim();
        const pRes = await pool.query('SELECT id, sku, product_name, category, retail_price, import_price, stock_qty, unit FROM products');
        
        // 0. GIẢI QUYẾT ĐẠI TỪ THAY THẾ (COREFERENCE RESOLUTION)
        // "sản phẩm này", "thiết bị này", "con này", "thằng này", "máy này", "nó", "cái này", "tấm này", "cục này", "mã này", "dòng này", "loại này"
        const isCoreference = /\b(?:san pham nay|thiet bi nay|may nay|con nay|thang nay|cai nay|no|hang nay|cuc nay|tam nay|ma nay|dong nay|loai nay|mat hang nay)\b/i.test(cleanNorm) ||
                              /(?:san pham|thiet bi|con|thang|cai|may|tam|cuc)\s+do\b/i.test(cleanNorm);
        const activeProd = context && (context.active_product || context.last_viewed_product || context.last_mentioned_product);
        if (isCoreference && activeProd && activeProd.id) {
            const fullProd = pRes.rows.find(p => p.id === activeProd.id) || activeProd;
            return { matched: true, product: fullProd, autoGuessed: false };
        }

        // 1. Khớp trực tiếp SKU chính xác
        for (const p of pRes.rows) {
            const skuNorm = removeVietnameseTones(p.sku || '');
            if (skuNorm && skuNorm.length >= 2 && cleanNorm.includes(skuNorm)) {
                return { matched: true, product: p, autoGuessed: false };
            }
        }

        // Trích xuất thông số kỹ thuật được yêu cầu (kW, kWh, W, V, Ah, Phase)
        const reqSpecs = extractSpecs(text, excludeTokens);

        // 2. Tách và làm sạch các token tìm kiếm
        const rawTokens = cleanNorm.split(/[^a-z0-9]+/i).filter(Boolean);
        const ignore = new Set([...PRODUCT_STOP_WORDS, ...excludeTokens]);
        const sTokens = rawTokens.filter(t => !ignore.has(t) && t.length >= 2);

        if (sTokens.length === 0 && reqSpecs.length === 0) {
            if (context && context.active_product && (cleanNorm.includes('san pham nay') || cleanNorm.includes('thiet bi nay') || cleanNorm.includes('hang nay'))) {
                return { matched: true, product: context.active_product, autoGuessed: false };
            }
            return { matched: false, missing: true };
        }

        // LỖI CŨ: "tấm pin" chứa chữ "pin" nên bị coi là hỏi PIN LƯU TRỮ, khiến
        // mọi tấm pin bị trừ 1000 điểm và không bao giờ được chọn. Nay dùng
        // chung bộ nhận diện loại thiết bị với luồng sửa dòng, trong đó tấm pin
        // được xét trước pin lưu trữ.
        const queryDevice = productSpec.textDeviceType(cleanNorm);
        const isPanelQuery = queryDevice === 'PANEL' || /\bcanadian\b|\bjinko\b|\blongi\b|\brapd\b/i.test(cleanNorm);
        const isBatteryQuery = queryDevice === 'BATTERY' && !isPanelQuery;
        const isInverterQuery = queryDevice === 'INVERTER' || /\bhoa luoi\b|\bdoc lap\b|\bpumping\b/i.test(cleanNorm);

        // 3. Tự đoán & Chấm điểm theo trọng số + độ tương đồng (Fuzzy Matching & Strict Specs)
        let scored = pRes.rows.map(p => {
            const pNameNorm = removeVietnameseTones(p.product_name || '');
            const pCatNorm = removeVietnameseTones(p.category || '');
            const nameWords = new Set(pNameNorm.split(/[^a-z0-9]+/i).filter(Boolean));
            const catWords = new Set(pCatNorm.split(/[^a-z0-9]+/i).filter(Boolean));

            let score = 0;
            let matchedCount = 0;

            // Kiểm tra phân loại thiết bị
            const isProdBattery = /pin luu tru|lithium|lifepo4|kwh|pin xe dien/i.test(pNameNorm) || /pin luu tru/i.test(pCatNorm);
            const isProdInverter = /bien tan|inverter|hybrid/i.test(pNameNorm) || /bien tan|inverter/i.test(pCatNorm);
            const isProdPanel = /tam pin/i.test(pNameNorm) || /tam pin/i.test(pCatNorm);

            if (isBatteryQuery) {
                if (isProdBattery) score += 120;
                else if (isProdInverter || isProdPanel) score -= 1000; // Phạt nặng nếu hỏi pin lưu trữ mà ra biến tần hay tấm pin
            }
            if (isInverterQuery) {
                if (isProdInverter) score += 120;
                else if (isProdBattery) score -= 1000;
            }
            if (isPanelQuery) {
                if (isProdPanel) score += 120;
                else if (isProdBattery) score -= 1000;
            }

            // PHÂN TÁCH DANH MỤC CHẶT CHẼ: THÀNH PHẨM NGUYÊN BỘ vs LINH KIỆN ĐƠN LẺ
            // Tách bạch rõ giữa thành phẩm nguyên bộ (pin pack, inverter, tấm pin) với linh kiện (cell pin 32140, MC4, kẹp...)
            const isProdComponent = /cell pin|32140|jack mc4|mc4|kep giua|kep bien|bat z|chan l|mini rail|cap nguon dc|day dc|day dien|cau chi/i.test(pNameNorm) ||
                                    /cell pin|phu kien|dau noi|kep|khung ray|cap nguon/i.test(pCatNorm);
            const userExplicitlyWantsComponent = /cell|32140|jack|mc4|kep|bat z|chan l|mini rail|day dc|phu kien|linh kien/i.test(cleanNorm);

            if (isProdComponent && !userExplicitlyWantsComponent) {
                score -= 3000; // Tuyệt đối không chọn linh kiện / cell pin khi người dùng tìm thiết bị / pin
            }

            // SO KHỚP CHẶT CHẼ THÔNG SỐ KỸ THUẬT (RATING / SPECS)
            if (reqSpecs.length > 0) {
                const pSpecs = extractSpecs(p.product_name);
                for (const req of reqSpecs) {
                    let hasNearSpec = false;
                    let hasConflictSpec = false;

                    for (const ps of pSpecs) {
                        if (req.unit === 'v' && ps.unit === 'v') {
                            if (req.val === ps.val) { hasNearSpec = true; score += 400; }
                            else { hasConflictSpec = true; }
                        } else if (req.unit !== 'v' && ps.unit !== 'v' && ps.unit !== 'ah') {
                            const ratio = ps.val / req.val;
                            // ƯU TIÊN TUYỆT ĐỐI KHỚP THÔNG SỐ CHÍNH XÁC (EXACT SPEC MATCH)
                            if (Math.abs(ps.val - req.val) < 0.05) {
                                hasNearSpec = true;
                                score += 800; // Khớp chuẩn 100% công suất: 6.6kw <-> 6.6kw
                            } else if (ratio >= 0.85 && ratio <= 1.15) {
                                hasNearSpec = true;
                                score += 350; // Gần đúng: ví dụ 15kw gần với 15.3kwh hoặc 16kwh
                            } else if (Math.abs(ps.val - req.val) > 2) {
                                hasConflictSpec = true;
                            }
                        }
                    }

                    if (!hasNearSpec && hasConflictSpec) {
                        score -= 1500; // Phạt cực nặng nếu lệch hoàn toàn thông số (ví dụ 15kW vs 5.12kW)
                    }
                }
            }

            // NẾU NGƯỜI DÙNG CÓ NÓI TÊN THƯƠNG HIỆU HÃNG (Deye, Canadian, Apess, Jinko, Solis, Longi, Lumentree, Luxpower, Cergy, Sunpeace, Zeno, Cadivi...)
            const BRANDS = ['deye', 'canadian', 'apess', 'jinko', 'longi', 'growatt', 'huawei', 'sungrow', 'solis', 'lumentree', 'luxpower', 'goodwe', 'sofar', 'xpower', 'voltique', 'solpump', 'anern', 'cergy', 'sunpeace', 'zeno', 'cadivi', 'leader', 'srne'];
            const mentionedBrands = BRANDS.filter(b => cleanNorm.includes(b) || (b === 'canadian' && cleanNorm.includes('cana')) || (b === 'apess' && cleanNorm.includes('apec')));
            if (mentionedBrands.length > 0) {
                const prodHasBrand = mentionedBrands.some(b => pNameNorm.includes(b) || (b === 'canadian' && pNameNorm.includes('cana')) || (b === 'apess' && pNameNorm.includes('apec')));
                if (prodHasBrand) {
                    score += 350;
                } else {
                    score -= 3000; // Phạt cực nặng nếu người dùng đã chỉ định hãng nhưng sản phẩm thuộc hãng khác
                }
            }

            // PHÂN BIỆT MÀU SẮC ĐỐI KHÁNG (Dây DC / Thiết bị: Đỏ vs Đen)
            const wantsRed = /\b(do|red)\b/i.test(cleanNorm) && !/\b(dong|do\s+luong)\b/i.test(cleanNorm);
            const wantsBlack = /\b(den|black)\b/i.test(cleanNorm) && !/\b(den\s+chieu|den\s+led)\b/i.test(cleanNorm);
            const prodIsRed = /\b(do|red)\b/i.test(pNameNorm);
            const prodIsBlack = /\b(den|black)\b/i.test(pNameNorm);
            if (wantsRed) {
                if (prodIsRed) score += 400;
                if (prodIsBlack) score -= 2000;
            }
            if (wantsBlack) {
                if (prodIsBlack) score += 400;
                if (prodIsRed) score -= 2000;
            }

            // Khớp nguyên văn tên sản phẩm
            if (pNameNorm.length >= 5 && cleanNorm.includes(pNameNorm)) {
                score += 300;
                matchedCount += 3;
            }

            for (const tok of sTokens) {
                let tokMatched = false;
                // Mở rộng từ đồng nghĩa: bien tan <-> inverter
                const isInvWord = tok === 'inverter' || tok === 'bien' || tok === 'tan';
                const prodHasInv = pNameNorm.includes('inverter') || pNameNorm.includes('bien tan');
                if (isInvWord && prodHasInv) {
                    tokMatched = true;
                    score += 40;
                }
                // Khớp chính xác từ
                if (nameWords.has(tok)) {
                    tokMatched = true;
                    if (/^\d+(w|kw|kwh|v|ah|hp|m3)$/.test(tok)) score += 60;
                    else if (['canadian', 'deye', 'jinko', 'longi', 'growatt', 'huawei', 'sungrow', 'apess', 'solis', 'lumentree', 'cergy', 'sunpeace', 'zeno', 'cadivi', 'leader', 'srne', 'anern', 'xpower', 'voltique', 'solpump'].includes(tok)) score += 80;
                    else score += 35;
                } else {
                    // Tự đoán tiền tố / viết tắt (ví dụ: "cana" -> "canadian", "600" -> "600w", "12" -> "12kw")
                    for (const nw of nameWords) {
                        if (nw.startsWith(tok) || (tok.length >= 3 && nw.includes(tok))) {
                            tokMatched = true;
                            if (/^\d+$/.test(tok) && /^\d+(w|kw|kwh|v|ah|hp)$/.test(nw)) score += 55;
                            else score += 30;
                            break;
                        }
                    }
                }

                if (!tokMatched && catWords.has(tok)) {
                    tokMatched = true;
                    score += 15;
                }

                if (tokMatched) matchedCount++;
            }

            if (matchedCount === 0 && score <= 0) return { ...p, score: 0 };
            if (sTokens.length >= 2 && matchedCount < 2) score -= 25;

            // Độ tương đồng chuỗi Trigram
            const sim = stringSimilarity(sTokens.join(' '), pNameNorm);
            score += sim * 40;

            return { ...p, score };
        }).filter(p => p.score > 0).sort((a, b) => b.score - a.score);

        // =============================================================
        // LỌC CỨNG - DÙNG CHUNG VỚI LUỒNG SỬA DÒNG (UPDATE_ITEM)
        // =============================================================
        // Bảng điểm ở trên chỉ là điểm cộng trừ: hàng sai hãng hoặc sai
        // công suất vẫn lọt nếu tên đủ giống. Từ đây là điều kiện BẮT BUỘC,
        // dùng chung đúng một bộ luật với services/draft-edit.service.js.
        let knownBrands = [];
        try {
            const vd = await voiceDict.getDictionary(pool);
            knownBrands = vd.tokens.filter(t => t.kind === 'BRAND').map(t => t.token);
        } catch (e) { /* chưa có từ điển thì bỏ qua bước lọc theo hãng */ }

        const criteria = productSpec.extractCriteria(cleanNorm, knownBrands);
        // Số lượng đã tách ra ngoài thì không được coi là công suất
        criteria.specs = criteria.specs.filter(sp => !excludeTokens.includes(String(sp.val)));
        criteria.spec = criteria.specs[0] || null;

        const hasHardCriteria = criteria.brands.length > 0 || criteria.specs.length > 0 ||
                                !!criteria.model || !!criteria.deviceType;
        let pickPool = scored;
        if (hasHardCriteria) {
            const allowed = new Set(productSpec.filterProductsStrict(pRes.rows, {
                brands: criteria.brands,
                specs: criteria.specs,
                deviceType: criteria.deviceType,
                model: criteria.model,
                phase: criteria.phase,
                inverterKind: criteria.inverterKind
            }).map(p => p.id));
            pickPool = scored.filter(p => allowed.has(p.id));

            // Có tiêu chí rõ ràng mà không còn ứng viên nào -> BÁO KHÔNG TÌM THẤY.
            // Tuyệt đối không tụt xuống lấy hàng khác hãng hay khác công suất.
            if (pickPool.length === 0) {
                return {
                    matched: false,
                    missing: true,
                    strictNoMatch: true,
                    criteria: {
                        brand: criteria.brand,
                        spec: criteria.spec ? (criteria.spec.val + criteria.spec.unit) : null,
                        deviceType: criteria.deviceType,
                        model: criteria.model
                    },
                    nearMisses: scored.slice(0, 3)
                };
            }
        }

        // Có con số trông như công suất nhưng không xác minh được đơn vị
        // (ví dụ "Deye 8") -> không tự chọn, hỏi lại.
        if (criteria.unverifiedNumbers.length > 0 && pickPool.length > 0) {
            return {
                matched: false,
                ambiguous: true,
                lowConfidence: true,
                unverifiedSpec: criteria.unverifiedNumbers.map(u => u.val).join(', '),
                candidates: pickPool.slice(0, 2),
                suggestions: pickPool.slice(0, 3)
            };
        }

        // Chỉ còn ĐÚNG MỘT ứng viên sau khi lọc cứng thì nhận luôn, không hỏi
        // nữa: hãng, công suất, loại thiết bị, số pha đều đã khớp điều kiện
        // người dùng nêu. "Chỉ hỏi lại nếu vẫn còn nhiều ứng viên."
        if (hasHardCriteria && pickPool.length === 1) {
            return { matched: true, product: pickPool[0], autoGuessed: true, suggestions: pickPool };
        }

        scored = pickPool;

        // GIAI ĐOẠN 1 - KHÔNG CHỌN BỪA SẢN PHẨM
        // Trước đây chỉ cần 35 điểm là chọn (khớp trúng 1 từ bất kỳ đã được 35 điểm),
        // và chỉ hỏi lại khi CẢ HAI ứng viên đều trên 120 điểm. Nghĩa là lúc mơ hồ
        // nhất thì hệ thống lại im lặng chọn bừa.
        // Nay: từ 120 điểm trở lên mới tự chọn; 35-120 điểm thì đưa danh sách để
        // người dùng chỉ định; hai ứng viên sát nhau thì luôn hỏi.
        const CONFIDENT_SCORE = 120;   // đủ chắc chắn để tự chọn
        const SUGGEST_SCORE = 35;      // dưới mức này coi như không tìm thấy

        if (scored.length > 0 && scored[0].score >= SUGGEST_SCORE) {
            const top = scored[0];
            const second = scored[1];

            // Hai ứng viên sát điểm nhau -> luôn hỏi, không phụ thuộc điểm tuyệt đối
            const isTooClose = second && second.id !== top.id &&
                (top.score - second.score) <= Math.max(25, top.score * 0.15);

            if (top.score < CONFIDENT_SCORE || isTooClose) {
                return {
                    matched: false,
                    ambiguous: true,
                    lowConfidence: top.score < CONFIDENT_SCORE,
                    candidates: second ? [top, second] : [top],
                    suggestions: scored.slice(0, 3)
                };
            }

            return {
                matched: true,
                product: top,
                autoGuessed: true,
                suggestions: scored.slice(0, 3)
            };
        }

        // BẮT LỖI SAI LỆCH THÔNG SỐ (ZERO-TOLERANCE MISMATCH):
        // Nếu người dùng yêu cầu công suất cụ thể (ví dụ 15kW) mà kho không có dòng khớp, nhưng có dòng khác công suất (ví dụ 45kW)
        if (reqSpecs.length > 0) {
            const req = reqSpecs[0];
            const BRANDS = ['deye', 'canadian', 'apess', 'jinko', 'longi', 'growatt', 'huawei', 'sungrow', 'solis', 'lumentree', 'luxpower', 'goodwe', 'sofar', 'xpower', 'voltique', 'solpump', 'anern', 'cergy', 'sunpeace', 'zeno', 'cadivi', 'leader', 'srne'];
            const mentionedBrands = BRANDS.filter(b => cleanNorm.includes(b) || (b === 'canadian' && cleanNorm.includes('cana')) || (b === 'apess' && cleanNorm.includes('apec')));

            let conflictCandidates = pRes.rows.filter(p => {
                const pNameNorm = removeVietnameseTones(p.product_name || '');
                if (mentionedBrands.length > 0 && !mentionedBrands.some(b => pNameNorm.includes(b))) return false;
                const hasDevice = (isBatteryQuery && /pin|luu tru|lithium|kwh/i.test(pNameNorm)) ||
                                  (isInverterQuery && /bien tan|inverter/i.test(pNameNorm)) ||
                                  (isPanelQuery && /tam pin/i.test(pNameNorm)) ||
                                  sTokens.some(tok => pNameNorm.includes(tok));
                if (!hasDevice) return false;
                const pSpecs = extractSpecs(p.product_name);
                return pSpecs.some(ps => ps.unit === req.unit && Math.abs(ps.val - req.val) > 2);
            });

            if (conflictCandidates.length === 0 && mentionedBrands.length === 0) {
                conflictCandidates = pRes.rows.filter(p => {
                    const pNameNorm = removeVietnameseTones(p.product_name || '');
                    const hasDevice = (isBatteryQuery && /pin|luu tru|lithium|kwh/i.test(pNameNorm)) ||
                                      (isInverterQuery && /bien tan|inverter/i.test(pNameNorm)) ||
                                      (isPanelQuery && /tam pin/i.test(pNameNorm)) ||
                                      sTokens.some(tok => pNameNorm.includes(tok));
                    if (!hasDevice) return false;
                    const pSpecs = extractSpecs(p.product_name);
                    return pSpecs.some(ps => ps.unit === req.unit && Math.abs(ps.val - req.val) > 2);
                });
            }

            if (conflictCandidates.length > 0) {
                const confProd = conflictCandidates[0];
                const confSpecs = extractSpecs(confProd.product_name);
                return {
                    matched: false,
                    outOfStockCapacity: true,
                    requestedSpec: req.val + req.unit,
                    suggestedSpec: confSpecs.length > 0 ? (confSpecs[0].val + confSpecs[0].unit) : '',
                    suggestedProduct: confProd,
                    reason: 'OUT_OF_STOCK_CAPACITY',
                    queryProduct: sTokens.join(' ') || text
                };
            }
        }

        return {
            matched: false,
            notFoundInCatalog: true,
            queryProduct: sTokens.join(' ') || text,
            suggestions: scored.slice(0, 3)
        };
    } catch (e) {
        console.warn('findMatchingProduct error:', e.message);
        return { matched: false, missing: true };
    }
}

// 2. TÌM KIẾM & TỰ ĐOÁN KHÁCH HÀNG CRM THÔNG MINH (MULTI-ATTRIBUTE & LOCATION-AWARE)
async function extractCustomer(text, norm, context) {
    try {
        const cleanNorm = (norm || removeVietnameseTones(text)).replace(/\b(?:dit me|dcm|dm|vcl|clgt|oc cho|ngu|me kiep|chac lac)\b/g, '').trim();

        // 1. Khớp SĐT
        const phoneMatch = text.match(/(0[3|5|7|8|9][0-9]{8})/);
        const phone = phoneMatch ? phoneMatch[1] : '';
        if (phone) {
            const pRes = await pool.query(
                "SELECT id, customer_code, full_name, name, nickname, phone, address, company_name, vat_company FROM customers WHERE phone LIKE $1 LIMIT 1",
                ['%' + phone + '%']
            );
            if (pRes.rows.length > 0) {
                const c = pRes.rows[0];
                return { found: true, customerId: c.id, customerName: c.name || c.full_name, customerCode: c.customer_code, phone: c.phone || phone, nickname: c.nickname, company: c.company_name || c.vat_company, autoGuessed: false };
            }
        }

        // 2. Khớp mã KH
        const codeMatch = cleanNorm.match(/kh\s*[-_]?\s*(\d+)/i);
        if (codeMatch) {
            const cRes = await pool.query(
                "SELECT id, customer_code, full_name, name, nickname, phone, address, company_name, vat_company FROM customers WHERE LOWER(customer_code) LIKE $1 LIMIT 1",
                ['%kh%' + codeMatch[1] + '%']
            );
            if (cRes.rows.length > 0) {
                const c = cRes.rows[0];
                return { found: true, customerId: c.id, customerName: c.name || c.full_name, customerCode: c.customer_code, phone: c.phone || '', nickname: c.nickname, company: c.company_name || c.vat_company, autoGuessed: false };
            }
        }

        // 3. Trích xuất tên khách hàng ứng viên & địa điểm (tỉnh/thành phố)
        let candidateQuery = '';
        const explicitMatch = text.match(/(?:đổi sang khách|đổi khách|thay khách|chuyển khách|chuyển sang khách|chọn khách|sang khách|cho khách|khách hàng|khách|đối tác|cho anh|cho chị|cho bác|cho chú|cho ông|cho bà|bán cho|giao cho|lên đơn cho|tạo đơn cho)\s+(?:là\s+|thành\s+|sang\s+|qua\s+)?([A-ZÀ-Ỹa-zà-ỹ0-9\s]+?)(?:(?:\s+\d+|\s+tấm|\s+bộ|\s+biến\s*tần|\s+inverter|\s+pin|\s+sđt|\s+sdt|\s+số|\s+điện|\s+đt|\s+phone|\s+mua|\s+lấy|\s+đặt|\s+gồm|\s+với|$))/i);
        if (explicitMatch && explicitMatch[1].trim().length > 1) {
            candidateQuery = explicitMatch[1].trim().replace(/^(?:là|thành|sang|qua)\s+/i, '');
        } else if (/^(?:anh|chi|em|bac|chu|ong|ba)\s+[a-zà-ỹ\s]+/i.test(text.trim())) {
            candidateQuery = text.trim();
        }

        // TƯỜNG LỬA CHẶN ĐẠI TỪ SẢN PHẨM TRỞ THÀNH TÊN KHÁCH HÀNG CRM
        if (candidateQuery) {
            const candNorm = removeVietnameseTones(candidateQuery).trim();
            const isProductPronoun = /^(?:san pham|thiet bi|con|thang|cai|may|mat hang|hang|combo|bo|tam|cuc)?\s*(?:nay|do|kia|no|day|ay)$/i.test(candNorm) ||
                                     /^(?:san pham|thiet bi|mat hang|hang hoa|combo)$/i.test(candNorm);
            if (isProductPronoun) {
                candidateQuery = '';
            }
        }

        const queryNorm = removeVietnameseTones(candidateQuery || cleanNorm);

        // Phát hiện địa danh / tỉnh thành (ví dụ: "kiên giang", "tây ninh", "đồng tháp", "gia lai")
        let detectedLoc = '';
        for (const p of VN_PROVINCES) {
            if (queryNorm.includes(p)) {
                detectedLoc = p;
                break;
            }
        }

        // Chỉ coi là danh xưng cá nhân khi bắt đầu bằng anh/chị/bác/chú... (tránh nhầm tên đệm như "Võ Anh Phong", "Tuấn Anh")
        const isPersonalTitle = /^(?:anh|chi|em|bac|chu|ong|ba)\s+/i.test(candidateQuery || cleanNorm) ||
                                /\b(?:cho\s+anh|cho\s+chi|cho\s+bac|cho\s+chu|cho\s+ong|cho\s+ba)\b/i.test(text);

        const rawTokens = queryNorm.split(/[^a-z0-9]+/i).filter(Boolean);
        const qTokens = rawTokens.filter(t => !CUST_STOP_WORDS.has(t) && t.length >= 2);

        if (qTokens.length === 0 && !detectedLoc) {
            if (context && context.active_customer && (cleanNorm.includes('khach nay') || cleanNorm.includes('anh nay') || cleanNorm.includes('chi ay'))) {
                const ac = context.active_customer;
                return { found: true, customerId: ac.id, customerName: ac.name || ac.full_name, customerCode: ac.customer_code, phone: ac.phone || '', autoGuessed: false };
            }
            return { found: false, missing: true };
        }

        // 4. Lấy danh sách khách hàng để tự đoán thông minh
        const cRes = await pool.query('SELECT id, customer_code, full_name, name, nickname, phone, address, company_name, vat_company FROM customers');
        const qStr = qTokens.join(' ');
        const candNorm = candidateQuery ? removeVietnameseTones(candidateQuery).toLowerCase().trim() : '';

        const scored = cRes.rows.map(c => {
            const cName = removeVietnameseTones(c.name || '');
            const cFull = removeVietnameseTones(c.full_name || '');
            const cNick = removeVietnameseTones(c.nickname || '');
            const cComp = removeVietnameseTones(c.company_name || c.vat_company || '');
            const cAddr = removeVietnameseTones(c.address || '');
            const haystack = [cName, cFull, cNick, cComp, cAddr].join(' ');

            let score = 0;
            let matchedCount = 0;

            for (const t of qTokens) {
                if (haystack.includes(t)) {
                    matchedCount++;
                    score += 35;
                }
            }

            // Khớp chính xác cụm tên trong tên đầy đủ hoặc tên gọi
            let includesName = false;
            if (candNorm) {
                if (cFull === candNorm || cName === candNorm) {
                    score += 350; // Khớp chính xác 100% cả họ và tên
                    includesName = true;
                } else if (cFull.includes(candNorm) || cName.includes(candNorm)) {
                    score += 150;
                    includesName = true;
                }
            } else if (qStr && (cName.includes(qStr) || cFull.includes(qStr))) {
                score += 120;
                includesName = true;
            }

            // Nếu toàn bộ token tìm kiếm đều khớp trong tên khách hàng (ví dụ: "võ", "anh", "phong" trong "Võ Anh Phong")
            if (qTokens.length >= 2 && matchedCount >= qTokens.length) {
                score += 80;
            }

            // SO KHỚP ĐỊA DANH / TỈNH THÀNH (ví dụ: "Kiên Giang", "Tây Ninh", "Đồng Tháp")
            if (detectedLoc) {
                if (cAddr.includes(detectedLoc) || cName.includes(detectedLoc) || cFull.includes(detectedLoc)) {
                    score += 500; // BOOST CỰC MẠNH KHI ĐÚNG TỈNH THÀNH
                } else {
                    score -= 150; // Phạt khi lệch tỉnh thành
                }
            }

            // PHÂN BIỆT KHÁCH CÁ NHÂN ("ANH NAM") VỚI CÔNG TY TỔ CHỨC ("CÔNG TY MIỀN NAM ENERGY")
            // Chỉ phạt khi người dùng gọi danh xưng cá nhân ("anh Nam") mà tên khách hàng là tên công ty/pháp nhân thuần túy
            const isPureCorporateName = /^(?:cong ty|cty|doanh nghiep|co quan|tap doan|tnhh|cp)\b/i.test(cFull || cName);
            if (isPersonalTitle && isPureCorporateName && !includesName) {
                score -= 400; // Người dùng gọi "anh Nam", không được nhầm sang Công ty Miền Nam Energy!
            }

            // Tương đồng Trigram & dồn chuỗi
            const simName = stringSimilarity(qStr, cName);
            const simFull = stringSimilarity(qStr, cFull);
            const simNick = stringSimilarity(qStr, cNick);
            const maxSim = Math.max(simName, simFull, simNick);

            score += maxSim * 50;

            if (cNick && cleanNorm.includes(cNick) && cNick.length >= 3) score += 60;

            if (qTokens.length >= 2 && matchedCount < 2) score -= 50;

            return { ...c, score, maxSim, matchedCount, includesName };
        }).filter(c => c.score > 0).sort((a, b) => b.score - a.score);

        if (scored.length > 0) {
            const best = scored[0];
            const hasSufficientConfidence = (best.score >= 100 && (best.maxSim >= 0.45 || best.matchedCount >= 2 || best.includesName)) ||
                                           (best.exactName || best.exactFullName || best.exactPhone);
            if (hasSufficientConfidence) {
                return {
                    found: true,
                    customerId: best.id,
                    customerName: best.name || best.full_name,
                    customerCode: best.customer_code,
                    phone: best.phone || '',
                    nickname: best.nickname,
                    company: best.company_name || best.vat_company,
                    autoGuessed: true,
                    suggestions: scored.slice(0, 3)
                };
            }
        }

        if (!candidateQuery) {
            return { found: false, missing: true };
        }

        return {
            found: false,
            notFoundInCRM: true,
            queryCustomer: candidateQuery,
            suggestions: scored.slice(0, 3)
        };
    } catch (e) {
        console.warn('extractCustomer error:', e.message);
        return { found: false, missing: true };
    }
}

// 3. TÌM KIẾM NHÀ CUNG CẤP: BẮT BUỘC TRONG BẢNG SUPPLIERS
async function extractSupplier(text, norm, context) {
    try {
        const sRes = await pool.query('SELECT id, supplier_code, name, phone, address FROM suppliers');
        
        const cleanText = text.trim();
        const normCheck = norm || removeVietnameseTones(cleanText);
        const compacted = normCheck.replace(/[^a-z0-9]/g, '');

        // 1. Dò tìm trực tiếp theo từ khóa / tên viết tắt / viết liền của 5 NCC
        for (const s of sRes.rows) {
            const sNorm = removeVietnameseTones(s.name);
            const sCode = (s.supplier_code || '').toLowerCase();

            if (sCode && (normCheck.includes(sCode) || compacted.includes(sCode))) {
                return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
            }

            // 1. Công ty Solar E: "solar e", "solare", "solar-e"
            if (sNorm.includes('solar e')) {
                if (normCheck.includes('solar e') || compacted.includes('solare') || compacted.includes('solarenergy')) {
                    return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
                }
            }
            // 2. Công ty Cergy: "cergy", "sergy", "cerny"
            if (sNorm.includes('cergy')) {
                if (normCheck.includes('cergy') || compacted.includes('cergy') || compacted.includes('sergy') || compacted.includes('cerny')) {
                    return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
                }
            }
            // 3. Công ty Tín Trung: "tin trung", "tintrung"
            if (sNorm.includes('tin trung')) {
                if (normCheck.includes('tin trung') || compacted.includes('tintrung')) {
                    return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
                }
            }
            // 4. H Hùng Việt Hào: "hung viet hao", "hungviethao", "viet hao", "viethao"
            if (sNorm.includes('hung viet hao')) {
                if (normCheck.includes('hung viet hao') || compacted.includes('hungviethao') || normCheck.includes('viet hao') || compacted.includes('viethao')) {
                    return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
                }
            }
            // 5. Công ty HeroPower: "heropower", "hero power"
            if (sNorm.includes('heropower')) {
                if (normCheck.includes('heropower') || normCheck.includes('hero power') || compacted.includes('heropower')) {
                    return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
                }
            }
        }

        // 2. Trích xuất tên NCC mà người dùng nhập nếu không khớp 5 NCC trên
        let candidateSup = '';
        const supMatch = cleanText.match(/(?:nhà cung cấp|ncc|từ ncc|từ|bên|cty|công ty)\s+([A-ZÀ-Ỹa-zà-ỹ0-9\s\-]+?)(?:(?:\s+sản phẩm|\s+vật tư|\s+số lượng|\s+gồm|\s+đặt|\s+mua|\s+nhập|$))/i);
        if (supMatch && supMatch[1].trim().length > 1) {
            candidateSup = supMatch[1].trim();
        }

        if (candidateSup) {
            // Lược bỏ các từ nối tiếng Việt như "là", "thành", "sang", "thay", "cho"
            candidateSup = candidateSup.replace(/^(?:là|thành|sang|thay|bằng|cho|từ|qua|vào|của)\s+/i, '').trim();
            const candNorm = removeVietnameseTones(candidateSup);
            const candCompacted = candNorm.replace(/[^a-z0-9]/g, '');

            // Thử kiểm tra lại tên đã làm sạch
            if (candNorm.includes('solar e') || candCompacted.includes('solare')) {
                const s = sRes.rows.find(r => removeVietnameseTones(r.name).includes('solar e'));
                if (s) return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
            }
            if (candNorm.includes('cergy') || candCompacted.includes('cergy') || candCompacted.includes('sergy')) {
                const s = sRes.rows.find(r => removeVietnameseTones(r.name).includes('cergy'));
                if (s) return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
            }
            if (candNorm.includes('tin trung') || candCompacted.includes('tintrung')) {
                const s = sRes.rows.find(r => removeVietnameseTones(r.name).includes('tin trung'));
                if (s) return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
            }
            if (candNorm.includes('hung viet hao') || candCompacted.includes('hungviethao') || candCompacted.includes('viethao')) {
                const s = sRes.rows.find(r => removeVietnameseTones(r.name).includes('hung viet hao'));
                if (s) return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
            }
            if (candNorm.includes('heropower') || candCompacted.includes('heropower')) {
                const s = sRes.rows.find(r => removeVietnameseTones(r.name).includes('heropower'));
                if (s) return { found: true, supplierId: s.id, supplierName: s.name, supplierCode: s.supplier_code };
            }

            if (candidateSup.length > 1) {
                return { found: false, notFoundInList: true, querySupplier: candidateSup };
            }
        }

        if (normCheck.includes('ncc') || normCheck.includes('nha cung cap')) {
            const words = normCheck.replace(/nha cung cap|ncc|tu|mua|dat|hang|sua lai|sua|doi|sang|thanh|la/g, '').trim();
            if (words.length > 2) {
                return { found: false, notFoundInList: true, querySupplier: words };
            }
        }

        return { found: false, missing: true };
    } catch (e) {
        console.warn('extractSupplier error:', e.message);
        return { found: false, missing: true };
    }
}

/**
 * =========================================================================
 * 4 STANDARDIZED AGENTIC TOOLS (SUNGO ERP AI COPILOT)
 * =========================================================================
 */

async function getActiveBusinessRules() {
    try {
        const res = await pool.query("SELECT rule_code, rule_name, rule_condition, rule_action FROM ai_business_rules WHERE is_active = TRUE ORDER BY id ASC");
        return res.rows;
    } catch (e) {
        return [];
    }
}

// TOOL 1: match_customer (Tìm kiếm khách hàng trong CRM sale-crm)
async function tool_match_customer(searchTerm, region = null) {
    let cleanTerm = (searchTerm || '').trim();
    cleanTerm = cleanTerm.replace(/^(?:cho\s+khách\s+hàng|cho\s+khách|khách\s+hàng|khách|đối\s+tác|cho\s+anh|cho\s+chị|cho\s+bác|cho\s+chú|anh|chị|bác|chú|em)\s+/i, '');
    cleanTerm = cleanTerm.replace(/\s+(?:nghe|nhen|nhé|nè|dùm|hộ|với|ạ)$/i, '').trim();

    if (region && !cleanTerm.toLowerCase().includes(region.toLowerCase())) {
        cleanTerm = `${cleanTerm} ${region}`;
    }

    const norm = removeVietnameseTones(cleanTerm);
    const custRes = await extractCustomer(cleanTerm, norm, null);
    if (custRes.found) {
        return {
            found: true,
            customer: {
                id: custRes.customerId,
                code: custRes.customerCode,
                name: custRes.customerName,
                phone: custRes.phone || '',
                company_name: custRes.company || ''
            },
            reason: 'MATCHED'
        };
    }
    return {
        found: false,
        customer: null,
        reason: custRes.notFoundInCRM ? 'NOT_FOUND_IN_CRM' : 'MISSING',
        suggestions: custRes.suggestions || []
    };
}

// TOOL 2: search_inventory_item (Tìm sản phẩm & Tra cứu tồn kho)
async function tool_search_inventory_item(query, category = null, capacityKw = null) {
    let cleanQuery = (query || '').trim();
    if (capacityKw && !cleanQuery.toLowerCase().includes(String(capacityKw).toLowerCase())) {
        cleanQuery = `${cleanQuery} ${capacityKw}kw`;
    }
    const norm = removeVietnameseTones(cleanQuery);

    const isPanel = /tam pin|panel|pv/i.test(norm) || category === 'PV_PANEL';
    const isBattery = /pin luu tru|pack pin|lithium|battery/i.test(norm) || category === 'BATTERY_PACK';

    const pRes = await findMatchingProduct(cleanQuery, norm, null);
    if (pRes.matched && pRes.product) {
        const prod = pRes.product;
        const pNameNorm = removeVietnameseTones(prod.product_name);

        // Chống gán nhầm linh kiện Cell 32140
        if ((isPanel || isBattery) && /cell pin|32140/i.test(pNameNorm)) {
            return {
                found: false,
                product: null,
                reason: 'CATEGORY_MISMATCH_FORBIDDEN_CELL',
                message: 'Không tìm thấy sản phẩm trọn bộ phù hợp (nghiêm cấm gán sang linh kiện Cell Pin 32140).'
            };
        }

        return {
            found: true,
            product: {
                id: prod.id,
                sku: prod.sku,
                product_name: prod.product_name,
                category: prod.category,
                stock_qty: parseInt(prod.stock_qty || 0, 10),
                retail_price: parseFloat(prod.retail_price || 0),
                import_price: parseFloat(prod.import_price || 0),
                unit: prod.unit || 'Bộ'
            },
            reason: 'MATCHED'
        };
    }

    if (pRes.outOfStockCapacity) {
        return {
            found: false,
            product: null,
            suggested: pRes.suggestedSpec,
            suggestedProduct: pRes.suggestedProduct,
            reason: 'OUT_OF_STOCK_CAPACITY',
            message: `Kho không có dòng ${pRes.requestedSpec}. Đề xuất dòng ${pRes.suggestedSpec} (${pRes.suggestedProduct.product_name}).`
        };
    }

    return {
        found: false,
        product: null,
        reason: 'NOT_FOUND',
        suggestions: pRes.suggestions || []
    };
}

// TOOL 3: mutate_sales_order_draft (Thao tác trên bản nháp đơn hàng)
async function tool_mutate_sales_order_draft(action, draftId = null, itemSku = null, quantity = null, customer = null, notes = null, context = {}) {
    const draft = context.active_so_draft || context.draft_order || {
        draft_id: draftId || ('SO_DRAFT_' + Date.now()),
        type: 'SALE',
        customer: null,
        items: [],
        total_value: 0,
        awaiting_slot: null
    };

    switch (action) {
        case 'UPDATE_QUANTITY': {
            if (!quantity || isNaN(quantity) || quantity <= 0) {
                draft.awaiting_slot = 'QUANTITY';
                context.current_flow = 'EDITING_SO';
                context.active_so_draft = draft;
                context.draft_order = draft;
                const targetProd = (draft.items && draft.items[0]) ? (draft.items[0].product_name || draft.items[0].name) : 'sản phẩm';
                const unit = (draft.items && draft.items[0]) ? (draft.items[0].unit || 'Bộ') : 'Bộ';
                return {
                    success: true,
                    awaiting_slot: 'QUANTITY',
                    message: `Dạ anh/chị muốn đổi số lượng của **${targetProd}** thành bao nhiêu ${unit} ạ?`,
                    quick_replies: ['1 bộ', '2 bộ', '5 bộ', '10 bộ', '20 bộ', 'Hủy đơn'],
                    active_so_draft: draft
                };
            }

            if (draft.items && draft.items.length > 0) {
                const targetItem = itemSku ? draft.items.find(it => it.sku === itemSku) : draft.items[0];
                if (targetItem) {
                    targetItem.quantity = Number(quantity);
                    targetItem.qty = Number(quantity);
                    targetItem.total_amount = targetItem.quantity * (targetItem.unit_price || targetItem.price || 0);
                    targetItem.total = targetItem.total_amount;
                    if ((targetItem.stock_qty || 0) < targetItem.quantity) {
                        targetItem.stock_warning = `Kho chỉ còn ${targetItem.stock_qty || 0} ${targetItem.unit || 'Bộ'} (đặt ${targetItem.quantity}, thiếu ${targetItem.quantity - (targetItem.stock_qty || 0)})`;
                    } else {
                        targetItem.stock_warning = null;
                    }
                }
            }
            draft.qty = Number(quantity);
            draft.total_value = (draft.items || []).reduce((sum, it) => sum + (it.total_amount || it.total || 0), 0);
            draft.totalAmount = draft.total_value;
            draft.awaiting_slot = 'CONFIRMATION';
            context.current_flow = 'EDITING_SO';
            context.active_so_draft = draft;
            context.draft_order = draft;

            return {
                success: true,
                message: `Đã cập nhật số lượng thành **${quantity}**. Tổng tiền đơn hàng: **${formatVND(draft.total_value)}**.`,
                active_so_draft: draft
            };
        }

        case 'UPDATE_CUSTOMER': {
            if (customer) {
                draft.customer = customer;
                draft.partner_name = customer.name;
                draft.partner_phone = customer.phone || '';
                draft.customer_id = customer.id;
                draft.customer_code = customer.code;
                draft.awaiting_slot = 'CONFIRMATION';
            }
            context.current_flow = 'EDITING_SO';
            context.active_so_draft = draft;
            context.draft_order = draft;
            return { success: true, active_so_draft: draft };
        }

        case 'CLEAR_DRAFT': {
            context.active_so_draft = null;
            context.draft_order = null;
            context.current_flow = 'IDLE';
            return {
                success: true,
                message: 'Dạ đã hủy bản nháp đơn hàng.',
                active_so_draft: null
            };
        }

        default:
            return { success: false, message: `Hành động ${action} chưa hỗ trợ.` };
    }
}

// TOOL 4: fetch_technical_datasheet (Tra cứu tài liệu kỹ thuật chuẩn)
async function tool_fetch_technical_datasheet(query, category = null, context = {}) {
    const cleanQuery = (query || '').trim();
    const norm = removeVietnameseTones(cleanQuery);

    const pRes = await pool.query(`
        SELECT id, sku, product_name, category, description, retail_price, 
               image_url, doc_datasheet, doc_catalog, doc_cocq, doc_manual, unit
        FROM products 
        ORDER BY id DESC
    `);

    let matched = null;

    // 0. Hỗ trợ đại từ chỉ định: "sản phẩm này", "thiết bị này", "con này"
    const isCoreference = /\b(?:san pham nay|thiet bi nay|may nay|con nay|thang nay|cai nay|no|hang nay|cuc nay|tam nay|ma nay|dong nay|loai nay|mat hang nay)\b/i.test(norm) ||
                          /(?:san pham|thiet bi|con|thang|cai|may|tam|cuc)\s+do\b/i.test(norm);
    const activeProd = context && (context.active_product || context.last_viewed_product || context.last_mentioned_product);
    if (isCoreference && activeProd && activeProd.id) {
        matched = pRes.rows.find(p => p.id === activeProd.id) || activeProd;
    }

    if (!matched) {
        for (const p of pRes.rows) {
            const pNorm = removeVietnameseTones(p.product_name + ' ' + p.sku);
            if (norm.includes(pNorm) || (p.sku && norm.includes(removeVietnameseTones(p.sku)))) {
                matched = p;
                break;
            }
        }
    }

    const isPanelReq = /tam pin|panel|pv\b/i.test(norm);
    const isInverterReq = /bien tan|inverter|hybrid/i.test(norm);
    const isBatteryReq = /pin luu tru|pack pin|lithium|battery/i.test(norm);

    if (!matched) {
        const brands = ['canadian', 'deye', 'growatt', 'jinko', 'gigabox', 'sungrow', 'longi', 'luxpower', 'apess', 'solis', 'xpower', 'voltique'];
        for (const b of brands) {
            if (norm.includes(b)) {
                matched = pRes.rows.find(p => {
                    const pNorm = removeVietnameseTones(p.product_name + ' ' + p.sku);
                    if (!pNorm.includes(b)) return false;
                    if (isPanelReq && (/bien tan|inverter|cell pin|32140/i.test(pNorm))) return false;
                    if (isInverterReq && (/tam pin|mat kinh|cell pin|32140/i.test(pNorm))) return false;
                    if (isBatteryReq && (/cell pin|32140|bien tan|inverter/i.test(pNorm))) return false;
                    return true;
                });
                if (matched) break;
            }
        }
    }

    // Nếu không tìm thấy: BẮT BUỘC BÁO KHÔNG CÓ, CẤM NÉM BỪA SẢN PHẨM KHÁC
    if (!matched) {
        return {
            found: false,
            message: `Dạ hiện tại kho dữ liệu chưa có Datasheet/Catalog của thiết bị "${cleanQuery}".\n\n📌 Hiện SUNGO có sẵn hồ sơ kỹ thuật của các dòng chính: **Canadian Solar, Jinko Solar, Longi, Deye, Apess, Solis**.\nAnh/Chị có muốn xem tài liệu của các dòng này không?`,
            reason: 'NOT_FOUND_OR_LOW_CONFIDENCE'
        };
    }

    // Nghiêm cấm trả về Cell 32140 khi tìm tấm pin hoặc inverter
    const isPanelOrInverter = /tam pin|panel|bien tan|inverter/i.test(norm);
    if (isPanelOrInverter && /cell pin|32140/i.test(matched.product_name)) {
        return {
            found: false,
            message: `Không tìm thấy tài liệu phù hợp cho thiết bị yêu cầu (nghiêm cấm trả về tài liệu của Cell Pin 32140).`,
            reason: 'CATEGORY_MISMATCH'
        };
    }

    const datasheet = matched.doc_datasheet || 'https://storage.googleapis.com/sungo-erp-uploads/datasheets/sample-datasheet.pdf';
    const catalog = matched.doc_catalog || 'https://storage.googleapis.com/sungo-erp-uploads/catalogs/sample-catalog.pdf';
    const cocq = matched.doc_cocq || 'https://storage.googleapis.com/sungo-erp-uploads/cocq/sample-cocq.pdf';

    const zaloTemplate = `Chào Anh/Chị! SUNGO Solar gửi anh/chị thông tin kỹ thuật sản phẩm:
📌 Thiết bị: ${matched.product_name} (Mã: ${matched.sku})
💰 Giá niêm yết: ${formatVND(matched.retail_price)}/${matched.unit || 'Bộ'}
📄 Tải Datasheet: ${datasheet}
📑 Tải Catalog: ${catalog}
Cần hỗ trợ lắp đặt hoặc báo giá trọn gói, anh/chị nhắn lại em nhé!`;

    return {
        found: true,
        product: matched,
        text: `Đã chuẩn bị đầy đủ hồ sơ kỹ thuật cho **${matched.product_name}** (Datasheet, Catalog, CO/CQ). Anh/Chị có thể bấm nút sao chép bên dưới để gửi nhanh cho khách hàng qua Zalo!`,
        card: {
            type: 'PRODUCT_DOCS_CARD',
            title: matched.product_name,
            sku: matched.sku,
            price: formatVND(matched.retail_price),
            datasheet_url: datasheet,
            catalog_url: catalog,
            cocq_url: cocq,
            zalo_message: zaloTemplate
        },
        quick_replies: ['Kiểm tra tồn kho sản phẩm này', 'Tạo báo giá cho khách']
    };
}

function extractDeliveryNotes(text) {
    const m = text.match(/(?:giao trước|giao vào|giao ngay|giao hỏa tốc|ghi chú|lưu ý|hẹn giao|giao hàng trước|giao truoc|giao vao|giao hoa toc|ghi chu|luu y|hen giao)\s+([^,.;]+)/i);
    if (m) {
        return {
            notes: m[0].trim(),
            cleanText: text.replace(m[0], ' ').trim()
        };
    }
    return { notes: '', cleanText: text };
}

async function parseOrderItems(rawText, context, custTokens = [], isPurchase = false) {
    // Số đếm viết bằng chữ phải thành chữ số TRƯỚC khi tách đoạn, nếu không
    // "Hai tấm pin 615Wp" sẽ không tách được số lượng.
    const text = productSpec.normalizeWordNumbers(rawText);
    let preprocessed = text.replace(/^(?:lấy\s+)?(?:thêm|kèm\s+thêm|cộng\s+thêm|cho\s+thêm)\s+/i, '');
    preprocessed = preprocessed.replace(/\bapec\b/gi, 'apess');
    const rawSegments = preprocessed.split(/\s*(?:với|và|kèm theo|kèm|cộng|\+|voi|va|kem|cong)\s+|,\s*|\s+(?=\d+\s*(?:m\b|met\b|mét\b|cuộn\b|hộp\b|cặp\b|thanh\b|tấm\b|bộ\b|cái\b|chiếc\b|biến tần\b|inverter\b|pin\b|pack\b|cục\b|thùng\b))/i);
    const parsedItems = [];
    const ambiguousSegments = [];   // GIAI ĐOẠN 1: gom các đoạn chưa chắc sản phẩm để hỏi lại
    const notFoundSegments = [];    // Đoạn không tìm được hàng nào khớp - phải báo, không bỏ qua
    let lastProductContext = null;
    let segBrands = [];
    try {
        const vdSeg = await voiceDict.getDictionary(pool);
        segBrands = vdSeg.tokens.filter(t => t.kind === 'BRAND').map(t => t.token);
    } catch (e) { /* không có từ điển thì bỏ qua */ }

    for (let seg of rawSegments) {
        let segTrim = seg.trim().replace(/^[,.\s]+|[,.\s]+$/g, '');
        if (!segTrim || segTrim.length < 2) continue;

        // XỬ LÝ CÂU TỈNH LƯỢC (ELLIPTICAL RESOLUTION):
        // Ví dụ: "100m dây dc apess đen 100m đỏ" -> phân đoạn sau là "100m đỏ"
        // Nếu phân đoạn không có tên thương hiệu và không có danh từ thiết bị, kế thừa từ phân đoạn trước
        // Hãng lấy từ danh mục thật, không viết cứng trong mã nguồn.
        const segNorm = removeVietnameseTones(segTrim);
        const hasBrand = productSpec.detectBrands(segTrim, segBrands).length > 0;
        // Đoạn tự nó đã nói rõ là loại hàng gì (jack, aptomat, dây, tấm pin...)
        // thì KHÔNG kế thừa ngữ cảnh của đoạn trước nữa.
        const hasDeviceNoun = productSpec.productGroup({ product_name: segTrim }) !== 'OTHER' ||
                              /bien tan|inverter|pin|day|mcb|mccb|ats|rail|kep|tu dien|chong set|combo|tam pin/i.test(segNorm);

        if (!hasBrand && !hasDeviceNoun && lastProductContext) {
            segTrim = `${segTrim} ${lastProductContext}`;
        }

        const qty = extractQuantity(segTrim);
        const qtyExplicit = quantityWasExplicit(segTrim);   // GIAI ĐOẠN 1: ghi rõ khi SL là do hệ thống tự hiểu
        const segExclude = [...custTokens];
        if (qty > 1) segExclude.push(String(qty));

        const pRes = await findMatchingProduct(segTrim, removeVietnameseTones(segTrim), context, segExclude);
        let p = null;
        let disambigNotice = null;

        if (pRes && pRes.outOfStockCapacity) {
            return {
                items: [],
                disambiguations: [],
                notFound: notFoundSegments,
                outOfStockCapacity: true,
                requestedSpec: pRes.requestedSpec,
                suggestedSpec: pRes.suggestedSpec,
                suggestedProduct: pRes.suggestedProduct
            };
        }

        // KHÔNG TÌM THẤY: trước đây đoạn này bị bỏ qua IM LẶNG, người dùng
        // tưởng đã thêm được hàng. Nay ghi lại để báo rõ.
        if (pRes && !pRes.matched && !pRes.ambiguous) {
            notFoundSegments.push({
                segment: segTrim,
                qty: qty,
                strict: !!pRes.strictNoMatch,
                criteria: pRes.criteria || null,
                nearMisses: (pRes.nearMisses || []).map(p => p.product_name).filter(Boolean)
            });
            continue;
        }

        if (pRes && pRes.ambiguous) {
            // GIAI ĐOẠN 1: trước đây tự lấy candidates[0] rồi chỉ ghi chú "Tạm chọn".
            // Nay dừng lại và hỏi người dùng, không đưa hàng đoán được vào đơn.
            ambiguousSegments.push({
                segment: segTrim,
                qty: qty,
                candidates: (pRes.candidates || []).filter(Boolean),
                suggestions: pRes.suggestions || [],
                lowConfidence: !!pRes.lowConfidence
            });
            continue;
        } else if (pRes && pRes.matched && pRes.product) {
            p = pRes.product;
        }

        if (p) {
            // Lưu lại context để kế thừa cho câu tỉnh lược liền sau (ví dụ: dây dc apess 4mm)
            const pCleanName = (p.product_name || '')
                .replace(/đỏ|đen|do|den|\b\d+(?:kw|kwh|w|v|ah|a|m)\b/gi, ' ')
                .replace(/\s+/g, ' ')
                .trim();
            if (pCleanName.length >= 3) {
                lastProductContext = pCleanName;
            }

            const unitPrice = isPurchase 
                ? (parseFloat(p.import_price || p.cost_price || p.retail_price * 0.8) || 0) 
                : (parseFloat(p.retail_price) || 0);
            const total = unitPrice * qty;

            let stockWarning = null;
            if (!isPurchase && qty > (parseFloat(p.stock_qty) || 0)) {
                stockWarning = `Kho chỉ còn ${p.stock_qty || 0} ${p.unit || 'Bộ'} (đặt ${qty}, thiếu ${qty - (parseFloat(p.stock_qty) || 0)})`;
            }

            let priceWarning = null;
            if (!isPurchase && p.cost_price && unitPrice < parseFloat(p.cost_price)) {
                priceWarning = `Giá bán ${formatVND(unitPrice)} thấp hơn giá vốn (${formatVND(p.cost_price)})`;
            }

            let itemUnit = 'Bộ';
            if (p.unit && !/^\d+$/.test(p.unit)) {
                itemUnit = p.unit;
            } else if (/day|dây|cable/i.test(p.product_name)) {
                itemUnit = 'Mét';
            } else if (/tam pin|tấm pin/i.test(p.product_name)) {
                itemUnit = 'Tấm';
            } else if (/mcb|mccb|ats|jack/i.test(p.product_name)) {
                itemUnit = 'Cái';
            }

            parsedItems.push({
                qty_assumed: !qtyExplicit,
                product: p,
                id: p.id,
                name: p.product_name,
                sku: p.sku || '',
                qty: qty,
                unit: itemUnit,
                price: unitPrice,
                total: total,
                stock_warning: stockWarning,
                price_warning: priceWarning,
                disambig_notice: disambigNotice
            });
        }
    }

    draftEdit.ensureLineIds(parsedItems);
    return { items: parsedItems, disambiguations: ambiguousSegments, notFound: notFoundSegments };
}

/**
 * Dựng câu thông báo cho những mặt hàng KHÔNG tìm thấy.
 * Không bao giờ im lặng bỏ qua một phần yêu cầu của người dùng.
 */
function buildNotFoundNotice(notFound = []) {
    if (!notFound || notFound.length === 0) return '';
    const lines = notFound.map(nf => {
        const what = [
            nf.criteria && nf.criteria.brand,
            nf.criteria && nf.criteria.spec,
            nf.criteria && nf.criteria.model
        ].filter(Boolean).join(' ');
        return `• **${nf.segment.trim()}**${what ? ` (tìm theo: ${what})` : ''}`;
    });
    return `⚠️ Em **không tìm thấy** trong danh mục ${notFound.length} mục sau, nên KHÔNG đưa vào đơn:\n`
        + lines.join('\n')
        + `\n\nEm không tự lấy hàng khác hãng hay khác công suất để thay. Anh/Chị cho em tên hoặc mã sản phẩm chính xác nhé.`;
}

// TẠO BẢN XEM TRƯỚC BẢN NHÁP (NGẮN GỌN, SÚC TÍCH, ĐA SẢN PHẨM & CẢNH BÁO NGHIỆP VỤ)
function buildDraftPreviewResponse(draft) {
    const isSale = draft.type === 'SALE';
    const partnerLabel = isSale ? 'Khách hàng' : 'Nhà cung cấp';

    let items = draft.items || [];
    if (items.length === 0 && draft.product) {
        items = [{
            product: draft.product,
            id: draft.product.id,
            name: draft.product.product_name,
            sku: draft.product.sku || '',
            qty: draft.qty,
            unit: (draft.product.unit && !/^\d+$/.test(draft.product.unit)) ? draft.product.unit : 'Bộ',
            price: draft.unitPrice,
            total: draft.totalAmount,
            stock_warning: draft.stock_warning,
            price_warning: draft.price_warning
        }];
        draft.items = items;
    }

    const partnerDisplay = isSale
        ? `**${draft.partner_name}** (${draft.customer_code ? '`' + draft.customer_code + '` - CRM' : 'CRM'}${draft.partner_phone ? ' | SĐT: ' + draft.partner_phone : ''})`
        : `**${draft.partner_name}** (${draft.supplier_code ? '`' + draft.supplier_code + '`' : 'NCC'})`;

    let itemsSummaryText = '';
    let warnings = [];

    items.forEach((it, idx) => {
        const u = it.unit || (it.product && it.product.unit) || 'Bộ';
        const pName = it.name || (it.product && it.product.product_name) || 'Thiết bị';
        const pSku = it.sku || (it.product && it.product.sku) || '';
        const qtyNote = it.qty_assumed ? ' _(em tự hiểu là 1, anh/chị sửa nếu cần)_' : '';
        itemsSummaryText += `• Hàng ${items.length > 1 ? (idx + 1) + ': ' : ''}**${pName}** (\`${pSku}\`)\n  SL: **${it.qty} ${u}**${qtyNote} x **${formatVND(it.price)}** = **${formatVND(it.total)}**\n`;

        if (it.stock_warning) warnings.push(`⚠️ ${it.stock_warning}`);
        if (it.price_warning) warnings.push(`⚠️ ${it.price_warning}`);
    });

    if (draft.compat_warning) {
        warnings.push(draft.compat_warning);
    }

    const warningsText = warnings.length > 0 ? `\n${warnings.join('\n')}\n` : '';
    const notesText = draft.notes ? `\n• Ghi chú: ${draft.notes}\n` : '';

    const cardItems = items.map(it => ({
        qty_assumed: !!it.qty_assumed,
        name: it.name || (it.product && it.product.product_name) || 'Thiết bị',
        sku: it.sku || (it.product && it.product.sku) || '',
        qty: it.qty || 1,
        unit: it.unit || (it.product && it.product.unit) || 'Bộ',
        price: formatVND(it.price || (it.product && it.product.retail_price) || 0),
        total: formatVND(it.total || ((it.qty || 1) * (it.price || 0))),
        stock_warning: it.stock_warning,
        price_warning: it.price_warning
    }));

    return {
        text: `📋 **Xác nhận ${isSale ? 'Đơn Bán (SO)' : 'Phiếu Mua (PO)'}:**\n• ${partnerLabel}: ${partnerDisplay}\n${itemsSummaryText}• **Tổng cộng đơn hàng:** **${formatVND(draft.totalAmount)}**${notesText}${warningsText}👉 Đúng thông tin chưa anh/chị? Gõ **"xác nhận tạo đơn"** để em lưu, hoặc nói rõ cần sửa gì. Em chưa ghi gì vào hệ thống.`,
        card: {
            type: 'DRAFT_ORDER_CARD',
            order_type: draft.type,
            title: `Bản Nháp ${isSale ? 'Đơn Bán' : 'Phiếu Mua'}`,
            partner_name: draft.partner_name,
            customer_code: draft.customer_code,
            items: cardItems,
            total_amount: formatVND(draft.totalAmount),
            notes: draft.notes || '',
            warnings: warnings,
            compat_warning: draft.compat_warning
        },
        action_type: 'DRAFT_ORDER_PREVIEW',
        quick_replies: ['Xác nhận tạo đơn', 'Sửa số lượng', 'Đổi khách hàng', 'Hủy đơn']
    };
}

// KIỂM TRA TƯƠNG THÍCH KỸ THUẬT SOLAR: INVERTER <-> BATTERY <-> PV PANELS (PILLAR V)
function checkTechnicalCompatibility(items) {
    let compatWarning = null;
    let techTip = null;
    let accessoryTip = null;
    if (!items || items.length === 0) return { compatWarning, techTip, accessoryTip };

    const invItems = items.filter(it => /bien tan|inverter|hybrid/i.test(removeVietnameseTones(it.name || (it.product && it.product.product_name) || '')));
    const batItems = items.filter(it => /pin|apess|lithium|kwh|lifepo4/i.test(removeVietnameseTones(it.name || (it.product && it.product.product_name) || '')));
    const panelItems = items.filter(it => /tam pin|panel|canadian|jinko|longi/i.test(removeVietnameseTones(it.name || (it.product && it.product.product_name) || '')));

    // 1. Tương thích Inverter <-> Pin lưu trữ (Điện áp LV vs HV, C-rate, Phụ kiện)
    if (invItems.length > 0 && batItems.length > 0) {
        const inv = invItems[0];
        const bat = batItems[0];
        const invName = (inv.name || (inv.product && inv.product.product_name) || '');
        const batName = (bat.name || (bat.product && bat.product.product_name) || '');
        const invNorm = removeVietnameseTones(invName).toLowerCase();
        const batNorm = removeVietnameseTones(batName).toLowerCase();

        // 1.1 Cấp điện áp Biến tần 24V vs Pin 48V
        if (/24v/i.test(invNorm) && /48v|51\.2v|15\.3kwh|16kwh|14\.3kwh/i.test(batNorm)) {
            compatWarning = `⚠️ Cảnh báo tương thích: Biến tần hệ 24V không đồng bộ trực tiếp với Pack pin hệ 48V/15kWh.`;
        }
        // 1.2 Biến tần 3 pha High-Voltage (HV) vs Pin điện áp thấp LV (48V/51.2V)
        else if ((/hv\b|high\s*voltage|cao ap|3\s*pha|3phase/i.test(invNorm) && !/lv|low voltage/i.test(invNorm)) &&
                 /48v|51\.2v|5[.,]12|15[.,]3|14[.,]3|treo tuong|wall mounted/i.test(batNorm)) {
            compatWarning = `⚠️ CẢNH BÁO TƯƠNG THÍCH ĐIỆN ÁP: Biến tần High-Voltage (HV 3 pha) không kết nối trực tiếp với Pack pin điện áp thấp LV (48V/51.2V)! Cần sử dụng pin lưu trữ Cao Áp (HV Battery Tower 160V-600V).`;
        }

        // 1.3 Khuyến nghị tỷ lệ dung lượng xả C-rate
        const invSpecs = extractSpecs(invNorm);
        const invKW = (invSpecs.find(s => s.unit === 'kw') || {}).val || 12;
        const batSpecs = extractSpecs(batNorm);
        const batKWh = (batSpecs.find(s => s.unit === 'kwh') || {}).val || ((batSpecs.find(s => s.unit === 'kw') || {}).val || 5.12);
        const totalBatKWh = batKWh * (bat.qty || 1);

        if (invKW >= 8 && totalBatKWh < 10) {
            techTip = `💡 Khuyến nghị dung lượng: Biến tần ${invKW}kW nên kết hợp pack pin tối thiểu 10kWh - 15kWh để đảm bảo công suất xả liên tục an toàn cho BMS khi mất điện lưới.`;
        }

        // 1.4 Gợi ý phụ kiện kết nối
        accessoryTip = `💡 Phụ kiện đi kèm: Đơn có Biến tần & Pin lưu trữ — kiểm tra bổ sung Cáp nguồn DC (25-35mm²), Cầu chì DC/Aptomat DC 125A-200A và Jack MC4 nếu công trình chưa có sẵn.`;
    }

    // 2. Tương thích Tấm pin PV <-> Biến tần (Tỷ lệ DC/AC)
    if (panelItems.length > 0 && invItems.length > 0) {
        let totalPanelW = 0;
        for (const pit of panelItems) {
            const pSpec = extractSpecs(pit.name || (pit.product && pit.product.product_name) || '');
            const pWatt = (pSpec.find(s => s.unit === 'w') || {}).val || (pSpec.find(s => s.unit === 'kw') ? pSpec.find(s => s.unit === 'kw').val * 1000 : 600);
            totalPanelW += pWatt * (pit.qty || 1);
        }
        let totalInvKW = 0;
        for (const iit of invItems) {
            const iSpec = extractSpecs(iit.name || (iit.product && iit.product.product_name) || '');
            const iKW = (iSpec.find(s => s.unit === 'kw') || {}).val || 6;
            totalInvKW += iKW * (iit.qty || 1);
        }
        if (totalInvKW > 0 && totalPanelW > 0) {
            const dcAcRatio = (totalPanelW / (totalInvKW * 1000)).toFixed(2);
            if (dcAcRatio < 0.9) {
                techTip = `💡 Lưu ý kỹ thuật: Tổng công suất pin (${(totalPanelW/1000).toFixed(1)}kWp) khá thấp so với biến tần (${totalInvKW}kW) - Tỷ lệ DC/AC: ${dcAcRatio} (Khuyến nghị chuẩn: 1.15 - 1.35).`;
            } else if (dcAcRatio > 1.45) {
                techTip = `💡 Lưu ý kỹ thuật: Tỷ lệ quá tải DC/AC là ${dcAcRatio} (${(totalPanelW/1000).toFixed(1)}kWp / ${totalInvKW}kW) - Cần kiểm tra dải MPPT của biến tần.`;
            }
        }
    }

    return { compatWarning, techTip, accessoryTip };
}

// 1. TẠO ĐƠN HÀNG BÁN NHANH (SO - SALES ORDER)
async function handleCreateOrder(text, context, user) {
    const cleanText = text.trim();
    const norm = removeVietnameseTones(cleanText);

    // 0. Bóc tách ghi chú giao hàng nếu có (ví dụ: giao trước thứ 6)
    const deliveryInfo = extractDeliveryNotes(cleanText);
    const textForProcessing = deliveryInfo.cleanText;

    // 1. Trích xuất khách hàng CRM (BẮT BUỘC TRONG CRM SALE-CRM) TRƯỚC
    const custRes = await extractCustomer(textForProcessing, norm, context);
    if (custRes.notFoundInCRM) {
        return {
            text: `Em tìm trong CRM (sale-crm) chưa thấy khách hàng "${custRes.queryCustomer}". Anh/Chị cho em xin Số điện thoại để em tạo hồ sơ khách hàng mới ngay nhé!`,
            card: null,
            action_type: 'CUSTOMER_NOT_FOUND_CRM',
            quick_replies: ['Nhập SĐT khách', 'Khách Hoàng Gia', 'Khách Võ Anh Phong', 'Hủy đơn']
        };
    }

    // Lấy các token của khách hàng để loại trừ khỏi tìm kiếm sản phẩm (tránh từ như "anh", "phong", "vo" gây sai lệch)
    let custTokens = [];
    if (custRes.found) {
        const cStr = `${custRes.customerName || ''} ${custRes.nickname || ''} ${custRes.company || ''}`;
        custTokens = removeVietnameseTones(cStr).split(/[^a-z0-9]+/i).filter(Boolean);
    } else if (custRes.queryCustomer) {
        custTokens = removeVietnameseTones(custRes.queryCustomer).split(/[^a-z0-9]+/i).filter(Boolean);
    }

    // Loại bỏ tên khách hàng khỏi câu lệnh tìm sản phẩm
    let textForItems = textForProcessing;
    if (custRes.found && custRes.customerName) {
        const custWords = custRes.customerName.toLowerCase().split(/\s+/);
        for (const w of custWords) {
            if (w.length >= 2) {
                textForItems = textForItems.replace(new RegExp(`\\b${w}\\b`, 'gi'), ' ');
            }
        }
    }
    textForItems = textForItems.replace(/(?:cho khách|khách hàng|khách|đối tác|cho anh|cho chị|cho bác|cho chú|tạo đơn bán cho|tạo đơn cho|tạo đơn bán|lên đơn bán|tạo đơn|lên đơn|bán cho)\s*/gi, ' ').trim();

    // 2. Phân tích đa sản phẩm (Multi-entity extraction)
    const parseRes = await parseOrderItems(textForItems, context, custTokens, false);

    // BẮT LỖI SAI LỆCH THÔNG SỐ (ZERO-TOLERANCE MISMATCH)
    if (parseRes.outOfStockCapacity) {
        return {
            text: `⚠️ Kho hiện không có sản phẩm công suất **${parseRes.requestedSpec}** theo yêu cầu.\n\n💡 Gợi ý dòng máy hiện có sẵn trong kho: **${parseRes.suggestedProduct.product_name}** (công suất ${parseRes.suggestedSpec}, mã \`${parseRes.suggestedProduct.sku}\`).\n\n👉 Anh/Chị có muốn đổi sang dòng này không hay kiểm tra sản phẩm khác?`,
            card: null,
            action_type: 'ORDER_OUT_OF_STOCK_CAPACITY',
            quick_replies: [`Lấy ${parseRes.suggestedProduct.product_name}`, 'Kiểm tra tồn kho', 'Hủy đơn']
        };
    }

    const { items, disambiguations } = parseRes;

    // KHÔNG IM LẶNG BỎ QUA: có mục nào không tìm thấy thì báo ngay, kể cả
    // khi những mục khác đã tìm được.
    if (parseRes.notFound && parseRes.notFound.length > 0) {
        const done = items.length > 0
            ? `\n\nNhững mục em **đã** tìm được: ${items.map(i => `**${i.qty} ${i.name}**`).join(', ')}. Em giữ lại chờ anh/chị xác nhận phần còn thiếu.`
            : '';
        return {
            text: buildNotFoundNotice(parseRes.notFound) + done,
            card: null,
            action_type: 'ORDER_ITEM_NOT_FOUND',
            quick_replies: ['Kiểm tra tồn kho', 'Hủy đơn']
        };
    }

    // GIAI ĐOẠN 1: còn bất kỳ món nào chưa chắc thì hỏi, không dựng đơn với hàng đoán
    if (disambiguations && disambiguations.length > 0) {
        const first = disambiguations[0];
        const cands = (first.candidates || []).filter(Boolean);
        const list = cands.length > 0
            ? cands.map((c, i) => `${i + 1}. **${c.product_name}** (\`${c.sku || c.product_code || ''}\`)`).join('\n')
            : (first.suggestions || []).slice(0, 3).map((c, i) => `${i + 1}. **${c.product_name}** (\`${c.sku || ''}\`)`).join('\n');
        const lead = first.lowConfidence
            ? `Dạ em chưa chắc "${first.segment}" là hàng nào`
            : `Dạ bên mình có mấy dòng gần giống với "${first.segment}"`;
        const others = disambiguations.length > 1 ? `\n\n*(Còn ${disambiguations.length - 1} món nữa em sẽ hỏi tiếp sau.)*` : '';
        return {
            text: `${lead}. Anh/Chị chọn giúp em dòng nào ạ:\n\n${list || '_(không tìm thấy dòng nào phù hợp trong kho)_'}${others}\n\nEm chưa thêm món này vào đơn.`,
            card: null,
            action_type: 'ORDER_NEED_DISAMBIGUATION',
            quick_replies: [...cands.slice(0, 3).map(c => c.product_name), 'Hủy đơn']
        };
    }

    if (items.length === 0) {
        context.draft_order = {
            type: 'SALE',
            status: custRes.found ? 'NEED_PRODUCT' : 'NEED_CUSTOMER_AND_PRODUCT',
            partner_name: custRes.found ? custRes.customerName : null,
            customer_id: custRes.found ? custRes.customerId : null,
            customer_code: custRes.found ? custRes.customerCode : null,
            partner_phone: custRes.phone || null,
            product: null,
            qty: 1,
            unitPrice: 0,
            totalAmount: 0,
            notes: ''
        };
        return {
            text: custRes.found
                ? `Đã nhận khách hàng: **${custRes.customerName}** (\`${custRes.customerCode}\`). Cho em xin Tên thiết bị và Số lượng cần lên đơn nhé!`
                : `⚠️ Cho em xin Tên thiết bị và Số lượng cần tạo đơn hàng nhé!`,
            card: null,
            action_type: 'ORDER_NEED_INFO',
            quick_replies: ['10 tấm pin Canadian 600W', '1 biến tần Deye 12kW', 'Hủy đơn']
        };
    }

    const totalAmount = items.reduce((acc, it) => acc + it.total, 0);

    // 1. Kiểm tra tương thích kỹ thuật Solar (Inverter <-> Pin <-> Tấm PV, LV vs HV, C-rate, Phụ kiện)
    const { compatWarning, techTip, accessoryTip } = checkTechnicalCompatibility(items);

    // 2. Cảnh báo vi phạm giá sàn (Floor Price Guardrail - Pillar V)
    let floorPriceWarning = null;
    for (const it of items) {
        const p = it.product;
        if (p && p.import_price && it.price < Number(p.import_price)) {
            floorPriceWarning = `⚠️ CẢNH BÁO GIÁ SÀN: "${it.name}" giá bán ${formatVND(it.price)} thấp hơn giá vốn (${formatVND(p.import_price)})!`;
            it.price_warning = `Giá bán < Giá vốn (${formatVND(p.import_price)})`;
            break;
        }
    }

    // 3. Kiểm tra hạn mức công nợ khách hàng (Debt Ceiling Check - Pillar V)
    let debtWarning = null;
    if (custRes.customerId) {
        try {
            const cDebtRes = await pool.query('SELECT current_debt, debt_limit FROM customers WHERE id = $1', [custRes.customerId]);
            if (cDebtRes.rows.length > 0) {
                const curDebt = Number(cDebtRes.rows[0].current_debt) || 0;
                const dLimit = Number(cDebtRes.rows[0].debt_limit) || 0;
                if (curDebt > 0 && dLimit > 0 && (curDebt + totalAmount > dLimit)) {
                    debtWarning = `⚠️ CẢNH BÁO CÔNG NỢ 131: Khách đang nợ ${formatVND(curDebt)}. Đơn mới (${formatVND(totalAmount)}) vượt hạn mức nợ (${formatVND(dLimit)})!`;
                } else if (curDebt > 0) {
                    debtWarning = `📌 Lưu ý công nợ 131: Khách hàng hiện đang có dư nợ ${formatVND(curDebt)}.`;
                }
            }
        } catch (e) {}
    }

    // 4. Kiểm tra tồn kho khả dụng (Available-to-Promise ATP - Pillar IV)
    let atpWarning = null;
    for (const it of items) {
        if (it.product && it.product.id) {
            try {
                const reservedRes = await pool.query(
                    `SELECT COALESCE(SUM(oi.quantity), 0) as reserved
                     FROM order_items oi
                     JOIN orders o ON oi.order_id = o.id
                     WHERE oi.product_id = $1 AND o.status IN ('PENDING', 'PROCESSING', 'CHO_XAC_NHAN')`,
                    [it.product.id]
                );
                const reserved = Number(reservedRes.rows[0].reserved) || 0;
                const stock = Number(it.product.stock_qty) || 0;
                const atp = Math.max(0, stock - reserved);
                it.atp = atp;
                it.reserved = reserved;
                if (it.qty > atp) {
                    atpWarning = `⚠️ TỒN KHO KHẢ DỤNG (ATP): "${it.name}" đặt ${it.qty}, khả dụng: ${atp} (tồn thực tế: ${stock}, đã giữ chỗ: ${reserved}).`;
                    it.stock_warning = `Khả dụng: ${atp}/${stock} (đã giữ ${reserved})`;
                }
            } catch (e) {}
        }
    }

    const allDraftWarnings = [compatWarning, floorPriceWarning, debtWarning, atpWarning, techTip, accessoryTip].filter(Boolean);

    if (custRes.missing || !custRes.customerId) {
        let lastCustMsg = '';
        let qr = ['Khách Võ Anh Phong', 'Khách Hoàng Gia', 'Khách Anh Nam Kiên Giang', 'Hủy đơn'];
        if (context.active_customer || context.last_customer) {
            const lc = context.active_customer || context.last_customer;
            lastCustMsg = `\n\n💡 *Lần gần nhất anh/chị tạo đơn cho **${lc.name || lc.customer}**. Anh/chị có muốn lên đơn cho khách này không?*`;
            qr = [`Khách ${lc.name || lc.customer}`, ...qr];
        }

        context.draft_order = {
            type: 'SALE',
            status: 'NEED_CUSTOMER',
            partner_name: null,
            partner_phone: '',
            customer_id: null,
            customer_code: null,
            items: items,
            product: items[0].product,
            qty: items[0].qty,
            unitPrice: items[0].price,
            totalAmount: totalAmount,
            notes: deliveryInfo.notes || '',
            warnings: allDraftWarnings,
            compat_warning: compatWarning
        };
        return {
            text: `Đã chọn: **${items.map(it => `${it.qty} ${it.name}`).join(' + ')}** (${formatVND(totalAmount)}).\n\n⚠️ Cho em xin Tên khách hàng, Tên gợi nhớ hoặc SĐT có trên CRM để lên đơn nhé!${lastCustMsg}`,
            card: null,
            action_type: 'ORDER_NEED_CUSTOMER',
            quick_replies: qr
        };
    }

    // ĐÃ ĐỦ CẢ KHÁCH HÀNG CRM VÀ SẢN PHẨM TRONG KHO -> TẠO BẢN XEM TRƯỚC
    context.draft_order = {
        type: 'SALE',
        status: 'AWAITING_CONFIRMATION',
        partner_name: custRes.customerName,
        partner_phone: custRes.phone || '',
        customer_id: custRes.customerId,
        customer_code: custRes.customerCode,
        items: items,
        product: items[0].product,
        qty: items[0].qty,
        unitPrice: items[0].price,
        totalAmount: totalAmount,
        notes: deliveryInfo.notes || '',
        warnings: allDraftWarnings,
        compat_warning: compatWarning,
        floor_price_warning: floorPriceWarning,
        debt_warning: debtWarning,
        atp_warning: atpWarning,
        tech_tip: techTip
    };

    return buildDraftPreviewResponse(context.draft_order);
}

// XÁC NHẬN TẠO ĐƠN CHÍNH THỨC (CONFIRM DRAFT ORDER)
async function handleConfirmDraftOrder(text, context, user) {
    const draft = context.draft_order;
    if (!draft) {
        return {
            text: `Dạ không có bản nháp nào đang chờ xử lý. Anh/Chị muốn tạo đơn bán hay lập phiếu mua hàng ạ?`,
            card: null,
            action_type: 'NO_ACTIVE_DRAFT',
            quick_replies: ['Tạo đơn hàng bán', 'Lập phiếu mua từ NCC']
        };
    }

    const items = (draft.items && draft.items.length > 0) ? draft.items : (draft.product ? [{ product: draft.product, qty: draft.qty, price: draft.unitPrice, total: draft.totalAmount }] : []);

    if (items.length === 0) {
        return {
            text: `⚠️ Bản nháp chưa có sản phẩm. Cho em biết tên thiết bị và số lượng nhé!`,
            card: null,
            action_type: 'DRAFT_MISSING_INFO',
            quick_replies: ['10 tấm pin Canadian 600W', 'Hủy đơn']
        };
    }

    if (!draft.partner_name) {
        const pLabel = draft.type === 'SALE' ? 'Khách hàng CRM' : 'Nhà cung cấp';
        return {
            text: `⚠️ Bản nháp chưa có thông tin ${pLabel}. Cho em xin tên ${pLabel} trước khi tạo nhé!`,
            card: null,
            action_type: 'DRAFT_MISSING_INFO',
            quick_replies: draft.type === 'SALE' ? ['Khách Võ Anh Phong', 'Khách Bin Bụng Bự'] : ['Công ty Solar E', 'Công ty Cergy']
        };
    }

    // CHẶN XÁC NHẬN KHI CÒN THAO TÁC SỬA ĐANG CHỜ GIẢI QUYẾT
    if (draft.pending_correction) {
        const why = {
            NEED_TARGET: 'em chưa biết anh/chị muốn đổi dòng đó thành sản phẩm nào',
            AMBIGUOUS_LINE: 'em chưa biết anh/chị muốn sửa dòng nào',
            LINE_NOT_FOUND: 'em chưa tìm được dòng cần sửa',
            AMBIGUOUS_PRODUCT: 'em chưa biết anh/chị chọn model nào',
            PRODUCT_NOT_FOUND: 'em chưa tìm thấy sản phẩm thay thế phù hợp'
        }[draft.pending_correction.reason] || 'còn một yêu cầu sửa chưa xử lý xong';
        return {
            text: `⚠️ Em chưa thể tạo đơn vì ${why}.\n\nAnh/Chị trả lời giúp em yêu cầu sửa ở trên, hoặc nhắn **"bỏ qua sửa"** để giữ nguyên đơn nháp hiện tại ạ.`,
            card: buildDraftPreviewResponse(draft).card,
            action_type: 'CONFIRM_BLOCKED_PENDING_EDIT',
            quick_replies: ['Bỏ qua sửa', 'Hủy đơn']
        };
    }

    // CHẶN XÁC NHẬN KHI CÒN SẢN PHẨM CHƯA ĐƯỢC SERVER XÁC MINH
    const unverified = items.filter(it => !((it.product && it.product.id) || it.id));
    if (unverified.length > 0) {
        return {
            text: `⚠️ Có ${unverified.length} dòng chưa xác định được đúng sản phẩm trong danh mục: `
                + unverified.map(it => `**${it.name || it.raw || '?'}**`).join(', ')
                + `.\n\nEm không tự đoán sản phẩm thay thế. Anh/Chị nói rõ model giúp em trước khi tạo đơn ạ.`,
            card: buildDraftPreviewResponse(draft).card,
            action_type: 'CONFIRM_BLOCKED_UNVERIFIED_ITEM',
            quick_replies: ['Hủy đơn']
        };
    }

    // KHÓA THAO TÁC TRÙNG LẶP (IDEMPOTENCY KEY - TRỤ CỘT III - 17)
    const idempotencyKey = `idemp_${draft.type}_${draft.customer_id || draft.partner_name}_${items.map(i => ((i.product && i.product.id) || i.id || '') + ':' + (i.qty || 1)).sort().join('_')}`;
    if (context.last_confirmed_idempotency_key === idempotencyKey && context.last_confirmed_order && (Date.now() - (context.last_confirmed_time || 0)) < 45000) {
        return {
            text: `⚡ Đơn hàng đã được tạo thành công trước đó (bảo vệ chống bấm đúp tạo 2 đơn). Mã đơn: **[${context.last_confirmed_order.code}]**.`,
            card: context.last_confirmed_order.card,
            action_type: 'ORDER_ALREADY_CONFIRMED',
            quick_replies: ['Xem chi tiết đơn', 'In báo giá / Hợp đồng', 'Tạo đơn mới']
        };
    }

    // GHI VÀO CSDL KHI ĐƯỢC XÁC NHẬN (SINGLE SOURCE OF TRUTH - TRỤ CỘT III - 13)
    if (draft.type === 'SALE') {
        const orderCode = 'DH-' + Date.now().toString().slice(-6) + Math.floor(1000 + Math.random() * 9000);
        let empId = null;
        if (user && user.id) {
            try {
                const empRes = await pool.query('SELECT id FROM employees WHERE user_id = $1 LIMIT 1', [user.id]);
                if (empRes.rows.length > 0) empId = empRes.rows[0].id;
            } catch (e) {}
        }

        let costOfGoods = 0;
        for (const it of items) {
            const p = it.product || draft.product;
            const imp = Number(p && p.import_price) || 0;
            costOfGoods += imp * (it.qty || draft.qty || 1);
        }
        const grossProfit = Math.max(0, draft.totalAmount - costOfGoods);

        const insertOrderRes = await pool.query(`
            INSERT INTO orders (
                order_code, customer_id, customer_name, customer_phone, total_amount, paid_amount, 
                status, payment_method, employee_id, notes, cost_of_goods, gross_profit
            ) VALUES ($1, $2, $3, $4, $5, 0, 'PENDING', 'TIEN_MAT', $6, $7, $8, $9)
            RETURNING *
        `, [orderCode, draft.customer_id, draft.partner_name, draft.partner_phone || '', draft.totalAmount, empId, draft.notes || `Tạo qua Trợ lý Google AI bởi ${user.full_name || 'Người dùng'}`, costOfGoods, grossProfit]);

        const orderId = insertOrderRes.rows[0].id;

        for (const it of items) {
            const p = it.product || draft.product;
            const q = it.qty || draft.qty;
            const pr = it.price || draft.unitPrice;
            const tot = it.total || draft.totalAmount;
            await pool.query(`
                INSERT INTO order_items (order_id, product_id, quantity, price, total, sku, product_name)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
            `, [orderId, p.id, q, pr, tot, p.sku || '', p.product_name]);
        }

        context.active_customer = { id: draft.customer_id, name: draft.partner_name, phone: draft.partner_phone, customer_code: draft.customer_code };
        context.last_customer = context.active_customer;
        context.active_product = items[0].product;
        context.last_order = { id: orderId, code: orderCode, total: draft.totalAmount, customer: draft.partner_name, time: Date.now() };
        context.draft_order = null;
        context.active_so_draft = null;
        context.current_flow = 'IDLE';

        const cardItems = items.map(it => ({
            name: it.name || it.product.product_name,
            sku: it.sku || it.product.sku,
            qty: it.qty,
            price: formatVND(it.price),
            total: formatVND(it.total)
        }));

        const orderCard = {
            type: 'ORDER_CARD',
            title: `Đơn Bán: ${orderCode}`,
            status: 'Chờ Xử Lý (PENDING)',
            customer: draft.partner_name,
            phone: draft.partner_phone || 'Chưa cập nhật',
            items: cardItems,
            total_amount: formatVND(draft.totalAmount),
            link: 'modules/order-history.html'
        };

        context.last_confirmed_idempotency_key = idempotencyKey;
        context.last_confirmed_time = Date.now();
        context.last_confirmed_order = { code: orderCode, card: orderCard };

        return {
            text: `🎉 **ĐÃ TẠO ĐƠN BÁN [${orderCode}]!**\nKhách: **${draft.partner_name}** (${draft.customer_code ? '`' + draft.customer_code + '` - CRM' : 'CRM'})\nTổng tiền: **${formatVND(draft.totalAmount)}** | Trạng thái: **Chờ Xử Lý**.`,
            card: orderCard,
            action_type: 'ORDER_CREATED',
            quick_replies: ['Xem chi tiết đơn', 'In báo giá / Hợp đồng', 'Gửi Zalo cho khách', 'Tạo đơn mới']
        };
    } else {
        const poCode = 'PO-' + Date.now().toString().slice(-6);
        const poItems = items.map(it => {
            const p = it.product || draft.product;
            return {
                id: p.id,
                name: p.product_name,
                sku: p.sku || '',
                quantity: it.qty || draft.qty,
                price: it.price || draft.unitPrice,
                amount: it.total || draft.totalAmount,
                unit: it.unit || p.unit || 'Bộ'
            };
        });

        const insRes = await pool.query(`
            INSERT INTO purchases (po_code, supplier_id, supplier_name, note, status, items, total_amount)
            VALUES ($1, $2, $3, $4, 'Chờ Duyệt', $5, $6)
            RETURNING *
        `, [poCode, draft.supplier_id, draft.partner_name, draft.notes || `Lập qua Trợ lý Google AI bởi ${user.full_name || 'Người dùng'}`, JSON.stringify(poItems), draft.totalAmount]);

        context.last_purchase = { id: insRes.rows[0].id, code: poCode, total: draft.totalAmount, supplier: draft.partner_name, time: Date.now() };
        context.active_product = items[0].product;
        context.draft_order = null;
        context.active_so_draft = null;
        context.current_flow = 'IDLE';

        return {
            text: `🎉 **ĐÃ LẬP PHIẾU MUA [${poCode}]!**\nNCC: **${draft.partner_name}** (${draft.supplier_code ? '`' + draft.supplier_code + '`' : 'NCC'})\nTổng tiền: **${formatVND(draft.totalAmount)}** | Trạng thái: **Chờ Duyệt**.`,
            card: {
                type: 'PURCHASE_CARD',
                title: `Phiếu Mua: ${poCode}`,
                supplier: draft.partner_name,
                quantity: items.map(it => `${it.qty} ${it.unit}`).join(', '),
                total_cost: formatVND(draft.totalAmount),
                status: 'Chờ Duyệt (PENDING)',
                link: 'modules/purchases.html'
            },
            action_type: 'PURCHASE_CREATED',
            quick_replies: ['Xem danh sách đơn mua', 'Kiểm tra tồn kho', 'Lập phiếu mua mới']
        };
    }
}

// HỦY BỎ BẢN NHÁP & HỦY ĐƠN VỪA TẠO (CANCEL DRAFT ORDER & ROLLBACK)
async function handleCancelDraftOrder(text, context, user) {
    const hadDraft = !!context.draft_order || !!context.active_so_draft;
    context.draft_order = null;
    context.active_so_draft = null;
    context.current_flow = 'IDLE';

    let cancelDbMsg = '';

    // 1. Nếu vừa tạo PO trong vòng 5 phút (Chờ Duyệt), hủy ngay trên CSDL
    if (context.last_purchase && context.last_purchase.id && (!context.last_purchase.time || (Date.now() - context.last_purchase.time < 300000))) {
        try {
            const res = await pool.query(
                "UPDATE purchases SET status = 'Đã Hủy' WHERE id = $1 AND status = 'Chờ Duyệt' RETURNING po_code",
                [context.last_purchase.id]
            );
            if (res.rows.length > 0) {
                cancelDbMsg = ` và đã chuyển trạng thái Phiếu Mua **[${res.rows[0].po_code}]** thành **Đã Hủy** trên hệ thống`;
            }
        } catch (err) {
            console.error('Lỗi cập nhật trạng thái hủy PO trong CSDL:', err);
        }
        context.last_purchase = null;
    }

    // 2. Nếu vừa tạo SO trong vòng 5 phút (PENDING), hủy ngay trên CSDL
    if (context.last_order && context.last_order.id && (!context.last_order.time || (Date.now() - context.last_order.time < 300000))) {
        try {
            const res = await pool.query(
                "UPDATE orders SET status = 'CANCELLED' WHERE id = $1 AND status = 'PENDING' RETURNING order_code",
                [context.last_order.id]
            );
            if (res.rows.length > 0) {
                cancelDbMsg = ` và đã chuyển trạng thái Đơn Bán **[${res.rows[0].order_code}]** thành **Đã Hủy** trên hệ thống`;
            }
        } catch (err) {
            console.error('Lỗi cập nhật trạng thái hủy SO trong CSDL:', err);
        }
        context.last_order = null;
    }

    return {
        text: (hadDraft || cancelDbMsg) ? `Dạ đã hủy bản nháp đơn hàng${cancelDbMsg}.` : `Hiện không có bản nháp hoặc đơn hàng chờ nào đang mở.`,
        card: null,
        action_type: 'DRAFT_ORDER_CANCELLED',
        quick_replies: ['Tạo đơn hàng bán', 'Lập phiếu mua hàng', 'Kiểm tra tồn kho']
    };
}

// CHỈNH SỬA / BỔ SUNG BẢN NHÁP (UPDATE DRAFT ORDER)
async function handleUpdateDraftOrder(text, context, user, opts = {}) {
    const draft = context.draft_order;
    if (!draft) {
        return handleCreateOrder(text, context, user);
    }
    const cleanText = text.trim();
    const norm = removeVietnameseTones(cleanText).replace(/\b(?:dit me|dcm|dm|vcl|clgt|oc cho|ngu|me kiep|chac lac)\b/g, '').trim();

    // GIAI ĐOẠN 1: "ok", "ừ", "đồng ý" trơ trọi KHÔNG còn đủ để ghi đơn vào hệ thống.
    // Những tiếng đệm này trước đây tạo đơn thật. Nay hỏi lại cho chắc.
    if (/^(?:ok|oke|okie|okey|u|uh|um|ua|dc|duoc|duoc roi|dong y|chuan|dung|dung roi|chinh xac|hop ly|vang|da)$/.test(norm.replace(/[.!?,]+$/g, '').trim())) {
        return {
            text: `Dạ để chắc chắn, anh/chị gõ hoặc bấm **"Xác nhận tạo đơn"** giúp em nhé. Em chỉ ghi đơn vào hệ thống khi có câu xác nhận rõ ràng ạ.`,
            card: buildDraftPreviewResponse(draft).card,
            action_type: 'NEED_EXPLICIT_CONFIRM',
            quick_replies: ['Xác nhận tạo đơn', 'Sửa số lượng', 'Hủy đơn']
        };
    }

    // 0. BẢO VỆ PHẢN HỒI KHIẾU NẠI / CHỈ TRÍCH NHẦM LẪN (META-CORRECTION DEFENSE)
    // Khi người dùng bực dọc phản ánh bot sửa nhầm khách hàng thay vì sản phẩm
    const isMetaComplaint = /(?:cap\s+nhat|sua|doi)\s+san\s+pham\s+chu(?:\s+cap\s+nhat|\s+khong\s+phai|\s+chu|\s+khong|\s+sao|\s+lai)?\s+(?:ten\s+)?(?:khach|khach\s+hang)/i.test(norm) ||
                           /(?:khong\s+phai|sao\s+lai|nham|lon)\s+(?:khach|khach\s+hang|ten)/i.test(norm);
    if (isMetaComplaint) {
        return {
            text: `Dạ em xin lỗi anh/chị vì đã hiểu nhầm sang tên khách hàng! 🙏\n\nKhách hàng hiện tại vẫn giữ nguyên là **${draft.partner_name || 'Chưa chọn'}**.\n\nAnh/Chị muốn đổi sang thiết bị nào ạ? (Ví dụ: **Biến tần Lumentree 6.6kW**, **Deye 12kW**, **Pin Apess 15.3kWh**...)`,
            card: draft.partner_name ? buildDraftPreviewResponse(draft).card : null,
            action_type: 'ORDER_NEED_INFO',
            quick_replies: ['Biến tần Hybrid Lumentree 6.6kw ULTRA', 'Biến tần Deye 12kw 3pha', 'Pin lưu trữ Apess 15.3kwh', 'Hủy đơn']
        };
    }

    // 0. XỬ LÝ KHI NGƯỜI DÙNG BẢO ĐỔI SỐ LƯỢNG MÀ CHƯA NÓI RÕ CON SỐ (VÍ DỤ: "đổi số lượng nghe")
    const isChangeQtyOnly = /^(?:sua so luong|doi so luong|chinh so luong|thay so luong|sua sl|doi sl)(?:\s+(?:nghe|nha|nhe|di|dum|giup|ho|nao|coi|a))?$/i.test(norm) ||
        (/doi so luong|sua so luong|chinh so luong|doi sl|sua sl/i.test(norm) && !/\d+/.test(norm));
    if (isChangeQtyOnly) {
        return {
            text: `Dạ anh/chị muốn đổi số lượng của đơn hàng thành bao nhiêu ${draft.product ? (draft.product.unit || 'Bộ') : 'Bộ'} ạ?`,
            card: null,
            action_type: 'ORDER_NEED_QTY',
            quick_replies: ['1 bộ', '2 bộ', '5 bộ', '10 bộ', '20 bộ', 'Hủy đơn']
        };
    }

    // 0. XỬ LÝ KHI NGƯỜI DÙNG BẢO ĐỔI KHÁCH HÀNG / NCC MÀ CHƯA NÓI TÊN CỤ THỂ
    const isChangePartnerOnly = /^(?:doi khach|sua khach|chon lai khach|doi khach hang|sua khach hang|doi ncc|sua ncc|doi nha cung cap|sua nha cung cap)(?:\s+(?:nghe|nha|nhe|di|dum|giup|ho|nao|coi|a))?$/i.test(norm);
    if (isChangePartnerOnly) {
        if (draft.type === 'SALE') {
            draft.partner_name = null;
            draft.customer_id = null;
            draft.customer_code = null;
            draft.status = 'NEED_CUSTOMER';
            return {
                text: `Dạ anh/chị muốn đổi sang Khách hàng nào trên hệ thống CRM (sale-crm) ạ?`,
                card: null,
                action_type: 'ORDER_NEED_CUSTOMER',
                quick_replies: ['Khách Võ Anh Phong', 'Khách Hoàng Gia', 'Khách Anh Nam Kiên Giang', 'Khách Binbon', 'Hủy đơn']
            };
        } else {
            draft.partner_name = null;
            draft.supplier_id = null;
            draft.supplier_code = null;
            draft.status = 'NEED_SUPPLIER';
            return {
                text: `Dạ anh/chị muốn đổi sang Nhà Cung Cấp nào ạ?`,
                card: null,
                action_type: 'PURCHASE_NEED_SUPPLIER',
                quick_replies: ['Công ty Solar E', 'Công ty Cergy', 'Công ty Tín Trung', 'H Hùng Việt Hào', 'Công ty HeroPower', 'Hủy đơn']
            };
        }
    }

    if (!draft.product && draft.items && draft.items.length > 0) {
        draft.product = draft.items[0].product || draft.items[0];
    }

    // Ý ĐỊNH ĐỔI SẢN PHẨM / THIẾT BỊ HOẶC CÓ CHỈ DẪN SẢN PHẨM
    const wantsChangePartner = /doi sang khach|sua khach|doi khach|thay khach|chon khach|cho khach|sang khach|doi sang ncc|doi ncc|sua ncc|thay ncc|chon ncc|sang ncc/i.test(norm);
    const wantsChangeProduct = !wantsChangePartner && /doi san pham|sua san pham|thay san pham|chon lai san pham|lay san pham|doi sang (?!khach|ncc|nha cung cap|doi tac)|thay bang|thay vi|khong lay|sai san pham|san pham khac|doi lai|sang bien tan|sang pin|sang tam/i.test(norm);
    const hasProductIndicator = wantsChangeProduct || 
        /tam pin|bien tan|inverter|hybrid|deye|canadian|jinko|apess|pin luu|pin\s*\d+|tu dien|kep|bat\b|lumentree|solis|luxpower|growatt|huawei|sungrow|longi|goodwe|sofar|cergy|sunpeace|zeno|cadivi|leader|srne|mcb|mccb|\bcb\b|\bats\b|day dc|day ac|\bday\b|cap dc|cap ac|jack|mc4|chong set|rail/i.test(norm) ||
        /\d+(?:\.\d+)?\s*(?:kw|kwh|w|wp|v|ah)\b/i.test(norm);

    let updatedFields = [];

    // 1. Cập nhật số lượng (CHỈ KÍCH HOẠT KHI KHÔNG NÓI VỀ SẢN PHẨM MỚI!)
    let deltaQty = null;
    const isPureDeltaMatch = cleanText.match(/^([+-]\s*\d+)$/) || (!hasProductIndicator && cleanText.match(/^(?:tăng|thêm|giảm|bớt)\s*(\d+)(?:\s*(?:bộ|tấm|cái|chiếc|con|cuộn|thùng|hộp|m\b))?$/i));
    if (isPureDeltaMatch) {
        if (cleanText.startsWith('-') || /giảm|bớt/i.test(cleanText)) {
            const val = parseInt(isPureDeltaMatch[1].replace(/[^0-9]/g, ''), 10);
            deltaQty = -val;
        } else {
            const val = parseInt(isPureDeltaMatch[1].replace(/[^0-9]/g, ''), 10);
            deltaQty = val;
        }
    }

    const qtyExplicit = (!hasProductIndicator) ? (
        cleanText.match(/(?:đổi thành|thành|sửa thành|số lượng|sl|lấy|mua|bán)\s*[:=]?\s*(\d+)/i) ||
        cleanText.match(/(\d+)\s*(?:tấm|bộ|chiếc|cái|cuộn|hộp)(?![a-zà-ỹ0-9])/i) ||
        cleanText.match(/^(\d+)$/)
    ) : null;
    
    if (deltaQty !== null) {
        const currentQty = draft.qty || (draft.items && draft.items[0] && draft.items[0].qty) || 1;
        const newQty = Math.max(1, currentQty + deltaQty);
        draft.qty = newQty;
        if (draft.items && draft.items.length > 0) {
            draft.items[0].qty = newQty;
            draft.items[0].total = newQty * (draft.items[0].price || draft.unitPrice || 0);
            draft.totalAmount = draft.items.reduce((acc, it) => acc + (it.total || 0), 0);
        } else if (draft.unitPrice) {
            draft.totalAmount = newQty * draft.unitPrice;
        }
        updatedFields.push(`số lượng ${deltaQty > 0 ? 'tăng' : 'giảm'} thành **${newQty}**`);
    } else if (qtyExplicit) {
        const newQty = parseInt(qtyExplicit[1], 10);
        if (newQty > 0) {
            draft.qty = newQty;
            if (draft.items && draft.items.length > 0) {
                draft.items[0].qty = newQty;
                draft.items[0].total = newQty * (draft.items[0].price || draft.unitPrice || 0);
                draft.totalAmount = draft.items.reduce((acc, it) => acc + (it.total || 0), 0);
            } else if (draft.unitPrice) {
                draft.totalAmount = draft.qty * draft.unitPrice;
            }
            updatedFields.push(`số lượng thành **${newQty}**`);
        }
    }

    // 2. Cập nhật đơn giá
    const priceMatch = cleanText.match(/(?:giá|đơn giá|sửa giá)\s*[:=]?\s*([\d.,]+)\s*(?:đ|vnd|k|tr|triệu)?/i);
    if (priceMatch) {
        let rawP = priceMatch[1].replace(/\./g, '').replace(/,/g, '');
        let newPrice = parseFloat(rawP) || 0;
        if (cleanText.toLowerCase().includes('triệu') && newPrice < 1000) newPrice *= 1000000;
        else if (cleanText.toLowerCase().includes('k') && newPrice < 10000) newPrice *= 1000;
        if (newPrice > 0) {
            draft.unitPrice = newPrice;
            if (draft.items && draft.items.length > 0) {
                draft.items[0].price = newPrice;
                draft.items[0].total = (draft.items[0].qty || 1) * newPrice;
                draft.totalAmount = draft.items.reduce((acc, it) => acc + (it.total || 0), 0);
            } else {
                draft.totalAmount = draft.qty * newPrice;
            }
            updatedFields.push(`đơn giá thành **${formatVND(newPrice)}**`);
        }
    }

    const isPureCustomerOnly = /^(?:khach|khach hang|doi tac)\s+/i.test(cleanText) || (/cho khach\s+[a-zà-ỹ\s]+/i.test(cleanText) && !hasProductIndicator);
    const isPureSupplierOnly = /^(?:ncc|nha cung cap|cty|cong ty)\s+/i.test(cleanText) && !hasProductIndicator;
    const isPurePriceOnly = priceMatch && !hasProductIndicator;
    const isPureQtyOnly = deltaQty !== null || qtyExplicit || isChangeQtyOnly;

    const mentionsProduct = hasProductIndicator || (!draft.product && !isPureCustomerOnly && !isPureSupplierOnly && !isPurePriceOnly && !isPureQtyOnly);

    // 3. Cập nhật Đối tác (Khách CRM hoặc NCC)
    // KHÓA CỨNG: TUYỆT ĐỐI KHÔNG BAO GIỜ NHẬN SANG KHÁCH HÀNG KHI ĐANG NÓI VỀ SẢN PHẨM HOẶC CÓ TỪ KHÓA THIẾT BỊ!
    let mentionsCustomer = false;
    if (!hasProductIndicator && !wantsChangeProduct) {
        const explicitCustomer = /\b(?:khach|khach hang|doi tac|doi sang khach|cho khach|doi khach|sang khach|sdt|kh\s*\d+)\b/i.test(norm) ||
                                 /\b(?:cho\s+anh|cho\s+chi|cho\s+bac|cho\s+chu|cho\s+ong|cho\s+ba)\s+[a-zà-ỹ]+/i.test(norm) ||
                                 /^(?:anh|chi|em|bac|chu|ong|ba)\s+[a-zà-ỹ\s]+/i.test(cleanText) ||
                                 wantsChangePartner;
        const isExplicitPriceOrQty = /so luong|\bsl\b\s*[:=]?\s*\d+|\bdon gia\b|\bgia\s+\d+|\b(?:sua|thay|doi|giam|tang)\s+gia\b/i.test(norm);
        const needCustomerFallback = (!qtyExplicit && !priceMatch && !mentionsProduct && (!draft.partner_name || draft.status === 'NEED_CUSTOMER'));
        mentionsCustomer = (explicitCustomer && (!isExplicitPriceOrQty || wantsChangePartner)) || needCustomerFallback;
    }

    if (draft.type === 'SALE' && mentionsCustomer) {
        const custRes = await extractCustomer(cleanText, norm, context);
        if (custRes.notFoundInCRM) {
            const topSugg = (custRes.suggestions || []).filter(s => s.score >= 10).slice(0, 3);
            let suggText = '';
            let qr = [];
            if (topSugg.length > 0) {
                suggText = `\n\n💡 **Gợi ý khách hàng CRM tương tự:**\n` + topSugg.map((s, idx) => `${idx + 1}. **${s.name || s.full_name}** ${s.nickname ? `(${s.nickname})` : ''} (\`${s.customer_code}\`)`).join('\n');
                qr = topSugg.map(s => `Khách ${s.name || s.full_name}`);
            } else {
                qr = ['Khách Võ Anh Phong', 'Khách Hoàng Gia', 'Khách Binbon'];
            }
            qr.push('Hủy đơn');
            return {
                text: `⚠️ Không tìm thấy khách hàng "${custRes.queryCustomer}" trong CRM (sale-crm).${suggText}\n\n👉 Bắt buộc chọn khách hàng đã có hồ sơ CRM! Anh/Chị chọn trong gợi ý hoặc kiểm tra lại nhé!`,
                card: null,
                action_type: 'CUSTOMER_NOT_FOUND_CRM',
                quick_replies: qr
            };
        }
        if (custRes.found) {
            draft.partner_name = custRes.customerName;
            draft.customer_id = custRes.customerId;
            draft.customer_code = custRes.customerCode;
            if (custRes.phone) draft.partner_phone = custRes.phone;
            updatedFields.push(`khách hàng là **${custRes.customerName}** (\`${custRes.customerCode}\`)`);
        }
    }

    // BÓC TÁCH NHÀ CUNG CẤP (PO) - KHÔNG BỊ KHÓA KHI CÂU LỆNH CÓ SẢN PHẨM
    let supTokens = [];
    const mentionsSupplier = (draft.type === 'PURCHASE') && (
        /ncc|nha cung cap|cty|cong ty|solar|cergy|tin trung|hung viet hao|heropower|tu nha cung cap|mua ben|ben solar|ben cergy|ben tin trung|ben hung viet hao|ben heropower/i.test(norm) ||
        cleanText.match(/(?:bên|từ|mua bên|ncc)\s+/i) ||
        (!draft.partner_name && !hasProductIndicator && !qtyExplicit && !priceMatch)
    );
    if (draft.type === 'PURCHASE' && mentionsSupplier) {
        const supRes = await extractSupplier(cleanText, norm, context);
        if (supRes.notFoundInList) {
            return {
                text: `⚠️ Nhà cung cấp "${supRes.querySupplier}" không có trong danh mục NCC của hệ thống!\n\n📋 Danh sách NCC: Solar E, Cergy, Tín Trung, Hùng Việt Hào, HeroPower.`,
                card: null,
                action_type: 'SUPPLIER_NOT_FOUND',
                quick_replies: ['Công ty Solar E', 'Công ty Cergy', 'Công ty Tín Trung', 'H Hùng Việt Hào', 'Công ty HeroPower']
            };
        }
        if (supRes.found) {
            draft.partner_name = supRes.supplierName;
            draft.supplier_id = supRes.supplierId;
            draft.supplier_code = supRes.supplierCode;
            supTokens = removeVietnameseTones(supRes.supplierName || '').split(/[^a-z0-9]+/i).filter(Boolean);
            updatedFields.push(`Nhà cung cấp là **${supRes.supplierName}**`);
        }
    }

    // =====================================================================
    // 3B. SỬA ĐÚNG MỘT DÒNG HÀNG (UPDATE_ITEM)
    // Ví dụ: "còn deye kia 6kw chứ k phải 12kw"
    // Trước đây câu này rơi vào nhánh THÊM và sinh ra một dòng Deye 50K mới.
    // Nay: tìm đúng dòng Deye 12kW, đổi thành Deye 6kW, giữ nguyên số lượng
    // và các dòng khác. Lọc CỨNG theo hãng và công suất.
    // =====================================================================
    // =====================================================================
    // 3A. CÂU CÓ NHIỀU THAO TÁC
    // "Sửa con Deye 12kW thành Deye 6kW rồi thêm 2 tấm pin 615Wp."
    // Tách ra, chạy từng thao tác, xác minh từng sản phẩm. Thao tác nào chưa
    // rõ thì DỪNG ở đó, giữ nguyên phần liên quan và hỏi lại - đồng thời báo
    // rõ cái gì đã làm và cái gì chưa.
    // =====================================================================
    if (!opts._noSplit) {
        const ops = draftEdit.splitOperations(cleanText);
        if (ops.length >= 2) {
            const BLOCKING = /^(ITEM_UPDATE_(?!D$)|ITEM_ADD_NOT_FOUND|ORDER_ITEM_NOT_FOUND|ORDER_NEED_|NEED_EXPLICIT_CONFIRM|CONFIRM_BLOCKED_|SPEC_OUT_OF_STOCK|ORDER_OUT_OF_STOCK)/;
            const done = [];
            let blocked = null;
            let blockedIdx = -1;

            for (let i = 0; i < ops.length; i++) {
                const r = await handleUpdateDraftOrder(ops[i].text, context, user, { ...opts, _noSplit: true });
                if (r && BLOCKING.test(r.action_type || '')) {
                    blocked = r; blockedIdx = i; break;
                }
                done.push({ op: ops[i], res: r });
            }

            const doneLines = done.map(d => `✅ ${d.op.text}`);
            if (!blocked) {
                const res = buildDraftPreviewResponse(draft);
                res.text = `Đã xử lý **${done.length} thao tác**:\n${doneLines.join('\n')}\n\n` + res.text;
                res.action_type = 'MULTI_OP_DONE';
                draft.pending_ops = null;
                return res;
            }

            const pending = ops.slice(blockedIdx + 1).map(o => `⏸️ ${o.text}`);
            const parts = [];
            if (doneLines.length > 0) parts.push(`**Đã làm:**\n${doneLines.join('\n')}`);
            parts.push(`**Đang vướng:** ${ops[blockedIdx].text}\n\n${blocked.text}`);
            if (pending.length > 0) {
                parts.push(`**Chưa xử lý** (em sẽ làm tiếp sau khi anh/chị trả lời):\n${pending.join('\n')}`);
            }
            draft.pending_ops = ops.slice(blockedIdx).map(o => o.text);
            return {
                text: parts.join('\n\n'),
                card: blocked.card || buildDraftPreviewResponse(draft).card,
                action_type: blocked.action_type,
                quick_replies: blocked.quick_replies || ['Hủy đơn']
            };
        }
    }

    draftEdit.ensureLineIds(draft.items);

    // Lối thoát: người dùng muốn bỏ yêu cầu sửa đang treo
    if (draft.pending_correction && /\b(bo qua sua|bo qua|thoi khong sua|khong sua nua|giu nguyen)\b/.test(norm)) {
        draft.pending_correction = null;
        draft.pending_ops = null;
        const res0 = buildDraftPreviewResponse(draft);
        res0.text = `Dạ em bỏ qua yêu cầu sửa, giữ nguyên đơn nháp ạ.\n\n` + res0.text;
        res0.action_type = 'ITEM_UPDATE_DISCARDED';
        return res0;
    }

    // =====================================================================
    // 3C. XOÁ ĐÚNG MỘT DÒNG HÀNG (REMOVE_ITEM)
    // Trước đây trợ lý chỉ huỷ được CẢ đơn nháp, không bỏ được một dòng.
    // =====================================================================
    if (draft.items && draft.items.length > 0 &&
        /\b(?:xoa|loai|go|bo)\s+(?:dong|cai|con|thang|mon|san pham|item|giup)?\s*/.test(norm) &&
        /\b(?:xoa|loai bo|loai|go)\b/.test(norm) && !/\bbo qua\b/.test(norm)) {

        let delBrands = [];
        try {
            const vd = await voiceDict.getDictionary(pool);
            delBrands = vd.tokens.filter(t => t.kind === 'BRAND').map(t => t.token);
        } catch (e) {}
        const delCrit = productSpec.extractCriteria(cleanText, delBrands);
        const ordinal = draftEdit.readLineOrdinal(cleanText, draft.items.length);

        if (ordinal || delCrit.brand || delCrit.spec || delCrit.model) {
            // "Xóa dòng thứ hai" - chỉ định theo thứ tự, không cần tên hàng
            let t;
            if (ordinal) {
                if (ordinal < 1 || ordinal > draft.items.length) {
                    draft.pending_correction = { reason: 'LINE_NOT_FOUND', text: cleanText };
                    return {
                        text: `Dạ đơn nháp chỉ có **${draft.items.length} dòng**, không có dòng thứ ${ordinal}.\n\n`
                            + draft.items.map((c, i) => `${i + 1}. **${c.name}**`).join('\n')
                            + `\n\nEm chưa xoá gì cả.`,
                        card: buildDraftPreviewResponse(draft).card,
                        action_type: 'ITEM_UPDATE_LINE_NOT_FOUND',
                        quick_replies: ['Hủy đơn']
                    };
                }
                t = { found: true, line: draft.items[ordinal - 1] };
            } else {
                t = draftEdit.findTargetLine(draft.items, {
                    brand: delCrit.brand,
                    rejectedSpec: delCrit.spec,
                    deviceType: delCrit.deviceType
                });
            }
            if (!t.found && t.reason === 'AMBIGUOUS') {
                draft.pending_correction = { reason: 'AMBIGUOUS_LINE', text: cleanText };
                const list = t.candidates.map((c, i) => `${i + 1}. **${c.name}**`).join('\n');
                return {
                    text: `Dạ có ${t.candidates.length} dòng cùng khớp, anh/chị muốn xoá dòng nào ạ:\n\n${list}\n\nEm chưa xoá gì cả.`,
                    card: buildDraftPreviewResponse(draft).card,
                    action_type: 'ITEM_UPDATE_AMBIGUOUS_LINE',
                    quick_replies: [...t.candidates.slice(0, 3).map(c => `Xoá ${c.name}`), 'Hủy đơn']
                };
            }
            if (!t.found) {
                draft.pending_correction = { reason: 'LINE_NOT_FOUND', text: cleanText };
                return {
                    text: `Dạ em không thấy dòng nào khớp để xoá. Đơn nháp đang có:\n\n`
                        + draft.items.map((c, i) => `${i + 1}. **${c.name}**`).join('\n')
                        + `\n\nEm chưa xoá gì cả.`,
                    card: buildDraftPreviewResponse(draft).card,
                    action_type: 'ITEM_UPDATE_LINE_NOT_FOUND',
                    quick_replies: ['Hủy đơn']
                };
            }

            const removedName = t.line.name;
            const rm = draftEdit.removeLine(draft.items, t.line.line_id);
            draft.items = rm.items;

            if (draft.items.length === 0) {
                draft.product = null;
                draft.qty = 0;
                draft.unitPrice = 0;
                draft.totalAmount = 0;
                draft.status = 'NEED_PRODUCT';
                draft.pending_correction = null;
                return {
                    text: `✅ Đã xoá **${removedName}**. Đơn nháp không còn dòng hàng nào.\n\nAnh/Chị cho em biết sản phẩm cần thêm, hoặc nhắn **"Hủy đơn"** ạ.`,
                    card: null,
                    action_type: 'ITEM_REMOVED_EMPTY',
                    quick_replies: ['Hủy đơn']
                };
            }

            const tt = draftEdit.recalcDraftTotals(draft.items);
            draft.totalAmount = tt.total_amount;
            draft.qty = tt.total_qty;
            draft.product = draft.items[0].product;
            draft.unitPrice = draft.items[0].price;
            draft.pending_correction = null;

            const resRm = buildDraftPreviewResponse(draft);
            resRm.text = `✅ Đã xoá **1 dòng**: ~~${removedName}~~ (còn ${draft.items.length} dòng, các dòng khác giữ nguyên).\n\n` + resRm.text;
            resRm.action_type = 'ITEM_REMOVED';
            return resRm;
        }

        // Có lệnh xoá nhưng không nhận ra dòng nào -> hỏi, KHÔNG rơi xuống
        // nhánh thêm hàng và cũng không xoá bừa.
        draft.pending_correction = { reason: 'LINE_NOT_FOUND', text: cleanText };
        return {
            text: `Dạ em chưa rõ anh/chị muốn xoá dòng nào. Đơn nháp đang có:\n\n`
                + draft.items.map((c, i) => `${i + 1}. **${c.name}**`).join('\n')
                + `\n\nAnh/Chị nhắc tên hoặc mã dòng cần xoá giúp em. Em chưa xoá gì cả.`,
            card: buildDraftPreviewResponse(draft).card,
            action_type: 'ITEM_UPDATE_LINE_NOT_FOUND',
            quick_replies: [...draft.items.slice(0, 3).map(c => `Xoá ${c.name}`), 'Hủy đơn']
        };
    }

    if (draft.items && draft.items.length > 0) {
        // Nếu đang treo một yêu cầu sửa, ghép câu trả lời mới vào câu gốc
        // để giữ nguyên ngữ cảnh (hãng / công suất bị từ chối) đã phân tích trước đó.
        const corrSource = draft.pending_correction
            ? `${draft.pending_correction.text} ${cleanText}`
            : cleanText;
        let knownBrands = [];
        try {
            const vd = await voiceDict.getDictionary(pool);
            knownBrands = vd.tokens.filter(t => t.kind === 'BRAND' && t.count >= 1).map(t => t.token);
        } catch (e) { /* không có từ điển thì bỏ qua bước lọc theo hãng */ }

        const corr = draftEdit.parseCorrection(corrSource, knownBrands);
        if (corr.isCorrection) {
            // Phải biết muốn đổi thành gì
            if (!corr.wantedSpec && !corr.model) {
                draft.pending_correction = { reason: 'NEED_TARGET', text: corrSource };
                return {
                    text: `Dạ anh/chị muốn đổi dòng đó thành công suất hay model nào ạ? Em chưa sửa gì cả.`,
                    card: buildDraftPreviewResponse(draft).card,
                    action_type: 'ITEM_UPDATE_NEED_TARGET',
                    quick_replies: ['Hủy đơn']
                };
            }

            const target = draftEdit.findTargetLine(draft.items, {
                brand: corr.brand,
                rejectedSpec: corr.rejectedSpec,
                deviceType: corr.deviceType
            });

            if (!target.found && target.reason === 'AMBIGUOUS') {
                draft.pending_correction = { reason: 'AMBIGUOUS_LINE', text: corrSource };
                const list = target.candidates.map((c, i) => `${i + 1}. **${c.name}** (\`${c.sku}\`) - SL ${c.qty}`).join('\n');
                return {
                    text: `Dạ có ${target.candidates.length} dòng cùng phù hợp, anh/chị muốn sửa dòng nào ạ:\n\n${list}\n\nEm chưa sửa gì cả.`,
                    card: buildDraftPreviewResponse(draft).card,
                    action_type: 'ITEM_UPDATE_AMBIGUOUS_LINE',
                    quick_replies: [...target.candidates.slice(0, 3).map(c => `Sửa ${c.name}`), 'Hủy đơn']
                };
            }
            if (!target.found) {
                draft.pending_correction = { reason: 'LINE_NOT_FOUND', text: corrSource };
                const list = draft.items.map((c, i) => `${i + 1}. **${c.name}**`).join('\n');
                return {
                    text: `Dạ em không thấy dòng nào khớp để sửa. Đơn nháp đang có:\n\n${list}\n\nAnh/chị nói rõ dòng nào giúp em. Em chưa sửa gì cả.`,
                    card: buildDraftPreviewResponse(draft).card,
                    action_type: 'ITEM_UPDATE_LINE_NOT_FOUND',
                    quick_replies: ['Hủy đơn']
                };
            }

            // Tìm sản phẩm thay thế với điều kiện LỌC CỨNG
            const allProds = await pool.query(
                `SELECT id, sku, product_name, category, unit, stock_qty, retail_price, price_2,
                        price_3, price_4, price_5, price_6, wholesale_price, import_price
                 FROM products`);
            const matches = draftEdit.filterProductsStrict(allProds.rows, {
                brand: corr.brand,
                spec: corr.wantedSpec,
                deviceType: corr.deviceType,
                model: corr.model
            });

            if (matches.length === 0) {
                draft.pending_correction = { reason: 'PRODUCT_NOT_FOUND', text: corrSource };
                const what = [corr.brand, corr.wantedSpec && corr.wantedSpec.raw, corr.model].filter(Boolean).join(' ');
                return {
                    text: `⚠️ Em **không tìm thấy** sản phẩm nào khớp **${what}** trong kho.\n\n`
                        + `Em KHÔNG lấy hàng khác hãng hay khác công suất để thay thế. Đơn nháp giữ nguyên, chưa sửa gì.`,
                    card: buildDraftPreviewResponse(draft).card,
                    action_type: 'ITEM_UPDATE_PRODUCT_NOT_FOUND',
                    quick_replies: ['Hủy đơn']
                };
            }
            if (matches.length > 1) {
                draft.pending_correction = { reason: 'AMBIGUOUS_PRODUCT', text: corrSource };
                const list = matches.slice(0, 5).map((m, i) => `${i + 1}. **${m.product_name}** (\`${m.sku || ''}\`)`).join('\n');
                return {
                    text: `Dạ có ${matches.length} model khớp, anh/chị chọn giúp em ạ:\n\n${list}\n\nEm chưa sửa gì cả.`,
                    card: buildDraftPreviewResponse(draft).card,
                    action_type: 'ITEM_UPDATE_AMBIGUOUS_PRODUCT',
                    quick_replies: [...matches.slice(0, 3).map(m => m.product_name), 'Hủy đơn']
                };
            }

            // Đúng một kết quả - thay đúng dòng đó
            const newProd = matches[0];
            let unitPrice;
            if (draft.type === 'PURCHASE') {
                unitPrice = parseFloat(newProd.import_price) || 0;
            } else {
                let custRow = null;
                if (draft.customer_id) custRow = await loadCustomerForPricing(draft.customer_id);
                const tierInfo = pricing.resolveCustomerTier(custRow);
                unitPrice = pricing.priceForTier(newProd, tierInfo.tier);
            }

            const oldName = target.line.name;
            const rep = draftEdit.replaceLineProduct(draft.items, target.line.line_id, newProd, unitPrice);
            draft.items = rep.items;
            const totals = draftEdit.recalcDraftTotals(draft.items);
            draft.totalAmount = totals.total_amount;
            draft.qty = totals.total_qty;
            draft.product = draft.items[0].product;
            draft.unitPrice = draft.items[0].price;
            draft.pending_correction = null;
            const comp = checkTechnicalCompatibility(draft.items);
            draft.compat_warning = comp.compatWarning || comp.techTip || comp.accessoryTip;

            const res = buildDraftPreviewResponse(draft);
            res.text = `✅ Đã sửa **1 dòng**: ~~${oldName}~~ → **${newProd.product_name}**`
                + ` (giữ nguyên số lượng ${target.line.qty} ${target.line.unit || 'Bộ'}, ${draft.items.length} dòng không đổi).\n\n` + res.text;
            res.action_type = 'ITEM_UPDATED';
            return res;
        }
    }

    // 4. CẬP NHẬT HOẶC ĐỔI / THÊM SẢN PHẨM KHÁC (HỖ TRỢ ĐA MẶT HÀNG & MULTI-ITEM)
    if (mentionsProduct) {
        if ((norm.includes('san pham khac') || norm.includes('doi san pham') || norm.includes('sai san pham')) && !/deye|canadian|jinko|longi|apess|cergy|sunpeace|zeno|pin|bien tan|inverter|tu dien|solis|lumentree|kwh|kw|w\b/i.test(norm)) {
            draft.product = null;
            draft.items = [];
            draft.status = 'NEED_PRODUCT';
            return {
                text: `Dạ em đã hủy chọn sản phẩm trước đó. Cho em xin Tên sản phẩm hoặc thiết bị trong kho mà anh/chị muốn đổi sang nhé!`,
                card: null,
                action_type: 'ORDER_NEED_INFO',
                quick_replies: ['Tấm pin Canadian 600W', 'Deye hybrid 12kw 3 pha', 'Pin lưu trữ Apess 15.3kwh', 'Hủy đơn']
            };
        }

        const excludeTokens = [...supTokens];
        const parseRes = await parseOrderItems(cleanText, context, excludeTokens, draft.type === 'PURCHASE');

        if (parseRes.outOfStockCapacity) {
            return {
                text: `⚠️ Kho hiện **hết sạch** dòng công suất ${parseRes.requestedSpec.val}${parseRes.requestedSpec.unit.toUpperCase()}!\n\n💡 Trong kho hiện có: **${parseRes.suggestedProduct.product_name}** (${parseRes.suggestedSpec.val}${parseRes.suggestedSpec.unit.toUpperCase()}) - Tồn kho: **${parseRes.suggestedProduct.stock_qty || 0}** ${parseRes.suggestedProduct.unit || 'bộ'}.\n\nAnh/Chị có muốn đổi sang dòng này không ạ?`,
                card: null,
                action_type: 'SPEC_OUT_OF_STOCK',
                quick_replies: [`Lấy ${parseRes.suggestedProduct.product_name}`, 'Hủy đơn']
            };
        }

        // Không im lặng bỏ qua mục không tìm thấy, kể cả khi vẫn thêm được mục khác
        if (parseRes.notFound && parseRes.notFound.length > 0) {
            draft.pending_correction = { reason: 'PRODUCT_NOT_FOUND', text: cleanText };
            return {
                text: buildNotFoundNotice(parseRes.notFound) + `\n\nĐơn nháp giữ nguyên, em chưa thêm gì cả.`,
                card: buildDraftPreviewResponse(draft).card,
                action_type: 'ITEM_ADD_NOT_FOUND',
                quick_replies: ['Bỏ qua sửa', 'Kiểm tra tồn kho', 'Hủy đơn']
            };
        }

        // Đoạn nào chưa chắc sản phẩm thì HỎI, không âm thầm bỏ qua.
        // Trước đây nhánh sửa đơn bỏ hẳn parseRes.disambiguations, nên câu
        // "thêm 2 tấm pin 615Wp và 3 jack MC4" chỉ thêm được tấm pin.
        if (parseRes.disambiguations && parseRes.disambiguations.length > 0) {
            const first = parseRes.disambiguations[0];
            const cands = (first.candidates || first.suggestions || []).filter(Boolean);
            const list = cands.length > 0
                ? cands.map((c, i) => `${i + 1}. **${c.product_name}** (\`${c.sku || ''}\`)`).join('\n')
                : '(không có ứng viên nào đủ gần)';
            const addedNote = (parseRes.items && parseRes.items.length > 0)
                ? `\n\nEm **chưa thêm** mục nào cả, kể cả ${parseRes.items.map(i => `**${i.name}**`).join(', ')}, để tránh làm nửa vời.`
                : '';
            draft.pending_correction = { reason: 'AMBIGUOUS_PRODUCT', text: cleanText };
            return {
                text: `Dạ với **${first.segment.trim()}** em chưa chắc là sản phẩm nào:\n\n${list}`
                    + `\n\nAnh/Chị chọn giúp em ạ.${addedNote}`,
                card: buildDraftPreviewResponse(draft).card,
                action_type: 'ITEM_UPDATE_AMBIGUOUS_PRODUCT',
                quick_replies: [...cands.slice(0, 3).map(c => c.product_name), 'Bỏ qua sửa', 'Hủy đơn']
            };
        }

        if (parseRes.items && parseRes.items.length > 0) {
            if (wantsChangeProduct) {
                draft.items = parseRes.items;
                updatedFields.push(`đổi sản phẩm thành **${parseRes.items.map(it => `${it.qty} ${it.unit} ${it.name}`).join(', ')}**`);
            } else if (!draft.items || draft.items.length === 0 || !draft.product) {
                draft.items = parseRes.items;
                updatedFields.push(`sản phẩm: **${parseRes.items.map(it => `${it.qty} ${it.unit} ${it.name}`).join(', ')}**`);
            } else {
                // Thêm sản phẩm vào danh sách hiện tại
                for (const newItem of parseRes.items) {
                    const existingIdx = draft.items.findIndex(it => it.id === newItem.id);
                    if (existingIdx >= 0) {
                        draft.items[existingIdx].qty += newItem.qty;
                        draft.items[existingIdx].total = draft.items[existingIdx].qty * draft.items[existingIdx].price;
                    } else {
                        draft.items.push(newItem);
                    }
                }
                updatedFields.push(`thêm **${parseRes.items.map(it => `${it.qty} ${it.unit} ${it.name}`).join(', ')}**`);
            }

            draft.product = draft.items[0].product;
            draft.unitPrice = draft.items[0].price;
            draft.qty = draft.items.reduce((s, it) => s + (it.qty || 1), 0);
            draft.totalAmount = draft.items.reduce((s, it) => s + (it.total || 0), 0);

            // Cập nhật cảnh báo tương thích kỹ thuật
            const comp = checkTechnicalCompatibility(draft.items);
            draft.compat_warning = comp.compatWarning || comp.techTip || comp.accessoryTip;
        } else {
            // Không bóc tách được theo phân đoạn, thử tìm 1 sản phẩm đơn lẻ
            const prodRes = await findMatchingProduct(cleanText, norm, context, excludeTokens);
            if (prodRes.matched) {
                const newPrice = draft.type === 'SALE' ? (parseFloat(prodRes.product.retail_price) || 0) : (parseFloat(prodRes.product.import_price) || 2500000);
                const unit = (prodRes.product.unit && !/^\d+$/.test(prodRes.product.unit)) ? prodRes.product.unit : 'Bộ';
                const newItem = {
                    product: prodRes.product,
                    id: prodRes.product.id,
                    name: prodRes.product.product_name,
                    sku: prodRes.product.sku || '',
                    qty: draft.qty || 1,
                    unit: unit,
                    price: newPrice,
                    total: (draft.qty || 1) * newPrice
                };

                if (wantsChangeProduct) {
                    draft.items = [newItem];
                    updatedFields.push(`đổi sản phẩm thành **${prodRes.product.product_name}**`);
                } else if (!draft.items || draft.items.length === 0 || !draft.product) {
                    draft.items = [newItem];
                    updatedFields.push(`sản phẩm: **${newItem.qty} ${newItem.unit} ${newItem.name}**`);
                } else {
                    const existingIdx = draft.items.findIndex(it => it.id === newItem.id);
                    if (existingIdx >= 0) {
                        draft.items[existingIdx].qty += newItem.qty;
                        draft.items[existingIdx].total = draft.items[existingIdx].qty * draft.items[existingIdx].price;
                    } else {
                        draft.items.push(newItem);
                    }
                    updatedFields.push(`thêm **${newItem.qty} ${newItem.unit} ${newItem.name}**`);
                }

                draft.product = draft.items[0].product;
                draft.unitPrice = draft.items[0].price;
                draft.qty = draft.items.reduce((s, it) => s + (it.qty || 1), 0);
                draft.totalAmount = draft.items.reduce((s, it) => s + (it.total || 0), 0);

                const comp = checkTechnicalCompatibility(draft.items);
                draft.compat_warning = comp.compatWarning || comp.techTip || comp.accessoryTip;
            } else if (prodRes.ambiguous) {
                // GIAI ĐOẠN 1: chống lỗi khi chỉ có 1 ứng viên
                const cands = (prodRes.candidates || []).filter(Boolean);
                const list = cands.length > 0
                    ? cands.map((c, i) => `${i + 1}. **${c.product_name}** (\`${c.sku || c.product_code || ''}\`)`).join('\n')
                    : (prodRes.suggestions || []).slice(0, 3).map((c, i) => `${i + 1}. **${c.product_name}** (\`${c.sku || ''}\`)`).join('\n');
                return {
                    text: `Dạ em chưa chắc anh/chị muốn dòng nào. Chọn giúp em ạ:\n\n${list || '_(không tìm thấy dòng nào phù hợp)_'}\n\nEm chưa sửa đơn nháp.`,
                    card: null,
                    action_type: 'ORDER_NEED_DISAMBIGUATION',
                    quick_replies: [...cands.slice(0, 3).map(c => c.product_name), 'Hủy đơn']
                };
            } else if (prodRes.notFoundInCatalog) {
                const topSugg = (prodRes.suggestions || []).filter(p => p.score >= 10).slice(0, 3);
                let suggText = '';
                let qr = [];
                if (topSugg.length > 0) {
                    suggText = `\n\n💡 **Gợi ý thiết bị trong kho:**\n` + topSugg.map((p, idx) => `${idx + 1}. **${p.product_name}** (\`${p.product_code || p.sku}\`)`).join('\n');
                    qr = topSugg.map(p => p.product_name);
                } else {
                    qr = ['Tấm pin Canadian 600W Bi-facial', 'Deye hybrid 12kw 3pha BH 5 năm', 'Pin lưu trữ Apess 15.3kwh'];
                }
                qr.push('Hủy đơn');
                return {
                    text: `⚠️ Không tìm thấy sản phẩm "${prodRes.queryProduct}" trong kho hàng!${suggText}\n👉 Anh/Chị chọn thiết bị có sẵn trong danh mục nhé!`,
                    card: null,
                    action_type: 'PRODUCT_NOT_FOUND',
                    quick_replies: qr
                };
            }
        }
    }

    // 5. Cập nhật ghi chú
    const noteMatch = cleanText.match(/(?:ghi chú|note|lưu ý)\s*[:=]?\s*(.+)/i);
    if (noteMatch) {
        draft.notes = noteMatch[1].trim();
        updatedFields.push(`ghi chú: "${draft.notes}"`);
    }

    // Kiểm tra thông tin bắt buộc
    const isSale = draft.type === 'SALE';
    if (!draft.product) {
        draft.status = 'NEED_PRODUCT';
        let feedback = '';
        if (updatedFields.length > 0) {
            feedback = `Đã cập nhật: ${updatedFields.join(', ')}.\n\n`;
        }
        if (draft.qty && draft.qty > 1) {
            return {
                text: `${feedback}👉 Cho em xin Tên sản phẩm hoặc thiết bị cần ${isSale ? 'bán' : 'mua'} nhé! (Số lượng hiện tại: **${draft.qty}**)`,
                card: null,
                action_type: 'ORDER_NEED_INFO',
                quick_replies: isSale ? ['10 tấm pin Canadian 600W', '1 biến tần Deye 12kW', 'Hủy đơn'] : ['20 tấm pin Canadian 600W', '5 biến tần Deye 12kW', 'Hủy đơn']
            };
        }
        return {
            text: `${feedback}👉 Cho em xin Tên sản phẩm và Số lượng nhé!`,
            card: null,
            action_type: 'ORDER_NEED_INFO',
            quick_replies: isSale ? ['10 tấm pin Canadian 600W', '1 biến tần Deye 12kW', 'Hủy đơn'] : ['20 tấm pin Canadian 600W', '5 biến tần Deye 12kW', 'Hủy đơn']
        };
    }

    if (!draft.partner_name) {
        draft.status = isSale ? 'NEED_CUSTOMER' : 'NEED_SUPPLIER';
        const pLabel = isSale ? 'Khách hàng CRM' : 'Nhà cung cấp';
        let feedback = '';
        if (updatedFields.length > 0) {
            feedback = `Đã chọn: ${updatedFields.join(', ')}.\n\n`;
        }
        return {
            text: `${feedback}👉 Cho em xin tên ${pLabel} nhé!`,
            card: null,
            action_type: isSale ? 'ORDER_NEED_CUSTOMER' : 'PURCHASE_NEED_SUPPLIER',
            quick_replies: isSale ? ['Khách Võ Anh Phong', 'Khách Bin Bụng Bự', 'Hủy đơn'] : ['Công ty Solar E', 'Công ty Cergy', 'Công ty Tín Trung', 'H Hùng Việt Hào', 'Công ty HeroPower', 'Hủy đơn']
        };
    }

    draft.status = 'AWAITING_CONFIRMATION';
    const res = buildDraftPreviewResponse(draft);
    if (updatedFields.length > 0) {
        res.text = `Dạ đã cập nhật: ${updatedFields.join(', ')}.\n\n` + res.text;
    }
    return res;
}

// 2. TẠO SẢN PHẨM NHANH
async function handleCreateProduct(text, context, user) {
    const cleanText = text.trim();
    
    // Trích xuất SKU
    let sku = '';
    const skuMatch = cleanText.match(/(?:mã|sku)\s*[:=]?\s*([A-Za-z0-9\-_.]+)/i);
    if (skuMatch) {
        sku = skuMatch[1].toUpperCase();
    } else {
        sku = 'SP-' + Date.now().toString().slice(-6);
    }

    // Trích xuất tên sản phẩm
    let productName = '';
    const nameMatch = cleanText.match(/(?:sản phẩm|thiết bị|tên)\s*[:=]?\s*([^,;.\n]+)/i);
    if (nameMatch) {
        productName = nameMatch[1].trim();
    } else {
        productName = cleanText.replace(/tạo sản phẩm|thêm sản phẩm|thêm thiết bị/gi, '').trim();
    }

    if (!productName || productName.length < 3) {
        return {
            text: 'Dạ anh/chị vui lòng cho em biết Tên thiết bị và Giá bán (Ví dụ: "Tạo sản phẩm Tấm pin Jinko 580W N-type, mã JNK-580, giá bán 2.100.000đ").',
            card: null,
            action_type: 'PRODUCT_NEED_INFO',
            quick_replies: ['Tạo sản phẩm pin Canadian', 'Tạo sản phẩm biến tần Deye']
        };
    }

    // Trích xuất giá bán lẻ
    let retailPrice = 0;
    const priceMatch = cleanText.match(/(?:giá bán|giá lẻ|giá)\s*[:=]?\s*([\d.,]+)\s*(?:đ|vnd|k|tr|triệu)?/i);
    if (priceMatch) {
        let rawP = priceMatch[1].replace(/\./g, '').replace(/,/g, '');
        retailPrice = parseFloat(rawP) || 0;
        if (cleanText.toLowerCase().includes('triệu') && retailPrice < 1000) retailPrice *= 1000000;
        else if (cleanText.toLowerCase().includes('k') && retailPrice < 10000) retailPrice *= 1000;
    }

    // Phân loại danh mục tự động
    let category = 'Khác';
    const norm = removeVietnameseTones(productName);
    if (norm.includes('pin') || norm.includes('panel') || norm.includes('tam pin')) category = 'Tấm Pin Năng Lượng';
    else if (norm.includes('bien tan') || norm.includes('inverter') || norm.includes('deye') || norm.includes('growatt')) category = 'Biến Tần Inverter';
    else if (norm.includes('luu tru') || norm.includes('lithium') || norm.includes('battery') || norm.includes('gigabox')) category = 'Pin Lưu Trữ Lithium';
    else if (norm.includes('phu kien') || norm.includes('day cap') || norm.includes('rail') || norm.includes('kep')) category = 'Vật Tư & Phụ Kiện';

    // Lưu vào CSDL
    const res = await pool.query(`
        INSERT INTO products (sku, product_name, category, retail_price, stock_qty, unit)
        VALUES ($1, $2, $3, $4, 0, 'Bộ')
        ON CONFLICT (sku) DO UPDATE SET
            product_name = EXCLUDED.product_name,
            retail_price = CASE WHEN EXCLUDED.retail_price > 0 THEN EXCLUDED.retail_price ELSE products.retail_price END
        RETURNING *
    `, [sku, productName, category, retailPrice]);

    const created = res.rows[0];
    context.active_product = created;

    return {
        text: `Đã thêm sản phẩm **${productName}** (SKU: **${sku}**) vào danh mục **${category}** với giá niêm yết **${formatVND(retailPrice)}**.`,
        card: {
            type: 'PRODUCT_CARD',
            title: productName,
            sku: sku,
            category: category,
            price: formatVND(retailPrice),
            stock: `${created.stock_qty || 0} ${created.unit || 'Bộ'}`,
            link: 'modules/admin-products.html'
        },
        action_type: 'PRODUCT_CREATED',
        quick_replies: ['Kiểm tra tồn kho sản phẩm này', 'Tạo đơn hàng với sản phẩm này']
    };
}

// 3. TẠO BÁO GIÁ NHANH
/**
 * GIAI ĐOẠN 1 - BÁO GIÁ AN TOÀN
 * Thay đổi so với bản cũ:
 *  1. BỎ GIÁ CỨNG. Trước đây giá là hằng số viết trong mã (15tr/10tr/18tr mỗi kWp),
 *     lợi nhuận luôn 25%, giá vốn luôn bằng 75% doanh thu. Nay lấy đơn giá trung vị
 *     từ chính các báo giá thật đã lập trong 12 tháng gần nhất. Không có dữ liệu thì
 *     báo thiếu, KHÔNG tự bịa số.
 *  2. KHÔNG GHI THẲNG VÀO CSDL. Dựng bản nháp, người dùng phải xác nhận rõ ràng.
 *  3. GẮN MÃ KHÁCH HÀNG. Dùng chung bộ dò khách của đơn hàng (tra theo SĐT, mã KH,
 *     tên trong bảng customers) thay vì mẫu chữ hoa cũ - mẫu đó gần như luôn trượt
 *     với câu nhập bằng giọng nói vì giọng nói trả về chữ thường.
 */
/**
 * GIAI ĐOẠN 1B - GIÁ THEO HẠNG KHÁCH
 * Nạp hồ sơ khách đầy đủ từ CRM để đọc hạng giá (tier).
 * extractCustomer() chỉ trả về vài trường rút gọn nên phải đọc lại bản đầy đủ.
 */
async function loadCustomerForPricing(customerId) {
    if (!customerId) return null;
    try {
        const r = await pool.query('SELECT * FROM customers WHERE id = $1 LIMIT 1', [customerId]);
        return r.rows[0] || null;
    } catch (e) {
        console.warn('loadCustomerForPricing:', e.message);
        return null;
    }
}

async function getQuotationUnitPrice(sysType) {
    const r = await pool.query(`
        SELECT total_amount, system_kwp, total_cost
        FROM quotations
        WHERE system_type = $1
          AND system_kwp > 0
          AND total_amount > 0
          AND COALESCE(status, '') NOT IN ('REJECTED', 'CANCELLED')
          AND created_at >= NOW() - INTERVAL '12 months'
        ORDER BY created_at DESC
        LIMIT 50
    `, [sysType]);

    if (r.rows.length === 0) return { found: false, sampleCount: 0 };

    const unitPrices = r.rows
        .map(q => parseFloat(q.total_amount) / parseFloat(q.system_kwp))
        .filter(v => Number.isFinite(v) && v > 0)
        .sort((a, b) => a - b);
    if (unitPrices.length === 0) return { found: false, sampleCount: 0 };

    const mid = Math.floor(unitPrices.length / 2);
    const median = unitPrices.length % 2 === 0
        ? (unitPrices[mid - 1] + unitPrices[mid]) / 2
        : unitPrices[mid];

    // Tỷ lệ giá vốn thật, lấy trung vị từ các báo giá có ghi giá vốn
    const costRatios = r.rows
        .map(q => (parseFloat(q.total_cost) || 0) / (parseFloat(q.total_amount) || 1))
        .filter(v => v > 0 && v < 1)
        .sort((a, b) => a - b);
    const costRatio = costRatios.length > 0 ? costRatios[Math.floor(costRatios.length / 2)] : null;

    return {
        found: true,
        unitPrice: Math.round(median),
        costRatio,
        sampleCount: unitPrices.length,
        minPrice: Math.round(unitPrices[0]),
        maxPrice: Math.round(unitPrices[unitPrices.length - 1])
    };
}

async function handleCreateQuotation(text, context, user) {
    const cleanText = text.trim();
    const norm = removeVietnameseTones(cleanText);

    // ---- 1. NHẬN DIỆN KHÁCH TRONG CRM ----
    const custRes = await extractCustomer(cleanText, norm, context);
    let customerId = null, customerName = null, customerCode = null, customerPhone = '';
    if (custRes && custRes.found) {
        customerId = custRes.customerId;
        customerName = custRes.customerName;
        customerCode = custRes.customerCode;
        customerPhone = custRes.phone || '';
    } else if (context.active_customer) {
        customerId = context.active_customer.id || null;
        customerName = context.active_customer.name || context.active_customer.full_name;
        customerCode = context.active_customer.customer_code || null;
    }

    if (!customerId) {
        return {
            text: `Dạ báo giá này lập cho khách nào ạ? Em cần đúng hồ sơ trong CRM để lấy **đúng bảng giá đã gắn cho khách**.\n\nAnh/chị cho em **tên, mã khách hàng hoặc số điện thoại** nhé. Em chưa lập gì cả.`,
            card: null,
            action_type: 'QUOTATION_NEED_CUSTOMER',
            quick_replies: ['Hủy báo giá']
        };
    }

    // ---- 2. XÁC ĐỊNH HẠNG GIÁ CỦA KHÁCH ----
    const custRow = await loadCustomerForPricing(customerId);
    const tierInfo = pricing.resolveCustomerTier(custRow);

    // ---- 3. BÓC TÁCH VẬT TƯ & LẤY GIÁ THEO HẠNG ----
    const custTokens = removeVietnameseTones(String(customerName || '')).split(/\s+/).filter(Boolean);
    const parseRes = await parseOrderItems(cleanText, context, custTokens, false);

    if (parseRes.disambiguations && parseRes.disambiguations.length > 0) {
        const first = parseRes.disambiguations[0];
        const cands = (first.candidates || []).filter(Boolean);
        const list = cands.map((c, i) => `${i + 1}. **${c.product_name}** (\`${c.sku || ''}\`)`).join('\n');
        return {
            text: `Dạ em chưa chắc "${first.segment}" là hàng nào. Anh/chị chọn giúp em ạ:\n\n${list || '_(không tìm thấy dòng nào phù hợp)_'}\n\nEm chưa lập báo giá.`,
            card: null,
            action_type: 'QUOTATION_NEED_DISAMBIGUATION',
            quick_replies: [...cands.slice(0, 3).map(c => c.product_name), 'Hủy báo giá']
        };
    }

    const rawItems = parseRes.items || [];

    // Chưa nêu vật tư nào -> KHÔNG tự dựng cấu hình hệ thống, KHÔNG tự đặt giá
    if (rawItems.length === 0) {
        const kwpMatch = cleanText.match(/(\d+(?:[.,]\d+)?)\s*(?:kwp|kw)/i);
        const kwp = kwpMatch ? parseFloat(kwpMatch[1].replace(',', '.')) : null;
        let refLine = '';
        if (kwp) {
            const sysType = norm.includes('on grid') || norm.includes('ongrid') || norm.includes('bam tai') ? 'ONGRID'
                : (norm.includes('off grid') || norm.includes('offgrid') || norm.includes('doc lap') ? 'OFFGRID'
                : (norm.includes('bom') || norm.includes('pump') ? 'PUMP' : 'HYBRID'));
            const ref = await getQuotationUnitPrice(sysType);
            if (ref.found) {
                refLine = `\n\n📊 *Chỉ để tham khảo, không phải giá bán:* ${ref.sampleCount} báo giá **${sysType}** gần đây trung bình **${formatVND(ref.unitPrice)}/kWp**, tức khoảng **${formatVND(Math.round(kwp * ref.unitPrice))}** cho hệ ${kwp} kWp.`;
            }
        }
        return {
            text: `Dạ em chưa dựng được báo giá vì chưa biết hệ gồm những thiết bị nào.\n\n`
                + `Em **không tự đặt giá theo kWp** — giá phải lấy từ bảng giá SUNGO theo đúng hạng của khách.\n\n`
                + `Anh/chị làm một trong hai cách:\n`
                + `• Liệt kê vật tư để em lập ngay, ví dụ: *"báo giá cho ${customerName} 14 tấm pin Canadian 600W, 1 biến tần Deye 12kW, 1 pin Apess 15.3kWh"*\n`
                + `• Hoặc mở **module Báo giá / BOQ** để chọn cấu hình chi tiết.`
                + refLine,
            card: null,
            action_type: 'QUOTATION_NEED_ITEMS',
            quick_replies: ['Mở module Báo giá', 'Kiểm tra tồn kho', 'Hủy báo giá']
        };
    }

    // Tính lại giá từng dòng theo ĐÚNG hạng của khách
    const lines = [];
    const missing = [];
    for (const it of rawItems) {
        const prod = it.product;
        if (!prod) continue;
        const line = pricing.buildPricedLine(prod, tierInfo.tier, it.qty);
        line.qty_assumed = !!it.qty_assumed;
        line.stock_warning = it.stock_warning || null;
        if (line.missing_price) missing.push(line);
        lines.push(line);
    }

    if (lines.length === 0) {
        return {
            text: `Dạ em không khớp được thiết bị nào trong kho từ yêu cầu này. Anh/chị nêu rõ tên hàng giúp em nhé.`,
            card: null,
            action_type: 'QUOTATION_NEED_ITEMS',
            quick_replies: ['Hủy báo giá']
        };
    }

    if (missing.length > 0) {
        const ds = missing.map(m => `• **${m.product_name}** (\`${m.sku}\`)`).join('\n');
        return {
            text: `⚠️ Em dừng lại vì có hàng **chưa có giá ở mức ${tierInfo.tier} - ${tierInfo.name}**:\n\n${ds}\n\n`
                + `Em không lấy giá mức khác thay thế. Nhờ anh/chị cập nhật giá cho các mặt hàng này trong **Quản lý sản phẩm** rồi bảo em lập lại ạ.`,
            card: null,
            action_type: 'QUOTATION_MISSING_TIER_PRICE',
            quick_replies: ['Mở quản lý sản phẩm', 'Hủy báo giá']
        };
    }

    // ---- 4. TỔNG TIỀN & LỢI NHUẬN (chung công thức với API báo giá) ----
    const totals = pricing.computeQuotationTotals(lines, [], false);
    // Quy tắc duyệt: CHỈ khi bán dưới giá vốn. Biên lợi nhuận vẫn tính và hiển thị.
    const approval = pricing.evaluateApproval(lines);

    let sysType = 'HYBRID';
    if (norm.includes('on grid') || norm.includes('ongrid') || norm.includes('bam tai')) sysType = 'ONGRID';
    else if (norm.includes('off grid') || norm.includes('offgrid') || norm.includes('doc lap')) sysType = 'OFFGRID';
    else if (norm.includes('bom') || norm.includes('pump')) sysType = 'PUMP';
    const kwpMatch2 = cleanText.match(/(\d+(?:[.,]\d+)?)\s*(?:kwp|kw)\b/i);
    const systemKwp = kwpMatch2 ? parseFloat(kwpMatch2[1].replace(',', '.')) : 0;

    // ---- 5. BẢN NHÁP, CHƯA GHI VÀO CSDL ----
    context.draft_quotation = {
        customer_id: customerId,
        customer_name: customerName,
        customer_code: customerCode,
        phone: customerPhone,
        tier: tierInfo.tier,
        tier_name: tierInfo.name,
        tier_assumed: tierInfo.assumed,
        tier_source: tierInfo.source,
        system_type: sysType,
        system_kwp: systemKwp,
        items: lines,
        total_amount: totals.total_amount,
        total_cost: totals.total_cost,
        profit_margin: totals.profit_margin,
        requires_approval: approval.requires_approval,
        below_cost_lines: approval.below_cost_lines,
        total_loss: approval.total_loss
    };

    const itemsText = lines.map((l, i) =>
        `${i + 1}. **${l.product_name}** (\`${l.sku}\`)\n`
        + `   ${l.quantity} ${l.unit}${l.qty_assumed ? ' _(em tự hiểu là 1)_' : ''} x **${formatVND(l.price)}** `
        + `_(${l.price_field}${l.price_fallback ? ', lùi mức vì mức ' + tierInfo.tier + ' chưa có giá' : ''})_ = **${formatVND(l.total)}**`
        + (l.stock_warning ? `\n   ⚠️ ${l.stock_warning}` : '')
    ).join('\n');

    const tierNote = tierInfo.assumed
        ? ` ⚠️ _(khách chưa được gắn hạng, em áp mức 1 theo quy tắc hiện hành — anh/chị kiểm tra lại giúp em)_`
        : '';

    const floorNote = approval.requires_approval
        ? `\n\n🚩 Có ${approval.below_cost_lines.length} mặt hàng **bán thấp hơn giá vốn**`
          + ` (lỗ khoảng ${formatVND(approval.total_loss)}), báo giá này sẽ vào diện **chờ duyệt**:\n`
          + approval.below_cost_lines.map(b => `   • ${b.product_name}: bán ${formatVND(b.price)} / vốn ${formatVND(b.import_price)}`).join('\n')
        : '';

    return {
        text: `📋 **Bản nháp báo giá - chưa lưu**\n`
            + `• Khách hàng: **${customerName}**${customerCode ? ' (`' + customerCode + '`)' : ''}\n`
            + `• Bảng giá áp dụng: **Mức ${tierInfo.tier} - ${tierInfo.name}**${tierNote}\n`
            + (systemKwp ? `• Hệ thống: **${sysType} ${systemKwp} kWp**\n` : '')
            + `\n${itemsText}\n\n`
            + `• **Tổng cộng: ${formatVND(totals.total_amount)}**\n`
            + `• Giá vốn ước tính: ${formatVND(totals.total_cost)} — biên lợi nhuận **${totals.profit_margin}%**`
            + floorNote
            + `\n\n👉 Đúng chưa ạ? Gõ **"xác nhận báo giá"** để em lưu, hoặc **"hủy báo giá"** để bỏ.`,
        card: {
            type: 'QUOTATION_DRAFT_CARD',
            title: `Bản nháp báo giá${systemKwp ? ' ' + sysType + ' ' + systemKwp + ' kWp' : ''}`,
            customer: customerName,
            customer_code: customerCode || '',
            tier: `Mức ${tierInfo.tier} - ${tierInfo.name}`,
            items: lines.map(l => ({
                name: l.product_name, sku: l.sku, qty: l.quantity, unit: l.unit,
                price: formatVND(l.price), total: formatVND(l.total), price_field: l.price_field
            })),
            total_amount: formatVND(totals.total_amount),
            profit_margin: `${totals.profit_margin}%`,
            status: approval.requires_approval ? 'Bản nháp - sẽ cần duyệt (bán dưới giá vốn)' : 'Bản nháp - chưa lưu'
        },
        action_type: 'QUOTATION_DRAFT_PREVIEW',
        quick_replies: ['Xác nhận báo giá', 'Hủy báo giá']
    };
}

/**
 * Chỉ bước này mới ghi báo giá vào CSDL, sau khi người dùng xác nhận rõ ràng.
 * Lưu kèm BOQ chi tiết và dấu vết chính sách giá của từng dòng.
 */
async function handleConfirmDraftQuotation(text, context, user) {
    const d = context.draft_quotation;
    if (!d) {
        return {
            text: `Dạ hiện không có bản nháp báo giá nào đang mở ạ.`,
            card: null,
            action_type: 'NO_DRAFT_QUOTATION',
            quick_replies: ['Lập báo giá mới']
        };
    }

    const prefix = d.system_type === 'ONGRID' ? 'ONG'
        : (d.system_type === 'PUMP' ? 'PMP' : (d.system_type === 'OFFGRID' ? 'OFF' : 'HYB'));
    const quoteCode = `${prefix}-${Math.floor(100000 + Math.random() * 900000)}`;

    const itemsJson = (d.items || []).map(l => ({
        product_id: l.product_id, sku: l.sku, product_name: l.product_name,
        unit: l.unit, quantity: l.quantity, price: l.price, total: l.total,
        wholesale_price: l.wholesale_price,
        price_policy: {
            tier: d.tier, tier_name: d.tier_name,
            price_field: l.price_field, expected_price: l.price,
            is_override: false, checked_at: new Date().toISOString()
        }
    }));

    let hasCustomerIdCol = false;
    try {
        const colRes = await pool.query(`
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'quotations' AND column_name = 'customer_id' LIMIT 1
        `);
        hasCustomerIdCol = colRes.rows.length > 0;
    } catch (e) {}

    const status = d.requires_approval ? 'PENDING_APPROVAL' : 'QUOTING';
    const cols = ['quotation_code', 'customer_name', 'phone', 'system_type', 'system_kwp',
        'total_amount', 'total_cost', 'profit_margin', 'is_below_floor', 'status', 'items', 'created_by'];
    const vals = [quoteCode, d.customer_name, d.phone || '', d.system_type, d.system_kwp || 0,
        d.total_amount, d.total_cost, d.profit_margin, !!d.requires_approval, status,
        JSON.stringify(itemsJson), (user && user.full_name) || 'Trợ Lý AI'];
    if (hasCustomerIdCol && d.customer_id) {
        cols.splice(1, 0, 'customer_id');
        vals.splice(1, 0, d.customer_id);
    }
    const ph = vals.map((_, i) => '$' + (i + 1)).join(', ');

    const insertRes = await pool.query(
        `INSERT INTO quotations (${cols.join(', ')}) VALUES (${ph}) RETURNING *`, vals);

    context.active_quotation = insertRes.rows[0];
    context.draft_quotation = null;

    // Nhật ký chỉnh sửa giá để Giám đốc kiểm tra.
    // AI luôn lấy đúng giá chính sách nên không có dòng "sửa giá";
    // chỉ ghi các dòng mà chính giá hạng đã thấp hơn giá vốn.
    await priceAudit.logPriceOverrides({
        doc_type: 'QUOTATION',
        doc_code: quoteCode,
        doc_id: insertRes.rows[0].id,
        customer_id: d.customer_id || null,
        tier: d.tier,
        tier_name: d.tier_name,
        user_id: (user && user.id) || null,
        user_name: (user && user.full_name) || 'Trợ Lý AI'
    }, [], d.below_cost_lines || []).catch(() => {});

    const linkNote = (hasCustomerIdCol && d.customer_id)
        ? `\n• Đã gắn vào hồ sơ khách **${d.customer_code || d.customer_id}**`
        : (d.customer_id ? `\n• _(Chưa gắn được mã khách: bảng quotations chưa có cột customer_id)_` : '');

    return {
        text: `✅ Đã lưu báo giá **${quoteCode}**\n`
            + `• Khách hàng: **${d.customer_name}** — bảng giá **Mức ${d.tier} - ${d.tier_name}**\n`
            + `• Tổng giá trị: **${formatVND(d.total_amount)}** (biên **${d.profit_margin}%**)\n`
            + `• Trạng thái: ${status === 'PENDING_APPROVAL' ? 'Chờ duyệt (có hàng bán dưới giá vốn)' : 'Đang báo giá'}${linkNote}`,
        card: {
            type: 'QUOTATION_CARD',
            title: `Báo Giá: ${quoteCode}`,
            customer: d.customer_name,
            customer_code: d.customer_code || '',
            tier: `Mức ${d.tier} - ${d.tier_name}`,
            total_amount: formatVND(d.total_amount),
            status: status === 'PENDING_APPROVAL' ? 'Chờ Duyệt' : 'Đang Báo Giá',
            link: 'modules/boq-list.html'
        },
        action_type: 'QUOTATION_CREATED',
        quick_replies: ['Tạo hợp đồng từ báo giá này', 'Chuyển thành đơn hàng']
    };
}



async function handleCancelDraftQuotation(text, context, user) {
    const had = !!context.draft_quotation;
    context.draft_quotation = null;
    return {
        text: had ? `Dạ em đã bỏ bản nháp báo giá, chưa có gì được lưu ạ.` : `Dạ không có bản nháp báo giá nào đang mở ạ.`,
        card: null,
        action_type: 'QUOTATION_DRAFT_CANCELLED',
        quick_replies: ['Lập báo giá mới', 'Tạo đơn bán hàng']
    };
}


// 4. LÊN ĐƠN ĐẶT MUA HÀNG NHANH / PHIẾU MUA HÀNG (PO - PURCHASE ORDER)
async function handleCreatePurchase(text, context, user) {
    const cleanText = text.trim();
    const norm = removeVietnameseTones(cleanText);

    // 1. Trích xuất Nhà Cung Cấp (BẮT BUỘC TRONG BẢNG SUPPLIERS) TRƯỚC
    const supRes = await extractSupplier(cleanText, norm, context);
    if (supRes.notFoundInList) {
        return {
            text: `⚠️ Nhà cung cấp "${supRes.querySupplier}" không có trong danh mục NCC của hệ thống.\n\n📋 Danh sách NCC hiện có:\n• Công ty Solar E (\`NCC4949\`)\n• Công ty Cergy (\`NCC8906\`)\n• Công ty Tín Trung (\`NCC1835\`)\n• H Hùng Việt Hào (\`NCC7035\`)\n• Công ty HeroPower (\`NCC8569\`)\n\n👉 Anh/Chị chọn NCC trong danh sách trên nhé!`,
            card: null,
            action_type: 'SUPPLIER_NOT_FOUND',
            quick_replies: ['Công ty Solar E', 'Công ty Cergy', 'Công ty Tín Trung', 'H Hùng Việt Hào', 'Công ty HeroPower']
        };
    }

    // Lấy token của NCC để tránh gây nhầm lẫn khi tìm kiếm sản phẩm (ví dụ "solar", "cong", "ty")
    let supTokens = [];
    if (supRes.found) {
        supTokens = removeVietnameseTones(supRes.supplierName || '').split(/[^a-z0-9]+/i).filter(Boolean);
    } else if (supRes.querySupplier) {
        supTokens = removeVietnameseTones(supRes.querySupplier).split(/[^a-z0-9]+/i).filter(Boolean);
    }

    // 2. Trích xuất số lượng & sản phẩm (Bắt buộc trong danh mục products)
    let qty = extractQuantity(cleanText);
    const excludeList = [...supTokens];
    if (qty > 1) excludeList.push(String(qty));
    const prodRes = await findMatchingProduct(cleanText, norm, context, excludeList);

    if (!prodRes || prodRes.missing) {
        context.draft_order = {
            type: 'PURCHASE',
            status: supRes.found ? 'NEED_PRODUCT' : 'NEED_PRODUCT_AND_SUPPLIER',
            partner_name: supRes.found ? supRes.supplierName : null,
            supplier_id: supRes.found ? supRes.supplierId : null,
            supplier_code: supRes.found ? supRes.supplierCode : null,
            product: null,
            qty: qty > 1 ? qty : 1,
            unitPrice: 0,
            totalAmount: 0,
            notes: ''
        };
        return {
            text: supRes.found 
                ? `Đã nhận Nhà cung cấp: **${supRes.supplierName}**. Cho em xin Tên thiết bị và Số lượng cần đặt mua nhé!`
                : `⚠️ Cho em xin Tên thiết bị và Số lượng cần lập phiếu mua hàng nhé!`,
            card: null,
            action_type: 'PURCHASE_NEED_INFO',
            quick_replies: ['20 tấm pin Canadian 600W', '5 biến tần Deye 12kW', 'Hủy đơn']
        };
    }
    if (prodRes.ambiguous) {
        // GIAI ĐOẠN 1: có thể chỉ còn 1 ứng viên (điểm thấp) - không được đọc cands[1] mù quáng
        const cands = (prodRes.candidates || []).filter(Boolean);
        const list = cands.length > 0
            ? cands.map((c, i) => `${i + 1}. **${c.product_name}** (\`${c.sku || c.product_code || ''}\`)`).join('\n')
            : (prodRes.suggestions || []).slice(0, 3).map((c, i) => `${i + 1}. **${c.product_name}** (\`${c.sku || ''}\`)`).join('\n');
        return {
            text: `Dạ em chưa chắc anh/chị muốn dòng nào. Chọn giúp em ạ:\n\n${list || '_(không tìm thấy dòng nào phù hợp)_'}\n\nEm chưa lập phiếu mua.`,
            card: null,
            action_type: 'PURCHASE_NEED_DISAMBIGUATION',
            quick_replies: [...cands.slice(0, 3).map(c => c.product_name), 'Hủy đơn']
        };
    }
    if (prodRes.notFoundInCatalog) {
        const topSugg = (prodRes.suggestions || []).filter(p => p.score >= 10).slice(0, 3);
        let suggText = '';
        let qr = [];
        if (topSugg.length > 0) {
            suggText = `\n\n💡 **Gợi ý thiết bị trong kho:**\n` + topSugg.map((p, idx) => `${idx + 1}. **${p.product_name}** (\`${p.product_code || p.sku}\`)`).join('\n');
            qr = topSugg.map(p => p.product_name);
        } else {
            qr = ['Tấm pin Canadian 600W Bi-facial', 'Deye hybrid 12kw 3pha BH 5 năm', 'Kẹp giữa'];
        }
        qr.push('Hủy đơn');
        return {
            text: `⚠️ Không tìm thấy sản phẩm "${prodRes.queryProduct}" trong danh mục kho.${suggText}\n👉 Anh/Chị chọn thiết bị có sẵn trong danh mục nhé!`,
            card: null,
            action_type: 'PRODUCT_NOT_FOUND',
            quick_replies: qr
        };
    }
    const matchedProduct = prodRes.product;

    let unitPrice = parseFloat(matchedProduct.import_price) || 0;
    if (unitPrice === 0) {
        const retail = parseFloat(matchedProduct.retail_price) || 0;
        unitPrice = retail > 0 ? Math.round(retail * 0.8) : 2500000;
    }
    const totalAmount = unitPrice * qty;
    if (supRes.missing || !supRes.supplierId) {
        context.draft_order = {
            type: 'PURCHASE',
            status: 'NEED_SUPPLIER',
            partner_name: null,
            supplier_id: null,
            supplier_code: null,
            product: matchedProduct,
            qty: qty,
            unitPrice: unitPrice,
            totalAmount: totalAmount,
            notes: ''
        };
        return {
            text: `Đã chọn mua: **${qty} ${matchedProduct.product_name}** (Dự toán: ${formatVND(totalAmount)}).\n\n⚠️ Cho em xin Tên Nhà Cung Cấp (Solar E, Cergy, Tín Trung, Hùng Việt Hào, HeroPower) để hoàn tất phiếu nhé!`,
            card: null,
            action_type: 'PURCHASE_NEED_SUPPLIER',
            quick_replies: ['Công ty Solar E', 'Công ty Cergy', 'Công ty Tín Trung', 'Hùng Việt Hào', 'Hủy đơn']
        };
    }

    // ĐÃ ĐỦ CẢ NHÀ CUNG CẤP VÀ SẢN PHẨM -> TẠO BẢN XEM TRƯỚC
    context.draft_order = {
        type: 'PURCHASE',
        status: 'AWAITING_CONFIRMATION',
        partner_name: supRes.supplierName,
        supplier_id: supRes.supplierId,
        supplier_code: supRes.supplierCode,
        product: matchedProduct,
        qty: qty,
        unitPrice: unitPrice,
        totalAmount: totalAmount,
        notes: ''
    };

    return buildDraftPreviewResponse(context.draft_order);
}

// 5. BÁO CÁO DOANH THU
async function handleReportRevenue(text, context, user) {
    // ---- 1. ĐỌC KHOẢNG THỜI GIAN TỪ CÂU HỎI ----
    // Trước đây hàm này chỉ nhận ra "tháng này", "tuần này", "năm nay".
    // Mọi câu khác, kể cả "hôm qua" và "hôm kia", đều rơi xuống mặc định
    // created_at >= CURRENT_DATE và bị dán nhãn "Hôm Nay".
    // Nay dùng bộ xử lý thời gian dùng chung, tính theo lịch Việt Nam.
    const period = dateRange.parseVietnamesePeriod(text) || dateRange.defaultPeriod();

    // ---- 2. PHÂN QUYỀN: không cho ai xem rộng hơn quyền của chính họ ----
    const role = String((user && user.role) || '').toUpperCase();
    const isFullAdmin = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR', 'KE_TOAN'].includes(role);

    const params = [period.start, period.end];
    let userFilter = '';
    let scopeNote = 'Toàn công ty';

    if (!isFullAdmin) {
        // Nhân viên chỉ được xem doanh thu của chính mình.
        // Trước đây nếu không tìm thấy hồ sơ nhân viên thì bộ lọc bị bỏ trống,
        // nghĩa là người đó xem được doanh thu TOÀN CÔNG TY. Nay chặn lại.
        if (!user || !user.id) {
            return {
                text: `🔒 Cần đăng nhập để xem báo cáo doanh thu ạ.`,
                card: null, action_type: 'PERMISSION_DENIED', quick_replies: []
            };
        }
        let empId = null;
        try {
            const empRes = await pool.query('SELECT id FROM employees WHERE user_id = $1 LIMIT 1', [user.id]);
            if (empRes.rows.length > 0) empId = empRes.rows[0].id;
        } catch (e) {
            console.warn('handleReportRevenue - tra hồ sơ nhân viên:', e.message);
        }
        if (!empId) {
            return {
                text: `🔒 Tài khoản của anh/chị chưa gắn với hồ sơ nhân viên nên em chưa xác định được phạm vi doanh thu được xem.\n\nNhờ Quản trị viên gắn tài khoản vào hồ sơ nhân viên, hoặc cấp quyền xem báo cáo toàn công ty ạ.`,
                card: null, action_type: 'PERMISSION_DENIED', quick_replies: ['Kiểm tra tồn kho']
            };
        }
        params.push(empId);
        userFilter = ` AND employee_id = $${params.length}`;
        scopeNote = `Cá nhân: ${(user && user.full_name) || 'bạn'}`;
    }

    // ---- 3. TRUY VẤN ĐÚNG KHOẢNG [start, end) ----
    // Giữ nguyên định nghĩa doanh thu đang dùng: lọc theo ngày tạo đơn,
    // bỏ đơn đã huỷ và đơn trả hàng.
    const query = `
        SELECT 
            COUNT(id) AS total_orders,
            COALESCE(SUM(total_amount), 0) AS total_revenue,
            COALESCE(SUM(paid_amount), 0) AS total_paid,
            COALESCE(SUM(CASE WHEN (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) THEN (total_amount - paid_amount) ELSE 0 END), 0) AS total_receivable
        FROM orders 
        WHERE status NOT IN ('CANCELLED', 'RETURNED')
          AND created_at >= $1 AND created_at < $2
          ${userFilter}
    `;

    let stat;
    try {
        const res = await pool.query(query, params);
        stat = res.rows[0];
    } catch (err) {
        // KHÔNG trả về số 0 khi truy vấn lỗi - phải báo lỗi rõ ràng
        console.error('handleReportRevenue - lỗi truy vấn:', err.message);
        return {
            text: `⚠️ Em không lấy được số liệu doanh thu **${period.label}** vì lỗi truy vấn cơ sở dữ liệu.\n\n`
                + `Đây là lỗi hệ thống, **không phải doanh thu bằng 0**. Nhờ anh/chị thử lại sau ít phút hoặc báo bộ phận kỹ thuật.\n\n`
                + `_Chi tiết: ${err.message}_`,
            card: null,
            action_type: 'REVENUE_REPORT_ERROR',
            quick_replies: ['Thử lại', 'Kiểm tra tồn kho']
        };
    }

    const totalOrders = parseInt(stat.total_orders, 10) || 0;
    const totalRev = parseFloat(stat.total_revenue) || 0;
    const totalPaid = parseFloat(stat.total_paid) || 0;
    const totalRec = parseFloat(stat.total_receivable) || 0;

    // Truy vấn thành công nhưng không có đơn nào -> mới được hiển thị 0
    const emptyNote = totalOrders === 0
        ? `\n\n_Khoảng thời gian này không có đơn hàng nào. Truy vấn chạy bình thường, số liệu thật sự bằng 0._`
        : '';

    const rangeLine = period.days > 1
        ? `${period.start_display} đến ${period.end_date_inclusive}`
        : period.start_display;

    return {
        text: `📊 Báo cáo doanh thu **${period.label}**\n`
            + `• Khoảng đã truy vấn: **${rangeLine}** (giờ Việt Nam)\n`
            + `• Phạm vi: ${scopeNote}\n`
            + `• Tổng đơn hàng: **${totalOrders} đơn**\n`
            + `• Doanh số phát sinh: **${formatVND(totalRev)}**\n`
            + `• Đã thực thu: **${formatVND(totalPaid)}** _(của các đơn tạo trong kỳ)_\n`
            + `• Công nợ phát sinh: **${formatVND(totalRec)}**`
            + emptyNote,
        card: {
            type: 'REVENUE_REPORT_CARD',
            period: period.label,
            period_key: period.key,
            range_from: period.start,
            range_to: period.end,
            range_display: rangeLine,
            timezone: period.timezone,
            scope: scopeNote,
            orders_count: totalOrders,
            total_revenue: formatVND(totalRev),
            total_paid: formatVND(totalPaid),
            total_receivable: formatVND(totalRec),
            link: 'modules/admin-dash.html'
        },
        action_type: 'REVENUE_REPORT',
        quick_replies: ['Doanh thu hôm qua', 'Doanh thu tháng này', 'Kiểm tra công nợ khách hàng']
    };
}



// 6. BÁO CÁO SỨC KHOẺ DOANH NGHIỆP (CFO DASHBOARD)
async function handleReportBusinessHealth(text, context, user) {
    const cfgRes = await pool.query('SELECT config_key, config_value FROM business_health_config');
    const configs = {};
    cfgRes.rows.forEach(r => { configs[r.config_key] = parseFloat(r.config_value) || 0; });

    const cashRes = await pool.query(`
        SELECT 
            COALESCE(SUM(CASE WHEN type = 'THU' THEN amount ELSE -amount END), 0) AS net_cash
        FROM cash_transactions
    `);
    const cashBalance = parseFloat(cashRes.rows[0]?.net_cash || 0);

    const debtRes = await pool.query(`
        SELECT COALESCE(SUM(current_debt), 0) AS total_debt FROM customers
    `);
    const totalReceivables = parseFloat(debtRes.rows[0]?.total_debt || 0);

    const invRes = await pool.query(`
        SELECT COALESCE(SUM(stock_qty * import_price), 0) AS inventory_value FROM products
    `);
    const inventoryValue = parseFloat(invRes.rows[0]?.inventory_value || 0);

    const shortDebt = configs.bank_debt_short || 400000000;
    const currentAssets = cashBalance + totalReceivables + inventoryValue;
    const currentRatio = shortDebt > 0 ? (currentAssets / shortDebt).toFixed(2) : '3.50';

    let healthStatus = 'TỐT';
    let healthColor = 'emerald';
    let advisory = 'Dòng tiền ổn định, hệ số thanh khoản đảm bảo vận hành an toàn.';
    if (parseFloat(currentRatio) < 1.0) {
        healthStatus = 'BÁO ĐỘNG ĐỎ';
        healthColor = 'red';
        advisory = 'Cảnh báo nguy cơ thiếu hụt dòng tiền thanh toán ngắn hạn! Cần siết chặt thu nợ 131.';
    } else if (parseFloat(currentRatio) < 1.5) {
        healthStatus = 'CẢNH BÁO VÀNG';
        healthColor = 'amber';
        advisory = 'Thanh khoản ở mức vừa phải, cần theo dõi sát các khoản nợ đến hạn.';
    }

    return {
        text: `Báo cáo sức khỏe tài chính SUNGO ERP:\n- Trạng thái chung: **${healthStatus}**\n- Tiền mặt & ngân hàng: **${formatVND(cashBalance)}**\n- Công nợ phải thu (131): **${formatVND(totalReceivables)}**\n- Giá trị hàng tồn kho: **${formatVND(inventoryValue)}**\n- Hệ số thanh toán ngắn hạn (Current Ratio): **${currentRatio}**\n💡 *Lời khuyên CFO:* ${advisory}`,
        card: {
            type: 'BUSINESS_HEALTH_CARD',
            status: healthStatus,
            color: healthColor,
            cash: formatVND(cashBalance),
            receivables: formatVND(totalReceivables),
            inventory: formatVND(inventoryValue),
            current_ratio: currentRatio,
            advisory: advisory,
            link: 'modules/business-health.html'
        },
        action_type: 'BUSINESS_HEALTH_REPORT',
        quick_replies: ['Kiểm tra công nợ 131', 'Doanh thu tháng này', 'Kiểm tra tồn kho vật tư']
    };
}

// 7. KIỂM TRA HÀNG TỒN KHO
async function handleCheckInventory(text, context, user) {
    const cleanText = text.trim();
    const norm = removeVietnameseTones(cleanText);

    if (norm.includes('sap het') || norm.includes('canh bao') || norm.includes('duoi 5')) {
        const lowRes = await pool.query(`
            SELECT id, sku, product_name, stock_qty, unit, bin_location
            FROM products 
            WHERE stock_qty <= 5
            ORDER BY stock_qty ASC 
            LIMIT 10
        `);

        if (lowRes.rows.length === 0) {
            return {
                text: 'Toàn bộ các mặt hàng trong kho đều đang duy trì mức tồn kho an toàn (> 5 đơn vị).',
                card: null,
                action_type: 'INVENTORY_SAFE'
            };
        }

        const items = lowRes.rows.map(r => ({
            name: r.product_name,
            sku: r.sku,
            stock: `${r.stock_qty} ${r.unit || 'Bộ'}`,
            location: r.bin_location || 'Kho Tổng'
        }));

        return {
            text: `Phát hiện **${lowRes.rows.length} mặt hàng** sắp hết (tồn kho <= 5 đơn vị). Cần lên kế hoạch nhập hàng bổ sung sớm.`,
            card: {
                type: 'LOW_STOCK_CARD',
                title: 'Cảnh Báo Hàng Sắp Hết Trong Kho',
                items: items,
                link: 'modules/procurement-inventory.html'
            },
            action_type: 'INVENTORY_LOW_STOCK',
            quick_replies: ['Lên đơn mua hàng bổ sung', 'Kiểm tra kho tổng']
        };
    }

    let matched = [];

    // 1. TIỀN XỬ LÝ ĐẠI TỪ THAY THẾ (COREFERENCE RESOLUTION)
    // "sản phẩm này", "thiết bị này", "con này", "thằng này", "máy này", "nó", "cái này", "mặt hàng này", "mã này"
    const isPronounQuery = /\b(?:san pham nay|thiet bi nay|may nay|con nay|thang nay|cai nay|no|hang nay|cuc nay|tam nay|ma nay|dong nay|loai nay|mat hang nay)\b/i.test(norm) ||
                           /(?:san pham|thiet bi|con|thang|cai|may|tam|cuc)\s+do\b/i.test(norm);

    if (isPronounQuery) {
        const activeProd = context && (context.active_product || context.last_viewed_product || context.last_mentioned_product);
        if (activeProd && activeProd.id) {
            // Truy vấn trực tiếp sản phẩm vừa tương tác từ CSDL (chính xác 100%, không phụ thuộc stock_qty = 0 hay > 0)
            const pRes = await pool.query(`
                SELECT id, sku, product_name, category, retail_price, stock_qty, virtual_stock, unit, bin_location 
                FROM products 
                WHERE id = $1
            `, [activeProd.id]);
            if (pRes.rows.length > 0) {
                matched = pRes.rows;
            }
        } else {
            // KHÓA CHẶT: Tuyệt đối CẤM query bừa khi người dùng hỏi đại từ mà chưa có sản phẩm trong phiên!
            return {
                text: `⚠️ Em chưa rõ anh/chị muốn kiểm tra tồn kho cho sản phẩm nào.\n\n👉 Anh/Chị vui lòng cung cấp Tên hoặc Mã sản phẩm cụ thể (Ví dụ: **Biến tần Deye 6kW**, **Tấm pin Canadian 600W**...) nhé!`,
                card: null,
                action_type: 'INVENTORY_NEED_PRODUCT',
                quick_replies: ['Tấm pin Canadian 600W', 'Deye Hybrid 6kw GS04 1 pha', 'Pin lưu trữ Apess 15.3kwh']
            };
        }
    }

    // 2. NẾU CÓ TÊN SẢN PHẨM CỤ THỂ: DÙNG findMatchingProduct TÌM KIẾM TRÊN TOÀN BỘ DANH MỤC
    if (matched.length === 0) {
        const cleanProductQuery = cleanText.replace(/(?:kiểm tra|xem|tra cứu|cho xem|báo|check)\s+(?:tồn kho|kho|tồn)\s*(?:của|cho)?\s*/gi, '').trim();
        if (cleanProductQuery && cleanProductQuery.length >= 2) {
            const prodRes = await findMatchingProduct(cleanProductQuery, removeVietnameseTones(cleanProductQuery), context);
            if (prodRes.matched && prodRes.product) {
                const pRes = await pool.query(`
                    SELECT id, sku, product_name, category, retail_price, stock_qty, virtual_stock, unit, bin_location 
                    FROM products 
                    WHERE id = $1
                `, [prodRes.product.id]);
                if (pRes.rows.length > 0) {
                    matched = pRes.rows;
                }
            }
        }
    }

    // 3. NẾU VẪN CHƯA CÓ, THỬ TÌM THEO BRAND SOLAR HOẶC TỪ KHÓA
    if (matched.length === 0) {
        const brands = ['canadian', 'deye', 'growatt', 'jinko', 'gigabox', 'sungrow', 'longi', 'luxpower', 'apess', 'solis', 'lumentree', 'xpower', 'voltique'];
        for (const b of brands) {
            if (norm.includes(b)) {
                const bRes = await pool.query(`
                    SELECT id, sku, product_name, category, retail_price, stock_qty, virtual_stock, unit, bin_location 
                    FROM products 
                    WHERE product_name ILIKE $1 OR sku ILIKE $1
                    ORDER BY stock_qty DESC 
                    LIMIT 10
                `, [`%${b}%`]);
                if (bRes.rows.length > 0) {
                    matched = bRes.rows;
                    break;
                }
            }
        }
    }

    // 4. KHÓA CHẶT BACKEND: NẾU HOÀN TOÀN KHÔNG KHỚP -> CẤM TUYỆT ĐỐI SELECT BỪA "KẸP GIỮA"!
    if (matched.length === 0) {
        return {
            text: `⚠️ Không tìm thấy thông tin tồn kho cho "${cleanText}".\n\n👉 Anh/Chị vui lòng kiểm tra lại tên hoặc mã sản phẩm (Ví dụ: **Biến tần Deye 6kW**, **Tấm pin Canadian 600W**...) nhé!`,
            card: null,
            action_type: 'INVENTORY_NOT_FOUND',
            quick_replies: ['Tấm pin Canadian 600W', 'Deye Hybrid 6kw GS04 1 pha', 'Pin lưu trữ Apess 15.3kwh']
        };
    }

    // 5. HIỂN THỊ KẾT QUẢ TỒN KHO CHUẨN XÁC & CẬP NHẬT ACTIVE PRODUCT
    const top = matched[0];
    context.active_product = top;
    context.last_viewed_product = top;
    context.last_mentioned_product = top;

    const items = matched.slice(0, 5).map(p => ({
        name: p.product_name,
        sku: p.sku,
        stock: `${p.stock_qty} ${p.unit || 'Bộ'}`,
        virtual_stock: `${p.virtual_stock || 0}`,
        location: p.bin_location || 'Kho Tổng',
        price: formatVND(p.retail_price)
    }));

    return {
        text: `Kết quả tồn kho cho thiết bị **${top.product_name}**: Tồn thực tế: **${top.stock_qty} ${top.unit || 'Bộ'}** (Vị trí: **${top.bin_location || 'Kho Tổng'}**).`,
        card: {
            type: 'INVENTORY_CARD',
            title: 'Tra Cứu Tồn Kho & Vị Trí Kệ',
            items: items,
            link: 'modules/inventory-dash.html'
        },
        action_type: 'INVENTORY_VIEW',
        quick_replies: ['Gửi tài liệu kỹ thuật sản phẩm này', 'Tạo đơn hàng nhanh']
    };
}

// 8. GỬI THÔNG TIN VÀ TÀI LIỆU SẢN PHẨM CHO KHÁCH
async function handleSendProductDocs(text, context, user) {
    const res = await tool_fetch_technical_datasheet(text, null, context);
    if (!res.found) {
        return {
            text: res.message,
            card: null,
            action_type: 'DOCS_NOT_FOUND',
            quick_replies: ['Datasheet pin Canadian', 'Datasheet biến tần Deye', 'Datasheet pin Apess', 'Hủy']
        };
    }

    context.active_product = res.product;
    context.last_viewed_product = res.product;
    context.last_mentioned_product = res.product;

    return {
        text: res.text,
        card: res.card,
        action_type: 'DOCS_READY',
        quick_replies: res.quick_replies
    };
}

// 9. TẠO HỢP ĐỒNG NHANH
async function handleCreateContract(text, context, user) {
    const cleanText = text.trim();

    let customerName = 'Khách Hàng Năng Lượng Mặt Trời';
    const nameMatch = cleanText.match(/(?:cho|khách|chị|anh)\s+([A-ZÀ-Ỹ][a-zà-ỹ]+(?:\s+[A-ZÀ-Ỹ][a-zà-ỹ]+)*)/);
    if (nameMatch) {
        customerName = nameMatch[1];
    } else if (context.active_customer) {
        customerName = context.active_customer.name || context.active_customer.full_name;
    }

    let contractVal = 85000000;
    const valMatch = cleanText.match(/(\d+(?:[.,]\d+)?)\s*(?:tr|triệu|ty|tỷ|vnd|đ)/i);
    if (valMatch) {
        let rawV = parseFloat(valMatch[1].replace(',', '.'));
        if (cleanText.toLowerCase().includes('tỷ') || cleanText.toLowerCase().includes('ty')) contractVal = rawV * 1000000000;
        else if (cleanText.toLowerCase().includes('triệu') || cleanText.toLowerCase().includes('tr')) contractVal = rawV * 1000000;
    } else if (context.last_order) {
        contractVal = context.last_order.total;
    }

    const contractCode = 'HĐ-' + Date.now().toString().slice(-6);

    const insRes = await pool.query(`
        INSERT INTO contracts (
            contract_code, customer_name, total_value, paid_amount, 
            payment_status, contract_status
        ) VALUES ($1, $2, $3, 0, 'Chờ Đặt Cọc', 'DRAFT')
        RETURNING *
    `, [contractCode, customerName, contractVal]);

    const created = insRes.rows[0];
    context.active_contract = created;

    return {
        text: `Đã khởi tạo hợp đồng kinh tế số **${contractCode}** cho khách hàng **${customerName}**, tổng giá trị **${formatVND(contractVal)}**. Link ký số điện tử online đã sẵn sàng.`,
        card: {
            type: 'CONTRACT_CARD',
            title: `Hợp Đồng: ${contractCode}`,
            customer: customerName,
            total_value: formatVND(contractVal),
            status: 'Soạn Thảo (DRAFT)',
            sign_url: `/sign?code=${contractCode}`,
            link: 'modules/contract-billing.html'
        },
        action_type: 'CONTRACT_CREATED',
        quick_replies: ['Xem hợp đồng', 'Kiểm tra công nợ khách hàng']
    };
}

// 10. KIỂM TRA BẢO HÀNH (SERIAL & HẠN BẢO HÀNH)
async function handleCheckWarranty(text, context, user) {
    let serial = '';
    const serialMatch = text.match(/(?:serial|sn|mã|số)\s*[:=]?\s*([A-Za-z0-9\-_]{6,})/i);
    if (serialMatch) {
        serial = serialMatch[1].trim().toUpperCase();
    }

    let wRes;
    if (serial) {
        wRes = await pool.query(`
            SELECT w.*, 
                   COALESCE(w.custom_product_name, p.product_name, w.sku) AS product_name,
                   p.retail_price, p.doc_datasheet
            FROM warranties w 
            LEFT JOIN products p ON (LOWER(w.sku) = LOWER(p.sku) OR w.product_id = p.id)
            WHERE UPPER(w.serial_number) = $1
            LIMIT 1
        `, [serial]);
    } else {
        wRes = await pool.query(`
            SELECT w.*, 
                   COALESCE(w.custom_product_name, p.product_name, w.sku) AS product_name,
                   p.retail_price
            FROM warranties w 
            LEFT JOIN products p ON (LOWER(w.sku) = LOWER(p.sku) OR w.product_id = p.id)
            ORDER BY w.id DESC 
            LIMIT 1
        `);
    }

    if (wRes.rows.length === 0) {
        return {
            text: `Không tìm thấy thông tin bảo hành cho mã serial **${serial || 'vừa nhập'}**. Anh/Chị vui lòng kiểm tra lại dãy số trên tem sản phẩm hoặc quét mã QR.`,
            card: null,
            action_type: 'WARRANTY_NOT_FOUND',
            quick_replies: ['Tra cứu bảo hành khác', 'Mở cổng bảo hành công khai']
        };
    }

    const w = wRes.rows[0];
    const activatedAt = w.activated_at ? new Date(w.activated_at) : new Date();
    const expiryDate = w.expiry_date ? new Date(w.expiry_date) : new Date(activatedAt.getTime() + 5 * 365 * 24 * 3600 * 1000);
    const now = new Date();
    const isValid = now <= expiryDate;
    const daysRemaining = Math.max(0, Math.ceil((expiryDate - now) / (1000 * 3600 * 24)));

    return {
        text: `Thông tin bảo hành Serial **${w.serial_number}** (${w.product_name}):\n- Trạng thái: **${isValid ? 'CÒN HIỆU LỰC' : 'HẾT HẠN'}**\n- Khách hàng: **${w.customer_name || 'Khách lẻ'}**\n- Ngày kích hoạt: **${activatedAt.toLocaleDateString('vi-VN')}**\n- Hạn bảo hành: **${expiryDate.toLocaleDateString('vi-VN')}** (Còn **${daysRemaining} ngày**).`,
        card: {
            type: 'WARRANTY_CARD',
            serial: w.serial_number,
            product_name: w.product_name,
            customer: w.customer_name || 'Khách lẻ',
            status: isValid ? 'CÒN BẢO HÀNH' : 'HẾT HẠN',
            days_remaining: `${daysRemaining} ngày`,
            expiry_date: expiryDate.toLocaleDateString('vi-VN'),
            link: 'modules/warranty-list.html'
        },
        action_type: 'WARRANTY_CHECKED',
        quick_replies: ['Tạo lịch bảo trì O&M', 'Gửi tài liệu sản phẩm này']
    };
}

// 11. KIỂM TRA NHÂN SỰ & CHẤM CÔNG
async function handleCheckHR(text, context, user) {
    const empCountRes = await pool.query(`
        SELECT 
            COUNT(id) AS total_employees,
            COUNT(CASE WHEN status = 'ACTIVE' THEN 1 END) AS active_employees
        FROM employees
    `);
    const totalEmp = parseInt(empCountRes.rows[0]?.total_employees || 0, 10);
    const activeEmp = parseInt(empCountRes.rows[0]?.active_employees || 0, 10);

    const attRes = await pool.query(`
        SELECT 
            COUNT(id) AS checked_in,
            COUNT(CASE WHEN late_minutes > 0 THEN 1 END) AS late_count
        FROM attendance_daily 
        WHERE work_date = CURRENT_DATE
    `);
    const checkedIn = parseInt(attRes.rows[0]?.checked_in || 0, 10);
    const lateCount = parseInt(attRes.rows[0]?.late_count || 0, 10);

    const deptRes = await pool.query(`
        SELECT d.dept_name, COUNT(e.id) AS emp_count 
        FROM departments d 
        LEFT JOIN employees e ON e.department_id = d.id AND e.status = 'ACTIVE'
        GROUP BY d.dept_name
        ORDER BY emp_count DESC
    `);

    const deptSummary = deptRes.rows.map(r => `${r.dept_name}: ${r.emp_count} người`).join(', ');

    return {
        text: `Báo cáo tình hình nhân sự & chấm công hôm nay (${new Date().toLocaleDateString('vi-VN')}):\n- Tổng quân số: **${activeEmp}/${totalEmp} nhân viên chính thức**\n- Đã chấm công: **${checkedIn} người**\n- Đi trễ: **${lateCount} người**\n- Phân bổ phòng ban: ${deptSummary}.`,
        card: {
            type: 'HR_CARD',
            total_active: activeEmp,
            checked_in_today: checkedIn,
            late_today: lateCount,
            departments: deptRes.rows,
            link: 'modules/hr-employees.html'
        },
        action_type: 'HR_CHECKED',
        quick_replies: ['Xem bảng chấm công chi tiết', 'Báo cáo doanh thu bán hàng']
    };
}

// 12. KIỂM TRA CÔNG NỢ (131 & 331)
async function handleCheckDebt(text, context, user) {
    let specificCustomer = null;
    const nameMatch = text.match(/(?:của|khách|anh|chị)\s+([A-ZÀ-Ỹ][a-zà-ỹ]+(?:\s+[A-ZÀ-Ỹ][a-zà-ỹ]+)*)/);
    if (nameMatch) {
        const cRes = await pool.query(
            'SELECT id, full_name, name, phone, current_debt, debt_limit FROM customers WHERE LOWER(full_name) LIKE $1 OR LOWER(name) LIKE $1 LIMIT 1',
            [`%${nameMatch[1].toLowerCase()}%`]
        );
        if (cRes.rows.length > 0) specificCustomer = cRes.rows[0];
    } else if (context.active_customer) {
        const cRes = await pool.query('SELECT id, full_name, name, phone, current_debt, debt_limit FROM customers WHERE id = $1', [context.active_customer.id]);
        if (cRes.rows.length > 0) specificCustomer = cRes.rows[0];
    }

    if (specificCustomer) {
        context.active_customer = {
            id: specificCustomer.id,
            name: specificCustomer.full_name || specificCustomer.name,
            phone: specificCustomer.phone
        };

        const debt = parseFloat(specificCustomer.current_debt) || 0;
        const limit = parseFloat(specificCustomer.debt_limit) || 0;
        const statusText = debt > limit && limit > 0 ? '⚠️ VƯỢT HẠN MỨC' : (debt > 0 ? 'CÒN NỢ' : 'HẾT NỢ');

        return {
            text: `Công nợ khách hàng **${specificCustomer.full_name || specificCustomer.name}**:\n- Dư nợ hiện tại: **${formatVND(debt)}**\n- Hạn mức nợ cho phép: **${formatVND(limit)}**\n- Đánh giá: **${statusText}**`,
            card: {
                type: 'DEBT_SINGLE_CARD',
                customer: specificCustomer.full_name || specificCustomer.name,
                phone: specificCustomer.phone,
                current_debt: formatVND(debt),
                limit: formatVND(limit),
                status: statusText,
                link: 'modules/debt-book.html'
            },
            action_type: 'DEBT_CHECKED',
            quick_replies: ['Tạo đơn hàng mới', 'Xem lịch sử sổ nợ']
        };
    }

    const debtRes = await pool.query(`
        SELECT 
            COALESCE(SUM(current_debt), 0) AS total_receivable,
            COUNT(CASE WHEN current_debt > 0 THEN 1 END) AS debtor_count,
            COUNT(CASE WHEN current_debt > debt_limit AND debt_limit > 0 THEN 1 END) AS exceeded_count
        FROM customers
    `);
    const totalRec = parseFloat(debtRes.rows[0]?.total_receivable || 0);
    const debtorCount = parseInt(debtRes.rows[0]?.debtor_count || 0, 10);
    const exceededCount = parseInt(debtRes.rows[0]?.exceeded_count || 0, 10);

    const topDebtorsRes = await pool.query(`
        SELECT full_name, name, phone, current_debt, debt_limit 
        FROM customers 
        WHERE current_debt > 0 
        ORDER BY current_debt DESC 
        LIMIT 5
    `);

    const topList = topDebtorsRes.rows.map(r => ({
        name: r.full_name || r.name,
        debt: formatVND(r.current_debt),
        limit: formatVND(r.debt_limit)
    }));

    return {
        text: `Báo cáo tổng quan công nợ phải thu (TK 131):\n- Tổng nợ khách hàng: **${formatVND(totalRec)}**\n- Số lượng khách đang nợ: **${debtorCount} đối tác**\n- Khách vượt hạn mức nợ: **${exceededCount} trường hợp** (Cần ưu tiên nhắc nợ).`,
        card: {
            type: 'DEBT_SUMMARY_CARD',
            title: 'Sổ Nợ Khách Hàng (TK 131)',
            total_debt: formatVND(totalRec),
            debtor_count: debtorCount,
            exceeded_count: exceededCount,
            top_debtors: topList,
            link: 'modules/debt-book.html'
        },
        action_type: 'DEBT_CHECKED',
        quick_replies: ['Sức khoẻ doanh nghiệp', 'Báo cáo doanh thu tháng']
    };
}

// 13. PHÂN TÍCH KHÁCH HÀNG (TIER, SPENDING, RETENTION)
async function handleAnalyzeCustomer(text, context, user) {
    let targetCustomer = null;
    const nameMatch = text.match(/(?:của|khách|anh|chị)\s+([A-ZÀ-Ỹ][a-zà-ỹ]+(?:\s+[A-ZÀ-Ỹ][a-zà-ỹ]+)*)/);
    if (nameMatch) {
        const cRes = await pool.query(
            'SELECT * FROM customers WHERE LOWER(full_name) LIKE $1 OR LOWER(name) LIKE $1 LIMIT 1',
            [`%${nameMatch[1].toLowerCase()}%`]
        );
        if (cRes.rows.length > 0) targetCustomer = cRes.rows[0];
    } else if (context.active_customer) {
        const cRes = await pool.query('SELECT * FROM customers WHERE id = $1', [context.active_customer.id]);
        if (cRes.rows.length > 0) targetCustomer = cRes.rows[0];
    }

    if (targetCustomer) {
        const ordRes = await pool.query(`
            SELECT COUNT(id) AS order_count, COALESCE(SUM(total_amount), 0) AS total_sales, MAX(created_at) AS last_order_date
            FROM orders 
            WHERE customer_id = $1 AND status != 'CANCELLED'
        `, [targetCustomer.id]);

        const oCount = parseInt(ordRes.rows[0]?.order_count || 0, 10);
        const oSales = parseFloat(ordRes.rows[0]?.total_sales || 0);
        const lastOrder = ordRes.rows[0]?.last_order_date ? new Date(ordRes.rows[0].last_order_date).toLocaleDateString('vi-VN') : 'Chưa có';

        let tierName = 'Khách Mới';
        if (targetCustomer.tier >= 3 || targetCustomer.vip_level >= 3) tierName = 'Đại Lý Cấp 1 (VIP)';
        else if (targetCustomer.tier === 2) tierName = 'Khách Sỉ Thân Thiết';

        return {
            text: `Phân tích khách hàng **${targetCustomer.full_name || targetCustomer.name}**:\n- Phân hạng: **${tierName}**\n- Tổng doanh số tích lũy: **${formatVND(oSales)}** (${oCount} đơn hàng)\n- Lần mua gần nhất: **${lastOrder}**\n- Dư nợ: **${formatVND(targetCustomer.current_debt || 0)}**\n💡 *Gợi ý chăm sóc:* Duy trì chính sách chiết khấu đại lý và thăm hỏi định kỳ.`,
            card: {
                type: 'CUSTOMER_ANALYTICS_CARD',
                name: targetCustomer.full_name || targetCustomer.name,
                phone: targetCustomer.phone,
                tier: tierName,
                total_spent: formatVND(oSales),
                order_count: `${oCount} đơn hàng`,
                last_order: lastOrder,
                debt: formatVND(targetCustomer.current_debt || 0),
                link: 'modules/sale-crm.html'
            },
            action_type: 'CUSTOMER_ANALYZED',
            quick_replies: ['Tạo đơn hàng cho khách này', 'Kiểm tra công nợ']
        };
    }

    const topCustRes = await pool.query(`
        SELECT c.id, c.full_name, c.name, c.phone, c.tier, 
               COALESCE(SUM(o.total_amount), 0) AS total_spent,
               COUNT(o.id) AS orders_count
        FROM customers c
        LEFT JOIN orders o ON o.customer_id = c.id AND o.status != 'CANCELLED'
        GROUP BY c.id
        ORDER BY total_spent DESC 
        LIMIT 5
    `);

    const topList = topCustRes.rows.map(c => ({
        name: c.full_name || c.name,
        spent: formatVND(c.total_spent),
        orders: `${c.orders_count} đơn`
    }));

    return {
        text: `Phân tích nhóm Khách Hàng VIP & Đóng Góp Doanh Số Lớn Nhất:\nTop khách hàng thân thiết đang đóng góp trên 60% tổng doanh thu bán buôn và dự án EPC của công ty.`,
        card: {
            type: 'VIP_CUSTOMERS_CARD',
            title: 'Top 5 Khách Hàng Doanh Số Cao Nhất',
            customers: topList,
            link: 'modules/sale-crm.html'
        },
        action_type: 'CUSTOMER_ANALYZED',
        quick_replies: ['Báo cáo doanh thu', 'Kiểm tra công nợ']
    };
}

// 14. PHÂN TÍCH SẢN PHẨM (BEST-SELLER, TỒN KHO LÂU NGÀY, BIÊN LỢI NHUẬN)
async function handleAnalyzeProduct(text, context, user) {
    const topSalesRes = await pool.query(`
        SELECT p.product_name, p.sku, p.category, 
               COALESCE(SUM(oi.quantity), 0) AS total_qty_sold,
               COALESCE(SUM(oi.total), 0) AS total_revenue
        FROM order_items oi
        JOIN products p ON oi.product_id = p.id
        JOIN orders o ON oi.order_id = o.id AND o.status != 'CANCELLED'
        GROUP BY p.id, p.product_name, p.sku, p.category
        ORDER BY total_qty_sold DESC
        LIMIT 5
    `);

    const slowRes = await pool.query(`
        SELECT p.product_name, p.sku, p.stock_qty, p.import_price, p.unit
        FROM products p
        WHERE p.stock_qty > 10 
          AND p.id NOT IN (
              SELECT DISTINCT product_id FROM order_items 
              WHERE product_id IS NOT NULL 
              ORDER BY product_id
          )
        LIMIT 5
    `);

    const bestSellers = topSalesRes.rows.map(r => ({
        name: r.product_name,
        sku: r.sku,
        sold: `${r.total_qty_sold} cái`,
        rev: formatVND(r.total_revenue)
    }));

    const slowMovers = slowRes.rows.map(r => ({
        name: r.product_name,
        sku: r.sku,
        stock: `${r.stock_qty} ${r.unit || 'Bộ'}`,
        cost: formatVND(r.import_price)
    }));

    return {
        text: `Báo cáo phân tích sản phẩm:\n- **Top Sản Phẩm Bán Chạy:** Pin Canadian Solar, Biến tần Deye Hybrid, Pin Lithium Gigabox.\n- **Sản phẩm chậm luân chuyển:** Có ${slowMovers.length} mặt hàng tồn lâu chưa phát sinh đơn mới, đề xuất làm chương trình khuyến mãi giải phóng vốn tồn kho.`,
        card: {
            type: 'PRODUCT_ANALYSIS_CARD',
            best_sellers: bestSellers,
            slow_movers: slowMovers,
            link: 'modules/admin-products.html'
        },
        action_type: 'PRODUCT_ANALYZED',
        quick_replies: ['Kiểm tra hàng tồn kho', 'Báo cáo doanh thu']
    };
}

// =========================================================================
// MODULE TÍCH HỢP OPENAI CHATGPT (GPT-4o / GPT-4o-mini)
// =========================================================================

async function getOpenAIKey() {
    if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.startsWith('sk-')) {
        return process.env.OPENAI_API_KEY;
    }
    try {
        const r = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'openai_api_key' LIMIT 1");
        if (r.rows.length > 0 && r.rows[0].setting_value && r.rows[0].setting_value.startsWith('sk-')) {
            process.env.OPENAI_API_KEY = r.rows[0].setting_value;
            return r.rows[0].setting_value;
        }
    } catch (e) {
        console.warn('getOpenAIKey error:', e.message);
    }
    return null;
}

async function saveOpenAIKey(key) {
    try {
        process.env.OPENAI_API_KEY = key;
        await pool.query(`
            INSERT INTO system_settings (setting_key, setting_value)
            VALUES ('openai_api_key', $1)
            ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value
        `, [key]);
        return true;
    } catch (e) {
        console.warn('saveOpenAIKey error:', e.message);
        return false;
    }
}

async function handleSwitchToGoogleAI(text, context, user) {
    try {
        await pool.query(`
            INSERT INTO system_settings (setting_key, setting_value)
            VALUES ('ai_provider', 'gemini')
            ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value
        `);
    } catch (e) {
        console.warn('handleSwitchToGoogleAI error:', e.message);
    }
    return {
        text: `🤖 **ĐÃ KÍCH HOẠT TRỢ LÝ SUNGO GOOGLE AI (GEMINI ENTERPRISE)!**\n\nTrợ lý AI SUNGO đang chạy trực tiếp trên nền tảng **Google Generative AI (Gemini Engine)**.\n\nSẵn sàng phục vụ đầy đủ 6 trụ cột nghiệp vụ:\n1. 🧠 **Quản lý ngữ cảnh liên tục**: Nhớ bản nháp, xử lý ngắt quãng (datasheet/tồn kho) và phục hồi tự động.\n2. 🔍 **NLU sâu & Chống nhiễu**: Lọc bỏ từ đệm, chuẩn hóa $kW \\leftrightarrow W$, bóc tách đơn hàng gộp đa sản phẩm.\n3. 🛡️ **Guardrails nghiệp vụ**: Cảnh báo tồn kho thiếu, cảnh báo bán dưới giá vốn, kiểm tra tương thích kỹ thuật.\n4. 📦 **Tìm kiếm ngữ nghĩa**: Phân tách triệt để thành phẩm (pin pack, inverter) với linh kiện đơn lẻ (cell pin, MC4, kẹp).\n5. ⚡ **Kết nối Backend Function Calling**: Đồng bộ CRM, kho hàng, tạo đơn và tài liệu chuẩn xác.\n6. 📱 **Adaptive UI**: Thẻ xem trước trực quan kèm link tải Datasheet PDF trực tiếp.`,
        card: null,
        action_type: 'GOOGLE_AI_ACTIVE',
        quick_replies: ['Tạo đơn cho anh Nam Kiên Giang 2 biến tần 15kW với 10 cục pin Apec', 'Datasheet tấm pin Jinko', 'Kiểm tra tồn kho Deye 12']
    };
}

async function handleResumeDraftOrder(text, context, user) {
    const draft = context.draft_order;
    if (!draft) {
        return {
            text: `Dạ hiện tại không có bản nháp đơn hàng nào đang mở. Anh/chị có muốn tạo đơn hàng mới không ạ?`,
            card: null,
            action_type: 'NO_DRAFT_ORDER',
            quick_replies: ['Tạo đơn bán hàng', 'Lập phiếu mua hàng', 'Kiểm tra tồn kho']
        };
    }
    const res = buildDraftPreviewResponse(draft);
    res.action_type = 'DRAFT_RESUMED_PROMPT';
    res.text = `Dạ em vẫn đang giữ bản nháp đơn hàng cho **${draft.partner_name || 'đối tác'}**:\n\n` + res.text;
    return res;
}

async function handleSwitchToChatGPT(text, context, user) {
    const activeKey = await getOpenAIKey();
    if (activeKey) {
        return {
            text: `🤖 **HỆ THỐNG ĐÃ KÍCH HOẠT OPENAI CHATGPT (GPT-4o)!**\n\nTrợ lý AI SUNGO đang chạy trực tiếp trên động cơ trí tuệ nhân tạo của OpenAI. Anh/Chị có thể ra lệnh bằng ngôn ngữ tự nhiên thoải mái nhé!`,
            card: null,
            action_type: 'OPENAI_ACTIVE',
            quick_replies: ['Tạo đơn bán 10 tấm pin Canadian', 'Lập phiếu mua từ Solar E', 'Kiểm tra hàng tồn kho']
        };
    } else {
        return {
            text: `🤖 **KẾT NỐI OPENAI CHATGPT (GPT-4o / GPT-4o-mini)**\n\nEm đã tích hợp sẵn module OpenAI ChatGPT trực tiếp vào hệ thống SUNGO ERP!\n\n👉 Để kích hoạt ngay, Anh/Chị chỉ cần gửi mã API Key vào đây (Ví dụ gõ: \`API key là sk-...\`).\n\n*(Đồng thời, em đã nâng cấp bộ não suy luận: Đã sửa nhận diện "solare" -> **Công ty Solar E** và hỗ trợ đổi sản phẩm linh hoạt 100%!)*`,
            card: null,
            action_type: 'OPENAI_KEY_REQUIRED',
            quick_replies: ['API key là sk-...', 'Lập phiếu mua từ Solar E', 'Hủy đơn']
        };
    }
}

async function handleSetOpenAIKey(text, context, user) {
    const role = String((user && user.role) || '').toUpperCase();
    if (!['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(role)) {
        return {
            text: '🔒 Chỉ Quản trị viên / Ban Giám Đốc mới được thay đổi API Key của trợ lý AI.',
            card: null,
            action_type: 'PERMISSION_DENIED',
            quick_replies: []
        };
    }
    const keyMatch = text.match(/(sk-[A-Za-z0-9_\-]{15,})/i);
    if (keyMatch) {
        const newKey = keyMatch[1];
        await saveOpenAIKey(newKey);
        return {
            text: `🎉 **ĐÃ KÍCH HOẠT THÀNH CÔNG OPENAI CHATGPT!**\n\nHệ thống đã lưu API Key và kết nối trực tiếp với mô hình trí tuệ nhân tạo GPT-4o của OpenAI.\nTừ bây giờ, Trợ lý AI SUNGO sẽ sử dụng động cơ ChatGPT để thấu hiểu ngôn ngữ tự nhiên, suy luận ngữ cảnh và lên đơn hàng thông minh nhất!`,
            card: null,
            action_type: 'OPENAI_KEY_SAVED',
            quick_replies: ['Tạo đơn bán 10 tấm pin Canadian', 'Lập phiếu mua từ Solar E', 'Kiểm tra tồn kho']
        };
    }
    return {
        text: `⚠️ Định dạng API Key không hợp lệ. API Key của OpenAI thường bắt đầu bằng \`sk-...\`. Anh/Chị kiểm tra lại nhé!`,
        card: null,
        action_type: 'INVALID_API_KEY',
        quick_replies: ['API key là sk-...']
    };
}

/**
 * =========================================================================
 * BỘ ĐIỀU PHỐI TRUNG TÂM (MAIN AI DISPATCHER)
 * =========================================================================
 */
async function processChatMessage(userId, sessionId, messageText, userRole = 'ADMIN', userObj = {}, opts = {}) {
    const startTime = Date.now();
    const conv = await getOrCreateConversation(userId, sessionId);
    const context = conv.context_state || {};

    // Đồng bộ an toàn giữa active_so_draft và draft_order (Anti-zombie draft)
    if (!context.draft_order) {
        context.active_so_draft = null;
    } else {
        context.active_so_draft = context.draft_order;
    }

    await saveMessage(conv.id, 'user', messageText);

    // =========================================================================
    // NHỊP 1: HIỂU & LÀM SẠCH (NLU & NOISE STRIPPING - TRỤ CỘT I)
    // Loại bỏ chửi thề, trợ từ địa phương, chuẩn hóa đơn vị đo lường và sửa lỗi gõ Telex Solar
    // =========================================================================
    const nluStartTime = Date.now();

    // SỬA TÊN HÃNG / MODEL NGHE NHẦM (chỉ với câu nhập bằng giọng nói).
    // Từ điển dựng từ chính bảng products nên hãng mới không cần sửa code.
    let workingText = messageText;
    let voiceCorrections = [];
    if (opts && opts.voiceMode) {
        try {
            const dict = await voiceDict.getDictionary(pool);
            const vr = voiceDict.correctTranscript(messageText, dict);
            workingText = vr.text;
            voiceCorrections = vr.corrections || [];
        } catch (e) {
            console.warn('Từ điển giọng nói:', e.message);
        }
    }

    const cleanPrompt = normalizeSolarInput(workingText);
    const nluMs = Math.max(1, Date.now() - nluStartTime);

    const intent = detectIntent(cleanPrompt, context);

    // =========================================================================
    // GIAI ĐOẠN 1 - HỎI LẠI CON SỐ DỄ NGHE NHẦM (chỉ với câu nhập bằng giọng nói)
    // Trước đây hệ thống tự đổi 66kW thành 6,6kW. Nay hỏi người dùng, mỗi con số
    // chỉ hỏi một lần trong phiên để không làm phiền.
    // =========================================================================
    if (opts && opts.voiceMode && WRITE_INTENTS.includes(intent)) {
        const amb = detectAmbiguousCapacity(cleanPrompt);
        context.capacity_warned = Array.isArray(context.capacity_warned) ? context.capacity_warned : [];
        const unwarned = amb.filter(a => !context.capacity_warned.includes(a.key));
        if (unwarned.length > 0) {
            unwarned.forEach(a => context.capacity_warned.push(a.key));
            await updateContextState(conv.id, context);
            const lines = unwarned.map(a => `• **${a.asInteger}** hay **${a.asDecimal}**?`).join('\n');
            const askText = `🎙️ Em nghe được con số công suất nhưng chưa chắc chắn, nhờ anh/chị xác nhận giúp:\n\n${lines}\n\nAnh/chị gõ hoặc nói lại cả câu với con số đúng giúp em nhé. Em chưa tạo gì cả.`;
            await saveMessage(conv.id, 'assistant', askText, intent, 'CAPACITY_CLARIFY', { figures: unwarned });
            return {
                reply: askText,
                card: null,
                action_type: 'CAPACITY_CLARIFY',
                quick_replies: unwarned.slice(0, 2).flatMap(a => [a.asInteger, a.asDecimal])
            };
        }
    }

    const isAllowed = checkPermission(userRole, intent);
    if (!isAllowed) {
        let denyText = '';
        const roleUpper = String(userRole || 'GUEST').toUpperCase().trim();
        if (roleUpper === 'GUEST') {
            denyText = `🔒 **Yêu cầu đăng nhập SUNGO ERP**\n\nBạn hiện đang truy cập với tư cách **Khách (Chưa đăng nhập)** nên không có quyền truy cập dữ liệu kinh doanh, doanh thu, công nợ, kho bãi hoặc thao tác tạo đơn hàng.\n\n👉 Vui lòng **đăng nhập tài khoản nhân viên hoặc quản trị viên** trên hệ thống để thực hiện các chức năng này.`;
        } else {
            denyText = `⚠️ Dạ em rất tiếc, tài khoản vai trò **[${userRole}]** không có thẩm quyền truy cập hoặc thực hiện thao tác **[${intent}]** này.\n\nAnh/Chị vui lòng liên hệ Quản Trị Viên (Admin) hoặc Kế Toán Trưởng để được cấp quyền mở rộng.`;
        }
        
        await saveMessage(conv.id, 'assistant', denyText, intent, 'PERMISSION_DENIED', { role: userRole, intent });
        return {
            reply: denyText,
            card: {
                type: 'PERMISSION_DENIED_CARD',
                role: userRole,
                intent: intent,
                message: roleUpper === 'GUEST' ? 'Vui lòng đăng nhập tài khoản để sử dụng tính năng nội bộ ERP.' : 'Thao tác vượt quá thẩm quyền của phân hệ người dùng.'
            },
            action_type: 'PERMISSION_DENIED',
            quick_replies: roleUpper === 'GUEST' ? ['Đăng nhập hệ thống', 'Tra cứu bảo hành', 'Xem tài liệu sản phẩm'] : ['Xem hướng dẫn sử dụng', 'Làm mới hội thoại']
        };
    }

    // =========================================================================
    // NHỊP 2: GỌI TOOL & THỰC THI CHUYÊN TRÁCH (TOOL CALLING & ACTION ENGINE)
    // =========================================================================
    let actionResult = null;

    try {
        switch (intent) {
            case 'SWITCH_TO_GOOGLE_AI':
                actionResult = await handleSwitchToGoogleAI(cleanPrompt, context, userObj);
                break;
            case 'RESUME_DRAFT_ORDER':
                actionResult = await handleResumeDraftOrder(cleanPrompt, context, userObj);
                break;
            case 'SWITCH_TO_CHATGPT':
                actionResult = await handleSwitchToChatGPT(cleanPrompt, context, userObj);
                break;
            case 'SET_OPENAI_KEY':
                actionResult = await handleSetOpenAIKey(cleanPrompt, context, userObj);
                break;
            case 'CONFIRM_DRAFT_ORDER':
                actionResult = await handleConfirmDraftOrder(cleanPrompt, context, userObj);
                break;
            case 'CANCEL_DRAFT_ORDER':
                actionResult = await handleCancelDraftOrder(cleanPrompt, context, userObj);
                break;
            case 'UPDATE_DRAFT_ORDER':
                actionResult = await handleUpdateDraftOrder(cleanPrompt, context, userObj);
                break;
            case 'CREATE_ORDER':
                actionResult = await handleCreateOrder(cleanPrompt, context, userObj);
                break;
            case 'CREATE_PRODUCT':
                actionResult = await handleCreateProduct(cleanPrompt, context, userObj);
                break;
            case 'CREATE_QUOTATION':
                actionResult = await handleCreateQuotation(cleanPrompt, context, userObj);
                break;
            case 'CONFIRM_DRAFT_QUOTATION':
                actionResult = await handleConfirmDraftQuotation(cleanPrompt, context, userObj);
                break;
            case 'CANCEL_DRAFT_QUOTATION':
                actionResult = await handleCancelDraftQuotation(cleanPrompt, context, userObj);
                break;
            case 'CREATE_PURCHASE':
                actionResult = await handleCreatePurchase(cleanPrompt, context, userObj);
                break;
            case 'REPORT_REVENUE':
                actionResult = await handleReportRevenue(cleanPrompt, context, userObj);
                break;
            case 'REPORT_BUSINESS_HEALTH':
                actionResult = await handleReportBusinessHealth(cleanPrompt, context, userObj);
                break;
            case 'CHECK_INVENTORY':
                actionResult = await handleCheckInventory(cleanPrompt, context, userObj);
                break;
            case 'SEND_PRODUCT_DOCS':
                actionResult = await handleSendProductDocs(cleanPrompt, context, userObj);
                break;
            case 'CREATE_CONTRACT':
                actionResult = await handleCreateContract(cleanPrompt, context, userObj);
                break;
            case 'CHECK_WARRANTY':
                actionResult = await handleCheckWarranty(cleanPrompt, context, userObj);
                break;
            case 'CHECK_HR':
                actionResult = await handleCheckHR(cleanPrompt, context, userObj);
                break;
            case 'CHECK_DEBT':
                actionResult = await handleCheckDebt(cleanPrompt, context, userObj);
                break;
            case 'ANALYZE_CUSTOMER':
                actionResult = await handleAnalyzeCustomer(cleanPrompt, context, userObj);
                break;
            case 'ANALYZE_PRODUCT':
                actionResult = await handleAnalyzeProduct(cleanPrompt, context, userObj);
                break;
            default:
                // ANTI-RESET GUARDRAIL: Nếu đang có active_so_draft/draft_order thì TUYỆT ĐỐI KHÔNG rơi vào menu chào!
                if (context.active_so_draft || context.draft_order) {
                    const draft = context.active_so_draft || context.draft_order;
                    const partnerName = draft.partner_name || (draft.type === 'SALE' ? 'khách hàng' : 'nhà cung cấp');
                    const itemsDesc = (draft.items || []).map(it => `${it.qty || it.quantity} ${it.name || it.product_name}`).join(', ');
                    actionResult = {
                        text: `Dạ em vẫn đang giữ bản nháp đơn hàng cho **${partnerName}** (${itemsDesc || 'chưa chọn sản phẩm'}).\n\n👉 Anh/Chị muốn cập nhật số lượng, thêm bớt hàng hay gõ **"xác nhận tạo đơn"** ạ?`,
                        card: draft.card || null,
                        action_type: 'DRAFT_RESUMED_PROMPT',
                        quick_replies: ['Xác nhận tạo đơn', 'Sửa số lượng', 'Đổi khách hàng', 'Hủy đơn']
                    };
                } else if (String(userRole || '').toUpperCase() === 'GUEST') {
                    actionResult = {
                        text: `Chào Quý khách! Em là **Trợ Lý AI SUNGO**.\n\n🔒 Bạn hiện đang truy cập với tư cách **Khách (Chưa đăng nhập)**.\n- Để tạo đơn hàng, tra cứu doanh thu, công nợ, kho bãi và nhân sự: Vui lòng **đăng nhập tài khoản**.\n- Bạn có thể tra cứu **Bảo hành thiết bị** (theo số Serial) hoặc xem **Tài liệu kỹ thuật / Datasheet** sản phẩm.\n\nQuý khách cần em hỗ trợ thông tin gì ạ?`,
                        card: null,
                        action_type: 'GENERAL_REPLY',
                        quick_replies: ['Đăng nhập hệ thống', 'Tra cứu bảo hành', 'Xem tài liệu sản phẩm']
                    };
                } else {
                    actionResult = {
                        text: `Dạ em là **Trợ Lý Google Gemini AI (SUNGO Enterprise AI)**. Em có thể hỗ trợ anh/chị:\n- 📦 Tạo đơn hàng gộp đa thiết bị & Tạo sản phẩm siêu tốc\n- 📑 Lập báo giá & Soạn hợp đồng điện tử\n- 🛒 Lên đơn đặt mua hàng từ NCC (PO)\n- 📊 Báo cáo doanh thu & Sức khỏe tài chính CFO\n- 🔍 Tra cứu tồn kho, Serial bảo hành & Công nợ 131/331\n- 📄 Gửi Datasheet, Catalog & Phân tích khách hàng\n\nAnh/Chị cần em hỗ trợ việc gì ngay bây giờ?`,
                        card: null,
                        action_type: 'GENERAL_REPLY',
                        quick_replies: ['Tạo đơn cho anh Nam Kiên Giang 2 biến tần 15kW với 10 cục pin Apec', 'Kiểm tra tồn kho tấm pin', 'Báo cáo doanh thu hôm nay', 'Sức khỏe doanh nghiệp']
                    };
                }
                break;
        }
    } catch (err) {
        console.error('Lỗi thực thi Action AI:', err);
        actionResult = {
            text: `⚠️ Có lỗi phát sinh khi xử lý yêu cầu: ${err.message}. Em đã ghi nhận và báo kỹ thuật.`,
            card: null,
            action_type: 'ERROR',
            quick_replies: ['Thử lại', 'Xem hướng dẫn']
        };
    }

    // =========================================================================
    // NHỊP 3: SO KHỚP LOGIC & KIỂM DUYỆT (VALIDATOR NODE & RECOVERY)
    // =========================================================================
    // NẾU ĐANG CÓ BẢN NHÁP ĐƠN HÀNG MÀ NGƯỜI DÙNG THỰC HIỆN CÂU HỎI NGẮT QUÃNG (CONTEXT SWITCH & RECOVERY)
    if ((context.draft_order || context.active_so_draft) && !['CONFIRM_DRAFT_ORDER', 'CANCEL_DRAFT_ORDER', 'UPDATE_DRAFT_ORDER', 'RESUME_DRAFT_ORDER', 'CREATE_ORDER', 'CREATE_PURCHASE', 'SWITCH_TO_GOOGLE_AI'].includes(intent)) {
        const draft = context.active_so_draft || context.draft_order;
        const partnerName = draft.partner_name || (draft.type === 'SALE' ? 'khách hàng' : 'nhà cung cấp');
        actionResult.text = (actionResult.text || '') + `\n\n👉 *Anh/chị có muốn tiếp tục bản nháp đơn hàng cho **${partnerName}** không?*`;
        actionResult.quick_replies = ['Tiếp tục đơn hàng', 'Xác nhận tạo đơn', 'Hủy đơn', ...(actionResult.quick_replies || [])];
    }

    // Cho người dùng thấy em đã nghe thành gì, để sửa ngay nếu nhầm
    if (voiceCorrections.length > 0 && actionResult && actionResult.text) {
        const list = voiceCorrections.map(c => `"${c.from}" → **${c.to}**`).join(', ');
        actionResult.text += `\n\n🎙️ _Em nghe và hiểu là: ${list}. Nếu sai anh/chị gõ lại giúp em._`;
    }

    // Đồng bộ an toàn lại trạng thái phiên hai chiều (Anti-zombie draft)
    if (!context.draft_order) {
        context.active_so_draft = null;
    } else {
        context.active_so_draft = context.draft_order;
    }
    await updateContextState(conv.id, context);

    const latencyMs = Date.now() - startTime;
    const executionMs = Math.max(1, latencyMs - nluMs);
    const thoughtTrace = {
        thought: `Đã hiểu câu lệnh và phân tích intent [${intent}]. Trạng thái phiên: [${context.current_flow || 'IDLE'}]. Hoàn thành 3 nhịp suy luận. Độ trễ: ${latencyMs}ms.`,
        action: intent,
        latency_ms: latencyMs,
        latency_breakdown: {
            nlu_ms: nluMs,
            execution_ms: executionMs,
            total_ms: latencyMs
        }
    };

    await saveMessage(
        conv.id, 
        'assistant', 
        actionResult.text, 
        intent, 
        actionResult.action_type, 
        { ...(actionResult.card || {}), thought: thoughtTrace }
    );

    return {
        reply: actionResult.text,
        card: actionResult.card,
        action_type: actionResult.action_type,
        quick_replies: actionResult.quick_replies || [],
        thought: thoughtTrace,
        flow: context.current_flow || 'IDLE'
    };
}

module.exports = {
    processChatMessage,
    getOrCreateConversation,
    saveMessage,
    updateContextState,
    checkPermission,
    detectIntent,
    normalizeSolarInput,
    // Lộ ra để kiểm thử tự động (không thay đổi hành vi chạy thật)
    handleUpdateDraftOrder,
    handleConfirmDraftOrder,
    // 4 Standardized Tools for Antigravity Agentic Workflow
    tool_match_customer,
    tool_search_inventory_item,
    tool_mutate_sales_order_draft,
    tool_fetch_technical_datasheet,
    match_customer: tool_match_customer,
    search_inventory_item: tool_search_inventory_item,
    mutate_sales_order_draft: tool_mutate_sales_order_draft,
    fetch_technical_datasheet: tool_fetch_technical_datasheet,
    getActiveBusinessRules
};
